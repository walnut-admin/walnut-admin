import type { CipherEnvelope, RsaOaepKeyPairPem } from './index'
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
  CryptoError,
  decodeV1RequestEnvelope,
  decodeV1ResponseEnvelope,
  decryptResponseField,
  encodeV1RequestEnvelope,
  encodeV1ResponseEnvelope,
  encryptRequestField,
  exportKeyToPem,
  generateRsaOaepKeyPair,
  generateRsaOaepKeyPairPem,
  openV1Envelope,
  sealV1Envelope,
  sealV1EnvelopeForKAT,
  unwrapV1KeyMaterial,
  utf8ToBytes,
  V1_KEY_BLOB_BYTES,
  wrapV1KeyMaterial,
} from './index'

/**
 * v1 wire 对拍测试（测试专用密钥：运行时随机生成，不落盘、不提交）。
 * 参考实现 = 当前服务端 `rsa.service.ts` 的 Node crypto 逻辑（逐字节复刻在测试里）
 * 与既有 admin 的 `btoa(JSON.stringify(envelope))` 编码；SDK 不 import admin / server。
 */

let server: RsaOaepKeyPairPem
let client: RsaOaepKeyPairPem
let otherClient: RsaOaepKeyPairPem

const KAT_KEY = Uint8Array.from({ length: 32 }, (_, index) => index)
const KAT_IV = Uint8Array.from({ length: 12 }, (_, index) => index)
const KAT_PLAINTEXT = 'walnut-crypto-sdk-v1-kat'
const KAT_CT_B64 = 'MGO6dbCR73j/OOf/3sQLCej78QXdED4I'
const KAT_TAG_B64 = 'oZ3D40N9sjrtUmXNfTV4Uw=='

async function captureError(promise: Promise<unknown>): Promise<CryptoError> {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason,
  )
  expect(error, '必须 reject，不得 resolve 成 null').toBeInstanceOf(CryptoError)
  return error as CryptoError
}

/** 复刻当前服务端 `encryptResponseValueWithClientRsaPubKey` 的 wire。 */
function serverSealResponse(
  publicKeyPem: string,
  plaintext: string,
): { envelope: { cipher: string; key: string }; encoded: string } {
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
  const envelope = { cipher: ct.toString('base64'), key: wrapped.toString('base64') }
  return { envelope, encoded: Buffer.from(JSON.stringify(envelope)).toString('base64') }
}

/** 复刻既有 admin `encryptRequestValue` 的 wire（仅用于方向对拍）。 */
function adminSealRequest(
  publicKeyPem: string,
  plaintext: string,
): { envelope: CipherEnvelope; encoded: string } {
  const aesKey = nodeRandomBytes(32)
  const iv = nodeRandomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', aesKey, iv)
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  const wrapped = publicEncrypt(
    { key: publicKeyPem, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    aesKey,
  )
  const envelope: CipherEnvelope = {
    enc: 'AES_256_GCM',
    key: wrapped.toString('base64'),
    iv: iv.toString('base64'),
    ct: ct.toString('base64'),
    tag: tag.toString('base64'),
  }
  return { envelope, encoded: Buffer.from(JSON.stringify(envelope)).toString('base64') }
}

/** 复刻当前服务端 `decryptRequestValueWIthServerRsaPrivKey`。 */
function serverOpenRequest(encoded: string, privateKeyPem: string): string {
  const payload = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8')) as CipherEnvelope
  const aesKey = privateDecrypt(
    { key: privateKeyPem, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    Buffer.from(payload.key, 'base64'),
  )
  const decipher = createDecipheriv('aes-256-gcm', aesKey, Buffer.from(payload.iv, 'base64'))
  decipher.setAuthTag(Buffer.from(payload.tag, 'base64'))
  return Buffer.concat([
    decipher.update(Buffer.from(payload.ct, 'base64')),
    decipher.final(),
  ]).toString('utf8')
}

beforeAll(async () => {
  ;[server, client, otherClient] = await Promise.all([
    generateRsaOaepKeyPairPem(),
    generateRsaOaepKeyPairPem(),
    generateRsaOaepKeyPairPem(),
  ])
})

describe('v1 request envelope — deterministic KAT / byte-for-byte codec', () => {
  it('fixed AES key/IV produces the exact Node ct/tag; JSON envelope is canonical', async () => {
    expect(V1_KEY_BLOB_BYTES).toBe(60)

    const envelope = await sealV1EnvelopeForKAT({
      plaintext: KAT_PLAINTEXT,
      recipientPublicKeyPem: server.publicKey,
      key: KAT_KEY,
      iv: KAT_IV,
    })

    expect(envelope.enc).toBe('AES_256_GCM')
    expect(envelope.iv).toBe('AAECAwQFBgcICQoL')
    expect(envelope.ct).toBe(KAT_CT_B64)
    expect(envelope.tag).toBe(KAT_TAG_B64)

    const encoded = encodeV1RequestEnvelope(envelope)
    // 与旧 admin 的 btoa(JSON.stringify(envelope)) 逐字节一致
    expect(encoded).toBe(Buffer.from(JSON.stringify(envelope)).toString('base64'))
    expect(Buffer.from(encoded, 'base64').toString('utf8')).toBe(JSON.stringify(envelope))
    expect(Object.keys(JSON.parse(Buffer.from(encoded, 'base64').toString('utf8')))).toEqual([
      'enc',
      'key',
      'iv',
      'ct',
      'tag',
    ])
    expect(decodeV1RequestEnvelope(encoded)).toEqual(envelope)

    // RSA 包裹的正是 32B KAT key（Node 解包对拍）
    const unwrappedKey = privateDecrypt(
      { key: server.privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
      Buffer.from(envelope.key, 'base64'),
    )
    expect(unwrappedKey.equals(Buffer.from(KAT_KEY))).toBe(true)

    expect(await openV1Envelope(envelope, server.privateKey)).toBe(KAT_PLAINTEXT)
    expect(serverOpenRequest(encoded, server.privateKey)).toBe(KAT_PLAINTEXT)
  })

  it('old admin-shaped request (Node replica) is decodable + openable by SDK', async () => {
    const { envelope, encoded } = adminSealRequest(server.publicKey, '旧 admin 密文')
    expect(decodeV1RequestEnvelope(encoded)).toEqual(envelope)
    expect(await openV1Envelope(envelope, server.privateKey)).toBe('旧 admin 密文')
  })

  it('accepts JSON field order / whitespace differences (server parses JSON, not byte order)', async () => {
    const { envelope } = adminSealRequest(server.publicKey, 'field-order')
    const reordered = {
      tag: envelope.tag,
      ct: envelope.ct,
      iv: envelope.iv,
      key: envelope.key,
      enc: envelope.enc,
    }
    const encoded = Buffer.from(JSON.stringify(reordered, null, 2)).toString('base64')
    expect(decodeV1RequestEnvelope(encoded)).toEqual(envelope)
    expect(await openV1Envelope(envelope, server.privateKey)).toBe('field-order')
  })
})

describe('encryptRequestField — request -> server interop', () => {
  it('server reference decrypts SDK output; UTF-8 / empty / fresh IV work', async () => {
    for (const plaintext of ['unit-test-lock-pwd-hash', '中文-🌰-明文', '']) {
      const encoded = await encryptRequestField(plaintext, server.publicKey)
      expect(serverOpenRequest(encoded, server.privateKey)).toBe(plaintext)

      const envelope = decodeV1RequestEnvelope(encoded)
      expect(envelope.enc).toBe('AES_256_GCM')
      expect(base64ToBytes(envelope.iv)).toHaveLength(12)
      expect(base64ToBytes(envelope.tag)).toHaveLength(16)
      expect(base64ToBytes(envelope.key)).toHaveLength(256)
    }

    const first = decodeV1RequestEnvelope(await encryptRequestField('same', server.publicKey))
    const second = decodeV1RequestEnvelope(await encryptRequestField('same', server.publicKey))
    expect(first.iv).not.toBe(second.iv)
    expect(first.ct).not.toBe(second.ct)
    expect(first.key).not.toBe(second.key)
  })

  it('rejects an invalid server public key with typed error (no raw exception)', async () => {
    const error = await captureError(
      encryptRequestField('x', '-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----'),
    )
    expect(error.code).toBe('invalid-input')
    expect(error.stage).toBe('rsa')
  })
})

describe('decryptResponseField — server -> client interop (fail-closed)', () => {
  it('opens server reference envelopes (unicode / empty)', async () => {
    for (const plaintext of ['{"aesKey":"unit-test-response"}', '中文-响应-🌰', '']) {
      const { encoded } = serverSealResponse(client.publicKey, plaintext)
      await expect(decryptResponseField(encoded, client.privateKey)).resolves.toBe(plaintext)
    }
  })

  it('accepts a non-extractable CryptoKey private key (IDB-persisted device key path)', async () => {
    const keyPair = await generateRsaOaepKeyPair({ extractable: false })
    expect(keyPair.privateKey.extractable).toBe(false)
    await expect(globalThis.crypto.subtle.exportKey('pkcs8', keyPair.privateKey)).rejects.toThrow()

    const publicPem = await exportKeyToPem(keyPair.publicKey, 'public')
    const { encoded } = serverSealResponse(publicPem, 'nonextractable-device-key')
    await expect(decryptResponseField(encoded, keyPair.privateKey)).resolves.toBe(
      'nonextractable-device-key',
    )

    // A CryptoKey that does not match the envelope still reports stage rsa (no raw DOMException).
    const other = await generateRsaOaepKeyPair({ extractable: false })
    const error = await captureError(decryptResponseField(encoded, other.privateKey))
    expect(error.code).toBe('decrypt-failed')
    expect(error.stage).toBe('rsa')
  })

  it('deterministic response codec matches server JSON/base64 + 60B blob layout', async () => {
    const material = {
      key: KAT_KEY,
      iv: KAT_IV,
      tag: base64ToBytes(KAT_TAG_B64),
    }
    const wrapped = await wrapV1KeyMaterial(material, client.publicKey)

    const nodeBlob = privateDecrypt(
      { key: client.privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
      Buffer.from(wrapped, 'base64'),
    )
    expect(nodeBlob.length).toBe(60)
    expect(
      nodeBlob.equals(
        Buffer.concat([Buffer.from(KAT_KEY), Buffer.from(KAT_IV), Buffer.from(material.tag)]),
      ),
    ).toBe(true)
    expect(await unwrapV1KeyMaterial(wrapped, client.privateKey)).toEqual(material)

    const envelope = { cipher: KAT_CT_B64, key: wrapped }
    const encoded = encodeV1ResponseEnvelope(envelope)
    expect(encoded).toBe(
      Buffer.from(JSON.stringify({ cipher: KAT_CT_B64, key: wrapped })).toString('base64'),
    )
    expect(Object.keys(JSON.parse(Buffer.from(encoded, 'base64').toString('utf8')))).toEqual([
      'cipher',
      'key',
    ])
    expect(decodeV1ResponseEnvelope(encoded)).toEqual(envelope)
    await expect(decryptResponseField(encoded, client.privateKey)).resolves.toBe(KAT_PLAINTEXT)
  })

  it('maps invalid envelope / base64 / JSON to parse stage', async () => {
    const cases = [
      'not-base64!',
      '',
      Buffer.from('{not-json').toString('base64'),
      Buffer.from('[]').toString('base64'),
      Buffer.from('null').toString('base64'),
      Buffer.from(JSON.stringify({ cipher: 'AA==' })).toString('base64'),
      Buffer.from(JSON.stringify({ cipher: 'AA==', key: '' })).toString('base64'),
      Buffer.from(JSON.stringify({ cipher: 'AA==', key: '***' })).toString('base64'),
      Buffer.from(JSON.stringify({ cipher: 1, key: 'AA==' })).toString('base64'),
    ]
    for (const encoded of cases) {
      const error = await captureError(decryptResponseField(encoded, client.privateKey))
      expect(error.code).toBe('invalid-input')
      expect(error.stage).toBe('parse')
    }
  })

  it('wrong client private key -> rsa stage; missing/empty key -> key-unavailable rsa', async () => {
    const { encoded } = serverSealResponse(client.publicKey, 'unit-test-secret')
    const wrongKeyError = await captureError(decryptResponseField(encoded, otherClient.privateKey))
    expect(wrongKeyError.code).toBe('decrypt-failed')
    expect(wrongKeyError.stage).toBe('rsa')

    const emptyKeyError = await captureError(decryptResponseField(encoded, ''))
    expect(emptyKeyError.code).toBe('key-unavailable')
    expect(emptyKeyError.stage).toBe('rsa')
  })

  it('short 60B blob -> aes stage; tampered ciphertext -> aes stage', async () => {
    // 合法 RSA 信封，但 blob 只有 32 字节（旧测试同场景）
    const wrappedShort = publicEncrypt(
      { key: client.publicKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
      Buffer.alloc(32, 7),
    )
    const shortEncoded = Buffer.from(
      JSON.stringify({ cipher: KAT_CT_B64, key: wrappedShort.toString('base64') }),
    ).toString('base64')
    const shortError = await captureError(decryptResponseField(shortEncoded, client.privateKey))
    expect(shortError.stage).toBe('aes')
    expect(shortError.code).toBe('decrypt-failed')

    const { envelope } = serverSealResponse(client.publicKey, 'tamper-target')
    const cipher = base64ToBytes(envelope.cipher)
    cipher[0] = (cipher[0] ?? 0) ^ 0xff
    const tampered = Buffer.from(
      JSON.stringify({ ...envelope, cipher: bytesToBase64(cipher) }),
    ).toString('base64')
    const tamperedError = await captureError(decryptResponseField(tampered, client.privateKey))
    expect(tamperedError.code).toBe('decrypt-failed')
    expect(tamperedError.stage).toBe('aes')
  })

  it('error messages never embed plaintext / ciphertext / wrapped key / PEM', async () => {
    const secret = 'unit-test-very-secret-plaintext'
    const { envelope, encoded } = serverSealResponse(client.publicKey, secret)
    const tamperCt = Buffer.from(envelope.cipher, 'base64')
    tamperCt[0] = (tamperCt[0] ?? 0) ^ 0xff
    const tampered = Buffer.from(
      JSON.stringify({ ...envelope, cipher: tamperCt.toString('base64') }),
    ).toString('base64')

    const error = await captureError(decryptResponseField(tampered, client.privateKey))
    const message = `${error.message}\n${error.stack ?? ''}`
    for (const forbidden of [
      secret,
      tampered,
      envelope.cipher,
      envelope.key,
      client.privateKey,
      client.publicKey,
    ]) {
      expect(message).not.toContain(forbidden)
    }
    expect(await decryptResponseField(encoded, client.privateKey)).toBe(secret)
  })
})

describe('v1 request validation — parse stage', () => {
  it('rejects wrong enc / missing fields / wrong iv/tag length / malformed base64', async () => {
    const { envelope } = adminSealRequest(server.publicKey, 'validation-target')
    const make = (patch: Record<string, unknown>) =>
      Buffer.from(JSON.stringify({ ...envelope, ...patch })).toString('base64')

    const cases = [
      make({ enc: 'AES_128_GCM' }),
      make({ key: '' }),
      make({ iv: '' }),
      make({ tag: '' }),
      make({ ct: 123 }),
      make({ iv: Buffer.alloc(11).toString('base64') }),
      make({ tag: Buffer.alloc(15).toString('base64') }),
      make({ key: '***' }),
      make({ ct: '***' }),
      Buffer.from(JSON.stringify({ enc: 'AES_256_GCM' })).toString('base64'),
    ]
    for (const encoded of cases) {
      const error = await captureError(
        Promise.resolve().then(() => decodeV1RequestEnvelope(encoded)),
      )
      expect(error.stage).toBe('parse')
      expect(error.code).toBe('invalid-input')
    }
    expect(() => decodeV1RequestEnvelope('not-base64!')).toThrowError(CryptoError)
    expect(() => encodeV1RequestEnvelope({ ...envelope, enc: 'OTHER' as never })).toThrowError(
      CryptoError,
    )
  })

  it('openV1Envelope rejects wrong key and tampered GCM tag (rsa / aes stages)', async () => {
    const { envelope } = adminSealRequest(server.publicKey, 'open-validation')
    expect((await captureError(openV1Envelope(envelope, client.privateKey))).stage).toBe('rsa')

    const tampered = { ...envelope, tag: bytesToBase64(new Uint8Array(16).fill(1)) }
    const error = await captureError(openV1Envelope(tampered, server.privateKey))
    expect(error.stage).toBe('aes')
    expect(error.code).toBe('decrypt-failed')
  })

  it('unwrapV1KeyMaterial validates base64 and blob length', async () => {
    expect((await captureError(unwrapV1KeyMaterial('***', client.privateKey))).stage).toBe('rsa')
    const wrappedShort = await (async () => {
      const url = publicEncrypt(
        { key: client.publicKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
        utf8ToBytes('short'),
      )
      return url.toString('base64')
    })()
    const error = await captureError(unwrapV1KeyMaterial(wrappedShort, client.privateKey))
    expect(error.stage).toBe('aes')
    expect(error.code).toBe('decrypt-failed')
  })
})

describe('v1 hardening: strict inputs, KAT gate, typed open errors (audit P2-2/P2-4/P2-5)', () => {
  it('ordinary sealV1Envelope rejects key / iv overrides at runtime', async () => {
    const base = { plaintext: 'gate-target', recipientPublicKeyPem: server.publicKey }
    for (const patch of [{ key: KAT_KEY }, { iv: KAT_IV }, { key: KAT_KEY, iv: KAT_IV }]) {
      const error = await captureError(sealV1Envelope({ ...base, ...patch } as never))
      expect(error.code).toBe('invalid-input')
      expect(error.stage).toBe('aes')
    }
    // Ordinary seal always produces fresh key/IV:
    const first = await sealV1Envelope(base)
    const second = await sealV1Envelope(base)
    expect(first.iv).not.toBe(second.iv)
    expect(first.key).not.toBe(second.key)
    expect(first.ct).not.toBe(second.ct)
    // ...and is still openable via the normal path:
    expect(await openV1Envelope(first, server.privateKey)).toBe('gate-target')
  })

  it('sealV1EnvelopeForKAT is the only deterministic override; validates key/iv lengths', async () => {
    const input = {
      plaintext: KAT_PLAINTEXT,
      recipientPublicKeyPem: server.publicKey,
      key: KAT_KEY,
      iv: KAT_IV,
    }
    const a = await sealV1EnvelopeForKAT(input)
    const b = await sealV1EnvelopeForKAT(input)
    // AES parts are deterministic; RSA-OAEP encryption is randomized (key differs).
    expect(a.ct).toBe(b.ct)
    expect(a.tag).toBe(b.tag)
    expect(a.iv).toBe(b.iv)
    expect(a.ct).toBe(KAT_CT_B64)
    expect(a.tag).toBe(KAT_TAG_B64)

    for (const patch of [
      { key: new Uint8Array(31) },
      { key: new Uint8Array(33) },
      { iv: new Uint8Array(11) },
      { iv: new Uint8Array(13) },
      { key: null as never },
      { iv: 'AAECAwQFBgcICQoL' as never },
    ]) {
      const error = await captureError(sealV1EnvelopeForKAT({ ...input, ...patch } as never))
      expect(error.code).toBe('invalid-input')
      expect(error.stage).toBe('aes')
    }
  })

  it('rejects null / undefined / number plaintext instead of sealing an empty string', async () => {
    for (const badPlaintext of [null, undefined, 7, true, [1, 2], {}]) {
      const fieldError = await captureError(
        encryptRequestField(badPlaintext as never, server.publicKey),
      )
      expect(fieldError.code, String(badPlaintext)).toBe('invalid-input')
      expect(fieldError.stage).toBe('aes')

      const envelopeError = await captureError(
        sealV1Envelope({
          plaintext: badPlaintext as never,
          recipientPublicKeyPem: server.publicKey,
        }),
      )
      expect(envelopeError.code).toBe('invalid-input')
      expect(envelopeError.stage).toBe('aes')
    }
    // Empty string remains a valid plaintext.
    expect(
      await openV1Envelope(
        decodeV1RequestEnvelope(await encryptRequestField('', server.publicKey)),
        server.privateKey,
      ),
    ).toBe('')
  })

  it('openV1Envelope(null / undefined / primitive / array) is a typed parse error, not TypeError', async () => {
    for (const bad of [null, undefined, 'x', 42, []]) {
      const error = await captureError(openV1Envelope(bad as never, server.privateKey))
      expect(error).toBeInstanceOf(CryptoError)
      expect(error.code).toBe('invalid-input')
      expect(error.stage).toBe('parse')
    }
  })
})
