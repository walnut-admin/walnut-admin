import { SecurityRoutes } from '@walnut/contract'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MiniAppHttpError } from '@/http/http-client'
import { clearAuthSession, setAuthSession } from './auth-token'
import {
  clearSignHandshakeMemory,
  configureMiniAppSignHandshake,
  ensureSigningCredentials,
  getCachedSigningCredentials,
  getSignHandshakeStatus,
  getSignRecoveryRequirement,
  MINIAPP_SIGN_HANDSHAKE_FORCE,
  recoverDeviceRegistration,
  resetMiniAppSignHandshakeForTests,
  resetSigningKey,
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
    /** R2-B：reset 请求按次抛错（用尽后成功） */
    resetErrors?: unknown[]
    /** R2-B：每次 challenge 都带 previousChallenge，直到 reset 成功（模拟服务端旧公钥持续存在） */
    previousChallengeUntilReset?: boolean
    /** R2-B：reset 成功后 challenge 仍带 previousChallenge（模拟异常服务端 / 并发） */
    previousChallengeAlways?: boolean
  } = {},
) {
  const calls: HandshakeCall[] = []
  const deviceCalls = { ensure: 0, decryptChallenge: 0, decryptResponse: 0 }
  let challengeCount = 0
  let resetSucceeded = false

  configureMiniAppSignHandshake({
    post: async (config) => {
      calls.push(config)
      if (config.url === SecurityRoutes.SIGN_CHALLENGE) {
        if (options.challengeDelay) await options.challengeDelay
        if (options.challengeError !== undefined) throw options.challengeError
        challengeCount += 1
        const withPrevious =
          options.previousChallenge !== undefined &&
          (challengeCount === 1 ||
            (options.previousChallengeUntilReset === true && !resetSucceeded) ||
            options.previousChallengeAlways === true)
        return {
          challengeId: 'challenge-id-1',
          challenge: 'Y2hhbGxlbmdl',
          expiresAt: Date.now() + 120_000,
          ...(withPrevious ? { previousChallenge: options.previousChallenge } : {}),
        }
      }
      if (config.url === SecurityRoutes.SIGN_RESET) {
        if (options.resetErrors !== undefined && options.resetErrors.length > 0) {
          throw options.resetErrors.shift()
        }
        if (options.resetError !== undefined) throw options.resetError
        resetSucceeded = true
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
    // SDK 设备身份：keygen、解 challenge、解 aesKey 信封各取一次假设备端口（生产复用同一 key 缓存）。
    expect(deviceCalls).toMatchObject({ ensure: 3, decryptChallenge: 1, decryptResponse: 1 })
    expect(getCachedSigningCredentials()).toEqual(credentials)
    expect(getSignHandshakeStatus()).toBe('ready')
  })

  it('并发 ensure 单飞：只发一轮 challenge / initial / aes-key；第二次命中内存缓存', async () => {
    const gate = deferred<void>()
    const { calls } = installFakeServer({ challengeDelay: gate.promise })
    const first = ensureSigningCredentials()
    const second = ensureSigningCredentials()
    // SDK 的 ensure 链比旧实现多几层 await（key store / 单飞队列）——等到 challenge 真正发出再断言。
    await new Promise((resolve) => setTimeout(resolve, 0))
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

  it('首次 aes-key 信封解不开（RSA 阶段）⇒ SDK 重新登记（challenge→initial）后重取一次', async () => {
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
            if (aesKeyCalls === 1) throw new Error('wrong key')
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

  it('reset 40119 后同一会话再次 ensure：不再自动 reset（有界），抛同形 40119（path=reset + meta）', async () => {
    const denied = new MiniAppHttpError(40119, '敏感操作需要确认', {
      kind: 'step-up',
      path: SecurityRoutes.SIGN_RESET,
      meta: { availableMethods: ['mfa'], preferredMethod: 'mfa' },
    })
    const { calls } = installFakeServer({
      previousChallenge: PREVIOUS_CHALLENGE,
      previousChallengeUntilReset: true,
      resetError: denied,
    })

    await expect(ensureSigningCredentials()).rejects.toMatchObject({ code: 40119 })
    expect(getSignRecoveryRequirement()).toEqual({
      reason: 'step-up-required',
      availableMethods: ['mfa'],
      code: 40119,
    })

    // 第二次 / 第三次签名请求：challenge 仍带 previousChallenge，但本会话自动 reset 已被拒 →
    // 直接抛同形恢复错误（不再次 POST SIGN_RESET、不烧 8 次/60s 限流）。
    await expect(ensureSigningCredentials()).rejects.toMatchObject({
      name: 'MiniAppHttpError',
      code: 40119,
      path: SecurityRoutes.SIGN_RESET,
      meta: { availableMethods: ['mfa'] },
    })
    await expect(ensureSigningCredentials()).rejects.toMatchObject({ code: 40119 })
    expect(calls.filter((call) => call.url === SecurityRoutes.SIGN_RESET)).toHaveLength(1)
    expect(calls.filter((call) => call.url === SecurityRoutes.SIGN_CHALLENGE)).toHaveLength(3)
    expect(getCachedSigningCredentials()).toBeNull()
  })

  it('重新登录（新 sessionKey）后闸门解除：允许再次自动 reset 并成功', async () => {
    const denied = new MiniAppHttpError(40119, '敏感操作需要确认', {
      path: SecurityRoutes.SIGN_RESET,
      meta: { availableMethods: ['mfa'] },
    })
    const { calls } = installFakeServer({
      previousChallenge: PREVIOUS_CHALLENGE,
      previousChallengeUntilReset: true,
      resetErrors: [denied],
    })

    await expect(ensureSigningCredentials()).rejects.toMatchObject({ code: 40119 })
    expect(getSignRecoveryRequirement()).not.toBeNull()

    // 退出后重新登录 = 新 sessionKey → 恢复闸门解除（fresh-login 证明由服务端判定）。
    clearAuthSession()
    setAuthSession({ accessToken: 'at-handshake', sessionKey: 'sk-new-session', userName: 'alice' })
    expect(getSignRecoveryRequirement()).toBeNull()

    const credentials = await ensureSigningCredentials()
    expect(credentials.aesKey).toBe('aes-key-plaintext-43-chars-000000000000000')
    expect(calls.filter((call) => call.url === SecurityRoutes.SIGN_RESET)).toHaveLength(2)
    expect(getSignRecoveryRequirement()).toBeNull()
  })

  it('显式 resetSigningKey：失败不清闸；对码成功后清闸并重新登记（challenge 不再带 previous）', async () => {
    const denied = new MiniAppHttpError(40119, '敏感操作需要确认', {
      path: SecurityRoutes.SIGN_RESET,
      meta: { availableMethods: ['mfa'] },
    })
    const wrong = new MiniAppHttpError(40000, '验证码错误', {
      kind: 'request-invalid',
      path: SecurityRoutes.SIGN_RESET,
    })
    const { calls } = installFakeServer({
      previousChallenge: PREVIOUS_CHALLENGE,
      previousChallengeUntilReset: true,
      resetErrors: [denied, wrong],
    })

    await expect(ensureSigningCredentials()).rejects.toMatchObject({ code: 40119 })
    expect(calls.filter((call) => call.url === SecurityRoutes.SIGN_RESET)).toHaveLength(1)

    // 错码：reset 40000；闸门保持（下一次普通 ensure 直接抛 40119 恢复错误，不再自动 reset）。
    await expect(resetSigningKey({ method: 'mfa', credential: '000000' })).rejects.toMatchObject({
      code: 40000,
    })
    expect(calls.filter((call) => call.url === SecurityRoutes.SIGN_RESET).at(-1)?.data).toEqual({
      method: 'mfa',
      credential: '000000',
    })
    await expect(ensureSigningCredentials()).rejects.toMatchObject({
      code: 40119,
      path: SecurityRoutes.SIGN_RESET,
      meta: { availableMethods: ['mfa'] },
    })
    expect(calls.filter((call) => call.url === SecurityRoutes.SIGN_RESET)).toHaveLength(2)
    expect(getSignRecoveryRequirement()).not.toBeNull()

    // 对码：reset 成功 → 清闸 → 首次登记（challenge 不再带 previous）→ 取 aesKey。
    const credentials = await resetSigningKey({ method: 'mfa', credential: '123456' })
    expect(credentials.aesKey).toBe('aes-key-plaintext-43-chars-000000000000000')
    expect(calls.filter((call) => call.url === SecurityRoutes.SIGN_RESET)).toHaveLength(3)
    expect(calls.filter((call) => call.url === SecurityRoutes.SIGN_RESET).at(-1)?.data).toEqual({
      method: 'mfa',
      credential: '123456',
    })
    expect(getSignRecoveryRequirement()).toBeNull()
    expect(getCachedSigningCredentials()).toEqual(credentials)
    const initial = calls.at(-2)
    expect(initial?.url).toBe(SecurityRoutes.SIGN_INITIAL)
    expect(initial?.data).not.toHaveProperty('previousNonce')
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

  it('reset 成功但重新 challenge 仍带 previousChallenge → 同会话落闸不再自动 reset；新登录后恢复', async () => {
    const { calls } = installFakeServer({
      previousChallenge: PREVIOUS_CHALLENGE,
      previousChallengeAlways: true,
    })
    const resets = () => calls.filter((call) => call.url === SecurityRoutes.SIGN_RESET)

    // 第一次：old-key → reset 成功 → 再次 challenge 仍带 previousChallenge → 仍抛 old-key-proof-required。
    await expect(ensureSigningCredentials()).rejects.toMatchObject({
      name: 'SignHandshakeError',
      code: 'old-key-proof-required',
    })
    expect(resets()).toHaveLength(1)
    expect(getSignRecoveryRequirement()).toEqual({
      reason: 'old-key-proof-required',
      availableMethods: null,
      code: null,
    })

    // 同会话第二次 ensure：只再取一次 challenge，绝不再打 SIGN_RESET（否则每请求烧 reset 限流）。
    await expect(ensureSigningCredentials()).rejects.toMatchObject({
      code: 'old-key-proof-required',
    })
    expect(resets()).toHaveLength(1)
    expect(calls.filter((call) => call.url === SecurityRoutes.SIGN_CHALLENGE)).toHaveLength(3)

    // 重新登录（新 sessionKey）→ 闸门解除，允许再次自动 reset（仍被异常服务端要求旧 proof）。
    clearAuthSession()
    setAuthSession({
      accessToken: 'at-new-session',
      sessionKey: 'sk-new-session',
      userName: 'alice',
    })
    expect(getSignRecoveryRequirement()).toBeNull()
    await expect(ensureSigningCredentials()).rejects.toMatchObject({
      code: 'old-key-proof-required',
    })
    expect(resets()).toHaveLength(2)
  })
})
