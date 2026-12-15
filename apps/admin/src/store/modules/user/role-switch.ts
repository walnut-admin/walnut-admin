export interface IRoleSwitchDeps {
  /** 断开本页当前 socket（必须早于切角色 PATCH） */
  destroySocket: () => void
  /** 发 PATCH 切换 currentRole */
  requestSwitchRole: (roleId: string) => Promise<unknown>
  /** 刷新 AT / 权限 / 菜单并重建 socket */
  executeAfterSwitchRole: () => Promise<void>
}

/**
 * 本页角色切换固定顺序：先断 socket → PATCH → 刷新 AT/权限并重连。
 * 服务端 switchRole 写库前 bump authz version，SocketService 随即向该用户全部 socket 推
 * FORCE_QUIT(immediate signout) 并硬断；本页若仍连着会在 PATCH 返回前 Signout 撤 RT，
 * refresh 40102 退回登录页。故断连必须先于 PATCH；成功后 getProfile() 的 setupSocket() 会用新 AT 重连。
 */
export async function executeRoleSwitch(deps: IRoleSwitchDeps, roleId: string): Promise<void> {
  deps.destroySocket()
  await deps.requestSwitchRole(roleId)
  await deps.executeAfterSwitchRole()
}
