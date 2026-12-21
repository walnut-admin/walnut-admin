import type { INestApplication } from '@nestjs/common'
import { join } from 'node:path'
import { Controller, Get } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { I18nContext, I18nJsonLoader, I18nModule } from 'nestjs-i18n'
import supertest from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createAppI18nResolvers } from '../i18n.module'

/**
 * 请求级回归：**真实 nestjs-i18n middleware + 真实词条 loader + 同一份 resolver 链**
 * （`createAppI18nResolvers`），验证 40118 异常文案（`response.40118`：`Account Locked` /
 * `账号已被锁定`）在 BCP47 / 下划线 Accept-Language 下的实际取值；以及 admin 的 `X-Language`、
 * `?xl=` 仍原样优先（不回归）。
 *
 * 不起 DB / Redis：只装 I18nModule + 一个返回 `I18nContext.current().t('response.40118')` 的探针
 * controller —— 与 `libs/exceptions/src/exception.filter.ts` 解析 `msg` 走的是同一条 `t()` 路径。
 */

const ZH_LOCKED = '账号已被锁定'
const EN_LOCKED = 'Account Locked'

@Controller()
class I18nProbeController {
  @Get('/probe')
  probe(): { msg: string; lang: string } {
    const context = I18nContext.current()
    return {
      msg: context?.t('response.40118') ?? '<no-i18n-context>',
      lang: context?.lang ?? '',
    }
  }
}

describe('i18n Accept-Language 请求级（真实 middleware / loader / resolver 链）', () => {
  let app: INestApplication

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        I18nModule.forRoot({
          fallbackLanguage: 'en_US',
          loader: I18nJsonLoader,
          loaderOptions: { path: join(import.meta.dirname, '..'), watch: false },
          resolvers: createAppI18nResolvers(),
        }),
      ],
      controllers: [I18nProbeController],
    }).compile()
    app = moduleRef.createNestApplication()
    await app.init()
  })

  afterAll(async () => {
    await app.close()
  })

  async function probe(headers: Record<string, string> = {}, query = '') {
    const response = await supertest(app.getHttpServer() as import('node:http').Server)
      .get(`/probe${query}`)
      .set(headers)
      .expect(200)
    return response.body as { msg: string; lang: string }
  }

  it.each([
    ['zh_CN', 'zh_CN'],
    ['zh-CN', 'zh_CN'],
    ['zh', 'zh_CN'],
    ['ZH-cn', 'zh_CN'],
    ['zh-Hans-CN', 'zh_CN'],
  ])('accept-language: %s → lang=%s、msg=中文（不再回落 en_US）', async (header, lang) => {
    const body = await probe({ 'Accept-Language': header })
    expect(body).toEqual({ msg: ZH_LOCKED, lang })
  })

  it.each([
    ['en_US', 'en_US'],
    ['en-US', 'en_US'],
    ['en', 'en_US'],
    ['EN-us', 'en_US'],
  ])('accept-language: %s → lang=%s、msg=英文', async (header, lang) => {
    const body = await probe({ 'Accept-Language': header })
    expect(body).toEqual({ msg: EN_LOCKED, lang })
  })

  it('q 值偏好：zh-CN;q=0.5,en-US;q=0.9 → en_US；zh-CN,zh;q=0.9,en;q=0.8 → zh_CN', async () => {
    expect(await probe({ 'Accept-Language': 'zh-CN;q=0.5,en-US;q=0.9' })).toEqual({
      msg: EN_LOCKED,
      lang: 'en_US',
    })
    expect(await probe({ 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8' })).toEqual({
      msg: ZH_LOCKED,
      lang: 'zh_CN',
    })
  })

  it('不支持的语言 / 无头 / 仅 q=0 → 回落 fallback en_US（EN_LOCKED）', async () => {
    expect(await probe({ 'Accept-Language': 'fr-FR,fr;q=0.9' })).toEqual({
      msg: EN_LOCKED,
      lang: 'en_US',
    })
    expect(await probe()).toEqual({ msg: EN_LOCKED, lang: 'en_US' })
    expect(await probe({ 'Accept-Language': 'zh-CN;q=0' })).toEqual({
      msg: EN_LOCKED,
      lang: 'en_US',
    })
  })

  it('不回归：admin 的 X-Language 原样优先（Accept-Language 相反也以 X-Language 为准）', async () => {
    expect(await probe({ 'X-Language': 'en_US', 'Accept-Language': 'zh-CN' })).toEqual({
      msg: EN_LOCKED,
      lang: 'en_US',
    })
    expect(await probe({ 'X-Language': 'zh_CN', 'Accept-Language': 'en-US' })).toEqual({
      msg: ZH_LOCKED,
      lang: 'zh_CN',
    })
  })

  it('不回归：?xl= 查询参数原样优先（Accept-Language 相反也以 ?xl= 为准）', async () => {
    expect(await probe({ 'Accept-Language': 'en-US' }, '?xl=zh_CN')).toEqual({
      msg: ZH_LOCKED,
      lang: 'zh_CN',
    })
    expect(await probe({ 'Accept-Language': 'zh-CN' }, '?xl=en_US')).toEqual({
      msg: EN_LOCKED,
      lang: 'en_US',
    })
  })
})
