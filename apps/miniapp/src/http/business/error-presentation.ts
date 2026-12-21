import type {
  ErrorPresentationContext,
  ErrorPresentationCopy,
  ErrorResolution,
  ErrorStage,
} from '@walnut/error-presentation'
import { resolveErrorPresentation } from '@walnut/error-presentation'

/**
 * miniapp 端 `@walnut/error-presentation` adapter（只做机械翻译，不复制 90 码表）。
 * 把 page → 小程序页面路由、actions → 按钮 / 手动入口、tags → 终态/MFA/响应签分类、
 * copy → `t(key, fallback)`、severity/once/locked → 样式与一次性语义；不路由、不清态、不重试
 * （由 device-block / session-end-notice / mfa-landing / layer 执行）。
 * native 解析从不为 `not-allowed` → 不消费 `notAllowedType`（90×2 不变量 + 本端测试守护）。
 */

export const MINIAPP_ERROR_SURFACE = 'miniapp'

export interface MiniAppErrorContext {
  /** wire meta（未信任输入；只透传给 resolver 白名单读取，不打印 / 不拼文案）。 */
  meta?: Record<string, unknown>
  /** 触发阶段；缺省 response；`response-signature` = 40099 响应完整性校验失败。 */
  stage?: ErrorStage
  /** 请求层 ErrorKind；仅用来推导 response-signature 阶段。 */
  kind?: string
}

/** 读取最小错误形状（MiniAppHttpError / BusinessRequestError / 旧 mock）。 */
export function readMiniAppErrorShape(error: unknown): {
  code: number
  meta?: Record<string, unknown>
  kind?: string
} | null {
  if (typeof error !== 'object' || error === null) return null
  const candidate = error as { code?: unknown; meta?: unknown; kind?: unknown }
  if (typeof candidate.code !== 'number' || !Number.isFinite(candidate.code)) return null
  const meta = readPlainMeta(candidate.meta)
  return {
    code: candidate.code,
    ...(meta === undefined ? {} : { meta }),
    ...(typeof candidate.kind === 'string' ? { kind: candidate.kind } : {}),
  }
}

function readPlainMeta(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

/** 码 + 可选 meta/kind → miniapp 表现（纯函数；同输入同输出）。 */
export function resolveMiniAppErrorPresentation(
  code: number,
  context: MiniAppErrorContext = {},
): ErrorResolution {
  const stage: ErrorStage =
    context.stage ?? (context.kind === 'response-signature' ? 'response-signature' : 'response')
  const presentationContext: ErrorPresentationContext = {
    stage,
    ...(context.meta === undefined ? {} : { meta: context.meta }),
  }
  return resolveErrorPresentation({
    code,
    surface: MINIAPP_ERROR_SURFACE,
    context: presentationContext,
  })
}

/** 已抛出的错误 → 表现；非业务码（无数字 code）返回 null（传输 / 取消 / 本地异常不走表）。 */
export function resolveMiniAppErrorFromUnknown(error: unknown): ErrorResolution | null {
  const shape = readMiniAppErrorShape(error)
  if (shape === null) return null
  return resolveMiniAppErrorPresentation(shape.code, {
    ...(shape.meta === undefined ? {} : { meta: shape.meta }),
    ...(shape.kind === undefined ? {} : { kind: shape.kind }),
  })
}

/** 端 i18n 查表函数（`@/i18n` 的 `t`；单测可注入透传）。 */
export type MiniAppTranslate = (key: string, fallback: string) => string

export interface MiniAppErrorCopyText {
  readonly title: string
  readonly message: string
}

/**
 * copy key → 实际文案：有 key 走 `t(key, fallback)`；缺 key 用 fallback；都缺再用服务端 `msg`。
 * 文案实现留在端 i18n，共享包只存 key + 中文兜底。
 */
export function translateMiniAppErrorCopy(
  copy: ErrorPresentationCopy,
  t: MiniAppTranslate,
  options: { serverMessage?: string } = {},
): MiniAppErrorCopyText {
  const fallbackMessage = copy.fallbackMessage ?? options.serverMessage ?? ''
  const fallbackTitle = copy.fallbackTitle ?? ''
  return {
    title: copy.titleKey === undefined ? fallbackTitle : t(copy.titleKey, fallbackTitle),
    message:
      copy.messageKey === undefined
        ? fallbackMessage
        : t(
            copy.messageKey,
            fallbackMessage === '' ? (options.serverMessage ?? '') : fallbackMessage,
          ),
  }
}

/** 设备专用页槽位（仅这两个 page 会被全局路由；其它 page 由页面/流程自行承接）。 */
export type MiniAppDevicePageId = 'device-blocked' | 'device-locked'

/**
 * `page` + `actions` → 小程序设备页。`not-allowed` / `login` / `account-locked` 等不是本函数职责。
 * 只有 `actions` 含 `route`（主呈现动作是跳页）才成页；`locked` 由共享包保证语义不被端改写。
 */
export function resolveMiniAppDevicePage(resolution: ErrorResolution): MiniAppDevicePageId | null {
  if (!resolution.actions.includes('route')) return null
  if (resolution.page === 'device-blocked') return 'device-blocked'
  if (resolution.page === 'device-locked') return 'device-locked'
  return null
}

/** 设备页 → 小程序路由（与 `app-page-registry` 的 hidden 页一一对应）。 */
export const MINIAPP_DEVICE_PAGE_ROUTES: Readonly<Record<MiniAppDevicePageId, string>> = {
  'device-blocked': '/pages/device-blocked/index',
  'device-locked': '/pages/device-locked/index',
}

/** 40114 / 40115：native 解析为 inline + MFA tag；非登录页由 adapter 统一送回 MFA 落点。 */
export function isMiniAppMfaLanding(resolution: ErrorResolution): boolean {
  return resolution.tags.includes('mfa-required') || resolution.tags.includes('mfa-verify-failed')
}

/** 40099 响应完整性校验失败：resolver 用 `stage: 'response-signature'` 变体给专属 tag/copy。 */
export function isMiniAppResponseSignatureFailure(resolution: ErrorResolution): boolean {
  return resolution.tags.includes('response-signature')
}

/** 会话终态（落登录页 + 原因）：`SESSION_END_CODES` 的 resolver 结果带 session-ended / duplicate-auth。 */
export function isMiniAppSessionTerminal(resolution: ErrorResolution): boolean {
  if (!resolution.actions.includes('terminal')) return false
  return resolution.tags.includes('session-ended') || resolution.tags.includes('duplicate-auth')
}

/** 给测试 / 排障：读取错误码在 miniapp 的完整表现（含 provenance）。 */
export function inspectMiniAppErrorPresentation(
  error: unknown,
): { resolution: ErrorResolution; copy: ErrorPresentationCopy } | null {
  const resolution = resolveMiniAppErrorFromUnknown(error)
  if (resolution === null) return null
  return { resolution, copy: resolution.copy }
}
