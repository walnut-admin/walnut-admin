import type { IconProps } from '@iconify/vue'
import type { AllowedComponentProps } from 'vue'

export interface ICompUIIconProps extends IconProps, AllowedComponentProps {
  /**
   * 统一尺寸（px）：优先于 `IconProps` 的 `width` / `height`。
   *
   * 原 admin 版读 `user-preference.getFontSize` 做 px→rem；base 层不依赖宿主 store
   * （UI 层级架构计划 §3.2 的解耦方式），改为显式 prop。不传时按
   * `width → height → 16` 兜底。
   */
  size?: number
}
