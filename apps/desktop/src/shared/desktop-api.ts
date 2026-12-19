import type { IWalnutAdminDesktopLoopbackStatus } from '@walnut/contract/desktop'

/**
 * 壳内 loopback 状态（`desktop.getLoopbackStatus()` 的返回形状）。
 *
 * 形状定义收在 `@walnut/contract/desktop`，admin / 兜底页只按结构类型消费；只包含
 * 端口 / 模式 / 降级原因等本机运行事实，不含上游地址、路径、密钥或任何 token。
 */
export type DesktopLoopbackStatus = IWalnutAdminDesktopLoopbackStatus

/**
 * preload 暴露给站点的只读环境信息（`desktop.getEnvironment()` 的返回形状）。
 *
 * 与 `desktop.getVersion()` 同属「壳↔站点版本协商」的契约面：站点据此判断壳能力 / 平台，
 * 新增字段只增不改（老站点不认识新字段没关系，删字段才会破坏兼容窗口）。
 */
export interface DesktopEnvironment {
  /** 壳版本（package.json 的 version，随 fixed 组锁步） */
  appVersion: string
  /** Electron 运行时版本 */
  electron: string
  /** Chromium 版本 */
  chrome: string
  /** Electron 内置 Node 版本 */
  node: string
  /** `process.platform`（win32 / darwin / linux…） */
  platform: string
  /** `process.arch`（x64 / arm64…） */
  arch: string
}

/** 深链白名单里的三条路径（与主进程解析器的 route 一一对应）。 */
export type DesktopDeepLinkRoute = 'auth/device' | 'auth/qr' | 'qr/confirm'

/**
 * `walnut-admin://auth/device?intent=...&challenge=...` 投递给 renderer 的形状。
 *
 * intent / challenge 是公开值（没有 verifier 换不到会话），可以进 renderer；
 * `ref` 是主进程日志同款的 sha256 摘要（前 8 字节），只用于关联排查。
 */
export interface DesktopAuthDeviceDeepLink {
  route: 'auth/device'
  intent: string
  challenge: string
  ref: string
}

/**
 * ticket 类深链（`auth/qr` / `qr/confirm`）投递给 renderer 的形状。
 *
 * **ticket 只经 IPC 交给壳内 renderer 的 QR 处理逻辑**：主进程只投递给主窗、不落盘、
 * 不打日志（日志只打 `path + ref`）；renderer 必须只在内存里保存 ticket，使用 / 出错后清除，
 * 不得写进 URL / localStorage / 日志 / 埋点。raw URL 与 query 永远不过 IPC。
 */
export interface DesktopTicketDeepLink {
  route: 'auth/qr' | 'qr/confirm'
  ticket: string
  ref: string
}

/** 主进程 → renderer 的深链事件（`desktop.onDeepLink()` 的回调参数）。 */
export type DesktopDeepLink = DesktopAuthDeviceDeepLink | DesktopTicketDeepLink

/** 唤醒来源：深链（H1）或 loopback 本地发现面（H2）。 */
export type DesktopDeviceIntentSource = 'deeplink' | 'loopback'

/**
 * 主进程 → renderer 的「待确认登录 intent」事件（`desktop.onDeviceIntent()`）。
 *
 * 只含公开值：`intentId + challenge`（没有 verifier / token）与日志摘要 `ref`。
 * renderer 收到后用自己的 AT 调 detail / attach；确认框的展示字段**不从这里来**。
 */
export interface DesktopDeviceIntentEvent {
  intentId: string
  challenge: string
  ref: string
  source: DesktopDeviceIntentSource
}

/**
 * 设备密钥注册对账状态。
 *
 * 主进程启动时只负责加载 / 生成本地密钥；注册需要 admin-desktop AT，
 * 由壳内已登录的 renderer 用 `getDeviceKeyInfo()` 拿公钥后调用（ADR 0042 拒绝把
 * AT 跨 IPC 交给主进程）。`registered` 等状态仅在测试 / e2e 注入凭据的通道出现。
 */
export type DesktopDeviceKeyRegistration =
  | 'unavailable'
  | 'pending'
  | 'registered'
  | 'already-registered'
  | 'rotated'
  | 'revoked-and-registered'
  | 'failed'

/** 设备密钥公开信息（公钥 / keyId 可公开；绝不含私钥或文件路径）。 */
export interface DesktopDeviceKeyInfo {
  /** 本机是否成功加载到可用的设备私钥 */
  available: boolean
  keyId: string | null
  /** base64url 原始 32 字节 Ed25519 公钥；renderer 用它调注册端点 */
  publicKey: string | null
  alg: string | null
  registration: DesktopDeviceKeyRegistration
}

/**
 * `desktop.confirmDeviceIntent(intentId, decision)` 的成功结果：
 * 主进程已弹原生确认框并完成 Ed25519 签名。renderer 拿到后原样提交给
 * `POST /auth/device/intent/approve|deny`；响应里**没有任何 token**。
 */
export interface DesktopDeviceDecision {
  ok: true
  intentId: string
  challenge: string
  decision: 'approve' | 'deny'
  issuedAt: number
  keyId: string
  signature: string
}

export interface DesktopDeviceDecisionFailure {
  ok: false
  reason: string
}

export type DesktopDeviceDecisionResult = DesktopDeviceDecision | DesktopDeviceDecisionFailure
