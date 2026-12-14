/**
 * 值语义 codec：`valueType` 的类型转换 + 分隔符序列化的纯函数实现。
 *
 * ## 它是什么
 *
 * 从 `WithValue` HOC 里抽出的**无组件依赖**的值转换逻辑。两个方向：
 * - {@link decodeTypedValue}：入向（消费方 / 表单模型 → 控件期望值）；
 * - {@link encodeTypedValue}：出向（控件值 → 表单模型）。
 *
 */

import { DictBooleanValueConst } from '@walnut/contract'

/** 控件值语义：表单模型与控件期望值之间的类型转换方式 */
export type TypedValueType = 'string' | 'number' | 'boolean'

/** {@link decodeTypedValue} / {@link encodeTypedValue} 的公共选项（来自组件 props） */
export interface TypedValueOptions {
  valueType?: TypedValueType
  valueSeparator?: string
  multiple?: boolean
}

/** 空值统一归一为 `null`（`0` / `false` 不是空值） */
function isEmptyValue(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    value === '' ||
    (typeof value === 'number' && Number.isNaN(value))
  )
}

/**
 * 单值转换：
 * - `number` → `Number()`；
 * - `boolean` → 字典布尔值协议（`'true'` / `'false'` ⇄ JS 布尔），其余原样；
 * - `string` → `String()`。
 */
export function coerceScalar(value: any, type: TypedValueType): any {
  if (type === 'number') return Number(value)

  if (type === 'boolean') {
    if (value === DictBooleanValueConst.TRUE) return true
    if (value === DictBooleanValueConst.FALSE) return false
    return value
  }

  return String(value)
}

/**
 * 入向：表单模型 → 控件期望值。
 *
 * - 空值（`null` / `undefined` / `''` / `NaN`）→ `null`；
 * - 数组 → 逐项 {@link coerceScalar}（`multiple` 无 `valueSeparator` 的常态）；
 */
export function decodeTypedValue(value: any, opts: TypedValueOptions = {}): any {
  if (isEmptyValue(value)) return null

  const { valueType = 'string', valueSeparator, multiple } = opts

  if (Array.isArray(value)) return value.map((item) => coerceScalar(item, valueType))

  if (multiple && valueSeparator) {
    return String(value)
      .split(valueSeparator)
      .map((item) => coerceScalar(item, valueType))
  }

  return coerceScalar(value, valueType)
}

/**
 * 出向：控件值 → 表单模型。
 *
 * - 空值 → `null`；
 * - 数组 → 逐项 {@link coerceScalar}，有 `valueSeparator` 时 join（`multiple` 的字符串模型）；
 */
export function encodeTypedValue(value: any, opts: TypedValueOptions = {}): any {
  if (isEmptyValue(value)) return null

  const { valueType = 'string', valueSeparator } = opts

  if (Array.isArray(value)) {
    const items = value.map((item) => coerceScalar(item, valueType))
    return valueSeparator ? items.join(valueSeparator) : items
  }

  return valueType === 'boolean' ? coerceScalar(value, valueType) : value
}

/**
 * 字段级 codec 的结构类型：`decode` 模型 → 控件，`encode` 控件 → 模型。
 *
 * 与 admin Form 的 `FieldCodec` **结构兼容**（那边两个成员都是可选的，本类型两个都必填，
 * 因此本类型的值可直接赋给 `FieldCodec`）。hoc 不依赖 admin，故在包内单独声明。
 */
export interface SeparatorCodec {
  decode: (modelValue: any) => any
  encode: (controlValue: any) => any
}

/**
 * 创建 **表单模型序列化** 用的分隔符 codec：只做 string ⇄ array 的 split / join，
 * 不做 `valueType` 类型强转（类型语义仍归组件的 `valueType` / `TypedValueOptions`，
 * 两层可叠加且幂等）。
 *
 */
export function createSeparatorCodec(separator: string): SeparatorCodec {
  return {
    decode(modelValue: any) {
      if (isEmptyValue(modelValue)) return null
      if (Array.isArray(modelValue)) return modelValue
      if (typeof modelValue !== 'string') return modelValue
      return modelValue.split(separator)
    },
    encode(controlValue: any) {
      if (isEmptyValue(controlValue)) return null
      if (Array.isArray(controlValue)) return controlValue.join(separator)
      return controlValue
    },
  }
}
