import type { BaseDataType } from 'easy-fns-ts'
import type { TagProps } from 'naive-ui'

/**
 * 字典选项的展示契约（包层不感知字典数据源）。
 *
 * `label` 既可以是 i18n key（admin 的字典数据就是 `dict.*` key），也可以是纯文本；
 * 组件统一走 `useUiT()` 座位翻译，未命中时回退到 label 本身，因此两种形态都安全。
 */
export interface ICompUIDictOption {
  label: string
  value: BaseDataType
  tagType?: TagProps['type']
}

export interface ICompUIDictLabelProps {
  /** 字典选项，由调用方负责获取 / 缓存 */
  options?: ICompUIDictOption[]
  /** 待展示的字典值 */
  dictValue?: BaseDataType
  /** 选项未声明 tagType 时的默认 tag 类型；不传则按纯文本渲染 */
  tagType?: TagProps['type']
}
