/**
 * 已在目标 MFA 路由时不 force replace：重复 40114 / 40115 的全局 effect 若再次 `replace({force:true})`
 * 会取消新页面 onInit 发出的 `/auth/mfa/status` 等在途请求（CanceledError）→ 登录卡死。
 * 幂等跳过 replace，保留当前页与在途请求；不在目标路由时照常导航。
 */
export function shouldReplaceMfaRoute(currentName: unknown, targetName: string): boolean {
  return currentName !== targetName
}
