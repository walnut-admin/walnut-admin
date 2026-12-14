/**
 * MFA 页的纯逻辑：输入归一化 / 校验 / 可用通道判定。
 *
 * 服务端 `SysUserMfaDeviceVerifyTotpDTO.code` 同时接受 6 位 TOTP 与 12 位备用码
 * （可带分隔符），通道由 service 先 TOTP 后备用码回落判定。客户端只在提交前做
 * 「别把明显空 / 错格式的请求发出去」的轻校验，不重复服务端的权威判定。
 *
 * LINK: apps/server/libs/identity/src/user_mfa/totp/totp.dto.ts
 */

export type MfaMethod = 'totp' | 'backup'

export const MFA_TOTP_CODE_LENGTH = 6
export const MFA_BACKUP_CODE_LENGTH = 12

export interface MfaStatusLike {
  type: 'totp' | 'webauthn' | string
  enabled: boolean
}

/** 只有启用中的 TOTP 才是小程序可完成的第二因子（WebAuthn 不在本端范围）。 */
export function hasTotpChannel(statuses: readonly MfaStatusLike[]): boolean {
  return statuses.some((item) => item.type === 'totp' && item.enabled)
}

/**
 * TOTP 去空白；备用码去分隔符并大写。只在提交前使用，不改变服务端 wire 语义。
 */
export function normalizeMfaCode(raw: string, method: MfaMethod): string {
  if (method === 'backup') {
    return raw.replace(/[^a-z0-9]/gi, '').toUpperCase()
  }

  return raw.replace(/\s+/g, '')
}

export type MfaCodeValidation =
  | { ok: true; code: string }
  | { ok: false; reason: 'empty' | 'invalid' }

export function validateMfaCode(raw: string, method: MfaMethod): MfaCodeValidation {
  const code = normalizeMfaCode(raw, method)

  if (code === '') return { ok: false, reason: 'empty' }

  if (method === 'backup') {
    return new RegExp(`^[A-Z0-9]{${MFA_BACKUP_CODE_LENGTH}}$`).test(code)
      ? { ok: true, code }
      : { ok: false, reason: 'invalid' }
  }

  return new RegExp(`^\\d{${MFA_TOTP_CODE_LENGTH}}$`).test(code)
    ? { ok: true, code }
    : { ok: false, reason: 'invalid' }
}
