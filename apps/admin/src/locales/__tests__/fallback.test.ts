import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  interpolateFallbackMessage,
  pickLocaleFallback,
  resolveAppFallbackText,
  useAppFallbackI18n,
} from '../fallback'

const i18nMocks = vi.hoisted(() => ({
  translate: vi.fn(
    (key: string, params?: Record<string, unknown>) => `${key}:${JSON.stringify(params ?? {})}`,
  ),
  exists: vi.fn((key: string) => key === 'seeded.key'),
  locale: { value: 'en_US' },
}))

vi.mock('@/locales/index', () => ({
  useAppI18n: () => ({
    t: i18nMocks.translate,
    te: i18nMocks.exists,
    locale: i18nMocks.locale,
  }),
}))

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
  beforeEach(() => {
    i18nMocks.translate.mockClear()
    i18nMocks.exists.mockClear()
    i18nMocks.locale.value = 'en_US'
  })

  it('seed 命中时调用 t(key, params) 并返回翻译结果（含无 params 路径）', () => {
    const { tr } = useAppFallbackI18n()

    expect(tr('seeded.key', '中', 'En', { revoked: 2 })).toBe('seeded.key:{"revoked":2}')
    expect(i18nMocks.translate).toHaveBeenLastCalledWith('seeded.key', { revoked: 2 })

    expect(tr('seeded.key', '中', 'En')).toBe('seeded.key:{}')
    expect(i18nMocks.translate).toHaveBeenLastCalledWith('seeded.key')
  })

  it('seed 未命中时按当前语言兜底并插值，不调用 t', () => {
    i18nMocks.locale.value = 'zh_CN'
    const { tr } = useAppFallbackI18n()

    expect(
      tr('missing.key', '已撤销 {revoked} 个会话', 'Revoked {revoked} session(s)', { revoked: 3 }),
    ).toBe('已撤销 3 个会话')
    expect(i18nMocks.translate).not.toHaveBeenCalled()

    i18nMocks.locale.value = 'en_US'
    expect(
      tr('missing.key', '已撤销 {revoked} 个会话', 'Revoked {revoked} session(s)', { revoked: 3 }),
    ).toBe('Revoked 3 session(s)')
  })
})
