import type { IDesktopDeviceBridge, IDeviceLoginApi } from '../device-login'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildDeviceLoginDeepLink,
  createDesktopDeviceLoginController,
  DEVICE_LOGIN_ERROR_MESSAGE_KEYS,
  getDesktopDeviceBridge,
  getDeviceLoginErrorCode,
  getDeviceLoginErrorMessageKey,
  isDesktopLoginEntryVisible,
  isDesktopShell,
  syncDeviceKey,
} from '../device-login'

/**
 * D4a · Web 发起端 wire / 桌面桥接单测（计划 §4.6–§4.9）。
 *
 * 覆盖深链形状、错误码映射、40066 设备密钥对账、壳内 detail → attach → 主进程签名 →
 * approve / deny 的固定顺序与载荷；同时确认桥接不向主进程传 AT / token。
 */

const NOW = new Date('2026-12-12T00:00:00.000Z').getTime()

function codeError(code: number): Error & { code: number } {
  return Object.assign(new Error(`[${code}] test`), { code })
}

function fakeKeyApi(overrides: Record<string, unknown> = {}): IDeviceLoginApi {
  return {
    create: vi.fn(),
    status: vi.fn(),
    claim: vi.fn(),
    detail: vi.fn(),
    attach: vi.fn(),
    approve: vi.fn(),
    deny: vi.fn(),
    register: vi.fn(async () => ({})),
    rotate: vi.fn(async () => ({})),
    revoke: vi.fn(async () => ({})),
    list: vi.fn(async () => ({ items: [] })),
    ...overrides,
  } as IDeviceLoginApi
}

interface BridgeHarness {
  bridge: IDesktopDeviceBridge
  listeners: Array<
    (event: {
      intentId: string
      challenge: string
      ref: string
      source: 'deeplink' | 'loopback'
    }) => void
  >
  unsubscribe: ReturnType<typeof vi.fn>
  confirmResult: ReturnType<typeof vi.fn>
}

function createBridgeHarness(overrides: Partial<IDesktopDeviceBridge> = {}): BridgeHarness {
  const listeners: BridgeHarness['listeners'] = []
  const unsubscribe = vi.fn()
  const confirmResult = vi.fn(async () => ({
    ok: true as const,
    intentId: 'intent-1',
    challenge: 'challenge-1',
    decision: 'approve' as const,
    issuedAt: NOW,
    keyId: 'key-1',
    signature: 'sig-1',
  }))

  const bridge: IDesktopDeviceBridge = {
    getDeviceKeyInfo: vi.fn(async () => ({
      available: true,
      keyId: 'key-1',
      publicKey: 'public-key-1',
      alg: 'ed25519',
      registration: 'pending',
    })),
    onDeviceIntent: vi.fn((listener) => {
      listeners.push(listener)
      return unsubscribe
    }),
    confirmDeviceIntent: confirmResult,
    notifyDeviceIntentAttached: vi.fn(async () => true),
    ...overrides,
  }

  return { bridge, listeners, unsubscribe, confirmResult }
}

function createControllerHarness(options: { token?: string; api?: Record<string, unknown> } = {}) {
  const harness = createBridgeHarness()
  const api = fakeKeyApi({
    detail: vi.fn(async () => ({
      intentId: 'intent-1',
      state: 'PENDING',
      version: 0,
      expiresAt: NOW + 120_000,
      matchCode: '123456',
      web: { origin: 'https://admin.example.com', uaLabel: 'Chrome', region: '上海' },
      account: { userNameMasked: 'r**t' },
    })),
    attach: vi.fn(async () => ({ state: 'ATTACHED', version: 1, expiresAt: NOW + 120_000 })),
    approve: vi.fn(async () => ({ state: 'APPROVED', version: 2 })),
    deny: vi.fn(async () => ({ state: 'DENIED', version: 2 })),
    ...options.api,
  })
  const controller = createDesktopDeviceLoginController({
    bridge: harness.bridge,
    api,
    getAccessToken: () => options.token ?? 'admin-desktop-at',
  })

  return { ...harness, api, controller }
}

describe('device login deep link', () => {
  it('只带 intent / challenge 两个参数', () => {
    expect(buildDeviceLoginDeepLink('intent-1', 'challenge_2')).toBe(
      'walnut-admin://auth/device?intent=intent-1&challenge=challenge_2',
    )
  })

  it('非法 / 超长参数直接拒绝，不拼半截 URL', () => {
    expect(() => buildDeviceLoginDeepLink('', 'c')).toThrow(TypeError)
    expect(() => buildDeviceLoginDeepLink('i', '')).toThrow(TypeError)
    expect(() => buildDeviceLoginDeepLink('i', 'a'.repeat(129))).toThrow(TypeError)
    expect(() => buildDeviceLoginDeepLink('i', 'a b')).toThrow(TypeError)
    expect(() => buildDeviceLoginDeepLink('i', 'a#b')).toThrow(TypeError)
  })
})

describe('device login error mapping', () => {
  it('覆盖 40060–40066 / 40109 / 50301', () => {
    for (let code = 40060; code <= 40066; code += 1) {
      expect(DEVICE_LOGIN_ERROR_MESSAGE_KEYS[code], `missing key for ${code}`).toMatch(
        /^device\.login\./,
      )
    }

    expect(DEVICE_LOGIN_ERROR_MESSAGE_KEYS[40109]).toBe('device.login.duplicateAuth')
    expect(DEVICE_LOGIN_ERROR_MESSAGE_KEYS[50301]).toBe('device.login.unavailable')
    expect(getDeviceLoginErrorMessageKey({ code: 40066 })).toBe('device.login.keyConflict')
    expect(getDeviceLoginErrorMessageKey(new Error('network'))).toBe('device.login.genericError')
    expect(getDeviceLoginErrorCode({ code: 40060 })).toBe(40060)
    expect(getDeviceLoginErrorCode(new Error('x'))).toBeUndefined()
  })
})

describe('syncDeviceKey（40066 对账）', () => {
  const material = { keyId: 'key-1', publicKey: 'public-key-1', alg: 'ed25519' }

  it('首次注册成功', async () => {
    const api = fakeKeyApi()
    await expect(syncDeviceKey(api, material)).resolves.toBe('registered')
    expect(api.register).toHaveBeenCalledWith(material)
    expect(api.list).not.toHaveBeenCalled()
  })

  it('40066 且 active key 就是本机 key：不 rotate / 不 revoke', async () => {
    const api = fakeKeyApi({
      register: vi.fn().mockRejectedValue(codeError(40066)),
      list: vi.fn(async () => ({ items: [{ keyId: 'key-1', status: 'active' }] })),
    })

    await expect(syncDeviceKey(api, material)).resolves.toBe('already-registered')
    expect(api.rotate).not.toHaveBeenCalled()
    expect(api.revoke).not.toHaveBeenCalled()
  })

  it('40066 且只有一把其它 active key：走 rotate', async () => {
    const api = fakeKeyApi({
      register: vi.fn().mockRejectedValue(codeError(40066)),
      list: vi.fn(async () => ({
        items: [
          { keyId: 'old-key', status: 'active' },
          { keyId: 'revoked-key', status: 'revoked' },
        ],
      })),
    })

    await expect(syncDeviceKey(api, material)).resolves.toBe('rotated')
    expect(api.rotate).toHaveBeenCalledWith('old-key', material)
    expect(api.revoke).not.toHaveBeenCalled()
  })

  it('rotate 撞 40065：退化为 revoke + register', async () => {
    const api = fakeKeyApi({
      register: vi.fn().mockRejectedValueOnce(codeError(40066)).mockResolvedValue({}),
      list: vi.fn(async () => ({ items: [{ keyId: 'old-key', status: 'active' }] })),
      rotate: vi.fn().mockRejectedValue(codeError(40065)),
    })

    await expect(syncDeviceKey(api, material)).resolves.toBe('revoked-and-registered')
    expect(api.revoke).toHaveBeenCalledWith('old-key')
    expect(api.register).toHaveBeenCalledTimes(2)
  })

  it('多把 active key：先吊销其它 key，再注册', async () => {
    const api = fakeKeyApi({
      register: vi.fn().mockRejectedValueOnce(codeError(40066)).mockResolvedValue({}),
      list: vi.fn(async () => ({
        items: [
          { keyId: 'old-1', status: 'active' },
          { keyId: 'old-2', status: 'active' },
        ],
      })),
    })

    await expect(syncDeviceKey(api, material)).resolves.toBe('revoked-and-registered')
    expect(api.rotate).not.toHaveBeenCalled()
    expect(api.revoke).toHaveBeenNthCalledWith(1, 'old-1')
    expect(api.revoke).toHaveBeenNthCalledWith(2, 'old-2')
  })

  it('非 40066 的注册错误向上抛（42901 等不能吞）', async () => {
    const api = fakeKeyApi({ register: vi.fn().mockRejectedValue(codeError(42901)) })

    await expect(syncDeviceKey(api, material)).rejects.toMatchObject({ code: 42901 })
    expect(api.list).not.toHaveBeenCalled()
  })
})

describe('desktop bridge detection', () => {
  const original = (window as { desktop?: unknown }).desktop

  afterEach(() => {
    if (original === undefined) {
      delete (window as { desktop?: unknown }).desktop
    } else {
      ;(window as { desktop?: unknown }).desktop = original
    }
  })

  it('没有 preload 桥时返回 null（浏览器）', () => {
    delete (window as { desktop?: unknown }).desktop
    expect(getDesktopDeviceBridge()).toBeNull()
  })

  it('缺任一方法都按「不是桌面壳」处理', () => {
    ;(window as { desktop?: unknown }).desktop = { getDeviceKeyInfo: vi.fn() }
    expect(getDesktopDeviceBridge()).toBeNull()
  })

  it('四个方法齐全时返回桥', () => {
    const harness = createBridgeHarness()
    ;(window as { desktop?: unknown }).desktop = harness.bridge
    expect(getDesktopDeviceBridge()).toBe(harness.bridge)
  })

  it('isDesktopShell：有完整桥 = 壳内，无桥 / 桥不完整 = 浏览器', () => {
    delete (window as { desktop?: unknown }).desktop
    expect(isDesktopShell()).toBe(false)

    ;(window as { desktop?: unknown }).desktop = { getDeviceKeyInfo: vi.fn() }
    expect(isDesktopShell()).toBe(false)

    const harness = createBridgeHarness()
    ;(window as { desktop?: unknown }).desktop = harness.bridge
    expect(isDesktopShell()).toBe(true)
  })

  it('isDesktopLoginEntryVisible：桌面壳内隐藏入口；开关关闭 / 移动端不可深链也隐藏', () => {
    expect(
      isDesktopLoginEntryVisible({
        deviceLoginEnabled: true,
        desktopShell: false,
        deepLinkAvailable: true,
      }),
    ).toBe(true)

    // 壳内隐藏：避免点击后 location.assign 自定义协议被壳导航安全拦截
    expect(
      isDesktopLoginEntryVisible({
        deviceLoginEnabled: true,
        desktopShell: true,
        deepLinkAvailable: true,
      }),
    ).toBe(false)

    expect(
      isDesktopLoginEntryVisible({
        deviceLoginEnabled: false,
        desktopShell: false,
        deepLinkAvailable: true,
      }),
    ).toBe(false)

    expect(
      isDesktopLoginEntryVisible({
        deviceLoginEnabled: true,
        desktopShell: false,
        deepLinkAvailable: false,
      }),
    ).toBe(false)
  })
})

describe('桌面确认端控制器', () => {
  it('无 AT：不调用 detail / attach / 主进程确认', async () => {
    const { api, controller, bridge } = createControllerHarness({ token: '' })

    await controller.handleIntent({
      intentId: 'intent-1',
      challenge: 'challenge-1',
      ref: 'ref',
      source: 'deeplink',
    })

    expect(api.detail).not.toHaveBeenCalled()
    expect(api.attach).not.toHaveBeenCalled()
    expect(bridge.confirmDeviceIntent).not.toHaveBeenCalled()
    controller.dispose()
  })

  it('启动时无 AT 不缓存 not-authenticated：登录后仍会注册设备密钥', async () => {
    const harness = createBridgeHarness()
    const api = fakeKeyApi()
    let accessToken = ''
    const controller = createDesktopDeviceLoginController({
      bridge: harness.bridge,
      api,
      getAccessToken: () => accessToken,
    })

    await expect(controller.ensureKeyRegistered()).resolves.toEqual({
      ok: false,
      reason: 'not-authenticated',
    })
    expect(api.register).not.toHaveBeenCalled()

    accessToken = 'admin-desktop-at'
    await expect(controller.ensureKeyRegistered()).resolves.toEqual({
      ok: true,
      outcome: 'registered',
    })
    expect(api.register).toHaveBeenCalledTimes(1)
    controller.dispose()
  })

  it('无 AT 时先排队；登录完成后 flushPending 重放', async () => {
    const harness = createBridgeHarness()
    const api = fakeKeyApi({
      detail: vi.fn(async () => ({})),
      attach: vi.fn(async () => ({})),
    })
    let accessToken = ''
    const controller = createDesktopDeviceLoginController({
      bridge: harness.bridge,
      api,
      getAccessToken: () => accessToken,
    })

    await controller.handleIntent({
      intentId: 'intent-1',
      challenge: 'challenge-1',
      ref: 'ref',
      source: 'deeplink',
    })
    expect(api.detail).not.toHaveBeenCalled()

    accessToken = 'admin-desktop-at'
    await controller.flushPending()

    expect(api.register).toHaveBeenCalledTimes(1)
    expect(api.detail).toHaveBeenCalledWith('intent-1')
    expect(api.attach).toHaveBeenCalledWith('intent-1', 'challenge-1')
    controller.dispose()
  })

  it('注册失败：停在注册，不进入 attach', async () => {
    const { api, controller } = createControllerHarness({
      api: { register: vi.fn().mockRejectedValue(codeError(40065)) },
    })

    await controller.handleIntent({
      intentId: 'intent-1',
      challenge: 'challenge-1',
      ref: 'ref',
      source: 'deeplink',
    })

    expect(api.register).toHaveBeenCalledTimes(1)
    expect(api.detail).not.toHaveBeenCalled()
    expect(api.attach).not.toHaveBeenCalled()
    controller.dispose()
  })

  it('完整顺序：注册 → detail → attach → notify → 签名 → approve；载荷逐字来自主进程', async () => {
    const { api, controller, bridge } = createControllerHarness()

    await controller.handleIntent({
      intentId: 'intent-1',
      challenge: 'challenge-1',
      ref: 'ref',
      source: 'deeplink',
    })

    expect(api.register).toHaveBeenCalledWith({
      keyId: 'key-1',
      publicKey: 'public-key-1',
      alg: 'ed25519',
    })
    expect(api.detail).toHaveBeenCalledWith('intent-1')
    expect(api.attach).toHaveBeenCalledWith('intent-1', 'challenge-1')
    expect(bridge.notifyDeviceIntentAttached).toHaveBeenCalledWith('intent-1')
    expect(bridge.confirmDeviceIntent).toHaveBeenCalledWith('intent-1', 'approve')
    expect(api.approve).toHaveBeenCalledWith({
      intentId: 'intent-1',
      challenge: 'challenge-1',
      decision: 'approve',
      keyId: 'key-1',
      signature: 'sig-1',
      issuedAt: NOW,
    })
    expect(api.deny).not.toHaveBeenCalled()
    controller.dispose()
  })

  it('主进程返回 deny：提交 deny 端点，不提交 approve', async () => {
    const harness = createBridgeHarness()
    harness.confirmResult.mockResolvedValueOnce({
      ok: true,
      intentId: 'intent-1',
      challenge: 'challenge-1',
      decision: 'deny',
      issuedAt: NOW,
      keyId: 'key-1',
      signature: 'sig-1',
    })
    const api = fakeKeyApi({
      detail: vi.fn(async () => ({})),
      attach: vi.fn(async () => ({})),
      approve: vi.fn(async () => ({})),
      deny: vi.fn(async () => ({})),
    })
    const controller = createDesktopDeviceLoginController({
      bridge: harness.bridge,
      api,
      getAccessToken: () => 'admin-desktop-at',
    })

    await controller.handleIntent({
      intentId: 'intent-1',
      challenge: 'challenge-1',
      ref: 'ref',
      source: 'deeplink',
    })

    expect(api.deny).toHaveBeenCalledWith({
      intentId: 'intent-1',
      challenge: 'challenge-1',
      decision: 'deny',
      keyId: 'key-1',
      signature: 'sig-1',
      issuedAt: NOW,
    })
    expect(api.approve).not.toHaveBeenCalled()
    controller.dispose()
  })

  it('主进程确认失败（用户取消 / 密钥不可用）：不提交任何决策', async () => {
    const harness = createBridgeHarness()
    harness.confirmResult.mockResolvedValueOnce({ ok: false, reason: 'key-unavailable' })
    const { api, controller } = createControllerHarness()
    // 用同一个 bridge 覆盖：重新建控制器，避免 harness 与 controller 内部桥不一致
    const controllerWithFailedConfirm = createDesktopDeviceLoginController({
      bridge: harness.bridge,
      api,
      getAccessToken: () => 'admin-desktop-at',
    })

    await controllerWithFailedConfirm.handleIntent({
      intentId: 'intent-1',
      challenge: 'challenge-1',
      ref: 'ref',
      source: 'deeplink',
    })

    expect(api.approve).not.toHaveBeenCalled()
    expect(api.deny).not.toHaveBeenCalled()
    controller.dispose()
    controllerWithFailedConfirm.dispose()
  })

  it('两条 intent 只做一次注册对账', async () => {
    const { api, controller } = createControllerHarness()

    await controller.handleIntent({
      intentId: 'intent-1',
      challenge: 'challenge-1',
      ref: 'ref',
      source: 'deeplink',
    })
    await controller.handleIntent({
      intentId: 'intent-2',
      challenge: 'challenge-2',
      ref: 'ref',
      source: 'deeplink',
    })

    expect(api.register).toHaveBeenCalledTimes(1)
    expect(api.detail).toHaveBeenCalledTimes(2)
    controller.dispose()
  })

  it('dispose 后取消订阅且不再处理 intent', async () => {
    const { api, controller, unsubscribe } = createControllerHarness()
    controller.dispose()

    await controller.handleIntent({
      intentId: 'intent-1',
      challenge: 'challenge-1',
      ref: 'ref',
      source: 'deeplink',
    })

    expect(unsubscribe).toHaveBeenCalledTimes(1)
    expect(api.detail).not.toHaveBeenCalled()
  })
})
