import type { TransformOptions } from 'class-transformer'
import { applyDecorators } from '@nestjs/common'
import { Transform, TransformationType } from 'class-transformer'
import isNil from 'lodash/isNil.js'

function defaultReqOpt(): IWADTBoolReqOpt {
  return {
    stringBoolean: true,
  }
}

function defaultResOpt(): IWADTBoolResOpt {
  return {
    stringBoolean: true,
  }
}

export function WalnutAdminDecoratorTransformerBoolean(
  options?: IWADTBoolOpt,
  isArray?: boolean,
): PropertyDecorator {
  const decorators: PropertyDecorator[] = []

  const reqOptions = Object.assign(defaultReqOpt(), options?.req ?? {})
  const resOptions = Object.assign(defaultResOpt(), options?.res ?? {})

  if (resOptions.stringBoolean || reqOptions.stringBoolean) {
    decorators.push(
      WalnutAdminDecoratorTransformStringBooleanInternal(isArray, {
        toClassOnly: reqOptions.stringBoolean,
        toPlainOnly: resOptions.stringBoolean,
      }),
    )
  }

  return applyDecorators(...decorators)
}

function transformBooleanString(v: string) {
  switch (v) {
    case 'true':
      return true
    case 'false':
      return false
    default:
      return v
  }
}

// Internal version for use within this file only
function WalnutAdminDecoratorTransformStringBooleanInternal(
  isArray: boolean = false,
  options: TransformOptions = {},
): PropertyDecorator {
  return Transform(
    ({ value, type }: { value: string | null | undefined; type: TransformationType }) => {
      // PATCH 三态：请求方向保留 undefined（否则缺省字段被物化成 null，无法区分「没传/清空」）；
      // 响应方向保持旧行为 undefined → null。不能看 options.toClassOnly/toPlainOnly（两者默认都 true）。
      if (value === undefined) {
        return type === TransformationType.CLASS_TO_PLAIN ? null : undefined
      }

      if (isNil(value)) {
        return null
      }

      if (isArray && Array.isArray(value)) {
        return value.map((v: string) => transformBooleanString(v))
      }

      return transformBooleanString(value)
    },
    options,
  )
}
