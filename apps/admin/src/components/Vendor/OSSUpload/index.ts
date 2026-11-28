import { createAsyncComponent } from '@/utils/factory/asyncComponent'
import { AliOSSClient } from './client'

export default createAsyncComponent(async () => {
  await AliOSSClient.instance.getConfig()
  return import('./index.vue')
})

export type { ICompVendorOSSUploadProps } from './types'
