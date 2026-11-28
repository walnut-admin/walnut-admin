import { useAppStoreLocale } from '@/store/modules/app/app-locale'

/**
 * 拉当前语言的语言包（从后端 `/system/locale/message/:locale`，落到 i18n 实例里）。
 *
 * 本仓**没有**内置语言包兜底文件（`src/locales/` 只有 i18n 实例）—— 语言包的唯一来源就是库。
 * 所以这一步失败时应用会以降级状态进页面：界面显示的是 i18n key，控制台/提示条会说清是这一步挂了。
 * 这比「一屏 loading 到底、原因只在控制台」可诊断得多（见 `bootstrap.ts` 顶部）。
 *
 * 为什么与 `./index.ts` 分开：本函数要用 locale store（store → `api/**`），而 store 侧又要 import
 * i18n 实例 —— 放在同一个模块里就是 `locales/index ↔ app-locale` 的模块级互引。i18n 实例本身
 * 保持为叶子，这个「需要 store 的加载动作」交给启动序列（唯一调用方）所在的一侧。
 */
export async function loadLocaleMessages() {
  const appStoreLocale = useAppStoreLocale()
  await appStoreLocale.onLoadMessageCache(appStoreLocale.getLocale)
}
