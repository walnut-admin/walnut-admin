import { ApiProperty } from '@nestjs/swagger'
import { Expose, plainToInstance } from 'class-transformer'
import { validateSync } from 'class-validator'
import { describe, expect, it } from 'vitest'
import { RealPartialType } from '../dto'

/**
 * `RealPartialType` 的 `requiredKeys`（契约收口 C2 / D5）：
 * list 响应行的主键必须回到 swagger 的 `required`，而**请求面**（过滤 / 写路径）
 * 的可选性必须保持 —— 两件事分别由 swagger 元数据与 class-validator 元数据承载，
 * 这里两侧一起钉。
 *
 * 两个字段都挂 `@Expose()`：`RealPartialType` 的键枚举依赖
 * `plainToInstance(PartialTypeClass, {})` 的 own keys（class-transformer 的
 * `exposeUnsetFields`），没有 Expose 元数据的字段不会出现在实例上。
 */
class SpecRowDTO {
  @Expose()
  @ApiProperty({ type: String, required: false, default: null })
  id: string

  @Expose()
  @ApiProperty({ type: String })
  name: string
}

const SpecRowPartial = RealPartialType(SpecRowDTO, { requiredKeys: ['id'] })

const PROPERTY_METADATA_KEY = 'swagger/apiModelProperties'

function propertyMetadata(target: object, key: string) {
  return Reflect.getOwnMetadata(PROPERTY_METADATA_KEY, target, key) as
    | { required?: boolean; type?: unknown }
    | undefined
}

describe('realPartialType.requiredKeys', () => {
  it('指定键回到 required: true，其余键仍是 Partial 的可选形态', () => {
    expect(propertyMetadata(SpecRowPartial.prototype as object, 'id')?.required).toBe(true)
    expect(propertyMetadata(SpecRowPartial.prototype as object, 'name')?.required).toBe(false)
  })

  it('只动 swagger 面：空实例仍通过校验（请求派生的 IsOptional 保留）', () => {
    expect(validateSync(plainToInstance(SpecRowPartial, {}))).toEqual([])
  })

  it('不传 requiredKeys 时行为与既有 Partial 完全一致（全部可选）', () => {
    const PlainPartial = RealPartialType(SpecRowDTO)

    expect(propertyMetadata(PlainPartial.prototype as object, 'id')?.required).toBe(false)
    expect(validateSync(plainToInstance(PlainPartial, {}))).toEqual([])
  })
})
