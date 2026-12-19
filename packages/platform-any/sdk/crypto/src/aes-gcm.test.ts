import { Buffer } from 'node:buffer'
import {
  createCipheriv,
  createDecipheriv,
  randomBytes as nodeRandomBytes,
  webcrypto,
} from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  aesGcmDecrypt,
  aesGcmDecryptCombined,
  aesGcmEncrypt,
  aesGcmEncryptCombined,
  base64ToBytes,
  bytesToBase64,
  bytesToUtf8,
  concatAesGcmParts,
  CryptoError,
  exportAesKeyToRaw,
  generateAes256Key,
  importAesGcmKey,
  resolveCryptoProvider,
  splitAesGcmPayload,
  utf8ToBytes,
} from './index'

const hex = (value: string) => Uint8Array.from(Buffer.from(value, 'hex'))

async function captureError(promise: Promise<unknown>): Promise<CryptoError> {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason,
  )
  expect(error).toBeInstanceOf(CryptoError)
  return error as CryptoError
}

describe('aes-256-gcm KAT', () => {
  it('nist SP 800-38D test case 14 (zero key/IV, 16 zero plaintext bytes)', async () => {
    const result = await aesGcmEncrypt({
      key: new Uint8Array(32),
      plaintext: new Uint8Array(16),
      iv: new Uint8Array(12),
      crypto: webcrypto,
    })

    expect(bytesToBase64(result.ct)).toBe('zqdAPU1ga24HTsXTuvOdGA==')
    expect(bytesToBase64(result.tag)).toBe('0NHIp5mZa/AmW5i11Iq5GQ==')
    expect(bytesToBase64(result.iv)).toBe('AAAAAAAAAAAAAAAA')

    const plain = await aesGcmDecrypt({
      key: new Uint8Array(32),
      ...result,
      crypto: webcrypto,
    })
    expect(Array.from(plain)).toEqual(Array.from(new Uint8Array(16)))
  })

  it('fixed vector matches Node createCipheriv byte-for-byte (ct/tag/iv)', async () => {
    const key = hex('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f')
    const iv = hex('000102030405060708090a0b')
    const plaintext = 'walnut-crypto-sdk-v1-kat'

    const result = await aesGcmEncrypt({ key, iv, plaintext })
    expect(bytesToBase64(result.iv)).toBe('AAECAwQFBgcICQoL')
    expect(bytesToBase64(result.ct)).toBe('MGO6dbCR73j/OOf/3sQLCej78QXdED4I')
    expect(bytesToBase64(result.tag)).toBe('oZ3D40N9sjrtUmXNfTV4Uw==')

    // Node 独立实现（非 SDK）作为对拍真源。
    const cipher = createCipheriv('aes-256-gcm', Buffer.from(key), Buffer.from(iv))
    const nodeCt = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
    expect(bytesToBase64(result.ct)).toBe(nodeCt.toString('base64'))
    expect(bytesToBase64(result.tag)).toBe(cipher.getAuthTag().toString('base64'))

    const plaintextBytes = await aesGcmDecrypt({ key, ...result })
    expect(bytesToUtf8(plaintextBytes)).toBe(plaintext)
  })

  it('aad vector matches Node, and AAD is authenticated', async () => {
    const key = hex('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f')
    const iv = hex('000102030405060708090a0b')
    const aad = utf8ToBytes('test-aad')
    const plaintext = 'walnut-crypto-sdk-v1-kat'

    const result = await aesGcmEncrypt({ key, iv, plaintext, aad })
    expect(bytesToBase64(result.ct)).toBe('MGO6dbCR73j/OOf/3sQLCej78QXdED4I')
    expect(bytesToBase64(result.tag)).toBe('Xefnz1NZ0pMaIJbasa5Srg==')

    const cipher = createCipheriv('aes-256-gcm', Buffer.from(key), Buffer.from(iv))
    cipher.setAAD(Buffer.from(aad))
    cipher.update(plaintext, 'utf8')
    cipher.final()
    expect(bytesToBase64(result.tag)).toBe(cipher.getAuthTag().toString('base64'))

    await expect(aesGcmDecrypt({ key, ...result, aad })).resolves.toEqual(utf8ToBytes(plaintext))

    for (const wrongAad of [undefined, utf8ToBytes('other-aad'), new Uint8Array(0)]) {
      const error = await captureError(aesGcmDecrypt({ key, ...result, aad: wrongAad }))
      expect(error.code).toBe('decrypt-failed')
      expect(error.stage).toBe('aes')
    }
  })
})

describe('aes-256-gcm properties and failure modes', () => {
  it('roundtrips empty / UTF-8 / binary plaintext; fresh random IV per call', async () => {
    const key = await generateAes256Key({ extractable: true })
    const ivs = new Set<string>()
    for (const plaintext of ['', '你好，walnut 🌰', new Uint8Array([0, 255, 1, 254])]) {
      const encrypted = await aesGcmEncrypt({ key, plaintext })
      ivs.add(bytesToBase64(encrypted.iv))
      expect(encrypted.iv).toHaveLength(12)
      expect(encrypted.tag).toHaveLength(16)
      const decrypted = await aesGcmDecrypt({ key, ...encrypted })
      expect(Array.from(decrypted)).toEqual(
        Array.from(typeof plaintext === 'string' ? utf8ToBytes(plaintext) : plaintext),
      )
    }
    const second = await aesGcmEncrypt({ key, plaintext: 'same message' })
    const third = await aesGcmEncrypt({ key, plaintext: 'same message' })
    expect(bytesToBase64(second.iv)).not.toBe(bytesToBase64(third.iv))
    expect(ivs.size).toBe(3)
  })

  it('rejects wrong key / wrong IV value / wrong tag value / tampered ciphertext', async () => {
    const key = await generateAes256Key({ extractable: true })
    const wrongKey = await generateAes256Key({ extractable: true })
    const encrypted = await aesGcmEncrypt({ key, plaintext: 'unit-test-aes-gcm' })

    const wrongKeyError = await captureError(aesGcmDecrypt({ key: wrongKey, ...encrypted }))
    expect(wrongKeyError.code).toBe('decrypt-failed')

    const wrongIv = new Uint8Array(encrypted.iv)
    wrongIv[0] = (wrongIv[0] ?? 0) ^ 0xff
    expect((await captureError(aesGcmDecrypt({ key, ...encrypted, iv: wrongIv }))).code).toBe(
      'decrypt-failed',
    )

    const wrongTag = new Uint8Array(encrypted.tag)
    wrongTag[0] = (wrongTag[0] ?? 0) ^ 0xff
    expect((await captureError(aesGcmDecrypt({ key, ...encrypted, tag: wrongTag }))).code).toBe(
      'decrypt-failed',
    )

    const tamperedCt = new Uint8Array(encrypted.ct)
    tamperedCt[0] = (tamperedCt[0] ?? 0) ^ 0xff
    expect((await captureError(aesGcmDecrypt({ key, ...encrypted, ct: tamperedCt }))).code).toBe(
      'decrypt-failed',
    )
  })

  it('rejects wrong key / IV / tag lengths and wrong key algorithm as invalid-input', async () => {
    const key = await generateAes256Key()
    const encrypted = await aesGcmEncrypt({ key, plaintext: 'x' })

    expect(
      (await captureError(aesGcmDecrypt({ key: new Uint8Array(16), ...encrypted }))).code,
    ).toBe('invalid-input')
    expect(
      (await captureError(aesGcmDecrypt({ key, ...encrypted, iv: new Uint8Array(16) }))).code,
    ).toBe('invalid-input')
    expect(
      (await captureError(aesGcmDecrypt({ key, ...encrypted, tag: new Uint8Array(15) }))).code,
    ).toBe('invalid-input')
    expect(
      (await captureError(aesGcmEncrypt({ key: new Uint8Array(16), plaintext: 'x' }))).code,
    ).toBe('invalid-input')
  })

  it('supports combined iv|ct|tag format and rejects short payloads', async () => {
    const key = await generateAes256Key({ extractable: true })
    const combined = await aesGcmEncryptCombined({ key, plaintext: 'combined-format' })
    expect(combined.length).toBe(12 + 'combined-format'.length + 16)
    expect(bytesToUtf8(await aesGcmDecryptCombined({ key, payload: combined }))).toBe(
      'combined-format',
    )
    expect(() => splitAesGcmPayload(new Uint8Array(27))).toThrowError(CryptoError)
    expect(concatAesGcmParts(splitAesGcmPayload(combined))).toEqual(combined)
  })

  it('matches Node createCipheriv for random key / IV / AAD and decrypts Node output', async () => {
    const key = new Uint8Array(nodeRandomBytes(32))
    const iv = new Uint8Array(nodeRandomBytes(12))
    const aad = new Uint8Array(nodeRandomBytes(9))
    const plaintext = 'Node <-> SDK 双向对拍'

    const sdk = await aesGcmEncrypt({ key, iv, plaintext, aad, crypto: webcrypto })

    const nodeCipher = createCipheriv('aes-256-gcm', Buffer.from(key), Buffer.from(iv))
    nodeCipher.setAAD(Buffer.from(aad))
    const nodeCt = Buffer.concat([nodeCipher.update(plaintext, 'utf8'), nodeCipher.final()])
    expect(bytesToBase64(sdk.ct)).toBe(nodeCt.toString('base64'))
    expect(bytesToBase64(sdk.tag)).toBe(nodeCipher.getAuthTag().toString('base64'))

    const nodeDecipher = createDecipheriv('aes-256-gcm', Buffer.from(key), Buffer.from(iv))
    nodeDecipher.setAAD(Buffer.from(aad))
    nodeDecipher.setAuthTag(Buffer.from(sdk.tag))
    const nodePlain = Buffer.concat([
      nodeDecipher.update(Buffer.from(sdk.ct)),
      nodeDecipher.final(),
    ])
    expect(nodePlain.toString('utf8')).toBe(plaintext)

    // Node 加密 -> SDK 解密
    const nodeCipher2 = createCipheriv('aes-256-gcm', Buffer.from(key), Buffer.from(iv))
    nodeCipher2.setAAD(Buffer.from(aad))
    const nodeCt2 = Buffer.concat([nodeCipher2.update(plaintext, 'utf8'), nodeCipher2.final()])
    const plain = await aesGcmDecrypt({
      key,
      iv,
      ct: new Uint8Array(nodeCt2),
      tag: new Uint8Array(nodeCipher2.getAuthTag()),
      aad,
    })
    expect(bytesToUtf8(plain)).toBe(plaintext)
  })

  it('non-extractable key is usable but cannot be exported; provider injection works', async () => {
    const key = await generateAes256Key({ crypto: webcrypto })
    expect(key.extractable).toBe(false)
    const encrypted = await aesGcmEncrypt({ key, plaintext: 'non-extractable', crypto: webcrypto })
    expect(bytesToUtf8(await aesGcmDecrypt({ key, ...encrypted, crypto: webcrypto }))).toBe(
      'non-extractable',
    )

    const exportError = await captureError(exportAesKeyToRaw(key))
    expect(exportError.code).toBe('key-unavailable')

    const raw = base64ToBytes('AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=')
    const imported = await importAesGcmKey(raw)
    expect(imported.extractable).toBe(false)
    expect((await captureError(exportAesKeyToRaw(imported))).code).toBe('key-unavailable')
  })

  it('fails with unsupported when no WebCrypto provider is available', () => {
    expect(() => resolveCryptoProvider({} as never)).toThrowError(CryptoError)
    try {
      resolveCryptoProvider({} as never)
    } catch (error) {
      expect((error as CryptoError).code).toBe('unsupported')
    }
  })
})
