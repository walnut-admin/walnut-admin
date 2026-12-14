import { applyDecorators } from '@nestjs/common'
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { Expose } from 'class-transformer'

import { WalnutAdminDecoratorTransformerBoolean as WADTB } from '../transformer/base/boolean.transformer'
import { WalnutAdminDecoratorValidatorBoolean as WADVB } from '../validator/base/boolean.validator'

export function WalnutAdminDecoratorFieldBoolean(options: IWADBoolOpt): PropertyDecorator {
  const decorators = [
    // used for list request payload sort field key
    Expose(),
    WADVB(options?.validateOptions, options?.isArray, options?.arrayOptions),
    WADTB(options?.transformOptions, options?.isArray),
  ]

  // 可选性只有一个真源：`validateOptions.optional`（运行时「缺省即跳过校验」）⇒
  // schema 也必须说「可以不传」。与 field/number.decorator.ts 同款形态。
  const apiPropertyDecorator =
    options?.validateOptions?.optional === true ? ApiPropertyOptional : ApiProperty

  decorators.unshift(
    apiPropertyDecorator({
      type: Boolean,
      default: options?.default,
      isArray: options?.isArray,
      maxItems: options?.arrayOptions?.maxSize,
      minItems: options?.arrayOptions?.minSize,
      ...options?.swaggerOptions,
    }),
  )

  return applyDecorators(...decorators)
}
