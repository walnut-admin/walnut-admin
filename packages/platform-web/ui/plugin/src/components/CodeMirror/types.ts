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
   * 未传时组件在调用点回落到内置的 `defaultPhrasesLoader`：中文（`zh_CN`）返回包内
   * 内置词条（`./langs/zh-CN`），其它语言返回 `undefined`，组件以 `{}` 兜底。宿主需要
   * 其它语言或自有翻译平台时用本 prop 提供加载器（参数是当前语言码）。
   *
   * 默认实现不经 `withDefaults`（Vue 对 `type === Function` 的 prop 不调用默认工厂），
   * 由组件内 `resolvePhrasesLoader()` 显式回落。
   */
  phrasesLoader?: CodeMirrorPhrasesLoader
}
