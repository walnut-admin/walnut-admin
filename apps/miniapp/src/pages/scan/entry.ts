import type { IWalnutAdminRealm } from '@walnut/contract'
import type { AuthCapabilities } from '@/api/auth-capabilities'
import { Realm } from '@walnut/contract'

/**
 * 扫码确认入口显隐判据（admin / app 双域）：统一能力 `channels.qr.enabled` 为真时
 * 两域都显示（app 用户扫 app 票）；本地 feature flag 可联调强制开启；未提供 capabilities
 * 时 admin 保持旧可见性、app 默认隐藏（fail-closed）。服务端仍按票目标域严格校验。
 */
export const MINIAPP_QR_CONFIRM_ENABLED = false

/** 扫码确认页路由（PageShell 图标与页面自身共用，避免字符串漂移）。 */
export const SCAN_ROUTE = '/pages/scan/index'

export interface QrEntryGateInput {
  realm?: IWalnutAdminRealm | null
  featureEnabled?: boolean
  capabilityAllowed?: boolean
  /** `GET /auth/capabilities` 结果；null/undefined = 未加载或探测失败 */
  capabilities?: AuthCapabilities | null
}

export function shouldShowQrEntry(input: QrEntryGateInput): boolean {
  if (input.featureEnabled === true) return true

  const isKnownRealm = input.realm === Realm.ADMIN || input.realm === Realm.APP
  if (!isKnownRealm) return false

  if (input.capabilities !== undefined && input.capabilities !== null) {
    return input.capabilities.channels.qr.enabled === true
  }

  if (input.capabilityAllowed !== undefined) {
    return input.capabilityAllowed === true
  }

  // capabilities 未接入 / 探测失败：admin 会话保持既有可见性，app 会话 fail-closed。
  return input.realm === Realm.ADMIN
}
