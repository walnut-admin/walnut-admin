import { createAsyncComponent } from '@/utils/factory/asyncComponent'

import './on-demand'

export default createAsyncComponent(() => import('./index.vue'))

export type { ICompVendorEChartsProps } from './types'
