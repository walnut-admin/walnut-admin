import type { ExecutionContext } from '@nestjs/common'
import type { Reflector } from '@nestjs/core'
import type { AppTechCacheAppSettingsService } from '@walnut-server/cache'
import { WalnutAdminConstAppSettingKeys } from '@walnut-server/const/app/cache'
import { WalnutAdminConstDecoratorFunctionalMetadataKey } from '@walnut-server/const/decorator/functional'
import { WalnutAdminExceptionEndPointUnavailable } from '@walnut-server/exceptions/business/app'
import { describe, expect, it } from 'vitest'
import { WalnutAdminGuardFunctional } from '../functional.guard'

/**
 * functional guard 的缺省态语义：
 * - 迁移到 Policy Center 的安全键（app.auth.* 等，含 OPAQUE / OAuth）恒 fail-closed：
 *   缓存缺键 / 坏 JSON / 缺 detailKey / 非对象值一律 50301，避免缓存缺失或损坏时把已关闭
 *   的登录通道放行（fail-open）。
 * - 迁移键必须通过完整对象形状校验（字段齐全、类型/范围符合 registry schema）：部分对象
 *   （如 `{"authEnable":1}`）缺字段时 getter 已 fail-closed，guard 不得仅凭明细键放行。
 * - 通用前端 functional 设置保留历史「缺省放行」口径（坏 JSON / 缺失只在显式 defaultClosed
 *   端点收 50301）；好 JSON 的 1 / 0 / 缺明细键判定不变。
 */

const AUTH_KEY = WalnutAdminConstAppSettingKeys.APP_AUTH_GITHUB
const DETAIL_KEY = 'authEnable'
const GENERIC_KEY = WalnutAdminConstAppSettingKeys.APP_FUNCTIONAL_FRONT
const GENERIC_DETAIL_KEY = 'dark'

const FULL_OAUTH = { authEnable: 1, newUserSignup: 0 } as const
const FULL_OPAQUE = { authEnable: 1, register: 1, forget: 1, change: 1 } as const
const FULL_EMAIL = {
  authEnable: 1,
  sendEnable: 1,
  verifyFigure: 6,
  verifyTtl: 300,
  sendLimit: 5,
  sendTtl: 600,
  newUserSignup: 1,
  dailyLimit: 0,
} as const
const FULL_WECHAT = { authEnable: 1, newUserSignup: 1, loginLimit: 20, loginTtl: 60 } as const

function createContext(): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => ({}),
    }),
    getHandler: () => function functionalGuardSpecHandler() {},
    getClass: () => class FunctionalGuardSpecController {},
  } as unknown as ExecutionContext
}

interface IGuardOptions {
  /** 主键（缺省为迁移后的 app.auth.github） */
  mainKey?: string
  /** getAppSettings 的返回值（显式 null = 缓存整体缺失） */
  settings?: Record<string, unknown> | null
  /** 是否声明 defaultClosed（Google 登录那种「缺省即关闭」的端点） */
  defaultClosed?: boolean
  /** 明细键（缺省 null = 一级开关） */
  detailKey?: string | null
}

function createGuard(options: IGuardOptions = {}) {
  const mainKey = options.mainKey ?? AUTH_KEY
  const metadata = new Map<string, unknown>([
    [WalnutAdminConstDecoratorFunctionalMetadataKey.MAIN_KEY, mainKey],
    [WalnutAdminConstDecoratorFunctionalMetadataKey.DETAIL_KEY, options.detailKey ?? null],
    [WalnutAdminConstDecoratorFunctionalMetadataKey.DEFAULT_CLOSED, options.defaultClosed === true],
  ])

  const reflector = {
    getAllAndOverride: (key: string) => metadata.get(key),
  } as unknown as Reflector

  const settings = options.settings === undefined ? {} : options.settings
  const cacheAppSettingsService = {
    getAppSettings: async () => settings,
  } as unknown as AppTechCacheAppSettingsService

  return new WalnutAdminGuardFunctional(reflector, cacheAppSettingsService)
}

describe('functional guard：安全敏感迁移键 fail-closed', () => {
  const migratedKeys = [
    WalnutAdminConstAppSettingKeys.APP_AUTH_OPAQUE,
    WalnutAdminConstAppSettingKeys.APP_AUTH_GOOGLE,
    WalnutAdminConstAppSettingKeys.APP_AUTH_GITHUB,
    WalnutAdminConstAppSettingKeys.APP_AUTH_GITEE,
  ] as const

  for (const mainKey of migratedKeys) {
    it(`${mainKey}：缓存缺键（即使泛化设置 / 白名单在场）→ 50301（非 defaultClosed）`, async () => {
      const guard = createGuard({
        mainKey,
        settings: {
          [WalnutAdminConstAppSettingKeys.APP_GLOBAL_OS_WHITELIST]: JSON.stringify(['Windows']),
          [WalnutAdminConstAppSettingKeys.APP_GLOBAL_BROWSER_WHITELIST]: JSON.stringify(['Chrome']),
          [WalnutAdminConstAppSettingKeys.APP_FUNCTIONAL_FRONT]: JSON.stringify({ dark: 1 }),
        },
        detailKey: DETAIL_KEY,
      })

      await expect(guard.canActivate(createContext())).rejects.toBeInstanceOf(
        WalnutAdminExceptionEndPointUnavailable,
      )
    })
  }

  it('迁移键坏 JSON / 非字符串 / 非对象 / 缺 detailKey → 50301（旧行为放行已修正）', async () => {
    const cases: Array<unknown> = [
      '{"authEnable": 1',
      'not-json-at-all',
      '{bad',
      JSON.stringify({ other: 1 }),
      JSON.stringify({ [DETAIL_KEY]: true }),
      JSON.stringify({ [DETAIL_KEY]: {} }),
      JSON.stringify([1, 2]),
      JSON.stringify('1'),
      JSON.stringify(null),
      { authEnable: 1 },
      [1, 2],
      42,
      null,
      '',
    ]

    for (const raw of cases) {
      const guard = createGuard({
        settings: { [AUTH_KEY]: raw, [GENERIC_KEY]: JSON.stringify({ dark: 1 }) },
        detailKey: DETAIL_KEY,
      })

      await expect(
        guard.canActivate(createContext()),
        `raw=${JSON.stringify(raw)}`,
      ).rejects.toBeInstanceOf(WalnutAdminExceptionEndPointUnavailable)
    }
  })

  it('迁移键缓存整体为坏形状（数组 / 标量）也按缺失 fail-closed', async () => {
    for (const settings of [[], 'oops', 42] as unknown as Record<string, unknown>[]) {
      const guard = createGuard({
        settings,
        detailKey: DETAIL_KEY,
      })
      await expect(guard.canActivate(createContext())).rejects.toBeInstanceOf(
        WalnutAdminExceptionEndPointUnavailable,
      )
    }
  })

  it('坏 JSON + defaultClosed → 受控 50301（修复前是 SyntaxError 兜底 50000）', async () => {
    const guard = createGuard({
      settings: { [AUTH_KEY]: '{"authEnable": 1' },
      defaultClosed: true,
      detailKey: DETAIL_KEY,
    })

    await expect(guard.canActivate(createContext())).rejects.toBeInstanceOf(
      WalnutAdminExceptionEndPointUnavailable,
    )
  })

  it('迁移键完整合法对象 + detailKey=1 → 放行；detailKey=0 → 50301', async () => {
    const enabled = createGuard({
      settings: { [AUTH_KEY]: JSON.stringify(FULL_OAUTH) },
      detailKey: DETAIL_KEY,
    })
    await expect(enabled.canActivate(createContext())).resolves.toBe(true)

    const disabled = createGuard({
      settings: {
        [AUTH_KEY]: JSON.stringify({ ...FULL_OAUTH, authEnable: 0 }),
      },
      detailKey: DETAIL_KEY,
    })
    await expect(disabled.canActivate(createContext())).rejects.toBeInstanceOf(
      WalnutAdminExceptionEndPointUnavailable,
    )
  })

  it('迁移标量键（无 detailKey）：值为 1 放行、缺失 50301、0 / 非法值关闭', async () => {
    const qrKey = WalnutAdminConstAppSettingKeys.APP_AUTH_QR
    const enabled = createGuard({ mainKey: qrKey, settings: { [qrKey]: JSON.stringify(1) } })
    await expect(enabled.canActivate(createContext())).resolves.toBe(true)

    const enabledRaw = createGuard({ mainKey: qrKey, settings: { [qrKey]: 1 } })
    await expect(enabledRaw.canActivate(createContext())).resolves.toBe(true)

    const missing = createGuard({ mainKey: qrKey, settings: {} })
    await expect(missing.canActivate(createContext())).rejects.toBeInstanceOf(
      WalnutAdminExceptionEndPointUnavailable,
    )

    for (const raw of [0, JSON.stringify(0), 2, JSON.stringify(2), true, 'yes', {}]) {
      const disabled = createGuard({ mainKey: qrKey, settings: { [qrKey]: raw } })
      await expect(
        disabled.canActivate(createContext()),
        `raw=${JSON.stringify(raw)}`,
      ).rejects.toBeInstanceOf(WalnutAdminExceptionEndPointUnavailable)
    }
  })

  it('迁移对象键（无 detailKey / 标量值）不能绕过完整形状校验', async () => {
    const rawScalar = createGuard({ mainKey: AUTH_KEY, settings: { [AUTH_KEY]: 1 } })
    await expect(rawScalar.canActivate(createContext())).rejects.toBeInstanceOf(
      WalnutAdminExceptionEndPointUnavailable,
    )

    const fullWithoutDetail = createGuard({
      mainKey: AUTH_KEY,
      settings: { [AUTH_KEY]: JSON.stringify(FULL_OAUTH) },
    })
    await expect(fullWithoutDetail.canActivate(createContext())).rejects.toBeInstanceOf(
      WalnutAdminExceptionEndPointUnavailable,
    )
  })
})

describe('functional guard：迁移键完整对象形状校验（部分对象 fail-closed）', () => {
  it('opaque 部分对象 {"authEnable":1} / 缺子字段 / 字段类型错 → 50301（残留反例）', async () => {
    const opaqueKey = WalnutAdminConstAppSettingKeys.APP_AUTH_OPAQUE
    const invalidCases: Array<unknown> = [
      { authEnable: 1 },
      { authEnable: 1, register: 1 },
      { authEnable: 1, register: 1, forget: 1 },
      { authEnable: 1, register: 1, forget: 1, change: '1' },
      { authEnable: '1', register: 1, forget: 1, change: 1 },
      { authEnable: true, register: 1, forget: 1, change: 1 },
      { authEnable: 2, register: 1, forget: 1, change: 1 },
      { authEnable: 1, register: 1, forget: 1, change: 1.5 },
      {},
    ]

    for (const raw of invalidCases) {
      const guard = createGuard({
        mainKey: opaqueKey,
        settings: { [opaqueKey]: JSON.stringify(raw) },
        detailKey: 'authEnable',
      })
      await expect(
        guard.canActivate(createContext()),
        `raw=${JSON.stringify(raw)}`,
      ).rejects.toBeInstanceOf(WalnutAdminExceptionEndPointUnavailable)
    }
  })

  it('opaque 完整合法对象放行各子开关；子开关=0 仍 50301；未知 detailKey 关闭', async () => {
    const opaqueKey = WalnutAdminConstAppSettingKeys.APP_AUTH_OPAQUE
    for (const detailKey of ['authEnable', 'register', 'forget', 'change']) {
      const guard = createGuard({
        mainKey: opaqueKey,
        settings: { [opaqueKey]: JSON.stringify(FULL_OPAQUE) },
        detailKey,
      })
      await expect(guard.canActivate(createContext()), detailKey).resolves.toBe(true)
    }

    const registerOff = createGuard({
      mainKey: opaqueKey,
      settings: {
        [opaqueKey]: JSON.stringify({ ...FULL_OPAQUE, register: 0 }),
      },
      detailKey: 'register',
    })
    await expect(registerOff.canActivate(createContext())).rejects.toBeInstanceOf(
      WalnutAdminExceptionEndPointUnavailable,
    )

    const unknownDetail = createGuard({
      mainKey: opaqueKey,
      settings: { [opaqueKey]: JSON.stringify(FULL_OPAQUE) },
      detailKey: 'newUserSignup',
    })
    await expect(unknownDetail.canActivate(createContext())).rejects.toBeInstanceOf(
      WalnutAdminExceptionEndPointUnavailable,
    )
  })

  it('oauth 部分对象 {"authEnable":1} 缺 newUserSignup → 50301；完整对象放行', async () => {
    for (const key of [
      WalnutAdminConstAppSettingKeys.APP_AUTH_GITHUB,
      WalnutAdminConstAppSettingKeys.APP_AUTH_GITEE,
      WalnutAdminConstAppSettingKeys.APP_AUTH_GOOGLE,
    ] as const) {
      const partial = createGuard({
        mainKey: key,
        settings: { [key]: JSON.stringify({ authEnable: 1 }) },
        detailKey: 'authEnable',
      })
      await expect(partial.canActivate(createContext()), key).rejects.toBeInstanceOf(
        WalnutAdminExceptionEndPointUnavailable,
      )

      const full = createGuard({
        mainKey: key,
        settings: { [key]: JSON.stringify(FULL_OAUTH) },
        detailKey: 'authEnable',
      })
      await expect(full.canActivate(createContext()), key).resolves.toBe(true)
    }
  })

  it('email/phone：完整对象放行；缺参与字段失败；历史缺 dailyLimit 允许；类型/范围错关闭', async () => {
    for (const key of [
      WalnutAdminConstAppSettingKeys.APP_AUTH_EMAIL,
      WalnutAdminConstAppSettingKeys.APP_AUTH_PHONE,
    ] as const) {
      const full = createGuard({
        mainKey: key,
        settings: { [key]: JSON.stringify(FULL_EMAIL) },
        detailKey: 'authEnable',
      })
      await expect(full.canActivate(createContext()), key).resolves.toBe(true)

      const legacyEmail = { ...FULL_EMAIL } as Record<string, unknown>
      delete legacyEmail.dailyLimit
      const legacy = createGuard({
        mainKey: key,
        settings: { [key]: JSON.stringify(legacyEmail) },
        detailKey: 'authEnable',
      })
      await expect(legacy.canActivate(createContext()), key).resolves.toBe(true)

      const invalidCases: Array<unknown> = [
        { authEnable: 1 },
        (() => {
          const value = { ...FULL_EMAIL } as Record<string, unknown>
          delete value.sendEnable
          return value
        })(),
        { ...FULL_EMAIL, verifyTtl: '300' },
        { ...FULL_EMAIL, verifyFigure: 3 },
        { ...FULL_EMAIL, newUserSignup: 2 },
      ]
      for (const raw of invalidCases) {
        const guard = createGuard({
          mainKey: key,
          settings: { [key]: JSON.stringify(raw) },
          detailKey: 'authEnable',
        })
        await expect(
          guard.canActivate(createContext()),
          `${key} raw=${JSON.stringify(raw)}`,
        ).rejects.toBeInstanceOf(WalnutAdminExceptionEndPointUnavailable)
      }
    }
  })

  it('wechat / mfa：完整对象放行，缺字段 / 部分对象 / 非法范围 fail-closed', async () => {
    const wechatKey = WalnutAdminConstAppSettingKeys.APP_AUTH_WECHAT
    const wechatFull = createGuard({
      mainKey: wechatKey,
      settings: { [wechatKey]: JSON.stringify(FULL_WECHAT) },
      detailKey: 'authEnable',
    })
    await expect(wechatFull.canActivate(createContext())).resolves.toBe(true)

    for (const raw of [
      { authEnable: 1 },
      { authEnable: 1, newUserSignup: 1, loginLimit: 20 },
      { ...FULL_WECHAT, loginLimit: 0 },
      { ...FULL_WECHAT, loginTtl: '60' },
    ]) {
      const guard = createGuard({
        mainKey: wechatKey,
        settings: { [wechatKey]: JSON.stringify(raw) },
        detailKey: 'authEnable',
      })
      await expect(
        guard.canActivate(createContext()),
        `wechat raw=${JSON.stringify(raw)}`,
      ).rejects.toBeInstanceOf(WalnutAdminExceptionEndPointUnavailable)
    }

    const mfaKey = WalnutAdminConstAppSettingKeys.APP_AUTH_MFA
    const mfaFull = createGuard({
      mainKey: mfaKey,
      settings: { [mfaKey]: JSON.stringify({ methodsRequiredCount: 1 }) },
      detailKey: 'methodsRequiredCount',
    })
    await expect(mfaFull.canActivate(createContext())).resolves.toBe(true)

    for (const raw of [{}, { methodsRequiredCount: 0 }, { methodsRequiredCount: 4 }]) {
      const guard = createGuard({
        mainKey: mfaKey,
        settings: { [mfaKey]: JSON.stringify(raw) },
        detailKey: 'methodsRequiredCount',
      })
      await expect(
        guard.canActivate(createContext()),
        `mfa raw=${JSON.stringify(raw)}`,
      ).rejects.toBeInstanceOf(WalnutAdminExceptionEndPointUnavailable)
    }
  })

  it('完整对象含额外历史字段（如 adminSignup）仍按兼容口径放行', async () => {
    const key = WalnutAdminConstAppSettingKeys.APP_AUTH_EMAIL
    const guard = createGuard({
      mainKey: key,
      settings: {
        [key]: JSON.stringify({ ...FULL_EMAIL, adminSignup: 1 }),
      },
      detailKey: 'authEnable',
    })
    await expect(guard.canActivate(createContext())).resolves.toBe(true)
  })
})

describe('functional guard：通用前端键保留历史缺省放行口径', () => {
  it('坏 JSON + 非 defaultClosed → 按「设置缺失」放行', async () => {
    const guard = createGuard({
      mainKey: GENERIC_KEY,
      settings: { [GENERIC_KEY]: 'not-json-at-all' },
      detailKey: GENERIC_DETAIL_KEY,
    })

    await expect(guard.canActivate(createContext())).resolves.toBe(true)
  })

  it('合法 JSON 但缺 detailKey：非 defaultClosed 放行 / defaultClosed 50301', async () => {
    const openGuard = createGuard({
      mainKey: GENERIC_KEY,
      settings: { [GENERIC_KEY]: JSON.stringify({ fullScreen: 1 }) },
      detailKey: GENERIC_DETAIL_KEY,
    })
    await expect(openGuard.canActivate(createContext())).resolves.toBe(true)

    const closedGuard = createGuard({
      mainKey: GENERIC_KEY,
      settings: { [GENERIC_KEY]: JSON.stringify({ fullScreen: 1 }) },
      defaultClosed: true,
      detailKey: GENERIC_DETAIL_KEY,
    })
    await expect(closedGuard.canActivate(createContext())).rejects.toBeInstanceOf(
      WalnutAdminExceptionEndPointUnavailable,
    )
  })

  it('值不是字符串（对象 / 数组 / 标量 / null）→ 按缺失语义处理，不抛 TypeError', async () => {
    for (const raw of [{ dark: 1 }, [1, 2], 42, null]) {
      const guard = createGuard({
        mainKey: GENERIC_KEY,
        settings: { [GENERIC_KEY]: raw },
        detailKey: GENERIC_DETAIL_KEY,
      })

      await expect(guard.canActivate(createContext())).resolves.toBe(true)
    }

    const closed = createGuard({
      mainKey: GENERIC_KEY,
      settings: { [GENERIC_KEY]: { dark: 1 } },
      defaultClosed: true,
      detailKey: GENERIC_DETAIL_KEY,
    })

    await expect(closed.canActivate(createContext())).rejects.toBeInstanceOf(
      WalnutAdminExceptionEndPointUnavailable,
    )
  })

  it('合法 JSON + detailKey=1 放行；detailKey=0 50301', async () => {
    const enabled = createGuard({
      mainKey: GENERIC_KEY,
      settings: { [GENERIC_KEY]: JSON.stringify({ [GENERIC_DETAIL_KEY]: 1 }) },
      detailKey: GENERIC_DETAIL_KEY,
    })
    await expect(enabled.canActivate(createContext())).resolves.toBe(true)

    const disabled = createGuard({
      mainKey: GENERIC_KEY,
      settings: { [GENERIC_KEY]: JSON.stringify({ [GENERIC_DETAIL_KEY]: 0 }) },
      detailKey: GENERIC_DETAIL_KEY,
    })
    await expect(disabled.canActivate(createContext())).rejects.toBeInstanceOf(
      WalnutAdminExceptionEndPointUnavailable,
    )
  })

  it('一级开关（无 detailKey）：值为 1 放行、缺失仅在 defaultClosed 时 50301', async () => {
    const enabled = createGuard({ mainKey: GENERIC_KEY, settings: { [GENERIC_KEY]: 1 } })
    await expect(enabled.canActivate(createContext())).resolves.toBe(true)

    const missing = createGuard({ mainKey: GENERIC_KEY, settings: {} })
    await expect(missing.canActivate(createContext())).resolves.toBe(true)

    const missingClosed = createGuard({
      mainKey: GENERIC_KEY,
      settings: {},
      defaultClosed: true,
    })
    await expect(missingClosed.canActivate(createContext())).rejects.toBeInstanceOf(
      WalnutAdminExceptionEndPointUnavailable,
    )
  })
})
