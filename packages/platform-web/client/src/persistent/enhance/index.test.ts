import { aesGcmEncrypt, bytesToBase64, concatBytes, generateAes256Key } from '@walnut/crypto-sdk'
import { STORAGE_RECORD_PREFIX } from '@walnut/storage-sdk'
import { beforeEach, describe, expect, it } from 'vitest'
import { createStorageVault, LEGACY_MASTER_KEY_ID } from '../idb'
import { createFakeVault } from '../idb/__tests__/fake-idb'
import { asyncLocalStorage } from '../storage/localStorage'
import { enhancedAesGcmLocalStorage } from './index'

/** 旧 `enhancedAesGcmLocalStorage` 密文形状：base64(iv | ct | tag)，无 AAD。 */
async function encodeLegacyValue(key: CryptoKey, plaintext: string): Promise<string> {
  const { iv, ct, tag } = await aesGcmEncrypt({ key, plaintext })
  return bytesToBase64(concatBytes(iv, ct, tag))
}

beforeEach(() => {
  localStorage.clear()
})

describe('enhancedAesGcmLocalStorage → Web storage vault adapter', () => {
  it('旧安装：读取时自动迁移为 non-extractable v2 记录，写入/读取/删除/清理走 vault', async () => {
    const legacyKey = await generateAes256Key({ extractable: true })
    localStorage.setItem('WA__RSA_PRIVATE_KEY', await encodeLegacyValue(legacyKey, 'pem-private'))
    localStorage.setItem('WA__RSA_PUBLIC_KEY', await encodeLegacyValue(legacyKey, 'pem-public'))
    localStorage.setItem('WA__LOCALE', 'zh_CN')
    const fake = createFakeVault({ [LEGACY_MASTER_KEY_ID]: legacyKey })

    const vaultPromise = createStorageVault(fake.connect())
    const storage = enhancedAesGcmLocalStorage(true, () => vaultPromise)

    await expect(storage.getItem('WA__RSA_PRIVATE_KEY')).resolves.toBe('pem-private')
    expect(localStorage.getItem('WA__RSA_PRIVATE_KEY')!.startsWith(STORAGE_RECORD_PREFIX)).toBe(
      true,
    )
    await expect(storage.getItem('missing-key')).resolves.toBeNull()
    await expect(storage.getItem('WA__RSA_PUBLIC_KEY')).resolves.toBe('pem-public')
    expect(fake.values.has(LEGACY_MASTER_KEY_ID)).toBe(false)

    const vault = await vaultPromise
    expect(vault.keyring.currentKey().extractable).toBe(false)

    await storage.setItem('WA__REMEMBER', '{"v":{"userName":"admin"},"e":null}')
    await expect(storage.getItem('WA__REMEMBER')).resolves.toBe(
      '{"v":{"userName":"admin"},"e":null}',
    )
    expect(localStorage.getItem('WA__REMEMBER')!.startsWith(STORAGE_RECORD_PREFIX)).toBe(true)

    await storage.removeItem('WA__REMEMBER')
    await expect(storage.getItem('WA__REMEMBER')).resolves.toBeNull()

    // length / key still expose the localStorage view (historical contract)
    expect(storage.length).toBe(localStorage.length)
    expect(storage.key(0)).toBe(localStorage.key(0))

    // clear() only clears this vault's namespace: unrelated plaintext keys stay
    await storage.clear()
    await expect(storage.getItem('WA__RSA_PRIVATE_KEY')).resolves.toBeNull()
    expect(localStorage.getItem('WA__LOCALE')).toBe('zh_CN')
  })

  it('损坏的 v2 记录 → 抛 typed error（不吞 null）', async () => {
    const fake = createFakeVault()
    const vaultPromise = createStorageVault(fake.connect())
    const storage = enhancedAesGcmLocalStorage(true, () => vaultPromise)
    await vaultPromise
    localStorage.setItem('WA__SOMETHING', `${STORAGE_RECORD_PREFIX}{broken`)
    await expect(storage.getItem('WA__SOMETHING')).rejects.toMatchObject({ code: 'corrupt' })
    await expect(storage.getItem('WA__SOMETHING')).rejects.toMatchObject({
      name: 'StorageError',
    })
  })

  it('forceEncrypt=false 仍是原样透传（历史行为）', () => {
    expect(enhancedAesGcmLocalStorage(false)).toBe(asyncLocalStorage)
  })
})
