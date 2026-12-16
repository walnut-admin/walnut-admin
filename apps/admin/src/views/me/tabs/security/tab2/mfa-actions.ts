import type { AuthMfaWebauthnCredential, MeMfaStatus } from '@walnut/api-types'
import { BACKUP_CODE_MAX_LENGTH, VERIFY_CODE_LENGTH } from '@walnut/contract'

export interface IMfaTabLoadDeps {
  getStatus: () => Promise<MeMfaStatus>
  listCredentials: () => Promise<{ items?: AuthMfaWebauthnCredential[] }>
}

export interface IMfaTabLoadResult {
  /** 成功时的 MFA 状态；失败为 null（页面展示可重试错误态） */
  status: MeMfaStatus | null
  statusFailed: boolean
  /** 成功时的 WebAuthn 凭证；列表失败时降级为空数组，不拖垮状态区 */
  credentials: AuthMfaWebauthnCredential[]
  credentialsFailed: boolean
}

/**
 * 安全设置 tab 的并行加载：状态与 WebAuthn 凭据列表互不拖累（列表可能有额外
 * 既有因子证明要求 / 辅助接口失败），用 allSettled 做部分成功降级。
 */
export async function loadMfaTabData(deps: IMfaTabLoadDeps): Promise<IMfaTabLoadResult> {
  const [statusResult, listResult] = await Promise.allSettled([
    deps.getStatus(),
    deps.listCredentials(),
  ])

  return {
    status: statusResult.status === 'fulfilled' ? statusResult.value : null,
    statusFailed: statusResult.status === 'rejected',
    credentials:
      listResult.status === 'fulfilled' && Array.isArray(listResult.value.items)
        ? listResult.value.items
        : [],
    credentialsFailed: listResult.status === 'rejected',
  }
}

/**
 * TOTP 自助动作键。服务端能力：
 * - generate/bind：首绑/换绑（需 MFA_ENROLL 再认证 ticket；已有启用 TOTP 行时 generate 40001）
 * - PUT status：启用/停用（挂权限点 `system:user:mfa:totp:updateStatus`）
 * - DELETE unbind：解绑（策略要求已有因子证明 40115 或 trusted）
 * - POST backup-codes/regenerate：重新生成备用码（MFA_ENROLL 再认证 + 当前因子证明；
 *   新码只展示一次、旧码立即失效、no-store）
 * 旧 TOTP secret/二维码永不重显：丢失验证器只能换绑（解绑 + 再认证 + 绑定）。
 */
export type TotpActionKey = 'bind' | 'toggle' | 'regenerateBackupCodes' | 'rebind' | 'unbind'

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

/** 按当前状态/权限推导 TOTP 菜单项；不提供旧 QR/secret 重显入口。 */
export function getTotpActions(ctx: IMfaActionContext): TotpActionKey[] {
  if (isReadOnlyMfaUser(ctx.visitorOnly)) return []

  if (!ctx.status.totp.verified) return ['bind']

  const actions: TotpActionKey[] = []

  if (ctx.canUpdateTotpStatus) actions.push('toggle')
  // 停用的 TOTP 行无法完成因子证明：不提供不可用的「重新生成备用码」入口
  if (ctx.status.totp.status) actions.push('regenerateBackupCodes')
  actions.push('rebind', 'unbind')

  return actions
}

/** 备用码重新生成的因子证明输入：当前 6 位 TOTP 或 12 位备用码（可带分隔符，6..20 字符）。 */
export function normalizeBackupCodesProof(raw: string): string {
  return raw.trim()
}

export function canSubmitBackupCodesProof(raw: string): boolean {
  const code = normalizeBackupCodesProof(raw)
  return (
    code.length >= VERIFY_CODE_LENGTH &&
    code.length <= BACKUP_CODE_MAX_LENGTH &&
    /^[A-Z0-9-]+$/i.test(code)
  )
}

export interface IRegenerateBackupCodesSubmitDeps {
  visitorOnly: boolean
  reauthToken: string
  code: string
  regenerate: (input: { reauthToken: string; code: string }) => Promise<{ backupCodes?: string[] }>
}

export type RegenerateBackupCodesSubmitResult =
  | { status: 'skipped' }
  | { status: 'invalid' }
  | { status: 'done'; backupCodes: string[] }

/**
 * 重新生成备用码的提交闸（可单测）：visitor 只读跳过；缺再认证票据或因子证明格式非法
 * 时不发请求；成功只返回一次性新码数组，交给页面展示（页面关闭即清空）。
 */
export async function runRegenerateBackupCodesSubmit(
  deps: IRegenerateBackupCodesSubmitDeps,
): Promise<RegenerateBackupCodesSubmitResult> {
  if (isReadOnlyMfaUser(deps.visitorOnly)) return { status: 'skipped' }

  const reauthToken = deps.reauthToken.trim()
  if (reauthToken === '' || !canSubmitBackupCodesProof(deps.code)) return { status: 'invalid' }

  const res = await deps.regenerate({
    reauthToken,
    code: normalizeBackupCodesProof(deps.code),
  })

  return {
    status: 'done',
    backupCodes: Array.isArray(res?.backupCodes) ? res.backupCodes : [],
  }
}

/**
 * WebAuthn 支持多凭据：未绑定可首次绑定，已绑定也可继续添加（后端
 * `register/options` 会 exclude 已有凭据，新增前仍要求既有因子证明 + 再认证 ticket）。
 */
export function canBindWebauthn(ctx: IMfaActionContext): boolean {
  return !isReadOnlyMfaUser(ctx.visitorOnly)
}

/** 凭证解绑按钮可用性：visitor-only 隐藏；服务端按已有因子证明/trusted 二次把关。 */
export function canUnbindWebauthnCredential(ctx: IMfaActionContext): boolean {
  return !isReadOnlyMfaUser(ctx.visitorOnly)
}

/** 凭证时间展示：空值 / 非法值回退为 -（与 session-model 的 formatSessionTime 同口径）。 */
export function formatMfaCredentialTime(value: string | null | undefined): string {
  if (!value) return '-'

  const time = Date.parse(value)
  if (Number.isNaN(time)) return '-'

  return new Date(time).toLocaleString()
}

export type UnbindWebauthnActionResult = 'skipped' | 'cancelled' | 'done'

export interface IUnbindWebauthnActionDeps {
  credentialId: string
  visitorOnly: boolean
  confirm: () => Promise<boolean>
  unbind: (credentialId: string) => Promise<unknown>
  onSuccess: () => Promise<void> | void
}

/**
 * 单把 WebAuthn 凭证解绑动作（可单测）：只读访客 / 空 id 跳过；确认后调用解绑 API，
 * 成功后刷新；失败原样抛出且不触发 onSuccess（40115 由全局拦截器转 MFA 再验证页）。
 */
export async function runUnbindWebauthnAction(
  deps: IUnbindWebauthnActionDeps,
): Promise<UnbindWebauthnActionResult> {
  if (isReadOnlyMfaUser(deps.visitorOnly) || deps.credentialId.trim() === '') return 'skipped'

  if (!(await deps.confirm())) return 'cancelled'

  await deps.unbind(deps.credentialId)
  await deps.onSuccess()

  return 'done'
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
