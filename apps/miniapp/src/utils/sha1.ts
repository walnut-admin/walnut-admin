import { utf8Bytes } from '@walnut/crypto-sdk'

/**
 * 纯 JS SHA-1（返回大写 40 位十六进制），用于口令泄露检查的 k-anonymity 前缀。
 * 不依赖 WebCrypto / TextEncoder；与 Node `crypto.createHash('sha1')` 向量一致。
 */

const SHA1_K = new Uint32Array([0x5a827999, 0x6ed9eba1, 0x8f1bbcdc, 0xca62c1d6])

function rotateLeft(value: number, bits: number): number {
  return ((value << bits) | (value >>> (32 - bits))) >>> 0
}

export function sha1Hex(value: string): string {
  return sha1Bytes(utf8Bytes(value))
}

export function sha1Bytes(bytes: Uint8Array): string {
  const bitLength = bytes.length * 8
  const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64
  const padded = new Uint8Array(paddedLength)

  padded.set(bytes)
  padded[bytes.length] = 0x80

  const view = new DataView(padded.buffer)
  const highBits = Math.floor(bitLength / 0x100000000) >>> 0
  const lowBits = bitLength >>> 0
  view.setUint32(paddedLength - 8, highBits, false)
  view.setUint32(paddedLength - 4, lowBits, false)

  let h0 = 0x67452301
  let h1 = 0xefcdab89
  let h2 = 0x98badcfe
  let h3 = 0x10325476
  let h4 = 0xc3d2e1f0
  const words = new Uint32Array(80)

  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let index = 0; index < 16; index += 1) {
      words[index] = view.getUint32(offset + index * 4, false)
    }
    for (let index = 16; index < 80; index += 1) {
      words[index] = rotateLeft(
        (words[index - 3] ?? 0) ^
          (words[index - 8] ?? 0) ^
          (words[index - 14] ?? 0) ^
          (words[index - 16] ?? 0),
        1,
      )
    }

    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4

    for (let index = 0; index < 80; index += 1) {
      let f: number
      let k: number

      if (index < 20) {
        f = (b & c) | (~b & d)
        k = SHA1_K[0] ?? 0
      } else if (index < 40) {
        f = b ^ c ^ d
        k = SHA1_K[1] ?? 0
      } else if (index < 60) {
        f = (b & c) | (b & d) | (c & d)
        k = SHA1_K[2] ?? 0
      } else {
        f = b ^ c ^ d
        k = SHA1_K[3] ?? 0
      }

      const temp = (rotateLeft(a, 5) + (f >>> 0) + e + k + (words[index] ?? 0)) >>> 0
      e = d
      d = c
      c = rotateLeft(b, 30)
      b = a
      a = temp
    }

    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
  }

  return [h0, h1, h2, h3, h4]
    .map((word) => word.toString(16).padStart(8, '0'))
    .join('')
    .toUpperCase()
}
