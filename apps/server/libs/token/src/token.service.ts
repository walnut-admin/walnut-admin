import type { IWalnutAdminTokenTtl } from '@walnut-server/cache'
import type { IWalnutAdminAccessTokenPayloadInput } from './access-token-payload.types'
import { Injectable, Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { JwtService } from '@nestjs/jwt'
import { WalnutAdminConstAppTokenKey } from '@walnut-server/const/app/token'
import { RoleType } from '@walnut/contract'
import { nanoid } from 'nanoid'

// implements 是端口绑定的编译期守护（对齐批 1 AppErrorService 的先例）：两个 TTL getter
// 任一改名，这里立刻红，而不是等 useExisting 别名在运行期解析出 undefined
@Injectable()
export class AppTokenService implements IWalnutAdminTokenTtl {
  private readonly logger = new Logger(AppTokenService.name)

  constructor(
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
  ) {}

  /**
   * @description generate token jti
   */
  async generateJTI() {
    return nanoid(24)
  }

  /**
   * @description get access token secret
   */
  private getAccessTokenSecret() {
    return this.configService.get<string>('jwt.access.secret')!
  }

  /**
   * @description get access token expire seconds
   */
  getAccessTokenExpireSeconds() {
    return this.configService.get<number>('jwt.access.expire')!
  }

  /**
   * @description get refresh token secret
   */
  private getRefreshTokenSecret() {
    return this.configService.get<string>('jwt.refresh.secret')!
  }

  /**
   * @description get refresh token expire seconds
   */
  getRefreshTokenExpireSeconds() {
    return this.configService.get<number>('jwt.refresh.expire')!
  }

  /**
   * @description generate simple jwt refresh token with jti sign
   *
   * P1-2：签发时把 realm / clientType 写入 RT claims（与 RT 行 `client_type` 双源
   * 校验）；旧调用方不传时保持 `{ jti, sid }` 形态（滚动升级兼容）。
   */
  async generateJwtRefreshToken(
    jti: string,
    sid: string,
    claims?: { realm?: string; ct?: string },
  ) {
    return this.jwtService.signAsync(
      {
        jti,
        sid,
        ...(claims?.realm !== undefined && claims.realm !== '' ? { realm: claims.realm } : {}),
        ...(claims?.ct !== undefined && claims.ct !== '' ? { ct: claims.ct } : {}),
      },
      {
        secret: this.getRefreshTokenSecret(),
        expiresIn: `${this.getRefreshTokenExpireSeconds()}s`,
      },
    )
  }

  /**
   * @description get access token
   */
  async generateJwtAccessToken(payload: IWalnutAdminAccessTokenPayload) {
    return this.jwtService.signAsync(
      Object.assign(payload, { key: WalnutAdminConstAppTokenKey.ACCESS }),
      {
        secret: this.getAccessTokenSecret(),
        expiresIn: `${this.getAccessTokenExpireSeconds()}s`,
      },
    )
  }

  /**
   * @description get access token payload
   * （B7a：入参从 Mongo document 换成 PG 实体 + junction 组装的 roles_list）
   * （批 4：入参收窄为 lib 内的结构类型 IWalnutAdminAccessTokenPayloadInput ——
   * app 的 SysUserEntity / ISysUserPopulated 结构上天然满足，调用点由 tsc 守护）
   */
  async getJwtAccessTokenPayload(
    user: IWalnutAdminAccessTokenPayloadInput,
    { isTrusted, clientType }: { isTrusted: boolean; clientType?: string },
  ): Promise<IWalnutAdminAccessTokenPayload> {
    const { id, roles_list, userName, currentRole, roleMode, mfaSetup, realm } = user

    const userId = id

    // P2（安全复审）：停用角色不进 AT 快照 —— `checkUserAndRoleStatus` 已拒绝「当前角色
    // 停用 / COMBINE 全停用」的登录；这里再过滤成员集合里其它停用角色，避免
    // `@HasRole(DEVELOPER)` 命中一个已停用的 developer 成员。
    const activeRoles = roles_list?.filter((i) => i.status !== false)

    return {
      userId,
      // 实体列可空（user_name nullable），token 契约要 string —— Mongo 版运行时同样可能
      // 带 null，这里只做类型收窄不改行为
      userName: userName as string,
      roleIds: activeRoles?.map((i) => i.id) || [],
      roleNames: activeRoles?.map((i) => i.roleName.toString()) as RoleType[],
      currentRole: currentRole as string,
      roleMode,
      currentRoleName: activeRoles?.find((i) => i.id === currentRole)?.roleName as RoleType,
      // P1-1/P1-2：账号域始终取用户实体（权威），端类型由签发点传入
      realm: (realm as IWalnutAdminAccessTokenPayload['realm']) ?? 'admin',
      ...(clientType !== undefined && clientType !== ''
        ? { ct: clientType as IWalnutAdminAccessTokenPayload['ct'] }
        : {}),
      mfaSetup,
      mfaVerified: isTrusted,
    }
  }

  /**
   * @description verify access token（F-02：验签名 + 过期，替代 decodeAccessToken 的
   * 只解码不验签）。与 HTTP 侧 passport-jwt strategy 同口径：同一把 access secret、
   * ignoreExpiration: false。任何校验失败（伪造签名 / 过期 / 格式错误）一律返回
   * null，不抛出 —— socket 握手侧据此 next(new Error)。
   * 会话键存在性检查**不在本 lib**（组装点在 app 的 socket.middleware，注入 auth lib
   * 的 AuthSessionService —— libs/token 不反向 import 上层，分层红线）。
   */
  async verifyAccessToken(token: string): Promise<IWalnutAdminAccessTokenPayload | null> {
    try {
      return await this.jwtService.verifyAsync<IWalnutAdminAccessTokenPayload>(token, {
        secret: this.getAccessTokenSecret(),
        ignoreExpiration: false,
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
