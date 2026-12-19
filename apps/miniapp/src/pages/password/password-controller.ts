import type { ComputedRef, Ref } from 'wevu'
import type { MiniAppOpaqueErrorCode } from '@/api/opaque'
import { computed, ref } from 'wevu'
import { toMiniAppOpaqueError } from '@/api/opaque'

/**
 * 个人中心「账号密码」控制器（纯逻辑，页面只消费状态 / action）。
 *
 * - 加载 `GET /auth/opaque/user/status`：
 *   `usable=true` → 修改密码（旧口令 OPAQUE reauth → change-password）；
 *   `usable=false` / `resetRequired=true` → 通过已验证邮箱 / 手机号 OTP 取票 → 设置口令。
 * - 本地校验非空；口令策略 / 强度 / 泄露检查由 API 层完成（fail-open）；服务端成功后全端下线，
 *   调用方清本地会话并回登录页。
 */

export type PasswordStatusState = 'loading' | 'ready' | 'failed'
export type PasswordMode = 'change' | 'set'
export type PasswordChannel = 'email' | 'sms'
export type PasswordSubmitPhase = 'idle' | 'submitting' | 'done'

export interface OpaquePasswordStatusLite {
  set: boolean
  usable: boolean
  resetRequired: boolean
}

export interface PasswordControllerDeps {
  getStatus: () => Promise<OpaquePasswordStatusLite>
  changePassword: (input: { currentPassword: string; newPassword: string }) => Promise<boolean>
  sendReauthOtp: (type: PasswordChannel) => Promise<boolean>
  verifyReauthOtp: (
    type: PasswordChannel,
    verifyCode: string,
  ) => Promise<{ reauthToken: string; expiresIn: number }>
  setPasswordWithTicket: (input: { newPassword: string; reauthToken: string }) => Promise<boolean>
  onDone?: () => void
}

export interface PasswordController {
  statusState: Readonly<Ref<PasswordStatusState>>
  status: Readonly<Ref<OpaquePasswordStatusLite | null>>
  mode: Readonly<ComputedRef<PasswordMode>>
  channel: Readonly<Ref<PasswordChannel>>
  currentPassword: Readonly<Ref<string>>
  newPassword: Readonly<Ref<string>>
  verifyCode: Readonly<Ref<string>>
  sendingOtp: Readonly<Ref<boolean>>
  submitting: Readonly<Ref<boolean>>
  phase: Readonly<Ref<PasswordSubmitPhase>>
  otpMessage: Readonly<Ref<string>>
  errorCode: Readonly<Ref<MiniAppOpaqueErrorCode | null>>
  error: Readonly<Ref<string>>
  canSendOtp: Readonly<ComputedRef<boolean>>
  canSubmitChange: Readonly<ComputedRef<boolean>>
  canSubmitSet: Readonly<ComputedRef<boolean>>
  load: () => Promise<void>
  setChannel: (channel: PasswordChannel) => void
  setCurrentPassword: (value: string) => void
  setNewPassword: (value: string) => void
  setVerifyCode: (value: string) => void
  sendOtp: () => Promise<boolean>
  submitChange: () => Promise<boolean>
  submitSet: () => Promise<boolean>
}

function describeLocal(error: unknown): { code: MiniAppOpaqueErrorCode; message: string } {
  const mapped = toMiniAppOpaqueError(error, 'PASSWORD_POLICY')
  return { code: mapped.code, message: mapped.message }
}

export function createPasswordController(deps: PasswordControllerDeps): PasswordController {
  const statusState = ref<PasswordStatusState>('loading')
  const status = ref<OpaquePasswordStatusLite | null>(null)
  const channel = ref<PasswordChannel>('email')
  const currentPassword = ref('')
  const newPassword = ref('')
  const verifyCode = ref('')
  const sendingOtp = ref(false)
  const submitting = ref(false)
  const phase = ref<PasswordSubmitPhase>('idle')
  const otpMessage = ref('')
  const errorCode = ref<MiniAppOpaqueErrorCode | null>(null)
  const error = ref('')

  const mode = computed<PasswordMode>(() => (status.value?.usable === true ? 'change' : 'set'))

  const canSendOtp = computed(
    () => mode.value === 'set' && !sendingOtp.value && !submitting.value && phase.value !== 'done',
  )
  const canSubmitChange = computed(
    () =>
      mode.value === 'change' &&
      !submitting.value &&
      phase.value !== 'done' &&
      currentPassword.value.trim().length > 0 &&
      newPassword.value.trim().length > 0,
  )
  const canSubmitSet = computed(
    () =>
      mode.value === 'set' &&
      !submitting.value &&
      phase.value !== 'done' &&
      verifyCode.value.trim().length > 0 &&
      newPassword.value.trim().length > 0,
  )

  function clearFeedback(): void {
    error.value = ''
    errorCode.value = null
  }

  function fail(errorValue: unknown): void {
    const described = describeLocal(errorValue)
    errorCode.value = described.code
    error.value = described.message
  }

  async function load(): Promise<void> {
    statusState.value = 'loading'
    clearFeedback()
    try {
      const next = await deps.getStatus()
      status.value = next
      statusState.value = 'ready'
    } catch (reason) {
      statusState.value = 'failed'
      fail(reason)
    }
  }

  function setChannel(next: PasswordChannel): void {
    if (channel.value === next) return
    channel.value = next
    verifyCode.value = ''
    otpMessage.value = ''
    clearFeedback()
  }

  function setCurrentPassword(value: string): void {
    currentPassword.value = value
    clearFeedback()
  }

  function setNewPassword(value: string): void {
    newPassword.value = value
    clearFeedback()
  }

  function setVerifyCode(value: string): void {
    verifyCode.value = value
    clearFeedback()
  }

  async function sendOtp(): Promise<boolean> {
    if (!canSendOtp.value) return false
    clearFeedback()
    otpMessage.value = ''
    sendingOtp.value = true
    try {
      await deps.sendReauthOtp(channel.value)
      otpMessage.value = 'sent'
      return true
    } catch (reason) {
      fail(reason)
      return false
    } finally {
      sendingOtp.value = false
    }
  }

  function complete(success: boolean): boolean {
    if (!success) {
      fail(new Error('request returned false'))
      return false
    }
    phase.value = 'done'
    deps.onDone?.()
    return true
  }

  async function submitChange(): Promise<boolean> {
    if (!canSubmitChange.value) return false
    clearFeedback()
    submitting.value = true
    try {
      const ok = await deps.changePassword({
        currentPassword: currentPassword.value,
        newPassword: newPassword.value,
      })
      return complete(ok)
    } catch (reason) {
      fail(reason)
      return false
    } finally {
      submitting.value = false
    }
  }

  async function submitSet(): Promise<boolean> {
    if (!canSubmitSet.value) return false
    clearFeedback()
    submitting.value = true
    try {
      const ticket = await deps.verifyReauthOtp(channel.value, verifyCode.value)
      const ok = await deps.setPasswordWithTicket({
        newPassword: newPassword.value,
        reauthToken: ticket.reauthToken,
      })
      return complete(ok)
    } catch (reason) {
      fail(reason)
      return false
    } finally {
      submitting.value = false
    }
  }

  return {
    statusState,
    status,
    mode,
    channel,
    currentPassword,
    newPassword,
    verifyCode,
    sendingOtp,
    submitting,
    phase,
    otpMessage,
    errorCode,
    error,
    canSendOtp,
    canSubmitChange,
    canSubmitSet,
    load,
    setChannel,
    setCurrentPassword,
    setNewPassword,
    setVerifyCode,
    sendOtp,
    submitChange,
    submitSet,
  }
}
