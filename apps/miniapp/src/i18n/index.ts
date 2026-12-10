import type { LocaleType } from '@walnut/contract'
import type { LocaleMessages } from './messages'
import { Locale } from '@walnut/contract'
import { ref } from 'wevu'
import { getLocaleMessages } from '@/api/locale'
import { isLocaleMessages, resolveMessage } from './messages'

/**
 * 小程序端**运行期** i18n（不引第三方 i18n 包，也不把语言包编进产物）。
 *
 * 为什么不上 `@weapp-vite/i18n`：它是编译期方案（语言包必须在源码里），而本仓语言包
 * 的真源在后端 `sys_locale`（`GET /system/locale/message/{locale}`，zh_CN / en_US 各
 * 948 条）。编译期方案会让「后台改一条译文」变成「重新发版」，与 admin 的语义不一致。
 *
 * 取舍：
 *   · 启动时把当前语言与 zh_CN 兜底包拉到内存，并写 `wx.setStorageSync` 缓存；
 *   · 网络失败时读缓存，缓存也没有则 `t()` 退到调用方 fallback / key，不白屏；
 *   · `t()` 读取的是 `wevu` 的 ref，模板 / computed 中调用会自动追踪并随语言切换重渲染。
 *
 * 存储键前缀 `WALNUT_MINI_*` 是本端本地偏好，不是跨端 wire 协议，因此不放进 contract；
 * token 键反过来必须用 contract 的 `WalnutAdminConstAppTokenKey`（见 `@/api/auth-token`）。
 */

export const LOCALE_STORAGE_KEY = 'WALNUT_MINI_LOCALE'
const LOCALE_MESSAGES_CACHE_PREFIX = 'WALNUT_MINI_LOCALE_MESSAGES:'

const currentLocale = ref<LocaleType>(Locale.zh_CN)
const messages = ref<LocaleMessages>({})
const fallbackMessages = ref<LocaleMessages>({})

let initPromise: Promise<void> | null = null

/** `wx.getStorageSync` 在未初始化 / 非小程序环境（单测）下的安全包装。 */
function readStorageString(key: string): string {
  try {
    const value: unknown = wx.getStorageSync(key)
    return typeof value === 'string' ? value : ''
  } catch {
    return ''
  }
}

function writeStorage(key: string, value: string): void {
  try {
    wx.setStorageSync(key, value)
  } catch {
    // 存储满 / 只读沙箱：语言包仍可在本次会话使用，缓存失败不阻塞 UI。
  }
}

function isLocaleType(value: string): value is LocaleType {
  return value === Locale.zh_CN || value === Locale.en_US
}

function readCachedMessages(locale: LocaleType): LocaleMessages | null {
  const raw = readStorageString(`${LOCALE_MESSAGES_CACHE_PREFIX}${locale}`)
  if (!raw) return null

  try {
    const parsed: unknown = JSON.parse(raw)
    return isLocaleMessages(parsed) ? parsed : null
  } catch {
    return null
  }
}

function writeCachedMessages(locale: LocaleType, value: LocaleMessages): void {
  try {
    writeStorage(`${LOCALE_MESSAGES_CACHE_PREFIX}${locale}`, JSON.stringify(value))
  } catch {
    // JSON.stringify 对 Record<string,string|null> 不会抛；保留 symmetry，避免未来改动漏兜底。
  }
}

/**
 * 先网络、后缓存：语言包以后端为准；离线 / 后端未起时仍能展示上一次的语言。
 * 返回 `true` 表示拿到了非空语言包。
 */
async function loadMessages(locale: LocaleType, target: typeof messages): Promise<boolean> {
  try {
    const remote: unknown = await getLocaleMessages(locale)
    // 后端 wire 也按不可信输入处理：形状不对（数组 / 数字值 / null）直接丢弃，
    // 否则会把坏数据写进缓存，`t()` 的返回类型也会被弄脏。
    if (isLocaleMessages(remote) && Object.keys(remote).length > 0) {
      target.value = remote
      writeCachedMessages(locale, remote)
      return true
    }
  } catch {
    // 落到缓存分支。
  }

  const cached = readCachedMessages(locale)
  if (cached) {
    target.value = cached
    return true
  }

  target.value = {}
  return false
}

/**
 * 启动恢复（幂等）：读本地语言偏好 → 拉当前语言 + zh_CN 兜底包。
 *
 * 不 await 也不会阻塞渲染：`t()` 在语言包到达前返回调用方 fallback。
 */
export function initI18n(): Promise<void> {
  initPromise ??= (async () => {
    const stored = readStorageString(LOCALE_STORAGE_KEY)
    currentLocale.value = isLocaleType(stored) ? stored : Locale.zh_CN

    await Promise.all([
      loadMessages(currentLocale.value, messages),
      currentLocale.value === Locale.zh_CN
        ? Promise.resolve()
        : loadMessages(Locale.zh_CN, fallbackMessages),
    ])
  })()

  return initPromise
}

/**
 * 切换语言：先落偏好（即使网络失败，下次启动仍按用户选择去拉），再拉语言包。
 * 拉取失败且无缓存时清空当前语言包、走 zh_CN 兜底 / key / 调用方 fallback，
 * 不会把旧语言的译文错配到新语言下（页面也不会白屏）。
 */
export async function setLocale(locale: LocaleType): Promise<void> {
  writeStorage(LOCALE_STORAGE_KEY, locale)

  if (locale === currentLocale.value && Object.keys(messages.value).length > 0) return

  currentLocale.value = locale

  if (locale !== Locale.zh_CN && Object.keys(fallbackMessages.value).length === 0) {
    await loadMessages(Locale.zh_CN, fallbackMessages)
  }

  await loadMessages(locale, messages)
}

/**
 * 查表：`t(key, fallback)`。模板 / computed 中调用即可获得响应式更新。
 * key 建议用语言包里真实存在的条目；语言包没有的 UI 文案传 fallback 并在报告登记。
 */
export function t(key: string, fallbackText?: string): string {
  return resolveMessage(messages.value, fallbackMessages.value, key, fallbackText)
}

/** 页面消费面：`locale` / `messages` 是 ref，`t` 是查表函数。 */
export function useI18n() {
  return {
    locale: currentLocale,
    messages,
    setLocale,
    t,
  }
}
