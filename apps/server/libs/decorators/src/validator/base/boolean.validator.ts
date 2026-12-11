import { applyDecorators } from '@nestjs/common'
import { IsBoolean, IsNotEmpty, IsOptional } from 'class-validator'

import { WalnutAdminDecoratorValidatorArray } from '../common/array.validator'

const defaultOptions = (): IWADVBoolOpt => ({})

export function WalnutAdminDecoratorValidatorBoolean(
  options?: IWADVBoolOpt,
  isArray?: boolean,
  arrayOptions?: IWalnutAdminDecoratorArrayOptions,
): PropertyDecorator {
  const { optional } = Object.assign(defaultOptions(), options)

  // optional 只是「缺省即放行」：`IsOptional` 对 null/undefined 短路本字段其余校验，
  // 显式传入的值仍要按布尔校验。swagger 侧由 field/boolean.decorator.ts 同源翻成
  // required: false —— 见 boolean.d.ts 的注释。
  let decorators = [IsBoolean({ each: isArray }), IsNotEmpty({ each: isArray })]

  if (optional === true) {
    decorators = [IsOptional(), ...decorators]
  }

  if (isArray) {
    decorators = WalnutAdminDecoratorValidatorArray(decorators, arrayOptions)
  }

  return applyDecorators(...decorators)
}
