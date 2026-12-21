import type { SignInitialRequestInput } from '../device-pop-adapter'
import { webcrypto } from 'node:crypto'
import {
  bytesToBase64,
  exportKeyToPem,
  generateRsaOaepKeyPair,
  rsaOaepEncrypt,
} from '@walnut/crypto-sdk'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { registerSignPublicKeyWithProof, SignInitialProofError } from '../device-pop-adapter'

/**
 * R2 PoP 客户端编排纯测试（真实 WebCrypto RSA-OAEP 密钥，不 mock 密码学）：
 * - 首次登记：challenge(新公钥加密 nonce) → 私钥解出 → initial 回传 nonce + challengeId；
 * - force 换钥（R2-B）：challenge 另带旧公钥加密的 `previousChallenge` → 必须用旧私钥解出
 *   `previousNonce` 一并提交；没有旧私钥 / 旧私钥不匹配 → 受控错误且不发 initial；
 * - 坏密文 → `challenge-decrypt-failed`（不发 initial）。
 */

async function makeClientKey() {
  const pair = await generateRsaOaepKeyPair({ extractable: false })
  const publicKeyPem = await exportKeyToPem(pair.publicKey, 'public')
  return { privateKey: pair.privateKey, publicKeyPem }
}

async function seal(pub: string, plaintext: string): Promise<string> {
  return bytesToBase64(await rsaOaepEncrypt(pub, plaintext))
}

beforeAll(() => {
  vi.stubGlobal('crypto', webcrypto)
})

describe('registerSignPublicKeyWithProof（R2 PoP 客户端）', () => {
  it('首次登记：解 challenge 得 nonce → initial 带 challengeId+nonce', async () => {
    const client = await makeClientKey()
    const nonce = 'nonce-new-key'
    const initialCalls: SignInitialRequestInput[] = []

    await registerSignPublicKeyWithProof({
      rsaPubKey: client.publicKeyPem,
      privateKey: client.privateKey,
      force: false,
      requestChallenge: async () => ({
        challengeId: 'cid-1',
        challenge: await seal(client.publicKeyPem, nonce),
        expiresAt: Date.now() + 120_000,
      }),
      requestInitial: async (input) => {
        initialCalls.push(input)
        return true
      },
    })

    expect(initialCalls).toEqual([
      {
        rsaPubKey: client.publicKeyPem,
        force: false,
        challengeId: 'cid-1',
        nonce,
      },
    ])
  })

  it('force 覆盖：同样用提交的新私钥解 challenge → initial 带 force=true + nonce', async () => {
    const client = await makeClientKey()
    const initialCalls: SignInitialRequestInput[] = []

    await registerSignPublicKeyWithProof({
      rsaPubKey: client.publicKeyPem,
      privateKey: client.privateKey,
      force: true,
      requestChallenge: async () => ({
        challengeId: 'cid-force',
        challenge: await seal(client.publicKeyPem, 'nonce-force'),
        expiresAt: Date.now() + 120_000,
      }),
      requestInitial: async (input) => {
        initialCalls.push(input)
        return true
      },
    })

    expect(initialCalls).toEqual([
      {
        rsaPubKey: client.publicKeyPem,
        force: true,
        challengeId: 'cid-force',
        nonce: 'nonce-force',
      },
    ])
  })

  it('challenge 密文损坏 → challenge-decrypt-failed（不发 initial）', async () => {
    const client = await makeClientKey()
    let initialCalled = false

    const error = await registerSignPublicKeyWithProof({
      rsaPubKey: client.publicKeyPem,
      privateKey: client.privateKey,
      force: false,
      requestChallenge: async () => ({
        challengeId: 'cid-bad',
        challenge: bytesToBase64(new Uint8Array(256).fill(1)),
        expiresAt: Date.now() + 120_000,
      }),
      requestInitial: async () => {
        initialCalled = true
      },
    }).then(
      () => null,
      (caught: unknown) => caught,
    )

    expect(error).toBeInstanceOf(SignInitialProofError)
    expect((error as SignInitialProofError).code).toBe('challenge-decrypt-failed')
    expect(initialCalled).toBe(false)
  })

  it('r2-B force 换钥：旧公钥 previousChallenge 用旧私钥解出 → initial 同时带 previousNonce', async () => {
    const oldKey = await makeClientKey()
    const newKey = await makeClientKey()
    const initialCalls: SignInitialRequestInput[] = []

    await registerSignPublicKeyWithProof({
      rsaPubKey: newKey.publicKeyPem,
      privateKey: newKey.privateKey,
      previousPrivateKey: oldKey.privateKey,
      force: true,
      requestChallenge: async () => ({
        challengeId: 'cid-rotate',
        challenge: await seal(newKey.publicKeyPem, 'nonce-new'),
        previousChallenge: await seal(oldKey.publicKeyPem, 'nonce-old'),
        expiresAt: Date.now() + 120_000,
      }),
      requestInitial: async (input) => {
        initialCalls.push(input)
        return true
      },
    })

    expect(initialCalls).toEqual([
      {
        rsaPubKey: newKey.publicKeyPem,
        force: true,
        challengeId: 'cid-rotate',
        nonce: 'nonce-new',
        previousNonce: 'nonce-old',
      },
    ])
  })

  it('r2-B force 换钥缺旧私钥 → old-key-proof-unavailable（不发 initial，不降级成只证新钥）', async () => {
    const oldKey = await makeClientKey()
    const newKey = await makeClientKey()
    let initialCalled = false

    const error = await registerSignPublicKeyWithProof({
      rsaPubKey: newKey.publicKeyPem,
      privateKey: newKey.privateKey,
      force: true,
      requestChallenge: async () => ({
        challengeId: 'cid-no-old-key',
        challenge: await seal(newKey.publicKeyPem, 'nonce-new'),
        previousChallenge: await seal(oldKey.publicKeyPem, 'nonce-old'),
        expiresAt: Date.now() + 120_000,
      }),
      requestInitial: async () => {
        initialCalled = true
      },
    }).then(
      () => null,
      (caught: unknown) => caught,
    )

    expect(error).toBeInstanceOf(SignInitialProofError)
    expect((error as SignInitialProofError).code).toBe('old-key-proof-unavailable')
    expect(initialCalled).toBe(false)
  })

  it('r2-B 旧私钥不匹配（解不开 previousChallenge）→ previous-challenge-decrypt-failed，不发 initial', async () => {
    const oldKey = await makeClientKey()
    const wrongOldKey = await makeClientKey()
    const newKey = await makeClientKey()
    let initialCalled = false

    const error = await registerSignPublicKeyWithProof({
      rsaPubKey: newKey.publicKeyPem,
      privateKey: newKey.privateKey,
      previousPrivateKey: wrongOldKey.privateKey,
      force: true,
      requestChallenge: async () => ({
        challengeId: 'cid-wrong-old',
        challenge: await seal(newKey.publicKeyPem, 'nonce-new'),
        previousChallenge: await seal(oldKey.publicKeyPem, 'nonce-old'),
        expiresAt: Date.now() + 120_000,
      }),
      requestInitial: async () => {
        initialCalled = true
      },
    }).then(
      () => null,
      (caught: unknown) => caught,
    )

    expect(error).toBeInstanceOf(SignInitialProofError)
    expect((error as SignInitialProofError).code).toBe('previous-challenge-decrypt-failed')
    expect(initialCalled).toBe(false)
  })

  it('首次登记 / 同钥 force：无 previousChallenge → initial 不带 previousNonce 字段', async () => {
    const client = await makeClientKey()
    const initialCalls: SignInitialRequestInput[] = []

    await registerSignPublicKeyWithProof({
      rsaPubKey: client.publicKeyPem,
      privateKey: client.privateKey,
      previousPrivateKey: client.privateKey,
      force: true,
      requestChallenge: async () => ({
        challengeId: 'cid-same',
        challenge: await seal(client.publicKeyPem, 'nonce-same'),
        expiresAt: Date.now() + 120_000,
      }),
      requestInitial: async (input) => {
        initialCalls.push(input)
        return true
      },
    })

    expect(initialCalls).toHaveLength(1)
    expect(initialCalls[0]).not.toHaveProperty('previousNonce')
    expect(initialCalls[0]?.nonce).toBe('nonce-same')
  })
})
