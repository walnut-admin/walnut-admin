import { Buffer } from 'node:buffer'
import { createCipheriv } from 'node:crypto'
import {
  aesGcmEncrypt,
  base64ToBytes,
  bytesToBase64,
  importAesGcmKey,
  utf8ToBytes,
} from '@walnut/crypto-sdk'
import { describe, expect, it } from 'vitest'
import { isStorageError } from './errors'
import {
  buildRecordAad,
  encodeRecord,
  isEncodedRecord,
  MAX_PLAINTEXT_BYTES,
  MAX_RECORD_CHARS,
  openRecord,
  parseRecord,
  sealRecord,
  STORAGE_RECORD_ALG,
  STORAGE_RECORD_PREFIX,
  STORAGE_RECORD_VERSION,
} from './record'

const NS = 'walnut-admin.local-storage'
const KID = 'k1-0123456789abcdef'
const RECORD_KEY = 'WA__RSA_PRIVATE_KEY'

/** Test-only KAT key (00..1f) and IV (00..0b) — never used outside tests. */
async function katKey(): Promise<CryptoKey> {
  return importAesGcmKey(Uint8Array.from({ length: 32 }, (_, index) => index))
}
function katIv(): Uint8Array {
  return Uint8Array.from({ length: 12 }, (_, index) => index)
}

function decodeBody(encoded: string): Record<string, unknown> {
  return JSON.parse(encoded.slice(STORAGE_RECORD_PREFIX.length)) as Record<string, unknown>
}
function encodeBody(body: Record<string, unknown>): string {
  return STORAGE_RECORD_PREFIX + JSON.stringify(body)
}
function parseRejected(value: unknown): Promise<never> {
  try {
    parseRecord(value as string)
  } catch (error) {
    return Promise.reject(error)
  }
  return Promise.reject(new Error('expected parseRecord to reject'))
}

async function expectStorageError(
  promise: Promise<unknown>,
  code: string,
  reason?: string,
): Promise<void> {
  try {
    await promise
    throw new Error('expected the operation to reject')
  } catch (error) {
    expect(isStorageError(error)).toBe(true)
    if (!isStorageError(error)) return
    expect(error.code).toBe(code)
    if (reason !== undefined) expect(error.reason).toBe(reason)
  }
}

describe('record v2: KAT + AAD', () => {
  it('builds a deterministic, domain-separated AAD array binding all metadata', () => {
    const aad = buildRecordAad({
      namespace: NS,
      recordKey: RECORD_KEY,
      kid: KID,
      version: 2,
      alg: STORAGE_RECORD_ALG,
      exp: 1_900_000_000_000,
    })
    expect(new TextDecoder().decode(aad)).toBe(
      JSON.stringify([
        'walnut-storage-record-v2',
        NS,
        RECORD_KEY,
        KID,
        2,
        'AES-256-GCM',
        1_900_000_000_000,
      ]),
    )
    // absent exp and null exp are canonicalised identically
    expect(buildRecordAad({ namespace: NS, recordKey: RECORD_KEY, kid: KID, exp: null })).toEqual(
      buildRecordAad({ namespace: NS, recordKey: RECORD_KEY, kid: KID }),
    )
    // each bound field changes the AAD
    const base = buildRecordAad({ namespace: NS, recordKey: RECORD_KEY, kid: KID })
    expect(buildRecordAad({ namespace: `${NS}x`, recordKey: RECORD_KEY, kid: KID })).not.toEqual(
      base,
    )
    expect(buildRecordAad({ namespace: NS, recordKey: `${RECORD_KEY}x`, kid: KID })).not.toEqual(
      base,
    )
    expect(
      buildRecordAad({ namespace: NS, recordKey: RECORD_KEY, kid: 'k1-fedcba9876543210' }),
    ).not.toEqual(base)
    expect(
      buildRecordAad({ namespace: NS, recordKey: RECORD_KEY, kid: KID, exp: 123 }),
    ).not.toEqual(base)
  })

  it('fixed KAT: crypto-sdk AES-GCM + AAD matches Node createCipheriv and opens via openRecord', async () => {
    const key = await katKey()
    const iv = katIv()
    const plaintext = 'walnut-storage-sdk-v2-kat'
    const exp = 1_900_000_000_000
    const aad = buildRecordAad({
      namespace: NS,
      recordKey: RECORD_KEY,
      kid: KID,
      version: STORAGE_RECORD_VERSION,
      alg: STORAGE_RECORD_ALG,
      exp,
    })

    const parts = await aesGcmEncrypt({ key, plaintext, iv, aad })

    // Independent Node reference implementation (same key / IV / AAD).
    const katKeyBytes = Buffer.from(Array.from({ length: 32 }, (_, index) => index))
    const katIvBytes = Buffer.from(Array.from({ length: 12 }, (_, index) => index))
    const reference = createCipheriv('aes-256-gcm', katKeyBytes, katIvBytes)
    reference.setAAD(Buffer.from(aad))
    const ct = Buffer.concat([reference.update(plaintext, 'utf8'), reference.final()])
    const tag = reference.getAuthTag()

    expect(Buffer.from(parts.ct).toString('base64')).toBe(ct.toString('base64'))
    expect(Buffer.from(parts.tag).toString('base64')).toBe(tag.toString('base64'))
    expect(bytesToBase64(katIvBytes)).toBe(bytesToBase64(iv))

    const encoded = encodeRecord({
      v: 2,
      alg: 'AES-256-GCM',
      kid: KID,
      ns: NS,
      iv: bytesToBase64(iv),
      ct: bytesToBase64(parts.ct),
      tag: bytesToBase64(parts.tag),
      exp,
    })
    await expect(openRecord({ encoded, namespace: NS, recordKey: RECORD_KEY, key })).resolves.toBe(
      plaintext,
    )
  })

  it('seal → open round-trips empty / ASCII / UTF-8 / long values; fresh IV every time', async () => {
    const key = await katKey()
    const cases = ['', 'hello', '中文 / emoji 🍎 / \u0000 inside', 'x'.repeat(100_000)]
    for (const plaintext of cases) {
      const encoded = await sealRecord({
        key,
        kid: KID,
        namespace: NS,
        recordKey: RECORD_KEY,
        plaintext,
      })
      expect(isEncodedRecord(encoded)).toBe(true)
      expect(encoded.startsWith(STORAGE_RECORD_PREFIX)).toBe(true)
      if (plaintext.length >= 8) expect(encoded).not.toContain(plaintext)
      const parsed = parseRecord(encoded)
      expect(parsed).toMatchObject({ v: 2, alg: 'AES-256-GCM', kid: KID, ns: NS, exp: null })
      await expect(
        openRecord({ encoded, namespace: NS, recordKey: RECORD_KEY, key }),
      ).resolves.toBe(plaintext)
    }

    const first = parseRecord(
      await sealRecord({ key, kid: KID, namespace: NS, recordKey: RECORD_KEY, plaintext: 'same' }),
    )
    const second = parseRecord(
      await sealRecord({ key, kid: KID, namespace: NS, recordKey: RECORD_KEY, plaintext: 'same' }),
    )
    expect(first.iv).not.toBe(second.iv)
    expect(first.ct).not.toBe(second.ct)
    expect(first.tag).not.toBe(second.tag)
  })

  it('exp is serialized only when set and is authenticated', async () => {
    const key = await katKey()
    const exp = 4_000_000_000_000
    const encoded = await sealRecord({
      key,
      kid: KID,
      namespace: NS,
      recordKey: RECORD_KEY,
      plaintext: 'expiring',
      exp,
    })
    expect(parseRecord(encoded).exp).toBe(exp)
    expect(JSON.stringify(decodeBody(encoded))).toContain('"exp"')
    await expect(openRecord({ encoded, namespace: NS, recordKey: RECORD_KEY, key })).resolves.toBe(
      'expiring',
    )

    // Wire-level tamper of `exp` → AAD mismatch → corrupt.
    const body = decodeBody(encoded)
    body.exp = exp + 1
    await expectStorageError(
      openRecord({ encoded: encodeBody(body), namespace: NS, recordKey: RECORD_KEY, key }),
      'corrupt',
      'authentication-failed',
    )
  })
})

describe('record v2: AAD binding rejects substitution', () => {
  async function sealed() {
    const key = await katKey()
    const encoded = await sealRecord({
      key,
      kid: KID,
      namespace: NS,
      recordKey: RECORD_KEY,
      plaintext: 'bound-secret',
    })
    return { key, encoded }
  }

  it('moving the ciphertext to another record key fails authentication', async () => {
    const { key, encoded } = await sealed()
    await expectStorageError(
      openRecord({ encoded, namespace: NS, recordKey: 'WA__RSA_PUBLIC_KEY', key }),
      'corrupt',
      'authentication-failed',
    )
  })

  it('moving the record to another namespace is rejected', async () => {
    const { key, encoded } = await sealed()
    await expectStorageError(
      openRecord({ encoded, namespace: 'other.namespace', recordKey: RECORD_KEY, key }),
      'corrupt',
      'namespace-mismatch',
    )
  })

  it('editing kid to another valid kid fails authentication', async () => {
    const { key, encoded } = await sealed()
    const body = decodeBody(encoded)
    body.kid = 'k1-fedcba9876543210'
    await expectStorageError(
      openRecord({ encoded: encodeBody(body), namespace: NS, recordKey: RECORD_KEY, key }),
      'corrupt',
      'authentication-failed',
    )
  })

  it('editing v / alg / ns metadata is rejected before decryption', async () => {
    const { key, encoded } = await sealed()
    const v3 = decodeBody(encoded)
    v3.v = 3
    await expectStorageError(
      openRecord({ encoded: encodeBody(v3), namespace: NS, recordKey: RECORD_KEY, key }),
      'version',
    )
    const alg = decodeBody(encoded)
    alg.alg = 'AES-128-GCM'
    await expectStorageError(
      openRecord({ encoded: encodeBody(alg), namespace: NS, recordKey: RECORD_KEY, key }),
      'unsupported',
    )
    const ns = decodeBody(encoded)
    ns.ns = 'other.namespace'
    await expectStorageError(
      openRecord({ encoded: encodeBody(ns), namespace: NS, recordKey: RECORD_KEY, key }),
      'corrupt',
      'namespace-mismatch',
    )
  })

  it('tampered ciphertext / tag / IV and wrong key are corrupt (never plaintext/null)', async () => {
    const { key, encoded } = await sealed()
    for (const field of ['ct', 'tag', 'iv'] as const) {
      const body = decodeBody(encoded)
      const bytes = base64ToBytes(body[field] as string)
      bytes[0] = (bytes[0] ?? 0) ^ 0xff
      body[field] = bytesToBase64(bytes)
      await expectStorageError(
        openRecord({ encoded: encodeBody(body), namespace: NS, recordKey: RECORD_KEY, key }),
        'corrupt',
      )
    }
    const wrongKey = await importAesGcmKey(new Uint8Array(32).fill(7))
    await expectStorageError(
      openRecord({ encoded, namespace: NS, recordKey: RECORD_KEY, key: wrongKey }),
      'corrupt',
      'authentication-failed',
    )
  })
})

describe('record v2: strict parsing', () => {
  it('rejects non-record / malformed / missing / extra / wrong-typed fields', async () => {
    const key = await katKey()
    const encoded = await sealRecord({
      key,
      kid: KID,
      namespace: NS,
      recordKey: RECORD_KEY,
      plaintext: 'strict',
    })
    const base = decodeBody(encoded)

    const badValues: unknown[] = [
      null,
      '',
      'plain-text',
      bytesToBase64(utf8ToBytes('legacy-ish')),
      `${STORAGE_RECORD_PREFIX}{not json`,
      `${STORAGE_RECORD_PREFIX}[]`,
    ]
    for (const value of badValues) {
      await expectStorageError(parseRejected(value as string), 'corrupt')
    }

    for (const field of ['v', 'alg', 'kid', 'ns', 'iv', 'ct', 'tag']) {
      const body = { ...base }
      delete body[field]
      await expectStorageError(parseRejected(encodeBody(body)), 'corrupt', 'missing-field')
    }
    await expectStorageError(
      parseRejected(encodeBody({ ...base, extra: true })),
      'corrupt',
      'unknown-field',
    )
    await expectStorageError(
      parseRejected(encodeBody({ ...base, v: '2' })),
      'corrupt',
      'invalid-version',
    )
    await expectStorageError(parseRejected(encodeBody({ ...base, v: 1 })), 'version')
    await expectStorageError(
      parseRejected(encodeBody({ ...base, alg: 256 })),
      'corrupt',
      'invalid-alg',
    )
    await expectStorageError(
      parseRejected(encodeBody({ ...base, alg: 'AES-CBC' })),
      'unsupported',
      'unsupported-alg',
    )
    await expectStorageError(
      parseRejected(encodeBody({ ...base, kid: 'bad kid' })),
      'corrupt',
      'invalid-kid',
    )
    await expectStorageError(
      parseRejected(encodeBody({ ...base, ns: 'bad ns!' })),
      'corrupt',
      'invalid-ns',
    )
    await expectStorageError(
      parseRejected(encodeBody({ ...base, iv: bytesToBase64(new Uint8Array(11)) })),
      'corrupt',
      'invalid-iv',
    )
    await expectStorageError(
      parseRejected(encodeBody({ ...base, tag: bytesToBase64(new Uint8Array(15)) })),
      'corrupt',
      'invalid-tag',
    )
    await expectStorageError(
      parseRejected(encodeBody({ ...base, ct: '***not-base64***' })),
      'corrupt',
      'invalid-ct',
    )
    for (const exp of [0, -1, 1.5, 'tomorrow', Number.MAX_SAFE_INTEGER + 1]) {
      await expectStorageError(
        parseRejected(encodeBody({ ...base, exp })),
        'corrupt',
        'invalid-exp',
      )
    }
    await expectStorageError(
      parseRejected(`${STORAGE_RECORD_PREFIX}${'x'.repeat(MAX_RECORD_CHARS)}`),
      'corrupt',
      'too-large',
    )

    // Non-canonical base64 (same bytes, non-zero trailing bits) is rejected.
    const tag = base.tag as string
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
    const lastIdx = alphabet.indexOf(tag[tag.length - 3] ?? 'A')
    const mutantLast = alphabet[(lastIdx + 1) % 64] ?? 'A'
    const nonCanonical = `${tag.slice(0, -3)}${mutantLast}==`
    await expectStorageError(
      parseRejected(encodeBody({ ...base, tag: nonCanonical })),
      'corrupt',
      'non-canonical-base64',
    )
  })

  it('seal rejects invalid inputs and oversized plaintext with typed errors', async () => {
    const key = await katKey()
    const base = { key, kid: KID, namespace: NS, recordKey: RECORD_KEY, plaintext: 'ok' }
    await expectStorageError(
      sealRecord({ ...base, namespace: 'bad namespace!' }),
      'invalid-input',
      'invalid-namespace',
    )
    await expectStorageError(sealRecord({ ...base, recordKey: '' }), 'invalid-input')
    await expectStorageError(sealRecord({ ...base, kid: 'bad kid' }), 'invalid-input')
    await expectStorageError(sealRecord({ ...base, exp: -5 }), 'invalid-input')
    await expectStorageError(
      sealRecord({ ...base, plaintext: 'a'.repeat(MAX_PLAINTEXT_BYTES + 1) }),
      'payload-too-large',
      'plaintext-too-large',
    )
    // maxPlaintextBytes 只能调低；调高会产出 parseRecord 永拒（ct > 512KiB）的记录。
    await expectStorageError(
      sealRecord({ ...base, maxPlaintextBytes: MAX_PLAINTEXT_BYTES + 1 }),
      'invalid-input',
      'invalid-max-plaintext-bytes',
    )
    await expectStorageError(
      sealRecord({ ...base, maxPlaintextBytes: -1 }),
      'invalid-input',
      'invalid-max-plaintext-bytes',
    )
    await expectStorageError(
      sealRecord({ ...base, plaintext: 'a'.repeat(11), maxPlaintextBytes: 10 }),
      'payload-too-large',
      'plaintext-too-large',
    )
    await expect(sealRecord({ ...base, plaintext: '', maxPlaintextBytes: 0 })).resolves.toContain(
      'walnut-storage:v2:',
    )
  })
})

describe('record v2: raw 32-byte key input (adapter key representation)', () => {
  it('sealRecord/openRecord accept raw Uint8Array keys; Web CryptoKey path is unchanged and interoperable', async () => {
    const rawKey = Uint8Array.from({ length: 32 }, (_, index) => (index * 3) & 0xff)
    const encoded = await sealRecord({
      key: rawKey,
      kid: KID,
      namespace: NS,
      recordKey: RECORD_KEY,
      plaintext: 'raw-key',
    })
    await expect(
      openRecord({ encoded, namespace: NS, recordKey: RECORD_KEY, key: rawKey }),
    ).resolves.toBe('raw-key')
    const wrong = Uint8Array.from(rawKey, (byte, index) => (index === 0 ? byte ^ 1 : byte))
    await expectStorageError(
      openRecord({ encoded, namespace: NS, recordKey: RECORD_KEY, key: wrong }),
      'corrupt',
      'authentication-failed',
    )
    const cryptoKey = await importAesGcmKey(rawKey)
    await expect(
      openRecord({ encoded, namespace: NS, recordKey: RECORD_KEY, key: cryptoKey }),
    ).resolves.toBe('raw-key')
  })
})
