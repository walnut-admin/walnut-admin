import { Buffer } from 'node:buffer'
import { isExportKey } from '@walnut/crypto-sdk'
import { afterEach, describe, expect, it } from 'vitest'
import {
  clearExportKey,
  createLocalExportKey,
  getExportKey,
  resetExportKeyForTests,
  setExportKey,
} from './export-key'

/**
 * 小程序客户端加密根 `exportKey` 的内存态（64B base64url / 86 字符）：
 * - OPAQUE 写入 `finishOpaqueLogin().exportKey`；其他登录方式本地 CSPRNG 生成（`createLocalExportKey`）；
 * - 只读写内存、不落盘；会话边界清空；refresh / MFA rotate 由调用方保留（不重写）。
 */
const EXPORT_KEY = Buffer.from(new Uint8Array(64).fill(6)).toString('base64url')

afterEach(() => {
  resetExportKeyForTests()
})

describe('exportKey（客户端加密根，只内存）', () => {
  it('设置 / 读取 / 清除；空串等价清除', () => {
    expect(EXPORT_KEY).toHaveLength(86)
    expect(isExportKey(EXPORT_KEY)).toBe(true)
    setExportKey(EXPORT_KEY)
    expect(getExportKey()).toBe(EXPORT_KEY)

    setExportKey('')
    expect(getExportKey()).toBe('')

    setExportKey(EXPORT_KEY)
    clearExportKey()
    expect(getExportKey()).toBe('')

    // 非字符串 / 未设置 → 空串（不抛）
    setExportKey(undefined as unknown as string)
    expect(getExportKey()).toBe('')
  })

  it('不写 wx storage / localStorage（只活在模块内存）', () => {
    const keysBefore = Object.keys(globalThis.localStorage ?? {})
    setExportKey(EXPORT_KEY)
    expect(getExportKey()).toBe(EXPORT_KEY)
    expect(Object.keys(globalThis.localStorage ?? {})).toEqual(keysBefore)
    expect(JSON.stringify(globalThis.localStorage ?? {})).not.toContain(EXPORT_KEY)
  })

  it('非 OPAQUE 本地生成：64B / 86 字符、isExportKey 通过、两次不同；不改服务端响应', async () => {
    const first = await createLocalExportKey()
    const second = await createLocalExportKey()

    expect(first).toHaveLength(86)
    expect(isExportKey(first)).toBe(true)
    expect(second).not.toBe(first)
  })
})
