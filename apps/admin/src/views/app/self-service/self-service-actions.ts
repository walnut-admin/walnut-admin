import type { SystemUserIdentityType } from '@walnut/api-types'
import type {
  SelfServiceProfileForm,
  SelfServiceProfileUpdatePayload,
  SelfServiceTotpStatusLike,
} from './self-service'
import type { SystemUserIdentityOAuthItem } from '@/api/system/user_identity'
import { USER_AGE_MAX, USER_AGE_MIN } from '@walnut/contract'
import { buildProfileUpdatePayload, resolveSelfServiceTotpStatusControl } from './self-service'

/**
 * app 自助页的动作编排（纯逻辑，可单测；组件只负责状态展示与注入 API / 确认框）。
 *
 * 每个 runner 统一返回：
 * - `skipped`：visitor-only / 只读 / 缺权限 / 进行中；
 * - `invalid`：输入不合法（不发起请求）；
 * - `cancelled`：用户取消确认；
 * - `done`：动作成功并完成刷新；
 * - `failed`：API 抛错，错误交给 `onFailure` 格式化（不触发刷新）。
 */

export type SelfServiceActionOutcome = 'skipped' | 'invalid' | 'cancelled' | 'done' | 'failed'

/** 从响应拦截器抛出的错误对象里取可读文案（msg / message / 嵌套 data），都没有则用兜底。 */
export function readSelfServiceActionErrorMessage(error: unknown, fallback: string): string {
  const value = error as
    | {
        msg?: unknown
        message?: unknown
        response?: { data?: { msg?: unknown; message?: unknown } }
      }
    | undefined
  const candidate =
    value?.msg ?? value?.response?.data?.msg ?? value?.message ?? value?.response?.data?.message
  return typeof candidate === 'string' && candidate.trim() !== '' ? candidate : fallback
}

/** 年龄合法：留空（null / undefined）允许；填写时必须为 USER_AGE_MIN..USER_AGE_MAX 的整数。 */
export function isValidSelfServiceAge(age: number | null | undefined): boolean {
  if (age === null || age === undefined) return true
  return Number.isInteger(age) && age >= USER_AGE_MIN && age <= USER_AGE_MAX
}

export interface ISelfServiceProfileSaveDeps {
  readOnly: boolean
  canUpdateProfile: boolean
  busy: boolean
  form: SelfServiceProfileForm
  update: (payload: SelfServiceProfileUpdatePayload) => Promise<unknown>
  refresh: () => Promise<void> | void
  onStart?: () => void
  onSuccess: () => void
  onFailure: (error: unknown) => void
  onFinish?: () => void
}

/** 资料保存：只读 / 无权限 / 进行中跳过；年龄越界返回 invalid（不调 API）；失败不刷新。 */
export async function runSelfServiceProfileSave(
  deps: ISelfServiceProfileSaveDeps,
): Promise<SelfServiceActionOutcome> {
  if (deps.readOnly || !deps.canUpdateProfile || deps.busy) return 'skipped'
  if (!isValidSelfServiceAge(deps.form.age)) return 'invalid'

  deps.onStart?.()
  try {
    await deps.update(buildProfileUpdatePayload(deps.form))
    deps.onSuccess()
    await deps.refresh()
    return 'done'
  } catch (error) {
    deps.onFailure(error)
    return 'failed'
  } finally {
    deps.onFinish?.()
  }
}

export interface ISelfServiceIdentitySendCodeDeps {
  readOnly: boolean
  busy: boolean
  type: SystemUserIdentityType
  identifier: string
  sendCode: (input: { type: SystemUserIdentityType; identifier: string }) => Promise<unknown>
  onStart?: () => void
  onSent: () => void
  onFailure: (error: unknown) => void
  onFinish?: () => void
}

/**
 * 绑定身份第一步：校验标识并请求验证码。
 * 服务端防枚举后恒返回统一接受（对已占用/已绑定标识不发码），前端只能进入下一步，
 * 不能据此断言验证码已发出。
 */
export async function runSelfServiceIdentitySendCode(
  deps: ISelfServiceIdentitySendCodeDeps,
): Promise<SelfServiceActionOutcome> {
  if (deps.readOnly || deps.busy) return 'skipped'

  const identifier = deps.identifier.trim()
  if (identifier === '') return 'invalid'

  deps.onStart?.()
  try {
    await deps.sendCode({ type: deps.type, identifier })
    deps.onSent()
    return 'done'
  } catch (error) {
    deps.onFailure(error)
    return 'failed'
  } finally {
    deps.onFinish?.()
  }
}

export interface ISelfServiceIdentityBindDeps {
  readOnly: boolean
  busy: boolean
  type: SystemUserIdentityType
  identifier: string
  verifyCode: string
  bind: (input: {
    type: SystemUserIdentityType
    identifier: string
    verifyCode: string
    setAsSecurity: true
  }) => Promise<unknown>
  onStart?: () => void
  onSuccess: () => Promise<void> | void
  onFailure: (error: unknown) => void
  onFinish?: () => void
}

/** 绑定身份第二步：提交标识 + 验证码（默认同落 security 身份）。 */
export async function runSelfServiceIdentityBind(
  deps: ISelfServiceIdentityBindDeps,
): Promise<SelfServiceActionOutcome> {
  if (deps.readOnly || deps.busy) return 'skipped'

  const identifier = deps.identifier.trim()
  const verifyCode = deps.verifyCode.trim()
  if (identifier === '' || verifyCode === '') return 'invalid'

  deps.onStart?.()
  try {
    await deps.bind({
      type: deps.type,
      identifier,
      verifyCode,
      setAsSecurity: true,
    })
    await deps.onSuccess()
    return 'done'
  } catch (error) {
    deps.onFailure(error)
    return 'failed'
  } finally {
    deps.onFinish?.()
  }
}

export interface ISelfServiceOAuthUnbindDeps {
  readOnly: boolean
  busy: boolean
  provider: SystemUserIdentityOAuthItem['provider']
  confirm: () => Promise<boolean>
  unbind: (provider: SystemUserIdentityOAuthItem['provider']) => Promise<unknown>
  onStart?: () => void
  onSuccess: () => Promise<void> | void
  onFailure: (error: unknown) => void
  onFinish?: () => void
}

/** 第三方 OAuth 身份解绑：只读 / 进行中跳过；未确认不调 API；失败不刷新列表。 */
export async function runSelfServiceOAuthUnbind(
  deps: ISelfServiceOAuthUnbindDeps,
): Promise<SelfServiceActionOutcome> {
  if (deps.readOnly || deps.busy) return 'skipped'
  if (!(await deps.confirm())) return 'cancelled'

  deps.onStart?.()
  try {
    await deps.unbind(deps.provider)
    await deps.onSuccess()
    return 'done'
  } catch (error) {
    deps.onFailure(error)
    return 'failed'
  } finally {
    deps.onFinish?.()
  }
}

export interface ISelfServiceTotpToggleDeps {
  readOnly: boolean
  busy: boolean
  status: SelfServiceTotpStatusLike | null | undefined
  confirm: (nextStatus: boolean) => Promise<boolean>
  updateStatus: (nextStatus: boolean) => Promise<unknown>
  onStart?: () => void
  onSuccess: () => Promise<void> | void
  onFailure: (error: unknown) => void
  onFinish?: () => void
}

/** TOTP 启停：只读 / 未绑定（verified=false）/ 进行中跳过；按目标状态确认后提交。 */
export async function runSelfServiceTotpToggle(
  deps: ISelfServiceTotpToggleDeps,
): Promise<SelfServiceActionOutcome> {
  if (deps.readOnly || deps.busy) return 'skipped'

  const control = resolveSelfServiceTotpStatusControl(deps.status, deps.readOnly)
  if (!control.canToggle) return 'skipped'
  if (!(await deps.confirm(control.nextStatus))) return 'cancelled'

  deps.onStart?.()
  try {
    await deps.updateStatus(control.nextStatus)
    await deps.onSuccess()
    return 'done'
  } catch (error) {
    deps.onFailure(error)
    return 'failed'
  } finally {
    deps.onFinish?.()
  }
}
