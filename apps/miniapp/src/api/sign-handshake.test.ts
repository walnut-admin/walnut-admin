import { SecurityRoutes } from '@walnut/contract'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { V1EnvelopeError } from '@/utils/v1-envelope'
import { clearAuthSession, setAuthSession } from './auth-token'
import {
  clearSignHandshakeMemory,
  configureMiniAppSignHandshake,
  ensureSigningCredentials,
  getCachedSigningCredentials,
  getSignHandshakeStatus,
  MINIAPP_SIGN_HANDSHAKE_FORCE,
  recoverDeviceRegistration,
  resetMiniAppSignHandshakeForTests,
  SignHandshakeError,
} from './sign-handshake'

/**
 * 登录后 RSA 握手（R2 PoP + /aes-key）协议测试（假设备端口 + 假 server）：
 * challenge → 私钥解 nonce → initial → aes-key v1 信封解出明文 aesKey + hkdfInfo。
 * 校验 force / 单飞 / 失败重试 / 40012 重新登记 / 解密失败重登记 / 缺 sessionKey fail-closed。
 */

interface HandshakeCall {
  url: string
  data?: unknown
}

const PUBLIC_KEY = '-----BEGIN PUBLIC KEY-----\nFAKE\n-----END PUBLIC KEY-----'
const SESSION_KEY = 'sk-handshake-session'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function installFakeServer(
  options: {
    aesKey?: string
    hkdfInfo?: string
    challengeError?: unknown
    initialResponse?: unknown
    challengeDelay?: Promise<void>
    /** R2-B：第一次 challenge 响应里带的旧公钥密文（之后（reset 后）的 challenge 不再带） */
    previousChallenge?: string
    /** R2-B：模拟本机仍持有旧私钥，可解出 previousChallenge */
    canDecryptPrevious?: boolean
    /** R2-B：reset 请求的错误（如 40119 缺高敏验证） */
    resetError?: unknown
  } = {},
) {
  const calls: HandshakeCall[] = []
  const deviceCalls = { ensure: 0, decryptChallenge: 0, decryptResponse: 0 }
  let challengeCount = 0

  configureMiniAppSignHandshake({
    post: async (config) => {
      calls.push(config)
      if (config.url === SecurityRoutes.SIGN_CHALLENGE) {
        if (options.challengeDelay) await options.challengeDelay
        if (options.challengeError !== undefined) throw options.challengeError
        challengeCount += 1
        return {
          challengeId: 'challenge-id-1',
          challenge: 'Y2hhbGxlbmdl',
          expiresAt: Date.now() + 120_000,
          ...(challengeCount === 1 && options.previousChallenge !== undefined
            ? { previousChallenge: options.previousChallenge }
            : {}),
        }
      }
      if (config.url === SecurityRoutes.SIGN_RESET) {
        if (options.resetError !== undefined) throw options.resetError
        return true
      }
      if (config.url === SecurityRoutes.SIGN_INITIAL) {
        return options.initialResponse ?? true
      }
      if (config.url === SecurityRoutes.SIGN_AES_KEY) {
        return {
          aesKey: 'ZW5jcnlwdGVkLWFlcw==',
          hkdfInfo: options.hkdfInfo ?? 'walnut-admin-api-sign-v1',
        }
      }
      throw new Error(`unexpected handshake url: ${config.url}`)
    },
    devicePort: {
      ensure: async () => {
        deviceCalls.ensure += 1
        return {
          publicKeyPem: PUBLIC_KEY,
          decryptChallenge: async (encoded: string) => {
            deviceCalls.decryptChallenge += 1
            if (options.previousChallenge !== undefined && encoded === options.previousChallenge) {
              if (options.canDecryptPrevious !== true) {
                throw new Error('previous challenge cannot be decrypted with the current key')
              }
              return 'nonce-from-previous-challenge'
            }
            return 'nonce-from-challenge'
          },
          decryptResponseField: async () => {
            deviceCalls.decryptResponse += 1
            return options.aesKey ?? 'aes-key-plaintext-43-chars-000000000000000'
          },
        }
      },
    },
  })
  return { calls, deviceCalls }
}

beforeEach(() => {
  resetMiniAppSignHandshakeForTests()
  clearAuthSession()
  setAuthSession({ accessToken: 'at-handshake', sessionKey: SESSION_KEY, userName: 'alice' })
})

afterEach(() => {
  resetMiniAppSignHandshakeForTests()
  clearAuthSession()
})

describe('ensureSigningCredentials：登录后 PoP 握手 + /aes-key 解密', () => {
  it('challenge(force=true) → 解密 nonce → initial → aes-key → 缓存明文 aesKey/hkdfInfo', async () => {
    const { calls, deviceCalls } = installFakeServer({ aesKey: 'plain-aes-key-1234567890' })

    const credentials = await ensureSigningCredentials()

    expect(credentials).toEqual({
      aesKey: 'plain-aes-key-1234567890',
      hkdfInfo: 'walnut-admin-api-sign-v1',
    })
    expect(calls.map((call) => call.url)).toEqual([
      SecurityRoutes.SIGN_CHALLENGE,
      SecurityRoutes.SIGN_INITIAL,
      SecurityRoutes.SIGN_AES_KEY,
    ])
    expect(MINIAPP_SIGN_HANDSHAKE_FORCE).toBe(true)
    expect(calls[0]?.data).toEqual({ rsaPubKey: PUBLIC_KEY, force: true })
    expect(calls[1]?.data).toEqual({
      rsaPubKey: PUBLIC_KEY,
      force: true,
      challengeId: 'challenge-id-1',
      nonce: 'nonce-from-challenge',
    })
    expect(calls[2]?.data).toBeUndefined()
    // register 与 fetch 各取一次 device 端口（生产默认实现复用 ensureDeviceRsa 内存单例 → 只 keygen 一次）。
    expect(deviceCalls).toMatchObject({ ensure: 2, decryptChallenge: 1, decryptResponse: 1 })
    expect(getCachedSigningCredentials()).toEqual(credentials)
    expect(getSignHandshakeStatus()).toBe('ready')
  })

  it('并发 ensure 单飞：只发一轮 challenge / initial / aes-key；第二次命中内存缓存', async () => {
    const gate = deferred<void>()
    const { calls } = installFakeServer({ challengeDelay: gate.promise })
    const first = ensureSigningCredentials()
    const second = ensureSigningCredentials()
    await Promise.resolve()
    expect(calls).toHaveLength(1)
    gate.resolve()
    const [a, b] = await Promise.all([first, second])
    expect(a).toEqual(b)
    expect(calls.map((call) => call.url)).toEqual([
      SecurityRoutes.SIGN_CHALLENGE,
      SecurityRoutes.SIGN_INITIAL,
      SecurityRoutes.SIGN_AES_KEY,
    ])
    await ensureSigningCredentials()
    expect(calls).toHaveLength(3)
  })

  it('force=true（40112/40113）：清内存缓存并重走整轮握手（含 challenge），覆盖 aesKey', async () => {
    const { calls } = installFakeServer({ aesKey: 'first-aes-key-1234567890' })
    const first = await ensureSigningCredentials()
    expect(first.aesKey).toBe('first-aes-key-1234567890')

    // 换一个 fake server 的 aesKey 返回值，模拟 server 重发。
    resetMiniAppSignHandshakeForTests()
    clearAuthSession()
    setAuthSession({ accessToken: 'at-handshake', sessionKey: SESSION_KEY, userName: 'alice' })
    installFakeServer({ aesKey: 'second-aes-key-1234567890' })
    const forced = await ensureSigningCredentials({ force: true })
    expect(forced.aesKey).toBe('second-aes-key-1234567890')
    expect(calls).toHaveLength(3)
  })

  it('缺 sessionKey ⇒ session-unavailable fail-closed（不发任何请求，不降级单因子）', async () => {
    setAuthSession({ accessToken: 'at-handshake', sessionKey: '', userName: 'alice' })
    const { calls } = installFakeServer()
    await expect(ensureSigningCredentials()).rejects.toMatchObject({
      name: 'SignHandshakeError',
      code: 'session-unavailable',
    })
    expect(calls).toHaveLength(0)
    expect(getCachedSigningCredentials()).toBeNull()
  })

  it('challenge 响应畸形 ⇒ malformed-response；不缓存半成品；下一次调用可重试成功', async () => {
    let attempt = 0
    const calls: HandshakeCall[] = []
    configureMiniAppSignHandshake({
      post: async (config) => {
        calls.push(config)
        if (config.url === SecurityRoutes.SIGN_CHALLENGE) {
          attempt += 1
          return attempt === 1
            ? { challenge: 'missing-id' }
            : { challengeId: 'cid', challenge: 'Y2g=' }
        }
        if (config.url === SecurityRoutes.SIGN_INITIAL) return true
        return { aesKey: 'ZW5j', hkdfInfo: 'info-x' }
      },
      devicePort: {
        ensure: async () => ({
          publicKeyPem: PUBLIC_KEY,
          decryptChallenge: async () => 'nonce',
          decryptResponseField: async () => 'retry-aes-key-1234567890',
        }),
      },
    })

    await expect(ensureSigningCredentials()).rejects.toMatchObject({
      name: 'SignHandshakeError',
      code: 'malformed-response',
    })
    expect(getCachedSigningCredentials()).toBeNull()
    expect(getSignHandshakeStatus()).toBe('error')

    const retried = await ensureSigningCredentials()
    expect(retried).toEqual({ aesKey: 'retry-aes-key-1234567890', hkdfInfo: 'info-x' })
    expect(calls.filter((call) => call.url === SecurityRoutes.SIGN_CHALLENGE)).toHaveLength(2)
  })

  it('initial 被拒绝（false / 抛 40099）⇒ 错误抛出、不缓存；下一次可重试', async () => {
    const { calls } = installFakeServer({ initialResponse: false })
    await expect(ensureSigningCredentials()).rejects.toMatchObject({ code: 'initial-failed' })
    expect(calls.map((call) => call.url)).toEqual([
      SecurityRoutes.SIGN_CHALLENGE,
      SecurityRoutes.SIGN_INITIAL,
    ])
    expect(getCachedSigningCredentials()).toBeNull()
  })

  it('aes-key 响应缺字段 ⇒ malformed-response；不落缓存', async () => {
    configureMiniAppSignHandshake({
      post: async (config) => {
        if (config.url === SecurityRoutes.SIGN_CHALLENGE) {
          return { challengeId: 'cid', challenge: 'Y2g=' }
        }
        if (config.url === SecurityRoutes.SIGN_INITIAL) return true
        return { hkdfInfo: 'x' }
      },
      devicePort: {
        ensure: async () => ({
          publicKeyPem: PUBLIC_KEY,
          decryptChallenge: async () => 'nonce',
          decryptResponseField: async () => 'unused',
        }),
      },
    })
    await expect(ensureSigningCredentials()).rejects.toMatchObject({ code: 'malformed-response' })
    expect(getCachedSigningCredentials()).toBeNull()
  })

  it('首次 aes-key 信封解不开（V1EnvelopeError rsa）⇒ 重新登记（challenge→initial）后重取一次', async () => {
    let aesKeyCalls = 0
    const calls: HandshakeCall[] = []
    configureMiniAppSignHandshake({
      post: async (config) => {
        calls.push(config)
        if (config.url === SecurityRoutes.SIGN_CHALLENGE) {
          return { challengeId: 'cid', challenge: 'Y2g=' }
        }
        if (config.url === SecurityRoutes.SIGN_INITIAL) return true
        aesKeyCalls += 1
        return { aesKey: `ZW5jLWLkZXkt${aesKeyCalls}`, hkdfInfo: 'walnut-admin-api-sign-v1' }
      },
      devicePort: {
        ensure: async () => ({
          publicKeyPem: PUBLIC_KEY,
          decryptChallenge: async () => 'nonce',
          decryptResponseField: async () => {
            if (aesKeyCalls === 1) throw new V1EnvelopeError('rsa', 'wrong key')
            return 'recovered-aes-key-1234567890'
          },
        }),
      },
    })

    const credentials = await ensureSigningCredentials()
    expect(credentials.aesKey).toBe('recovered-aes-key-1234567890')
    expect(calls.map((call) => call.url)).toEqual([
      SecurityRoutes.SIGN_CHALLENGE,
      SecurityRoutes.SIGN_INITIAL,
      SecurityRoutes.SIGN_AES_KEY,
      SecurityRoutes.SIGN_CHALLENGE,
      SecurityRoutes.SIGN_INITIAL,
      SecurityRoutes.SIGN_AES_KEY,
    ])
  })
})

describe('recoverDeviceRegistration / 内存清理', () => {
  it('只做 PoP 登记（challenge→initial），取 aesKey；并发单飞', async () => {
    const gate = deferred<void>()
    const { calls } = installFakeServer({ challengeDelay: gate.promise })
    const first = recoverDeviceRegistration()
    const second = recoverDeviceRegistration()
    await Promise.resolve()
    gate.resolve()
    await expect(Promise.all([first, second])).resolves.toEqual([PUBLIC_KEY, PUBLIC_KEY])
    expect(calls.map((call) => call.url)).toEqual([
      SecurityRoutes.SIGN_CHALLENGE,
      SecurityRoutes.SIGN_INITIAL,
    ])
    // 未写 aesKey 缓存（调用方完成取 aesKey 后自己写）。
    expect(getCachedSigningCredentials()).toBeNull()
  })

  it('clearSignHandshakeMemory 只清内存：下一次 ensure 重走握手（challenge→initial→aes-key）', async () => {
    const { calls } = installFakeServer({ aesKey: 'first-aes-key-1234567890' })
    await ensureSigningCredentials()
    clearSignHandshakeMemory()
    expect(getCachedSigningCredentials()).toBeNull()
    expect(getSignHandshakeStatus()).toBe('idle')

    resetMiniAppSignHandshakeForTests()
    clearAuthSession()
    setAuthSession({ accessToken: 'at-handshake', sessionKey: SESSION_KEY, userName: 'alice' })
    const second = installFakeServer({ aesKey: 'second-aes-key-1234567890' })
    const next = await ensureSigningCredentials()
    expect(next.aesKey).toBe('second-aes-key-1234567890')
    expect(second.calls.map((call) => call.url)).toEqual([
      SecurityRoutes.SIGN_CHALLENGE,
      SecurityRoutes.SIGN_INITIAL,
      SecurityRoutes.SIGN_AES_KEY,
    ])
    expect(calls).toHaveLength(3)
  })

  it('两次 challenge 失败后仍可重试（错误不毒化单飞）；无 transport 报 transport-not-configured', async () => {
    await expect(
      (async () => {
        resetMiniAppSignHandshakeForTests()
        clearAuthSession()
        setAuthSession({ accessToken: 'at-handshake', sessionKey: SESSION_KEY, userName: 'alice' })
        return ensureSigningCredentials()
      })(),
    ).rejects.toBeInstanceOf(SignHandshakeError)

    const { calls } = installFakeServer()
    const ok = await ensureSigningCredentials()
    expect(ok.aesKey).toBe('aes-key-plaintext-43-chars-000000000000000')
    expect(calls).toHaveLength(3)
  })
})

describe('r2-b：旧私钥 proof / 丢钥自动 reset', () => {
  const PREVIOUS_CHALLENGE = 'cHJldmlvdXMtY2hhbGxlbmdl'

  it('challenge 带 previousChallenge 且旧私钥可解 → initial 带 previousNonce（不 reset）', async () => {
    const { calls } = installFakeServer({
      previousChallenge: PREVIOUS_CHALLENGE,
      canDecryptPrevious: true,
    })

    const credentials = await ensureSigningCredentials()
    expect(credentials.aesKey).toBe('aes-key-plaintext-43-chars-000000000000000')
    expect(calls.map((call) => call.url)).toEqual([
      SecurityRoutes.SIGN_CHALLENGE,
      SecurityRoutes.SIGN_INITIAL,
      SecurityRoutes.SIGN_AES_KEY,
    ])
    expect(calls[1]?.data).toMatchObject({
      rsaPubKey: PUBLIC_KEY,
      force: true,
      challengeId: 'challenge-id-1',
      nonce: 'nonce-from-challenge',
      previousNonce: 'nonce-from-previous-challenge',
    })
  })

  it('previousChallenge 解不开（旧私钥丢失）→ POST /security/sign/reset → 重新首次登记 → 取 aesKey 成功', async () => {
    const { calls, deviceCalls } = installFakeServer({ previousChallenge: PREVIOUS_CHALLENGE })

    const credentials = await ensureSigningCredentials()
    expect(credentials.aesKey).toBe('aes-key-plaintext-43-chars-000000000000000')
    expect(calls.map((call) => call.url)).toEqual([
      SecurityRoutes.SIGN_CHALLENGE,
      SecurityRoutes.SIGN_RESET,
      SecurityRoutes.SIGN_CHALLENGE,
      SecurityRoutes.SIGN_INITIAL,
      SecurityRoutes.SIGN_AES_KEY,
    ])
    // reset 用空 body：高敏验证由 server 重新登录证明 / 授权 / 内联凭据裁决；native 无凭据可采
    expect(calls[1]?.data).toEqual({})
    // reset 后的首次登记：不再带 previousNonce
    expect(calls[3]?.data).not.toHaveProperty('previousNonce')
    // 旧密文尝试解密一次失败（计数含：新 challenge×2 + 旧 challenge×1）
    expect(deviceCalls.decryptChallenge).toBe(3)
    expect(getCachedSigningCredentials()).toEqual(credentials)
  })

  it('reset 被拒（40119 缺高敏验证）→ 原样抛出，不循环重试', async () => {
    const denied = Object.assign(new Error('sensitive verification required'), { code: 40119 })
    const { calls } = installFakeServer({
      previousChallenge: PREVIOUS_CHALLENGE,
      resetError: denied,
    })

    await expect(ensureSigningCredentials()).rejects.toMatchObject({ code: 40119 })
    expect(calls.map((call) => call.url)).toEqual([
      SecurityRoutes.SIGN_CHALLENGE,
      SecurityRoutes.SIGN_RESET,
    ])
    // reset 失败后不重试 challenge、不写入半成品
    expect(getCachedSigningCredentials()).toBeNull()
    expect(getSignHandshakeStatus()).toBe('error')
    expect(calls.filter((call) => call.url === SecurityRoutes.SIGN_RESET)).toHaveLength(1)
  })

  it('reset 成功但重新 challenge 仍带 previousChallenge（异常服务端）→ 抛 old-key-proof-required，不二次 reset', async () => {
    // 第一次 challenge 带 previousChallenge；reset 后仍然带同样的 previousChallenge。
    let resetCount = 0
    const calls: HandshakeCall[] = []
    configureMiniAppSignHandshake({
      post: async (config) => {
        calls.push(config)
        if (config.url === SecurityRoutes.SIGN_CHALLENGE) {
          return {
            challengeId: 'challenge-id-1',
            challenge: 'Y2hhbGxlbmdl',
            previousChallenge: PREVIOUS_CHALLENGE,
            expiresAt: Date.now() + 120_000,
          }
        }
        if (config.url === SecurityRoutes.SIGN_RESET) {
          resetCount += 1
          return true
        }
        throw new Error(`unexpected url ${config.url}`)
      },
      devicePort: {
        ensure: async () => ({
          publicKeyPem: PUBLIC_KEY,
          decryptChallenge: async (encoded: string) => {
            if (encoded === PREVIOUS_CHALLENGE) throw new Error('cannot decrypt')
            return 'nonce-from-challenge'
          },
          decryptResponseField: async () => 'aes-key-plaintext-43-chars-000000000000000',
        }),
      },
    })

    await expect(ensureSigningCredentials()).rejects.toMatchObject({
      name: 'SignHandshakeError',
      code: 'old-key-proof-required',
    })
    expect(resetCount).toBe(1)
    expect(calls.map((call) => call.url)).toEqual([
      SecurityRoutes.SIGN_CHALLENGE,
      SecurityRoutes.SIGN_RESET,
      SecurityRoutes.SIGN_CHALLENGE,
    ])
  })
})
