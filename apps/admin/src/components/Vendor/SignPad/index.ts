import { createOptimisticAsyncComponent } from '@walnut/hoc/optimisticAsyncComponent'

export * from './types'

export default createOptimisticAsyncComponent(() => import('./index.vue'))
