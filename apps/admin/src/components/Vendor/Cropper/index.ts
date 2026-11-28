import { createAsyncComponent } from '@/utils/factory/asyncComponent'

export default createAsyncComponent(() => import('./index.vue'))

export type { ICompVendorCropperProps, WCropperInst } from './types'
