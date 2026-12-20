import type { RequestDraft, RequestEnvPort, SignerInput, SignerPort } from '@walnut/request/types'
import type { MiniAppRequestFlags } from './policy'
import {
  ClientType,
  WalnutAdminConstAppResponseCode as Code,
  Locale,
  RequestHeaders,
  WalnutAdminConstAuthHeaderKeys,
} from '@walnut/contract'
import { isSessionKeyError } from '@walnut/session-key-sdk'
import { getCurrentSessionSid, getDeviceId, getRefreshToken } from '@/api/auth-token'
import { buildMiniAppSignHeaders } from '@/api/browser-sign'
import { capTokenClient } from '@/api/cap'
import {
  awaitMiniAppSessionKeyLoginEnsure,
  getMiniAppSessionKeyActiveKid,
  resolveMiniAppSignVersion,
  signMiniAppV3Request,
  terminateMiniAppSessionKeyForRelogin,
} from '@/api/session-key'
import { MiniAppHttpError } from '@/http/http-client'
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
 * 请求签名端口（Sign v3 优先，v2 回退）：已登录 + active key → v3 四头（canonical 与 v2 同 wire，
 * UA 固定 MINIAPP_SIGN_UA）；未登录 / sign-free → 空头；无 key / 40129 回退 → v2 现状。
 * 有本地 key 时不因 v3 失败静默回落；记录损坏 / key 被撤销 → 清 key + 清会话 + 40127（重登）。
 */
export function createMiniAppSigner(): SignerPort {
  return {
    sign: async (input): Promise<Record<string, string>> => {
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

      const sid = getCurrentSessionSid()
      if (sid !== null && resolveMiniAppSignVersion(sid) !== 2) {
        const v3 = await signV3IfKeyAvailable(sid, input, serializedParams)
        if (v3 !== null) return v3
      }

      return {
        ...(await buildMiniAppSignHeaders({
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
        })),
      }
    },
  }
}

function sessionKeyLostError(): MiniAppHttpError {
  return new MiniAppHttpError(
    Code.UNAUTHORIZED_SESSION_KEY_REVOKED,
    '当前会话签名密钥不可用，请重新登录。',
    { kind: 'session-key', sessionEnded: true },
  )
}

/** 有 active 会话 P-256 key → 产 v3 头；无 key → null（调用方走 v2 现状）。 */
async function signV3IfKeyAvailable(
  sid: string,
  input: SignerInput,
  serializedParams: string,
): Promise<Record<string, string> | null> {
  let activeKid: string | null
  try {
    activeKid = await getMiniAppSessionKeyActiveKid(sid)
    if (activeKid === null) {
      // 登录完成 / MFA 的 ensure 可能仍在途（`session:login` 事件会先触发一次权限刷新）：
      // 等它落定再决定 v3 / v2，避免首个业务请求抢跑成 v2；无在途 ensure 时立即返回。
      await awaitMiniAppSessionKeyLoginEnsure()
      activeKid = await getMiniAppSessionKeyActiveKid(sid)
    }
  } catch (error) {
    if (
      isSessionKeyError(error) &&
      (error.code === 'key-lost' || error.code === 'session-revoked')
    ) {
      await terminateMiniAppSessionKeyForRelogin(sid, error.reason ?? error.code)
      throw sessionKeyLostError()
    }
    throw error
  }
  if (activeKid === null) return null

  try {
    const headers = await signMiniAppV3Request(sid, {
      method: input.method,
      // 与 v2 signer 完全同口径：path 可自带 `?query`（protocol 按 `&` 合并显式 query），
      // body hash 取请求层归一的 `wireBody`（实际发送文本）。
      path: input.url,
      ...(serializedParams === '' ? {} : { query: serializedParams }),
      ...(input.wireBody === undefined
        ? input.body === undefined
          ? {}
          : { body: input.body }
        : { wireBody: input.wireBody }),
      headers: input.headers,
      // 与请求层本次计算的时间一致（重放 / 40126 重签会重新进入 prepare → 新 timestamp + nonce）。
      now: input.now,
    })
    return { ...headers }
  } catch (error) {
    if (isSessionKeyError(error)) {
      if (error.code === 'key-lost' || error.code === 'session-revoked') {
        await terminateMiniAppSessionKeyForRelogin(sid, error.reason ?? error.code)
        throw sessionKeyLostError()
      }
      // 竞态：刚查到 activeKid 后记录消失（被清 / 换会话）→ 本次走 v2；required 下服务端会 40125。
      if (error.code === 'no-key') return null
    }
    throw error
  }
}
