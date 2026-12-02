/**
 * 百度地图 WebGL 的运行时全局声明。
 *
 * 脚本由组件在首次打开时按 `ak` 动态加载（`https://api.map.baidu.com/api?type=webgl`），
 * 没有 npm 包提供类型，原实现放在 admin 的 `types/window.d.ts`；随组件迁入包内，
 * 第二个消费方只要用到本组件就自动获得同一份声明。
 */
declare global {
  interface Window {
    BMapGL: any
    __onBMapLoaded?: () => void
    BMAP_ANCHOR_TOP_LEFT: number
  }
}

/** 地图初始中心点（经纬度）；与原 geo store 的 `getLng` / `getLat` 同口径。 */
export interface IWCompVendorLocationPickerCenter {
  lng: number
  lat: number
}

export interface IWCompVendorLocationPickerProps {
  /**
   * 百度地图 AK（浏览器端密钥）。
   *
   * 由宿主注入（admin 的 demo 从 `app-key` store 取，对应 `getBaiduKeyAPI` 的返回值）。
   * 包内不再读宿主 store，也不在组件加载时请求宿主 API。
   */
  ak: string
  /**
   * 地图初始中心点；默认 `{ lng: 0, lat: 0 }`（与原 geo store 的默认值一致）。
   * 宿主通常注入 `app-geo-ip` store 的 `getLng` / `getLat`。
   */
  defaultCenter?: IWCompVendorLocationPickerCenter
  value?: string
  height?: string
  width?: string
}
