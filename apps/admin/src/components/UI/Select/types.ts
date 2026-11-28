import type { SelectProps, TooltipProps } from 'naive-ui'

import type { WithValueProp } from '@/components/HOC/WithValue'

// TODO 000
export interface ICompUISelectProps
  extends
    /* @vue-ignore */ SelectProps,
    /* @vue-ignore */ Omit<WithValueProp, 'value' | 'multiple'> {
  tooltip?: boolean
  tooltipThreshold?: number
  tooltipProps?: TooltipProps
}
