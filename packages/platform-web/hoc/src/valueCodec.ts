/**
 * 值语义 codec：`valueType` 的类型转换 + 分隔符序列化的纯函数实现。
 *
 * ## 它是什么
 *
 * 从 `WithValue` HOC 里抽出的**无组件依赖**的值转换逻辑。两个方向：
 * - {@link decodeTypedValue}：入向（消费方 / 表单模型 → 控件期望值）；
 * - {@link encodeTypedValue}：出向（控件值 → 表单模型）。
 *
 * 组件（`@walnut/ui-composite` 的 Radio / Checkbox / Select）用
 * `defineModel('value', { get, set })` 直接接本模块处理 `valueType` / `multiple`，不再经过
 * HOC 包装层 —— 这样 `value` 是组件自己的 model，模板里的 `v-model:value` 与 attrs 透传都
 * 不会绕过它。
 *
 * 分隔符序列化（`'1,2'` ⇄ `['1','2']`）描述的是**表单模型形态**，不是控件能力：组件不再收
 * `valueSeparator` prop，Form 层改用 {@link createSeparatorCodec} 生成 `formProp.codec`
 * （ADR-0038 追记）。`TypedValueOptions.valueSeparator` 保留在组件边界内供 codec 复用。
 *
 * ## 与旧 `WithValue` 的差异（都是有意修的 bug）
 *
 * - 布尔数组：旧 HOC 的 `transformBoolean(val)` 收到数组时原样返回（`'true'` / `'false'`
 *   没被转成 JS 布尔）；本模块逐项映射。
 * - `valueSeparator` + 单选：旧 HOC 的出向无条件 `val.join(separator)`，标量（字符串）没有
 *   `join` 会直接抛错；本模块只对数组 join。
 *
 * ## 出向的 string / number 标量为什么不重新 coerce
 *
 * 控件回传的标量**就是选项值的类型**，而选项值通常已经是表单模型的既有类型。旧 HOC 的
 * `emit('update:value', val)` 对 string / number 也是原样透传。强行 `String()` 会把
 * `valueType` 默认 `'string'` 的数值选项下拉（如角色表单的 `dataScope`，选项 1..6、
 * 模型是 number）写回成字符串，服务端 `IsIn([1..6])` 严格比较会拒收 —— 这是改造前后
 * 必须保持一致的运行时行为。布尔是 wire 协议（字典 `'true'` / `'false'`），必须映射。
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
 * - `multiple` + `valueSeparator` 的字符串 → 按分隔符 split 后逐项转换；
 * - 其余标量 → 直接转换。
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
 * - 布尔标量 → 字典 wire 协议映射；
 * - string / number 标量 → 原样返回（理由见文件头注释）。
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
 * - `decode`（模型 → 控件）：字符串按分隔符 split；已是数组 / 非字符串模型原样返回；
 * - `encode`（控件 → 模型）：数组按分隔符 join；非数组原样返回；
 * - 空值（`null` / `undefined` / `''` / `NaN`）两个方向都归一为 `null`；
 *   空数组 join 得 `''`（与旧组件内 `encodeTypedValue` 的清空行为一致）。
 *
 * 供 Form 的 `formProp.codec` 使用：模型是 `'1,2'` 还是 `['1','2']` 只有 schema 知道，
 * 组件不再收 separator（ADR-0038 追记）。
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
