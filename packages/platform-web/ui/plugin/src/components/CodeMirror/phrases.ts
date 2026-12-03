/**
 * CodeMirror 的**默认语言词条加载器**。
 *
 * 词条表内置在包内（`./langs/zh-CN`）：仅中文（`zh_CN`）返回该对象，其它语言返回
 * `undefined`（组件回退 `{}`，即 CodeMirror 的英文默认文案）。宿主需要别的语言或
 * 自有翻译平台时，用组件的 `phrasesLoader` prop 覆盖默认实现。
 *
 * 单独成文件的原因：组件里由 `resolvePhrasesLoader()` 在调用点回落（`props.phrasesLoader ??
 * defaultPhrasesLoader`）；函数型 prop 不能交给 `withDefaults` —— Vue 对 `type === Function`
 * 的 prop 不调用默认工厂，会把工厂函数本身当成 prop 值。
 */
import type { Recordable } from 'easy-fns-ts'
import { Locale } from '@walnut/contract/i18n'

export async function defaultPhrasesLoader(locale: string): Promise<Recordable | undefined> {
  if (locale !== Locale.zh_CN) return undefined

  const res = await import('./langs/zh-CN')
  return res.default
}
