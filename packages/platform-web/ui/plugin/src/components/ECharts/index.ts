import { createOptimisticAsyncComponent } from '@walnut/hoc/optimisticAsyncComponent'

import './on-demand'

export default createOptimisticAsyncComponent(() => import('./index.vue'))

export type { ICompVendorEChartsProps } from './types'
