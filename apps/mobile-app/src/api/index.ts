import { MOBILE_APP_TARGET_CONFIG } from '@/http/clientType'
import { http, sessionStore } from '@/http/http'
import { createDeviceApi } from './device'
import { createMfaApi } from './mfa'
import { createOtpApi } from './otp'
import { createQrApi } from './qr'
import { createSessionApi } from './session'

/**
 * app 单例装配：目标形态（构建期固定）→ 期望的 clientType / realm 一路传到
 * 会话校验与 API 工厂。页面只消费这里导出的实例，不自己 new 客户端。
 */
export { http, sessionStore }

export const targetConfig = MOBILE_APP_TARGET_CONFIG

export const deviceApi = createDeviceApi({
  client: http,
  store: sessionStore,
})

export const otpApi = createOtpApi({
  client: http,
  store: sessionStore,
  identity: targetConfig,
  device: deviceApi,
})

/** MFA 只有 admin-mobile 有通道；app 形态为 null（登录页据此隐藏入口）。 */
export const mfaApi = targetConfig.allowsMfa
  ? createMfaApi({ client: http, store: sessionStore, identity: targetConfig })
  : null

export const sessionApi = createSessionApi({
  client: http,
  store: sessionStore,
  identity: targetConfig,
})

/** QR 扫码确认只有 admin-mobile 形态有通道（M2）；app 形态为 null，路由也不注册。 */
export const qrApi = targetConfig.allowsQrConfirm ? createQrApi({ client: http }) : null
