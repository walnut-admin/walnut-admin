import { aesGcmEncrypt, bytesToBase64, concatBytes, generateAes256Key } from '@walnut/crypto-sdk'
import { isStorageError, parseRecord, STORAGE_RECORD_PREFIX } from '@walnut/storage-sdk'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createFakeVault } from './__tests__/fake-idb'
import {
  createIdbKeyringPort,
  createStorageVault,
  ENHANCED_STORAGE_NAMESPACE,
  LEGACY_MASTER_KEY_ID,
  VAULT_KEYRING_KEY,
} from './index'

/**
 * Web vault（IndexedDB keyring + localStorage v2 records）的初始化 / 迁移 / 轮换回归。
 * 真实 WebCrypto（jsdom 的 globalThis.crypto.subtle 在 Node 24 下可用），fake IDB +
 * jsdom localStorage；不依赖 fake-indexeddb / 浏览器。
 */

/** 旧 `enhancedAesGcmLocalStorage` 密文形状：base64(iv | ct | tag)，无 AAD。 */
async function encodeLegacyValue(key: CryptoKey, plaintext: string): Promise<string> {
  const { iv, ct, tag } = await aesGcmEncrypt({ key, plaintext })
  return bytesToBase64(concatBytes(iv, ct, tag))
}

function createGatedKeyFactory() {
  let calls = 0
  let releaseBoth!: () => void
  const bothRequested = new Promise<void>((resolve) => {
    releaseBoth = resolve
  })
  const candidates: CryptoKey[] = []
  const generateKey = vi.fn(async () => {
    calls += 1
    const candidate = await generateAes256Key({ extractable: false })
    candidates.push(candidate)
    if (calls === 2) releaseBoth()
    await bothRequested
    return candidate
  })
  return { generateKey, candidates, calls: () => calls }
}

async function expectCode(promise: Promise<unknown>, code: string): Promise<void> {
  try {
    await promise
    throw new Error('expected reject')
  } catch (error) {
    expect(isStorageError(error)).toBe(true)
    if (isStorageError(error)) expect(error.code).toBe(code)
  }
}

beforeEach(() => {
  localStorage.clear()
})

describe('createStorageVault：新安装直接 non-extractable', () => {
  it('生成不可导出根密钥（exportKey 失败），keyring 存 IDB、记录存 localStorage v2', async () => {
    const vault = await createStorageVault(createFakeVault().connect())
    const key = vault.keyring.currentKey()
    expect(key.extractable).toBe(false)
    await expect(globalThis.crypto.subtle.exportKey('raw', key)).rejects.toThrow()
    expect(vault.getMigrationState().status).toBe('no-legacy')

    await vault.set('WA__RSA_PRIVATE_KEY', 'pem-private')
    const raw = localStorage.getItem('WA__RSA_PRIVATE_KEY')!
    expect(raw.startsWith(STORAGE_RECORD_PREFIX)).toBe(true)
    const record = parseRecord(raw)
    expect(record.kid).toBe(vault.keyring.currentKid)
    expect(record.ns).toBe(ENHANCED_STORAGE_NAMESPACE)
    expect(raw).not.toContain('pem-private')
    await expect(vault.get('WA__RSA_PRIVATE_KEY')).resolves.toBe('pem-private')
  })

  it('两个标签同时首启 ⇒ 只生成一把主密钥（IDB 事务二次检查 + CAS）', async () => {
    const fake = createFakeVault()
    const { generateKey, candidates } = createGatedKeyFactory()
    const [tabA, tabB] = await Promise.all([
      createStorageVault(fake.connect(), { generateKey }),
      createStorageVault(fake.connect(), { generateKey }),
    ])

    expect(generateKey).toHaveBeenCalledTimes(2)
    expect(tabA.keyring.currentKid).toBe(tabB.keyring.currentKid)
    expect(tabA.keyring.currentKey()).toBe(tabB.keyring.currentKey())
    expect(fake.writes).toEqual([VAULT_KEYRING_KEY])
    expect(fake.values.has(LEGACY_MASTER_KEY_ID)).toBe(false)
    const persisted = fake.values.get(VAULT_KEYRING_KEY) as { keys: unknown[] }
    expect(persisted.keys).toHaveLength(1)
    expect(candidates.filter((candidate) => candidate === tabA.keyring.currentKey())).toHaveLength(
      1,
    )

    await tabA.set('WA__REMEMBER', 'remember-from-a')
    await expect(tabB.get('WA__REMEMBER')).resolves.toBe('remember-from-a')
    await tabB.set('WA__RSA_PUBLIC_KEY', 'pub-from-b')
    await expect(tabA.get('WA__RSA_PUBLIC_KEY')).resolves.toBe('pub-from-b')
  })

  it('两标签并发 rotate ⇒ 只产生一个新 generation，失败方采用 winner 的 kid', async () => {
    const fake = createFakeVault()
    const tabA = await createStorageVault(fake.connect())
    const tabB = await createStorageVault(fake.connect())
    await tabA.set('WA__RSA_PRIVATE_KEY', 'pem')
    const oldKid = tabA.keyring.currentKid

    const [ra, rb] = await Promise.all([tabA.rotate(), tabB.rotate()])
    expect([ra.rotated, rb.rotated].filter(Boolean)).toHaveLength(1)
    expect(ra.kid).toBe(rb.kid)
    expect(ra.kid).not.toBe(oldKid)
    const persisted = fake.values.get(VAULT_KEYRING_KEY) as {
      currentKid: string
      keys: unknown[]
      nextGeneration: number
    }
    expect(persisted.currentKid).toBe(ra.kid)
    expect(persisted.keys).toHaveLength(2)
    expect(persisted.nextGeneration).toBe(3)

    // winner re-encrypted the record; both tabs read it and converge on the new key
    expect(parseRecord(localStorage.getItem('WA__RSA_PRIVATE_KEY')!).kid).toBe(ra.kid)
    await expect(tabA.get('WA__RSA_PRIVATE_KEY')).resolves.toBe('pem')
    await expect(tabB.get('WA__RSA_PRIVATE_KEY')).resolves.toBe('pem')
    await expect(tabB.keyring.resolveKey(oldKid)).resolves.toBeDefined()
  })
})

describe('createStorageVault：旧 extractable 安装迁移', () => {
  it('旧 aes-gcm-master 值 → 新 non-extractable v2 → 旧 key 删除；值保持可读', async () => {
    const legacyKey = await generateAes256Key({ extractable: true })
    expect(legacyKey.extractable).toBe(true)
    localStorage.setItem('WA__RSA_PRIVATE_KEY', await encodeLegacyValue(legacyKey, 'pem-private'))
    localStorage.setItem('WA__RSA_PUBLIC_KEY', await encodeLegacyValue(legacyKey, 'pem-public'))
    localStorage.setItem('WA__REMEMBER', await encodeLegacyValue(legacyKey, 'remember-json'))
    localStorage.setItem('WA__LOCALE', 'zh_CN') // unrelated plaintext
    const fake = createFakeVault({ [LEGACY_MASTER_KEY_ID]: legacyKey })

    const vault = await createStorageVault(fake.connect())
    const state = vault.getMigrationState()
    expect(state.status).toBe('complete')
    expect(state.migrated.sort()).toEqual(
      ['WA__RSA_PUBLIC_KEY', 'WA__RSA_PRIVATE_KEY', 'WA__REMEMBER'].sort(),
    )
    expect(state.legacyKeyRetired).toBe(true)
    expect(fake.values.has(LEGACY_MASTER_KEY_ID)).toBe(false)
    expect(fake.deletes).toContain(LEGACY_MASTER_KEY_ID)

    const newKey = vault.keyring.currentKey()
    expect(newKey).not.toBe(legacyKey)
    expect(newKey.extractable).toBe(false)
    await expect(globalThis.crypto.subtle.exportKey('raw', newKey)).rejects.toThrow()

    for (const key of ['WA__RSA_PUBLIC_KEY', 'WA__RSA_PRIVATE_KEY', 'WA__REMEMBER']) {
      expect(localStorage.getItem(key)!.startsWith(STORAGE_RECORD_PREFIX)).toBe(true)
    }
    await expect(vault.get('WA__RSA_PRIVATE_KEY')).resolves.toBe('pem-private')
    await expect(vault.get('WA__RSA_PUBLIC_KEY')).resolves.toBe('pem-public')
    await expect(vault.get('WA__REMEMBER')).resolves.toBe('remember-json')
    expect(localStorage.getItem('WA__LOCALE')).toBe('zh_CN')
  })

  it('迁移失败 ⇒ 旧 key 保留（双读）、好值已 v2、坏值抛错；修复后重试幂等完成', async () => {
    const legacyKey = await generateAes256Key({ extractable: true })
    localStorage.setItem('WA__RSA_PUBLIC_KEY', await encodeLegacyValue(legacyKey, 'pem-public'))
    localStorage.setItem('WA__RSA_PRIVATE_KEY', 'AAAA-broken-legacy')
    const fake = createFakeVault({ [LEGACY_MASTER_KEY_ID]: legacyKey })

    const vault = await createStorageVault(fake.connect())
    const failedState = vault.getMigrationState()
    expect(failedState.status).toBe('failed')
    expect(failedState.legacyKeyRetired).toBe(false)
    expect(failedState.failed).toEqual(['WA__RSA_PRIVATE_KEY'])
    expect(fake.values.has(LEGACY_MASTER_KEY_ID)).toBe(true)
    await expect(vault.get('WA__RSA_PUBLIC_KEY')).resolves.toBe('pem-public')
    await expectCode(vault.get('WA__RSA_PRIVATE_KEY'), 'corrupt')

    // fix the bad legacy value, then retry; old key removed only after full verification
    localStorage.setItem('WA__RSA_PRIVATE_KEY', await encodeLegacyValue(legacyKey, 'pem-private'))
    const retried = await vault.migrateLegacy()
    expect(retried.status).toBe('complete')
    expect(retried.legacyKeyRetired).toBe(true)
    expect(fake.values.has(LEGACY_MASTER_KEY_ID)).toBe(false)
    await expect(vault.get('WA__RSA_PRIVATE_KEY')).resolves.toBe('pem-private')
  })

  it('createIdbKeyringPort.replace 是 revision CAS（旧 revision 拒绝）', async () => {
    const fake = createFakeVault()
    const vault = await createStorageVault(fake.connect())
    const port = createIdbKeyringPort(fake.connect())
    const state = (await port.load())!
    expect(state.revision).toBe(1)
    const next = {
      ...state,
      revision: state.revision + 1,
      nextGeneration: state.nextGeneration + 1,
    }
    expect(await port.replace(0, next)).toBe(false)
    expect(await port.replace(1, next)).toBe(true)
    expect(await port.replace(1, { ...next, revision: 3 })).toBe(false)
    expect((await port.load())?.revision).toBe(2)
    void vault
  })
})
