import { ALL_ERROR_CODES } from '@walnut/error-presentation'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createRecordingFetch,
  createTestStore,
  failure,
  jsonResponse,
  TEST_NOW,
} from '@/test-support'
import {
  isMobileMfaLanding,
  isMobileResponseSignatureFailure,
  isMobileSessionTerminal,
  resolveMobileDevicePage,
  resolveMobileErrorFromUnknown,
  resolveMobileErrorPresentation,
  translateMobileErrorCopy,
} from '../business/error-presentation'
import {
  configureMobileHttpFlows,
  consumeMobileDeviceLoginNotice,
  getMobileAccountLockedActions,
  maskMobileDeviceId,
  MOBILE_DEVICE_BLOCKED_ROUTE,
  MOBILE_DEVICE_LOCKED_ROUTE,
  openMobileStepUp,
  readMobileDeviceBlockState,
  readMobileDeviceBlockView,
  rememberMobileDeviceLoginNotice,
  resetMobileAccountLockedForTests,
  resetMobileDeviceBlockForTests,
  resetMobileMfaLandingForTests,
  resetMobileStepUpForTests,
  showMobileDeviceBlocked,
} from '../business/flows'
import {
  clearMobileSessionEndNotice,
  consumeMobileSessionEndNotice,
  peekMobileSessionEndNotice,
  rememberMobileSessionEndNotice,
  resetMobileSessionEndNoticeForTests,
} from '../business/session-end-notice'
import { createFetchHttpClient } from '../fetch-client'
import { createTestSigningPort } from './test-signing'

const BASE_URL = 'https://api.example/w/v1'
const FIXED_NONCE = 'f'.repeat(32)

function createClient(
  store: ReturnType<typeof createTestStore>['store'],
  handler: Parameters<typeof createRecordingFetch>[0],
  extra: {
    onSessionCleared?: (reason: 'duplicate' | 'client-mismatch' | 'expired') => void
    onNotify?: (input: unknown) => void
    onAccountLocked?: (input: unknown) => void | Promise<void>
  } = {},
) {
  const recording = createRecordingFetch(handler)
  const signing = createTestSigningPort({
    store,
    now: () => TEST_NOW,
    nonce: () => FIXED_NONCE,
  })
  const client = createFetchHttpClient({
    baseURL: BASE_URL,
    sessionStore: store,
    fetch: recording.fetch,
    now: () => TEST_NOW,
    nonce: () => FIXED_NONCE,
    signing,
    language: () => 'zh_CN',
    ...(extra.onSessionCleared === undefined ? {} : { onSessionCleared: extra.onSessionCleared }),
    ...(extra.onNotify === undefined ? {} : { onNotify: extra.onNotify }),
    ...(extra.onAccountLocked === undefined ? {} : { onAccountLocked: extra.onAccountLocked }),
  })
  return { client, calls: recording.calls }
}

function withMeta(code: number, msg: string, meta: Record<string, unknown>) {
  return { ...failure(code, msg), meta }
}

function configureFlows(current = 'home') {
  const spies = {
    toAccountLocked: vi.fn(),
    toStepUp: vi.fn(),
    toSignRecovery: vi.fn(),
    toDeviceBlocked: vi.fn(),
    toDeviceLocked: vi.fn(),
    toMfaRequired: vi.fn(),
  }
  configureMobileHttpFlows({ ...spies, currentRouteName: () => current })
  return spies
}

describe('mobile error-presentation adapter（resolver 机械翻译）', () => {
  it('40606 → device-locked：refresh/logout 动作、warning、locked、copy key', () => {
    const resolution = resolveMobileErrorPresentation(40606)
    expect(resolution).toMatchObject({
      ui: 'page',
      page: 'device-locked',
      severity: 'warning',
      locked: true,
      copy: {
        titleKey: 'errors.deviceLocked.title',
        messageKey: 'errors.deviceLocked.message',
        fallbackTitle: '设备已被锁定',
      },
    })
    expect(resolution.actions).toEqual(['route', 'refresh', 'logout'])
    expect(resolution.tags).toEqual(['device-locked'])
    expect(resolveMobileDevicePage(resolution)).toBe('device-locked')
    expect(MOBILE_DEVICE_LOCKED_ROUTE).toBe('device-locked')
  })

  it('40607 → device-blocked：logout/clear-session（无 refresh）、error、locked、copy key', () => {
    const resolution = resolveMobileErrorPresentation(40607)
    expect(resolution).toMatchObject({
      ui: 'page',
      page: 'device-blocked',
      severity: 'error',
      locked: true,
      copy: {
        titleKey: 'errors.deviceBlocked.title',
        messageKey: 'errors.deviceBlocked.message',
        fallbackTitle: '设备已被禁用',
      },
    })
    expect(resolution.actions).toEqual(['route', 'logout', 'clear-session'])
    expect(resolution.actions).not.toContain('refresh')
    expect(resolution.tags).toEqual(['device-banned'])
    expect(resolveMobileDevicePage(resolution)).toBe('device-blocked')
    expect(MOBILE_DEVICE_BLOCKED_ROUTE).toBe('device-blocked')
  })

  it('40102 变体：forceQuit → 登录 terminal/once；rotate → silent 保留会话；deviceBanned → 设备页', () => {
    const forced = resolveMobileErrorPresentation(40102, {
      meta: { revokeReason: 'forceQuitOffline' },
    })
    expect(forced).toMatchObject({ page: 'login', once: true, source: 'variant' })
    expect(forced.actions).toEqual(['route', 'terminal'])
    expect(forced.tags).toEqual(['session-ended', 'force-quit'])
    expect(isMobileSessionTerminal(forced)).toBe(true)

    // mobile 保持 BASE：rotate 并发宽限 = silent，不终态（与 miniapp 特例相反，不统一）。
    const rotate = resolveMobileErrorPresentation(40102, { meta: { revokeReason: 'rotate' } })
    // resolver 的 `silent` 动作派生 ui = 'none'（无任何 UI）。
    expect(rotate.ui).toBe('none')
    expect(rotate.page).toBeUndefined()
    expect(rotate.tags).toEqual([])
    expect(isMobileSessionTerminal(rotate)).toBe(false)

    const banned = resolveMobileErrorPresentation(40102, {
      meta: { revokeReason: 'deviceBanned' },
    })
    expect(banned).toMatchObject({ page: 'device-blocked', once: false })
    expect(banned.actions).toEqual(['route', 'logout', 'clear-session'])
    expect(resolveMobileDevicePage(banned)).toBe('device-blocked')
  })

  it('40114 / 40115 → inline + MFA tags（不落 Web 路由 / 不产生设备页）', () => {
    for (const code of [40114, 40115]) {
      const resolution = resolveMobileErrorPresentation(code)
      expect(resolution.ui).toBe('inline')
      expect(resolution.page).toBeUndefined()
      expect(resolution.notAllowedType).toBeUndefined()
      expect(isMobileMfaLanding(resolution)).toBe(true)
      expect(resolveMobileDevicePage(resolution)).toBeNull()
    }
    expect(resolveMobileErrorPresentation(40114).tags).toEqual(['mfa-required'])
    expect(resolveMobileErrorPresentation(40115).tags).toEqual(['mfa-verify-failed'])
  })

  it('40118 → account-locked：route + logout（native 无 retry / 无解锁面板）', () => {
    const resolution = resolveMobileErrorPresentation(40118)
    expect(resolution).toMatchObject({ page: 'account-locked', source: 'override' })
    expect(resolution.actions).toEqual(['route', 'logout'])
    expect(getMobileAccountLockedActions()).toEqual(['route', 'logout'])
    expect(resolveMobileDevicePage(resolution)).toBeNull()
  })

  it('40119：有 challengeId → step-up 页；无 → silent + sign-recovery', () => {
    const meta = {
      challengeId: 'ch_1',
      needsVerification: true,
      level: 'account_critical',
      operationType: 'identity_manage',
      availableMethods: ['mfa'],
      preferredMethod: 'mfa',
    }
    const withChallenge = resolveMobileErrorPresentation(40119, { meta })
    expect(withChallenge).toMatchObject({ ui: 'page', page: 'step-up' })
    expect(withChallenge.actions).toEqual(['route', 'step-up'])
    expect(withChallenge.tags).toEqual(['step-up'])

    const withoutChallenge = resolveMobileErrorPresentation(40119, {
      meta: { ...meta, challengeId: '' },
    })
    expect(withoutChallenge.ui).toBe('none')
    expect(withoutChallenge.tags).toEqual(['sign-recovery'])
    expect(withoutChallenge.page).toBeUndefined()
    expect(resolveMobileDevicePage(withoutChallenge)).toBeNull()
  })

  it('40122 locked + inline；40125–29 自愈 silent / 40127 rotation 不终态 / 非 rotate 终态', () => {
    const capability = resolveMobileErrorPresentation(40122)
    expect(capability).toMatchObject({ ui: 'inline', locked: true })
    expect(capability.page).toBeUndefined()
    expect(isMobileSessionTerminal(capability)).toBe(false)

    // 40125 / 40126 / 40129 为自愈 silent（ui none）；40128 为 business（native inline）——都不终态、不跳页。
    for (const code of [40125, 40126, 40129]) {
      const resolution = resolveMobileErrorPresentation(code)
      expect(resolution.ui).toBe('none')
      expect(isMobileSessionTerminal(resolution)).toBe(false)
    }
    expect(resolveMobileErrorPresentation(40128).ui).toBe('inline')

    const rotating = resolveMobileErrorPresentation(40127, {
      meta: { reason: 'rotation_in_progress' },
    })
    expect(rotating.ui).toBe('none')
    expect(isMobileSessionTerminal(rotating)).toBe(false)

    const revoked = resolveMobileErrorPresentation(40127, { meta: { reason: 'key_state_revoked' } })
    expect(revoked).toMatchObject({ page: 'login', once: true })
    expect(revoked.actions).toEqual(['route', 'terminal'])
    expect(isMobileSessionTerminal(revoked)).toBe(true)
  })

  it('40099 response-signature：仅 stage=response-signature 时给专属 tag / copy / severity', () => {
    const plain = resolveMobileErrorPresentation(40099)
    expect(plain.ui).toBe('inline')
    expect(plain.tags).toEqual([])
    expect(isMobileResponseSignatureFailure(plain)).toBe(false)

    const signed = resolveMobileErrorPresentation(40099, { kind: 'response-signature' })
    expect(signed).toMatchObject({
      ui: 'inline',
      severity: 'error',
      source: 'override',
      copy: {
        messageKey: 'errors.responseSignature.message',
        fallbackMessage: '响应完整性校验失败，请重试。',
      },
    })
    expect(signed.tags).toEqual(['response-signature'])
    expect(isMobileResponseSignatureFailure(signed)).toBe(true)

    const fromError = resolveMobileErrorFromUnknown(
      Object.assign(new Error('响应完整性校验失败，请重试'), {
        code: 40099,
        kind: 'response-signature',
      }),
    )
    expect(fromError?.tags).toEqual(['response-signature'])
  })

  it('未知码：native 安全 inline fallback，不落登录 / 设备页 / MFA', () => {
    const resolution = resolveMobileErrorPresentation(99999)
    expect(resolution).toMatchObject({
      known: false,
      ui: 'inline',
      locked: true,
      source: 'unknown-fallback',
      tags: ['unknown-code'],
    })
    expect(resolution.page).toBeUndefined()
    expect(isMobileSessionTerminal(resolution)).toBe(false)
    expect(resolveMobileDevicePage(resolution)).toBeNull()
  })

  it('90 码 × mobile：绝不 toast / not-allowed / notAllowedType；page 都在本端可承接槽位内', () => {
    const supportedPages = new Set([
      'device-blocked',
      'device-locked',
      'login',
      'account-locked',
      'step-up',
    ])
    for (const code of ALL_ERROR_CODES) {
      const resolution = resolveMobileErrorPresentation(code)
      expect(resolution.ui, `code ${code} ui`).not.toBe('toast')
      expect(resolution.page, `code ${code} page`).not.toBe('not-allowed')
      expect(resolution.notAllowedType, `code ${code} notAllowedType`).toBeUndefined()
      if (resolution.page !== undefined) {
        expect(supportedPages.has(resolution.page), `code ${code} page ${resolution.page}`).toBe(
          true,
        )
      }
    }
  })

  it('copy → 文案：mobile 无 i18n 目录，直接使用 fallback（缺 fallback 回落服务端 msg）', () => {
    expect(translateMobileErrorCopy(resolveMobileErrorPresentation(40607).copy)).toEqual({
      title: '设备已被禁用',
      message: '此设备已被管理员停用，暂时无法访问或登录。请使用其他设备或联系管理员。',
    })
    expect(
      translateMobileErrorCopy({ messageKey: 'x.y' }, { serverMessage: '服务端文案' }),
    ).toEqual({ title: '', message: '服务端文案' })
  })
})

describe('mobile 全局表现收口（fetch-client → resolver → flows / notice）', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    resetMobileAccountLockedForTests()
    resetMobileStepUpForTests()
    resetMobileDeviceBlockForTests()
    resetMobileSessionEndNoticeForTests()
    resetMobileMfaLandingForTests()
    configureMobileHttpFlows(null)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    resetMobileAccountLockedForTests()
    resetMobileStepUpForTests()
    resetMobileDeviceBlockForTests()
    resetMobileSessionEndNoticeForTests()
    resetMobileMfaLandingForTests()
    configureMobileHttpFlows(null)
  })

  it('40607 → onForbidden → replace device-blocked；记录脱敏设备号；不清会话 / 不 notify / 不重试', async () => {
    const { store } = createTestStore({ realm: 'admin', withSession: true })
    const flows = configureFlows()
    const notify = vi.fn()
    let calls = 0
    const { client } = createClient(
      store,
      () => {
        calls += 1
        return jsonResponse(failure(40607, '设备已被禁用'), 406)
      },
      { onNotify: notify },
    )

    await expect(client.get({ url: '/system/user/me' })).rejects.toMatchObject({
      code: 40607,
      kind: 'forbidden',
      message: '设备已被禁用',
    })

    expect(flows.toDeviceBlocked).toHaveBeenCalledTimes(1)
    expect(flows.toDeviceLocked).not.toHaveBeenCalled()
    expect(calls).toBe(1) // 不自动重试
    expect(notify).not.toHaveBeenCalled()
    expect(store.getSession()).not.toBeNull()

    const state = readMobileDeviceBlockState()
    expect(state).toMatchObject({
      kind: 'blocked',
      code: 40607,
      rawDeviceId: `d1_${'a'.repeat(32)}`,
      maskedDeviceId: 'd1_••••••aaaa',
    })
    expect(state?.resolution.page).toBe('device-blocked')
    const view = readMobileDeviceBlockView('blocked')
    expect(view).toMatchObject({ severity: 'error', canRecheck: false, canLogout: true })
    expect(view.actions).toEqual(['route', 'logout', 'clear-session'])
  })

  it('40606 → onForbidden → replace device-locked；保留会话；动作含手动「重新检测」', async () => {
    const { store } = createTestStore({ realm: 'admin', withSession: true })
    const flows = configureFlows()
    const { client } = createClient(store, () => jsonResponse(failure(40606, '设备已被锁定'), 406))

    await expect(client.get({ url: '/system/user/me' })).rejects.toMatchObject({
      code: 40606,
      kind: 'forbidden',
    })

    expect(flows.toDeviceLocked).toHaveBeenCalledTimes(1)
    expect(flows.toDeviceBlocked).not.toHaveBeenCalled()
    expect(store.getSession()).not.toBeNull()
    const view = readMobileDeviceBlockView('locked')
    expect(view).toMatchObject({ severity: 'warning', canRecheck: true, canLogout: true })
    expect(view.actions).toEqual(['route', 'refresh', 'logout'])
  })

  it('40607 并发 / 重复（onForbidden + call() 收口）只 replace 一次（不循环跳转）', async () => {
    const { store } = createTestStore({ realm: 'admin', withSession: true })
    const flows = configureFlows()
    const { client } = createClient(store, () => jsonResponse(failure(40607, '设备已被禁用'), 406))

    const results = await Promise.all(
      [client.get({ url: '/system/user/me' }), client.get({ url: '/system/other' })].map((p) =>
        p.catch((reason: unknown) => reason),
      ),
    )
    for (const result of results) expect(result).toMatchObject({ code: 40607 })
    expect(flows.toDeviceBlocked).toHaveBeenCalledTimes(1)
  })

  it('40102 + forceQuitOnline → 清态 + 回调 expired + 一次性原因；不落设备页；consume 一次', async () => {
    const { store } = createTestStore({ realm: 'admin', withSession: true })
    const flows = configureFlows()
    const cleared = vi.fn()
    const notify = vi.fn()
    const { client } = createClient(
      store,
      () => jsonResponse(withMeta(40102, '会话已结束', { revokeReason: 'forceQuitOnline' }), 401),
      { onSessionCleared: cleared, onNotify: notify },
    )

    await expect(client.get({ url: '/system/user/me' })).rejects.toMatchObject({
      code: 40102,
      kind: 'session-terminal',
      sessionEnded: true,
    })

    expect(store.getSession()).toBeNull()
    expect(cleared).toHaveBeenCalledWith('expired')
    expect(notify).not.toHaveBeenCalled()
    expect(flows.toDeviceBlocked).not.toHaveBeenCalled()

    const notice = consumeMobileSessionEndNotice()
    expect(notice).toMatchObject({
      kind: 'force-quit',
      reason: 'forceQuitOnline',
      fallbackTitle: '已被强制下线',
      present: true,
    })
    expect(consumeMobileSessionEndNotice()).toBeNull()
    expect(peekMobileSessionEndNotice()).toBeNull()
  })

  it('40102 + rotate：mobile 保持 silent（保留会话、不回调、不记录原因）', async () => {
    const { store } = createTestStore({ realm: 'admin', withSession: true })
    const flows = configureFlows()
    const cleared = vi.fn()
    const { client } = createClient(
      store,
      () => jsonResponse(withMeta(40102, 'rotate grace', { revokeReason: 'rotate' }), 401),
      { onSessionCleared: cleared },
    )

    await expect(client.get({ url: '/system/user/me' })).rejects.toMatchObject({
      code: 40102,
      kind: 'refresh-race',
    })

    expect(store.getSession()).not.toBeNull()
    expect(cleared).not.toHaveBeenCalled()
    expect(flows.toDeviceBlocked).not.toHaveBeenCalled()
    expect(peekMobileSessionEndNotice()).toBeNull()
  })

  it('40101 → refresh 返回 40102 + revokeReason：onSessionExpired 消费透传 meta → 原因 notice', async () => {
    const { store } = createTestStore({ realm: 'admin', withSession: true })
    const flows = configureFlows()
    const cleared = vi.fn()
    const { client } = createClient(
      store,
      ({ url }) => {
        if (url.endsWith('/auth/refresh')) {
          return jsonResponse(
            withMeta(40102, 'refresh token expired', { revokeReason: 'userKickOther' }),
            401,
          )
        }
        return jsonResponse(failure(40101, 'access token expired'), 401)
      },
      { onSessionCleared: cleared },
    )

    await expect(client.get({ url: '/system/user/me' })).rejects.toMatchObject({ code: 40102 })

    expect(store.getSession()).toBeNull()
    expect(cleared).toHaveBeenCalledWith('expired')
    expect(flows.toDeviceBlocked).not.toHaveBeenCalled()
    expect(consumeMobileSessionEndNotice()).toMatchObject({
      kind: 'force-quit',
      reason: 'userKickOther',
      fallbackTitle: '已在其他设备登录',
    })
  })

  it('40102 + deviceBanned → 清态 + resolver variant 落 device-blocked（非登录页）', async () => {
    const { store } = createTestStore({ realm: 'admin', withSession: true })
    const flows = configureFlows()
    const cleared = vi.fn()
    const { client } = createClient(
      store,
      () => jsonResponse(withMeta(40102, 'device banned', { revokeReason: 'deviceBanned' }), 401),
      { onSessionCleared: cleared },
    )

    await expect(client.get({ url: '/system/user/me' })).rejects.toMatchObject({
      code: 40102,
      sessionEnded: true,
    })

    expect(store.getSession()).toBeNull()
    expect(cleared).toHaveBeenCalledWith('expired')
    expect(flows.toDeviceBlocked).toHaveBeenCalledTimes(1)
    expect(readMobileDeviceBlockState()).toMatchObject({ kind: 'blocked', code: 40102 })
    expect(peekMobileSessionEndNotice()).toBeNull()
  })

  it('40109 duplicateAuth → 一次性 duplicateAuth 原因；40127 rotation 不记录', async () => {
    const { store } = createTestStore({ realm: 'admin', withSession: true })
    configureFlows()
    const { client } = createClient(store, () => jsonResponse(failure(40109, '重复登录'), 401))
    await expect(client.get({ url: '/system/user/me' })).rejects.toMatchObject({ code: 40109 })
    expect(consumeMobileSessionEndNotice()).toMatchObject({
      kind: 'duplicate',
      reason: 'duplicateAuth',
    })

    resetMobileSessionEndNoticeForTests()
    const rotated = createTestStore({ realm: 'admin', withSession: true })
    configureFlows()
    const { client: rotationClient } = createClient(rotated.store, () =>
      jsonResponse(withMeta(40127, '会话密钥轮换中', { reason: 'rotation_in_progress' }), 401),
    )
    await expect(rotationClient.get({ url: '/system/user/me' })).rejects.toMatchObject({
      code: 40127,
    })
    expect(rotated.store.getSession()).not.toBeNull()
    expect(peekMobileSessionEndNotice()).toBeNull()
  })

  it('40114 / 40115 非登录页 → 统一落登录页 MFA 步骤；已在 login / sign-recovery 不切页', async () => {
    const { store } = createTestStore({ realm: 'admin', withSession: true })
    let flows = configureFlows('home')
    let { client } = createClient(store, () => jsonResponse(failure(40114, '需要 MFA 验证'), 401))
    await expect(client.get({ url: '/system/user/me' })).rejects.toMatchObject({ code: 40114 })
    expect(flows.toMfaRequired).toHaveBeenCalledTimes(1)
    expect(store.getSession()).not.toBeNull()
    expect(peekMobileSessionEndNotice()).toBeNull()

    resetMobileMfaLandingForTests()
    flows = configureFlows('profile')
    const second = createTestStore({ realm: 'admin', withSession: true })
    ;({ client } = createClient(second.store, () =>
      jsonResponse(failure(40115, 'MFA 验证失败'), 401),
    ))
    await expect(client.get({ url: '/system/user/me' })).rejects.toMatchObject({ code: 40115 })
    expect(flows.toMfaRequired).toHaveBeenCalledTimes(1)

    for (const route of ['login', 'sign-recovery']) {
      resetMobileMfaLandingForTests()
      flows = configureFlows(route)
      const inline = createTestStore({ realm: 'admin', withSession: true })
      const inlineClient = createClient(inline.store, () =>
        jsonResponse(failure(40115, 'MFA 验证失败'), 401),
      ).client
      await expect(inlineClient.get({ url: '/system/user/me' })).rejects.toMatchObject({
        code: 40115,
      })
      expect(flows.toMfaRequired, `route ${route}`).not.toHaveBeenCalled()
    }
  })

  it('40122 能力拒绝：保留会话、不导航、不记录原因（resolver inline + locked）', async () => {
    const { store } = createTestStore({ realm: 'admin', withSession: true })
    const flows = configureFlows()
    const notify = vi.fn()
    const { client } = createClient(store, () => jsonResponse(failure(40122, 'not allowed'), 401), {
      onNotify: notify,
    })

    await expect(client.get({ url: '/system/user/me' })).rejects.toMatchObject({
      code: 40122,
      kind: 'capability',
    })
    expect(store.getSession()).not.toBeNull()
    expect(flows.toDeviceBlocked).not.toHaveBeenCalled()
    expect(flows.toMfaRequired).not.toHaveBeenCalled()
    expect(peekMobileSessionEndNotice()).toBeNull()
  })

  it('40118：走既有 onAccountLocked 出口（resolver 文案 / 仅 logout 动作）', async () => {
    const { store } = createTestStore({ realm: 'admin', withSession: true })
    configureFlows()
    const onAccountLocked = vi.fn()
    const { client } = createClient(
      store,
      () => jsonResponse(failure(40118, '账号已被锁定'), 401),
      {
        onAccountLocked,
      },
    )

    await expect(client.get({ url: '/system/user/me' })).rejects.toMatchObject({
      code: 40118,
      kind: 'account-locked',
    })
    expect(onAccountLocked).toHaveBeenCalledTimes(1)
    expect(store.getSession()).not.toBeNull()
    expect(getMobileAccountLockedActions()).toEqual(['route', 'logout'])
  })

  it('40099（普通 / response-signature）无全局导航与 notice；不误当设备页 / 登录页', async () => {
    const { store } = createTestStore({ realm: 'admin', withSession: true })
    const flows = configureFlows()
    const { client } = createClient(store, () => jsonResponse(failure(40099, '参数错误'), 401))
    await expect(client.get({ url: '/system/user/me' })).rejects.toMatchObject({ code: 40099 })
    expect(flows.toDeviceBlocked).not.toHaveBeenCalled()
    expect(flows.toMfaRequired).not.toHaveBeenCalled()
    expect(peekMobileSessionEndNotice()).toBeNull()
    expect(isMobileResponseSignatureFailure(resolveMobileErrorPresentation(40099))).toBe(false)
  })
})

describe('mobile 设备页 / step-up 状态模块', () => {
  beforeEach(() => {
    resetMobileDeviceBlockForTests()
    resetMobileMfaLandingForTests()
    resetMobileStepUpForTests()
    configureMobileHttpFlows(null)
  })

  afterEach(() => {
    resetMobileDeviceBlockForTests()
    resetMobileMfaLandingForTests()
    resetMobileStepUpForTests()
    configureMobileHttpFlows(null)
  })

  it('maskMobileDeviceId：首 3 / 尾 4 + 固定掩码；短编号不全露', () => {
    expect(maskMobileDeviceId(`d1_${'a'.repeat(32)}`)).toBe('d1_••••••aaaa')
    expect(maskMobileDeviceId('abcdefgh')).toBe('ab••••gh')
    expect(maskMobileDeviceId('abc')).toBe('••••')
    expect(maskMobileDeviceId('')).toBe('')
  })

  it('showMobileDeviceBlocked：resolver page 不符（如传 40606）时不记录 / 不导航', () => {
    const flows = configureFlows()
    expect(showMobileDeviceBlocked({ code: 40606 })).toBe(false)
    expect(flows.toDeviceBlocked).not.toHaveBeenCalled()
    expect(readMobileDeviceBlockState()).toBeNull()
  })

  it('设备页退出原因一次性：remember → consume；再 consume 为 null', () => {
    rememberMobileDeviceLoginNotice('blocked')
    expect(consumeMobileDeviceLoginNotice()).toBe('blocked')
    expect(consumeMobileDeviceLoginNotice()).toBeNull()
  })

  it('40119 无 challengeId → openMobileStepUp 不导航 / 直接 false（sign-recovery 不进通用页）', async () => {
    const flows = configureFlows()
    await expect(
      openMobileStepUp({
        meta: {
          needsVerification: true,
          level: 'account_critical',
          operationType: 'identity_manage',
        },
      }),
    ).resolves.toBe(false)
    expect(flows.toStepUp).not.toHaveBeenCalled()
  })
})

describe('mobile session-end notice 模块（describeSessionEndNotice 消费）', () => {
  beforeEach(() => resetMobileSessionEndNoticeForTests())
  afterEach(() => resetMobileSessionEndNoticeForTests())

  it('仅终态码记录；present:false / deviceBanned 不记；40102 无 meta 回落 generic', () => {
    expect(rememberMobileSessionEndNotice({ code: 40118 })).toBeNull()
    expect(rememberMobileSessionEndNotice({ code: 40102 })).toMatchObject({
      kind: 'generic',
      reason: 'generic',
    })

    const forced = rememberMobileSessionEndNotice({
      code: 40102,
      meta: { revokeReason: 'currentRoleBanned' },
    })
    expect(forced).toMatchObject({ kind: 'role-banned', reason: 'currentRoleBanned' })
    expect(
      rememberMobileSessionEndNotice({ code: 40102, meta: { revokeReason: 'rotate' } }),
    ).toBeNull()
    expect(
      rememberMobileSessionEndNotice({ code: 40102, meta: { revokeReason: 'deviceBanned' } }),
    ).toBeNull()
    expect(peekMobileSessionEndNotice()).toMatchObject({ reason: 'currentRoleBanned' })
    clearMobileSessionEndNotice()
    expect(peekMobileSessionEndNotice()).toBeNull()
  })
})
