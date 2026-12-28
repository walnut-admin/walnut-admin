import type { AuthCapabilities } from '@/api/auth-capabilities'

/**
 * 扫码确认入口显隐判据：已认证 + 服务端声明载体具备 `qrConfirmUi` 能力时显示；
 * 本地 feature flag 可联调强制开启；未提供 capabilities / 探测失败统一隐藏（fail-closed）。
 * 服务端仍按票与当前账号校验最终确认资格。
 */
export const MINIAPP_QR_CONFIRM_ENABLED = false

/** 扫码确认页路由（PageShell 图标与页面自身共用，避免字符串漂移）。 */
export const SCAN_ROUTE = '/pages/scan/index'

export interface QrEntryGateInput {
  authenticated: boolean
  featureEnabled?: boolean
  /** `GET /auth/capabilities` 结果；null/undefined = 未加载或探测失败 */
  capabilities?: AuthCapabilities | null
}

export function shouldShowQrEntry(input: QrEntryGateInput): boolean {
  if (!input.authenticated) return false
  if (input.featureEnabled === true) return true

  return input.capabilities?.carrier.qrConfirmUi === true
}
