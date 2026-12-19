import type { ApiPath, components } from '@walnut/api-types'
import type { IWalnutAdminDesktopIntentDecision } from '@walnut/contract'
import {
  AuthRoutes,
  DESKTOP_DEVICE_KEY_ALG,
  WalnutAdminConstAppResponseCode,
} from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'

/**
 * 本机桌面端一键登录 · Web 侧 wire 客户端 + 桌面桥接。
 *
 * 只做 Web 发起端 create / status / claim、确认端 detail / attach / approve / deny、
 * 设备密钥注册对账（40066 → rotate / revoke）与 `window.desktop` 桥接适配。
 * 红线：verifier / AT / RT / sessionKey 只活在本模块调用方的内存里；不写 URL / 存储 / 日志；
 * 主进程确认框只认服务端签名摘要，renderer 提交的展示字段不参与对话框。
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md
 */

type DeviceSchemas = components['schemas']

export type DeviceIntentCreateRequest = DeviceSchemas['DeviceIntentCreateRequestDTO']
export type DeviceIntentCreateResponse = DeviceSchemas['DeviceIntentResponseDTO']
export type DeviceIntentStatusResponse = DeviceSchemas['DeviceIntentStatusResponseDTO']
export type DeviceIntentClaimResponse = DeviceSchemas['DeviceIntentClaimResponseDTO']
export type DeviceIntentDetailResponse = DeviceSchemas['DeviceIntentDetailResponseDTO']
export type DeviceIntentAttachResponse = DeviceSchemas['DeviceIntentAttachResponseDTO']
export type DeviceIntentDecisionRequest = DeviceSchemas['DeviceIntentDecisionRequestDTO']
export type DeviceIntentDecisionResponse = DeviceSchemas['DeviceIntentDecisionResponseDTO']
export type DeviceKeyMetadata = DeviceSchemas['DeviceKeyMetadataDTO']
export type DeviceKeyRotateResponse = DeviceSchemas['DeviceKeyRotateResponseDTO']
export type DeviceKeyRevokeResponse = DeviceSchemas['DeviceKeyRevokeResponseDTO']
export type DeviceKeyListResponse = DeviceSchemas['DeviceKeyListResponseDTO']

/** 深链 URL 的固定前缀：只带 intent / challenge 两个公开参数（计划 §4.8） */
export const DEVICE_LOGIN_DEEPLINK_PREFIX = 'walnut-admin://auth/device'

/** 深链参数上限，与服务端 / 桌面解析器同口径 */
export const DEVICE_LOGIN_MAX_PARAMETER_LENGTH = 128

/**
 * 错误码 → i18n key 映射（计划 §2.10 / §4.9；覆盖 40060–40066 / 40109 / 50301）。
 *
 * `40109` 的 claim 请求带 `_duplicateAuthRetried` 跳过全局自愈：由本页明确展示
 * 「先退出当前会话 / 换账号」，不自动重试、不静默登出。
 */
export const DEVICE_LOGIN_ERROR_MESSAGE_KEYS: Readonly<Record<number, string>> = {
  [WalnutAdminConstAppResponseCode.DEVICE_INTENT_INVALID]: 'device.login.invalid',
  [WalnutAdminConstAppResponseCode.DEVICE_INTENT_EXPIRED]: 'device.login.expired',
  [WalnutAdminConstAppResponseCode.DEVICE_INTENT_STATE_CONFLICT]: 'device.login.stateConflict',
  [WalnutAdminConstAppResponseCode.DEVICE_INTENT_ALREADY_ATTACHED]: 'device.login.alreadyAttached',
  [WalnutAdminConstAppResponseCode.DEVICE_SIGNATURE_INVALID]: 'device.login.signatureInvalid',
  [WalnutAdminConstAppResponseCode.DEVICE_KEY_INVALID]: 'device.login.keyInvalid',
  [WalnutAdminConstAppResponseCode.DEVICE_KEY_CONFLICT]: 'device.login.keyConflict',
  [WalnutAdminConstAppResponseCode.UNAUTHORIZED_DUPLICATE_AUTH]: 'device.login.duplicateAuth',
  [WalnutAdminConstAppResponseCode.SERVICE_UNAVAILABLE_ENDPOINT_DOWN]: 'device.login.unavailable',
}

/** 未登记错误码的统一文案 */
export const DEVICE_LOGIN_GENERIC_ERROR_MESSAGE_KEY = 'device.login.genericError'

/** 任意错误对象（响应拦截器抛出的 `IAppResponseError`）里的业务码 */
export function getDeviceLoginErrorCode(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined

  const code = (error as { code?: unknown }).code
  return typeof code === 'number' ? code : undefined
}

export function getDeviceLoginErrorMessageKey(errorOrCode: unknown): string {
  const code = typeof errorOrCode === 'number' ? errorOrCode : getDeviceLoginErrorCode(errorOrCode)

  return code === undefined
    ? DEVICE_LOGIN_GENERIC_ERROR_MESSAGE_KEY
    : (DEVICE_LOGIN_ERROR_MESSAGE_KEYS[code] ?? DEVICE_LOGIN_GENERIC_ERROR_MESSAGE_KEY)
}

/**
 * `walnut-admin://auth/device?intent=<intentId>&challenge=<challenge>`
 *
 * 只允许这两个参数；两者都是公开值（没有 verifier 换不到会话），仍按服务端 / 桌面解析器
 * 的上限做本地兜底，非法输入直接抛错而不是拼一个半截 URL。
 */
export function buildDeviceLoginDeepLink(intentId: string, challenge: string): string {
  for (const [name, value] of [
    ['intent', intentId],
    ['challenge', challenge],
  ] as const) {
    if (
      typeof value !== 'string' ||
      value.length === 0 ||
      value.length > DEVICE_LOGIN_MAX_PARAMETER_LENGTH ||
      !/^[\w-]+$/.test(value)
    ) {
      throw new TypeError(`[device-login] invalid deep link ${name}`)
    }
  }

  const query = new URLSearchParams({ intent: intentId, challenge })
  return `${DEVICE_LOGIN_DEEPLINK_PREFIX}?${query.toString()}`
}

/**
 * 打开深链。首期只做深链（不做 LNA / loopback 探测）；浏览器无法可靠判断协议是否
 * 已安装，因此 3s 无响应由 flow 提示「没有反应？使用验证码」。
 */
export function openDeviceLoginDeepLink(url: string): void {
  if (typeof window === 'undefined') return
  // 桌面壳内不导航自定义协议（会被壳的导航安全策略拦截）；入口在壳内隐藏，这里兜底。
  if (isDesktopShell()) return

  window.location.assign(url)
}

// ── Web 发起端 API ─────────────────────────────────────────────────────────────

/**
 * 创建 device intent。固定 `replace: true`：同 Web 设备已有活跃票时先取消旧票再建新票，
 * 否则服务端会返回 `reused=true` 且 `intentId / verifier` 为 null（无法继续流程）。
 */
export function createDeviceIntentAPI(data: DeviceIntentCreateRequest = { replace: true }) {
  return getAppAxios().post<DeviceIntentCreateResponse>({
    url: AuthRoutes.DEVICE_INTENT satisfies ApiPath,
    data,
  })
}

/** 轮询状态（可选；claim 是发起端的主轮询路径） */
export function getDeviceIntentStatusAPI(intentId: string, verifier: string) {
  return getAppAxios().post<DeviceIntentStatusResponse>({
    url: AuthRoutes.DEVICE_INTENT_STATUS satisfies ApiPath,
    data: { intentId, verifier },
  })
}

/**
 * 领取已批准的 intent（唯一签发点）。`PENDING` / `ATTACHED` 是轮询中间态；
 * `CLAIMED` 时才返回 AT / sessionKey，RT 只走 HttpOnly cookie。
 *
 * `_duplicateAuthRetried: true` = 跳过拦截器的 40109 自愈（计划 §3.8 / §4.9：显式出口）。
 */
export function claimDeviceIntentAPI(intentId: string, verifier: string) {
  return getAppAxios().post<DeviceIntentClaimResponse>({
    url: AuthRoutes.DEVICE_INTENT_CLAIM satisfies ApiPath,
    data: { intentId, verifier },
    _duplicateAuthRetried: true,
  })
}

// ── 桌面确认端 API ─────────────────────────────────────────────────────────────

/** 确认端详情：站点 / 浏览器 / 短码 + 自己掩码账号；不含 verifier / token */
export function getDeviceIntentDetailAPI(intentId: string) {
  return getAppAxios().post<DeviceIntentDetailResponse>({
    url: AuthRoutes.DEVICE_INTENT_DETAIL satisfies ApiPath,
    data: { intentId },
  })
}

/** 首次绑定（必须在弹确认框前完成，避免被其它桌面端抢走） */
export function attachDeviceIntentAPI(intentId: string, challenge: string) {
  return getAppAxios().post<DeviceIntentAttachResponse>({
    url: AuthRoutes.DEVICE_INTENT_ATTACH satisfies ApiPath,
    data: { intentId, challenge },
  })
}

/** 显式批准 / 拒绝；请求体只含服务端会重新校验的签名材料 */
export function approveDeviceIntentAPI(payload: DeviceIntentDecisionRequest) {
  return getAppAxios().post<DeviceIntentDecisionResponse>({
    url: AuthRoutes.DEVICE_INTENT_APPROVE satisfies ApiPath,
    data: payload,
  })
}

export function denyDeviceIntentAPI(payload: DeviceIntentDecisionRequest) {
  return getAppAxios().post<DeviceIntentDecisionResponse>({
    url: AuthRoutes.DEVICE_INTENT_DENY satisfies ApiPath,
    data: payload,
  })
}

// ── 设备密钥（注册 / 轮换 / 吊销 / 列表）──────────────────────────────────────

export function registerDeviceKeyAPI(material: IDeviceKeyMaterial) {
  return getAppAxios().post<DeviceKeyMetadata>({
    url: AuthRoutes.DEVICE_KEY satisfies ApiPath,
    data: material,
  })
}

export function rotateDeviceKeyAPI(oldKeyId: string, material: IDeviceKeyMaterial) {
  return getAppAxios().post<DeviceKeyRotateResponse>({
    url: AuthRoutes.DEVICE_KEY_ROTATE satisfies ApiPath,
    data: { oldKeyId, ...material },
  })
}

export function revokeDeviceKeyAPI(keyId: string) {
  return getAppAxios().post<DeviceKeyRevokeResponse>({
    url: AuthRoutes.DEVICE_KEY_REVOKE satisfies ApiPath,
    data: { keyId },
  })
}

export function listDeviceKeysAPI() {
  return getAppAxios().get<DeviceKeyListResponse>({
    url: AuthRoutes.DEVICE_KEY_LIST satisfies ApiPath,
  })
}

// ── 设备密钥注册对账（40066 → list → rotate / revoke → register）────────────────

export interface IDeviceKeyMaterial {
  keyId: string
  publicKey: string
  alg: string
  deviceLabel?: string | null
}

export interface IDeviceKeySyncApi {
  register: (material: IDeviceKeyMaterial) => Promise<unknown>
  rotate: (oldKeyId: string, material: IDeviceKeyMaterial) => Promise<unknown>
  revoke: (keyId: string) => Promise<unknown>
  list: () => Promise<{ items: ReadonlyArray<{ keyId: string; status: string }> }>
}

export type DeviceKeySyncOutcome =
  | 'registered'
  | 'already-registered'
  | 'rotated'
  | 'revoked-and-registered'

function isDeviceKeyError(error: unknown, code: number): boolean {
  return getDeviceLoginErrorCode(error) === code
}

/**
 * 设备密钥注册对账（纯编排，不做 HTTP）：
 * 先注册；40066 时 list → 同 key 已注册 / 单 active 走 rotate / 其余 revoke + register。
 * 非 40066 / 40065 的错误向上抛（调用方只记分类码，不展示响应体）。
 */
export async function syncDeviceKey(
  api: IDeviceKeySyncApi,
  material: IDeviceKeyMaterial,
): Promise<DeviceKeySyncOutcome> {
  try {
    await api.register(material)
    return 'registered'
  } catch (error) {
    if (!isDeviceKeyError(error, WalnutAdminConstAppResponseCode.DEVICE_KEY_CONFLICT)) {
      throw error
    }
  }

  const { items } = await api.list()
  const active = items.filter((item) => item.status === 'active')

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
        // 旋转失败（旧 key 刚被吊销 / 不是 active）不阻塞：继续走 revoke + register。
        if (
          !isDeviceKeyError(error, WalnutAdminConstAppResponseCode.DEVICE_KEY_CONFLICT) &&
          !isDeviceKeyError(error, WalnutAdminConstAppResponseCode.DEVICE_KEY_INVALID)
        ) {
          throw error
        }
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

// ── 桌面壳 preload 桥接（结构类型，不跨包 import apps/desktop）────────────────

/**
 * `desktop.getDeviceKeyInfo()` 的返回形状（与 `apps/desktop/src/shared/desktop-api.ts`
 * 逐字一致；admin 不 import 桌面包，按结构类型对齐）。
 */
export interface IDesktopDeviceKeyInfo {
  available: boolean
  keyId: string | null
  publicKey: string | null
  alg: string | null
  registration: string
}

/** `desktop.onDeviceIntent()` 的事件形状：只有公开值 */
export interface IDesktopDeviceIntentEvent {
  intentId: string
  challenge: string
  ref: string
  source: 'deeplink' | 'loopback'
}

export interface IDesktopDeviceDecision {
  ok: true
  intentId: string
  challenge: string
  decision: IWalnutAdminDesktopIntentDecision
  issuedAt: number
  keyId: string
  signature: string
}

export interface IDesktopDeviceDecisionFailure {
  ok: false
  reason: string
}

export type IDesktopDeviceDecisionResult = IDesktopDeviceDecision | IDesktopDeviceDecisionFailure

/** preload 暴露给站点的最小设备能力（不含私钥 / 文件路径 / 原始 IPC） */
export interface IDesktopDeviceBridge {
  getDeviceKeyInfo: () => Promise<IDesktopDeviceKeyInfo>
  onDeviceIntent: (listener: (event: IDesktopDeviceIntentEvent) => void) => () => void
  confirmDeviceIntent: (
    intentId: string,
    decision: IWalnutAdminDesktopIntentDecision,
  ) => Promise<IDesktopDeviceDecisionResult>
  notifyDeviceIntentAttached: (intentId: string) => Promise<boolean>
}

interface DesktopBridgeWindow extends Window {
  desktop?: Partial<IDesktopDeviceBridge>
}

/** 只在真正的桌面壳里返回桥；浏览器 / 测试环境返回 null */
export function getDesktopDeviceBridge(): IDesktopDeviceBridge | null {
  if (typeof window === 'undefined') return null

  const bridge = (window as DesktopBridgeWindow).desktop
  if (bridge === undefined || bridge === null) return null

  if (
    typeof bridge.getDeviceKeyInfo !== 'function' ||
    typeof bridge.onDeviceIntent !== 'function' ||
    typeof bridge.confirmDeviceIntent !== 'function' ||
    typeof bridge.notifyDeviceIntentAttached !== 'function'
  ) {
    return null
  }

  return bridge as IDesktopDeviceBridge
}

export function isDesktopShell(): boolean {
  return getDesktopDeviceBridge() !== null
}

/**
 * 浏览器侧能否尝试深链（不是「已安装」检测 —— 浏览器不提供该能力）。
 *
 * 桌面浏览器都可以导航自定义协议；移动浏览器即使弹出协议也没有可确认的桌面端，
 * 直接隐藏入口，避免用户点了只得到「没有反应」。桌面壳本身由 `isDesktopShell()` 判定。
 */
export function canAttemptDesktopDeepLink(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false

  return !/Android|iPhone|iPad|iPod|Mobile|Windows Phone/i.test(navigator.userAgent)
}

export interface IDesktopLoginEntryVisibilityInput {
  /** 服务端 `app.auth.deviceLogin` 开关 */
  deviceLoginEnabled: boolean
  /** 当前是否运行在桌面壳内（preload 设备桥可用） */
  desktopShell: boolean
  /** 浏览器侧是否允许尝试自定义协议深链（移动浏览器为 false） */
  deepLinkAvailable: boolean
}

/**
 * 登录页「使用本机桌面端登录」入口是否可见：
 * - 服务端开关关闭或移动端无法深链 → 隐藏；
 * - 桌面壳内隐藏：壳内已在桌面端，直接走同源密码 / 验证码表单；且 `window.location.assign`
 *   跳 `walnut-admin://` 会被壳的导航安全策略拦截（点击无反应）。
 */
export function isDesktopLoginEntryVisible(input: IDesktopLoginEntryVisibilityInput): boolean {
  if (!input.deviceLoginEnabled) return false
  if (input.desktopShell) return false
  return input.deepLinkAvailable
}

// ── 桌面确认端控制器（壳内 renderer）──────────────────────────────────────────

export interface IDeviceLoginApi extends IDeviceKeySyncApi {
  create: (data?: DeviceIntentCreateRequest) => Promise<DeviceIntentCreateResponse>
  status: (intentId: string, verifier: string) => Promise<DeviceIntentStatusResponse>
  claim: (intentId: string, verifier: string) => Promise<DeviceIntentClaimResponse>
  detail: (intentId: string) => Promise<DeviceIntentDetailResponse>
  attach: (intentId: string, challenge: string) => Promise<DeviceIntentAttachResponse>
  approve: (payload: DeviceIntentDecisionRequest) => Promise<DeviceIntentDecisionResponse>
  deny: (payload: DeviceIntentDecisionRequest) => Promise<DeviceIntentDecisionResponse>
}

/** 真实 API 集合（测试用假实现替换） */
export const deviceLoginApi: IDeviceLoginApi = {
  create: createDeviceIntentAPI,
  status: getDeviceIntentStatusAPI,
  claim: claimDeviceIntentAPI,
  detail: getDeviceIntentDetailAPI,
  attach: attachDeviceIntentAPI,
  approve: approveDeviceIntentAPI,
  deny: denyDeviceIntentAPI,
  register: registerDeviceKeyAPI,
  rotate: rotateDeviceKeyAPI,
  revoke: revokeDeviceKeyAPI,
  list: listDeviceKeysAPI,
}

export type DeviceKeyRegistrationResult =
  | { ok: true; outcome: DeviceKeySyncOutcome }
  | { ok: false; reason: 'key-unavailable' | 'not-authenticated' }

export interface IDesktopDeviceLoginDeps {
  bridge: IDesktopDeviceBridge
  api: IDeviceLoginApi
  /** 当前壳内 admin-desktop AT；空串 = 尚未登录，不调用任何确认端点 */
  getAccessToken: () => string
  log?: (message: string) => void
}

export interface IDesktopDeviceLoginController {
  /** 首次 intent 前 / 登录后调用：拿公钥并做 40066 对账；失败不缓存，下次可重试 */
  ensureKeyRegistered: () => Promise<DeviceKeyRegistrationResult>
  /** 处理一条主进程投递的 intent（也暴露给单测直接调用） */
  handleIntent: (event: IDesktopDeviceIntentEvent) => Promise<void>
  /** 登录完成后重放「渲染层尚未登录时收到」的 intent */
  flushPending: () => Promise<void>
  dispose: () => void
}

/**
 * 壳内确认端：收到 intent → 设备密钥注册对账 → detail / attach → 通知主进程重取摘要
 * → 主进程原生确认框（默认拒绝）→ 把签名材料原样提交 approve / deny。
 * **不自动 approve**：用户必须在原生确认框里显式点「允许」。
 */
export function createDesktopDeviceLoginController(
  deps: IDesktopDeviceLoginDeps,
): IDesktopDeviceLoginController {
  const log = deps.log ?? ((message: string) => console.info(message))
  const active = new Set<string>()
  // 冷启动 / 未登录时主进程只会投递一次：先排队，登录完成后由 flushPending 重放。
  const queued = new Map<string, IDesktopDeviceIntentEvent>()
  let disposed = false
  let registering: Promise<DeviceKeyRegistrationResult> | null = null

  async function registerKey(): Promise<DeviceKeyRegistrationResult> {
    const accessToken = deps.getAccessToken()
    if (accessToken === '') return { ok: false, reason: 'not-authenticated' }

    const info = await deps.bridge.getDeviceKeyInfo()
    if (!info.available || info.keyId === null || info.publicKey === null) {
      return { ok: false, reason: 'key-unavailable' }
    }

    const outcome = await syncDeviceKey(deps.api, {
      keyId: info.keyId,
      publicKey: info.publicKey,
      alg: info.alg ?? DESKTOP_DEVICE_KEY_ALG,
    })

    return { ok: true, outcome }
  }

  function ensureKeyRegistered(): Promise<DeviceKeyRegistrationResult> {
    // 启动时可能还没登录：`not-authenticated` 不能进缓存，否则登录后第一次 intent 会被永久跳过。
    if (deps.getAccessToken() === '') {
      return Promise.resolve({ ok: false, reason: 'not-authenticated' })
    }

    if (registering === null) {
      registering = registerKey()
        .then((result) => {
          // 只有成功的注册结果值得复用；密钥不可用 / 网络错误都允许下次重试。
          if (!result.ok) registering = null
          return result
        })
        .catch((error: unknown) => {
          // 失败不缓存：下次 intent / 登录后重试；只记分类码，不打响应体。
          registering = null
          throw error
        })
    }

    return registering
  }

  async function handleIntent(event: IDesktopDeviceIntentEvent): Promise<void> {
    if (disposed) return
    if (event.intentId === '' || event.challenge === '') return
    if (active.has(event.intentId)) return

    if (deps.getAccessToken() === '') {
      queued.set(event.intentId, event)
      log('[device-login] intent queued: renderer has no access token')
      return
    }

    active.add(event.intentId)
    try {
      const registration = await ensureKeyRegistered()
      if (!registration.ok) {
        log(`[device-login] intent skipped: ${registration.reason}`)
        return
      }
      if (registration.outcome !== 'already-registered') {
        log(`[device-login] device key ${registration.outcome}`)
      }

      // 先 detail（服务端展示事实按需）再 attach；attach 必须在弹框前完成。
      await deps.api.detail(event.intentId)
      await deps.api.attach(event.intentId, event.challenge)
      const notified = await deps.bridge.notifyDeviceIntentAttached(event.intentId)
      if (!notified) log('[device-login] main process has no pending intent after attach')

      const result = await deps.bridge.confirmDeviceIntent(event.intentId, 'approve')
      if (!result.ok) {
        log(`[device-login] native confirm failed: ${result.reason}`)
        return
      }

      // 签名材料全部来自主进程返回值；challenge 也以主进程签的那一份为准。
      const payload: DeviceIntentDecisionRequest = {
        intentId: result.intentId,
        challenge: result.challenge,
        decision: result.decision,
        keyId: result.keyId,
        signature: result.signature,
        issuedAt: result.issuedAt,
      }

      if (result.decision === 'approve') {
        await deps.api.approve(payload)
      } else {
        await deps.api.deny(payload)
      }

      log(`[device-login] intent ${result.decision} submitted`)
    } catch (error) {
      const code = getDeviceLoginErrorCode(error)
      log(
        code === undefined
          ? '[device-login] intent failed'
          : `[device-login] intent failed with code ${code}`,
      )
    } finally {
      active.delete(event.intentId)
    }
  }

  async function flushPending(): Promise<void> {
    if (disposed || deps.getAccessToken() === '') return

    const events = [...queued.values()]
    queued.clear()

    for (const event of events) {
      await handleIntent(event)
    }
  }

  const unsubscribe = deps.bridge.onDeviceIntent((event) => {
    void handleIntent(event)
  })

  return {
    ensureKeyRegistered,
    handleIntent,
    flushPending,
    dispose() {
      disposed = true
      queued.clear()
      unsubscribe()
    },
  }
}

export interface IInstallDesktopDeviceLoginOptions {
  bridge?: IDesktopDeviceBridge | null
  api?: IDeviceLoginApi
  getAccessToken?: () => string
  /** 启动时是否顺带做一次注册对账（默认 true） */
  registerOnStart?: boolean
}

let installedDesktopLogin: {
  bridge: IDesktopDeviceBridge
  controller: IDesktopDeviceLoginController
  dispose: () => void
} | null = null

/**
 * 壳内装一次确认端监听（bootstrap 调用）。浏览器里是 no-op。
 * 重复调用（HMR / 重入）复用同一实例，返回同一个 dispose。
 */
export function installDesktopDeviceLogin(
  options: IInstallDesktopDeviceLoginOptions = {},
): () => void {
  const bridge = options.bridge === undefined ? getDesktopDeviceBridge() : options.bridge
  if (bridge === null) return () => {}

  if (installedDesktopLogin !== null && installedDesktopLogin.bridge === bridge) {
    return installedDesktopLogin.dispose
  }

  installedDesktopLogin?.dispose()

  const controller = createDesktopDeviceLoginController({
    bridge,
    api: options.api ?? deviceLoginApi,
    getAccessToken: options.getAccessToken ?? (() => ''),
  })

  const dispose = () => {
    controller.dispose()
    if (installedDesktopLogin?.controller === controller) installedDesktopLogin = null
  }

  installedDesktopLogin = { bridge, controller, dispose }

  if (options.registerOnStart !== false) {
    void controller.ensureKeyRegistered().catch((error: unknown) => {
      const code = getDeviceLoginErrorCode(error)
      console.info(
        code === undefined
          ? '[device-login] device key registration deferred'
          : `[device-login] device key registration deferred (code ${code})`,
      )
    })
  }

  return dispose
}

/**
 * 登录成功后由 auth store 调用：重放壳内排队中的 intent。
 * 浏览器 / 未安装确认端时是 no-op（不会为了这个钩子去探测任何本地端口）。
 */
export function notifyDesktopDeviceLoginAuthReady(): void {
  const installed = installedDesktopLogin
  if (installed === null) return

  void installed.controller.flushPending()
}
