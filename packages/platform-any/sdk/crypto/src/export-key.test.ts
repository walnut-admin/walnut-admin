import { Buffer } from 'node:buffer'
import { hkdfSync } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bytesToBase64Url } from './encoding'
import {
  deriveExportKeySubkey,
  EXPORT_KEY_BYTES,
  EXPORT_KEY_LENGTH,
  EXPORT_KEY_SUBKEY_LENGTH,
  generateExportKey,
  isExportKey,
} from './export-key'

/**
 * `exportKey` wire 格式（64B / 86 字符）+ 通用子密钥派生向量。
 *
 * 期望值用 Node `crypto.hkdfSync` 独立对拍；同一 helper 同时验证「OPAQUE 客户端 exportKey」与
 * 「非 OPAQUE 服务端随机 64B 根」两种来源，结果规则完全一致（无 OPAQUE 特判）。
 */
const OPAQUE_EXPORT_KEY_BYTES = Uint8Array.from(
  { length: 64 },
  (_, index) => (index * 7 + 3) & 0xff,
)
const SERVER_EXPORT_KEY_BYTES = Uint8Array.from(
  { length: 64 },
  (_, index) => (index * 13 + 9) & 0xff,
)
const OPAQUE_EXPORT_KEY = Buffer.from(OPAQUE_EXPORT_KEY_BYTES).toString('base64url')
const SERVER_EXPORT_KEY = Buffer.from(SERVER_EXPORT_KEY_BYTES).toString('base64url')

const CONTEXT = {
  purpose: 'session-payload',
  sessionId: 'sid-9f2c1a7e-4b3d-4c8e-9a10-2f6d8b1c5e77',
  realm: 'app',
  userId: 'user-1',
  deviceId: 'd1_device',
}
const EXPECTED_SALT = 'walnut:export-key:app:user-1:d1_device'
const EXPECTED_INFO = `walnut:export-key-subkey:v1:${CONTEXT.purpose}:${CONTEXT.sessionId}`

function nodeSubkey(ikm: Uint8Array, salt = EXPECTED_SALT, info = EXPECTED_INFO): string {
  return Buffer.from(
    hkdfSync('sha256', Buffer.from(ikm), Buffer.from(salt, 'utf8'), Buffer.from(info, 'utf8'), 32),
  ).toString('base64url')
}

describe('bytesToBase64Url / isExportKey（64B · 86 字符）', () => {
  it('常量：64B / 86 字符；编码与 Node base64url 一致', () => {
    expect(EXPORT_KEY_BYTES).toBe(64)
    expect(EXPORT_KEY_LENGTH).toBe(86)
    expect(EXPORT_KEY_SUBKEY_LENGTH).toBe(43)
    for (const length of [0, 1, 2, 3, 4, 16, 32, 64]) {
      const bytes = Uint8Array.from({ length }, (_, index) => (index * 31 + 5) & 0xff)
      expect(bytesToBase64Url(bytes)).toBe(Buffer.from(bytes).toString('base64url'))
    }
    expect(OPAQUE_EXPORT_KEY).toHaveLength(86)
    expect(SERVER_EXPORT_KEY).toHaveLength(86)
  })

  it('只接受 64B / 86 字符无 padding base64url；拒绝 32B 旧 key 与畸形值', () => {
    expect(isExportKey(OPAQUE_EXPORT_KEY)).toBe(true)
    expect(isExportKey(SERVER_EXPORT_KEY)).toBe(true)
    // 旧 sessionDataKey / sessionExportKey：32B → 43 字符，必须被拒
    expect(isExportKey(Buffer.from(new Uint8Array(32).fill(1)).toString('base64url'))).toBe(false)
    expect(isExportKey(`${OPAQUE_EXPORT_KEY}=`)).toBe(false)
    expect(isExportKey(OPAQUE_EXPORT_KEY.slice(0, 85))).toBe(false)
    expect(isExportKey(`${OPAQUE_EXPORT_KEY}a`)).toBe(false)
    expect(isExportKey('not a key')).toBe(false)
    expect(isExportKey(undefined)).toBe(false)
    expect(isExportKey(null)).toBe(false)
  })
})

describe('generateExportKey（客户端本地 CSPRNG 生成 64B base64url）', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('缺省使用 CSPRNG：64B / 86 字符、isExportKey 通过、两次不同', () => {
    const first = generateExportKey()
    const second = generateExportKey()

    expect(first).toHaveLength(EXPORT_KEY_LENGTH)
    expect(Buffer.from(first, 'base64url')).toHaveLength(EXPORT_KEY_BYTES)
    expect(isExportKey(first)).toBe(true)
    expect(second).not.toBe(first)
  })

  it('可注入随机源（miniapp wx.getRandomValues 池）：确定性且校验长度', () => {
    const fixed = generateExportKey(() => new Uint8Array(64).fill(7))
    expect(fixed).toBe(bytesToBase64Url(new Uint8Array(64).fill(7)))
    expect(isExportKey(fixed)).toBe(true)
    expect(() => generateExportKey(() => new Uint8Array(32))).toThrow(RangeError)
    expect(() => generateExportKey(() => new Uint8Array(65))).toThrow(RangeError)
  })

  it('随机源不可用（CSPRNG）→ fail-closed 抛错，绝不回落 Math.random', () => {
    vi.stubGlobal('crypto', {})
    expect(() => generateExportKey()).toThrow(/CSPRNG/)
  })
})

describe('deriveExportKeySubkey（通用 HKDF-SHA256；OPAQUE 与服务器随机根走同一规则）', () => {
  it('与 Node HKDF 向量逐字节一致：OPAQUE exportKey 与服务器随机 64B 根都适用', () => {
    const opaqueDerived = deriveExportKeySubkey(OPAQUE_EXPORT_KEY, CONTEXT)
    const serverDerived = deriveExportKeySubkey(SERVER_EXPORT_KEY, CONTEXT)

    expect(opaqueDerived).toBe(nodeSubkey(OPAQUE_EXPORT_KEY_BYTES))
    expect(serverDerived).toBe(nodeSubkey(SERVER_EXPORT_KEY_BYTES))
    // 同一 helper、同一上下文规则，不存在 OPAQUE 专用分支 / 特判
    expect(opaqueDerived).toHaveLength(43)
    expect(serverDerived).toHaveLength(43)
    expect(opaqueDerived).not.toBe(serverDerived)
  })

  it('同输入稳定；purpose / sessionId / realm / userId / deviceId 变化 → 结果变化（域分离）', () => {
    const base = deriveExportKeySubkey(OPAQUE_EXPORT_KEY, CONTEXT)
    expect(deriveExportKeySubkey(OPAQUE_EXPORT_KEY, CONTEXT)).toBe(base)

    expect(
      deriveExportKeySubkey(OPAQUE_EXPORT_KEY, { ...CONTEXT, purpose: 'local-vault' }),
    ).not.toBe(base)
    expect(
      deriveExportKeySubkey(OPAQUE_EXPORT_KEY, { ...CONTEXT, sessionId: 'sid-next-login' }),
    ).not.toBe(base)
    expect(deriveExportKeySubkey(OPAQUE_EXPORT_KEY, { ...CONTEXT, realm: 'admin' })).not.toBe(base)
    expect(deriveExportKeySubkey(OPAQUE_EXPORT_KEY, { ...CONTEXT, userId: 'user-2' })).not.toBe(
      base,
    )
    expect(deriveExportKeySubkey(OPAQUE_EXPORT_KEY, { ...CONTEXT, deviceId: 'd1_other' })).not.toBe(
      base,
    )

    // 仅传 purpose（无 sessionId / 绑定）：仍是合法通用调用（如纯域分离）
    expect(deriveExportKeySubkey(OPAQUE_EXPORT_KEY, { purpose: 'only-purpose' })).toBe(
      nodeSubkey(
        OPAQUE_EXPORT_KEY_BYTES,
        'walnut:export-key:::',
        'walnut:export-key-subkey:v1:only-purpose:',
      ),
    )
  })

  it('未来本地 KEK 用法：purpose + realm/userId/deviceId 绑定；换绑定不能解旧 KEK', () => {
    const kekContext = {
      purpose: 'local-vault',
      realm: 'app',
      userId: 'user-1',
      deviceId: 'd1_device',
    }
    const kek = deriveExportKeySubkey(OPAQUE_EXPORT_KEY, kekContext)
    expect(kek).toBe(
      nodeSubkey(
        OPAQUE_EXPORT_KEY_BYTES,
        'walnut:export-key:app:user-1:d1_device',
        'walnut:export-key-subkey:v1:local-vault:',
      ),
    )
    expect(
      deriveExportKeySubkey(OPAQUE_EXPORT_KEY, { ...kekContext, deviceId: 'd1_other' }),
    ).not.toBe(kek)
    // 会话内子密钥（带 sessionId）与本地 KEK（无 sessionId）即便同 exportKey 也不同
    expect(kek).not.toBe(
      deriveExportKeySubkey(OPAQUE_EXPORT_KEY, { ...CONTEXT, purpose: 'local-vault' }),
    )
  })

  it('参数防线：非 86 字符 exportKey / 空或含冒号 purpose / 含冒号绑定因子拒绝', () => {
    expect(() =>
      deriveExportKeySubkey(Buffer.from(new Uint8Array(32).fill(1)).toString('base64url'), CONTEXT),
    ).toThrow(RangeError)
    expect(() => deriveExportKeySubkey('', CONTEXT)).toThrow(RangeError)
    expect(() => deriveExportKeySubkey(OPAQUE_EXPORT_KEY, { ...CONTEXT, purpose: '' })).toThrow(
      RangeError,
    )
    expect(() =>
      deriveExportKeySubkey(OPAQUE_EXPORT_KEY, { ...CONTEXT, purpose: 'bad:purpose' }),
    ).toThrow(RangeError)
    expect(() => deriveExportKeySubkey(OPAQUE_EXPORT_KEY, { ...CONTEXT, userId: 'a:b' })).toThrow(
      RangeError,
    )
  })
})
