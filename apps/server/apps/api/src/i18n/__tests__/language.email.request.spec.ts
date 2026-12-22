import type { INestApplication, MiddlewareConsumer } from '@nestjs/common'
import type { I18nTranslations } from '@walnut-server/types/i18n.generated'
import { join } from 'node:path'
import { Controller, Get, Module, NestModule, Req } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { Test } from '@nestjs/testing'
import { AppMailerProcessor } from '@walnut-server/mailer'
import { I18nContext, I18nJsonLoader, I18nModule, I18nService } from 'nestjs-i18n'
import supertest from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { LanguageMiddleware } from '@/middleware/src/language.middleware'
import { createAppI18nResolvers } from '../i18n.module'

/**
 * B-07 请求级回归（真实 middleware 管线 + 真实 nestjs-i18n loader + 真实邮件词条）：
 * `LanguageMiddleware` 归一 `Accept-Language` 后，OTP 验证码邮件与欢迎邮件渲染出与请求语言一致的
 * subject / title（不再把原始 `zh-CN` 透传 `t(..., { lang })` 回落 en_US）；异常文案通道同语言。
 * 探针按 `OtpController` / `OtpStrategy` 同款把 `req.language` 交给真实 `AppMailerProcessor`
 * （SMTP 换成捕获器）。不起 DB / Redis；真实 HTTP 全链见 `test/api/auth/otp/otp.email-language.api-spec.ts`。
 */

const ZH_LOCKED = '账号已被锁定'
const EN_LOCKED = 'Account Locked'
const ZH_VERIFY_SUBJECT = '邮箱验证码'
const EN_VERIFY_SUBJECT = 'Email verify code'
const ZH_WELCOME_SUBJECT = '欢迎加入核桃仁中后台管理系统'
const EN_WELCOME_SUBJECT = 'Welcome to Walnut Admin Template'

interface CapturedMail {
  subject?: string
  title?: string
  lang?: string
}

interface ProbeBody {
  lang: string
  exceptionLang: string
  exceptionMsg: string
  verify: CapturedMail
  welcome: CapturedMail
}

@Controller()
class EmailLanguageProbeController {
  constructor(private readonly i18nService: I18nService<I18nTranslations>) {}

  @Get('/probe')
  async probe(@Req() req: IWalnutAdminExpressRequest): Promise<ProbeBody> {
    const sent: CapturedMail[] = []
    const mailerService = {
      sendMail: async (options: {
        subject?: string
        context?: { title?: string; lang?: string }
      }) => {
        sent.push({
          subject: options.subject,
          title: options.context?.title,
          lang: options.context?.lang,
        })
      },
    }
    const processor = new AppMailerProcessor(mailerService as never, this.i18nService)

    // 与 OTP send / 欢迎邮件处理器同形：lang 直接取 req.language。
    await processor.JobSendVerifyCodeEmail({
      data: {
        toEmail: 'probe@example.com',
        verifyCode: '123456',
        expireSeconds: 300,
        lang: req.language,
      },
    } as never)
    await processor.JobSendWelcomeEmail({
      data: { toEmail: 'probe@example.com', lang: req.language },
    } as never)

    const context = I18nContext.current()

    return {
      lang: req.language,
      exceptionLang: context?.lang ?? '',
      exceptionMsg: context?.t('response.40118') ?? '<no-i18n-context>',
      verify: sent[0] ?? {},
      welcome: sent[1] ?? {},
    }
  }
}

/** 只给 LanguageMiddleware 提供 fallback（真实 supported 来自 I18nService / loader）。 */
const configServiceStub = {
  get: (key: string) => (key === 'app.i18n.fallback' ? 'en_US' : undefined),
}

@Module({
  providers: [{ provide: ConfigService, useValue: configServiceStub }],
})
class LanguageMiddlewareProbeModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(LanguageMiddleware).forRoutes('*')
  }
}

describe('languageMiddleware → OTP / 欢迎邮件语言（真实 middleware + i18n loader）', () => {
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
        LanguageMiddlewareProbeModule,
      ],
      controllers: [EmailLanguageProbeController],
    }).compile()

    app = moduleRef.createNestApplication({ logger: false })
    await app.init()
  })

  afterAll(async () => {
    await app.close()
  })

  async function probe(headers: Record<string, string> = {}): Promise<ProbeBody> {
    const response = await supertest(app.getHttpServer() as import('node:http').Server)
      .get('/probe')
      .set(headers)
      .expect(200)
    return response.body as ProbeBody
  }

  it('accept-language: zh-CN,zh;q=0.9,en;q=0.8 → req.language=zh_CN；OTP / 欢迎邮件均为中文', async () => {
    const body = await probe({ 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8' })

    expect(body.lang).toBe('zh_CN')
    expect(body.exceptionLang).toBe('zh_CN')
    expect(body.exceptionMsg).toBe(ZH_LOCKED)

    expect(body.verify.subject).toBe(ZH_VERIFY_SUBJECT)
    expect(body.verify.title).toBe('请注意，您正在进行敏感操作')
    expect(body.verify.lang).toBe('zh_CN')

    expect(body.welcome.subject).toBe(ZH_WELCOME_SUBJECT)
    expect(body.welcome.title).toBe('欢迎加入核桃仁中后台管理系统')
    expect(body.welcome.lang).toBe('zh_CN')
  })

  it.each([
    ['zh-CN', 'zh_CN'],
    ['ZH-cn', 'zh_CN'],
    ['zh-Hans-CN', 'zh_CN'],
    ['en-US', 'en_US'],
    ['EN-us', 'en_US'],
  ])('accept-language: %s → req.language=%s，邮件与异常文案语言一致', async (header, lang) => {
    const body = await probe({ 'Accept-Language': header })
    const zh = lang === 'zh_CN'

    expect(body.lang).toBe(lang)
    expect(body.exceptionLang).toBe(lang)
    expect(body.exceptionMsg).toBe(zh ? ZH_LOCKED : EN_LOCKED)
    expect(body.verify.subject).toBe(zh ? ZH_VERIFY_SUBJECT : EN_VERIFY_SUBJECT)
    expect(body.welcome.subject).toBe(zh ? ZH_WELCOME_SUBJECT : EN_WELCOME_SUBJECT)
  })

  it('q 权重：zh-CN;q=0.5,en-US;q=0.9 → en_US；en-US;q=0.4,zh-CN;q=0.8 → zh_CN', async () => {
    const enPreferred = await probe({ 'Accept-Language': 'zh-CN;q=0.5,en-US;q=0.9' })
    expect(enPreferred.lang).toBe('en_US')
    expect(enPreferred.verify.subject).toBe(EN_VERIFY_SUBJECT)
    expect(enPreferred.welcome.subject).toBe(EN_WELCOME_SUBJECT)

    const zhPreferred = await probe({ 'Accept-Language': 'en-US;q=0.4,zh-CN;q=0.8' })
    expect(zhPreferred.lang).toBe('zh_CN')
    expect(zhPreferred.verify.subject).toBe(ZH_VERIFY_SUBJECT)
    expect(zhPreferred.welcome.subject).toBe(ZH_WELCOME_SUBJECT)
  })

  it('无效 / 不支持 / 缺失 → 回落 app.i18n.fallback=en_US（英文邮件）', async () => {
    const fallbackCases: Array<Record<string, string>> = [
      { 'Accept-Language': 'fr-FR,fr;q=0.9' },
      { 'Accept-Language': 'zh-CN;q=2' },
      { 'Accept-Language': '*' },
      {},
    ]
    for (const headers of fallbackCases) {
      const body = await probe(headers)
      expect(body.lang).toBe('en_US')
      expect(body.verify.subject).toBe(EN_VERIFY_SUBJECT)
      expect(body.welcome.subject).toBe(EN_WELCOME_SUBJECT)
    }
  })

  it('不回归：X-Language 显式覆盖仍优先（X-Language: en_US + Accept-Language: zh-CN → 英文）', async () => {
    const body = await probe({ 'X-Language': 'en_US', 'Accept-Language': 'zh-CN' })

    expect(body.lang).toBe('en_US')
    expect(body.exceptionLang).toBe('en_US')
    expect(body.verify.subject).toBe(EN_VERIFY_SUBJECT)
    expect(body.welcome.subject).toBe(EN_WELCOME_SUBJECT)
  })

  it('根因对照：把原始 Accept-Language 直接当 lang 传进 t() → 查不到 zh_CN 词条，回落英文（修复前行为）', () => {
    const i18n = app.get<I18nService<I18nTranslations>>(I18nService)

    // 修复前 LanguageMiddleware 写进 req.language 的就是这些原始头值。
    expect(i18n.t('email.verify.subject', { lang: 'zh-CN,zh;q=0.9,en;q=0.8' })).toBe(
      EN_VERIFY_SUBJECT,
    )
    expect(i18n.t('email.verify.subject', { lang: 'zh-CN' })).toBe(EN_VERIFY_SUBJECT)
    expect(i18n.t('email.verify.subject', { lang: 'zh' })).toBe(EN_VERIFY_SUBJECT)

    // 归一后的 loader 目录名才命中中文词条。
    expect(i18n.t('email.verify.subject', { lang: 'zh_CN' })).toBe(ZH_VERIFY_SUBJECT)
    expect(i18n.t('email.verify.subject', { lang: 'en_US' })).toBe(EN_VERIFY_SUBJECT)
  })
})
