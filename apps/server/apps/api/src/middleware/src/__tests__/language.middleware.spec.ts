import type { ConfigService } from '@nestjs/config'
import type { LocaleType } from '@walnut/contract'
import type { I18nService } from 'nestjs-i18n'
import { describe, expect, it, vi } from 'vitest'
import { LanguageMiddleware } from '../language.middleware'

/**
 * `req.language`（OTP / 欢迎邮件语言来源）契约：`Accept-Language` 经共享 `resolveAcceptLanguage`
 * 归一到 loader 目录名（BCP47 / 下划线 / 大小写 / q 权重）；无效值回落 `app.i18n.fallback`；
 * `X-Language` 显式覆盖仍优先。邮件实际渲染见 `apps/api/src/i18n/__tests__/language.email.request.spec.ts`。
 */

const SUPPORTED = ['en_US', 'zh_CN'] as const
const FALLBACK: LocaleType = 'en_US'

function createMiddleware(
  fallback: LocaleType = FALLBACK,
  supported: readonly string[] = SUPPORTED,
) {
  const get = vi.fn((key: string) => (key === 'app.i18n.fallback' ? fallback : undefined))
  const getSupportedLanguages = vi.fn(() => [...supported])
  const middleware = new LanguageMiddleware(
    { get } as unknown as ConfigService,
    { getSupportedLanguages } as unknown as I18nService,
  )

  return { middleware, get, getSupportedLanguages }
}

function resolveLanguage(
  headers: Record<string, string | string[] | undefined>,
  options: { fallback?: LocaleType; supported?: readonly string[] } = {},
) {
  const { middleware, get, getSupportedLanguages } = createMiddleware(
    options.fallback,
    options.supported,
  )
  const request = { headers } as unknown as IWalnutAdminExpressRequest
  const next = vi.fn()

  middleware.use(request, {} as IWalnutAdminExpressResponse, next)

  return { language: request.language, next, get, getSupportedLanguages }
}

describe('languageMiddleware：Accept-Language 复用共享 resolver 归一', () => {
  it.each([
    ['zh-CN', 'zh_CN'],
    ['ZH-cn', 'zh_CN'],
    ['zh-Hans-CN', 'zh_CN'],
    ['zh-CN,zh;q=0.9,en;q=0.8', 'zh_CN'],
    ['zh_CN', 'zh_CN'],
    ['en-US', 'en_US'],
    ['EN-us', 'en_US'],
    ['en-US,en;q=0.9', 'en_US'],
    ['en_US', 'en_US'],
    ['en', 'en_US'],
    ['zh', 'zh_CN'],
  ])('%s → %s', (header, expected) => {
    const { language, next } = resolveLanguage({ 'accept-language': header })

    expect(language).toBe(expected)
    expect(next).toHaveBeenCalledOnce()
  })

  it('q 权重高者优先；无 q 项默认 1；同 q 保持头内顺序', () => {
    expect(resolveLanguage({ 'accept-language': 'zh-CN;q=0.5,en-US;q=0.9' }).language).toBe('en_US')
    expect(resolveLanguage({ 'accept-language': 'en-US;q=0.4,zh-CN;q=0.8' }).language).toBe('zh_CN')
    expect(resolveLanguage({ 'accept-language': 'en;q=0.8,zh;q=0.8' }).language).toBe('en_US')
    expect(resolveLanguage({ 'accept-language': 'zh-CN;q=0,en;q=0.5' }).language).toBe('en_US')
  })

  it('多值头（string[]）按序等价逗号拼接', () => {
    expect(resolveLanguage({ 'accept-language': ['zh-CN;q=0.5', 'en-US;q=0.9'] }).language).toBe(
      'en_US',
    )
    expect(resolveLanguage({ 'accept-language': ['en-US;q=0.4', 'zh-CN;q=0.8'] }).language).toBe(
      'zh_CN',
    )
  })

  it.each([
    'fr-FR,fr;q=0.9',
    'ja',
    '*',
    ';;;',
    'zh-CN;q=2',
    'zh-CN;q=0',
    'zh-CN;q=0.0,en-US;q=0.000',
    '',
  ])('无效 / 不支持 / 不可接受 %j → 回落 app.i18n.fallback', (header) => {
    expect(resolveLanguage({ 'accept-language': header }).language).toBe(FALLBACK)
  })

  it('无 Accept-Language → 回落 app.i18n.fallback；fallback 取自 config（不硬编码）', () => {
    const { language, get } = resolveLanguage({})

    expect(language).toBe(FALLBACK)
    expect(get).toHaveBeenCalledWith('app.i18n.fallback')

    expect(resolveLanguage({}, { fallback: 'zh_CN' }).language).toBe('zh_CN')
    expect(resolveLanguage({ 'accept-language': 'fr-FR' }, { fallback: 'zh_CN' }).language).toBe(
      'zh_CN',
    )
  })

  it('supported 取自 I18nService（与 WalnutAcceptLanguageResolver 同源）：不在 supported 的 locale 不命中', () => {
    const { language, getSupportedLanguages } = resolveLanguage(
      { 'accept-language': 'zh-CN' },
      { supported: ['en_US'] },
    )

    expect(language).toBe(FALLBACK)
    expect(getSupportedLanguages).toHaveBeenCalledOnce()
  })
})

describe('languageMiddleware：X-Language 显式覆盖仍优先（admin 路径不回归）', () => {
  it('显式 X-Language 压过 Accept-Language（无论 Accept-Language 指向哪种语言）', () => {
    expect(resolveLanguage({ 'x-language': 'en_US', 'accept-language': 'zh-CN' }).language).toBe(
      'en_US',
    )
    expect(resolveLanguage({ 'x-language': 'zh_CN', 'accept-language': 'en-US' }).language).toBe(
      'zh_CN',
    )
  })

  it('express 未小写化时 PascalCase 的 X-Language 也能命中（两种键名都读）', () => {
    expect(resolveLanguage({ 'X-Language': 'zh_CN', 'accept-language': 'en-US' }).language).toBe(
      'zh_CN',
    )
  })

  it('x-language 为空串时按缺省处理，回落到归一后的 Accept-Language', () => {
    expect(resolveLanguage({ 'x-language': '', 'accept-language': 'zh-CN' }).language).toBe('zh_CN')
  })

  it('仅 X-Language、无 Accept-Language 时原样保留 contract 枚举值', () => {
    expect(resolveLanguage({ 'x-language': 'zh_CN' }).language).toBe('zh_CN')
    expect(resolveLanguage({ 'x-language': 'en_US' }).language).toBe('en_US')
  })
})
