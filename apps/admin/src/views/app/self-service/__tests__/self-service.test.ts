import { describe, expect, it } from 'vitest'
import { IDENTITY_CODE_HINT_TR, IDENTITY_CODE_REQUESTED_TR, SELF_SERVICE_TEXTS } from '../messages'
import {
  buildProfileUpdatePayload,
  createSelfServiceProfileForm,
  resolveSelfServiceTotpStatusControl,
} from '../self-service'
import {
  resolveSelfServicePasswordMode,
  resolveSelfServicePasswordStatusKey,
  validateSelfServicePasswordForm,
} from '../self-service-password'

describe('app self-service pure helpers', () => {
  it('creates a profile form from partial profile fields', () => {
    expect(
      createSelfServiceProfileForm({ nickName: ' Alice ', description: 'bio', age: 28 }),
    ).toEqual({
      nickName: ' Alice ',
      bio: 'bio',
      age: 28,
    })
    expect(createSelfServiceProfileForm({ nickName: null, description: null })).toEqual({
      nickName: '',
      bio: '',
      age: null,
    })
    expect(createSelfServiceProfileForm(undefined)).toEqual({
      nickName: '',
      bio: '',
      age: null,
    })
  })

  it('builds update payload with trimmed values and null nickName when empty', () => {
    expect(buildProfileUpdatePayload({ nickName: '  Alice  ', bio: '  hello  ', age: 30 })).toEqual(
      {
        nickName: 'Alice',
        description: 'hello',
        age: 30,
      },
    )
    expect(buildProfileUpdatePayload({ nickName: '   ', bio: '', age: null })).toEqual({
      nickName: null,
      description: '',
      age: null,
    })
  })

  it('all self-service text fallbacks are bilingual and non-empty', () => {
    for (const [key, [i18nKey, zh, en]] of Object.entries(SELF_SERVICE_TEXTS)) {
      expect(i18nKey, `${key} key`).toBeTruthy()
      expect(zh, `${key} zh`).toBeTruthy()
      expect(en, `${key} en`).toBeTruthy()
    }
  })

  it('identity check 文案条件式表述，不声称验证码一定已发送', () => {
    const [i18nKey, zh, en] = IDENTITY_CODE_REQUESTED_TR
    // 旧 key 在 seed 里是「验证码已发送」；新 key 走本地兜底，不命中旧 seed 文案
    expect(i18nKey).not.toBe('app.selfService.identity.codeSent')
    expect(SELF_SERVICE_TEXTS).not.toHaveProperty('identityCodeSent')
    expect(zh).toContain('可绑定')
    expect(zh).not.toContain('已发送')
    expect(en).toContain('If this identifier can be linked')
    expect(en).not.toMatch(/\bsent\./)

    expect(IDENTITY_CODE_HINT_TR[1]).toContain('占用')
    expect(IDENTITY_CODE_HINT_TR[2]).toContain('already in use')
  })
})

describe('app self-service TOTP status control', () => {
  it('已绑定且已启用 → 可停用；已绑定但停用 → 可启用', () => {
    expect(resolveSelfServiceTotpStatusControl({ status: true, verified: true }, false)).toEqual({
      canToggle: true,
      isEnabled: true,
      nextStatus: false,
    })
    expect(resolveSelfServiceTotpStatusControl({ status: false, verified: true }, false)).toEqual({
      canToggle: true,
      isEnabled: false,
      nextStatus: true,
    })
  })

  it('未绑定 / 缺失状态不可切换；只读访客即使已绑定也不可切换', () => {
    expect(resolveSelfServiceTotpStatusControl({ status: true, verified: false }, false)).toEqual({
      canToggle: false,
      isEnabled: true,
      nextStatus: false,
    })
    expect(resolveSelfServiceTotpStatusControl(null, false)).toEqual({
      canToggle: false,
      isEnabled: false,
      nextStatus: true,
    })
    expect(resolveSelfServiceTotpStatusControl({ status: true, verified: true }, true)).toEqual({
      canToggle: false,
      isEnabled: true,
      nextStatus: false,
    })
  })
})

describe('app self-service password card helpers', () => {
  it('usable → change mode；未设置 / legacy 需重置 → setup 模式', () => {
    expect(resolveSelfServicePasswordMode({ set: true, usable: true, resetRequired: false })).toBe(
      'change',
    )
    expect(
      resolveSelfServicePasswordMode({ set: false, usable: false, resetRequired: false }),
    ).toBe('setup')
    expect(resolveSelfServicePasswordMode({ set: true, usable: false, resetRequired: true })).toBe(
      'setup',
    )
    expect(resolveSelfServicePasswordMode(null)).toBe('setup')
  })

  it('状态文案 key 区分可用 / legacy 需重置 / 未设置', () => {
    expect(
      resolveSelfServicePasswordStatusKey({ set: true, usable: true, resetRequired: false }),
    ).toBe('usable')
    expect(
      resolveSelfServicePasswordStatusKey({ set: true, usable: false, resetRequired: true }),
    ).toBe('resetRequired')
    expect(
      resolveSelfServicePasswordStatusKey({ set: false, usable: false, resetRequired: false }),
    ).toBe('unset')
  })

  it('改密表单：当前密码必填，两次新密码一致且满足策略', () => {
    const base = {
      mode: 'change' as const,
      currentPassword: 'old-password',
      newPassword: 'new-password-1',
      confirmPassword: 'new-password-1',
      identifier: 'alice',
    }

    expect(validateSelfServicePasswordForm(base)).toEqual({ ok: true, code: null })
    expect(validateSelfServicePasswordForm({ ...base, currentPassword: '  ' })).toEqual({
      ok: false,
      code: 'currentRequired',
    })
    expect(validateSelfServicePasswordForm({ ...base, newPassword: '' })).toEqual({
      ok: false,
      code: 'newRequired',
    })
    expect(validateSelfServicePasswordForm({ ...base, confirmPassword: '' })).toEqual({
      ok: false,
      code: 'confirmRequired',
    })
    expect(validateSelfServicePasswordForm({ ...base, confirmPassword: 'other-password' })).toEqual(
      { ok: false, code: 'notMatch' },
    )
    expect(
      validateSelfServicePasswordForm({ ...base, newPassword: 'short', confirmPassword: 'short' }),
    ).toEqual({ ok: false, code: 'tooShort' })
    expect(
      validateSelfServicePasswordForm({
        ...base,
        newPassword: 'alice-account',
        confirmPassword: 'alice-account',
        identifier: 'alice-account',
      }),
    ).toEqual({ ok: false, code: 'matchesIdentifier' })
  })

  it('设置表单：不要求当前密码，但仍校验新密码与确认', () => {
    const base = {
      mode: 'setup' as const,
      currentPassword: '',
      newPassword: 'new-password-1',
      confirmPassword: 'new-password-1',
      identifier: 'alice',
    }

    expect(validateSelfServicePasswordForm(base)).toEqual({ ok: true, code: null })
    expect(validateSelfServicePasswordForm({ ...base, confirmPassword: 'different' })).toEqual({
      ok: false,
      code: 'notMatch',
    })
  })
})
