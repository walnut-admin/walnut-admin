import type { IPolicyRuntimeResolver } from '@walnut-server/const/app/policy-runtime'
import type {
  IWalnutAdminClientPolicy,
  IWalnutAdminClientType,
  IWalnutAdminRealm,
} from '@walnut/contract'
import type { EntityManager } from 'typeorm'
import { Inject, Injectable, Logger, Optional } from '@nestjs/common'
import { AppTechCacheAuthzService, AppTechCacheDeviceService } from '@walnut-server/cache'
import {
  AUTH_DEVICE_TRUST_DAYS_DEFAULT,
  AUTH_RT_REUSE_GRACE_SECONDS_DEFAULT,
} from '@walnut-server/const/app/auth'
import { WALNUT_ADMIN_POLICY_RUNTIME } from '@walnut-server/const/app/policy-runtime'
import {
  IWalnutAdminConstRevokeRTType,
  WalnutAdminConstRevokeRTType,
} from '@walnut-server/const/app/setting'
import { AppTechCryptoService } from '@walnut-server/crypto'
import { runAfterCommit } from '@walnut-server/db'
import {
  WalnutAdminExceptionDeviceBanned,
  WalnutAdminExceptionDeviceLocked,
  WalnutAdminExceptionDeviceNotAcceptable,
} from '@walnut-server/exceptions/base/406'
import {
  WalnutAdminExceptionAccessTokenExpired,
  WalnutAdminExceptionAuthzVersionStale,
  WalnutAdminExceptionClientMismatch,
  WalnutAdminExceptionClientNotAllowed,
  WalnutAdminExceptionDuplicateSignIn,
  WalnutAdminExceptionRefreshTokenExpired,
  WalnutAdminExceptionRefreshTokenReuseDetected,
  WalnutAdminExceptionSessionAbsoluteExpired,
} from '@walnut-server/exceptions/business/auth'
import {
  SysUserDeviceSharedService,
  SysUserRepositoryService,
  SysUserSharedService,
} from '@walnut-server/identity'
import { AuthMetricsService } from '@walnut-server/observability'
import { SysDeviceRepositoryService } from '@walnut-server/system'
import { AppTokenService } from '@walnut-server/token'
import { AppDayjs } from '@walnut-server/utils/dayjs'
import {
  ClientPolicyOnNewLogin,
  ClientPolicyReplaceScope,
  isBrowserClientType,
} from '@walnut/contract'
import { QueryFailedError } from 'typeorm'
import {
  resolveCapabilityObligation,
  resolveMfaSetupRequiredByPolicy,
} from '../../admission/auth-policy.resolver'
import { AuthPolicyService } from '../../admission/auth-policy.service'
import { AuthAuditService, WalnutAdminAuthAuditEvent } from '../../audit/auth-audit.service'
import { AuthClientPolicyService } from '../../client/client-policy.service'
import { AuthSessionService } from '../../session/session.service'
import { digestLogIdentifier } from '../../shared/log-privacy'
import { AuthRefreshTokenEntity } from '../entity/refresh-token.entity'
import { AuthRefreshRepositoryService } from '../repo/refresh.repo.service'

/**
 * 「未撤销现役行恒恰一行」的部分唯一索引名（DDL：migration 1793370000000）。
 * 应用层与迁移两侧的唯一真源是这里的常量 + 迁移里的同名常量。
 */
const ACTIVE_RT_UNIQUE_INDEX = 'uq_rt_active_device_user'

/**
 * 会话 id 在两种形态间归一 —— RT JWT 里的 `sid` 是 32 位 hex（无连字符），
 * `auth_refresh_token.session_id` 是 PG `uuid` 列（驱动/库会归一成带连字符的 UUID）。
 * 比较前统一去连字符；写入时两种形态都可（PG 会再归一）。
 */
function normalizeSessionId(value: string | null | undefined): string | null {
  if (value === null || value === undefined || value === '') {
    return null
  }
  return value.replaceAll('-', '').toLowerCase()
}

/**
 * 是否撞了 ACTIVE_RT_UNIQUE_INDEX。
 * 只认该索引名：同表的 uq_jti（jti 全局唯一）冲突是**真 bug**（同一 jti 被签发两次），
 * 翻译成「重复登录」会把故障藏起来。约束名为空（驱动版本差异）时同样不认 ——
 * 宁可走受控 40000 兜底，也不误判语义。
 */
function isActiveRefreshTokenUniqueViolation(error: unknown): boolean {
  if (!(error instanceof QueryFailedError)) {
    return false
  }

  const driverError = error.driverError as { code?: string; constraint?: string } | undefined

  return driverError?.code === '23505' && driverError?.constraint === ACTIVE_RT_UNIQUE_INDEX
}

/**
 * 过期 RT 撤销的批处理参数（R3-B2）：每批 1000，单次 tick 最多 20 批（2 万行）；
 * 剩余行由下一次 2 小时 tick 继续处理。
 */
const EXPIRED_REVOKE_BATCH_SIZE = 1000
const EXPIRED_REVOKE_MAX_BATCHES = 20

/**
 * 迁移：refresh 表写腿迁 PG —— 的双句柄并传（em + dbSession）归一为单
 * `em?: EntityManager`（缺省连接级 manager）。刷新轮换（getNewAccessToken：revoke
 * 旧令牌 + rotate 新令牌 + user/role 读腿）自此在同一个 PG 事务里提交/回滚。
 */
@Injectable()
export class AuthRefreshSharedService {
  private readonly RT_ENCRYPTION_KEY = 'crypto.rtKey'

  constructor(
    private readonly authRefreshRepo: AuthRefreshRepositoryService,

    private readonly sysUserDeviceSharedService: SysUserDeviceSharedService,
    private readonly tokenService: AppTokenService,
    private readonly sysUserRepoService: SysUserRepositoryService,
    private readonly sysUserSharedService: SysUserSharedService,
    private readonly cryptoService: AppTechCryptoService,
    private readonly authSessionService: AuthSessionService,
    // refresh 也要看设备状态（封禁 / 锁定不得续 AT）
    private readonly cacheDeviceService: AppTechCacheDeviceService,
    private readonly deviceRepo: SysDeviceRepositoryService,
    private readonly cacheAuthzService: AppTechCacheAuthzService,
    // 端级策略（替换/共享/绝对上限）与 reuse detection 宽限期
    private readonly clientPolicyService: AuthClientPolicyService,
    // 认证领域事件（登录替换 / RT 重用 / 会话生命周期）
    private readonly authAuditService: AuthAuditService,
    // 刷新一致性（RT 行 × 请求声明 × 旧开关）统一由 admission policy 判定
    private readonly authPolicyService: AuthPolicyService,
    // R3-B0：40123 / 40124 与 RT reuse 计数（阈值与日志口径共用同一判定分支）
    @Optional() private readonly authMetrics?: AuthMetricsService,
    // Policy Center auth.session.runtime（observe 仅预览，enforce 才应用）
    @Optional()
    @Inject(WALNUT_ADMIN_POLICY_RUNTIME)
    private readonly policyRuntime?: IPolicyRuntimeResolver,
  ) {}

  /**
   * 旧 jti 重放宽限期（秒）：Policy Center auth.session.runtime > 代码默认 10。
   * observe 候选不生效（仍用 10）；非法 / 读取失败同样回落默认。
   */
  private async resolveReuseGraceSeconds(): Promise<number> {
    if (this.policyRuntime !== undefined) {
      const decision = await this.policyRuntime.resolveRuntimePolicy<{
        reuseGraceSeconds: number
        deviceTrustDays: number
      }>('auth.session.runtime', {
        baseline: {
          reuseGraceSeconds: AUTH_RT_REUSE_GRACE_SECONDS_DEFAULT,
          deviceTrustDays: AUTH_DEVICE_TRUST_DAYS_DEFAULT,
        },
      })
      const value = decision.value.reuseGraceSeconds
      return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 300
        ? value
        : AUTH_RT_REUSE_GRACE_SECONDS_DEFAULT
    }
    return this.clientPolicyService.getReuseGraceSeconds()
  }

  private readonly logger = new Logger(AuthRefreshSharedService.name)

  /**
   * @description check refresh token revoked by deviceId & userId
   * revoke-and-insert 后同维度多行：判「撤销」= 无未撤销现役行（恰一行语义，显式筛
   * revoked=false）；revokeReason 取最近一轮撤销行的值（无行 = 未登录/已清理，同样
   * 判撤销、reason 为 null —— 与单行时代的「查无行 → revoked」语义一致）。
   */
  async getTokenRevokedByDeviceIdAndUserId(deviceId: string, userId: string) {
    const active = await this.authRefreshRepo.findActiveByDeviceIdAndUserId(deviceId, userId)
    if (active) {
      return {
        revoked: false,
        revokeReason: null,
      }
    }
    const lastRevoked = await this.authRefreshRepo.findByDeviceIdAndUserId(deviceId, userId)
    return {
      revoked: true,
      // 列值域 = WalnutAdminConstRevokeRTType（CHECK 约束），收窄回 const 联合供
      // forceQuitConfig 索引（socket.gateway）
      revokeReason: (lastRevoked?.revokeReason ?? null) as IWalnutAdminConstRevokeRTType | null,
    }
  }

  /**
   * jti 入口校验腿：查无/已撤销 → 40102。reuse detection / 绝对过期是有副作用的写腿，
   * 只持 AT 的调用方必须先以 `caller`（userId + deviceId）证明 RT 行归属（防 DoS）；
   * refresh 自身（RT 签名即凭据）不传 caller。
   * `transport`：HTTP 入口交来 jti / 设备来源 —— 浏览器 RT 行只认签名 cookie，原生端才允许 header/body。
   */
  async getTokenByJti(
    jti: string,
    caller?: { userId: string; deviceId: string },
    transport?: {
      jtiSource?: 'cookie' | 'header' | 'body'
      deviceSource?: 'cookie' | 'header'
    },
  ): Promise<string> {
    const target = await this.authRefreshRepo.findByJti(jti)
    if (!target) {
      throw new WalnutAdminExceptionRefreshTokenExpired()
    }

    // 归属校验必须先于下面任何撤销写腿（handleRevokedRefreshToken /
    // 绝对过期撤销）。不一致按「行不存在」口径 40102，且不泄露行是否存在。
    if (
      caller !== undefined &&
      (target.userId !== caller.userId || target.deviceId !== caller.deviceId)
    ) {
      // jti 就是刷新凭据：日志只留确定性摘要（可跨日志关联排障，无法还原原文）
      this.logger.warn(
        `Refresh entry denied: RT row owner mismatch (jti=${digestLogIdentifier(target.jti)})`,
      )
      throw new WalnutAdminExceptionRefreshTokenExpired()
    }

    // 通道限制同样必须先于撤销副作用：浏览器行被 header/body 提交时不能触发
    // reuse detection 把合法会话踢下线（DoS）。
    this.assertRefreshTransportAllowed(target, transport)

    if (target.revoked) {
      await this.handleRevokedRefreshToken(target)
    }

    // 绝对上限（滑动 TTL 仍有效也不能续）
    if (target.absoluteExpiresAt && AppDayjs(target.absoluteExpiresAt).isBefore(AppDayjs())) {
      // 按端撤 RT、按 sid 删会话 —— 一个端到绝对上限不能连带
      // 同设备另一端的行/会话键；legacy 行（session_id=NULL）按 clientType 精确清。
      await this.authRefreshRepo.updateRevokedAndReason(
        target.userId,
        target.deviceId,
        true,
        undefined,
        WalnutAdminConstRevokeRTType.versionUpgrade,
        target.clientType,
      )
      await this.revokeSessionsForRotatedRow(target)
      this.authMetrics?.recordSecurityError({ code: 40123, scope: 'http' })
      throw new WalnutAdminExceptionSessionAbsoluteExpired()
    }

    // decrypt 是同步方法（AES-GCM 单轮），无需 await
    return this.cryptoService.decrypt(target.encryptedToken, this.RT_ENCRYPTION_KEY)
  }

  /**
   * BE-10：校验 Redis 会话记录存在且与 RT 行快照（realm / clientType）一致。
   * sid / device 由缓存键（已归一）保证；三态：存在=`ok`、键缺失=`missing`、
   * Redis 读失败=`error`。`error` 不是 `missing` —— 读失败不能触发「撤销现役 RT」。
   */
  private async checkAuthSessionMatch(
    userId: string,
    deviceId: string,
    sessionId: string,
    expectedRealm: string,
    expectedClientType: string,
  ): Promise<'ok' | 'missing' | 'mismatch' | 'error'> {
    const session = await this.authSessionService.getAuthSessionRecordOrError(
      userId,
      deviceId,
      sessionId,
    )

    if (session === 'error') {
      return 'error'
    }

    if (session === null) {
      return 'missing'
    }

    const sessionRealm = session.realm ?? 'admin'
    const sessionClientType = session.clientType ?? 'admin-web'

    if (sessionRealm !== expectedRealm || sessionClientType !== expectedClientType) {
      return 'mismatch'
    }

    return 'ok'
  }

  /**
   * 撤销「某一枚 RT 行所属会话」对应的 Redis 会话键。
   * - 行有 sid → 只删该 sid（同设备另一端的会话键不受影响）；
   * - legacy 行（session_id=NULL）→ 按 clientType 精确清（会话值里带端类型），
   *   不再退化成整设备 `revokeSession(userId, deviceId)`。
   */
  private async revokeSessionsForRotatedRow(record: AuthRefreshTokenEntity) {
    if (record.sessionId !== null && record.sessionId !== '') {
      await this.authSessionService.revokeSession(record.userId, record.deviceId, record.sessionId)
      return
    }

    await this.authSessionService.revokeSessionByClientType(
      record.userId,
      record.deviceId,
      record.clientType ?? 'admin-web',
    )
  }

  /**
   * 浏览器 RT 行的通道限制（问题 7）：admin-web / admin-desktop 的 RT 只由 HttpOnly
   * 签名 cookie 交付，刷新入口也只认 cookie 通道；jti 走 `x-refresh-token` header /
   * body.refreshToken，或设备 id 走未签名的 `x-device-id` header，都按「凭据无效」40102
   * 拒绝。原生端（miniapp / mobile-app）没有 cookie jar，header/body 照常。
   */
  private assertRefreshTransportAllowed(
    record: AuthRefreshTokenEntity,
    transport?: {
      jtiSource?: 'cookie' | 'header' | 'body'
      deviceSource?: 'cookie' | 'header'
    },
  ) {
    if (!isBrowserClientType(record.clientType ?? 'admin-web')) {
      return
    }

    const deny = (detail: string) => {
      this.logger.warn(
        `Refresh denied: browser RT row requires signed cookies (jti=${digestLogIdentifier(record.jti)}, ${detail})`,
      )
      throw new WalnutAdminExceptionRefreshTokenExpired()
    }

    if (transport?.jtiSource !== undefined && transport.jtiSource !== 'cookie') {
      deny(`jtiSource=${transport.jtiSource}`)
    }

    if (transport?.deviceSource !== undefined && transport.deviceSource !== 'cookie') {
      deny(`deviceSource=${transport.deviceSource}`)
    }
  }

  /**
   * 撤销行分类：rotate 且后继行年龄 > 宽限期 = reuse detection（40124）—— 只撤
   * `(clientType, deviceId, sessionId)` 范围（同设备另一端不被误踢）；宽限期内是并发竞争。
   * 其余撤销原因（登出/踢人/改密…）→ 40102，并在 `meta.revokeReason` 回显墓碑。
   */
  private async handleRevokedRefreshToken(
    record: AuthRefreshTokenEntity,
    em?: EntityManager,
  ): Promise<never> {
    if (record.revokeReason === WalnutAdminConstRevokeRTType.rotate) {
      const successor = await this.authRefreshRepo.findActiveByDeviceIdAndUserId(
        record.deviceId,
        record.userId,
        em,
        undefined,
        record.clientType,
      )
      const graceMs = (await this.resolveReuseGraceSeconds()) * 1000

      if (successor && Date.now() - successor.createdAt.getTime() > graceMs) {
        // 事务内不再补写：抛错会回滚，撤销必须由事务外的入口（JwtRefreshGuard 的
        // getTokenByJti）完成；这里只负责给出 40124 语义。
        if (em === undefined) {
          this.authMetrics?.recordRtReuse({ clientType: record.clientType ?? 'admin-web' })
          this.authMetrics?.recordSecurityError({ code: 40124, scope: 'http' })
          this.logger.warn(
            `[AuthMetrics] rt_reuse_detected: userId=${record.userId}, ` +
              `deviceId=${digestLogIdentifier(record.deviceId)}, ` +
              `jti=${digestLogIdentifier(record.jti)}, successorCreatedAt=${successor.createdAt.toISOString()}`,
          )
          this.authAuditService.emit({
            type: WalnutAdminAuthAuditEvent.RT_REUSE_DETECTED,
            outcome: 'failure',
            userId: record.userId,
            deviceId: record.deviceId,
            clientType: record.clientType,
            reason: 'reuse-outside-grace',
            meta: { jti: digestLogIdentifier(record.jti) },
          })
          const sessionId =
            record.sessionId !== null && record.sessionId !== '' ? record.sessionId : undefined
          await this.authRefreshRepo.updateRevokedAndReason(
            record.userId,
            record.deviceId,
            true,
            undefined,
            WalnutAdminConstRevokeRTType.userKickOther,
            record.clientType,
            sessionId,
          )
          await runAfterCommit(async () => {
            await this.revokeSessionsForRotatedRow(record)
          })
        } else {
          this.authMetrics?.recordRtReuse({ clientType: record.clientType ?? 'admin-web' })
          this.authMetrics?.recordSecurityError({ code: 40124, scope: 'http' })
          this.logger.warn(
            `[AuthMetrics] rt_reuse_detected_in_tx: userId=${record.userId}, ` +
              `deviceId=${digestLogIdentifier(record.deviceId)}, ` +
              `jti=${digestLogIdentifier(record.jti)} —— 事务回滚后由入口闸门处理撤销`,
          )
          this.authAuditService.emit({
            type: WalnutAdminAuthAuditEvent.RT_REUSE_DETECTED,
            outcome: 'failure',
            userId: record.userId,
            deviceId: record.deviceId,
            clientType: record.clientType,
            reason: 'reuse-in-transaction',
            meta: { jti: digestLogIdentifier(record.jti) },
          })
        }

        throw new WalnutAdminExceptionRefreshTokenReuseDetected()
      }
    }

    // 墓碑：撤销原因随 40102 回显（rotate 也在宽限期内走这里 —— 客户端可据此把
    // 「并发刷新」与「账号过期」区分开）。
    throw new WalnutAdminExceptionRefreshTokenExpired(
      record.revokeReason !== null && record.revokeReason !== ''
        ? { meta: { revokeReason: record.revokeReason } }
        : undefined,
    )
  }

  /**
   * @description jti → 会话归属（`userId` / `deviceId`）—— **凭 RT 认人**的唯一入口
   * `POST /auth/signout` 加 `JwtFree` 后不再有 AT payload，身份只能从
   * `RT_JTI` cookie 对应的行上取。行不存在 / 已撤销 → 40102（与入口 `JwtRefreshGuard`
   * 同语义 —— 撤销行在 guard 层已经死，这里是纵深兜底）。为什么不复用 `getTokenByJti`：那个返回的是解密后的**令牌串**（守卫验签用），归属信息在行上；两件事分开，避免为了拿 userId 把令牌也解出来。
   */
  async getRefreshSessionOwner(jti: string): Promise<{
    userId: string
    deviceId: string
    clientType: IWalnutAdminClientType
    sessionId: string | null
  }> {
    const row = await this.authRefreshRepo.findByJti(jti)
    if (!row || row.revoked) {
      throw new WalnutAdminExceptionRefreshTokenExpired()
    }
    return {
      userId: row.userId,
      deviceId: row.deviceId,
      clientType: row.clientType,
      sessionId: row.sessionId,
    }
  }

  /**
   * jti → 会话归属（**包含已撤销行**）—— 仅供 Origin 原生刷新通道证明：revoked 的 40102+revokeReason
   * 回显依赖 origin guard 放行。不签发 token、不改变终态；调用方仍由 JwtRefreshGuard 返回 40102。
   * 行不存在 → undefined。
   */
  async getRefreshSessionOwnerIncludingRevoked(jti: string): Promise<
    | {
        userId: string
        deviceId: string
        clientType: IWalnutAdminClientType
        sessionId: string | null
      }
    | undefined
  > {
    const row = await this.authRefreshRepo.findByJti(jti)
    if (!row) return undefined
    return {
      userId: row.userId,
      deviceId: row.deviceId,
      clientType: row.clientType,
      sessionId: row.sessionId,
    }
  }

  /**
   * @description revoke refresh token for user device
   * 撤销 RT 与删会话**同步**（after-commit）—— 旧实现两者分散在调用方，凡漏一处就出现「RT 已撤销但会话键仍在」或反之的漂移。
   * 同设备可并存多端会话。`options.clientType` 限定撤销范围到该端；
   * `options.sessionId` 让会话键只删指定 sid（不再整设备清——否则 signout 一端会踢掉同设备另一端）。
   */
  async revokeRTForUserDevice(
    userId: string,
    deviceId: string,
    em?: EntityManager,
    revokeReason?: IWalnutAdminConstRevokeRTType,
    options?: { clientType?: IWalnutAdminClientType; sessionId?: string },
  ) {
    // 与 refresh 轮换共享用户级会话锁：先锁再 UPDATE，避免并发轮换的新现役行漏撤
    await this.authRefreshRepo.lockUserSessionScope(userId, em)
    const revoked = await this.authRefreshRepo.updateRevokedAndReason(
      userId,
      deviceId,
      true,
      em,
      revokeReason,
      options?.clientType,
    )

    await runAfterCommit(async () => {
      if (options?.sessionId !== undefined && options.sessionId !== '') {
        await this.authSessionService.revokeSession(userId, deviceId, options.sessionId)
      } else {
        await this.authSessionService.revokeSession(userId, deviceId)
      }
    })

    return revoked
  }

  /**
   * @description 撤销某**设备**上所有用户的 refresh token（设备封禁踢下线）
   * 与 revokeRTForUserDevice 的差别只有「范围」：封禁面向设备，调用方不知道这台设备上
   * 登录过谁 —— 按 device_id 一次撤干净。撤销后同步删这些用户在**该设备**上的会话（after-commit）。
   * @returns 受影响的 userId 列表（供调用方清会话 / 权限 / MFA 缓存键）
   */
  async revokeRTForDevice(
    deviceId: string,
    em?: EntityManager,
    revokeReason?: IWalnutAdminConstRevokeRTType,
  ) {
    const userIds = await this.authRefreshRepo.updateRevokedByDeviceId(
      deviceId,
      revokeReason ?? WalnutAdminConstRevokeRTType.deviceBanned,
      em,
    )

    await runAfterCommit(async () => {
      for (const userId of userIds) {
        await this.authSessionService.revokeSession(userId, deviceId)
      }
    })

    return userIds
  }

  /**
   * 撤销用户现役 RT（按设备去重整维度撤销）。默认提交后清理该用户全部会话；
   * `skipSessionCleanup=true` 交由调用方统一清理（REV-ARCH-05：security-policy
   * 自身 after-commit 已清会话/权限/MFA，避免双扫与双事件）。
   */
  async revokeRTForUser(
    userId: string,
    em?: EntityManager,
    revokeReason?: IWalnutAdminConstRevokeRTType,
    options?: {
      /**
       * BE-05：提交后清会话时保留这些 sid（换绑后同事务签发的新会话）。
       * 引用在 hook 执行时读取 —— 调用方可在签发新会话后把 sid 加入同一 Set。
       */
      preserveSessionIds?: ReadonlySet<string>
      /** 调用方拥有会话清理（自己注册 after-commit hook）时设为 true，跳过本方法的清理。 */
      skipSessionCleanup?: boolean
    },
  ) {
    // 与 refresh 轮换共享用户级会话锁：读行与逐设备撤销都在锁内
    await this.authRefreshRepo.lockUserSessionScope(userId, em)
    const allAuthRefreshRecords = await this.authRefreshRepo.findAllRTForUser(userId, em)
    const deviceIds = [...new Set(allAuthRefreshRecords.map((record) => record.deviceId))]
    for (const deviceId of deviceIds) {
      await this.authRefreshRepo.updateRevokedAndReason(userId, deviceId, true, em, revokeReason)
    }

    if (options?.skipSessionCleanup === true) {
      return
    }

    await runAfterCommit(async () => {
      if (options?.preserveSessionIds !== undefined) {
        await this.authSessionService.revokeSessionExcluding(userId, options.preserveSessionIds)
      } else {
        await this.authSessionService.revokeSession(userId)
      }
    })
  }

  /**
   * @description revoke expired refresh token by expiredAt, used for cron task
   * R3-B2 批处理（每批 1000，UPDATE ... SKIP LOCKED）；只动 revoked=false 的过期行，
   * 返回已撤销行的最小字段集（monitor 用）。单批失败由上层 cron runner 记失败并在下一 tick 重试。
   */
  async revokeExpiredRefreshTokenForCronJob() {
    const revoked: Array<{
      id: string
      userId: string
      deviceId: string
      sessionId: string | null
    }> = []

    for (let batch = 0; batch < EXPIRED_REVOKE_MAX_BATCHES; batch += 1) {
      const rows = await this.authRefreshRepo.revokeExpiredTokensBatch(EXPIRED_REVOKE_BATCH_SIZE)
      revoked.push(...rows)

      if (rows.length < EXPIRED_REVOKE_BATCH_SIZE) {
        break
      }
    }

    if (revoked.length > 0) {
      this.logger.log(
        `[CleanupTaskLog] revoked expired refresh tokens: ${revoked.length} ` +
          `(batch=${EXPIRED_REVOKE_BATCH_SIZE}, maxBatches=${EXPIRED_REVOKE_MAX_BATCHES})`,
      )
    }

    return revoked
  }

  /**
   * @description used to ban unlimited signin duplicate sign-in 判据按「未撤销现役行」存在性：revoke-and-insert 后同维度恒多行
   * （历轮 revoked 旧行），裸 findOne 取行不确定 —— 必须显式筛 revoked=false，否则命中旧行会误放行重复登录。轮换不变量「未撤销行恒恰一行」保证该判据恒自洽。判据是 check-then-act 的读腿，**事务内必须持锁**（与轮换腿的
   * `findByJti(jti, em, { lock: true })` 同口径）—— 锁把「判现役行 → INSERT 新行」串行化，否则两路并发登录各自读到 null 后各插一行，把「恰一行」变成两行。该维度还没有任何行时锁不到行（PG 无间隙锁），由部分唯一索引
   * uq_rt_active_device_user 兜底（见 generateRefreshToken 的 23505 翻译）。
   */
  async isCurrentUserInThisDeviceHasSignIn(
    userId: string,
    deviceId: string,
    em?: EntityManager,
    clientType?: IWalnutAdminClientType,
  ) {
    const active = await this.authRefreshRepo.findActiveByDeviceIdAndUserId(
      deviceId,
      userId,
      em,
      { lock: true },
      clientType,
    )
    return active !== null
  }

  /**
   * @description 设备可用性闸门：缓存优先、miss 回源 DB（与 DeviceGuard 同口径）
   * 与 guard 的差别只有「谁来喊」：guard 管 HTTP 入口，这里管「服务层的续 AT 出口」。
   * 缓存被清空 / 过期不再等价于「设备不存在」——回源 sys_device 是真值，查无才拒绝。
   */
  private async assertDeviceUsable(deviceId: string) {
    const cached = await this.cacheDeviceService.getSysDeviceCache(deviceId)

    if (cached) {
      if (cached.banned) {
        throw new WalnutAdminExceptionDeviceBanned()
      }

      if (cached.locked) {
        throw new WalnutAdminExceptionDeviceLocked()
      }

      return
    }

    const dbDevice = await this.deviceRepo.findDeviceByDeviceId(deviceId)

    if (!dbDevice) {
      this.logger.warn(`Refresh denied: device not found (${digestLogIdentifier(deviceId)})`)
      throw new WalnutAdminExceptionDeviceNotAcceptable()
    }

    await this.cacheDeviceService.setSysDeviceCache(dbDevice)

    if (dbDevice.banned) {
      throw new WalnutAdminExceptionDeviceBanned()
    }

    if (dbDevice.locked) {
      throw new WalnutAdminExceptionDeviceLocked()
    }
  }

  /**
   * @description rotate refresh token —— revoke-and-insert（取代同 jti 原地换锁）
   * 旧行置 `revoked=true (reason=rotate)`，再 INSERT 新行（新 jti、同 user/device、
   * 新 encrypted_token、新 expired_at），返回新 jti 供调用方回种 RT_JTI cookie。
   * 轮换同时把 RT JWT 里的 `sid` 回填到 `session_id` 列（旧行可空 → 补写；新行必写）。RT 行因此可直接按会话定位/撤销，不再只靠 JWT 载荷弱关联。
   */
  private async updateRefreshToken(
    oldDocument: AuthRefreshTokenEntity,
    sessionId: string,
    em?: EntityManager,
    claims?: {
      realm?: IWalnutAdminRealm
      clientType?: IWalnutAdminClientType
      absoluteExpiresAt?: Date
    },
  ): Promise<string> {
    // revoke 腿先行：旧 jti 自此一次性（同事务内 findByJti 仍可见，提交后对外即死）
    await this.authRefreshRepo.saveRefreshTokenDoc(
      oldDocument,
      {
        revoked: true,
        revokeReason: WalnutAdminConstRevokeRTType.rotate,
        // 旧行 session_id 为空时回填（滚动升级窗口里存量行没有该列值）
        sessionId: oldDocument.sessionId ?? sessionId,
      },
      em,
    )

    const newJti = await this.tokenService.generateJTI()
    // 179346：RT JWT 只签 jti/sid（realm/ct 以行上的 client_type / realm 为准）
    const refreshToken = await this.tokenService.generateJwtRefreshToken(newJti, sessionId)
    const encryptedToken = this.cryptoService.encrypt(refreshToken, this.RT_ENCRYPTION_KEY)

    await this.authRefreshRepo.create(
      {
        jti: newJti,
        deviceId: oldDocument.deviceId,
        encryptedToken,
        userId: oldDocument.userId,
        expiredAt: AppDayjs()
          .add(this.tokenService.getRefreshTokenExpireSeconds(), 'seconds')
          .toDate(),
        sessionId,
        // 轮换不改变端类型，也不重置绝对上限
        clientType: claims?.clientType ?? oldDocument.clientType,
        realm: claims?.realm ?? oldDocument.realm,
        // 轮换不重置绝对上限；legacy 行（null）由调用方按 policy 回填后传入
        ...(claims?.absoluteExpiresAt !== undefined
          ? { absoluteExpiresAt: claims.absoluteExpiresAt }
          : oldDocument.absoluteExpiresAt !== null
            ? { absoluteExpiresAt: oldDocument.absoluteExpiresAt }
            : {}),
      },
      em,
    )

    return newJti
  }

  /**
   * generate refresh token：并发两道闸 —— 读腿持锁把「判现役行 → INSERT」串行化；
   * 首次插入撞 uq_rt_active_device_user → 40109（只认该索引名，uq_jti 冲突原样暴露）。
   * **登录一律新 jti / 新行**：不 revive 已撤销历史行，撤销不可逆。
   */
  async generateRefreshToken(
    userId: string,
    deviceId: string,
    sessionId: string,
    em?: EntityManager,
    options?: {
      clientType?: IWalnutAdminClientType
      realm?: IWalnutAdminRealm
      absoluteExpiresAt?: Date
    },
  ) {
    const clientType = options?.clientType ?? 'admin-web'
    const realm = options?.realm ?? 'admin'

    // 登录签发与同一用户的会话撤销/轮换共享锁（登录事务内通常已由
    // applyNewLoginPolicy 持有，xact 级 advisory 锁可重入）
    await this.authRefreshRepo.lockUserSessionScope(userId, em)

    if (await this.isCurrentUserInThisDeviceHasSignIn(userId, deviceId, em, clientType)) {
      throw new WalnutAdminExceptionDuplicateSignIn()
    }

    /**
     * 过期未 purge 的行仍占部分唯一索引 `(user_id, device_id, client_type)
     * WHERE revoked = false` 的现役名额。读腿已把它们排除（不算 duplicate），
     * 写腿必须同步让位，否则 INSERT 仍撞 23505 → 误报 40109。
     * 只撤销 `expired_at < now`：并发新插入的现役行不在清理范围。
     */
    await this.authRefreshRepo.revokeExpiredByDeviceIdAndUserId(userId, deviceId, em, clientType)

    const expiredAt = AppDayjs()
      .add(this.tokenService.getRefreshTokenExpireSeconds(), 'seconds')
      .toDate()

    try {
      const jti = await this.tokenService.generateJTI()
      const refreshToken = await this.tokenService.generateJwtRefreshToken(jti, sessionId)
      const encryptedToken = this.cryptoService.encrypt(refreshToken, this.RT_ENCRYPTION_KEY)

      await this.authRefreshRepo.create(
        {
          jti,
          deviceId,
          encryptedToken,
          userId,
          expiredAt,
          sessionId,
          clientType,
          realm,
          ...(options?.absoluteExpiresAt !== undefined
            ? { absoluteExpiresAt: options.absoluteExpiresAt }
            : {}),
        },
        em,
      )

      return jti
    } catch (error) {
      if (isActiveRefreshTokenUniqueViolation(error)) {
        throw new WalnutAdminExceptionDuplicateSignIn()
      }
      throw error
    }
  }

  /**
   * 登录前按端级策略处理既有会话（拒绝 / 替换 / 共享 + 最大会话数）。默认策略（`onNewLogin='reject'`）完全保留 之前的行为：同设备已有现役 RT →
   * `generateRefreshToken` 抛 40109。只有 DB / env 把策略改成 replace/allow 时才在
   * 这里撤销旧会话。撤销的缓存删除走 `runAfterCommit`（登录链在 @WalnutTx 内）；旧行没有 sessionId
   * （滚动升级窗口）时按设备整组同步删 —— 必须在**新会话创建之前**执行，否则会把刚建的会话一起清掉。
   */
  async applyNewLoginPolicy(
    userId: string,
    deviceId: string,
    policy: IWalnutAdminClientPolicy,
    em?: EntityManager,
  ) {
    if (!policy.status) {
      throw new WalnutAdminExceptionClientNotAllowed()
    }

    // 登录策略撤销既有会话与并发 refresh 轮换共享用户级会话锁：避免策略撤销
    // UPDATE 漏掉并发轮换刚插入的新现役行
    await this.authRefreshRepo.lockUserSessionScope(userId, em)

    const active = await this.authRefreshRepo.findActiveByUserIdAndClientType(
      userId,
      policy.clientType,
      em,
    )
    const sameDevice = active.find((row) => row.deviceId === deviceId)
    const otherDevices = active.filter((row) => row.deviceId !== deviceId)

    if (policy.onNewLogin === ClientPolicyOnNewLogin.REPLACE) {
      // replace：撤销范围按 replace_scope 决定（same_client = 该用户该端全部设备；
      // all_clients = 该用户全部端）。同设备总是包含在内。
      const targets =
        policy.replaceScope === ClientPolicyReplaceScope.ALL_CLIENTS
          ? await this.authRefreshRepo.findAllRTForUser(userId, em)
          : active

      const devices = new Set(targets.filter((row) => !row.revoked).map((row) => row.deviceId))
      // 当前登录设备也撤（旧会话让位给新会话）
      devices.add(deviceId)
      const revokeClientType =
        policy.replaceScope === ClientPolicyReplaceScope.ALL_CLIENTS ? undefined : policy.clientType

      for (const targetDevice of devices) {
        await this.authRefreshRepo.updateRevokedAndReason(
          userId,
          targetDevice,
          true,
          em,
          WalnutAdminConstRevokeRTType.userKickOther,
          revokeClientType,
        )
      }

      await this.scheduleSessionCleanup(userId, targets, deviceId)

      this.authAuditService.emit({
        type: WalnutAdminAuthAuditEvent.SESSION_REPLACE,
        outcome: 'success',
        userId,
        deviceId,
        clientType: policy.clientType,
        reason: `replace:${policy.replaceScope}`,
        meta: { devices: devices.size },
      })

      return
    }

    if (policy.onNewLogin === ClientPolicyOnNewLogin.ALLOW) {
      // allow：同设备旧行让位，其他设备按 allowConcurrent / maxSessions 判定。
      // BE-11：先完成全部拒绝判定再做副作用；maxSessions 排除本设备被替换旧行。
      if (!policy.allowConcurrent && otherDevices.length > 0) {
        throw new WalnutAdminExceptionDuplicateSignIn()
      }

      const overflow = otherDevices.length + 1 - policy.maxSessions
      if (overflow > otherDevices.length) {
        // maxSessions < 1：连「只保留新会话」都超额，拒绝且不做任何副作用
        throw new WalnutAdminExceptionDuplicateSignIn()
      }

      if (sameDevice) {
        await this.authRefreshRepo.updateRevokedAndReason(
          userId,
          deviceId,
          true,
          em,
          WalnutAdminConstRevokeRTType.userKickOther,
          policy.clientType,
        )
        await this.scheduleSessionCleanup(userId, [sameDevice], deviceId)
        this.authAuditService.emit({
          type: WalnutAdminAuthAuditEvent.SESSION_REPLACE,
          outcome: 'success',
          userId,
          deviceId,
          clientType: policy.clientType,
          reason: 'allow:same-device',
        })
      }

      if (overflow > 0) {
        const oldest = [...otherDevices]
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
          .slice(0, overflow)
        for (const row of oldest) {
          await this.authRefreshRepo.updateRevokedAndReason(
            userId,
            row.deviceId,
            true,
            em,
            WalnutAdminConstRevokeRTType.userKickOther,
            policy.clientType,
          )
        }
        await this.scheduleSessionCleanup(userId, oldest, deviceId)
      }

      return
    }

    // reject（默认）：保留旧语义，由 generateRefreshToken 的现役行判定抛 40109。
    // 额外补两条端级上限：allowConcurrent=false 时不允许其他设备并存；达到
    // maxSessions 时拒绝新登录（而不是静默驱逐）。
    if (!policy.allowConcurrent && otherDevices.length > 0) {
      throw new WalnutAdminExceptionDuplicateSignIn()
    }

    if (active.length >= policy.maxSessions) {
      throw new WalnutAdminExceptionDuplicateSignIn()
    }
  }

  /**
   * 撤销旧会话后的缓存清理：有 sessionId 的行按会话精确删（after-commit）；
   * 旧行（sessionId 为空）按 **clientType** 精确删，且**立即**执行（此时新会话尚未创建）。
   * legacy 行没有 sid 可寻址，但同设备另一端（不同 clientType）的会话必须保留 ——
   * 旧实现按设备整组 `revokeSession(userId, deviceId)` 会把它们一起踢掉。
   */
  private async scheduleSessionCleanup(
    userId: string,
    rows: AuthRefreshTokenEntity[],
    currentDeviceId: string,
  ) {
    const exactSessions = rows
      .filter((row) => row.sessionId !== null)
      .map((row) => ({ deviceId: row.deviceId, sessionId: row.sessionId! }))
    const legacyTargets = new Map<string, { deviceId: string; clientType: string }>()
    for (const row of rows) {
      if (row.sessionId !== null) {
        continue
      }
      const clientType = row.clientType ?? 'admin-web'
      legacyTargets.set(`${row.deviceId}\u0000${clientType}`, {
        deviceId: row.deviceId,
        clientType,
      })
    }

    for (const target of legacyTargets.values()) {
      await this.authSessionService.revokeSessionByClientType(
        userId,
        target.deviceId,
        target.clientType as IWalnutAdminClientType,
      )
      if (target.deviceId === currentDeviceId) {
        this.logger.debug(
          `Legacy session cleaned for device: ${digestLogIdentifier(target.deviceId)} (clientType=${target.clientType})`,
        )
      }
    }

    await runAfterCommit(async () => {
      for (const item of exactSessions) {
        // 本设备的新会话不是在旧 sid 上建的，按 sid 精确删不会误伤
        await this.authSessionService.revokeSession(userId, item.deviceId, item.sessionId)
      }
    })
  }

  /**
   * MFA verify 链的调用者绑定校验（`options.userId` 提供时才生效）。
   * 这些端点只有 AT（全局 JWT guard 已验签）而**没有** RT 签名，RT JWT 里的 jti 只是
   * 客户端带来的一个随机串 —— 不绑定调用者就能做到「A 的 AT + B 的 jti」：1. 轮换出 B 的 AT（身份混淆）；2. 借撤销分支触发 B 的 RT / 会话撤销（DoS）。
   * 因此归属不一致一律按 40102 拒绝，且必须在任何撤销写腿 / 轮换写腿之前完成。refresh 链（RT 签名已验）不传 userId，行为不变。
   */
  private assertMfaCallerOwnsRefreshToken(
    record: AuthRefreshTokenEntity,
    deviceId: string,
    expectedUserId: string | undefined,
  ) {
    if (expectedUserId === undefined) {
      return
    }

    if (record.userId !== expectedUserId || record.deviceId !== deviceId) {
      this.logger.warn(
        `MFA refresh rotation denied: RT row owner mismatch (jti=${digestLogIdentifier(record.jti)})`,
      )
      throw new WalnutAdminExceptionRefreshTokenExpired()
    }
  }

  /**
   * 轮换 AT/RT（单 em 单事务）：锁内校验旧行 → 置撤销（rotate）→ INSERT 新行；
   * 返回新 jti（回种 cookie）与 RT 行 client_type（决定响应体是否回 jti）。
   * MFA 链用 `options.userId` 绑定 RT 归属（不一致 40102，legacy sid NULL 40101）。
   */
  async getNewAccessToken(
    jti: string,
    deviceId: string,
    sessionId: string,
    em?: EntityManager,
    options?: {
      clientType?: IWalnutAdminClientType
      /** 仅持 AT 的调用方 userId（MFA verify 链）；refresh 链不传 */
      userId?: string
    },
  ): Promise<{ accessToken: string; jti: string; clientType: IWalnutAdminClientType }> {
    // 绝对过期的撤销必须在事务**外**完成 —— 事务内写后抛错会整体
    // 回滚，撤销落不了库（旧实现）。这里先用非事务读判一次，命中即撤 RT + 会话并 40123。
    const preCheck = await this.authRefreshRepo.findByJti(jti)

    // 这个分支会按行撤销 RT + 会话 → 归属校验必须先做。否则 A 的 AT + B 的
    // 已绝对过期 jti 就能撤销 B 的设备会话（DoS）。
    if (preCheck !== null) {
      this.assertMfaCallerOwnsRefreshToken(preCheck, deviceId, options?.userId)
      // 用户级会话锁必须在任何撤销分支、锁定读与轮换写腿之前取得：
      // 与 revoke-all / 按 sid 踢 / signout / security-policy 共享同一临界区，
      // 锁顺序恒为「advisory 用户锁 → auth_refresh_token 行锁」。
      await this.authRefreshRepo.lockUserSessionScope(preCheck.userId, em)
    }

    if (
      preCheck !== null &&
      !preCheck.revoked &&
      preCheck.absoluteExpiresAt !== null &&
      AppDayjs(preCheck.absoluteExpiresAt).isBefore(AppDayjs())
    ) {
      await this.revokeRTForUserDevice(
        preCheck.userId,
        preCheck.deviceId,
        undefined,
        WalnutAdminConstRevokeRTType.versionUpgrade,
        { clientType: preCheck.clientType, sessionId },
      )
      this.authMetrics?.recordSecurityError({ code: 40123, scope: 'http' })
      throw new WalnutAdminExceptionSessionAbsoluteExpired()
    }

    // BE-10：仅**确认键缺失**才撤销现役 RT（Redis 读失败 40101 但不撤销/不删会话）；
    // 事务外预检负责 missing 撤销、锁内复检关闭竞态，两侧读失败都 fail-closed 零副作用；
    // realm/ct 不一致归 40121（不撤销）。
    if (preCheck !== null && !preCheck.revoked) {
      const sessionCheck = await this.checkAuthSessionMatch(
        preCheck.userId,
        preCheck.deviceId,
        sessionId,
        preCheck.realm ?? 'admin',
        preCheck.clientType ?? 'admin-web',
      )

      if (sessionCheck === 'error') {
        this.logger.warn(
          `Refresh denied: auth session read failed ` +
            `(jti=${digestLogIdentifier(preCheck.jti)}, session=${sessionId})`,
        )
        throw new WalnutAdminExceptionAccessTokenExpired()
      }

      if (sessionCheck === 'missing') {
        this.logger.warn(
          `Refresh denied: auth session missing ` +
            `(jti=${digestLogIdentifier(preCheck.jti)}, session=${sessionId})`,
        )
        await this.revokeRTForUserDevice(
          preCheck.userId,
          preCheck.deviceId,
          undefined,
          WalnutAdminConstRevokeRTType.userKickOther,
          { clientType: preCheck.clientType, sessionId },
        )
        throw new WalnutAdminExceptionAccessTokenExpired()
      }

      if (sessionCheck === 'mismatch') {
        this.logger.warn(
          `Refresh denied: auth session mismatch ` +
            `(jti=${digestLogIdentifier(preCheck.jti)}, session=${sessionId})`,
        )
        throw new WalnutAdminExceptionClientMismatch()
      }
    }

    // Step 1 - get refresh token record（事务内轮换读腿，持悲观写锁串行化「读校验+
    // 撤销+插入」整组写腿；重放拦截靠行级撤销 —— 等锁者读到的旧行必已 revoked）
    const record = await this.authRefreshRepo.findByJti(jti, em, { lock: true })

    // no record
    if (!record) {
      throw new WalnutAdminExceptionRefreshTokenExpired()
    }

    // 锁内读到行之后、任何撤销分支之前再校验一次归属（入口到事务之间行可能
    // 被并发改写；这里以锁内快照为准）。
    this.assertMfaCallerOwnsRefreshToken(record, deviceId, options?.userId)

    // token revoked（并发/顺序重放：胜者已把旧行置撤销，等锁者读到撤销行在此被拦；
    // 轮换旧 jti 超过宽限期被重放 → 撤销该设备全部会话 + 40124）
    if (record.revoked) {
      await this.handleRevokedRefreshToken(record, em)
    }

    // device id not match
    if (record.deviceId !== deviceId) {
      throw new WalnutAdminExceptionRefreshTokenExpired()
    }

    // RT JWT 的 sid 与行上的 session_id 必须一致；旧行（session_id 为空）在
    // updateRefreshToken 里回填。不一致说明 cookie RT 被换到别的会话上 —— 拒绝。
    if (
      record.sessionId !== null &&
      normalizeSessionId(record.sessionId) !== normalizeSessionId(sessionId)
    ) {
      this.logger.warn(
        `Refresh denied: session mismatch (jti=${digestLogIdentifier(record.jti)}, rowSession=${record.sessionId}, tokenSession=${sessionId})`,
      )
      throw new WalnutAdminExceptionRefreshTokenExpired()
    }

    // ②：legacy 行（session_id IS NULL）没有会话绑定，不接受 MFA 轮换 —— 否则
    // 同用户同设备上另一端的会话可借它换发（sid 由调用方 AT 决定、行上无对照）。
    // 返回 40101 引导客户端先走一次 refresh：updateRefreshToken 会用 RT JWT 的 sid 回填该列，之后 MFA verify 即可正常轮换。
    if (options?.userId !== undefined && record.sessionId === null) {
      this.logger.warn(
        `MFA refresh rotation denied: legacy RT row without session_id (jti=${digestLogIdentifier(record.jti)})`,
      )
      throw new WalnutAdminExceptionAccessTokenExpired()
    }

    // 刷新一致性（RT 行权威）：请求声明只在显式传入时参与；realm 由行 client_type
    // 推导。比较统一由 AuthPolicyService.evaluateRefresh 提供；K6 起不一致一律 40121。
    const rowClientType = record.clientType ?? 'admin-web'
    const rowRealm = record.realm ?? 'admin'
    const requestClientType = options?.clientType

    // F-04：端策略读失败必须受控 40122，不能回落内置默认（status=true）继续轮换。
    // 在读 shareToken / 一致性之前判断：共享读腿失败同样 40122，不把读失败误报成 40121。
    // 读失败结果不写 60s 缓存（BE-15），恢复后首个成功读取即恢复轮换。
    const policyMeta = await this.clientPolicyService.resolveWithMeta(rowRealm, rowClientType)
    if (policyMeta.readFailed) {
      this.logger.warn(
        `Refresh denied: client policy read failed ` +
          `(jti=${digestLogIdentifier(record.jti)}, realm=${rowRealm}, client=${rowClientType})`,
      )
      throw new WalnutAdminExceptionClientNotAllowed()
    }
    const policy = policyMeta.policy

    const shareAllowed =
      requestClientType !== undefined && requestClientType !== rowClientType
        ? await this.clientPolicyService.isShareTokenAllowed(rowRealm, rowClientType)
        : false

    const refreshDecision = this.authPolicyService.evaluateRefresh({
      rowRealm,
      rowClientType,
      requestClientType,
      shareAllowed,
    })

    if (!refreshDecision.allow) {
      this.logger.warn(
        `Refresh denied: consistency mismatch ` +
          `(jti=${digestLogIdentifier(record.jti)}, rowClient=${rowClientType}, ` +
          `requested=${requestClientType ?? 'undeclared'}, rowRealm=${rowRealm})`,
      )
      throw new WalnutAdminExceptionClientMismatch()
    }

    if (!policy.status) {
      throw new WalnutAdminExceptionClientNotAllowed()
    }
    // 载体无 CAP 能力但策略 require_cap=true 时，轮换只会续出永远过不了
    // access guard 的会话；能力声明是唯一判据（ADR 0044：mobile-app /
    // admin-desktop 已具备 cap-js，不再按 isBrowserClientType 拒绝）。
    if (!resolveCapabilityObligation(rowClientType, policy.requireCap).satisfiable) {
      throw new WalnutAdminExceptionClientNotAllowed()
    }

    // BE-10：锁内再核一次会话（防预检到轮换之间的竞态）；缺失/读失败 40101、不匹配 40121，
    // 均不进入任何轮换写腿（现役行由下一次预检撤销 / 自然过期；读失败不回滚也不撤销）。
    const sessionMatch = await this.checkAuthSessionMatch(
      record.userId,
      record.deviceId,
      sessionId,
      rowRealm,
      rowClientType,
    )
    if (sessionMatch === 'error') {
      this.logger.warn(
        `Refresh denied: auth session read failed inside transaction ` +
          `(jti=${digestLogIdentifier(record.jti)}, session=${sessionId})`,
      )
      throw new WalnutAdminExceptionAccessTokenExpired()
    }
    if (sessionMatch === 'missing') {
      throw new WalnutAdminExceptionAccessTokenExpired()
    }
    if (sessionMatch === 'mismatch') {
      throw new WalnutAdminExceptionClientMismatch()
    }

    // 绝对上限 —— 到点即拒绝（撤销由上面的非事务预检完成；事务内抛错会回滚，
    // 不在这里补写）。
    let rotatedAbsoluteExpiresAt = record.absoluteExpiresAt
    if (record.absoluteExpiresAt && AppDayjs(record.absoluteExpiresAt).isBefore(AppDayjs())) {
      this.authMetrics?.recordSecurityError({ code: 40123, scope: 'http' })
      throw new WalnutAdminExceptionSessionAbsoluteExpired()
    }

    // refresh token expired
    // manually revoke it
    if (AppDayjs(record.expiredAt).isBefore(AppDayjs())) {
      await this.revokeRTForUserDevice(record.userId, record.deviceId, em, undefined, {
        clientType: record.clientType,
        sessionId,
      })
      throw new WalnutAdminExceptionRefreshTokenExpired()
    }

    // legacy 行 absolute_expires_at=NULL —— 轮换时按当前策略回填，
    // 避免旧会话永远没有绝对上限（迁移已回填 expired_at，这里覆盖迁移后新建的坏行）。
    if (rotatedAbsoluteExpiresAt === null) {
      const ttl = await this.clientPolicyService.resolveAbsoluteTtlSeconds(policy)
      rotatedAbsoluteExpiresAt = AppDayjs().add(ttl, 'seconds').toDate()
    }

    // Step 1.5 - 设备状态闸门（服务层纵深） controller 已不再是 DeviceFree（DeviceGuard 在前），这里再拦一次是**故意的冗余**：
    // 该方法是所有续 AT 路径的唯一出口，即使将来有人再给 refresh 端点加回 DeviceFree、
    // 或经 mfa / totp / webauthn 端点间接走到这里，被封禁的设备也拿不到新 AT。
    await this.assertDeviceUsable(record.deviceId)

    // 授权版本在**读角色之前**取一次，签 AT 前再复读 —— 否则
    // 「读角色（旧）→ 并发角色变更 INCR → 读 av（新）」会用新 av 给旧角色签名，
    // 版本校验通过但权限已回退。两次不一致 ⇒ 40120（事务回滚，客户端重试）。
    const avBefore = await this.cacheAuthzService.getVersion(record.userId)

    // Step 2 - get user with user id
    const user = await this.sysUserRepoService.findUserByUserId(record.userId, em)
    if (!user) {
      throw new WalnutAdminExceptionRefreshTokenExpired()
    }

    // Step 2.5 - populate role infos（junction 组装，对照 Mongo 版 populate virtual）
    const populatedUser = await this.sysUserSharedService.getUserWithPopulatedRoles(user, em)

    // Step 3 - check user status
    await this.sysUserSharedService.checkUserAndRoleStatus(populatedUser)

    // Step 3.5 - check user device trusted status
    const isTrusted = await this.sysUserDeviceSharedService.getUserDeviceTrusted(
      record.userId,
      record.deviceId,
      em,
    )

    // Step 4 - construct access token payload
    const tokenPayload = await this.tokenService.getJwtAccessTokenPayload(populatedUser, {
      isTrusted,
      clientType: rowClientType,
    })

    // Step 5 - rotate refresh token（旧行撤销 + 新行插入，同事务；拿新 jti 回种 cookie）
    // realm / clientType 都取 RT 行（登录快照权威值）：轮换不改变端与域，
    // 避免「行 realm 与 client_type 推导 realm 不一致」的旧行在轮换后被放大成新行。
    const newJti = await this.updateRefreshToken(record, sessionId, em, {
      realm: rowRealm,
      clientType: rowClientType,
      absoluteExpiresAt: rotatedAbsoluteExpiresAt ?? undefined,
    })

    // Step 6 - touch auth session ttl
    await this.authSessionService.touchAuthSessionTTL(record.userId, record.deviceId, sessionId)

    // 不再 touch MFA verified 缓存 —— 旧实现每次刷新把 TTL 拉满到 RT 有效期，
    // 一次验证被无限续期。现在缓存 TTL 固定为 AT 有效期，刷新不延长。

    // 签 AT 前复读授权版本，必须与读角色前一致（防角色读→版本读竞态）
    const av = await this.cacheAuthzService.getVersion(record.userId)
    if (av !== avBefore) {
      throw new WalnutAdminExceptionAuthzVersionStale()
    }

    const accessToken = await this.tokenService.generateJwtAccessToken({
      ...tokenPayload,
      mfaSetupRequired: resolveMfaSetupRequiredByPolicy(policy),
      sid: sessionId,
      av,
    })

    // 刷新时重建实时授权快照（tokenPayload 来自本次实时 DB 读）
    try {
      await this.cacheAuthzService.setLiveSnapshot(record.userId, {
        av,
        roleIds: tokenPayload.roleIds,
        roleNames: tokenPayload.roleNames,
        roleMode: tokenPayload.roleMode,
        currentRole: tokenPayload.currentRole ?? null,
        currentRoleName: tokenPayload.currentRoleName,
        mfaSetup: tokenPayload.mfaSetup,
        realm: tokenPayload.realm ?? record.realm ?? 'admin',
      })
    } catch (error) {
      this.logger.warn(
        `Failed to refresh live authz snapshot for user ${record.userId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    }

    // return access token + new jti（调用方据此回种 RT_JTI cookie）+ RT 行的
    // client_type（响应体是否回 jti 的判据 —— 服务端权威值，不是客户端自报）
    return { accessToken, jti: newJti, clientType: rowClientType }
  }
}
