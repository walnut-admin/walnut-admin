import type {
  IWalnutAdminClientType,
  IWalnutAdminDesktopApprovePayload,
  IWalnutAdminDesktopIntentDecision,
  IWalnutAdminDesktopSummary,
  IWalnutAdminRealm,
} from '@walnut/contract'
import type { EntityManager } from 'typeorm'
import type {
  ILoginIntentFailure,
  ILoginIntentHandle,
  ILoginIntentState,
  ILoginIntentView,
} from './login-intent.types'
import { Buffer } from 'node:buffer'
import { createPublicKey, timingSafeEqual, verify } from 'node:crypto'
import { HttpException, Injectable, Logger } from '@nestjs/common'
import { WalnutAdminExceptionDataNotFound } from '@walnut-server/exceptions/base/404'
import {
  WalnutAdminExceptionClientMismatch,
  WalnutAdminExceptionDuplicateSignIn,
} from '@walnut-server/exceptions/business/auth'
import {
  WalnutAdminExceptionDeviceIntentAlreadyAttached,
  WalnutAdminExceptionDeviceIntentExpired,
  WalnutAdminExceptionDeviceIntentInvalid,
  WalnutAdminExceptionDeviceIntentStateConflict,
  WalnutAdminExceptionDeviceKeyInvalid,
  WalnutAdminExceptionDeviceSignatureInvalid,
} from '@walnut-server/exceptions/business/login-intent'
import { SysUserRepositoryService, SysUserSharedService } from '@walnut-server/identity'
import {
  DefaultClientType,
  DefaultRealm,
  DESKTOP_APPROVE_SIGN_CONTEXT,
  isBrowserClientType,
  Realm,
  WalnutAdminConstAppResponseCode,
} from '@walnut/contract'
import { AuthSharedService } from '../shared/shared.service'
import { AuthDeviceKeyRepositoryService } from './device-key.repo'
import { LoginIntentAuditService } from './login-intent.audit'
import { LoginIntentPreflightService } from './login-intent.preflight'
import { maskAccountName } from './login-intent.qr.service'
import { LoginIntentSettingService } from './login-intent.setting.service'
import { LoginIntentSummaryService } from './login-intent.summary.service'
import { LoginIntentTicketService } from './login-intent.ticket.service'
import {
  getLoginIntentRef,
  hashLoginIntentHandle,
  LOGIN_INTENT_TERMINAL_TOMBSTONE_MS,
  LoginIntentKind,
  LoginIntentState,
  resolveLoginIntentFailureCode,
} from './login-intent.types'

/**
 * 本机桌面端一键登录（device intent）的服务编排：HTTP 语义（controller）→
 * 本服务（开关 / 设备签名校验 / 错误码映射 / 签发）→ Q0 `LoginIntentTicketService`。
 *
 * 硬约束：verifier 只在 create 出现一次（服务端只存 hash）；摘要只由服务端私钥签名；
 * approve / deny 用 `auth_device_key` 的 active 公钥验签且 `issuedAt` 只接受 ±60s；
 * claim 是唯一签发点（票内 `web.clientType` + `generateAuthTokens`），确认端永不拿 token。
 * 业务失败按 40060–40063 收敛；Redis 故障向上抛（fail-closed）。
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md
 */

/** approve / deny 的签名时间窗：±60s（ADR 0042 Decision 4） */
export const DEVICE_INTENT_APPROVE_WINDOW_MS = 60_000

/** 轮询提示：发起端按此间隔再次 claim / status（SSE 推送是后续优化） */
export const DEVICE_INTENT_POLL_AFTER_MS = 1_500

/** 签名载荷字段上限（与桌面端 `device-key.ts` 的同一组上限对齐） */
const DEVICE_APPROVE_MAX_INTENT_LENGTH = 128
const DEVICE_APPROVE_MAX_CHALLENGE_LENGTH = 128
const DEVICE_APPROVE_MAX_KEY_ID_LENGTH = 128
const DEVICE_APPROVE_MAX_SIGNATURE_LENGTH = 128

const BASE64URL_PATTERN = /^[\w-]+$/
const ED25519_PUBLIC_KEY_BYTES = 32
const ED25519_SIGNATURE_BYTES = 64

/** 发起端（Web）传输事实；由 controller 从请求解析后传入 */
export interface ILoginIntentDeviceWebFacts {
  deviceId: string
  clientType: IWalnutAdminClientType
  origin: string
  uaLabel: string
  region?: string | null
  ipHash: string
}

/** 确认端（桌面壳）身份；`userName` 只用于 detail 的掩码账号，不是状态机绑定字段 */
export interface ILoginIntentDeviceConfirmer {
  userId: string
  realm: IWalnutAdminRealm
  deviceId: string
  clientType: IWalnutAdminClientType
  sid: string
  userName?: string
}

export interface ILoginIntentDeviceCreateResult {
  /** 新建 / replace 时为 intentId；命中同设备活跃票（reused=true）时为 null（Q0 不存原文） */
  intentId: string | null
  /** 唤醒来回传递的公开随机值（参与签名；不是凭据） */
  challenge: string
  /** 仅在新建 / replace 时返回一次；服务端只存 hash */
  verifier: string | null
  expiresAt: number
  matchCode: string
  pollAfterMs: number
  reused: boolean
  version: number
}

/** claim 的传输事实（只用于 sys_log_auth 的审计列；不含 verifier / token / 账号） */
export interface ILoginIntentDeviceClaimAuditFacts {
  ip?: string | null
  os?: string | null
  browser?: string | null
}

export interface ILoginIntentDeviceStatusResult {
  state: ILoginIntentState
  version: number
  expiresAt: number
  /** 仅 APPROVED（及之后的在途 / 终态）出现 */
  approvedAt: number | null
}

export interface ILoginIntentDeviceDetailResult {
  intentId: string
  state: ILoginIntentState
  version: number
  expiresAt: number
  matchCode: string
  web: { origin: string; uaLabel: string; region: string | null }
  account: { userNameMasked: string }
}

export interface ILoginIntentDeviceAttachResult {
  state: ILoginIntentState
  version: number
  expiresAt: number
}

export interface ILoginIntentDeviceDecisionResult {
  state: ILoginIntentState
  version: number
}

export type ILoginIntentDeviceClaimResult =
  | {
      state: typeof LoginIntentState.PENDING | typeof LoginIntentState.ATTACHED
      pollAfterMs: number
      expiresAt: number
    }
  | {
      state: 'CLAIMED'
      accessToken: string
      sessionKey: string
      /** 所有登录方式统一返回的 per-session 加密 key（与 sessionKey 用途分离；见 AuthSuccessDTO） */
      sessionExportKey?: string
      refreshTokenJti: string
      clientType: IWalnutAdminClientType
      sessionId: string
    }

/** 纯函数：批准 / 拒绝的被签文本（无尾随换行；字段含换行 / 超长直接判非法） */
export function buildDeviceApproveText(payload: IWalnutAdminDesktopApprovePayload): string {
  if (
    typeof payload.intentId !== 'string' ||
    payload.intentId === '' ||
    payload.intentId.length > DEVICE_APPROVE_MAX_INTENT_LENGTH ||
    typeof payload.challenge !== 'string' ||
    payload.challenge === '' ||
    payload.challenge.length > DEVICE_APPROVE_MAX_CHALLENGE_LENGTH
  ) {
    throw new WalnutAdminExceptionDeviceSignatureInvalid()
  }

  if (/[\r\n]/.test(payload.intentId) || /[\r\n]/.test(payload.challenge)) {
    throw new WalnutAdminExceptionDeviceSignatureInvalid()
  }

  if (payload.decision !== 'approve' && payload.decision !== 'deny') {
    throw new WalnutAdminExceptionDeviceSignatureInvalid()
  }

  if (!Number.isSafeInteger(payload.issuedAt) || payload.issuedAt <= 0) {
    throw new WalnutAdminExceptionDeviceSignatureInvalid()
  }

  return [
    DESKTOP_APPROVE_SIGN_CONTEXT,
    payload.intentId,
    payload.challenge,
    payload.decision,
    String(payload.issuedAt),
  ].join('\n')
}

/**
 * Ed25519 验签：`publicKey` 是 base64url 的原始 32 字节，`signature` 是 base64url 的
 * 64 字节。任何格式 / 密钥 / 签名错误都返回 false（fail-closed，不抛给调用方）。
 */
export function verifyDeviceApproveSignature(
  publicKey: string,
  payloadText: string,
  signature: string,
): boolean {
  try {
    if (!BASE64URL_PATTERN.test(publicKey)) return false
    const rawPublicKey = Buffer.from(publicKey, 'base64url')
    if (rawPublicKey.length !== ED25519_PUBLIC_KEY_BYTES) return false
    if (!BASE64URL_PATTERN.test(signature)) return false
    const rawSignature = Buffer.from(signature, 'base64url')
    if (rawSignature.length !== ED25519_SIGNATURE_BYTES) return false

    const key = createPublicKey({
      key: { kty: 'OKP', crv: 'Ed25519', x: rawPublicKey.toString('base64url') },
      format: 'jwk',
    })

    return verify(null, Buffer.from(payloadText, 'utf8'), key, rawSignature)
  } catch {
    return false
  }
}

/** 等长常量时间比较（challenge 是公开值，这里只是统一比较口径） */
function safeEqualStrings(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left, 'utf8')
  const rightBytes = Buffer.from(right, 'utf8')

  return leftBytes.length === rightBytes.length && timingSafeEqual(leftBytes, rightBytes)
}

function isDeviceIntentPreApprovalState(
  state: ILoginIntentState | undefined,
): state is typeof LoginIntentState.PENDING | typeof LoginIntentState.ATTACHED {
  return state === LoginIntentState.PENDING || state === LoginIntentState.ATTACHED
}

@Injectable()
export class LoginIntentDeviceService {
  private readonly logger = new Logger(LoginIntentDeviceService.name)

  /**
   * `login_intent_expire` 的进程内去重（与 QR 服务同口径）：status 轮询会重复读到同一张
   * 过期票，审计事件只应在「首次惰性发现」时出现。不参与业务判定、不落 Redis。
   */
  private readonly expireAuditAt = new Map<string, number>()

  constructor(
    private readonly ticketService: LoginIntentTicketService,
    private readonly settingService: LoginIntentSettingService,
    private readonly summaryService: LoginIntentSummaryService,
    private readonly deviceKeyRepoService: AuthDeviceKeyRepositoryService,
    private readonly authSharedService: AuthSharedService,
    private readonly sysUserRepoService: SysUserRepositoryService,
    private readonly sysUserSharedService: SysUserSharedService,
    private readonly preflightService: LoginIntentPreflightService,
    private readonly auditService: LoginIntentAuditService,
  ) {}

  // ── 发起端（Web）──────────────────────────────────────────────────────────────

  /** 创建 intent：返回一次 verifier；同设备活跃票幂等（reused=true 且无原文） */
  async create(input: {
    web: ILoginIntentDeviceWebFacts
    replace?: boolean
  }): Promise<ILoginIntentDeviceCreateResult> {
    await this.assertEnabled()

    let intentRef: string | null = null
    let recorded = false

    try {
      const result = await this.ticketService.create({
        kind: LoginIntentKind.DEVICE,
        web: input.web,
        replace: input.replace === true,
      })
      intentRef = result.ok ? result.value.intentRef : (result.error.intentRef ?? null)

      if (!result.ok) {
        recorded = true
        this.auditService.create({
          outcome: 'failure',
          reason: result.error.reason,
          intentRef,
          webDeviceId: input.web.deviceId,
          clientType: input.web.clientType,
          realm: Realm.ADMIN,
          kind: LoginIntentKind.DEVICE,
        })
        this.throwFailure(result.error)
      }

      const { view, intentId, verifier, reused } = result.value
      const challenge = view.challenge

      if (challenge === null) {
        // device 票必须带 challenge（Q0 创建时写入）；缺了视为状态损坏，不返回半张票。
        throw new WalnutAdminExceptionDeviceIntentInvalid()
      }

      recorded = true
      this.auditService.create({
        outcome: 'success',
        reason: reused ? 'reused' : 'created',
        intentRef,
        webDeviceId: input.web.deviceId,
        clientType: input.web.clientType,
        realm: Realm.ADMIN,
        kind: LoginIntentKind.DEVICE,
      })

      return {
        intentId,
        challenge,
        verifier,
        expiresAt: view.expiresAt,
        matchCode: view.matchCode,
        pollAfterMs: DEVICE_INTENT_POLL_AFTER_MS,
        reused,
        version: view.version,
      }
    } catch (error) {
      if (!recorded) {
        this.auditService.create({
          outcome: 'failure',
          reason: this.auditReasonOf(error, null),
          intentRef,
          webDeviceId: input.web.deviceId,
          clientType: input.web.clientType,
          realm: Realm.ADMIN,
          kind: LoginIntentKind.DEVICE,
        })
      }
      throw error
    }
  }

  /** 发起端轮询：必须持有 intentId + verifier + 匹配的 Web DEVICE_ID */
  async status(input: {
    intentId: string
    verifier: string
    webDeviceId: string
  }): Promise<ILoginIntentDeviceStatusResult> {
    await this.assertEnabled()

    const intentRef = this.intentRefOf(input.intentId)
    const result = await this.ticketService.getStatus({
      handle: { kind: LoginIntentKind.DEVICE, intentId: input.intentId, verifier: input.verifier },
      webDeviceId: input.webDeviceId,
    })

    if (!result.ok) {
      if (result.error.state === LoginIntentState.EXPIRED) {
        this.auditExpireOnce(intentRef, result.error.state, input.webDeviceId, null, Realm.ADMIN)
      }
      this.throwFailure(result.error)
    }

    const view = result.value.view

    if (view.state === LoginIntentState.EXPIRED) {
      this.auditExpireOnce(
        intentRef,
        view.state,
        input.webDeviceId,
        view.web.clientType,
        view.targetRealm ?? Realm.ADMIN,
      )
    }

    return {
      state: view.state,
      version: view.version,
      expiresAt: view.expiresAt,
      approvedAt: view.approve?.at ?? null,
    }
  }

  /**
   * 主进程展示摘要：匿名 + 只认 `admin-desktop` 声明；必须带匹配的 challenge。
   * 未知 / challenge 不匹配统一 40060（不枚举）；明确过期 40061。
   * 响应只含展示字段：不读 / 不返回账号（原文 / 掩码）、userId、token、verifier、deviceId；
   * attach 只影响状态机（approve 需要），不改变摘要字段。
   */
  async summary(input: {
    intentId: string
    challenge: string
  }): Promise<IWalnutAdminDesktopSummary> {
    await this.assertEnabled()

    const view = await this.requireRecord(input.intentId)

    if (!safeEqualStrings(view.challenge ?? '', input.challenge)) {
      throw new WalnutAdminExceptionDeviceIntentInvalid()
    }

    if (view.state === LoginIntentState.EXPIRED || Date.now() >= view.expiresAt) {
      throw new WalnutAdminExceptionDeviceIntentExpired()
    }

    return this.summaryService.signSummary({
      intentId: input.intentId,
      challenge: input.challenge,
      view,
    })
  }

  /**
   * 确认端详情（已登录 admin-desktop）：展示站点 / 浏览器 / 地区 / 短码 + 自己的掩码账号。
   * 不返回 intent 的 verifier、Web deviceId 全值、token 或原始账号。
   */
  async detail(input: {
    intentId: string
    confirmer: ILoginIntentDeviceConfirmer
  }): Promise<ILoginIntentDeviceDetailResult> {
    await this.assertEnabled()

    const view = await this.requireRecord(input.intentId)

    return {
      intentId: input.intentId,
      state: view.state,
      version: view.version,
      expiresAt: view.expiresAt,
      matchCode: view.matchCode,
      web: {
        origin: view.web.origin,
        uaLabel: view.web.uaLabel,
        region: view.web.region,
      },
      account: { userNameMasked: maskAccountName(input.confirmer.userName ?? '') },
    }
  }

  /**
   * 确认端首次绑定：PENDING → ATTACHED。必须先通过 challenge 校验（只有收到唤醒载荷的
   * 桌面端才能绑定），避免任意已登录桌面会话抢占别人的 intent。
   */
  async attach(input: {
    intentId: string
    challenge: string
    confirmer: ILoginIntentDeviceConfirmer
  }): Promise<ILoginIntentDeviceAttachResult> {
    await this.assertEnabled()

    const intentRef = this.intentRefOf(input.intentId)
    let recorded = false

    try {
      this.assertConfirmerRealm(input.confirmer)

      const current = await this.requireRecord(input.intentId)

      if (!safeEqualStrings(current.challenge ?? '', input.challenge)) {
        throw new WalnutAdminExceptionDeviceIntentInvalid()
      }

      const result = await this.ticketService.attach({
        handle: { kind: LoginIntentKind.DEVICE, intentId: input.intentId },
        confirmer: this.toStateMachineConfirmer(input.confirmer),
      })

      if (!result.ok) {
        recorded = true
        this.auditService.attach({
          outcome: 'failure',
          reason: result.error.reason,
          intentRef: result.error.intentRef ?? intentRef,
          userId: input.confirmer.userId,
          deviceId: input.confirmer.deviceId,
          clientType: input.confirmer.clientType,
          realm: input.confirmer.realm,
          kind: LoginIntentKind.DEVICE,
        })
        this.throwFailure(result.error)
      }

      const view = result.value.view

      this.auditService.attach({
        outcome: 'success',
        reason: 'attach',
        intentRef: result.value.intentRef,
        userId: input.confirmer.userId,
        deviceId: input.confirmer.deviceId,
        clientType: input.confirmer.clientType,
        realm: view.attach?.realm ?? input.confirmer.realm,
        kind: LoginIntentKind.DEVICE,
      })

      return {
        state: view.state,
        version: view.version,
        expiresAt: view.expiresAt,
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
          kind: LoginIntentKind.DEVICE,
        })
      }
      throw error
    }
  }

  /** 确认端批准：设备私钥签名 + active key + 票已绑定同一设备；不返回 token */
  async approve(input: {
    intentId: string
    challenge: string
    decision: IWalnutAdminDesktopIntentDecision
    keyId: string
    signature: string
    issuedAt: number
    confirmer: ILoginIntentDeviceConfirmer
  }): Promise<ILoginIntentDeviceDecisionResult> {
    return this.decide('approve', input)
  }

  /** 确认端拒绝：与 approve 同一签名载荷（decision=deny），落地 DENIED */
  async deny(input: {
    intentId: string
    challenge: string
    decision: IWalnutAdminDesktopIntentDecision
    keyId: string
    signature: string
    issuedAt: number
    confirmer: ILoginIntentDeviceConfirmer
  }): Promise<ILoginIntentDeviceDecisionResult> {
    return this.decide('deny', input)
  }

  /**
   * 发起端领取：APPROVED → CONSUMING → 签发 AT/RT → CONSUMED；未批准返回 200 轮询态。
   * 审计与 QR exchange 同口径：真正 consume 的成功 / 失败记 `login_intent_consume` 与
   * `sys_log_auth(type='device', identifier='device:<ref>')`；PENDING/ATTACHED 轮询不落库。
   */
  async claim(input: {
    intentId: string
    verifier: string
    webDeviceId: string
    declaredClientType?: IWalnutAdminClientType | null
    em?: EntityManager
    /** 仅用于 sys_log_auth 的审计列（ip / os / browser）；不含 verifier / token */
    audit?: ILoginIntentDeviceClaimAuditFacts | null
  }): Promise<ILoginIntentDeviceClaimResult> {
    await this.assertEnabled()

    const handle: ILoginIntentHandle = {
      kind: LoginIntentKind.DEVICE,
      intentId: input.intentId,
      verifier: input.verifier,
    }
    const intentRef = this.intentRefOf(input.intentId)
    let auditView: ILoginIntentView | null = null
    let terminalState: ILoginIntentState | undefined

    try {
      // 只用于审计上下文的预读（QR exchange 同口径）；状态迁移仍以 consume 的 Lua CAS 为准。
      auditView = await this.ticketService.readRecord({
        kind: LoginIntentKind.DEVICE,
        intentId: input.intentId,
      })

      // Q3 40109 预检：已批准且 verifier / Web 设备匹配时，先按端策略快速失败；
      // reject + 同设备现役 RT → 40109，票保持 APPROVED、不消费（generateAuthTokens 的
      // 40109 + abortConsume 回滚仍是并发竞态兜底）。
      await this.assertClaimPreflight(handle, input, auditView)

      let consumed = await this.ticketService.consume({ handle, webDeviceId: input.webDeviceId })

      if (!consumed.ok && isDeviceIntentPreApprovalState(consumed.error.state)) {
        terminalState = consumed.error.state
        // 轮询语义：未批准不是错误；读一次当前票回答 PENDING，避免客户端 1.5s 内两次请求。
        const current = await this.ticketService.getStatus({
          handle,
          webDeviceId: input.webDeviceId,
        })

        if (current.ok) {
          auditView = current.value.view
          terminalState = current.value.view.state

          if (isDeviceIntentPreApprovalState(current.value.view.state)) {
            // 正常等待（HTTP 200 PENDING/ATTACHED）：不是一次兑换，不写 consume / sys_log_auth。
            return {
              state: current.value.view.state,
              pollAfterMs: DEVICE_INTENT_POLL_AFTER_MS,
              expiresAt: current.value.view.expiresAt,
            }
          }

          if (current.value.view.state === LoginIntentState.APPROVED) {
            // 读与抢占之间恰好被批准：重试一次即可拿到租约（并发下仍由 Lua 单赢家裁决）。
            consumed = await this.ticketService.consume({
              handle,
              webDeviceId: input.webDeviceId,
            })
          } else if (current.value.view.state === LoginIntentState.EXPIRED) {
            this.throwFailure({ reason: 'EXPIRED' })
          }
        }
      }

      if (!consumed.ok) {
        if (!isDeviceIntentPreApprovalState(consumed.error.state)) {
          terminalState = consumed.error.state ?? terminalState
        }
        this.throwFailure(consumed.error)
      }

      const { view, owner } = consumed.value
      auditView = view
      let issued = false

      try {
        // 请求自报端只做一致性校验：票内 web.clientType 是服务端写入值，签发以它为准。
        if (
          input.declaredClientType !== undefined &&
          input.declaredClientType !== null &&
          input.declaredClientType !== view.web.clientType
        ) {
          throw new WalnutAdminExceptionClientMismatch()
        }

        // 消费前显式校验 realm（I15）与 Web 设备绑定（Q0 的 Lua 已校验，这里给调用方明确失败点）。
        this.assertAdminIntent(view)
        this.assertWebDevice(view.web, input.webDeviceId)

        const approve = view.approve

        if (approve === null) {
          // consume 已保证 APPROVED，这里只是类型收窄 / 防御。
          throw new WalnutAdminExceptionDeviceIntentStateConflict()
        }

        const user = await this.sysUserRepoService.findUserByUserId(approve.userId)

        if (user === null || user === undefined) {
          throw new WalnutAdminExceptionDataNotFound()
        }

        const payload = await this.sysUserSharedService.getAccessTokenPayloadWhenUserExisted(
          user,
          input.webDeviceId,
          undefined,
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
            `Device claim completed without lease: intentRef=${completed.error.intentRef ?? 'unknown'}, ` +
              `reason=${completed.error.reason}`,
          )
          throw new WalnutAdminExceptionDeviceIntentStateConflict()
        }

        this.auditService.consume({
          outcome: 'success',
          reason: 'issued',
          intentRef,
          webDeviceId: input.webDeviceId,
          clientType: view.web.clientType,
          userId: approve.userId,
          realm: approve.realm,
          kind: LoginIntentKind.DEVICE,
        })
        await this.auditService.recordDeviceExchange({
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
          state: 'CLAIMED',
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
        // 只回滚「尚未签发」的失败；签发成功后的 complete 失败由 CONSUMING 租约收敛兜底。
        if (!issued) {
          const aborted = await this.ticketService.abortConsume({ handle, owner })

          if (!aborted.ok) {
            this.logger.warn(
              `Device claim abort failed: intentRef=${aborted.error.intentRef ?? 'unknown'}, ` +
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
      const metric = this.metricResultOfClaim(error, auditView, terminalState)

      this.auditService.consume({
        outcome: 'failure',
        reason: this.auditReasonOf(error, auditView),
        intentRef,
        webDeviceId: input.webDeviceId,
        clientType,
        userId,
        realm: auditRealm,
        kind: LoginIntentKind.DEVICE,
      })

      if (metric === 'reuse') {
        this.auditService.reuse({
          intentRef,
          webDeviceId: input.webDeviceId,
          clientType,
          reason: 'consumed',
          realm: auditRealm,
          kind: LoginIntentKind.DEVICE,
        })
      }

      if (metric === 'expired') {
        this.auditExpireOnce(
          intentRef,
          terminalState ?? auditView?.state,
          input.webDeviceId,
          clientType,
          auditRealm,
        )
      }

      await this.auditService.recordDeviceExchange({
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

  // ── 内部 ─────────────────────────────────────────────────────────────────────

  /**
   * claim 的 40109 预检（Q3）：只在票已 APPROVED、Web 设备匹配、realm 均为 admin 且
   * 未过 claim / 硬窗口时读端策略；先用 `getStatus` 校验 verifier（Q0 的等长 hex 比较），
   * 避免对持有公开 intentId 但没有 verifier 的请求返回 40109（统一留给 consume 的 40060）。
   */
  private async assertClaimPreflight(
    handle: ILoginIntentHandle,
    input: {
      intentId: string
      webDeviceId: string
      em?: EntityManager
    },
    current: ILoginIntentView | null,
  ): Promise<void> {
    if (
      current === null ||
      current.state !== LoginIntentState.APPROVED ||
      current.approve === null
    ) {
      return
    }

    if (current.web.deviceId !== input.webDeviceId) {
      return
    }

    if (current.attach?.realm !== Realm.ADMIN || current.approve.realm !== Realm.ADMIN) {
      return
    }

    const now = Date.now()
    const claimDeadline = current.claimDeadline ?? Number.POSITIVE_INFINITY

    if (now >= claimDeadline || now >= current.expiresAt) {
      return
    }

    const verified = await this.ticketService.getStatus({
      handle,
      webDeviceId: input.webDeviceId,
    })

    if (!verified.ok || verified.value.view.state !== LoginIntentState.APPROVED) {
      return
    }

    await this.preflightService.assertExchangeAllowed({
      userId: current.approve.userId,
      realm: current.approve.realm,
      deviceId: input.webDeviceId,
      clientType: current.web.clientType,
      em: input.em,
    })
  }

  /** 功能级开关：`app.auth.deviceLogin=1` **且** 摘要私钥可用；任一不满足 50301 */
  private async assertEnabled(): Promise<void> {
    await this.settingService.assertDeviceLoginEnabled()
    this.summaryService.assertSigningAvailable()
  }

  /** approve / deny 共用：key → challenge / 时间窗 → 签名 → 状态机迁移 */
  private async decide(
    expected: IWalnutAdminDesktopIntentDecision,
    input: {
      intentId: string
      challenge: string
      decision: IWalnutAdminDesktopIntentDecision
      keyId: string
      signature: string
      issuedAt: number
      confirmer: ILoginIntentDeviceConfirmer
    },
  ): Promise<ILoginIntentDeviceDecisionResult> {
    await this.assertEnabled()
    const intentRef = this.intentRefOf(input.intentId)
    let recorded = false

    try {
      this.assertConfirmerRealm(input.confirmer)

      if (
        typeof input.keyId !== 'string' ||
        input.keyId === '' ||
        input.keyId.length > DEVICE_APPROVE_MAX_KEY_ID_LENGTH
      ) {
        throw new WalnutAdminExceptionDeviceKeyInvalid()
      }

      if (input.decision !== expected) {
        // 端点语义（approve / deny）与签名载荷里的 decision 必须一致；不一致按签名非法处理。
        throw new WalnutAdminExceptionDeviceSignatureInvalid()
      }

      if (
        typeof input.signature !== 'string' ||
        input.signature === '' ||
        input.signature.length > DEVICE_APPROVE_MAX_SIGNATURE_LENGTH
      ) {
        throw new WalnutAdminExceptionDeviceSignatureInvalid()
      }

      // ADR 0042 校验顺序第 1 步：keyId 必须属于 AT.deviceId 且 status=active（否则 40065）。
      const deviceKey = await this.deviceKeyRepoService.findActiveByKeyIdAndDeviceId(
        input.keyId,
        input.confirmer.deviceId,
      )

      if (deviceKey === null) {
        throw new WalnutAdminExceptionDeviceKeyInvalid()
      }

      const current = await this.requireRecord(input.intentId)

      // challenge 来自票内服务端值，不信任 renderer 提交的展示字段。
      if (!safeEqualStrings(current.challenge ?? '', input.challenge)) {
        throw new WalnutAdminExceptionDeviceSignatureInvalid()
      }

      if (
        !Number.isSafeInteger(input.issuedAt) ||
        input.issuedAt <= 0 ||
        Math.abs(Date.now() - input.issuedAt) > DEVICE_INTENT_APPROVE_WINDOW_MS
      ) {
        throw new WalnutAdminExceptionDeviceSignatureInvalid()
      }

      const payloadText = buildDeviceApproveText({
        intentId: input.intentId,
        challenge: input.challenge,
        decision: expected,
        issuedAt: input.issuedAt,
      })

      if (!verifyDeviceApproveSignature(deviceKey.publicKey, payloadText, input.signature)) {
        throw new WalnutAdminExceptionDeviceSignatureInvalid()
      }

      const handle: ILoginIntentHandle = { kind: LoginIntentKind.DEVICE, intentId: input.intentId }
      const confirmer = this.toStateMachineConfirmer(input.confirmer)

      const result =
        expected === 'approve'
          ? await this.ticketService.approve({ handle, confirmer, method: 'signature' })
          : await this.ticketService.deny({ handle, confirmer })

      if (!result.ok) {
        recorded = true
        this.recordDecisionAudit(
          expected,
          input.confirmer,
          'failure',
          result.error.reason,
          result.error.intentRef ?? intentRef,
          null,
        )
        this.throwFailure(result.error)
      }

      // 成功后才记使用时间；失败路径不更新（避免把猜测尝试伪装成设备活跃）。
      await this.deviceKeyRepoService.touchLastUsedAt(deviceKey.keyId)

      const view = result.value.view

      this.recordDecisionAudit(
        expected,
        input.confirmer,
        'success',
        expected === 'approve' ? 'approved' : 'user_denied',
        result.value.intentRef,
        view,
      )

      return {
        state: view.state,
        version: view.version,
      }
    } catch (error) {
      if (!recorded) {
        this.recordDecisionAudit(
          expected,
          input.confirmer,
          'failure',
          this.auditReasonOf(error, null),
          intentRef,
          null,
        )
      }
      throw error
    }
  }

  /** 按 intentId 读票并要求 kind=device；未知 / 损坏 / 非法句柄统一 40060 */
  private async requireRecord(intentId: string): Promise<ILoginIntentView> {
    if (
      typeof intentId !== 'string' ||
      intentId === '' ||
      intentId.length > DEVICE_APPROVE_MAX_INTENT_LENGTH
    ) {
      throw new WalnutAdminExceptionDeviceIntentInvalid()
    }

    const view = await this.ticketService.readRecord({
      kind: LoginIntentKind.DEVICE,
      intentId,
    })

    if (view === null || view.kind !== LoginIntentKind.DEVICE) {
      throw new WalnutAdminExceptionDeviceIntentInvalid()
    }

    // device 票必须带 challenge（Q0 创建时写入）；缺失视为状态损坏，不参与任何签名比较。
    if (typeof view.challenge !== 'string' || view.challenge === '') {
      throw new WalnutAdminExceptionDeviceIntentInvalid()
    }

    return view
  }

  /** 确认端 realm 必须是 admin（metadata 之外再拦一次） */
  private assertConfirmerRealm(confirmer: ILoginIntentDeviceConfirmer): void {
    if (confirmer.realm !== Realm.ADMIN) {
      throw new WalnutAdminExceptionDeviceIntentAlreadyAttached()
    }
  }

  /** 消费前显式校验 attach / approve 两个 realm 都是 admin（I15） */
  private assertAdminIntent(view: ILoginIntentView): void {
    if (view.attach?.realm !== Realm.ADMIN || view.approve?.realm !== Realm.ADMIN) {
      throw new WalnutAdminExceptionDeviceIntentStateConflict()
    }
  }

  /** Web device 绑定（Q0 的 Lua 已校验；device 流统一 40060，不区分原因） */
  private assertWebDevice(web: ILoginIntentView['web'], webDeviceId: string): void {
    if (web.deviceId !== webDeviceId) {
      throw new WalnutAdminExceptionDeviceIntentInvalid()
    }
  }

  /** approve / deny 的成功 / 失败事件（确认端 userId + deviceId + clientType；method 只是标签） */
  private recordDecisionAudit(
    decision: IWalnutAdminDesktopIntentDecision,
    confirmer: ILoginIntentDeviceConfirmer,
    outcome: 'success' | 'failure',
    reason: string,
    intentRef: string,
    view: ILoginIntentView | null,
  ): void {
    if (decision === 'approve') {
      this.auditService.approve({
        outcome,
        reason,
        intentRef,
        userId: confirmer.userId,
        deviceId: confirmer.deviceId,
        clientType: confirmer.clientType,
        method: 'signature',
        realm: view?.approve?.realm ?? confirmer.realm,
        kind: LoginIntentKind.DEVICE,
      })
      return
    }

    this.auditService.deny({
      outcome,
      reason,
      intentRef,
      userId: confirmer.userId,
      deviceId: confirmer.deviceId,
      clientType: confirmer.clientType,
      realm: confirmer.realm,
      kind: LoginIntentKind.DEVICE,
    })
  }

  /** intentId → `sha256(intentId)` 前 12 hex；审计 / 日志串联用，不是 intentId 本身（与 QR 同口径） */
  private intentRefOf(intentId: string): string {
    return getLoginIntentRef(hashLoginIntentHandle(intentId))
  }

  /** 审计 / 指标归属：优先实际确认端域，其次绑定域 / 票目标域；未知票返回 null */
  private auditRealmOf(view: ILoginIntentView | null): IWalnutAdminRealm | null {
    return view?.approve?.realm ?? view?.attach?.realm ?? view?.targetRealm ?? null
  }

  /** claim 失败细分：过期 / 已消费（重放）/ 其余失败（与 QR exchange 同口径） */
  private metricResultOfClaim(
    error: unknown,
    view: ILoginIntentView | null,
    terminalState?: ILoginIntentState,
  ): 'failure' | 'expired' | 'reuse' {
    if (error instanceof WalnutAdminExceptionDeviceIntentExpired) return 'expired'

    if (terminalState === LoginIntentState.EXPIRED || view?.state === LoginIntentState.EXPIRED) {
      return 'expired'
    }

    if (terminalState === LoginIntentState.CONSUMED || view?.state === LoginIntentState.CONSUMED) {
      return 'reuse'
    }

    return 'failure'
  }

  /** 异常 → 受控审计 reason；只放枚举 / 业务码，不放异常消息 / 凭据 / PII */
  private auditReasonOf(error: unknown, view: ILoginIntentView | null): string {
    if (error instanceof WalnutAdminExceptionDeviceIntentExpired) return 'expired'
    if (error instanceof WalnutAdminExceptionDeviceIntentStateConflict) {
      return view?.state === LoginIntentState.CONSUMED ? 'reuse' : 'state_conflict'
    }
    if (error instanceof WalnutAdminExceptionClientMismatch) return 'client_mismatch'
    if (error instanceof WalnutAdminExceptionDeviceIntentInvalid) return 'invalid'
    if (error instanceof WalnutAdminExceptionDeviceIntentAlreadyAttached) {
      return 'already_attached'
    }
    if (error instanceof WalnutAdminExceptionDeviceKeyInvalid) return 'device_key_invalid'
    if (error instanceof WalnutAdminExceptionDeviceSignatureInvalid) return 'signature_invalid'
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
   * `login_intent_expire` 只在同一 intentRef 的 tombstone 窗口内记一次（status 轮询会重复
   * 读到 EXPIRED）；与 QR 服务一致，进程内去重不参与业务判定。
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

    for (const [key, at] of this.expireAuditAt) {
      if (now - at > LOGIN_INTENT_TERMINAL_TOMBSTONE_MS * 5) {
        this.expireAuditAt.delete(key)
      }
    }

    this.expireAuditAt.set(intentRef, now)
    this.auditService.expire({
      intentRef,
      kind: LoginIntentKind.DEVICE,
      state: state ?? LoginIntentState.EXPIRED,
      deviceId,
      clientType,
      realm,
    })
  }

  private toStateMachineConfirmer(confirmer: ILoginIntentDeviceConfirmer) {
    return {
      userId: confirmer.userId,
      realm: confirmer.realm,
      deviceId: confirmer.deviceId,
      clientType: confirmer.clientType,
      sid: confirmer.sid,
    }
  }

  /** 状态机失败 → 契约错误码（device 族的唯一映射在 `login-intent.types`） */
  private throwFailure(error: ILoginIntentFailure): never {
    const code = resolveLoginIntentFailureCode(LoginIntentKind.DEVICE, error.reason)

    if (code === WalnutAdminConstAppResponseCode.DEVICE_INTENT_EXPIRED) {
      throw new WalnutAdminExceptionDeviceIntentExpired()
    }

    if (code === WalnutAdminConstAppResponseCode.DEVICE_INTENT_STATE_CONFLICT) {
      throw new WalnutAdminExceptionDeviceIntentStateConflict()
    }

    if (code === WalnutAdminConstAppResponseCode.DEVICE_INTENT_ALREADY_ATTACHED) {
      throw new WalnutAdminExceptionDeviceIntentAlreadyAttached()
    }

    // 未知 intent / verifier 不匹配 / Web device 不匹配统一 40060（不泄露原因）。
    throw new WalnutAdminExceptionDeviceIntentInvalid()
  }
}
