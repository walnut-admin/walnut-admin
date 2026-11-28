export interface WCropperInst {
  onRefresh: () => void
  onGetCropperBlob: () => Promise<Blob>
}

export interface ICompVendorCropperProps {
  alt?: string
  disabled?: boolean
  center?: boolean
}
