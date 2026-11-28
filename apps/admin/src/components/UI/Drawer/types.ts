import type { DrawerProps } from 'naive-ui'

// TODO 000
export interface ICompUIDrawerProps extends /* @vue-ignore */ DrawerProps {
  closable?: boolean
  title?: string
  loading?: boolean
  helpMessage?: string
  defaultButton?: boolean
  showInContent?: boolean
  beforeClose?: () => Promise<boolean>
}
