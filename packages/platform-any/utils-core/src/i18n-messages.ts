/**
 * 语言包（`Record<key, 译文>`）的**平台无关查表与形状判定**。
 *
 * 语言包真源仍在各端后端通道（本仓是 `GET /system/locale/message/{locale}`，`sys_locale`
 * 表），本模块只负责「拿到一份语言包之后怎么查」：
 *   · `resolveMessage` 的解析顺序 = 当前语言 → zh_CN 兜底 → 调用方 fallback → key 本身；
 *   · `isLocaleMessages` 供缓存读取时丢弃被手改坏的形状（数组 / 数字值 / null）。
 *
 * 本模块不 import wevu / wx / 任何存储 API：小程序与未来的其他客户端（mobile-app 等）
 * 各自保留自己的加载 / 缓存层，查表语义共用这一份。
 */

/** 语言包消息映射：message key → 译文（server 侧 nullable 的列）。 */
export type LocaleMessages = Record<string, string | null>

/**
 * 解析顺序（与需求口径一致）：
 *   1. 当前语言命中且为非空字符串；
 *   2. zh_CN 语言包（英文缺 key 时的兜底）；
 *   3. 调用方给的 fallback 文案（页面在语言包尚未加载时使用）；
 *   4. key 本身（最终兜底，便于在页面上发现漏翻）。
 *
 * 空字符串按「缺失」处理：后端 nullable 列 / 空译文不应把 UI 变成空白。
 */
export function resolveMessage(
  messages: LocaleMessages | null | undefined,
  fallbackMessages: LocaleMessages | null | undefined,
  key: string,
  fallbackText?: string,
): string {
  const primary = messages?.[key]
  if (typeof primary === 'string' && primary.length > 0) return primary

  const fallback = fallbackMessages?.[key]
  if (typeof fallback === 'string' && fallback.length > 0) return fallback

  if (typeof fallbackText === 'string' && fallbackText.length > 0) return fallbackText

  return key
}

/**
 * 语言包形状判定（缓存读取用）：只接受 `Record<string, string | null>`。
 *
 * 缓存来自各端本地存储（仍按不可信输入处理）：被手改成数组 / 数字值 / null 时直接丢弃，
 * 重新走网络，不让坏缓存把 `t()` 的返回类型弄脏。
 */
export function isLocaleMessages(value: unknown): value is LocaleMessages {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false

  return Object.values(value as Record<string, unknown>).every(
    (entry) => entry === null || typeof entry === 'string',
  )
}
