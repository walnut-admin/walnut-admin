import type { ICompUISelectProps } from './types'

import { WithValue } from '@/components/HOC/WithValue'
import RawWSelect from './index.vue'

export default WithValue<ICompUISelectProps>(RawWSelect)

export type { ICompUISelectProps } from './types'
