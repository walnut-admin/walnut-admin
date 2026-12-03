import { createOptimisticAsyncComponent } from '@walnut/hoc/optimisticAsyncComponent'

export default createOptimisticAsyncComponent(() => import('./index.vue'))

export type { WAppFullScreenProps } from './types'
