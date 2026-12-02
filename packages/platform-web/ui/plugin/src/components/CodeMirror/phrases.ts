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
 * 单独成文件的原因：`withDefaults` 的默认值在 `<script setup>` 编译期被提升，不能引用同文件
 * 里本地声明的变量（Vue 编译器会报 `defineProps() cannot reference locally declared variables`）；
 * import 进来的绑定不受这条限制。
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
