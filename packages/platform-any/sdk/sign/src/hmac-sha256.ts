/**
 * 纯 JS 的 SHA-256 / HMAC-SHA256 + WebCrypto 优先入口。
 *
 * 为什么自带纯 JS 实现：微信小程序 AppService 没有标准 `crypto.subtle`；Capacitor 的
 * live reload（http LAN）不是安全上下文，`crypto.subtle` 同样为 undefined。没有回退时，
 * 签名只在部分运行环境可用。此实现与 `apps/miniapp` / `apps/mobile-app` 既有实现同源
 * （RFC 4231 向量 + Node `createHmac` 交叉验证），现在收口为 SDK 的唯一一份。
 *
 * 只依赖 `Uint8Array` / `DataView`：不碰 DOM / Node `Buffer` / `process` / `TextEncoder`。
 */

/** SHA-256 轮常量（FIPS 180-4）。 */
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

const SHA256_INITIAL = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
])

const BLOCK_SIZE = 64

/** 显式携带 ArrayBuffer 的字节数组类型：WebCrypto 的 BufferSource 参数需要它（避免 ArrayBufferLike 歧义）。 */
type ByteArray = Uint8Array<ArrayBuffer>

/** 32 位循环右移。 */
function rotr(value: number, shift: number): number {
  return (value >>> shift) | (value << (32 - shift))
}

/**
 * UTF-8 编码（不依赖 TextEncoder）。非法代理项按 U+FFFD 处理，与 TextEncoder 同口径。
 */
export function utf8Bytes(input: string): ByteArray {
  const bytes: number[] = []

  for (let index = 0; index < input.length; index += 1) {
    const codePoint = input.charCodeAt(index)

    if (codePoint < 0x80) {
      bytes.push(codePoint)
      continue
    }

    if (codePoint < 0x800) {
      bytes.push(0xc0 | (codePoint >> 6), 0x80 | (codePoint & 0x3f))
      continue
    }

    if (codePoint >= 0xd800 && codePoint <= 0xdbff) {
      const next = input.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        const full = 0x10000 + ((codePoint - 0xd800) << 10) + (next - 0xdc00)
        bytes.push(
          0xf0 | (full >> 18),
          0x80 | ((full >> 12) & 0x3f),
          0x80 | ((full >> 6) & 0x3f),
          0x80 | (full & 0x3f),
        )
        index += 1
        continue
      }

      // 孤立的高代理项：TextEncoder 输出 U+FFFD。
      bytes.push(0xef, 0xbf, 0xbd)
      continue
    }

    if (codePoint >= 0xdc00 && codePoint <= 0xdfff) {
      // 孤立的低代理项：同上。
      bytes.push(0xef, 0xbf, 0xbd)
      continue
    }

    bytes.push(
      0xe0 | (codePoint >> 12),
      0x80 | ((codePoint >> 6) & 0x3f),
      0x80 | (codePoint & 0x3f),
    )
  }

  return Uint8Array.from(bytes)
}

/** SHA-256 原始字节摘要（32 字节）。 */
export function sha256Bytes(input: Uint8Array): ByteArray {
  const bitLength = input.length * 8
  const paddedLength = ((input.length + 9 + BLOCK_SIZE - 1) >> 6) << 6
  const message = new Uint8Array(paddedLength)
  message.set(input)
  message[input.length] = 0x80

  const view = new DataView(message.buffer)
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000))
  view.setUint32(paddedLength - 4, bitLength >>> 0)

  const state = new Uint32Array(SHA256_INITIAL)
  const schedule = new Uint32Array(64)

  for (let offset = 0; offset < paddedLength; offset += BLOCK_SIZE) {
    for (let index = 0; index < 16; index += 1) {
      schedule[index] = view.getUint32(offset + index * 4)
    }

    for (let index = 16; index < 64; index += 1) {
      const w15 = schedule[index - 15] ?? 0
      const w2 = schedule[index - 2] ?? 0
      const s0 = rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3)
      const s1 = rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10)
      schedule[index] = ((schedule[index - 16] ?? 0) + s0 + (schedule[index - 7] ?? 0) + s1) >>> 0
    }

    let a = state[0] ?? 0
    let b = state[1] ?? 0
    let c = state[2] ?? 0
    let d = state[3] ?? 0
    let e = state[4] ?? 0
    let f = state[5] ?? 0
    let g = state[6] ?? 0
    let h = state[7] ?? 0

    for (let index = 0; index < 64; index += 1) {
      const sigma1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const choose = (e & f) ^ (~e & g)
      const temp1 = (h + sigma1 + choose + (SHA256_K[index] ?? 0) + (schedule[index] ?? 0)) >>> 0
      const sigma0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const majority = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (sigma0 + majority) >>> 0

      h = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }

    state[0] = ((state[0] ?? 0) + a) >>> 0
    state[1] = ((state[1] ?? 0) + b) >>> 0
    state[2] = ((state[2] ?? 0) + c) >>> 0
    state[3] = ((state[3] ?? 0) + d) >>> 0
    state[4] = ((state[4] ?? 0) + e) >>> 0
    state[5] = ((state[5] ?? 0) + f) >>> 0
    state[6] = ((state[6] ?? 0) + g) >>> 0
    state[7] = ((state[7] ?? 0) + h) >>> 0
  }

  const digest = new Uint8Array(32)
  const digestView = new DataView(digest.buffer)
  for (let index = 0; index < 8; index += 1) {
    digestView.setUint32(index * 4, state[index] ?? 0)
  }

  return digest
}

function toBytes(value: string | Uint8Array): ByteArray {
  return typeof value === 'string' ? utf8Bytes(value) : (value as ByteArray)
}

function toHex(bytes: Uint8Array): string {
  let hex = ''
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, '0')
  }
  return hex
}

/**
 * HMAC-SHA256 原始字节（RFC 2104）。
 *
 * - `key` 超过 64 字节时先做一次 SHA-256；
 * - 入参接受 `Uint8Array` 是为了 HKDF / RFC 4231 向量做字节级交叉验证。
 */
export function hmacSha256Bytes(message: string | Uint8Array, key: string | Uint8Array): ByteArray {
  const messageBytes = toBytes(message)
  let keyBytes = toBytes(key)

  if (keyBytes.length > BLOCK_SIZE) {
    keyBytes = sha256Bytes(keyBytes)
  }

  const innerKey = new Uint8Array(BLOCK_SIZE)
  const outerKey = new Uint8Array(BLOCK_SIZE)
  for (let index = 0; index < BLOCK_SIZE; index += 1) {
    const byte = keyBytes[index] ?? 0
    innerKey[index] = byte ^ 0x36
    outerKey[index] = byte ^ 0x5c
  }

  const innerInput = new Uint8Array(BLOCK_SIZE + messageBytes.length)
  innerInput.set(innerKey)
  innerInput.set(messageBytes, BLOCK_SIZE)
  const innerHash = sha256Bytes(innerInput)

  const outerInput = new Uint8Array(BLOCK_SIZE + innerHash.length)
  outerInput.set(outerKey)
  outerInput.set(innerHash, BLOCK_SIZE)

  return sha256Bytes(outerInput)
}

/**
 * HMAC-SHA256，返回小写十六进制（与服务端 `X-Sign` 的 hex 口径一致）。
 * 纯 JS 同步实现：小程序等没有 `crypto.subtle` 的同步路径使用。
 */
export function hmacSha256Hex(message: string | Uint8Array, key: string | Uint8Array): string {
  return toHex(hmacSha256Bytes(message, key))
}

/**
 * WebCrypto 优先的 HMAC-SHA256 hex；`crypto.subtle` 不可用（非安全上下文 / 小程序）或调用
 * 抛错时回落到纯 JS 实现。两条路径结果逐字节一致。
 */
export async function signHmacSha256Hex(
  message: string | Uint8Array,
  key: string | Uint8Array,
): Promise<string> {
  const subtle = globalThis.crypto?.subtle

  if (subtle !== undefined) {
    try {
      const keyBytes = toBytes(key)
      const messageBytes = toBytes(message)
      const cryptoKey = await subtle.importKey(
        'raw',
        keyBytes,
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign'],
      )
      const signature = await subtle.sign('HMAC', cryptoKey, messageBytes)
      return toHex(new Uint8Array(signature))
    } catch {
      // 非安全上下文 / 老 WebView：走纯 JS 兜底。
    }
  }

  return hmacSha256Hex(message, key)
}
