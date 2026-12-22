import type { NestExpressApplication } from '@nestjs/platform-express'
import { randomUUID } from 'node:crypto'
import { AppTechCacheVerifyCodeService } from '@walnut-server/cache'
import { SysUserIdentitySharedService } from '@walnut-server/identity'
import { AppMailerService } from '@walnut-server/mailer'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../../helpers/api-client'
import { overrideAppSettings } from '../../helpers/app-settings'
import { createApiApp } from '../../helpers/create-api-app'
import { clearOtpSendQuota } from '../../helpers/otp-abuse'

/**
 * B-07 真实 HTTP 全链：`LanguageMiddleware` 归一 `Accept-Language` 后，OTP 验证码邮件与自动注册的
 * 欢迎邮件收到受支持语言码（不是原始 `zh-CN,zh;q=0.9`）。链路：HTTP → 中间件 → OtpController /
 * OtpGuard → OtpSharedService / SharedWelcomeService → AppMailerService 入队（spy 实例方法拿 `lang`）。
 * 不起 worker；模板渲染由 `apps/api/src/i18n/__tests__/language.email.request.spec.ts` 覆盖。
 */

const EMAIL_SETTING_KEY = 'app.auth.email'
const SEED = randomUUID().slice(0, 8)

function emailSetting(): string {
  return JSON.stringify({
    authEnable: 1,
    sendEnable: 1,
    verifyFigure: 6,
    verifyTtl: 300,
    sendLimit: 50,
    sendTtl: 600,
    newUserSignup: 1,
    dailyLimit: 0,
  })
}

describe('B-07 · OTP 验证码邮件 / 欢迎邮件语言（真实 HTTP + 真实 LanguageMiddleware）', () => {
  let app: NestExpressApplication
  let client: WalnutApiClient
  let verifyCodeService: AppTechCacheVerifyCodeService
  let restoreSettings: (() => Promise<void>) | null = null
  const identifiers: string[] = []
  let emailSeq = 0

  let sendVerifyCodeEmailSpy: ReturnType<typeof vi.spyOn>
  let sendWelcomeEmailSpy: ReturnType<typeof vi.spyOn>

  function nextEmail(): string {
    emailSeq += 1
    const email = `otp-mail-lang-${SEED}-${emailSeq}@example.com`
    identifiers.push(email)
    return email
  }

  beforeAll(async () => {
    app = await createApiApp()
    client = await WalnutApiClient.create(app)
    verifyCodeService = app.get(AppTechCacheVerifyCodeService)
    restoreSettings = await overrideAppSettings(app, { [EMAIL_SETTING_KEY]: emailSetting() })

    // 直接 spy 容器里的单例实例（AppMailerModule 被 otp/welcome 两个模块 import，仍是同一个单例）
    const mailerService = app.get(AppMailerService)
    expect(mailerService).toBeInstanceOf(AppMailerService)
  })

  beforeEach(async () => {
    await clearOtpSendQuota(app)

    // 共享 vitest 预设开了 restoreMocks: true —— 每个用例前 spy 会被还原，必须在 beforeEach 里挂。
    const mailerService = app.get(AppMailerService)
    sendVerifyCodeEmailSpy = vi.spyOn(mailerService, 'sendVerifyCodeEmail')
    sendWelcomeEmailSpy = vi.spyOn(mailerService, 'sendWelcomeEmail')
  })

  afterAll(async () => {
    vi.restoreAllMocks()
    if (restoreSettings !== null) {
      await restoreSettings()
    }

    if (app !== undefined) {
      for (const email of identifiers) {
        await verifyCodeService.delVerifyCodeForVisitorCache(email)
        await client.cleanupWalnutCacheKeys(SEED, client.deviceId, email)

        // verify 成功会自动注册：把本轮建的 user / identity / 会话行清掉（本 run 库隔离之外的卫生）
        const identityShared = app.get(SysUserIdentitySharedService)
        const hash = identityShared.generateValueHash(email)
        const rows: Array<{ user_id: string }> = await client.pgDataSource.query(
          'SELECT user_id FROM sys_user_identity WHERE value_hash = $1',
          [hash],
        )
        for (const row of rows) {
          await client.pgDataSource.query('DELETE FROM auth_refresh_token WHERE user_id = $1', [
            row.user_id,
          ])
          await client.pgDataSource.query('DELETE FROM sys_user_preference WHERE user_id = $1', [
            row.user_id,
          ])
          await client.pgDataSource.query('DELETE FROM sys_user_identity WHERE user_id = $1', [
            row.user_id,
          ])
          await client.pgDataSource.query('DELETE FROM sys_user_role WHERE user_id = $1', [
            row.user_id,
          ])
          await client.pgDataSource.query('DELETE FROM sys_user WHERE id = $1', [row.user_id])
        }
      }
      await client.pgDataSource.query('DELETE FROM sys_device WHERE device_id = $1', [
        client.deviceId,
      ])
      await clearOtpSendQuota(app)
      await app.close()
    }
  })

  async function sendOtp(email: string, headers: Record<string, string>) {
    const res = await client.anonWithHeaders(
      'POST',
      client.apiPath('/auth/otp/send'),
      { type: 'email', identifier: email },
      headers,
    )
    expectOk(res, 'otp send')
    return res
  }

  it('Accept-Language: zh-CN,zh;q=0.9,en;q=0.8 → X-Language=zh_CN，入队邮件 lang=zh_CN（修复前为原始头）', async () => {
    const email = nextEmail()
    const res = await sendOtp(email, { 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8' })

    expect(bodyOf<boolean>(res).data).toBe(true)
    expect(res.headers['x-language']).toBe('zh_CN')

    await vi.waitFor(() => {
      expect(sendVerifyCodeEmailSpy).toHaveBeenCalledWith(email, expect.any(Number), 300, 'zh_CN')
    })
  })

  it('Accept-Language: en-US,en;q=0.9 → en_US；大小写 / 下划线写法同样归一', async () => {
    const enEmail = nextEmail()
    const enRes = await sendOtp(enEmail, { 'Accept-Language': 'en-US,en;q=0.9' })
    expect(enRes.headers['x-language']).toBe('en_US')
    await vi.waitFor(() => {
      expect(sendVerifyCodeEmailSpy).toHaveBeenCalledWith(enEmail, expect.any(Number), 300, 'en_US')
    })

    const caseEmail = nextEmail()
    const caseRes = await sendOtp(caseEmail, { 'Accept-Language': 'ZH-cn' })
    expect(caseRes.headers['x-language']).toBe('zh_CN')
    await vi.waitFor(() => {
      expect(sendVerifyCodeEmailSpy).toHaveBeenCalledWith(
        caseEmail,
        expect.any(Number),
        300,
        'zh_CN',
      )
    })
  })

  it('q 权重：en-US;q=0.4,zh-CN;q=0.8 → zh_CN；zh-CN;q=0.5,en-US;q=0.9 → en_US', async () => {
    const zhEmail = nextEmail()
    const zhRes = await sendOtp(zhEmail, { 'Accept-Language': 'en-US;q=0.4,zh-CN;q=0.8' })
    expect(zhRes.headers['x-language']).toBe('zh_CN')
    await vi.waitFor(() => {
      expect(sendVerifyCodeEmailSpy).toHaveBeenCalledWith(zhEmail, expect.any(Number), 300, 'zh_CN')
    })

    const enEmail = nextEmail()
    const enRes = await sendOtp(enEmail, { 'Accept-Language': 'zh-CN;q=0.5,en-US;q=0.9' })
    expect(enRes.headers['x-language']).toBe('en_US')
    await vi.waitFor(() => {
      expect(sendVerifyCodeEmailSpy).toHaveBeenCalledWith(enEmail, expect.any(Number), 300, 'en_US')
    })
  })

  it('无效 / 不支持 → 回落 app.i18n.fallback=en_US；X-Language 显式覆盖仍优先', async () => {
    const invalidEmail = nextEmail()
    const invalidRes = await sendOtp(invalidEmail, { 'Accept-Language': 'fr-FR,fr;q=0.9' })
    expect(invalidRes.headers['x-language']).toBe('en_US')
    await vi.waitFor(() => {
      expect(sendVerifyCodeEmailSpy).toHaveBeenCalledWith(
        invalidEmail,
        expect.any(Number),
        300,
        'en_US',
      )
    })

    const explicitEmail = nextEmail()
    const explicitRes = await sendOtp(explicitEmail, {
      'X-Language': 'zh_CN',
      'Accept-Language': 'en-US',
    })
    expect(explicitRes.headers['x-language']).toBe('zh_CN')
    await vi.waitFor(() => {
      expect(sendVerifyCodeEmailSpy).toHaveBeenCalledWith(
        explicitEmail,
        expect.any(Number),
        300,
        'zh_CN',
      )
    })
  })

  it('OTP verify 自动注册：欢迎邮件 lang 取请求语言（Accept-Language: zh-CN → zh_CN）', async () => {
    const email = nextEmail()
    const sendRes = await sendOtp(email, { 'Accept-Language': 'zh-CN,zh;q=0.9' })
    expect(sendRes.headers['x-language']).toBe('zh_CN')

    const code = await verifyCodeService.getVerifyCodeForVisitorCache(email)
    expect(code).not.toBeNull()

    const verifyRes = await client.anonWithHeaders(
      'POST',
      client.apiPath('/auth/otp/verify'),
      { type: 'email', identifier: email, verifyCode: String(code) },
      { 'Accept-Language': 'zh-CN,zh;q=0.9' },
    )
    expectOk(verifyRes, 'otp verify (auto signup)')

    await vi.waitFor(() => {
      expect(sendWelcomeEmailSpy).toHaveBeenCalledWith(email, 'zh_CN')
    })
  })
})
