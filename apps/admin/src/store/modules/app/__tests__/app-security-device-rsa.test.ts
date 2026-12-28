import type { DeviceRsaKeyPairRecord } from '@walnut/client/persistent/rsa-keypair/index'
import { Buffer } from 'node:buffer'
import { webcrypto } from 'node:crypto'
import { generateDeviceRsaKeyPairCandidate } from '@walnut/client/persistent/rsa-keypair/index'
import { BusinessRequestError } from '@walnut/request/errors'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { hydrateAppSecurityStorage, useAppStoreSecurity } from '../app-security'
import { adminDeviceKeyCrypto } from '../device-identity'
import { SignInitialProofError } from '../device-pop-adapter'

/**
 * admin 设备 RSA + R2 PoP 组合根行为（SDK 拥有生命周期 / PoP / R2-B / aesKey 解包；本文件验证
 * admin adapter）：新装 keygen → v2 槽位 → PoP；已有槽位 prepare 不重复生成；40012 / force 重登记；
 * 生成 / 落盘失败 fail-closed；`/aes-key` 解包失败 → force PoP 一次；rotate / reset / 旧 proof。
 * 真实 WebCrypto（Node 24）+ fake 槽位 + mock API（challenge / aesKey 用真 RSA-OAEP + AES-GCM v1 信封）。
 */

const VALID_AES_KEY_1 = 'unit-test-aes-key'
const VALID_AES_KEY_2 = 'reissued-aes-key-0123456789'
const VALID_AES_KEY_3 = 'after-reset-aes-key-0123456789'

/** 用 Node crypto 生成 v1 响应信封（`/aes-key` 的 aesKey 字段）：server 参考实现同形。 */
async function sealAesKeyResponse(
  publicKeyPem: string,
  plaintext: string,
  hkdfInfo = 'unit-test-hkdf-info',
): Promise<{ aesKey: string; hkdfInfo: string }> {
  const { constants, createCipheriv, publicEncrypt, randomBytes } = await import('node:crypto')
  const aesKey = randomBytes(32)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', aesKey, iv)
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  const blob = Buffer.concat([aesKey, iv, tag])
  const wrapped = publicEncrypt(
    { key: publicKeyPem, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    blob,
  )
  const envelope = Buffer.from(
    JSON.stringify({ cipher: ct.toString('base64'), key: wrapped.toString('base64') }),
    'utf8',
  ).toString('base64')
  return { aesKey: envelope, hkdfInfo }
}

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
  /** 旧公钥（wrong public key）：用于生成「本机解不开」的 v1 信封（模拟 server 缓存不一致） */
  wrongAesKeyPublicPem: null as string | null,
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

const realGenerateKeyPair = adminDeviceKeyCrypto.generateKeyPair.bind(adminDeviceKeyCrypto)

beforeAll(async () => {
  vi.stubGlobal('crypto', webcrypto)
  const wrongPair = await generateDeviceRsaKeyPairCandidate()
  h.wrongAesKeyPublicPem = wrongPair.publicKeyPem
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
  // restoreMocks:true 每个用例后还原 spy → 必须在 beforeEach 重新挂（keygen 失败开关）。
  vi.spyOn(adminDeviceKeyCrypto, 'generateKeyPair').mockImplementation(async () => {
    if (h.failGenerate) throw new Error('WebCrypto RSA keygen unavailable')
    return await realGenerateKeyPair()
  })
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

  it('getSignAesKey：v1 信封解包失败 ⇒ SDK force PoP 重登记当前公钥 → 只重取一次成功', async () => {
    const store = useAppStoreSecurity()
    await store.prepareDeviceRsaKeyPairForSign()
    const current = store.getClientRsaKeyPair!
    h.signInitialCalls = []
    const wrong = await sealAesKeyResponse(
      h.wrongAesKeyPublicPem as string,
      'wrong-key-key-0123456789',
    )
    const good = await sealAesKeyResponse(current.publicKeyPem, VALID_AES_KEY_1)
    h.aesKeyQueue = [
      { ok: true, value: wrong },
      { ok: true, value: good },
    ]

    await expect(store.getSignAesKey()).resolves.toBe(VALID_AES_KEY_1)
    expect(h.signInitialCalls).toHaveLength(1)
    expect(h.signInitialCalls[0]).toMatchObject({ rsaPubKey: current.publicKeyPem, force: true })
    expect(store.getSignAesSecretKey).toBe(VALID_AES_KEY_1)
    expect(store.getSignHKDFInfo).toBe('unit-test-hkdf-info')
  })

  it('getSignAesKey：两次都解密失败 ⇒ 抛受控错误（force 最多一次，不无限重试）', async () => {
    h.signInitialCalls = []
    const wrong = await sealAesKeyResponse(
      h.wrongAesKeyPublicPem as string,
      'wrong-key-key-0123456789',
    )
    h.aesKeyQueue = [
      { ok: true, value: wrong },
      { ok: true, value: wrong },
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

    h.aesKeyQueue = [
      {
        ok: true,
        value: await sealAesKeyResponse(store.getClientRsaPubKey, VALID_AES_KEY_2, 'reissued-info'),
      },
    ]
    await store.setupSign()
    expect(store.getSignAesSecretKey).toBe(VALID_AES_KEY_2)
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
      {
        ok: true,
        value: await sealAesKeyResponse(before.publicKeyPem, VALID_AES_KEY_3, 'after-reset-info'),
      },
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
    expect(store.getSignAesSecretKey).toBe(VALID_AES_KEY_3)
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
    const wrong = await sealAesKeyResponse(
      h.wrongAesKeyPublicPem as string,
      'wrong-key-key-0123456789',
    )
    h.aesKeyQueue = [
      { ok: true, value: wrong },
      { ok: true, value: wrong },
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

describe('aes-key 40012 自愈（F6：本地 key 在、服务端缺公钥 → 队列外重登记一次再重取）', () => {
  function rsaPubKeyNotFound(): BusinessRequestError {
    return new BusinessRequestError({ code: 40012, msg: 'RSA Public Key Not Found' })
  }

  it('上次登记被中断：本地 key 仍有效 → 首取 40012 → 重登记当前公钥（force=false PoP）→ 只重取一次成功', async () => {
    const store = useAppStoreSecurity()
    await store.prepareDeviceRsaKeyPairForSign()
    const current = store.getClientRsaKeyPair!
    h.challengeCalls = []
    h.signInitialCalls = []
    h.issuedNonces = []
    h.aesKeyQueue = [
      { ok: false, error: rsaPubKeyNotFound() },
      { ok: true, value: await sealAesKeyResponse(current.publicKeyPem, VALID_AES_KEY_1) },
    ]

    // setupSign 的启动路径：prepare 看到本地未过期 key 会跳过登记 → getSignAesKey 首取命中 40012。
    await expect(store.setupSign()).resolves.toBeUndefined()

    expect(h.challengeCalls).toEqual([{ pub: current.publicKeyPem, force: false }])
    expect(h.signInitialCalls).toHaveLength(1)
    expect(h.signInitialCalls[0]).toMatchObject({
      rsaPubKey: current.publicKeyPem,
      force: false,
      challengeId: 'challenge-1',
    })
    expect(h.signInitialCalls[0]?.nonce).toBe(h.issuedNonces[0])
    expect(h.aesKeyQueue).toHaveLength(0)
    expect(store.getSignAesSecretKey).toBe(VALID_AES_KEY_1)
    // 不换本机 key：只是重发当前公钥（同 kid）。
    expect(store.getClientRsaKeyPair?.kid).toBe(current.kid)
  })

  it('重登记后仍 40012：只重登记一次 / 只重取一次 → 原样抛 40012（不无限重试）', async () => {
    const store = useAppStoreSecurity()
    await store.prepareDeviceRsaKeyPairForSign()
    h.challengeCalls = []
    h.signInitialCalls = []
    h.aesKeyQueue = [
      { ok: false, error: rsaPubKeyNotFound() },
      { ok: false, error: rsaPubKeyNotFound() },
    ]

    const error = await store.getSignAesKey().then(
      () => null,
      (caught: unknown) => caught,
    )

    expect(error).toMatchObject({ name: 'BusinessRequestError', code: 40012 })
    expect(h.challengeCalls).toHaveLength(1)
    expect(h.signInitialCalls).toHaveLength(1)
    expect(h.aesKeyQueue).toHaveLength(0)
  })

  it('40012 但服务端已有另一把公钥 → 仍按 R2-B old-key-proof-unavailable 抛出，不 force 覆盖 / 不循环', async () => {
    const store = useAppStoreSecurity()
    await store.prepareDeviceRsaKeyPairForSign()
    const oldKeyPair = await generateDeviceRsaKeyPairCandidate()
    h.previousKey = { publicKeyPem: oldKeyPair.publicKeyPem }
    h.challengeCalls = []
    h.signInitialCalls = []
    h.aesKeyQueue = [{ ok: false, error: rsaPubKeyNotFound() }]

    const error = await store.getSignAesKey().then(
      () => null,
      (caught: unknown) => caught,
    )

    expect(error).toBeInstanceOf(SignInitialProofError)
    expect((error as SignInitialProofError).code).toBe('old-key-proof-unavailable')
    // 只挑战一次（force=false 的当前公钥）；旧 proof 缺失 → 绝不提交 initial 做 force 覆盖。
    expect(h.challengeCalls).toHaveLength(1)
    expect(h.challengeCalls[0]?.force).toBe(false)
    expect(h.signInitialCalls).toEqual([])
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

    expect(JSON.stringify(Object.fromEntries(Object.entries(sessionStorage)))).not.toContain(
      EXPORT_KEY,
    )
    expect(JSON.stringify(Object.fromEntries(Object.entries(localStorage)))).not.toContain(
      EXPORT_KEY,
    )
    expect(store.getExportKey).toBe(EXPORT_KEY)
  })
})
