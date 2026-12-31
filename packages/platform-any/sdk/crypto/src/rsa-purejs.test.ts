import type {
  CryptoProviderInput,
  RsaOaepKeyPairPem,
  RsaPrivateKeyInput,
  RsaProvider,
} from './index'
import type { PureJsRsaRandomSource } from './rsa-purejs'
import { Buffer } from 'node:buffer'
import {
  constants,
  createHash,
  generateKeyPairSync,
  privateDecrypt,
  publicEncrypt,
  webcrypto,
} from 'node:crypto'
import NodeRSA from 'node-rsa'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  createRsaProvider,
  CryptoError,
  generateRsaOaepKeyPairPem,
  rsaOaepDecrypt,
  rsaOaepEncrypt,
} from './index'
import {
  createPureJsRsaProvider,
  PURE_JS_RSA_KEYGEN_RANDOM_BYTES,
  PURE_JS_RSA_PSS_SALT_LENGTH,
  PURE_JS_RSA_RECOMMENDED_RANDOM_POOL_BYTES,
} from './rsa-purejs'

async function captureError(promise: Promise<unknown>): Promise<CryptoError> {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason,
  )
  expect(error).toBeInstanceOf(CryptoError)
  return error as CryptoError
}

function pemToDer(pem: string): Uint8Array<ArrayBuffer> {
  const source = Buffer.from(pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''), 'base64')
  const der = new Uint8Array(source.byteLength)
  der.set(source)
  return der
}

function nodeRsaPem(
  type: 'public' | 'private',
  modulusLength = 2048,
  publicExponent = 65537,
): string {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength, publicExponent })
  return type === 'public'
    ? publicKey.export({ type: 'spki', format: 'pem' }).toString()
    : privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
}

async function hostPublicOaep(pem: string): Promise<CryptoKey> {
  return webcrypto.subtle.importKey(
    'spki',
    pemToDer(pem),
    { name: 'RSA-OAEP', hash: 'SHA-256' },
    false,
    ['encrypt'],
  )
}

async function hostPrivateOaep(pem: string): Promise<CryptoKey> {
  return webcrypto.subtle.importKey(
    'pkcs8',
    pemToDer(pem),
    { name: 'RSA-OAEP', hash: 'SHA-256' },
    false,
    ['decrypt'],
  )
}

async function hostPublicPss(pem: string): Promise<CryptoKey> {
  return webcrypto.subtle.importKey(
    'spki',
    pemToDer(pem),
    { name: 'RSA-PSS', hash: 'SHA-256' },
    false,
    ['verify'],
  )
}

async function hostPrivatePss(pem: string): Promise<CryptoKey> {
  return webcrypto.subtle.importKey(
    'pkcs8',
    pemToDer(pem),
    { name: 'RSA-PSS', hash: 'SHA-256' },
    false,
    ['sign'],
  )
}

function bytesFrom(length: number, seed = 1): Uint8Array<ArrayBuffer> {
  return Uint8Array.from({ length }, (_, index) => (index * 31 + seed) % 256)
}

const DETERMINISTIC_RANDOM_SEED = 'walnut-crypto-sdk:rsa-purejs-test'

// 仅测试用：固定种子的 SHA-256 计数器字节流（非 CSPRNG，绝不生成真实密钥）。
// 真实 keygen 消耗是长尾（v0.4.5 发版电池 339,633 B），固定流让注入测试可重复。
function createDeterministicBytes(seed: string): (length: number) => Uint8Array {
  let counter = 0
  return (length) => {
    const bytes = new Uint8Array(length)
    let offset = 0
    while (offset < length) {
      const block = createHash('sha256').update(`${seed}:${counter}`).digest()
      counter += 1
      const take = Math.min(block.length, length - offset)
      bytes.set(block.subarray(0, take), offset)
      offset += take
    }
    return bytes
  }
}

function createCountingRandom(): {
  source: PureJsRsaRandomSource
  state: { used: number; failAfter: number; ensureCalls: number[] }
} {
  const state = { used: 0, failAfter: Number.POSITIVE_INFINITY, ensureCalls: [] as number[] }
  const nextBytes = createDeterministicBytes(DETERMINISTIC_RANDOM_SEED)
  const source: PureJsRsaRandomSource = {
    ensureCapacity: async (neededBytes) => {
      state.ensureCalls.push(neededBytes)
      if (state.used + neededBytes > state.failAfter) throw new Error('pool insufficient')
    },
    fillRandom: (target) => {
      if (state.used + target.length > state.failAfter) throw new Error('random exhausted')
      target.set(nextBytes(target.length))
      state.used += target.length
    },
  }
  return { source, state }
}

let provider: RsaProvider
let pemPair: RsaOaepKeyPairPem
let webCryptoPair: RsaOaepKeyPairPem

beforeAll(async () => {
  provider = createPureJsRsaProvider()
  pemPair = await provider.generateKeyPairPem()
  webCryptoPair = await generateRsaOaepKeyPairPem({ crypto: webcrypto })
})

describe('pure-js RsaProvider: shape / keygen / PEM', () => {
  it('declares pure-js kind, honest capabilities, and implements optional PSS', () => {
    expect(provider.kind).toBe('pure-js')
    expect(provider.capabilities).toEqual({
      keygen: true,
      oaepSha256: true,
      pssSha256: true,
      pkcs1Sha256: false,
      pemSpkiPkcs8: true,
      nonExportable: false,
    })
    expect(typeof provider.signPss).toBe('function')
    expect(typeof provider.verifyPss).toBe('function')
    expect(PURE_JS_RSA_PSS_SALT_LENGTH).toBe(32)
  })

  it('generates SPKI + PKCS#8 PEM (LF, 64 columns) and roundtrips handles/PEM', async () => {
    for (const pem of [pemPair.publicKey, pemPair.privateKey]) {
      expect(pem).not.toContain('\r')
      expect(pem.endsWith('\n')).toBe(false)
      const lines = pem.split('\n')
      expect(lines.length).toBeGreaterThan(5)
      for (const line of lines.slice(1, -1)) {
        expect(line.length).toBeLessThanOrEqual(64)
        expect(line).toMatch(/^[A-Z0-9+/=]+$/i)
      }
    }
    expect(pemPair.publicKey).toMatch(/^-----BEGIN PUBLIC KEY-----\n/)
    expect(pemPair.privateKey).toMatch(/^-----BEGIN PRIVATE KEY-----\n/)

    const pair = await provider.generateKeyPair()
    expect(pair.privateKey.extractable).toBe(true)
    expect(await provider.exportPublicKeyPem(pair.publicKey)).toMatch(/^-----BEGIN PUBLIC KEY-----/)
    expect(await provider.exportPrivateKeyPem(pair.privateKey)).toMatch(
      /^-----BEGIN PRIVATE KEY-----/,
    )
    // extractablePrivate is advisory only in pure JS: export still works.
    const nonExtractableAsked = await provider.generateKeyPair({ extractablePrivate: false })
    expect(nonExtractableAsked.privateKey.extractable).toBe(true)
    expect(await provider.exportPrivateKeyPem(nonExtractableAsked.privateKey)).toMatch(
      /^-----BEGIN PRIVATE KEY-----/,
    )

    const publicHandle = await provider.importPublicKey(pemPair.publicKey)
    expect(publicHandle.kind).toBe('pure-js')
    expect(publicHandle.type).toBe('public')
    expect(await provider.exportPublicKeyPem(publicHandle)).toBe(pemPair.publicKey)
    const privateHandle = await provider.importPrivateKey(pemPair.privateKey)
    expect(privateHandle.extractable).toBe(true)
    expect(await provider.exportPrivateKeyPem(privateHandle)).toBe(pemPair.privateKey)
    expect(await provider.exportPublicKeyPem(pemPair.publicKey)).toBe(pemPair.publicKey)
    expect(await provider.exportPrivateKeyPem(pemPair.privateKey)).toBe(pemPair.privateKey)
  })

  it('normalizes CRLF / flattened PEM input and LF PEM output', async () => {
    const crlf = pemPair.publicKey.replace(/\n/g, '\r\n')
    expect(crlf).toContain('\r\n')
    const fromCrlf = await provider.importPublicKey(crlf)
    expect(await provider.exportPublicKeyPem(fromCrlf)).toBe(pemPair.publicKey)

    const flattened = pemPair.publicKey.replace(/\n/g, '')
    const noNewlines = `${flattened.slice(0, '-----BEGIN PUBLIC KEY-----'.length)}\n${flattened.slice('-----BEGIN PUBLIC KEY-----'.length, -'-----END PUBLIC KEY-----'.length)}\n-----END PUBLIC KEY-----`
    expect(await provider.exportPublicKeyPem(await provider.importPublicKey(noNewlines))).toBe(
      pemPair.publicKey,
    )
  })

  it('rejects malformed / weak / wrong-profile PEM and cross-type inputs', async () => {
    expect((await captureError(provider.importPublicKey(''))).code).toBe('key-unavailable')
    expect((await captureError(provider.importPrivateKey('   '))).code).toBe('key-unavailable')
    expect((await captureError(provider.importPublicKey('not a pem'))).code).toBe('invalid-input')
    expect((await captureError(provider.importPublicKey(pemPair.privateKey))).code).toBe(
      'invalid-input',
    )
    expect((await captureError(provider.importPrivateKey(pemPair.publicKey))).code).toBe(
      'invalid-input',
    )

    const pkcs1Private = generateKeyPairSync('rsa', { modulusLength: 2048 })
      .privateKey.export({ type: 'pkcs1', format: 'pem' })
      .toString()
    expect(pkcs1Private).toContain('BEGIN RSA PRIVATE KEY')
    expect((await captureError(provider.importPrivateKey(pkcs1Private))).code).toBe('invalid-input')

    const weakPublic = nodeRsaPem('public', 1024)
    const weakPrivate = nodeRsaPem('private', 1024)
    expect((await captureError(provider.importPublicKey(weakPublic))).code).toBe('invalid-input')
    expect((await captureError(provider.importPrivateKey(weakPrivate))).code).toBe('invalid-input')
    expect((await captureError(provider.importPublicKey(nodeRsaPem('public', 2048, 3)))).code).toBe(
      'invalid-input',
    )

    const hostKey = await hostPublicOaep(pemPair.publicKey)
    expect((await captureError(provider.importPublicKey(hostKey))).code).toBe('invalid-input')
    expect(
      (
        await captureError(
          provider.generateKeyPair({ extractablePrivate: 'no' as unknown as boolean }),
        )
      ).code,
    ).toBe('invalid-input')
  })
})

describe('pure-js RsaProvider: OAEP-SHA256', () => {
  it('roundtrips 32B/60B/190B and UTF-8, always emitting 256B ciphertext', async () => {
    const publicKey = await provider.importPublicKey(pemPair.publicKey)
    const privateKey = await provider.importPrivateKey(pemPair.privateKey)
    for (const length of [32, 60, 190]) {
      const plaintext = bytesFrom(length, length)
      const ciphertext = await provider.encryptOaep({ publicKey, plaintext })
      expect(ciphertext.length).toBe(256)
      expect(Array.from(await provider.decryptOaep({ privateKey, ciphertext }))).toEqual(
        Array.from(plaintext),
      )
    }
    const textCipher = await provider.encryptOaep({ publicKey, plaintext: '中文 / emoji 🔐' })
    expect(
      new TextDecoder().decode(await provider.decryptOaep({ privateKey, ciphertext: textCipher })),
    ).toBe('中文 / emoji 🔐')
    const emptyCipher = await provider.encryptOaep({ publicKey, plaintext: new Uint8Array(0) })
    expect((await provider.decryptOaep({ privateKey, ciphertext: emptyCipher })).length).toBe(0)
  })

  it('pre-checks 191B as payload-too-large (node-rsa long-message would emit 512B)', async () => {
    const publicKey = await provider.importPublicKey(pemPair.publicKey)
    const error = await captureError(
      provider.encryptOaep({ publicKey, plaintext: new Uint8Array(191) }),
    )
    expect(error.code).toBe('payload-too-large')
    expect(error.stage).toBe('rsa')
    const hostCipher = await provider.encryptOaep({ publicKey, plaintext: new Uint8Array(190) })
    expect(hostCipher.length).toBe(256)

    // Raw library behaviour proves the pre-check is load-bearing.
    const raw = new NodeRSA(pemPair.publicKey, 'pkcs8-public-pem', {
      encryptionScheme: { scheme: 'pkcs1_oaep', hash: 'sha256' },
    })
    expect(raw.encrypt(new Uint8Array(191), 'buffer').length).toBe(512)
  })

  it('rejects tampered ciphertext / wrong key / wrong length with typed errors', async () => {
    const publicKey = await provider.importPublicKey(pemPair.publicKey)
    const privateKey = await provider.importPrivateKey(pemPair.privateKey)
    const wrongPrivate = await provider.importPrivateKey(webCryptoPair.privateKey)
    const ciphertext = await provider.encryptOaep({ publicKey, plaintext: bytesFrom(32) })

    const tampered = new Uint8Array(ciphertext)
    tampered[10] = (tampered[10] ?? 0) ^ 0xff
    expect(
      (await captureError(provider.decryptOaep({ privateKey, ciphertext: tampered }))).code,
    ).toBe('decrypt-failed')
    expect(
      (await captureError(provider.decryptOaep({ privateKey: wrongPrivate, ciphertext }))).code,
    ).toBe('decrypt-failed')
    expect(
      (
        await captureError(
          provider.decryptOaep({ privateKey, ciphertext: ciphertext.slice(0, 255) }),
        )
      ).code,
    ).toBe('decrypt-failed')
    expect(
      (await captureError(provider.decryptOaep({ privateKey, ciphertext: new Uint8Array(257) })))
        .code,
    ).toBe('decrypt-failed')
    expect(
      (await captureError(provider.decryptOaep({ privateKey, ciphertext: new Uint8Array(0) })))
        .code,
    ).toBe('invalid-input')
    expect(
      (
        await captureError(
          provider.decryptOaep({ privateKey, ciphertext: 'nope' as unknown as Uint8Array }),
        )
      ).code,
    ).toBe('invalid-input')
    expect(
      (
        await captureError(
          provider.encryptOaep({ publicKey, plaintext: null as unknown as Uint8Array }),
        )
      ).code,
    ).toBe('invalid-input')
  })

  it('interoperates with WebCrypto RSA-OAEP-SHA256 in both directions and with both key origins', async () => {
    // pure-js keypair: WebCrypto encrypt -> pure-js decrypt, pure-js encrypt -> WebCrypto decrypt
    const purePublic = await provider.importPublicKey(pemPair.publicKey)
    const purePrivate = await provider.importPrivateKey(pemPair.privateKey)
    const hostPublic = await hostPublicOaep(pemPair.publicKey)
    const hostPrivate = await hostPrivateOaep(pemPair.privateKey)

    for (const plaintext of [bytesFrom(32), bytesFrom(60), bytesFrom(190)]) {
      const hostCipher = new Uint8Array(
        await webcrypto.subtle.encrypt({ name: 'RSA-OAEP' }, hostPublic, plaintext),
      )
      expect(hostCipher.length).toBe(256)
      expect(
        Array.from(await provider.decryptOaep({ privateKey: purePrivate, ciphertext: hostCipher })),
      ).toEqual(Array.from(plaintext))

      const pureCipher = await provider.encryptOaep({ publicKey: purePublic, plaintext })
      expect(pureCipher.length).toBe(256)
      const hostPlain = new Uint8Array(
        await webcrypto.subtle.decrypt({ name: 'RSA-OAEP' }, hostPrivate, pureCipher),
      )
      expect(Array.from(hostPlain)).toEqual(Array.from(plaintext))
    }

    // WebCrypto-generated keypair imported into the pure-js provider.
    const importedPrivate = await provider.importPrivateKey(webCryptoPair.privateKey)
    const importedPublic = await provider.importPublicKey(webCryptoPair.publicKey)
    const toImport = bytesFrom(60, 7)
    const importedCipher = await provider.encryptOaep({
      publicKey: importedPublic,
      plaintext: toImport,
    })
    const webcryptoPrivate = await hostPrivateOaep(webCryptoPair.privateKey)
    expect(
      Array.from(
        new Uint8Array(
          await webcrypto.subtle.decrypt({ name: 'RSA-OAEP' }, webcryptoPrivate, importedCipher),
        ),
      ),
    ).toEqual(Array.from(toImport))
    expect(
      Array.from(
        await provider.decryptOaep({ privateKey: importedPrivate, ciphertext: importedCipher }),
      ),
    ).toEqual(Array.from(toImport))
  })

  it('interoperates with Node crypto RSA-OAEP-SHA256 and the existing legacy WebCrypto primitives', async () => {
    const publicKey = await provider.importPublicKey(pemPair.publicKey)
    const privateKey = await provider.importPrivateKey(pemPair.privateKey)
    const plaintext = bytesFrom(60, 3)

    const pureCipher = await provider.encryptOaep({ publicKey, plaintext })
    const nodePlain = privateDecrypt(
      { key: pemPair.privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
      pureCipher,
    )
    expect(Array.from(nodePlain)).toEqual(Array.from(plaintext))

    const nodeCipher = publicEncrypt(
      { key: pemPair.publicKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
      plaintext,
    )
    expect(
      Array.from(
        await provider.decryptOaep({ privateKey, ciphertext: new Uint8Array(nodeCipher) }),
      ),
    ).toEqual(Array.from(plaintext))

    const legacyCipher = await rsaOaepEncrypt(pemPair.publicKey, plaintext, { crypto: webcrypto })
    expect(
      Array.from(await provider.decryptOaep({ privateKey, ciphertext: legacyCipher })),
    ).toEqual(Array.from(plaintext))
    expect(
      Array.from(await rsaOaepDecrypt(pemPair.privateKey, pureCipher, { crypto: webcrypto })),
    ).toEqual(Array.from(plaintext))
  })
})

describe('pure-js RsaProvider: PSS-SHA256 saltLength 32', () => {
  it('signs/verifies with WebCrypto RSA-PSS SHA-256 saltLength 32 in both directions', async () => {
    const privateKey = await provider.importPrivateKey(pemPair.privateKey)
    const publicKey = await provider.importPublicKey(pemPair.publicKey)
    const message = new TextEncoder().encode('walnut-pss-message')
    const signature = await provider.signPss!({ privateKey, message })
    expect(signature.length).toBe(256)

    const hostVerifyKey = await hostPublicPss(pemPair.publicKey)
    expect(
      await webcrypto.subtle.verify(
        { name: 'RSA-PSS', saltLength: PURE_JS_RSA_PSS_SALT_LENGTH },
        hostVerifyKey,
        signature,
        message,
      ),
    ).toBe(true)
    expect(await provider.verifyPss!({ publicKey, message, signature })).toBe(true)
    expect(await provider.verifyPss!({ publicKey, message: 'other', signature })).toBe(false)
    const tampered = new Uint8Array(signature)
    tampered[0] = (tampered[0] ?? 0) ^ 0xff
    expect(await provider.verifyPss!({ publicKey, message, signature: tampered })).toBe(false)
    expect(await provider.verifyPss!({ publicKey, message, signature: new Uint8Array(3) })).toBe(
      false,
    )
    expect(
      await provider.verifyPss!({
        publicKey,
        message,
        signature: 'nope' as unknown as Uint8Array,
      }),
    ).toBe(false)

    const hostSignKey = await hostPrivatePss(pemPair.privateKey)
    const hostSignature = new Uint8Array(
      await webcrypto.subtle.sign(
        { name: 'RSA-PSS', saltLength: PURE_JS_RSA_PSS_SALT_LENGTH },
        hostSignKey,
        message,
      ),
    )
    expect(await provider.verifyPss!({ publicKey, message, signature: hostSignature })).toBe(true)
    expect(
      await provider.verifyPss!({ publicKey, message: 'other', signature: hostSignature }),
    ).toBe(false)
  })

  it('verifyPss returns false (never throws) for wrong key / malformed inputs; sign rejects public handles', async () => {
    const privateKey = await provider.importPrivateKey(pemPair.privateKey)
    const publicKey = await provider.importPublicKey(pemPair.publicKey)
    const message = 'pss-wrong-key'
    const signature = await provider.signPss!({ privateKey, message })
    const wrongPublic = await provider.importPublicKey(webCryptoPair.publicKey)
    expect(await provider.verifyPss!({ publicKey: wrongPublic, message, signature })).toBe(false)
    expect(await provider.verifyPss!({ publicKey: 'not a key', message, signature })).toBe(false)
    expect(
      await provider.verifyPss!({ publicKey, message: null as unknown as Uint8Array, signature }),
    ).toBe(false)
    expect(
      (
        await captureError(
          provider.signPss!({ privateKey: publicKey as unknown as RsaPrivateKeyInput, message }),
        )
      ).code,
    ).toBe('invalid-input')
    expect(
      (
        await captureError(
          provider.signPss!({ privateKey, message: null as unknown as Uint8Array }),
        )
      ).code,
    ).toBe('invalid-input')
  })

  it('guards against node-rsa default hashes/salt: raw default output is NOT WebCrypto-compatible', async () => {
    const hostVerifyKey = await hostPublicPss(pemPair.publicKey)
    const message = new TextEncoder().encode('default-trap')
    const hostPrivateOaepKey = await hostPrivateOaep(pemPair.privateKey)

    // Default OAEP (sha1) ciphertext cannot be opened with WebCrypto OAEP-SHA256.
    const rawDefault = new NodeRSA(pemPair.publicKey, 'pkcs8-public-pem')
    const rawCipher = rawDefault.encrypt(new Uint8Array(32).fill(1), 'buffer')
    expect(rawCipher.length).toBe(256)
    await expect(
      webcrypto.subtle.decrypt({ name: 'RSA-OAEP' }, hostPrivateOaepKey, new Uint8Array(rawCipher)),
    ).rejects.toThrow()
    // The provider's explicit sha256 ciphertext can.
    const providerCipher = await provider.encryptOaep({
      publicKey: pemPair.publicKey,
      plaintext: new Uint8Array(32).fill(1),
    })
    const hostPlain = new Uint8Array(
      await webcrypto.subtle.decrypt({ name: 'RSA-OAEP' }, hostPrivateOaepKey, providerCipher),
    )
    expect(Array.from(hostPlain)).toEqual(Array.from(new Uint8Array(32).fill(1)))

    // PSS with saltLength 20 (node-rsa's default) does not verify under WebCrypto salt 32.
    const rawSalt20 = new NodeRSA(pemPair.privateKey, 'pkcs8-private-pem', {
      signingScheme: { scheme: 'pss', hash: 'sha256', saltLength: 20 },
    })
    const rawSignature = rawSalt20.sign(message, 'buffer')
    let rawVerified = true
    try {
      rawVerified = await webcrypto.subtle.verify(
        { name: 'RSA-PSS', saltLength: 32 },
        hostVerifyKey,
        new Uint8Array(rawSignature),
        message,
      )
    } catch {
      rawVerified = false
    }
    expect(rawVerified).toBe(false)
    // Explicit saltLength 32 from the provider does verify.
    const providerSignature = await provider.signPss!({
      privateKey: pemPair.privateKey,
      message,
    })
    expect(
      await webcrypto.subtle.verify(
        { name: 'RSA-PSS', saltLength: 32 },
        hostVerifyKey,
        providerSignature,
        message,
      ),
    ).toBe(true)
  })
})

describe('pure-js RsaProvider: injected random source (fail-closed)', () => {
  // 纯 JS RSA 素数搜索在 CI 满载时可能超过默认 5s（release Quality gates 实测超时；
  // 单机/空闲重跑通过）。这是 CPU 竞争造成的慢，不是逻辑失败：给重测 45s，不放宽任何断言。
  it('routes keygen/encrypt/sign random through the injected pool and enforces capacity', async () => {
    const { source, state } = createCountingRandom()
    const withRandom = createPureJsRsaProvider({ random: source })
    const generated = await withRandom.generateKeyPairPem()
    expect(state.ensureCalls).toContain(PURE_JS_RSA_KEYGEN_RANDOM_BYTES)
    // 固定种子消耗可重复：39,730 B = 2×128B（素数生成）+ 306×129B（Miller-Rabin）。
    // 真实 keygen 消耗是长尾（v0.4.5 发版电池 339,633 B）；此处上界只描述固定样本，
    // 512 KiB 推荐池按长尾余量另行论证；精确字节数可发现随机模式/注入路由变化。
    expect(state.used).toBe(39_730)
    expect(state.used).toBeGreaterThan(8_000)
    expect(state.used).toBeLessThan(PURE_JS_RSA_RECOMMENDED_RANDOM_POOL_BYTES)
    expect(generated.publicKey).toMatch(/^-----BEGIN PUBLIC KEY-----\n/)

    const publicKey = await withRandom.importPublicKey(generated.publicKey)
    const privateKey = await withRandom.importPrivateKey(generated.privateKey)
    const beforeEncrypt = state.used
    const ciphertext = await withRandom.encryptOaep({
      publicKey,
      plaintext: new Uint8Array(32).fill(7),
    })
    expect(state.used).toBeGreaterThan(beforeEncrypt)
    const plaintext = await withRandom.decryptOaep({ privateKey, ciphertext })
    expect(Array.from(plaintext)).toEqual(Array.from(new Uint8Array(32).fill(7)))
    const signature = await withRandom.signPss!({ privateKey, message: 'pool' })
    expect(await withRandom.verifyPss!({ publicKey, message: 'pool', signature })).toBe(true)
  }, 45_000)

  it('fails closed with CryptoError(unsupported) when the pool refuses/exhausts, then recovers after restore', async () => {
    const { source, state } = createCountingRandom()
    const withRandom = createPureJsRsaProvider({ random: source })

    state.failAfter = 0
    const keygenError = await captureError(withRandom.generateKeyPairPem())
    expect(keygenError.code).toBe('unsupported')
    expect(keygenError.stage).toBe('key')

    const publicKey = await withRandom.importPublicKey(pemPair.publicKey)
    const privateKey = await withRandom.importPrivateKey(pemPair.privateKey)
    const encryptError = await captureError(
      withRandom.encryptOaep({ publicKey, plaintext: new Uint8Array(32).fill(2) }),
    )
    expect(encryptError.code).toBe('unsupported')
    const decryptError = await captureError(
      withRandom.decryptOaep({ privateKey, ciphertext: new Uint8Array(256) }),
    )
    expect(decryptError.code).toBe('unsupported')
    const signError = await captureError(withRandom.signPss!({ privateKey, message: 'exhausted' }))
    expect(signError.code).toBe('unsupported')

    state.failAfter = Number.POSITIVE_INFINITY
    const ciphertext = await withRandom.encryptOaep({
      publicKey,
      plaintext: new Uint8Array(32).fill(2),
    })
    expect(Array.from(await withRandom.decryptOaep({ privateKey, ciphertext }))).toEqual(
      Array.from(new Uint8Array(32).fill(2)),
    )
    const signature = await withRandom.signPss!({ privateKey, message: 'recovered' })
    expect(await withRandom.verifyPss!({ publicKey, message: 'recovered', signature })).toBe(true)
  })
})

describe('pure-js provider through createRsaProvider (backend boundary)', () => {
  it('is selected only via explicit fallback and rejects handles from another backend', async () => {
    const selected = createRsaProvider({
      crypto: {
        getRandomValues: (array: Uint8Array) => array,
      } as unknown as CryptoProviderInput,
      fallback: () => createPureJsRsaProvider(),
    })
    expect(selected.kind).toBe('pure-js')
    const purePair = await selected.generateKeyPairPem()
    const ciphertext = await selected.encryptOaep({
      publicKey: purePair.publicKey,
      plaintext: bytesFrom(32, 5),
    })
    expect(
      Array.from(await selected.decryptOaep({ privateKey: purePair.privateKey, ciphertext })),
    ).toEqual(Array.from(bytesFrom(32, 5)))

    const web = createRsaProvider({ prefer: 'webcrypto', crypto: webcrypto })
    const webPublic = await web.importPublicKey(pemPair.publicKey)
    expect(
      (await captureError(selected.encryptOaep({ publicKey: webPublic, plaintext: bytesFrom(8) })))
        .code,
    ).toBe('invalid-input')
    const purePublic = await selected.importPublicKey(pemPair.publicKey)
    expect(
      (await captureError(web.encryptOaep({ publicKey: purePublic, plaintext: bytesFrom(8) })))
        .code,
    ).toBe('invalid-input')
  })
})
