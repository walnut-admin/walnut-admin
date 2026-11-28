import type { ICompUIRadioProps } from './types'

import { WithValue } from '@/components/HOC/WithValue'
import RawWRadio from './index.vue'

export default WithValue<ICompUIRadioProps>(RawWRadio)

export type { ICompUIRadioProps } from './types'
