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

/**
 * app 单例装配：单载体 clientType=mobile-app；登录 / 刷新 / 恢复只校验载体，
 * realm 由服务端按账号签发。扫码 / MFA 等管理员 API 不再按构建目标置空，
 * 统一由会话 realm（`getSessionRealm` / fetch-client 的端点约束）决定可用性。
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

/** 自助资料（app / admin 双域）：个人资料页读取与更新。 */
export const profileApi = createProfileApi({ client: http })

/** 扫码确认 API：入口按会话 realm 显示，调用本身仍受 fetch-client 的 realm 约束。 */
export const qrApi = createQrApi({ client: http })
