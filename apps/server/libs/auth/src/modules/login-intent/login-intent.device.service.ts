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
import { Injectable, Logger } from '@nestjs/common'
import { WalnutAdminExceptionDataNotFound } from '@walnut-server/exceptions/base/404'
import { WalnutAdminExceptionClientMismatch } from '@walnut-server/exceptions/business/auth'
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
  DESKTOP_APPROVE_SIGN_CONTEXT,
  getRealmByClientType,
  isBrowserClientType,
  Realm,
  WalnutAdminConstAppResponseCode,
} from '@walnut/contract'
import { AuthSharedService } from '../shared/shared.service'
import { AuthDeviceKeyRepositoryService } from './device-key.repo'
import { LoginIntentPreflightService } from './login-intent.preflight'
import { maskAccountName } from './login-intent.qr.service'
import { LoginIntentSettingService } from './login-intent.setting.service'
import { LoginIntentSummaryService } from './login-intent.summary.service'
import { LoginIntentTicketService } from './login-intent.ticket.service'
import {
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

/** 确认端（桌面壳）身份；`userName` 只用于响应里的掩码账号，不是状态机绑定字段 */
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

  constructor(
    private readonly ticketService: LoginIntentTicketService,
    private readonly settingService: LoginIntentSettingService,
    private readonly summaryService: LoginIntentSummaryService,
    private readonly deviceKeyRepoService: AuthDeviceKeyRepositoryService,
    private readonly authSharedService: AuthSharedService,
    private readonly sysUserRepoService: SysUserRepositoryService,
    private readonly sysUserSharedService: SysUserSharedService,
    private readonly preflightService: LoginIntentPreflightService,
  ) {}

  // ── 发起端（Web）──────────────────────────────────────────────────────────────

  /** 创建 intent：返回一次 verifier；同设备活跃票幂等（reused=true 且无原文） */
  async create(input: {
    web: ILoginIntentDeviceWebFacts
    replace?: boolean
  }): Promise<ILoginIntentDeviceCreateResult> {
    await this.assertEnabled()

    const result = await this.ticketService.create({
      kind: LoginIntentKind.DEVICE,
      web: input.web,
      replace: input.replace === true,
    })

    if (!result.ok) {
      this.throwFailure(result.error)
    }

    const { view, intentId, verifier, reused } = result.value
    const challenge = view.challenge

    if (challenge === null) {
      // device 票必须带 challenge（Q0 创建时写入）；缺了视为状态损坏，不返回半张票。
      throw new WalnutAdminExceptionDeviceIntentInvalid()
    }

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
  }

  /** 发起端轮询：必须持有 intentId + verifier + 匹配的 Web DEVICE_ID */
  async status(input: {
    intentId: string
    verifier: string
    webDeviceId: string
  }): Promise<ILoginIntentDeviceStatusResult> {
    await this.assertEnabled()

    const result = await this.ticketService.getStatus({
      handle: { kind: LoginIntentKind.DEVICE, intentId: input.intentId, verifier: input.verifier },
      webDeviceId: input.webDeviceId,
    })

    if (!result.ok) {
      this.throwFailure(result.error)
    }

    const view = result.value.view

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
   * `confirmer.userNameMasked` 只在票已 attach 时出现。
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

    const confirmerMasked =
      view.attach === null ? undefined : await this.maskUserNameById(view.attach.userId)

    return this.summaryService.signSummary({
      intentId: input.intentId,
      challenge: input.challenge,
      view,
      confirmerMasked,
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
    this.assertConfirmerRealm(input.confirmer)

    const view = await this.requireRecord(input.intentId)

    if (!safeEqualStrings(view.challenge ?? '', input.challenge)) {
      throw new WalnutAdminExceptionDeviceIntentInvalid()
    }

    const result = await this.ticketService.attach({
      handle: { kind: LoginIntentKind.DEVICE, intentId: input.intentId },
      confirmer: this.toStateMachineConfirmer(input.confirmer),
    })

    if (!result.ok) {
      this.throwFailure(result.error)
    }

    return {
      state: result.value.view.state,
      version: result.value.view.version,
      expiresAt: result.value.view.expiresAt,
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
   * 发起端领取：APPROVED → CONSUMING → 用票内 `web.clientType` 签发 AT/RT →
   * CONSUMED。未批准时返回 200 PENDING（供轮询）；终态按 §2.10 的 40060–40062 收敛。
   * 确认端永远拿不到这里签发的 token。
   */
  async claim(input: {
    intentId: string
    verifier: string
    webDeviceId: string
    declaredClientType?: IWalnutAdminClientType | null
    em?: EntityManager
  }): Promise<ILoginIntentDeviceClaimResult> {
    await this.assertEnabled()

    const handle: ILoginIntentHandle = {
      kind: LoginIntentKind.DEVICE,
      intentId: input.intentId,
      verifier: input.verifier,
    }

    // Q3 40109 预检：已批准且 verifier / Web 设备匹配时，先按端策略快速失败；
    // reject + 同设备现役 RT → 40109，票保持 APPROVED、不消费（generateAuthTokens 的
    // 40109 + abortConsume 回滚仍是并发竞态兜底）。
    await this.assertClaimPreflight(handle, input)

    let consumed = await this.ticketService.consume({ handle, webDeviceId: input.webDeviceId })

    if (!consumed.ok && isDeviceIntentPreApprovalState(consumed.error.state)) {
      // 轮询语义：未批准不是错误；读一次当前票回答 PENDING，避免客户端 1.5s 内两次请求。
      const current = await this.ticketService.getStatus({
        handle,
        webDeviceId: input.webDeviceId,
      })

      if (current.ok) {
        if (isDeviceIntentPreApprovalState(current.value.view.state)) {
          return {
            state: current.value.view.state,
            pollAfterMs: DEVICE_INTENT_POLL_AFTER_MS,
            expiresAt: current.value.view.expiresAt,
          }
        }

        if (current.value.view.state === LoginIntentState.APPROVED) {
          // 读与抢占之间恰好被批准：重试一次即可拿到租约（并发下仍由 Lua 单赢家裁决）。
          consumed = await this.ticketService.consume({ handle, webDeviceId: input.webDeviceId })
        } else if (current.value.view.state === LoginIntentState.EXPIRED) {
          this.throwFailure({ reason: 'EXPIRED' })
        }
      }
    }

    if (!consumed.ok) {
      this.throwFailure(consumed.error)
    }

    const { view, owner } = consumed.value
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
          realm: getRealmByClientType(view.web.clientType),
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

      return {
        state: 'CLAIMED',
        accessToken: tokens.accessToken,
        sessionKey: tokens.authSessionKey,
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
  ): Promise<void> {
    const current = await this.ticketService.readRecord({
      kind: LoginIntentKind.DEVICE,
      intentId: input.intentId,
    })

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

    const view = await this.requireRecord(input.intentId)

    // challenge 来自票内服务端值，不信任 renderer 提交的展示字段。
    if (!safeEqualStrings(view.challenge ?? '', input.challenge)) {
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
      this.throwFailure(result.error)
    }

    // 成功后才记使用时间；失败路径不更新（避免把猜测尝试伪装成设备活跃）。
    await this.deviceKeyRepoService.touchLastUsedAt(deviceKey.keyId)

    return {
      state: result.value.view.state,
      version: result.value.view.version,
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

  /** 确认端 realm 必须是 admin（metadata 之外再拦一次，不依赖 AUTH_REALM_ENFORCE） */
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

  /** 掩码账号查询：只读 userId → userName；查不到返回空串（不阻断摘要 / 详情展示） */
  private async maskUserNameById(userId: string): Promise<string> {
    const user = await this.sysUserRepoService.findUserByUserId(userId)

    return user === null || user === undefined ? '' : maskAccountName(user.userName ?? '')
  }
}
