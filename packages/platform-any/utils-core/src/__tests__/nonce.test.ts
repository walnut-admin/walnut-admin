import { afterEach, describe, expect, it, vi } from 'vitest'

import { generateNonce } from '../nonce'

const HEX_32 = /^[0-9a-f]{32}$/

describe('generateNonce', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('返回 32 位小写十六进制（16 字节）', () => {
    expect(generateNonce()).toMatch(HEX_32)
  })

  it('每次调用都取新的随机数', () => {
    expect(generateNonce()).not.toBe(generateNonce())
  })

  it('按字节补零成两位十六进制', () => {
    const bytes = Uint8Array.from([
      0x00, 0x01, 0x0a, 0x0f, 0x10, 0x7f, 0x80, 0xab, 0xcd, 0xef, 0xff, 0x12, 0x34, 0x56, 0x78,
      0x9a,
    ])
    vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(((array: Uint8Array) => {
      array.set(bytes)
      return array
    }) as typeof globalThis.crypto.getRandomValues)

    expect(generateNonce()).toBe('00010a0f107f80abcdefff123456789a')
  })
})
