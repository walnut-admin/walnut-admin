import type { IWalnutAdminAccessTokenPayload } from '@walnut/contract'
import { Realm } from '@walnut/contract'
import { findPageByRoute } from '@/app-page-registry'
import { HOME_ROUTE } from '@/pages/login/guard'

export { HOME_ROUTE }

/**
 * 登录成功后的去向（OTP / 密码 / 微信登录共用）。
 * `AuthSuccessDTO` 无独立 MFA 字段，按 AT payload 的 `mfaSetup` / `mfaVerified` 分流：
 * 已绑定未验证 → MFA 页；未绑定（小程序无首绑 UI）→ 引导去 admin-web 绑定，
 * 否则回首页后业务端点持续 40114。app realm 两个字段不参与，零影响。
 */

export const MFA_ROUTE = '/pages/mfa/index'

/** 管理员未绑定 MFA 时的引导文案（小程序内不提供 TOTP 首绑）。 */
export const MFA_SETUP_REQUIRED_NOTICE =
  '管理员账号需先在管理端（admin-web）完成 MFA 绑定，再回到小程序登录。'

/**
 * 是否需要「先去 admin-web 完成 MFA 首绑」的提示。
 *
 * 只在 admin realm 且 `mfaSetup` 明确为 false 时触发；app 账号、已绑定 / 已验证的
 * 管理员、旧 token（无 payload）都不走该分支。
 */
export function needsMfaSetupNotice(payload: IWalnutAdminAccessTokenPayload | null): boolean {
  return payload?.realm === Realm.ADMIN && payload.mfaSetup === false
}

export function resolvePostLoginRoute(
  payload: IWalnutAdminAccessTokenPayload | null,
  fallback: string = HOME_ROUTE,
): string {
  if (
    !payload ||
    payload.realm !== Realm.ADMIN ||
    payload.mfaSetup !== true ||
    payload.mfaVerified === true
  ) {
    return fallback
  }

  return `${MFA_ROUTE}?redirect=${encodeURIComponent(fallback)}`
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
