import type { IWalnutAdminAuthCapabilities } from '@walnut/contract'
import { AuthRoutes, ClientType, isWalnutAdminClientType } from '@walnut/contract'
import { httpClient } from '@/http/axios-client'
import { getRuntimeStateSlot } from '@/runtime-state'

/**
 * 统一认证能力探测（`GET /auth/capabilities`，公开只读）的小程序消费面。
 *
 * 目前显式消费 `channels.qr.enabled`（扫码确认入口显隐）；探测失败返回 null 由调用方
 * 决定保守/兼容策略，不把网络故障伪装成「能力全部关闭」。
 */
export type AuthCapabilities = IWalnutAdminAuthCapabilities

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function readChannel(value: unknown) {
  if (!isRecord(value)) return { enabled: false, sendEnabled: false, configured: false }
  return {
    enabled: value.enabled === true,
    sendEnabled: value.sendEnabled === true,
    configured: value.configured === true,
  }
}

function readRealm(value: unknown): 'admin' | 'app' | null {
  return value === 'admin' || value === 'app' ? value : null
}

/** 把 wire 不可信 JSON 收窄为统一能力形状；缺 channels 等核心形状返回 null。 */
export function normalizeAuthCapabilities(value: unknown): AuthCapabilities | null {
  if (!isRecord(value) || !isRecord(value.channels)) return null

  const channels = value.channels
  const otp = isRecord(channels.otp) ? channels.otp : {}
  const oauth = isRecord(channels.oauth) ? channels.oauth : {}
  const providers = isRecord(oauth.providers) ? oauth.providers : {}
  const carrier = isRecord(value.carrier) ? value.carrier : {}
  const registration = isRecord(value.registration) ? value.registration : {}
  const allowedRealms = Array.isArray(registration.allowedRealms)
    ? registration.allowedRealms
        .map(readRealm)
        .filter((realm): realm is 'admin' | 'app' => realm !== null)
    : []
  const targetRealm = readRealm(registration.targetRealm)

  return {
    carrier: {
      clientType: isWalnutAdminClientType(carrier.clientType)
        ? carrier.clientType
        : ClientType.MINIAPP,
      refreshToken: carrier.refreshToken === 'body' ? 'body' : 'cookie',
      capSolver:
        carrier.capSolver === 'cap-js' || carrier.capSolver === 'cap-wx' ? carrier.capSolver : null,
      sign: carrier.sign === 'session' ? 'session' : 'browser',
      mfaFactorUi: carrier.mfaFactorUi === true,
      qrConfirmUi: carrier.qrConfirmUi === true,
      opaqueClient: carrier.opaqueClient === true,
    },
    channels: {
      otp: {
        sms: readChannel(otp.sms),
        email: readChannel(otp.email),
      },
      opaque: { enabled: isRecord(channels.opaque) && channels.opaque.enabled === true },
      qr: { enabled: isRecord(channels.qr) && channels.qr.enabled === true },
      oauth: {
        enabled: oauth.enabled === true,
        providers: {
          google: providers.google === true,
          github: providers.github === true,
          gitee: providers.gitee === true,
        },
      },
      wechat: {
        enabled: isRecord(channels.wechat) && channels.wechat.enabled === true,
        legacy: true,
      },
    },
    registration: {
      allowed: registration.allowed === true,
      targetRealm,
      allowedRealms,
    },
  }
}

/** 登录 / 设置入口是否允许密码（OPAQUE）：载体具备客户端运行期 + 通道开关开启。 */
export function isOpaqueLoginEnabled(capabilities: AuthCapabilities | null | undefined): boolean {
  return (
    capabilities?.carrier.opaqueClient === true && capabilities.channels.opaque.enabled === true
  )
}

/** 载体 CAP 求解能力（miniapp 应为 cap-wx；null = 未就绪/未知）。 */
export function hasWxCapSolver(capabilities: AuthCapabilities | null | undefined): boolean {
  return capabilities?.carrier.capSolver === 'cap-wx'
}

export function getAuthCapabilitiesAPI() {
  return httpClient.get<AuthCapabilities>({ url: AuthRoutes.CAPABILITIES })
}

export async function loadAuthCapabilities(): Promise<AuthCapabilities | null> {
  try {
    return normalizeAuthCapabilities(await getAuthCapabilitiesAPI())
  } catch {
    return null
  }
}

interface AuthCapabilitiesCache {
  value: AuthCapabilities | null | undefined
  pending: Promise<AuthCapabilities | null> | null
}

function isAuthCapabilitiesCache(value: unknown): value is AuthCapabilitiesCache {
  return value !== null && typeof value === 'object' && 'value' in value && 'pending' in value
}

/**
 * 跨页面缓存一次能力探测（AppService 全局 slot，避免每个 PageShell 重复请求）。
 * 失败结果同样缓存（null），由 entry 策略决定 fallback；需要重试时调用 reset。
 */
export function loadAuthCapabilitiesCached(): Promise<AuthCapabilities | null> {
  const cache = getRuntimeStateSlot<AuthCapabilitiesCache>(
    'authCapabilities',
    isAuthCapabilitiesCache,
    () => ({ value: undefined, pending: null }),
  )

  if (cache.value !== undefined) return Promise.resolve(cache.value)
  if (cache.pending !== null) return cache.pending

  cache.pending = loadAuthCapabilities().then((value) => {
    cache.value = value
    cache.pending = null
    return value
  })

  return cache.pending
}

export function resetAuthCapabilitiesCache(): void {
  const cache = getRuntimeStateSlot<AuthCapabilitiesCache>(
    'authCapabilities',
    isAuthCapabilitiesCache,
    () => ({ value: undefined, pending: null }),
  )
  cache.value = undefined
  cache.pending = null
}
