import type { Recordable } from 'easy-fns-ts'

/**
 * CodeMirror 语言词条加载器：按宿主当前语言码（`zh_CN` / `en_US`）返回词条表，
 * 返回 `undefined` 表示该语言没有词条（组件回退空对象，即 CodeMirror 的英文默认文案）。
 */
export type CodeMirrorPhrasesLoader = (locale: string) => Promise<Recordable | undefined>

export interface ICompVendorCodeMirrorProps {
  value: string
  placeholder?: string
  disabled?: boolean
  height?: string
  autofocus?: boolean
  /**
   * 语言词条加载器（可选）。
   *
   * 未传时组件在调用点回落到内置的 `defaultPhrasesLoader`：仅中文（`zh_CN`）用 Vite 的
   * `import.meta.glob` `/vendor/codeMirror/langs/zh-CN.js` 取词条。注意 glob 的相对根是
   * **宿主项目根**、`public/` 资产不参与匹配 —— admin 的语言文件在 `public/` 下，内置实现
   * 实际命中 0 个模块（迁移前后都显示英文）。宿主要中文词条时用本 prop 提供加载器
   * （例如自己 fetch public 文件）。
   *
   * 默认实现不经 `withDefaults`（Vue 对 `type === Function` 的 prop 不调用默认工厂），
   * 由组件内 `resolvePhrasesLoader()` 显式回落。
   */
  phrasesLoader?: CodeMirrorPhrasesLoader
}
