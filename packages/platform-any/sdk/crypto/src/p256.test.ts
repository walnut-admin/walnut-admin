import type { P256Provider, P256PublicKeyHandle } from './p256'
import type { CryptoProviderInput } from './provider'
import { Buffer } from 'node:buffer'
import {
  createHash,
  createPublicKey,
  generateKeyPairSync,
  sign as nodeSign,
  verify as nodeVerify,
  webcrypto,
} from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { base64UrlToBytes, bytesToBase64Url } from './encoding'
import { CryptoError, isCryptoError } from './errors'
import {
  createP256Provider,
  detectWebCryptoP256,
  exportP256Spki,
  generateP256KeyPair,
  importP256Spki,
  isP256Spki,
  P256_ALGORITHM,
  P256_KID_LENGTH,
  P256_KID_PATTERN,
  P256_KID_PREFIX,
  P256_SIGNATURE_BASE64URL_LENGTH,
  P256_SIGNATURE_BASE64URL_PATTERN,
  P256_SIGNATURE_BYTES,
  P256_SPKI_BYTES,
  p256Fingerprint,
  publicKeyFingerprint,
  signP256Sha256,
  signP256Sha256Bytes,
  verifyP256Sha256,
} from './p256'

/**
 * Public golden vector (test-only key, generated with Node crypto; not a
 * production secret). Matches the protocol-layer fingerprint helper and the
 * pure-JS RFC 6979 signature in `p256-purejs.test.ts`.
 */
export const P256_GOLDEN = {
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
  const point = Buffer.from(P256_GOLDEN.pointHex, 'hex')
  return {
    kty: 'EC',
    crv: 'P-256',
    x: point.subarray(1, 33).toString('base64url'),
    y: point.subarray(33, 65).toString('base64url'),
    d: Buffer.from(P256_GOLDEN.dHex, 'hex').toString('base64url'),
    ...overrides,
  }
}

function spkiOf(curve: 'prime256v1' | 'secp384r1' | 'secp521r1'): string {
  const { publicKey } = generateKeyPairSync('ec', { namedCurve: curve })
  return (publicKey.export({ format: 'der', type: 'spki' }) as Buffer).toString('base64url')
}

/** Flip a low-S signature to the other valid (high-S) ECDSA representation. */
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

function proxyProvider(mutate: {
  generateKey?: () => Promise<{ publicKey: CryptoKey; privateKey: CryptoKey }>
  hide?: string
}): CryptoProviderInput {
  const subtle = new Proxy(webcrypto.subtle, {
    get(target, property) {
      if (property === mutate.hide) return undefined
      if (property === 'generateKey' && mutate.generateKey !== undefined) {
        return () => mutate.generateKey?.()
      }
      const value = Reflect.get(target, property, target) as unknown
      return typeof value === 'function'
        ? (value as (...args: unknown[]) => unknown).bind(target)
        : value
    },
  }) as unknown as SubtleCrypto
  return {
    subtle,
    getRandomValues: (array: Uint8Array) =>
      webcrypto.getRandomValues(array as Uint8Array<ArrayBuffer>),
  } as unknown as CryptoProviderInput
}

describe('p256 shared wire profile (ADR 0055 §3.2)', () => {
  it('exports the frozen wire constants', () => {
    expect(P256_ALGORITHM).toBe('ES256')
    expect(P256_SPKI_BYTES).toBe(91)
    expect(P256_SIGNATURE_BYTES).toBe(64)
    expect(P256_SIGNATURE_BASE64URL_LENGTH).toBe(86)
    expect(P256_KID_PREFIX).toBe('sk1-')
    expect(P256_KID_LENGTH).toBe(20)
    expect(P256_KID_PATTERN.test(P256_GOLDEN.kid)).toBe(true)
    expect(P256_KID_PATTERN.test('sk1-short')).toBe(false)
    expect(P256_KID_PATTERN.test(`${P256_GOLDEN.kid}extra`)).toBe(false)
    expect(P256_KID_PATTERN.test(P256_GOLDEN.kid.replace('sk1-', 'sk2-'))).toBe(false)
    expect(P256_SIGNATURE_BASE64URL_PATTERN.test('A'.repeat(86))).toBe(true)
    expect(P256_SIGNATURE_BASE64URL_PATTERN.test(`${'A'.repeat(86)}=`)).toBe(false)
    expect(P256_SIGNATURE_BASE64URL_PATTERN.test('A'.repeat(85))).toBe(false)
    expect(P256_SIGNATURE_BASE64URL_PATTERN.test(`${'A'.repeat(85)}+`)).toBe(false)
  })

  it('fingerprint / kid match the protocol golden vector (string and DER input)', () => {
    const der = base64UrlToBytes(P256_GOLDEN.spki)
    expect(der.length).toBe(91)
    expect(p256Fingerprint(P256_GOLDEN.spki)).toEqual({
      fp: P256_GOLDEN.fp,
      kid: P256_GOLDEN.kid,
    })
    expect(p256Fingerprint(der)).toEqual({ fp: P256_GOLDEN.fp, kid: P256_GOLDEN.kid })
    expect(publicKeyFingerprint).toBe(p256Fingerprint)
    expect(isP256Spki(P256_GOLDEN.spki)).toBe(true)
    expect(isP256Spki(der)).toBe(true)
    // Independent Node SHA-256 cross-check of the fingerprint rule.
    expect(createHash('sha256').update(der).digest('hex')).toBe(P256_GOLDEN.fp)
    expect(P256_GOLDEN.kid).toBe(
      `sk1-${createHash('sha256').update(der).digest().subarray(0, 12).toString('base64url')}`,
    )
  })

  it('strictly rejects non-P-256, malformed, padded and off-curve SPKI', async () => {
    const goldenBytes = Buffer.from(P256_GOLDEN.spki, 'base64url')
    const wrongOid = Buffer.from(goldenBytes)
    wrongOid[14] = 0x03 // P-256 OID ...03 01 07 → mutate curve OID byte
    const offCurve = Buffer.from(goldenBytes)
    offCurve[90] = (offCurve[90] ?? 0) ^ 0x01
    const compressedFlag = Buffer.from(goldenBytes)
    compressedFlag[26] = 0x02
    const short = goldenBytes.subarray(0, 90)
    const long = Buffer.concat([goldenBytes, Buffer.from([0x00])])
    const coordinateAtP = Buffer.from(goldenBytes)
    // x = p (not a field element) in the first coordinate slot.
    Buffer.from('ffffffff00000001000000000000000000000000ffffffffffffffffffffffff', 'hex').copy(
      coordinateAtP,
      27,
    )
    const allZeroPoint = Buffer.concat([
      goldenBytes.subarray(0, 26),
      Buffer.from([0x04]),
      Buffer.alloc(64),
    ])
    const p384 = spkiOf('secp384r1')
    const p521 = spkiOf('secp521r1')
    const ed25519 = generateKeyPairSync('ed25519').publicKey.export({
      format: 'der',
      type: 'spki',
    }) as Buffer
    const rsa = generateKeyPairSync('rsa', { modulusLength: 1024 }).publicKey.export({
      format: 'der',
      type: 'spki',
    }) as Buffer

    const rejected: Array<[string, unknown]> = [
      ['non-string / non-bytes', null],
      ['undefined', undefined],
      ['number', 42],
      ['empty string', ''],
      ['P-384 SPKI', p384],
      ['P-521 SPKI', p521],
      ['Ed25519 SPKI', ed25519.toString('base64url')],
      ['RSA SPKI', rsa.toString('base64url')],
      ['wrong curve OID', wrongOid.toString('base64url')],
      ['off-curve Y', offCurve.toString('base64url')],
      ['compressed point flag mutated', compressedFlag.toString('base64url')],
      ['truncated 90B', short.toString('base64url')],
      ['trailing byte 92B', long.toString('base64url')],
      ['x = field prime', coordinateAtP.toString('base64url')],
      ['zero point', allZeroPoint.toString('base64url')],
      ['standard base64 alphabet', P256_GOLDEN.spki.replace(/-/g, '+').replace(/_/g, '/')],
      ['base64url with padding', `${P256_GOLDEN.spki}=`],
      ['whitespace', ` ${P256_GOLDEN.spki}`],
      ['non-canonical trailing bits', `${P256_GOLDEN.spki.slice(0, -1)}B`],
      ['SPKI PEM text', '-----BEGIN PUBLIC KEY-----\nMFkw\n-----END PUBLIC KEY-----'],
    ]

    for (const [label, value] of rejected) {
      expect(isP256Spki(value), `${label}: isP256Spki`).toBe(false)
      const error = await cryptoErrorOf(() => p256Fingerprint(value as string))
      expect(error.code, `${label}: code`).toBe('invalid-input')
      expect(error.stage, `${label}: stage`).toBe('p256')
      expect(error.message, `${label}: secret-free message`).toBe('crypto: invalid-input (p256)')
    }

    // P-384 bytes passed as DER are rejected too.
    expect(isP256Spki(new Uint8Array(ed25519))).toBe(false)
  })

  it('mutating the SPKI changes fp / kid deterministically', () => {
    // A second valid P-256 key must yield a different kid and fp.
    const other = spkiOf('prime256v1')
    const a = p256Fingerprint(P256_GOLDEN.spki)
    const b = p256Fingerprint(other)
    expect(other).not.toBe(P256_GOLDEN.spki)
    expect(a.fp).not.toBe(b.fp)
    expect(a.kid).not.toBe(b.kid)
    expect(P256_KID_PATTERN.test(b.kid)).toBe(true)
  })
})

describe('webcrypto P-256 provider', () => {
  it('detects WebCrypto P-256 and rejects partial providers', async () => {
    expect(detectWebCryptoP256()).toBe(true)
    expect(detectWebCryptoP256(webcrypto)).toBe(true)
    expect(detectWebCryptoP256(proxyProvider({ hide: 'sign' }))).toBe(false)
    expect(detectWebCryptoP256(proxyProvider({ hide: 'verify' }))).toBe(false)
    expect(detectWebCryptoP256({} as unknown as CryptoProviderInput)).toBe(false)
    expect(() => createP256Provider({ crypto: proxyProvider({ hide: 'sign' }) })).toThrow(
      CryptoError,
    )
    const error = await cryptoErrorOf(() =>
      generateP256KeyPair({ crypto: proxyProvider({ hide: 'generateKey' }) }),
    )
    expect(error.code).toBe('unsupported')
    expect(error.stage).toBe('p256')
  })

  it('generates a non-extractable P-256 key pair with canonical SPKI + kid', async () => {
    const pair = await generateP256KeyPair()
    expect(pair.spki).toBe(pair.publicKey.spki)
    expect(pair.fp).toBe(pair.publicKey.fp)
    expect(pair.kid).toBe(pair.publicKey.kid)
    expect(pair.privateKey.publicKey).toBe(pair.publicKey)
    expect(isP256Spki(pair.spki)).toBe(true)
    expect(Buffer.from(pair.spki, 'base64url').length).toBe(91)
    expect(pair.kid).toMatch(P256_KID_PATTERN)
    expect(pair.fp).toMatch(/^[0-9a-f]{64}$/)
    expect(pair.kid).toBe(p256Fingerprint(pair.spki).kid)
    expect(pair.privateKey.kind).toBe('webcrypto')
    expect(pair.privateKey.type).toBe('private')
    expect(pair.privateKey.extractable).toBe(false)
    expect((pair.privateKey.key as CryptoKey).extractable).toBe(false)
    expect((pair.publicKey.key as CryptoKey).type).toBe('public')
    expect((pair.publicKey.key as CryptoKey).usages).toEqual(['verify'])

    // Public export works from the handle and from the raw CryptoKey.
    expect(await exportP256Spki(pair.publicKey)).toBe(pair.spki)
    expect(await exportP256Spki(pair.publicKey.key as CryptoKey)).toBe(pair.spki)
    expect(await exportP256Spki(pair.spki)).toBe(pair.spki)
    expect(await exportP256Spki(base64UrlToBytes(pair.spki))).toBe(pair.spki)

    // Non-extractable private key: explicit JWK export must fail closed.
    const error = await cryptoErrorOf(() =>
      createP256Provider().exportPrivateKeyJwk(pair.privateKey),
    )
    expect(error.code).toBe('key-unavailable')
    expect(error.stage).toBe('p256')
  })

  it('fails closed if the backend returns an extractable private key for extractablePrivate:false', async () => {
    const fake = proxyProvider({
      generateKey: async () =>
        (await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
          'sign',
          'verify',
        ])) as unknown as { publicKey: CryptoKey; privateKey: CryptoKey },
    })
    const error = await cryptoErrorOf(() => generateP256KeyPair({ crypto: fake }))
    expect(error.code).toBe('unsupported')
    expect(error.stage).toBe('p256')
  })

  it('supports explicit extractablePrivate:true + normalized JWK roundtrip', async () => {
    const pair = await generateP256KeyPair({ extractablePrivate: true })
    expect(pair.privateKey.extractable).toBe(true)
    const jwk = await createP256Provider().exportPrivateKeyJwk(pair.privateKey)
    expect(jwk.kty).toBe('EC')
    expect(jwk.crv).toBe('P-256')
    expect(jwk.alg).toBe('ES256')
    expect(jwk.ext).toBe(true)
    expect(jwk.key_ops).toEqual(['sign'])
    expect(jwk.x).toBe(bytesToBase64Url(base64UrlToBytes(pair.spki).subarray(27, 59)))
    expect(p256Fingerprint(pair.spki).kid).toBe(pair.kid)

    const imported = await createP256Provider().importPrivateKeyJwk(jwk)
    // Default import is non-extractable again.
    expect(imported.extractable).toBe(false)
    expect(imported.publicKey.spki).toBe(pair.spki)
    const signature = await signP256Sha256(imported, 'roundtrip')
    expect(await verifyP256Sha256(pair.spki, 'roundtrip', signature)).toBe(true)
    await expect(createP256Provider().exportPrivateKeyJwk(imported)).rejects.toMatchObject({
      code: 'key-unavailable',
      stage: 'p256',
    })
  })

  it('signs → base64url / raw 64B and verifies across every public-key input shape', async () => {
    const pair = await generateP256KeyPair()
    const message = 'canonical-v3-bytes: 中文 / emoji 🔐'
    const raw = await signP256Sha256Bytes(pair.privateKey, message)
    const encoded = await signP256Sha256(pair.privateKey, message)
    expect(raw.length).toBe(P256_SIGNATURE_BYTES)
    expect(encoded).toMatch(P256_SIGNATURE_BASE64URL_PATTERN)
    expect(base64UrlToBytes(encoded).length).toBe(64)
    // WebCrypto uses a fresh random nonce per sign, so `sign` and `signBytes`
    // are two distinct (both valid) signatures over the same message.
    expect(await verifyP256Sha256(pair.spki, message, raw)).toBe(true)
    expect(await verifyP256Sha256(pair.spki, message, encoded)).toBe(true)

    for (const publicKey of [
      pair.spki,
      base64UrlToBytes(pair.spki),
      pair.publicKey,
      pair.publicKey.key as CryptoKey,
    ]) {
      expect(await verifyP256Sha256(publicKey, message, encoded), 'base64url signature').toBe(true)
      expect(await verifyP256Sha256(publicKey, message, raw), 'raw signature').toBe(true)
      expect(
        await verifyP256Sha256(publicKey, new TextEncoder().encode(message), encoded),
        'Uint8Array message',
      ).toBe(true)
    }

    // Different message / tampered signature / wrong key / malformed codecs → false.
    expect(await verifyP256Sha256(pair.spki, `${message}x`, encoded)).toBe(false)
    const firstCharTampered = `${encoded[0] === 'A' ? 'B' : 'A'}${encoded.slice(1)}`
    expect(await verifyP256Sha256(pair.spki, message, firstCharTampered)).toBe(false)
    const tampered = new Uint8Array(raw)
    tampered[0] = (tampered[0] ?? 0) ^ 0x01
    expect(await verifyP256Sha256(pair.spki, message, tampered)).toBe(false)
    const other = await generateP256KeyPair()
    expect(await verifyP256Sha256(other.spki, message, encoded)).toBe(false)
    expect(await verifyP256Sha256(pair.spki, message, encoded.slice(0, 85))).toBe(false)
    expect(await verifyP256Sha256(pair.spki, message, `${encoded}=`)).toBe(false)
    expect(await verifyP256Sha256(pair.spki, message, raw.subarray(0, 63))).toBe(false)
    expect(await verifyP256Sha256(pair.spki, message, new Uint8Array(65))).toBe(false)
    expect(await verifyP256Sha256(pair.spki, message, '')).toBe(false)
    expect(await verifyP256Sha256(pair.spki, message, 'A'.repeat(86))).toBe(false)
  })

  it('never throws from verify: garbage / wrong curve / wrong handle / missing key → false', async () => {
    const p384 = spkiOf('secp384r1')
    const garbage = [
      [null, 'hello', 'A'.repeat(86)],
      [undefined, 'hello', 'A'.repeat(86)],
      [P256_GOLDEN.spki, null, 'A'.repeat(86)],
      [P256_GOLDEN.spki, 'hello', null],
      [P256_GOLDEN.spki, 'hello', 123],
      [P256_GOLDEN.spki, {}, 'A'.repeat(86)],
      [123, 'hello', 'A'.repeat(86)],
      [P256_GOLDEN.spki, 'hello', `${'A'.repeat(86)}=`],
      [P256_GOLDEN.spki, 'hello', `${'A'.repeat(85)}+`],
      [p384, 'hello', 'A'.repeat(86)],
      [P256_GOLDEN.spki, 'hello', new Uint8Array(0)],
    ] as Array<[unknown, unknown, unknown]>
    for (const [publicKey, message, signature] of garbage) {
      expect(
        await verifyP256Sha256(
          publicKey as P256PublicKeyHandle,
          message as string,
          signature as string,
        ),
      ).toBe(false)
    }

    // A handle from another provider kind is rejected (not silently misused).
    const pureJsish: P256PublicKeyHandle = {
      kind: 'pure-js',
      type: 'public',
      key: new Uint8Array(65),
      spki: P256_GOLDEN.spki,
      fp: P256_GOLDEN.fp,
      kid: P256_GOLDEN.kid,
    }
    expect(await verifyP256Sha256(pureJsish, 'hello', 'A'.repeat(86))).toBe(false)

    // A P-256 public CryptoKey with wrong usage is rejected for sign.
    const signingOnly = await webcrypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign'],
    )
    const usageError = await cryptoErrorOf(() =>
      signP256Sha256(signingOnly.publicKey as unknown as CryptoKey, 'hello'),
    )
    expect(usageError.code).toBe('invalid-input')
    expect(usageError.stage).toBe('p256')
  })

  it('verifies the golden RFC 6979 signature and accepts high-S (no low-S wire rule)', async () => {
    const goldenRaw = new Uint8Array(Buffer.from(P256_GOLDEN.signatureHex, 'hex'))
    const goldenEncoded = bytesToBase64Url(goldenRaw)
    expect(await verifyP256Sha256(P256_GOLDEN.spki, 'hello', goldenEncoded)).toBe(true)
    expect(await verifyP256Sha256(P256_GOLDEN.spki, 'hello', goldenRaw)).toBe(true)
    expect(nodeVerifyP256(P256_GOLDEN.spki, 'hello', goldenRaw)).toBe(true)

    const highS = highSVariant(goldenRaw)
    expect(await verifyP256Sha256(P256_GOLDEN.spki, 'hello', highS)).toBe(true)
    expect(await verifyP256Sha256(P256_GOLDEN.spki, 'hello', bytesToBase64Url(highS))).toBe(true)
    expect(nodeVerifyP256(P256_GOLDEN.spki, 'hello', highS)).toBe(true)

    // A high-S-only signature is mathematically valid but differs from the golden low-S form.
    expect(bytesToBase64Url(highS)).not.toBe(goldenEncoded)
  })

  it('interoperates with Node crypto in both directions (SPKI / IEEE-P1363)', async () => {
    // Node-generated key → WebCrypto verify of a Node signature.
    const nodePair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    const nodeSpki = (
      nodePair.publicKey.export({ format: 'der', type: 'spki' }) as Buffer
    ).toString('base64url')
    const message = 'node-crypto → webcrypto'
    const nodeSignature = new Uint8Array(
      nodeSign('sha256', Buffer.from(message), {
        key: nodePair.privateKey,
        dsaEncoding: 'ieee-p1363',
      }),
    )
    expect(nodeSignature.length).toBe(64)
    const imported = await importP256Spki(nodeSpki)
    expect(imported.spki).toBe(nodeSpki)
    expect(await verifyP256Sha256(nodeSpki, message, nodeSignature)).toBe(true)
    expect(await verifyP256Sha256(imported, message, nodeSignature)).toBe(true)

    // WebCrypto-generated key → Node verify of a WebCrypto signature.
    const pair = await generateP256KeyPair()
    const webMessage = 'webcrypto → node-crypto'
    const webSignature = await signP256Sha256Bytes(pair.privateKey, webMessage)
    expect(nodeVerifyP256(pair.spki, webMessage, webSignature)).toBe(true)
    expect(nodeVerifyP256(await exportP256Spki(pair.publicKey), webMessage, webSignature)).toBe(
      true,
    )
  })

  it('imports golden private JWK, signs verifiably, and rejects mismatched or malformed JWKs', async () => {
    const provider = createP256Provider()
    const goldenJwkInput = goldenJwk({ alg: 'ES256' })
    const imported = await provider.importPrivateKeyJwk(goldenJwkInput)
    expect(imported.publicKey.spki).toBe(P256_GOLDEN.spki)
    expect(imported.publicKey.kid).toBe(P256_GOLDEN.kid)
    expect(imported.extractable).toBe(false)
    const signature = await signP256Sha256(imported, P256_GOLDEN.message)
    expect(await verifyP256Sha256(P256_GOLDEN.spki, P256_GOLDEN.message, signature)).toBe(true)
    expect(nodeVerifyP256(P256_GOLDEN.spki, P256_GOLDEN.message, base64UrlToBytes(signature))).toBe(
      true,
    )

    // Mismatched d vs (x, y): the sign/verify self-check must reject it.
    const wrongD = Buffer.from(P256_GOLDEN.dHex, 'hex')
    wrongD[31] = (wrongD[31] ?? 0) + 1
    const mismatch = await cryptoErrorOf(() =>
      provider.importPrivateKeyJwk(goldenJwk({ d: wrongD.toString('base64url') })),
    )
    expect(mismatch.code).toBe('invalid-input')
    expect(mismatch.stage).toBe('p256')

    const point = Buffer.from(P256_GOLDEN.pointHex, 'hex')
    const offCurve = Buffer.from(point)
    offCurve[64] = (offCurve[64] ?? 0) ^ 0x01
    const badJwks: Array<[string, unknown]> = [
      ['null', null],
      ['array', []],
      ['RSA kty', goldenJwk({ kty: 'RSA' })],
      ['P-384 crv', goldenJwk({ crv: 'P-384' })],
      ['wrong alg', goldenJwk({ alg: 'ES384' })],
      ['missing d', { ...goldenJwk(), d: undefined }],
      ['short d', goldenJwk({ d: Buffer.alloc(31, 1).toString('base64url') })],
      ['d = 0', goldenJwk({ d: Buffer.alloc(32, 0).toString('base64url') })],
      [
        'd = order',
        goldenJwk({
          d: Buffer.from(P256_ORDER.toString(16).padStart(64, '0'), 'hex').toString('base64url'),
        }),
      ],
      ['off-curve x/y', goldenJwk({ y: offCurve.subarray(33, 65).toString('base64url') })],
      ['padded x', goldenJwk({ x: `${point.subarray(1, 33).toString('base64url')}=` })],
      ['standard-base64 x', goldenJwk({ x: point.subarray(1, 33).toString('base64') })],
    ]
    for (const [label, jwk] of badJwks) {
      const error = await cryptoErrorOf(() => provider.importPrivateKeyJwk(jwk))
      expect(error.code, label).toBe('invalid-input')
      expect(error.stage, label).toBe('p256')
    }
  })

  it('importPublicKey validates CryptoKeys and rejects other curves', async () => {
    const p384 = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-384' }, false, [
      'sign',
      'verify',
    ])
    const error = await cryptoErrorOf(() => importP256Spki(p384.publicKey))
    expect(error.code).toBe('invalid-input')
    expect((await cryptoErrorOf(() => exportP256Spki(p384.publicKey))).code).toBe('invalid-input')

    const p256 = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, [
      'sign',
      'verify',
    ])
    const handle = await importP256Spki(p256.publicKey)
    expect(isP256Spki(handle.spki)).toBe(true)
    expect(handle.kid).toBe(p256Fingerprint(handle.spki).kid)

    // Re-importing an own handle is a no-op and returns the same object.
    const provider = createP256Provider()
    expect(await provider.importPublicKey(handle)).toBe(handle)
  })

  it('rejects a private key passed where a public key is required (and vice versa)', async () => {
    const pair = await generateP256KeyPair()
    const publicAsPrivate = await cryptoErrorOf(() =>
      signP256Sha256(pair.publicKey as unknown as CryptoKey, 'hello'),
    )
    expect(publicAsPrivate.code).toBe('invalid-input')
    const privateAsPublic = await cryptoErrorOf(() =>
      exportP256Spki(pair.privateKey as unknown as CryptoKey),
    )
    expect(privateAsPublic.code).toBe('invalid-input')
    const badHandle = await cryptoErrorOf(() =>
      signP256Sha256(
        { kind: 'pure-js', type: 'private', key: {}, extractable: true } as never,
        'hello',
      ),
    )
    expect(badHandle.code).toBe('invalid-input')
    const badMessage = await cryptoErrorOf(() =>
      signP256Sha256(pair.privateKey, { bytes: true } as never),
    )
    expect(badMessage.code).toBe('invalid-input')
    expect(await verifyP256Sha256(pair.spki, { bytes: true } as never, 'A'.repeat(86))).toBe(false)
  })

  it('covers provider handles, exports and capability metadata', async () => {
    const provider: P256Provider = createP256Provider()
    expect(provider.kind).toBe('webcrypto')
    expect(provider.capabilities).toEqual({
      keygen: true,
      es256: true,
      nonExportable: true,
      privateKeyJwkImport: true,
      spkiBase64Url: true,
    })

    const pair = await provider.generateKeyPair()
    expect(await provider.exportPublicKey(pair.privateKey.publicKey)).toBe(pair.spki)
    const sig = await provider.sign({ privateKey: pair.privateKey, message: 'provider-methods' })
    expect(
      await provider.verify({
        publicKey: pair.publicKey,
        message: 'provider-methods',
        signature: sig,
      }),
    ).toBe(true)
    expect(await provider.signBytes({ privateKey: pair.privateKey, message: 'x' })).toHaveLength(64)

    const bad = await cryptoErrorOf(() =>
      provider.sign({ privateKey: pair.privateKey, message: undefined as never }),
    )
    expect(bad.code).toBe('invalid-input')
    const badOptions = await cryptoErrorOf(() =>
      provider.generateKeyPair({ extractablePrivate: 'yes' as never }),
    )
    expect(badOptions.code).toBe('invalid-input')
    await expect(provider.verify({} as never)).resolves.toBe(false)
  })

  it('derives the same fingerprint as a base64url decode/encode roundtrip', () => {
    const der = Buffer.from(P256_GOLDEN.spki, 'base64url')
    expect(bytesToBase64Url(new Uint8Array(der))).toBe(P256_GOLDEN.spki)
    expect(p256Fingerprint(P256_GOLDEN.spki).kid.startsWith('sk1-')).toBe(true)
  })
})
