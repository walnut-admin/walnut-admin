import { describe, expect, it } from 'vitest'

import { watob, wbtoa } from './base64'

describe('wbtoa / watob（UTF-8 安全的 base64 往返）', () => {
  it('aSCII 往返', () => {
    const encoded = wbtoa('plain-text-123')
    expect(encoded).toBe(window.btoa('plain-text-123'))
    expect(watob(encoded)).toBe('plain-text-123')
  })

  it('非 ASCII（中文 / emoji / 组合字符）往返', () => {
    for (const text of ['中文内容', 'ok🎉混排', 'café\u0301']) {
      expect(watob(wbtoa(text))).toBe(text)
    }
  })

  it('与 TextEncoder 的 UTF-8 字节逐位一致（等价于旧 escape 技巧）', () => {
    const text = '中文 abc 🎉'
    const bytes = new TextEncoder().encode(text)
    let binary = ''
    for (const byte of bytes) binary += String.fromCharCode(byte)
    expect(wbtoa(text)).toBe(window.btoa(binary))
  })

  it('非法 base64 输入按契约原样返回', () => {
    expect(watob('!!!!not-base64')).toBe('!!!!not-base64')
  })
})
