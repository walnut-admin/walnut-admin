import type { SysUserEntity } from '@walnut-server/identity'
import type { IWalnutAdminRealm } from '@walnut/contract'
import type { EntityManager } from 'typeorm'
import type { IAuthLoginAttemptGuard } from '../../../auth.ports'
import type { IWalnutAdminClientContext } from '../../client/client-context'
import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import * as opaque from '@serenity-kit/opaque'
import {
  AppTechCacheAuthzService,
  AppTechCacheOpaqueService,
  IOpaqueCacheScope,
} from '@walnut-server/cache'
import { WalnutAdminConstAppEnv } from '@walnut-server/const/app/env'
import { WalnutAdminExceptionInvalidCredential } from '@walnut-server/exceptions/business/auth'
import {
  isLoginIdentityUsable,
  isOpaquePasswordMetadataCompatible,
  SysUserIdentityRepositoryService,
  SysUserIdentitySharedService,
  SysUserRepositoryService,
} from '@walnut-server/identity'
import { OPAQUE_IDENTITY_FORMAT } from '@walnut/contract/identity'
import isNil from 'lodash/isNil.js'
import { WALNUT_ADMIN_AUTH_LOGIN_ATTEMPT_GUARD } from '../../../auth.ports'
import { digestLogIdentifier } from '../../shared/log-privacy'
import { AuthSharedService } from '../../shared/shared.service'
import { attachOpaqueAuditMeta, opaqueAuditIdentifier } from '../shared/opaque.audit'

/**
 * 不存在的用户也要走一次 identity 读腿（等时）—— 查一个恒不存在的 userId。
 * nil uuid（全 0）在 PG 里是合法 uuid 值，且 sys_user.id 是 gen_random_uuid 生成的，
 * 永远不会与它相撞。
 */
const OPAQUE_DUMMY_USER_ID = '00000000-0000-0000-0000-000000000000'

/** 统一写入口令身份行的规范 metadata（所有写腿共用；旧 admin 行 `{}` 仍兼容读） */
export const OPAQUE_PASSWORD_IDENTITY_METADATA = Object.freeze({
  format: OPAQUE_IDENTITY_FORMAT,
  algo: 'opaque',
  version: 1,
})

/** `startLogin` 旧入口的可选限制（过渡别名只服务 admin realm；新统一入口不传） */
export interface IAuthOpaqueStartLoginOptions {
  allowedRealms?: readonly IWalnutAdminRealm[]
  /** 非生产 `meta.hint`（默认开启；统一新入口可关闭） */
  includeHint?: boolean
}

/** 已解析用户的统一 start 输入（新 `AuthOpaqueLoginService` 使用） */
export interface IAuthOpaqueResolvedStartLoginInput {
  user: SysUserEntity | null
  /** Redis SERVER_STATE 键里的标识（真实用户 = canonical userName；假路径 = 摘要） */
  cacheIdentifier: string
  /** OPAQUE `server.startLogin` 的 userIdentifier / identifiers.client（默认同 cacheIdentifier） */
  userIdentifier?: string
  /** 日志 / hint 使用的标识（默认同 userIdentifier） */
  logIdentifier?: string
  startLoginRequest: string
  deviceId: string
  em: EntityManager
  scope?: IOpaqueCacheScope
  includeHint?: boolean
}

/**
 * `startLogin` 的失败分类：只用于 server 日志与非生产环境的 `meta.hint`，响应语义
 * （HTTP 401 / 40103）与匿名调用者看到的文案不变 —— 不重新打开用户枚举面。
 * - `credential-format-stale`：value 解不开（旧明文行 / 换过 `USER_ID_ENCRYPTION_KEY`），
 * 当前唯一会让登录静默变砖的确定性原因；
 * - `credential-handshake-undefined`：OPAQUE 未产出 loginResponse（wasm 边界防御）；
 * - `credential-opaque-incompatible`：value 可解但 OPAQUE 不认（记录损坏 / serverSetup 不兼容）；
 * - `credential-missing` / `user-not-found`：无 password 身份行 / 用户不存在（不附提示）；
 * - `client-request-invalid` / `cache-write-failed`：与凭证无关的输入 / 基建失败。
 */
const OPAQUE_LOGIN_FAILURE = {
  CREDENTIAL_FORMAT_STALE: 'credential-format-stale',
  /** password identity 是 legacy app-password-v1 / 未知显式格式：视为需重置，不按 OPAQUE 读 */
  CREDENTIAL_FORMAT_UNSUPPORTED: 'credential-format-unsupported',
  CREDENTIAL_HANDSHAKE_UNDEFINED: 'credential-handshake-undefined',
  CREDENTIAL_OPAQUE_INCOMPATIBLE: 'credential-opaque-incompatible',
  CREDENTIAL_MISSING: 'credential-missing',
  /** password identity 存在但 `status=false` / `verified=false`（BE-06 统一禁用判据） */
  CREDENTIAL_UNUSABLE: 'credential-unusable',
  USER_NOT_FOUND: 'user-not-found',
  CLIENT_REQUEST_INVALID: 'client-request-invalid',
  CACHE_WRITE_FAILED: 'cache-write-failed',
} as const

type OpaqueLoginFailureReason = (typeof OPAQUE_LOGIN_FAILURE)[keyof typeof OPAQUE_LOGIN_FAILURE]

/** 需要给出「修复命令」的凭证类失败（都是重跑 `db:seed:pg --admin` 能解决的） */
const SEEDABLE_CREDENTIAL_FAILURES: ReadonlySet<OpaqueLoginFailureReason> = new Set([
  OPAQUE_LOGIN_FAILURE.CREDENTIAL_FORMAT_STALE,
  OPAQUE_LOGIN_FAILURE.CREDENTIAL_HANDSHAKE_UNDEFINED,
  OPAQUE_LOGIN_FAILURE.CREDENTIAL_OPAQUE_INCOMPATIBLE,
  OPAQUE_LOGIN_FAILURE.CREDENTIAL_MISSING,
])

/**
 * OPAQUE (Oblivious Pseudorandom Function) authentication service
 * Implements password-authenticated key exchange protocol that never exposes passwords to the server
 */
@Injectable()
export class AuthOpaqueCoreService implements OnModuleInit {
  /**
   * Server setup parameter for OPAQUE protocol
   * This is a long-term server secret used for all OPAQUE operations
   */
  private readonly serverSetup: string

  /**
   * Application name used for OPAQUE identifier
   * This helps distinguish between different applications using OPAQUE
   */
  private readonly appName: string

  private readonly logger = new Logger(AuthOpaqueCoreService.name)

  getAppName() {
    return this.appName
  }

  getServerSetup() {
    return this.serverSetup
  }

  /**
   * OPAQUE `server.startLogin` 的可替换接缝：生产恒为真实协议实现。
   * `@serenity-kit/opaque` 的 server 对象被 freeze，`vi.spyOn` 不可用；而
   * `isolate: false` 下模块级 mock 会跨文件泄漏 —— 单测用子类覆盖本方法。
   */
  protected opaqueServerStartLogin(
    args: Parameters<typeof opaque.server.startLogin>[0],
  ): ReturnType<typeof opaque.server.startLogin> {
    return opaque.server.startLogin(args)
  }

  constructor(
    private readonly opaqueCacheService: AppTechCacheOpaqueService,

    private readonly configService: ConfigService,
    private readonly authSharedService: AuthSharedService,
    private readonly userRepo: SysUserRepositoryService,
    private readonly userIdentityRepo: SysUserIdentityRepositoryService,
    private readonly userIdentitySharedService: SysUserIdentitySharedService,
    private readonly cacheAuthzService: AppTechCacheAuthzService,
    @Inject(WALNUT_ADMIN_AUTH_LOGIN_ATTEMPT_GUARD)
    private readonly loginAttemptGuard: IAuthLoginAttemptGuard,
  ) {
    // Initialize server setup with a fixed value
    // this.serverSetup = opaque.server.createSetup
    this.serverSetup = this.configService.get('jwt.opaque.secret') as string

    // Initialize application name with a fixed value
    this.appName = this.configService.get('app.name') as string
  }

  /**
   * OPAQUE wasm 就绪接缝（`@serenity-kit/opaque` 的 `ready` Promise）。
   * 生产路径恒为真实 `opaque.ready`；单测用子类覆盖以断言 `onModuleInit` 确实**等待**它
   * （而不是只发起一次不 await 的调用）。
   */
  protected async opaqueReady(): Promise<void> {
    await opaque.ready
  }

  /**
   * 冷启动首请求竞态收口。
   * 此前服务端从未 await 过 `opaque.ready` —— 协议可用性靠「模块加载到首个请求」的时间差
   * 兜着，理论上首个请求可能摸到尚未就绪的 wasm。改在 Nest 生命周期里显式等一次：
   * `ready` 是幂等 Promise，重复 await 无成本；后续所有协议调用都发生在就绪之后。
   */
  async onModuleInit(): Promise<void> {
    await this.opaqueReady()
  }

  /**
   * Start the OPAQUE login flow (Step 1 of 2) —— server 生成 loginResponse。
   * 读腿走 PG `em`（ctx.em）；用户不存在 / 无口令凭据时不提前返回（见方法内注释）。
   * `scope`：锁屏兜底复用本方法，`SERVER_STATE` 必须与登录流分命名空间。
   * `options.allowedRealms`：过渡兼容别名只服务 admin realm；不匹配按不可用处理。
   */
  async startLogin(
    userName: string,
    startLoginRequest: string,
    deviceId: string,
    em: EntityManager,
    scope: IOpaqueCacheScope = 'login',
    options: IAuthOpaqueStartLoginOptions = {},
  ) {
    // S3-3：identifier 锁定只在 finish 腿做硬拒绝；start 只做 handshake、不验凭据，
    // 仍靠专用 throttle（10/60s）压速率 —— 否则攻击者可用 start 把账号锁死。
    let user = await this.userRepo.findUserByUserName(userName, em)

    if (
      user !== null &&
      options.allowedRealms !== undefined &&
      !options.allowedRealms.includes(user.realm)
    ) {
      // 兼容别名只允许 admin realm：跨域账号按不存在处理（等时假计算 + 40103）
      user = null
    }

    return this.startLoginInternal({
      user,
      cacheIdentifier: userName,
      userIdentifier: userName,
      logIdentifier: userName,
      startLoginRequest,
      deviceId,
      em,
      scope,
      includeHint: options.includeHint ?? true,
    })
  }

  /**
   * 统一 OPAQUE 登录 start（调用方已解析出账号或明确未解析）：
   * - 真实用户：canonical userName 作为 Redis key / OPAQUE identifier；
   * - 未解析 / 不可用：`cacheIdentifier` 用调用方传入的摘要，仍跑等时假计算并写等量 state。
   */
  async startLoginResolved(input: IAuthOpaqueResolvedStartLoginInput): Promise<string> {
    return this.startLoginInternal({
      user: input.user,
      cacheIdentifier: input.cacheIdentifier,
      userIdentifier: input.userIdentifier ?? input.cacheIdentifier,
      logIdentifier: input.logIdentifier ?? input.userIdentifier ?? input.cacheIdentifier,
      startLoginRequest: input.startLoginRequest,
      deviceId: input.deviceId,
      em: input.em,
      scope: input.scope ?? 'login',
      includeHint: input.includeHint ?? false,
    })
  }

  private async startLoginInternal(input: {
    user: SysUserEntity | null
    cacheIdentifier: string
    userIdentifier: string
    logIdentifier: string
    startLoginRequest: string
    deviceId: string
    em: EntityManager
    scope: IOpaqueCacheScope
    includeHint: boolean
  }): Promise<string> {
    const { user, cacheIdentifier, userIdentifier, logIdentifier, includeHint } = input

    // 用户枚举等时化：不存在用户也走同一条 OPAQUE 计算与 Redis 写，统一 40103。
    // 单次查询同时取 `value` / `status` / `verified`（BE-06：禁用身份不可登录）。
    const passwordIdentityRow =
      user === null
        ? await this.userIdentityRepo.findByUserIdTypeAndPurposeWithValue(
            OPAQUE_DUMMY_USER_ID,
            'password',
            'login',
            input.em,
          )
        : await this.userIdentityRepo.findByUserIdTypeAndPurposeWithValue(
            user.id,
            'password',
            'login',
            input.em,
          )
    const encryptedPasswordIdentity = passwordIdentityRow?.value ?? null

    const auditBase = (countTowardsIdentifierLock = false) => ({
      realm: user?.realm,
      userId: user?.id,
      userName: user?.userName ?? undefined,
      identifier: opaqueAuditIdentifier(logIdentifier, user?.realm),
      countTowardsIdentifierLock,
    })
    const hintPayload = (reason: OpaqueLoginFailureReason) =>
      includeHint ? this.buildCredentialHintPayload(logIdentifier, reason) : undefined

    let passwordIdentity: string | null = null
    let loginResponse: string | undefined
    /** 已识别出的凭证类失败（在等量计算**之前**判定，但**不提前返回**） */
    let credentialFailure: OpaqueLoginFailureReason | null = null
    let credentialFailureDetail: string | undefined
    let opaqueComputed = false

    try {
      // password 身份的 value 是 AES-GCM 密文，交给 opaque 前先解密。解密失败与
      // 「凭据无效」同义，但不在此时 throw —— 等量计算与缓存写照跑，避免让
      // 「凭证陈旧」与「用户不存在」在时序上可区分，最后统一 40103。
      if (isNil(encryptedPasswordIdentity)) {
        credentialFailure =
          user === null
            ? OPAQUE_LOGIN_FAILURE.USER_NOT_FOUND
            : OPAQUE_LOGIN_FAILURE.CREDENTIAL_MISSING
      } else if (!isOpaquePasswordMetadataCompatible(passwordIdentityRow?.metadata)) {
        // legacy app-password-v1 / 未知显式 format：绝不按 OPAQUE 解析/读取；
        // 仍走 fake 等时计算 + 等量 state 写，最后统一 40103（视为需重置口令）。
        credentialFailure = OPAQUE_LOGIN_FAILURE.CREDENTIAL_FORMAT_UNSUPPORTED
      } else {
        try {
          passwordIdentity = this.userIdentitySharedService.decryptValue(encryptedPasswordIdentity)
        } catch (error) {
          credentialFailure = OPAQUE_LOGIN_FAILURE.CREDENTIAL_FORMAT_STALE
          credentialFailureDetail = error instanceof Error ? error.message : String(error)
        }

        // BE-06：password identity 的 status / verified 是统一登录判据；
        // 不可用时仍跑完整等量 OPAQUE 计算（不提前返回，避免时序/枚举），最后统一 40103。
        if (
          credentialFailure === null &&
          !isLoginIdentityUsable(passwordIdentityRow, { requireVerified: true })
        ) {
          credentialFailure = OPAQUE_LOGIN_FAILURE.CREDENTIAL_UNUSABLE
        }
      }

      // Server creates login response using stored registration record（null ⇒ fake record）
      // 经由可替换接缝调用（见 opaqueServerStartLogin 的注释）
      const { loginResponse: computedLoginResponse, serverLoginState } =
        this.opaqueServerStartLogin({
          userIdentifier,
          registrationRecord: passwordIdentity,
          serverSetup: this.getServerSetup(),
          startLoginRequest: input.startLoginRequest,
          identifiers: {
            client: user?.userName ?? userIdentifier,
            server: this.getAppName(),
          },
        })

      opaqueComputed = true
      loginResponse = computedLoginResponse

      // Cache server login state temporarily (30 seconds TTL)
      // This state is needed to complete the login in the next step
      // 假计算路径同样写这一条，保持 Redis 写次数一致）
      await this.opaqueCacheService.setOpaqueServerStateCache(
        cacheIdentifier,
        input.deviceId,
        serverLoginState,
        input.scope,
      )
    } catch (error: any) {
      // OPAQUE 计算 / 缓存写本身失败。分类只影响日志与（非生产）提示，响应仍是 40103。
      const reason: OpaqueLoginFailureReason = opaqueComputed
        ? OPAQUE_LOGIN_FAILURE.CACHE_WRITE_FAILED
        : passwordIdentity === null
          ? OPAQUE_LOGIN_FAILURE.CLIENT_REQUEST_INVALID
          : OPAQUE_LOGIN_FAILURE.CREDENTIAL_OPAQUE_INCOMPATIBLE
      const detail = error instanceof Error ? error.message : String(error)

      if (reason === OPAQUE_LOGIN_FAILURE.CREDENTIAL_OPAQUE_INCOMPATIBLE) {
        this.warnCredentialProblem(logIdentifier, reason, detail)
      } else {
        this.logger.error(
          `OPAQUE login start failed, userName: ${digestLogIdentifier(logIdentifier)}, reason: ${reason}, error: ${detail}`,
        )
      }

      throw attachOpaqueAuditMeta(
        new WalnutAdminExceptionInvalidCredential(hintPayload(reason)),
        auditBase(),
      )
    }

    // 失败判定必须留在等量计算与等量写之后（提前到这里侧信道就回来了）
    if (user === null) {
      // 拼错用户名不值得刷 warn，也**不附 hint**：开发环境同样不把「账号是否存在」
      // 变成可行动信息（枚举红线）。
      throw attachOpaqueAuditMeta(new WalnutAdminExceptionInvalidCredential(), auditBase())
    }

    // OPAQUE 没产出 loginResponse（类型上不可达，防御 wasm 边界）—— 与「握手 undefined」
    // （identifiers 旧口径在客户端的表现）归为一类。
    if (typeof loginResponse !== 'string' || loginResponse.length === 0) {
      const reason = credentialFailure ?? OPAQUE_LOGIN_FAILURE.CREDENTIAL_HANDSHAKE_UNDEFINED
      this.warnCredentialProblem(logIdentifier, reason, credentialFailureDetail)
      throw attachOpaqueAuditMeta(
        new WalnutAdminExceptionInvalidCredential(hintPayload(reason)),
        auditBase(),
      )
    }

    if (credentialFailure !== null || isNil(passwordIdentity)) {
      const reason = credentialFailure ?? OPAQUE_LOGIN_FAILURE.CREDENTIAL_MISSING
      this.warnCredentialProblem(logIdentifier, reason, credentialFailureDetail)
      throw attachOpaqueAuditMeta(
        new WalnutAdminExceptionInvalidCredential(hintPayload(reason)),
        auditBase(),
      )
    }

    // Return login response to be sent back to client
    return loginResponse
  }

  /**
   * 凭证类失败的 warn（方案 a：可行动，只落服务端日志）：不含口令/密文；
   * userName 只留摘要、修复命令用 `<userName>` 占位 —— 可执行文案只在非生产
   * `meta.hint` 响应里，不落盘。
   */
  private warnCredentialProblem(
    userName: string,
    reason: OpaqueLoginFailureReason,
    detail?: string,
  ): void {
    const fix =
      reason === OPAQUE_LOGIN_FAILURE.CREDENTIAL_FORMAT_UNSUPPORTED
        ? '旧格式口令已硬切，请通过 OTP 重置 / 设置口令'
        : 'pnpm walnut db:seed:pg --admin <userName> --password <新口令>'
    const detailPart = detail === undefined || detail === '' ? '' : `, detail: ${detail}`
    this.logger.warn(
      `OPAQUE login start rejected, userName: ${digestLogIdentifier(userName)}, reason: ${reason}${detailPart}` +
        ` —— 该账号的口令凭据在本环境不可用，修复：${fix}`,
    )
  }

  /**
   * 非生产环境（development / stage）才附带的 `meta` 提示。生产环境返回 undefined，
   * 响应壳与改动前逐字节一致（JSON 序列化会丢掉 undefined 的 meta）。
   * 判断走 ConfigService（`NODE_ENV`），不用 `libs/const` 的模块求值常量 —— 后者在
   * 单测 / 多进程装配里不可注入，而这里需要按环境分别断言。
   */
  private buildCredentialHintPayload(
    userName: string,
    reason: OpaqueLoginFailureReason,
  ): { meta: Record<string, string> } | undefined {
    const env = this.configService.get<string>('NODE_ENV')
    const isNonProduction =
      env === WalnutAdminConstAppEnv.DEV || env === WalnutAdminConstAppEnv.STAGE
    if (!isNonProduction || !SEEDABLE_CREDENTIAL_FAILURES.has(reason)) return undefined

    const fix = `pnpm walnut db:seed:pg --admin ${userName} --password <新口令>`
    const explanations: Record<typeof reason, string> = {
      [OPAQUE_LOGIN_FAILURE.CREDENTIAL_FORMAT_STALE]:
        '口令凭据格式陈旧（旧明文行或换过 USER_ID_ENCRYPTION_KEY），当前登录链无法解密',
      [OPAQUE_LOGIN_FAILURE.CREDENTIAL_FORMAT_UNSUPPORTED]:
        '该账号的口令凭据是已停用的旧格式（如 app-password-v1），不再按 OPAQUE 读取；请通过 OTP 重置 / 设置口令',
      [OPAQUE_LOGIN_FAILURE.CREDENTIAL_HANDSHAKE_UNDEFINED]:
        '口令凭据与当前 OPAQUE 协议参数不兼容（identifiers / AUTH_OPAQUE_SECRET 口径变化）',
      [OPAQUE_LOGIN_FAILURE.CREDENTIAL_OPAQUE_INCOMPATIBLE]:
        '口令凭据记录无法被当前 OPAQUE 参数解析',
      [OPAQUE_LOGIN_FAILURE.CREDENTIAL_MISSING]: '该账号没有可用的 password 身份行',
      [OPAQUE_LOGIN_FAILURE.CREDENTIAL_UNUSABLE]:
        '该账号的 password 身份已停用或未验证（status/verified 不满足登录条件）',
      [OPAQUE_LOGIN_FAILURE.USER_NOT_FOUND]: '',
      [OPAQUE_LOGIN_FAILURE.CLIENT_REQUEST_INVALID]: '',
      [OPAQUE_LOGIN_FAILURE.CACHE_WRITE_FAILED]: '',
    }

    return {
      meta: {
        reason,
        hint: `${explanations[reason]}；本次登录必然 40103。修复：${fix}`,
      },
    }
  }

  /**
   * Finalize the login process and generate authentication tokens
   * This is called after successful OPAQUE validation to issue JWT tokens
   * refresh 写腿迁 PG —— 事务句柄改 em，controller 传 ctx.em）
   */
  async finishLogin(
    payload: IWalnutAdminAccessTokenPayload,
    deviceId: string,
    em?: EntityManager,
    clientContext?: IWalnutAdminClientContext,
  ) {
    try {
      // Retrieve the session key established during OPAQUE validation
      const sessionKey = await this.opaqueCacheService.getOpaqueSessionKeyCache(
        payload.userName,
        deviceId,
      )

      if (isNil(sessionKey)) {
        throw new WalnutAdminExceptionInvalidCredential()
      }

      // Generate final authentication tokens with the OPAQUE-derived session key
      return await this.authSharedService.generateAuthTokens(
        payload,
        deviceId,
        em,
        sessionKey,
        clientContext,
      )
    } finally {
      // Clean up cached session key after token generation
      await this.opaqueCacheService.delOpaqueSessionKeyCache(payload.userName, deviceId)
    }
  }

  /**
   * L1：锁屏兜底验证的**验证核**（不签发 token）。与 `AuthOpaqueUserService.validateOpaqueUser` 走同一套 `opaque.server.finishLogin`
   * （密码学部分零新代码），区别只有三点：1. `scope='unlock'` —— 读锁屏兜底流的 `SERVER_STATE` 命名空间；2. **不**缓存 session key、**不**生成 AT/RT、**不**建会话（规避 DuplicateSignIn，
   * 见设计稿 §4.2）；调用方拿到 `userId` 后直接走解锁执行腿；3. 返回值只有身份，供 controller 做 `verified.userId === token.userId` 断言
   * （防止「用 A 的登录口令解 B 的锁」）。失败一律 40103（与登录同码，不区分「用户不存在 / 无口令凭据 / 口令错」）。
   */
  async verifyLoginForUnlock(
    userName: string,
    finishLoginRequest: string,
    deviceId: string,
    em: EntityManager,
    scope: IOpaqueCacheScope = 'unlock',
  ): Promise<{ userId: string }> {
    return this.verifyLoginProof(userName, finishLoginRequest, deviceId, em, scope)
  }

  /**
   * 敏感口令操作前的「旧口令再认证」核。与 `verifyLoginForUnlock` 完全同一套 `opaque.server.finishLogin`（密码学部分零新代码）：
   * 读指定 scope 的 `SERVER_STATE` → 验 finish → 返回 userId；**不签发 token、不建会话**。
   * 调用方拿 userId 与当前 AT 的 userId 比对后，发放短 TTL 的一次性 reauth ticket。
   * 失败一律 40103（与登录同码，不区分「用户不存在 / 无口令凭据 / 口令错」）。
   */
  async verifyLoginProof(
    userName: string,
    finishLoginRequest: string,
    deviceId: string,
    em: EntityManager,
    scope: IOpaqueCacheScope,
  ): Promise<{ userId: string }> {
    // 1. Retrieve cached server login state（缺失 = start 未执行 / 已过期 / 已被消费）
    const serverLoginState = await this.opaqueCacheService.getOpaqueServerStateCache(
      userName,
      deviceId,
      scope,
    )
    if (isNil(serverLoginState)) {
      throw new WalnutAdminExceptionInvalidCredential()
    }

    // 2. 用户必须在（登录口令挂在这张用户上）
    const user = await this.userRepo.findUserByUserName(userName, em)
    if (!user) {
      throw new WalnutAdminExceptionInvalidCredential()
    }

    // BE-06：再认证 / 锁屏兜底同样遵守统一身份状态判据（禁用 / 未验证口令行不可用）；
    // legacy app-password / 未知显式 format 也一律不可用（不尝试按 OPAQUE 读取）。
    const passwordRow = await this.userIdentityRepo.findByUserIdTypeAndPurpose(
      user.id,
      'password',
      'login',
      em,
    )
    if (
      !isLoginIdentityUsable(passwordRow, { requireVerified: true }) ||
      !isOpaquePasswordMetadataCompatible(passwordRow?.metadata)
    ) {
      throw new WalnutAdminExceptionInvalidCredential()
    }

    try {
      // 3. Server completes login verification（口令错误 / 畸形 finish 都抛）
      opaque.server.finishLogin({
        finishLoginRequest,
        serverLoginState,
        identifiers: {
          client: user.userName!,
          server: this.getAppName(),
        },
      })

      return { userId: user.id }
    } catch (error: any) {
      this.logger.error(
        `OPAQUE login proof failed, userName: ${digestLogIdentifier(userName)}, error: ${error}`,
      )
      throw new WalnutAdminExceptionInvalidCredential()
    } finally {
      // 4. 单次消费：成功失败都清（与登录 finish 的 finally 同口径）
      await this.opaqueCacheService.delOpaqueServerStateCache(userName, deviceId, scope)
    }
  }

  /**
   * Start user registration process（语义 = 已登录用户补挂/替换口令）
   * 不再做 userName 存在性检查 —— 登录态用户的 userName 必然存在，旧「新用户注册」
   * 查重让端点恒 40001。注册响应只依赖 userName 作为 OPAQUE identifier，不落库。
   */
  async startRegister(userName: string, registrationRequest: string) {
    try {
      const { registrationResponse } = opaque.server.createRegistrationResponse({
        userIdentifier: userName,
        registrationRequest,
        serverSetup: this.getServerSetup(),
      })

      return registrationResponse
    } catch (error) {
      this.logger.error(
        `OPAQUE registration start failed, userName: ${digestLogIdentifier(userName)}`,
        error,
      )
      throw new WalnutAdminExceptionInvalidCredential()
    }
  }

  /**
   * 唯一的口令身份写腿（admin / app / 注册 / 改密 / 忘记重置 / 管理端改密共用）：
   * 一律写 `metadata.format='opaque-v1'`（algo=opaque, version=1）。
   */
  async writeOpaquePasswordIdentity(
    userId: string,
    registrationRecord: string,
    em?: EntityManager,
  ) {
    await this.userIdentityRepo.upsertIdentity(
      {
        userId,
        type: 'password',
        purpose: 'login',
        value: this.userIdentitySharedService.encryptValue(registrationRecord),
        valueHash: this.userIdentitySharedService.generateValueHash(registrationRecord),
        maskedValue: '********',
        verified: true,
        verifiedAt: new Date(),
        isPrimary: true,
        status: true,
        metadata: { ...OPAQUE_PASSWORD_IDENTITY_METADATA },
      },
      em,
    )
  }

  /**
   * Finish user registration process
   * 按当前登录用户的 `userId` **upsert** password identity：存在即替换 value/valueHash
   * （补挂口令的同义操作），不存在则建 —— 不再按 userName 查重抛 DataExists，也不新建用户。
   * 并发补挂由 `(user_id, type, purpose)` 唯一索引 + ON CONFLICT 原子收敛。
   */
  async finishRegister(userId: string, newPassword: string, em?: EntityManager) {
    try {
      // ①：password 身份不再裸存 registrationRecord —— value 走 AES-GCM
      // （AAD `sys_user_identity`）、valueHash 走盐化 HMAC，与 email/phone 身份同口径；
      // 读腿在 startLogin 解密。写 metadata 规范格式 opaque-v1。
      await this.writeOpaquePasswordIdentity(userId, newPassword, em)

      this.logger.log(`Password credential upserted for userId: ${userId}`)

      // 口令被设置/替换 ⇒ 授权版本 +1（旧 AT 下一次请求即 40120）。
      // 该端点是登录态补挂口令、不触发全端下线（再收口），版本号先把旧 AT 作废。
      await this.cacheAuthzService.bumpVersion(userId)

      return true
    } catch (error) {
      this.logger.error(`OPAQUE registration finish failed, userId: ${userId}`, error)
      throw new WalnutAdminExceptionInvalidCredential()
    }
  }

  /**
   * Start password change process —— 生成新口令的 registrationResponse。
   * 按 userId 定位账号（改名 / 旧名复用不能落到别人账号）；userIdentifier 仍取当前 userName。
   */
  async startChangePassword(userId: string, registrationRequest: string) {
    // 按 userId 定位（改名 / 旧名复用都不能改变目标账号）
    const user = await this.userRepo.findUserByUserId(userId)
    if (!user) {
      throw new WalnutAdminExceptionInvalidCredential()
    }

    const userName = user.userName!

    try {
      const { registrationResponse } = opaque.server.createRegistrationResponse({
        userIdentifier: userName,
        registrationRequest,
        serverSetup: this.getServerSetup(),
      })

      return registrationResponse
    } catch (error: any) {
      this.logger.error(`OPAQUE change password start failed, userId: ${userId}, error: ${error}`)
      throw new WalnutAdminExceptionInvalidCredential()
    }
  }

  /**
   * Finish password change process：按 userId upsert password identity（无口令则建行）。
   * 修复前 update 未命中仍返回 true（无口令用户改密静默 no-op）；并发靠
   * `(user_id, type, purpose)` 唯一索引 + ON CONFLICT 收敛。`em` 为 PG 事务句柄。
   */
  async finishChangePassword(userId: string, newPassword: string, em: EntityManager) {
    const user = await this.userRepo.findUserByUserId(userId, em)
    if (!user) {
      throw new WalnutAdminExceptionInvalidCredential()
    }

    try {
      // Upsert password identity（①：密文 + 盐化哈希 + opaque-v1 metadata，与 finishRegister 同写腿）
      await this.writeOpaquePasswordIdentity(user.id, newPassword, em)

      this.logger.log(`Password changed successfully for userId: ${userId}`)

      // 改密 ⇒ 授权版本 +1（调用方的 security-policy 也会 bump；幂等递增，无副作用）
      await this.cacheAuthzService.bumpVersion(user.id)

      // 口令已更换：清掉该登录标识的 identifier 失败计数（旧口令的失败不再影响新口令）
      await this.loginAttemptGuard.clearIdentifierFailures(user.userName ?? '')

      return true
    } catch (error: any) {
      this.logger.error(`OPAQUE change password finish failed, userId: ${userId}, error: ${error}`)
      throw new WalnutAdminExceptionInvalidCredential()
    }
  }
}
