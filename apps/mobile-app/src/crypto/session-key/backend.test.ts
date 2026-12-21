import type { P256Provider } from '@walnut/crypto-sdk/p256'
import type {
  SessionKeyP256Provider,
  SessionKeyStorePort,
  StoredSessionKey,
} from '@walnut/session-key-sdk'
import type { MobileSessionKeyBackend } from './backend'
import { Buffer } from 'node:buffer'
import { verifyP256Sha256 } from '@walnut/crypto-sdk/p256'
import { sessionKeyFingerprint, sessionKeyKidForSpki } from '@walnut/sign-sdk/protocol'
import { describe, expect, it } from 'vitest'
import { createMemoryStorage } from '@/session/storage'
import { createFakeIdbFactory } from './__tests__/fake-idb'
import {
  createMobileSessionKeyBackend,
  createMobileSessionKeyCryptoPort,
  isPureJsSessionKeyMaterial,
  mobileSecureRandomBytes,
  PURE_JS_MATERIAL_KIND,
} from './backend'

/**
 * P-256 后端选择与真实签名单测（不 mock 加密）：
 * - auto（Node 无 IDB）→ pure-js + 加密存储；JWK 封套可 JSON 持久化 / 重载后仍能签；
 * - 注入 fake IDB → WebCrypto non-extractable 句柄 + IDB；私钥不可导出、签名可被独立 verify；
 * - WebCrypto provider 失败 / 无 IDB → auto 退回 pure-js；强 force webcrypto 失败则明确报错。
 * 验签使用 `@walnut/crypto-sdk/p256` 的独立 `verifyP256Sha256`（真实 ECDSA 验签）。
 */

const SID = 'c'.repeat(32)

function asSessionKeyProvider(provider: P256Provider): SessionKeyP256Provider {
  return provider as unknown as SessionKeyP256Provider
}

async function makeRecord(
  backend: MobileSessionKeyBackend,
  sid: string,
): Promise<StoredSessionKey> {
  const generated = await backend.crypto.generate()
  return {
    v: 1,
    sid,
    kid: generated.kid,
    alg: 'ES256',
    spki: generated.spki,
    fp: generated.fp,
    createdAt: 1,
    expiresAt: 2,
    material: generated.material,
    state: 'active',
  }
}

describe('createMobileSessionKeyBackend · P-256 选择（auto = WebCrypto+IDB 优先，否则 pure-js）', () => {
  it('node 无 IndexedDB → auto 选 pure-js + secure-storage；真实 keygen/sign 可被独立 verify；JWK 封套可 JSON 往返', async () => {
    const storage = createMemoryStorage()
    const backend = await createMobileSessionKeyBackend({ storage })
    expect(backend.mode).toBe('pure-js')
    expect(backend.storeKind).toBe('secure-storage')
    expect(backend.idbAvailable).toBe(false)
    expect(backend.describe()).toMatchObject({ mode: 'pure-js', selfTested: true })

    const generated = await backend.crypto.generate()
    expect(isPureJsSessionKeyMaterial(generated.material)).toBe(true)
    const material = generated.material as { kind: string; jwk: { d: string }; spki: string }
    expect(material.kind).toBe(PURE_JS_MATERIAL_KIND)
    expect(material.spki).toBe(generated.spki)
    expect(typeof material.jwk.d).toBe('string')
    expect(generated.kid).toBe(sessionKeyKidForSpki(generated.spki))
    expect(generated.fp).toBe(sessionKeyFingerprint(generated.spki))

    // 真实 ES256 签名 → 独立 verifier 验签（WebCrypto P-256 verify）。
    const signature = await backend.crypto.sign(generated.material, 'mobile-session-key-msg')
    expect(signature).toMatch(/^[\w-]{86}$/)
    await expect(
      verifyP256Sha256(generated.spki, 'mobile-session-key-msg', signature),
    ).resolves.toBe(true)
    await expect(verifyP256Sha256(generated.spki, 'tampered-msg', signature)).resolves.toBe(false)

    // 记录（含 JWK 封套）经安全存储 JSON 往返 → 新后端 / 新实例仍可签名（reload 语义）。
    const record = await makeRecord(backend, SID)
    await backend.store.saveIfAbsent(record)
    const reloaded = await createMobileSessionKeyBackend({ storage })
    expect(reloaded.mode).toBe('pure-js')
    const loaded = await reloaded.store.load(SID)
    expect(loaded).not.toBeNull()
    const signature2 = await reloaded.crypto.sign(loaded!.material, 'after-reload')
    await expect(verifyP256Sha256(loaded!.spki, 'after-reload', signature2)).resolves.toBe(true)
  }, 30_000)

  it('注入 fake IDB → auto 选 WebCrypto non-extractable 句柄 + IndexedDB；私钥不可导出、重开后仍可签', async () => {
    const idb = createFakeIdbFactory()
    const backend = await createMobileSessionKeyBackend({
      idbFactory: idb.factory,
      mode: 'auto',
    })
    expect(backend.mode).toBe('webcrypto')
    expect(backend.storeKind).toBe('indexeddb')
    expect(backend.idbAvailable).toBe(true)

    const generated = await backend.crypto.generate()
    const handle = generated.material as { extractable: boolean; key: CryptoKey }
    expect(handle.extractable).toBe(false)
    expect(handle.key.extractable).toBe(false)
    // WebCrypto 私钥不可导出（crypto-sdk `exportPrivateKeyJwk` 对 non-extractable fail-closed）。
    await expect(
      backend.provider.exportPrivateKeyJwk(generated.material as never),
    ).rejects.toThrow()

    const signature = await backend.crypto.sign(generated.material, 'webcrypto-session-key-msg')
    await expect(
      verifyP256Sha256(generated.spki, 'webcrypto-session-key-msg', signature),
    ).resolves.toBe(true)

    // 记录（含 CryptoKey 句柄）经 fake IDB 的 structuredClone 落盘 → 新后端 reload 后可签。
    const record = await makeRecord(backend, SID)
    await backend.store.saveIfAbsent(record)
    const reloaded = await createMobileSessionKeyBackend({ idbFactory: idb.factory })
    expect(reloaded.mode).toBe('webcrypto')
    const loaded = await reloaded.store.load(SID)
    expect(loaded).not.toBeNull()
    const signature2 = await reloaded.crypto.sign(loaded!.material, 'webcrypto-after-reload')
    await expect(
      verifyP256Sha256(loaded!.spki, 'webcrypto-after-reload', signature2),
    ).resolves.toBe(true)
  }, 30_000)

  it('强 force webcrypto 但无 IndexedDB → 明确报错（不把可导出私钥落盘，不静默降级）', async () => {
    await expect(createMobileSessionKeyBackend({ mode: 'webcrypto' })).rejects.toThrow(
      /WebCrypto P-256 backend unavailable/,
    )
  })

  it('webCrypto provider 自检失败 → auto 退回 pure-js（真实纯 JS 签名），不会卡死在坏 webcrypto 上', async () => {
    const brokenProvider = {
      kind: 'webcrypto',
      capabilities: { keygen: true, es256: true, nonExportable: true },
      generateKeyPair: async () => {
        throw new Error('simulated webcrypto keygen failure')
      },
      sign: async () => {
        throw new Error('unreachable')
      },
    } as unknown as P256Provider
    const backend = await createMobileSessionKeyBackend({
      mode: 'auto',
      webcryptoProvider: brokenProvider,
      idbFactory: createFakeIdbFactory().factory,
    })
    expect(backend.mode).toBe('pure-js')
    const generated = await backend.crypto.generate()
    const signature = await backend.crypto.sign(generated.material, 'fallback-sign')
    await expect(verifyP256Sha256(generated.spki, 'fallback-sign', signature)).resolves.toBe(true)
  }, 30_000)

  it('crypto port 形态：pure-js 仿冒 / 缺失 material 拒绝签名；webcrypto 可导出句柄拒绝', async () => {
    const backend = await createMobileSessionKeyBackend({ mode: 'pure-js' })
    const port = createMobileSessionKeyCryptoPort('pure-js', backend.provider)
    await expect(port.sign({ kind: 'bad' }, 'x')).rejects.toThrow(/malformed/)
    // 真实生成后把 spki 改掉 → 拒绝（记录材料被换钥）。
    const generated = await backend.crypto.generate()
    const tampered = {
      ...(generated.material as Record<string, unknown>),
      spki: 'tampered-spki',
    }
    await expect(port.sign(tampered, 'x')).rejects.toThrow(/does not match its SPKI/)

    const web = await createMobileSessionKeyBackend({
      mode: 'webcrypto',
      idbFactory: createFakeIdbFactory().factory,
    })
    const webPort = createMobileSessionKeyCryptoPort('webcrypto', web.provider)
    const webGenerated = await web.crypto.generate()
    const fakeExtractable = {
      ...(webGenerated.material as Record<string, unknown>),
      extractable: true,
    }
    await expect(webPort.sign(fakeExtractable, 'x')).rejects.toThrow(/not a non-extractable/)
    expect(asSessionKeyProvider(backend.provider).kind).toBe('pure-js')
  }, 30_000)

  it('mobileSecureRandomBytes：CSPRNG 输出长度 / 参数校验（不回落 Math.random）', () => {
    const bytes = mobileSecureRandomBytes(16)
    expect(bytes).toBeInstanceOf(Uint8Array)
    expect(bytes).toHaveLength(16)
    expect(() => mobileSecureRandomBytes(0)).toThrow(/invalid CSPRNG length/)
    expect(() => mobileSecureRandomBytes(16.5)).toThrow(/invalid CSPRNG length/)
    // 同一次调用两次输出不同（概率性；32B 碰撞可忽略）。
    expect(
      Buffer.from(mobileSecureRandomBytes(32)).equals(Buffer.from(mobileSecureRandomBytes(32))),
    ).toBe(false)
  })
})

/** 类型自检：store 端口与 SDK 的 `SessionKeyStorePort` 结构兼容。 */
export function _storePortTypeCheck(store: SessionKeyStorePort): SessionKeyStorePort {
  return store
}
