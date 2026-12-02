import type { ValueOfAppConstTransitionName } from '../../const/transition'

export type ICompExtraTransitionMode = 'in-out' | 'out-in'

export interface ICompExtraTransitionProps {
  transitionName?: ValueOfAppConstTransitionName
  mode?: ICompExtraTransitionMode
  group?: boolean
  appear?: boolean
  duration?: number
}
