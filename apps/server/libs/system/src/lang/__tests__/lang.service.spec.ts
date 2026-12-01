import type { LocaleType } from '@walnut/contract'
import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'
import { describe, expect, it } from 'vitest'
import { SysLocaleSharedService } from '../../locale/shared/locale.shared.service'
import { SysLangService } from '../lang.service'

/**
 * `SysLangService.triggerCacheRefresh(oldLang)`（P2-17 通道）的单测。
 *
 * C10-2 / D9 把 `lang` 收口到 contract Locale 后，「创建全新语言」与「update 改代号」
 * 两条业务入口实际不可达（seed 恒有 zh_CN / en_US，uq_lang + CHECK 双拦），但方法仍被
 * create / update 调用（任何 update 都会走到），是 locale 白名单与消息缓存的唯一重算通道。
 * 这里用假 repo / 假 cache + **真实** `SysLocaleSharedService` 钉住它做的事：
 * - 清 `SYS_LANG_LIST_PUBLIC`（public 响应缓存）；
 * - 带 oldLang 时清旧代号的 `SYS_LOCALE_MESSAGES` 键（旧键不会被 findAll 覆盖到）；
 * - 重算 `SYS_LANG_ID_LIST` 与当前全部语言的 `SYS_LOCALE_MESSAGES` 键。
 *
 * 真实 Redis / DB 行为由 `lang.api-spec.ts` 的 HTTP 用例覆盖；本文件只锁方法契约。
 */
class FakeCacheService {
  readonly deleted: string[] = []
  readonly sets: Array<{ key: string; value: unknown }> = []

  async del(key: string) {
    this.deleted.push(key)
  }

  async set(key: string, value: unknown) {
    this.sets.push({ key, value })
  }

  async get() {
    return null
  }
}

const LANGS = [
  { id: 'lang-zh', lang: 'zh_CN' },
  { id: 'lang-en', lang: 'en_US' },
]

const messageCacheKey = (lang: string) =>
  `${WalnutAdminConstAppCacheKeys.SYS_LOCALE_MESSAGES}:${lang.replace('-', '_').toUpperCase()}`

function createHarness() {
  const cache = new FakeCacheService()
  const langRepoService = {
    findAll: async () => LANGS,
    findMessagesByLang: async (lang: LocaleType) => ({
      data: { [`greeting.${lang}`]: `hello ${lang}` },
    }),
    findByIdWithLocaleCounts: async () => ({}),
  }
  const localeShared = new SysLocaleSharedService(
    {} as never,
    langRepoService as never,
    cache as never,
  )
  const service = new SysLangService(
    {} as never,
    langRepoService as never,
    localeShared,
    cache as never,
  )
  const trigger = async (oldLang?: string) =>
    (
      service as unknown as { triggerCacheRefresh: (old?: string) => Promise<void> }
    ).triggerCacheRefresh(oldLang)

  return { cache, trigger }
}

describe('lang service triggerCacheRefresh：lang 变更后的缓存重算通道', () => {
  it('带 oldLang：清 public + 旧代号 messages 键，重算 ID 白名单与两种语言的消息缓存', async () => {
    const { cache, trigger } = createHarness()

    await trigger('zh_CN')

    expect(cache.deleted).toEqual([
      WalnutAdminConstAppCacheKeys.SYS_LANG_LIST_PUBLIC,
      messageCacheKey('zh_CN'),
    ])

    expect(cache.sets).toHaveLength(3)
    expect(cache.sets).toEqual(
      expect.arrayContaining([
        { key: WalnutAdminConstAppCacheKeys.SYS_LANG_ID_LIST, value: ['lang-zh', 'lang-en'] },
        { key: messageCacheKey('zh_CN'), value: { 'greeting.zh_CN': 'hello zh_CN' } },
        { key: messageCacheKey('en_US'), value: { 'greeting.en_US': 'hello en_US' } },
      ]),
    )
  })

  it('不带 oldLang：不清 messages 键，仍重算 ID 白名单与两种语言的消息缓存', async () => {
    const { cache, trigger } = createHarness()

    await trigger()

    expect(cache.deleted).toEqual([WalnutAdminConstAppCacheKeys.SYS_LANG_LIST_PUBLIC])
    expect(cache.sets.map((entry) => entry.key).sort()).toEqual(
      [
        WalnutAdminConstAppCacheKeys.SYS_LANG_ID_LIST,
        messageCacheKey('en_US'),
        messageCacheKey('zh_CN'),
      ].sort(),
    )
  })
})
