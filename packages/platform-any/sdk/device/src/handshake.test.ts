import type { DeviceSigningMaterial } from './handshake'
import type { DeviceHandshakeTransport } from './ports'
import { createRsaProvider } from '@walnut/crypto-sdk'
import { describe, expect, it } from 'vitest'
import { sealResponseEnvelope } from './__tests__/fake-backend'
import { DeviceIdentityError } from './errors'
import {
  createSignMaterialProvider,
  fetchDeviceSigningMaterial,
  isValidPlainAesKey,
  parseSignAesKeyResponse,
} from './handshake'
import { createDeviceKeyCryptoPort } from './key'

function realCrypto() {
  return createDeviceKeyCryptoPort(createRsaProvider({ prefer: 'webcrypto' }))
}

function stubTransport(aesResponse: unknown): DeviceHandshakeTransport {
  return {
    challenge: async () => {
      throw new Error('not used')
    },
    initial: async () => true,
    aesKey: async () => aesResponse,
    reset: async () => undefined,
  }
}

describe('parseSignAesKeyResponse / isValidPlainAesKey', () => {
  it('校验 aesKey 必填；hkdfInfo 可缺省 / null；非字符串或超长 → aes-key-rejected', () => {
    expect(parseSignAesKeyResponse({ aesKey: 'envelope' })).toEqual({ aesKey: 'envelope' })
    expect(parseSignAesKeyResponse({ aesKey: 'envelope', hkdfInfo: 'info' })).toEqual({
      aesKey: 'envelope',
      hkdfInfo: 'info',
    })
    expect(parseSignAesKeyResponse({ aesKey: 'envelope', hkdfInfo: null })).toEqual({
      aesKey: 'envelope',
    })
    const invalid: unknown[] = [
      null,
      'x',
      {},
      { aesKey: '' },
      { aesKey: 1 },
      { aesKey: 'envelope', hkdfInfo: 1 },
      { aesKey: 'envelope', hkdfInfo: '' },
      { aesKey: 'envelope', hkdfInfo: '   ' },
      { aesKey: 'envelope', hkdfInfo: 'i'.repeat(257) },
    ]
    for (const value of invalid) {
      try {
        parseSignAesKeyResponse(value)
        expect.unreachable('should throw')
      } catch (error) {
        expect((error as DeviceIdentityError).code).toBe('aes-key-rejected')
      }
    }
  })

  it('明文 aesKey：URL-safe base64url 16–128；拒绝空白 / 太短 / 太长 / 非字符串', () => {
    expect(isValidPlainAesKey('a'.repeat(43))).toBe(true)
    expect(isValidPlainAesKey('A-z_09'.repeat(3))).toBe(true)
    expect(isValidPlainAesKey('a'.repeat(16))).toBe(true)
    expect(isValidPlainAesKey('a'.repeat(128))).toBe(true)
    expect(isValidPlainAesKey('a'.repeat(15))).toBe(false)
    expect(isValidPlainAesKey('a'.repeat(129))).toBe(false)
    expect(isValidPlainAesKey(`${'a'.repeat(20)} ${'b'.repeat(20)}`)).toBe(false)
    expect(isValidPlainAesKey(`${'a'.repeat(20)}+${'b'.repeat(20)}`)).toBe(false)
    expect(isValidPlainAesKey('')).toBe(false)
    expect(isValidPlainAesKey(null)).toBe(false)
  })
})

describe('fetchDeviceSigningMaterial（真 RSA + 真 v1 信封）', () => {
  it('取回 / 解包 / 校验 aesKey 明文 + hkdfInfo', async () => {
    const crypto = realCrypto()
    const pair = await crypto.generateKeyPair()
    const aesKey = 'k'.repeat(43)
    const envelope = await sealResponseEnvelope(pair.publicKeyPem, aesKey)
    const material = await fetchDeviceSigningMaterial({
      transport: stubTransport({ aesKey: envelope, hkdfInfo: 'walnut-admin-api-sign-v1' }),
      crypto,
      privateKey: pair.privateKey,
    })
    expect(material).toEqual({ aesKey, hkdfInfo: 'walnut-admin-api-sign-v1' })
  })

  it('hkdfInfo 缺省：宿主 fallback 可用；无 fallback → aes-key-rejected(hkdf-info-missing)', async () => {
    const crypto = realCrypto()
    const pair = await crypto.generateKeyPair()
    const envelope = await sealResponseEnvelope(pair.publicKeyPem, 'm'.repeat(43))
    const withFallback = await fetchDeviceSigningMaterial({
      transport: stubTransport({ aesKey: envelope, hkdfInfo: null }),
      crypto,
      privateKey: pair.privateKey,
      hkdfInfoFallback: 'host-hkdf-info',
    })
    expect(withFallback.hkdfInfo).toBe('host-hkdf-info')
    await expect(
      fetchDeviceSigningMaterial({
        transport: stubTransport({ aesKey: envelope }),
        crypto,
        privateKey: pair.privateKey,
      }),
    ).rejects.toMatchObject({ code: 'aes-key-rejected', reason: 'hkdf-info-missing' })
  })

  it('缺 decryptResponseField 能力 → crypto-unavailable（不复制 v1 信封）；信封坏 → material-decrypt-failed', async () => {
    const crypto = realCrypto()
    const pair = await crypto.generateKeyPair()
    const noUnwrap = { ...crypto, decryptResponseField: undefined }
    await expect(
      fetchDeviceSigningMaterial({
        transport: stubTransport({ aesKey: 'any', hkdfInfo: 'i' }),
        crypto: noUnwrap,
        privateKey: pair.privateKey,
      }),
    ).rejects.toMatchObject({
      code: 'crypto-unavailable',
      reason: 'response-field-unwrap-unavailable',
    })

    await expect(
      fetchDeviceSigningMaterial({
        transport: stubTransport({ aesKey: 'still-not-an-envelope', hkdfInfo: 'i' }),
        crypto,
        privateKey: pair.privateKey,
      }),
    ).rejects.toMatchObject({ code: 'material-decrypt-failed' })
  })

  it('解包成功但明文非法 → aes-key-rejected(invalid-aes-key-plaintext)，message / toJSON 不含明文', async () => {
    const crypto = realCrypto()
    const pair = await crypto.generateKeyPair()
    const badPlain = 'bad plaintext with spaces and secret'
    const envelope = await sealResponseEnvelope(pair.publicKeyPem, badPlain)
    let caught: unknown
    try {
      await fetchDeviceSigningMaterial({
        transport: stubTransport({ aesKey: envelope, hkdfInfo: 'i' }),
        crypto,
        privateKey: pair.privateKey,
      })
    } catch (error) {
      caught = error
    }
    expect((caught as DeviceIdentityError).code).toBe('aes-key-rejected')
    expect((caught as DeviceIdentityError).reason).toBe('invalid-aes-key-plaintext')
    expect((caught as DeviceIdentityError).message).not.toContain('secret')
    expect(JSON.stringify((caught as DeviceIdentityError).toJSON())).not.toContain('secret')
  })

  it('传输错误由 normalizeError 归一；原始 message 不进 SDK 错误 message / toJSON', async () => {
    const crypto = realCrypto()
    const pair = await crypto.generateKeyPair()
    const transport: DeviceHandshakeTransport = {
      challenge: async () => ({}),
      initial: async () => true,
      aesKey: async () => {
        throw new Error('http failed token=SECRET')
      },
      reset: async () => undefined,
    }
    let caught: unknown
    try {
      await fetchDeviceSigningMaterial({ transport, crypto, privateKey: pair.privateKey })
    } catch (error) {
      caught = error
    }
    expect((caught as DeviceIdentityError).code).toBe('transport-failed')
    expect((caught as DeviceIdentityError).message).not.toContain('SECRET')
    expect(JSON.stringify((caught as DeviceIdentityError).toJSON())).not.toContain('SECRET')

    const mapped = await fetchDeviceSigningMaterial({
      transport: {
        ...transport,
        aesKey: async () => {
          throw Object.assign(new Error('raw upstream error'), { code: 40112 })
        },
      },
      crypto,
      privateKey: pair.privateKey,
      normalizeError: (error, operation) =>
        typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 40112
          ? new DeviceIdentityError('device-binding-lost', undefined, {
              operation,
              serverCode: 40112,
            })
          : undefined,
    }).catch((error: unknown) => error)
    expect((mapped as DeviceIdentityError).code).toBe('device-binding-lost')
  })
})

describe('createSignMaterialProvider（与 auth-sdk SignMaterialProvider 同形）', () => {
  interface AuthSdkLikeSignMaterialProvider<TMaterial extends { expiresAt?: number }> {
    read: () => TMaterial | null
    isUsable?: (material: TMaterial, now: number, skewMs: number) => boolean
    issue: (input: { force: boolean }) => Promise<TMaterial>
    persist: (material: TMaterial) => void | Promise<void>
    clear: () => void | Promise<void>
  }

  it('read / issue({force}) / persist(no-op) / clear 映射到 identity 形状的 source', async () => {
    let material: DeviceSigningMaterial | null = { aesKey: 'a'.repeat(43), hkdfInfo: 'hkdf' }
    const issued: Array<{ force?: boolean }> = []
    let clears = 0
    const source = {
      readSigningMaterial: () => material,
      ensureSigningMaterial: async (options?: { force?: boolean }) => {
        issued.push(options ?? {})
        material = { aesKey: 'b'.repeat(43), hkdfInfo: 'hkdf2' }
        return material
      },
      clearSigningMaterial: () => {
        clears += 1
        material = null
      },
    }
    const provider: AuthSdkLikeSignMaterialProvider<DeviceSigningMaterial> =
      createSignMaterialProvider(source)
    expect(provider.read()).toEqual({ aesKey: 'a'.repeat(43), hkdfInfo: 'hkdf' })
    await expect(provider.issue({ force: false })).resolves.toEqual({
      aesKey: 'b'.repeat(43),
      hkdfInfo: 'hkdf2',
    })
    expect(issued).toEqual([{ force: false }])
    await expect(provider.issue({ force: true })).resolves.toEqual({
      aesKey: 'b'.repeat(43),
      hkdfInfo: 'hkdf2',
    })
    expect(issued[1]).toEqual({ force: true })
    expect(provider.persist({ aesKey: 'c'.repeat(43), hkdfInfo: 'h' })).toBeUndefined()
    await provider.clear()
    expect(clears).toBe(1)
    expect(provider.read()).toBeNull()
  })

  it('非法 source → invalid-input', () => {
    expect(() => createSignMaterialProvider(null as never)).toThrow(DeviceIdentityError)
  })
})
