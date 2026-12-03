import { createOptimisticAsyncComponent } from '@walnut/hoc/optimisticAsyncComponent'

// 入口只做组件懒加载，**不调宿主 API**：STS 凭证由消费方经 `stsProvider` prop 注入，
// 组件在 `onMounted` 里绑定 provider 并立即 `await getConfig()` 取 token（挂载即取，
// 迁移前是入口先 `getConfig()` 再 import）。
export default createOptimisticAsyncComponent(() => import('./index.vue'))

export type {
  ICompVendorOSSUploadProps,
  ICompVendorOSSUploadStsProvider,
  ICompVendorOSSUploadStsToken,
} from './types'
