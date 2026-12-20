import type { SignInitialPreAuthKeyInput, SignInitialRequestInput } from '../device-pop-adapter'
import { webcrypto } from 'node:crypto'
import {
  bytesToBase64,
  exportKeyToPem,
  generateRsaOaepKeyPair,
  rsaOaepEncrypt,
} from '@walnut/crypto-sdk'
import { createP256Provider, verifyP256Sha256 } from '@walnut/crypto-sdk/p256'
import { buildPreAuthKeyPopRaw } from '@walnut/sign-sdk/protocol'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { generatePreAuthKeyRecord } from '@/utils/http/business/preauth-crypto'
import { registerSignPublicKeyWithProof, SignInitialProofError } from '../device-pop-adapter'

/**
 * pre-auth B2：设备 RSA `/security/sign/challenge` + `/initial` 合并可选 `preAuthKey`：
 * - challenge 响应 `issuedAt` 用于 PoP（`walnut-preauth-key-pop-v1`）；
 * - PoP 用 pre-auth 私钥签、真实公钥验签；nonce = RSA challenge 解密值；deviceId 进 PoP；
 * - 缺 `issuedAt` / PoP 签名失败 → 受控错误且不发 initial（先不写任何状态）；
 * - 旧路径（无 preAuthKey）保持 2 参 requestChallenge、initial 不带 preAuthKey。
 */

const DEVICE = 'd1_0123456789abcdef0123456789abcdef'
const NOW = 1_800_000_000_000
const provider = createP256Provider()

async function makeRsaClient() {
  const pair = await generateRsaOaepKeyPair({ extractable: false })
  return {
    privateKey: pair.privateKey,
    publicKeyPem: await exportKeyToPem(pair.publicKey, 'public'),
  }
}

async function seal(pub: string, plaintext: string): Promise<string> {
  return bytesToBase64(await rsaOaepEncrypt(pub, plaintext))
}

async function makePreAuth(overrides: Partial<SignInitialPreAuthKeyInput> = {}) {
  const record = await generatePreAuthKeyRecord(DEVICE, { provider, now: NOW })
  return {
    record,
    input: {
      kid: record.kid,
      spki: record.spki,
      fp: record.fp,
      material: record.material,
      deviceId: DEVICE,
      ...overrides,
    } satisfies SignInitialPreAuthKeyInput,
  }
}

beforeAll(() => {
  vi.stubGlobal('crypto', webcrypto)
})

describe('registerSignPublicKeyWithProof：preAuthKey 并入 RSA PoP 登记', () => {
  it('challenge 带 preAuthKey 绑定 → 解 RSA nonce → 签 P-256 PoP → initial 带 preAuthKey；真实验签通过', async () => {
    const client = await makeRsaClient()
    const { record, input: preAuthKey } = await makePreAuth()
    const nonce = 'rsa-nonce-for-preauth'
    const challengeCalls: Array<{ pub: string; force: boolean; preAuth?: unknown }> = []
    const initialCalls: SignInitialRequestInput[] = []

    await registerSignPublicKeyWithProof({
      rsaPubKey: client.publicKeyPem,
      privateKey: client.privateKey,
      force: true,
      preAuthKey,
      requestChallenge: async (pub, force, preAuth) => {
        challengeCalls.push({ pub, force, preAuth })
        return {
          challengeId: 'cid-preauth',
          challenge: await seal(client.publicKeyPem, nonce),
          issuedAt: NOW,
          expiresAt: NOW + 120_000,
        }
      },
      requestInitial: async (input) => {
        initialCalls.push(input)
        return true
      },
    })

    expect(challengeCalls).toEqual([
      {
        pub: client.publicKeyPem,
        force: true,
        preAuth: { kid: record.kid, alg: 'ES256', publicKey: record.spki },
      },
    ])
    expect(initialCalls).toHaveLength(1)
    const initial = initialCalls[0]!
    expect(initial).toMatchObject({
      rsaPubKey: client.publicKeyPem,
      force: true,
      challengeId: 'cid-preauth',
      nonce,
      preAuthKey: { kid: record.kid, alg: 'ES256', publicKey: record.spki },
    })
    expect(initial.preAuthKey?.signature).toMatch(/^[\w-]{86}$/)

    // 独立重建 PoP 原文并真实验签（deviceId / challengeId / nonce / issuedAt / expiresAt 全部绑定）。
    const popRaw = buildPreAuthKeyPopRaw({
      purpose: 'register',
      deviceId: DEVICE,
      kid: record.kid,
      alg: 'ES256',
      spkiSha256Hex: record.fp,
      challengeId: 'cid-preauth',
      nonce,
      issuedAt: NOW,
      expiresAt: NOW + 120_000,
    })
    expect(await verifyP256Sha256(record.spki, popRaw, initial.preAuthKey!.signature!)).toBe(true)
    // 换 deviceId / nonce 的 PoP 原文不通过。
    const otherDeviceRaw = buildPreAuthKeyPopRaw({
      purpose: 'register',
      deviceId: 'd1_other',
      kid: record.kid,
      alg: 'ES256',
      spkiSha256Hex: record.fp,
      challengeId: 'cid-preauth',
      nonce,
      issuedAt: NOW,
      expiresAt: NOW + 120_000,
    })
    expect(
      await verifyP256Sha256(record.spki, otherDeviceRaw, initial.preAuthKey!.signature!),
    ).toBe(false)
  })

  it('r2-b 换 RSA + preAuthKey：previousNonce 与 preAuthKey 同时提交', async () => {
    const nextClient = await makeRsaClient()
    const previousClient = await makeRsaClient()
    const { input: preAuthKey } = await makePreAuth()
    const initialCalls: SignInitialRequestInput[] = []

    await registerSignPublicKeyWithProof({
      rsaPubKey: nextClient.publicKeyPem,
      privateKey: nextClient.privateKey,
      previousPrivateKey: previousClient.privateKey,
      force: true,
      preAuthKey,
      requestChallenge: async () => ({
        challengeId: 'cid-rotate',
        challenge: await seal(nextClient.publicKeyPem, 'nonce-new'),
        previousChallenge: await seal(previousClient.publicKeyPem, 'nonce-old'),
        issuedAt: NOW,
        expiresAt: NOW + 120_000,
      }),
      requestInitial: async (input) => {
        initialCalls.push(input)
        return true
      },
    })

    expect(initialCalls[0]).toMatchObject({
      nonce: 'nonce-new',
      previousNonce: 'nonce-old',
      preAuthKey: { kid: preAuthKey.kid, alg: 'ES256', publicKey: preAuthKey.spki },
    })
  })

  it('challenge 缺 issuedAt → 受控错误 preauth-challenge-issued-at-missing，不发 initial', async () => {
    const client = await makeRsaClient()
    const { input: preAuthKey } = await makePreAuth()
    const initialCalls: SignInitialRequestInput[] = []

    await expect(
      registerSignPublicKeyWithProof({
        rsaPubKey: client.publicKeyPem,
        privateKey: client.privateKey,
        force: true,
        preAuthKey,
        requestChallenge: async () => ({
          challengeId: 'cid-no-issued-at',
          challenge: await seal(client.publicKeyPem, 'nonce-x'),
          expiresAt: NOW + 120_000,
        }),
        requestInitial: async (input) => {
          initialCalls.push(input)
        },
      }),
    ).rejects.toMatchObject({ code: 'preauth-challenge-issued-at-missing' })
    expect(initialCalls).toHaveLength(0)
  })

  it('p-256 PoP 签名失败 → 受控错误 preauth-pop-sign-failed，不发 initial', async () => {
    const client = await makeRsaClient()
    const { input: preAuthKey } = await makePreAuth({
      sign: async () => {
        throw new Error('signer broken')
      },
    })
    const initialCalls: SignInitialRequestInput[] = []

    const error = await registerSignPublicKeyWithProof({
      rsaPubKey: client.publicKeyPem,
      privateKey: client.privateKey,
      force: true,
      preAuthKey,
      requestChallenge: async () => ({
        challengeId: 'cid-sign-fail',
        challenge: await seal(client.publicKeyPem, 'nonce-y'),
        issuedAt: NOW,
        expiresAt: NOW + 120_000,
      }),
      requestInitial: async (input) => {
        initialCalls.push(input)
        return true
      },
    }).catch((reason: unknown) => reason)

    expect(error).toBeInstanceOf(SignInitialProofError)
    expect((error as SignInitialProofError).code).toBe('preauth-pop-sign-failed')
    expect(initialCalls).toHaveLength(0)
  })

  it('旧路径（无 preAuthKey）：requestChallenge 仍只传 2 参，initial 不带 preAuthKey', async () => {
    const client = await makeRsaClient()
    const challengeArgs: unknown[][] = []
    const initialCalls: SignInitialRequestInput[] = []

    await registerSignPublicKeyWithProof({
      rsaPubKey: client.publicKeyPem,
      privateKey: client.privateKey,
      force: false,
      requestChallenge: async (...args: unknown[]) => {
        challengeArgs.push(args)
        return {
          challengeId: 'cid-legacy',
          challenge: await seal(client.publicKeyPem, 'nonce-legacy'),
          expiresAt: NOW + 120_000,
        }
      },
      requestInitial: async (input) => {
        initialCalls.push(input)
        return true
      },
    })

    expect(challengeArgs).toEqual([[client.publicKeyPem, false]])
    expect(initialCalls).toEqual([
      {
        rsaPubKey: client.publicKeyPem,
        force: false,
        challengeId: 'cid-legacy',
        nonce: 'nonce-legacy',
      },
    ])
    expect('preAuthKey' in initialCalls[0]!).toBe(false)
  })
})
