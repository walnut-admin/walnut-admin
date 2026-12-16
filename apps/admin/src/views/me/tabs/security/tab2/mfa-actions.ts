import type { MeMfaStatus } from '@walnut/api-types'

/**
 * TOTP 自助动作键。服务端现有能力：
 * - generate/bind：首绑/换绑（需 MFA_ENROLL 再认证 ticket；已有启用 TOTP 行时 generate 40001）
 * - PUT status：启用/停用（挂权限点 `system:user:mfa:totp:updateStatus`）
 * - DELETE unbind：解绑（策略要求已有因子证明 40115 或 trusted）
 *
 * 没有「重新展示二维码 / 查看或重新生成备用码」端点：generate 只发一次性 secret，
 * 备用码仅在 bind 响应里返回一次 —— 因此不在菜单里留假入口（见 ledger）。
 */
export type TotpActionKey = 'bind' | 'toggle' | 'rebind' | 'unbind'

export interface IMfaActionContext {
  status: MeMfaStatus
  /** visitor-only 只读访客：隐藏所有写动作 */
  visitorOnly: boolean
  /** `SystemPermissions.USER.MFA_TOTP.UPDATE_STATUS` */
  canUpdateTotpStatus: boolean
}

export function isReadOnlyMfaUser(visitorOnly: boolean): boolean {
  return visitorOnly
}

/** 按当前状态/权限推导 TOTP 菜单项；不含后端不支持的 showQr / backupCodes。 */
export function getTotpActions(ctx: IMfaActionContext): TotpActionKey[] {
  if (isReadOnlyMfaUser(ctx.visitorOnly)) return []

  if (!ctx.status.totp.verified) return ['bind']

  const actions: TotpActionKey[] = []

  if (ctx.canUpdateTotpStatus) actions.push('toggle')
  actions.push('rebind', 'unbind')

  return actions
}

/** WebAuthn 只有 register options/verify 端点（无 list / unbind）；已绑定时不提供入口。 */
export function canBindWebauthn(ctx: IMfaActionContext): boolean {
  return !isReadOnlyMfaUser(ctx.visitorOnly) && !ctx.status.webauthn.verified
}

export interface IConfirmedMfaActionDeps {
  confirm: () => Promise<boolean>
  action: () => Promise<unknown>
  onSuccess: () => Promise<void> | void
}

export type ConfirmedMfaActionResult = 'cancelled' | 'done'

/**
 * 确认 → 执行 → 刷新：toggle / unbind / rebind 共用的动作骨架（不可单测的确认弹窗由调用方注入）。
 * action 抛错时原样向上抛，不触发 onSuccess（避免失败后误刷新/误开绑定弹窗）。
 */
export async function runConfirmedMfaAction(
  deps: IConfirmedMfaActionDeps,
): Promise<ConfirmedMfaActionResult> {
  if (!(await deps.confirm())) return 'cancelled'

  await deps.action()
  await deps.onSuccess()

  return 'done'
}
