/**
 * CodeMirror 的**默认语言词条加载器**（与迁移前行为一致）。
 *
 * 仅中文（`zh_CN`）尝试加载 `/vendor/codeMirror/langs/zh-CN.js`，其它语言返回 `undefined`
 * （组件回退 `{}`，即 CodeMirror 的英文默认文案）。
 *
 * **边界（迁移盘点时核实）**：`import.meta.glob` 是**宿主构建期宏**（Vite），绝对路径相对
 * **宿主项目根**解析；`public/` 下的资产不参与 glob。admin 的语言文件放在
 * `apps/admin/public/vendor/codeMirror/`，所以默认加载器实际命中 0 个模块 —— 迁移前后行为一致
 * （CodeMirror 一直显示英文文案）。宿主要中文词条时用组件的 `phrasesLoader` prop 提供
 * （例如自己 fetch public 文件），不要指望默认实现能读到 public。
 *
 * 单独成文件的原因：组件里由 `resolvePhrasesLoader()` 在调用点回落（`props.phrasesLoader ??
 * defaultPhrasesLoader`）；函数型 prop 不能交给 `withDefaults` —— Vue 对 `type === Function`
 * 的 prop 不调用默认工厂，会把工厂函数本身当成 prop 值。
 */
import type { Recordable } from 'easy-fns-ts'
import { Locale } from '@walnut/contract/i18n'

export async function defaultPhrasesLoader(locale: string): Promise<Recordable | undefined> {
  if (locale !== Locale.zh_CN) return undefined

  const modules = import.meta.glob('/vendor/codeMirror/langs/zh-CN.js')

  for (const path in modules) {
    const loader = modules[path]
    if (!loader) continue
    const res = (await loader()) as { default: Recordable }
    return res.default
  }

  return undefined
}
