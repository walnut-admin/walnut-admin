import { Buffer } from 'node:buffer'
import { hkdfSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  bytesToBase64Url,
  deriveOpaqueExportSessionDataKey,
  deriveStorageKek,
  isSessionDataKey,
  SESSION_DATA_KEY_INFO,
  STORAGE_KEK_INFO,
} from './session-key'

/**
 * OPAQUE `exportKey` 派生（可选 / 未来真 E2E / 存储 KEK 扩展）向量；**当前登录流程未启用**
 * （统一登录取服务端 `AuthSuccessDTO.sessionDataKey`）。
 *
 * 期望值用 Node 内置 `crypto.hkdfSync`（RFC 5869 独立实现）逐字节对拍纯 JS 实现，
 * 避免「自己算自己」的自洽测试。输入形状模拟真实值：
 * - OPAQUE `exportKey`：64B base64url（86 字符，实测 @serenity-kit/opaque@1.1.0）；
 * - `sid`：AT payload 的 `sid`（服务端随机会话 id）；
 * - 服务端 `sessionDataKey`：32B base64url（43 字符）。
 */
const EXPORT_KEY_BYTES = Uint8Array.from({ length: 64 }, (_, index) => (index * 7 + 3) & 0xff)
const EXPORT_KEY = Buffer.from(EXPORT_KEY_BYTES).toString('base64url')
const SID = 'sid-9f2c1a7e-4b3d-4c8e-9a10-2f6d8b1c5e77'

function nodeHkdf(ikm: Uint8Array, salt: string, info: string, length = 32): Buffer {
  return Buffer.from(
    hkdfSync(
      'sha256',
      Buffer.from(ikm),
      Buffer.from(salt, 'utf8'),
      Buffer.from(info, 'utf8'),
      length,
    ),
  )
}

describe('bytesToBase64Url / isSessionDataKey', () => {
  it('与 Node base64url 编码一致（含 0/1/2 余数字节）', () => {
    for (const length of [0, 1, 2, 3, 4, 16, 32, 64]) {
      const bytes = Uint8Array.from({ length }, (_, index) => (index * 31 + 5) & 0xff)
      expect(bytesToBase64Url(bytes)).toBe(Buffer.from(bytes).toString('base64url'))
    }
  })

  it('只接受 32B 无 padding base64url（43 字符）', () => {
    const key = bytesToBase64Url(new Uint8Array(32).fill(1))
    expect(key).toHaveLength(43)
    expect(isSessionDataKey(key)).toBe(true)
    expect(isSessionDataKey(`${key}=`)).toBe(false)
    expect(isSessionDataKey(key.slice(0, 42))).toBe(false)
    expect(isSessionDataKey('not a key')).toBe(false)
    expect(isSessionDataKey(undefined)).toBe(false)
    expect(isSessionDataKey(EXPORT_KEY)).toBe(false)
  })
})

describe('deriveOpaqueExportSessionDataKey（OPAQUE exportKey + AT sid → per-session key）', () => {
  it('与 Node HKDF 向量逐字节一致：ikm=exportKey, salt="walnut:session:<sid>", info=info, 32B', () => {
    const expected = nodeHkdf(EXPORT_KEY_BYTES, `walnut:session:${SID}`, SESSION_DATA_KEY_INFO)
    const derived = deriveOpaqueExportSessionDataKey(EXPORT_KEY, SID)

    expect(derived).toBe(expected.toString('base64url'))
    expect(derived).toHaveLength(43)
    expect(isSessionDataKey(derived)).toBe(true)
  })

  it('同一 exportKey：同 sid 稳定；换 sid（新登录）得到不同 key → 每 session 专属', () => {
    const first = deriveOpaqueExportSessionDataKey(EXPORT_KEY, SID)
    const same = deriveOpaqueExportSessionDataKey(EXPORT_KEY, SID)
    const nextLogin = deriveOpaqueExportSessionDataKey(EXPORT_KEY, `${SID}-next`)
    expect(same).toBe(first)
    expect(nextLogin).not.toBe(first)
  })

  it('换 exportKey（改密/重注册）即换 key；与 OPAQUE sessionKey 不相等', () => {
    const otherExportKey = Buffer.from(new Uint8Array(64).fill(9)).toString('base64url')
    const base = deriveOpaqueExportSessionDataKey(EXPORT_KEY, SID)
    expect(deriveOpaqueExportSessionDataKey(otherExportKey, SID)).not.toBe(base)

    // exportKey 是 64B；OPAQUE sessionKey 也是 64B base64url，但两者必须用途分离
    const opaqueSessionKey = Buffer.from(new Uint8Array(64).fill(4)).toString('base64url')
    expect(base).not.toBe(opaqueSessionKey)
  })

  it('参数防线：空 sid / 空 exportKey / 过短 root 拒绝派生', () => {
    expect(() => deriveOpaqueExportSessionDataKey(EXPORT_KEY, '')).toThrow(RangeError)
    expect(() => deriveOpaqueExportSessionDataKey('', SID)).toThrow(RangeError)
    expect(() =>
      deriveOpaqueExportSessionDataKey(Buffer.from('short').toString('base64url'), SID),
    ).toThrow(RangeError)
  })
})

describe('deriveStorageKek（稳定根 + realm/userId/deviceId → 本地存储 KEK）', () => {
  const binding = { realm: 'app', userId: 'user-1', deviceId: 'device-1' }
  const expectedSalt = 'walnut:kek:app:user-1:device-1'

  it('与 Node HKDF 向量逐字节一致（建议以 OPAQUE exportKey 为稳定根）', () => {
    const expected = nodeHkdf(EXPORT_KEY_BYTES, expectedSalt, STORAGE_KEK_INFO)
    const kek = deriveStorageKek(EXPORT_KEY, binding)

    expect(kek).toBe(expected.toString('base64url'))
    expect(isSessionDataKey(kek)).toBe(true)
  })

  it('绑定因子变化 → KEK 不同（跨用户 / 设备 / realm 不能解旧 keyring）', () => {
    const base = deriveStorageKek(EXPORT_KEY, binding)
    expect(deriveStorageKek(EXPORT_KEY, { ...binding, userId: 'user-2' })).not.toBe(base)
    expect(deriveStorageKek(EXPORT_KEY, { ...binding, deviceId: 'device-2' })).not.toBe(base)
    expect(deriveStorageKek(EXPORT_KEY, { ...binding, realm: 'admin' })).not.toBe(base)
    expect(deriveStorageKek(EXPORT_KEY, { realm: 'app', userId: 'user-1' })).not.toBe(base)
    // 同绑定稳定
    expect(deriveStorageKek(EXPORT_KEY, binding)).toBe(base)
  })

  it('purpose 提供域分离（同根同绑定派生多把互不相关 KEK）', () => {
    const base = deriveStorageKek(EXPORT_KEY, binding)
    const purpose = deriveStorageKek(EXPORT_KEY, { ...binding, purpose: 'miniapp-vault' })
    expect(purpose).not.toBe(base)
    expect(purpose).toBe(
      nodeHkdf(EXPORT_KEY_BYTES, expectedSalt, `${STORAGE_KEK_INFO}:miniapp-vault`).toString(
        'base64url',
      ),
    )
  })

  it('参数防线：缺 userId 拒绝', () => {
    expect(() => deriveStorageKek(EXPORT_KEY, { ...binding, userId: '' })).toThrow(RangeError)
  })
})
