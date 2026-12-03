import type {
  DropdownDividerOption,
  DropdownGroupOption,
  DropdownOption,
  DropdownRenderOption,
} from 'naive-ui'

/**
 * admin 侧的 naive-ui 派生类型。
 *
 * `DropdownMixedOption` 只存在于 naive-ui 的 `es/lib` 私有路径（`dropdown/src/interface`），
 * 根入口没有导出它。这里按它自己的定义重组，既保留类型语义，又不把私有路径写进 admin —
 * 门禁 `naive-private-path`（`pnpm walnut lint:ui-layers`）会拦 `naive-ui/(es|lib)/`。
 */
export type DropdownMixedOption =
  | DropdownOption
  | DropdownGroupOption
  | DropdownDividerOption
  | DropdownRenderOption
