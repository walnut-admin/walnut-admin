import type { SignInitialRequestInput } from '../sign-initial-pop'
import { webcrypto } from 'node:crypto'
import {
  bytesToBase64,
  exportKeyToPem,
  generateRsaOaepKeyPair,
  rsaOaepEncrypt,
} from '@walnut/crypto-sdk'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { registerSignPublicKeyWithProof, SignInitialProofError } from '../sign-initial-pop'

/**
 * R2 PoP 客户端编排纯测试（真实 WebCrypto RSA-OAEP 密钥，不 mock 密码学）：
 * - 首次登记：challenge(新公钥加密 nonce) → 私钥解出 → initial 回传 nonce + challengeId；
 * - force 覆盖：同样用新公钥 PoP（用户拍板 A：不要求旧公钥证明）；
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
})
