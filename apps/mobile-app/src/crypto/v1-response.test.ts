import { Buffer } from 'node:buffer'
import { constants, createCipheriv, publicEncrypt, randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { createMobileCryptoRuntime } from './runtime'
import { parseV1ResponseEnvelope } from './v1-response'

/**
 * `/security/sign/aes-key` 的 v1 响应信封解密（RSA-OAEP-SHA256 60B key blob + AES-256-GCM）：
 * - Node crypto 作为「服务端」封包（与 server `rsa.service.ts` 同格式 `{cipher,key}` → base64(JSON)）；
 * - mobile runtime 用设备私钥解开：WebCrypto 模式（subtle AES-GCM）与 pure-js 模式（纯 JS AES-GCM）都覆盖；
 * - 篡改 / 非信封明文 / 错 key → fail-closed（不把密文当明文）。
 */

function sealResponseEnvelope(
  clientPublicKeyPem: string,
  plaintext: string,
): { encoded: string; cipher: string; wrappedKey: string } {
  const aesKey = randomBytes(32)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', aesKey, iv)
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  const blob = Buffer.concat([aesKey, iv, tag]) // 60B: key(32) | iv(12) | tag(16)
  const wrappedKey = publicEncrypt(
    { key: clientPublicKeyPem, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    blob,
  )
  const cipherB64 = ct.toString('base64')
  const wrappedKeyB64 = wrappedKey.toString('base64')
  const encoded = Buffer.from(
    JSON.stringify({ cipher: cipherB64, key: wrappedKeyB64 }),
    'utf8',
  ).toString('base64')
  return { encoded, cipher: cipherB64, wrappedKey: wrappedKeyB64 }
}

describe.each(['webcrypto', 'pure-js'] as const)('v1 响应信封解密（%s 模式）', (mode) => {
  it('rSA-OAEP-SHA256 解 key blob → AES-256-GCM 解 cipher → 明文 aesKey', async () => {
    const runtime = await createMobileCryptoRuntime({ mode })
    const pair = await runtime.generateDeviceKeyPair()
    const privateKey = await runtime.importDevicePrivateKey(pair.privateKeyPem)

    const aesKeyPlaintext = randomBytes(32).toString('base64url')
    const { encoded } = sealResponseEnvelope(pair.publicKeyPem, aesKeyPlaintext)

    await expect(runtime.openV1ResponseField(encoded, privateKey)).resolves.toBe(aesKeyPlaintext)
  })

  it('同一私钥可连续解多个信封（每次 fresh AES key / IV）', async () => {
    const runtime = await createMobileCryptoRuntime({ mode })
    const pair = await runtime.generateDeviceKeyPair()
    const privateKey = await runtime.importDevicePrivateKey(pair.privateKeyPem)

    const first = randomBytes(32).toString('base64url')
    const second = randomBytes(32).toString('base64url')
    await expect(
      runtime.openV1ResponseField(
        sealResponseEnvelope(pair.publicKeyPem, first).encoded,
        privateKey,
      ),
    ).resolves.toBe(first)
    await expect(
      runtime.openV1ResponseField(
        sealResponseEnvelope(pair.publicKeyPem, second).encoded,
        privateKey,
      ),
    ).resolves.toBe(second)
  })

  it('篡改 cipher / tag / key blob → 抛错（fail-closed，不返回明文）', async () => {
    const runtime = await createMobileCryptoRuntime({ mode })
    const pair = await runtime.generateDeviceKeyPair()
    const privateKey = await runtime.importDevicePrivateKey(pair.privateKeyPem)
    const plaintext = randomBytes(32).toString('base64url')

    const { encoded, cipher, wrappedKey } = sealResponseEnvelope(pair.publicKeyPem, plaintext)

    const cipherBytes = Buffer.from(cipher, 'base64')
    cipherBytes[0] = (cipherBytes[0] ?? 0) ^ 0xff
    const tamperedCipher = Buffer.from(
      JSON.stringify({ cipher: cipherBytes.toString('base64'), key: wrappedKey }),
    ).toString('base64')
    await expect(runtime.openV1ResponseField(tamperedCipher, privateKey)).rejects.toThrow()

    const keyBytes = Buffer.from(wrappedKey, 'base64')
    keyBytes[0] = (keyBytes[0] ?? 0) ^ 0xff
    const tamperedKey = Buffer.from(
      JSON.stringify({ cipher, key: keyBytes.toString('base64') }),
    ).toString('base64')
    await expect(runtime.openV1ResponseField(tamperedKey, privateKey)).rejects.toThrow()

    // 用另一把设备私钥解同一信封 → RSA 解不开 / 结果不匹配。
    const other = await runtime.generateDeviceKeyPair()
    const otherPrivate = await runtime.importDevicePrivateKey(other.privateKeyPem)
    await expect(runtime.openV1ResponseField(encoded, otherPrivate)).rejects.toThrow()
  })

  it('非信封输入（明文 JSON / 无效 base64 / 缺字段）→ 抛错，不把明文当 aesKey', async () => {
    const runtime = await createMobileCryptoRuntime({ mode })
    const pair = await runtime.generateDeviceKeyPair()
    const privateKey = await runtime.importDevicePrivateKey(pair.privateKeyPem)

    await expect(
      runtime.openV1ResponseField(JSON.stringify({ cipher: 'x', key: 'y' }), privateKey),
    ).rejects.toThrow()
    await expect(
      runtime.openV1ResponseField('not-a-base64-envelope!!', privateKey),
    ).rejects.toThrow()
    await expect(
      runtime.openV1ResponseField(
        Buffer.from(JSON.stringify({ cipher: 'AAAA' })).toString('base64'),
        privateKey,
      ),
    ).rejects.toThrow()
    await expect(runtime.openV1ResponseField('', privateKey)).rejects.toThrow()
  })
})

describe('parseV1ResponseEnvelope 结构校验', () => {
  it('接受 {cipher,key} 信封；拒绝其它形态', () => {
    const parsed = parseV1ResponseEnvelope(
      Buffer.from(JSON.stringify({ cipher: 'YWJj', key: 'ZGVm' })).toString('base64'),
    )
    expect(Buffer.from(parsed.cipherBytes).toString('utf8')).toBe('abc')
    expect(Buffer.from(parsed.wrappedKeyBytes).toString('utf8')).toBe('def')
    expect(() => parseV1ResponseEnvelope('')).toThrow()
    expect(() =>
      parseV1ResponseEnvelope(Buffer.from(JSON.stringify(['a', 'b'])).toString('base64')),
    ).toThrow()
  })
})
