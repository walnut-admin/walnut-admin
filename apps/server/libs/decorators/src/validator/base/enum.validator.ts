import { applyDecorators } from '@nestjs/common'
import { IsEnum, IsNotEmpty, IsOptional, ValidateIf } from 'class-validator'

import { WalnutAdminDecoratorValidatorArray } from '../common/array.validator'

const defaultOptions = (): IWADVEnumOpt => ({})

export function WalnutAdminDecoratorValidatorEnum<TEnum>(
  getEnum: () => TEnum,
  options?: IWADVEnumOpt,
  isArray?: boolean,
  arrayOptions?: IWalnutAdminDecoratorArrayOptions,
): PropertyDecorator {
  const enumValue = getEnum()
  const { allowFalseValue, optional } = Object.assign(defaultOptions(), options)

  // optional：缺省即放行（IsOptional 短路本字段其余校验）；swagger 侧由
  // field/enum.decorator.ts 同源翻成 required: false。
  // 契约允许 `false` 时（SortOrder 的"该列不排序"，contract/pagination.ts:8），
  // `false` 跳过本字段全部校验；其余值仍走枚举 + 非空。
  const gate: PropertyDecorator[] = []
  if (optional === true) {
    gate.push(IsOptional())
  } else if (allowFalseValue === true) {
    gate.push(ValidateIf((_object, value) => value !== false))
  }

  let decorators = [
    ...gate,
    IsEnum(enumValue as object, { each: isArray }),
    IsNotEmpty({ each: isArray }),
  ]

  if (isArray) {
    decorators = WalnutAdminDecoratorValidatorArray(decorators, arrayOptions)
  }

  return applyDecorators(...decorators)
}
