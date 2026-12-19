import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, h } from 'vue'
import { AppI18n, installI18n } from '@/locales/index'
import {
  interpolateFallbackMessage,
  pickLocaleFallback,
  resolveAppFallbackText,
  useAppFallbackI18n,
} from '../fallback'

describe('fallback i18n 兜底与插值（REV-CLIENT-02）', () => {
  it('interpolateFallbackMessage 替换命名参数，缺失/空值保留占位符', () => {
    expect(interpolateFallbackMessage('已撤销 {revoked} 个会话', { revoked: 3 })).toBe(
      '已撤销 3 个会话',
    )
    expect(interpolateFallbackMessage('{a}-{b}', { a: 0, b: '' })).toBe('0-')
    expect(interpolateFallbackMessage('{a}-{b}', { a: 1 })).toBe('1-{b}')
    expect(interpolateFallbackMessage('{a}-{b}', { a: null, b: undefined })).toBe('{a}-{b}')
    expect(interpolateFallbackMessage('no placeholders', { a: 1 })).toBe('no placeholders')
    expect(interpolateFallbackMessage('{a}', undefined)).toBe('{a}')
  })

  it('pickLocaleFallback 按语言前缀选择 zh/en', () => {
    expect(pickLocaleFallback('zh_CN', '中文', 'English')).toBe('中文')
    expect(pickLocaleFallback('zh-CN', '中文', 'English')).toBe('中文')
    expect(pickLocaleFallback('en_US', '中文', 'English')).toBe('English')
    expect(pickLocaleFallback(undefined, '中文', 'English')).toBe('English')
    expect(pickLocaleFallback('fr_FR', '中文', 'English')).toBe('English')
  })

  it('key 已入库时走 i18n 翻译并传 params（不再使用本地兜底）', () => {
    const translate = vi.fn(() => '已撤销 5 个会话')
    const result = resolveAppFallbackText({
      hasKey: true,
      translate,
      locale: 'en_US',
      zh_CN: '本地中文',
      en_US: 'Local English',
      params: { revoked: 5 },
    })

    expect(result).toBe('已撤销 5 个会话')
    expect(translate).toHaveBeenCalledTimes(1)
  })

  it('key 未入库时按语言使用兜底并插值参数', () => {
    const translate = vi.fn(() => 'unused')

    expect(
      resolveAppFallbackText({
        hasKey: false,
        translate,
        locale: 'zh_CN',
        zh_CN: '已撤销 {revoked} 个会话',
        en_US: 'Revoked {revoked} session(s)',
        params: { revoked: 7 },
      }),
    ).toBe('已撤销 7 个会话')

    expect(
      resolveAppFallbackText({
        hasKey: false,
        translate,
        locale: 'en_US',
        zh_CN: '已撤销 {revoked} 个会话',
        en_US: 'Revoked {revoked} session(s)',
        params: { revoked: 7 },
      }),
    ).toBe('Revoked 7 session(s)')

    expect(translate).not.toHaveBeenCalled()
  })
})

describe('useAppFallbackI18n().tr 参数传递', () => {
  // AppI18n() 是模块级单例：isolate:false 下改完 locale / messages 必须还原，
  // 否则会泄漏到同一 worker 后续测试文件（tr 命中假 key / 语言错乱）。
  const i18n = AppI18n()
  const originalLocale = i18n.global.locale.value
  const originalMessages = JSON.parse(JSON.stringify(i18n.global.messages.value)) as Record<
    string,
    unknown
  >

  afterEach(() => {
    for (const locale of Object.keys(i18n.global.messages.value)) {
      if (!(locale in originalMessages)) {
        i18n.global.setLocaleMessage(locale, {})
      }
    }
    for (const [locale, messages] of Object.entries(originalMessages)) {
      i18n.global.setLocaleMessage(locale, messages as Record<string, never>)
    }
    i18n.global.locale.value = originalLocale
  })

  /**
   * 真实 vue-i18n 实例 + setup 上下文（不 mock 共享的 @/locales/index —— 共享 vitest 预设
   * `isolate:false` 下，其他测试先求值过该模块时 vi.mock 不会生效，测试顺序一变就红）。
   */
  function runTr<T>(
    locale: 'zh_CN' | 'en_US',
    fn: (tr: ReturnType<typeof useAppFallbackI18n>['tr']) => T,
  ): T {
    const i18n = AppI18n()
    i18n.global.locale.value = locale
    i18n.global.setLocaleMessage(locale, {
      seeded: { key: '已翻译 {revoked} 条' },
    })

    let result!: T
    const Root = {
      setup() {
        const { tr } = useAppFallbackI18n()
        result = fn(tr)
        return () => h('div')
      },
    }
    const app = createApp(Root)
    installI18n(app)
    app.mount(document.createElement('div'))
    app.unmount()
    return result
  }

  it('seed 命中时走 i18n 翻译并传 params（含无 params 路径）', () => {
    const outputs = runTr('en_US', (tr) => [
      tr('seeded.key', '中', 'En', { revoked: 2 }),
      tr('seeded.key', '中', 'En'),
    ])

    expect(outputs[0]).toBe('已翻译 2 条')
    expect(outputs[1]).not.toContain('seeded.key')
  })

  it('seed 未命中时按当前语言兜底并插值', () => {
    const zh = runTr('zh_CN', (tr) =>
      tr('missing.key', '已撤销 {revoked} 个会话', 'Revoked {revoked} session(s)', { revoked: 3 }),
    )
    const en = runTr('en_US', (tr) =>
      tr('missing.key', '已撤销 {revoked} 个会话', 'Revoked {revoked} session(s)', { revoked: 3 }),
    )

    expect(zh).toBe('已撤销 3 个会话')
    expect(en).toBe('Revoked 3 session(s)')
  })

  it('translate 仍被纯函数路径正确消费（无 params 时原样返回模板）', () => {
    const translate = vi.fn(() => '已撤销 5 个会话')
    expect(
      resolveAppFallbackText({
        hasKey: true,
        translate,
        locale: 'en_US',
        zh_CN: '本地中文',
        en_US: 'Local English',
        params: { revoked: 5 },
      }),
    ).toBe('已撤销 5 个会话')
    expect(translate).toHaveBeenCalledTimes(1)
  })
})
