import type {
  ErrorPresentationContext,
  ErrorPresentationCopy,
  ErrorResolution,
  ErrorStage,
} from '@walnut/error-presentation'
import { resolveErrorPresentation } from '@walnut/error-presentation'

/**
 * mobile-app 端 `@walnut/error-presentation` adapter（只做机械翻译，不复制 90 码表）。
 * 把 page → router 页面、actions → 按钮 / 手动入口、tags → 终态/MFA/响应签分类、
 * copy → fallback 文案（mobile 无 i18n 目录）、severity/once/locked → 样式与一次性语义；
 * 不路由、不清态、不重试（由 flows / http.ts / session-end-notice 执行）。
 * native 解析从不为 `not-allowed` → 不消费 `notAllowedType`（90×2 不变量 + 本端测试守护）。
 */

export const MOBILE_ERROR_SURFACE = 'mobile'

export interface MobileErrorContext {
  /** wire meta（未信任输入；仅透传给 resolver 白名单读取，不打印 / 不拼文案）。 */
  meta?: Record<string, unknown>
  /** 触发阶段；缺省 response；`response-signature` = 40099 响应完整性校验失败。 */
  stage?: ErrorStage
  /** 请求层 ErrorKind；仅用于推导 response-signature 阶段。 */
  kind?: string
}

export interface MobileErrorShape {
  code: number
  meta?: Record<string, unknown>
  kind?: string
  sessionEnded?: boolean
}

function readPlainMeta(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

/** 读取最小错误形状（FetchHttpError / BusinessRequestError / 旧 mock）。 */
export function readMobileErrorShape(error: unknown): MobileErrorShape | null {
  if (typeof error !== 'object' || error === null) return null
  const candidate = error as {
    code?: unknown
    meta?: unknown
    kind?: unknown
    sessionEnded?: unknown
  }
  if (typeof candidate.code !== 'number' || !Number.isFinite(candidate.code)) return null
  const meta = readPlainMeta(candidate.meta)
  return {
    code: candidate.code,
    ...(meta === undefined ? {} : { meta }),
    ...(typeof candidate.kind === 'string' ? { kind: candidate.kind } : {}),
    ...(candidate.sessionEnded === true ? { sessionEnded: true } : {}),
  }
}

/** 码 + 可选 meta/kind → mobile 表现（纯函数；同输入同输出）。 */
export function resolveMobileErrorPresentation(
  code: number,
  context: MobileErrorContext = {},
): ErrorResolution {
  const stage: ErrorStage =
    context.stage ?? (context.kind === 'response-signature' ? 'response-signature' : 'response')
  const presentationContext: ErrorPresentationContext = {
    stage,
    ...(context.meta === undefined ? {} : { meta: context.meta }),
  }
  return resolveErrorPresentation({
    code,
    surface: MOBILE_ERROR_SURFACE,
    context: presentationContext,
  })
}

/** 已抛出的错误 → 表现；无数字业务码（传输 / 取消 / 本地异常）返回 null。 */
export function resolveMobileErrorFromUnknown(error: unknown): ErrorResolution | null {
  const shape = readMobileErrorShape(error)
  if (shape === null) return null
  return resolveMobileErrorPresentation(shape.code, {
    ...(shape.meta === undefined ? {} : { meta: shape.meta }),
    ...(shape.kind === undefined ? {} : { kind: shape.kind }),
  })
}

export interface MobileErrorCopyText {
  readonly title: string
  readonly message: string
}

/** copy → 实际文案：mobile 无 i18n 目录，直接用 fallback；缺 fallback 时用服务端 msg。 */
export function translateMobileErrorCopy(
  copy: ErrorPresentationCopy,
  options: { serverMessage?: string } = {},
): MobileErrorCopyText {
  return {
    title: copy.fallbackTitle ?? '',
    message: copy.fallbackMessage ?? options.serverMessage ?? '',
  }
}

/** 设备专用页槽位（仅这两个 page 会被全局路由）。 */
export type MobileDevicePageId = 'device-blocked' | 'device-locked'

/** `page` + `actions` → mobile 设备页；非 route 主呈现 / 其它 page 返回 null。 */
export function resolveMobileDevicePage(resolution: ErrorResolution): MobileDevicePageId | null {
  if (!resolution.actions.includes('route')) return null
  if (resolution.page === 'device-blocked') return 'device-blocked'
  if (resolution.page === 'device-locked') return 'device-locked'
  return null
}

/** 40114 / 40115：native 解析为 inline + MFA tag；非登录页由 adapter 统一送回登录页 MFA 步骤。 */
export function isMobileMfaLanding(resolution: ErrorResolution): boolean {
  return resolution.tags.includes('mfa-required') || resolution.tags.includes('mfa-verify-failed')
}

/** 40099 响应完整性校验失败：resolver 用 `stage: 'response-signature'` 变体给专属 tag/copy。 */
export function isMobileResponseSignatureFailure(resolution: ErrorResolution): boolean {
  return resolution.tags.includes('response-signature')
}

/** 会话终态（落登录页 + 原因）判定：resolver 的 actions/tags，不写码表 if/else。 */
export function isMobileSessionTerminal(resolution: ErrorResolution): boolean {
  if (!resolution.actions.includes('terminal')) return false
  return resolution.tags.includes('session-ended') || resolution.tags.includes('duplicate-auth')
}
