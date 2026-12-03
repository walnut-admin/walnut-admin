export { default } from './index.vue'

export interface WCompExtraAbsImageInst {
  onGetBlobURL: () => string | undefined
  onGetBase64: () => Promise<string>
  onGetBlob: () => Blob | undefined
}
