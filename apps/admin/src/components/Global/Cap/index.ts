import { createOptimisticAsyncComponent } from '@walnut/hoc/optimisticAsyncComponent'
import { useStoreCompCapJS } from '@/store/modules/component/comp-capjs'

const compStoreCapJS = useStoreCompCapJS()

export default createOptimisticAsyncComponent(async () => {
  await compStoreCapJS.loadCap()
  return import('./index.vue')
})
