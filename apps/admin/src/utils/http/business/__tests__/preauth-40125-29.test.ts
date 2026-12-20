import type { StoredPreAuthKeyRecord } from '@walnut/client/persistent/preauth-key/index'
import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios'
import { webcrypto } from 'node:crypto'
import { createP256Provider, verifyP256Sha256 } from '@walnut/crypto-sdk/p256'
import { createBusinessAxiosClient } from '@walnut/request/axios'
import { isBusinessRequestError } from '@walnut/request/errors'
import { prepareSignV3PreRequest } from '@walnut/sign-sdk/protocol'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ADMIN_CODE_OVERRIDES, ADMIN_ENDPOINTS } from '../overrides'
import { createPreAuthRequestSigner, generatePreAuthKeyRecord } from '../preauth-crypto'
import {
  createAdminSessionKeyHealPort,
  createAdminSignVersionFallbackPort,
  isAdminPreAuthV3Suppressed,
  resetAdminSessionKeyRuntimeForTests,
} from '../session-key'
import { createAdminHybridSigner } from '../session-key-signer'

/**
 * 未登录 pre-auth B2：40125 / 40126 / 40129 自愈接线（真实 @walnut/request runtime + 真实
 * WebCrypto P-256 + 真实 admin preauth signer；axios adapter 模拟 server，含 v3-pre 真实验签）：
 * - 40125 `preauth_key_required` → sessionKeyHeal 动态调 app-security.ensurePreAuthKeyRegistered
 *   （此测试 mock 为「登记产生本地 pk1」）→ 重放 v3-pre 验签通过；
 * - 40126 → 只重签（新 ts/nonce，同 key；不调用 ensure）；
 * - 40129 `v3_disabled` → 无 sid 时粘性回退 v2 并重放；后续请求直接 v2；
 * - 40125 heal 持续失败 → 预算 1，不无限循环（第二次 40125 直接失败）。
 */

const DEVICE = 'd1_0123456789abcdef0123456789abcdef'
const UA = 'WalnutAdminPreAuthTest/1.0'
const NOW = 1_800_000_000_000
const BODY_OK = JSON.stringify({ code: 20000, data: { ok: true }, msg: 'ok', requestId: 'r1' })

const preauthSecurity = vi.hoisted(() => ({
  ensurePreAuthKeyRegistered: vi.fn(async () => undefined),
}))

vi.mock('@/store/modules/app/app-security', () => ({
  useAppStoreSecurity: () => ({
    ensurePreAuthKeyRegistered: preauthSecurity.ensurePreAuthKeyRegistered,
  }),
}))

const provider = createP256Provider()

function headerOf(config: InternalAxiosRequestConfig, name: string): string | undefined {
  const headers = config.headers as unknown as {
    get?: (key: string) => unknown
    [key: string]: unknown
  }
  if (typeof headers?.get === 'function') {
    const value = headers.get(name)
    if (value !== undefined && value !== null) return String(value)
  }
  for (const [key, value] of Object.entries(headers ?? {})) {
    if (key.toLowerCase() === name.toLowerCase() && value !== undefined && value !== null) {
      return String(value)
    }
  }
  return undefined
}

function envelope(code: number, data: unknown, msg = 'ok', meta?: Record<string, unknown>): string {
  return JSON.stringify({ code, data, msg, ...(meta === undefined ? {} : { meta }) })
}

interface HarnessOptions {
  businessSignal?: (call: number) => 40125 | 40126 | 40129 | null
}

function createHarness(options: HarnessOptions = {}) {
  const state: { key: StoredPreAuthKeyRecord | null } = { key: null }
  const calls: Array<{
    method: string
    url: string
    version?: string
    sign?: string
    timestamp?: string
    nonce?: string
  }> = []
  let businessCalls = 0
  let v2Calls = 0

  const adapter: AxiosAdapter = async (config) => {
    const url = config.url ?? ''
    const method = (config.method ?? 'get').toUpperCase()
    const headers = {
      version: headerOf(config, 'X-Sign-Version'),
      sign: headerOf(config, 'X-Sign'),
      timestamp: headerOf(config, 'X-Timestamp'),
      nonce: headerOf(config, 'X-Nonce'),
    }
    calls.push({
      method,
      url,
      ...(headers.version === undefined ? {} : { version: headers.version }),
      ...(headers.sign === undefined ? {} : { sign: headers.sign }),
      ...(headers.timestamp === undefined ? {} : { timestamp: headers.timestamp }),
      ...(headers.nonce === undefined ? {} : { nonce: headers.nonce }),
    })
    const respond = (body: string, status = 200): AxiosResponse => ({
      data: body,
      status,
      statusText: 'OK',
      headers: { 'content-type': 'application/json' },
      config,
    })

    if (url !== '/') return respond(envelope(40400, null, 'not found'), 404)

    businessCalls += 1
    const signal = options.businessSignal?.(businessCalls) ?? null
    if (signal !== null) {
      return respond(
        envelope(signal, null, `signal ${signal}`, {
          reason:
            signal === 40125
              ? 'preauth_key_required'
              : signal === 40126
                ? 'preauth_signature_invalid'
                : 'v3_disabled',
        }),
      )
    }

    if (headers.version === '3') {
      const key = state.key
      const parsed = /^v3\.(pk1-[\w-]{16})\.([\w-]{86})$/.exec(headers.sign ?? '')
      if (
        key === null ||
        parsed === null ||
        headers.timestamp === undefined ||
        headers.nonce === undefined
      ) {
        return respond(
          envelope(40126, null, 'bad preauth envelope', { reason: 'preauth_envelope_invalid' }),
        )
      }
      const prepared = prepareSignV3PreRequest(
        { method, path: url },
        {
          timestamp: Number(headers.timestamp),
          nonce: headers.nonce,
          kid: parsed[1]!,
          deviceId: DEVICE,
        },
        UA,
      )
      const ok = await verifyP256Sha256(key.spki, prepared.raw, parsed[2]!)
      if (!ok || parsed[1] !== key.kid) {
        return respond(
          envelope(40126, null, 'bad preauth signature', { reason: 'preauth_signature_invalid' }),
        )
      }
      return respond(BODY_OK)
    }
    if (headers.version === '2') return respond(BODY_OK)
    return respond(envelope(40126, null, 'missing version', { reason: 'preauth_envelope_invalid' }))
  }

  const v2Signer = {
    sign: async (): Promise<Record<string, string>> => {
      v2Calls += 1
      return {
        'X-Sign-Version': '2',
        'X-Sign': `v2.e${Math.floor(NOW / (12 * 60 * 60 * 1000))}.${'a'.repeat(64)}`,
        'X-Timestamp': String(NOW),
        'X-Nonce': 'f'.repeat(32),
      }
    },
  }

  const client = createBusinessAxiosClient({
    profile: 'admin-web',
    originalConfig: { baseURL: '', adapter },
    signer: createAdminHybridSigner({
      v2Signer,
      getSid: () => null,
      getManager: async () => null,
      getUa: () => UA,
      preauthSigner: createPreAuthRequestSigner({
        getDeviceId: () => DEVICE,
        loadKey: async () => state.key,
        getUa: () => UA,
        provider,
      }),
      isPreAuthSuppressed: isAdminPreAuthV3Suppressed,
    }),
    sessionKeyHeal: createAdminSessionKeyHealPort(),
    signVersionFallback: createAdminSignVersionFallbackPort(),
    codeOverrides: ADMIN_CODE_OVERRIDES,
    endpoints: ADMIN_ENDPOINTS,
    effects: { notify: vi.fn() },
  })

  return {
    client,
    state,
    calls,
    counts: () => ({ businessCalls, v2Calls }),
  }
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error('expected promise to reject')
}

beforeAll(() => {
  vi.stubGlobal('crypto', webcrypto)
})

beforeEach(() => {
  preauthSecurity.ensurePreAuthKeyRegistered.mockReset()
})

afterEach(() => {
  resetAdminSessionKeyRuntimeForTests()
})

afterAll(() => {
  vi.unstubAllGlobals()
})

describe('admin pre-auth：40125–40129 自愈（真实 runtime + WebCrypto + v3-pre signer）', () => {
  it('40125 preauth_key_required → ensurePreAuthKeyRegistered → 重放 v3-pre 验签通过', async () => {
    const h = createHarness({ businessSignal: (call) => (call === 1 ? 40125 : null) })
    h.state.key = null
    // 模拟 app-security 登记：为当前设备生成并「落盘」一把 pk1（真实登记会产生本地 pk1）。
    preauthSecurity.ensurePreAuthKeyRegistered.mockImplementation(async () => {
      h.state.key ??= await generatePreAuthKeyRecord(DEVICE, { provider, now: NOW })
    })

    await expect(h.client.get({ url: '/' })).resolves.toEqual({ ok: true })

    const business = h.calls.filter((call) => call.url === '/')
    expect(business).toHaveLength(2)
    expect(business[0]!.version).toBe('2') // 本地无 pk1 → v2 anon → 40125
    expect(business[1]!.version).toBe('3') // heal 登记后重放 v3-pre
    expect(business[1]!.sign).toMatch(/^v3\.pk1-[\w-]{16}\.[\w-]{86}$/)
    expect(business[1]!.nonce).not.toBe(business[0]!.nonce)
    expect(preauthSecurity.ensurePreAuthKeyRegistered).toHaveBeenCalledTimes(1)
    expect(isAdminPreAuthV3Suppressed()).toBe(false)
  })

  it('40126 → 同 key 只重签一次（新 ts+nonce）；不调用 ensure；第二次 v3-pre 验签通过', async () => {
    const h = createHarness({ businessSignal: (call) => (call === 1 ? 40126 : null) })
    const key = await generatePreAuthKeyRecord(DEVICE, { provider, now: NOW })
    h.state.key = key

    await expect(h.client.get({ url: '/' })).resolves.toEqual({ ok: true })

    const business = h.calls.filter((call) => call.url === '/')
    expect(business).toHaveLength(2)
    expect(business.every((call) => call.version === '3')).toBe(true)
    expect(business[0]!.nonce).not.toBe(business[1]!.nonce)
    expect(business[0]!.sign).not.toBe(business[1]!.sign)
    expect(preauthSecurity.ensurePreAuthKeyRegistered).not.toHaveBeenCalled()
  })

  it('40129 v3_disabled → 无 sid 粘性回退 v2 重放一次；后续请求直接 v2；不发 v3-pre', async () => {
    const h = createHarness({ businessSignal: (call) => (call === 1 ? 40129 : null) })
    h.state.key = await generatePreAuthKeyRecord(DEVICE, { provider, now: NOW })

    await expect(h.client.get({ url: '/' })).resolves.toEqual({ ok: true })
    let business = h.calls.filter((call) => call.url === '/')
    expect(business).toHaveLength(2)
    expect(business[0]!.version).toBe('3') // 先发 v3-pre → 40129
    expect(business[1]!.version).toBe('2') // auto 回退 v2 重放
    expect(isAdminPreAuthV3Suppressed()).toBe(true)

    await expect(h.client.get({ url: '/' })).resolves.toEqual({ ok: true })
    business = h.calls.filter((call) => call.url === '/')
    expect(business).toHaveLength(3)
    expect(business[2]!.version).toBe('2') // 粘性：直接 v2
    expect(preauthSecurity.ensurePreAuthKeyRegistered).not.toHaveBeenCalled()
  })

  it('40125 heal 持续失败 → 预算 1：只 ensure 一次、最多重放一次后失败（不无限循环）', async () => {
    const h = createHarness({ businessSignal: () => 40125 })
    h.state.key = null
    preauthSecurity.ensurePreAuthKeyRegistered.mockRejectedValue(new Error('preauth enroll failed'))

    const error = await rejection(h.client.get({ url: '/' }))
    expect(isBusinessRequestError(error)).toBe(true)
    expect(preauthSecurity.ensurePreAuthKeyRegistered).toHaveBeenCalledTimes(1)
    expect(h.counts().businessCalls).toBeLessThanOrEqual(2)
  })
})
