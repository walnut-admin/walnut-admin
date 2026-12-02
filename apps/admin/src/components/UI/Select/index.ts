import type { ICompUISelectProps } from './types'

import { WithValue } from '@walnut/hoc/WithValue'
import RawWSelect from './index.vue'

export default WithValue<ICompUISelectProps>(RawWSelect)

export type { ICompUISelectProps } from './types'
