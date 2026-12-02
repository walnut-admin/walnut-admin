import { createOptimisticAsyncComponent } from '@walnut/hoc/optimisticAsyncComponent'

export default createOptimisticAsyncComponent(() => import('./index.vue'))

export type { ICompVendorCodeMirrorMergeProps } from './types'
