import { createOptimisticAsyncComponent } from '@walnut/hoc/optimisticAsyncComponent'
import { AliOSSClient } from './client'

export default createOptimisticAsyncComponent(async () => {
  await AliOSSClient.instance.getConfig()
  return import('./index.vue')
})

export type { ICompVendorOSSUploadProps } from './types'
