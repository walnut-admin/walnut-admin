import type { ICompUICheckboxProps } from './types'

import { WithValue } from '@/components/HOC/WithValue'
import RawWCheckBox from './index.vue'

export default WithValue<ICompUICheckboxProps>(RawWCheckBox)

export type { ICompUICheckboxProps } from './types'
