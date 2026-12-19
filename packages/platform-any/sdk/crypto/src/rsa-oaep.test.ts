import type { RsaOaepKeyPairPem } from './index'
import { Buffer } from 'node:buffer'
import {
  constants,
  generateKeyPairSync,
  privateDecrypt,
  publicEncrypt,
  webcrypto,
} from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  CryptoError,
  exportKeyToPem,
  generateRsaOaepKeyPair,
  generateRsaOaepKeyPairPem,
  importRsaKeyPairPem,
  importRsaPrivateKey,
  importRsaPublicKey,
  RSA_OAEP_MAX_PLAINTEXT_LENGTH,
  rsaOaepDecrypt,
  rsaOaepEncrypt,
  utf8ToBytes,
} from './index'

async function captureError(promise: Promise<unknown>): Promise<CryptoError> {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason,
  )
  expect(error).toBeInstanceOf(CryptoError)
  return error as CryptoError
}

let sdkKeyPair: RsaOaepKeyPairPem
let otherKeyPair: RsaOaepKeyPairPem

beforeAll(async () => {
  sdkKeyPair = await generateRsaOaepKeyPairPem()
  otherKeyPair = await generateRsaOaepKeyPairPem()
})

describe('rsa-oaep-sha256 key generation / PEM', () => {
  it('generates 2048-bit keys; non-extractable by default; PEM helper exports existing record shape', async () => {
    const pair = await generateRsaOaepKeyPair()
    expect(pair.publicKey.type).toBe('public')
    expect(pair.privateKey.type).toBe('private')
    const algorithm = pair.publicKey.algorithm as unknown as {
      modulusLength: number
      hash: { name: string }
    }
    expect(algorithm.modulusLength).toBe(2048)
    expect(algorithm.hash.name).toBe('SHA-256')
    expect(pair.privateKey.extractable).toBe(false)
    expect((await captureError(exportKeyToPem(pair.privateKey, 'private'))).code).toBe(
      'key-unavailable',
    )

    expect(sdkKeyPair.publicKey).toMatch(/^-----BEGIN PUBLIC KEY-----\n/)
    expect(sdkKeyPair.publicKey).toMatch(/\n-----END PUBLIC KEY-----$/)
    expect(sdkKeyPair.privateKey).toMatch(/^-----BEGIN PRIVATE KEY-----\n/)
    expect(sdkKeyPair.privateKey).toMatch(/\n-----END PRIVATE KEY-----$/)

    for (const pem of [sdkKeyPair.publicKey, sdkKeyPair.privateKey]) {
      const lines = pem.split('\n').slice(1, -1)
      expect(lines.length).toBeGreaterThan(1)
      for (const line of lines) expect(line.length).toBeLessThanOrEqual(64)
    }

    const [publicKey, privateKey] = await Promise.all([
      importRsaPublicKey(sdkKeyPair.publicKey),
      importRsaPrivateKey(sdkKeyPair.privateKey),
    ])
    expect(publicKey.extractable).toBe(false)
    expect(privateKey.extractable).toBe(false)
    expect(publicKey.usages).toEqual(['encrypt'])
    expect(privateKey.usages).toEqual(['decrypt'])
  })

  it('rejects weak / malformed modulus options and malformed PEM', async () => {
    expect((await captureError(generateRsaOaepKeyPair({ modulusLength: 1024 }))).code).toBe(
      'invalid-input',
    )
    expect((await captureError(importRsaPublicKey('not a pem'))).code).toBe('invalid-input')
    expect(
      (
        await captureError(
          importRsaPrivateKey('-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----'),
        )
      ).code,
    ).toBe('invalid-input')
    expect((await captureError(importRsaPrivateKey(''))).code).toBe('key-unavailable')
  })
})

describe('rsa-oaep-sha256 encrypt / decrypt', () => {
  it('roundtrips 32B AES key, 190B max, UTF-8 and empty plaintext', async () => {
    const cases = [
      new Uint8Array(32).fill(7),
      new Uint8Array(RSA_OAEP_MAX_PLAINTEXT_LENGTH).fill(1),
      utf8ToBytes('walnut-rsa-对拍-🌰'),
      new Uint8Array(0),
    ]
    expect(RSA_OAEP_MAX_PLAINTEXT_LENGTH).toBe(190)
    for (const plaintext of cases) {
      const ciphertext = await rsaOaepEncrypt(sdkKeyPair.publicKey, plaintext)
      expect(ciphertext.length).toBe(256)
      const decrypted = await rsaOaepDecrypt(sdkKeyPair.privateKey, ciphertext)
      expect(Array.from(decrypted)).toEqual(Array.from(plaintext))
    }
  })

  it('rejects plaintext > 190 bytes with payload-too-large (no WebCrypto call leak)', async () => {
    const tooLong = new Uint8Array(RSA_OAEP_MAX_PLAINTEXT_LENGTH + 1)
    const error = await captureError(rsaOaepEncrypt(sdkKeyPair.publicKey, tooLong))
    expect(error.code).toBe('payload-too-large')
    expect(error.stage).toBe('rsa')

    const stringTooLong = await captureError(rsaOaepEncrypt(sdkKeyPair.publicKey, 'x'.repeat(191)))
    expect(stringTooLong.code).toBe('payload-too-large')
  })

  it('rejects tampered ciphertext, wrong private key, and short ciphertext', async () => {
    const ciphertext = await rsaOaepEncrypt(sdkKeyPair.publicKey, new Uint8Array(32).fill(3))
    const tampered = new Uint8Array(ciphertext)
    tampered[0] = (tampered[0] ?? 0) ^ 0xff
    expect((await captureError(rsaOaepDecrypt(sdkKeyPair.privateKey, tampered))).code).toBe(
      'decrypt-failed',
    )
    expect((await captureError(rsaOaepDecrypt(otherKeyPair.privateKey, ciphertext))).code).toBe(
      'decrypt-failed',
    )
    expect(
      (await captureError(rsaOaepDecrypt(sdkKeyPair.privateKey, new Uint8Array(10)))).code,
    ).toBe('decrypt-failed')
    expect((await captureError(rsaOaepDecrypt('', ciphertext))).code).toBe('key-unavailable')
  })

  it('accepts CryptoKey inputs and rejects wrong key types/usages', async () => {
    const { publicKey, privateKey } = await importRsaKeyPairPem(sdkKeyPair)
    const ciphertext = await rsaOaepEncrypt(publicKey, 'typed-key-input')
    expect(await rsaOaepDecrypt(privateKey, ciphertext)).toEqual(utf8ToBytes('typed-key-input'))
    expect((await captureError(rsaOaepEncrypt(privateKey, 'x'))).code).toBe('invalid-input')
    expect((await captureError(rsaOaepDecrypt(publicKey, ciphertext))).code).toBe('invalid-input')
  })

  it('does not mutate caller buffers and produces fresh OAEP ciphertext per call', async () => {
    const plaintext = new Uint8Array(32).fill(9)
    const first = await rsaOaepEncrypt(sdkKeyPair.publicKey, plaintext)
    const second = await rsaOaepEncrypt(sdkKeyPair.publicKey, plaintext)
    expect(Array.from(plaintext)).toEqual(Array.from({ length: 32 }).fill(9))
    expect(Buffer.from(first).equals(Buffer.from(second))).toBe(false)
  })
})

describe('rsa-oaep-sha256 Node cross-check (wire compatibility)', () => {
  it('sdk encrypts -> Node privateDecrypt; Node publicEncrypt -> SDK decrypts', async () => {
    const nodePair = generateKeyPairSync('rsa', { modulusLength: 2048, publicExponent: 65537 })
    const nodePublicPem = nodePair.publicKey.export({ type: 'spki', format: 'pem' }).toString()
    const nodePrivatePem = nodePair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()

    const payload = 'cross-runtime-rsa-oaep-sha256'
    const fromSdk = await rsaOaepEncrypt(nodePublicPem, payload)
    const nodePlain = privateDecrypt(
      {
        key: nodePrivatePem,
        padding: constants.RSA_PKCS1_OAEP_PADDING,
        oaepHash: 'sha256',
      },
      Buffer.from(fromSdk),
    )
    expect(nodePlain.toString('utf8')).toBe(payload)

    const fromNode = publicEncrypt(
      {
        key: nodePublicPem,
        padding: constants.RSA_PKCS1_OAEP_PADDING,
        oaepHash: 'sha256',
      },
      Buffer.from('node-to-sdk', 'utf8'),
    )
    expect(
      Buffer.from(await rsaOaepDecrypt(nodePrivatePem, new Uint8Array(fromNode))).toString('utf8'),
    ).toBe('node-to-sdk')

    // SDK 生成的 PEM 可被 Node 直接使用（现有 admin/key 记录兼容）
    const wrappedByNode = publicEncrypt(
      {
        key: sdkKeyPair.publicKey,
        padding: constants.RSA_PKCS1_OAEP_PADDING,
        oaepHash: 'sha256',
      },
      Buffer.from(new Uint8Array(32).fill(5)),
    )
    const decryptedBySdk = await rsaOaepDecrypt(
      sdkKeyPair.privateKey,
      new Uint8Array(wrappedByNode),
    )
    expect(Array.from(decryptedBySdk)).toEqual(Array.from({ length: 32 }).fill(5))

    // 注入 Node webcrypto 也走通
    const viaInjected = await rsaOaepEncrypt(nodePublicPem, 'injected-provider', {
      crypto: webcrypto,
    })
    expect(
      privateDecrypt(
        { key: nodePrivatePem, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
        Buffer.from(viaInjected),
      ).toString('utf8'),
    ).toBe('injected-provider')
  })
})
