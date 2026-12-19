import type { IWalnutAdminAccessTokenPayload, IWalnutAdminRealm } from '@walnut/contract'
import { Realm } from '@walnut/contract'
import { getAccessTokenValue } from '@/store/modules/user/access-token'

/**
 * 从 AT payload 读取当前会话账号域（只解 base64url，不验签）。
 *
 * 账号域权威是服务端 `sys_user.realm`，AT claim 只是本次会话的已签发事实；
 * 解析失败 / 缺 realm 返回 `null`（调用方按 admin 默认口径处理，保持零回归）。
 */
export function decodeAccessTokenPayload(
  token: string | null | undefined,
): IWalnutAdminAccessTokenPayload | null {
  if (typeof token !== 'string' || token === '') return null

  const payloadSegment = token.split('.')[1]
  if (!payloadSegment) return null

  try {
    const base64 = payloadSegment.replace(/-/g, '+').replace(/_/g, '/')
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')
    const binary = globalThis.atob(padded)
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0))
    const json = new TextDecoder().decode(bytes)
    const parsed: unknown = JSON.parse(json)

    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null

    return parsed as IWalnutAdminAccessTokenPayload
  } catch {
    return null
  }
}

export function decodeAccessTokenRealm(token: string | null | undefined): IWalnutAdminRealm | null {
  const realm = decodeAccessTokenPayload(token)?.realm
  return realm === Realm.ADMIN || realm === Realm.APP ? realm : null
}

/** 当前内存 AT 的账号域；未登录 / 解析失败 / 缺 claim 返回 null。 */
export function getCurrentSessionRealm(): IWalnutAdminRealm | null {
  return decodeAccessTokenRealm(getAccessTokenValue())
}

/**
 * 是否初始化 admin 专属的客户端能力（锁屏 / 私有前端设置 / admin socket）。
 * app realm 会话只拥有自助面，admin-only 端点会被 40122 能力拒绝（保留会话、不终态登出）；
 * 缺 realm claim 的历史 token 按 admin 处理（零回归）。
 */
export function shouldInitAdminSessionCapabilities(realm: IWalnutAdminRealm | null): boolean {
  return realm !== Realm.APP
}

export function isAppRealmToken(token: string | null | undefined): boolean {
  return decodeAccessTokenRealm(token) === Realm.APP
}
