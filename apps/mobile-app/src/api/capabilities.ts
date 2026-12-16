import type { IWalnutAdminAuthCapabilities } from '@walnut/contract'
import type { MobileHttpClient } from '@/http/fetch-client'
import { AuthRoutes, ClientType, isWalnutAdminClientType } from '@walnut/contract'

/**
 * 统一认证能力探测（`GET /auth/capabilities`，公开只读 / SignFree / CapFree / DeviceFree）。
 *
 * 登录页据此决定是否展示 OPAQUE 密码登录入口：只有 `channels.opaque.enabled === true`
 * 才显示；探测失败返回 null（fail-closed：不展示密码入口，OTP 仍按自身通道能力工作）。
 */
export type MobileAuthCapabilities = IWalnutAdminAuthCapabilities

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

/** 把不可信 JSON 收窄为统一能力形状；缺 channels 等核心形状返回 null。 */
export function normalizeMobileAuthCapabilities(value: unknown): MobileAuthCapabilities | null {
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
        : ClientType.MOBILE_APP,
      refreshToken: carrier.refreshToken === 'cookie' ? 'cookie' : 'body',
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

/** 拉取统一能力；网络 / 形状失败返回 null（调用方 fail-closed 隐藏密码入口）。 */
export async function loadMobileAuthCapabilities(
  client: Pick<MobileHttpClient, 'get'>,
): Promise<MobileAuthCapabilities | null> {
  try {
    const response = await client.get<unknown>({ url: AuthRoutes.CAPABILITIES })
    return normalizeMobileAuthCapabilities(response)
  } catch {
    return null
  }
}

/** 登录页是否展示 OPAQUE 密码 tab：以能力探测为准，失败 / 未加载一律不展示。 */
export function isOpaqueLoginEnabled(
  capabilities: MobileAuthCapabilities | null | undefined,
): boolean {
  return capabilities?.channels.opaque.enabled === true
}
