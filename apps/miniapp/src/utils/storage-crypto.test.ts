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
  isStorageKeyRotationDue,
  rotateStorageVaultIfDue,
  STORAGE_NAMESPACE,
  VAULT_KEY_FILE_NAME,
  VAULT_KEY_MAX_AGE_MS,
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
  keyringBackup: string | null
  keyringAnchor: string | null
  keyHex: string | null
  failRandom: boolean
  failKeyringWrite: boolean
  failKeyringRead: boolean
  failAnchorRead: boolean
  failAnchorWrite: boolean
  randomCalls: number[]
  keyringWrites: number
}

function createFakeHost(
  options: {
    keyring?: string | null
    keyringBackup?: string | null
    keyringAnchor?: string | null
    keyHex?: string | null
    failRandom?: boolean
    failKeyringWrite?: boolean
    failKeyringRead?: boolean
    failAnchorRead?: boolean
    failAnchorWrite?: boolean
    seed?: number
  } = {},
) {
  let seed = options.seed ?? 7
  const controls: HostControls = {
    keyring: options.keyring ?? null,
    keyringBackup: options.keyringBackup ?? null,
    keyringAnchor: options.keyringAnchor ?? null,
    keyHex: options.keyHex ?? null,
    failRandom: options.failRandom ?? false,
    failKeyringWrite: options.failKeyringWrite ?? false,
    failKeyringRead: options.failKeyringRead ?? false,
    failAnchorRead: options.failAnchorRead ?? false,
    failAnchorWrite: options.failAnchorWrite ?? false,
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
      // 与真实 host 一致：主文件提交成功后 .bak 提升为最新已提交 keyring（last-known-good）。
      controls.keyringBackup = json
      return true
    },
    readKeyringBackup: () => {
      if (controls.failKeyringRead) throw new Error('io backup read failure')
      return controls.keyringBackup
    },
    readKeyringAnchor: () => {
      if (controls.failAnchorRead) throw new Error('io anchor read failure')
      return controls.keyringAnchor
    },
    writeKeyringAnchor: (json) => {
      if (controls.failAnchorWrite) return false
      controls.keyringAnchor = json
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

describe('keyring .bak 自动恢复 + 单调锚点（anti-rollback）', () => {
  const CORRUPT_MAIN =
    '{"v":1,"revision":1,"currentKid":"k1-0011223344556677","nextGeneration":2,"keys":['

  async function seeded() {
    const mem = createMemoryStorage({})
    const fake = createFakeHost()
    const vault = createStorageVault(fake.host)
    await expect(vault.prepare()).resolves.toBe(true)
    const encrypted = createEncryptedStorage(mem.storage, vault)
    expect(encrypted.setItem(ACCESS_KEY, 'session-secret')).toBe(true)
    const goodKeyring = fake.controls.keyring!
    const record = mem.map.get(ACCESS_KEY)!
    return { mem, fake, vault, encrypted, goodKeyring, record }
  }

  it('主 keyring 损坏 / 为空 / 截断 → 从 .bak 自动恢复、回写主文件并记录；旧记录仍可读', async () => {
    for (const badMain of [CORRUPT_MAIN, '', '   ', '{"v":1}', 'not-json']) {
      const { mem, fake, vault, record } = await seeded()
      await expect(vault.rotate()).resolves.toBe(true)
      const current = fake.controls.keyring!
      expect(fake.controls.keyringBackup).toBe(current)
      const writesBefore = fake.controls.keyringWrites
      fake.controls.keyring = badMain

      const recovered = createStorageVault(fake.host)
      await expect(recovered.prepare()).resolves.toBe(true)
      expect(fake.controls.keyring).toBe(current)
      expect(fake.controls.keyringBackup).toBe(current)
      expect(fake.controls.keyringWrites).toBe(writesBefore + 1)
      expect(recovered.lastRecovery()).toMatchObject({
        source: 'backup',
        mainProblem: 'corrupt',
        revision: 2,
        anchorRevision: 2,
      })
      // 恢复后的 keyring 仍能解旧 kid 记录（rotate 未重加密时的双读基线）。
      expect(recovered.decrypt(ACCESS_KEY, record)).toBe('session-secret')
      expect(createEncryptedStorage(mem.storage, recovered).getItem(ACCESS_KEY)).toBe(
        'session-secret',
      )
    }
  })

  it('主好备坏：以有效主文件为准，绝不用坏备份覆盖；不记录恢复', async () => {
    const { fake } = await seeded()
    const good = fake.controls.keyring!
    fake.controls.keyringBackup = '{"broken":'
    const vault = createStorageVault(fake.host)
    await expect(vault.prepare()).resolves.toBe(true)
    expect(fake.controls.keyring).toBe(good)
    expect(vault.lastRecovery()).toBeNull()
  })

  it('主 + 备都坏：fail-closed，不静默重建新 keyring，也不覆盖坏文件', async () => {
    const { fake } = await seeded()
    fake.controls.keyring = CORRUPT_MAIN
    fake.controls.keyringBackup = '{"v":1,"revision":1'
    const writesBefore = fake.controls.keyringWrites
    const vault = createStorageVault(fake.host)
    await expect(vault.prepare()).resolves.toBe(false)
    expect(fake.controls.keyring).toBe(CORRUPT_MAIN)
    expect(fake.controls.keyringBackup).toBe('{"v":1,"revision":1')
    expect(fake.controls.keyringWrites).toBe(writesBefore)
    expect(vault.currentKid()).toBeNull()
    expect(vault.encrypt(ACCESS_KEY, 'x')).toBeNull()
    expect(vault.lastRecovery()).toBeNull()
  })

  it('备份不覆盖新版本：主文件 rev2 有效 + .bak 是旧 rev1 → 用主文件，不恢复旧版本', async () => {
    const { fake, vault } = await seeded()
    const rev1 = fake.controls.keyring!
    await expect(vault.rotate()).resolves.toBe(true)
    const rev2 = fake.controls.keyring!
    fake.controls.keyringBackup = rev1

    const reopened = createStorageVault(fake.host)
    await expect(reopened.prepare()).resolves.toBe(true)
    expect(fake.controls.keyring).toBe(rev2)
    expect(reopened.currentKid()).toBe(keyringFromHost(fake.controls).currentKid)
    expect(reopened.lastRecovery()).toBeNull()
    expect(JSON.parse(fake.controls.keyringAnchor!).revision).toBe(2)
  })

  it('过期/被回滚的 .bak 不自动恢复：锚点 rev2 但 backup rev1 → fail-closed（不降级覆盖）', async () => {
    const { fake, vault } = await seeded()
    const rev1 = fake.controls.keyring!
    await expect(vault.rotate()).resolves.toBe(true)
    const rev2 = fake.controls.keyring!
    fake.controls.keyring = CORRUPT_MAIN
    fake.controls.keyringBackup = rev1
    const writesBefore = fake.controls.keyringWrites

    const reopened = createStorageVault(fake.host)
    await expect(reopened.prepare()).resolves.toBe(false)
    expect(fake.controls.keyring).toBe(CORRUPT_MAIN)
    expect(fake.controls.keyringBackup).toBe(rev1)
    expect(fake.controls.keyringWrites).toBe(writesBefore)
    expect(reopened.lastRecovery()).toBeNull()
    expect(JSON.parse(fake.controls.keyringAnchor!).revision).toBe(2)
    expect(rev2).not.toBe(rev1)
  })

  it('主文件被回滚到旧 revision（锚点/备份是新的）→ 自动恢复最新已提交 keyring 并记录 rolled-back', async () => {
    const { fake, vault } = await seeded()
    const rev1 = fake.controls.keyring!
    await expect(vault.rotate()).resolves.toBe(true)
    const rev2 = fake.controls.keyring!
    fake.controls.keyring = rev1 // 仅主文件回滚；.bak 与锚点仍为 rev2

    const reopened = createStorageVault(fake.host)
    await expect(reopened.prepare()).resolves.toBe(true)
    expect(fake.controls.keyring).toBe(rev2)
    expect(reopened.lastRecovery()).toMatchObject({ mainProblem: 'rolled-back', revision: 2 })
  })

  it('主 + 备一起回滚（锚点仍 rev2）→ fail-closed；不恢复过期备份', async () => {
    const { fake, vault } = await seeded()
    const rev1 = fake.controls.keyring!
    await expect(vault.rotate()).resolves.toBe(true)
    fake.controls.keyring = rev1
    fake.controls.keyringBackup = rev1
    const writesBefore = fake.controls.keyringWrites

    const reopened = createStorageVault(fake.host)
    await expect(reopened.prepare()).resolves.toBe(false)
    expect(fake.controls.keyring).toBe(rev1)
    expect(fake.controls.keyringWrites).toBe(writesBefore)
    expect(reopened.lastRecovery()).toBeNull()
  })

  it('无 .bak 的首启：生成 rev1、写入 .bak 与不含 key 材料的锚点', async () => {
    const fake = createFakeHost()
    const vault = createStorageVault(fake.host)
    await expect(vault.prepare()).resolves.toBe(true)
    expect(fake.controls.keyringBackup).toBe(fake.controls.keyring)
    const anchor = JSON.parse(fake.controls.keyringAnchor ?? '{}') as Record<string, unknown>
    expect(anchor).toMatchObject({ v: 1, revision: 1, nextGeneration: 2 })
    expect(fake.controls.keyringAnchor).not.toContain('keyHex')
    expect(fake.controls.keyringAnchor).not.toContain(
      keyringFromHost(fake.controls).keys[0]!.keyHex,
    )
  })

  it('旧装升级（无锚点）+ 主坏 + 备好 → 恢复一次并补写锚点', async () => {
    const { fake, vault } = await seeded()
    await expect(vault.rotate()).resolves.toBe(true)
    const good = fake.controls.keyring!
    fake.controls.keyringAnchor = null
    fake.controls.keyring = CORRUPT_MAIN

    const reopened = createStorageVault(fake.host)
    await expect(reopened.prepare()).resolves.toBe(true)
    expect(fake.controls.keyring).toBe(good)
    expect(reopened.lastRecovery()).toMatchObject({ mainProblem: 'corrupt', anchorRevision: null })
    expect(JSON.parse(fake.controls.keyringAnchor!).revision).toBe(2)
  })

  it('锚点自身损坏 / 读失败 → fail-closed（不信任无法校验单调性的状态）', async () => {
    const first = await seeded()
    await expect(first.vault.rotate()).resolves.toBe(true)
    first.fake.controls.keyringAnchor = '{bad-anchor'
    const writesBefore = first.fake.controls.keyringWrites
    const badAnchor = createStorageVault(first.fake.host)
    await expect(badAnchor.prepare()).resolves.toBe(false)
    expect(first.fake.controls.keyringWrites).toBe(writesBefore)

    const second = await seeded()
    second.fake.controls.failAnchorRead = true
    const unreadable = createStorageVault(second.fake.host)
    await expect(unreadable.prepare()).resolves.toBe(false)
    expect(second.fake.controls.keyringWrites).toBe(1)
  })
})

describe('kid 轮换接线：reencryptAll / rotateKeys / 到期触发 / closeMemory', () => {
  function seedCredentials() {
    const mem = createMemoryStorage({
      [ACCESS_KEY]: '{"accessToken":"at-1"}',
      [REFRESH_KEY]: 'rt-1',
      [SIGN_KEY]: '{"signKey":"sk","signKeyId":"id","expiresAt":1}',
    })
    const fake = createFakeHost()
    const vault = createStorageVault(fake.host)
    const encrypted = createEncryptedStorage(mem.storage, vault)
    return { mem, fake, vault, encrypted }
  }

  it('rotateKeys：轮换 → 重加密全部凭据 → 全部成功才退役旧 generation', async () => {
    const { mem, fake, vault, encrypted } = seedCredentials()
    await expect(vault.prepare()).resolves.toBe(true)
    expect(encrypted.migrateLegacyKeys([ACCESS_KEY, REFRESH_KEY, SIGN_KEY])).toEqual({
      migrated: 3,
      failed: 0,
      missing: 0,
    })
    const oldKid = vault.currentKid()!
    const oldRecord = mem.map.get(ACCESS_KEY)!

    const result = await encrypted.rotateKeys([ACCESS_KEY, REFRESH_KEY, SIGN_KEY])
    expect(result).toMatchObject({
      rotated: true,
      reencrypted: 3,
      alreadyCurrent: 0,
      failed: 0,
      missing: 0,
      retired: 1,
      retireFailed: 0,
    })
    const newKid = vault.currentKid()!
    expect(newKid).not.toBe(oldKid)
    for (const key of [ACCESS_KEY, REFRESH_KEY, SIGN_KEY]) {
      expect(parseRecord(mem.map.get(key)!).kid).toBe(newKid)
    }
    // 旧 generation 已退役：keyring 只剩当前 key；旧 kid 密文 fail-closed。
    const ring = keyringFromHost(fake.controls)
    expect(ring.keys).toHaveLength(1)
    expect(ring.currentKid).toBe(newKid)
    expect(ring.revision).toBe(3)
    expect(vault.decrypt(ACCESS_KEY, oldRecord)).toBeNull()
    expect(encrypted.getItem(ACCESS_KEY)).toBe('{"accessToken":"at-1"}')
    expect(encrypted.getItem(REFRESH_KEY)).toBe('rt-1')
    expect(parseRecord(mem.map.get(SIGN_KEY)!).kid).toBe(newKid)

    // 幂等：再次 reencryptAll 全部 alreadyCurrent；不写记录、不退役。
    expect(encrypted.reencryptAll([ACCESS_KEY, REFRESH_KEY, SIGN_KEY])).toEqual({
      reencrypted: 0,
      alreadyCurrent: 3,
      failed: 0,
      missing: 0,
    })
  })

  it('rotateKeys 重加密任一失败 → 保留旧 generation 供双读，修复后可重试并退役', async () => {
    const { mem, fake, vault, encrypted } = seedCredentials()
    await expect(vault.prepare()).resolves.toBe(true)
    encrypted.migrateLegacyKeys([ACCESS_KEY, REFRESH_KEY, SIGN_KEY])
    const oldKid = vault.currentKid()!
    const oldRecord = mem.map.get(ACCESS_KEY)!
    const signRaw = mem.map.get(SIGN_KEY)!
    // 破坏 SIGN 记录使其无法解密（parse version 错）。
    mem.map.set(SIGN_KEY, signRaw.replace('"v":2', '"v":3'))

    const result = await encrypted.rotateKeys([ACCESS_KEY, REFRESH_KEY, SIGN_KEY])
    expect(result).toMatchObject({
      rotated: true,
      reencrypted: 2,
      failed: 1,
      missing: 0,
      retired: 0,
    })
    // 旧 key 未退役：ring 里仍是 2 把；旧 kid 记录仍可双读。
    const ring = keyringFromHost(fake.controls)
    expect(ring.keys).toHaveLength(2)
    expect(vault.currentKid()).not.toBe(oldKid)
    expect(vault.decrypt(ACCESS_KEY, oldRecord)).toBe('{"accessToken":"at-1"}')
    expect(parseRecord(mem.map.get(REFRESH_KEY)!).kid).toBe(vault.currentKid())

    // 修复损坏记录（原 old-kid 密文）→ 重跑 reencryptAll 成功，再显式退役。
    mem.map.set(SIGN_KEY, signRaw)
    expect(encrypted.reencryptAll([ACCESS_KEY, REFRESH_KEY, SIGN_KEY])).toMatchObject({
      failed: 0,
      alreadyCurrent: 2,
      reencrypted: 1,
    })
    await expect(vault.retireOldKeys()).resolves.toEqual({ retired: 1, failed: 0 })
    expect(keyringFromHost(fake.controls).keys).toHaveLength(1)
  })

  it('rotateStorageVaultIfDue：未到期不轮换；到期后轮换 + 重加密 + 退役（默认 30 天策略）', async () => {
    const { vault, encrypted, mem } = seedCredentials()
    await expect(vault.prepare()).resolves.toBe(true)
    encrypted.migrateLegacyKeys([ACCESS_KEY, REFRESH_KEY, SIGN_KEY])
    const oldKid = vault.currentKid()!

    await expect(
      rotateStorageVaultIfDue({
        vault,
        encrypted,
        now: Date.now(),
        keys: [ACCESS_KEY, REFRESH_KEY, SIGN_KEY],
      }),
    ).resolves.toBeNull()
    expect(vault.currentKid()).toBe(oldKid)
    expect(isStorageKeyRotationDue(vault, { now: Date.now() })).toBe(false)

    const dueAt = Date.now() + VAULT_KEY_MAX_AGE_MS + 1_000
    expect(isStorageKeyRotationDue(vault, { now: dueAt })).toBe(true)
    const result = await rotateStorageVaultIfDue({
      vault,
      encrypted,
      now: dueAt,
      keys: [ACCESS_KEY, REFRESH_KEY, SIGN_KEY],
    })
    expect(result).toMatchObject({ rotated: true, reencrypted: 3, failed: 0, retired: 1 })
    expect(vault.currentKid()).not.toBe(oldKid)
    expect(parseRecord(mem.map.get(ACCESS_KEY)!).kid).toBe(vault.currentKid())
    expect(encrypted.getItem(ACCESS_KEY)).toBe('{"accessToken":"at-1"}')
  })

  it('closeMemory：明细文缓存 + 零化 raw key，close 后同步读写 fail-closed；重新 prepare 从 keyring 文件恢复', async () => {
    const { fake, vault, encrypted } = await preparedVault()
    expect(encrypted.setItem(ACCESS_KEY, 'session-secret')).toBe(true)
    expect(encrypted.getItem(ACCESS_KEY)).toBe('session-secret')
    const kidBefore = vault.currentKid()
    const writesBefore = fake.controls.keyringWrites

    vault.closeMemory()
    encrypted.clearMemory()
    expect(vault.currentKid()).toBeNull()
    expect(vault.rotationInfo()).toBeNull()
    expect(vault.decrypt(ACCESS_KEY, fake.controls.keyring ?? '')).toBeNull()
    expect(encrypted.getItem(ACCESS_KEY)).toBeNull()
    expect(encrypted.setItem(ACCESS_KEY, 'after-close')).toBe(false)
    // 磁盘 keyring 未动；重新 prepare 重新从文件加载并可读回。
    expect(fake.controls.keyringWrites).toBe(writesBefore)

    await expect(vault.prepare()).resolves.toBe(true)
    expect(vault.currentKid()).toBe(kidBefore)
    expect(encrypted.getItem(ACCESS_KEY)).toBe('session-secret')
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

  it('keyring 原子写：.tmp 回读 → rename 覆盖；成功后 .bak = 最新已提交 keyring（last-known-good）', async () => {
    const { files, keyringPath, legacyPath } = stubWxFileHost()
    try {
      const vault = createStorageVault(createWxVaultHost())
      await expect(vault.prepare()).resolves.toBe(true)
      const first = files.get(keyringPath)!
      await expect(vault.rotate()).resolves.toBe(true)
      const second = files.get(keyringPath)!
      expect(second).not.toBe(first)
      expect(files.get(`${keyringPath}.bak`)).toBe(second)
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
      expect(files.get(`${keyringPath}.bak`)).toBe(files.get(keyringPath))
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

  it('真实 wx FS：主 keyring 损坏 / 清空 → 从 .bak 自动恢复并回写主文件 + .anchor；记录可解', async () => {
    for (const corruption of ['', '{"v":1,"revision":2,"keys":[']) {
      const { files, keyringPath } = stubWxFileHost()
      try {
        const vault = createStorageVault(createWxVaultHost())
        await expect(vault.prepare()).resolves.toBe(true)
        const record = vault.encrypt(ACCESS_KEY, 'before-corruption') ?? ''
        await expect(vault.rotate()).resolves.toBe(true)
        const good = files.get(keyringPath)!
        expect(files.get(`${keyringPath}.bak`)).toBe(good)
        expect(files.has(`${keyringPath}.anchor`)).toBe(true)
        expect(files.get(`${keyringPath}.anchor`)).not.toContain('keyHex')

        files.set(keyringPath, corruption)
        const recovered = createStorageVault(createWxVaultHost())
        await expect(recovered.prepare()).resolves.toBe(true)
        expect(files.get(keyringPath)).toBe(good)
        expect(files.get(`${keyringPath}.bak`)).toBe(good)
        expect(files.has(`${keyringPath}.tmp`)).toBe(false)
        expect(recovered.lastRecovery()).toMatchObject({
          source: 'backup',
          mainProblem: 'corrupt',
          revision: 2,
        })
        expect(recovered.decrypt(ACCESS_KEY, record)).toBe('before-corruption')
      } finally {
        vi.unstubAllGlobals()
      }
    }
  })

  it('真实 wx FS：主 + .bak 都损坏 → fail-closed（不生成新 keyring、不覆盖）；首装同时写 .bak/.anchor', async () => {
    const { files, keyringPath } = stubWxFileHost()
    try {
      const first = createStorageVault(createWxVaultHost())
      await expect(first.prepare()).resolves.toBe(true)
      expect(files.get(`${keyringPath}.bak`)).toBe(files.get(keyringPath))
      expect(JSON.parse(files.get(`${keyringPath}.anchor`)!).revision).toBe(1)

      const goodMain = files.get(keyringPath)!
      files.set(keyringPath, '{"v":1')
      files.set(`${keyringPath}.bak`, '{"v":1')
      const bad = createStorageVault(createWxVaultHost())
      await expect(bad.prepare()).resolves.toBe(false)
      expect(files.get(keyringPath)).toBe('{"v":1')
      expect(files.get(`${keyringPath}.bak`)).toBe('{"v":1')
      expect(bad.encrypt(ACCESS_KEY, 'x')).toBeNull()
      expect(goodMain).toContain('currentKid')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('真实 wx FS：主 + .bak 被一起回滚到旧 revision → 锚点检测 fail-closed', async () => {
    const { files, keyringPath } = stubWxFileHost()
    try {
      const vault = createStorageVault(createWxVaultHost())
      await expect(vault.prepare()).resolves.toBe(true)
      const rev1 = files.get(keyringPath)!
      await expect(vault.rotate()).resolves.toBe(true)
      const rev2 = files.get(keyringPath)!
      files.set(keyringPath, rev1)
      files.set(`${keyringPath}.bak`, rev1)
      const rolledBack = createStorageVault(createWxVaultHost())
      await expect(rolledBack.prepare()).resolves.toBe(false)
      expect(files.get(keyringPath)).toBe(rev1)
      expect(JSON.parse(files.get(`${keyringPath}.anchor`)!).revision).toBe(2)
      expect(rev2).not.toBe(rev1)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
