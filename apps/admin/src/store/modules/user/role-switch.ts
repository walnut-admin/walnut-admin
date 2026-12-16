import type { RoleModeType } from '@walnut/contract/role'

export interface IRoleSwitchDeps {
  /** 断开本页当前 socket（必须早于切角色 PATCH） */
  destroySocket: () => void
  /** 切换失败时尽力恢复原 socket（避免失败后实时连接静默失效） */
  reconnectSocket: () => Promise<unknown> | void
  /** 发 PATCH 切换 currentRole */
  requestSwitchRole: (roleId: string) => Promise<unknown>
  /** 刷新 AT / 权限 / 菜单并重建 socket */
  executeAfterSwitchRole: () => Promise<void>
}

export interface IRoleModeSwitchDeps {
  /** 断开本页当前 socket（必须早于切换 roleMode PATCH） */
  destroySocket: () => void
  /** 切换失败时尽力恢复原 socket（避免失败后实时连接静默失效） */
  reconnectSocket: () => Promise<unknown> | void
  /** 发 PATCH 切换 roleMode */
  requestSwitchRoleMode: (roleMode: RoleModeType) => Promise<unknown>
  /** 刷新 AT / 权限 / 菜单并重建 socket */
  executeAfterSwitchRole: () => Promise<void>
}

interface ISocketSwitchLifecycle {
  destroySocket: () => void
  reconnectSocket: () => Promise<unknown> | void
}

/**
 * 断连 → 执行切换动作；失败时尽力重连原 socket 后再抛原错误。
 * 失败也重连：PATCH 前已断 socket（防 FORCE_QUIT 撤 RT）；网络/校验/刷新失败时 AT 通常
 * 仍有效，不恢复会让实时事件静默丢失。重连失败只记日志，不覆盖原始错误。
 */
async function runAfterSocketDestroy(
  deps: ISocketSwitchLifecycle,
  action: () => Promise<void>,
): Promise<void> {
  deps.destroySocket()

  try {
    await action()
  } catch (error) {
    try {
      await deps.reconnectSocket()
    } catch (reconnectError) {
      console.warn('[role-switch] failed to reconnect socket after switch failure', reconnectError)
    }

    throw error
  }
}

/**
 * 本页角色切换固定顺序：先断 socket → PATCH → 刷新 AT/权限并重连。
 * 服务端 switchRole 写库前 bump authz version，SocketService 随即向该用户全部 socket 推
 * FORCE_QUIT(immediate signout) 并硬断；本页若仍连着会在 PATCH 返回前 Signout 撤 RT，
 * refresh 40102 退回登录页。故断连必须先于 PATCH；成功后 getProfile() 的 setupSocket() 会用新 AT 重连。
 */
export async function executeRoleSwitch(deps: IRoleSwitchDeps, roleId: string): Promise<void> {
  await runAfterSocketDestroy(deps, async () => {
    await deps.requestSwitchRole(roleId)
    await deps.executeAfterSwitchRole()
  })
}

/**
 * 本页 roleMode 自切换固定顺序与 {@link executeRoleSwitch} 一致：服务端
 * `PATCH /system/user/me/roleMode/switch/:roleMode` 同样先 bump authz version 再写库；
 * 旧 AT 下一次请求会 40120，所以成功后必须刷新 AT/权限并重连。
 */
export async function executeRoleModeSwitch(
  deps: IRoleModeSwitchDeps,
  roleMode: RoleModeType,
): Promise<void> {
  await runAfterSocketDestroy(deps, async () => {
    await deps.requestSwitchRoleMode(roleMode)
    await deps.executeAfterSwitchRole()
  })
}
