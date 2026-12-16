import type { KeyValueStorage } from './storage'
import type { VaultHost } from './storage-crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createEncryptedStorage,
  createStorageVault,
  createWxVaultHost,
  ENCRYPTED_VALUE_PREFIX,
  VAULT_KEY_FILE_NAME,
} from './storage-crypto'

function createMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial))
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value)
      return true
    },
    removeItem: (key: string) => {
      map.delete(key)
    },
  }
}

function createFakeHost(
  options: {
    keyHex?: string | null
    failRandom?: boolean
    failWrite?: boolean
    seed?: number
  } = {},
) {
  let keyHex = options.keyHex ?? null
  let seed = options.seed ?? 7
  const randomCalls: number[] = []
  const host: VaultHost = {
    readKeyHex: () => keyHex,
    writeKeyHex: (hex) => {
      if (options.failWrite) return false
      keyHex = hex
      return true
    },
    randomBytes: async (length) => {
      randomCalls.push(length)
      if (options.failRandom) return null
      const bytes = new Uint8Array(length)
      for (let index = 0; index < length; index += 1) {
        bytes[index] = (seed * 29 + index * 13) & 0xff
      }
      seed += 1
      return bytes
    },
  }
  return { host, randomCalls, readKeyHex: () => keyHex }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('createStorageVault（文件密钥库 + HMAC 派生 IV）', () => {
  it('未 prepare 时 encrypt 返回 null；prepare 生成 32 字节密钥与 salt 后加解密往返', async () => {
    const fake = createFakeHost()
    const vault = createStorageVault(fake.host)

    expect(vault.encrypt('secret')).toBeNull()
    await expect(vault.prepare()).resolves.toBe(true)

    expect(fake.readKeyHex()).toMatch(/^[0-9a-f]{64}$/)
    expect(fake.randomCalls).toEqual([32, 32])

    const first = vault.encrypt('secret payload')
    const second = vault.encrypt('secret payload')
    expect(first).not.toBeNull()
    expect(second).not.toBeNull()
    expect(first).not.toBe(second)
    expect(vault.decrypt(first ?? '')).toBe('secret payload')
    expect(vault.decrypt(second ?? '')).toBe('secret payload')

    // prepare 幂等：已有 key / salt 时不重复取随机数。
    await expect(vault.prepare()).resolves.toBe(true)
    expect(fake.randomCalls).toEqual([32, 32])
  })

  it('冷启动同步读文件密钥可解密旧密文；写入仍需 prepare 拿 IV salt', async () => {
    const fake = createFakeHost()
    const firstVault = createStorageVault(fake.host)
    await firstVault.prepare()
    const encrypted = firstVault.encrypt('cold-start-secret') ?? ''
    expect(encrypted).not.toBe('')

    const secondFake = createFakeHost({ keyHex: fake.readKeyHex() })
    const secondVault = createStorageVault(secondFake.host)

    // 未 prepare（无 salt）也能解密：只依赖文件里的密钥。
    expect(secondVault.decrypt(encrypted)).toBe('cold-start-secret')
    expect(secondVault.encrypt('x')).toBeNull()

    await expect(secondVault.prepare()).resolves.toBe(true)
    expect(secondFake.randomCalls).toEqual([32])
    const nextEncrypted = secondVault.encrypt('second-vault') ?? ''
    expect(firstVault.decrypt(nextEncrypted)).toBe('second-vault')
  })

  it('随机源失败 / 密钥落盘失败 ⇒ prepare false、encrypt null（fail-closed，不降级明文）', async () => {
    const noRandom = createStorageVault(createFakeHost({ failRandom: true }).host)
    await expect(noRandom.prepare()).resolves.toBe(false)
    expect(noRandom.encrypt('secret')).toBeNull()

    const noWrite = createStorageVault(createFakeHost({ failWrite: true }).host)
    await expect(noWrite.prepare()).resolves.toBe(false)
    expect(noWrite.encrypt('secret')).toBeNull()

    // 已有密钥但本次启动拿不到随机盐：读仍可解密，写 fail-closed。
    const existing = createFakeHost({ keyHex: 'ab'.repeat(32), failRandom: true })
    const vault = createStorageVault(existing.host)
    await expect(vault.prepare()).resolves.toBe(false)
    expect(vault.encrypt('secret')).toBeNull()
  })

  it('损坏的密钥文件不被当作有效密钥；prepare 重新生成后旧密文解不开', async () => {
    const good = createFakeHost()
    const goodVault = createStorageVault(good.host)
    await goodVault.prepare()
    const oldCipher = goodVault.encrypt('old-key-secret') ?? ''
    expect(oldCipher).not.toBe('')

    const corrupt = createFakeHost({ keyHex: 'zz-not-hex', seed: 99 })
    const corruptVault = createStorageVault(corrupt.host)
    expect(corruptVault.decrypt(oldCipher)).toBeNull()
    await expect(corruptVault.prepare()).resolves.toBe(true)
    expect(corrupt.readKeyHex()).toMatch(/^[0-9a-f]{64}$/)
    expect(corruptVault.decrypt(oldCipher)).toBeNull()
  })
})

describe('createEncryptedStorage（透明加密装饰器）', () => {
  it('新写入为 prefix + 密文，不落明文；读取解密并命中缓存', async () => {
    const vault = createStorageVault(createFakeHost().host)
    await vault.prepare()
    const base = createMemoryStorage()
    const storage = createEncryptedStorage(base, vault)

    expect(storage.setItem('ACCESS', '{"accessToken":"at-1"}')).toBe(true)
    const raw = base.map.get('ACCESS') ?? ''
    expect(raw.startsWith(ENCRYPTED_VALUE_PREFIX)).toBe(true)
    expect(raw).not.toContain('at-1')
    expect(storage.getItem('ACCESS')).toBe('{"accessToken":"at-1"}')
  })

  it('加密不可用时 setItem 返回 false 且不写明文；旧明文读取兼容并尽力迁移', async () => {
    const vault = createStorageVault(createFakeHost().host)
    const base = createMemoryStorage({ ACCESS: '{"legacy":true}' })
    const storage = createEncryptedStorage(base, vault)

    // 未 prepare：写 fail-closed；旧明文仍可读且不被篡改。
    expect(storage.setItem('NEW', 'secret')).toBe(false)
    expect(base.map.has('NEW')).toBe(false)
    expect(storage.getItem('ACCESS')).toBe('{"legacy":true}')
    expect(base.map.get('ACCESS')).toBe('{"legacy":true}')

    // prepare 后读旧明文会自动迁移为密文（原文不再落盘）。
    await vault.prepare()
    expect(storage.getItem('ACCESS')).toBe('{"legacy":true}')
    const migrated = base.map.get('ACCESS') ?? ''
    expect(migrated.startsWith(ENCRYPTED_VALUE_PREFIX)).toBe(true)
    expect(migrated).not.toContain('legacy')
    expect(storage.getItem('ACCESS')).toBe('{"legacy":true}')
  })

  it('认证失败 / 密文损坏 ⇒ 返回 null 并删除脏条目', async () => {
    const vault = createStorageVault(createFakeHost().host)
    await vault.prepare()
    const base = createMemoryStorage()
    const writer = createEncryptedStorage(base, vault)
    writer.setItem('ACCESS', 'secret')
    const corrupted = `${base.map.get('ACCESS') ?? ''}x`
    base.map.set('ACCESS', corrupted)

    const reader = createEncryptedStorage(base, vault)
    expect(reader.getItem('ACCESS')).toBeNull()
    expect(base.map.has('ACCESS')).toBe(false)
  })

  it('缓存按密文原文校验：外部清 storage 立即未登录，外部改写后读取新值', async () => {
    const vault = createStorageVault(createFakeHost().host)
    await vault.prepare()
    const base = createMemoryStorage()
    const first = createEncryptedStorage(base, vault)
    const second = createEncryptedStorage(base, vault)

    first.setItem('ACCESS', 'session-1')
    expect(first.getItem('ACCESS')).toBe('session-1')

    base.map.delete('ACCESS')
    expect(first.getItem('ACCESS')).toBeNull()

    first.setItem('ACCESS', 'session-1')
    expect(first.getItem('ACCESS')).toBe('session-1')
    second.setItem('ACCESS', 'session-2')
    expect(first.getItem('ACCESS')).toBe('session-2')

    first.removeItem('ACCESS')
    expect(base.map.has('ACCESS')).toBe(false)
    expect(first.getItem('ACCESS')).toBeNull()
  })

  it('底层写失败时 setItem 返回 false，不暴露新值', async () => {
    const vault = createStorageVault(createFakeHost().host)
    await vault.prepare()
    const base: KeyValueStorage = {
      getItem: () => null,
      setItem: () => false,
      removeItem: () => {},
    }
    const storage = createEncryptedStorage(base, vault)
    expect(storage.setItem('ACCESS', 'secret')).toBe(false)
    expect(storage.getItem('ACCESS')).toBeNull()
  })
})

describe('createWxVaultHost（wx 文件系统密钥文件 + getRandomValues）', () => {
  it('密钥落到 USER_DATA_PATH 文件；冷启动可读回密文', async () => {
    const files = new Map<string, string>()
    const keyPath = `/wx-user/${VAULT_KEY_FILE_NAME}`
    vi.stubGlobal('wx', {
      env: { USER_DATA_PATH: '/wx-user' },
      getFileSystemManager: () => ({
        readFileSync: (path: string) => {
          const value = files.get(path)
          if (value === undefined) throw new Error('no such file')
          return value
        },
        writeFileSync: (path: string, value: string) => {
          files.set(path, value)
        },
      }),
      getRandomValues: (options: {
        length: number
        success: (result: { randomValues: ArrayBuffer }) => void
      }) => {
        const bytes = new Uint8Array(options.length)
        for (let index = 0; index < options.length; index += 1) {
          bytes[index] = (index * 7 + 3) & 0xff
        }
        options.success({ randomValues: bytes.buffer })
      },
    })

    try {
      const vault = createStorageVault(createWxVaultHost())
      await expect(vault.prepare()).resolves.toBe(true)
      expect(files.get(keyPath)).toMatch(/^[0-9a-f]{64}$/)

      const encrypted = vault.encrypt('wx-secret') ?? ''
      expect(encrypted).not.toBe('')
      expect(vault.decrypt(encrypted)).toBe('wx-secret')

      const coldVault = createStorageVault(createWxVaultHost())
      expect(coldVault.decrypt(encrypted)).toBe('wx-secret')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('wx / 文件系统不可用时 host 全部 fail-closed（不抛）', async () => {
    const host = createWxVaultHost()
    expect(host.readKeyHex()).toBeNull()
    expect(host.writeKeyHex('ab'.repeat(32))).toBe(false)
    await expect(host.randomBytes(4)).resolves.toBeNull()
  })
})
