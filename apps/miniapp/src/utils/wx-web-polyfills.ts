import { utf8Bytes } from '@walnut/crypto-sdk'

/**
 * 小程序 AppService 缺失 Web 文本 API 时的最小 polyfill（只在缺失时安装）。
 *
 * OPAQUE patched glue 在模块求值期创建 `TextDecoder` 并在协议调用里使用
 * `TextEncoder`；`@wevu/web-apis` 的 webRuntime 在正常构建里已注入，但 Node 单测 /
 * 低版本运行时 / 直接加载 glue 的路径仍需兜底。`atob` 一并补齐给旧读取方。
 * 不覆盖宿主已有实现（Node / 新版基础库 / DevTools 原生的不会被动到）。
 */

interface WxTextEncoderLike {
  encode: (input?: string) => Uint8Array
  encodeInto?: (input: string, destination: Uint8Array) => { read: number; written: number }
}

interface WxTextDecoderLike {
  decode: (input?: Uint8Array | ArrayBuffer) => string
}

const UTF8_REPLACEMENT = '\uFFFD'

function decodeUtf8(bytes: Uint8Array, ignoreBOM: boolean): string {
  let start = 0
  if (
    !ignoreBOM &&
    bytes.length >= 3 &&
    bytes[0] === 0xef &&
    bytes[1] === 0xbb &&
    bytes[2] === 0xbf
  ) {
    start = 3
  }

  let result = ''
  let index = start

  while (index < bytes.length) {
    const first = bytes[index++] ?? 0

    if (first < 0x80) {
      result += String.fromCharCode(first)
      continue
    }

    if (first >= 0xc2 && first <= 0xdf) {
      const second = bytes[index]
      if (second === undefined || (second & 0xc0) !== 0x80) {
        result += UTF8_REPLACEMENT
        continue
      }
      index += 1
      result += String.fromCharCode(((first & 0x1f) << 6) | (second & 0x3f))
      continue
    }

    if (first >= 0xe0 && first <= 0xef) {
      const second = bytes[index]
      const third = bytes[index + 1]
      if (
        second === undefined ||
        third === undefined ||
        (second & 0xc0) !== 0x80 ||
        (third & 0xc0) !== 0x80
      ) {
        result += UTF8_REPLACEMENT
        continue
      }
      index += 2
      const codePoint = ((first & 0x0f) << 12) | ((second & 0x3f) << 6) | (third & 0x3f)
      if (codePoint >= 0xd800 && codePoint <= 0xdfff) {
        result += UTF8_REPLACEMENT
      } else {
        result += String.fromCharCode(codePoint)
      }
      continue
    }

    if (first >= 0xf0 && first <= 0xf4) {
      const second = bytes[index]
      const third = bytes[index + 1]
      const fourth = bytes[index + 2]
      if (
        second === undefined ||
        third === undefined ||
        fourth === undefined ||
        (second & 0xc0) !== 0x80 ||
        (third & 0xc0) !== 0x80 ||
        (fourth & 0xc0) !== 0x80
      ) {
        result += UTF8_REPLACEMENT
        continue
      }
      index += 3
      const codePoint =
        ((first & 0x07) << 18) | ((second & 0x3f) << 12) | ((third & 0x3f) << 6) | (fourth & 0x3f)
      if (codePoint > 0x10ffff) {
        result += UTF8_REPLACEMENT
      } else {
        result += String.fromCodePoint(codePoint)
      }
      continue
    }

    result += UTF8_REPLACEMENT
  }

  return result
}

function createTextEncoder(): WxTextEncoderLike {
  return {
    encode(input = '') {
      return utf8Bytes(input)
    },
    encodeInto(input: string, destination: Uint8Array) {
      const encoded = utf8Bytes(input)
      const written = Math.min(encoded.length, destination.length)
      destination.set(encoded.subarray(0, written))
      return { read: written === encoded.length ? input.length : written, written }
    },
  }
}

function createTextDecoder(options?: { ignoreBOM?: boolean }): WxTextDecoderLike {
  const ignoreBOM = options?.ignoreBOM === true
  return {
    decode(input?: Uint8Array | ArrayBuffer) {
      if (input === undefined) return ''
      const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
      return decodeUtf8(bytes, ignoreBOM)
    },
  }
}

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

function decodeBase64(input: string): string {
  const normalized = input.replace(/[\s=]+/g, '')
  let result = ''
  let buffer = 0
  let bits = 0

  for (const char of normalized) {
    const value = BASE64_ALPHABET.indexOf(char)
    if (value < 0) {
      throw new Error('Invalid base64 input')
    }
    buffer = (buffer << 6) | value
    bits += 6
    if (bits >= 8) {
      bits -= 8
      result += String.fromCharCode((buffer >> bits) & 0xff)
    }
  }

  return result
}

/**
 * 二进制字符串 → 标准 Base64（`btoa` 语义，输入每个 UTF-16 单元按低 8 位取值）。
 * `node-rsa` 的 browser 入口在**模块加载期**就会用 `atob`/`btoa` 解析 PEM，所以必须
 * 在 crypto-sdk 子路径求值之前安装（`device-rsa.ts` 第一条 import 即本模块）。
 */
function encodeBase64(input: string): string {
  let result = ''
  for (let index = 0; index < input.length; index += 3) {
    const b0 = input.charCodeAt(index) & 0xff
    const hasB1 = index + 1 < input.length
    const hasB2 = index + 2 < input.length
    const b1 = hasB1 ? input.charCodeAt(index + 1) & 0xff : 0
    const b2 = hasB2 ? input.charCodeAt(index + 2) & 0xff : 0
    result += BASE64_ALPHABET[b0 >>> 2] ?? ''
    result += BASE64_ALPHABET[((b0 & 0x03) << 4) | (b1 >>> 4)] ?? ''
    result += hasB1 ? (BASE64_ALPHABET[((b1 & 0x0f) << 2) | (b2 >>> 6)] ?? '') : '='
    result += hasB2 ? (BASE64_ALPHABET[b2 & 0x3f] ?? '') : '='
  }
  return result
}

let installed = false

/** 幂等安装缺失的 Web 文本 API；返回本次是否做了改动。 */
export function installWxWebPolyfills(): boolean {
  if (installed) return false
  installed = true

  const runtime = globalThis as unknown as {
    TextEncoder?: unknown
    TextDecoder?: unknown
    atob?: unknown
    btoa?: unknown
  }

  let changed = false
  if (typeof runtime.TextEncoder !== 'function') {
    runtime.TextEncoder = function WxTextEncoder() {
      return createTextEncoder()
    }
    changed = true
  }

  if (typeof runtime.TextDecoder !== 'function') {
    runtime.TextDecoder = function WxTextDecoder(options?: { ignoreBOM?: boolean }) {
      return createTextDecoder(options)
    }
    changed = true
  }

  if (typeof runtime.atob !== 'function') {
    runtime.atob = decodeBase64
    changed = true
  }

  // node-rsa@2.1.0 browser 入口加载期调用 btoa（PEM → DER）；微信 AppService 原生没有。
  if (typeof runtime.btoa !== 'function') {
    runtime.btoa = encodeBase64
    changed = true
  }

  return changed
}

installWxWebPolyfills()
