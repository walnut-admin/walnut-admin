import type { BaseDataType } from 'easy-fns-ts'
import type { DescriptionItemProps, DescriptionsProps, TagProps, TextProps } from 'naive-ui'
import type { ICompUIDictOption } from '../DictLabel/types'
import type { ICompExtraJSONProps } from '../JSON/index'

export interface ICompUIDescTypeTag<T> extends ICompUIDescItemExtend<T, TagProps> {
  type?: 'tag'
}

export interface ICompUIDescTypeLink<T> extends ICompUIDescItemExtend<
  T,
  TextProps & {
    link?: string
    onLinkClick?: (val: BaseDataType, record?: T) => void
  }
> {
  type?: 'link'
}

export interface ICompUIDescTypeJson<T> extends ICompUIDescItemExtend<T, ICompExtraJSONProps> {
  type?: 'json'
}

export interface ICompUIDescTypeDict<T> extends ICompUIDescItemExtend<T, { dictType?: string }> {
  type?: 'dict'
}

export interface ICompUIDescItemExtend<T, P> extends DescriptionItemProps {
  key?: string
  show?: boolean
  value: BaseDataType
  copy?: boolean
  formatter?: (val: BaseDataType, record?: T) => string
  typeProps?: P
}

export type ICompUIDescriptionsItem<D = any> =
  | ICompUIDescTypeTag<D>
  | ICompUIDescTypeLink<D>
  | ICompUIDescTypeJson<D>
  | ICompUIDescTypeDict<D>

export interface ICompUIDescriptionProps extends /* @vue-ignore */ DescriptionsProps {
  items: ICompUIDescriptionsItem[]
  colon?: boolean
  /**
   * 字典项的选项表（key = `dictType`），由调用方负责取数 / 缓存。
   * 包层只按 `dictType` 查表渲染，未提供的字典项静默不渲染（与原实现无数据时一致）。
   */
  dictOptions?: Record<string, ICompUIDictOption[]>
}
