import type { RadioGroupProps, RadioProps } from 'naive-ui'

import type { WithValueProp } from '@/components/HOC/WithValue'

// TODO 000
export interface ICompUIRadioProps
  extends
    /* @vue-ignore */ RadioGroupProps,
    /* @vue-ignore */ Omit<WithValueProp, 'value' | 'multiple'> {
  options?: RadioProps[]
  button?: boolean
}
