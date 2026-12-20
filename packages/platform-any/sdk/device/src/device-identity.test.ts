import type {
  DeviceHandshakeTransport,
  DeviceKeyStorePort,
  DeviceRsaPrivateKeyHandle,
} from './ports'
import { createRsaProvider } from '@walnut/crypto-sdk'
import { describe, expect, it } from 'vitest'
import {
  createFakeDeviceBackend,
  makeDeviceId,
  sealResponseEnvelope,
} from './__tests__/fake-backend'
import { createHarness, createTestClock } from './__tests__/harness'
import { createDeviceIdentity } from './device-identity'
import { DeviceIdentityError } from './errors'
import { createSignMaterialProvider } from './handshake'
import { createDeviceKeyCryptoPort, createMemoryDeviceKeyStore, DEVICE_RSA_KEY_TTL_MS } from './key'

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

describe('createDeviceIdentity · 主流程（真 RSA + 真 v1 信封 + 假 server）', () => {
  it('ensureDeviceId → ensureSigningMaterial：首次登记 PoP + aesKey 解包；缓存命中不再请求', async () => {
    const h = createHarness()
    const deviceId = await h.identity.ensureDeviceId()
    expect(deviceId).toMatch(/^d1_[0-9a-f]{32}$/)
    expect(h.identity.peekDeviceId()).toBe(deviceId)

    const material = await h.identity.ensureSigningMaterial()
    expect(material.aesKey).toMatch(/^[\w-]{16,128}$/)
    expect(material.hkdfInfo).toBe('walnut-admin-api-sign-v1')
    expect(h.backend.calls).toMatchObject({
      deviceRegister: 1,
      challenge: 1,
      initial: 1,
      aesKey: 1,
      reset: 0,
    })
    expect(h.backend.getAesKey()).toBe(material.aesKey)
    const info = h.identity.peekKeyInfo()
    expect(info?.expired).toBe(false)
    expect(h.backend.getRegisteredPublicKey()).toBe(info?.publicKeyPem)
    expect(h.events).toContain('registered:new')
    expect(h.identity.readSigningMaterial()).toBe(material)

    // 缓存命中：不再 challenge / initial / aesKey。
    await expect(h.identity.ensureSigningMaterial()).resolves.toBe(material)
    expect(h.backend.calls).toMatchObject({ challenge: 1, initial: 1, aesKey: 1 })
  })

  it('ensureKeyPair 不发网络；registerKey 只做 PoP；registerKey 后材料清空', async () => {
    const h = createHarness()
    await h.identity.ensureDeviceId()
    const info = await h.identity.ensureKeyPair()
    expect(info.expired).toBe(false)
    expect(h.backend.calls).toMatchObject({ challenge: 0, initial: 0, aesKey: 0 })
    expect(h.identity.getActivePrivateKey()).not.toBeNull()

    const registered = await h.identity.registerKey({ force: false })
    expect(registered.kid).toBe(info.kid)
    expect(h.backend.calls).toMatchObject({ challenge: 1, initial: 1, aesKey: 0 })
    expect(h.backend.getRegisteredPublicKey()).toBe(info.publicKeyPem)
    expect(h.identity.readSigningMaterial()).toBeNull()

    // 再次 ensure：先 PoP（force=false 已登记回吐 PEM），再 aesKey。
    const material = await h.identity.ensureSigningMaterial()
    expect(h.backend.calls).toMatchObject({ challenge: 2, initial: 2, aesKey: 1 })
    expect(material.aesKey).toBe(h.backend.getAesKey())
  })

  it('单飞：并发 ensureDeviceId / ensureKeyPair / ensureSigningMaterial 各自只做一次', async () => {
    const baseProvider = createRsaProvider({ prefer: 'webcrypto' })
    let keygens = 0
    const countedProvider = {
      ...baseProvider,
      generateKeyPair: async (options?: Parameters<typeof baseProvider.generateKeyPair>[0]) => {
        keygens += 1
        return baseProvider.generateKeyPair(options)
      },
    }
    const h = createHarness({ provider: countedProvider })
    const ids = await Promise.all([
      h.identity.ensureDeviceId(),
      h.identity.ensureDeviceId(),
      h.identity.ensureDeviceId(),
    ])
    expect(new Set(ids).size).toBe(1)
    expect(h.backend.calls.deviceRegister).toBe(1)

    const infos = await Promise.all([
      h.identity.ensureKeyPair(),
      h.identity.ensureKeyPair(),
      h.identity.ensureKeyPair(),
    ])
    expect(new Set(infos.map((i) => i.kid)).size).toBe(1)
    expect(keygens).toBe(1)

    const materials = await Promise.all([
      h.identity.ensureSigningMaterial(),
      h.identity.ensureSigningMaterial(),
      h.identity.ensureSigningMaterial(),
    ])
    expect(new Set(materials.map((m) => m.aesKey)).size).toBe(1)
    expect(h.backend.calls).toMatchObject({ challenge: 1, initial: 1, aesKey: 1 })
  })

  it('同钥 force 登记幂等：registerKey({force:true}) 仍走 challenge PoP 并成功；随后可重新取材料', async () => {
    const h = createHarness()
    await h.identity.ensureDeviceId()
    const info = await h.identity.ensureSigningMaterial()
    expect(info.aesKey).toBe(h.backend.getAesKey())

    const infoBefore = h.identity.peekKeyInfo()
    const registered = await h.identity.registerKey({ force: true })
    expect(registered.publicKeyPem).toBe(infoBefore?.publicKeyPem)
    expect(h.backend.calls).toMatchObject({ challenge: 2, initial: 2, aesKey: 1 })
    expect(h.backend.getRegisteredPublicKey()).toBe(infoBefore?.publicKeyPem)
    expect(h.events).toContain('registered:same-key')
    expect(h.identity.readSigningMaterial()).toBeNull()

    const next = await h.identity.ensureSigningMaterial()
    expect(next.aesKey).toBe(h.backend.getAesKey())
    expect(next.aesKey).not.toBe(info.aesKey)
  })

  it('并发 registerKey 同参单飞：只做一次 challenge / initial，返回同一结果', async () => {
    const h = createHarness()
    await h.identity.ensureDeviceId()
    const [first, second, third] = await Promise.all([
      h.identity.registerKey({ force: false }),
      h.identity.registerKey({ force: false }),
      h.identity.registerKey({ force: false }),
    ])
    expect(first.kid).toBe(second.kid)
    expect(second.kid).toBe(third.kid)
    expect(h.backend.calls).toMatchObject({ challenge: 1, initial: 1, aesKey: 0 })
    expect(h.backend.getRegisteredPublicKey()).toBe(first.publicKeyPem)
  })

  it('getActivePrivateKey 只给句柄 / 能力：可解字段信封，但 SDK 不提供 decryptField 策略', async () => {
    const h = createHarness()
    await h.identity.ensureDeviceId()
    await h.identity.ensureSigningMaterial()
    const handle = h.identity.getActivePrivateKey()
    expect(handle).not.toBeNull()
    const cryptoPort = createDeviceKeyCryptoPort(h.provider)
    const plaintext = 'field-secret-value'
    const envelope = await sealResponseEnvelope(h.backend.getRegisteredPublicKey()!, plaintext)
    await expect(cryptoPort.decryptResponseField?.(envelope, handle!)).resolves.toBe(plaintext)
  })
})

describe('r2-B · rotateKey / 旧钥 proof / reset', () => {
  it('rotateKey：新钥 + 旧钥双 proof → server 接受后才提交本地；旧材料作废；之后可用新钥取材料', async () => {
    const h = createHarness()
    await h.identity.ensureDeviceId()
    const before = await h.identity.ensureSigningMaterial()
    const oldInfo = h.identity.peekKeyInfo()
    expect(oldInfo).not.toBeNull()

    const next = await h.identity.rotateKey()
    expect(next.publicKeyPem).not.toBe(oldInfo?.publicKeyPem)
    expect(next.kid).not.toBe(oldInfo?.kid)
    expect(next.expired).toBe(false)
    expect(h.backend.getRegisteredPublicKey()).toBe(next.publicKeyPem)
    expect(h.events).toContain('registered:rotated')
    expect(h.memoryStore.peek()?.kid).toBe(next.kid)
    expect(h.memoryStore.peek()?.publicKeyPem).toBe(next.publicKeyPem)
    expect(h.identity.getActivePrivateKey()).not.toBeNull()
    expect(h.identity.readSigningMaterial()).toBeNull()
    expect(h.backend.calls.reset).toBe(0)

    const afterMaterial = await h.identity.ensureSigningMaterial()
    expect(afterMaterial.aesKey).toBe(h.backend.getAesKey())
    expect(afterMaterial.aesKey).not.toBe(before.aesKey)
    expect(h.identity.readSigningMaterial()).toBe(afterMaterial)
  })

  it('rotateKey 无本地钥 → key-unavailable(no-key)', async () => {
    const h = createHarness()
    await expect(h.identity.rotateKey()).rejects.toMatchObject({
      code: 'key-unavailable',
      reason: 'no-key',
      operation: 'rotate-key',
    })
    expect(h.backend.calls.challenge).toBe(0)
  })

  it('旧钥丢失（force=false 回吐别的已登记 PEM）→ old-key-proof-required；autoRecover=none 不 reset', async () => {
    const h = createHarness()
    await h.identity.ensureDeviceId()
    await h.identity.ensureSigningMaterial()
    const oldPub = h.backend.getRegisteredPublicKey()
    await h.identity.removeLocalKey()
    expect(h.identity.peekKeyInfo()).toBeNull()

    await expect(h.identity.ensureSigningMaterial({ autoRecover: 'none' })).rejects.toMatchObject({
      code: 'old-key-proof-required',
      reason: 'registered-key-mismatch',
    })
    expect(h.backend.calls.reset).toBe(0)
    expect(h.identity.readSigningMaterial()).toBeNull()
    expect(h.backend.getRegisteredPublicKey()).toBe(oldPub)
    // 新钥已持久化但未登记（不产生半成品材料）
    expect(h.memoryStore.peek()).not.toBeNull()
  })

  it('旧钥丢失 + autoRecover=reset-once：reset 一次 → 当前钥首次登记 → 取材料；不循环', async () => {
    const h = createHarness()
    await h.identity.ensureDeviceId()
    await h.identity.ensureSigningMaterial()
    await h.identity.removeLocalKey()
    expect(h.identity.peekKeyInfo()).toBeNull()

    const material = await h.identity.ensureSigningMaterial({ autoRecover: 'reset-once' })
    expect(h.backend.calls.reset).toBe(1)
    expect(h.backend.resetBodies).toEqual([{}])
    expect(material.aesKey).toBe(h.backend.getAesKey())
    expect(h.backend.getRegisteredPublicKey()).toBe(h.identity.peekKeyInfo()?.publicKeyPem)
    expect(h.identity.readSigningMaterial()).toBe(material)
  })

  it('reset 被拒（40119 step-up）→ 错误原样传播、只 reset 一次、材料保持清空', async () => {
    const h = createHarness()
    await h.identity.ensureDeviceId()
    await h.identity.ensureSigningMaterial()
    await h.identity.removeLocalKey()
    h.backend.behavior.resetRequirement = 'always-step-up'

    let caught: unknown
    try {
      await h.identity.ensureSigningMaterial({ autoRecover: 'reset-once' })
    } catch (error) {
      caught = error
    }
    expect((caught as DeviceIdentityError).code).toBe('reset-step-up-required')
    expect((caught as DeviceIdentityError).serverCode).toBe(40119)
    expect(h.backend.calls.reset).toBe(1)
    expect(h.identity.readSigningMaterial()).toBeNull()
  })

  it('reset 成功但 server 仍要求旧 proof（异常）→ 抛 old-key-proof-required，不再二次 reset', async () => {
    const h = createHarness()
    await h.identity.ensureDeviceId()
    await h.identity.ensureSigningMaterial()
    await h.identity.removeLocalKey()
    h.backend.behavior.resetNoopTimes = 1

    await expect(
      h.identity.ensureSigningMaterial({ autoRecover: 'reset-once' }),
    ).rejects.toMatchObject({ code: 'old-key-proof-required' })
    expect(h.backend.calls.reset).toBe(1)
    expect(h.identity.readSigningMaterial()).toBeNull()
  })

  it('resetKey：40119 时原样抛错、只清材料不动旧钥；带内联凭据成功后重新登记 + 取材料', async () => {
    const h = createHarness()
    await h.identity.ensureDeviceId()
    const first = await h.identity.ensureSigningMaterial()
    const oldInfo = h.identity.peekKeyInfo()
    h.backend.behavior.resetRequirement = 'credential-required'

    await expect(h.identity.resetKey()).rejects.toMatchObject({
      code: 'reset-step-up-required',
      serverCode: 40119,
    })
    expect(h.backend.calls.reset).toBe(1)
    expect(h.identity.readSigningMaterial()).toBeNull()
    expect(h.identity.peekKeyInfo()?.publicKeyPem).toBe(oldInfo?.publicKeyPem)
    expect(h.backend.getRegisteredPublicKey()).toBe(oldInfo?.publicKeyPem)

    const material = await h.identity.resetKey({ method: 'mfa', credential: '123456' })
    expect(h.backend.calls.reset).toBe(2)
    expect(h.backend.resetBodies.at(-1)).toEqual({ method: 'mfa', credential: '123456' })
    expect(material.aesKey).toBe(h.backend.getAesKey())
    expect(material.aesKey).not.toBe(first.aesKey)
    expect(h.backend.getRegisteredPublicKey()).toBe(oldInfo?.publicKeyPem)
    expect(h.identity.readSigningMaterial()).toBe(material)
  })

  it('resetKey 输入校验：非法 method / credential / options', async () => {
    const h = createHarness()
    await expect(
      h.identity.resetKey({ method: 'wechat' as unknown as 'mfa' }),
    ).rejects.toMatchObject({ code: 'invalid-input', reason: 'invalid-reset-method' })
    await expect(
      h.identity.resetKey({ method: 'mfa', credential: 'x'.repeat(257) }),
    ).rejects.toMatchObject({ code: 'invalid-input', reason: 'invalid-reset-credential' })
    expect(h.backend.calls.reset).toBe(0)
  })
})

describe('ttl 过期：先旧钥 proof 续期，不先删旧钥', () => {
  it('ensureKeyPair 只报告 expired；ensureSigningMaterial 用旧钥双 proof 换新钥并提交，reset 不触发', async () => {
    const h = createHarness({ initialTime: 1_800_000_000_000 })
    await h.identity.ensureDeviceId()
    const first = await h.identity.ensureSigningMaterial()
    const oldInfo = h.identity.peekKeyInfo()
    expect(oldInfo?.expired).toBe(false)
    h.clock.advance(DEVICE_RSA_KEY_TTL_MS)
    expect(h.identity.peekKeyInfo()?.expired).toBe(true)

    const expiredInfo = await h.identity.ensureKeyPair()
    expect(expiredInfo.expired).toBe(true)
    expect(expiredInfo.kid).toBe(oldInfo?.kid)
    expect(h.memoryStore.peek()?.kid).toBe(oldInfo?.kid)
    expect(h.backend.calls.reset).toBe(0)
    expect(h.backend.getRegisteredPublicKey()).toBe(oldInfo?.publicKeyPem)

    const renewed = await h.identity.ensureSigningMaterial()
    const newInfo = h.identity.peekKeyInfo()
    expect(newInfo?.expired).toBe(false)
    expect(newInfo?.kid).not.toBe(oldInfo?.kid)
    expect(newInfo?.publicKeyPem).not.toBe(oldInfo?.publicKeyPem)
    expect(h.memoryStore.peek()?.kid).toBe(newInfo?.kid)
    expect(h.backend.getRegisteredPublicKey()).toBe(newInfo?.publicKeyPem)
    expect(h.events).toContain('registered:rotated')
    expect(h.backend.calls.reset).toBe(0)
    expect(renewed.aesKey).toBe(h.backend.getAesKey())
    expect(renewed.aesKey).not.toBe(first.aesKey)
    expect(h.identity.readSigningMaterial()).toBe(renewed)
  })

  it('过期 + 新设备身份（server 无旧公钥）→ 候选直接 force 首次登记，无需旧 proof / reset', async () => {
    const h = createHarness({ initialTime: 1_800_000_000_000 })
    await h.identity.ensureDeviceId()
    await h.identity.ensureSigningMaterial()
    const oldPub = h.identity.peekKeyInfo()?.publicKeyPem
    h.clock.advance(DEVICE_RSA_KEY_TTL_MS)
    const newDeviceId = makeDeviceId()
    h.backend.switchDeviceIdExternally(newDeviceId)
    h.identity.readSigningMaterial() // 触发外部变更清理
    expect(h.identity.readSigningMaterial()).toBeNull()

    const material = await h.identity.ensureSigningMaterial()
    const info = h.identity.peekKeyInfo()
    expect(info?.expired).toBe(false)
    expect(info?.publicKeyPem).not.toBe(oldPub)
    expect(h.backend.getRegisteredPublicKey(newDeviceId)).toBe(info?.publicKeyPem)
    expect(h.backend.calls.reset).toBe(0)
    expect(material.aesKey).toBe(h.backend.getAesKey(newDeviceId))
  })

  it('续期失败（网络 / challenge 错）不落半成品：旧过期记录仍在，候选不入库，旧材料不缓存', async () => {
    const h = createHarness({ initialTime: 1_800_000_000_000 })
    await h.identity.ensureDeviceId()
    const first = await h.identity.ensureSigningMaterial()
    const oldInfo = h.identity.peekKeyInfo()
    h.clock.advance(DEVICE_RSA_KEY_TTL_MS)
    h.backend.behavior.failChallengeTimes = 1
    await expect(h.identity.ensureSigningMaterial()).rejects.toMatchObject({
      code: 'transport-failed',
    })
    expect(h.memoryStore.peek()?.kid).toBe(oldInfo?.kid)
    expect(h.identity.peekKeyInfo()?.expired).toBe(true)
    // 续期失败不破坏旧状态：旧过期钥仍为 server 登记钥，旧材料（若仍有效）保持缓存。
    expect(h.identity.readSigningMaterial()).toBe(first)
    expect(h.backend.getRegisteredPublicKey()).toBe(oldInfo?.publicKeyPem)

    // 重试（故障已恢复）→ 正常续期
    const renewed = await h.identity.ensureSigningMaterial()
    expect(h.identity.peekKeyInfo()?.expired).toBe(false)
    expect(renewed.aesKey).toBe(h.backend.getAesKey())
    expect(renewed.aesKey).not.toBe(first.aesKey)
  })
})

describe('设备 ID 变更 / 重置清理', () => {
  it('外部 deviceId 变化：清材料缓存、保 key；新 deviceId 下重新登记同一把钥', async () => {
    const h = createHarness()
    await h.identity.ensureDeviceId()
    await h.identity.ensureSigningMaterial()
    const oldPub = h.identity.peekKeyInfo()?.publicKeyPem
    const newDeviceId = makeDeviceId()
    h.backend.switchDeviceIdExternally(newDeviceId)

    expect(h.identity.readSigningMaterial()).toBeNull()
    expect(h.identity.getActivePrivateKey()).not.toBeNull()
    expect(h.identity.peekKeyInfo()?.publicKeyPem).toBe(oldPub)

    const material = await h.identity.ensureSigningMaterial()
    expect(h.identity.peekKeyInfo()?.publicKeyPem).toBe(oldPub)
    expect(h.backend.getRegisteredPublicKey(newDeviceId)).toBe(oldPub)
    expect(material.aesKey).toBe(h.backend.getAesKey(newDeviceId))
  })

  it('resetDeviceId：新 ID、材料清空、key 保留；下一次握手把同一把钥登记到新 deviceId', async () => {
    const h = createHarness()
    const oldId = await h.identity.ensureDeviceId()
    await h.identity.ensureSigningMaterial()
    const oldPub = h.identity.peekKeyInfo()?.publicKeyPem

    const newId = await h.identity.resetDeviceId()
    expect(newId).not.toBe(oldId)
    expect(h.identity.peekDeviceId()).toBe(newId)
    expect(h.backend.deviceIdPort.read()).toBe(newId)
    expect(h.identity.readSigningMaterial()).toBeNull()
    expect(h.identity.peekKeyInfo()?.publicKeyPem).toBe(oldPub)
    expect(h.memoryStore.peek()?.publicKeyPem).toBe(oldPub)
    expect(h.backend.getRegisteredPublicKey(newId)).toBeNull()

    const material = await h.identity.ensureSigningMaterial()
    expect(h.backend.getRegisteredPublicKey(newId)).toBe(oldPub)
    expect(material.aesKey).toBe(h.backend.getAesKey(newId))
    expect(h.backend.calls.reset).toBe(0)
  })

  it('resetDeviceIdentity：先新 ID、后删旧钥、清材料；下一次生成新钥并登记', async () => {
    const h = createHarness()
    const oldId = await h.identity.ensureDeviceId()
    await h.identity.ensureSigningMaterial()
    const oldPub = h.identity.peekKeyInfo()?.publicKeyPem
    const eventStart = h.events.length

    const newId = await h.identity.resetDeviceIdentity()
    expect(newId).not.toBe(oldId)
    expect(h.identity.peekDeviceId()).toBe(newId)
    expect(h.identity.peekKeyInfo()).toBeNull()
    expect(h.identity.getActivePrivateKey()).toBeNull()
    expect(h.identity.readSigningMaterial()).toBeNull()
    expect(h.memoryStore.peek()).toBeNull()

    const slice = h.events.slice(eventStart)
    const deviceIdx = slice.indexOf('device-initial')
    const keyIdx = slice.indexOf('key-remove')
    expect(deviceIdx).toBeGreaterThanOrEqual(0)
    expect(keyIdx).toBeGreaterThan(deviceIdx)

    const material = await h.identity.ensureSigningMaterial()
    const newInfo = h.identity.peekKeyInfo()
    expect(newInfo?.publicKeyPem).not.toBe(oldPub)
    expect(h.backend.getRegisteredPublicKey(newId)).toBe(newInfo?.publicKeyPem)
    expect(material.aesKey).toBe(h.backend.getAesKey(newId))
  })

  it('resetDeviceIdentity 失败：不删旧钥、材料已清、旧 key 可复用；下次 ensure 重建新 ID', async () => {
    const h = createHarness()
    await h.identity.ensureDeviceId()
    await h.identity.ensureSigningMaterial()
    const oldPub = h.identity.peekKeyInfo()?.publicKeyPem
    h.backend.behavior.failDeviceRegisterTimes = 1
    h.backend.behavior.deviceRegisterError = new Error('initial 500')

    await expect(h.identity.resetDeviceIdentity()).rejects.toMatchObject({
      code: 'device-registration-failed',
    })
    expect(h.identity.peekDeviceId()).toBeNull()
    expect(h.identity.readSigningMaterial()).toBeNull()
    expect(h.identity.peekKeyInfo()?.publicKeyPem).toBe(oldPub)
    expect(h.memoryStore.peek()?.publicKeyPem).toBe(oldPub)

    const nextId = await h.identity.ensureDeviceId()
    expect(nextId).not.toBeNull()
    expect(nextId).not.toBe('')
    await h.identity.ensureSigningMaterial()
    expect(h.identity.peekKeyInfo()?.publicKeyPem).toBe(oldPub)
    expect(h.backend.getRegisteredPublicKey(nextId)).toBe(oldPub)
  })

  it('removeLocalKey：清 key + 材料、保留 deviceId；之后新钥需 force / reset-once 才覆盖旧登记', async () => {
    const h = createHarness()
    const deviceId = await h.identity.ensureDeviceId()
    await h.identity.ensureSigningMaterial()
    await h.identity.removeLocalKey()
    expect(h.identity.peekDeviceId()).toBe(deviceId)
    expect(h.identity.peekKeyInfo()).toBeNull()
    expect(h.identity.getActivePrivateKey()).toBeNull()
    expect(h.identity.readSigningMaterial()).toBeNull()
    expect(h.memoryStore.peek()).toBeNull()

    const material = await h.identity.ensureSigningMaterial({ autoRecover: 'reset-once' })
    expect(h.backend.calls.reset).toBe(1)
    expect(material.aesKey).toBe(h.backend.getAesKey())
    expect(h.backend.getRegisteredPublicKey()).toBe(h.identity.peekKeyInfo()?.publicKeyPem)
  })

  it('clearSigningMaterial：只清材料；不动 keypair / deviceId；下次 ensure 重新 PoP + 取材料', async () => {
    const h = createHarness()
    const deviceId = await h.identity.ensureDeviceId()
    const first = await h.identity.ensureSigningMaterial()
    const info = h.identity.peekKeyInfo()
    h.identity.clearSigningMaterial()
    expect(h.identity.readSigningMaterial()).toBeNull()
    expect(h.identity.peekDeviceId()).toBe(deviceId)
    expect(h.identity.peekKeyInfo()?.publicKeyPem).toBe(info?.publicKeyPem)
    expect(h.identity.getActivePrivateKey()).not.toBeNull()

    const next = await h.identity.ensureSigningMaterial()
    expect(next.aesKey).toBe(h.backend.getAesKey())
    expect(next.aesKey).not.toBe(first.aesKey)
    expect(h.identity.readSigningMaterial()).toBe(next)
  })
})

describe('失败清理 / 并发 / 不泄漏', () => {
  it('challenge 网络失败：不缓存材料、不写 server 半状态；重试复用同一把钥', async () => {
    const h = createHarness()
    await h.identity.ensureDeviceId()
    h.backend.behavior.failChallengeTimes = 1
    h.backend.behavior.challengeError = new Error('network timeout token=SECRET')
    let caught: unknown
    try {
      await h.identity.ensureSigningMaterial()
    } catch (error) {
      caught = error
    }
    expect((caught as DeviceIdentityError).code).toBe('transport-failed')
    expect((caught as DeviceIdentityError).message).not.toContain('SECRET')
    expect(h.identity.readSigningMaterial()).toBeNull()
    expect(h.backend.getRegisteredPublicKey()).toBeNull()
    const firstKey = h.identity.peekKeyInfo()
    expect(firstKey).not.toBeNull()

    const material = await h.identity.ensureSigningMaterial()
    expect(h.identity.peekKeyInfo()?.kid).toBe(firstKey?.kid)
    expect(material.aesKey).toBe(h.backend.getAesKey())
  })

  it('aesKey 解包失败（server 缓存与本机不一致）→ 强制重登记一次后重取；两次失败则抛错不缓存', async () => {
    const h = createHarness()
    await h.identity.ensureDeviceId()
    h.backend.behavior.tamperAesKeyTimes = 1
    const material = await h.identity.ensureSigningMaterial()
    expect(material.aesKey).toBe(h.backend.getAesKey())
    expect(h.backend.calls).toMatchObject({ challenge: 2, initial: 2, aesKey: 2, reset: 0 })
    expect(h.identity.readSigningMaterial()).toBe(material)

    const h2 = createHarness()
    await h2.identity.ensureDeviceId()
    h2.backend.behavior.tamperAesKeyTimes = 2
    await expect(h2.identity.ensureSigningMaterial()).rejects.toMatchObject({
      code: 'material-decrypt-failed',
    })
    expect(h2.backend.calls).toMatchObject({ challenge: 2, initial: 2, aesKey: 2, reset: 0 })
    expect(h2.identity.readSigningMaterial()).toBeNull()
  })

  it('在途 ensure 被 clearSigningMaterial 作废：抛 operation-superseded、不缓存；下一次可正常签发', async () => {
    const backend = createFakeDeviceBackend()
    const provider = createRsaProvider({ prefer: 'webcrypto' })
    const memoryStore = createMemoryDeviceKeyStore()
    const clock = createTestClock(1_800_000_000_000)
    const started = deferred<void>()
    let gate = deferred<void>()
    const slowTransport: DeviceHandshakeTransport = {
      ...backend.transport,
      aesKey: async () => {
        started.resolve()
        await gate.promise
        return backend.transport.aesKey()
      },
    }
    const identity = createDeviceIdentity({
      deviceId: backend.deviceIdPort,
      keyStore: memoryStore,
      keyCrypto: createDeviceKeyCryptoPort(provider),
      transport: slowTransport,
      clock,
    })
    await identity.ensureDeviceId()
    const pending = identity.ensureSigningMaterial()
    await started.promise
    identity.clearSigningMaterial()
    gate.resolve()
    await expect(pending).rejects.toMatchObject({
      code: 'operation-superseded',
      reason: 'material-invalidated',
    })
    expect(identity.readSigningMaterial()).toBeNull()

    gate = deferred<void>()
    gate.resolve()
    const next = await identity.ensureSigningMaterial()
    expect(next.aesKey).toBe(backend.getAesKey())
    expect(identity.readSigningMaterial()).toBe(next)
  })

  it('auth-sdk 同形 provider：read / issue(force) / clear 走同一实例；persist 不落盘', async () => {
    const h = createHarness()
    await h.identity.ensureDeviceId()
    const provider = createSignMaterialProvider(h.identity)
    expect(provider.read()).toBeNull()

    const first = await provider.issue({ force: false })
    expect(provider.read()).toBe(first)
    expect(h.backend.calls).toMatchObject({ challenge: 1, initial: 1, aesKey: 1 })

    const forced = await provider.issue({ force: true })
    expect(forced.aesKey).toBe(h.backend.getAesKey())
    expect(forced.aesKey).not.toBe(first.aesKey)
    expect(h.backend.calls).toMatchObject({ challenge: 2, initial: 2, aesKey: 2 })
    expect(provider.persist(forced)).toBeUndefined()
    await provider.clear()
    expect(provider.read()).toBeNull()
    expect(h.identity.peekKeyInfo()).not.toBeNull()
  })

  it('换钥已被 server 接受但本地提交失败：保留 pendingCommit；下一次 ensure 只重试提交（不重新 PoP）并续取材料', async () => {
    const mem = createMemoryDeviceKeyStore<DeviceRsaPrivateKeyHandle>()
    let failCreate = false
    const store: DeviceKeyStorePort<DeviceRsaPrivateKeyHandle> = {
      load: () => mem.load(),
      createIfAbsent: async (candidate) => {
        if (failCreate) {
          failCreate = false
          throw new Error('idb write failed')
        }
        return mem.createIfAbsent(candidate)
      },
      remove: (kid) => mem.remove(kid),
    }
    const h = createHarness({ keyStore: store })
    await h.identity.ensureDeviceId()
    await h.identity.ensureSigningMaterial()
    const oldInfo = h.identity.peekKeyInfo()
    const challengesBefore = h.backend.calls.challenge

    failCreate = true
    let caught: unknown
    try {
      await h.identity.rotateKey()
    } catch (error) {
      caught = error
    }
    expect(caught).toMatchObject({
      code: 'store-unavailable',
      reason: 'key-commit-failed',
      operation: 'commit-key',
    })
    expect(h.identity.readSigningMaterial()).toBeNull()
    expect(h.backend.calls.challenge).toBe(challengesBefore + 1)
    // server 已接受候选；pending 视图 / 句柄指向候选，本地 store 暂时为空。
    const serverPub = h.backend.getRegisteredPublicKey()
    expect(serverPub).not.toBe(oldInfo?.publicKeyPem)
    expect(h.identity.peekKeyInfo()?.publicKeyPem).toBe(serverPub)
    expect(h.identity.getActivePrivateKey()).not.toBeNull()
    expect(mem.peek()).toBeNull()

    const material = await h.identity.ensureSigningMaterial()
    expect(material.aesKey).toBe(h.backend.getAesKey())
    expect(mem.peek()?.publicKeyPem).toBe(serverPub)
    expect(h.identity.peekKeyInfo()?.publicKeyPem).toBe(serverPub)
    // 只重试本地提交 + 取材料；没有新的 challenge / initial。
    expect(h.backend.calls.challenge).toBe(challengesBefore + 1)
    const info = await h.identity.ensureKeyPair()
    expect(info.publicKeyPem).toBe(serverPub)
  })

  it('构造函数校验端口：缺 transport / deviceId 端口 → invalid-input', () => {
    expect(() => createDeviceIdentity(null as never)).toThrow(DeviceIdentityError)
    let caught: unknown
    try {
      createDeviceIdentity({
        deviceId: {} as never,
        keyStore: createMemoryDeviceKeyStore(),
        keyCrypto: createDeviceKeyCryptoPort(createRsaProvider({ prefer: 'webcrypto' })),
        transport: {} as never,
      })
    } catch (error) {
      caught = error
    }
    expect(caught).toMatchObject({ code: 'invalid-input', reason: 'invalid-transport' })
  })
})

describe('admin 兼容路径 / 内存-only 关闭（ensureRegistered / forgetCachedKey）', () => {
  it('ensureRegistered:false：已登记后只取 /aes-key，不再重复 PoP；解包失败仍内置重登记一次', async () => {
    const h = createHarness()
    await h.identity.ensureDeviceId()
    await h.identity.ensureKeyPair()
    await h.identity.registerKey({ force: false })
    expect(h.backend.calls).toMatchObject({ challenge: 1, initial: 1, aesKey: 0 })

    const material = await h.identity.ensureSigningMaterial({
      force: true,
      ensureRegistered: false,
    })
    expect(material.aesKey).toBe(h.backend.getAesKey())
    expect(h.backend.calls).toMatchObject({ challenge: 1, initial: 1, aesKey: 1 })

    // 解包失败（server 缓存与本机不一致）→ 跳过“确保已登记”只影响初次；内置重登记仍执行一次。
    h.backend.behavior.tamperAesKeyTimes = 1
    const recovered = await h.identity.ensureSigningMaterial({
      force: true,
      ensureRegistered: false,
    })
    expect(recovered.aesKey).toBe(h.backend.getAesKey())
    expect(h.backend.calls).toMatchObject({ challenge: 2, initial: 2, aesKey: 3 })
  })

  it('ensureRegistered:false 且 key 未加载 → key-unavailable（不触网、不伪造材料）', async () => {
    const h = createHarness()
    await h.identity.ensureDeviceId()
    await expect(
      h.identity.ensureSigningMaterial({ ensureRegistered: false }),
    ).rejects.toMatchObject({ code: 'key-unavailable', operation: 'ensure-signing-material' })
    expect(h.backend.calls).toMatchObject({ challenge: 0, initial: 0, aesKey: 0 })
  })

  it('forgetCachedKey：只丢内存（材料 + key 缓存）；磁盘记录保留，下次 ensure 重新读盘并登记同一把钥', async () => {
    const h = createHarness()
    await h.identity.ensureDeviceId()
    const material = await h.identity.ensureSigningMaterial()
    const info = h.identity.peekKeyInfo()
    expect(info).not.toBeNull()
    expect(h.memoryStore.peek()).not.toBeNull()

    h.identity.forgetCachedKey()
    expect(h.identity.readSigningMaterial()).toBeNull()
    expect(h.identity.getActivePrivateKey()).toBeNull()
    expect(h.identity.peekKeyInfo()).toBeNull()
    // 磁盘记录未删（onHide 语义：不丢设备身份）。
    expect(h.memoryStore.peek()?.kid).toBe(info?.kid)
    expect(h.identity.peekDeviceId()).toBe(h.backend.state.localDeviceId)

    const again = await h.identity.ensureSigningMaterial()
    expect(again.aesKey).not.toBe('')
    expect(h.identity.peekKeyInfo()?.kid).toBe(info?.kid)
    expect(h.identity.peekKeyInfo()?.publicKeyPem).toBe(info?.publicKeyPem)
    expect(h.backend.calls.challenge).toBeGreaterThanOrEqual(2)
    expect(material.aesKey).toBeTruthy()
  })
})
