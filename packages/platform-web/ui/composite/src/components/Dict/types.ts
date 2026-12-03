import type { ICompUICheckboxProps } from '../Checkbox/index'
import type { ICompUIDictOption } from '../DictLabel/types'
import type { ICompUIRadioProps } from '../Radio/index'
import type { ICompUISelectProps } from '../Select/index'

/**
 * 字典渲染的三选一形态。
 *
 * 这里用单一接口而不是 admin 原实现里的可辨识联合：迁移后 `componentProps` 的具体类型
 * 由 `renderType` 在运行时决定，模板分支本身已有 `@vue-ignore`（与 admin 原实现同口径），
 * 而宿主薄壳把整组 props 原样透传时，联合类型会在「union prop 对 union 成员」处误报。
 */
export interface ICompUIDictProps {
  /** 字典类型：仅作为调用方的 key / 透传标识，包内不据此取数 */
  dictType?: string
  /** 渲染形态，默认 select */
  renderType?: 'select' | 'checkbox' | 'radio'
  /** 字典选项，由调用方负责获取 / 缓存 */
  options?: ICompUIDictOption[]
  /**
   * 透传给对应渲染件（WSelect / WCheckbox / WRadio）的 props。
   *
   * `valueType` 默认 `'string'`：字典选项值是 number 且表单模型也是 number 时必须显式
   * `'number'`（否则 options 与回写模型都会变成字符串）；布尔字典必须显式 `'boolean'`，
   * options 与 model 才能双向映射、回显命中。
   */
  componentProps?: ICompUISelectProps | ICompUICheckboxProps | ICompUIRadioProps
  /** 取数中的加载态（由宿主薄壳传入） */
  loading?: boolean
  /** 选项 label 的二次加工；默认 identity（之后仍走 `useUiT()` 翻译） */
  labelResolver?: (label: string, option: ICompUIDictOption) => string
}
