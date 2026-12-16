import type { ComputedRef, Ref } from 'wevu'
import type { MfaMethod } from './mfa-flow'
import type { MfaStatus, MfaTokenRotation, MiniAppMfaErrorCode } from '@/api/mfa'
import { computed, ref } from 'wevu'
import { describeMiniAppMfaError, toMiniAppMfaError } from '@/api/mfa'
import { hasTotpChannel, normalizeMfaCode, validateMfaCode } from './mfa-flow'

/**
 * MFA 验证控制器（TOTP 6 位码 / 备用码）。
 *
 * 页面只消费状态与 action；API / 会话落盘 / 回跳都由注入的 deps 完成，单测不加载
 * 微信全局、不发真实请求。状态机：loading → ready → verifying → verified。
 * 服务端拒绝（40115 / 40122 …）一律回 ready（可重试或重新登录），绝不显示成功。
 */

export type MfaStatusState = 'loading' | 'ready' | 'failed'
export type MfaPhase = 'idle' | 'verifying' | 'verified'

/** 本地校验错误码；服务端错误码来自 `MiniAppMfaErrorCode`。 */
export type MfaUiErrorCode = 'EMPTY_CODE' | 'INVALID_FORMAT' | MiniAppMfaErrorCode

export interface MfaControllerDeps {
  getStatus: () => Promise<MfaStatus[]>
  verify: (input: { code: string; trusted: boolean }) => Promise<MfaTokenRotation>
  /** 把轮换后的 AT / RT 写回端侧会话（可异步等待存储预热；失败按验证失败处理）。 */
  applySession: (rotation: MfaTokenRotation) => void | Promise<void>
  /** 验证成功后的回调（页面用它回跳原页面 / 首页）。 */
  onVerified?: () => void
}

export interface MfaController {
  statusState: Readonly<Ref<MfaStatusState>>
  phase: Readonly<Ref<MfaPhase>>
  available: Readonly<Ref<boolean>>
  method: Readonly<Ref<MfaMethod>>
  code: Readonly<Ref<string>>
  error: Readonly<Ref<string>>
  errorCode: Readonly<Ref<MfaUiErrorCode | null>>
  sessionEnded: Readonly<Ref<boolean>>
  canSubmit: Readonly<ComputedRef<boolean>>
  load: () => Promise<void>
  setMethod: (method: MfaMethod) => void
  setCode: (code: string) => void
  submit: () => Promise<void>
  dispose: () => void
}

const LOCAL_MESSAGES: Readonly<Record<'EMPTY_CODE' | 'INVALID_FORMAT', string>> = {
  EMPTY_CODE: '请输入动态验证码或备用码。',
  INVALID_FORMAT: '验证码格式不正确：TOTP 为 6 位数字，备用码为 12 位字母数字。',
}

export function createMfaController(deps: MfaControllerDeps): MfaController {
  const statusState = ref<MfaStatusState>('loading')
  const phase = ref<MfaPhase>('idle')
  const available = ref(false)
  const method = ref<MfaMethod>('totp')
  const code = ref('')
  const error = ref('')
  const errorCode = ref<MfaUiErrorCode | null>(null)
  const sessionEnded = ref(false)

  let disposed = false

  const canSubmit = computed(
    () =>
      phase.value !== 'verifying' &&
      statusState.value === 'ready' &&
      available.value &&
      validateMfaCode(code.value, method.value).ok,
  )

  function clearFeedback(): void {
    error.value = ''
    errorCode.value = null
    sessionEnded.value = false
  }

  function isSessionEndingCode(value: MfaUiErrorCode | null): boolean {
    return value === 'SESSION_ENDED' || value === 'CLIENT_MISMATCH'
  }

  function failWith(codeValue: MfaUiErrorCode, message: string): void {
    errorCode.value = codeValue
    error.value = message
    sessionEnded.value = isSessionEndingCode(codeValue)
  }

  async function load(): Promise<void> {
    statusState.value = 'loading'
    clearFeedback()

    try {
      const statuses = await deps.getStatus()
      if (disposed) return

      available.value = hasTotpChannel(statuses)
      statusState.value = 'ready'
    } catch (reason) {
      if (disposed) return

      available.value = false
      statusState.value = 'failed'
      const mfaError = toMiniAppMfaError(reason)
      failWith(mfaError.code, describeMiniAppMfaError(mfaError))
    }
  }

  function setMethod(next: MfaMethod): void {
    if (phase.value === 'verifying' || method.value === next) return

    method.value = next
    code.value = ''
    clearFeedback()
  }

  function setCode(next: string): void {
    code.value = next
    if (errorCode.value === 'EMPTY_CODE' || errorCode.value === 'INVALID_FORMAT') {
      error.value = ''
      errorCode.value = null
    }
  }

  async function submit(): Promise<void> {
    if (phase.value === 'verifying') return

    const validation = validateMfaCode(code.value, method.value)
    if (!validation.ok) {
      const codeValue = validation.reason === 'empty' ? 'EMPTY_CODE' : 'INVALID_FORMAT'
      errorCode.value = codeValue
      error.value = LOCAL_MESSAGES[codeValue]
      sessionEnded.value = false
      return
    }

    if (statusState.value !== 'ready' || !available.value) return

    clearFeedback()
    phase.value = 'verifying'

    try {
      const rotation = await deps.verify({
        code: normalizeMfaCode(code.value, method.value),
        trusted: false,
      })

      if (disposed) return

      await deps.applySession(rotation)

      if (disposed) return

      phase.value = 'verified'
      deps.onVerified?.()
    } catch (reason) {
      if (disposed) return

      phase.value = 'idle'
      const mfaError = toMiniAppMfaError(reason)
      failWith(mfaError.code, describeMiniAppMfaError(mfaError))
    }
  }

  function dispose(): void {
    disposed = true
  }

  return {
    statusState,
    phase,
    available,
    method,
    code,
    error,
    errorCode,
    sessionEnded,
    canSubmit,
    load,
    setMethod,
    setCode,
    submit,
    dispose,
  }
}
