import type { StepUpPort } from '@walnut/request/types'
import { WalnutAdminConstAppResponseCode as Code } from '@walnut/contract'
import { errorKindForPolicy, resolveCodePolicy } from '@walnut/request/code-policy'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createRecordingFetch,
  createTestStore,
  failure,
  headerOf,
  jsonResponse,
  success,
  TEST_NOW,
} from '@/test-support'
import {
  configureMobileHttpFlows,
  createMobileAccountLockedEffect,
  createMobileStepUpPort,
  getMobileAccountLockedMessage,
  MOBILE_ACCOUNT_LOCKED_FALLBACK,
  MOBILE_ACCOUNT_LOCKED_ROUTE,
  MOBILE_STEP_UP_ROUTE,
  pickMobileAccountLockedMessage,
  readMobileStepUpState,
  resetMobileAccountLockedForTests,
  resetMobileStepUpForTests,
  resolveMobileStepUp,
} from '../business/flows'
import { MOBILE_CODE_OVERRIDES } from '../business/policy'
import { createFetchHttpClient } from '../fetch-client'
import { createTestSigningPort } from './test-signing'

const BASE_URL = 'https://api.example/w/v1'
const FIXED_NONCE = 'f'.repeat(32)

function createClient(
  store: ReturnType<typeof createTestStore>['store'],
  handler: Parameters<typeof createRecordingFetch>[0],
  extra: {
    onAccountLocked?: (input: unknown) => void | Promise<void>
    onNotify?: (input: unknown) => void
    stepUp?: StepUpPort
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
    ...(extra.onAccountLocked === undefined ? {} : { onAccountLocked: extra.onAccountLocked }),
    ...(extra.onNotify === undefined ? {} : { onNotify: extra.onNotify }),
    ...(extra.stepUp === undefined ? {} : { stepUp: extra.stepUp }),
  })
  return { client, calls: recording.calls }
}

const STEP_UP_META = {
  challengeId: 'ch_step_up_1',
  needsVerification: true,
  level: 'account_critical',
  operationType: 'identity_manage',
  availableMethods: ['mfa'],
  preferredMethod: 'mfa',
}

describe('错误码收尾（mobile-app）：40118 锁定页 / 40119 step-up / 40100 三端对齐', () => {
  beforeEach(() => {
    resetMobileAccountLockedForTests()
    resetMobileStepUpForTests()
    configureMobileHttpFlows(null)
  })

  afterEach(() => {
    resetMobileAccountLockedForTests()
    resetMobileStepUpForTests()
    configureMobileHttpFlows(null)
  })

  it('40118：走 onAccountLocked 出口；错误以 account-locked 抛出，保留会话、不 notify、不重试', async () => {
    const { store } = createTestStore({ realm: 'admin', withSession: true })
    const onAccountLocked = vi.fn()
    const notify = vi.fn()
    const businessCalls: number[] = []
    const { client } = createClient(
      store,
      () => {
        businessCalls.push(1)
        return jsonResponse(failure(40118, '账号已被锁定'), 401)
      },
      { onAccountLocked, onNotify: notify },
    )

    await expect(client.get({ url: '/system/user/me' })).rejects.toMatchObject({
      code: 40118,
      kind: 'account-locked',
      message: '账号已被锁定',
    })

    expect(onAccountLocked).toHaveBeenCalledTimes(1)
    expect(onAccountLocked).toHaveBeenCalledWith(
      expect.objectContaining({ code: 40118, msg: '账号已被锁定' }),
    )
    expect(businessCalls).toHaveLength(1) // 不自动重试
    expect(store.getSession()).not.toBeNull() // 不清态（锁定页主操作才清）
    expect(notify).not.toHaveBeenCalled()
  })

  it('40118 锁定页 effect：导航到 account-locked；并发 / 短时间重复只跳一次；文案跟随中文服务端', async () => {
    const toAccountLocked = vi.fn()
    const toStepUp = vi.fn()
    configureMobileHttpFlows({ toAccountLocked, toStepUp, toSignRecovery: vi.fn() })
    const effect = createMobileAccountLockedEffect()

    await Promise.all([
      effect({ code: 40118, msg: '账号已被锁定' }),
      effect({ code: 40118, msg: '账号已被锁定' }),
    ])

    expect(toAccountLocked).toHaveBeenCalledTimes(1)
    expect(toStepUp).not.toHaveBeenCalled()
    expect(MOBILE_ACCOUNT_LOCKED_ROUTE).toBe('account-locked')
    expect(getMobileAccountLockedMessage()).toBe('账号已被锁定')

    resetMobileAccountLockedForTests()
    expect(getMobileAccountLockedMessage()).toBe(MOBILE_ACCOUNT_LOCKED_FALLBACK)
  })

  it('40118 锁定页文案：服务端 en_US msg（Account Locked）回落 resolver 中文兜底（不只拦某个英文常量）', async () => {
    const toAccountLocked = vi.fn()
    configureMobileHttpFlows({ toAccountLocked, toStepUp: vi.fn(), toSignRecovery: vi.fn() })
    const effect = createMobileAccountLockedEffect()

    await effect({ code: 40118, msg: 'Account Locked' })
    expect(toAccountLocked).toHaveBeenCalledTimes(1)
    expect(getMobileAccountLockedMessage()).toBe(MOBILE_ACCOUNT_LOCKED_FALLBACK)
    expect(getMobileAccountLockedMessage()).toContain('账号已被锁定')
    expect(getMobileAccountLockedMessage()).not.toContain('Account Locked')

    // 判据按是否含中文：英文 / 其它语言 / 空串都回落中文兜底；中文服务端文案仍然优先
    expect(pickMobileAccountLockedMessage('Account Locked')).toBe(MOBILE_ACCOUNT_LOCKED_FALLBACK)
    expect(pickMobileAccountLockedMessage('アカウントがロックされています')).toBe(
      MOBILE_ACCOUNT_LOCKED_FALLBACK,
    )
    expect(pickMobileAccountLockedMessage('')).toBe(MOBILE_ACCOUNT_LOCKED_FALLBACK)
    expect(pickMobileAccountLockedMessage('账号已被锁定')).toBe('账号已被锁定')
  })

  it('40119：StepUpPort 返回 true → 重放原请求一次成功；不 notify', async () => {
    const { store } = createTestStore({ realm: 'admin', withSession: true })
    const notify = vi.fn()
    const verify = vi.fn(async () => true)
    let businessCalls = 0
    const { client } = createClient(
      store,
      () => {
        businessCalls += 1
        return businessCalls === 1
          ? jsonResponse(
              { code: 40119, msg: '敏感操作需要确认', data: null, meta: STEP_UP_META },
              401,
            )
          : jsonResponse(success({ ok: true }))
      },
      { onNotify: notify, stepUp: { verify } },
    )

    await expect(client.get({ url: '/system/user/me' })).resolves.toEqual({ ok: true })

    expect(verify).toHaveBeenCalledTimes(1)
    expect(verify).toHaveBeenCalledWith({ meta: STEP_UP_META, code: 40119 })
    expect(businessCalls).toBe(2) // 首次 + 一次重放
    expect(notify).not.toHaveBeenCalled()
  })

  it('40119：StepUpPort 返回一次性 ticket → 重放请求带 X-Sign-Ticket（一次重放后随 state 消失）', async () => {
    const { store } = createTestStore({ realm: 'admin', withSession: true })
    const verify = vi.fn(async () => ({
      ticket: 'st_mobile_ticket',
      expiresAt: Date.now() + 45_000,
    }))
    let businessCalls = 0
    const { client, calls } = createClient(
      store,
      () => {
        businessCalls += 1
        return businessCalls === 1
          ? jsonResponse(
              { code: 40119, msg: '敏感操作需要确认', data: null, meta: STEP_UP_META },
              401,
            )
          : jsonResponse(success({ ok: true }))
      },
      { stepUp: { verify } },
    )

    await expect(client.get({ url: '/system/user/me' })).resolves.toEqual({ ok: true })

    expect(verify).toHaveBeenCalledTimes(1)
    expect(businessCalls).toBe(2)
    // 首次请求不带票；重放请求在签名前写入 X-Sign-Ticket
    expect(headerOf(calls[0]!, 'X-Sign-Ticket')).toBeUndefined()
    expect(headerOf(calls[1]!, 'X-Sign-Ticket')).toBe('st_mobile_ticket')
  })

  it('40119：StepUpPort 返回 false → 不重放、notify 一次、错误为 step-up', async () => {
    const { store } = createTestStore({ realm: 'admin', withSession: true })
    const notify = vi.fn()
    const verify = vi.fn(async () => false)
    let businessCalls = 0
    const { client } = createClient(
      store,
      () => {
        businessCalls += 1
        return jsonResponse(
          { code: 40119, msg: '敏感操作需要确认', data: null, meta: STEP_UP_META },
          401,
        )
      },
      { onNotify: notify, stepUp: { verify } },
    )

    await expect(client.get({ url: '/system/user/me' })).rejects.toMatchObject({
      code: 40119,
      kind: 'step-up',
      message: '敏感操作需要确认',
    })
    expect(businessCalls).toBe(1)
    expect(notify).toHaveBeenCalledTimes(1)
  })

  it('40119 与 40115 不共用流程：40115 不触发 stepUp 端口', async () => {
    const { store } = createTestStore({ realm: 'admin', withSession: true })
    const verify = vi.fn(async () => true)
    const { client } = createClient(
      store,
      () => jsonResponse(failure(40115, 'MFA Verified'), 401),
      { stepUp: { verify } },
    )

    await expect(client.get({ url: '/system/user/me' })).rejects.toMatchObject({
      code: 40115,
      kind: 'mfa-verify-failed',
    })
    expect(verify).not.toHaveBeenCalled()
  })

  it('40119 指引页桥：合法 meta 才开页；确认 true / 取消 false；并发共享同一个待决', async () => {
    const toAccountLocked = vi.fn()
    const toStepUp = vi.fn()
    configureMobileHttpFlows({ toAccountLocked, toStepUp, toSignRecovery: vi.fn() })
    const port = createMobileStepUpPort()

    // 非法 meta → 不导航、直接 false
    await expect(port.verify({ meta: { availableMethods: ['mfa'] }, code: 40119 })).resolves.toBe(
      false,
    )
    expect(toStepUp).not.toHaveBeenCalled()

    const first = port.verify({ meta: STEP_UP_META, code: 40119 })
    const second = port.verify({ meta: STEP_UP_META, code: 40119 })
    await vi.waitFor(() => expect(toStepUp).toHaveBeenCalledTimes(1))
    expect(MOBILE_STEP_UP_ROUTE).toBe('step-up')
    const state = readMobileStepUpState()
    expect(state?.challenge).toEqual({
      challengeId: 'ch_step_up_1',
      needsVerification: true,
      level: 'account_critical',
      operationType: 'identity_manage',
      availableMethods: ['mfa'],
      preferredMethod: 'mfa',
    })
    resolveMobileStepUp(state!.id, true)
    await expect(Promise.all([first, second])).resolves.toEqual([true, true])

    // 取消：false 结清；旧 id 不会误结清新一次
    const third = port.verify({
      meta: { ...STEP_UP_META, operationType: 'password_change' },
      code: 40119,
    })
    await vi.waitFor(() => expect(toStepUp).toHaveBeenCalledTimes(2))
    const next = readMobileStepUpState()
    resolveMobileStepUp(state!.id, true) // 旧 id 已失效 → no-op
    expect(readMobileStepUpState()?.id).toBe(next!.id)
    resolveMobileStepUp(next!.id, false)
    await expect(third).resolves.toBe(false)
  })

  it('40100 三端对齐：mobile 的有效策略 = business + notify auto，kind=business（与 admin / miniapp 一致）', () => {
    const policy = resolveCodePolicy(Code.UNAUTHORIZED, 'mobile-app', MOBILE_CODE_OVERRIDES)
    expect(policy).toMatchObject({
      class: 'business',
      action: 'business',
      notify: 'auto',
      source: 'override',
    })
    expect(errorKindForPolicy(policy)).toBe('business')
    // 三端 override 的位置都只在端组合根；canonical 仍是 terminal / notify never（未来无 override 的端）。
    expect(resolveCodePolicy(Code.UNAUTHORIZED, 'miniapp', [])).toMatchObject({
      action: 'terminal',
      notify: 'never',
    })
  })
})
