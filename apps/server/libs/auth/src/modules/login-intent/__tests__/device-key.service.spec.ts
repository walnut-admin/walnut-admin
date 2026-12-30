import { Buffer } from 'node:buffer'
import { createHash, generateKeyPair } from 'node:crypto'
import { WalnutAdminExceptionDeviceKeyInvalid } from '@walnut-server/exceptions/business/login-intent'
import { describe, expect, it } from 'vitest'
import {
  assertDeviceKeyMaterial,
  DEVICE_KEY_ID_MAX_LENGTH,
  DEVICE_KEY_ID_MIN_LENGTH,
  DEVICE_KEY_LABEL_MAX_LENGTH,
  normalizeDeviceKeyLabel,
} from '../device-key.service'

/**
 * 设备密钥纯函数（端点校验的最内层）：设备名清洗 / 算法与公钥 / keyId 摘要一致性。
 * 端点行为（40065 / 40066 / 事务轮换）由 `device-key.api-spec.ts` 的真实 HTTP 用例守护；
 * 这里只钉住不依赖 DB / Nest 的判定细节，便于快速定位校验回归。
 */

async function newMaterial() {
  // 异步生成：同步 generateKeyPairSync 的 KEYPAIRGENREQUEST 资源永不 destroy，会被
  // --detectAsyncLeaks 误记为泄漏；异步版完成时正常收尾（见 session-key.crypto.spec 同注）。
  return new Promise<{ publicKey: string; digest: string; keyId: string }>((resolve, reject) => {
    generateKeyPair('ed25519', (error, publicKey) => {
      if (error) {
        reject(error)
        return
      }
      const jwk = publicKey.export({ format: 'jwk' }) as { x?: string }
      const publicKeyValue = jwk.x ?? ''
      const digest = createHash('sha256')
        .update(Buffer.from(publicKeyValue, 'base64url'))
        .digest('base64url')

      resolve({
        publicKey: publicKeyValue,
        digest,
        keyId: digest.slice(0, DEVICE_KEY_ID_MIN_LENGTH),
      })
    })
  })
}

describe('normalizeDeviceKeyLabel', () => {
  it('去控制字符 / trim；空串按未命名处理', () => {
    expect(normalizeDeviceKeyLabel('  Off\u0000ice\nPC\t ')).toBe('OfficePC')
    expect(normalizeDeviceKeyLabel('\u0000\u001F\u007F')).toBeNull()
    expect(normalizeDeviceKeyLabel('')).toBeNull()
    expect(normalizeDeviceKeyLabel(null)).toBeNull()
    expect(normalizeDeviceKeyLabel(undefined)).toBeNull()
  })

  it('按 Unicode 码点截断 64（不劈开 surrogate pair）', () => {
    const label = normalizeDeviceKeyLabel('😀'.repeat(DEVICE_KEY_LABEL_MAX_LENGTH + 6))

    expect(Array.from(label ?? '')).toHaveLength(DEVICE_KEY_LABEL_MAX_LENGTH)
    expect(label).not.toContain('\uFFFD')
  })
})

describe('assertDeviceKeyMaterial', () => {
  it('合法 ed25519 材料原样返回（16 字符摘要前缀）', async () => {
    const material = await newMaterial()

    expect(
      assertDeviceKeyMaterial({
        alg: 'ed25519',
        keyId: material.keyId,
        publicKey: material.publicKey,
      }),
    ).toEqual({ keyId: material.keyId, publicKey: material.publicKey })
  })

  it('接受完整 sha256 base64url（43 字符）作为 keyId', async () => {
    const material = await newMaterial()

    expect(
      assertDeviceKeyMaterial({
        alg: 'ed25519',
        keyId: material.digest,
        publicKey: material.publicKey,
      }).keyId,
    ).toBe(material.digest)
    expect(material.digest).toHaveLength(DEVICE_KEY_ID_MAX_LENGTH)
  })

  it.each([
    ['非 ed25519 算法', async () => ({ ...(await newMaterial()), alg: 'rsa' })],
    ['公钥非 base64url', async () => ({ ...(await newMaterial()), publicKey: 'not base64!' })],
    [
      '公钥不是 32 字节',
      async () => ({
        ...(await newMaterial()),
        publicKey: Buffer.alloc(31, 1).toString('base64url'),
      }),
    ],
    [
      'keyId 与公钥摘要不一致',
      async () => {
        const material = await newMaterial()
        return { keyId: (await newMaterial()).keyId, publicKey: material.publicKey }
      },
    ],
    ['keyId 过短', async () => ({ ...(await newMaterial()), keyId: 'abc' })],
    [
      'keyId 含非 base64url 字符',
      async () => ({ ...(await newMaterial()), keyId: '+'.repeat(16) }),
    ],
  ])('%s → 40065', async (_label, build) => {
    const input = await build()

    expect(() =>
      assertDeviceKeyMaterial({
        alg: 'alg' in input ? (input.alg as string) : 'ed25519',
        keyId: input.keyId,
        publicKey: input.publicKey,
      }),
    ).toThrow(WalnutAdminExceptionDeviceKeyInvalid)
  })
})
