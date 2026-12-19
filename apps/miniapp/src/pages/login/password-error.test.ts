import { describe, expect, it } from 'vitest'
import { MiniAppOpaqueError } from '@/api/opaque'
import { describePasswordError } from './password-error'

const t = (key: string, fallback: string) => `${key}:${fallback}`

describe('describePasswordError（错误文案矩阵）', () => {
  it.each([
    ['INVALID_IDENTIFIER', 'miniapp.auth.password.invalidIdentifier'],
    ['PASSWORD_REQUIRED', 'miniapp.auth.password.required'],
    ['PASSWORD_POLICY', 'miniapp.auth.password.policy'],
    ['PASSWORD_LEAKED', 'miniapp.auth.password.leaked'],
    ['INVALID_VERIFY_CODE', 'miniapp.auth.password.invalidVerifyCode'],
    ['INVALID_CREDENTIALS', 'miniapp.auth.password.invalidCredentials'],
    ['REALM_CONFLICT', 'miniapp.auth.password.realmConflict'],
    ['RATE_LIMITED', 'miniapp.auth.password.rateLimited'],
    ['CHANNEL_DISABLED', 'miniapp.auth.password.channelDisabled'],
    ['SERVER_KEY_MISMATCH', 'miniapp.auth.password.serverKeyMismatch'],
    ['OPAQUE_UNAVAILABLE', 'miniapp.auth.password.opaqueUnavailable'],
    ['REAUTH_REQUIRED', 'miniapp.auth.password.reauthRequired'],
  ] as const)('%s → i18n key %s', (code, key) => {
    const error = new MiniAppOpaqueError(code, 'raw')
    expect(describePasswordError(error, t).message).toContain(key)
  })

  it('未知错误透出原始 message，不伪造文案', () => {
    expect(describePasswordError(new MiniAppOpaqueError('UNKNOWN', 'boom'), t).message).toBe('boom')
  })
})
