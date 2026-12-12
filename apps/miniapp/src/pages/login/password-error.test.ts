import type { MiniAppPasswordError, MiniAppPasswordErrorCode } from '@/api/app-password'
import { describe, expect, it } from 'vitest'
import { describePasswordError } from './password-error'

const t = (key: string, fallback: string) => `${key}|${fallback}`

function errorOf(code: MiniAppPasswordErrorCode): MiniAppPasswordError {
  return { code, message: 'transport message' } as MiniAppPasswordError
}

describe('describePasswordError（40103/40137/40108/50301/42901/40000/40120）', () => {
  it.each([
    ['INVALID_CREDENTIALS', 'miniapp.auth.password.invalidCredentials'],
    ['INVALID_VERIFY_CODE', 'miniapp.auth.password.invalidVerifyCode'],
    ['REALM_CONFLICT', 'miniapp.auth.password.realmConflict'],
    ['SIGNUP_BANNED', 'miniapp.auth.password.signupBanned'],
    ['CHANNEL_DISABLED', 'miniapp.auth.password.channelDisabled'],
    ['RATE_LIMITED', 'miniapp.auth.password.rateLimited'],
    ['PASSWORD_POLICY', 'miniapp.auth.password.policy'],
    ['SESSION_ENDED', 'miniapp.auth.password.sessionEnded'],
  ] as const)('%s 使用对应 i18n key', (code, key) => {
    const copy = describePasswordError(errorOf(code), t)
    expect(copy.message.startsWith(`${key}|`)).toBe(true)
  })

  it('未知错误透出传输层 message，不伪造文案', () => {
    expect(describePasswordError(errorOf('UNKNOWN'), t).message).toBe('transport message')
  })
})
