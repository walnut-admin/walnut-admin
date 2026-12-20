import type { RsaPrivateKeyHandle } from '@walnut/crypto-sdk'
import type { DeviceIdentity } from '@walnut/device-identity-sdk'
import { Buffer } from 'node:buffer'
import { createPublicKey } from 'node:crypto'
import { createDeviceIdentity } from '@walnut/device-identity-sdk'
import { describe, expect, it } from 'vitest'
import { createSessionStore, SESSION_STORAGE_KEYS } from '@/session/session'
import { createMemoryStorage } from '@/session/storage'
import {
  createMobileDeviceKeyAdapters,
  DEVICE_RSA_MODULUS_BITS,
  DEVICE_RSA_TTL_MS,
  parseStoredDeviceRsaRecord,
  serializeStoredDeviceRsaRecord,
} from './device-rsa'
import { createMobileCryptoRuntime } from './runtime'

/**
 * mobile 设备 RSA adapter（Keystore 安全槽 ↔ SDK DeviceKeyStorePort / runtime → DeviceKeyCryptoPort）：
 * 设备 RSA 生命周期由 `@walnut/device-identity-sdk` 拥有，本文件验证：
 * - 真 WebCrypto / pure-js 两模式：生成 2048/e=65537 → 安全槽持久化 → 冷启动恢复同一把 key；
 * - 损坏 / 公私钥不匹配 → 清槽重建；显式 removeLocalKey → 重新生成；
 * - 安全槽写失败 → 内存兜底（同实例可继续用；普通存储不落私钥）。
 */

const NOW = 1_760_000_000_000

function createHashlessMemoryStore() {
  const storage = createMemoryStorage()
  const store = createSessionStore(storage)
  store.setDeviceId(`d1_${'a'.repeat(32)}`)
  return { store, storage }
}

function createTestIdentity(
  store: ReturnType<typeof createSessionStore>,
  runtime: Awaited<ReturnType<typeof createMobileCryptoRuntime>>,
): DeviceIdentity<RsaPrivateKeyHandle> {
  const adapters = createMobileDeviceKeyAdapters({ store, runtime })
  const unused = async (): Promise<never> => {
    throw new Error('[test] transport is not used by key lifecycle tests')
  }
  return createDeviceIdentity<RsaPrivateKeyHandle>({
    deviceId: {
      read: () => store.getDeviceId() || null,
      write: (deviceId) => store.setDeviceId(deviceId),
      clear: () => store.setDeviceId(''),
      register: unused,
    },
    keyStore: adapters.keyStore,
    keyCrypto: adapters.keyCrypto,
    transport: { challenge: unused, initial: unused, aesKey: unused, reset: unused },
    clock: { now: () => NOW },
  })
}

describe('设备 RSA 记录格式 / 解析（fail-closed）', () => {
  it('parse：拒绝 null / 坏 JSON / 错版本 / 非 PEM / 过短 / 公私钥错位', () => {
    expect(parseStoredDeviceRsaRecord(null)).toBeNull()
    expect(parseStoredDeviceRsaRecord('')).toBeNull()
    expect(parseStoredDeviceRsaRecord('{bad')).toBeNull()
    expect(parseStoredDeviceRsaRecord('[]')).toBeNull()
    expect(
      parseStoredDeviceRsaRecord(
        JSON.stringify({
          v: 2,
          publicKeyPem: '-----BEGIN PUBLIC KEY-----\nA\n-----END PUBLIC KEY-----',
          privateKeyPem: '-----BEGIN PRIVATE KEY-----\nB\n-----END PRIVATE KEY-----',
          createdAt: 1,
        }),
      ),
    ).toBeNull()
    expect(
      parseStoredDeviceRsaRecord(
        JSON.stringify({
          v: 1,
          publicKeyPem: `-----BEGIN PUBLIC KEY-----\n${'A'.repeat(400)}\n-----END PUBLIC KEY-----`,
          privateKeyPem: 'not-a-private-key',
          createdAt: 1,
        }),
      ),
    ).toBeNull()
    expect(
      parseStoredDeviceRsaRecord(
        JSON.stringify({
          v: 1,
          publicKeyPem: `-----BEGIN PUBLIC KEY-----\n${'A'.repeat(400)}\n-----END PUBLIC KEY-----`,
          privateKeyPem: `-----BEGIN PRIVATE KEY-----\n${'A'.repeat(
            900,
          )}\n-----END PRIVATE KEY-----\n-----BEGIN PUBLIC KEY-----`,
          createdAt: 1,
        }),
      ),
    ).toBeNull()
  })
})

describe.each(['webcrypto', 'pure-js'] as const)(
  '设备 RSA keypair（%s 模式，Keystore 包裹安全槽）',
  (mode) => {
    it('生成 2048/e=65537 → 落安全槽 → 冷启动恢复同一把 key；clearauth 不清', async () => {
      const runtime = await createMobileCryptoRuntime({ mode })
      const { store, storage } = createHashlessMemoryStore()
      const identity = createTestIdentity(store, runtime)

      expect(identity.peekKeyInfo()).toBeNull()
      const first = await identity.ensureKeyPair()
      expect(first.expired).toBe(false)
      expect(first.publicKeyPem).toContain('-----BEGIN PUBLIC KEY-----')
      expect(first.publicKeyPem).not.toContain('PRIVATE KEY')
      expect(identity.peekKeyInfo()?.publicKeyPem).toBe(first.publicKeyPem)
      expect(first.createdAt).toBe(NOW)
      expect(first.expiresAt).toBe(NOW + DEVICE_RSA_TTL_MS)

      const parsedKey = createPublicKey(first.publicKeyPem)
      const details = parsedKey.asymmetricKeyDetails
      expect(details?.modulusLength).toBe(DEVICE_RSA_MODULUS_BITS)
      expect(details?.publicExponent).toBe(65_537n)

      // 私钥记录在安全槽（Keystore 包裹的 JSON 文本）；不是普通 localStorage 分键。
      const rawRecord = store.getDeviceRsaKey()
      expect(rawRecord).toContain('BEGIN PRIVATE KEY')
      expect(rawRecord).toContain('BEGIN PUBLIC KEY')
      const parsed = parseStoredDeviceRsaRecord(rawRecord)
      expect(parsed?.v).toBe(1)
      expect(parsed?.createdAt).toBe(NOW)

      // 模拟冷启动：同一底层存储重建 store + identity → 恢复同一公钥，PKCS8 私钥可解开新 challenge。
      const coldStore = createSessionStore(storage)
      const coldIdentity = createTestIdentity(coldStore, runtime)
      const restored = await coldIdentity.ensureKeyPair()
      expect(restored.publicKeyPem).toBe(first.publicKeyPem)
      expect(restored.createdAt).toBe(first.createdAt)

      const challenge = new TextEncoder().encode('device-rsa-challenge-nonce')
      const cipher = await runtime.provider.encryptOaep({
        publicKey: first.publicKeyPem,
        plaintext: challenge,
      })
      const firstPrivate = identity.getActivePrivateKey()
      const restoredPrivate = coldIdentity.getActivePrivateKey()
      expect(firstPrivate).not.toBeNull()
      expect(restoredPrivate).not.toBeNull()
      const plain = await runtime.decryptOaep(firstPrivate!, cipher)
      expect(Buffer.from(plain).toString('utf8')).toBe('device-rsa-challenge-nonce')
      const plain2 = await runtime.decryptOaep(restoredPrivate!, cipher)
      expect(Buffer.from(plain2).toString('utf8')).toBe('device-rsa-challenge-nonce')

      // 会话边界（clearAuthSession）不清设备密钥。
      store.clearAuthSession()
      expect(store.getDeviceRsaKey()).toBe(rawRecord)
    }, 60_000)

    it('损坏记录 / 公私钥不匹配 → 清槽并重新生成（新公钥，仍写安全槽）', async () => {
      const runtime = await createMobileCryptoRuntime({ mode })
      const { store } = createHashlessMemoryStore()

      // 坏 JSON → adapter 清槽返回 null → SDK 重新生成。
      store.setDeviceRsaKey('{bad rsa record')
      const identityA = createTestIdentity(store, runtime)
      const freshA = await identityA.ensureKeyPair()
      expect(parseStoredDeviceRsaRecord(store.getDeviceRsaKey())?.publicKeyPem).toBe(
        freshA.publicKeyPem,
      )

      // 公私钥不匹配：把另一把 key 的公钥塞进当前记录 → OAEP 自检失败 → 清槽重新生成。
      const other = await runtime.generateDeviceKeyPair()
      const tampered = {
        v: 1 as const,
        publicKeyPem: other.publicKeyPem,
        privateKeyPem: parseStoredDeviceRsaRecord(store.getDeviceRsaKey())!.privateKeyPem,
        createdAt: 1,
      }
      store.setDeviceRsaKey(serializeStoredDeviceRsaRecord(tampered))

      const identityB = createTestIdentity(store, runtime)
      const freshB = await identityB.ensureKeyPair()
      expect(freshB.publicKeyPem).not.toBe(other.publicKeyPem)
      expect(freshB.publicKeyPem).not.toBe(freshA.publicKeyPem)
      expect(identityB.peekKeyInfo()?.publicKeyPem).toBe(freshB.publicKeyPem)
    }, 60_000)

    it('显式 removeLocalKey：清安全槽 + 内存缓存；下次 ensure 重新生成；旧 key 不再恢复', async () => {
      const runtime = await createMobileCryptoRuntime({ mode })
      const { store } = createHashlessMemoryStore()
      const identity = createTestIdentity(store, runtime)

      const first = await identity.ensureKeyPair()
      await identity.removeLocalKey()
      expect(store.getDeviceRsaKey()).toBeNull()
      expect(identity.peekKeyInfo()).toBeNull()
      expect(identity.getActivePrivateKey()).toBeNull()

      const second = await identity.ensureKeyPair()
      expect(second.publicKeyPem).not.toBe(first.publicKeyPem)
      expect(parseStoredDeviceRsaRecord(store.getDeviceRsaKey())?.publicKeyPem).toBe(
        second.publicKeyPem,
      )
    }, 60_000)

    it('安全槽写失败 → 内存兜底：本次会话可继续用同一把 key；普通存储不落私钥', async () => {
      const runtime = await createMobileCryptoRuntime({ mode })
      const storage = createMemoryStorage()
      const store = createSessionStore({
        getItem: (key) => storage.getItem(key),
        setItem: (key, value) => {
          // 模拟安全存储写失败：除 DEVICE_RSA_KEY 外正常写；device RSA 返回 false（内存兜底）。
          if (key === SESSION_STORAGE_KEYS.DEVICE_RSA_KEY) return false
          return storage.setItem(key, value)
        },
        removeItem: (key) => storage.removeItem(key),
      })
      const identity = createTestIdentity(store, runtime)
      const first = await identity.ensureKeyPair()
      expect(first.publicKeyPem).toContain('BEGIN PUBLIC KEY')
      // 内存兜底：同一 store / identity 后续 ensure 仍复用同一把 key（SDK 再次 load 走内存记录）。
      expect(store.getDeviceRsaKey()).toContain('BEGIN PRIVATE KEY')
      expect(storage.getItem(SESSION_STORAGE_KEYS.DEVICE_RSA_KEY)).toBeNull()
      const again = await identity.ensureKeyPair()
      expect(again.publicKeyPem).toBe(first.publicKeyPem)
      expect(identity.peekKeyInfo()?.publicKeyPem).toBe(first.publicKeyPem)
    }, 60_000)
  },
)
