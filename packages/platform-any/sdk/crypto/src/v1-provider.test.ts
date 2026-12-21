import type { RsaProvider } from './rsa-provider'
import type { V1AesGcmPort } from './v1'
import { Buffer } from 'node:buffer'
import {
  constants,
  createCipheriv,
  createDecipheriv,
  randomBytes as nodeRandomBytes,
  privateDecrypt,
  publicEncrypt,
} from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  base64ToBytes,
  bytesToBase64,
  bytesToUtf8,
  CryptoError,
  decodeV1RequestEnvelope,
  decryptResponseFieldWithProvider,
  encodeV1ResponseEnvelope,
  encryptRequestFieldWithProvider,
  generateRsaOaepKeyPairPem,
} from './index'
import { createRsaProvider } from './rsa-provider'
import { createPureJsRsaProvider } from './rsa-purejs'

/**
 * Provider 版 v1 字段封包 / 解包（RsaProvider 句柄入口）：
 * - WebCrypto provider 句柄 + 既有 v1 信封互通；
 * - pure-JS provider 句柄（node-rsa）+ 纯 JS AES 端口注入（无 WebCrypto 宿主形态）；
 * - 失败分类 parse / rsa / aes、错误不泄漏明文 / 密文。
 */

const PLAINTEXT = 'aes-key-plaintext-0123456789abcdef'
let server: { publicKey: string; privateKey: string }

beforeAll(async () => {
  server = await generateRsaOaepKeyPairPem()
})

/** Node crypto 参考实现：server `encryptResponseValueWithClientRsaPubKey` 同形。 */
function sealServerResponse(publicKeyPem: string, plaintext: string): string {
  const aesKey = nodeRandomBytes(32)
  const iv = nodeRandomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', aesKey, iv)
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  const blob = Buffer.concat([aesKey, iv, tag])
  const wrapped = publicEncrypt(
    { key: publicKeyPem, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    blob,
  )
  return encodeV1ResponseEnvelope({
    cipher: ct.toString('base64'),
    key: wrapped.toString('base64'),
  })
}

/** Node crypto 参考解包：server `decryptRequestValueWithServerRsaPrivKey` 同形。 */
function openServerRequest(encoded: string): string {
  const envelope = decodeV1RequestEnvelope(encoded)
  const key = privateDecrypt(
    { key: server.privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    Buffer.from(envelope.key, 'base64'),
  )
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.iv, 'base64'))
  decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'))
  return Buffer.concat([
    decipher.update(Buffer.from(envelope.ct, 'base64')),
    decipher.final(),
  ]).toString('utf8')
}

/** 纯 JS AES-256-GCM 端口（node crypto 参考；模拟 miniapp/mobile pure-js 宿主）。 */
function createNodeAesPort(): V1AesGcmPort & { calls: { encrypt: number; decrypt: number } } {
  const calls = { encrypt: 0, decrypt: 0 }
  return {
    calls,
    encrypt({ key, iv, plaintext }) {
      calls.encrypt += 1
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      const ct = Buffer.concat([cipher.update(plaintext), cipher.final()])
      return { ct: new Uint8Array(ct), tag: new Uint8Array(cipher.getAuthTag()) }
    },
    decrypt({ key, iv, ct, tag }) {
      calls.decrypt += 1
      try {
        const decipher = createDecipheriv('aes-256-gcm', key, iv)
        decipher.setAuthTag(tag)
        return new Uint8Array(Buffer.concat([decipher.update(ct), decipher.final()]))
      } catch {
        return null
      }
    },
  }
}

async function captureCryptoError(promise: Promise<unknown>): Promise<CryptoError> {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason,
  )
  expect(error).toBeInstanceOf(CryptoError)
  return error as CryptoError
}

describe('decryptResponseFieldWithProvider — RsaProvider handle entry', () => {
  it('webcrypto provider handle opens server v1 response envelopes (unicode / empty)', async () => {
    const provider = createRsaProvider({ prefer: 'webcrypto' })
    const pair = await provider.generateKeyPair({ extractablePrivate: false })
    const publicKeyPem = await provider.exportPublicKeyPem(pair.publicKey)

    for (const plain of [PLAINTEXT, '密文-unicode-✓', '']) {
      const encoded = sealServerResponse(publicKeyPem, plain)
      await expect(
        decryptResponseFieldWithProvider(encoded, pair.privateKey, { rsaProvider: provider }),
      ).resolves.toBe(plain)
    }
  })

  it('pure-JS RsaProvider handle + injected AES port (no WebCrypto host)', async () => {
    const provider = createRsaProvider({
      prefer: 'pure-js',
      fallback: () => createPureJsRsaProvider(),
    })
    expect(provider.kind).toBe('pure-js')
    const pair = await provider.generateKeyPair({ extractablePrivate: false })
    const publicKeyPem = await provider.exportPublicKeyPem(pair.publicKey)
    const aes = createNodeAesPort()

    const encoded = sealServerResponse(publicKeyPem, PLAINTEXT)
    await expect(
      decryptResponseFieldWithProvider(encoded, pair.privateKey, {
        rsaProvider: provider,
        aesGcm: aes,
      }),
    ).resolves.toBe(PLAINTEXT)
    expect(aes.calls.decrypt).toBe(1)
  })

  it('wrong provider handle -> rsa stage; tampered cipher -> aes stage; malformed -> parse stage', async () => {
    const provider = createRsaProvider({ prefer: 'webcrypto' })
    const pair = await provider.generateKeyPair({ extractablePrivate: false })
    const publicKeyPem = await provider.exportPublicKeyPem(pair.publicKey)
    const other = await provider.importPrivateKey(server.privateKey)

    const encoded = sealServerResponse(publicKeyPem, PLAINTEXT)

    const wrongKey = await captureCryptoError(
      decryptResponseFieldWithProvider(encoded, other, { rsaProvider: provider }),
    )
    expect(wrongKey.code).toBe('decrypt-failed')
    expect(wrongKey.stage).toBe('rsa')

    const parsed = JSON.parse(bytesToUtf8(base64ToBytes(encoded))) as {
      cipher: string
      key: string
    }
    const ctBytes = base64ToBytes(parsed.cipher)
    ctBytes[0] = (ctBytes[0] ?? 0) ^ 0xff
    const tampered = encodeV1ResponseEnvelope({
      cipher: bytesToBase64(ctBytes),
      key: parsed.key,
    })
    const badAes = await captureCryptoError(
      decryptResponseFieldWithProvider(tampered, pair.privateKey, {
        rsaProvider: provider,
        aesGcm: createNodeAesPort(),
      }),
    )
    expect(badAes.code).toBe('decrypt-failed')
    expect(badAes.stage).toBe('aes')

    const malformed = await captureCryptoError(
      decryptResponseFieldWithProvider('not-base64!', pair.privateKey, { rsaProvider: provider }),
    )
    expect(malformed.code).toBe('invalid-input')
    expect(malformed.stage).toBe('parse')
  })

  it('rejects empty / null private key, invalid options, and missing provider methods', async () => {
    const provider = createRsaProvider({ prefer: 'webcrypto' })
    const encoded = sealServerResponse(server.publicKey, PLAINTEXT)
    const empty = await captureCryptoError(
      decryptResponseFieldWithProvider(encoded, '', { rsaProvider: provider }),
    )
    expect(empty.code).toBe('key-unavailable')
    expect(empty.stage).toBe('rsa')

    const badOptions = await captureCryptoError(
      decryptResponseFieldWithProvider(encoded, 'pem', {} as never),
    )
    expect(badOptions.code).toBe('invalid-input')
    expect(badOptions.stage).toBe('rsa')

    const badAes = await captureCryptoError(
      decryptResponseFieldWithProvider(encoded, 'pem', {
        rsaProvider: provider,
        aesGcm: {} as never,
      }),
    )
    expect(badAes.code).toBe('invalid-input')
    expect(badAes.stage).toBe('aes')
  })

  it('error messages never embed plaintext / ciphertext / key material', async () => {
    const provider = createRsaProvider({ prefer: 'webcrypto' })
    const pair = await provider.generateKeyPair({ extractablePrivate: false })
    const publicKeyPem = await provider.exportPublicKeyPem(pair.publicKey)
    const encoded = sealServerResponse(publicKeyPem, PLAINTEXT)
    const wrong = await provider.importPrivateKey(server.privateKey)
    const error = await captureCryptoError(
      decryptResponseFieldWithProvider(encoded, wrong, { rsaProvider: provider }),
    )
    expect(error.message).not.toContain(PLAINTEXT)
    expect(error.message).not.toContain(encoded.slice(0, 40))
    expect(error.message).not.toContain('BEGIN')
  })
})

describe('encryptRequestFieldWithProvider — request -> server interop', () => {
  it('webcrypto provider encrypts with fresh AES key/IV; server reference decrypts', async () => {
    const provider = createRsaProvider({ prefer: 'webcrypto' })
    const first = await encryptRequestFieldWithProvider('secret-1', server.publicKey, {
      rsaProvider: provider,
    })
    const second = await encryptRequestFieldWithProvider('secret-1', server.publicKey, {
      rsaProvider: provider,
    })
    expect(first).not.toBe(second)
    expect(openServerRequest(first)).toBe('secret-1')
    expect(openServerRequest(second)).toBe('secret-1')
    const env = decodeV1RequestEnvelope(first)
    expect(env.enc).toBe('AES_256_GCM')
    expect(env.iv).not.toBe('')
  })

  it('pure-JS provider + injected AES port + injected random round-trips with Node reference', async () => {
    const provider = createRsaProvider({
      prefer: 'pure-js',
      fallback: () => createPureJsRsaProvider(),
    })
    const pair = await provider.generateKeyPair({ extractablePrivate: false })
    const publicKeyPem = await provider.exportPublicKeyPem(pair.publicKey)
    const aes = createNodeAesPort()
    let randomCalls = 0
    const encoded = await encryptRequestFieldWithProvider('secret-2', publicKeyPem, {
      rsaProvider: provider,
      aesGcm: aes,
      random: (length) => {
        randomCalls += 1
        return new Uint8Array(length).fill(length === 32 ? 7 : 9)
      },
    })
    expect(randomCalls).toBe(2)
    expect(aes.calls.encrypt).toBe(1)

    const envelope = decodeV1RequestEnvelope(encoded)
    const privPem = await provider.exportPrivateKeyPem(pair.privateKey)
    const key = privateDecrypt(
      { key: privPem, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
      Buffer.from(envelope.key, 'base64'),
    )
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.iv, 'base64'))
    decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'))
    expect(
      Buffer.concat([
        decipher.update(Buffer.from(envelope.ct, 'base64')),
        decipher.final(),
      ]).toString('utf8'),
    ).toBe('secret-2')

    // 解包路径：同一纯 JS provider 句柄 + AES 端口回读服务端参考信封。
    const serverEnvelope = sealServerResponse(publicKeyPem, 'server-ack')
    await expect(
      decryptResponseFieldWithProvider(serverEnvelope, pair.privateKey, {
        rsaProvider: provider,
        aesGcm: aes,
      }),
    ).resolves.toBe('server-ack')
  })

  it('rejects wrong plaintext type, empty server key, bad provider, bad random length', async () => {
    const provider = createRsaProvider({ prefer: 'webcrypto' })
    const wrongPlain = await captureCryptoError(
      encryptRequestFieldWithProvider(null as never, server.publicKey, { rsaProvider: provider }),
    )
    expect(wrongPlain.code).toBe('invalid-input')
    expect(wrongPlain.stage).toBe('aes')

    const emptyKey = await captureCryptoError(
      encryptRequestFieldWithProvider('x', '', { rsaProvider: provider }),
    )
    expect(emptyKey.code).toBe('invalid-input')
    expect(emptyKey.stage).toBe('rsa')

    const badProvider = await captureCryptoError(
      encryptRequestFieldWithProvider('x', server.publicKey, { rsaProvider: {} as RsaProvider }),
    )
    expect(badProvider.code).toBe('invalid-input')
    expect(badProvider.stage).toBe('rsa')

    const badRandom = await captureCryptoError(
      encryptRequestFieldWithProvider('x', server.publicKey, {
        rsaProvider: provider,
        random: () => new Uint8Array(1),
      }),
    )
    expect(badRandom.code).toBe('unsupported')
  })
})
