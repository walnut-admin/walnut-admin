import type { ResponseDecryptStage } from '../crypto-error'
import { webcrypto } from 'node:crypto'
import {
  exportAesKeyToRaw,
  exportKeyToPEM,
  generateAes256Key,
  generateRsaOaepKeyPairCore,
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
import { withResponseDecryptKeys } from '../decrypt-key-override'

/**
 * 响应字段解密的失败语义（fail-closed）。
 *
 * 修复前失败被吞成 `null` 并由拦截器按成功 resolve（`aesKey` / `B` / Ali STS 凭据
 * 静默丢失）；修复后任何失败都抛 `ResponseDecryptError`。用真实 WebCrypto 走完整
 * 信封（与 server 同 wire），只替换私钥来源（store getter）；不含任何真实密钥。
 */

const mockState = vi.hoisted(() => ({
  clientPrivKey: '',
  responseKeys: null as null | Array<CryptoKey | string>,
  refresh: null as null | (() => Promise<void>),
}))

vi.mock('@/store/modules/app/app-security', () => ({
  useAppStoreSecurity: () => ({
    get getClientPrivKey() {
      return mockState.clientPrivKey
    },
    get getClientResponsePrivateKeys() {
      return mockState.responseKeys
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

let clientKeyPair: CryptoKeyPair
let otherKeyPair: CryptoKeyPair
let clientPrivPem = ''
let otherPrivPem = ''
let nonExtractablePair: { publicKey: CryptoKey; privateKey: CryptoKey }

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
  clientKeyPair = await generateRsaOaepKeyPairCore()
  otherKeyPair = await generateRsaOaepKeyPairCore()
  clientPrivPem = await exportKeyToPEM(clientKeyPair.privateKey, 'private')
  otherPrivPem = await exportKeyToPEM(otherKeyPair.privateKey, 'private')
  nonExtractablePair = await generateRsaOaepKeyPair({ extractable: false })
})

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto)
  mockState.clientPrivKey = clientPrivPem
  mockState.responseKeys = null
  mockState.refresh = null
})

// 共享 vitest worker（isolate:false）：doUnmock + resetModules 防止本文件的 app-security mock
// 污染后续测试文件（曾导致 session-ensure-sign-material 3 例失败）。
afterAll(() => {
  vi.doUnmock('@/store/modules/app/app-security')
  vi.resetModules()
})

describe('decryptResponseValue：成功路径保持', () => {
  it('完整信封 + 匹配的客户端私钥 ⇒ 返回明文', async () => {
    const { encoded } = await buildEncryptedEnvelope(clientKeyPair.publicKey, PLAINTEXT)

    await expect(decryptResponseValue(encoded)).resolves.toBe(PLAINTEXT)
  })

  it('明文含 UTF-8 / 空串时按字节还原', async () => {
    const unicode = '{"aesKey":"单元测试-明文"}'
    const { encoded } = await buildEncryptedEnvelope(clientKeyPair.publicKey, unicode)
    await expect(decryptResponseValue(encoded)).resolves.toBe(unicode)

    const { encoded: emptyEncoded } = await buildEncryptedEnvelope(clientKeyPair.publicKey, '')
    await expect(decryptResponseValue(emptyEncoded)).resolves.toBe('')
  })
})

describe('decryptResponseValue：失败必须 fail-closed（不再吞成 null）', () => {
  it('密文被篡改（GCM 认证失败）⇒ 抛 aes 阶段受控错误，不返回 null', async () => {
    const { envelope } = await buildEncryptedEnvelope(clientKeyPair.publicKey, PLAINTEXT)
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
    // 旧实现会在这里 console.error 后 resolve(null)；现在走 SDK typed error →
    // ResponseDecryptError，不吞错、不把密文/密钥写日志（SDK 自身也不打日志）。
    expect(errorSpy).not.toHaveBeenCalled()
    expect(warnSpy).not.toHaveBeenCalled()
    expect(warnSpy.mock.calls.flat().map(String).join('\n')).not.toContain(tampered)
  })

  it('信封不是合法 base64(JSON) ⇒ 抛 parse 阶段受控错误', async () => {
    const error = await captureDecryptError(decryptResponseValue(btoa('{not-json')), 'parse')
    expect(error.message).toBe('Failed to decrypt response value (parse)')
  })

  it('客户端私钥与服务端加密所用公钥不匹配 ⇒ 抛 rsa 阶段受控错误（不返回 null）', async () => {
    const { encoded, envelope } = await buildEncryptedEnvelope(clientKeyPair.publicKey, PLAINTEXT)
    // 模拟「服务端缓存的是旧客户端公钥、本机私钥已换新」：解密失败。
    mockState.clientPrivKey = otherPrivPem

    const error = await captureDecryptError(decryptResponseValue(encoded), 'rsa')
    expect(error.message).toBe('Failed to decrypt response value (rsa)')
    expect(error.message).not.toContain(envelope.key)
    expect(error.message).not.toContain(clientPrivPem)
    expect(error.message).not.toContain(otherPrivPem)
  })

  it('rsa 解出的 blob 不足以组成 AES key/iv/tag ⇒ 抛 aes 阶段受控错误', async () => {
    // 构造一个合法信封，但 key 字段包的是 32 字节（而非 60 字节）随机数据。
    const shortBlob = new Uint8Array(32)
    shortBlob.fill(7)
    const { envelope } = await buildEncryptedEnvelope(clientKeyPair.publicKey, PLAINTEXT)
    const wrappedShort = await rsaOaepEncrypt(clientKeyPair.publicKey, shortBlob)
    const encoded = btoa(
      JSON.stringify({ cipher: envelope.cipher, key: arrayBufferToBase64(wrappedShort) }),
    )
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)

    const error = await captureDecryptError(decryptResponseValue(encoded), 'aes')
    expect(error.stage).toBe('aes')
  })
})

describe('decryptResponseValue：Phase B 双读（v2 non-extractable 优先 / 旧 PEM 兜底）', () => {
  it('新装只用不可导出 CryptoKey 解开新公钥响应；exportKey 被拒', async () => {
    mockState.clientPrivKey = ''
    mockState.responseKeys = [nonExtractablePair.privateKey]
    await expect(
      globalThis.crypto.subtle.exportKey('pkcs8', nonExtractablePair.privateKey),
    ).rejects.toThrow()

    const { encoded } = await buildEncryptedEnvelope(
      nonExtractablePair.publicKey,
      'v2-new-install-response',
    )
    await expect(decryptResponseValue(encoded)).resolves.toBe('v2-new-install-response')
  })

  it('双读：新公钥响应由 v2 解；旧公钥在途响应由旧 PEM 兜底', async () => {
    mockState.responseKeys = [nonExtractablePair.privateKey, clientPrivPem]

    const newEnvelope = await buildEncryptedEnvelope(
      nonExtractablePair.publicKey,
      'v2-new-key-response',
    )
    await expect(decryptResponseValue(newEnvelope.encoded)).resolves.toBe('v2-new-key-response')

    // 服务端仍用旧公钥加密（迁移前在途响应 / 服务端尚未切新 key）：新 CryptoKey 失败 → 旧 PEM 兜底。
    const oldEnvelope = await buildEncryptedEnvelope(clientKeyPair.publicKey, 'legacy-fallback')
    await expect(decryptResponseValue(oldEnvelope.encoded)).resolves.toBe('legacy-fallback')
  })

  it('老标签读时收敛：首轮只有旧 PEM 失败 → refresh 读到新槽位 → 用新 CryptoKey 重试成功', async () => {
    mockState.clientPrivKey = clientPrivPem
    mockState.responseKeys = [clientPrivPem]
    let refreshCalls = 0
    mockState.refresh = async () => {
      refreshCalls += 1
      mockState.responseKeys = [nonExtractablePair.privateKey, clientPrivPem]
    }

    const { encoded } = await buildEncryptedEnvelope(
      nonExtractablePair.publicKey,
      'adopted-after-refresh',
    )
    await expect(decryptResponseValue(encoded)).resolves.toBe('adopted-after-refresh')
    expect(refreshCalls).toBe(1)
  })

  it('withResponseDecryptKeys 限制单把旧 PEM 时不会用 v2 兜底成功（迁移验证语义）', async () => {
    mockState.responseKeys = [nonExtractablePair.privateKey, clientPrivPem]
    const { encoded } = await buildEncryptedEnvelope(
      nonExtractablePair.publicKey,
      'v2-only-response',
    )

    const error = await withResponseDecryptKeys([clientPrivPem], () =>
      captureDecryptError(decryptResponseValue(encoded), 'rsa'),
    )
    expect(error.stage).toBe('rsa')

    // 同一信封在正常双读下可解（确认上面失败仅因显式限制，不是信封问题）。
    await expect(decryptResponseValue(encoded)).resolves.toBe('v2-only-response')
  })
})
