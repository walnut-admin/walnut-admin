import type { App } from 'vue'
import type { I18n, Locale } from 'vue-i18n'
import { createI18n, useI18n } from 'vue-i18n'

/**
 * i18n 实例本体（**叶子模块**：不 import 任何 store）。
 *
 * 「装 i18n」是同步、不会失败的一步，与「拉语言包」分开，是启动容错设计的一半
 * （另一半见 `src/App/src/bootstrap.ts`）：「装 i18n」是进页面的前提（组件里 `useI18n()` 要用），
 * 而「拿语言包」是一次网络请求 —— 后者失败不该把整个应用挡在 splash 上（空库时它就是会 500）。
 *
 * 语言包的加载动作在 `./load.ts`：它要用 locale store，而 store 侧要 import 本模块的 i18n 实例 ——
 * 两者放进同一个模块就是 `locales/index ↔ app-locale` 的模块级互引。
 */
const i18n = createI18n({
  legacy: false,
  locale: {} as Locale,
  messages: {},
})

/**
 * 装 i18n 本体（同步、不会失败）。
 */
export function installI18n(app: App) {
  app.use(i18n)
}

export const AppI18n = (): I18n<
  Record<string, unknown>,
  Record<string, unknown>,
  Record<string, unknown>,
  Locale,
  false
> => i18n

export const useAppI18n = () => useI18n()
