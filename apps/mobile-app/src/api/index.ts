import type { ExpectedSessionIdentity } from '@/session/session'
import { MOBILE_APP_CLIENT_TYPE } from '@/http/clientType'
import { http, sessionStore } from '@/http/http'
import { loadMobileAuthCapabilities } from './capabilities'
import { createDeviceApi } from './device'
import { createMfaApi } from './mfa'
import { createOpaqueApi } from './opaque'
import { createOtpApi } from './otp'
import { createProfileApi } from './profile'
import { createQrApi } from './qr'
import { createSessionApi } from './session'
import { createSharedApi } from './shared'

/**
 * app 单例装配：单载体 clientType=mobile-app；登录 / 刷新 / 恢复只校验载体。
 * 扫码 / MFA 等能力由登录态 + 服务端能力/策略决定，不按构建目标或账号类别置空。
 * 页面只消费这里导出的实例，不自己 new 客户端。
 */
export { http, sessionStore }

export const mobileAppIdentity: ExpectedSessionIdentity = Object.freeze({
  clientType: MOBILE_APP_CLIENT_TYPE,
})

export const deviceApi = createDeviceApi({
  client: http,
  store: sessionStore,
})

export const otpApi = createOtpApi({
  client: http,
  store: sessionStore,
  identity: mobileAppIdentity,
  device: deviceApi,
})

export const opaqueApi = createOpaqueApi({
  client: http,
  store: sessionStore,
  identity: mobileAppIdentity,
  device: deviceApi,
})

/** 统一认证能力探测：登录页按 channels.opaque.enabled 决定是否展示密码登录入口。 */
export const authCapabilitiesApi = {
  load: () => loadMobileAuthCapabilities(http),
}

export const mfaApi = createMfaApi({
  client: http,
  store: sessionStore,
  identity: mobileAppIdentity,
})

export const sessionApi = createSessionApi({
  client: http,
  store: sessionStore,
  identity: mobileAppIdentity,
})

/** 自助资料：个人资料页读取与更新。 */
export const profileApi = createProfileApi({ client: http })

/** 共享能力（区划 / vendor keys / Ali STS）：移动端真实消费 + 响应字段解密。 */
export const sharedApi = createSharedApi({ client: http })

/** 扫码确认 API：入口按已认证与统一服务端能力显示，调用受服务端策略校验。 */
export const qrApi = createQrApi({ client: http })
