import type {
  CryptoProviderInput,
  RsaOaepKeyPairPem,
  RsaProvider,
  RsaProviderCapabilities,
  RsaPublicKeyInput,
} from './index'
import { Buffer } from 'node:buffer'
import {
  constants,
  generateKeyPairSync,
  privateDecrypt,
  publicEncrypt,
  webcrypto,
} from 'node:crypto'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  createRsaProvider,
  CryptoError,
  detectWebCryptoRsa,
  generateRsaOaepKeyPair,
  generateRsaOaepKeyPairPem,
  importRsaPrivateKey,
  rsaOaepDecrypt,
  rsaOaepEncrypt,
} from './index'
import { createPureJsRsaProvider } from './rsa-purejs'

async function captureError(promise: Promise<unknown>): Promise<CryptoError> {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason,
  )
  expect(error).toBeInstanceOf(CryptoError)
  return error as CryptoError
}

function captureSync(run: () => unknown): CryptoError {
  try {
    run()
  } catch (error) {
    expect(error).toBeInstanceOf(CryptoError)
    return error as CryptoError
  }
  throw new Error('expected createRsaProvider to throw')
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

function createFallbackSpy(): { provider: RsaProvider; calls: string[] } {
  const calls: string[] = []
  const fail = (name: string): never => {
    calls.push(name)
    throw new Error(`fallback.${name} must not be called`)
  }
  const capabilities: RsaProviderCapabilities = {
    keygen: true,
    oaepSha256: true,
    pssSha256: true,
    pkcs1Sha256: false,
    pemSpkiPkcs8: true,
    nonExportable: false,
  }
  const provider: RsaProvider = {
    kind: 'pure-js',
    capabilities,
    generateKeyPair: async () => fail('generateKeyPair'),
    generateKeyPairPem: async () => fail('generateKeyPairPem'),
    importPublicKey: async () => fail('importPublicKey'),
    importPrivateKey: async () => fail('importPrivateKey'),
    exportPublicKeyPem: async () => fail('exportPublicKeyPem'),
    exportPrivateKeyPem: async () => fail('exportPrivateKeyPem'),
    encryptOaep: async () => fail('encryptOaep'),
    decryptOaep: async () => fail('decryptOaep'),
    signPss: async () => fail('signPss'),
    verifyPss: async () => fail('verifyPss'),
  }
  return { provider, calls }
}

const noSubtleProvider = {
  getRandomValues: (array: Uint8Array) => array,
} as unknown as CryptoProviderInput

let pemPair: RsaOaepKeyPairPem

beforeAll(async () => {
  pemPair = await generateRsaOaepKeyPairPem({ crypto: webcrypto })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('createRsaProvider / detectWebCryptoRsa', () => {
  it('detects complete WebCrypto only (subtle methods + CSPRNG)', () => {
    expect(detectWebCryptoRsa(webcrypto)).toBe(true)
    expect(detectWebCryptoRsa(noSubtleProvider)).toBe(false)
    expect(
      detectWebCryptoRsa({
        getRandomValues: noSubtleProvider.getRandomValues,
        subtle: {},
      } as unknown as CryptoProviderInput),
    ).toBe(false)
    const partial = {
      getRandomValues: noSubtleProvider.getRandomValues,
      subtle: {
        generateKey: webcrypto.subtle.generateKey.bind(webcrypto.subtle),
        importKey: webcrypto.subtle.importKey.bind(webcrypto.subtle),
        exportKey: webcrypto.subtle.exportKey.bind(webcrypto.subtle),
        encrypt: webcrypto.subtle.encrypt.bind(webcrypto.subtle),
        // decrypt missing
      },
    } as unknown as CryptoProviderInput
    expect(detectWebCryptoRsa(partial)).toBe(false)
  })

  it('auto prefers WebCrypto and never instantiates / calls the fallback', () => {
    const { provider: fallback, calls } = createFallbackSpy()
    let factoryCalls = 0
    const provider = createRsaProvider({
      crypto: webcrypto,
      fallback: () => {
        factoryCalls += 1
        return fallback
      },
    })
    expect(provider.kind).toBe('webcrypto')
    expect(provider.capabilities).toMatchObject({
      keygen: true,
      oaepSha256: true,
      pssSha256: false,
      pkcs1Sha256: false,
      pemSpkiPkcs8: true,
      nonExportable: true,
    })
    expect(provider.signPss).toBeUndefined()
    expect(provider.verifyPss).toBeUndefined()
    expect(factoryCalls).toBe(0)
    expect(calls).toEqual([])
  })

  it('auto falls back only when WebCrypto is unusable; no fallback -> unsupported', () => {
    const { provider: fallback, calls: fallbackCalls } = createFallbackSpy()
    expect(detectWebCryptoRsa(noSubtleProvider)).toBe(false)
    const noCrypto = captureSync(() => createRsaProvider({ crypto: noSubtleProvider }))
    expect(noCrypto.code).toBe('unsupported')
    const selected = createRsaProvider({ crypto: noSubtleProvider, fallback })
    expect(selected).toBe(fallback)
    expect(fallbackCalls).toEqual([])

    let invoked = 0
    const viaFactory = createRsaProvider({
      crypto: noSubtleProvider,
      fallback: () => {
        invoked += 1
        return fallback
      },
    })
    expect(viaFactory).toBe(fallback)
    expect(invoked).toBe(1)
  })

  it('prefer:webcrypto never falls back; prefer:pure-js uses the injected fallback even when WebCrypto is available', () => {
    const { provider: fallback } = createFallbackSpy()
    expect(
      captureSync(() =>
        createRsaProvider({ prefer: 'webcrypto', crypto: noSubtleProvider, fallback }),
      ).code,
    ).toBe('unsupported')
    expect(
      captureSync(() => createRsaProvider({ prefer: 'pure-js', crypto: webcrypto })).code,
    ).toBe('unsupported')
    const forced = createRsaProvider({ prefer: 'pure-js', crypto: webcrypto, fallback })
    expect(forced).toBe(fallback)
  })

  it('rejects unknown prefer values / malformed fallback', () => {
    expect(
      captureSync(() =>
        createRsaProvider({ prefer: 'bogus' as unknown as 'auto', crypto: webcrypto }),
      ).code,
    ).toBe('invalid-input')
    expect(
      captureSync(() =>
        createRsaProvider({
          crypto: noSubtleProvider,
          fallback: {} as unknown as RsaProvider,
        }),
      ).code,
    ).toBe('invalid-input')
  })

  it('auto falls back when globalThis.crypto is absent (VM-like) and injected pure-js really works', async () => {
    vi.stubGlobal('crypto', undefined)
    expect(detectWebCryptoRsa()).toBe(false)
    expect(captureSync(() => createRsaProvider()).code).toBe('unsupported')

    const provider = createRsaProvider({ fallback: () => createPureJsRsaProvider() })
    expect(provider.kind).toBe('pure-js')
    const pair = await provider.generateKeyPairPem()
    const plaintext = Uint8Array.from({ length: 32 }, (_, index) => index + 1)
    const ciphertext = await provider.encryptOaep({ publicKey: pair.publicKey, plaintext })
    expect(ciphertext.length).toBe(256)
    const decrypted = await provider.decryptOaep({ privateKey: pair.privateKey, ciphertext })
    expect(Array.from(decrypted)).toEqual(Array.from(plaintext))
  })

  it('fails closed when a WebCrypto operation fails: typed error, fallback factory / methods never touched', async () => {
    const failingSubtle = new Proxy(webcrypto.subtle, {
      get(target, property) {
        if (property === 'encrypt' || property === 'decrypt') {
          return async () => {
            throw new Error('subtle failed')
          }
        }
        const value = Reflect.get(target, property, target) as unknown
        return typeof value === 'function'
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value
      },
    })
    const crypto = {
      subtle: failingSubtle,
      getRandomValues: webcrypto.getRandomValues.bind(webcrypto),
    } as unknown as CryptoProviderInput
    const { provider: fallback, calls } = createFallbackSpy()
    let factoryCalls = 0
    const provider = createRsaProvider({
      crypto,
      fallback: () => {
        factoryCalls += 1
        return fallback
      },
    })
    expect(provider.kind).toBe('webcrypto')
    expect(factoryCalls).toBe(0)

    const publicKey = await provider.importPublicKey(pemPair.publicKey)
    const encryptFailure = await captureError(
      provider.encryptOaep({ publicKey, plaintext: new Uint8Array(32) }),
    )
    expect(encryptFailure.code).toBe('invalid-input')
    const decryptFailure = await captureError(
      provider.decryptOaep({ privateKey: pemPair.privateKey, ciphertext: new Uint8Array(256) }),
    )
    expect(decryptFailure.code).toBe('decrypt-failed')

    // No backend switch happened at creation or after the failed calls.
    expect(factoryCalls).toBe(0)
    expect(calls).toEqual([])
  })
})

describe('webCrypto RsaProvider', () => {
  it('generates non-extractable keys by default; extractablePrivate opts into PEM export', async () => {
    const provider = createRsaProvider({ prefer: 'webcrypto', crypto: webcrypto })
    const pair = await provider.generateKeyPair()
    expect(pair.privateKey.extractable).toBe(false)
    expect((await captureError(provider.exportPrivateKeyPem(pair.privateKey))).code).toBe(
      'key-unavailable',
    )
    // The public half is not secret: Node (and typical WebCrypto implementations)
    // keeps the public CryptoKey extractable even when keygen asked for a
    // non-extractable private key, so SPKI export still works.
    expect(await provider.exportPublicKeyPem(pair.publicKey)).toMatch(
      /^-----BEGIN PUBLIC KEY-----\n/,
    )

    const extractable = await provider.generateKeyPair({ extractablePrivate: true })
    expect(extractable.privateKey.extractable).toBe(true)
    const publicPem = await provider.exportPublicKeyPem(extractable.publicKey)
    const privatePem = await provider.exportPrivateKeyPem(extractable.privateKey)
    expect(publicPem).toMatch(/^-----BEGIN PUBLIC KEY-----\n/)
    expect(privatePem).toMatch(/^-----BEGIN PRIVATE KEY-----\n/)
    for (const pem of [publicPem, privatePem]) {
      expect(pem).not.toContain('\r')
      expect(pem.endsWith('\n')).toBe(false)
      for (const line of pem.split('\n').slice(1, -1)) {
        expect(line.length).toBeLessThanOrEqual(64)
      }
    }

    expect(
      (
        await captureError(
          provider.generateKeyPair({ extractablePrivate: 'yes' as unknown as boolean }),
        )
      ).code,
    ).toBe('invalid-input')
  })

  it('generateKeyPairPem returns the existing SPKI + PKCS#8 record shape', async () => {
    const provider = createRsaProvider({ prefer: 'webcrypto', crypto: webcrypto })
    const pair = await provider.generateKeyPairPem()
    expect(pair.publicKey).toBe(await provider.exportPublicKeyPem(pair.publicKey))
    expect(pair.privateKey).toBe(await provider.exportPrivateKeyPem(pair.privateKey))
    expect(pair.publicKey).toMatch(/^-----BEGIN PUBLIC KEY-----\n/)
    expect(pair.privateKey).toMatch(/^-----BEGIN PRIVATE KEY-----\n/)
  })

  it('imports/exports PEM and CryptoKey handles; private import defaults to non-extractable', async () => {
    const provider = createRsaProvider({ prefer: 'webcrypto', crypto: webcrypto })
    const publicHandle = await provider.importPublicKey(pemPair.publicKey)
    expect(publicHandle.kind).toBe('webcrypto')
    expect(publicHandle.type).toBe('public')
    expect(await provider.exportPublicKeyPem(publicHandle)).toBe(pemPair.publicKey)

    const privateHandle = await provider.importPrivateKey(pemPair.privateKey)
    expect(privateHandle.extractable).toBe(false)
    expect((await captureError(provider.exportPrivateKeyPem(privateHandle))).code).toBe(
      'key-unavailable',
    )
    const extractablePrivate = await provider.importPrivateKey(pemPair.privateKey, {
      extractable: true,
    })
    expect(extractablePrivate.extractable).toBe(true)
    expect(await provider.exportPrivateKeyPem(extractablePrivate)).toBe(pemPair.privateKey)
    expect(await provider.exportPrivateKeyPem(pemPair.privateKey)).toBe(pemPair.privateKey)
    expect(await provider.exportPublicKeyPem(pemPair.publicKey)).toBe(pemPair.publicKey)

    const cryptoPublic = await importRsaPublicKeyCryptoKey(pemPair.publicKey)
    const cryptoPrivate = await importRsaPrivateKey(pemPair.privateKey)
    expect(cryptoPublic.type).toBe('public')
    expect(cryptoPrivate.type).toBe('private')
    const wrappedPublic = await provider.importPublicKey(cryptoPublic)
    const wrappedPrivate = await provider.importPrivateKey(cryptoPrivate)
    expect(wrappedPublic.type).toBe('public')
    expect(wrappedPrivate.extractable).toBe(false)
    const ciphertext = await provider.encryptOaep({
      publicKey: wrappedPublic,
      plaintext: new Uint8Array(32).fill(9),
    })
    expect(
      Array.from(await provider.decryptOaep({ privateKey: wrappedPrivate, ciphertext })),
    ).toEqual(Array.from(new Uint8Array(32).fill(9)))
  })

  it('oAEP-SHA256 roundtrips 32B/60B/190B, pre-checks 191B, and rejects tamper / wrong key / wrong length', async () => {
    const provider = createRsaProvider({ prefer: 'webcrypto', crypto: webcrypto })
    const publicKey = await provider.importPublicKey(pemPair.publicKey)
    const privateKey = await provider.importPrivateKey(pemPair.privateKey)
    const otherPem = await generateRsaOaepKeyPairPem({ crypto: webcrypto })
    const otherPrivate = await provider.importPrivateKey(otherPem.privateKey)

    for (const length of [32, 60, 190]) {
      const plaintext = Uint8Array.from({ length }, (_, index) => (index * 7) % 256)
      const ciphertext = await provider.encryptOaep({ publicKey, plaintext })
      expect(ciphertext.length).toBe(256)
      expect(Array.from(await provider.decryptOaep({ privateKey, ciphertext }))).toEqual(
        Array.from(plaintext),
      )
    }
    expect(
      await provider.decryptOaep({
        privateKey,
        ciphertext: await provider.encryptOaep({ publicKey, plaintext: '中文-utf8' }),
      }),
    ).toBeInstanceOf(Uint8Array)

    const tooLarge = await captureError(
      provider.encryptOaep({ publicKey, plaintext: new Uint8Array(191) }),
    )
    expect(tooLarge.code).toBe('payload-too-large')

    const ciphertext = await provider.encryptOaep({
      publicKey,
      plaintext: new Uint8Array(32).fill(3),
    })
    const tampered = new Uint8Array(ciphertext)
    tampered[0] = (tampered[0] ?? 0) ^ 0xff
    expect(
      (await captureError(provider.decryptOaep({ privateKey, ciphertext: tampered }))).code,
    ).toBe('decrypt-failed')
    expect(
      (await captureError(provider.decryptOaep({ privateKey: otherPrivate, ciphertext }))).code,
    ).toBe('decrypt-failed')
    expect(
      (
        await captureError(
          provider.decryptOaep({ privateKey, ciphertext: ciphertext.slice(0, 255) }),
        )
      ).code,
    ).toBe('decrypt-failed')
    expect(
      (await captureError(provider.decryptOaep({ privateKey, ciphertext: new Uint8Array(0) })))
        .code,
    ).toBe('invalid-input')
    expect(
      (
        await captureError(
          provider.encryptOaep({ publicKey, plaintext: null as unknown as Uint8Array }),
        )
      ).code,
    ).toBe('invalid-input')
    expect(
      (
        await captureError(
          provider.decryptOaep({ privateKey, ciphertext: 'nope' as unknown as Uint8Array }),
        )
      ).code,
    ).toBe('invalid-input')
  })

  it('interoperates with Node RSA-OAEP-SHA256 in both directions', async () => {
    const provider = createRsaProvider({ prefer: 'webcrypto', crypto: webcrypto })
    const publicKey = await provider.importPublicKey(pemPair.publicKey)
    const privateKey = await provider.importPrivateKey(pemPair.privateKey)
    const plaintext = Uint8Array.from({ length: 60 }, (_, index) => index + 1)

    const sdkCiphertext = await provider.encryptOaep({ publicKey, plaintext })
    const nodePlain = privateDecrypt(
      { key: pemPair.privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
      sdkCiphertext,
    )
    expect(Array.from(nodePlain)).toEqual(Array.from(plaintext))

    const nodeCiphertext = publicEncrypt(
      { key: pemPair.publicKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
      plaintext,
    )
    expect(
      Array.from(
        await provider.decryptOaep({ privateKey, ciphertext: new Uint8Array(nodeCiphertext) }),
      ),
    ).toEqual(Array.from(plaintext))
  })

  it('enforces the v1 key profile on import and rejects mixed handles', async () => {
    const provider = createRsaProvider({ prefer: 'webcrypto', crypto: webcrypto })
    const weakPublic = nodeRsaPem('public', 1024)
    const weakPrivate = nodeRsaPem('private', 1024)
    expect((await captureError(provider.importPublicKey(weakPublic))).code).toBe('invalid-input')
    expect((await captureError(provider.importPrivateKey(weakPrivate))).code).toBe('invalid-input')
    const e3Public = nodeRsaPem('public', 2048, 3)
    expect((await captureError(provider.importPublicKey(e3Public))).code).toBe('invalid-input')
    expect((await captureError(provider.importPublicKey(''))).code).toBe('key-unavailable')
    expect((await captureError(provider.importPublicKey('not a pem'))).code).toBe('invalid-input')

    const purePublic = { kind: 'pure-js' as const, type: 'public' as const, key: {} }
    expect(
      (
        await captureError(
          provider.encryptOaep({ publicKey: purePublic, plaintext: new Uint8Array(1) }),
        )
      ).code,
    ).toBe('invalid-input')
    const handle = await provider.importPublicKey(pemPair.publicKey)
    expect(
      (
        await captureError(
          provider.encryptOaep({
            publicKey: { ...handle, type: 'private' } as unknown as RsaPublicKeyInput,
            plaintext: new Uint8Array(1),
          }),
        )
      ).code,
    ).toBe('invalid-input')
  })

  it('uses the same primitives as the legacy rsa-oaep functions (byte-compatible)', async () => {
    const provider = createRsaProvider({ prefer: 'webcrypto', crypto: webcrypto })
    const plaintext = new Uint8Array(32).fill(0x5a)
    const viaProvider = await provider.encryptOaep({
      publicKey: pemPair.publicKey,
      plaintext,
    })
    expect(
      Array.from(await rsaOaepDecrypt(pemPair.privateKey, viaProvider, { crypto: webcrypto })),
    ).toEqual(Array.from(plaintext))
    const viaLegacy = await rsaOaepEncrypt(pemPair.publicKey, plaintext, { crypto: webcrypto })
    expect(
      Array.from(
        await provider.decryptOaep({ privateKey: pemPair.privateKey, ciphertext: viaLegacy }),
      ),
    ).toEqual(Array.from(plaintext))
    const extractablePair = await generateRsaOaepKeyPair({ extractable: true, crypto: webcrypto })
    expect(await provider.exportPublicKeyPem(extractablePair.publicKey)).toMatch(
      /^-----BEGIN PUBLIC KEY-----/,
    )
  })
})

async function importRsaPublicKeyCryptoKey(pem: string): Promise<CryptoKey> {
  return webcrypto.subtle.importKey(
    'spki',
    pemToDer(pem),
    { name: 'RSA-OAEP', hash: 'SHA-256' },
    false,
    ['encrypt'],
  )
}
