import type { DESKTOP_DEVICE_KEY_ALG } from '@walnut/contract/desktop'
import type {
  DesktopDeviceDecisionResult,
  DesktopDeviceIntentEvent,
  DesktopDeviceIntentSource,
  DesktopDeviceKeyInfo,
  DesktopDeviceKeyRegistration,
} from '../shared/desktop-api'
import type { DeviceConfirmPending, ShowDeviceDialog } from './device-confirm'
import type { DeviceKeyHandle } from './device-key'
import type { FetchDeviceSummaryResult } from './device-summary'
import { Buffer } from 'node:buffer'
import { AuthRoutes, WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { confirmDeviceIntent, parseDeviceConfirmRequest } from './device-confirm'
import { fetchDeviceSummary, resolveDeviceApiEndpoint, summaryRef } from './device-summary'

/**
 * 主进程的「设备登录 intent」控制器（ADR 0042 Decision 5 / 计划 §4.7）。
 *
 * 统一接收深链与 loopback 唤醒，只保留 `intentId + challenge`；自己直连并验签摘要，
 * 维护「已下发但未处理」集合；renderer 只能对集合内 intent 请求签名，展示字段永不来自
 * renderer。另提供设备密钥注册的客户端对账编排（40066 → list → rotate / revoke → register）：
 * 注册端点要 admin-desktop AT，按 ADR 该凭据留在壳内 renderer，主进程只提供公钥与决策。
 * 本文件不 import electron：IPC / dialog / 窗口都由主进程注入。
 * LINK: apps/docs/src/zh-CN/content/adr/0042-desktop-quick-login-fixed-port-device-key.md
 */

/** 未拿到摘要时的本地宽限窗口（与计划 TTL 120s 同量级；不是服务端票据 TTL）。 */
export const DEVICE_INTENT_WINDOW_MS = 120_000

/** 摘要明确过期后仍允许弹出「只能拒绝」提示的窗口。 */
export const DEVICE_INTENT_EXPIRED_GRACE_MS = 60_000

/** 内存集合上限：超过即丢最旧的一条（防 intent 洪水撑爆主进程）。 */
export const DEVICE_INTENT_MAX_PENDING = 20

/** intentId / challenge 的字符集与长度（与深链 / loopback 同口径）。 */
const BASE64URL_PARAMETER = /^[\w-]+$/
const MAX_PARAMETER_LENGTH = 128
const REF_PATTERN = /^[0-9a-f]{16}$/

export interface DeviceWakeupInput {
  intentId: string
  challenge: string
  source: DesktopDeviceIntentSource
  /** 日志摘要；缺省时由 intentId + challenge 计算 */
  ref?: string
}

interface PendingEntry extends DeviceConfirmPending {
  source: DesktopDeviceIntentSource
  /** 摘要刷新串行链（initial → attach 重取不会互相覆盖） */
  refreshChain: Promise<void>
  confirming: boolean
}

export interface DeviceIntentControllerOptions {
  /** 摘要端点（已解析的绝对 URL）；null = 摘要不可用（只显示 intentId + 拒绝）。 */
  summaryEndpoint: string | null
  summaryPublicKeys: readonly string[]
  /**
   * 摘要请求的 User-Agent（主进程 fetch 不继承 `app.userAgentFallback`；缺省时不发该头）。
   * 生产由 index.ts 注入壳的 Chrome-like UA（含 `@walnut/desktop/<semver>`），
   * 否则匿名摘要请求会被 `WalnutAdminGuardSecurity` 按 Bot 拦截（40608）。
   */
  getSummaryUserAgent?: () => string | undefined
  getDeviceKey: () => DeviceKeyHandle | null
  /** 读当前注册对账状态（主进程启动时由 `syncDeviceKey` 更新） */
  registrationState: () => DesktopDeviceKeyRegistration
  showDialog: ShowDeviceDialog
  sendToRenderer: (event: DesktopDeviceIntentEvent) => boolean
  now?: () => number
  intentWindowMs?: number
  expiredGraceMs?: number
  summaryTimeoutMs?: number
  dialogTimeoutMs?: number
  fetchImpl?: typeof fetch
  log?: (message: string) => void
}

function isPublicParameter(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_PARAMETER_LENGTH &&
    BASE64URL_PARAMETER.test(value)
  )
}

/** 统一唤醒入口的载荷清洗：非法值直接丢弃，ref 缺省时本地计算。 */
export function normalizeWakeupInput(
  input: DeviceWakeupInput,
): { intentId: string; challenge: string; source: DesktopDeviceIntentSource; ref: string } | null {
  if (!isPublicParameter(input.intentId) || !isPublicParameter(input.challenge)) return null
  if (input.source !== 'deeplink' && input.source !== 'loopback') return null

  const ref =
    typeof input.ref === 'string' && REF_PATTERN.test(input.ref)
      ? input.ref
      : summaryRef(input.intentId, input.challenge)

  return { intentId: input.intentId, challenge: input.challenge, source: input.source, ref }
}

/** 解析 attach 通知：接受 `intentId` 字符串或 `{ intentId }`，其余字段忽略。 */
export function parseDeviceIntentAttached(value: unknown): string | null {
  if (typeof value === 'string') return isPublicParameter(value) ? value : null
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null

  const intentId = (value as Record<string, unknown>).intentId
  return isPublicParameter(intentId) ? intentId : null
}

export class DeviceIntentController {
  private readonly pending = new Map<string, PendingEntry>()
  private readonly timers = new Map<string, NodeJS.Timeout>()
  private readonly options: DeviceIntentControllerOptions
  private readonly now: () => number
  private readonly log: (message: string) => void
  private rendererReady = false

  constructor(options: DeviceIntentControllerOptions) {
    this.options = options
    this.now = options.now ?? Date.now
    this.log = options.log ?? ((message) => console.info(message))
  }

  get pendingCount(): number {
    return this.pending.size
  }

  /**
   * 接收一条唤醒（深链 / loopback 统一入口）。重复 intentId 只保留一条：
   * 同 challenge 视作重试（重发 renderer 事件），不同 challenge 直接丢弃（防调包）。
   */
  async receiveWakeup(input: DeviceWakeupInput): Promise<void> {
    const normalized = normalizeWakeupInput(input)
    if (normalized === null) {
      this.log('[desktop/device-intent] rejected reason=invalid-wakeup')
      return
    }

    const existing = this.pending.get(normalized.intentId)
    if (existing !== undefined) {
      if (existing.challenge !== normalized.challenge) {
        this.log(`[desktop/device-intent] rejected reason=challenge-conflict ref=${existing.ref}`)
        return
      }
      this.log(`[desktop/device-intent] duplicate ref=${existing.ref}`)
      this.notifyRenderer(existing)
      await existing.refreshChain
      return
    }

    if (this.pending.size >= DEVICE_INTENT_MAX_PENDING) {
      const oldest = this.pending.values().next().value as PendingEntry | undefined
      if (oldest !== undefined) this.remove(oldest, 'queue-full')
    }

    const entry: PendingEntry = {
      intentId: normalized.intentId,
      challenge: normalized.challenge,
      ref: normalized.ref,
      source: normalized.source,
      expiresAt: this.now() + (this.options.intentWindowMs ?? DEVICE_INTENT_WINDOW_MS),
      summary: null,
      summaryReason: null,
      refreshChain: Promise.resolve(),
      confirming: false,
    }

    this.pending.set(entry.intentId, entry)
    this.armExpiry(entry)
    this.log(`[desktop/device-intent] received source=${entry.source} ref=${entry.ref}`)
    this.notifyRenderer(entry)

    await this.refreshSummary(entry)
  }

  /**
   * renderer 已 attach：刷新摘要（匿名摘要不含账号；attach 只影响服务端状态机，
   * 这里重取是为了拿到最新展示字段 / 过期时间，不依赖任何账号字段）。
   */
  async notifyAttached(intentId: string): Promise<boolean> {
    const entry = this.pending.get(intentId)
    if (entry === undefined) return false

    await this.refreshSummary(entry)
    return true
  }

  /**
   * 弹原生确认框并签名。只接受内存集合里的 intent；`requestedDecision` 只决定
   * 是否提供「允许」按钮，最终决策以对话框点击为准。
   */
  async confirm(intentId: string, requestedDecision: string): Promise<DesktopDeviceDecisionResult> {
    const parsed = parseDeviceConfirmRequest({ intentId, decision: requestedDecision })
    if (parsed === null) return { ok: false, reason: 'invalid-request' }

    const entry = this.pending.get(parsed.intentId)
    if (entry === undefined) {
      this.log('[desktop/device-intent] confirm rejected reason=unknown-intent')
      return { ok: false, reason: 'unknown-intent' }
    }
    if (entry.confirming) return { ok: false, reason: 'in-progress' }

    if (this.now() >= entry.expiresAt) {
      this.remove(entry, 'expired')
      return { ok: false, reason: 'expired' }
    }

    entry.confirming = true
    try {
      const result = await confirmDeviceIntent(
        {
          intentId: entry.intentId,
          challenge: entry.challenge,
          ref: entry.ref,
          expiresAt: entry.expiresAt,
          summary: entry.summary,
          summaryReason: entry.summaryReason,
        },
        parsed.decision,
        {
          showDialog: this.options.showDialog,
          getDeviceKey: () => {
            const handle = this.options.getDeviceKey()
            return handle === null ? null : { keyId: handle.keyId, privateKey: handle.privateKey }
          },
          ...(this.options.now === undefined ? {} : { now: this.options.now }),
          ...(this.options.dialogTimeoutMs === undefined
            ? {}
            : { timeoutMs: this.options.dialogTimeoutMs }),
          log: this.log,
        },
      )

      if (result.ok) {
        this.remove(entry, `decided:${result.decision}`)
      } else if (result.reason === 'expired') {
        this.remove(entry, 'expired')
      }

      return result
    } finally {
      entry.confirming = false
    }
  }

  /** 设备公钥 / 注册状态（壳内 renderer 注册接缝；不含私钥与文件路径）。 */
  getDeviceKeyInfo(): DesktopDeviceKeyInfo {
    const handle = this.options.getDeviceKey()
    const registration = this.options.registrationState()

    return {
      available: handle !== null,
      keyId: handle?.keyId ?? null,
      publicKey: handle?.publicKey ?? null,
      alg: handle?.alg ?? null,
      registration: handle === null && registration === 'pending' ? 'unavailable' : registration,
    }
  }

  /** renderer ready 握手：投递所有待处理 intent（renderer 只用于 detail / attach）。 */
  markRendererReady(): number {
    this.rendererReady = true

    let sent = 0
    for (const entry of this.pending.values()) {
      if (this.notifyRenderer(entry)) sent += 1
    }

    return sent
  }

  markRendererNotReady(): void {
    this.rendererReady = false
  }

  dispose(): void {
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
    this.pending.clear()
    this.rendererReady = false
  }

  private notifyRenderer(entry: PendingEntry): boolean {
    if (!this.rendererReady) return false

    const event: DesktopDeviceIntentEvent = {
      intentId: entry.intentId,
      challenge: entry.challenge,
      ref: entry.ref,
      source: entry.source,
    }

    try {
      return this.options.sendToRenderer(event)
    } catch {
      this.log(`[desktop/device-intent] renderer delivery-failed ref=${entry.ref}`)
      return false
    }
  }

  private refreshSummary(entry: PendingEntry): Promise<void> {
    entry.refreshChain = entry.refreshChain
      .then(() => this.fetchSummaryAndApply(entry))
      .catch(() => {
        this.log(`[desktop/device-intent] summary refresh-failed ref=${entry.ref}`)
      })

    return entry.refreshChain
  }

  private async fetchSummaryAndApply(entry: PendingEntry): Promise<void> {
    if (this.pending.get(entry.intentId) !== entry) return

    const userAgent = this.options.getSummaryUserAgent?.()
    const result: FetchDeviceSummaryResult = await fetchDeviceSummary({
      endpoint: this.options.summaryEndpoint,
      intentId: entry.intentId,
      challenge: entry.challenge,
      publicKeys: this.options.summaryPublicKeys,
      ...(userAgent === undefined ? {} : { userAgent }),
      now: this.now,
      ...(this.options.summaryTimeoutMs === undefined
        ? {}
        : { timeoutMs: this.options.summaryTimeoutMs }),
      ...(this.options.fetchImpl === undefined ? {} : { fetchImpl: this.options.fetchImpl }),
      log: this.log,
    })

    if (this.pending.get(entry.intentId) !== entry) return

    if (result.ok) {
      entry.summary = result.summary
      entry.summaryReason = null
      entry.expiresAt = result.summary.payload.expiresAt
      if (entry.expiresAt <= this.now()) {
        entry.summary = null
        entry.summaryReason = 'expired'
        entry.expiresAt =
          this.now() + (this.options.expiredGraceMs ?? DEVICE_INTENT_EXPIRED_GRACE_MS)
      }
      this.log(`[desktop/device-intent] summary verified ref=${entry.ref}`)
    } else {
      entry.summaryReason = result.reason

      // 已验签且未过期的摘要不因一次重取失败而作废（attach 后的刷新失败仍可展示原摘要）；
      // 首次取摘要失败或摘要已过期才清空。
      if (entry.summary === null || entry.summary.payload.expiresAt <= this.now()) {
        entry.summary = null
      }
      if (result.reason === 'expired') {
        entry.expiresAt =
          this.now() + (this.options.expiredGraceMs ?? DEVICE_INTENT_EXPIRED_GRACE_MS)
      }
      this.log(
        `[desktop/device-intent] summary unavailable reason=${result.reason} ref=${entry.ref}`,
      )
    }

    this.armExpiry(entry)
  }

  private armExpiry(entry: PendingEntry): void {
    const previous = this.timers.get(entry.intentId)
    if (previous !== undefined) clearTimeout(previous)

    const delay = Math.max(0, entry.expiresAt - this.now()) + 25
    const timer = setTimeout(() => {
      this.timers.delete(entry.intentId)
      if (this.pending.get(entry.intentId) === entry) this.remove(entry, 'expired')
    }, delay)
    timer.unref?.()

    this.timers.set(entry.intentId, timer)
  }

  private remove(entry: PendingEntry, reason: string): void {
    const timer = this.timers.get(entry.intentId)
    if (timer !== undefined) {
      clearTimeout(timer)
      this.timers.delete(entry.intentId)
    }
    if (this.pending.get(entry.intentId) === entry) {
      this.pending.delete(entry.intentId)
      this.log(`[desktop/device-intent] removed reason=${reason} ref=${entry.ref}`)
    }
  }
}

// ── 设备密钥注册对账（40066 → list → rotate / revoke → register）────────────────

export interface DeviceKeyMaterial {
  keyId: string
  publicKey: string
  alg: typeof DESKTOP_DEVICE_KEY_ALG
  deviceLabel?: string | null
}

export interface DeviceKeyListEntry {
  keyId: string
  status: string
}

/** 设备密钥端点的最小客户端接口；实现可以是 renderer 的认证请求，也可以是测试替身。 */
export interface DeviceKeyApi {
  register: (material: DeviceKeyMaterial) => Promise<void>
  rotate: (oldKeyId: string, material: DeviceKeyMaterial) => Promise<void>
  revoke: (keyId: string) => Promise<void>
  list: () => Promise<DeviceKeyListEntry[]>
}

export type DeviceKeySyncOutcome =
  | 'registered'
  | 'already-registered'
  | 'rotated'
  | 'revoked-and-registered'

export class DeviceKeyApiError extends Error {
  readonly status: number
  readonly code: number | null

  constructor(status: number, code: number | null) {
    super(
      code === null
        ? `device key api failed (status ${status})`
        : `device key api failed (${code})`,
    )
    this.name = 'DeviceKeyApiError'
    this.status = status
    this.code = code
  }
}

function isDeviceKeyConflict(error: unknown): boolean {
  return (
    error instanceof DeviceKeyApiError &&
    error.code === WalnutAdminConstAppResponseCode.DEVICE_KEY_CONFLICT
  )
}

function isDeviceKeyInvalid(error: unknown): boolean {
  return (
    error instanceof DeviceKeyApiError &&
    error.code === WalnutAdminConstAppResponseCode.DEVICE_KEY_INVALID
  )
}

/**
 * 注册对账（纯编排，不做 HTTP）：先注册；40066 时 list → 已注册 / rotate /
 * revoke + register。非 40066 / 40065 错误向上抛（调用方只记分类码）。
 */
export async function syncDeviceKey(
  api: DeviceKeyApi,
  material: DeviceKeyMaterial,
): Promise<DeviceKeySyncOutcome> {
  try {
    await api.register(material)
    return 'registered'
  } catch (error) {
    if (!isDeviceKeyConflict(error)) throw error
  }

  const keys = await api.list()
  const active = keys.filter((item) => item.status === 'active')

  if (active.some((item) => item.keyId === material.keyId)) {
    return 'already-registered'
  }

  if (active.length === 1) {
    const current = active[0]
    if (current !== undefined) {
      try {
        await api.rotate(current.keyId, material)
        return 'rotated'
      } catch (error) {
        if (!isDeviceKeyConflict(error) && !isDeviceKeyInvalid(error)) throw error
      }
    }
  }

  for (const item of active) {
    if (item.keyId === material.keyId) continue
    await api.revoke(item.keyId)
  }

  await api.register(material)
  return active.length === 0 ? 'registered' : 'revoked-and-registered'
}

export interface DeviceKeyApiClientOptions {
  /** 上游 origin 或带路径的 base（与 loopback 同口径：无路径时补 `/api`）。 */
  endpointBase: string
  /** admin-desktop AT；只在本次进程内存里使用，绝不写日志 / 落盘。 */
  accessToken: string
  fetchImpl?: typeof fetch
  timeoutMs?: number
  deviceLabel?: string | null
}

const DEVICE_KEY_API_TIMEOUT_MS = 5_000
const DEVICE_KEY_API_MAX_RESPONSE_BYTES = 16 * 1024

function createTimeoutSignal(timeoutMs: number): { signal: AbortSignal; cancel: () => void } {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  timer.unref?.()

  return { signal: controller.signal, cancel: () => clearTimeout(timer) }
}

/** 设备密钥 HTTP 客户端（只给技术 harness / e2e 注入凭据用；生产由壳内 renderer 持 AT 调端点）。 */
export function createDeviceKeyApi(options: DeviceKeyApiClientOptions): DeviceKeyApi {
  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? DEVICE_KEY_API_TIMEOUT_MS

  async function request(
    route: string,
    method: 'GET' | 'POST',
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    const endpoint = resolveDeviceApiEndpoint(options.endpointBase, route)
    if (endpoint === null) throw new DeviceKeyApiError(0, null)

    const timeout = createTimeoutSignal(timeoutMs)
    let response: Response
    try {
      response = await fetchImpl(endpoint, {
        method,
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${options.accessToken}`,
          'x-client-type': 'admin-desktop',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
        signal: timeout.signal,
      })
    } catch {
      timeout.cancel()
      throw new DeviceKeyApiError(0, null)
    }
    timeout.cancel()

    let text = ''
    try {
      text = await response.text()
    } catch {
      throw new DeviceKeyApiError(response.status, null)
    }
    if (Buffer.byteLength(text, 'utf8') > DEVICE_KEY_API_MAX_RESPONSE_BYTES) {
      throw new DeviceKeyApiError(response.status, null)
    }

    let payload: unknown
    try {
      payload = text === '' ? null : JSON.parse(text)
    } catch {
      throw new DeviceKeyApiError(response.status, null)
    }

    const record =
      typeof payload === 'object' && payload !== null && !Array.isArray(payload)
        ? (payload as Record<string, unknown>)
        : null
    const code = typeof record?.code === 'number' ? record.code : null

    if (!response.ok || code !== WalnutAdminConstAppResponseCode.SUCCESS) {
      throw new DeviceKeyApiError(response.status, code)
    }

    return record?.data ?? null
  }

  function materialBody(material: DeviceKeyMaterial): Record<string, unknown> {
    return {
      keyId: material.keyId,
      publicKey: material.publicKey,
      alg: material.alg,
      ...(material.deviceLabel === undefined || material.deviceLabel === null
        ? {}
        : { deviceLabel: material.deviceLabel }),
    }
  }

  return {
    async register(material) {
      await request(AuthRoutes.DEVICE_KEY, 'POST', materialBody(material))
    },
    async rotate(oldKeyId, material) {
      await request(AuthRoutes.DEVICE_KEY_ROTATE, 'POST', {
        oldKeyId,
        ...materialBody(material),
      })
    },
    async revoke(keyId) {
      await request(AuthRoutes.DEVICE_KEY_REVOKE, 'POST', { keyId })
    },
    async list() {
      const data = await request(AuthRoutes.DEVICE_KEY_LIST, 'GET')
      const items =
        typeof data === 'object' &&
        data !== null &&
        Array.isArray((data as { items?: unknown }).items)
          ? ((data as { items: unknown[] }).items ?? [])
          : []

      return items.flatMap((item) => {
        if (typeof item !== 'object' || item === null) return []
        const record = item as Record<string, unknown>
        if (typeof record.keyId !== 'string' || typeof record.status !== 'string') return []
        return [{ keyId: record.keyId, status: record.status }]
      })
    },
  }
}

/** 从本地密钥句柄构造注册材料（公钥 / keyId 可公开）。 */
export function deviceKeyMaterialOf(handle: DeviceKeyHandle): DeviceKeyMaterial {
  return {
    keyId: handle.keyId,
    publicKey: handle.publicKey,
    alg: handle.alg,
  }
}
