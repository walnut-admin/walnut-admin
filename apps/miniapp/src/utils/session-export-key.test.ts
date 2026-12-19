import { Buffer } from 'node:buffer'
import { afterEach, describe, expect, it } from 'vitest'
import {
  clearSessionExportKey,
  getSessionExportKey,
  resetSessionExportKeyForTests,
  setSessionExportKey,
} from './session-export-key'

/**
 * 小程序会话加密 key 的内存态（所有登录方式统一的 server-issued `sessionExportKey`）：
 * 只读写内存、不落盘；会话边界清空；不承担持久存储 KEK（per-session key 每次登录变）。
 */
const SESSION_EXPORT_KEY = Buffer.from(new Uint8Array(32).fill(6)).toString('base64url')

afterEach(() => {
  resetSessionExportKeyForTests()
})

describe('sessionExportKey（per-session，只内存）', () => {
  it('设置 / 读取 / 清除；空串等价清除', () => {
    setSessionExportKey(SESSION_EXPORT_KEY)
    expect(getSessionExportKey()).toBe(SESSION_EXPORT_KEY)

    setSessionExportKey('')
    expect(getSessionExportKey()).toBe('')

    setSessionExportKey(SESSION_EXPORT_KEY)
    clearSessionExportKey()
    expect(getSessionExportKey()).toBe('')

    // 非字符串 / 未设置 → 空串（不抛）
    setSessionExportKey(undefined as unknown as string)
    expect(getSessionExportKey()).toBe('')
  })

  it('不写 wx storage / localStorage（只活在模块内存）', () => {
    const keysBefore = Object.keys(globalThis.localStorage ?? {})
    setSessionExportKey(SESSION_EXPORT_KEY)
    expect(getSessionExportKey()).toBe(SESSION_EXPORT_KEY)
    expect(Object.keys(globalThis.localStorage ?? {})).toEqual(keysBefore)
    expect(JSON.stringify(globalThis.localStorage ?? {})).not.toContain(SESSION_EXPORT_KEY)
  })
})
