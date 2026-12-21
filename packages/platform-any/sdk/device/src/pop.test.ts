import type { DeviceHandshakeTransport } from './ports'
import { bytesToBase64, createRsaProvider, rsaOaepEncrypt } from '@walnut/crypto-sdk'
import { describe, expect, it } from 'vitest'
import { createFakeDeviceBackend, makeDeviceId } from './__tests__/fake-backend'
import { DeviceIdentityError, isDeviceIdentityError, isOldKeyProofRequiredError } from './errors'
import { createDeviceKeyCryptoPort } from './key'
import {
  buildSignInitialRequest,
  decryptSignChallengeNonce,
  parseSignChallenge,
  runSignInitialPop,
  validateSignInitialResponse,
} from './pop'

function realCrypto() {
  return createDeviceKeyCryptoPort(createRsaProvider({ prefer: 'webcrypto' }))
}

describe('parseSignChallenge', () => {
  it('校验核心字段；previousChallenge 的 null / 空串视作缺省；透传 issuedAt / expiresAt', () => {
    const parsed = parseSignChallenge({
      challengeId: 'cid',
      challenge: 'enc',
      previousChallenge: null,
      issuedAt: 1,
      expiresAt: 2,
      extra: 'ignored',
    })
    expect(parsed).toEqual({ challengeId: 'cid', challenge: 'enc', issuedAt: 1, expiresAt: 2 })
    expect(
      parseSignChallenge({ challengeId: 'cid', challenge: 'enc', previousChallenge: '' }),
    ).toEqual({
      challengeId: 'cid',
      challenge: 'enc',
    })
    expect(
      parseSignChallenge({ challengeId: 'cid', challenge: 'enc', previousChallenge: 'old' }),
    ).toEqual({ challengeId: 'cid', challenge: 'enc', previousChallenge: 'old' })
  })

  it('畸形响应 → malformed-response（不带任何原始密文）', () => {
    const cases: unknown[] = [
      null,
      'string',
      {},
      { challengeId: '', challenge: 'x' },
      { challengeId: 'cid', challenge: '' },
      { challengeId: 'cid', challenge: 'x', previousChallenge: 42 },
      { challengeId: 'x'.repeat(129), challenge: 'enc' },
    ]
    for (const value of cases) {
      expect(() => parseSignChallenge(value)).toThrow(DeviceIdentityError)
      try {
        parseSignChallenge(value)
      } catch (error) {
        expect((error as DeviceIdentityError).code).toBe('malformed-response')
        expect((error as DeviceIdentityError).message).not.toContain('enc')
      }
    }
  })
})

describe('buildSignInitialRequest', () => {
  it('带 previousNonce 仅当存在；扩展字段不能覆盖核心 PoP 字段', () => {
    const challenge = { challengeId: 'cid' }
    const base = buildSignInitialRequest({
      publicKeyPem: 'PUB',
      force: false,
      challenge,
      nonce: 'n1',
    })
    expect(base).toEqual({ rsaPubKey: 'PUB', force: false, challengeId: 'cid', nonce: 'n1' })
    expect(
      buildSignInitialRequest({
        publicKeyPem: 'PUB',
        force: true,
        challenge,
        nonce: 'n1',
        previousNonce: 'pn',
        extra: { preAuthKey: { kid: 'k' } },
      }),
    ).toEqual({
      rsaPubKey: 'PUB',
      force: true,
      challengeId: 'cid',
      nonce: 'n1',
      previousNonce: 'pn',
      extra: { preAuthKey: { kid: 'k' } },
    })
    // 恶意 / 误写扩展不能改 core：force/rsaPubKey/challengeId/nonce/previousNonce 均由 SDK 重写。
    expect(
      buildSignInitialRequest({
        publicKeyPem: 'REAL',
        force: false,
        challenge,
        nonce: 'real-nonce',
        extra: {
          rsaPubKey: 'EVIL',
          force: true,
          challengeId: 'evil',
          nonce: 'evil',
          previousNonce: 'evil',
          keep: 1,
        },
      }),
    ).toEqual({
      rsaPubKey: 'REAL',
      force: false,
      challengeId: 'cid',
      nonce: 'real-nonce',
      extra: { keep: 1 },
    })
  })
})

describe('validateSignInitialResponse', () => {
  const pem = `-----BEGIN PUBLIC KEY-----\n${'B'.repeat(160)}\n-----END PUBLIC KEY-----`
  const otherPem = `-----BEGIN PUBLIC KEY-----\n${'C'.repeat(160)}\n-----END PUBLIC KEY-----`

  it('true → accepted；同 PEM（含首尾空白归一）→ already-registered', () => {
    expect(validateSignInitialResponse(true, pem)).toBe('accepted')
    expect(validateSignInitialResponse(pem, pem)).toBe('already-registered')
    expect(validateSignInitialResponse(`\n ${pem} \n`, pem)).toBe('already-registered')
  })

  it('另一把已登记 PEM → old-key-proof-required（registered-key-mismatch），可被 isOldKeyProofRequiredError 识别', () => {
    try {
      validateSignInitialResponse(otherPem, pem)
      expect.unreachable('should throw')
    } catch (error) {
      expect(isDeviceIdentityError(error)).toBe(true)
      expect((error as DeviceIdentityError).code).toBe('old-key-proof-required')
      expect((error as DeviceIdentityError).reason).toBe('registered-key-mismatch')
      expect(isOldKeyProofRequiredError(error)).toBe(true)
    }
  })

  it('false / null / undefined / 对象 / 非 PEM 字符串 → initial-rejected', () => {
    for (const value of [false, null, undefined, {}, [], 'not-a-pem', 1]) {
      try {
        validateSignInitialResponse(value, pem)
        expect.unreachable('should throw')
      } catch (error) {
        expect((error as DeviceIdentityError).code).toBe('initial-rejected')
        expect(isOldKeyProofRequiredError(error)).toBe(false)
      }
    }
  })
})

describe('decryptSignChallengeNonce（真 RSA）', () => {
  it('解出 nonce；错钥 / 空 nonce → challenge-decrypt-failed，message 不含密文 / 明文', async () => {
    const crypto = realCrypto()
    const pair = await crypto.generateKeyPair()
    const other = await crypto.generateKeyPair()
    const nonce = 'nonce-2f9c-明文'
    const cipher = bytesToBase64(await rsaOaepEncrypt(pair.publicKeyPem, nonce))
    await expect(decryptSignChallengeNonce(crypto, pair.privateKey, cipher)).resolves.toBe(nonce)
    try {
      await decryptSignChallengeNonce(crypto, other.privateKey, cipher)
      expect.unreachable('should throw')
    } catch (error) {
      expect((error as DeviceIdentityError).code).toBe('challenge-decrypt-failed')
      expect((error as DeviceIdentityError).message).not.toContain(cipher)
      expect((error as DeviceIdentityError).message).not.toContain(nonce)
      expect(JSON.stringify((error as DeviceIdentityError).toJSON())).not.toContain(cipher)
    }
    const emptyCrypto = {
      ...crypto,
      decryptChallenge: async () => '',
    }
    await expect(
      decryptSignChallengeNonce(emptyCrypto, pair.privateKey, cipher),
    ).rejects.toMatchObject({
      code: 'challenge-decrypt-failed',
      reason: 'empty-nonce',
    })
  })
})

describe('runSignInitialPop（真 RSA + 假 R2-B server）', () => {
  it('force=false 首次登记 → accepted；force=true 同钥幂等；随后双 proof 换钥 → usedPreviousProof', async () => {
    const backend = createFakeDeviceBackend()
    const deviceId = makeDeviceId()
    backend.switchDeviceIdExternally(deviceId)
    const crypto = realCrypto()
    const first = await crypto.generateKeyPair()

    const registered = await runSignInitialPop({
      crypto,
      transport: backend.transport,
      publicKeyPem: first.publicKeyPem,
      privateKey: first.privateKey,
      force: false,
    })
    expect(registered.initial).toBe('accepted')
    expect(registered.usedPreviousProof).toBe(false)
    expect(backend.getRegisteredPublicKey()).toBe(first.publicKeyPem.trim())

    const same = await runSignInitialPop({
      crypto,
      transport: backend.transport,
      publicKeyPem: first.publicKeyPem,
      privateKey: first.privateKey,
      force: true,
    })
    expect(same.initial).toBe('accepted')
    expect(backend.getRegisteredPublicKey()).toBe(first.publicKeyPem.trim())

    const second = await crypto.generateKeyPair()
    const rotated = await runSignInitialPop({
      crypto,
      transport: backend.transport,
      publicKeyPem: second.publicKeyPem,
      privateKey: second.privateKey,
      previousPrivateKey: first.privateKey,
      force: true,
    })
    expect(rotated.initial).toBe('accepted')
    expect(rotated.usedPreviousProof).toBe(true)
    expect(rotated.previousNonce).toBeTruthy()
    expect(backend.getRegisteredPublicKey()).toBe(second.publicKeyPem.trim())
  })

  it('force=false 但 server 已登记另一把公钥 → old-key-proof-required（registered-key-mismatch）', async () => {
    const backend = createFakeDeviceBackend()
    backend.switchDeviceIdExternally(makeDeviceId())
    const crypto = realCrypto()
    const oldKey = await crypto.generateKeyPair()
    const newKey = await crypto.generateKeyPair()
    backend.seedRegistration(oldKey.publicKeyPem)
    try {
      await runSignInitialPop({
        crypto,
        transport: backend.transport,
        publicKeyPem: newKey.publicKeyPem,
        privateKey: newKey.privateKey,
        force: false,
      })
      expect.unreachable('should throw')
    } catch (error) {
      expect((error as DeviceIdentityError).code).toBe('old-key-proof-required')
      expect((error as DeviceIdentityError).reason).toBe('registered-key-mismatch')
      expect(isOldKeyProofRequiredError(error)).toBe(true)
    }
  })

  it('r2-B 旧钥不在手 → old-key-proof-required(old-key-unavailable)；旧钥不匹配 → previous-challenge-decrypt-failed', async () => {
    const backend = createFakeDeviceBackend()
    backend.switchDeviceIdExternally(makeDeviceId())
    const crypto = realCrypto()
    const oldKey = await crypto.generateKeyPair()
    const newKey = await crypto.generateKeyPair()
    const wrongKey = await crypto.generateKeyPair()
    backend.seedRegistration(oldKey.publicKeyPem)

    await expect(
      runSignInitialPop({
        crypto,
        transport: backend.transport,
        publicKeyPem: newKey.publicKeyPem,
        privateKey: newKey.privateKey,
        force: true,
      }),
    ).rejects.toMatchObject({ code: 'old-key-proof-required', reason: 'old-key-unavailable' })

    try {
      await runSignInitialPop({
        crypto,
        transport: backend.transport,
        publicKeyPem: newKey.publicKeyPem,
        privateKey: newKey.privateKey,
        previousPrivateKey: wrongKey.privateKey,
        force: true,
      })
      expect.unreachable('should throw')
    } catch (error) {
      expect((error as DeviceIdentityError).code).toBe('previous-challenge-decrypt-failed')
      expect(isOldKeyProofRequiredError(error)).toBe(true)
    }
  })

  it('popExtensions：challengeExtra / initialExtra 透传；initialExtra 拿到 nonce / previousNonce 上下文', async () => {
    const backend = createFakeDeviceBackend()
    backend.switchDeviceIdExternally(makeDeviceId())
    const crypto = realCrypto()
    const key = await crypto.generateKeyPair()
    const contexts: Array<{ nonce?: string; publicKeyPem?: string; force?: boolean }> = []
    await runSignInitialPop({
      crypto,
      transport: backend.transport,
      publicKeyPem: key.publicKeyPem,
      privateKey: key.privateKey,
      force: true,
      extensions: {
        challengeExtra: () => ({ preAuthKey: { kid: 'kid-1', alg: 'ES256' } }),
        initialExtra: (context) => {
          contexts.push({
            nonce: context.nonce,
            publicKeyPem: context.publicKeyPem,
            force: context.force,
          })
          return { preAuthKey: { kid: 'kid-1', signature: `sig-${context.nonce}` } }
        },
      },
    })
    expect(backend.challengeExtras[0]).toEqual({ preAuthKey: { kid: 'kid-1', alg: 'ES256' } })
    expect(backend.initialExtras[0]).toEqual({
      preAuthKey: { kid: 'kid-1', signature: expect.stringContaining('sig-') },
    })
    expect(contexts[0]?.nonce).toBeTruthy()
    expect(contexts[0]?.publicKeyPem).toBe(key.publicKeyPem)
    expect(contexts[0]?.force).toBe(true)
  })

  it('扩展 hook 抛错 / 返回非对象 → extension-failed；传输错误归一且不泄漏原始 message', async () => {
    const backend = createFakeDeviceBackend()
    backend.switchDeviceIdExternally(makeDeviceId())
    const crypto = realCrypto()
    const key = await crypto.generateKeyPair()
    await expect(
      runSignInitialPop({
        crypto,
        transport: backend.transport,
        publicKeyPem: key.publicKeyPem,
        privateKey: key.privateKey,
        force: false,
        extensions: {
          challengeExtra: () => {
            throw new Error('preauth sign failed: secret-token')
          },
        },
      }),
    ).rejects.toMatchObject({ code: 'extension-failed', reason: 'challenge-extra-failed' })
    await expect(
      runSignInitialPop({
        crypto,
        transport: backend.transport,
        publicKeyPem: key.publicKeyPem,
        privateKey: key.privateKey,
        force: false,
        extensions: {
          initialExtra: () => 'not-an-object' as unknown as Record<string, unknown>,
        },
      }),
    ).rejects.toMatchObject({ code: 'extension-failed', reason: 'invalid-initial-extra' })

    backend.behavior.failChallengeTimes = 1
    backend.behavior.challengeError = new Error('upstream token=SECRET')
    let caught: unknown
    try {
      await runSignInitialPop({
        crypto,
        transport: backend.transport,
        publicKeyPem: key.publicKeyPem,
        privateKey: key.privateKey,
        force: false,
      })
    } catch (error) {
      caught = error
    }
    expect(isDeviceIdentityError(caught)).toBe(true)
    expect((caught as DeviceIdentityError).code).toBe('transport-failed')
    expect((caught as DeviceIdentityError).message).not.toContain('SECRET')
    expect(JSON.stringify((caught as DeviceIdentityError).toJSON())).not.toContain('SECRET')
  })

  it('normalizeError 钩子可把原始传输错误映射为 SDK 分类；畸形 challenge 回值 → malformed-response', async () => {
    const backend = createFakeDeviceBackend()
    backend.switchDeviceIdExternally(makeDeviceId())
    const crypto = realCrypto()
    const key = await crypto.generateKeyPair()
    backend.behavior.failChallengeTimes = 1
    backend.behavior.challengeError = { code: 42900 }
    await expect(
      runSignInitialPop({
        crypto,
        transport: backend.transport,
        publicKeyPem: key.publicKeyPem,
        privateKey: key.privateKey,
        force: false,
        normalizeError: (error, operation) =>
          typeof error === 'object' &&
          error !== null &&
          (error as { code?: unknown }).code === 42900
            ? new DeviceIdentityError('rate-limited', undefined, {
                operation,
                serverCode: 42900,
                retryable: true,
              })
            : undefined,
      }),
    ).rejects.toMatchObject({ code: 'rate-limited', serverCode: 42900, retryable: true })

    const malformed: DeviceHandshakeTransport = {
      challenge: async () => null,
      initial: async () => true,
      aesKey: async () => ({ aesKey: 'x' }),
      reset: async () => undefined,
    }
    await expect(
      runSignInitialPop({
        crypto,
        transport: malformed,
        publicKeyPem: key.publicKeyPem,
        privateKey: key.privateKey,
        force: false,
      }),
    ).rejects.toMatchObject({ code: 'malformed-response' })
  })
})
