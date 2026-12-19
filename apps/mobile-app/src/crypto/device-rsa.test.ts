import { Buffer } from 'node:buffer'
import { createPublicKey } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { createSessionStore, SESSION_STORAGE_KEYS } from '@/session/session'
import { createMemoryStorage } from '@/session/storage'
import {
  createDeviceRsaManager,
  DEVICE_RSA_MODULUS_BITS,
  parseStoredDeviceRsaRecord,
  serializeStoredDeviceRsaRecord,
} from './device-rsa'
import { createMobileCryptoRuntime } from './runtime'

function createHashlessMemoryStore() {
  const storage = createMemoryStorage()
  const store = createSessionStore(storage)
  store.setDeviceId(`d1_${'a'.repeat(32)}`)
  return { store, storage }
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
    it('生成 2048/e=65537 → 落安全槽 → 新 manager 冷启动恢复同一把 key（restored=true）；clearauth 不清', async () => {
      const runtime = await createMobileCryptoRuntime({ mode })
      const { store, storage } = createHashlessMemoryStore()
      const manager = createDeviceRsaManager({ store, runtime, now: () => 1_760_000_000_000 })

      expect(manager.peekIdentity()).toBeNull()
      const first = await manager.ensureIdentity()
      expect(first.restored).toBe(false)
      expect(first.persisted).toBe(true)
      expect(first.publicKeyPem).toContain('-----BEGIN PUBLIC KEY-----')
      expect(first.publicKeyPem).not.toContain('PRIVATE KEY')
      expect(manager.peekIdentity()?.publicKeyPem).toBe(first.publicKeyPem)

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
      expect(parsed?.createdAt).toBe(1_760_000_000_000)

      // 模拟冷启动：同一底层存储重建 store + manager → 恢复同一公钥，PKCS8 私钥可解开新 challenge。
      const coldStore = createSessionStore(storage)
      const manager2 = createDeviceRsaManager({ store: coldStore, runtime })
      const restored = await manager2.ensureIdentity()
      expect(restored.restored).toBe(true)
      expect(restored.publicKeyPem).toBe(first.publicKeyPem)
      expect(restored.createdAt).toBe(first.createdAt)

      // 私钥 handle 等效：用公钥加密 → 任一 manager 的私钥均可解密。
      const challenge = new TextEncoder().encode('device-rsa-challenge-nonce')
      const cipher = await runtime.provider.encryptOaep({
        publicKey: restored.publicKeyPem,
        plaintext: challenge,
      })
      const plain = await runtime.decryptOaep(first.privateKey, cipher)
      expect(Buffer.from(plain).toString('utf8')).toBe('device-rsa-challenge-nonce')
      const plain2 = await runtime.decryptOaep(restored.privateKey, cipher)
      expect(Buffer.from(plain2).toString('utf8')).toBe('device-rsa-challenge-nonce')

      // 会话边界（clearAuthSession）不清设备密钥。
      store.clearAuthSession()
      expect(store.getDeviceRsaKey()).toBe(rawRecord)
    })

    it('损坏记录 / 公私钥不匹配 → 重新生成（restored=false，新公钥，仍写安全槽）', async () => {
      const runtime = await createMobileCryptoRuntime({ mode })
      const { store } = createHashlessMemoryStore()

      // 坏 JSON
      store.setDeviceRsaKey('{bad rsa record')
      const managerA = createDeviceRsaManager({ store, runtime })
      const freshA = await managerA.ensureIdentity()
      expect(freshA.restored).toBe(false)
      expect(freshA.persisted).toBe(true)
      expect(parseStoredDeviceRsaRecord(store.getDeviceRsaKey())?.publicKeyPem).toBe(
        freshA.publicKeyPem,
      )

      // 公私钥不匹配：把另一把 key 的公钥塞进当前记录 → OAEP 自检失败 → 重新生成。
      const other = await runtime.generateDeviceKeyPair()
      const tampered = {
        v: 1 as const,
        publicKeyPem: other.publicKeyPem,
        privateKeyPem: parseStoredDeviceRsaRecord(store.getDeviceRsaKey())!.privateKeyPem,
        createdAt: 1,
      }
      store.setDeviceRsaKey(serializeStoredDeviceRsaRecord(tampered))

      const managerB = createDeviceRsaManager({ store, runtime })
      const freshB = await managerB.ensureIdentity()
      expect(freshB.restored).toBe(false)
      expect(freshB.publicKeyPem).not.toBe(other.publicKeyPem)
      expect(freshB.publicKeyPem).not.toBe(freshA.publicKeyPem)
      expect(managerB.peekIdentity()?.publicKeyPem).toBe(freshB.publicKeyPem)
    })

    it('显式 resetIdentity：清安全槽 + 内存缓存；下次 ensure 重新生成；旧 key 不再恢复', async () => {
      const runtime = await createMobileCryptoRuntime({ mode })
      const { store } = createHashlessMemoryStore()
      const manager = createDeviceRsaManager({ store, runtime })

      const first = await manager.ensureIdentity()
      await manager.resetIdentity()
      expect(store.getDeviceRsaKey()).toBeNull()
      expect(manager.peekIdentity()).toBeNull()

      const second = await manager.ensureIdentity()
      expect(second.restored).toBe(false)
      expect(second.publicKeyPem).not.toBe(first.publicKeyPem)
      expect(parseStoredDeviceRsaRecord(store.getDeviceRsaKey())?.publicKeyPem).toBe(
        second.publicKeyPem,
      )
    })

    it('安全槽写失败（仅内存态）→ persisted=false，但本次身份仍可用于握手；不写普通存储', async () => {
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
      const manager = createDeviceRsaManager({ store, runtime })
      const identity = await manager.ensureIdentity()
      expect(identity.persisted).toBe(false)
      expect(identity.publicKeyPem).toContain('BEGIN PUBLIC KEY')
      // 内存兜底：同一 store / manager 可用；普通存储里没有私钥明文。
      expect(store.getDeviceRsaKey()).toContain('BEGIN PRIVATE KEY')
      expect(storage.getItem(SESSION_STORAGE_KEYS.DEVICE_RSA_KEY)).toBeNull()
      expect(manager.peekIdentity()?.publicKeyPem).toBe(identity.publicKeyPem)
    })
  },
)
