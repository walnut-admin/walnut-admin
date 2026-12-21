import { Buffer } from 'node:buffer'
import { isExportKey } from '@walnut/crypto-sdk'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { commitAdminLoginExportKey, resolveLoginExportKey } from '../login-export-key'

/**
 * admin 登录完成后的客户端加密根 `exportKey`（统一状态 `app-security.exportKey`；与签名 sessionKey 分离）：
 * - OPAQUE：复用 `finishOpaqueLogin().exportKey`（client-only，原样写入 store，不是空/不是 server key）；
 * - 其他登录方式：未传 → 本地 CSPRNG 生成 64B base64url（86 字符）写入同一状态；
 * - rotate（无新 sessionKey）：不重写 → 保留当前值；登出清空由 auth-client.clearSession 覆盖。
 */
const mocks = vi.hoisted(() => ({ state: { exportKey: '' } }))

vi.mock('@/store/modules/app/app-security', () => ({
  useAppStoreSecurity: () => ({
    get getExportKey() {
      return mocks.state.exportKey
    },
    setExportKey: (value: string) => {
      mocks.state.exportKey = value
    },
  }),
}))

const OPAQUE_EXPORT_KEY = Buffer.from(
  Uint8Array.from({ length: 64 }, (_, index) => (index * 11 + 7) & 0xff),
).toString('base64url')

beforeEach(() => {
  mocks.state.exportKey = ''
})

describe('resolveLoginExportKey（admin 登录 exportKey 来源）', () => {
  it('opaque：原样复用 finishOpaqueLogin().exportKey（64B base64url；不被替换/清空）', () => {
    expect(OPAQUE_EXPORT_KEY).toHaveLength(86)
    expect(isExportKey(OPAQUE_EXPORT_KEY)).toBe(true)
    expect(resolveLoginExportKey(OPAQUE_EXPORT_KEY)).toBe(OPAQUE_EXPORT_KEY)
  })

  it('其他登录方式（未传）：本地生成 64B 随机 exportKey，两次不同', () => {
    const first = resolveLoginExportKey()
    const second = resolveLoginExportKey()

    expect(isExportKey(first)).toBe(true)
    expect(isExportKey(second)).toBe(true)
    expect(first).toHaveLength(86)
    expect(second).not.toBe(first)
  })

  it('空串按未传处理（生成本地随机根，不写入空值）', () => {
    const generated = resolveLoginExportKey('')
    expect(isExportKey(generated)).toBe(true)
    expect(generated).not.toBe('')
  })
})

describe('commitAdminLoginExportKey（登录写入 app-security 内存态）', () => {
  it('opaque 登录：store 写入的是客户端 exportKey（不是空、不是 server key、不是本地随机）', () => {
    commitAdminLoginExportKey(true, OPAQUE_EXPORT_KEY)
    expect(mocks.state.exportKey).toBe(OPAQUE_EXPORT_KEY)
    expect(mocks.state.exportKey).not.toBe('')
    expect(isExportKey(mocks.state.exportKey)).toBe(true)
  })

  it('其他登录方式（未传 exportKey）：store 写入本地 CSPRNG 生成的 86 字符根', () => {
    commitAdminLoginExportKey(true)
    expect(isExportKey(mocks.state.exportKey)).toBe(true)
    expect(mocks.state.exportKey).toHaveLength(86)
    expect(mocks.state.exportKey).not.toBe(OPAQUE_EXPORT_KEY)
  })

  it('rotate（无新 sessionKey）：不重写 store → 保留当前 exportKey', () => {
    commitAdminLoginExportKey(true, OPAQUE_EXPORT_KEY)
    commitAdminLoginExportKey(false)
    commitAdminLoginExportKey(false, 'ignored-on-rotate')
    expect(mocks.state.exportKey).toBe(OPAQUE_EXPORT_KEY)
  })
})
