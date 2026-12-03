/**
 * 阿里云 STS 临时凭证的形状（与 admin 的 `getAliSTSTokenAPI` 返回的
 * `SharedAliOSSDTO` 对齐：accessKeyId / accessKeySecret / stsToken / region / bucket）。
 */
export interface ICompVendorOSSUploadStsToken {
  accessKeyId: string
  accessKeySecret: string
  stsToken: string
  region: string
  bucket: string
}

/**
 * STS 凭证 provider：宿主注入（admin 传 `getAliSTSTokenAPI`）。
 *
 * 包入口（`index.ts`）**不调用**它；组件在 `onMounted` 里通过
 * `AliOSSClient.instance.setStsProvider()` 绑定并立即 `await getConfig()`
 * （挂载即取，不是首次上传 / 取 client 时才请求）。
 */
export type ICompVendorOSSUploadStsProvider = () => Promise<ICompVendorOSSUploadStsToken>

export interface ICompVendorOSSUploadProps {
  /** 宿主注入的 STS provider（包入口不再调宿主 API）。 */
  stsProvider: ICompVendorOSSUploadStsProvider
  region?: string
  bucket?: string
  folder?: string
  image?: boolean
  disabled?: boolean
  download?: boolean
  remove?: boolean
  preview?: boolean
  max?: number
  accept?: string
  // KB
  size?: number
  // KB, file size to decide whether to use multipart upload
  crossoverSize?: number
}
