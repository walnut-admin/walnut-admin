/**
 * CodeMirror 的**默认语言词条加载器**（与迁移前行为一致）。
 *
 * 仅中文（`zh_CN`）读取宿主 public 的 `/vendor/codeMirror/langs/zh-CN.js`，其它语言返回
 * `undefined`（组件回退 `{}`，即 CodeMirror 的英文默认文案）。
 *
 * `import.meta.glob` 是**宿主构建期宏**（Vite）：路径相对宿主项目根解析，因此第二个消费方
 * 必须自备这份 public 语言文件；路径不同或需要其它语言包时，用组件的 `phrasesLoader` prop 覆盖。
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
