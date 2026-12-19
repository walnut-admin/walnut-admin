import type { DeviceRsaKeyPairRecord } from '@walnut/client/persistent/rsa-keypair/index'
import { webcrypto } from 'node:crypto'
import { generateDeviceRsaKeyPairCandidate } from '@walnut/client/persistent/rsa-keypair/index'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ResponseDecryptError } from '@/utils/http/interceptors/response/crypto-error'
import { hydrateAppSecurityStorage, useAppStoreSecurity } from '../app-security'
import { SignInitialProofError } from '../sign-initial-pop'

/**
 * admin 设备 RSA 唯一路径（无旧装迁移 / 无旧 PEM 双读）+ R2 PoP 的组合根行为：
 * - 新装：生成 non-extractable keypair → 写 `rsa-key-pair-v2` → challenge → 私钥解 nonce → initial；
 * - 已有槽位：prepare 不重复生成；40012 自愈重发当前公钥（同样走 PoP）；force 重登记当前公钥；
 * - 生成 / 落盘失败：fail-closed 抛错，绝不回退可导出 PEM；
 * - `/security/sign/aes-key` 解密失败：force 走 PoP（证明持有当前/新私钥）。
 *
 * 真实 WebCrypto（Node 24）生成密钥；fake 槽位 + mock API（challenge 用真 RSA-OAEP 加密）；不触碰真实凭据 / 后端。
 */

const h = vi.hoisted(() => ({
  record: null as DeviceRsaKeyPairRecord | null,
  loadCalls: 0,
  createCalls: 0,
  failGenerate: false,
  failCreate: false,
  challengeCalls: [] as Array<{ pub: string; force: boolean }>,
  signInitialCalls: [] as Array<{
    rsaPubKey: string
    force: boolean
    challengeId: string
    nonce: string
    previousNonce?: string
  }>,
  issuedNonces: [] as string[],
  aesKeyQueue: [] as Array<{ ok: true; value: unknown } | { ok: false; error: unknown }>,
  /** R2-B：非 null 时，对「不是这把公钥」的 challenge 追加旧公钥加密的 previousChallenge */
  previousKey: null as { publicKeyPem: string } | null,
  resetCalls: [] as Array<{ method?: string; credential?: string }>,
  resetError: null as unknown,
}))

vi.mock('@/api/security/sign', () => ({
  signChallengeAPI: vi.fn(async (pub: string, force = false) => {
    h.challengeCalls.push({ pub, force })
    const { Buffer } = await import('node:buffer')
    const { constants, publicEncrypt, randomBytes } = await import('node:crypto')
    const oaep = {
      padding: constants.RSA_PKCS1_OAEP_PADDING,
      oaepHash: 'sha256',
    }
    const nonce = randomBytes(32).toString('base64url')
    h.issuedNonces.push(nonce)
    const challenge = publicEncrypt({ key: pub, ...oaep }, Buffer.from(nonce, 'utf8')).toString(
      'base64',
    )
    let previousChallenge: string | undefined
    if (h.previousKey !== null && h.previousKey.publicKeyPem !== pub) {
      const previousNonce = randomBytes(32).toString('base64url')
      h.issuedNonces.push(previousNonce)
      previousChallenge = publicEncrypt(
        { key: h.previousKey.publicKeyPem, ...oaep },
        Buffer.from(previousNonce, 'utf8'),
      ).toString('base64')
    }
    return {
      challengeId: `challenge-${h.challengeCalls.length}`,
      challenge,
      expiresAt: Date.now() + 120_000,
      ...(previousChallenge === undefined ? {} : { previousChallenge }),
    }
  }),
  signInitialAPI: vi.fn(
    async (input: {
      rsaPubKey: string
      force: boolean
      challengeId: string
      nonce: string
      previousNonce?: string
    }) => {
      h.signInitialCalls.push(input)
      return true
    },
  ),
  signResetAPI: vi.fn(async (input: { method?: string; credential?: string } = {}) => {
    h.resetCalls.push(input)
    if (h.resetError !== null) throw h.resetError
    return true
  }),
  signAesKeyAPI: vi.fn(async () => {
    const next = h.aesKeyQueue.shift()
    if (!next) throw new Error('unexpected signAesKeyAPI call')
    if (!next.ok) throw next.error
    return next.value
  }),
}))

vi.mock('@/api/security/rsa', () => ({
  rsaPublicKeyAPI: vi.fn(async () => 'server-rsa-public-key-pem'),
}))

vi.mock('@/store/modules/user/session-marker', () => ({ setSessionMarker: vi.fn() }))

vi.mock('@walnut/client/persistent/storage/async', async () => {
  const { ref } = await import('vue')
  return { useAppStorageAsync: async () => ref('') }
})

vi.mock('@walnut/client/persistent/rsa-keypair/index', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@walnut/client/persistent/rsa-keypair/index')>()
  return {
    ...actual,
    generateDeviceRsaKeyPairCandidate: async (options?: { now?: () => number; ttlMs?: number }) => {
      if (h.failGenerate) throw new actual.DeviceRsaKeyPairError('unsupported')
      return await actual.generateDeviceRsaKeyPairCandidate(options)
    },
    getDeviceRsaKeyPairStore: async () => ({
      async load() {
        h.loadCalls += 1
        return h.record
      },
      async createIfAbsent(candidate: DeviceRsaKeyPairRecord) {
        h.createCalls += 1
        if (h.failCreate) throw new actual.DeviceRsaKeyPairError('storage')
        if (h.record === null) h.record = candidate
        return h.record
      },
      async remove() {
        h.record = null
        return true
      },
    }),
  }
})

beforeAll(async () => {
  vi.stubGlobal('crypto', webcrypto)
  await hydrateAppSecurityStorage()
})

beforeEach(() => {
  vi.clearAllMocks()
  h.challengeCalls = []
  h.signInitialCalls = []
  h.issuedNonces = []
  h.aesKeyQueue = []
  h.failGenerate = false
  h.failCreate = false
  h.previousKey = null
  h.resetCalls = []
  h.resetError = null
})

describe('设备 RSA 新装 / 复用 / 重登记（唯一 non-extractable 路径）+ R2 PoP', () => {
  it('新装：生成 non-extractable keypair → 写 v2 槽位 → challenge → 私钥解 nonce → force=false 登记公钥', async () => {
    // 先清空槽位，模拟新装。hydrate 发生在本文件 beforeAll（槽位为空）。
    h.record = null
    h.createCalls = 0
    h.signInitialCalls = []

    const store = useAppStoreSecurity()
    await store.prepareDeviceRsaKeyPairForSign()

    expect(h.createCalls).toBe(1)
    expect(h.record).not.toBeNull()
    const record = store.getClientRsaKeyPair!
    expect(record.privateKey.extractable).toBe(false)
    await expect(globalThis.crypto.subtle.exportKey('pkcs8', record.privateKey)).rejects.toThrow()

    expect(store.getClientRsaPubKey).toBe(record.publicKeyPem)
    expect(store.getClientResponsePrivateKey).toBe(record.privateKey)

    // R2 PoP：先申请挑战（被提交公钥加密），再用本机私钥解出 nonce 回传
    expect(h.challengeCalls).toEqual([{ pub: record.publicKeyPem, force: false }])
    expect(h.signInitialCalls).toHaveLength(1)
    expect(h.signInitialCalls[0]).toMatchObject({
      rsaPubKey: record.publicKeyPem,
      force: false,
      challengeId: 'challenge-1',
    })
    expect(h.signInitialCalls[0]?.nonce).toBe(h.issuedNonces[0])
  })

  it('已有 v2 槽位：prepare 不重复生成 / 不重复登记；40012 自愈重发当前公钥（也走 PoP）', async () => {
    const store = useAppStoreSecurity()
    const before = store.getClientRsaKeyPair!
    h.createCalls = 0
    h.signInitialCalls = []
    h.challengeCalls = []

    await store.prepareDeviceRsaKeyPairForSign()
    expect(h.createCalls).toBe(0)
    expect(h.signInitialCalls).toEqual([])
    expect(h.challengeCalls).toEqual([])
    expect(store.getClientRsaKeyPair?.kid).toBe(before.kid)

    // 40012 自愈：重发当前公钥（force=false，幂等，带 PoP）
    await store.sendRsaPubKeyToServer(false)
    expect(h.challengeCalls).toEqual([{ pub: before.publicKeyPem, force: false }])
    expect(h.signInitialCalls).toHaveLength(1)
    expect(h.signInitialCalls[0]).toMatchObject({
      rsaPubKey: before.publicKeyPem,
      force: false,
      challengeId: 'challenge-1',
    })
    expect(h.signInitialCalls[0]?.nonce).toBe(h.issuedNonces[0])
  })

  it('force 重登记（aes-key 解密失败路径）：用当前公钥走 PoP 覆盖服务端缓存，不换本机密钥', async () => {
    const store = useAppStoreSecurity()
    const before = store.getClientRsaKeyPair!
    h.signInitialCalls = []
    h.createCalls = 0
    h.challengeCalls = []

    await store.sendRsaPubKeyToServer(true)

    expect(h.createCalls).toBe(0)
    expect(store.getClientRsaKeyPair?.kid).toBe(before.kid)
    expect(h.challengeCalls).toEqual([{ pub: before.publicKeyPem, force: true }])
    expect(h.signInitialCalls).toHaveLength(1)
    expect(h.signInitialCalls[0]).toMatchObject({
      rsaPubKey: before.publicKeyPem,
      force: true,
    })
    expect(h.signInitialCalls[0]?.nonce).toBe(h.issuedNonces[0])
  })

  it('另一标签新建 / 重建 key：refresh 采用新槽位，后续登记用新公钥', async () => {
    const store = useAppStoreSecurity()
    const before = store.getClientRsaKeyPair!
    const candidate = await generateDeviceRsaKeyPairCandidate()
    h.record = candidate
    h.signInitialCalls = []

    await store.refreshDeviceRsaKeyPairFromStorage()
    expect(store.getClientRsaKeyPair?.kid).toBe(candidate.kid)
    expect(store.getClientRsaPubKey).toBe(candidate.publicKeyPem)
    expect(store.getClientRsaKeyPair?.kid).not.toBe(before.kid)

    await store.sendRsaPubKeyToServer(false)
    expect(h.signInitialCalls).toHaveLength(1)
    expect(h.signInitialCalls[0]).toMatchObject({
      rsaPubKey: candidate.publicKeyPem,
      force: false,
    })
  })

  it('生成失败 ⇒ fail-closed 抛错；不产生可导出 PEM、不登记公钥', async () => {
    h.failGenerate = true
    h.signInitialCalls = []

    const store = useAppStoreSecurity()
    await store.resetDeviceRsaKeyPair()
    await expect(store.prepareDeviceRsaKeyPairForSign()).rejects.toThrow(/无法生成不可导出/)
    expect(store.getClientRsaKeyPair).toBeNull()
    expect(store.getClientRsaPubKey).toBe('')
    expect(store.getClientResponsePrivateKey).toBeNull()
    expect(h.signInitialCalls).toEqual([])

    // 生成恢复后可直接重试成功（无需清任何旧 PEM）
    h.failGenerate = false
    await store.prepareDeviceRsaKeyPairForSign()
    expect(store.getClientRsaKeyPair).not.toBeNull()
    expect(h.signInitialCalls).toHaveLength(1)
  })

  it('落盘失败（IDB 不可用）⇒ fail-closed 抛错，不登记、不降级 PEM', async () => {
    h.signInitialCalls = []
    h.failCreate = true

    const store = useAppStoreSecurity()
    await store.resetDeviceRsaKeyPair()
    await expect(store.prepareDeviceRsaKeyPairForSign()).rejects.toThrow(/无法写入 IndexedDB/)
    expect(store.getClientRsaKeyPair).toBeNull()
    expect(store.getClientRsaPubKey).toBe('')
    expect(store.getClientResponsePrivateKey).toBeNull()
    expect(h.signInitialCalls).toEqual([])

    h.failCreate = false
    await store.prepareDeviceRsaKeyPairForSign()
    expect(store.getClientRsaKeyPair).not.toBeNull()
    expect(h.signInitialCalls).toHaveLength(1)
  })

  it('getSignAesKey：解密失败（ResponseDecryptError）⇒ force PoP 重登记当前公钥 → 只重取一次成功', async () => {
    const store = useAppStoreSecurity()
    await store.prepareDeviceRsaKeyPairForSign()
    const current = store.getClientRsaKeyPair!
    h.signInitialCalls = []
    h.aesKeyQueue = [
      { ok: false, error: new ResponseDecryptError('rsa') },
      { ok: true, value: { aesKey: 'unit-test-aes-key', hkdfInfo: 'unit-test-hkdf-info' } },
    ]

    await expect(store.getSignAesKey()).resolves.toBe('unit-test-aes-key')
    expect(h.signInitialCalls).toHaveLength(1)
    expect(h.signInitialCalls[0]).toMatchObject({ rsaPubKey: current.publicKeyPem, force: true })
    expect(store.getSignAesSecretKey).toBe('unit-test-aes-key')
    expect(store.getSignHKDFInfo).toBe('unit-test-hkdf-info')
  })

  it('getSignAesKey：两次都解密失败 ⇒ 抛受控错误（force 最多一次，不无限重试）', async () => {
    h.signInitialCalls = []
    h.aesKeyQueue = [
      { ok: false, error: new ResponseDecryptError('rsa') },
      { ok: false, error: new ResponseDecryptError('rsa') },
    ]

    const store = useAppStoreSecurity()
    await expect(store.getSignAesKey()).rejects.toThrow(
      /Failed to obtain sign AES key after RSA public key re-registration/,
    )
    expect(h.signInitialCalls).toHaveLength(1)
    expect(h.signInitialCalls[0]?.force).toBe(true)
  })

  it('clearSignAesKey 后材料为空；下一次 setupSign 会重新取 aesKey', async () => {
    const store = useAppStoreSecurity()
    await store.prepareDeviceRsaKeyPairForSign()
    store.clearSignAesKey()
    expect(store.getSignAesSecretKey).toBe('')
    expect(store.getSignHKDFInfo).toBe('')

    h.aesKeyQueue = [{ ok: true, value: { aesKey: 'reissued-aes', hkdfInfo: 'reissued-info' } }]
    await store.setupSign()
    expect(store.getSignAesSecretKey).toBe('reissued-aes')
  })

  it('r2-B：force 且服务端要求旧 proof 但本机无旧私钥 → old-key-proof-unavailable；不发 initial、不循环', async () => {
    const store = useAppStoreSecurity()
    await store.prepareDeviceRsaKeyPairForSign()
    const current = store.getClientRsaKeyPair!
    const oldKeyPair = await generateDeviceRsaKeyPairCandidate()
    expect(oldKeyPair.publicKeyPem).not.toBe(current.publicKeyPem)

    h.previousKey = { publicKeyPem: oldKeyPair.publicKeyPem }
    h.signInitialCalls = []

    const error = await store.sendRsaPubKeyToServer(true).then(
      () => null,
      (caught: unknown) => caught,
    )
    expect(error).toBeInstanceOf(SignInitialProofError)
    expect((error as SignInitialProofError).code).toBe('old-key-proof-unavailable')
    // 没有旧私钥 → 绝不降级成「只证明新钥」提交 initial
    expect(h.signInitialCalls).toEqual([])
    // 不会自动递归重试：只挑战了一次
    expect(h.challengeCalls.filter((call) => call.pub === current.publicKeyPem)).toHaveLength(1)
  })

  it('r2-B 计划内换钥 rotateDeviceRsaKeyPair：旧私钥解 previousChallenge + 新私钥解 challenge → 双 proof → 本地切新钥', async () => {
    const store = useAppStoreSecurity()
    await store.prepareDeviceRsaKeyPairForSign()
    const previous = store.getClientRsaKeyPair!
    h.previousKey = { publicKeyPem: previous.publicKeyPem }
    h.signInitialCalls = []
    h.issuedNonces = []

    const rotated = await store.rotateDeviceRsaKeyPair()

    expect(rotated.kid).not.toBe(previous.kid)
    expect(rotated.publicKeyPem).not.toBe(previous.publicKeyPem)
    expect(store.getClientRsaKeyPair?.kid).toBe(rotated.kid)
    expect(store.getClientRsaKeyPair?.publicKeyPem).toBe(rotated.publicKeyPem)
    expect(h.record?.kid).toBe(rotated.kid)

    // initial 同时带新 nonce 与旧 nonce（旧公钥 previousChallenge 解出来的）
    expect(h.signInitialCalls).toHaveLength(1)
    expect(h.signInitialCalls[0]).toMatchObject({
      rsaPubKey: rotated.publicKeyPem,
      force: true,
      nonce: h.issuedNonces[0],
      previousNonce: h.issuedNonces[1],
    })
    expect(store.getSignAesSecretKey).toBe('')
  })

  it('r2-B resetSignKey：调 reset → 首次登记（force=false / 不带 previousNonce）→ 重取 aesKey', async () => {
    const store = useAppStoreSecurity()
    await store.prepareDeviceRsaKeyPairForSign()
    const before = store.getClientRsaKeyPair!
    h.signInitialCalls = []
    h.challengeCalls = []
    h.previousKey = null
    h.aesKeyQueue = [
      { ok: true, value: { aesKey: 'after-reset-aes', hkdfInfo: 'after-reset-info' } },
    ]

    await store.resetSignKey({ method: 'mfa', credential: '123456' })

    expect(h.resetCalls).toEqual([{ method: 'mfa', credential: '123456' }])
    expect(h.challengeCalls).toEqual([{ pub: before.publicKeyPem, force: false }])
    expect(h.signInitialCalls).toHaveLength(1)
    expect(h.signInitialCalls[0]).toMatchObject({
      rsaPubKey: before.publicKeyPem,
      force: false,
    })
    expect(h.signInitialCalls[0]).not.toHaveProperty('previousNonce')
    expect(store.getSignAesSecretKey).toBe('after-reset-aes')
    expect(store.getSignHKDFInfo).toBe('after-reset-info')
  })

  it('r2-B resetSignKey：40119（缺高敏验证）原样抛出 → 不首次登记、不取 aesKey', async () => {
    const store = useAppStoreSecurity()
    await store.prepareDeviceRsaKeyPairForSign()
    h.signInitialCalls = []
    h.resetError = Object.assign(new Error('sensitive verification required'), { code: 40119 })

    await expect(store.resetSignKey()).rejects.toMatchObject({ code: 40119 })
    expect(h.signInitialCalls).toEqual([])
    expect(store.getSignAesSecretKey).toBe('')
  })

  it('r2-B getSignAesKey 自愈：解密失败 + 服务端要求旧 proof → old-key-proof-unavailable 抛出（最多 force 一次，不空转）', async () => {
    const store = useAppStoreSecurity()
    await store.prepareDeviceRsaKeyPairForSign()
    const oldKeyPair = await generateDeviceRsaKeyPairCandidate()
    h.previousKey = { publicKeyPem: oldKeyPair.publicKeyPem }
    h.signInitialCalls = []
    h.aesKeyQueue = [
      { ok: false, error: new ResponseDecryptError('rsa') },
      { ok: false, error: new ResponseDecryptError('rsa') },
    ]

    const error = await store.getSignAesKey().then(
      () => null,
      (caught: unknown) => caught,
    )
    expect(error).toBeInstanceOf(SignInitialProofError)
    expect((error as SignInitialProofError).code).toBe('old-key-proof-unavailable')
    expect(h.signInitialCalls).toEqual([])
    expect(store.getSignAesSecretKey).toBe('')
  })
})

describe('exportKey（客户端加密根：只内存态，与签名 sessionKey 用途分离）', () => {
  const EXPORT_KEY = 'A'.repeat(86)

  it('set / get；clearExportKey 只清它、不动签名 sessionKey / AES 材料', () => {
    const store = useAppStoreSecurity()
    const aesBefore = store.getSignAesSecretKey
    store.setSessionKey('signing-session-key')
    store.setExportKey(EXPORT_KEY)

    expect(store.getExportKey).toBe(EXPORT_KEY)
    expect(store.getSessionKey).toBe('signing-session-key')

    store.clearExportKey()
    expect(store.getExportKey).toBe('')
    // 签名根密钥不被会话加密 key 的清理误伤（两者用途分离）
    expect(store.getSessionKey).toBe('signing-session-key')
    expect(store.getSignAesSecretKey).toBe(aesBefore)

    store.clearSessionKey()
    expect(store.getSessionKey).toBe('')
  })

  it('不写入 sessionStorage / localStorage（只活内存）', () => {
    const store = useAppStoreSecurity()
    store.setExportKey(EXPORT_KEY)

    expect(JSON.stringify({ ...sessionStorage })).not.toContain(EXPORT_KEY)
    expect(JSON.stringify({ ...localStorage })).not.toContain(EXPORT_KEY)
    expect(store.getExportKey).toBe(EXPORT_KEY)
  })
})
