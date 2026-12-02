import type { Fn } from '@walnut/types/universal'
import type { ICompUIButtonProps } from '@walnut/ui/components/Button/index'
import type { PopconfirmProps } from 'naive-ui'

// TODO 000
export interface ICompUIButtonConfirmProps extends /* @vue-ignore */ PopconfirmProps {
  confirmMsg?: string
  buttonProps?: ICompUIButtonProps
  onConfirm?: Fn
}
