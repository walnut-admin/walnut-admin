import type { IWalnutAdminConstSysUserMfaType } from '@walnut/contract/mfa'
import { VERIFY_CODE_LENGTH } from '@walnut/contract'

/**
 * MFA 二次验证输入区分 TOTP（6 位纯数字）与备用码（12 位字母数字，可带分隔符）。
 * 服务端对备用码忽略 `trusted=true`，前端确认备用码输入时禁用并清空「信任设备」。
 */
export function isBackupCodeInput(code: string): boolean {
  const trimmed = code.trim()
  if (trimmed === '') return false
  if (trimmed.includes('-') || /[a-z]/i.test(trimmed)) return true
  // TOTP 固定 6 位数字；超过码长或含非数字只可能是备用码（或非法输入）。
  return trimmed.length > VERIFY_CODE_LENGTH
}

/** 只有非备用码输入时 `trusted` 才生效；提交给服务端前统一收口。 */
export function resolveEffectiveTrusted(trusted: boolean, code: string): boolean {
  return trusted && !isBackupCodeInput(code)
}

/**
 * 按验证方式收口 `trusted`：
 * - TOTP：备用码输入强制 false（服务端对备用码忽略 trusted）；
 * - WebAuthn：服务端支持 trusted，原样透传，不受 TOTP 备用码输入影响。
 */
export function resolveEffectiveTrustedForMethod(
  method: IWalnutAdminConstSysUserMfaType,
  trusted: boolean,
  code = '',
): boolean {
  if (method === 'webauthn') return trusted
  return resolveEffectiveTrusted(trusted, code)
}
