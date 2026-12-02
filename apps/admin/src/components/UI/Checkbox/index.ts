import type { ICompUICheckboxProps } from './types'

import { WithValue } from '@walnut/hoc/WithValue'
import RawWCheckBox from './index.vue'

export default WithValue<ICompUICheckboxProps>(RawWCheckBox)

export type { ICompUICheckboxProps } from './types'
