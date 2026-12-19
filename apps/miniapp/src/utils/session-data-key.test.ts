import { Buffer } from 'node:buffer'
import { afterEach, describe, expect, it } from 'vitest'
import {
  clearSessionDataKey,
  getSessionDataKey,
  resetSessionDataKeyForTests,
  setSessionDataKey,
} from './session-data-key'

/**
 * 小程序会话加密 key 的内存态（所有登录方式统一的 server-issued `sessionDataKey`）：
 * 只读写内存、不落盘；会话边界清空；不承担持久存储 KEK（per-session key 每次登录变）。
 */
const SESSION_DATA_KEY = Buffer.from(new Uint8Array(32).fill(6)).toString('base64url')

afterEach(() => {
  resetSessionDataKeyForTests()
})

describe('sessionDataKey（per-session，只内存）', () => {
  it('设置 / 读取 / 清除；空串等价清除', () => {
    setSessionDataKey(SESSION_DATA_KEY)
    expect(getSessionDataKey()).toBe(SESSION_DATA_KEY)

    setSessionDataKey('')
    expect(getSessionDataKey()).toBe('')

    setSessionDataKey(SESSION_DATA_KEY)
    clearSessionDataKey()
    expect(getSessionDataKey()).toBe('')

    // 非字符串 / 未设置 → 空串（不抛）
    setSessionDataKey(undefined as unknown as string)
    expect(getSessionDataKey()).toBe('')
  })

  it('不写 wx storage / localStorage（只活在模块内存）', () => {
    const keysBefore = Object.keys(globalThis.localStorage ?? {})
    setSessionDataKey(SESSION_DATA_KEY)
    expect(getSessionDataKey()).toBe(SESSION_DATA_KEY)
    expect(Object.keys(globalThis.localStorage ?? {})).toEqual(keysBefore)
    expect(JSON.stringify(globalThis.localStorage ?? {})).not.toContain(SESSION_DATA_KEY)
  })
})
