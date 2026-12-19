import type { ApiPath, components } from '@walnut/api-types'
import { AuthRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'

/**
 * 统一认证能力探测（`GET /auth/capabilities`，公开只读）的 admin 消费面。
 *
 * wire 形状直接取生成物 `AuthCapabilitiesDTO`（不手写镜像）；只含布尔 / 枚举，
 * 不含账号、密钥、模板或供应商账号。登录页据此决定 tab / OAuth 按钮显隐。
 */
export type AuthCapabilities = components['schemas']['AuthCapabilitiesDTO']
export type AuthCapabilitiesCarrier = components['schemas']['AuthCapabilitiesCarrierDTO']
export type AuthCapabilitiesChannels = components['schemas']['AuthCapabilitiesChannelsDTO']

export function getAuthCapabilitiesAPI() {
  return getAppAxios().get<AuthCapabilities>({
    url: AuthRoutes.CAPABILITIES satisfies ApiPath,
  })
}
