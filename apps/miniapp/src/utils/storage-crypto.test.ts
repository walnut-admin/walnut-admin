import type { KeyValueStorage } from './storage'
import type { VaultHost } from './storage-crypto'
import { openRecord, parseRecord, sealRecord } from '@walnut/storage-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { aesGcmEncrypt, aesGcmOpenParts, aesGcmSealParts } from './aes-gcm'
import {
  createEncryptedStorage,
  createStorageVault,
  createWxVaultHost,
  ENCRYPTED_VALUE_PREFIX,
  STORAGE_NAMESPACE,
  VAULT_KEY_FILE_NAME,
  VAULT_KEYRING_FILE_NAME,
} from './storage-crypto'

const ACCESS_KEY = 'WALNUT_MINI_ACCESS_TOKEN'
const SIGN_KEY = 'WALNUT_MINI_SIGN_KEY'
const REFRESH_KEY = 'WALNUT_MINI_REFRESH_TOKEN'
const LEGACY_KEY = Uint8Array.from({ length: 32 }, (_, index) => index + 1)
const LEGACY_KEY_HEX = Array.from(LEGACY_KEY, (byte) => byte.toString(16).padStart(2, '0')).join('')
const IV_A = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
const IV_B = Uint8Array.from([12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1])

function hexBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2)
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16)
  }
  return bytes
}

function v1Value(plain: string, key: Uint8Array = LEGACY_KEY, iv: Uint8Array = IV_A): string {
  return `${ENCRYPTED_VALUE_PREFIX}${aesGcmEncrypt(key, plain, iv)}`
}

function createMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial))
  let failWrites = false
  let tamperNextWrite = false
  let failRemove = false
  const storage: KeyValueStorage = {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      if (failWrites) return false
      if (tamperNextWrite) {
        tamperNextWrite = false
        map.set(key, `${value}#tampered`)
        return true
      }
      map.set(key, value)
      return true
    },
    removeItem: (key) => {
      if (failRemove) return
      map.delete(key)
    },
  }
  return {
    map,
    storage,
    failWrites: (value: boolean) => {
      failWrites = value
    },
    tamperNextWrite: () => {
      tamperNextWrite = true
    },
    failRemove: (value: boolean) => {
      failRemove = value
    },
  }
}

interface HostControls {
  keyring: string | null
  keyHex: string | null
  failRandom: boolean
  failKeyringWrite: boolean
  failKeyringRead: boolean
  randomCalls: number[]
  keyringWrites: number
}

function createFakeHost(
  options: {
    keyring?: string | null
    keyHex?: string | null
    failRandom?: boolean
    failKeyringWrite?: boolean
    failKeyringRead?: boolean
    seed?: number
  } = {},
) {
  let seed = options.seed ?? 7
  const controls: HostControls = {
    keyring: options.keyring ?? null,
    keyHex: options.keyHex ?? null,
    failRandom: options.failRandom ?? false,
    failKeyringWrite: options.failKeyringWrite ?? false,
    failKeyringRead: options.failKeyringRead ?? false,
    randomCalls: [],
    keyringWrites: 0,
  }
  const host: VaultHost = {
    readKeyHex: () => controls.keyHex,
    writeKeyHex: (hex) => {
      controls.keyHex = hex
      return true
    },
    readKeyring: () => {
      if (controls.failKeyringRead) throw new Error('io read failure')
      return controls.keyring
    },
    writeKeyring: (json) => {
      if (controls.failKeyringWrite) return false
      controls.keyringWrites += 1
      controls.keyring = json
      return true
    },
    randomBytes: async (length) => {
      controls.randomCalls.push(length)
      if (controls.failRandom) return null
      const bytes = new Uint8Array(length)
      for (let index = 0; index < length; index += 1) {
        bytes[index] = ((seed * 131 + index * 17 + (seed >>> 3)) & 0xff) as number
      }
      seed += 1
      return bytes
    },
  }
  return { host, controls }
}

function keyringFromHost(controls: HostControls) {
  const parsed = JSON.parse(controls.keyring ?? '{}') as {
    revision: number
    currentKid: string
    nextGeneration: number
    keys: Array<{ kid: string; generation: number; createdAt: number; keyHex: string }>
  }
  return parsed
}

async function preparedVault(
  initial: Record<string, string> = {},
  hostOptions: Parameters<typeof createFakeHost>[0] = {},
) {
  const mem = createMemoryStorage(initial)
  const fake = createFakeHost(hostOptions)
  const vault = createStorageVault(fake.host)
  await expect(vault.prepare()).resolves.toBe(true)
  const encrypted = createEncryptedStorage(mem.storage, vault)
  return { mem, fake, vault, encrypted }
}

/** 测试用纯 JS CryptoProvider（把 crypto-sdk 的 WebCrypto 调用映射到小程序 AES-GCM）。 */
function createJsCryptoProvider() {
  const rawKeys = new WeakMap<object, Uint8Array>()
  let counter = 1
  const subtle = {
    importKey: async (_format: string, keyData: Uint8Array): Promise<object> => {
      const key = {
        type: 'secret',
        algorithm: { name: 'AES-GCM', length: 256 },
        usages: ['encrypt', 'decrypt'],
      }
      rawKeys.set(key, Uint8Array.from(keyData))
      return key
    },
    encrypt: async (
      params: { iv: Uint8Array; additionalData?: Uint8Array },
      key: object,
      plaintext: Uint8Array,
    ) => {
      const raw = rawKeys.get(key)
      if (raw === undefined) throw new Error('unknown key')
      const text = String.fromCharCode(...plaintext)
      const parts = aesGcmSealParts(
        raw,
        text,
        params.iv,
        params.additionalData ?? new Uint8Array(0),
      )
      const combined = new Uint8Array(parts.ct.length + parts.tag.length)
      combined.set(parts.ct)
      combined.set(parts.tag, parts.ct.length)
      return combined
    },
    decrypt: async (
      params: { iv: Uint8Array; additionalData?: Uint8Array },
      key: object,
      ciphertext: Uint8Array,
    ) => {
      const raw = rawKeys.get(key)
      if (raw === undefined) throw new Error('unknown key')
      const ct = ciphertext.slice(0, ciphertext.length - 16)
      const tag = ciphertext.slice(ciphertext.length - 16)
      const plain = aesGcmOpenParts(
        raw,
        { iv: params.iv, ct, tag },
        params.additionalData ?? new Uint8Array(0),
      )
      if (plain === null) throw new Error('bad tag')
      return Uint8Array.from(plain, (char) => char.charCodeAt(0))
    },
  }
  return {
    subtle,
    getRandomValues: <T extends Uint8Array>(array: T): T => {
      for (let index = 0; index < array.length; index += 1) {
        array[index] = (counter * 29 + index * 13) & 0xff
      }
      counter += 1
      return array
    },
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('createStorageVault：storage-sdk v2 记录 + keyring + AAD', () => {
  it('首次 prepare 生成 keyring 文件（raw 32B key），新写为 v2 记录；密文不回显明文', async () => {
    const { fake, vault } = await preparedVault()

    expect(fake.controls.keyHex).toBeNull()
    const ring = keyringFromHost(fake.controls)
    expect(ring.revision).toBe(1)
    expect(ring.currentKid).toMatch(/^k1-[0-9a-f]{16}$/)
    expect(ring.nextGeneration).toBe(2)
    expect(ring.keys).toHaveLength(1)
    expect(ring.keys[0]?.keyHex).toMatch(/^[0-9a-f]{64}$/)
    expect(fake.controls.keyringWrites).toBe(1)

    const record = vault.encrypt(ACCESS_KEY, '{"accessToken":"at-1","sessionKey":""}') ?? ''
    expect(record.startsWith('walnut-storage:v2:')).toBe(true)
    expect(record).not.toContain('at-1')
    expect(parseRecord(record).kid).toBe(ring.currentKid)
    expect(parseRecord(record).ns).toBe(STORAGE_NAMESPACE)
    expect(vault.currentKid()).toBe(ring.currentKid)
  })

  it('v2 记录字段 / AAD 绑定：parseRecord 可解、两次 IV 不同、明文不在密文里', async () => {
    const { mem, vault } = await preparedVault()
    const plain = '{"accessToken":"at-secret","sessionKey":""}'
    const first = vault.encrypt(ACCESS_KEY, plain)
    const second = vault.encrypt(ACCESS_KEY, plain)
    expect(first).not.toBeNull()
    expect(second).not.toBeNull()
    expect(first).not.toBe(second)
    expect(first).not.toContain('at-secret')
    expect(first?.startsWith('walnut-storage:v2:')).toBe(true)

    const record = parseRecord(first ?? '')
    expect(record.v).toBe(2)
    expect(record.alg).toBe('AES-256-GCM')
    expect(record.ns).toBe(STORAGE_NAMESPACE)
    expect(record.kid).toBe(vault.currentKid())
    expect(record.exp).toBeNull()
    expect(record.iv.length).toBeGreaterThan(0)
    expect(record.ct.length).toBeGreaterThan(0)
    expect(vault.decrypt(ACCESS_KEY, first ?? '')).toBe(plain)
    expect(vault.decrypt(ACCESS_KEY, second ?? '')).toBe(plain)

    // 记录搬到别的存储键（AAD recordKey 不同）⇒ 拒绝。
    mem.map.set(REFRESH_KEY, first ?? '')
    expect(vault.decrypt(REFRESH_KEY, first ?? '')).toBeNull()
    expect(vault.decrypt(ACCESS_KEY, first ?? '')).toBe(plain)
  })

  it('冷启动：同步解密只需 keyring 文件；写需 prepare 预取随机池；prepare 幂等', async () => {
    const fake = createFakeHost()
    const first = createStorageVault(fake.host)
    await expect(first.prepare()).resolves.toBe(true)
    const encoded = first.encrypt(ACCESS_KEY, 'cold-start-secret') ?? ''
    expect(encoded).not.toBe('')

    const second = createStorageVault(fake.host)
    // 未 prepare（随机池为空）也能同步读。
    expect(second.decrypt(ACCESS_KEY, encoded)).toBe('cold-start-secret')
    expect(second.encrypt(ACCESS_KEY, 'x')).toBeNull()

    const beforeWrites = fake.controls.keyringWrites
    const beforeRandom = fake.controls.randomCalls.length
    await expect(second.prepare()).resolves.toBe(true)
    await expect(second.prepare()).resolves.toBe(true)
    expect(fake.controls.keyringWrites).toBe(beforeWrites)
    expect(fake.controls.randomCalls.length).toBe(beforeRandom + 1)
    expect(second.decrypt(ACCESS_KEY, encoded)).toBe('cold-start-secret')
    expect(second.encrypt(ACCESS_KEY, 'second-vault')).not.toBeNull()
  })

  it('keyring 文件损坏 / 写入失败 / 读失败 ⇒ prepare false，不覆盖坏状态', async () => {
    const corrupt = createFakeHost({ keyring: '{"v":1,"revision":' })
    const corruptVault = createStorageVault(corrupt.host)
    await expect(corruptVault.prepare()).resolves.toBe(false)
    expect(corrupt.controls.keyring).toBe('{"v":1,"revision":')
    expect(corrupt.controls.keyringWrites).toBe(0)
    expect(corruptVault.encrypt(ACCESS_KEY, 'x')).toBeNull()

    const noWrite = createFakeHost({ failKeyringWrite: true })
    await expect(createStorageVault(noWrite.host).prepare()).resolves.toBe(false)
    expect(noWrite.controls.keyring).toBeNull()

    const unreadable = createFakeHost({ failKeyringRead: true })
    await expect(createStorageVault(unreadable.host).prepare()).resolves.toBe(false)
    expect(unreadable.controls.keyringWrites).toBe(0)

    const badKey = createFakeHost({
      keyring: JSON.stringify({
        v: 1,
        revision: 1,
        currentKid: 'k1-0011223344556677',
        nextGeneration: 2,
        keys: [
          {
            kid: 'k1-0011223344556677',
            generation: 1,
            createdAt: 1,
            keyHex: 'zz'.repeat(32),
          },
        ],
      }),
    })
    await expect(createStorageVault(badKey.host).prepare()).resolves.toBe(false)
    expect(badKey.controls.keyringWrites).toBe(0)
  })

  it('旧 v1 key 文件损坏 ⇒ fail-closed（不重新生成 key、不覆盖旧值）', async () => {
    const mem = createMemoryStorage({ [ACCESS_KEY]: v1Value('legacy-secret') })
    const fake = createFakeHost({ keyHex: 'zz-not-hex' })
    const vault = createStorageVault(fake.host)
    await expect(vault.prepare()).resolves.toBe(false)
    expect(fake.controls.keyring).toBeNull()
    expect(fake.controls.keyHex).toBe('zz-not-hex')
    expect(createEncryptedStorage(mem.storage, vault).getItem(ACCESS_KEY)).toBeNull()
    expect(mem.map.get(ACCESS_KEY)).toBe(v1Value('legacy-secret'))
  })

  it('新装随机源不可用 ⇒ prepare false；不写 keyring、不落明文', async () => {
    const fake = createFakeHost({ failRandom: true })
    const vault = createStorageVault(fake.host)
    await expect(vault.prepare()).resolves.toBe(false)
    expect(fake.controls.keyring).toBeNull()
    expect(vault.encrypt(ACCESS_KEY, 'x')).toBeNull()

    const mem = createMemoryStorage({ [ACCESS_KEY]: 'legacy-plain' })
    const encrypted = createEncryptedStorage(mem.storage, vault)
    expect(encrypted.getItem(ACCESS_KEY)).toBeNull()
    expect(mem.map.get(ACCESS_KEY)).toBe('legacy-plain')
    expect(encrypted.setItem(ACCESS_KEY, 'new-secret')).toBe(false)
    expect(mem.map.get(ACCESS_KEY)).toBe('legacy-plain')
  })

  it('rotate：新写切到新 kid，旧记录仍可双读；keyring 保留两代', async () => {
    const { fake, vault } = await preparedVault()
    const oldKid = vault.currentKid()
    const oldRecord = vault.encrypt(ACCESS_KEY, 'old-kid-secret') ?? ''
    const oldRaw = parseRecord(oldRecord)

    await expect(vault.rotate()).resolves.toBe(true)
    const newKid = vault.currentKid()
    expect(newKid).not.toBe(oldKid)
    expect(newKid).toMatch(/^k2-[0-9a-f]{16}$/)

    const ring = keyringFromHost(fake.controls)
    expect(ring.revision).toBe(2)
    expect(ring.keys).toHaveLength(2)
    expect(ring.currentKid).toBe(newKid)
    expect(ring.nextGeneration).toBe(3)

    // 旧记录（kid k1）仍可读；新写使用 k2。
    expect(oldRaw.kid).toBe(oldKid)
    expect(vault.decrypt(ACCESS_KEY, oldRecord)).toBe('old-kid-secret')
    const newRecord = vault.encrypt(ACCESS_KEY, 'new-kid-secret') ?? ''
    expect(parseRecord(newRecord).kid).toBe(newKid)
    expect(vault.decrypt(ACCESS_KEY, newRecord)).toBe('new-kid-secret')

    // 冷启动新实例也能双读。
    const cold = createStorageVault(fake.host)
    expect(cold.decrypt(ACCESS_KEY, oldRecord)).toBe('old-kid-secret')
    expect(cold.decrypt(ACCESS_KEY, newRecord)).toBe('new-kid-secret')
  })

  it('并发 prepare 只生成一把 key / 只写一次 keyring；多实例首启收敛同一把', async () => {
    const fake = createFakeHost()
    const vault = createStorageVault(fake.host)
    const [first, second] = await Promise.all([vault.prepare(), vault.prepare()])
    expect(first).toBe(true)
    expect(second).toBe(true)
    expect(fake.controls.keyringWrites).toBe(1)
    const ring = keyringFromHost(fake.controls)
    expect(ring.keys).toHaveLength(1)
    const keyGenerations = fake.controls.randomCalls.filter((length) => length === 32)
    expect(keyGenerations).toHaveLength(1)

    // 第二个 vault（模拟另一个 chunk / 实例）：读到同一 keyring，不覆盖。
    const otherFake = createFakeHost({ keyring: fake.controls.keyring })
    const other = createStorageVault(otherFake.host)
    await expect(other.prepare()).resolves.toBe(true)
    expect(other.currentKid()).toBe(vault.currentKid())
    expect(otherFake.controls.keyringWrites).toBe(0)
    const record = vault.encrypt(ACCESS_KEY, 'shared') ?? ''
    expect(other.decrypt(ACCESS_KEY, record)).toBe('shared')
  })

  it('与 storage-sdk 异步 sealRecord/openRecord 互操作（纯 JS CryptoProvider + raw key）', async () => {
    const { fake, vault } = await preparedVault()
    const ring = keyringFromHost(fake.controls)
    const rawKey = hexBytes(ring.keys[0]?.keyHex ?? '')
    const provider = createJsCryptoProvider() as unknown as NonNullable<
      Parameters<typeof sealRecord>[0]['crypto']
    >

    const sealed = await sealRecord({
      key: rawKey,
      kid: ring.currentKid,
      namespace: STORAGE_NAMESPACE,
      recordKey: ACCESS_KEY,
      plaintext: 'sealed-by-storage-sdk',
      crypto: provider,
    })
    expect(sealed.startsWith('walnut-storage:v2:')).toBe(true)
    // storage-sdk 产出的记录 → 小程序同步 vault 可解（AAD / 格式逐字节一致）。
    expect(vault.decrypt(ACCESS_KEY, sealed)).toBe('sealed-by-storage-sdk')
    // 小程序 vault 产出的记录 → storage-sdk openRecord 可解。
    const ours = vault.encrypt(REFRESH_KEY, 'sealed-by-miniapp') ?? ''
    await expect(
      openRecord({
        encoded: ours,
        namespace: STORAGE_NAMESPACE,
        recordKey: REFRESH_KEY,
        key: rawKey,
        crypto: provider,
      }),
    ).resolves.toBe('sealed-by-miniapp')
    // 换 recordKey 在 storage-sdk 侧也解不开，证明 AAD 互认。
    await expect(
      openRecord({
        encoded: ours,
        namespace: STORAGE_NAMESPACE,
        recordKey: ACCESS_KEY,
        key: rawKey,
        crypto: provider,
      }),
    ).rejects.toMatchObject({ code: 'corrupt' })
  })
})

describe('createStorageVault：旧 v1 双读与迁移', () => {
  it('旧安装（keyHex + v1 值）：prepare 把旧 key 迁入 keyring；读取即迁移为 v2', async () => {
    const legacyRaw = v1Value('{"accessToken":"at-old"}')
    const mem = createMemoryStorage({ [ACCESS_KEY]: legacyRaw })
    const fake = createFakeHost({ keyHex: LEGACY_KEY_HEX })
    const vault = createStorageVault(fake.host)
    const encrypted = createEncryptedStorage(mem.storage, vault)

    // 未 prepare：旧 key 文件可同步解 v1（冷启动可读），但随机池未预热 → 暂不能迁移，旧值保留。
    expect(encrypted.getItem(ACCESS_KEY)).toBe('{"accessToken":"at-old"}')
    expect(mem.map.get(ACCESS_KEY)).toBe(legacyRaw)

    await expect(vault.prepare()).resolves.toBe(true)
    const ring = keyringFromHost(fake.controls)
    expect(ring.keys).toHaveLength(1)
    expect(ring.keys[0]?.generation).toBe(1)
    expect(ring.keys[0]?.keyHex).toBe(LEGACY_KEY_HEX) // 不换 key，旧 v1 继续可读
    expect(fake.controls.keyHex).toBe(LEGACY_KEY_HEX) // 旧 key 文件只读保留

    expect(encrypted.getItem(ACCESS_KEY)).toBe('{"accessToken":"at-old"}')
    const migrated = mem.map.get(ACCESS_KEY) ?? ''
    expect(migrated.startsWith('walnut-storage:v2:')).toBe(true)
    expect(migrated).not.toContain('at-old')
    expect(parseRecord(migrated).kid).toBe(ring.currentKid)
    expect(vault.decrypt(ACCESS_KEY, migrated)).toBe('{"accessToken":"at-old"}')

    // 冷启动新实例仍可读 v2 与新写入。
    const cold = createStorageVault(fake.host)
    await expect(cold.prepare()).resolves.toBe(true)
    expect(createEncryptedStorage(mem.storage, cold).getItem(ACCESS_KEY)).toBe(
      '{"accessToken":"at-old"}',
    )
  })

  it('v1→v2 迁移写失败：本次仍返回已解密值，旧 v1 保留；下次重试成功', async () => {
    const legacyRaw = v1Value('{"accessToken":"at-retry"}')
    const mem = createMemoryStorage({ [ACCESS_KEY]: legacyRaw })
    const fake = createFakeHost({ keyHex: LEGACY_KEY_HEX })
    const vault = createStorageVault(fake.host)
    await expect(vault.prepare()).resolves.toBe(true)
    const encrypted = createEncryptedStorage(mem.storage, vault)

    mem.failWrites(true)
    expect(encrypted.getItem(ACCESS_KEY)).toBe('{"accessToken":"at-retry"}')
    expect(mem.map.get(ACCESS_KEY)).toBe(legacyRaw)

    mem.failWrites(false)
    expect(encrypted.getItem(ACCESS_KEY)).toBe('{"accessToken":"at-retry"}')
    expect(mem.map.get(ACCESS_KEY)?.startsWith('walnut-storage:v2:')).toBe(true)
  })

  it('崩溃点恢复：keyring 已写但旧 key 文件仍在 / 旧 v1 值未迁 → 仍可读并迁移', async () => {
    const legacyRaw = v1Value('{"accessToken":"at-crash"}')
    const mem = createMemoryStorage({
      [ACCESS_KEY]: legacyRaw,
      [REFRESH_KEY]: v1Value('rt-crash', LEGACY_KEY, IV_B),
    })
    const first = createFakeHost({ keyHex: LEGACY_KEY_HEX })
    await expect(createStorageVault(first.host).prepare()).resolves.toBe(true)
    const keyring = first.controls.keyring

    // 模拟「keyring 已落盘、记录仍是 v1」的重启现场。
    const fake = createFakeHost({ keyHex: LEGACY_KEY_HEX, keyring })
    const vault = createStorageVault(fake.host)
    await expect(vault.prepare()).resolves.toBe(true)
    expect(keyringFromHost(fake.controls).currentKid).toBe(
      keyringFromHost(first.controls).currentKid,
    )
    const encrypted = createEncryptedStorage(mem.storage, vault)
    expect(encrypted.getItem(ACCESS_KEY)).toBe('{"accessToken":"at-crash"}')
    expect(encrypted.getItem(REFRESH_KEY)).toBe('rt-crash')
  })

  it('v1 值无旧 key（新装 keyring）/ 密文损坏 ⇒ null 且保留旧值（不删脏条目）', async () => {
    const { mem, encrypted } = await preparedVault()
    mem.map.set(ACCESS_KEY, v1Value('no-legacy-key'))
    mem.map.set(REFRESH_KEY, `${ENCRYPTED_VALUE_PREFIX}AAAA`)
    const rawAccess = mem.map.get(ACCESS_KEY)
    const rawRefresh = mem.map.get(REFRESH_KEY)

    expect(encrypted.getItem(ACCESS_KEY)).toBeNull()
    expect(encrypted.getItem(REFRESH_KEY)).toBeNull()
    expect(mem.map.get(ACCESS_KEY)).toBe(rawAccess)
    expect(mem.map.get(REFRESH_KEY)).toBe(rawRefresh)
  })

  it('migrateLegacyKeys：v1 / 明文 / 已 v2 / 缺失 混合迁移并计数', async () => {
    const fake = createFakeHost({ keyHex: LEGACY_KEY_HEX })
    const mem = createMemoryStorage({
      [ACCESS_KEY]: v1Value('at-v1'),
      [REFRESH_KEY]: 'rt-plain',
      [SIGN_KEY]: '{"signKey":"sk","signKeyId":"id","expiresAt":1}',
    })
    const vault = createStorageVault(fake.host)
    await expect(vault.prepare()).resolves.toBe(true)
    const encrypted = createEncryptedStorage(mem.storage, vault)
    // 先把 SIGN 写成 v2，验证已迁移的也算 OK。
    encrypted.setItem(SIGN_KEY, '{"signKey":"sk","signKeyId":"id","expiresAt":1}')

    const result = encrypted.migrateLegacyKeys([ACCESS_KEY, REFRESH_KEY, SIGN_KEY, 'MISSING_KEY'])
    expect(result).toEqual({ migrated: 3, failed: 0, missing: 1 })
    for (const key of [ACCESS_KEY, REFRESH_KEY, SIGN_KEY]) {
      expect(mem.map.get(key)?.startsWith('walnut-storage:v2:')).toBe(true)
    }
    expect(encrypted.getItem(ACCESS_KEY)).toBe('at-v1')
    expect(encrypted.getItem(REFRESH_KEY)).toBe('rt-plain')

    // vault 不可用（新 host 无 keyring 且随机源失败）→ 旧值全部保持，不返回明文。
    const unavailable = createStorageVault(createFakeHost({ failRandom: true }).host)
    const mem2 = createMemoryStorage({ [ACCESS_KEY]: 'plain-a', [REFRESH_KEY]: v1Value('rt-b') })
    const unavailableStorage = createEncryptedStorage(mem2.storage, unavailable)
    expect(unavailableStorage.migrateLegacyKeys([ACCESS_KEY, REFRESH_KEY])).toEqual({
      migrated: 0,
      failed: 2,
      missing: 0,
    })
    expect(mem2.map.get(ACCESS_KEY)).toBe('plain-a')
    expect(mem2.map.get(REFRESH_KEY)).toBe(v1Value('rt-b'))
  })
})

describe('createEncryptedStorage：旧明文迁移 fail-closed / 缓存 / 写入校验', () => {
  it('旧明文：vault 不可用时 fail-closed（null，保留旧明文不返回）；prepare 后迁移并返回', async () => {
    const mem = createMemoryStorage({ [ACCESS_KEY]: '{"legacy":true}' })
    const fake = createFakeHost()
    const vault = createStorageVault(fake.host)
    const encrypted = createEncryptedStorage(mem.storage, vault)

    expect(encrypted.getItem(ACCESS_KEY)).toBeNull()
    expect(mem.map.get(ACCESS_KEY)).toBe('{"legacy":true}')

    await expect(vault.prepare()).resolves.toBe(true)
    expect(encrypted.getItem(ACCESS_KEY)).toBe('{"legacy":true}')
    const migrated = mem.map.get(ACCESS_KEY) ?? ''
    expect(migrated.startsWith('walnut-storage:v2:')).toBe(true)
    expect(migrated).not.toContain('legacy')
    expect(encrypted.getItem(ACCESS_KEY)).toBe('{"legacy":true}')
  })

  it('旧明文迁移写失败 / 回读不一致 ⇒ 返回 null 并恢复旧明文（不丢值）', async () => {
    const plain = '{"legacy":"keep-me"}'
    const mem = createMemoryStorage({ [ACCESS_KEY]: plain })
    const vault = createStorageVault(createFakeHost().host)
    await expect(vault.prepare()).resolves.toBe(true)
    const encrypted = createEncryptedStorage(mem.storage, vault)

    mem.failWrites(true)
    expect(encrypted.getItem(ACCESS_KEY)).toBeNull()
    expect(mem.map.get(ACCESS_KEY)).toBe(plain)

    mem.failWrites(false)
    mem.tamperNextWrite()
    expect(encrypted.getItem(ACCESS_KEY)).toBeNull()
    expect(mem.map.get(ACCESS_KEY)).toBe(plain)

    expect(encrypted.getItem(ACCESS_KEY)).toBe(plain)
    expect(mem.map.get(ACCESS_KEY)?.startsWith('walnut-storage:v2:')).toBe(true)
  })

  it('新写 v2、读回缓存按密文原文校验；外部删除 / 改写立即生效；removeItem 清除', async () => {
    const { mem, vault, encrypted } = await preparedVault()
    expect(encrypted.setItem(ACCESS_KEY, 'session-1')).toBe(true)
    expect(encrypted.getItem(ACCESS_KEY)).toBe('session-1')

    mem.map.delete(ACCESS_KEY)
    expect(encrypted.getItem(ACCESS_KEY)).toBeNull()

    encrypted.setItem(ACCESS_KEY, 'session-1')
    expect(encrypted.getItem(ACCESS_KEY)).toBe('session-1')

    // 外部改写为同一键的另一条合法 v2 记录：读取新值。
    const rewritten = vault.encrypt(ACCESS_KEY, 'session-2') ?? ''
    mem.map.set(ACCESS_KEY, rewritten)
    expect(encrypted.getItem(ACCESS_KEY)).toBe('session-2')

    encrypted.removeItem(ACCESS_KEY)
    expect(mem.map.has(ACCESS_KEY)).toBe(false)
    expect(encrypted.getItem(ACCESS_KEY)).toBeNull()
  })

  it('损坏 v2 记录 / 异地记录（AAD 不匹配）⇒ null 且不删除原值', async () => {
    const { vault, mem, encrypted } = await preparedVault()
    const good = vault.encrypt(ACCESS_KEY, 'good') ?? ''
    const tampered = good.replace('"v":2', '"v":3')
    mem.map.set(ACCESS_KEY, tampered)
    expect(encrypted.getItem(ACCESS_KEY)).toBeNull()
    expect(mem.map.get(ACCESS_KEY)).toBe(tampered)

    // 记录搬到另一个 key（AAD recordKey 不同）。
    mem.map.set(REFRESH_KEY, good)
    expect(encrypted.getItem(REFRESH_KEY)).toBeNull()
    expect(mem.map.get(REFRESH_KEY)).toBe(good)

    // 篡改 kid / ns / ct / tag / iv。
    const record = parseRecord(good)
    const variants: Array<Partial<typeof record>> = [
      { kid: 'k9-deadbeefdeadbeef' },
      { ns: 'other.ns' },
      { ct: 'AAAA' },
      { tag: 'AAAA' },
      { iv: 'AAAA' },
    ]
    for (const patch of variants) {
      const mutated = { ...record, ...patch }
      const encoded = `walnut-storage:v2:${JSON.stringify({
        v: mutated.v,
        alg: mutated.alg,
        kid: mutated.kid,
        ns: mutated.ns,
        iv: mutated.iv,
        ct: mutated.ct,
        tag: mutated.tag,
      })}`
      expect(vault.decrypt(ACCESS_KEY, encoded)).toBeNull()
    }
  })

  it('setItem：底层写失败 / 回读不一致 ⇒ false，旧值与旧明文都不丢', async () => {
    const { mem, encrypted } = await preparedVault()
    encrypted.setItem(ACCESS_KEY, 'old-value')
    const oldRaw = mem.map.get(ACCESS_KEY) ?? ''

    mem.failWrites(true)
    expect(encrypted.setItem(ACCESS_KEY, 'new-value')).toBe(false)
    expect(mem.map.get(ACCESS_KEY)).toBe(oldRaw)
    expect(encrypted.getItem(ACCESS_KEY)).toBe('old-value')

    mem.failWrites(false)
    mem.tamperNextWrite()
    expect(encrypted.setItem(ACCESS_KEY, 'new-value')).toBe(false)
    expect(mem.map.get(ACCESS_KEY)).toBe(oldRaw)
    expect(encrypted.getItem(ACCESS_KEY)).toBe('old-value')

    expect(encrypted.setItem(ACCESS_KEY, 'new-value')).toBe(true)
    expect(encrypted.getItem(ACCESS_KEY)).toBe('new-value')
    expect(mem.map.get(ACCESS_KEY)).not.toBe(oldRaw)
  })
})

describe('createWxVaultHost（wx 文件 keyring + getRandomValues）', () => {
  function stubWxFileHost(
    options: { readError?: boolean; missingMessage?: string; withoutRename?: boolean } = {},
  ) {
    const files = new Map<string, string>()
    const fileSystem = {
      readFileSync: (path: string) => {
        const value = files.get(path)
        if (value === undefined) {
          if (options.readError) throw new Error('permission denied')
          throw new Error(options.missingMessage ?? 'readFileSync:fail no such file or directory')
        }
        return value
      },
      writeFileSync: (path: string, value: string) => {
        files.set(path, value)
      },
      unlinkSync: (path: string) => {
        if (!files.has(path)) throw new Error('unlinkSync:fail no such file or directory')
        files.delete(path)
      },
    }
    if (options.withoutRename !== true) {
      Object.assign(fileSystem, {
        renameSync: (from: string, to: string) => {
          const value = files.get(from)
          if (value === undefined) throw new Error('renameSync:fail no such file or directory')
          files.delete(from)
          files.set(to, value)
        },
      })
    }
    const wxStub = {
      env: { USER_DATA_PATH: '/wx-user' },
      getFileSystemManager: () => fileSystem,
      getRandomValues: (request: {
        length: number
        success: (result: { randomValues: ArrayBuffer }) => void
      }) => {
        const bytes = new Uint8Array(request.length)
        for (let index = 0; index < request.length; index += 1) {
          bytes[index] = (index * 7 + 3) & 0xff
        }
        request.success({ randomValues: bytes.buffer })
      },
    }
    vi.stubGlobal('wx', wxStub)
    return {
      files,
      keyringPath: `/wx-user/${VAULT_KEYRING_FILE_NAME}`,
      legacyPath: `/wx-user/${VAULT_KEY_FILE_NAME}`,
    }
  }

  it('keyring 落 USER_DATA_PATH 文件；冷启动可读回 v2；旧 key 文件不写', async () => {
    const { files, keyringPath, legacyPath } = stubWxFileHost()
    try {
      const vault = createStorageVault(createWxVaultHost())
      await expect(vault.prepare()).resolves.toBe(true)
      expect(files.get(keyringPath)).toMatch(/"currentKid":"k1-[0-9a-f]{16}"/)
      expect(files.get(legacyPath)).toBeUndefined()

      const encrypted = vault.encrypt(ACCESS_KEY, 'wx-secret') ?? ''
      expect(encrypted.startsWith('walnut-storage:v2:')).toBe(true)

      const cold = createStorageVault(createWxVaultHost())
      expect(cold.decrypt(ACCESS_KEY, encrypted)).toBe('wx-secret')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('keyring 读错误 / 文件系统不可用：host 不抛并 fail-closed；缺失文件返回 null', async () => {
    stubWxFileHost({ readError: true })
    try {
      const host = createWxVaultHost()
      expect(() => host.readKeyring()).toThrow(/read failed/)
      const vault = createStorageVault(host)
      await expect(vault.prepare()).resolves.toBe(false)
    } finally {
      vi.unstubAllGlobals()
    }

    const host = createWxVaultHost()
    expect(host.readKeyHex()).toBeNull()
    expect(host.readKeyring()).toBeNull()
    expect(host.writeKeyHex('ab'.repeat(32))).toBe(false)
    expect(host.writeKeyring('{}')).toBe(false)
    await expect(host.randomBytes(4)).resolves.toBeNull()
  })

  it('devtools 缺失文件文案 "not found" 仍按首次安装生成 keyring（真实 DevTools 2.x 文案）', async () => {
    const { files, keyringPath, legacyPath } = stubWxFileHost({
      missingMessage: 'readFileSync:fail http://usr/walnut-mini-vault.keyring not found',
    })
    try {
      const host = createWxVaultHost()
      expect(host.readKeyring()).toBeNull()
      const vault = createStorageVault(host)
      await expect(vault.prepare()).resolves.toBe(true)
      expect(files.get(keyringPath)).toMatch(/"currentKid":"k1-[0-9a-f]{16}"/)
      expect(files.get(legacyPath)).toBeUndefined()

      const encrypted = vault.encrypt(ACCESS_KEY, 'wx-devtools-secret') ?? ''
      expect(encrypted.startsWith('walnut-storage:v2:')).toBe(true)
      const cold = createStorageVault(createWxVaultHost())
      expect(cold.decrypt(ACCESS_KEY, encrypted)).toBe('wx-devtools-secret')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('已存在的空 keyring 文件不得当首次安装：fail-closed 且不覆盖', async () => {
    const { files, keyringPath } = stubWxFileHost()
    files.set(keyringPath, '')
    try {
      const host = createWxVaultHost()
      let thrown: unknown
      try {
        host.readKeyring()
      } catch (error) {
        thrown = error
      }
      expect(thrown).toMatchObject({ code: 'corrupt', reason: 'empty-keyring-file' })
      const vault = createStorageVault(host)
      await expect(vault.prepare()).resolves.toBe(false)
      // 原空文件保持原样，没有被新 keyring 覆盖；没有临时/备份文件产生。
      expect(files.get(keyringPath)).toBe('')
      expect(files.has(`${keyringPath}.tmp`)).toBe(false)
      expect(files.has(`${keyringPath}.bak`)).toBe(false)
      expect(vault.currentKid()).toBeNull()
      expect(vault.encrypt(ACCESS_KEY, 'should-not-write')).toBeNull()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('截断 keyring 文件 fail-closed 且不覆盖；原样保留待人工/备份恢复', async () => {
    const { files, keyringPath } = stubWxFileHost()
    const truncated =
      '{"v":1,"revision":1,"currentKid":"k1-0011223344556677","nextGeneration":2,"keys":['
    files.set(keyringPath, truncated)
    try {
      const host = createWxVaultHost()
      expect(host.readKeyring()).toBe(truncated)
      await expect(createStorageVault(host).prepare()).resolves.toBe(false)
      expect(files.get(keyringPath)).toBe(truncated)
      expect(files.has(`${keyringPath}.tmp`)).toBe(false)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('keyring 原子写：.tmp 回读 → rename 覆盖；旧主文件备份到 .bak，成功后无 .tmp', async () => {
    const { files, keyringPath, legacyPath } = stubWxFileHost()
    try {
      const vault = createStorageVault(createWxVaultHost())
      await expect(vault.prepare()).resolves.toBe(true)
      const first = files.get(keyringPath)!
      await expect(vault.rotate()).resolves.toBe(true)
      const second = files.get(keyringPath)!
      expect(second).not.toBe(first)
      expect(files.get(`${keyringPath}.bak`)).toBe(first)
      expect(files.has(`${keyringPath}.tmp`)).toBe(false)
      expect(files.has(legacyPath)).toBe(false)
      expect(JSON.parse(second).revision).toBe(2)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('rename 不可用时退回直接写 + 回读（仍保留 .bak）', async () => {
    const { files, keyringPath } = stubWxFileHost({ withoutRename: true })
    try {
      const vault = createStorageVault(createWxVaultHost())
      await expect(vault.prepare()).resolves.toBe(true)
      const first = files.get(keyringPath)!
      await expect(vault.rotate()).resolves.toBe(true)
      expect(files.get(keyringPath)).not.toBe(first)
      expect(files.get(`${keyringPath}.bak`)).toBe(first)
      expect(files.has(`${keyringPath}.tmp`)).toBe(false)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('旧 legacy key 文件读错误（非 ENOENT）fail-closed，不生成新 keyring', async () => {
    const { files, keyringPath } = stubWxFileHost({ readError: true })
    try {
      const host = createWxVaultHost()
      expect(() => host.readKeyHex()).toThrow(/legacy key read failed/)
      await expect(createStorageVault(host).prepare()).resolves.toBe(false)
      expect(files.has(keyringPath)).toBe(false)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
