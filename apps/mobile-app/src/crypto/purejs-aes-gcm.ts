import { AES_GCM_WIRE } from '@walnut/contract/crypto-wire'
import { utf8Bytes } from '@walnut/sign-sdk/hmac'

/**
 * 纯 JS 的 AES-256-GCM（mobile WebCrypto 探测失败时的 fallback；从
 * `apps/miniapp/src/utils/aes-gcm.ts` 复制，MIT 本仓代码，算法逐字节相同）。
 * 线格式与前端 WebCrypto 侧一致：
 * `base64(iv(12) || ciphertext || tag(16))`，常量来自 contract 的 AES_GCM_WIRE。
 * 默认无 AAD（v1 兼容）；`aesGcmSealParts` / `aesGcmOpenParts` 支持 AAD（storage v2）。
 * 解密先做常量时间 tag 校验，任何失败返回 null（fail-closed）。
 * 交叉验证见 aes-gcm.test.ts 的 Node crypto 固定向量 + NIST 零 key/iv 向量。
 */

const SBOX = createSbox()
const KEY_LENGTH = AES_GCM_WIRE.KEY_LENGTH
const IV_LENGTH = AES_GCM_WIRE.IV_LENGTH
const TAG_LENGTH = AES_GCM_WIRE.TAG_LENGTH
const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const B64_LOOKUP = createBase64Lookup()

function gfMul8(a: number, b: number): number {
  let result = 0
  let x = a
  let y = b
  for (let index = 0; index < 8; index += 1) {
    if (y & 1) result ^= x
    const high = x & 0x80
    x = (x << 1) & 0xff
    if (high) x ^= 0x1b
    y >>= 1
  }
  return result
}

function rotateByte(value: number, shift: number): number {
  return ((value << shift) | (value >> (8 - shift))) & 0xff
}

function createSbox(): Uint8Array {
  const box = new Uint8Array(256)
  for (let value = 0; value < 256; value += 1) {
    let inverse = 0
    if (value !== 0) {
      let result = 1
      let base = value
      let exponent = 254
      while (exponent > 0) {
        if (exponent & 1) result = gfMul8(result, base)
        base = gfMul8(base, base)
        exponent >>= 1
      }
      inverse = result
    }
    box[value] =
      inverse ^
      rotateByte(inverse, 1) ^
      rotateByte(inverse, 2) ^
      rotateByte(inverse, 3) ^
      rotateByte(inverse, 4) ^
      0x63
  }
  return box
}

function subWord(word: number): number {
  return (
    ((SBOX[(word >>> 24) & 0xff] ?? 0) << 24) |
    ((SBOX[(word >>> 16) & 0xff] ?? 0) << 16) |
    ((SBOX[(word >>> 8) & 0xff] ?? 0) << 8) |
    (SBOX[word & 0xff] ?? 0)
  )
}

function expandKey(key: Uint8Array): Uint32Array {
  const words = new Uint32Array(60)
  for (let index = 0; index < 8; index += 1) {
    words[index] =
      (((key[index * 4] ?? 0) << 24) |
        ((key[index * 4 + 1] ?? 0) << 16) |
        ((key[index * 4 + 2] ?? 0) << 8) |
        (key[index * 4 + 3] ?? 0)) >>>
      0
  }

  let rcon = 1
  for (let index = 8; index < 60; index += 1) {
    let temp = words[index - 1] ?? 0
    if (index % 8 === 0) {
      temp = ((temp << 8) | (temp >>> 24)) >>> 0
      temp = (subWord(temp) ^ (rcon << 24)) >>> 0
      rcon = gfMul8(rcon, 2)
    } else if (index % 8 === 4) {
      temp = subWord(temp)
    }
    words[index] = ((words[index - 8] ?? 0) ^ temp) >>> 0
  }

  return words
}

function addRoundKey(state: Uint8Array, roundKeys: Uint32Array, round: number): void {
  const base = round * 4
  for (let column = 0; column < 4; column += 1) {
    const word = roundKeys[base + column] ?? 0
    const offset = column * 4
    state[offset] = (state[offset] ?? 0) ^ ((word >>> 24) & 0xff)
    state[offset + 1] = (state[offset + 1] ?? 0) ^ ((word >>> 16) & 0xff)
    state[offset + 2] = (state[offset + 2] ?? 0) ^ ((word >>> 8) & 0xff)
    state[offset + 3] = (state[offset + 3] ?? 0) ^ (word & 0xff)
  }
}

function shiftRows(state: Uint8Array): void {
  const copy = new Uint8Array(state)
  for (let row = 1; row < 4; row += 1) {
    for (let column = 0; column < 4; column += 1) {
      state[row + column * 4] = copy[row + ((column + row) % 4) * 4] ?? 0
    }
  }
}

function xtime(value: number): number {
  return ((value << 1) ^ ((value & 0x80) !== 0 ? 0x1b : 0)) & 0xff
}

function mixColumns(state: Uint8Array): void {
  for (let column = 0; column < 4; column += 1) {
    const offset = column * 4
    const a0 = state[offset] ?? 0
    const a1 = state[offset + 1] ?? 0
    const a2 = state[offset + 2] ?? 0
    const a3 = state[offset + 3] ?? 0
    const total = a0 ^ a1 ^ a2 ^ a3
    state[offset] = a0 ^ total ^ xtime(a0 ^ a1)
    state[offset + 1] = a1 ^ total ^ xtime(a1 ^ a2)
    state[offset + 2] = a2 ^ total ^ xtime(a2 ^ a3)
    state[offset + 3] = a3 ^ total ^ xtime(a3 ^ a0)
  }
}

function encryptBlock(roundKeys: Uint32Array, input: Uint8Array): Uint8Array {
  const state = new Uint8Array(16)
  state.set(input.subarray(0, 16))
  addRoundKey(state, roundKeys, 0)

  for (let round = 1; round < 14; round += 1) {
    for (let index = 0; index < 16; index += 1) {
      state[index] = SBOX[state[index] ?? 0] ?? 0
    }
    shiftRows(state)
    mixColumns(state)
    addRoundKey(state, roundKeys, round)
  }

  for (let index = 0; index < 16; index += 1) {
    state[index] = SBOX[state[index] ?? 0] ?? 0
  }
  shiftRows(state)
  addRoundKey(state, roundKeys, 14)
  return state
}

function xorInto(target: Uint8Array, source: Uint8Array): void {
  for (let index = 0; index < 16; index += 1) {
    target[index] = (target[index] ?? 0) ^ (source[index] ?? 0)
  }
}

/** GF(2^128) 乘法（MSB-first，GCM 约定；按位实现，凭据载荷很小够用）。 */
function gfMul128(x: Uint8Array, y: Uint8Array): Uint8Array {
  const result = new Uint8Array(16)
  const value = new Uint8Array(y)

  for (let byteIndex = 0; byteIndex < 16; byteIndex += 1) {
    const byte = x[byteIndex] ?? 0
    for (let bit = 7; bit >= 0; bit -= 1) {
      if ((byte >>> bit) & 1) xorInto(result, value)
      const lsb = (value[15] ?? 0) & 1
      for (let index = 15; index > 0; index -= 1) {
        value[index] = (((value[index] ?? 0) >>> 1) | (((value[index - 1] ?? 0) & 1) << 7)) & 0xff
      }
      value[0] = (value[0] ?? 0) >>> 1
      if (lsb) value[0] = (value[0] ?? 0) ^ 0xe1
    }
  }

  return result
}

function writeUint32BE(target: Uint8Array, offset: number, value: number): void {
  target[offset] = (value >>> 24) & 0xff
  target[offset + 1] = (value >>> 16) & 0xff
  target[offset + 2] = (value >>> 8) & 0xff
  target[offset + 3] = value & 0xff
}

function ghash(hashSubkey: Uint8Array, ciphertext: Uint8Array, aad: Uint8Array): Uint8Array {
  const y = new Uint8Array(16)
  for (let offset = 0; offset < aad.length; offset += 16) {
    const block = new Uint8Array(16)
    block.set(aad.subarray(offset, offset + 16))
    xorInto(y, block)
    y.set(gfMul128(y, hashSubkey))
  }
  for (let offset = 0; offset < ciphertext.length; offset += 16) {
    const block = new Uint8Array(16)
    block.set(ciphertext.subarray(offset, offset + 16))
    xorInto(y, block)
    y.set(gfMul128(y, hashSubkey))
  }

  const lengths = new Uint8Array(16)
  const aadBits = aad.length * 8
  writeUint32BE(lengths, 0, Math.floor(aadBits / 0x100000000))
  writeUint32BE(lengths, 4, aadBits % 0x100000000)
  const bits = ciphertext.length * 8
  const high = Math.floor(bits / 0x100000000)
  const low = bits % 0x100000000
  writeUint32BE(lengths, 8, high)
  writeUint32BE(lengths, 12, low)
  xorInto(y, lengths)
  return gfMul128(y, hashSubkey)
}

function computeTag(
  roundKeys: Uint32Array,
  hashSubkey: Uint8Array,
  j0: Uint8Array,
  ciphertext: Uint8Array,
  aad: Uint8Array,
): Uint8Array {
  const tagMask = encryptBlock(roundKeys, j0)
  const auth = ghash(hashSubkey, ciphertext, aad)
  const tag = new Uint8Array(TAG_LENGTH)
  for (let index = 0; index < TAG_LENGTH; index += 1) {
    tag[index] = (tagMask[index] ?? 0) ^ (auth[index] ?? 0)
  }
  return tag
}

function incrementCounter(counter: Uint8Array): void {
  for (let index = 15; index >= 12; index -= 1) {
    counter[index] = ((counter[index] ?? 0) + 1) & 0xff
    if (counter[index] !== 0) break
  }
}

function cryptCtr(roundKeys: Uint32Array, j0: Uint8Array, input: Uint8Array): Uint8Array {
  const counter = new Uint8Array(j0)
  const output = new Uint8Array(input.length)

  for (let offset = 0; offset < input.length; offset += 16) {
    incrementCounter(counter)
    const stream = encryptBlock(roundKeys, counter)
    const limit = Math.min(16, input.length - offset)
    for (let index = 0; index < limit; index += 1) {
      output[offset + index] = (input[offset + index] ?? 0) ^ (stream[index] ?? 0)
    }
  }

  return output
}

function buildJ0(iv: Uint8Array): Uint8Array {
  const j0 = new Uint8Array(16)
  j0.set(iv)
  j0[15] = 1
  return j0
}

function utf8Decode(bytes: Uint8Array): string {
  let result = ''
  let index = 0
  while (index < bytes.length) {
    const first = bytes[index] ?? 0
    index += 1
    if (first < 0x80) {
      result += String.fromCharCode(first)
      continue
    }

    let extra = 0
    let codePoint = 0
    if ((first & 0xe0) === 0xc0) {
      extra = 1
      codePoint = first & 0x1f
    } else if ((first & 0xf0) === 0xe0) {
      extra = 2
      codePoint = first & 0x0f
    } else if ((first & 0xf8) === 0xf0) {
      extra = 3
      codePoint = first & 0x07
    } else {
      throw new Error('invalid utf-8')
    }

    if (index + extra > bytes.length) throw new Error('truncated utf-8')
    for (let offset = 0; offset < extra; offset += 1) {
      const next = bytes[index + offset] ?? 0
      if ((next & 0xc0) !== 0x80) throw new Error('invalid utf-8 continuation')
      codePoint = (codePoint << 6) | (next & 0x3f)
    }
    index += extra
    if (codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) {
      throw new Error('invalid code point')
    }

    if (codePoint <= 0xffff) {
      result += String.fromCharCode(codePoint)
    } else {
      const offset = codePoint - 0x10000
      result += String.fromCharCode(0xd800 + (offset >> 10), 0xdc00 + (offset & 0x3ff))
    }
  }
  return result
}

function createBase64Lookup(): Int8Array {
  const lookup = new Int8Array(128).fill(-1)
  for (let index = 0; index < B64_CHARS.length; index += 1) {
    lookup[B64_CHARS.charCodeAt(index)] = index
  }
  return lookup
}

export function bytesToBase64(bytes: Uint8Array): string {
  let output = ''
  for (let index = 0; index < bytes.length; index += 3) {
    const b0 = bytes[index] ?? 0
    const b1 = bytes[index + 1]
    const b2 = bytes[index + 2]
    output += B64_CHARS[b0 >>> 2] ?? ''
    output += B64_CHARS[((b0 & 0x03) << 4) | ((b1 ?? 0) >>> 4)] ?? ''
    output += b1 === undefined ? '=' : (B64_CHARS[((b1 & 0x0f) << 2) | ((b2 ?? 0) >>> 6)] ?? '')
    output += b2 === undefined ? '=' : (B64_CHARS[b2 & 0x3f] ?? '')
  }
  return output
}

export function base64ToBytes(value: string): Uint8Array | null {
  if (value.length === 0) return new Uint8Array(0)
  if (
    value.length % 4 !== 0 ||
    !/^(?:[a-z0-9+/]{4})*(?:[a-z0-9+/]{2}==|[a-z0-9+/]{3}=)?$/i.test(value)
  ) {
    return null
  }

  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0
  const output = new Uint8Array((value.length / 4) * 3 - padding)
  let outputIndex = 0
  for (let index = 0; index < value.length; index += 4) {
    const c0 = B64_LOOKUP[value.charCodeAt(index)] ?? -1
    const c1 = B64_LOOKUP[value.charCodeAt(index + 1)] ?? -1
    const c2Char = value[index + 2]
    const c3Char = value[index + 3]
    const c2 = c2Char === '=' ? 0 : (B64_LOOKUP[value.charCodeAt(index + 2)] ?? -1)
    const c3 = c3Char === '=' ? 0 : (B64_LOOKUP[value.charCodeAt(index + 3)] ?? -1)
    if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) return null

    output[outputIndex] = (c0 << 2) | (c1 >>> 4)
    outputIndex += 1
    if (outputIndex < output.length) {
      output[outputIndex] = ((c1 & 0x0f) << 4) | (c2 >>> 2)
      outputIndex += 1
    }
    if (outputIndex < output.length) {
      output[outputIndex] = ((c2 & 0x03) << 6) | c3
      outputIndex += 1
    }
  }
  return output
}

function assertKeyAndIv(key: Uint8Array, iv: Uint8Array): void {
  if (key.length !== KEY_LENGTH) throw new TypeError('AES-256-GCM requires a 32-byte key')
  if (iv.length !== IV_LENGTH) throw new TypeError('AES-256-GCM requires a 12-byte IV')
}

export interface AesGcmParts {
  iv: Uint8Array
  ct: Uint8Array
  tag: Uint8Array
}

/** 加密并返回分段 `{ iv, ct, tag }`（v2 记录用）；`aad` 为空时等价于 v1。 */
export function aesGcmSealParts(
  key: Uint8Array,
  plaintext: string,
  iv: Uint8Array,
  aad: Uint8Array = new Uint8Array(0),
): AesGcmParts {
  assertKeyAndIv(key, iv)
  const roundKeys = expandKey(key)
  const hashSubkey = encryptBlock(roundKeys, new Uint8Array(16))
  const j0 = buildJ0(iv)
  const plaintextBytes = utf8Bytes(plaintext)
  const ciphertext = cryptCtr(roundKeys, j0, plaintextBytes)
  const tag = computeTag(roundKeys, hashSubkey, j0, ciphertext, aad)
  return { iv: new Uint8Array(iv), ct: ciphertext, tag }
}

/** 解密分段 `{ iv, ct, tag }`（可带 AAD）；认证失败 / 格式错误一律 null。 */
export function aesGcmOpenParts(
  key: Uint8Array,
  parts: AesGcmParts,
  aad: Uint8Array = new Uint8Array(0),
): string | null {
  if (key.length !== KEY_LENGTH) return null
  if (
    parts.iv.length !== IV_LENGTH ||
    parts.tag.length !== TAG_LENGTH ||
    parts.ct.length > 512 * 1024
  ) {
    return null
  }

  try {
    const roundKeys = expandKey(key)
    const hashSubkey = encryptBlock(roundKeys, new Uint8Array(16))
    const j0 = buildJ0(parts.iv)
    const expected = computeTag(roundKeys, hashSubkey, j0, parts.ct, aad)
    let diff = 0
    for (let index = 0; index < TAG_LENGTH; index += 1) {
      diff |= (expected[index] ?? 0) ^ (parts.tag[index] ?? 0)
    }
    if (diff !== 0) return null

    const plaintext = cryptCtr(roundKeys, j0, parts.ct)
    return utf8Decode(plaintext)
  } catch {
    return null
  }
}

/** 加密为 `base64(iv || ciphertext || tag)`；调用方提供 12 字节 IV；可选 AAD。 */
export function aesGcmEncrypt(
  key: Uint8Array,
  plaintext: string,
  iv: Uint8Array,
  aad: Uint8Array = new Uint8Array(0),
): string {
  const parts = aesGcmSealParts(key, plaintext, iv, aad)
  const payload = new Uint8Array(IV_LENGTH + parts.ct.length + TAG_LENGTH)
  payload.set(parts.iv)
  payload.set(parts.ct, IV_LENGTH)
  payload.set(parts.tag, IV_LENGTH + parts.ct.length)
  return bytesToBase64(payload)
}

/** 解密 `base64(iv || ciphertext || tag)`；认证失败 / 格式错误一律 null；可选 AAD。 */
export function aesGcmDecrypt(
  key: Uint8Array,
  encoded: string,
  aad: Uint8Array = new Uint8Array(0),
): string | null {
  if (key.length !== KEY_LENGTH) return null
  const payload = base64ToBytes(encoded)
  if (payload === null || payload.length < IV_LENGTH + TAG_LENGTH) return null

  const iv = payload.subarray(0, IV_LENGTH)
  const ciphertext = payload.subarray(IV_LENGTH, payload.length - TAG_LENGTH)
  const tag = payload.subarray(payload.length - TAG_LENGTH)
  return aesGcmOpenParts(key, { iv, ct: ciphertext, tag }, aad)
}
