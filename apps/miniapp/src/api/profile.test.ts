import { USER_AGE_MAX, USER_AGE_MIN } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { buildMiniAppProfileUpdate, parseProfileAgeInput } from './profile'

describe('miniapp profile 表单纯逻辑', () => {
  it('年龄：空值 → null；范围内整数 → number；越界 / 小数 / 非数字 → 拒绝', () => {
    expect(parseProfileAgeInput('')).toEqual({ ok: true, age: null })
    expect(parseProfileAgeInput('  ')).toEqual({ ok: true, age: null })
    expect(parseProfileAgeInput(USER_AGE_MIN)).toEqual({ ok: true, age: USER_AGE_MIN })
    expect(parseProfileAgeInput(String(USER_AGE_MAX))).toEqual({ ok: true, age: USER_AGE_MAX })
    expect(parseProfileAgeInput(USER_AGE_MIN - 1)).toEqual({ ok: false })
    expect(parseProfileAgeInput(String(USER_AGE_MAX + 1))).toEqual({ ok: false })
    expect(parseProfileAgeInput('1.5')).toEqual({ ok: false })
    expect(parseProfileAgeInput('abc')).toEqual({ ok: false })
    expect(parseProfileAgeInput('-1')).toEqual({ ok: false })
  })

  it('构建更新载荷：trim + 空昵称落 null；不触碰 userName 等授权字段', () => {
    expect(
      buildMiniAppProfileUpdate({ nickName: '  Alice  ', bio: '  hello  ', age: '28' }),
    ).toEqual({
      ok: true,
      payload: { nickName: 'Alice', description: 'hello', age: 28 },
    })
    expect(buildMiniAppProfileUpdate({ nickName: '   ', bio: '', age: '' })).toEqual({
      ok: true,
      payload: { nickName: null, description: '', age: null },
    })
    expect(buildMiniAppProfileUpdate({ nickName: 'x', bio: 'y', age: '999' })).toEqual({
      ok: false,
    })
  })
})
