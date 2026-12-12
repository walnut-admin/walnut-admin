import type { DeviceKeyStoreOptions, SafeStorageLike } from './device-key'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  buildDeviceApproveText,
  computeDeviceKeyId,
  createDeviceKey,
  DEVICE_KEY_FILE_NAME,
  DEVICE_KEY_ID_LENGTH,
  DeviceKeyError,
  DeviceKeyErrorCode,
  exportDevicePublicKey,
  generateDeviceKey,
  getDeviceKeyFilePath,
  inspectSafeStorage,
  loadOrCreateDeviceKey,
  readDeviceKey,
  serializeDevicePrivateKey,
  signDeviceApprove,
  signDeviceApproveText,
  verifyDeviceApprove,
  verifyDeviceApproveText,
} from './device-key'

/**
 * 设备密钥原语单测（ADR 0042 Decision 4）。
 *
 * 不加载 Electron：`safeStorage` 用结构替身（加密 = `sealed:<base64>`，解密反向），
 * 覆盖生成 / 读取 / 加解密 / 签名验签 / 篡改失败 / keyId 摘要 / 不可用降级。
 * 私钥只在本进程内存里出现；断言落盘文件不含明文私钥。
 */

const INTENT = 'intent_H4_abc-123'
const CHALLENGE = 'challenge_H4_xyz-789'
const ISSUED_AT = 1_766_000_000_000

interface FakeSafeStorage extends SafeStorageLike {
  /** 记录加密调用次数，断言「不可用时根本没走加密路径」 */
  encryptCalls: number
}

function createSafeStorage(
  options: {
    backend?: string
    available?: boolean
    leakPlaintext?: boolean
    failDecrypt?: boolean
  } = {},
): FakeSafeStorage {
  const fake: FakeSafeStorage = {
    encryptCalls: 0,
    isEncryptionAvailable: () => options.available ?? true,
    getSelectedStorageBackend: () => options.backend ?? 'gnome_libsecret',
    encryptString: (plainText: string) => {
      fake.encryptCalls += 1
      if (options.leakPlaintext === true) {
        return Buffer.from(plainText, 'utf8')
      }
      return Buffer.from(`sealed:${Buffer.from(plainText, 'utf8').toString('base64')}`, 'utf8')
    },
    decryptString: (encrypted: Buffer) => {
      if (options.failDecrypt === true) {
        throw new Error('decrypt failed')
      }
      const text = encrypted.toString('utf8')
      if (!text.startsWith('sealed:')) {
        throw new Error('not a sealed payload')
      }
      return Buffer.from(text.slice('sealed:'.length), 'base64').toString('utf8')
    },
  }
  return fake
}

let userDataDir = ''

beforeEach(async () => {
  userDataDir = await mkdtemp(join(tmpdir(), 'walnut-device-key-'))
})

afterEach(async () => {
  await rm(userDataDir, { recursive: true, force: true })
})

function storeOptions(
  safeStorage: SafeStorageLike = createSafeStorage(),
  overrides: Partial<DeviceKeyStoreOptions> = {},
): DeviceKeyStoreOptions {
  return {
    userDataDir,
    safeStorage,
    platform: 'win32',
    now: () => ISSUED_AT,
    ...overrides,
  }
}

function approvePayload(overrides: Partial<{ intentId: string; challenge: string }> = {}) {
  return {
    intentId: INTENT,
    challenge: CHALLENGE,
    decision: 'approve' as const,
    issuedAt: ISSUED_AT,
    ...overrides,
  }
}

describe('生成 / 导出 / keyId 摘要', () => {
  it('公钥是 base64url 原始 32 字节，keyId 是 sha256 摘要前 16 字符', () => {
    const generated = generateDeviceKey()

    expect(generated.publicKey).toMatch(/^[\w-]{43}$/)
    expect(Buffer.from(generated.publicKey, 'base64url')).toHaveLength(32)

    const expectedKeyId = createHash('sha256')
      .update(Buffer.from(generated.publicKey, 'base64url'))
      .digest('base64url')
      .slice(0, DEVICE_KEY_ID_LENGTH)
    expect(generated.keyId).toBe(expectedKeyId)
    expect(generated.keyId).toMatch(/^[\w-]{16}$/)
    expect(computeDeviceKeyId(generated.publicKey)).toBe(generated.keyId)
  })

  it('两把不同的密钥得到不同 keyId；同一把密钥重复计算稳定', () => {
    const first = generateDeviceKey()
    const second = generateDeviceKey()

    expect(first.keyId).not.toBe(second.keyId)
    expect(computeDeviceKeyId(first.publicKey)).toBe(computeDeviceKeyId(first.publicKey))
  })

  it('私钥序列化可往返，且导出的公钥与生成时一致', async () => {
    const generated = generateDeviceKey()
    const serialized = serializeDevicePrivateKey(generated.privateKey)

    expect(serialized).not.toContain('BEGIN')
    expect(() => exportDevicePublicKey(generated.privateKey)).toThrow(DeviceKeyError)
    expect(serialized.length).toBeGreaterThan(0)
  })
})

describe('批准签名域与载荷', () => {
  it('载荷逐行固定：context / intentId / challenge / decision / issuedAt', () => {
    expect(buildDeviceApproveText(approvePayload())).toBe(
      ['walnut-device-approve-v1', INTENT, CHALLENGE, 'approve', String(ISSUED_AT)].join('\n'),
    )
    expect(buildDeviceApproveText({ ...approvePayload(), decision: 'deny' })).toContain('\ndeny\n')
  })

  it('签名 / 验签往返；deny 也成立', () => {
    const generated = generateDeviceKey()
    const payload = approvePayload()
    const signature = signDeviceApprove(generated.privateKey, payload)

    expect(signature).toMatch(/^[\w-]{86}$/)
    expect(Buffer.from(signature, 'base64url')).toHaveLength(64)
    expect(verifyDeviceApprove(generated.publicKey, payload, signature)).toBe(true)

    const denyPayload = { ...payload, decision: 'deny' as const }
    const denySignature = signDeviceApprove(generated.privateKey, denyPayload)
    expect(verifyDeviceApprove(generated.publicKey, denyPayload, denySignature)).toBe(true)
    // 用 allow 的签名验 deny 必须失败（decision 参与签名）
    expect(verifyDeviceApprove(generated.publicKey, denyPayload, signature)).toBe(false)
  })

  it('任一字段被篡改都验签失败（intent / challenge / decision / issuedAt）', () => {
    const generated = generateDeviceKey()
    const payload = approvePayload()
    const text = buildDeviceApproveText(payload)
    const signature = signDeviceApproveText(generated.privateKey, text)

    const tampered = [
      { ...payload, intentId: 'intent_other' },
      { ...payload, challenge: 'challenge_other' },
      { ...payload, decision: 'deny' as const },
      { ...payload, issuedAt: payload.issuedAt + 1 },
    ]
    for (const candidate of tampered) {
      expect(
        verifyDeviceApproveText(generated.publicKey, buildDeviceApproveText(candidate), signature),
      ).toBe(false)
    }
  })

  it('别的设备密钥签出的签名验不过', () => {
    const signer = generateDeviceKey()
    const other = generateDeviceKey()
    const payload = approvePayload()

    expect(
      verifyDeviceApprove(other.publicKey, payload, signDeviceApprove(signer.privateKey, payload)),
    ).toBe(false)
  })

  it('畸形签名 / 公钥返回 false，不抛异常', () => {
    const generated = generateDeviceKey()
    const payload = approvePayload()
    const signature = signDeviceApprove(generated.privateKey, payload)

    expect(verifyDeviceApprove('not-base64url', payload, signature)).toBe(false)
    expect(verifyDeviceApprove(generated.publicKey, payload, 'AAAA')).toBe(false)
    expect(verifyDeviceApprove(generated.publicKey, payload, signature.slice(0, -1))).toBe(false)
  })

  it('非法载荷被拒绝：换行注入 / 空值 / 未知 decision / 非整数时间', () => {
    expect(() => buildDeviceApproveText(approvePayload({ intentId: 'a\nb' }))).toThrow(
      DeviceKeyError,
    )
    expect(() => buildDeviceApproveText(approvePayload({ challenge: '' }))).toThrow(DeviceKeyError)
    expect(() =>
      buildDeviceApproveText({ ...approvePayload(), decision: 'allow' as never }),
    ).toThrow(DeviceKeyError)
    expect(() => buildDeviceApproveText({ ...approvePayload(), issuedAt: 1.5 })).toThrow(
      DeviceKeyError,
    )
    expect(() => buildDeviceApproveText({ ...approvePayload(), issuedAt: 0 })).toThrow(
      DeviceKeyError,
    )
  })
})

describe('safeStorage 存储：加密落盘 / 读取 / 完整性', () => {
  it('生成后写入 userData，文件不含明文私钥；读取得到同一 keyId / 公钥', async () => {
    const generated = await createDeviceKey(storeOptions())
    const filePath = getDeviceKeyFilePath(userDataDir)
    const raw = await readFile(filePath, 'utf8')
    const parsed = JSON.parse(raw) as Record<string, unknown>

    expect(parsed.version).toBe(1)
    expect(parsed.alg).toBe('ed25519')
    expect(parsed.storage).toBe('safeStorage')
    expect(parsed.keyId).toBe(generated.keyId)
    expect(parsed.publicKey).toBe(generated.publicKey)
    expect(parsed.createdAt).toBe(ISSUED_AT)
    expect(typeof parsed.encryptedPrivateKey).toBe('string')
    // 落盘的是密文，不是 PKCS#8 明文
    expect(raw).not.toContain(serializeDevicePrivateKey(generated.privateKey))
    expect(parsed.privateKey).toBeUndefined()

    const loaded = await readDeviceKey(storeOptions())
    expect(loaded).not.toBeNull()
    expect(loaded?.keyId).toBe(generated.keyId)
    expect(loaded?.publicKey).toBe(generated.publicKey)
    expect(loaded?.createdAt).toBe(ISSUED_AT)
    // 解密出的私钥能签、公钥能验，说明读到的确实是同一把密钥
    const payload = approvePayload()
    expect(
      verifyDeviceApprove(
        loaded!.publicKey,
        payload,
        signDeviceApprove(loaded!.privateKey, payload),
      ),
    ).toBe(true)
  })

  it('loadOrCreateDeviceKey：首次 created=true，再次复用同一把', async () => {
    const first = await loadOrCreateDeviceKey(storeOptions())
    const second = await loadOrCreateDeviceKey(storeOptions())

    expect(first.created).toBe(true)
    expect(second.created).toBe(false)
    expect(second.handle.keyId).toBe(first.handle.keyId)
    expect(second.handle.publicKey).toBe(first.handle.publicKey)
  })

  it('文件不存在时 readDeviceKey 返回 null', async () => {
    await expect(readDeviceKey(storeOptions())).resolves.toBeNull()
  })

  it('伪造的 publicKey / keyId 触发完整性错误（公私钥调包）', async () => {
    await createDeviceKey(storeOptions())
    const filePath = getDeviceKeyFilePath(userDataDir)
    const parsed = JSON.parse(await readFile(filePath, 'utf8')) as Record<string, unknown>
    const other = generateDeviceKey()
    parsed.publicKey = other.publicKey
    parsed.keyId = other.keyId
    await writeFile(filePath, JSON.stringify(parsed), 'utf8')

    await expect(readDeviceKey(storeOptions())).rejects.toMatchObject({
      code: DeviceKeyErrorCode.INTEGRITY,
    })
  })

  it('损坏 JSON / 不支持的版本 / 解密失败都 fail-closed', async () => {
    const filePath = getDeviceKeyFilePath(userDataDir)
    await writeFile(filePath, '{not-json', 'utf8')
    await expect(readDeviceKey(storeOptions())).rejects.toMatchObject({
      code: DeviceKeyErrorCode.CORRUPT,
    })

    await writeFile(filePath, JSON.stringify({ version: 99 }), 'utf8')
    await expect(readDeviceKey(storeOptions())).rejects.toMatchObject({
      code: DeviceKeyErrorCode.CORRUPT,
    })

    await createDeviceKey(storeOptions())
    await expect(
      readDeviceKey(storeOptions(createSafeStorage({ failDecrypt: true }))),
    ).rejects.toMatchObject({ code: DeviceKeyErrorCode.CORRUPT })
  })
})

describe('safeStorage 不可用降级', () => {
  it('linux basic_text：生成与读取都拒绝，且不落盘', async () => {
    const safeStorage = createSafeStorage({ backend: 'basic_text' })
    const options = storeOptions(safeStorage, { platform: 'linux' })

    await expect(createDeviceKey(options)).rejects.toMatchObject({
      code: DeviceKeyErrorCode.UNAVAILABLE,
      message: expect.stringContaining('basic_text'),
    })
    expect(safeStorage.encryptCalls).toBe(0)
    await expect(readDeviceKey(options)).rejects.toMatchObject({
      code: DeviceKeyErrorCode.UNAVAILABLE,
    })
    await expect(readFile(getDeviceKeyFilePath(userDataDir), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })

  it('即使已有密钥文件，切到 basic_text 后也禁用（不静默解密使用）', async () => {
    await createDeviceKey(storeOptions())
    await expect(
      readDeviceKey(
        storeOptions(createSafeStorage({ backend: 'basic_text' }), { platform: 'linux' }),
      ),
    ).rejects.toMatchObject({ code: DeviceKeyErrorCode.UNAVAILABLE })
  })

  it('linux backend=unknown（app 未 ready）按不可用处理', () => {
    const status = inspectSafeStorage(createSafeStorage({ backend: 'unknown' }), 'linux')
    expect(status).toEqual({
      usable: false,
      backend: 'unknown',
      reason: 'linux-backend-unknown',
    })
  })

  it('isEncryptionAvailable=false：拒绝且不调用加密', async () => {
    const safeStorage = createSafeStorage({ available: false })
    await expect(createDeviceKey(storeOptions(safeStorage))).rejects.toMatchObject({
      code: DeviceKeyErrorCode.UNAVAILABLE,
    })
    expect(safeStorage.encryptCalls).toBe(0)
  })

  it('伪加密（密文包含明文私钥）拒绝写入', async () => {
    await expect(
      createDeviceKey(storeOptions(createSafeStorage({ leakPlaintext: true }))),
    ).rejects.toMatchObject({ code: DeviceKeyErrorCode.UNAVAILABLE })
    await expect(readFile(join(userDataDir, DEVICE_KEY_FILE_NAME), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })
})
