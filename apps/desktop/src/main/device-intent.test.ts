import type { IWalnutAdminDesktopSummaryPayload } from '@walnut/contract/desktop'
import type { DesktopDeviceIntentEvent, DesktopDeviceKeyInfo } from '../shared/desktop-api'
import type { DeviceConfirmDialogOptions } from './device-confirm'
import type { DeviceIntentControllerOptions, DeviceKeyApi } from './device-intent'
import type { DeviceKeyHandle } from './device-key'
import { Buffer } from 'node:buffer'
import { generateKeyPairSync, sign } from 'node:crypto'
import {
  DESKTOP_DEVICE_KEY_ALG,
  DESKTOP_DEVICE_KEY_STORAGE,
  DESKTOP_SUMMARY_SIGN_CONTEXT,
  DESKTOP_SUMMARY_VERSION,
} from '@walnut/contract/desktop'
import { describe, expect, it } from 'vitest'
import {
  createDeviceKeyApi,
  DEVICE_INTENT_MAX_PENDING,
  DeviceIntentController,
  DeviceKeyApiError,
  parseDeviceIntentAttached,
  syncDeviceKey,
} from './device-intent'
import { generateDeviceKey, verifyDeviceApprove } from './device-key'

/**
 * 设备登录控制器单测（ADR 0042 Decision 5 与设备密钥注册对账）。
 *
 * 覆盖：深链 / loopback 统一入队、摘要验签后集合、attach 通知刷新摘要（不展示账号）、
 * renderer 只能对集合内 intent 请求签名、过期清除、40066 的
 * list → rotate / revoke → register 对账。
 */

const NOW = 1_766_400_000_000
const INTENT = 'intent_controller_abc-123'
const CHALLENGE = 'challenge_controller_xyz-789'

interface SignedSummary {
  payload: IWalnutAdminDesktopSummaryPayload
  sig: string
  publicKey: string
}

function createSignedSummary(
  overrides: Partial<IWalnutAdminDesktopSummaryPayload> = {},
): SignedSummary {
  const pair = generateKeyPairSync('ed25519')
  const jwk = pair.publicKey.export({ format: 'jwk' }) as { x?: string }
  const publicKey = jwk.x ?? ''

  const payload: IWalnutAdminDesktopSummaryPayload = {
    v: DESKTOP_SUMMARY_VERSION,
    intentId: INTENT,
    challenge: CHALLENGE,
    origin: 'https://www.walnut-admin.com',
    uaLabel: 'Chrome 142 / Windows 11',
    region: '上海',
    matchCode: '123456',
    createdAt: NOW - 1_000,
    expiresAt: NOW + 120_000,
    ...overrides,
  }

  const sig = sign(
    null,
    Buffer.from(`${DESKTOP_SUMMARY_SIGN_CONTEXT}\n${JSON.stringify(payload)}`, 'utf8'),
    pair.privateKey,
  ).toString('base64url')

  return { payload, sig, publicKey }
}

function summaryResponse(summary: SignedSummary): unknown {
  return { code: 20000, data: { ...summary.payload, sig: summary.sig } }
}

function createSummaryFetch(summaries: SignedSummary[]) {
  const calls: string[] = []
  let index = 0

  const fetchImpl = (async (input: string) => {
    calls.push(String(input))
    const summary = summaries[Math.min(index, summaries.length - 1)]!
    index += 1
    return new Response(JSON.stringify(summaryResponse(summary)), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }) as unknown as typeof fetch

  return { calls, fetchImpl }
}

function createKeyHandle(): { handle: DeviceKeyHandle; publicKey: string } {
  const generated = generateDeviceKey()

  return {
    publicKey: generated.publicKey,
    handle: {
      keyId: generated.keyId,
      publicKey: generated.publicKey,
      alg: DESKTOP_DEVICE_KEY_ALG,
      storage: DESKTOP_DEVICE_KEY_STORAGE,
      createdAt: NOW,
      privateKey: generated.privateKey,
      filePath: '/tmp/device-key.json',
    },
  }
}

function createController(
  overrides: Partial<DeviceIntentControllerOptions> = {},
  summary?: SignedSummary,
) {
  const sent: DesktopDeviceIntentEvent[] = []
  const dialogs: DeviceConfirmDialogOptions[] = []

  const controller = new DeviceIntentController({
    summaryEndpoint: 'https://api.example.com/api/auth/device/intent/summary',
    summaryPublicKeys: summary === undefined ? [] : [summary.publicKey],
    getDeviceKey: () => null,
    registrationState: () => 'pending',
    showDialog: async (options) => {
      dialogs.push(options)
      return { response: 1 }
    },
    sendToRenderer: (event) => {
      sent.push(event)
      return true
    },
    now: () => NOW,
    ...overrides,
  })

  return { controller, sent, dialogs }
}

describe('deviceIntentController · 唤醒与确认', () => {
  it('非法唤醒参数直接丢弃', async () => {
    const { controller, sent } = createController()
    controller.markRendererReady()

    await controller.receiveWakeup({
      intentId: 'bad intent',
      challenge: CHALLENGE,
      source: 'deeplink',
    })
    await controller.receiveWakeup({
      intentId: INTENT,
      challenge: 'x'.repeat(129),
      source: 'loopback',
    })

    expect(controller.pendingCount).toBe(0)
    expect(sent).toHaveLength(0)
  })

  it('验签摘要进入内存集合，renderer 只拿到公开值', async () => {
    const summary = createSignedSummary()
    const { fetchImpl } = createSummaryFetch([summary])
    const { controller, sent } = createController({ fetchImpl }, summary)

    controller.markRendererReady()
    await controller.receiveWakeup({ intentId: INTENT, challenge: CHALLENGE, source: 'deeplink' })

    expect(controller.pendingCount).toBe(1)
    expect(sent).toEqual([
      {
        intentId: INTENT,
        challenge: CHALLENGE,
        ref: expect.stringMatching(/^[0-9a-f]{16}$/),
        source: 'deeplink',
      },
    ])
    // renderer 事件里没有 verifier / token / 展示字段
    expect(Object.keys(sent[0] ?? {}).sort()).toEqual(['challenge', 'intentId', 'ref', 'source'])
  })

  it('摘要请求透传 getSummaryUserAgent：首次取摘要与 attach 重取都带 user-agent', async () => {
    const summary = createSignedSummary()
    const UA =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) @walnut/desktop/0.2.8 Chrome/156.0.8078.114 Safari/537.36'
    const requests: { url: string; init: RequestInit }[] = []
    let getterCalls = 0
    const fetchImpl = (async (input: string, init: RequestInit) => {
      requests.push({ url: String(input), init })
      return new Response(JSON.stringify(summaryResponse(summary)), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }) as unknown as typeof fetch

    const { controller } = createController(
      {
        fetchImpl,
        getSummaryUserAgent: () => {
          getterCalls += 1
          return UA
        },
      },
      summary,
    )

    await controller.receiveWakeup({ intentId: INTENT, challenge: CHALLENGE, source: 'loopback' })
    expect(await controller.notifyAttached(INTENT)).toBe(true)

    expect(getterCalls).toBe(2)
    expect(requests).toHaveLength(2)
    for (const request of requests) {
      const headers = request.init.headers as Record<string, string>
      expect(headers['user-agent']).toBe(UA)
      expect(headers['x-client-type']).toBe('admin-desktop')
      // 安全语义不变：匿名摘要请求仍然不带任何凭据。
      expect(headers).not.toHaveProperty('cookie')
      expect(headers).not.toHaveProperty('authorization')
      expect(headers).not.toHaveProperty('x-sign')
      expect(request.init.credentials).toBe('omit')
    }
  })

  it('未注入 getSummaryUserAgent 时不发 user-agent（保持旧的默认行为）', async () => {
    const summary = createSignedSummary()
    const headerSets: Record<string, string>[] = []
    const fetchImpl = (async (_input: string, init: RequestInit) => {
      headerSets.push(init.headers as Record<string, string>)
      return new Response(JSON.stringify(summaryResponse(summary)), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }) as unknown as typeof fetch
    const { controller } = createController({ fetchImpl }, summary)

    await controller.receiveWakeup({ intentId: INTENT, challenge: CHALLENGE, source: 'loopback' })

    expect(headerSets).toHaveLength(1)
    expect(headerSets[0]).not.toHaveProperty('user-agent')
    expect(Object.keys(headerSets[0] ?? {}).sort()).toEqual([
      'accept',
      'content-type',
      'x-client-type',
    ])
  })

  it('renderer 只能对集合内的 intent 请求签名；批准签名可被设备公钥验签', async () => {
    const summary = createSignedSummary()
    const { fetchImpl } = createSummaryFetch([summary])
    const key = createKeyHandle()
    const { controller, dialogs } = createController(
      { fetchImpl, getDeviceKey: () => key.handle },
      summary,
    )

    await controller.receiveWakeup({ intentId: INTENT, challenge: CHALLENGE, source: 'loopback' })

    const result = await controller.confirm(INTENT, 'approve')
    expect(result.ok).toBe(true)
    if (!result.ok) return

    expect(dialogs).toHaveLength(1)
    expect(result.decision).toBe('approve')
    expect(
      verifyDeviceApprove(
        key.publicKey,
        {
          intentId: INTENT,
          challenge: CHALLENGE,
          decision: 'approve',
          issuedAt: NOW,
        },
        result.signature,
      ),
    ).toBe(true)
    expect(controller.pendingCount).toBe(0)

    // 集合已清除：再次请求签名被拒绝
    expect(await controller.confirm(INTENT, 'approve')).toEqual({
      ok: false,
      reason: 'unknown-intent',
    })
  })

  it('未知 intent / 非法 intentId 不弹框', async () => {
    const { controller, dialogs } = createController()

    expect(await controller.confirm('unknowable', 'approve')).toEqual({
      ok: false,
      reason: 'unknown-intent',
    })
    expect(await controller.confirm('bad intent', 'approve')).toEqual({
      ok: false,
      reason: 'invalid-request',
    })
    expect(dialogs).toHaveLength(0)
  })

  it('同 intent 同 challenge 去重并重发 renderer 事件；不同 challenge 丢弃', async () => {
    const summary = createSignedSummary()
    const { fetchImpl, calls } = createSummaryFetch([summary])
    const { controller, sent } = createController({ fetchImpl }, summary)
    controller.markRendererReady()

    await controller.receiveWakeup({ intentId: INTENT, challenge: CHALLENGE, source: 'deeplink' })
    await controller.receiveWakeup({ intentId: INTENT, challenge: CHALLENGE, source: 'deeplink' })
    await controller.receiveWakeup({
      intentId: INTENT,
      challenge: 'another-challenge',
      source: 'loopback',
    })

    expect(controller.pendingCount).toBe(1)
    expect(calls).toHaveLength(1)
    expect(sent).toHaveLength(2)
  })

  it('attach 通知重取摘要，但确认框不显示账号值', async () => {
    const pair = generateKeyPairSync('ed25519')
    const jwk = pair.publicKey.export({ format: 'jwk' }) as { x?: string }
    const publicKey = jwk.x ?? ''
    const signWithPair = (
      payload: Omit<IWalnutAdminDesktopSummaryPayload, 'sig'>,
    ): SignedSummary => ({
      payload,
      publicKey,
      sig: sign(
        null,
        Buffer.from(`${DESKTOP_SUMMARY_SIGN_CONTEXT}\n${JSON.stringify(payload)}`, 'utf8'),
        pair.privateKey,
      ).toString('base64url'),
    })

    const basePayload: IWalnutAdminDesktopSummaryPayload = {
      v: DESKTOP_SUMMARY_VERSION,
      intentId: INTENT,
      challenge: CHALLENGE,
      origin: 'https://www.walnut-admin.com',
      uaLabel: 'Chrome 142 / Windows 11',
      region: '上海',
      matchCode: '123456',
      createdAt: NOW - 1_000,
      expiresAt: NOW + 120_000,
    }
    const before = signWithPair(basePayload)
    const after = signWithPair({ ...basePayload, matchCode: '654321' })

    const { fetchImpl, calls } = createSummaryFetch([before, after])
    const key = createKeyHandle()
    const { controller, dialogs } = createController(
      { fetchImpl, getDeviceKey: () => key.handle },
      before,
    )

    await controller.receiveWakeup({ intentId: INTENT, challenge: CHALLENGE, source: 'loopback' })
    expect(await controller.notifyAttached(INTENT)).toBe(true)

    await controller.confirm(INTENT, 'approve')
    // attach 通知会重取摘要（不依赖账号字段）；确认框只展示验签摘要的展示字段。
    expect(calls).toHaveLength(2)
    expect(dialogs[0]?.detail).toContain('654321')
    expect(dialogs[0]?.detail).not.toContain('账号')
  })

  it('摘要不可用（签名伪造）时仍可拒绝，但不能批准', async () => {
    const good = createSignedSummary()
    const tampered = { ...good, payload: { ...good.payload, origin: 'https://evil.example' } }
    const { fetchImpl } = createSummaryFetch([tampered])
    const key = createKeyHandle()
    const { controller, dialogs } = createController(
      { fetchImpl, getDeviceKey: () => key.handle },
      good,
    )

    await controller.receiveWakeup({ intentId: INTENT, challenge: CHALLENGE, source: 'deeplink' })

    const result = await controller.confirm(INTENT, 'approve')
    expect(dialogs[0]?.buttons).toEqual(['拒绝'])
    expect(dialogs[0]?.detail).not.toContain('evil.example')
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.decision).toBe('deny')
  })

  it('过期后 confirm 返回 expired，且集合被清除', async () => {
    const summary = createSignedSummary()
    const { fetchImpl } = createSummaryFetch([summary])
    const key = createKeyHandle()

    let clock = NOW
    const { controller } = createController(
      {
        fetchImpl,
        getDeviceKey: () => key.handle,
        now: () => clock,
      },
      summary,
    )

    await controller.receiveWakeup({ intentId: INTENT, challenge: CHALLENGE, source: 'loopback' })
    clock = NOW + 120_000

    expect(await controller.confirm(INTENT, 'approve')).toEqual({ ok: false, reason: 'expired' })
    expect(controller.pendingCount).toBe(0)
  })

  it('renderer ready 前后的事件投递：ready 时补发未处理 intent', async () => {
    const summary = createSignedSummary()
    const { fetchImpl } = createSummaryFetch([summary])
    const { controller, sent } = createController({ fetchImpl }, summary)

    await controller.receiveWakeup({ intentId: INTENT, challenge: CHALLENGE, source: 'loopback' })
    expect(sent).toHaveLength(0)

    expect(controller.markRendererReady()).toBe(1)
    expect(sent).toHaveLength(1)
  })

  it('队列上限：超过上限丢最旧一条', async () => {
    const summaries: SignedSummary[] = []
    for (let index = 0; index < DEVICE_INTENT_MAX_PENDING + 1; index += 1) {
      summaries.push(
        createSignedSummary({
          intentId: `intent_${index}`,
          challenge: `challenge_${index}`,
        }),
      )
    }

    // 每条唤醒一次 fetch，按顺序返回对应摘要
    const fetchImpl = (async () => {
      const summary = summaries.shift()
      if (summary === undefined) throw new Error('unexpected fetch')
      return new Response(JSON.stringify(summaryResponse(summary)), { status: 200 })
    }) as unknown as typeof fetch

    const { controller } = createController({ fetchImpl }, createSignedSummary())

    for (let index = 0; index < DEVICE_INTENT_MAX_PENDING + 1; index += 1) {
      await controller.receiveWakeup({
        intentId: `intent_${index}`,
        challenge: `challenge_${index}`,
        source: 'loopback',
      })
    }

    expect(controller.pendingCount).toBe(DEVICE_INTENT_MAX_PENDING)
    // 第一条已被挤掉：不能对未知 intent 签名
    expect(await controller.confirm('intent_0', 'approve')).toEqual({
      ok: false,
      reason: 'unknown-intent',
    })
  })

  it('getDeviceKeyInfo 只暴露公钥 / keyId，不暴露私钥', async () => {
    const key = createKeyHandle()
    const { controller } = createController({
      getDeviceKey: () => key.handle,
      registrationState: () => 'registered',
    })

    const info: DesktopDeviceKeyInfo = controller.getDeviceKeyInfo()
    expect(info).toEqual({
      available: true,
      keyId: key.handle.keyId,
      publicKey: key.handle.publicKey,
      alg: DESKTOP_DEVICE_KEY_ALG,
      registration: 'registered',
    })
    expect(JSON.stringify(info)).not.toContain('privateKey')
  })
})

describe('parseDeviceIntentAttached', () => {
  it('接受字符串与对象，只读 intentId', () => {
    expect(parseDeviceIntentAttached(INTENT)).toBe(INTENT)
    expect(parseDeviceIntentAttached({ intentId: INTENT, origin: 'evil' })).toBe(INTENT)
  })

  it('非法形状返回 null', () => {
    expect(parseDeviceIntentAttached({})).toBeNull()
    expect(parseDeviceIntentAttached({ intentId: 'has space' })).toBeNull()
    expect(parseDeviceIntentAttached(42)).toBeNull()
  })
})

describe('syncDeviceKey · 设备密钥注册对账', () => {
  const material = {
    keyId: 'key_ours',
    publicKey: 'public_ours',
    alg: DESKTOP_DEVICE_KEY_ALG,
  } as const

  function createApi(overrides: Partial<DeviceKeyApi> = {}) {
    const calls: string[] = []
    const api: DeviceKeyApi = {
      async register() {
        calls.push('register')
      },
      async rotate() {
        calls.push('rotate')
      },
      async revoke() {
        calls.push('revoke')
      },
      async list() {
        calls.push('list')
        return []
      },
      ...overrides,
    }
    return { api, calls }
  }

  it('首次注册成功', async () => {
    const { api, calls } = createApi()
    await expect(syncDeviceKey(api, material)).resolves.toBe('registered')
    expect(calls).toEqual(['register'])
  })

  it('40066 且现役 key 就是本机 → 已注册，不轮换', async () => {
    const { api, calls } = createApi({
      async register() {
        calls.push('register')
        throw new DeviceKeyApiError(400, 40066)
      },
      async list() {
        calls.push('list')
        return [{ keyId: material.keyId, status: 'active' }]
      },
    })

    await expect(syncDeviceKey(api, material)).resolves.toBe('already-registered')
    expect(calls).toEqual(['register', 'list'])
  })

  it('40066 且有其它活跃 key → 原子轮换', async () => {
    const { api, calls } = createApi({
      async register() {
        calls.push('register')
        throw new DeviceKeyApiError(400, 40066)
      },
      async list() {
        calls.push('list')
        return [{ keyId: 'key_old', status: 'active' }]
      },
      async rotate(oldKeyId) {
        calls.push(`rotate:${oldKeyId}`)
      },
    })

    await expect(syncDeviceKey(api, material)).resolves.toBe('rotated')
    expect(calls).toEqual(['register', 'list', 'rotate:key_old'])
  })

  it('轮换失败（旧 key 已失效）→ revoke 后重新注册', async () => {
    const { api, calls } = createApi({
      async register() {
        calls.push('register')
        if (calls.filter((item) => item === 'register').length === 1) {
          throw new DeviceKeyApiError(400, 40066)
        }
      },
      async list() {
        calls.push('list')
        return [{ keyId: 'key_old', status: 'active' }]
      },
      async rotate() {
        calls.push('rotate')
        throw new DeviceKeyApiError(400, 40065)
      },
      async revoke(keyId) {
        calls.push(`revoke:${keyId}`)
      },
    })

    await expect(syncDeviceKey(api, material)).resolves.toBe('revoked-and-registered')
    expect(calls).toEqual(['register', 'list', 'rotate', 'revoke:key_old', 'register'])
  })

  it('非 40066 错误向上抛', async () => {
    const { api } = createApi({
      async register() {
        throw new DeviceKeyApiError(400, 40000)
      },
    })

    await expect(syncDeviceKey(api, material)).rejects.toBeInstanceOf(DeviceKeyApiError)
  })
})

describe('createDeviceKeyApi', () => {
  it('用 Bearer + x-client-type 调设备密钥端点，并解析 { code, data }', async () => {
    const requests: Array<{ url: string; init: RequestInit }> = []
    const fetchImpl = (async (url: string, init: RequestInit) => {
      requests.push({ url: String(url), init })
      return new Response(
        JSON.stringify({
          code: 20000,
          data: { items: [{ keyId: 'key_1', status: 'active' }] },
        }),
        { status: 200 },
      )
    }) as unknown as typeof fetch

    const api = createDeviceKeyApi({
      endpointBase: 'https://api.example.com',
      accessToken: 'token-value',
      fetchImpl,
    })

    await expect(api.list()).resolves.toEqual([{ keyId: 'key_1', status: 'active' }])

    expect(requests[0]?.url).toBe('https://api.example.com/api/auth/device/key/list')
    const headers = requests[0]?.init.headers as Record<string, string>
    expect(headers.authorization).toBe('Bearer token-value')
    expect(headers['x-client-type']).toBe('admin-desktop')
  })

  it('业务码非 20000 抛 DeviceKeyApiError（带 40066）', async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ code: 40066, data: null }), {
        status: 400,
      })) as unknown as typeof fetch

    const api = createDeviceKeyApi({
      endpointBase: 'https://api.example.com',
      accessToken: 'token-value',
      fetchImpl,
    })

    await expect(
      api.register({ keyId: 'k', publicKey: 'p', alg: DESKTOP_DEVICE_KEY_ALG }),
    ).rejects.toMatchObject({ code: 40066 })
  })
})
