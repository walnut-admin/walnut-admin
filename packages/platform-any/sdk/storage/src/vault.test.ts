import type { MemoryStorage, SharedKeyringStore } from './__tests__/fakes'
import type { StorageRecordV2 } from './record'
import { describe, expect, it } from 'vitest'
import {
  createMemoryKeyringPort,
  createMemoryStorage,
  createSharedKeyringStore,
} from './__tests__/fakes'
import { isStorageError, StorageError } from './errors'
import { Keyring } from './keyring'
import { encodeRecord, parseRecord, STORAGE_RECORD_PREFIX } from './record'
import { SecureVault } from './vault'

const NS = 'walnut-admin.local-storage'

async function setup(
  options: {
    shared?: SharedKeyringStore
    storage?: MemoryStorage
    namespace?: string
    now?: () => number
  } = {},
) {
  const shared = options.shared ?? createSharedKeyringStore()
  const storage = options.storage ?? createMemoryStorage()
  const keyring = await Keyring.open({ port: createMemoryKeyringPort(shared) })
  const vault = new SecureVault({
    keyring,
    storage,
    namespace: options.namespace ?? NS,
    ...(options.now ? { now: options.now } : {}),
  })
  return { shared, storage, keyring, vault }
}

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

describe('secure vault: namespaced KV round-trips', () => {
  it('set/get/has/remove + raw record carries kid/ns and no plaintext', async () => {
    const { vault, storage, keyring } = await setup()
    expect(await vault.get('missing')).toBeNull()
    expect(await vault.has('missing')).toBe(false)

    await vault.set('WA__RSA_PRIVATE_KEY', '-----BEGIN PRIVATE KEY-----秘密🔐')
    const raw = storage.map.get('WA__RSA_PRIVATE_KEY')!
    expect(raw.startsWith(STORAGE_RECORD_PREFIX)).toBe(true)
    expect(raw).not.toContain('PRIVATE KEY')
    expect(raw).not.toContain('秘密')
    const record = parseRecord(raw)
    expect(record.kid).toBe(keyring.currentKid)
    expect(record.ns).toBe(NS)
    expect(record.exp).toBeNull()

    await expect(vault.get('WA__RSA_PRIVATE_KEY')).resolves.toBe(
      '-----BEGIN PRIVATE KEY-----秘密🔐',
    )
    await expect(vault.has('WA__RSA_PRIVATE_KEY')).resolves.toBe(true)
    await vault.set('empty', '')
    await expect(vault.get('empty')).resolves.toBe('')
    await vault.set('long', 'x'.repeat(80_000))
    await expect(vault.get('long')).resolves.toBe('x'.repeat(80_000))

    await vault.remove('WA__RSA_PRIVATE_KEY')
    await expect(vault.get('WA__RSA_PRIVATE_KEY')).resolves.toBeNull()
    expect(storage.map.has('WA__RSA_PRIVATE_KEY')).toBe(false)
  })

  it('json helpers round-trip and reject invalid stored JSON', async () => {
    const { vault } = await setup()
    const value = { userName: 'admin', nested: [1, '二', null], ok: true }
    await vault.setJson('WA__REMEMBER', value)
    await expect(vault.getJson('WA__REMEMBER')).resolves.toEqual(value)
    await expect(vault.getJson('missing')).resolves.toBeNull()
    await vault.set('bad-json', '{not json')
    await expectCode(vault.getJson('bad-json'), 'corrupt', 'invalid-json')
    const circular: Record<string, unknown> = {}
    circular.self = circular
    await expectCode(vault.setJson('circular', circular), 'invalid-input')
  })

  it('expired records read as null and are cleaned up; future expiry still reads', async () => {
    let clock = 1_000_000
    const { vault, storage } = await setup({ now: () => clock })
    await vault.set('short', 'value', { exp: clock + 100 })
    await vault.set('long', 'value', { exp: clock + 10_000 })
    await expect(vault.get('short')).resolves.toBe('value')
    clock += 101
    await expect(vault.get('short')).resolves.toBeNull()
    expect(storage.map.has('short')).toBe(false)
    await expect(vault.get('long')).resolves.toBe('value')
    await expect(vault.keys()).resolves.toEqual(['long'])
  })

  it('clear() removes only v2 records of this namespace', async () => {
    const shared = createSharedKeyringStore()
    const storage = createMemoryStorage({ PLAIN: 'keep-me', WA__PLAIN: 'also-keep' })
    const a = await setup({ shared, storage, namespace: 'ns.a' })
    const b = await setup({ shared, storage, namespace: 'ns.b' })
    // Namespaces are AAD domains; when sharing one KV port they must use disjoint logical keys.
    await a.vault.set('a:k1', 'a1')
    await a.vault.set('a:k2', 'a2')
    await b.vault.set('b:k1', 'b1')
    await expect(a.vault.keys()).resolves.toEqual(['a:k1', 'a:k2'])
    await expect(a.vault.clear()).resolves.toBe(2)
    await expect(a.vault.get('a:k1')).resolves.toBeNull()
    await expect(b.vault.get('b:k1')).resolves.toBe('b1')
    expect(storage.map.get('PLAIN')).toBe('keep-me')
    expect(storage.map.get('WA__PLAIN')).toBe('also-keep')
  })
})

describe('secure vault: fail-closed errors (never null / plaintext)', () => {
  it('corrupt record, old v1-shaped value, unknown kid → typed error not null', async () => {
    const { vault, storage, keyring } = await setup()
    await vault.set('k', 'value')
    const raw = storage.map.get('k')!

    storage.map.set('k', 'garbage')
    await expectCode(vault.get('k'), 'corrupt')
    storage.map.set('k', raw.slice(0, -3))
    await expectCode(vault.get('k'), 'corrupt')
    storage.map.set('k', raw.replace('"v":2', '"v":3'))
    await expectCode(vault.get('k'), 'version')
    storage.map.set('k', 'aGVsbG8=') // legacy-looking base64 in a v2-only vault
    await expectCode(vault.get('k'), 'corrupt')

    const record = parseRecord(raw)
    const unknownKid: StorageRecordV2 = { ...record, kid: 'k9-0123456789abcdef' }
    storage.map.set('k', encodeRecord(unknownKid))
    await expectCode(vault.get('k'), 'missing-key', 'kid-not-in-keyring')
    expect(keyring.currentKid).not.toBe(unknownKid.kid)
  })

  it('substituting a ciphertext across records or namespaces is rejected (AAD)', async () => {
    const shared = createSharedKeyringStore()
    const storage = createMemoryStorage()
    const { vault } = await setup({ shared, storage })
    await vault.set('a', 'value-a')
    await vault.set('b', 'value-b')
    const rawA = storage.map.get('a')!
    storage.map.set('b', rawA)
    await expectCode(vault.get('b'), 'corrupt', 'authentication-failed')

    const other = await setup({ shared, storage, namespace: 'other.ns' })
    await other.vault.set('c', 'value-c')
    const rawC = storage.map.get('c')!
    storage.map.set('k', rawC)
    await expectCode(vault.get('k'), 'corrupt', 'namespace-mismatch')
  })

  it('set: quota / write failure keeps the old value and throws write-failed', async () => {
    const { vault, storage } = await setup()
    await vault.set('k', 'old')
    const before = storage.map.get('k')
    storage.failSet = true
    await expectCode(vault.set('k', 'new'), 'write-failed', 'set-item-failed')
    expect(storage.map.get('k')).toBe(before)
    await expect(vault.get('k')).resolves.toBe('old')
  })

  it('set: readback verification failure rolls back to previous raw value / removes a new key', async () => {
    const { vault, storage } = await setup()
    await vault.set('k', 'old')
    const before = storage.map.get('k')
    // One-shot tamper: the new write is stored corrupted, the rollback write is not.
    storage.tamperOnSet = () => {
      storage.tamperOnSet = null
      return 'corrupted-write'
    }
    await expectCode(vault.set('k', 'new'), 'write-failed', 'readback-verification-failed')
    expect(storage.map.get('k')).toBe(before)
    await expect(vault.get('k')).resolves.toBe('old')

    storage.tamperOnSet = () => {
      storage.tamperOnSet = null
      return 'corrupted-write'
    }
    await expectCode(vault.set('brand-new', 'new'), 'write-failed', 'readback-verification-failed')
    expect(storage.map.has('brand-new')).toBe(false)
    await expect(vault.get('brand-new')).resolves.toBeNull()
  })

  it('payload limit is enforced', async () => {
    const { vault, storage } = await setup()
    await expectCode(vault.set('big', 'a'.repeat(600 * 1024)), 'payload-too-large')
    expect(storage.map.has('big')).toBe(false)
  })

  it('a storage read error surfaces as unavailable (not null)', async () => {
    const storage = createMemoryStorage()
    const { vault } = await setup({ storage })
    await vault.set('k', 'v')
    const original = storage.getItem
    storage.getItem = () => {
      throw new Error('IO')
    }
    await expectCode(vault.get('k'), 'unavailable')
    storage.getItem = original
  })
})

describe('secure vault: write ordering and rotation', () => {
  it('concurrent writes / clear are applied in call order (slow encryption cannot land late)', async () => {
    const { vault } = await setup()
    const first = vault.set('k', 'one')
    const second = vault.set('k', 'two')
    await Promise.all([first, second])
    await expect(vault.get('k')).resolves.toBe('two')

    const third = vault.set('k', 'three')
    const cleared = vault.clear()
    await Promise.all([third, cleared])
    await expect(vault.get('k')).resolves.toBeNull()

    const fourth = vault.clear()
    const fifth = vault.set('k', 'after-clear')
    await Promise.all([fourth, fifth])
    await expect(vault.get('k')).resolves.toBe('after-clear')
  })

  it('rotate + progressive reencryptAll: old records stay readable, then move to the new kid', async () => {
    const { vault, keyring, storage } = await setup()
    await vault.set('a', 'alpha')
    await vault.set('b', 'beta')
    const oldKid = keyring.currentKid

    const rotation = await keyring.rotate()
    expect(rotation.rotated).toBe(true)
    // dual read: old records still decrypt before/while re-encrypting
    await expect(vault.get('a')).resolves.toBe('alpha')
    expect(parseRecord(storage.map.get('a')!).kid).toBe(oldKid)

    const summary = await vault.reencryptAll()
    expect(summary).toMatchObject({
      reencrypted: 2,
      alreadyCurrent: 0,
      expiredRemoved: 0,
      skipped: 0,
    })
    expect(parseRecord(storage.map.get('a')!).kid).toBe(rotation.kid)
    expect(parseRecord(storage.map.get('b')!).kid).toBe(rotation.kid)
    await expect(vault.get('a')).resolves.toBe('alpha')
    await expect(vault.get('b')).resolves.toBe('beta')
    await expect(vault.reencryptAll()).resolves.toMatchObject({
      reencrypted: 0,
      alreadyCurrent: 2,
    })

    // new writes use the new kid immediately
    await vault.set('c', 'gamma')
    expect(parseRecord(storage.map.get('c')!).kid).toBe(rotation.kid)

    // after re-encrypting everything the old key can be retired without data loss
    await keyring.retire(oldKid)
    await expect(vault.get('a')).resolves.toBe('alpha')
    await expect(vault.get('c')).resolves.toBe('gamma')
  })

  it('retiring an old key before re-encrypting makes its records fail closed (missing-key)', async () => {
    const { vault, keyring } = await setup()
    await vault.set('a', 'alpha')
    const oldKid = keyring.currentKid
    await keyring.rotate()
    await keyring.retire(oldKid)
    await expectCode(vault.get('a'), 'missing-key', 'kid-not-in-keyring')
  })

  it('reencryptAll rolls back per record when readback fails; the old record stays readable', async () => {
    const { vault, keyring, storage } = await setup()
    await vault.set('a', 'alpha')
    await vault.set('b', 'beta')
    const oldKid = keyring.currentKid
    await keyring.rotate()
    const oldRawA = storage.map.get('a')!

    storage.tamperOnSet = () => {
      storage.tamperOnSet = null
      return 'corrupt-write'
    }
    await expectCode(vault.reencryptAll(), 'write-failed', 'readback-verification-failed')
    expect(storage.map.get('a')).toBe(oldRawA)
    expect(parseRecord(storage.map.get('a')!).kid).toBe(oldKid)
    storage.tamperOnSet = null
    await expect(vault.get('a')).resolves.toBe('alpha')
    await expect(vault.get('b')).resolves.toBe('beta')

    // retry completes idempotently
    await expect(vault.reencryptAll()).resolves.toMatchObject({ reencrypted: 2 })
    await expect(vault.get('a')).resolves.toBe('alpha')
  })

  it('reencryptAll removes expired records and skips foreign entries', async () => {
    let clock = 5_000_000
    const { vault, keyring, storage } = await setup({ now: () => clock })
    storage.map.set('foreign-raw', 'hello')
    const other = await setup({
      shared: createSharedKeyringStore(),
      storage,
      namespace: 'other.ns',
    })
    await other.vault.set('foreign-v2', 'other')
    await vault.set('expired', 'x', { exp: clock + 10 })
    await vault.set('alive', 'y')
    await keyring.rotate()
    clock += 100
    const summary = await vault.reencryptAll()
    expect(summary.expiredRemoved).toBe(1)
    expect(summary.reencrypted).toBe(1)
    expect(summary.skipped).toBe(2)
    expect(storage.map.has('expired')).toBe(false)
    expect(storage.map.get('foreign-raw')).toBe('hello')
    await expect(other.vault.get('foreign-v2')).resolves.toBe('other')
  })

  it('tampered record kid + exp metadata are rejected', async () => {
    const { vault, storage } = await setup()
    await vault.set('k', 'v')
    const record = parseRecord(storage.map.get('k')!)
    // Future exp: not expired → reaches authentication; AAD binds exp → reject.
    storage.map.set('k', encodeRecord({ ...record, exp: Date.now() + 60_000 }))
    await expectCode(vault.get('k'), 'corrupt', 'authentication-failed')
    // Past exp would be treated as absent (expiry is AAD-bound), never as valid data.
    storage.map.set('k', encodeRecord({ ...record, exp: 1 }))
    await expect(vault.get('k')).resolves.toBeNull()
  })
})

describe('storage error secret hygiene', () => {
  it('never includes plaintext / ciphertext / key material in message or fields', async () => {
    const { vault, storage } = await setup()
    await vault.set('k', 'super-secret-plaintext')
    const raw = storage.map.get('k')!
    storage.map.set('k', raw.replace(recordTag(raw), 'AAAAAAAAAAAAAAAAAAAAAA=='))
    try {
      await vault.get('k')
      throw new Error('expected reject')
    } catch (error) {
      expect(error).toBeInstanceOf(StorageError)
      const serialized = JSON.stringify({
        ...(error as StorageError),
        message: (error as Error).message,
      })
      expect(serialized).not.toContain('super-secret-plaintext')
      expect(serialized).not.toContain(raw)
    }
  })
})

function recordTag(raw: string): string {
  return parseRecord(raw).tag
}
