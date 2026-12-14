/**
 * i18n 的**纯逻辑**导入面：查表与语言包形状判定已下沉到 `@walnut/utils/i18n-messages`
 * （platform-any，零 wevu / wx 依赖）。
 *
 * 本端只保留「怎么拿语言包」——启动拉取、`wx.setStorageSync` 缓存、失败兜底（`@/i18n/index`）；
 * 解析顺序（当前语言 → zh_CN → 调用方 fallback → key）是跨客户端共用的语义，不在 app 内复制。
 * 本文件保留为 app 内导入面，调用方不需要感知实现位置。
 */
export type { LocaleMessages } from '@walnut/utils/i18n-messages'
export { isLocaleMessages, resolveMessage } from '@walnut/utils/i18n-messages'
