import type { IWalnutAdminRealm } from '@walnut/contract'
import { Realm } from '@walnut/contract'

/**
 * 扫码确认入口的显隐判据（K7c 前默认不向普通 app 用户暴露）。
 *
 * 三条允许路径（任一为真）：
 *   · 当前会话 `realm=admin` —— K7c 放开 miniapp 承载 admin 账号后自动生效；
 *   · 本地 feature flag —— K7c 前联调 / 演示用，默认关闭；
 *   · 服务端能力探测显式允许 —— 未来 capabilities 字段接入后的入口。
 *
 * app realm 的普通用户不显示图标，避免点击后才被 40122 拒绝。
 */
export const MINIAPP_QR_CONFIRM_ENABLED = false

/** 扫码确认页路由（PageShell 图标与页面自身共用，避免字符串漂移）。 */
export const SCAN_ROUTE = '/pages/scan/index'

export interface QrEntryGateInput {
  realm?: IWalnutAdminRealm | null
  featureEnabled?: boolean
  capabilityAllowed?: boolean
}

export function shouldShowQrEntry(input: QrEntryGateInput): boolean {
  return (
    input.featureEnabled === true || input.capabilityAllowed === true || input.realm === Realm.ADMIN
  )
}
