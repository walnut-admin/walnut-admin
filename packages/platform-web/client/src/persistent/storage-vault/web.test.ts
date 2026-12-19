import type { MemoryStorage, SharedKeyringStore } from './__tests__/fakes'
import type { WebStorageVaultOptions } from './web'
import {
  aesGcmEncrypt,
  bytesToBase64,
  decryptResponseField,
  encodeV1ResponseEnvelope,
  generateAes256Key,
  generateRsaOaepKeyPairPem,
  importRsaPublicKey,
  rsaOaepEncrypt,
  wrapV1KeyMaterial,
} from '@walnut/crypto-sdk'
import { isStorageError, parseRecord, STORAGE_RECORD_PREFIX } from '@walnut/storage-sdk'
import { describe, expect, it } from 'vitest'
import {
  createLegacyMasterKey,
  createMemoryKeyringPort,
  createMemoryStorage,
  createSharedKeyringStore,
  createSharedLock,
  encodeLegacyValue,
} from './__tests__/fakes'
import { openWebStorageVault } from './web'

const NS = 'walnut-admin.local-storage'
const LEGACY_KEYS = ['WA__RSA_PUBLIC_KEY', 'WA__RSA_PRIVATE_KEY', 'WA__REMEMBER'] as const

async function expectCode(promise: Promise<unknown>, code: string, reason?: string): Promise<void> {
  try {
    await promise
    throw new Error('expected reject')
  } catch (error) {
    expect(isStorageError(error)).toBe(true)
    if (!isStorageError(error)) return
    expect(error.code).toBe(code)
    if (reason !== undefined) expect(error.reason).toBe(reason)
  }
}

function options(
  shared: SharedKeyringStore,
  storage: MemoryStorage,
  extra: Partial<WebStorageVaultOptions> = {},
): WebStorageVaultOptions {
  return {
    namespace: NS,
    storage,
    keyringPort: createMemoryKeyringPort(shared),
    legacyKeys: LEGACY_KEYS,
    lock: createSharedLock(),
    ...extra,
  }
}

interface LegacyEnv {
  shared: SharedKeyringStore
  storage: MemoryStorage
  legacyKey: CryptoKey
}

async function createLegacyEnv(entries: Record<string, string>): Promise<LegacyEnv> {
  const legacyKey = await createLegacyMasterKey()
  expect(legacyKey.extractable).toBe(true)
  const storage = createMemoryStorage()
  for (const [key, plaintext] of Object.entries(entries)) {
    storage.map.set(key, await encodeLegacyValue(legacyKey, plaintext))
  }
  const shared = createSharedKeyringStore({ legacyKey })
  return { shared, storage, legacyKey }
}

const SAMPLE = {
  publicPem: '-----BEGIN PUBLIC KEY-----\nTEST-ONLY-PUBLIC\n-----END PUBLIC KEY-----',
  privatePem: '-----BEGIN PRIVATE KEY-----\nTEST-ONLY-PRIVATE\n-----END PRIVATE KEY-----',
  remember: '{"v":{"userName":"admin","password":"not-a-real-password"},"e":null}',
}

describe('web adapter: new install gets a non-extractable key (no legacy)', () => {
  it('generates extractable=false root key; exportKey fails; records are v2', async () => {
    const shared = createSharedKeyringStore()
    const storage = createMemoryStorage()
    const vault = await openWebStorageVault(options(shared, storage))
    const key = vault.keyring.currentKey()
    expect(key.extractable).toBe(false)
    await expect(globalThis.crypto.subtle.exportKey('raw', key)).rejects.toThrow()
    expect(shared.keyring?.keys).toHaveLength(1)
    expect(shared.keyringWrites).toBe(1)
    expect(shared.legacyKey).toBeNull()
    expect(vault.getMigrationState().status).toBe('no-legacy')

    await vault.set('WA__RSA_PRIVATE_KEY', SAMPLE.privatePem)
    const raw = storage.map.get('WA__RSA_PRIVATE_KEY')!
    expect(raw.startsWith(STORAGE_RECORD_PREFIX)).toBe(true)
    expect(raw).not.toContain('TEST-ONLY-PRIVATE')
    expect(parseRecord(raw).kid).toBe(vault.keyring.currentKid)
    await expect(vault.get('WA__RSA_PRIVATE_KEY')).resolves.toBe(SAMPLE.privatePem)

    // Reopen with a fresh vault object: same kid/key, data readable.
    const reopened = await openWebStorageVault(options(shared, storage))
    expect(reopened.keyring.currentKid).toBe(vault.keyring.currentKid)
    await expect(reopened.get('WA__RSA_PRIVATE_KEY')).resolves.toBe(SAMPLE.privatePem)
  })

  it('two tabs first-start converge on one non-extractable key (Web Locks + atomic createIfAbsent)', async () => {
    const shared = createSharedKeyringStore()
    const storage = createMemoryStorage()
    let generateCalls = 0
    const generateKey = async () => {
      generateCalls += 1
      return generateAes256Key({ extractable: false })
    }
    const lock = createSharedLock()
    const [a, b] = await Promise.all([
      openWebStorageVault(options(shared, storage, { generateKey, lock })),
      openWebStorageVault(options(shared, storage, { generateKey, lock })),
    ])
    // init is serialized by the lock: the second tab loads the first tab's ring.
    expect(generateCalls).toBe(1)
    expect(a.keyring.currentKid).toBe(b.keyring.currentKid)
    expect(shared.keyring?.keys).toHaveLength(1)
    expect(shared.keyringWrites).toBe(1)
    expect(a.keyring.currentKey().extractable).toBe(false)
    expect(b.keyring.currentKey().extractable).toBe(false)

    await a.set('k', 'from-a')
    await expect(b.get('k')).resolves.toBe('from-a')
  })
})

describe('web adapter: legacy extractable master → non-extractable migration', () => {
  it('migrates all enhancedAesGcmLocalStorage values, deletes the legacy key, data intact', async () => {
    const env = await createLegacyEnv({
      WA__RSA_PUBLIC_KEY: SAMPLE.publicPem,
      WA__RSA_PRIVATE_KEY: SAMPLE.privatePem,
      WA__REMEMBER: SAMPLE.remember,
    })
    const vault = await openWebStorageVault(options(env.shared, env.storage))

    const state = vault.getMigrationState()
    expect(state.status).toBe('complete')
    expect(state.migrated.sort()).toEqual([...LEGACY_KEYS].sort())
    expect(state.failed).toEqual([])
    expect(state.legacyKeyRetired).toBe(true)
    // old extractable key is gone and is not the new key
    expect(env.shared.legacyKey).toBeNull()
    expect(env.shared.legacyDeletes).toBe(1)
    const newKey = vault.keyring.currentKey()
    expect(newKey).not.toBe(env.legacyKey)
    expect(newKey.extractable).toBe(false)
    await expect(globalThis.crypto.subtle.exportKey('raw', newKey)).rejects.toThrow()
    expect(newKey.algorithm.name).toBe('AES-GCM')

    for (const key of LEGACY_KEYS) {
      const raw = env.storage.map.get(key)!
      expect(raw.startsWith(STORAGE_RECORD_PREFIX)).toBe(true)
      expect(parseRecord(raw).kid).toBe(vault.keyring.currentKid)
    }
    await expect(vault.get('WA__RSA_PUBLIC_KEY')).resolves.toBe(SAMPLE.publicPem)
    await expect(vault.get('WA__RSA_PRIVATE_KEY')).resolves.toBe(SAMPLE.privatePem)
    await expect(vault.get('WA__REMEMBER')).resolves.toBe(SAMPLE.remember)

    // new writes are v2 with the new kid
    await vault.set('WA__REMEMBER', '{"v":{"userName":"new"},"e":null}')
    expect(parseRecord(env.storage.map.get('WA__REMEMBER')!).kid).toBe(vault.keyring.currentKid)

    // idempotent: fresh vault (restart) reads everything; nothing left to migrate
    const reopened = await openWebStorageVault(options(env.shared, env.storage))
    expect(reopened.getMigrationState().status).toBe('no-legacy')
    await expect(reopened.get('WA__RSA_PRIVATE_KEY')).resolves.toBe(SAMPLE.privatePem)
    await expect(reopened.migrateLegacy()).resolves.toMatchObject({ status: 'no-legacy' })
  })

  it('crash after all v2 writes but before legacy-key deletion recovers idempotently', async () => {
    const env = await createLegacyEnv({
      WA__RSA_PUBLIC_KEY: SAMPLE.publicPem,
      WA__RSA_PRIVATE_KEY: SAMPLE.privatePem,
    })
    await openWebStorageVault(options(env.shared, env.storage))
    const kidBefore = env.shared.keyring?.currentKid

    // Simulate a crash that resurrects the legacy key after migration.
    env.shared.legacyKey = env.legacyKey
    const recovered = await openWebStorageVault(options(env.shared, env.storage))
    const state = recovered.getMigrationState()
    expect(state.status).toBe('complete')
    expect(state.migrated).toEqual([])
    expect(state.alreadyMigrated.sort()).toEqual(['WA__RSA_PRIVATE_KEY', 'WA__RSA_PUBLIC_KEY'])
    expect(env.shared.legacyKey).toBeNull()
    expect(env.shared.keyring?.currentKid).toBe(kidBefore)
    await expect(recovered.get('WA__RSA_PRIVATE_KEY')).resolves.toBe(SAMPLE.privatePem)
  })

  it('partial failure keeps the legacy key, dual-reads old values, writes only v2, then retries', async () => {
    const env = await createLegacyEnv({
      WA__RSA_PUBLIC_KEY: SAMPLE.publicPem,
      WA__RSA_PRIVATE_KEY: SAMPLE.privatePem,
    })
    // Corrupt one legacy ciphertext.
    env.storage.map.set('WA__RSA_PRIVATE_KEY', 'AAAA-not-a-valid-legacy-ciphertext')
    const vault = await openWebStorageVault(options(env.shared, env.storage))
    const state = vault.getMigrationState()
    expect(state.status).toBe('failed')
    expect(state.legacyKeyRetired).toBe(false)
    expect(state.migrated).toEqual(['WA__RSA_PUBLIC_KEY'])
    expect(state.failed).toEqual(['WA__RSA_PRIVATE_KEY'])
    expect(state.errors.length).toBeGreaterThan(0)
    expect(env.shared.legacyKey).toBe(env.legacyKey) // never deleted on failure

    // good key is v2 & readable; corrupt legacy value fails closed (not null)
    expect(env.storage.map.get('WA__RSA_PUBLIC_KEY')!.startsWith(STORAGE_RECORD_PREFIX)).toBe(true)
    await expect(vault.get('WA__RSA_PUBLIC_KEY')).resolves.toBe(SAMPLE.publicPem)
    await expectCode(vault.get('WA__RSA_PRIVATE_KEY'), 'corrupt')

    // dual read still works for a remaining legacy value; set writes v2 only
    const legacyOnly = await encodeLegacyValue(env.legacyKey, 'legacy-note')
    env.storage.map.set('WA__REMEMBER', legacyOnly)
    await expect(vault.get('WA__REMEMBER')).resolves.toBe('legacy-note')
    await vault.set('WA__REMEMBER', 'new-remember')
    const rememberRaw = env.storage.map.get('WA__REMEMBER')!
    expect(rememberRaw.startsWith(STORAGE_RECORD_PREFIX)).toBe(true)
    expect(parseRecord(rememberRaw).kid).toBe(vault.keyring.currentKid)
    await expect(vault.get('WA__REMEMBER')).resolves.toBe('new-remember')

    // operator fixes the corrupt legacy value; explicit retry completes migration
    env.storage.map.set(
      'WA__RSA_PRIVATE_KEY',
      await encodeLegacyValue(env.legacyKey, SAMPLE.privatePem),
    )
    const retried = await vault.migrateLegacy()
    expect(retried.status).toBe('complete')
    expect(retried.legacyKeyRetired).toBe(true)
    expect(retried.failed).toEqual([])
    expect(retried.migrated).toEqual(['WA__RSA_PRIVATE_KEY'])
    expect(retried.alreadyMigrated.slice().sort()).toEqual(
      ['WA__RSA_PUBLIC_KEY', 'WA__REMEMBER'].sort(),
    )
    expect(env.shared.legacyKey).toBeNull()
    await expect(vault.get('WA__RSA_PRIVATE_KEY')).resolves.toBe(SAMPLE.privatePem)
    await expect(vault.get('WA__REMEMBER')).resolves.toBe('new-remember')
    await expect(vault.get('WA__RSA_PUBLIC_KEY')).resolves.toBe(SAMPLE.publicPem)
  })

  it('legacy-readonly mode (no allowlist) dual-reads but never retires the old key', async () => {
    const env = await createLegacyEnv({ WA__RSA_PUBLIC_KEY: SAMPLE.publicPem })
    const vault = await openWebStorageVault(options(env.shared, env.storage, { legacyKeys: [] }))
    expect(vault.getMigrationState().status).toBe('legacy-readonly')
    expect(env.shared.legacyKey).toBe(env.legacyKey)
    await expect(vault.get('WA__RSA_PUBLIC_KEY')).resolves.toBe(SAMPLE.publicPem)
    expect(env.storage.map.get('WA__RSA_PUBLIC_KEY')!.startsWith(STORAGE_RECORD_PREFIX)).toBe(false)

    await vault.set('WA__RSA_PUBLIC_KEY', 'rotated-value')
    expect(env.storage.map.get('WA__RSA_PUBLIC_KEY')!.startsWith(STORAGE_RECORD_PREFIX)).toBe(true)
    await expect(vault.get('WA__RSA_PUBLIC_KEY')).resolves.toBe('rotated-value')
    await expect(vault.migrateLegacy()).resolves.toMatchObject({ status: 'legacy-readonly' })
    expect(env.shared.legacyKey).toBe(env.legacyKey)
  })

  it('after the legacy key is retired, an old-format value fails closed (no silent legacy fallback)', async () => {
    const env = await createLegacyEnv({ WA__RSA_PUBLIC_KEY: SAMPLE.publicPem })
    const vault = await openWebStorageVault(options(env.shared, env.storage))
    expect(vault.getMigrationState().status).toBe('complete')
    env.storage.map.set(
      'WA__RSA_PRIVATE_KEY',
      await encodeLegacyValue(env.legacyKey, 'late-legacy-value'),
    )
    // allowlisted key + no legacy key → missing-key (not corrupt-swallowed-null)
    await expectCode(vault.get('WA__RSA_PRIVATE_KEY'), 'missing-key', 'legacy-key-unavailable')
    // non-allowlisted non-v2 value → corrupt
    env.storage.map.set('SOME_OTHER_KEY', 'some-plaintext')
    await expectCode(vault.get('SOME_OTHER_KEY'), 'corrupt', 'unexpected-format')
  })

  it('decrypts an RSA response with the migrated client PEM pair (real WebCrypto)', async () => {
    const pair = await generateRsaOaepKeyPairPem()
    const env = await createLegacyEnv({
      WA__RSA_PUBLIC_KEY: pair.publicKey,
      WA__RSA_PRIVATE_KEY: pair.privateKey,
    })
    const vault = await openWebStorageVault(options(env.shared, env.storage))
    expect(vault.getMigrationState().status).toBe('complete')

    const privatePem = await vault.get('WA__RSA_PRIVATE_KEY')
    expect(privatePem).toBe(pair.privateKey)

    // Simulate the server response envelope `{cipher,key}` (60-byte key blob wrapped by client RSA pub).
    const serverPlaintext = '{"aesKey":"server-sign-secret-value"}'
    const oneTimeKey = await generateAes256Key({ extractable: true })
    const rawKey = new Uint8Array(await globalThis.crypto.subtle.exportKey('raw', oneTimeKey))
    const { iv, ct, tag } = await aesGcmEncrypt({ key: rawKey, plaintext: serverPlaintext })
    const wrappedKey = await wrapV1KeyMaterial({ key: rawKey, iv, tag }, pair.publicKey)
    const envelope = encodeV1ResponseEnvelope({ cipher: bytesToBase64(ct), key: wrappedKey })

    await expect(decryptResponseField(envelope, privatePem!)).resolves.toBe(serverPlaintext)

    // Also prove the public PEM still matches: wrapping a fresh blob with it works via the private PEM.
    const wrapped2 = await rsaOaepEncrypt(
      await importRsaPublicKey(pair.publicKey),
      new Uint8Array(60),
    )
    expect(wrapped2.length).toBe(256)
  })
})

describe('web adapter: rotation across tabs', () => {
  it('rotate re-encrypts all records; concurrent rotate from two tabs converges on one generation', async () => {
    const shared = createSharedKeyringStore()
    const storage = createMemoryStorage()
    const lock = createSharedLock()
    const a = await openWebStorageVault(options(shared, storage, { lock }))
    const b = await openWebStorageVault(options(shared, storage, { lock }))
    await a.set('a', 'alpha')
    await a.set('b', 'beta')
    const oldKid = a.keyring.currentKid

    const [ra, rb] = await Promise.all([a.rotate(), b.rotate()])
    const rotated = [ra, rb].filter((result) => result.rotated)
    const adopted = [ra, rb].filter((result) => !result.rotated)
    expect(rotated).toHaveLength(1)
    expect(adopted).toHaveLength(1)
    expect(ra.kid).toBe(rb.kid)
    expect(ra.kid).not.toBe(oldKid)
    expect(rotated[0]!.reencrypt.reencrypted).toBe(2)
    expect(adopted[0]!.reencrypt.reencrypted).toBe(0)

    expect(parseRecord(storage.map.get('a')!).kid).toBe(ra.kid)
    expect(parseRecord(storage.map.get('b')!).kid).toBe(ra.kid)
    await expect(a.get('a')).resolves.toBe('alpha')
    await expect(b.get('b')).resolves.toBe('beta')
    // both tabs can still decrypt old records (dual read) and old key is retained
    expect(shared.keyring?.keys).toHaveLength(2)
    expect(shared.keyring?.currentKid).toBe(ra.kid)

    // a tab that has not refreshed still writes with the current kid after refresh
    await b.set('c', 'gamma')
    expect(parseRecord(storage.map.get('c')!).kid).toBe(ra.kid)

    // retire old key on one tab; the other tab's reads converge (refresh)
    await a.keyring.retire(oldKid)
    await expect(b.get('a')).resolves.toBe('alpha')
    await expect(b.keyring.resolveKey(oldKid)).resolves.toBeUndefined()
  })

  it('rotate({ retireOldKeys: true }) retires old generations only after re-encrypt; retireOldKeys() is explicit', async () => {
    const shared = createSharedKeyringStore()
    const storage = createMemoryStorage()
    const vault = await openWebStorageVault(options(shared, storage))
    await vault.set('a', 'alpha')
    await vault.set('b', 'beta')
    const k1 = vault.keyring.currentKid

    const first = await vault.rotate()
    expect(first.rotated).toBe(true)
    expect(first.retired).toEqual([])
    // 默认行为保持双读：旧 generation 仍在 ring，旧记录已在 k2。
    expect(shared.keyring?.keys).toHaveLength(2)
    expect(parseRecord(storage.map.get('a')!).kid).toBe(first.kid)

    // 第二次显式带退役：重加密成功后才退役全部旧 generation。
    const second = await vault.rotate({ retireOldKeys: true })
    expect(second.rotated).toBe(true)
    expect(second.retired.sort()).toEqual([k1, first.kid].sort())
    expect(second.reencrypt.reencrypted).toBe(2)
    expect(shared.keyring?.keys).toHaveLength(1)
    expect(shared.keyring?.currentKid).toBe(second.kid)
    await expect(vault.keyring.resolveKey(k1)).resolves.toBeUndefined()
    await expect(vault.keyring.resolveKey(first.kid)).resolves.toBeUndefined()
    expect(parseRecord(storage.map.get('a')!).kid).toBe(second.kid)
    await expect(vault.get('a')).resolves.toBe('alpha')
    await expect(vault.get('b')).resolves.toBe('beta')
  })

  it('retireOldKeys() is an explicit second step after re-encrypt; old generation can then no longer be resolved', async () => {
    const shared = createSharedKeyringStore()
    const storage = createMemoryStorage()
    const vault = await openWebStorageVault(options(shared, storage))
    await vault.set('a', 'alpha')
    const oldKid = vault.keyring.currentKid
    await vault.rotate()
    const newKid = vault.keyring.currentKid
    // 旧 gen 仍在（双读）；reencryptAll 幂等确认所有记录已是当前 kid。
    await expect(vault.reencryptAll()).resolves.toMatchObject({ alreadyCurrent: 1, reencrypted: 0 })
    await expect(vault.retireOldKeys()).resolves.toEqual([oldKid])
    expect(shared.keyring?.keys).toHaveLength(1)
    expect(shared.keyring?.currentKid).toBe(newKid)
    await expect(vault.get('a')).resolves.toBe('alpha')
    await expect(vault.keyring.resolveKey(oldKid)).resolves.toBeUndefined()
  })

  it('failed migration still blocks legacy key retirement; close() drops key handles', async () => {
    const env = await createLegacyEnv({ WA__RSA_PUBLIC_KEY: 'not-migratable' })
    // Make the "legacy value" actually unmigratable base64.
    env.storage.map.set('WA__RSA_PUBLIC_KEY', 'AAAA')
    const vault = await openWebStorageVault(options(env.shared, env.storage))
    expect(vault.getMigrationState().status).toBe('failed')
    expect(env.shared.legacyKey).toBe(env.legacyKey)
    vault.close()
    await expectCode(vault.get('WA__RSA_PUBLIC_KEY'), 'unavailable')
    expect(() => vault.keyring.currentKey()).toThrow()
  })
})

describe('web adapter: migration never touches unrelated keys', () => {
  it('only allowlisted keys are inspected; other legacy-looking values stay untouched', async () => {
    const env = await createLegacyEnv({ WA__RSA_PUBLIC_KEY: SAMPLE.publicPem })
    const legacyOther = await encodeLegacyValue(env.legacyKey, 'other-secret')
    env.storage.map.set('WA__ACCESS_TOKEN', legacyOther)
    env.storage.map.set('PLAIN_SETTING', 'plain-value')

    const vault = await openWebStorageVault(options(env.shared, env.storage))
    expect(vault.getMigrationState().status).toBe('complete')
    expect(env.storage.map.get('WA__ACCESS_TOKEN')).toBe(legacyOther)
    expect(env.storage.map.get('PLAIN_SETTING')).toBe('plain-value')
    // legacy key retired → non-allowlisted legacy value is not decrypted, and never mistaken for a v2 record
    await expectCode(vault.get('WA__ACCESS_TOKEN'), 'corrupt')
  })
})
