import type { MobileHttpClient } from '@/http/fetch-client'
import {
  SystemEndpointRoutes,
  USER_AGE_MAX,
  USER_AGE_MIN,
  USER_AVATAR_MAX_LENGTH,
  USER_DESCRIPTION_MAX_LENGTH,
  USER_NICKNAME_MAX_LENGTH,
} from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { FetchHttpError } from '@/http/fetch-client'
import {
  createProfileApi,
  describeMobileProfileError,
  MobileProfileError,
  parseProfileAgeInput,
  profileToForm,
  toMobileProfileError,
  validateMobileProfileForm,
} from './profile'

function fakeClient() {
  const get = vi.fn()
  const put = vi.fn()
  return {
    get,
    put,
    client: { get, put } as unknown as Pick<MobileHttpClient, 'get' | 'put'>,
  }
}

describe('profileToForm', () => {
  it('响应字段收敛为表单字符串；null / 缺字段回落空串', () => {
    expect(
      profileToForm({
        userName: 'alice',
        nickName: 'Alice',
        description: 'hello',
        age: 28,
        avatar: 'https://cdn.example/a.png',
      }),
    ).toEqual({
      nickName: 'Alice',
      bio: 'hello',
      age: '28',
      avatar: 'https://cdn.example/a.png',
    })

    expect(profileToForm(null)).toEqual({ nickName: '', bio: '', age: '', avatar: '' })
    expect(
      profileToForm({
        nickName: null,
        age: null,
        description: null,
        avatar: null,
      } as unknown as Parameters<typeof profileToForm>[0]),
    ).toEqual({
      nickName: '',
      bio: '',
      age: '',
      avatar: '',
    })
  })
})

describe('parseProfileAgeInput', () => {
  it('空值 → null；范围内整数 → number；越界 / 小数 / 非数字 → 拒绝', () => {
    expect(parseProfileAgeInput('')).toEqual({ ok: true, age: null })
    expect(parseProfileAgeInput('  ')).toEqual({ ok: true, age: null })
    expect(parseProfileAgeInput(null)).toEqual({ ok: true, age: null })
    expect(parseProfileAgeInput(USER_AGE_MIN)).toEqual({ ok: true, age: USER_AGE_MIN })
    expect(parseProfileAgeInput(String(USER_AGE_MAX))).toEqual({ ok: true, age: USER_AGE_MAX })
    expect(parseProfileAgeInput(USER_AGE_MIN - 1)).toEqual({ ok: false })
    expect(parseProfileAgeInput(String(USER_AGE_MAX + 1))).toEqual({ ok: false })
    expect(parseProfileAgeInput('1.5')).toEqual({ ok: false })
    expect(parseProfileAgeInput('abc')).toEqual({ ok: false })
    expect(parseProfileAgeInput('-1')).toEqual({ ok: false })
    expect(parseProfileAgeInput('0')).toEqual({ ok: false })
    expect(parseProfileAgeInput('1e2')).toEqual({ ok: false })
  })
})

describe('validateMobileProfileForm', () => {
  const valid = {
    nickName: '  Alice  ',
    bio: '  hello  ',
    age: '28',
    avatar: 'https://cdn.example/a.png',
  }

  it('构建更新载荷：trim + 空昵称/头像落 null + age 数值', () => {
    expect(validateMobileProfileForm(valid)).toEqual({
      ok: true,
      payload: {
        nickName: 'Alice',
        description: 'hello',
        avatar: 'https://cdn.example/a.png',
        age: 28,
      },
    })
    expect(validateMobileProfileForm({ nickName: '   ', bio: ' ', age: '', avatar: '  ' })).toEqual(
      {
        ok: true,
        payload: { nickName: null, description: '', avatar: null, age: null },
      },
    )
  })

  it('年龄越界 / 昵称与简介超长 / 头像非法 → 对应字段报错', () => {
    const invalidAge = validateMobileProfileForm({ ...valid, age: '151' })
    expect(invalidAge.ok).toBe(false)
    if (!invalidAge.ok) {
      expect(invalidAge.errors.age).toContain(`${USER_AGE_MIN}-${USER_AGE_MAX}`)
    }

    const tooLong = validateMobileProfileForm({
      nickName: 'n'.repeat(USER_NICKNAME_MAX_LENGTH + 1),
      bio: 'b'.repeat(USER_DESCRIPTION_MAX_LENGTH + 1),
      age: '28',
      avatar: 'a'.repeat(USER_AVATAR_MAX_LENGTH + 1),
    })
    expect(tooLong.ok).toBe(false)
    if (!tooLong.ok) {
      expect(tooLong.errors.nickName).toBeDefined()
      expect(tooLong.errors.bio).toBeDefined()
      expect(tooLong.errors.avatar).toBeDefined()
    }

    for (const avatar of ['javascript:alert(1)', '//evil.example/x.png', 'ftp://x/y.png']) {
      const result = validateMobileProfileForm({ ...valid, avatar })
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.errors.avatar).toBeDefined()
    }

    const control = validateMobileProfileForm({ ...valid, nickName: 'bad\nname' })
    expect(control.ok).toBe(false)
    if (!control.ok) expect(control.errors.nickName).toBeDefined()
  })

  it('站内相对路径头像可接受', () => {
    expect(validateMobileProfileForm({ ...valid, avatar: '/uploads/avatar.png' })).toMatchObject({
      ok: true,
      payload: { avatar: '/uploads/avatar.png' },
    })
  })
})

describe('createProfileApi', () => {
  it('get / update 走 /system/user/me/profile 并透传载荷', async () => {
    const { client, get, put } = fakeClient()
    const profile = { userName: 'alice', nickName: 'Alice', description: '', age: 28, avatar: null }
    get.mockResolvedValue(profile)
    put.mockResolvedValue({ ...profile, nickName: 'Alicia' })

    const api = createProfileApi({ client })
    await expect(api.getProfile()).resolves.toEqual(profile)
    expect(get).toHaveBeenCalledWith({ url: SystemEndpointRoutes.USER_ME_PROFILE })

    const payload = { nickName: 'Alicia', description: 'hi', avatar: '/a.png', age: 30 }
    await expect(api.updateProfile(payload)).resolves.toMatchObject({ nickName: 'Alicia' })
    expect(put).toHaveBeenCalledWith({
      url: SystemEndpointRoutes.USER_ME_PROFILE,
      data: payload,
    })
  })

  it('错误映射：40099 → VALIDATION，40122 → CLIENT_NOT_ALLOWED，未知保留 message', async () => {
    const { client, put } = fakeClient()
    put.mockRejectedValueOnce(new FetchHttpError(40099, 'bad profile'))
    await expect(
      createProfileApi({ client }).updateProfile({
        nickName: 'x',
        description: '',
        avatar: null,
        age: null,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION', httpCode: 40099 })

    put.mockRejectedValueOnce(new FetchHttpError(40122, 'not allowed'))
    await expect(
      createProfileApi({ client }).updateProfile({
        nickName: 'x',
        description: '',
        avatar: null,
        age: null,
      }),
    ).rejects.toMatchObject({ code: 'CLIENT_NOT_ALLOWED' })
  })

  it('错误描述映射与未知原文', () => {
    expect(describeMobileProfileError(new MobileProfileError('RATE_LIMITED', 'x'))).toContain(
      '频繁',
    )
    expect(describeMobileProfileError(new Error('network down'))).toBe('network down')
    expect(toMobileProfileError(new MobileProfileError('UNAVAILABLE', 'x'))).toBeInstanceOf(
      MobileProfileError,
    )
  })
})
