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
   * 默认实现与迁移前一致：仅中文（`zh_CN`）从宿主 public 的
   * `/vendor/codeMirror/langs/zh-CN.js` 取词条（Vite 的 `import.meta.glob` 构建期宏，
   * 路径相对宿主项目根）。宿主没有这份 public 资产、放在别处或要接其它语言包时，
   * 用本 prop 覆盖。
   */
  phrasesLoader?: CodeMirrorPhrasesLoader
}
