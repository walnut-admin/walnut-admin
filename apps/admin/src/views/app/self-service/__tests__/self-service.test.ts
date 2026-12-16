import { describe, expect, it } from 'vitest'
import { SELF_SERVICE_TEXTS } from '../messages'
import { buildProfileUpdatePayload, createSelfServiceProfileForm } from '../self-service'

describe('app self-service pure helpers', () => {
  it('creates a profile form from partial profile fields', () => {
    expect(createSelfServiceProfileForm({ nickName: ' Alice ', description: 'bio' })).toEqual({
      nickName: ' Alice ',
      bio: 'bio',
    })
    expect(createSelfServiceProfileForm({ nickName: null, description: null })).toEqual({
      nickName: '',
      bio: '',
    })
    expect(createSelfServiceProfileForm(undefined)).toEqual({ nickName: '', bio: '' })
  })

  it('builds update payload with trimmed values and null nickName when empty', () => {
    expect(buildProfileUpdatePayload({ nickName: '  Alice  ', bio: '  hello  ' })).toEqual({
      nickName: 'Alice',
      description: 'hello',
    })
    expect(buildProfileUpdatePayload({ nickName: '   ', bio: '' })).toEqual({
      nickName: null,
      description: '',
    })
  })

  it('all self-service text fallbacks are bilingual and non-empty', () => {
    for (const [key, [i18nKey, zh, en]] of Object.entries(SELF_SERVICE_TEXTS)) {
      expect(i18nKey, `${key} key`).toBeTruthy()
      expect(zh, `${key} zh`).toBeTruthy()
      expect(en, `${key} en`).toBeTruthy()
    }
  })
})
