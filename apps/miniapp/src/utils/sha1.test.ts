import { describe, expect, it } from 'vitest'
import { sha1Hex } from './sha1'

describe('sha1Hex（纯 JS SHA-1）', () => {
  it.each([
    ['', 'DA39A3EE5E6B4B0D3255BFEF95601890AFD80709'],
    ['abc', 'A9993E364706816ABA3E25717850C26C9CD0D89D'],
    ['The quick brown fox jumps over the lazy dog', '2FD4E1C67A2D28FCED849EE1BB76E7391B93EB12'],
    ['password123', 'CBFDAC6008F9CAB4083784CBD1874F76618D2A97'],
    ['中文口令', '7CE28DB6CC7ABC29C7E93D886C69F2B50E726B74'],
  ])('%s', (input, expected) => {
    const digest = sha1Hex(input)
    expect(digest).toHaveLength(40)
    expect(digest).toMatch(/^[0-9A-F]{40}$/)
    expect(digest).toBe(expected)
  })
})
