import { applyDecorators } from '@nestjs/common'
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { Expose } from 'class-transformer'
import { isNumber } from 'class-validator'

import { WalnutAdminDecoratorTransformerString as WADTS } from '../transformer/base/string.transformer'
import { WalnutAdminDecoratorValidatorString as WADVS } from '../validator/base/string.validator'

/**
 * 字段装饰器 = 运行时校验 + 序列化转换 + **同一份** OpenAPI 元数据：`minLen` / `maxLen` /
 * `pattern` 自动翻成 swagger 的 `minLength` / `maxLength` / `pattern`（数组字段挪进 `items`）；
 * 显式 `swaggerOptions` 永远赢；可选性以 `validateOptions.optional` 为唯一真源。
 * LINK: apps/docs/src/zh-CN/content/backend/dto.md
 */
export function WalnutAdminDecoratorFieldString(options: IWADStrOpt): PropertyDecorator {
  const decorators = [
    // used for list request payload sort field key
    Expose(),
    WADVS(options?.validateOptions, options?.isArray, options?.arrayOptions),
    WADTS(options?.transformOptions, options?.isArray),
  ]

  const { minLen, maxLen, pattern } = options?.validateOptions ?? {}

  const apiPropertyDecorator =
    options?.validateOptions?.optional === true ? ApiPropertyOptional : ApiProperty

  decorators.unshift(
    apiPropertyDecorator({
      type: String,
      default: options?.default,
      isArray: options?.isArray,
      maxItems: options?.arrayOptions?.maxSize,
      minItems: options?.arrayOptions?.minSize,
      ...(isNumber(minLen) ? { minLength: minLen } : {}),
      ...(isNumber(maxLen) ? { maxLength: maxLen } : {}),
      // OpenAPI 的 pattern 只能是字符串：RegExp 取 source（flags 有意不进文档，
      // 运行时校验的 flags 由 validator 的 Matches 原样保留）。
      ...(pattern === undefined
        ? {}
        : { pattern: pattern instanceof RegExp ? pattern.source : pattern }),
      ...options?.swaggerOptions,
    }),
  )

  return applyDecorators(...decorators)
}
