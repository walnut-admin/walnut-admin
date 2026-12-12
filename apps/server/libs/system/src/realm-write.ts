import type { IWalnutAdminAccessTokenPayload, IWalnutAdminRealm } from '@walnut/contract'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { Realm, Role, RoleMode } from '@walnut/contract'

/**
 * realm 写权限判据（role / menu 共用）：admin 域对已登录管理员开放；非 admin（当前
 * 只有 app）只允许 root 或系统通道（actor === undefined）写入。非 root 带
 * `realm: 'app'` 一律 40000（业务拒绝），不是 DTO 白名单的 40099。
 * 不复用 guards 的 isWalnutAdminRootActor：guards → system 有依赖，反向 import 会成环。
 */
export type WalnutRealmWriteActor =
  | Pick<IWalnutAdminAccessTokenPayload, 'roleMode' | 'roleNames' | 'currentRoleName'>
  | undefined

export function isWalnutAdminRootActorForRealmWrite(
  actor: Exclude<WalnutRealmWriteActor, undefined>,
): boolean {
  if (actor.roleMode === RoleMode.COMBINE) {
    return actor.roleNames.includes(Role.ROOT)
  }

  return actor.currentRoleName === Role.ROOT
}

/**
 * `actor === undefined` = 系统通道（内部调用，无请求身份）：允许写任意 realm。
 * 有身份时：admin 域直接放行；非 admin 域仅 root。
 */
export function assertRealmWriteAllowed(
  actor: WalnutRealmWriteActor,
  realm: IWalnutAdminRealm,
): void {
  if (realm === Realm.ADMIN || actor === undefined) return
  if (isWalnutAdminRootActorForRealmWrite(actor)) return

  throw new WalnutAdminExceptionBadRequest({
    _devMsg: `realm '${realm}' 只允许 root 或系统通道写入（当前角色 ${actor.currentRoleName}）`,
  })
}
