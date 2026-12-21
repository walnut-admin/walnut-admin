import type { ExecutionContext } from '@nestjs/common'
import { HeaderResolver, QueryResolver } from 'nestjs-i18n'
import { describe, expect, it } from 'vitest'
import {
  parseLanguageTag,
  resolveAcceptLanguage,
  WalnutAcceptLanguageResolver,
} from '../accept-language.resolver'
import { createAppI18nResolvers } from '../i18n.module'

/**
 * `Accept-Language` 归一 resolver 单测。
 *
 * 背景：supported = 目录名 `zh_CN` / `en_US`；内置 `AcceptLanguageResolver` 对
 * `zh_CN/en_US/zh-CN/en-US/zh/en` 全部 null → 全部回落 en_US（见 round13-p3-fixes-report §2.4）。
 */

const SUPPORTED = ['en_US', 'zh_CN'] as const

describe('parseLanguageTag：BCP47 宽松解析', () => {
  it.each([
    ['zh_CN', { language: 'zh', region: 'cn' }],
    ['zh-CN', { language: 'zh', region: 'cn' }],
    ['zh', { language: 'zh' }],
    ['ZH-cn', { language: 'zh', region: 'cn' }],
    ['zh-Hans-CN', { language: 'zh', region: 'cn' }],
    ['zh-Hant-TW', { language: 'zh', region: 'tw' }],
    ['en-US-u-hc-h12', { language: 'en', region: 'us' }],
    ['en-001', { language: 'en', region: '001' }],
  ])('%s → %o', (raw, expected) => {
    expect(parseLanguageTag(raw)).toEqual(expected)
  })

  it.each(['', '   ', '*', 'zh_*', 'x-private', '123'])('非法 / 通配 %j → null', (raw) => {
    expect(parseLanguageTag(raw)).toBeNull()
  })
})

describe('resolveAcceptLanguage：BCP47 / 下划线 → supported 目录名', () => {
  it.each([
    ['zh_CN', 'zh_CN'],
    ['en_US', 'en_US'],
    ['zh-CN', 'zh_CN'],
    ['en-US', 'en_US'],
    ['zh', 'zh_CN'],
    ['en', 'en_US'],
    ['ZH-cn', 'zh_CN'],
    ['EN_us', 'en_US'],
    ['zh-Hans-CN', 'zh_CN'],
  ])('%s → %s', (header, expected) => {
    expect(resolveAcceptLanguage(header, SUPPORTED)).toBe(expected)
  })

  it('保留 q 值偏好：q 高者胜；无 q 项默认 1；同 q 保持头内顺序', () => {
    expect(resolveAcceptLanguage('zh-CN,zh;q=0.9,en;q=0.8', SUPPORTED)).toBe('zh_CN')
    expect(resolveAcceptLanguage('en-US,en;q=0.9,zh-CN;q=0.8', SUPPORTED)).toBe('en_US')
    expect(resolveAcceptLanguage('zh-CN;q=0.5,en-US;q=0.9', SUPPORTED)).toBe('en_US')
    expect(resolveAcceptLanguage('en;q=0.4,zh;q=0.8', SUPPORTED)).toBe('zh_CN')
    expect(resolveAcceptLanguage('fr-FR,zh-TW;q=0.5', SUPPORTED)).toBe('zh_CN')
    expect(resolveAcceptLanguage('en;q=0.8,zh;q=0.8', SUPPORTED)).toBe('en_US')
  })

  it('q=0 视作不可接受（跳过）；全部 q=0 → undefined', () => {
    expect(resolveAcceptLanguage('zh-CN;q=0,en;q=0.5', SUPPORTED)).toBe('en_US')
    expect(resolveAcceptLanguage('zh-CN;q=0', SUPPORTED)).toBeUndefined()
    expect(resolveAcceptLanguage('zh-CN;q=0.0,en-US;q=0.000', SUPPORTED)).toBeUndefined()
  })

  it('不支持的语言 → undefined（中间件回落 fallback）；`*` / 空 / 畸形 → undefined', () => {
    expect(resolveAcceptLanguage('fr-FR,fr;q=0.9', SUPPORTED)).toBeUndefined()
    expect(resolveAcceptLanguage('ja', SUPPORTED)).toBeUndefined()
    expect(resolveAcceptLanguage('*', SUPPORTED)).toBeUndefined()
    expect(resolveAcceptLanguage('*,zh-CN;q=0.5', SUPPORTED)).toBe('zh_CN')
    expect(resolveAcceptLanguage('', SUPPORTED)).toBeUndefined()
    expect(resolveAcceptLanguage(undefined, SUPPORTED)).toBeUndefined()
    expect(resolveAcceptLanguage(null, SUPPORTED)).toBeUndefined()
    expect(resolveAcceptLanguage(';;;', SUPPORTED)).toBeUndefined()
    // 非法 q（>1）整项忽略；不会把坏值当 1。
    expect(resolveAcceptLanguage('zh-CN;q=2', SUPPORTED)).toBeUndefined()
  })

  it('多值头（string[]）按序等价逗号拼接', () => {
    expect(resolveAcceptLanguage(['en-US,en;q=0.9', 'zh-CN;q=0.5'], SUPPORTED)).toBe('en_US')
    expect(resolveAcceptLanguage(['zh-CN;q=0.5', 'en-US;q=0.9'], SUPPORTED)).toBe('en_US')
  })

  it('supported 本身是 BCP47 码也可工作（反查 exact）；无 supported → undefined', () => {
    expect(resolveAcceptLanguage('zh-CN', ['en-US', 'zh-CN'])).toBe('zh-CN')
    expect(resolveAcceptLanguage('zh', ['en-US', 'zh-CN'])).toBe('zh-CN')
    expect(resolveAcceptLanguage('zh-CN', [])).toBeUndefined()
  })

  it('region 精确匹配优先于同主语言的其他 supported', () => {
    expect(resolveAcceptLanguage('zh-TW', ['zh_CN', 'zh_TW'])).toBe('zh_TW')
    expect(resolveAcceptLanguage('zh-HK', ['zh_CN', 'zh_TW'])).toBe('zh_CN')
    expect(resolveAcceptLanguage('zh', ['zh_TW', 'zh_CN'])).toBe('zh_TW')
  })
})

function fakeContext(req: unknown, type = 'http'): ExecutionContext {
  return {
    getType: () => type,
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext
}

describe('accept-language 归一 resolver：从请求 / i18nService 取 supported', () => {
  const resolver = new WalnutAcceptLanguageResolver()
  const i18nService = { getSupportedLanguages: () => [...SUPPORTED] }

  it('读取 express 风格 req.headers 的 accept-language', () => {
    expect(
      resolver.resolve(fakeContext({ headers: { 'accept-language': 'zh-CN' }, i18nService })),
    ).toBe('zh_CN')
  })

  it('读取 fastify 风格 req.raw.headers', () => {
    expect(
      resolver.resolve(
        fakeContext({
          headers: {},
          raw: { headers: { 'accept-language': 'en-US,en;q=0.9' } },
          i18nService,
        }),
      ),
    ).toBe('en_US')
  })

  it('无头 / 不支持 / 无 i18nService / 非 http 上下文 → undefined（不抛）', () => {
    expect(resolver.resolve(fakeContext({ headers: {}, i18nService }))).toBeUndefined()
    expect(
      resolver.resolve(fakeContext({ headers: { 'accept-language': 'fr-FR' }, i18nService })),
    ).toBeUndefined()
    expect(
      resolver.resolve(fakeContext({ headers: { 'accept-language': 'zh-CN' } })),
    ).toBeUndefined()
    expect(
      resolver.resolve(
        fakeContext({ headers: { 'accept-language': 'zh-CN' }, i18nService }, 'rpc'),
      ),
    ).toBeUndefined()
  })
})

describe('resolver 顺序：X-Language / ?xl= 仍原样优先（admin 路径不回归）', () => {
  /**
   * 按 `createAppI18nResolvers()` 的真实顺序模拟中间件：返回第一个 `!== undefined` 的结果。
   * 与 nestjs-i18n I18nMiddleware 的循环语义一致（内置 AcceptLanguageResolver 无匹配返回 null 会 break，
   * 同样落 fallback；这里只看前两层是否先命中）。
   */
  async function resolveChain(req: {
    headers: Record<string, string | string[] | undefined>
    query: Record<string, string>
  }) {
    const i18nService = { getSupportedLanguages: () => [...SUPPORTED] }
    const context = fakeContext({ ...req, i18nService })
    for (const resolver of createAppI18nResolvers()) {
      const result = await (resolver as { resolve: (ctx: ExecutionContext) => unknown }).resolve(
        context,
      )
      if (result !== undefined) return result
    }
    return undefined
  }

  it('headerResolver 先于归一 resolver：X-Language: en_US + Accept-Language: zh-CN → en_US', async () => {
    expect(
      await resolveChain({
        headers: { 'x-language': 'en_US', 'accept-language': 'zh-CN' },
        query: {},
      }),
    ).toBe('en_US')
    expect(
      await resolveChain({
        headers: { 'x-language': 'zh_CN', 'accept-language': 'en-US' },
        query: {},
      }),
    ).toBe('zh_CN')
  })

  it('queryResolver 先于归一 resolver：?xl=zh_CN + Accept-Language: en-US → zh_CN', async () => {
    expect(
      await resolveChain({ headers: { 'accept-language': 'en-US' }, query: { xl: 'zh_CN' } }),
    ).toBe('zh_CN')
    expect(
      await resolveChain({ headers: { 'accept-language': 'zh-CN' }, query: { xl: 'en_US' } }),
    ).toBe('en_US')
  })

  it('只有 Accept-Language 时归一 resolver 命中：zh-CN → zh_CN（不再回落 en_US）', async () => {
    expect(await resolveChain({ headers: { 'accept-language': 'zh-CN' }, query: {} })).toBe('zh_CN')
    expect(await resolveChain({ headers: { 'accept-language': 'zh' }, query: {} })).toBe('zh_CN')
  })

  it('创建出的链顺序：Header → Query → 归一 → 内置 AcceptLanguage 兜底', () => {
    const resolvers = createAppI18nResolvers()
    expect(resolvers[0]).toBeInstanceOf(HeaderResolver)
    expect(resolvers[1]).toBeInstanceOf(QueryResolver)
    expect(resolvers[2]).toBeInstanceOf(WalnutAcceptLanguageResolver)
    expect(resolvers).toHaveLength(4)
  })
})
