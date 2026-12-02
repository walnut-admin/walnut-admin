import type { ICompUIButtonProps } from '@walnut/ui/components/Button/index'
import type { ButtonGroupProps } from 'naive-ui'

// TODO 000
export interface ICompUIButtonGroupProps extends /* @vue-ignore */ ButtonGroupProps {
  groups: ICompUIButtonProps[]
}
