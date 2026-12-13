import type { IWalnutAdminAccessTokenPayload } from '@walnut/contract'
import { Realm } from '@walnut/contract'
import { findPageByRoute } from '@/app-page-registry'
import { HOME_ROUTE } from '@/pages/login/guard'

export { HOME_ROUTE }

/**
 * 登录成功后的去向（OTP / 密码 / 微信登录共用）。
 *
 * 服务端 `AuthSuccessDTO` 不带「是否需要 MFA」的独立字段，但 AT payload 里有
 * `mfaSetup` / `mfaVerified`：管理员账号（K7c 放开后）在 miniapp 完成第一因子后
 * 若尚未验证第二因子，必须进 MFA 页，而不是直接回首页。
 *
 * app realm 账号两个字段通常是 false / 不参与，因此本函数对既有登录零影响。
 */

export const MFA_ROUTE = '/pages/mfa/index'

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
