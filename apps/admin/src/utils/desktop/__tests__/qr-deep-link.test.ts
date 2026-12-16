import type { IDesktopDeepLinkBridge, IDesktopQrDeepLinkRouter } from '../qr-deep-link'
import { describe, expect, it, vi } from 'vitest'
import {
  createDesktopQrDeepLinkController,
  QR_DEEP_LINK_HANDLED_LIMIT,
  QR_DEEP_LINK_MAX_TICKET_LENGTH,
  QR_DEEP_LINK_PENDING_TTL_MS,
  QrDeepLinkStore,
  resetQrDeepLinkStoreOnPrincipalChange,
  sanitizeDesktopQrDeepLinkEvent,
} from '../qr-deep-link'

/**
 * 桌面壳 QR 深链纯逻辑单测。
 *
 * 覆盖：事件校验 / 一次性内存槽 / 重复深链去重 / 日志与状态不含 ticket /
 * 导航到确认页 / 未登录重定向后的接续（resumePending）/ 导航失败清票。
 */

const REF = '0123456789abcdef'
const TICKET = 'ticket_CANARY_do_not_leak_1234567890'

interface BridgeHarness {
  bridge: IDesktopDeepLinkBridge
  emit: (payload: unknown) => void
  unsubscribe: ReturnType<typeof vi.fn>
}

function createBridge(): BridgeHarness {
  let listener: ((link: unknown) => void) | null = null
  const unsubscribe = vi.fn()
  const bridge: IDesktopDeepLinkBridge = {
    onDeepLink: vi.fn((next) => {
      listener = next
      return unsubscribe
    }),
  }

  return {
    bridge,
    emit: (payload) => listener?.(payload),
    unsubscribe,
  }
}

function createRouter(
  options: { onConfirmRoute?: boolean; navigateFails?: boolean; navigateAborted?: boolean } = {},
) {
  let onConfirmRoute = options.onConfirmRoute ?? false
  let abortsRemaining = options.navigateAborted === true ? 1 : 0
  const navigateToQrConfirm = vi.fn(async () => {
    if (options.navigateFails) throw new Error('chunk load failed')
    if (abortsRemaining > 0) {
      abortsRemaining -= 1
      return false
    }
    onConfirmRoute = true
    return true
  })
  const router: IDesktopQrDeepLinkRouter = {
    isOnQrConfirmRoute: () => onConfirmRoute,
    navigateToQrConfirm,
  }

  return {
    router,
    navigateToQrConfirm,
    setOnConfirmRoute: (value: boolean) => {
      onConfirmRoute = value
    },
  }
}

function createHarness(
  options: {
    onConfirmRoute?: boolean
    navigateFails?: boolean
    navigateAborted?: boolean
    now?: () => number
  } = {},
) {
  const logs: string[] = []
  const bridge = createBridge()
  const router = createRouter(options)
  const store = new QrDeepLinkStore(options.now === undefined ? {} : { now: options.now })
  const controller = createDesktopQrDeepLinkController({
    bridge: bridge.bridge,
    router: router.router,
    store,
    log: (line) => logs.push(line),
  })

  return { ...bridge, ...router, logs, store, controller }
}

function qrEvent(route: 'auth/qr' | 'qr/confirm', overrides: Record<string, unknown> = {}) {
  return { route, ticket: TICKET, ref: REF, ...overrides }
}

describe('sanitizeDesktopQrDeepLinkEvent', () => {
  it('接受 auth/qr 与 qr/confirm，重建对象并丢弃未知字段', () => {
    expect(sanitizeDesktopQrDeepLinkEvent(qrEvent('auth/qr', { url: 'raw' }))).toEqual({
      route: 'auth/qr',
      ticket: TICKET,
      ref: REF,
    })
    expect(sanitizeDesktopQrDeepLinkEvent(qrEvent('qr/confirm'))).toEqual({
      route: 'qr/confirm',
      ticket: TICKET,
      ref: REF,
    })
  })

  it('拒绝 auth/device / 未知路由 / 非法 ticket / 非法 ref / 非对象', () => {
    expect(
      sanitizeDesktopQrDeepLinkEvent({
        route: 'auth/device',
        intent: 'intent-1',
        challenge: 'challenge-1',
        ref: REF,
      }),
    ).toBeNull()
    expect(sanitizeDesktopQrDeepLinkEvent(qrEvent('evil' as 'auth/qr'))).toBeNull()
    expect(sanitizeDesktopQrDeepLinkEvent(qrEvent('auth/qr', { ref: 'bad-ref' }))).toBeNull()
    expect(
      sanitizeDesktopQrDeepLinkEvent(qrEvent('auth/qr', { ref: '0123456789ABCDEF' })),
    ).toBeNull()
    for (const ticket of [
      undefined,
      '',
      'bad value',
      'bad%20value',
      'a+b',
      'a/b',
      'a=b',
      '中文',
      'x'.repeat(QR_DEEP_LINK_MAX_TICKET_LENGTH + 1),
    ]) {
      expect(sanitizeDesktopQrDeepLinkEvent(qrEvent('auth/qr', { ticket }))).toBeNull()
    }
    for (const bad of [null, undefined, [], 'walnut-admin://auth/qr#t=x', 1]) {
      expect(sanitizeDesktopQrDeepLinkEvent(bad)).toBeNull()
    }
  })
})

describe('deep link store 一次性内存槽', () => {
  it('submit 后可取一次 ticket，取出即清空；重复 route+ref 被去重', () => {
    const store = new QrDeepLinkStore()
    const listener = vi.fn()
    store.subscribe(listener)

    expect(store.submit(qrEvent('auth/qr'))).toMatchObject({ ok: true })
    expect(listener).toHaveBeenCalledTimes(1)
    expect(store.hasPending()).toBe(true)

    expect(store.submit(qrEvent('auth/qr'))).toEqual({ ok: false, reason: 'duplicate' })

    expect(store.take()).toEqual({ route: 'auth/qr', ticket: TICKET, ref: REF })
    expect(store.take()).toBeNull()
    expect(store.hasPending()).toBe(false)
    expect(store.submit(qrEvent('auth/qr'))).toEqual({ ok: false, reason: 'duplicate' })
  })

  it('同一 pending ticket 换路由也视为重复；新 ticket 可覆盖旧 pending', () => {
    const store = new QrDeepLinkStore()
    store.submit(qrEvent('auth/qr'))
    expect(store.submit(qrEvent('qr/confirm'))).toEqual({ ok: false, reason: 'duplicate' })

    const otherTicket = 'ticket_other_12345'
    expect(
      store.submit(qrEvent('auth/qr', { ticket: otherTicket, ref: 'fedcba9876543210' })),
    ).toMatchObject({ ok: true })
    expect(store.take()?.ticket).toBe(otherTicket)
  })

  it('待消费票超过 TTL 自动丢弃；clear 立即清票', () => {
    let now = 1_000
    const store = new QrDeepLinkStore({ now: () => now })
    store.submit(qrEvent('auth/qr'))

    now += QR_DEEP_LINK_PENDING_TTL_MS + 1
    expect(store.hasPending()).toBe(false)
    expect(store.take()).toBeNull()

    store.submit(qrEvent('qr/confirm', { ref: 'fedcba9876543210' }))
    store.clear()
    expect(store.hasPending()).toBe(false)
    expect(store.take()).toBeNull()
  })

  it('handled 去重表有上限，不无限增长', () => {
    const store = new QrDeepLinkStore({ maxHandled: 2 })
    store.submit(qrEvent('auth/qr', { ticket: 't1', ref: '0000000000000001' }))
    store.take()
    store.submit(qrEvent('auth/qr', { ticket: 't2', ref: '0000000000000002' }))
    store.take()
    store.submit(qrEvent('auth/qr', { ticket: 't3', ref: '0000000000000003' }))
    store.take()

    // 最旧的 ref 被挤出，可重新提交（仍不会把 ticket 原文存进去重表）
    expect(
      store.submit(qrEvent('auth/qr', { ticket: 't1', ref: '0000000000000001' })),
    ).toMatchObject({ ok: true })
    expect(QR_DEEP_LINK_HANDLED_LIMIT).toBeGreaterThan(0)
  })

  it('submit 不提前记 handled：导航失败 clear 后同一深链可重试；take 后才去重', () => {
    const store = new QrDeepLinkStore()

    expect(store.submit(qrEvent('auth/qr'))).toMatchObject({ ok: true })
    // 尚未消费（模拟导航失败清票）：handled 未写入，同一事件可再次提交。
    store.clear()
    expect(store.submit(qrEvent('auth/qr'))).toMatchObject({ ok: true })

    expect(store.take()?.ticket).toBe(TICKET)
    // 真正消费后才进入去重表。
    expect(store.submit(qrEvent('auth/qr'))).toEqual({ ok: false, reason: 'duplicate' })
  })

  it('认证边界（账号切换）清 pending + handled：旧深链可重新受理', () => {
    const store = new QrDeepLinkStore()
    store.submit(qrEvent('auth/qr', { ticket: 't1', ref: '0000000000000001' }))
    store.take()
    store.submit(qrEvent('qr/confirm', { ticket: 't2', ref: '0000000000000002' }))

    expect(resetQrDeepLinkStoreOnPrincipalChange(store, 'user-a', 'user-b')).toBe(true)
    expect(store.hasPending()).toBe(false)
    expect(store.take()).toBeNull()
    // handled 也清掉了：旧 route:ref 重新提交不是 duplicate。
    expect(
      store.submit(qrEvent('auth/qr', { ticket: 't1b', ref: '0000000000000001' })),
    ).toMatchObject({ ok: true })

    // 同主体 / 首次登录不改状态。
    const fresh = new QrDeepLinkStore()
    fresh.submit(qrEvent('auth/qr'))
    expect(resetQrDeepLinkStoreOnPrincipalChange(fresh, 'user-a', 'user-a')).toBe(false)
    expect(resetQrDeepLinkStoreOnPrincipalChange(fresh, null, 'user-a')).toBe(false)
    expect(fresh.hasPending()).toBe(true)
  })

  it('subscribe 取消后不再收到新票', () => {
    const store = new QrDeepLinkStore()
    const listener = vi.fn()
    const unsubscribe = store.subscribe(listener)
    unsubscribe()
    store.submit(qrEvent('auth/qr'))
    expect(listener).not.toHaveBeenCalled()
  })
})

describe('桌面 QR 深链控制器', () => {
  it('auth/qr 与 qr/confirm 都把票存入内存槽并导航到确认页（不把 ticket 写日志）', async () => {
    const qrHarness = createHarness()
    await qrHarness.controller.handleDeepLink(qrEvent('auth/qr'))
    expect(qrHarness.navigateToQrConfirm).toHaveBeenCalledTimes(1)
    expect(qrHarness.store.take()).toEqual({ route: 'auth/qr', ticket: TICKET, ref: REF })
    expect(qrHarness.logs.join('\n')).not.toContain(TICKET)
    controllerDispose(qrHarness.controller)

    const confirmHarness = createHarness()
    await confirmHarness.controller.handleDeepLink(
      qrEvent('qr/confirm', { ticket: 'ticket_other_12345', ref: 'fedcba9876543210' }),
    )
    expect(confirmHarness.navigateToQrConfirm).toHaveBeenCalledTimes(1)
    expect(confirmHarness.store.take()).toEqual({
      route: 'qr/confirm',
      ticket: 'ticket_other_12345',
      ref: 'fedcba9876543210',
    })
    expect(confirmHarness.logs.join('\n')).not.toContain('ticket_other_12345')
    controllerDispose(confirmHarness.controller)
  })

  it('重复深链只处理一次；非法载荷不导航、不打印 ticket 原文', async () => {
    const harness = createHarness()

    await harness.controller.handleDeepLink(qrEvent('qr/confirm'))
    await harness.controller.handleDeepLink(qrEvent('qr/confirm'))
    expect(harness.navigateToQrConfirm).toHaveBeenCalledTimes(1)
    expect(harness.logs.some((line) => line.includes('ignored reason=duplicate'))).toBe(true)

    await harness.controller.handleDeepLink(qrEvent('qr/confirm', { ticket: 'bad ticket' }))
    await harness.controller.handleDeepLink(qrEvent('evil' as 'qr/confirm'))
    await harness.controller.handleDeepLink({
      route: 'auth/device',
      intent: 'intent-SECRET',
      challenge: 'challenge-SECRET',
      ref: REF,
    })

    expect(harness.navigateToQrConfirm).toHaveBeenCalledTimes(1)
    const joined = harness.logs.join('\n')
    expect(joined).toContain('rejected reason=invalid-event')
    expect(joined).not.toContain(TICKET)
    expect(joined).not.toContain('bad ticket')
    expect(joined).not.toContain('intent-SECRET')
    controllerDispose(harness.controller)
  })

  it('已在确认页时不再 push：新票留给页面订阅消费', async () => {
    const harness = createHarness({ onConfirmRoute: true })

    await harness.controller.handleDeepLink(qrEvent('auth/qr'))

    expect(harness.navigateToQrConfirm).not.toHaveBeenCalled()
    expect(harness.store.take()?.ticket).toBe(TICKET)
    controllerDispose(harness.controller)
  })

  it('未登录被重定向后：resumePending 接续导航到确认页；无待处理票返回 false', async () => {
    const harness = createHarness()

    expect(await harness.controller.resumePending()).toBe(false)

    // 模拟深链到达后导航到确认页被 auth 守卫重定向到 /auth（当前不在确认页）
    await harness.controller.handleDeepLink(qrEvent('auth/qr'))
    harness.navigateToQrConfirm.mockClear()
    harness.setOnConfirmRoute(false)

    expect(await harness.controller.resumePending()).toBe(true)
    expect(harness.navigateToQrConfirm).toHaveBeenCalledTimes(1)
    expect(harness.store.take()?.ticket).toBe(TICKET)
    controllerDispose(harness.controller)
  })

  it('导航失败：清除待消费票并只记脱敏日志', async () => {
    const harness = createHarness({ navigateFails: true })

    await harness.controller.handleDeepLink(qrEvent('qr/confirm'))

    expect(harness.store.hasPending()).toBe(false)
    expect(await harness.controller.resumePending()).toBe(false)
    const joined = harness.logs.join('\n')
    expect(joined).toContain('navigation-failed')
    expect(joined).not.toContain(TICKET)
    controllerDispose(harness.controller)
  })

  it('导航被中止（NavigationFailure / 返回 false）：不消费不记 handled，同一深链可重试', async () => {
    const harness = createHarness({ navigateAborted: true })

    await harness.controller.handleDeepLink(qrEvent('auth/qr'))

    expect(harness.navigateToQrConfirm).toHaveBeenCalledTimes(1)
    expect(harness.store.hasPending()).toBe(false)
    expect(harness.logs.join('\n')).toContain('navigation-failed')

    // 同一 route:ref 再次到达：若 submit 提前记了 handled 会被误判 duplicate。
    await harness.controller.handleDeepLink(qrEvent('auth/qr'))
    expect(harness.navigateToQrConfirm).toHaveBeenCalledTimes(2)
    expect(harness.store.take()?.ticket).toBe(TICKET)
    controllerDispose(harness.controller)
  })

  it('subscribe 返回的监听走控制器；dispose 取消订阅并清票', async () => {
    const harness = createHarness()

    harness.emit(qrEvent('auth/qr'))
    await Promise.resolve()
    expect(harness.navigateToQrConfirm).toHaveBeenCalledTimes(1)

    harness.controller.dispose()
    expect(harness.unsubscribe).toHaveBeenCalledTimes(1)
    expect(harness.store.hasPending()).toBe(false)

    harness.emit(qrEvent('qr/confirm', { ticket: 'ticket_after_dispose', ref: '1111111111111111' }))
    await Promise.resolve()
    expect(harness.navigateToQrConfirm).toHaveBeenCalledTimes(1)
  })
})

function controllerDispose(controller: { dispose: () => void }) {
  controller.dispose()
}
