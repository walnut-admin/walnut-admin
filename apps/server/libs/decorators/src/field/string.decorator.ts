import { applyDecorators } from '@nestjs/common'
import { ApiProperty } from '@nestjs/swagger'
import { Expose } from 'class-transformer'
import { isNumber } from 'class-validator'

import { WalnutAdminDecoratorTransformerString as WADTS } from '../transformer/base/string.transformer'
import { WalnutAdminDecoratorValidatorString as WADVS } from '../validator/base/string.validator'

/**
 * 字段装饰器 = 运行时校验 + 序列化转换 + **同一份** OpenAPI 元数据。
 *
 * C6 结构修复：`validateOptions` 的 `minLen` / `maxLen` / `pattern` 自动翻成
 * `minLength` / `maxLength` / `pattern` 写进 swagger —— 修复前两者不通，OpenAPI 里
 * 全是裸 string，admin 只能手抄约束（锁屏密码 6..64 曾同时手抄在三处）。
 *
 * 优先级：**显式传入的 `swaggerOptions` 永远赢**（spread 在派生项之后）。数组字段的
 * 长度约束由 `@nestjs/swagger` 的 `transformToArraySchemaProperty` 自动挪进 `items`，
 * 语义仍是「每个元素的长度」。
 */
export function WalnutAdminDecoratorFieldString(options: IWADStrOpt): PropertyDecorator {
  const decorators = [
    // used for list request payload sort field key
    Expose(),
    WADVS(options?.validateOptions, options?.isArray, options?.arrayOptions),
    WADTS(options?.transformOptions, options?.isArray),
  ]

  const { minLen, maxLen, pattern } = options?.validateOptions ?? {}

  decorators.unshift(
    ApiProperty({
      type: String,
      default: options?.default,
      isArray: options?.isArray,
      maxItems: options?.arrayOptions?.maxSize,
      minItems: options?.arrayOptions?.minSize,
      ...(isNumber(minLen) ? { minLength: minLen } : {}),
      ...(isNumber(maxLen) ? { maxLength: maxLen } : {}),
      // OpenAPI 的 pattern 只能是字符串：RegExp 取 source（flags 有意不进文档，
      // 运行时校验的 flags 由 validator 的 Matches 原样保留，P3-1）。
      ...(pattern === undefined
        ? {}
        : { pattern: pattern instanceof RegExp ? pattern.source : pattern }),
      ...options?.swaggerOptions,
    }),
  )

  return applyDecorators(...decorators)
}
