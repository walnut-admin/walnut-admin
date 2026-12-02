import type { ICompUIRadioProps } from './types'

import { WithValue } from '@walnut/hoc/WithValue'
import RawWRadio from './index.vue'

export default WithValue<ICompUIRadioProps>(RawWRadio)

export type { ICompUIRadioProps } from './types'
