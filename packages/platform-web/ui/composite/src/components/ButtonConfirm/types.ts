import type { Fn } from '@walnut/types/universal'
import type { ICompUIButtonProps } from '@walnut/ui/components/Button/index'
import type { PopconfirmProps } from 'naive-ui'

// TODO 000
export interface ICompUIButtonConfirmProps extends /* @vue-ignore */ PopconfirmProps {
  /**
   * 确认文案：可以是 i18n key，也可以是调用方已经翻译好的纯文本。
   *
   * 包层不再写模板 `$t`，渲染时交给 `useUiT()` 座位解析 —— 宿主未提供翻译时回退到原字符串。
   */
  confirmMsg?: string
  buttonProps?: ICompUIButtonProps
  onConfirm?: Fn
}
