export interface ICompVendorTinymceProps {
  disabled?: boolean
  height?: string
  width?: string
  /**
   * 自托管 tinymce 的脚本地址。
   *
   * 运行时脚本不打包：宿主必须自备 public 资产（admin 为 `/vendor/tinymce`，约 4.4 MB / 125 文件）。
   * 默认值是站点根相对路径；第二个消费方放在别的路径时覆盖本 prop。
   */
  scriptSrc?: string
}
