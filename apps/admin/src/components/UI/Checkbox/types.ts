import type { CheckboxProps } from 'naive-ui'

import type { WithValueProp } from '@/components/HOC/WithValue'

// TODO 000
export interface ICompUICheckboxProps
  extends /* @vue-ignore */ CheckboxProps, /* @vue-ignore */ Omit<WithValueProp, 'value'> {
  options: CheckboxProps[]
}
