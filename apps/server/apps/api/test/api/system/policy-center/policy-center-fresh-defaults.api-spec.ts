import type { NestExpressApplication } from '@nestjs/platform-express'
import { Logger } from '@nestjs/common'
import { AppSettingRepositoryService, AppSettingService } from '@walnut-server/app-domain'
import {
  AppAuthCapabilitiesService,
  POLICY_FAMILY_BY_KEY,
  PolicyCenterRepositoryService,
  PolicyCenterService,
} from '@walnut-server/auth'
import { AppTechCacheAppSettingsService, AppTechCacheService } from '@walnut-server/cache'
import {
  WalnutAdminConstAppCacheKeys,
  WalnutAdminConstAppCacheType,
} from '@walnut-server/const/app/cache'
import { WalnutAdminConstMigratedAppSettingKeys } from '@walnut-server/const/app/policy-setting'
import { ClientType } from '@walnut/contract'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../../helpers/api-client'
import { createApiApp } from '../../helpers/create-api-app'

/**
 * Fresh-seed 回归（真实 PG + Redis + HTTP 全链）：
 * 迁移后的集成/部署库只有 structure + 参考数据，`sys_policy_value` / 迁移键 `app_setting`
 * 均无行。此时 APP:SETTING 投影必须包含全部迁移键的 descriptor 默认值（与迁移前
 * `app_setting` seed 语义逐项一致），否则登录页全部通道关闭 / 缓存 getter 反复 JSON.parse(undefined)。
 * 同时验证：Policy Center 行覆盖默认值；非法存储值与读取失败仍落 failClosedValue（disabled）。
 */

const TOUCHED_KEYS = ['app.auth.email', 'app.auth.opaque', 'app.auth.phone'] as const

const EXPECTED_DEFAULTS = {
  opaque: { authEnable: 1, register: 1, forget: 1, change: 1 },
  email: {
    authEnable: 1,
    sendEnable: 1,
    verifyFigure: 6,
    verifyTtl: 300,
    sendLimit: 5,
    sendTtl: 600,
    newUserSignup: 0,
    dailyLimit: 0,
  },
  oauth: { authEnable: 1, newUserSignup: 0 },
  wechat: { authEnable: 0, newUserSignup: 1, loginLimit: 20, loginTtl: 60 },
  osWhiteList: ['Mobile', 'Mac OS', 'Windows', 'UNIX', 'Linux', 'iOS', 'Android', 'Ubuntu'],
} as const

describe('fresh seed：迁移键 Policy Center 默认值 → APP:SETTING / capabilities / public', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient
  let adminPg: Awaited<ReturnType<typeof WalnutApiClient.create>>['pgDataSource']
  let settingRepo: AppSettingRepositoryService
  let cacheSettings: AppTechCacheAppSettingsService

  async function cleanupPolicyRows(): Promise<void> {
    for (const key of TOUCHED_KEYS) {
      await adminPg.query('DELETE FROM sys_policy_revision WHERE policy_key = $1', [key])
      await adminPg.query('DELETE FROM sys_policy_mode WHERE policy_key = $1', [key])
      await adminPg.query('DELETE FROM sys_policy_value WHERE policy_key = $1', [key])
    }
  }

  async function readCache(): Promise<Record<string, string>> {
    return (await cacheSettings.getAppSettings()) ?? {}
  }

  beforeAll(async () => {
    app = await createApiApp()
    api = await WalnutApiClient.create(app)
    adminPg = api.pgDataSource
    settingRepo = app.get(AppSettingRepositoryService)
    cacheSettings = app.get(AppTechCacheAppSettingsService)
  })

  afterEach(async () => {
    await cleanupPolicyRows()
    await settingRepo.extractAppSettingIntoCache()
  })

  afterAll(async () => {
    if (app !== undefined) {
      await cleanupPolicyRows().catch(() => undefined)
      await settingRepo.extractAppSettingIntoCache().catch(() => undefined)
      await app.close()
    }
  })

  it('fresh seeded 库无 sys_policy_value / 迁移 app_setting 行；启动预热已投影全部迁移键默认值', async () => {
    const policyRows = await adminPg.query<Array<{ c: number }>>(
      'SELECT count(*)::int AS c FROM sys_policy_value WHERE policy_key = ANY($1::text[])',
      [WalnutAdminConstMigratedAppSettingKeys],
    )
    expect(policyRows).toEqual([{ c: 0 }])
    const legacyRows = await adminPg.query<Array<{ c: number }>>(
      'SELECT count(*)::int AS c FROM app_setting WHERE setting_key = ANY($1::text[])',
      [WalnutAdminConstMigratedAppSettingKeys],
    )
    expect(legacyRows).toEqual([{ c: 0 }])

    // createApiApp 的 bootstrap 预热已运行：无需手工提取，缓存即包含 16 个迁移键默认值
    const cached = await readCache()
    for (const key of WalnutAdminConstMigratedAppSettingKeys) {
      const expected = POLICY_FAMILY_BY_KEY.get(key)!.descriptor.defaultValue
      expect(cached[key], key).toBeTypeOf('string')
      expect(JSON.parse(cached[key]!), key).toEqual(expected)
    }
    expect(JSON.parse(cached['app.auth.opaque']!)).toEqual(EXPECTED_DEFAULTS.opaque)
    expect(JSON.parse(cached['app.auth.email']!)).toEqual(EXPECTED_DEFAULTS.email)
    expect(JSON.parse(cached['app.auth.phone']!)).toEqual(EXPECTED_DEFAULTS.email)
    expect(JSON.parse(cached['app.auth.github']!)).toEqual(EXPECTED_DEFAULTS.oauth)
    expect(JSON.parse(cached['app.auth.gitee']!)).toEqual(EXPECTED_DEFAULTS.oauth)
    expect(JSON.parse(cached['app.auth.google']!)).toEqual(EXPECTED_DEFAULTS.oauth)
    expect(JSON.parse(cached['app.auth.wechat']!)).toEqual(EXPECTED_DEFAULTS.wechat)
    expect(JSON.parse(cached['app.global.osWhiteList']!)).toEqual(EXPECTED_DEFAULTS.osWhiteList)
    const forceQuit = JSON.parse(cached['app.global.forceQuit.config']!) as { updatePass: string }
    expect(forceQuit.updatePass).toBe('FORCE_IMMEDIATE_SIGNOUT')

    // 再次显式提取不应再产生 undefined JSON.parse 错误日志
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    try {
      await settingRepo.extractAppSettingIntoCache()
      const messages = errorSpy.mock.calls.map((call) => call.map(String).join(' '))
      expect(messages.some((line) => line.includes('"undefined" is not valid JSON'))).toBe(false)
    } finally {
      errorSpy.mockRestore()
    }
  })

  it('管理端公开接口：/app/setting/public 与 /auth/capabilities 按默认值展示通道可用', async () => {
    const publicRes = await api.unsigned('GET', api.apiPath('/app/setting/public'))
    expectOk(publicRes, 'public settings fresh defaults')
    const publicData = bodyOf<{
      auth: {
        email: boolean
        phone: boolean
        qrcode: boolean
        deviceLogin: boolean
        gitee: boolean
        github: boolean
        google: boolean
        opaque: { enable: boolean; register: boolean; forget: boolean }
      }
    }>(publicRes).data
    expect(publicData.auth).toEqual({
      email: true,
      phone: true,
      qrcode: false,
      deviceLogin: false,
      gitee: true,
      github: true,
      google: true,
      opaque: { enable: true, register: true, forget: true },
    })

    const capsRes = await api.unsigned('GET', api.apiPath('/auth/capabilities'), undefined, {
      'x-client-type': ClientType.ADMIN_WEB,
    })
    expectOk(capsRes, 'unified capabilities fresh defaults')
    const caps = bodyOf<{
      channels: {
        otp: {
          sms: { enabled: boolean; sendEnabled: boolean }
          email: { enabled: boolean; sendEnabled: boolean }
        }
        opaque: { enabled: boolean }
        qr: { enabled: boolean }
        oauth: { enabled: boolean; providers: Record<string, boolean> }
        wechat: { enabled: boolean; legacy: boolean }
      }
      registration: { allowed: boolean; targetRealm: string | null; allowedRealms: string[] }
    }>(capsRes).data
    expect(caps.channels.opaque.enabled).toBe(true)
    expect(caps.channels.qr.enabled).toBe(false)
    expect(caps.channels.otp.email).toMatchObject({ enabled: true, sendEnabled: true })
    expect(caps.channels.otp.sms).toMatchObject({ enabled: true, sendEnabled: true })
    expect(caps.channels.oauth).toEqual({
      enabled: true,
      providers: { google: true, github: true, gitee: true },
    })
    expect(caps.channels.wechat).toMatchObject({ enabled: false, legacy: true })
    expect(caps.registration.allowed).toBe(false)

    const appCapsRes = await api.unsigned('GET', api.apiPath('/auth/app/capabilities'))
    expectOk(appCapsRes, 'legacy app capabilities fresh defaults')
    const appCaps = bodyOf<{
      password: { enabled: boolean }
      otp: {
        sms: { enabled: boolean; sendEnabled: boolean }
        email: { enabled: boolean; sendEnabled: boolean }
      }
      wechat: { enabled: boolean; legacy: boolean }
    }>(appCapsRes).data
    expect(appCaps.password).toEqual({ enabled: false })
    expect(appCaps.otp.email).toMatchObject({ enabled: true, sendEnabled: true })
    expect(appCaps.otp.sms).toMatchObject({ enabled: true, sendEnabled: true })
    expect(appCaps.wechat).toMatchObject({ enabled: false, legacy: true })
  })

  it('sys_policy_value 行覆盖 descriptor 默认值：仅影响该键，其余键仍走默认值', async () => {
    const override = {
      authEnable: 0,
      sendEnable: 0,
      verifyFigure: 6,
      verifyTtl: 300,
      sendLimit: 5,
      sendTtl: 600,
      newUserSignup: 0,
      dailyLimit: 0,
    }
    await adminPg.query(
      'INSERT INTO sys_policy_value (policy_key, value, version) VALUES ($1, $2::jsonb, 1)',
      ['app.auth.email', JSON.stringify(override)],
    )
    await settingRepo.extractAppSettingIntoCache()

    const cached = await readCache()
    expect(JSON.parse(cached['app.auth.email']!)).toEqual(override)
    expect(JSON.parse(cached['app.auth.phone']!)).toEqual(EXPECTED_DEFAULTS.email)
    expect(JSON.parse(cached['app.auth.opaque']!)).toEqual(EXPECTED_DEFAULTS.opaque)

    const publicRes = await api.unsigned('GET', api.apiPath('/app/setting/public'))
    expectOk(publicRes, 'public settings with policy override')
    const publicAuth = bodyOf<{ auth: { email: boolean; phone: boolean } }>(publicRes).data.auth
    expect(publicAuth.email).toBe(false)
    expect(publicAuth.phone).toBe(true)

    const capsRes = await api.unsigned('GET', api.apiPath('/auth/capabilities'), undefined, {
      'x-client-type': ClientType.ADMIN_WEB,
    })
    expectOk(capsRes, 'capabilities with policy override')
    const caps = bodyOf<{
      channels: {
        otp: {
          email: { enabled: boolean; sendEnabled: boolean }
          sms: { enabled: boolean; sendEnabled: boolean }
        }
        opaque: { enabled: boolean }
      }
    }>(capsRes).data
    expect(caps.channels.otp.email).toMatchObject({ enabled: false, sendEnabled: false })
    expect(caps.channels.otp.sms).toMatchObject({ enabled: true, sendEnabled: true })
    expect(caps.channels.opaque.enabled).toBe(true)
  })

  it('非法存储值落 failClosedValue（disabled），不回落宽松 descriptor 默认', async () => {
    await adminPg.query(
      'INSERT INTO sys_policy_value (policy_key, value, version) VALUES ($1, $2::jsonb, 1)',
      ['app.auth.opaque', JSON.stringify({ authEnable: 2 })],
    )
    await adminPg.query(
      'INSERT INTO sys_policy_value (policy_key, value, version) VALUES ($1, $2::jsonb, 1)',
      ['app.auth.email', JSON.stringify('corrupt')],
    )
    await settingRepo.extractAppSettingIntoCache()

    const policyCenter = app.get(PolicyCenterService)
    const opaqueEffective = await policyCenter.getEffective({ key: 'app.auth.opaque' })
    expect(opaqueEffective.items[0]).toMatchObject({
      source: 'invalid',
      readFailed: false,
      value: { authEnable: 0, register: 0, forget: 0, change: 0 },
    })

    const cached = await readCache()
    expect(JSON.parse(cached['app.auth.opaque']!)).toEqual({
      authEnable: 0,
      register: 0,
      forget: 0,
      change: 0,
    })
    expect(JSON.parse(cached['app.auth.email']!)).toMatchObject({
      authEnable: 0,
      sendEnable: 0,
      newUserSignup: 0,
    })

    const publicRes = await api.unsigned('GET', api.apiPath('/app/setting/public'))
    expectOk(publicRes, 'public settings with corrupt policy values')
    const publicAuth = bodyOf<{
      auth: {
        email: boolean
        opaque: { enable: boolean; register: boolean; forget: boolean }
      }
    }>(publicRes).data.auth
    expect(publicAuth.email).toBe(false)
    expect(publicAuth.opaque).toEqual({ enable: false, register: false, forget: false })

    const capsRes = await api.unsigned('GET', api.apiPath('/auth/capabilities'), undefined, {
      'x-client-type': ClientType.ADMIN_WEB,
    })
    expectOk(capsRes, 'capabilities with corrupt policy values')
    const caps = bodyOf<{
      channels: { opaque: { enabled: boolean }; otp: { email: { enabled: boolean } } }
    }>(capsRes).data
    expect(caps.channels.opaque.enabled).toBe(false)
    expect(caps.channels.otp.email.enabled).toBe(false)
  })

  it('sys_policy_value 读取失败落 failClosedValue（全关 / 白名单空），恢复后可回默认值', async () => {
    const repo = app.get(PolicyCenterRepositoryService)
    const spy = vi
      .spyOn(repo, 'listPolicyValues')
      .mockRejectedValueOnce(new Error('simulated db down'))
    try {
      await settingRepo.extractAppSettingIntoCache()
    } finally {
      spy.mockRestore()
    }

    const cached = await readCache()
    expect(JSON.parse(cached['app.auth.opaque']!)).toEqual({
      authEnable: 0,
      register: 0,
      forget: 0,
      change: 0,
    })
    expect(JSON.parse(cached['app.auth.email']!)).toMatchObject({
      authEnable: 0,
      sendEnable: 0,
      newUserSignup: 0,
    })
    expect(JSON.parse(cached['app.auth.github']!)).toEqual({ authEnable: 0, newUserSignup: 0 })
    expect(JSON.parse(cached['app.auth.qrcode']!)).toBe(0)
    expect(JSON.parse(cached['app.global.osWhiteList']!)).toEqual([])
    expect(JSON.parse(cached['app.global.browserWhiteList']!)).toEqual([])

    // HTTP 层会被空 whitelist 拦截，这里直接验证消费 getter/服务读取 failClosed 值
    const authSettings = await app.get(AppSettingService).getAuthSettings()
    expect(authSettings).toMatchObject({
      email: false,
      phone: false,
      qrcode: false,
      deviceLogin: false,
      gitee: false,
      github: false,
      google: false,
      opaque: { enable: false, register: false, forget: false },
    })
    const capabilities = await app
      .get(AppAuthCapabilitiesService)
      .getUnifiedCapabilities(ClientType.ADMIN_WEB)
    expect(capabilities.channels.opaque.enabled).toBe(false)
    expect(capabilities.channels.otp.email.enabled).toBe(false)
    expect(capabilities.channels.otp.sms.enabled).toBe(false)
    expect(capabilities.channels.oauth.enabled).toBe(false)

    // 恢复：重新提取回到 descriptor 默认值
    await settingRepo.extractAppSettingIntoCache()
    const restored = await readCache()
    expect(JSON.parse(restored['app.auth.opaque']!)).toEqual(EXPECTED_DEFAULTS.opaque)
    expect(JSON.parse(restored['app.auth.email']!)).toEqual(EXPECTED_DEFAULTS.email)
  })

  it('空缓存 / 损坏 JSON：auth 通道全部 fail-closed 禁用（不回落 permissive 默认）', async () => {
    const cacheService = app.get(AppTechCacheService)
    await cacheService.del(WalnutAdminConstAppCacheKeys.APP_SETTING)
    cacheSettings.invalidateMemoForExternalCacheRemoval()

    const emptyAuth = await app.get(AppSettingService).getAuthSettings()
    expect(emptyAuth).toEqual({
      email: false,
      phone: false,
      qrcode: false,
      deviceLogin: false,
      gitee: false,
      github: false,
      google: false,
      opaque: { enable: false, register: false, forget: false },
    })

    await cacheSettings.setAppSettings(
      {
        'app.auth.email': 'not-json',
        'app.auth.google': '{broken',
      },
      { t: WalnutAdminConstAppCacheType.BUILT_IN },
    )
    const corruptEmail = await cacheSettings.getAuthEmailConfig()
    expect(corruptEmail).toMatchObject({ authEnable: 0, sendEnable: 0, newUserSignup: 0 })
    await expect(cacheSettings.getAuthOAuthGoogleConfig()).resolves.toEqual({
      authEnable: 0,
      newUserSignup: 0,
    })
    // 缺 key 的通道同样 fail-closed
    await expect(cacheSettings.getAuthOpaqueConfig()).resolves.toEqual({
      authEnable: 0,
      register: 0,
      forget: 0,
      change: 0,
    })

    await settingRepo.extractAppSettingIntoCache()
    const restored = await readCache()
    expect(JSON.parse(restored['app.auth.email']!)).toEqual(EXPECTED_DEFAULTS.email)
    expect(JSON.parse(restored['app.auth.google']!)).toEqual(EXPECTED_DEFAULTS.oauth)
  })

  it('Policy Center 投影器 getEffective 抛错：回退直查并把全部迁移键落 failClosedValue', async () => {
    const policyCenter = app.get(PolicyCenterService)
    const spy = vi
      .spyOn(policyCenter, 'getEffective')
      .mockRejectedValueOnce(new Error('projector exploded'))
    try {
      await settingRepo.extractAppSettingIntoCache()
    } finally {
      spy.mockRestore()
    }

    const cached = await readCache()
    for (const key of WalnutAdminConstMigratedAppSettingKeys) {
      expect(cached[key], key).toBeTypeOf('string')
      expect(JSON.parse(cached[key]!), key).toEqual(POLICY_FAMILY_BY_KEY.get(key)!.failClosedValue)
    }
    const authSettings = await app.get(AppSettingService).getAuthSettings()
    expect(authSettings).toMatchObject({
      email: false,
      phone: false,
      gitee: false,
      github: false,
      google: false,
      opaque: { enable: false, register: false, forget: false },
    })

    await settingRepo.extractAppSettingIntoCache()
    const restored = await readCache()
    expect(JSON.parse(restored['app.auth.email']!)).toEqual(EXPECTED_DEFAULTS.email)
    expect(JSON.parse(restored['app.auth.opaque']!)).toEqual(EXPECTED_DEFAULTS.opaque)
  })
})
