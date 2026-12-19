import {
  USER_AGE_MAX,
  USER_AGE_MIN,
  USER_AVATAR_MAX_LENGTH,
  USER_DESCRIPTION_MAX_LENGTH,
  USER_NICKNAME_MAX_LENGTH,
} from '@walnut/contract'
import { plainToInstance } from 'class-transformer'
import { validateSync } from 'class-validator'
import { describe, expect, it } from 'vitest'
import { SysUserMeDTOUpdateProfileRequest } from '../user.me.dto'

/**
 * 个人页改性别（admin `views/me/tabs/basic.vue` + `Business:Dict`）提交的是**字符串**：字典 `gbt_sex` 的值列是字符串（`sys_dict_data.value` text），组件把选项 value 原样写回 `formData.gender`；而 DTO 的 gender 是数值枚举（`SysUserGenderConst` 0/1/2/9）。
 * 修法（C13 收口）：DTO 侧宽进 —— `@Transform` 把数字字符串转成数值，`IsEnum` 仍按数值校验（`'3'` 依旧 40099）。本 spec 用与全局 ValidationPipe 相同的口径（`transform: true` + `exposeUnsetFields: false`）钉住入参形态。
 */
function parse(body: Record<string, unknown>) {
  return plainToInstance(SysUserMeDTOUpdateProfileRequest, body, {
    exposeUnsetFields: false,
  }) as unknown as Record<string, unknown>
}

/** 与 ValidationPipe 的 exceptionFactory 口径一致：所有约束都被收集，这里只看 gender 的 */
function genderConstraints(body: Record<string, unknown>) {
  const error = validateSync(parse(body)).find((e) => e.property === 'gender')
  return Object.keys(error?.constraints ?? {})
}

const required = { nickName: 'nick' }

describe('me profile DTO / userName 不可自助修改', () => {
  it('提交 userName → whitelist + forbidNonWhitelisted 拒绝（40099）', () => {
    const errors = validateSync(parse({ ...required, userName: 'renamed-self' }) as never, {
      whitelist: true,
      forbidNonWhitelisted: true,
    }) as Array<{ property?: string }>

    expect(errors.some((error) => error.property === 'userName')).toBe(true)
  })

  it('nickName 仍是必填（新 DTO 只 pick nickName）', () => {
    const errors = validateSync(parse({}) as never)
    expect(errors.some((error) => error.property === 'nickName')).toBe(true)
  })
})

describe('me profile DTO / gender：字符串数字宽进、数值枚举严收', () => {
  it(`字符串 '1' 转换为数值 1 并放行（字典 gbt_sex 的实际提交形态）`, () => {
    const instance = parse({ ...required, gender: '1' })

    expect(instance.gender).toBe(1)
    expect(genderConstraints({ ...required, gender: '1' })).toEqual([])
  })

  it(`字符串 '0' 转换为数值 0（falsy 的枚举值不能被吞掉）`, () => {
    const instance = parse({ ...required, gender: '0' })

    expect(instance.gender).toBe(0)
    expect(genderConstraints({ ...required, gender: '0' })).toEqual([])
  })

  it('数值 1 原样放行（int-spec 既有的数值提交不回退）', () => {
    const instance = parse({ ...required, gender: 1 })

    expect(instance.gender).toBe(1)
    expect(genderConstraints({ ...required, gender: 1 })).toEqual([])
  })

  it(`非法字符串 '3' 仍被数值枚举拒绝（40099 的 isEnum 约束）`, () => {
    expect(genderConstraints({ ...required, gender: '3' })).toContain('isEnum')
  })

  it('非数字字符串同样被拒（宽进只认数字字符串）', () => {
    expect(genderConstraints({ ...required, gender: 'male' })).toContain('isEnum')
  })

  it('未提交 gender 不落键（空值保持原样，不物化成 null / NaN）', () => {
    const instance = parse(required)

    expect(Object.hasOwn(instance, 'gender')).toBe(false)
    expect(instance.gender).toBeUndefined()
    expect(genderConstraints(required)).toEqual([])
  })

  it('显式 null 原样保留（不静默改写），由 service 层按 NOT NULL 语义拒绝 40000', () => {
    const instance = parse({ ...required, gender: null })

    expect(Object.hasOwn(instance, 'gender')).toBe(true)
    expect(instance.gender).toBeNull()
    // DTO 负责「字符串数字宽进 / 枚举严收」；null 是否可清空取决于真实列可空性，
    // gender 列为 NOT NULL —— service 层统一返回受控 40000（不触发 DB 500）。
    expect(genderConstraints({ ...required, gender: null })).toEqual([])
  })
})

function propertyInvalid(body: Record<string, unknown>, property: string): boolean {
  return validateSync(parse(body)).some((error) => error.property === property)
}

describe('me profile DTO / age 与展示字段边界', () => {
  it('nickName 缺键拒绝；显式 null 清空允许；未提交的可选字段保持 undefined（不物化 null）', () => {
    expect(propertyInvalid({}, 'nickName')).toBe(true)

    const nullNick = parse({ nickName: null })
    expect(nullNick.nickName).toBeNull()
    expect(validateSync(parse({ nickName: null }))).toEqual([])

    const missingOptional = parse(required)
    expect(missingOptional.description).toBeUndefined()
    expect(missingOptional.avatar).toBeUndefined()
    expect(missingOptional.age).toBeUndefined()
  })

  it('age 接受契约范围内的整数（含边界 1 / 150）与 null；越界 / 小数 / 字符串拒绝', () => {
    for (const age of [USER_AGE_MIN, 28, USER_AGE_MAX, null]) {
      expect(propertyInvalid({ ...required, age }, 'age'), `age=${String(age)}`).toBe(false)
    }
    for (const age of [USER_AGE_MIN - 1, USER_AGE_MAX + 1, 1.5, '30']) {
      expect(propertyInvalid({ ...required, age }, 'age'), `age=${String(age)}`).toBe(true)
    }
  })

  it('字符串最大长度边界：等于上限放行，超 1 字符拒绝；avatar URL 校验由服务层兜底', () => {
    expect(
      propertyInvalid(
        {
          nickName: 'n'.repeat(USER_NICKNAME_MAX_LENGTH),
          description: 'd'.repeat(USER_DESCRIPTION_MAX_LENGTH),
          avatar: 'a'.repeat(USER_AVATAR_MAX_LENGTH),
        },
        'nickName',
      ),
    ).toBe(false)
    expect(
      validateSync(
        parse({
          nickName: 'n'.repeat(USER_NICKNAME_MAX_LENGTH),
          description: 'd'.repeat(USER_DESCRIPTION_MAX_LENGTH),
          avatar: 'a'.repeat(USER_AVATAR_MAX_LENGTH),
        }),
      ),
    ).toEqual([])
    expect(
      propertyInvalid(
        { ...required, nickName: 'n'.repeat(USER_NICKNAME_MAX_LENGTH + 1) },
        'nickName',
      ),
    ).toBe(true)
    expect(
      propertyInvalid(
        { ...required, description: 'd'.repeat(USER_DESCRIPTION_MAX_LENGTH + 1) },
        'description',
      ),
    ).toBe(true)
    expect(
      propertyInvalid({ ...required, avatar: 'a'.repeat(USER_AVATAR_MAX_LENGTH + 1) }, 'avatar'),
    ).toBe(true)
  })
})
