import type { IWalnutAdminTokenTtl } from '@walnut-server/cache'
import type { IWalnutAdminClientType } from '@walnut/contract'
import type { IWalnutAdminAccessTokenPayloadInput } from './access-token-payload.types'
import { Injectable, Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { JwtService } from '@nestjs/jwt'
import { WalnutAdminConstAppTokenKey } from '@walnut-server/const/app/token'
import { nanoid } from 'nanoid'
import { WALNUT_ADMIN_AT_ROLE_FLAGS } from './access-token-payload.types'
import { JwtKeyRingService } from './key-ring.service'

// implements 是端口绑定的编译期守护（对齐 AppErrorService 的先例）：两个 TTL getter
// 任一改名，这里立刻红，而不是等 useExisting 别名在运行期解析出 undefined
@Injectable()
export class AppTokenService implements IWalnutAdminTokenTtl {
  private readonly logger = new Logger(AppTokenService.name)

  constructor(
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly keyRingService: JwtKeyRingService,
  ) {}

  /**
   * @description generate token jti
   */
  async generateJTI() {
    return nanoid(24)
  }

  /**
   * @description get access token expire seconds
   */
  getAccessTokenExpireSeconds() {
    return this.configService.get<number>('jwt.access.expire')!
  }

  /**
   * @description get refresh token expire seconds
   */
  getRefreshTokenExpireSeconds() {
    return this.configService.get<number>('jwt.refresh.expire')!
  }

  /**
   * @description generate simple jwt refresh token with jti sign
   * 179346（去重）：RT JWT 只签 `{ jti, sid }`。端类型以 RT 行的 `client_type` 为权威，payload 里再写一份没有消费点、还会与行漂移。
   * 旧 RT（带 ct 的多 claim）仍可验签 —— 校验方只取 sid/jti。
   * 2A：header 带当前 RT ring 的 `kid`；previous key 保留期内旧 RT 仍可按 kid 验签。
   */
  async generateJwtRefreshToken(jti: string, sid: string) {
    const key = this.keyRingService.getRefreshSigningKey()

    return this.jwtService.signAsync(
      { jti, sid },
      {
        secret: key.secret,
        keyid: key.kid,
        expiresIn: `${this.getRefreshTokenExpireSeconds()}s`,
      },
    )
  }

  /**
   * 签发新 AT。入参 `sid` 必填：无 sid 的 AT 在 JWT 层恒 40101，签发处直接拒绝。
   * 旧 AT（滚动升级窗口）仍可验签 —— 兼容性只放宽在 verifyAccessToken / strategy 读侧。
   * 2A：header 带当前 AT ring 的 `kid`（与 RT 的 kid 命名空间独立）。
   */
  async generateJwtAccessToken(payload: IWalnutAdminIssuedAccessTokenPayload) {
    if (payload.sid === undefined || payload.sid === '') {
      throw new Error('Access token payload must include sid (auth session id)')
    }

    const key = this.keyRingService.getAccessSigningKey()

    return this.jwtService.signAsync(
      Object.assign(payload, { key: WalnutAdminConstAppTokenKey.ACCESS }),
      {
        secret: key.secret,
        keyid: key.kid,
        expiresIn: `${this.getAccessTokenExpireSeconds()}s`,
      },
    )
  }

  /**
   * @description get access token payload
   * （B7a：入参从 Mongo document 换成 PG 实体 + junction 组装的 roles_list）
   * （入参收窄为 lib 内的结构类型 IWalnutAdminAccessTokenPayloadInput ——
   * app 的 SysUserEntity / ISysUserPopulated 结构上天然满足，调用点由 tsc 守护）
   */
  async getJwtAccessTokenPayload(
    user: IWalnutAdminAccessTokenPayloadInput,
    { isTrusted, clientType }: { isTrusted: boolean; clientType?: IWalnutAdminClientType },
  ): Promise<IWalnutAdminAccessTokenPayload> {
    const { id, roles_list, userName, currentRole, roleMode, mfaSetup } = user

    const userId = id

    // （安全复审）：停用角色不进 AT 快照 —— `checkUserAndRoleStatus` 已拒绝「当前角色
    // 停用 / COMBINE 全停用」的登录；这里再过滤成员集合里其它停用角色，避免
    // `@HasRole(DEVELOPER)` 命中一个已停用的 developer 成员。
    const activeRoles = roles_list?.filter((i) => i.status !== false)

    const requiresMfa = activeRoles?.some((role) => role.requireMfa === true) === true
    const hasSuper = activeRoles?.some((role) => role.isSuper === true) === true

    const payload: IWalnutAdminAccessTokenPayload = {
      userId,
      // 实体列可空（user_name nullable），token 契约要 string —— Mongo 版运行时同样可能
      // 带 null，这里只做类型收窄不改行为
      userName: userName as string,
      roleIds: activeRoles?.map((i) => i.id) || [],
      roleNames: activeRoles?.map((i) => i.roleName.toString()) || [],
      currentRole: currentRole ?? null,
      roleMode,
      // 无当前角色 / junction 里查不到时按空串（AT 契约是 string；语义同「无当前角色」）
      currentRoleName: activeRoles?.find((i) => i.id === currentRole)?.roleName ?? '',
      // 端类型由签发点传入；isSuper 只是客户端导航提示（服务端授权仍按实时 flags）
      ...(clientType !== undefined ? { ct: clientType } : {}),
      isSuper: hasSuper,
      mfaSetup,
      mfaVerified: isTrusted,
    }

    Object.defineProperty(payload, WALNUT_ADMIN_AT_ROLE_FLAGS, {
      value: { requiresMfa, hasSuper },
      enumerable: true,
      configurable: true,
    })

    return payload
  }

  /**
   * @description verify access token（F-02：验签名 + 过期，替代 decodeAccessToken 的
   * 只解码不验签）。与 HTTP 侧 passport-jwt strategy 同口径：同一把 access secret、ignoreExpiration: false。任何校验失败（伪造签名 / 过期 / 格式错误）一律返回 null，不抛出 —— socket 握手侧据此 next(new Error)。
   * 会话键存在性检查**不在本 lib**（组装点在 app 的 socket.middleware，注入 auth lib 的 AuthSessionService —— libs/token 不反向 import 上层，分层红线）。
   */
  async verifyAccessToken(token: string): Promise<IWalnutAdminAccessTokenPayload | null> {
    // 2A：按 header `kid` 选 key。unknown → null（不回落 current，不抛错）；
    // missing kid → current key（两阶段上线窗口的老 token）。
    const resolution = this.keyRingService.resolveAccessTokenKey(token)

    if (resolution.key === null) {
      return null
    }

    try {
      return await this.jwtService.verifyAsync<IWalnutAdminAccessTokenPayload>(token, {
        secret: resolution.key.secret,
        ignoreExpiration: false,
        // 与 HTTP 侧 passport-jwt strategy 同口径：对称密钥必须钉死算法，
        // 否则验签算法由 token header 的 `alg` 决定（算法降级 / alg 失控）。
        algorithms: ['HS256'],
      })
    } catch (error) {
      this.logger.warn(error)
      return null
    }
  }

  /**
   * @description decode access token
   */
  async decodeAccessToken(token: string): Promise<IWalnutAdminAccessTokenPayload | null> {
    try {
      return await this.jwtService.decode(token)
    } catch (error) {
      this.logger.error(error)
      return null
    }
  }
}
