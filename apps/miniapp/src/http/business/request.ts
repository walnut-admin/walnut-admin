import type { RequestDraft, RequestEnvPort, SignerPort } from '@walnut/request/types'
import type { MiniAppRequestFlags } from './policy'
import {
  ClientType,
  Locale,
  RequestHeaders,
  WalnutAdminConstAuthHeaderKeys,
} from '@walnut/contract'
import { getDeviceId, getRefreshToken } from '@/api/auth-token'
import { buildMiniAppSignHeaders } from '@/api/browser-sign'
import { capTokenClient } from '@/api/cap'
import { serializeMiniAppQuery } from '@/http/params'
import { LOCALE_STORAGE_KEY } from '@/i18n/locale-key'
import { wxStorage } from '@/utils/storage'
import { CAP_BYPASS_URLS, REFRESH_TOKEN_URLS, SIGN_FREE_URLS } from './routes'

/** 当前语言偏好（storage 唯一真源；单测 / 非小程序环境回落 zh_CN）。 */
export function getStoredLocale(): string {
  return wxStorage.getItem(LOCALE_STORAGE_KEY) ?? ''
}

/**
 * miniapp 请求环境端口：逐项对齐旧 request interceptor 的头语义。非 raw：client-type + 语言 +
 * deviceId + X-Cap-Token（CAP 端点自身不带）+ X-Refresh-Token（仅 REFRESH_TOKEN_URLS）；raw（CAP
 * challenge/redeem）：client-type + 语言 + deviceId + X-Fingerprint，**不**带 AT / CAP token / RT。
 * Authorization 由 runtime 统一写（auth='none' 时跳过）；签名头由 SignerPort 写。
 */
export function createMiniAppEnvPort(): RequestEnvPort {
  return {
    profile: 'miniapp',
    clientType: ClientType.MINIAPP,
    authTransport: 'bearer',
    language: () => (getStoredLocale() === Locale.en_US ? Locale.en_US : Locale.zh_CN),
    fingerprint: () => getDeviceId(),
    requestHeaders: (draft: RequestDraft) => {
      const headers: Record<string, string> = {}

      // 端声明是每笔请求的常量（服务端据此推导 realm / 端策略 / 审计）。
      headers[WalnutAdminConstAuthHeaderKeys.CLIENT_TYPE] = ClientType.MINIAPP

      // 服务端 LanguageMiddleware 读 `accept-language` 决定欢迎消息 / OTP 邮件的语言。
      // 不读 i18n 模块（会形成 axios-client → i18n → api/locale → axios-client 循环），
      // 只从同一 storage 键取用户偏好；非法值回落 zh_CN。
      headers['Accept-Language'] = getStoredLocale() === Locale.en_US ? Locale.en_US : Locale.zh_CN

      // 旧 request 层的 raw 短路只认 `__capRequest`（不是 `__rawResponse`）：CAP challenge/redeem 才带指纹。
      const raw = (draft.source as MiniAppRequestFlags | undefined)?.__capRequest === true
      const deviceId = getDeviceId()
      if (deviceId) {
        headers[WalnutAdminConstAuthHeaderKeys.DEVICE_ID] = deviceId
        // CAP raw 通道（challenge/redeem）显式带指纹（与设备同源）。
        if (raw) headers[RequestHeaders.FINGERPRINT] = deviceId
      }
      if (raw) return headers

      // 标准 CAP（cap-wx）：内存 token 以 X-Cap-Token 头回传（无 cookie jar）；CAP 端点自身不带。
      if (!CAP_BYPASS_URLS.has(draft.url)) {
        const capToken = capTokenClient.getToken()
        if (capToken) headers[WalnutAdminConstAuthHeaderKeys.CAP_TOKEN] = capToken
      }

      // RT 只发给「用它换新 AT / 撤会话 / 第二因子验证轮换 RT」的端点。
      if (REFRESH_TOKEN_URLS.has(draft.url)) {
        const refreshToken = getRefreshToken()
        if (refreshToken) {
          headers[WalnutAdminConstAuthHeaderKeys.REFRESH_TOKEN] = refreshToken
        }
      }

      return headers
    },
  }
}

/**
 * Sign v2 签名端口：material = `{ aesKey, hkdfInfo, sessionKey }`，交 `@/api/browser-sign`
 * 产 v2 四头（raw UA 固定 `MINIAPP_SIGN_UA`）。body hash 基于请求层归一的 `input.wireBody`；
 * `input.headers` 里的 content-type / X-Sign-Ticket 进 canonical。sign-free 端点由策略挡住；
 * 未登录（material 为 null）返回空头，不降级。
 */
export function createMiniAppSigner(): SignerPort {
  return {
    sign: async (input) => {
      if (!input.material || SIGN_FREE_URLS.has(input.url)) return {}
      const credentials = input.material as Partial<{
        aesKey: string
        hkdfInfo: string
        sessionKey: string
      }>
      if (
        typeof credentials.aesKey !== 'string' ||
        credentials.aesKey === '' ||
        typeof credentials.sessionKey !== 'string' ||
        credentials.sessionKey === ''
      ) {
        return {}
      }
      // `params` 与 axios 真实 wire 必须同一份序列化（http/params.ts 同时挂在
      // miniappAxiosConfig.paramsSerializer 上）；url 自带 query 由 SDK 负责合并。
      const serializedParams = serializeMiniAppQuery(input.params)
      return buildMiniAppSignHeaders({
        method: input.method,
        url: input.url,
        ...(serializedParams === '' ? {} : { query: serializedParams }),
        ...(input.wireBody === undefined
          ? input.body === undefined
            ? {}
            : { data: input.body }
          : { wireBody: input.wireBody }),
        headers: input.headers,
        aesKey: credentials.aesKey,
        sessionKey: credentials.sessionKey,
        ...(typeof credentials.hkdfInfo === 'string' && credentials.hkdfInfo !== ''
          ? { hkdfInfo: credentials.hkdfInfo }
          : {}),
      })
    },
  }
}
