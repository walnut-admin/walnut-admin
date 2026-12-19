import type { IWalnutAdminAccessTokenPayload } from '@walnut/contract'
import { findPageByRoute } from '@/app-page-registry'
import { HOME_ROUTE } from '@/pages/login/guard'

export { HOME_ROUTE }

/**
 * 登录成功后的去向（OTP / 密码 / 微信登录共用）。
 * `AuthSuccessDTO` 无独立 MFA 字段，按 AT payload 的 `mfaSetup` / `mfaVerified` /
 * `mfaSetupRequired` 分流，**不按 realm 硬编码**：
 * - 已绑定但本次未验证 → MFA 页（无论 admin / app 会话）；
 * - 未绑定且当前端策略要求 MFA（服务端写入 `mfaSetupRequired=true`）→ 引导先去
 *   可用的 Web / App 账号中心完成 MFA 绑定，否则回首页后业务端点持续 40114；
 * - 其他 → 首页。
 */

export const MFA_ROUTE = '/pages/mfa/index'

/** 未绑定 MFA 且策略要求 MFA 时的引导文案（小程序内不提供 TOTP 首绑）。 */
export const MFA_SETUP_REQUIRED_NOTICE =
  '当前账号需要完成 MFA 绑定后才能继续使用。请先在 Web / App 的账号中心完成 MFA 绑定，再回到小程序登录。'

/**
 * 是否需要「先去其他端完成 MFA 首绑」的提示。
 *
 * 只按登录时服务端解析策略写入 AT 的 `mfaSetupRequired` 判断（不再按 realm 特判）；
 * 已绑定 / 已验证的账号、旧 token（无 payload / 无 claim）都不走该分支。
 */
export function needsMfaSetupNotice(payload: IWalnutAdminAccessTokenPayload | null): boolean {
  return payload !== null && payload.mfaSetup === false && payload.mfaSetupRequired === true
}

export function resolvePostLoginRoute(
  payload: IWalnutAdminAccessTokenPayload | null,
  fallback: string = HOME_ROUTE,
): string {
  if (!payload || payload.mfaSetup !== true || payload.mfaVerified === true) {
    return fallback
  }

  return `${MFA_ROUTE}?redirect=${encodeURIComponent(fallback)}`
}

export interface MfaSetupRequiredFlowDeps {
  /** best-effort 撤服务端 RT（通常传 `api/auth` 的 signout：吞网络错误并清本地）。 */
  signout: () => Promise<void>
  /** 兜底清本地会话（确保任何路径都不保留 AT/RT/sessionKey）。 */
  clearSession: () => void
  /** 留在登录页展示提示（不得导航首页）。 */
  notify: () => void
}

/**
 * 策略要求 MFA 首绑（未绑定）时的收口：先撤服务端 RT、再清本地 AT/RT/sessionKey，
 * 留在登录页提示去 Web / App 账号中心绑定；绝不带着「业务端点必 40114」的会话进首页。
 */
export async function handleMfaSetupRequired(deps: MfaSetupRequiredFlowDeps): Promise<void> {
  try {
    await deps.signout()
  } catch {
    // signout 自身已 best-effort 吞错；这里只保证兜底清态仍执行。
  } finally {
    deps.clearSession()
  }
  deps.notify()
}

function safeDecode(value: string): string {
  if (!value.includes('%')) return value

  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/**
 * MFA 页回跳地址白名单：只允许 registry 内、非登录 / 非 MFA 的 `/pages/**\/index`。
 * 任何外链、协议相对路径、`..`、未登记页面都回首页（防开放重定向 / 页面穿越）。
 */
export function resolveMfaRedirect(raw: string | undefined): string {
  if (typeof raw !== 'string') return HOME_ROUTE

  let value = safeDecode(raw.trim())
  if (value === '') return HOME_ROUTE
  if (!value.startsWith('/')) value = `/${value}`

  if (
    value.includes('..') ||
    value.includes('\\') ||
    value.includes('//') ||
    !/^\/pages\/[\w-]+\/index(?:\?[\w=&%.-]*)?$/.test(value)
  ) {
    return HOME_ROUTE
  }

  const path = value.split('?')[0] ?? value
  const page = findPageByRoute(path)
  if (!page || page.pageKey === 'miniapp/login' || page.pageKey === 'miniapp/mfa') {
    return HOME_ROUTE
  }

  return value
}
