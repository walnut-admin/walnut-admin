import type { DeviceRsaKeyPairRecord } from '@walnut/client/persistent/rsa-keypair/index'
import type {
  DeviceRsaKeyPairMigrationPorts,
  DeviceRsaKeyPairMigrationResult,
  LegacyDeviceRsaKeyPair,
} from '../device-rsa-keypair-migration'
import { webcrypto } from 'node:crypto'
import { createFakeVault } from '@walnut/client/persistent/idb/__tests__/fake-idb'
import {
  createDeviceRsaKeyPairStore,
  DEVICE_RSA_KEYPAIR_STORAGE_KEY,
  generateDeviceRsaKeyPairCandidate,
} from '@walnut/client/persistent/rsa-keypair/index'
import {
  aesGcmEncrypt,
  bytesToBase64,
  decryptResponseField,
  encodeV1ResponseEnvelope,
  exportAesKeyToRaw,
  generateAes256Key,
  generateRsaOaepKeyPairPem,
  wrapV1KeyMaterial,
} from '@walnut/crypto-sdk'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { migrateLegacyDeviceRsaKeyPair } from '../device-rsa-keypair-migration'

/**
 * Phase B 旧 PEM → non-extractable 设备 RSA 迁移状态机测试。
 *
 * 用真实 WebCrypto（Node 24 webcrypto）生成旧 PEM / 新 keypair、真实 v1 响应信封 +
 * `/sign/aes-key` 语义的 fake 服务端公钥状态；IDB 用 client 的 fake vault。
 * 覆盖：成功迁移（force 新公钥 + 新私钥验证 + 清旧 PEM）、验证失败回滚旧公钥、
 * force 失败保留 pending 后重试、崩溃续完（服务端已是新公钥时不重复 force）、
 * keygen 失败保留旧 PEM、no-legacy / already-migrated。
 */

const PLAINTEXT = 'unit-test-sign-aes-key-plaintext'

async function sealResponse(publicKeyPem: string, plaintext = PLAINTEXT): Promise<string> {
  const aesKey = await generateAes256Key({ extractable: true })
  const raw = await exportAesKeyToRaw(aesKey)
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12))
  const { ct, tag } = await aesGcmEncrypt({ key: raw, plaintext, iv })
  const wrapped = await wrapV1KeyMaterial({ key: raw, iv, tag }, publicKeyPem)
  return encodeV1ResponseEnvelope({ cipher: bytesToBase64(ct), key: wrapped })
}

interface HarnessOptions {
  /** 忽略对 v2 公钥的 force 注册（模拟服务端仍停在旧公钥）→ 触发验证失败回滚。 */
  ignoreNewRegister?: boolean
  /** 下一次 forceRegister 抛错（模拟网络失败/响应丢失）。 */
  failFirstRegister?: boolean
  /** 生成候选失败。 */
  failKeygen?: boolean
}

function createHarness(legacyPair: LegacyDeviceRsaKeyPair | null, options: HarnessOptions = {}) {
  const fake = createFakeVault()
  const store = createDeviceRsaKeyPairStore(fake.connect())
  let legacy: LegacyDeviceRsaKeyPair | null = legacyPair ? { ...legacyPair } : null
  let serverPublicKeyPem = legacyPair?.publicKeyPem ?? ''
  const registerCalls: string[] = []
  const verifyKeys: Array<CryptoKey | string> = []
  let failFirstRegister = options.failFirstRegister === true
  const ignoreNewRegister = options.ignoreNewRegister === true
  let activatedLegacyPem = ''

  const ports: DeviceRsaKeyPairMigrationPorts = {
    runExclusive: (task) => task(),
    readLegacy: async () => (legacy ? { ...legacy } : null),
    readStored: async () => await store.load(),
    createPendingCandidate: async () => {
      if (options.failKeygen) throw new Error('unit-test-keygen-failure')
      return await generateDeviceRsaKeyPairCandidate({ status: 'pending' })
    },
    storePendingIfAbsent: async (candidate) => await store.createIfAbsent(candidate),
    forceRegister: async (publicKeyPem) => {
      registerCalls.push(publicKeyPem)
      if (failFirstRegister) {
        failFirstRegister = false
        throw new Error('unit-test-register-failure')
      }
      if (ignoreNewRegister && publicKeyPem !== legacyPair?.publicKeyPem) return
      serverPublicKeyPem = publicKeyPem
    },
    verifyPrivateKey: async (privateKey) => {
      verifyKeys.push(privateKey)
      try {
        const encoded = await sealResponse(serverPublicKeyPem)
        return (await decryptResponseField(encoded, privateKey)) === PLAINTEXT
      } catch {
        return false
      }
    },
    activate: async (record, legacyPrivateKeyPem) => {
      const updated = await store.setStatus(record.kid, 'active')
      if (!updated) throw new Error('activation CAS conflict')
      activatedLegacyPem = legacyPrivateKeyPem
      legacy = null
    },
    rollback: async (kid, legacyPrivateKeyPem) => {
      await store.remove(kid)
      if (legacyPrivateKeyPem && legacyPair) {
        legacy = { publicKeyPem: legacyPair.publicKeyPem, privateKeyPem: legacyPrivateKeyPem }
      }
    },
  }

  return {
    fake,
    store,
    ports,
    registerCalls,
    verifyKeys,
    serverPem: () => serverPublicKeyPem,
    legacy: () => legacy,
    activatedLegacyPem: () => activatedLegacyPem,
    migrate: async (): Promise<DeviceRsaKeyPairMigrationResult> =>
      await migrateLegacyDeviceRsaKeyPair(ports),
  }
}

let legacyPair: LegacyDeviceRsaKeyPair

beforeAll(async () => {
  vi.stubGlobal('crypto', webcrypto)
  const pair = await generateRsaOaepKeyPairPem()
  legacyPair = { publicKeyPem: pair.publicKey, privateKeyPem: pair.privateKey }
})

describe('migrateLegacyDeviceRsaKeyPair：成功路径（旧 PEM → 新 non-extractable）', () => {
  it('生成 non-extractable keypair → force 登记新公钥 → 仅用新私钥解生效响应 → 标 active + 清旧 PEM', async () => {
    const h = createHarness(legacyPair)

    const result = await h.migrate()
    expect(result.status).toBe('migrated')

    const stored = await h.store.load()
    expect(stored?.status).toBe('active')
    expect(stored?.privateKey.extractable).toBe(false)
    await expect(globalThis.crypto.subtle.exportKey('pkcs8', stored!.privateKey)).rejects.toThrow()

    // 服务端改用新公钥；只 force 一次；新私钥单读验证成功（非双读兜底）。
    expect(h.serverPem()).toBe(stored?.publicKeyPem)
    expect(h.serverPem()).not.toBe(legacyPair.publicKeyPem)
    expect(h.registerCalls).toEqual([stored?.publicKeyPem])
    expect(h.verifyKeys).toHaveLength(1)
    expect(h.verifyKeys[0]).toBe(stored?.privateKey)

    // 新公钥加密的响应可由新私钥解开（真实 v1 信封）
    const encoded = await sealResponse(stored!.publicKeyPem)
    await expect(decryptResponseField(encoded, stored!.privateKey)).resolves.toBe(PLAINTEXT)

    // 旧 PEM 从持久状态移除，但内存 fallback 保留旧私钥给本页在途响应。
    expect(h.legacy()).toBeNull()
    expect(h.activatedLegacyPem()).toBe(legacyPair.privateKeyPem)
    expect(h.fake.values.has(DEVICE_RSA_KEYPAIR_STORAGE_KEY)).toBe(true)

    // 幂等：已完成后再调不重复 force。
    const callsBefore = h.registerCalls.length
    const second = await h.migrate()
    expect(second).toEqual({ status: 'already-migrated', kid: stored!.kid })
    expect(h.registerCalls.length).toBe(callsBefore)
  })
})

describe('migrateLegacyDeviceRsaKeyPair：失败回滚 / 重试 / 续完', () => {
  it('force 新公钥后新私钥验证失败 → force 回旧公钥 → 旧 PEM 验证成功 → 删 pending，旧数据保留', async () => {
    const h = createHarness(legacyPair, { ignoreNewRegister: true })

    const result = await h.migrate()
    expect(result).toEqual({ status: 'rolled-back', reason: 'verify' })

    // 服务端回到旧公钥；旧 PEM 完好；pending 已删；旧数据（legacy）可继续用。
    expect(h.serverPem()).toBe(legacyPair.publicKeyPem)
    await expect(h.store.load()).resolves.toBeNull()
    expect(h.legacy()).toEqual(legacyPair)
    expect(h.registerCalls).toHaveLength(2)
    expect(h.registerCalls[0]).not.toBe(legacyPair.publicKeyPem)
    expect(h.registerCalls[1]).toBe(legacyPair.publicKeyPem)

    const encoded = await sealResponse(h.serverPem())
    await expect(decryptResponseField(encoded, legacyPair.privateKeyPem)).resolves.toBe(PLAINTEXT)
  })

  it('force 注册请求失败 → 保留 pending + 旧 PEM；下次迁移先试解、再 force 并成功', async () => {
    const h = createHarness(legacyPair, { failFirstRegister: true })

    const first = await h.migrate()
    expect(first).toEqual({ status: 'failed', reason: 'register', kid: expect.any(String) })
    const pending = await h.store.load()
    expect(pending?.status).toBe('pending')
    expect(pending?.privateKey.extractable).toBe(false)
    expect(h.serverPem()).toBe(legacyPair.publicKeyPem)
    expect(h.legacy()).toEqual(legacyPair)

    // 第二次（等同下次启动续完）：pending 已存在 → 先只用新私钥试解（服务端仍是旧公钥，失败）
    // → force 新公钥 → 新私钥验证成功 → 激活。
    const second = await h.migrate()
    expect(second).toEqual({ status: 'migrated', kid: pending!.kid })
    expect((await h.store.load())?.status).toBe('active')
    expect(h.serverPem()).toBe(pending?.publicKeyPem)
    expect(h.registerCalls).toEqual([pending?.publicKeyPem, pending?.publicKeyPem])
    expect(h.legacy()).toBeNull()
  })

  it('崩溃续完：服务端已是 pending 新公钥、旧 PEM 尚在 → 先试解成功，不重复 force，直接激活', async () => {
    const h = createHarness(legacyPair)
    const pending = await generateDeviceRsaKeyPairCandidate({ status: 'pending' })
    await h.store.createIfAbsent(pending)
    // 模拟上次 force 已生效但页面在激活前崩溃：fake 服务端已指向新公钥。
    await h.ports.forceRegister(pending.publicKeyPem)
    h.registerCalls.length = 0

    const result = await h.migrate()
    expect(result).toEqual({ status: 'migrated', kid: pending.kid })
    expect(h.registerCalls).toEqual([]) // 已生效 → 不重复 force
    expect((await h.store.load())?.status).toBe('active')
    expect(h.legacy()).toBeNull()
  })

  it('密钥生成失败 → failed keygen，不写 v2、旧 PEM 不变', async () => {
    const h = createHarness(legacyPair, { failKeygen: true })

    await expect(h.migrate()).resolves.toEqual({ status: 'failed', reason: 'keygen' })
    await expect(h.store.load()).resolves.toBeNull()
    expect(h.legacy()).toEqual(legacyPair)
    expect(h.registerCalls).toEqual([])
    expect(h.serverPem()).toBe(legacyPair.publicKeyPem)
  })
})

describe('migrateLegacyDeviceRsaKeyPair：边界', () => {
  it('无旧 PEM 且无 v2 → no-legacy；v2 active → already-migrated（不 force）', async () => {
    const none = createHarness(null)
    await expect(none.migrate()).resolves.toEqual({ status: 'no-legacy' })
    expect(none.registerCalls).toEqual([])

    const h = createHarness(null)
    const active: DeviceRsaKeyPairRecord = await generateDeviceRsaKeyPairCandidate({
      status: 'active',
    })
    await h.store.createIfAbsent(active)
    await expect(h.migrate()).resolves.toEqual({ status: 'already-migrated', kid: active.kid })
    expect(h.registerCalls).toEqual([])
  })

  it('回滚时旧公钥验证也失败 → 保留 pending + 旧 PEM（不误删），下次可续试', async () => {
    const h = createHarness(legacyPair)
    // 模拟服务端/网络异常：force 都「成功」但新旧私钥验证都失败。
    h.ports.forceRegister = async (publicKeyPem) => {
      h.registerCalls.push(publicKeyPem)
    }
    h.ports.verifyPrivateKey = async () => false

    const result = await h.migrate()
    expect(result).toEqual({ status: 'failed', reason: 'rollback', kid: expect.any(String) })
    const pending = await h.store.load()
    expect(pending?.status).toBe('pending')
    expect(h.legacy()).toEqual(legacyPair)
    expect(h.registerCalls).toHaveLength(2) // 新公钥、旧公钥各 force 一次
  })
})
