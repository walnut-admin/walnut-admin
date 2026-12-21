import type { PureJsP256RandomSource } from './p256-purejs'
import { Buffer } from 'node:buffer'
import {
  createPublicKey,
  generateKeyPairSync,
  randomBytes as nodeRandomBytes,
  verify as nodeVerify,
} from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { base64UrlToBytes, bytesToBase64Url } from './encoding'
import { CryptoError, isCryptoError } from './errors'
import {
  generateP256KeyPair as generateWebCryptoKeyPair,
  P256_SIGNATURE_BASE64URL_PATTERN,
  signP256Sha256 as signWebCrypto,
  verifyP256Sha256 as verifyWebCrypto,
} from './p256'
import {
  createP256PureJsProvider,
  createPureJsP256Provider,
  exportP256Spki,
  generateP256KeyPair,
  importP256Spki,
  isP256Spki,
  PURE_JS_P256_KEYGEN_RANDOM_BYTES as KEYGEN_RESERVE,
  p256Fingerprint,
  PURE_JS_P256_KEYGEN_RANDOM_BYTES,
  PURE_JS_P256_RECOMMENDED_RANDOM_POOL_BYTES,
  PURE_JS_P256_SIGN_RANDOM_BYTES,
  PURE_JS_P256_SIGN_RANDOM_BYTES as SIGN_RESERVE,
  signP256Sha256,
  signP256Sha256Bytes,
  verifyP256Sha256,
} from './p256-purejs'

const GOLDEN = {
  dHex: '0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20',
  pointHex:
    '04515c3d6eb9e396b904d3feca7f54fdcd0cc1e997bf375dca515ad0a6c3b4035f4536be3a50f318fbf9a5475902a221502bef0d57e08c53b2cc0a56f17d9f9354',
  spki: 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEUVw9brnjlrkE0_7Kf1T9zQzB6Ze_N13KUVrQpsO0A19FNr46UPMY-_mlR1kCoiFQK-8NV-CMU7LMClbxfZ-TVA',
  fp: 'f1d59449b727165de732bf283338122b99628a615918fedc67d878fffcf47da7',
  kid: 'sk1-8dWUSbcnFl3nMr8o',
  message: 'hello',
  signatureHex:
    'ef3b4d38fb2b32394525de9f808d752f676e33bd9a2a57d2f0f36b3d1fdb9e3e29f826c7ee7f1db5a27419c15fac9180a1e4bbbeed68d7d75adedf868aaf66ea',
} as const

const P256_ORDER = BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551')

interface TestRandomState {
  used: number
  failAt: number
  ensureCalls: number[]
}

interface TestRandom {
  source: PureJsP256RandomSource
  state: TestRandomState
}

function createTestRandom(failAt = Number.POSITIVE_INFINITY): TestRandom {
  const state: TestRandomState = { used: 0, failAt, ensureCalls: [] }
  return {
    state,
    source: {
      ensureCapacity: async (needed: number) => {
        state.ensureCalls.push(needed)
        if (state.used + needed > state.failAt) throw new Error('pool insufficient')
      },
      fillRandom: (target: Uint8Array) => {
        if (state.used + target.length > state.failAt) throw new Error('pool exhausted')
        target.set(nodeRandomBytes(target.length))
        state.used += target.length
      },
    },
  }
}

async function cryptoErrorOf(run: () => unknown): Promise<CryptoError> {
  let caught: unknown
  try {
    await run()
  } catch (error) {
    caught = error
  }
  expect(isCryptoError(caught), 'expected a CryptoError').toBe(true)
  return caught as CryptoError
}

function goldenJwk(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const point = Buffer.from(GOLDEN.pointHex, 'hex')
  return {
    kty: 'EC',
    crv: 'P-256',
    x: point.subarray(1, 33).toString('base64url'),
    y: point.subarray(33, 65).toString('base64url'),
    d: Buffer.from(GOLDEN.dHex, 'hex').toString('base64url'),
    ...overrides,
  }
}

function highSVariant(signature: Uint8Array): Uint8Array {
  const r = Buffer.from(signature.subarray(0, 32))
  const s = BigInt(`0x${Buffer.from(signature.subarray(32, 64)).toString('hex')}`)
  const high = P256_ORDER - s
  expect(high > P256_ORDER / 2n).toBe(true)
  return new Uint8Array(Buffer.concat([r, Buffer.from(high.toString(16).padStart(64, '0'), 'hex')]))
}

function nodeVerifyP256(spkiBase64Url: string, message: string, signature: Uint8Array): boolean {
  const key = createPublicKey({
    key: Buffer.from(spkiBase64Url, 'base64url'),
    format: 'der',
    type: 'spki',
  })
  return nodeVerify(
    'sha256',
    Buffer.from(message, 'utf8'),
    { key, dsaEncoding: 'ieee-p1363' },
    Buffer.from(signature),
  )
}

describe('pure-JS P-256 provider (noble)', () => {
  it('generates a key pair behind an opaque handle; scalar is not on the handle', async () => {
    const random = createTestRandom()
    const provider = createPureJsP256Provider({ random: random.source })
    expect(provider.kind).toBe('pure-js')
    expect(provider.capabilities).toEqual({
      keygen: true,
      es256: true,
      nonExportable: false,
      privateKeyJwkImport: true,
      spkiBase64Url: true,
    })

    const pair = await provider.generateKeyPair()
    expect(isP256Spki(pair.spki)).toBe(true)
    expect(pair.kid).toMatch(/^sk1-[\w-]{16}$/)
    expect(pair.kid).toBe(p256Fingerprint(pair.spki).kid)
    expect(pair.spki).toBe(pair.publicKey.spki)
    expect(pair.fp).toBe(pair.publicKey.fp)
    expect(pair.kid).toBe(pair.publicKey.kid)
    expect(pair.privateKey.kind).toBe('pure-js')
    expect(pair.privateKey.type).toBe('private')
    // Honest: JS-resident keys are always exportable in memory.
    expect(pair.privateKey.extractable).toBe(true)
    expect(pair.privateKey.publicKey).toBe(pair.publicKey)

    // The scalar is in a module-private WeakMap, not a property of the handle.
    expect(Object.keys(pair.privateKey).sort()).toEqual([
      'extractable',
      'key',
      'kind',
      'publicKey',
      'type',
    ])
    expect(JSON.stringify(pair.privateKey)).not.toContain('"d"')
    expect(JSON.stringify(pair.privateKey)).not.toContain('scalar')
    // The handle's own `key` field is public point material (65 bytes), never a scalar.
    expect(Array.from(pair.privateKey.key as Uint8Array)).toEqual(
      Array.from(base64UrlToBytes(pair.spki).subarray(26)),
    )

    // `extractablePrivate` is advisory in pure JS; the handle truthfully says extractable:true.
    const advisory = await generateP256KeyPair({
      random: createTestRandom().source,
      extractablePrivate: false,
    })
    expect(advisory.privateKey.extractable).toBe(true)
  })

  it('signs deterministically (RFC 6979) and verifies with pure-JS, WebCrypto and Node crypto', async () => {
    const random = createTestRandom()
    const provider = createPureJsP256Provider({ random: random.source })
    const pair = await provider.generateKeyPair()
    const message = 'pure-js ↔ webcrypto ↔ node / 中文 🔐'

    const first = await provider.sign({ privateKey: pair.privateKey, message })
    const second = await provider.sign({ privateKey: pair.privateKey, message })
    expect(first).toBe(second)
    expect(first).toMatch(P256_SIGNATURE_BASE64URL_PATTERN)
    expect(base64UrlToBytes(first)).toHaveLength(64)
    expect(await provider.signBytes({ privateKey: pair.privateKey, message })).toEqual(
      base64UrlToBytes(first),
    )

    expect(await verifyP256Sha256(pair.spki, message, first)).toBe(true)
    expect(await verifyP256Sha256(pair.publicKey, message, first)).toBe(true)
    expect(await verifyP256Sha256(pair.spki, message, base64UrlToBytes(first))).toBe(true)

    // Cross-verify: WebCrypto verifies a pure-JS signature (incl. raw bytes + message bytes).
    expect(await verifyWebCrypto(pair.spki, message, first)).toBe(true)
    expect(
      await verifyWebCrypto(
        base64UrlToBytes(pair.spki),
        new TextEncoder().encode(message),
        base64UrlToBytes(first),
      ),
    ).toBe(true)

    // Node crypto verifies the same signature with IEEE-P1363 encoding.
    expect(nodeVerifyP256(pair.spki, message, base64UrlToBytes(first))).toBe(true)

    // Tampered message / signature / wrong key → false.
    expect(await verifyP256Sha256(pair.spki, `${message}!`, first)).toBe(false)
    const tampered = base64UrlToBytes(first)
    tampered[0] = (tampered[0] ?? 0) ^ 0x01
    expect(await verifyP256Sha256(pair.spki, message, tampered)).toBe(false)
    const other = await provider.generateKeyPair()
    expect(await verifyP256Sha256(other.spki, message, first)).toBe(false)
  })

  it('matches the golden key + RFC 6979 signature vector (protocol / Node crypto cross-check)', async () => {
    const random = createTestRandom()
    const provider = createPureJsP256Provider({ random: random.source })
    const imported = await provider.importPrivateKeyJwk(goldenJwk())
    expect(imported.publicKey.spki).toBe(GOLDEN.spki)
    expect(imported.publicKey.fp).toBe(GOLDEN.fp)
    expect(imported.publicKey.kid).toBe(GOLDEN.kid)
    expect(await provider.exportPublicKey(imported.publicKey)).toBe(GOLDEN.spki)

    const signature = await provider.sign({ privateKey: imported, message: GOLDEN.message })
    expect(signature).toBe(bytesToBase64Url(Buffer.from(GOLDEN.signatureHex, 'hex')))
    expect(await verifyP256Sha256(GOLDEN.spki, GOLDEN.message, signature)).toBe(true)
    expect(await verifyWebCrypto(GOLDEN.spki, GOLDEN.message, signature)).toBe(true)
    expect(nodeVerifyP256(GOLDEN.spki, GOLDEN.message, base64UrlToBytes(signature))).toBe(true)

    // Public-only golden path: import SPKI, verify the golden signature.
    const publicHandle = await importP256Spki(GOLDEN.spki, { random: random.source })
    expect(publicHandle.kid).toBe(GOLDEN.kid)
    expect(publicHandle.fp).toBe(GOLDEN.fp)
    expect(await verifyP256Sha256(publicHandle, GOLDEN.message, signature)).toBe(true)

    // Exporting the golden private key yields the normalized JWK; re-importing it
    // in a fresh provider instance reproduces the same deterministic signature.
    const exported = await provider.exportPrivateKeyJwk(imported)
    expect(exported).toEqual({
      kty: 'EC',
      crv: 'P-256',
      x: Buffer.from(GOLDEN.pointHex, 'hex').subarray(1, 33).toString('base64url'),
      y: Buffer.from(GOLDEN.pointHex, 'hex').subarray(33, 65).toString('base64url'),
      d: Buffer.from(GOLDEN.dHex, 'hex').toString('base64url'),
      ext: true,
      key_ops: ['sign'],
      alg: 'ES256',
    })
    const fresh = createPureJsP256Provider({ random: createTestRandom().source })
    const restored = await fresh.importPrivateKeyJwk(exported, { extractable: false })
    expect(restored.publicKey.spki).toBe(GOLDEN.spki)
    expect(await fresh.sign({ privateKey: restored, message: GOLDEN.message })).toBe(signature)
  })

  it('interoperates with WebCrypto keys/signatures in both directions', async () => {
    const random = createTestRandom()
    const pure = createPureJsP256Provider({ random: random.source })
    const purePair = await pure.generateKeyPair()
    const webPair = await generateWebCryptoKeyPair()
    const message = 'cross-provider: pure-js <-> webcrypto'

    // pure-JS sign → WebCrypto verify.
    const pureSig = await pure.sign({ privateKey: purePair.privateKey, message })
    expect(await verifyWebCrypto(purePair.spki, message, pureSig)).toBe(true)
    expect(await verifyWebCrypto(webPair.spki, message, pureSig)).toBe(false)

    // WebCrypto sign → pure-JS verify (high-S must be accepted; WebCrypto may emit either).
    for (let index = 0; index < 6; index += 1) {
      const webSig = await signWebCrypto(webPair.privateKey, `${message}:${index}`)
      expect(await verifyP256Sha256(webPair.spki, `${message}:${index}`, webSig)).toBe(true)
    }
    expect(await verifyP256Sha256(webPair.spki, message, pureSig)).toBe(false)

    // Pure-JS-generated SPKI is directly importable by WebCrypto (same canonical SPKI).
    expect(await verifyWebCrypto(purePair.spki, message, pureSig)).toBe(true)
    expect(nodeVerifyP256(purePair.spki, message, base64UrlToBytes(pureSig))).toBe(true)

    // WebCrypto-generated key verified by pure-JS from SPKI string / DER / public handle.
    const webSig = await signWebCrypto(webPair.privateKey, message)
    const webPublic = await importP256Spki(webPair.spki, { random: random.source })
    expect(isP256Spki(webPublic.spki)).toBe(true)
    expect(await verifyP256Sha256(webPair.spki, message, webSig)).toBe(true)
    expect(await verifyP256Sha256(base64UrlToBytes(webPair.spki), message, webSig)).toBe(true)
    expect(await verifyP256Sha256(webPublic, message, webSig)).toBe(true)

    // Cross-kind handles are rejected, not silently misused.
    expect(await verifyP256Sha256(purePair.publicKey, message, pureSig)).toBe(true)
    expect(await verifyP256Sha256(purePair.publicKey, message, webSig)).toBe(false)
    expect(await verifyWebCrypto(webPair.publicKey, message, webSig)).toBe(true)
  })

  it('accepts high-S (ADR: no low-S wire rule) and rejects malformed signatures', async () => {
    const goldenRaw = new Uint8Array(Buffer.from(GOLDEN.signatureHex, 'hex'))
    const highS = highSVariant(goldenRaw)
    expect(await verifyP256Sha256(GOLDEN.spki, GOLDEN.message, highS)).toBe(true)
    expect(await verifyP256Sha256(GOLDEN.spki, GOLDEN.message, bytesToBase64Url(highS))).toBe(true)
    // WebCrypto and Node agree that both forms are valid ECDSA signatures.
    expect(await verifyWebCrypto(GOLDEN.spki, GOLDEN.message, highS)).toBe(true)
    expect(nodeVerifyP256(GOLDEN.spki, GOLDEN.message, highS)).toBe(true)

    const encoded = bytesToBase64Url(goldenRaw)
    const badSignatures: unknown[] = [
      encoded.slice(0, 85),
      `${encoded}=`,
      `${encoded.slice(0, 85)}+`,
      `${encoded.slice(0, -1)}B`, // non-canonical trailing bits
      'A'.repeat(86),
      '',
      goldenRaw.subarray(0, 63),
      new Uint8Array(65),
      null,
      undefined,
      123,
      {},
      [],
    ]
    for (const signature of badSignatures) {
      expect(
        await verifyP256Sha256(GOLDEN.spki, GOLDEN.message, signature as string),
        String(signature),
      ).toBe(false)
    }
  })

  it('never throws from verify: wrong curve / malformed SPKI / garbage input → false', async () => {
    const { publicKey: p384 } = generateKeyPairSync('ec', { namedCurve: 'secp384r1' })
    const p384Spki = (p384.export({ format: 'der', type: 'spki' }) as Buffer).toString('base64url')
    const garbage: Array<[unknown, unknown, unknown]> = [
      [null, 'hello', 'A'.repeat(86)],
      [undefined, 'hello', 'A'.repeat(86)],
      [GOLDEN.spki, null, 'A'.repeat(86)],
      [GOLDEN.spki, 'hello', null],
      [GOLDEN.spki, {}, 'A'.repeat(86)],
      [123, 'hello', 'A'.repeat(86)],
      [p384Spki, 'hello', 'A'.repeat(86)],
      [GOLDEN.spki, 'hello', `${'A'.repeat(86)}=`],
      [GOLDEN.spki, 'hello', `${'A'.repeat(85)}+`],
      ['not-a-spki', 'hello', 'A'.repeat(86)],
      [new Uint8Array(91), 'hello', 'A'.repeat(86)],
    ]
    for (const [publicKey, message, signature] of garbage) {
      expect(
        await verifyP256Sha256(publicKey as string, message as string, signature as string),
      ).toBe(false)
    }
    // A WebCrypto CryptoKey cannot be used directly by the pure-JS provider.
    const webPair = await generateWebCryptoKeyPair()
    expect(
      await verifyP256Sha256(webPair.publicKey.key as CryptoKey, 'hello', 'A'.repeat(86)),
    ).toBe(false)
  })

  it('reserves CSPRNG capacity, stays within the documented reserves, fails closed and recovers', async () => {
    expect(KEYGEN_RESERVE).toBe(PURE_JS_P256_KEYGEN_RANDOM_BYTES)
    expect(SIGN_RESERVE).toBe(PURE_JS_P256_SIGN_RANDOM_BYTES)
    expect(PURE_JS_P256_RECOMMENDED_RANDOM_POOL_BYTES).toBeGreaterThanOrEqual(
      PURE_JS_P256_KEYGEN_RANDOM_BYTES + PURE_JS_P256_SIGN_RANDOM_BYTES,
    )
    expect(PURE_JS_P256_KEYGEN_RANDOM_BYTES).toBeGreaterThanOrEqual(128)
    expect(PURE_JS_P256_SIGN_RANDOM_BYTES).toBeGreaterThanOrEqual(96)

    const random = createTestRandom()
    const provider = createPureJsP256Provider({ random: random.source })
    const pair = await provider.generateKeyPair()
    const afterKeygen = random.state.used
    expect(random.state.ensureCalls).toEqual([PURE_JS_P256_KEYGEN_RANDOM_BYTES])
    // Pinned @noble/curves 2.5.1: 48 B curve-construction probe + 48 B keygen = 96 B.
    expect(afterKeygen).toBe(96)
    expect(afterKeygen).toBeLessThanOrEqual(PURE_JS_P256_KEYGEN_RANDOM_BYTES)

    const message = 'reserve-measure'
    const signature = await provider.sign({ privateKey: pair.privateKey, message })
    const afterSign = random.state.used
    expect(random.state.ensureCalls).toEqual([
      PURE_JS_P256_KEYGEN_RANDOM_BYTES,
      PURE_JS_P256_SIGN_RANDOM_BYTES,
    ])
    // 48 B scalar-blinding per signature (RFC 6979 nonce itself is deterministic).
    expect(afterSign - afterKeygen).toBe(48)
    expect(afterSign - afterKeygen).toBeLessThanOrEqual(PURE_JS_P256_SIGN_RANDOM_BYTES)

    // Exhausted pool → typed unsupported; verification still works without randomness.
    random.state.failAt = afterSign
    const exhausted = await cryptoErrorOf(() =>
      provider.sign({ privateKey: pair.privateKey, message: 'after-exhaustion' }),
    )
    expect(exhausted.code).toBe('unsupported')
    expect(exhausted.stage).toBe('p256')
    expect(await verifyP256Sha256(pair.spki, message, signature)).toBe(true)

    // Restoring the pool lets the same provider sign again.
    random.state.failAt = Number.POSITIVE_INFINITY
    const recovered = await provider.sign({ privateKey: pair.privateKey, message: 'recovered' })
    expect(await verifyP256Sha256(pair.spki, 'recovered', recovered)).toBe(true)

    // A source that cannot even serve the construction probe fails keygen closed.
    const emptyRandom = createTestRandom(0)
    const noKeygen = await cryptoErrorOf(() =>
      createPureJsP256Provider({ random: emptyRandom.source }).generateKeyPair(),
    )
    expect(noKeygen.code).toBe('unsupported')
    expect(noKeygen.stage).toBe('p256')

    // A source that throws from fillRandom (after ensureCapacity passed) also fails closed.
    const throwing: PureJsP256RandomSource = {
      ensureCapacity: async () => undefined,
      fillRandom: () => {
        throw new Error('pool offline')
      },
    }
    const fillError = await cryptoErrorOf(() =>
      createPureJsP256Provider({ random: throwing }).generateKeyPair(),
    )
    expect(fillError.code).toBe('unsupported')
    expect(fillError.stage).toBe('p256')
  })

  it('fails closed with no CSPRNG at all (miniapp must inject its pool); verify still works', async () => {
    const random = createTestRandom()
    const provider = createPureJsP256Provider({ random: random.source })
    const pair = await provider.generateKeyPair()
    const signature = await provider.sign({ privateKey: pair.privateKey, message: 'no-rng' })

    vi.stubGlobal('crypto', undefined)
    try {
      const ambientOnly = createPureJsP256Provider()
      const keygenError = await cryptoErrorOf(() => ambientOnly.generateKeyPair())
      expect(keygenError.code).toBe('unsupported')
      expect(keygenError.stage).toBe('p256')

      const signError = await cryptoErrorOf(() =>
        createPureJsP256Provider().sign({ privateKey: pair.privateKey, message: 'no-rng' }),
      )
      expect(signError.code).toBe('unsupported')
      expect(signError.stage).toBe('p256')

      const importError = await cryptoErrorOf(() =>
        createPureJsP256Provider().importPrivateKeyJwk(goldenJwk()),
      )
      expect(importError.code).toBe('unsupported')
      expect(importError.stage).toBe('p256')

      // Public verification needs no randomness and still succeeds.
      expect(await verifyP256Sha256(pair.spki, 'no-rng', signature)).toBe(true)
      const goldenSig = bytesToBase64Url(Buffer.from(GOLDEN.signatureHex, 'hex'))
      expect(await verifyP256Sha256(GOLDEN.spki, GOLDEN.message, goldenSig)).toBe(true)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('rejects invalid random options / unknown handles / cross-provider private keys', async () => {
    expect(() => createPureJsP256Provider({ random: {} as never })).toThrow(CryptoError)
    expect(() => createPureJsP256Provider({ random: null as never })).toThrow(CryptoError)
    const badEnsure = {
      fillRandom: () => undefined,
      ensureCapacity: 'nope',
    } as unknown as PureJsP256RandomSource
    expect(() => createPureJsP256Provider({ random: badEnsure })).toThrow(CryptoError)

    const random = createTestRandom()
    const provider = createPureJsP256Provider({ random: random.source })
    const pair = await provider.generateKeyPair()
    const forged = { ...pair.privateKey }
    const forgedError = await cryptoErrorOf(() =>
      provider.sign({ privateKey: forged, message: 'forged' }),
    )
    expect(forgedError.code).toBe('invalid-input')

    const webPair = await generateWebCryptoKeyPair()
    const webPrivateError = await cryptoErrorOf(() =>
      provider.sign({ privateKey: webPair.privateKey, message: 'web-key' }),
    )
    expect(webPrivateError.code).toBe('invalid-input')
    const webPublicError = await cryptoErrorOf(() =>
      provider.importPublicKey(webPair.publicKey.key as CryptoKey),
    )
    expect(webPublicError.code).toBe('invalid-input')
    const badMessage = await cryptoErrorOf(() =>
      provider.sign({ privateKey: pair.privateKey, message: 42 as never }),
    )
    expect(badMessage.code).toBe('invalid-input')
  })

  it('imports private JWK only when d matches x/y; roundtrips exports', async () => {
    const random = createTestRandom()
    const provider = createPureJsP256Provider({ random: random.source })

    const wrongD = Buffer.from(GOLDEN.dHex, 'hex')
    wrongD[31] = (wrongD[31] ?? 0) + 1
    const mismatch = await cryptoErrorOf(() =>
      provider.importPrivateKeyJwk(goldenJwk({ d: wrongD.toString('base64url') })),
    )
    expect(mismatch.code).toBe('invalid-input')
    expect(mismatch.stage).toBe('p256')

    for (const [label, jwk] of [
      ['null', null],
      ['wrong crv', goldenJwk({ crv: 'P-384' })],
      ['wrong alg', goldenJwk({ alg: 'ES384' })],
      ['d = 0', goldenJwk({ d: Buffer.alloc(32, 0).toString('base64url') })],
      [
        'd = order',
        goldenJwk({
          d: Buffer.from(P256_ORDER.toString(16).padStart(64, '0'), 'hex').toString('base64url'),
        }),
      ],
      ['missing x', { ...goldenJwk(), x: undefined }],
      ['padded d', goldenJwk({ d: `${Buffer.from(GOLDEN.dHex, 'hex').toString('base64url')}=` })],
    ] as Array<[string, unknown]>) {
      const error = await cryptoErrorOf(() => provider.importPrivateKeyJwk(jwk))
      expect(error.code, label).toBe('invalid-input')
      expect(error.stage, label).toBe('p256')
    }

    // Import the matching golden JWK and confirm the exported handle can be sealed.
    const imported = await provider.importPrivateKeyJwk(goldenJwk())
    const exported = await provider.exportPrivateKeyJwk(imported)
    expect(exported.kty).toBe('EC')
    expect(exported.crv).toBe('P-256')
    expect(exported.alg).toBe('ES256')
    expect(exported.ext).toBe(true)
    expect(exported.key_ops).toEqual(['sign'])
    const again = await createPureJsP256Provider({
      random: createTestRandom().source,
    }).importPrivateKeyJwk(exported)
    expect(again.publicKey.spki).toBe(GOLDEN.spki)
  })

  it('stateless helpers accept handles from other provider instances', async () => {
    const random = createTestRandom()
    const pair = await generateP256KeyPair({ random: random.source })
    expect(isP256Spki(pair.spki)).toBe(true)
    const exported = await exportP256Spki(pair.publicKey, { random: random.source })
    expect(exported).toBe(pair.spki)

    const message = 'stateless-helpers'
    const encoded = await signP256Sha256(pair.privateKey, message, { random: random.source })
    const raw = await signP256Sha256Bytes(pair.privateKey, message, { random: random.source })
    expect(encoded).toBe(bytesToBase64Url(raw))
    expect(await verifyP256Sha256(pair.spki, message, encoded, { random: random.source })).toBe(
      true,
    )
    expect(await verifyWebCrypto(pair.spki, message, encoded)).toBe(true)
    expect(await verifyP256Sha256(pair.spki, message, raw)).toBe(true)
  })

  it('accepts the ADR createP256PureJsProvider alias and randomBytes CSPRNG shape', async () => {
    const randomBytesSource = (length: number): Uint8Array => nodeRandomBytes(length)
    const provider = createP256PureJsProvider({ randomBytes: randomBytesSource })
    const pair = await provider.generateKeyPair()
    const signature = await provider.sign({ privateKey: pair.privateKey, message: 'randomBytes' })
    expect(await verifyP256Sha256(pair.spki, 'randomBytes', signature)).toBe(true)
    expect(await verifyWebCrypto(pair.spki, 'randomBytes', signature)).toBe(true)

    const statelessPair = await generateP256KeyPair({ randomBytes: randomBytesSource })
    const statelessSig = await signP256Sha256(statelessPair.privateKey, 'randomBytes', {
      randomBytes: randomBytesSource,
    })
    expect(await verifyP256Sha256(statelessPair.spki, 'randomBytes', statelessSig)).toBe(true)

    // Both shapes at once is ambiguous configuration → invalid-input.
    expect(() =>
      createP256PureJsProvider({
        random: createTestRandom().source,
        randomBytes: randomBytesSource,
      }),
    ).toThrow(CryptoError)
    expect(() => createP256PureJsProvider({ randomBytes: 'nope' as never })).toThrow(CryptoError)

    // Wrong-length / throwing randomBytes fail closed.
    const shortProvider = createP256PureJsProvider({ randomBytes: () => new Uint8Array(1) })
    const shortError = await cryptoErrorOf(() => shortProvider.generateKeyPair())
    expect(shortError.code).toBe('unsupported')
    const throwingProvider = createP256PureJsProvider({
      randomBytes: () => {
        throw new Error('CSPRNG offline')
      },
    })
    const throwingError = await cryptoErrorOf(() => throwingProvider.generateKeyPair())
    expect(throwingError.code).toBe('unsupported')
    expect(throwingError.stage).toBe('p256')
  })
})
