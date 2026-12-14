import type { ApiPropertyOptions } from '@nestjs/swagger'

import { ClientType } from '@walnut/contract'
import { instanceToPlain, plainToInstance } from 'class-transformer'
import { validateSync } from 'class-validator'
import { describe, expect, it } from 'vitest'

import { WalnutAdminDecoratorFieldBoolean } from '../boolean.decorator'
import { WalnutAdminDecoratorFieldEnum } from '../enum.decorator'
import { WalnutAdminDecoratorFieldNumber } from '../number.decorator'
import { WalnutAdminDecoratorFieldString } from '../string.decorator'

/**
 * C6 契约派生门禁：field 装饰器必须把 `validateOptions` 的约束**同源**写进 OpenAPI 元数据，且显式 `swaggerOptions` 永远胜出。
 * 断言直接读 `@nestjs/swagger` 的元数据（`swagger/apiModelProperties`，写在类原型上），而不是走 schema 工厂（DTO 类 → schema）：工厂会混入类型推断与缺省值，读不出「派生到底有没有发生」。
 * 另一组用例用真实 `validateSync` 钉 pattern 的运行期行为 —— 尤其 RegExp 的 flags（`i`）必须在 `Matches` 侧保留：曾因只取 `pattern.source` 被静默丢弃。
 */

const SWAGGER_MODEL_PROPERTIES_KEY = 'swagger/apiModelProperties'

function swaggerMeta(prototype: object, property: string): ApiPropertyOptions {
  return Reflect.getMetadata(
    SWAGGER_MODEL_PROPERTIES_KEY,
    prototype,
    property,
  ) as ApiPropertyOptions
}

function validateValue(DTO: new () => object, value: unknown) {
  return validateSync(Object.assign(new DTO(), { value }))
}

// ---------------------------------------------------------------- 纯 derive：string

class StringConstraintsDTO {
  @WalnutAdminDecoratorFieldString({
    validateOptions: { minLen: 2, maxLen: 8, pattern: '^[a-z]+$' },
  })
  value: string
}

class StringWithoutConstraintsDTO {
  @WalnutAdminDecoratorFieldString({})
  value: string
}

// ---------------------------------------------------------------- 纯 derive：number

class NumberConstraintsDTO {
  @WalnutAdminDecoratorFieldNumber({
    validateOptions: { min: 1, max: 9 },
  })
  value: number
}

class NumberWithoutConstraintsDTO {
  @WalnutAdminDecoratorFieldNumber({})
  value: number
}

// ---------------------------------------------------------------- 显式 swaggerOptions 胜出

class StringExplicitSwaggerDTO {
  @WalnutAdminDecoratorFieldString({
    validateOptions: { minLen: 8, maxLen: 64, pattern: '^[a-z]+$' },
    swaggerOptions: { minLength: 5, maxLength: 32, pattern: '^[0-9]+$' },
  })
  value: string
}

class NumberExplicitSwaggerDTO {
  @WalnutAdminDecoratorFieldNumber({
    validateOptions: { min: 1, max: 9 },
    swaggerOptions: { minimum: 0, maximum: 10 },
  })
  value: number
}

// ---------------------------------------------------------------- pattern 的三种形态

class StringPatternDTO {
  @WalnutAdminDecoratorFieldString({
    validateOptions: { pattern: '^[a-z]+$' },
  })
  value: string
}

class RegExpPatternDTO {
  @WalnutAdminDecoratorFieldString({
    validateOptions: { pattern: /^abc$/ },
  })
  value: string
}

class RegexpWithFlagsPatternDTO {
  @WalnutAdminDecoratorFieldString({
    validateOptions: { pattern: /^abc$/i },
  })
  value: string
}

describe('field 装饰器约束派生（C6）：swagger 元数据', () => {
  it('string：minLen / maxLen / pattern 派生为 minLength / maxLength / pattern', () => {
    const meta = swaggerMeta(StringConstraintsDTO.prototype, 'value')

    expect(meta.minLength).toBe(2)
    expect(meta.maxLength).toBe(8)
    expect(meta.pattern).toBe('^[a-z]+$')
  })

  it('string：未传的约束不落 schema 键', () => {
    const meta = swaggerMeta(StringWithoutConstraintsDTO.prototype, 'value')

    expect(meta.minLength).toBeUndefined()
    expect(meta.maxLength).toBeUndefined()
    expect(meta.pattern).toBeUndefined()
  })

  it('number：min / max 派生为 minimum / maximum', () => {
    const meta = swaggerMeta(NumberConstraintsDTO.prototype, 'value')

    expect(meta.minimum).toBe(1)
    expect(meta.maximum).toBe(9)
  })

  it('number：未传 min / max 时不落 schema（validator 的安全边界不是约束声明）', () => {
    const meta = swaggerMeta(NumberWithoutConstraintsDTO.prototype, 'value')

    expect(meta.minimum).toBeUndefined()
    expect(meta.maximum).toBeUndefined()
  })

  it('string：显式 swaggerOptions 覆盖派生值（minLen 8 → minLength 5，pattern 同理）', () => {
    const meta = swaggerMeta(StringExplicitSwaggerDTO.prototype, 'value')

    expect(meta.minLength).toBe(5)
    expect(meta.maxLength).toBe(32)
    expect(meta.pattern).toBe('^[0-9]+$')
  })

  it('number：显式 swaggerOptions 覆盖派生值（min 1 → minimum 0）', () => {
    const meta = swaggerMeta(NumberExplicitSwaggerDTO.prototype, 'value')

    expect(meta.minimum).toBe(0)
    expect(meta.maximum).toBe(10)
  })
})

// ---------------------------------------------------------------- optional（收口）
// 请求 DTO 的可选性只有一个真源：`validateOptions.optional`（缺省跳过校验），
// 同一开关同步 schema 的 required: false（ApiPropertyOptional）。

class OptionalBooleanDTO {
  @WalnutAdminDecoratorFieldBoolean({ validateOptions: { optional: true } })
  value: boolean
}

class RequiredBooleanDTO {
  @WalnutAdminDecoratorFieldBoolean({})
  value: boolean
}

class OptionalEnumDTO {
  @WalnutAdminDecoratorFieldEnum(() => ClientType, {
    validateOptions: { optional: true },
  })
  value: string
}

class RequiredEnumDTO {
  @WalnutAdminDecoratorFieldEnum(() => ClientType, {})
  value: string
}

describe('field 装饰器 optional 语义（boolean / enum）', () => {
  it('boolean optional：缺省放行、显式值仍按布尔校验', () => {
    expect(validateSync(new OptionalBooleanDTO())).toHaveLength(0)
    expect(validateValue(OptionalBooleanDTO, true)).toHaveLength(0)
    expect(validateValue(OptionalBooleanDTO, 'true')).toHaveLength(1)
  })

  it('boolean 缺省 optional：缺省即拒绝（不可选字段不能被静默跳过）', () => {
    expect(validateSync(new RequiredBooleanDTO())).toHaveLength(1)
  })

  it('enum optional：缺省放行、显式值仍按枚举校验', () => {
    expect(validateSync(new OptionalEnumDTO())).toHaveLength(0)
    expect(validateValue(OptionalEnumDTO, ClientType.MINIAPP)).toHaveLength(0)
    expect(validateValue(OptionalEnumDTO, 'smart-fridge')).toHaveLength(1)
  })

  it('enum 缺省 optional：缺省即拒绝', () => {
    expect(validateSync(new RequiredEnumDTO())).toHaveLength(1)
  })

  it('optional 同步 schema：required=false（与运行时「可以不传」同源）', () => {
    expect(swaggerMeta(OptionalBooleanDTO.prototype, 'value').required).toBe(false)
    expect(swaggerMeta(RequiredBooleanDTO.prototype, 'value').required).not.toBe(false)
    expect(swaggerMeta(OptionalEnumDTO.prototype, 'value').required).toBe(false)
    expect(swaggerMeta(RequiredEnumDTO.prototype, 'value').required).not.toBe(false)
  })

  /**
   * PATCH 三态：请求方向缺省键必须保持 `undefined`（不能物化成 null），
   * 否则服务端无法区分「没传」与「显式清空」；响应方向仍把 undefined 写成 null。
   */
  it('boolean 请求变换保留 undefined（PATCH 三态），响应变换仍归一为 null', () => {
    const omitted = plainToInstance(OptionalBooleanDTO, {}, { exposeUnsetFields: false })
    expect(omitted.value).toBeUndefined()

    const explicitNull = plainToInstance(
      OptionalBooleanDTO,
      { value: null },
      { exposeUnsetFields: false },
    )
    expect(explicitNull.value).toBeNull()

    expect(plainToInstance(OptionalBooleanDTO, { value: 'false' }).value).toBe(false)

    expect(instanceToPlain(new OptionalBooleanDTO()).value).toBeNull()
  })
})

describe('field 装饰器 pattern 校验行为（Matches）', () => {
  it('string 形态：命中放行、不命中拒绝', () => {
    expect(validateValue(StringPatternDTO, 'abc')).toHaveLength(0)
    expect(validateValue(StringPatternDTO, 'ABC')).toHaveLength(1)
  })

  it('正则形态（RegExp，无 flags）：命中放行、大小写不符拒绝', () => {
    expect(validateValue(RegExpPatternDTO, 'abc')).toHaveLength(0)
    expect(validateValue(RegExpPatternDTO, 'ABC')).toHaveLength(1)
  })

  it('正则形态带 flags：i 在运行时保留（P3-1），swagger 侧仍只留 source', () => {
    // flags 保留的证据：无 flags 的同款正则拒绝 'ABC'，带 i 的放行
    expect(validateValue(RegexpWithFlagsPatternDTO, 'ABC')).toHaveLength(0)
    expect(validateValue(RegexpWithFlagsPatternDTO, 'abc')).toHaveLength(0)
    expect(validateValue(RegexpWithFlagsPatternDTO, 'abd')).toHaveLength(1)

    // OpenAPI 的 pattern 只能是字符串：flags 有意不进文档
    expect(swaggerMeta(RegexpWithFlagsPatternDTO.prototype, 'value').pattern).toBe('^abc$')
  })
})
