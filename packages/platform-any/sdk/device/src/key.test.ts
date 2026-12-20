import type { RsaPrivateKeyHandle, RsaProvider } from '@walnut/crypto-sdk'
import type {
  DeviceKeyCryptoPort,
  DeviceKeyStorePort,
  DeviceRsaKeyRecord,
  DeviceRsaPrivateKeyHandle,
} from './ports'
import { bytesToBase64, createRsaProvider, rsaOaepEncrypt } from '@walnut/crypto-sdk'
import { describe, expect, it } from 'vitest'
import { sealResponseEnvelope } from './__tests__/fake-backend'
import { createTestClock } from './__tests__/harness'
import {
  createDeviceKeyCryptoPort,
  createDeviceKeyManager,
  createMemoryDeviceKeyStore,
  createWebCryptoDeviceKeyCryptoPort,
  DEVICE_RSA_KEY_KID_PREFIX,
  DEVICE_RSA_KEY_TTL_MS,
  isDeviceRsaKeyRecordExpired,
  isValidDeviceRsaKeyRecord,
} from './key'

const PUBLIC_PEM = `-----BEGIN PUBLIC KEY-----\n${'A'.repeat(160)}\n-----END PUBLIC KEY-----`

function fakeRecord(
  overrides: Partial<DeviceRsaKeyRecord<DeviceRsaPrivateKeyHandle>> = {},
): DeviceRsaKeyRecord<DeviceRsaPrivateKeyHandle> {
  return {
    v: 1,
    kid: 'dk1-0123456789abcdef',
    publicKeyPem: PUBLIC_PEM,
    privateKey: { kind: 'webcrypto', type: 'private', key: {}, extractable: false },
    createdAt: 1000,
    expiresAt: 1000 + DEVICE_RSA_KEY_TTL_MS,
    ...overrides,
  }
}

function rsaProvider(): RsaProvider {
  return createRsaProvider({ prefer: 'webcrypto' })
}

describe('deviceRsaKeyRecord 校验 / TTL', () => {
  it('接受合法记录（kid 可缺省）；拒绝版本 / PEM / 私钥句柄 / 时间非法', () => {
    expect(isValidDeviceRsaKeyRecord(fakeRecord())).toBe(true)
    const { kid: _kid, ...withoutKid } = fakeRecord()
    expect(isValidDeviceRsaKeyRecord(withoutKid)).toBe(true)
    expect(isValidDeviceRsaKeyRecord(fakeRecord({ v: 2 as 1 }))).toBe(false)
    expect(isValidDeviceRsaKeyRecord(fakeRecord({ publicKeyPem: `${'x'.repeat(120)}` }))).toBe(
      false,
    )
    expect(
      isValidDeviceRsaKeyRecord(
        fakeRecord({ publicKeyPem: PUBLIC_PEM.replace('PUBLIC KEY', 'PRIVATE KEY') }),
      ),
    ).toBe(false)
    expect(isValidDeviceRsaKeyRecord({ ...fakeRecord(), privateKey: undefined })).toBe(false)
    expect(isValidDeviceRsaKeyRecord(fakeRecord({ createdAt: Number.NaN }))).toBe(false)
    expect(isValidDeviceRsaKeyRecord(fakeRecord({ expiresAt: 1000 }))).toBe(false)
    expect(isValidDeviceRsaKeyRecord(fakeRecord({ kid: 'bad kid!' }))).toBe(false)
    expect(isValidDeviceRsaKeyRecord(null)).toBe(false)
    expect(isValidDeviceRsaKeyRecord([])).toBe(false)
  })

  it('过期判据：now >= expiresAt 即过期（边界）', () => {
    const record = fakeRecord({ createdAt: 1000, expiresAt: 2000 })
    expect(isDeviceRsaKeyRecordExpired(record, 1999)).toBe(false)
    expect(isDeviceRsaKeyRecordExpired(record, 2000)).toBe(true)
    expect(isDeviceRsaKeyRecordExpired(record, 2001)).toBe(true)
  })
})

describe('createMemoryDeviceKeyStore', () => {
  it('createIfAbsent 只写一次（CAS）；remove(kid) 只在 kid 匹配时删除', async () => {
    const store = createMemoryDeviceKeyStore<DeviceRsaPrivateKeyHandle>()
    const first = fakeRecord()
    const second = fakeRecord({ kid: 'dk1-aaaaaaaaaaaaaaaa' })
    await expect(store.createIfAbsent(first)).resolves.toBe(first)
    await expect(store.createIfAbsent(second)).resolves.toBe(first)
    expect(store.peek()).toBe(first)
    await store.remove('dk1-other')
    expect(store.peek()).toBe(first)
    await store.remove('dk1-0123456789abcdef')
    expect(store.peek()).toBeNull()
    await expect(store.load()).resolves.toBeNull()
    await store.remove()
  })
})

describe('createDeviceKeyManager（真 WebCrypto RSA）', () => {
  it('ensureKeyPair：生成 RSA-OAEP 2048、kid / TTL / 持久化；再次调用复用同一钥', async () => {
    const clock = createTestClock(1_800_000_000_000)
    const provider = rsaProvider()
    const realCrypto = createDeviceKeyCryptoPort(provider)
    let keygens = 0
    const counted: DeviceKeyCryptoPort<RsaPrivateKeyHandle> = {
      ...realCrypto,
      generateKeyPair: async () => {
        keygens += 1
        return realCrypto.generateKeyPair()
      },
    }
    const store = createMemoryDeviceKeyStore<DeviceRsaPrivateKeyHandle>()
    const manager = createDeviceKeyManager({
      keyStore: store,
      keyCrypto: counted,
      clock,
    })
    const info = await manager.ensureKeyPair()
    expect(info.expired).toBe(false)
    expect(info.kid).toMatch(new RegExp(`^${DEVICE_RSA_KEY_KID_PREFIX}[0-9a-f]{16}$`))
    expect(info.publicKeyPem.startsWith('-----BEGIN PUBLIC KEY-----')).toBe(true)
    expect(info.createdAt).toBe(clock.now())
    expect(info.expiresAt).toBe(clock.now() + DEVICE_RSA_KEY_TTL_MS)
    expect(keygens).toBe(1)
    expect(store.peek()).not.toBeNull()
    expect(store.peek()?.kid).toBe(info.kid)
    expect(manager.getActivePrivateKey()).not.toBeNull()
    expect(manager.peekKeyInfo()?.kid).toBe(info.kid)

    const again = await manager.ensureKeyPair()
    expect(again).toEqual(info)
    expect(keygens).toBe(1)
  })

  it('并发 ensureKeyPair 单飞：只 keygen 一次、共享同一结果', async () => {
    const provider = rsaProvider()
    const realCrypto = createDeviceKeyCryptoPort(provider)
    let keygens = 0
    const counted: DeviceKeyCryptoPort<RsaPrivateKeyHandle> = {
      ...realCrypto,
      generateKeyPair: async () => {
        keygens += 1
        await new Promise((resolve) => setTimeout(resolve, 5))
        return realCrypto.generateKeyPair()
      },
    }
    const store = createMemoryDeviceKeyStore<DeviceRsaPrivateKeyHandle>()
    const manager = createDeviceKeyManager({ keyStore: store, keyCrypto: counted })
    const results = await Promise.all([
      manager.ensureKeyPair(),
      manager.ensureKeyPair(),
      manager.ensureKeyPair(),
    ])
    expect(keygens).toBe(1)
    expect(results[0]?.kid).toBe(results[1]?.kid)
    expect(results[1]?.kid).toBe(results[2]?.kid)
    expect(results[0]?.publicKeyPem).toBe(results[2]?.publicKeyPem)
  })

  it('过期记录不删：ensureKeyPair 返回 expired:true；旧记录 / 私钥句柄仍在（供 root 走旧钥 proof 换钥）', async () => {
    const clock = createTestClock(1_800_000_000_000)
    const manager = createDeviceKeyManager({
      keyStore: createMemoryDeviceKeyStore<DeviceRsaPrivateKeyHandle>(),
      keyCrypto: createDeviceKeyCryptoPort(rsaProvider()),
      clock,
      keyTtlMs: 1000,
    })
    const first = await manager.ensureKeyPair()
    expect(first.expired).toBe(false)
    clock.advance(999)
    expect((await manager.ensureKeyPair()).expired).toBe(false)
    clock.advance(1)
    const stored = await manager.inspectStoredKey()
    expect(stored?.info.expired).toBe(true)
    expect(stored?.info.kid).toBe(first.kid)
    expect(manager.peekKeyInfo()?.expired).toBe(true)
    expect(await manager.ensureKeyPair()).toMatchObject({ kid: first.kid, expired: true })
    expect(manager.getActivePrivateKey()).not.toBeNull()
    // 未删记录：下一次 inspect 仍看得到旧记录。
    expect((await manager.inspectStoredKey())?.info.kid).toBe(first.kid)
  })

  it('损坏记录：清掉并重建；store 读失败 → store-unavailable 且不删除', async () => {
    const corrupt = fakeRecord({ v: 9 as 1 })
    const store = createMemoryDeviceKeyStore<DeviceRsaPrivateKeyHandle>(corrupt)
    const manager = createDeviceKeyManager({
      keyStore: store,
      keyCrypto: createDeviceKeyCryptoPort(rsaProvider()),
    })
    const info = await manager.ensureKeyPair()
    expect(info.expired).toBe(false)
    expect(isValidDeviceRsaKeyRecord(store.peek())).toBe(true)
    expect(store.peek()?.publicKeyPem).not.toBe(PUBLIC_PEM)

    let removed = 0
    const brokenStore: DeviceKeyStorePort<DeviceRsaPrivateKeyHandle> = {
      load: async () => {
        throw new Error('idb read failed')
      },
      createIfAbsent: async (candidate) => candidate,
      remove: async () => {
        removed += 1
      },
    }
    const broken = createDeviceKeyManager({
      keyStore: brokenStore,
      keyCrypto: createDeviceKeyCryptoPort(rsaProvider()),
    })
    await expect(broken.ensureKeyPair()).rejects.toMatchObject({
      code: 'store-unavailable',
      operation: 'load-key',
    })
    expect(removed).toBe(0)
  })

  it('随机源 / keygen 失败分别归一为 random-unavailable / crypto-unavailable，且不落盘', async () => {
    const provider = rsaProvider()
    const baseCrypto = createDeviceKeyCryptoPort(provider)
    let store = createMemoryDeviceKeyStore<DeviceRsaPrivateKeyHandle>()
    const randomBroken = createDeviceKeyManager({
      keyStore: store,
      keyCrypto: baseCrypto,
      random: {
        randomBytes: () => {
          throw new Error('wx random pool exhausted')
        },
      },
    })
    await expect(randomBroken.ensureKeyPair()).rejects.toMatchObject({
      code: 'random-unavailable',
      operation: 'generate-key',
    })
    expect(store.peek()).toBeNull()

    const failingCrypto: DeviceKeyCryptoPort<RsaPrivateKeyHandle> = {
      generateKeyPair: async () => {
        throw new Error('keygen failed')
      },
      decryptChallenge: async () => '',
    }
    store = createMemoryDeviceKeyStore<DeviceRsaPrivateKeyHandle>()
    const cryptoBroken = createDeviceKeyManager({ keyStore: store, keyCrypto: failingCrypto })
    await expect(cryptoBroken.ensureKeyPair()).rejects.toMatchObject({
      code: 'crypto-unavailable',
      reason: 'keygen-failed',
    })
    expect(store.peek()).toBeNull()
  })

  it('generateCandidate 只生成不落盘；kid 由注入随机源决定', async () => {
    const provider = rsaProvider()
    const store = createMemoryDeviceKeyStore<DeviceRsaPrivateKeyHandle>()
    const manager = createDeviceKeyManager({
      keyStore: store,
      keyCrypto: createDeviceKeyCryptoPort(provider),
      random: { randomBytes: () => new Uint8Array(8).fill(0xab) },
    })
    const candidate = await manager.generateCandidate()
    expect(candidate.kid).toBe('dk1-abababababababab')
    expect(candidate.v).toBe(1)
    expect(isValidDeviceRsaKeyRecord(candidate)).toBe(true)
    expect(store.peek()).toBeNull()
    expect(manager.getActivePrivateKey()).toBeNull()
  })

  it('commitCandidate：remove 旧 → createIfAbsent 新 → 缓存切新；removeLocalKey 清缓存与 store', async () => {
    const store = createMemoryDeviceKeyStore<DeviceRsaPrivateKeyHandle>()
    const manager = createDeviceKeyManager({
      keyStore: store,
      keyCrypto: createDeviceKeyCryptoPort(rsaProvider()),
    })
    await manager.ensureKeyPair()
    const previous = store.peek()
    expect(previous).not.toBeNull()
    const previousRecord = previous as DeviceRsaKeyRecord<DeviceRsaPrivateKeyHandle>
    const candidate = await manager.generateCandidate()
    const committed = await manager.commitCandidate(candidate, previousRecord)
    expect(committed.kid).toBe(candidate.kid)
    expect(store.peek()?.kid).toBe(candidate.kid)
    expect(manager.getActivePrivateKey()).toBe(candidate.privateKey)
    expect(manager.peekKeyInfo()?.kid).toBe(candidate.kid)

    await manager.removeLocalKey()
    expect(store.peek()).toBeNull()
    expect(manager.peekKeyInfo()).toBeNull()
    expect(manager.getActivePrivateKey()).toBeNull()
  })

  it('commitCandidate 冲突（store 返回另一把钥）→ key-commit-conflict，不静默接管', async () => {
    const candidate = fakeRecord({ kid: 'dk1-candidate00000000' })
    const winner = fakeRecord({
      kid: 'dk1-winner0000000000',
      publicKeyPem: PUBLIC_PEM.replaceAll('A', 'D'),
    })
    const store: DeviceKeyStorePort<DeviceRsaPrivateKeyHandle> = {
      load: async () => null,
      createIfAbsent: async () => winner,
      remove: async () => undefined,
    }
    const manager = createDeviceKeyManager({
      keyStore: store,
      keyCrypto: createDeviceKeyCryptoPort(rsaProvider()),
    })
    await expect(manager.commitCandidate(candidate, null)).rejects.toMatchObject({
      code: 'store-unavailable',
      reason: 'key-commit-conflict',
      operation: 'commit-key',
    })
    expect(manager.getActivePrivateKey()).toBeNull()
  })
})

describe('crypto port helpers（真 RSA 向量）', () => {
  it('createDeviceKeyCryptoPort(RsaProvider)：真 non-extractable RSA；解 challenge / v1 响应字段', async () => {
    const provider = rsaProvider()
    const port = createDeviceKeyCryptoPort(provider)
    const pair = await port.generateKeyPair()
    expect(pair.publicKeyPem.startsWith('-----BEGIN PUBLIC KEY-----')).toBe(true)
    expect(pair.privateKey.extractable).toBe(false)
    expect(pair.privateKey.kind).toBe('webcrypto')

    const nonce = 'nonce-9c2f1b7a-验证'
    const ciphertext = bytesToBase64(await rsaOaepEncrypt(pair.publicKeyPem, nonce))
    await expect(port.decryptChallenge(pair.privateKey, ciphertext)).resolves.toBe(nonce)

    const aesKey = 'a'.repeat(43)
    const envelope = await sealResponseEnvelope(pair.publicKeyPem, aesKey)
    await expect(port.decryptResponseField?.(envelope, pair.privateKey)).resolves.toBe(aesKey)
  })

  it('createDeviceKeyCryptoPort：注入的 decryptResponseField 优先；provider 句柄（含 pure-js）自动桥接解包', async () => {
    const provider = rsaProvider()
    let calls = 0
    const injected = createDeviceKeyCryptoPort(provider, {
      decryptResponseField: async () => {
        calls += 1
        return 'b'.repeat(43)
      },
    })
    expect(injected.decryptResponseField).toBeTypeOf('function')
    const pair = await injected.generateKeyPair()
    await expect(
      injected.decryptResponseField?.(envelopeOf(pair.publicKeyPem, 'x'), pair.privateKey),
    ).resolves.toBe('b'.repeat(43))
    expect(calls).toBe(1)

    const pureish: RsaProvider = { ...provider, kind: 'pure-js' }
    const bridged = createDeviceKeyCryptoPort(pureish)
    expect(bridged.decryptResponseField).toBeTypeOf('function')
    const bridgedPair = await bridged.generateKeyPair()
    const aesKey = 'e'.repeat(43)
    await expect(
      bridged.decryptResponseField?.(
        await sealResponseEnvelope(bridgedPair.publicKeyPem, aesKey),
        bridgedPair.privateKey,
      ),
    ).resolves.toBe(aesKey)
  })

  it('createDeviceKeyCryptoPort：无 WebCrypto 宿主可注入纯 JS aesGcm 端口', async () => {
    const provider = rsaProvider()
    let aesCalls = 0
    const port = createDeviceKeyCryptoPort(provider, {
      aesGcm: {
        encrypt: () => {
          throw new Error('encrypt must not be called by response unwrap')
        },
        decrypt: () => {
          aesCalls += 1
          return new TextEncoder().encode('d'.repeat(43))
        },
      },
    })
    const pair = await port.generateKeyPair()
    const envelope = await sealResponseEnvelope(pair.publicKeyPem, 'unused')
    await expect(port.decryptResponseField?.(envelope, pair.privateKey)).resolves.toBe(
      'd'.repeat(43),
    )
    expect(aesCalls).toBe(1)
  })

  it('createWebCryptoDeviceKeyCryptoPort：CryptoKey handle、extractable:false、解 challenge 与响应字段', async () => {
    const port = createWebCryptoDeviceKeyCryptoPort()
    const pair = await port.generateKeyPair()
    expect(pair.privateKey.extractable).toBe(false)
    expect(pair.privateKey.type).toBe('private')
    const nonce = 'nonce-webcrypto-vector'
    const ciphertext = bytesToBase64(await rsaOaepEncrypt(pair.publicKeyPem, nonce))
    await expect(port.decryptChallenge(pair.privateKey, ciphertext)).resolves.toBe(nonce)
    const aesKey = 'c'.repeat(43)
    const envelope = await sealResponseEnvelope(pair.publicKeyPem, aesKey)
    await expect(port.decryptResponseField?.(envelope, pair.privateKey)).resolves.toBe(aesKey)
  })
})

function envelopeOf(publicKeyPem: string, plaintext: string): string {
  // 同步占位仅用于确认注入函数被调用；不会被真正解包（内容不参与断言）。
  void publicKeyPem
  void plaintext
  return 'injected-envelope'
}
