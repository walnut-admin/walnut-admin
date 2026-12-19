import type { ResponseDecryptStage } from '../crypto-error'
import { webcrypto } from 'node:crypto'
import {
  exportAesKeyToRaw,
  generateAes256Key,
  rsaOaepEncrypt,
} from '@walnut/client/browser/crypto/shared'
import {
  arrayBufferToBase64,
  base64ToUint8Array,
  uint8ArrayToBase64,
} from '@walnut/client/browser/crypto/transformer'
import { generateRsaOaepKeyPair } from '@walnut/crypto-sdk'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { decryptResponseValue, ResponseDecryptError } from '../crypto'

/**
 * 响应字段解密的失败语义（fail-closed）+ 唯一私钥来源。
 *
 * 只用设备 RSA v2 槽位的 non-extractable `CryptoKey` 解密：没有 PEM 字符串 / 旧装双读 /
 * `withResponseDecryptKeys` 覆盖。用真实 WebCrypto 走完整信封（与 server 同 wire），只替换
 * 私钥来源（store getter）；不含任何真实密钥。
 */

const mockState = vi.hoisted(() => ({
  privateKey: null as CryptoKey | null,
  refresh: null as null | (() => Promise<void>),
}))

vi.mock('@/store/modules/app/app-security', () => ({
  useAppStoreSecurity: () => ({
    get getClientResponsePrivateKey() {
      return mockState.privateKey
    },
    async refreshDeviceRsaKeyPairFromStorage() {
      if (mockState.refresh) await mockState.refresh()
    },
  }),
}))

const PLAINTEXT = 'unit-test-response-plaintext'

interface IResponseEnvelope {
  cipher: string
  key: string
}

let clientPair: { publicKey: CryptoKey; privateKey: CryptoKey }
let otherPair: { publicKey: CryptoKey; privateKey: CryptoKey }

/**
 * 与服务端 `encryptResponseValueWithClientRsaPubKey` 同形态：
 * keyBlob = aesKey(32) | iv(12) | tag(16)，用客户端 RSA 公钥 RSA-OAEP-SHA256 包裹；
 * 信封 = base64(JSON{cipher, key})，整体再 base64。
 */
async function buildEncryptedEnvelope(
  publicKey: CryptoKey,
  plaintext: string,
): Promise<{ encoded: string; envelope: IResponseEnvelope }> {
  const aesKey = await generateAes256Key()
  const rawAesKey = new Uint8Array(await exportAesKeyToRaw(aesKey))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const cipherWithTag = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      aesKey,
      new TextEncoder().encode(plaintext),
    ),
  )
  const ct = cipherWithTag.slice(0, cipherWithTag.length - 16)
  const tag = cipherWithTag.slice(-16)

  const keyBlob = new Uint8Array(32 + 12 + 16)
  keyBlob.set(rawAesKey, 0)
  keyBlob.set(iv, 32)
  keyBlob.set(tag, 44)

  const wrappedKey = await rsaOaepEncrypt(publicKey, keyBlob)
  const envelope: IResponseEnvelope = {
    cipher: uint8ArrayToBase64(ct),
    key: arrayBufferToBase64(wrappedKey),
  }

  return { encoded: btoa(JSON.stringify(envelope)), envelope }
}

async function captureDecryptError(
  promise: Promise<unknown>,
  expectedStage: ResponseDecryptStage,
): Promise<ResponseDecryptError> {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason,
  )

  expect(error, '解密失败不得 resolve（包括 resolve 成 null），必须 reject').toBeInstanceOf(
    ResponseDecryptError,
  )
  const decryptError = error as ResponseDecryptError
  expect(decryptError.code).toBe('RESPONSE_DECRYPT_FAILED')
  expect(decryptError.stage).toBe(expectedStage)
  return decryptError
}

beforeAll(async () => {
  // jsdom 不带 SubtleCrypto：显式用 Node 的 WebCrypto 跑真实加解密。
  vi.stubGlobal('crypto', webcrypto)
  clientPair = await generateRsaOaepKeyPair({ extractable: false })
  otherPair = await generateRsaOaepKeyPair({ extractable: false })
})

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto)
  mockState.privateKey = clientPair.privateKey
  mockState.refresh = null
})

// 共享 vitest worker（isolate:false）：doUnmock + resetModules 防止本文件的 app-security mock
// 污染后续测试文件（曾导致 session-ensure-sign-material 3 例失败）。
afterAll(() => {
  vi.doUnmock('@/store/modules/app/app-security')
  vi.resetModules()
})

describe('decryptResponseValue：成功路径（仅 non-extractable CryptoKey）', () => {
  it('完整信封 + 匹配的设备私钥 ⇒ 返回明文；私钥不可导出', async () => {
    await expect(
      globalThis.crypto.subtle.exportKey('pkcs8', clientPair.privateKey),
    ).rejects.toThrow()
    expect(clientPair.privateKey.extractable).toBe(false)

    const { encoded } = await buildEncryptedEnvelope(clientPair.publicKey, PLAINTEXT)
    await expect(decryptResponseValue(encoded)).resolves.toBe(PLAINTEXT)
  })

  it('明文含 UTF-8 / 空串时按字节还原', async () => {
    const unicode = '{"aesKey":"单元测试-明文"}'
    const { encoded } = await buildEncryptedEnvelope(clientPair.publicKey, unicode)
    await expect(decryptResponseValue(encoded)).resolves.toBe(unicode)

    const { encoded: emptyEncoded } = await buildEncryptedEnvelope(clientPair.publicKey, '')
    await expect(decryptResponseValue(emptyEncoded)).resolves.toBe('')
  })
})

describe('decryptResponseValue：失败必须 fail-closed（不再吞成 null）', () => {
  it('密文被篡改（GCM 认证失败）⇒ 抛 aes 阶段受控错误，不返回 null', async () => {
    const { envelope } = await buildEncryptedEnvelope(clientPair.publicKey, PLAINTEXT)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    const cipherBytes = base64ToUint8Array(envelope.cipher)
    cipherBytes[0] = (cipherBytes[0] ?? 0) ^ 0xff
    const tampered = btoa(JSON.stringify({ ...envelope, cipher: uint8ArrayToBase64(cipherBytes) }))

    const error = await captureDecryptError(decryptResponseValue(tampered), 'aes')

    // 错误对象只带阶段，不带密文 / 明文 / 底层错误原文。
    expect(error.message).toBe('Failed to decrypt response value (aes)')
    expect(error.message).not.toContain(PLAINTEXT)
    expect(error.message).not.toContain(tampered)
    expect(error.message).not.toContain(envelope.cipher)
    expect(errorSpy).not.toHaveBeenCalled()
    expect(warnSpy).not.toHaveBeenCalled()
    expect(warnSpy.mock.calls.flat().map(String).join('\n')).not.toContain(tampered)
  })

  it('信封不是合法 base64(JSON) ⇒ 抛 parse 阶段受控错误', async () => {
    const error = await captureDecryptError(decryptResponseValue(btoa('{not-json')), 'parse')
    expect(error.message).toBe('Failed to decrypt response value (parse)')
  })

  it('设备私钥与服务端加密所用公钥不匹配 ⇒ 抛 rsa 阶段受控错误（不返回 null）', async () => {
    const { encoded } = await buildEncryptedEnvelope(clientPair.publicKey, PLAINTEXT)
    // 模拟「服务端缓存的是旧设备公钥、本机私钥已换新」：解密失败。
    mockState.privateKey = otherPair.privateKey

    const error = await captureDecryptError(decryptResponseValue(encoded), 'rsa')
    expect(error.message).toBe('Failed to decrypt response value (rsa)')
    expect(error.message).not.toContain(PLAINTEXT)
  })

  it('rsa 解出的 blob 不足以组成 AES key/iv/tag ⇒ 抛 aes 阶段受控错误', async () => {
    // 构造一个合法信封，但 key 字段包的是 32 字节（而非 60 字节）随机数据。
    const shortBlob = new Uint8Array(32)
    shortBlob.fill(7)
    const { envelope } = await buildEncryptedEnvelope(clientPair.publicKey, PLAINTEXT)
    const wrappedShort = await rsaOaepEncrypt(clientPair.publicKey, shortBlob)
    const encoded = btoa(
      JSON.stringify({ cipher: envelope.cipher, key: arrayBufferToBase64(wrappedShort) }),
    )
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)

    const error = await captureDecryptError(decryptResponseValue(encoded), 'aes')
    expect(error.stage).toBe('aes')
  })

  it('无设备私钥 ⇒ rsa 阶段失败（不退回任何字符串 / PEM 私钥）', async () => {
    const { encoded } = await buildEncryptedEnvelope(clientPair.publicKey, PLAINTEXT)
    mockState.privateKey = null

    const error = await captureDecryptError(decryptResponseValue(encoded), 'rsa')
    expect(error.message).toBe('Failed to decrypt response value (rsa)')
  })
})

describe('decryptResponseValue：读时 refresh（多标签新建 / 重建密钥后的收敛）', () => {
  it('启动时无 key → 读一次持久槽位拿到新 CryptoKey → 解出明文', async () => {
    const { encoded } = await buildEncryptedEnvelope(clientPair.publicKey, 'adopted-on-empty')
    mockState.privateKey = null
    mockState.refresh = async () => {
      mockState.privateKey = clientPair.privateKey
    }

    await expect(decryptResponseValue(encoded)).resolves.toBe('adopted-on-empty')
  })

  it('首轮只有旧 CryptoKey 失败 → refresh 读到新槽位 → 用新 CryptoKey 重试成功', async () => {
    mockState.privateKey = otherPair.privateKey
    let refreshCalls = 0
    mockState.refresh = async () => {
      refreshCalls += 1
      mockState.privateKey = clientPair.privateKey
    }

    const { encoded } = await buildEncryptedEnvelope(clientPair.publicKey, 'adopted-after-refresh')
    await expect(decryptResponseValue(encoded)).resolves.toBe('adopted-after-refresh')
    expect(refreshCalls).toBe(1)
  })

  it('refresh 后仍是同一把 key（没换）→ 不重试、直接抛 rsa 阶段错误', async () => {
    const { encoded } = await buildEncryptedEnvelope(clientPair.publicKey, PLAINTEXT)
    mockState.privateKey = otherPair.privateKey
    let refreshCalls = 0
    mockState.refresh = async () => {
      refreshCalls += 1
    }

    await captureDecryptError(decryptResponseValue(encoded), 'rsa')
    expect(refreshCalls).toBe(1)
  })
})
