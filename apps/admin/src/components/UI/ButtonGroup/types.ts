import type { ButtonGroupProps } from 'naive-ui'
import type { ICompUIButtonProps } from '../Button'

// TODO 000
export interface ICompUIButtonGroupProps extends /* @vue-ignore */ ButtonGroupProps {
  groups: ICompUIButtonProps[]
}
