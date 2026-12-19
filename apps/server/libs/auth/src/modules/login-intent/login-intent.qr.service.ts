import type { IWalnutAdminClientType, IWalnutAdminRealm } from '@walnut/contract'
import type { EntityManager } from 'typeorm'
import type { ILoginIntentFailure, ILoginIntentState, ILoginIntentView } from './login-intent.types'
import { HttpException, Injectable, Logger } from '@nestjs/common'
import { WalnutAdminExceptionTooManyRequestsRateLimited } from '@walnut-server/exceptions/base.exception'
import { WalnutAdminExceptionDataNotFound } from '@walnut-server/exceptions/base/404'
import {
  WalnutAdminExceptionClientMismatch,
  WalnutAdminExceptionClientNotAllowed,
  WalnutAdminExceptionDuplicateSignIn,
} from '@walnut-server/exceptions/business/auth'
import {
  WalnutAdminExceptionQrExchangeDeviceMismatch,
  WalnutAdminExceptionQrExchangeInvalid,
  WalnutAdminExceptionQrTicketAlreadyScanned,
  WalnutAdminExceptionQrTicketExpired,
  WalnutAdminExceptionQrTicketInvalid,
  WalnutAdminExceptionQrTicketLimit,
  WalnutAdminExceptionQrTicketScannerMismatch,
  WalnutAdminExceptionQrTicketStateConflict,
} from '@walnut-server/exceptions/business/login-intent'
import {
  SysUserDeviceRepositoryService,
  SysUserRepositoryService,
  SysUserSharedService,
} from '@walnut-server/identity'
import {
  CARRIER_REALM_CEILING,
  DefaultClientType,
  DefaultRealm,
  isBrowserClientType,
  isChannelAllowedForRealm,
  isChannelAllowedOnCarrier,
  isWalnutAdminClientType,
  isWalnutAdminRealm,
  LoginChannel,
} from '@walnut/contract'
import { resolveQrConfirmationDecision } from '../admission/auth-policy.resolver'
import { AuthClientPolicyService } from '../client/client-policy.service'
import { AuthSharedService } from '../shared/shared.service'
import { LoginIntentAuditService } from './login-intent.audit'
import { LoginIntentMetricsService } from './login-intent.metrics'
import { LoginIntentPreflightService } from './login-intent.preflight'
import { LoginIntentRateService } from './login-intent.rate.service'
import { LoginIntentSettingService } from './login-intent.setting.service'
import { LoginIntentTicketService, resolveCreateAllowedRealms } from './login-intent.ticket.service'
import {
  getLoginIntentRef,
  hashLoginIntentHandle,
  LOGIN_INTENT_TERMINAL_TOMBSTONE_MS,
  LoginIntentKind,
  resolveLoginIntentFailureCode,
} from './login-intent.types'

/**
 * QR 服务端编排（计划 §3.1 / §3.2 / §7.3 Q1 + Q3）：只做「HTTP 语义 ↔ Q0 状态机」的翻译。
 * 每操作先过 `app.auth.qrcode`（未配置 / 0 → 50301）；scan/confirm 与 exchange 显式校验
 * `realm === 'admin'`；exchange 用票内 `web.clientType` 重建上下文；业务失败按 Q0 映射。
 *
 * Q3：Redis 维度限流（42901 + retryAfterSec）、`login_intent_*` 审计与 exchange 的
 * `sys_log_auth(type='qrcode')`、受控指标、40109 预检（reject 不消费票）。SSE 属 Q4。
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md
 */

/** 二维码 payload 固定形状：ticket 只在 fragment（不进 query / path / Referrer） */
export const QR_LOGIN_PAYLOAD_PREFIX = 'walnut-admin://auth/qr#t='

export function buildQrPayload(ticket: string): string {
  return `${QR_LOGIN_PAYLOAD_PREFIX}${ticket}`
}

/** 发起端（Web）传输事实；由 controller 从请求解析后传入 */
export interface ILoginIntentQrWebFacts {
  deviceId: string
  clientType: IWalnutAdminClientType
  origin: string
  uaLabel: string
  region?: string | null
  ipHash: string
}

/** 确认端身份；`userName` 只用于 scan 响应里的掩码账号（不是状态机绑定字段） */
export interface ILoginIntentQrConfirmer {
  userId: string
  realm: IWalnutAdminRealm
  deviceId: string
  clientType: IWalnutAdminClientType
  sid: string
  userName?: string
}

export interface ILoginIntentQrCreateResult {
  /** 新建 / replace 时为 ticket 原文；命中同设备活跃票（reused）时为 null（Q0 不存原文） */
  ticket: string | null
  expiresAt: number
  matchCode: string
  qrPayload: string | null
  reused: boolean
  version: number
  targetRealm: IWalnutAdminRealm | null
}

export interface ILoginIntentQrStatusResult {
  state: ILoginIntentState
  version: number
  targetRealm: IWalnutAdminRealm | null
  /** 仅在票上已有 approve 时返回（状态 / 版本之外唯一暴露的账号信息） */
  approved: { userNameMasked: string } | null
}

export interface ILoginIntentQrScanResult {
  state: ILoginIntentState
  version: number
  matchCode: string
  origin: string
  uaLabel: string
  region: string | null
  createdAt: number
  expiresAt: number
  targetRealm: IWalnutAdminRealm | null
  account: { userNameMasked: string }
}

export interface ILoginIntentQrConfirmResult {
  state: ILoginIntentState
  version: number
}

export interface ILoginIntentQrCancelResult {
  state: ILoginIntentState
  version: number
}

export interface ILoginIntentQrExchangeResult {
  accessToken: string
  sessionKey: string
  /** 所有登录方式统一返回的 per-session 加密 key（与 sessionKey 用途分离；见 AuthSuccessDTO） */
  sessionExportKey?: string
  refreshTokenJti: string
  clientType: IWalnutAdminClientType
  sessionId: string
}

/** exchange 的传输事实（只用于 sys_log_auth 的审计列；不含 ticket / token / 账号） */
export interface ILoginIntentQrExchangeAuditFacts {
  ip?: string | null
  os?: string | null
  browser?: string | null
}

export type ILoginIntentQrConfirmDecision = 'approve' | 'deny'

/** 用户名校验式掩码：保留首尾字符，中间逐字符打码；长度不足时只保留首字符。 */
export function maskAccountName(userName: string): string {
  // eslint-disable-next-line no-control-regex -- 与 Q0 的 UA 清洗同口径，剥掉控制字符
  const name = userName.replace(/[\u0000-\u001F\u007F]/g, '').trim()

  if (name === '') return ''
  if (name.length <= 2) return `${name[0]}*`

  return `${name[0]}${'*'.repeat(name.length - 2)}${name[name.length - 1]}`
}

@Injectable()
export class LoginIntentQrService {
  private readonly logger = new Logger(LoginIntentQrService.name)

  /**
   * `login_intent_expire` 的进程内去重：status 每 2s 轮询会把同一张过期票读很多次，
   * 审计事件只应在「首次惰性发现」时出现。键是 intentRef（摘要前缀），值只是本进程
   * 的观察时间；不参与业务判定、不落 Redis、不构成第二套状态。多副本各记一次是可接受的。
   */
  private readonly expireAuditAt = new Map<string, number>()

  constructor(
    private readonly ticketService: LoginIntentTicketService,
    private readonly settingService: LoginIntentSettingService,
    private readonly authSharedService: AuthSharedService,
    private readonly sysUserRepoService: SysUserRepositoryService,
    private readonly sysUserSharedService: SysUserSharedService,
    private readonly rateService: LoginIntentRateService,
    private readonly auditService: LoginIntentAuditService,
    private readonly metricsService: LoginIntentMetricsService,
    private readonly preflightService: LoginIntentPreflightService,
    private readonly clientPolicyService: AuthClientPolicyService,
    private readonly sysUserDeviceRepoService: SysUserDeviceRepositoryService,
  ) {}

  // ── 发起端（Web）──────────────────────────────────────────────────────────────

  /** 创建 QR 票；同设备窗口内再次创建时按 Q0 幂等语义返回（ticket 为 null，调用方用 replace 重建） */
  async create(input: {
    web: ILoginIntentQrWebFacts
    replace?: boolean
    targetRealm?: IWalnutAdminRealm | null
  }): Promise<ILoginIntentQrCreateResult> {
    await this.settingService.assertQrEnabled()

    const targetRealm = input.targetRealm ?? null

    try {
      if (targetRealm !== null) {
        await this.assertCreateTargetRealmAllowed(input.web.clientType, targetRealm)
      }

      await this.rateService.assertCreate({
        deviceId: input.web.deviceId,
        ipDigest: input.web.ipHash,
      })
    } catch (error) {
      this.auditService.create({
        outcome: 'failure',
        reason:
          error instanceof WalnutAdminExceptionTooManyRequestsRateLimited
            ? this.rateReasonOf(error)
            : this.auditReasonOf(error, null),
        intentRef: null,
        webDeviceId: input.web.deviceId,
        clientType: input.web.clientType,
        realm: targetRealm,
      })
      this.recordMetric('create', input.web.clientType, this.metricResultOfError(error))
      throw error
    }

    const result = await this.ticketService.create({
      kind: LoginIntentKind.QR,
      web: input.web,
      replace: input.replace === true,
      targetRealm,
    })

    if (!result.ok) {
      this.auditService.create({
        outcome: 'failure',
        reason: result.error.reason,
        intentRef: result.error.intentRef ?? null,
        webDeviceId: input.web.deviceId,
        clientType: input.web.clientType,
        realm: targetRealm,
      })
      this.recordMetric('create', input.web.clientType, 'failure')
      this.throwFailure(result.error)
    }

    const { view, ticket, reused, intentRef } = result.value

    // 幂等命中（同设备活跃票）单独记 `reuse`：不代表创建失败，也不产生新票。
    this.auditService.create({
      outcome: 'success',
      reason: reused ? 'reused' : 'created',
      intentRef,
      webDeviceId: input.web.deviceId,
      clientType: input.web.clientType,
      realm: view.targetRealm,
    })
    this.recordMetric('create', input.web.clientType, reused ? 'reuse' : 'success')

    return {
      ticket,
      expiresAt: view.expiresAt,
      matchCode: view.matchCode,
      qrPayload: ticket === null ? null : buildQrPayload(ticket),
      reused,
      version: view.version,
      targetRealm: view.targetRealm,
    }
  }

  /** 发起端轮询：只回 state / version / 掩码账号；不返回 ticket / token / 原始账号 */
  async getStatus(input: {
    ticket: string
    webDeviceId: string
  }): Promise<ILoginIntentQrStatusResult> {
    await this.settingService.assertQrEnabled()

    const intentRef = this.intentRefOf(input.ticket)

    try {
      await this.rateService.assertStatus({ deviceId: input.webDeviceId, ticket: input.ticket })
    } catch (error) {
      this.recordMetric('status', null, this.metricResultOfError(error))
      throw error
    }

    const result = await this.ticketService.getStatus({
      handle: { kind: LoginIntentKind.QR, ticket: input.ticket },
      webDeviceId: input.webDeviceId,
    })

    if (!result.ok) {
      const metric = this.metricResultOfFailure(result.error)
      this.recordMetric('status', null, metric)
      if (metric === 'expired') {
        this.auditExpireOnce(intentRef, result.error.state, input.webDeviceId, null, null)
      }
      this.throwFailure(result.error)
    }

    const view = result.value.view
    const metric = view.state === 'EXPIRED' ? 'expired' : 'success'
    this.recordMetric('status', view.web.clientType, metric)

    if (view.state === 'EXPIRED') {
      this.auditExpireOnce(
        intentRef,
        view.state,
        input.webDeviceId,
        view.web.clientType,
        view.targetRealm,
      )
    }

    const approved =
      view.approve === null
        ? null
        : { userNameMasked: await this.maskUserNameById(view.approve.userId) }

    return {
      state: view.state,
      version: view.version,
      targetRealm: view.targetRealm,
      approved,
    }
  }

  /** 发起端取消：非终态 → CANCELLED；终态幂等返回当前状态 */
  async cancel(input: {
    ticket: string
    webDeviceId: string
  }): Promise<ILoginIntentQrCancelResult> {
    await this.settingService.assertQrEnabled()

    const intentRef = this.intentRefOf(input.ticket)
    const result = await this.ticketService.cancel({
      handle: { kind: LoginIntentKind.QR, ticket: input.ticket },
      webDeviceId: input.webDeviceId,
    })

    if (!result.ok) {
      const metric = this.metricResultOfFailure(result.error)
      this.recordMetric('cancel', null, metric)
      this.auditService.cancel({
        outcome: 'failure',
        reason: result.error.reason,
        intentRef,
        webDeviceId: input.webDeviceId,
        clientType: DefaultClientType,
        realm: null,
      })
      if (metric === 'expired') {
        this.auditExpireOnce(intentRef, result.error.state, input.webDeviceId, null, null)
      }
      this.throwFailure(result.error)
    }

    const view = result.value.view

    if (view.state === 'EXPIRED') {
      this.recordMetric('cancel', view.web.clientType, 'expired')
      this.auditExpireOnce(
        intentRef,
        view.state,
        input.webDeviceId,
        view.web.clientType,
        view.targetRealm,
      )
    } else {
      this.recordMetric('cancel', view.web.clientType, 'success')
      this.auditService.cancel({
        intentRef,
        webDeviceId: input.webDeviceId,
        clientType: view.web.clientType,
        realm: view.targetRealm,
      })
    }

    return { state: view.state, version: view.version }
  }

  /**
   * 兑换：APPROVED + Web device 匹配 → CONSUMING → 签发（票内 `web.clientType`）→ CONSUMED。
   * 签发失败（如 40109）回滚到 APPROVED（同 owner + 租约内才允许，Q0 语义）。
   * Q3：consume 前先限流 + 40109 预检（reject 不消费票）；成功 / 失败都写 qrcode 审计行。
   */
  async exchange(input: {
    ticket: string
    webDeviceId: string
    /** 请求显式声明的端；只做一致性校验（未声明时不参与，票内值权威） */
    declaredClientType?: IWalnutAdminClientType | null
    em?: EntityManager
    /** 仅用于 sys_log_auth 的审计列（ip / os / browser）；不含凭据 */
    audit?: ILoginIntentQrExchangeAuditFacts | null
  }): Promise<ILoginIntentQrExchangeResult> {
    await this.settingService.assertQrEnabled()

    const handle = { kind: LoginIntentKind.QR, ticket: input.ticket } as const
    const intentRef = this.intentRefOf(input.ticket)
    let auditView: ILoginIntentView | null = null

    try {
      await this.rateService.assertExchange({
        deviceId: input.webDeviceId,
        ticket: input.ticket,
      })

      // 预检只读（GET），不迁移状态；真正的并发赢家仍由 consume 的 Lua CAS 裁决。
      auditView = await this.ticketService.readRecord(handle)
      await this.assertExchangePreflight(auditView, input)

      const consumed = await this.ticketService.consume({
        handle,
        webDeviceId: input.webDeviceId,
      })

      if (!consumed.ok) {
        this.throwFailure(consumed.error)
      }

      const { view, owner } = consumed.value
      auditView = view
      let issued = false

      try {
        // 请求自报端只做一致性校验：票内 web.clientType 是服务端写入值，兑换以它为准。
        if (
          input.declaredClientType !== undefined &&
          input.declaredClientType !== null &&
          input.declaredClientType !== view.web.clientType
        ) {
          throw new WalnutAdminExceptionClientMismatch()
        }

        // 显式 realm 校验（纵深）：attach / approve 同域、落在票快照 allowedRealms、
        // 并满足 targetRealm（中立票按确认端域；legacy v1 归一为 admin-only）。
        this.assertIntentRealm(view)
        this.assertWebDevice(view.web, input.webDeviceId)

        const approve = view.approve
        if (approve === null) {
          // consume 已保证 APPROVED，这里只是类型收窄 / 防御。
          throw new WalnutAdminExceptionQrTicketStateConflict()
        }

        // 兑换前再按运行时策略复核一次（fail-closed：读失败 / 停用 / 关闭 QR 均 40122）。
        await this.assertExchangePolicyAllowed(view)

        // 用户 / 角色 / 设备事实必须在 **system 读腿**里取：request 事务是 anonymous RLS 作用域，
        // sys_user 对 walnut_app 不可见（OTP 的登录身份解析同样走独立 system 事务）。
        const user = await this.sysUserRepoService.findUserByUserId(approve.userId)

        if (user === null || user === undefined) {
          throw new WalnutAdminExceptionDataNotFound()
        }

        const effectiveRealm = user.realm ?? approve.realm
        if (effectiveRealm !== approve.realm) {
          // 确认后账号域变化：票快照不再匹配账号，拒绝签发（fail-closed）。
          throw new WalnutAdminExceptionClientNotAllowed()
        }

        // 兑换成功 = 这台 Web 设备此刻真实活跃：先 touch 该 (userId, webDeviceId) 行的
        // last_active_at，再组装 AT 的 mfaVerified（否则 Web 心跳缺失会让已 trusted 且未过期
        // 的设备 last_active_at 恒 NULL）。trusted/到期判定不变；无行不创建（首次设备仍走 MFA）。
        await this.sysUserDeviceRepoService.touchUserDeviceLastActiveAt(
          approve.userId,
          input.webDeviceId,
          input.em,
        )

        // 用票内端重建上下文：不固定写 admin-web（桌面端兑换仍是 admin-desktop）。
        // payload.realm 取自用户行（账号域权威）；策略键与签发均按 (user.realm, web.clientType)。
        const payload = await this.sysUserSharedService.getAccessTokenPayloadWhenUserExisted(
          user,
          input.webDeviceId,
          input.em,
          view.web.clientType,
        )

        const tokens = await this.authSharedService.generateAuthTokens(
          payload,
          input.webDeviceId,
          input.em,
          undefined,
          {
            clientType: view.web.clientType,
            isBrowser: isBrowserClientType(view.web.clientType),
            declared: true,
          },
        )

        issued = true

        const completed = await this.ticketService.completeConsume({ handle, owner })

        if (!completed.ok) {
          // 已签发但租约丢失：票已按 CONSUMED 收敛（fail-closed），不返回 token。
          this.logger.warn(
            `QR exchange completed without lease: intentRef=${completed.error.intentRef ?? 'unknown'}, ` +
              `reason=${completed.error.reason}`,
          )
          throw new WalnutAdminExceptionQrTicketStateConflict()
        }

        this.auditService.consume({
          outcome: 'success',
          reason: 'issued',
          intentRef,
          webDeviceId: input.webDeviceId,
          clientType: view.web.clientType,
          userId: approve.userId,
          realm: approve.realm,
        })
        this.recordMetric('exchange', view.web.clientType, 'success')
        await this.auditService.recordQrExchange({
          success: true,
          intentRef,
          clientType: view.web.clientType,
          webDeviceId: input.webDeviceId,
          userId: approve.userId,
          realm: approve.realm,
          ip: input.audit?.ip ?? null,
          os: input.audit?.os ?? null,
          browser: input.audit?.browser ?? null,
        })

        return {
          accessToken: tokens.accessToken,
          sessionKey: tokens.authSessionKey,
          ...(tokens.sessionExportKey === undefined
            ? {}
            : { sessionExportKey: tokens.sessionExportKey }),
          refreshTokenJti: tokens.refreshTokenJti,
          clientType: tokens.clientType,
          sessionId: tokens.sessionId,
        }
      } catch (error) {
        // 只回滚「尚未签发」的失败；签发成功后的 complete 失败由 CONSUMING 租约收敛兜底，
        // 不能再改回 APPROVED（否则同一张票可二次兑换）。
        if (!issued) {
          const aborted = await this.ticketService.abortConsume({ handle, owner })
          if (!aborted.ok) {
            this.logger.warn(
              `QR exchange abort failed: intentRef=${aborted.error.intentRef ?? 'unknown'}, ` +
                `reason=${aborted.error.reason}`,
            )
          }
        }

        throw error
      }
    } catch (error) {
      const clientType = auditView?.web.clientType ?? input.declaredClientType ?? DefaultClientType
      const userId = auditView?.approve?.userId ?? null
      const auditRealm = this.auditRealmOf(auditView)
      const metric = this.metricResultOfExchange(error, auditView)

      this.auditService.consume({
        outcome: 'failure',
        reason: this.auditReasonOf(error, auditView),
        intentRef,
        webDeviceId: input.webDeviceId,
        clientType,
        userId,
        realm: auditRealm,
      })

      if (metric === 'reuse') {
        this.auditService.reuse({
          intentRef,
          webDeviceId: input.webDeviceId,
          clientType,
          reason: 'consumed',
          realm: auditRealm,
        })
      }

      if (metric === 'expired') {
        this.auditExpireOnce(intentRef, auditView?.state, input.webDeviceId, clientType, auditRealm)
      }

      this.recordMetric('exchange', clientType, metric)
      await this.auditService.recordQrExchange({
        success: false,
        code: this.responseCodeOf(error),
        intentRef,
        clientType,
        webDeviceId: input.webDeviceId,
        userId,
        // 未知中立票失败无账号 / 目标可考时退回 DefaultRealm（schema NOT NULL 的最低要求）
        realm: auditRealm ?? DefaultRealm,
        ip: input.audit?.ip ?? null,
        os: input.audit?.os ?? null,
        browser: input.audit?.browser ?? null,
      })

      throw error
    }
  }

  // ── 确认端（App）──────────────────────────────────────────────────────────────

  /** 首次扫码绑定：PENDING → ATTACHED；写 attach.realm（按票目标 / 允许域严格同域） */
  async scan(input: {
    ticket: string
    confirmer: ILoginIntentQrConfirmer
  }): Promise<ILoginIntentQrScanResult> {
    await this.settingService.assertQrEnabled()

    const intentRef = this.intentRefOf(input.ticket)
    let recorded = false

    try {
      await this.rateService.assertScan({
        userId: input.confirmer.userId,
        deviceId: input.confirmer.deviceId,
      })
      await this.assertConfirmerAllowedForTicket(input.ticket, input.confirmer)

      const result = await this.ticketService.attach({
        handle: { kind: LoginIntentKind.QR, ticket: input.ticket },
        confirmer: {
          userId: input.confirmer.userId,
          realm: input.confirmer.realm,
          deviceId: input.confirmer.deviceId,
          clientType: input.confirmer.clientType,
          sid: input.confirmer.sid,
        },
      })

      if (!result.ok) {
        recorded = true
        this.auditService.attach({
          outcome: 'failure',
          reason: result.error.reason,
          intentRef,
          userId: input.confirmer.userId,
          deviceId: input.confirmer.deviceId,
          clientType: input.confirmer.clientType,
          realm: input.confirmer.realm,
        })
        const metric = this.metricResultOfFailure(result.error)
        this.recordMetric('scan', input.confirmer.clientType, metric)
        if (metric === 'expired') {
          this.auditExpireOnce(
            intentRef,
            result.error.state,
            input.confirmer.deviceId,
            input.confirmer.clientType,
            input.confirmer.realm,
          )
        }
        this.throwFailure(result.error)
      }

      const view = result.value.view

      this.auditService.attach({
        outcome: 'success',
        reason: 'scan',
        intentRef,
        userId: input.confirmer.userId,
        deviceId: input.confirmer.deviceId,
        clientType: input.confirmer.clientType,
        realm: view.attach?.realm ?? input.confirmer.realm,
      })
      this.recordMetric('scan', input.confirmer.clientType, 'success')

      return {
        state: view.state,
        version: view.version,
        matchCode: view.matchCode,
        origin: view.web.origin,
        uaLabel: view.web.uaLabel,
        region: view.web.region,
        createdAt: view.createdAt,
        expiresAt: view.expiresAt,
        targetRealm: view.targetRealm,
        account: { userNameMasked: maskAccountName(input.confirmer.userName ?? '') },
      }
    } catch (error) {
      if (!recorded) {
        this.auditService.attach({
          outcome: 'failure',
          reason: this.auditReasonOf(error, null),
          intentRef,
          userId: input.confirmer.userId,
          deviceId: input.confirmer.deviceId,
          clientType: input.confirmer.clientType,
          realm: input.confirmer.realm,
        })
        this.recordMetric('scan', input.confirmer.clientType, this.metricResultOfError(error))
      }
      throw error
    }
  }

  /** 确认 / 拒绝：与 scan 绑定逐字段一致；确认端 realm 必须满足票目标 / 允许域矩阵 */
  async confirm(input: {
    ticket: string
    confirmer: ILoginIntentQrConfirmer
    decision: ILoginIntentQrConfirmDecision
  }): Promise<ILoginIntentQrConfirmResult> {
    await this.settingService.assertQrEnabled()

    const intentRef = this.intentRefOf(input.ticket)
    let recorded = false

    try {
      await this.rateService.assertConfirm({
        userId: input.confirmer.userId,
        deviceId: input.confirmer.deviceId,
      })
      await this.assertConfirmerAllowedForTicket(input.ticket, input.confirmer)

      const confirmer = {
        userId: input.confirmer.userId,
        realm: input.confirmer.realm,
        deviceId: input.confirmer.deviceId,
        clientType: input.confirmer.clientType,
        sid: input.confirmer.sid,
      }
      const handle = { kind: LoginIntentKind.QR, ticket: input.ticket } as const

      const result =
        input.decision === 'approve'
          ? await this.ticketService.approve({ handle, confirmer, method: 'confirm' })
          : await this.ticketService.deny({ handle, confirmer })

      if (!result.ok) {
        recorded = true
        this.recordConfirmAuditFailure(input.confirmer, input.decision, intentRef, result.error)
        const metric = this.metricResultOfFailure(result.error)
        this.recordMetric('confirm', input.confirmer.clientType, metric)
        if (metric === 'expired') {
          this.auditExpireOnce(
            intentRef,
            result.error.state,
            input.confirmer.deviceId,
            input.confirmer.clientType,
            input.confirmer.realm,
          )
        }
        this.throwFailure(result.error)
      }

      const view = result.value.view

      if (input.decision === 'approve') {
        this.auditService.approve({
          outcome: 'success',
          reason: 'approved',
          intentRef,
          userId: input.confirmer.userId,
          deviceId: input.confirmer.deviceId,
          clientType: input.confirmer.clientType,
          method: 'confirm',
          realm: view.approve?.realm ?? input.confirmer.realm,
        })
      } else {
        this.auditService.deny({
          outcome: 'success',
          reason: 'user_denied',
          intentRef,
          userId: input.confirmer.userId,
          deviceId: input.confirmer.deviceId,
          clientType: input.confirmer.clientType,
          realm: input.confirmer.realm,
        })
      }

      this.recordMetric('confirm', input.confirmer.clientType, 'success')

      return { state: view.state, version: view.version }
    } catch (error) {
      if (!recorded) {
        this.recordConfirmAuditFailure(
          input.confirmer,
          input.decision,
          intentRef,
          undefined,
          this.auditReasonOf(error, null),
        )
        this.recordMetric('confirm', input.confirmer.clientType, this.metricResultOfError(error))
      }
      throw error
    }
  }

  // ── 内部 ─────────────────────────────────────────────────────────────────────

  /** ticket → `sha256(ticket)` 前 12 hex；审计 / 日志串联用，不是票据本身 */
  private intentRefOf(ticket: string): string {
    return getLoginIntentRef(hashLoginIntentHandle(ticket))
  }

  /**
   * exchange 的 40109 预检：只在票已是 APPROVED、Web 设备匹配、快照 / 矩阵合法、
   * 且尚未过 claim/硬窗口时读 policy + 现役 RT 行。未过 APPROVED / 已过期 / 设备不匹配 /
   * 快照非法时跳过，让 `consume` 按 Q0 的唯一错误映射回答（避免在错误票据上泄露 40109
   * 或把 40054 掩盖成 40109）。两个 realm 共用同一预检（admin / app 都按账号域读策略）。
   */
  private async assertExchangePreflight(
    view: ILoginIntentView | null,
    input: {
      webDeviceId: string
      em?: EntityManager
    },
  ): Promise<void> {
    if (view === null || view.state !== 'APPROVED' || view.approve === null) {
      return
    }

    // 快照 / 跨域非法的票走 Q0 的 REALM_MISMATCH → 40054；不能在这里先报 40109 / 40122。
    if (!this.isIntentRealmSnapshotValid(view)) {
      return
    }

    if (view.web.deviceId !== input.webDeviceId) {
      return
    }

    const now = Date.now()
    const claimDeadline = view.claimDeadline ?? Number.POSITIVE_INFINITY

    if (now >= claimDeadline || now >= view.expiresAt) {
      return
    }

    await this.assertExchangePolicyAllowed(view)

    await this.preflightService.assertExchangeAllowed({
      userId: view.approve.userId,
      realm: view.approve.realm,
      deviceId: input.webDeviceId,
      clientType: view.web.clientType,
      em: input.em,
    })
  }

  /** 运行时策略复核：只允许收窄快照；读失败 / 停用 / 关闭 QR 通道 → 40122 fail-closed */
  private async assertRealmPolicyAllowed(
    realm: IWalnutAdminRealm,
    clientType: IWalnutAdminClientType,
  ): Promise<void> {
    if (
      !isWalnutAdminRealm(realm) ||
      !isWalnutAdminClientType(clientType) ||
      !CARRIER_REALM_CEILING[clientType]?.includes(realm) ||
      !isChannelAllowedForRealm(realm, LoginChannel.QR) ||
      !isChannelAllowedOnCarrier(clientType, LoginChannel.QR)
    ) {
      throw new WalnutAdminExceptionClientNotAllowed()
    }

    const meta = await this.clientPolicyService.resolveWithMeta(realm, clientType)
    if (
      meta.readFailed === true ||
      !meta.policy.status ||
      !meta.policy.allowedLoginChannels.includes(LoginChannel.QR)
    ) {
      throw new WalnutAdminExceptionClientNotAllowed()
    }
  }

  private async assertExchangePolicyAllowed(view: ILoginIntentView): Promise<void> {
    const approve = view.approve
    if (approve === null) {
      throw new WalnutAdminExceptionQrTicketStateConflict()
    }

    await this.assertRealmPolicyAllowed(approve.realm, view.web.clientType)
  }

  /**
   * 确认端（scan / confirm）是否满足票快照的 QR 确认矩阵，并复核最终签发策略
   * `(确认端 realm, 票 web.clientType)`（停用 / 白名单关闭 / 读失败 → 40122）。
   * 未知票据直接放行给 ticketService 收敛为 40050（不泄露存在性）。
   * 旧票缺字段由 view 归一为 admin-only。
   */
  private async assertConfirmerAllowedForTicket(
    ticket: string,
    confirmer: ILoginIntentQrConfirmer,
  ): Promise<void> {
    const view = await this.ticketService.readRecord({
      kind: LoginIntentKind.QR,
      ticket,
    })
    if (view === null) {
      return
    }

    const decision = resolveQrConfirmationDecision({
      targetRealm: view.targetRealm,
      allowedRealms: view.allowedRealms,
      confirmerRealm: confirmer.realm,
      confirmerClientType: confirmer.clientType,
    })

    if (!decision.allow) {
      throw new WalnutAdminExceptionQrTicketScannerMismatch()
    }

    await this.assertRealmPolicyAllowed(confirmer.realm, view.web.clientType)
  }

  /** 票内 attach / approve / 快照的整体一致性（矩阵 + 同域 + 目标域） */
  private isIntentRealmSnapshotValid(view: ILoginIntentView): boolean {
    if (view.attach === null || view.approve === null) return false
    if (view.attach.realm !== view.approve.realm) return false

    return resolveQrConfirmationDecision({
      targetRealm: view.targetRealm,
      allowedRealms: view.allowedRealms,
      confirmerRealm: view.approve.realm,
      confirmerClientType: view.attach.clientType,
    }).allow
  }

  /** 审计 / 指标归属：优先实际确认端域，其次票目标域；中性未知票返回 null */
  private auditRealmOf(view: ILoginIntentView | null): IWalnutAdminRealm | null {
    return view?.approve?.realm ?? view?.attach?.realm ?? view?.targetRealm ?? null
  }

  /** 内部状态机已校验过；这里给调用方一个明确的本地失败点（40054） */
  private assertIntentRealm(view: ILoginIntentView): void {
    if (!this.isIntentRealmSnapshotValid(view)) {
      throw new WalnutAdminExceptionQrTicketScannerMismatch()
    }
  }

  /** confirm 的 approve / deny 失败事件（Q0 失败与异常两条路径共用） */
  private recordConfirmAuditFailure(
    confirmer: ILoginIntentQrConfirmer,
    decision: ILoginIntentQrConfirmDecision,
    intentRef: string,
    failure?: ILoginIntentFailure,
    reason?: string,
  ): void {
    const auditReason = reason ?? failure?.reason ?? 'unknown'

    if (decision === 'deny') {
      this.auditService.deny({
        outcome: 'failure',
        reason: auditReason,
        intentRef,
        userId: confirmer.userId,
        deviceId: confirmer.deviceId,
        clientType: confirmer.clientType,
        realm: confirmer.realm,
      })
      return
    }

    this.auditService.approve({
      outcome: 'failure',
      reason: auditReason,
      intentRef,
      userId: confirmer.userId,
      deviceId: confirmer.deviceId,
      clientType: confirmer.clientType,
      method: 'confirm',
      realm: confirmer.realm,
    })
  }

  private recordMetric(
    action: 'create' | 'status' | 'scan' | 'confirm' | 'exchange' | 'cancel',
    clientType: string | null,
    result: 'success' | 'failure' | 'expired' | 'reuse' | 'rate_limited',
  ): void {
    this.metricsService.record({
      kind: LoginIntentKind.QR,
      action,
      clientType,
      result,
    })
  }

  /** Q0 业务失败 → 指标结果（过期 / 重放细分） */
  private metricResultOfFailure(failure: ILoginIntentFailure): 'failure' | 'expired' | 'reuse' {
    if (failure.state === 'EXPIRED') return 'expired'
    if (failure.state === 'CONSUMED') return 'reuse'
    return 'failure'
  }

  /** 异常 → 指标结果：42901 走 rate_limited，其余按 failure */
  private metricResultOfError(error: unknown): 'failure' | 'rate_limited' {
    return error instanceof WalnutAdminExceptionTooManyRequestsRateLimited
      ? 'rate_limited'
      : 'failure'
  }

  /** exchange 的失败细分：过期 / 已消费（重放）/ 其余失败 */
  private metricResultOfExchange(
    error: unknown,
    view: ILoginIntentView | null,
  ): 'failure' | 'expired' | 'reuse' | 'rate_limited' {
    if (error instanceof WalnutAdminExceptionTooManyRequestsRateLimited) return 'rate_limited'
    if (error instanceof WalnutAdminExceptionQrTicketExpired) return 'expired'
    if (view?.state === 'EXPIRED') return 'expired'
    if (view?.state === 'CONSUMED') return 'reuse'
    return 'failure'
  }

  /** 限流失败的审计 reason（不写维度 / 键值） */
  private rateReasonOf(error: unknown): string {
    return error instanceof WalnutAdminExceptionTooManyRequestsRateLimited
      ? 'rate_limited'
      : 'internal_error'
  }

  /** 异常 → 受控审计 reason；只放枚举 / 业务码，不放异常消息 */
  private auditReasonOf(error: unknown, view: ILoginIntentView | null): string {
    if (error instanceof WalnutAdminExceptionTooManyRequestsRateLimited) return 'rate_limited'
    if (error instanceof WalnutAdminExceptionQrTicketExpired) return 'expired'
    if (error instanceof WalnutAdminExceptionQrTicketStateConflict) {
      return view?.state === 'CONSUMED' ? 'reuse' : 'state_conflict'
    }
    if (error instanceof WalnutAdminExceptionClientMismatch) return 'client_mismatch'
    if (error instanceof WalnutAdminExceptionClientNotAllowed) return 'client_not_allowed'
    if (error instanceof WalnutAdminExceptionQrExchangeDeviceMismatch) return 'device_mismatch'
    if (error instanceof WalnutAdminExceptionQrTicketAlreadyScanned) return 'already_attached'
    if (error instanceof WalnutAdminExceptionQrTicketScannerMismatch) return 'scanner_mismatch'
    if (error instanceof WalnutAdminExceptionQrExchangeInvalid) return 'exchange_invalid'
    if (error instanceof WalnutAdminExceptionQrTicketLimit) return 'limit'
    if (error instanceof WalnutAdminExceptionQrTicketInvalid) return 'invalid'
    if (error instanceof WalnutAdminExceptionDataNotFound) return 'user_not_found'
    if (error instanceof WalnutAdminExceptionDuplicateSignIn) return 'duplicate_signin'

    const code = this.responseCodeOf(error)
    return code === undefined ? 'internal_error' : `code_${code}`
  }

  /** 从业务异常的统一响应壳里取 errCode（sys_log_auth 的 msg 只依赖这个数字） */
  private responseCodeOf(error: unknown): number | undefined {
    if (!(error instanceof HttpException)) return undefined

    const response = error.getResponse()

    if (typeof response !== 'object' || response === null) return undefined

    const code = (response as { errCode?: unknown }).errCode
    return typeof code === 'number' ? code : undefined
  }

  /**
   * `login_intent_expire` 只在同一 intentRef 的 tombstone 窗口内记一次：status 轮询
   * 会重复读到 EXPIRED，审计事件不应跟着重复。多副本各记一次可接受（日志去重不是状态机）。
   */
  private auditExpireOnce(
    intentRef: string,
    state: ILoginIntentState | undefined,
    deviceId: string | null,
    clientType: IWalnutAdminClientType | null,
    realm: IWalnutAdminRealm | null,
  ): void {
    const now = Date.now()
    const last = this.expireAuditAt.get(intentRef)

    if (last !== undefined && now - last < LOGIN_INTENT_TERMINAL_TOMBSTONE_MS) {
      return
    }

    // 轻量清理：过期票的 tombstone 只有 120s，超过 10 分钟的观察记录不再有去重价值。
    for (const [key, at] of this.expireAuditAt) {
      if (now - at > LOGIN_INTENT_TERMINAL_TOMBSTONE_MS * 5) {
        this.expireAuditAt.delete(key)
      }
    }

    this.expireAuditAt.set(intentRef, now)
    this.auditService.expire({
      intentRef,
      kind: LoginIntentKind.QR,
      state: state ?? 'EXPIRED',
      deviceId,
      clientType,
      realm,
    })
  }

  /**
   * 创建时显式 targetRealm 的准入：必须在 Web 载体 × QR 通道静态允许域内，
   * 且对应 `(targetRealm, clientType)` 策略行启用、白名单允许 qr（读失败 fail-closed）。
   */
  private async assertCreateTargetRealmAllowed(
    clientType: IWalnutAdminClientType,
    targetRealm: IWalnutAdminRealm,
  ): Promise<void> {
    const staticAllowed = resolveCreateAllowedRealms(LoginIntentKind.QR, clientType)

    if (
      !isWalnutAdminRealm(targetRealm) ||
      !isWalnutAdminClientType(clientType) ||
      !staticAllowed.includes(targetRealm)
    ) {
      throw new WalnutAdminExceptionClientNotAllowed()
    }

    await this.assertRealmPolicyAllowed(targetRealm, clientType)
  }

  /** Web device 绑定（Q0 的 Lua 已校验；这里给调用方一个明确的本地失败点） */
  private assertWebDevice(web: ILoginIntentView['web'], webDeviceId: string): void {
    if (web.deviceId !== webDeviceId) {
      throw new WalnutAdminExceptionQrExchangeDeviceMismatch()
    }
  }

  /** 状态机失败 → 契约错误码；QR 的细分映射沿用 Q0 的唯一真源 */
  private throwFailure(error: ILoginIntentFailure): never {
    const code = resolveLoginIntentFailureCode(LoginIntentKind.QR, error.reason)

    if (code === 40051) throw new WalnutAdminExceptionQrTicketExpired()
    if (code === 40052) throw new WalnutAdminExceptionQrTicketStateConflict()
    if (code === 40053) throw new WalnutAdminExceptionQrTicketAlreadyScanned()
    if (code === 40054) throw new WalnutAdminExceptionQrTicketScannerMismatch()
    if (code === 40055) throw new WalnutAdminExceptionQrExchangeInvalid()
    if (code === 40056) throw new WalnutAdminExceptionQrExchangeDeviceMismatch()
    if (code === 40057) throw new WalnutAdminExceptionQrTicketLimit()

    // 未知票据 / 不匹配统一 40050（不泄露「存在但过期」等枚举信号）
    throw new WalnutAdminExceptionQrTicketInvalid()
  }

  /** 掩码账号查询：只读 userId → userName；查不到时返回空串（不阻断状态展示） */
  private async maskUserNameById(userId: string): Promise<string> {
    const user = await this.sysUserRepoService.findUserByUserId(userId)

    return user === null || user === undefined ? '' : maskAccountName(user.userName ?? '')
  }
}
