/**
 * 产物验证（`test:bundle` / `build` 末尾自动跑）：Node VM 实测无外部依赖 + 单行 + 同向量 + 混淆。
 * 1. 基线（四包共用）：ESM/CJS/d.ts/IIFE/min 存在、单行、只允许相对 chunk、无外部 require/import、
 *    混淆特征与公开 API 属性名保留（见 `@walnut/scripts/lib/sdk-bundle`）。
 * 2. VM：无 Node 全局（无 require/module/process/Buffer）加载 `walnut-crypto-sdk.min.js` 并挂载
 *    `globalThis.WalnutCryptoSDK`；注入标准 Web API（crypto/TextEncoder/TextDecoder）后实际走 WebCrypto。
 * 3. 同向量：AES-256-GCM 与 Node `aes-256-gcm` 参考实现逐字节一致；AES / RSA-OAEP / v1 信封在
 *    ESM dist 与 VM IIFE 之间双向往返；AAD / tag 篡改被拒绝（typed `CryptoError`，code 稳定）。
 * 4. 读数写 `dist/crypto-sdk-artifacts.json`。失败退出码非 0。详见 package README。
 */
import { Buffer } from 'node:buffer'
import {
  createCipheriv,
  createHash,
  createHmac,
  createPublicKey,
  hkdfSync,
  verify as nodeVerify,
  randomBytes,
  webcrypto,
} from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  collectModuleSpecifiers,
  loadIifeInVm,
  sdkBundleSpec,
  startBundleVerification,
  verifyCommonBundle,
  verifyObfuscatedConstants,
  verifyRuntimeApis,
  verifyVmGlobalKeys,
  vmBytes,
  vmToContext,
} from '@walnut/scripts/lib/sdk-bundle'

const root = path.resolve(import.meta.dirname, '..')
const spec = sdkBundleSpec('crypto')
const v = startBundleVerification(root, spec)

interface AesParts {
  iv: Uint8Array
  ct: Uint8Array
  tag: Uint8Array
}

interface CryptoModule {
  aesGcmEncrypt: (input: Record<string, unknown>) => Promise<AesParts>
  aesGcmDecrypt: (input: Record<string, unknown>) => Promise<Uint8Array>
  aesGcmEncryptCombined: (input: Record<string, unknown>) => Promise<Uint8Array>
  aesGcmDecryptCombined: (input: Record<string, unknown>) => Promise<Uint8Array>
  bytesToUtf8: (bytes: Uint8Array) => string
  generateRsaOaepKeyPairPem: (
    options?: Record<string, unknown>,
  ) => Promise<{ publicKey: string; privateKey: string }>
  rsaOaepEncrypt: (
    publicKey: string,
    plaintext: string,
    options?: Record<string, unknown>,
  ) => Promise<Uint8Array>
  rsaOaepDecrypt: (
    privateKey: string,
    ciphertext: Uint8Array,
    options?: Record<string, unknown>,
  ) => Promise<Uint8Array>
  sealV1Envelope: (input: Record<string, unknown>) => Promise<Record<string, unknown>>
  openV1Envelope: (
    envelope: Record<string, unknown>,
    privateKey: string,
    options?: Record<string, unknown>,
  ) => Promise<string>
  encodeV1RequestEnvelope: (envelope: Record<string, unknown>) => string
  decodeV1RequestEnvelope: (encoded: string) => Record<string, unknown>
  isCryptoError: (error: unknown) => boolean
  V1_REQUEST_ENC: string
  RSA_OAEP_MODULUS_LENGTH: number
  sha256Bytes: (input: Uint8Array) => Uint8Array
  hmacSha256Hex: (message: string | Uint8Array, key: string | Uint8Array) => string
  signHmacSha256Hex: (message: string | Uint8Array, key: string | Uint8Array) => Promise<string>
  hkdfSha256: (ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, length?: number) => Uint8Array
  utf8Bytes: (input: string) => Uint8Array
  base64ToBytesFlexible: (input: string) => Uint8Array
  generateExportKey: (randomSource?: (length: number) => Uint8Array) => string
  deriveExportKeySubkey: (
    exportKey: string,
    context: { purpose: string; sessionId?: string },
  ) => string
  isExportKey: (value: unknown) => boolean
}

interface PureJsRsaVmProvider {
  readonly kind: string
  readonly capabilities: Record<string, boolean>
  generateKeyPair: () => Promise<{ publicKey: unknown; privateKey: unknown }>
  generateKeyPairPem: () => Promise<{ publicKey: string; privateKey: string }>
  importPublicKey: (key: string) => Promise<unknown>
  importPrivateKey: (key: string) => Promise<unknown>
  exportPublicKeyPem: (key: unknown) => Promise<string>
  exportPrivateKeyPem: (key: unknown) => Promise<string>
  encryptOaep: (input: {
    publicKey: unknown
    plaintext: Uint8Array | string
  }) => Promise<Uint8Array>
  decryptOaep: (input: { privateKey: unknown; ciphertext: Uint8Array }) => Promise<Uint8Array>
  signPss: (input: { privateKey: unknown; message: Uint8Array | string }) => Promise<Uint8Array>
  verifyPss: (input: {
    publicKey: unknown
    message: Uint8Array | string
    signature: Uint8Array
  }) => Promise<boolean>
}

interface PureJsRsaVmApi {
  createPureJsRsaProvider: (options?: { random?: unknown }) => PureJsRsaVmProvider
  PURE_JS_RSA_KEYGEN_RANDOM_BYTES: number
  PURE_JS_RSA_RECOMMENDED_RANDOM_POOL_BYTES: number
  PURE_JS_RSA_PSS_SALT_LENGTH: number
}

interface P256KeyPairVm {
  readonly publicKey: unknown
  readonly privateKey: unknown
  readonly spki: string
  readonly fp: string
  readonly kid: string
}

interface P256ProviderVm {
  readonly kind: string
  readonly capabilities: Record<string, boolean>
  generateKeyPair: () => Promise<P256KeyPairVm>
  importPrivateKeyJwk: (jwk: unknown) => Promise<P256PrivateHandleVm>
  exportPublicKey: (key: unknown) => Promise<string>
  exportPrivateKeyJwk: (key: unknown) => Promise<Record<string, unknown>>
  sign: (input: { privateKey: unknown; message: unknown }) => Promise<string>
  verify: (input: { publicKey: unknown; message: unknown; signature: unknown }) => Promise<boolean>
}

interface P256PrivateHandleVm {
  readonly kind: string
  readonly type: string
  readonly publicKey: unknown
}

interface P256VmApi {
  p256Fingerprint: (input: unknown) => { fp: string; kid: string }
  isP256Spki: (input: unknown) => boolean
  verifyP256Sha256: (publicKey: unknown, message: unknown, signature: unknown) => Promise<boolean>
  generateP256KeyPair: (options?: Record<string, unknown>) => Promise<P256KeyPairVm>
  exportP256Spki: (key: unknown) => Promise<string>
  signP256Sha256: (key: unknown, message: unknown) => Promise<string>
}

interface P256PureJsVmApi extends P256VmApi {
  createPureJsP256Provider: (options?: { random?: unknown }) => P256ProviderVm
  createP256PureJsProvider: (options?: { random?: unknown }) => P256ProviderVm
  PURE_JS_P256_KEYGEN_RANDOM_BYTES: number
  PURE_JS_P256_SIGN_RANDOM_BYTES: number
  PURE_JS_P256_RECOMMENDED_RANDOM_POOL_BYTES: number
}

/**
 * Public P-256 golden vector (test-only key; identical to protocol tests and
 * p256.test.ts). Node crypto verified: SHA-256(SPKI DER) → fp, kid rule →
 * sk1-…, RFC 6979 signature over "hello" → signatureHex.
 */
const P256_GOLDEN = {
  spki: 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEUVw9brnjlrkE0_7Kf1T9zQzB6Ze_N13KUVrQpsO0A19FNr46UPMY-_mlR1kCoiFQK-8NV-CMU7LMClbxfZ-TVA',
  fp: 'f1d59449b727165de732bf283338122b99628a615918fedc67d878fffcf47da7',
  kid: 'sk1-8dWUSbcnFl3nMr8o',
  message: 'hello',
  signatureHex:
    'ef3b4d38fb2b32394525de9f808d752f676e33bd9a2a57d2f0f36b3d1fdb9e3e29f826c7ee7f1db5a27419c15fac9180a1e4bbbeed68d7d75adedf868aaf66ea',
} as const

const P256_ORDER = BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551')

/** Flip the golden low-S signature to the other valid (high-S) ECDSA form. */
function p256HighSVariant(signature: Uint8Array): Uint8Array {
  const r = Buffer.from(signature.subarray(0, 32))
  const s = BigInt(`0x${Buffer.from(signature.subarray(32, 64)).toString('hex')}`)
  return new Uint8Array(
    Buffer.concat([r, Buffer.from((P256_ORDER - s).toString(16).padStart(64, '0'), 'hex')]),
  )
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

function goldenP256Jwk(): Record<string, unknown> {
  const der = Buffer.from(P256_GOLDEN.spki, 'base64url')
  return {
    kty: 'EC',
    crv: 'P-256',
    x: der.subarray(27, 59).toString('base64url'),
    y: der.subarray(59, 91).toString('base64url'),
    d: Buffer.from(
      '0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20',
      'hex',
    ).toString('base64url'),
  }
}

const PUBLIC_APIS = [
  'aesGcmDecrypt',
  'aesGcmDecryptCombined',
  'aesGcmEncrypt',
  'aesGcmEncryptCombined',
  'concatAesGcmParts',
  'exportAesKeyToRaw',
  'generateAes256Key',
  'importAesGcmKey',
  'splitAesGcmPayload',
  'base64ToBytes',
  'base64ToBytesFlexible',
  'bytesToBase64',
  'bytesToBase64Url',
  'bytesToUtf8',
  'concatBytes',
  'utf8ToBytes',
  'utf8Bytes',
  'sha256Bytes',
  'hmacSha256Bytes',
  'hmacSha256Hex',
  'signHmacSha256Hex',
  'hkdfSha256',
  'generateExportKey',
  'isExportKey',
  'deriveExportKeySubkey',
  'EXPORT_KEY_BYTES',
  'EXPORT_KEY_LENGTH',
  'EXPORT_KEY_SUBKEY_BYTES',
  'EXPORT_KEY_SUBKEY_LENGTH',
  'CryptoError',
  'isCryptoError',
  'randomBytes',
  'resolveCryptoProvider',
  'createRsaProvider',
  'detectWebCryptoRsa',
  'exportKeyToPem',
  'generateRsaOaepKeyPair',
  'generateRsaOaepKeyPairPem',
  'importRsaKeyPairPem',
  'importRsaPrivateKey',
  'importRsaPublicKey',
  'RSA_OAEP_HASH',
  'RSA_OAEP_MAX_PLAINTEXT_LENGTH',
  'RSA_OAEP_MODULUS_LENGTH',
  'RSA_OAEP_SHARED_EXPONENT',
  'rsaOaepDecrypt',
  'rsaOaepEncrypt',
  'decodeV1RequestEnvelope',
  'decodeV1ResponseEnvelope',
  'decryptResponseField',
  'decryptResponseFieldWithProvider',
  'encodeV1RequestEnvelope',
  'encodeV1ResponseEnvelope',
  'encryptRequestField',
  'encryptRequestFieldWithProvider',
  'openV1Envelope',
  'sealV1Envelope',
  'unwrapV1KeyMaterial',
  'V1_KEY_BLOB_BYTES',
  'V1_REQUEST_ENC',
  'wrapV1KeyMaterial',
] as const

function toBase64(bytes: Uint8Array): string {
  return Buffer.from(Array.from(bytes)).toString('base64')
}

function outerBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  return new Uint8Array(Array.from(bytes))
}

function utf8(text: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(text)
}

function pemDer(pem: string): Uint8Array<ArrayBuffer> {
  const source = Buffer.from(pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''), 'base64')
  const der = new Uint8Array(source.byteLength)
  der.set(source)
  return der
}

async function importHostKey(
  pem: string,
  format: 'spki' | 'pkcs8',
  algorithm: 'RSA-OAEP' | 'RSA-PSS',
  usage: 'encrypt' | 'decrypt' | 'sign' | 'verify',
): Promise<CryptoKey> {
  return webcrypto.subtle.importKey(
    format,
    pemDer(pem),
    { name: algorithm, hash: 'SHA-256' },
    false,
    [usage],
  )
}

async function failureCode(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run()
    return undefined
  } catch (error) {
    return (error as { code?: unknown }).code
  }
}

async function nodeAesGcmReference(
  key: Uint8Array,
  iv: Uint8Array,
  plaintext: string,
  aad: Uint8Array,
): Promise<{ ct: Uint8Array; tag: Uint8Array }> {
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(aad)
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  return { ct: new Uint8Array(ct), tag: new Uint8Array(cipher.getAuthTag()) }
}

async function main(): Promise<void> {
  console.log(`[${spec.label}] 产物验证`)

  // ---------- 1. 基线：产物存在 / 单行 / 无外部依赖 / 混淆 / 公开 API ----------
  verifyCommonBundle(v, { publicApis: PUBLIC_APIS })
  verifyObfuscatedConstants(v, {
    plaintext: ['AES_256_GCM', 'RSA-OAEP', 'decrypt-failed'],
    internalNames: [
      'resolveAesKey',
      'parseRequestEnvelopeObject',
      'importPemKey',
      'splitKeyBlob',
      'createPureJsRsaProvider',
      'PURE_JS_RSA_KEYGEN_RANDOM_BYTES',
    ],
  })

  // ---------- 2. VM：无 Node 全局加载，再注入标准 Web API 做行为验证 ----------
  const { sandbox: bareSandbox } = loadIifeInVm(v.min, {}, `${spec.basename}.min.js`)
  const bareApi = bareSandbox.WalnutCryptoSDK as unknown as CryptoModule | undefined
  v.check(
    typeof bareApi === 'object' && bareApi !== null && typeof bareApi.aesGcmEncrypt === 'function',
    'VM（无 require/crypto/TextEncoder）加载后挂载 globalThis.WalnutCryptoSDK 且 API 可调用',
  )
  const bareGlobalKeys = verifyVmGlobalKeys(v, bareSandbox, spec.globalName)
  const apiShapeComplete = PUBLIC_APIS.every(
    (name) => typeof bareApi === 'object' && bareApi !== null && name in bareApi,
  )
  verifyRuntimeApis(v, bareApi, PUBLIC_APIS)

  const { sandbox, context } = loadIifeInVm(
    v.min,
    { crypto: webcrypto, TextEncoder, TextDecoder },
    `${spec.basename}.min.js`,
  )
  const iife = sandbox.WalnutCryptoSDK as unknown as CryptoModule
  const injectedGlobalKeys = verifyVmGlobalKeys(v, sandbox, spec.globalName, [
    'crypto',
    'TextEncoder',
    'TextDecoder',
  ])
  v.check(typeof iife.aesGcmEncrypt === 'function', 'VM 注入 crypto/TextEncoder 后可取到 IIFE API')
  v.check(iife.V1_REQUEST_ENC === 'AES_256_GCM', 'VM IIFE 常量 V1_REQUEST_ENC 保留')

  const esm = (await import(
    pathToFileURL(path.join(v.distDir, 'index.js')).href
  )) as unknown as CryptoModule
  v.check(typeof esm.aesGcmEncrypt === 'function', 'ESM dist 可 import 并取到 aesGcmEncrypt')
  verifyRuntimeApis(v, esm, PUBLIC_APIS)
  // 包 exports 解析：Node ESM（import 条件）与 CJS（require 条件）都应拿到 dist 入口。
  const require = createRequire(import.meta.url)
  const selfEsm = (await import('@walnut/crypto-sdk')) as unknown as CryptoModule
  const selfCjs = require('@walnut/crypto-sdk') as CryptoModule
  v.check(
    typeof selfEsm.aesGcmEncrypt === 'function' && typeof selfCjs.aesGcmEncrypt === 'function',
    'Node exports 解析可用（import "@walnut/crypto-sdk" / require "@walnut/crypto-sdk"）',
  )
  v.check(esm.V1_REQUEST_ENC === iife.V1_REQUEST_ENC, 'ESM 与 IIFE 的 V1_REQUEST_ENC 一致')

  // ---------- 2b. 原语（自 sign-sdk 迁入）：SHA-256 / HMAC / HKDF / exportKey / 编码 KAT ----------
  const primitiveMessage = 'walnut-crypto-sdk:primitive-vector'
  const primitiveBytes = new TextEncoder().encode(primitiveMessage)
  const nodeSha = createHash('sha256').update(primitiveBytes).digest('hex')
  v.check(
    toBase64(esm.sha256Bytes(primitiveBytes)) ===
      toBase64(createHash('sha256').update(primitiveBytes).digest()),
    'ESM sha256Bytes 与 Node createHash 一致',
  )
  v.check(
    toBase64(iife.sha256Bytes(vmBytes(context, primitiveBytes))) ===
      toBase64(createHash('sha256').update(primitiveBytes).digest()),
    'IIFE/VM sha256Bytes 与 Node createHash 一致',
  )
  // RFC 4231 Test Case 2: key = "Jefe", data = "what do ya want for nothing?"
  const rfc4231Key = 'Jefe'
  const rfc4231Data = 'what do ya want for nothing?'
  const rfc4231Expected = '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843'
  v.check(
    esm.hmacSha256Hex(rfc4231Data, rfc4231Key) === rfc4231Expected &&
      iife.hmacSha256Hex(rfc4231Data, rfc4231Key) === rfc4231Expected &&
      createHmac('sha256', rfc4231Key).update(rfc4231Data, 'utf8').digest('hex') ===
        rfc4231Expected,
    'hmacSha256Hex RFC 4231 TC2（ESM / IIFE / Node 三方一致）',
  )
  v.check(
    (await esm.signHmacSha256Hex(primitiveMessage, 'walnut-key')) ===
      createHmac('sha256', 'walnut-key').update(primitiveMessage, 'utf8').digest('hex') &&
      (await iife.signHmacSha256Hex(primitiveMessage, 'walnut-key')) ===
        createHmac('sha256', 'walnut-key').update(primitiveMessage, 'utf8').digest('hex'),
    'signHmacSha256Hex（WebCrypto 优先 + 纯 JS 回退）与 Node HMAC 一致',
  )
  v.check(
    toBase64(esm.utf8Bytes('你好，walnut 🌰')) ===
      toBase64(Buffer.from('你好，walnut 🌰', 'utf8')) &&
      toBase64(iife.utf8Bytes('你好，walnut 🌰')) ===
        toBase64(Buffer.from('你好，walnut 🌰', 'utf8')),
    'utf8Bytes 与 Node UTF-8 编码逐字节一致（ESM / IIFE）',
  )
  const hkdfIkm = Uint8Array.from({ length: 22 }, () => 0x0b)
  const hkdfSalt = Uint8Array.from({ length: 13 }, (_, index) => index)
  const hkdfInfo = Uint8Array.from({ length: 10 }, (_, index) => 0xf0 + index)
  const nodeHkdf = Buffer.from(hkdfSync('sha256', hkdfIkm, hkdfSalt, hkdfInfo, 42)).toString('hex')
  v.check(
    Buffer.from(esm.hkdfSha256(hkdfIkm, hkdfSalt, hkdfInfo, 42)).toString('hex') === nodeHkdf &&
      Buffer.from(iife.hkdfSha256(hkdfIkm, hkdfSalt, hkdfInfo, 42)).toString('hex') === nodeHkdf,
    'hkdfSha256 RFC 5869 TC1 与 Node hkdfSync 一致（ESM / IIFE）',
  )
  v.check(
    toBase64(esm.base64ToBytesFlexible('Zm9v')) === toBase64(Buffer.from('foo')) &&
      toBase64(iife.base64ToBytesFlexible('Zm9v')) === toBase64(Buffer.from('foo')) &&
      toBase64(esm.base64ToBytesFlexible('_-7dzA')) ===
        toBase64(Buffer.from('_-7dzA', 'base64url')),
    'base64ToBytesFlexible 接受标准 / URL-safe / 无 padding（ESM / IIFE）',
  )
  const exportKeySeed = Buffer.from(new Uint8Array(64).fill(7)).toString('base64url')
  const nodeSubkey = Buffer.from(
    hkdfSync(
      'sha256',
      Buffer.from(exportKeySeed, 'base64url'),
      Buffer.from('walnut:export-key::'),
      Buffer.from('walnut:export-key-subkey:v1:only-purpose:'),
      32,
    ),
  ).toString('base64url')
  v.check(
    esm.isExportKey(exportKeySeed) &&
      iife.isExportKey(exportKeySeed) &&
      esm.deriveExportKeySubkey(exportKeySeed, { purpose: 'only-purpose' }) === nodeSubkey &&
      iife.deriveExportKeySubkey(exportKeySeed, { purpose: 'only-purpose' }) === nodeSubkey,
    'exportKey 校验 / 子密钥派生与 Node HKDF 向量一致（ESM / IIFE）',
  )
  const generatedExportKey = esm.generateExportKey(() => new Uint8Array(64).fill(7))
  v.check(
    generatedExportKey === exportKeySeed && esm.isExportKey(generatedExportKey),
    'generateExportKey 64B CSPRNG（可注入随机源）→ 86 字符 base64url',
  )
  v.check(nodeSha.length === 64, 'Node SHA-256 参考向量生成正常')

  // ---------- 3. AES-256-GCM：固定 key/iv/aad，与 Node aes-256-gcm 参考实现逐字节一致 ----------
  const key = Uint8Array.from({ length: 32 }, (_, index) => index + 1)
  const iv = Uint8Array.from({ length: 12 }, (_, index) => 0x10 + index)
  const aad = utf8('walnut-crypto-sdk:verify')
  const plaintext = 'walnut-crypto-sdk verify payload — AES-GCM 往返'
  const reference = await nodeAesGcmReference(key, iv, plaintext, aad)

  const esmParts = await esm.aesGcmEncrypt({ key, plaintext, iv, aad, crypto: webcrypto })
  v.check(
    toBase64(esmParts.ct) === toBase64(reference.ct) &&
      toBase64(esmParts.tag) === toBase64(reference.tag),
    'ESM AES-GCM 密文/tag 与 Node aes-256-gcm 参考向量一致',
  )

  const vmKey = vmBytes(context, key)
  const vmIv = vmBytes(context, iv)
  const vmAad = vmBytes(context, aad)
  const vmParts = await iife.aesGcmEncrypt({ key: vmKey, plaintext, iv: vmIv, aad: vmAad })
  v.check(
    toBase64(vmParts.ct) === toBase64(reference.ct) &&
      toBase64(vmParts.tag) === toBase64(reference.tag),
    'IIFE/VM AES-GCM 密文/tag 与 Node 参考向量一致',
  )
  v.check(
    toBase64(vmParts.iv) === toBase64(iv) && toBase64(vmParts.ct) === toBase64(esmParts.ct),
    'IIFE 与 ESM 的 AES-GCM 输出逐字节一致',
  )

  const esmDecrypted = await esm.aesGcmDecrypt({
    key,
    iv: outerBytes(esmParts.iv),
    ct: outerBytes(esmParts.ct),
    tag: outerBytes(esmParts.tag),
    aad,
    crypto: webcrypto,
  })
  v.check(esm.bytesToUtf8(esmDecrypted) === plaintext, 'ESM AES-GCM 往返还原明文')
  const vmDecrypted = await iife.aesGcmDecrypt({
    key: vmKey,
    iv: vmParts.iv,
    ct: vmParts.ct,
    tag: vmParts.tag,
    aad: vmAad,
  })
  v.check(iife.bytesToUtf8(vmDecrypted) === plaintext, 'IIFE/VM AES-GCM 往返还原明文')
  v.check(
    toBase64(outerBytes(vmDecrypted)) === toBase64(esmDecrypted),
    'ESM 与 IIFE 解出的明文字节一致',
  )

  // 跨实现：ESM 加密 → VM 解密；VM 加密 → ESM 解密（验证不同 VM 上下文不影响字节口径）
  const crossVm = await iife.aesGcmDecrypt({
    key: vmKey,
    iv: vmBytes(context, esmParts.iv),
    ct: vmBytes(context, esmParts.ct),
    tag: vmBytes(context, esmParts.tag),
    aad: vmAad,
  })
  v.check(iife.bytesToUtf8(crossVm) === plaintext, 'ESM 加密 → IIFE/VM 解密往返一致')
  const crossEsm = await esm.aesGcmDecrypt({
    key,
    iv: outerBytes(vmParts.iv),
    ct: outerBytes(vmParts.ct),
    tag: outerBytes(vmParts.tag),
    aad,
    crypto: webcrypto,
  })
  v.check(esm.bytesToUtf8(crossEsm) === plaintext, 'IIFE 加密 → ESM 解密往返一致')

  // combined 格式：iv|ct|tag 往返（ESM + IIFE）
  const combined = await esm.aesGcmEncryptCombined({ key, plaintext, iv, aad, crypto: webcrypto })
  const combinedVm = await iife.aesGcmEncryptCombined({
    key: vmKey,
    plaintext,
    iv: vmIv,
    aad: vmAad,
  })
  v.check(toBase64(combined) === toBase64(combinedVm), 'combined AES-GCM 输出 ESM/IIFE 一致')
  const reopened = await iife.aesGcmDecryptCombined({
    key: vmKey,
    payload: vmBytes(context, combined),
    aad: vmAad,
  })
  v.check(iife.bytesToUtf8(reopened) === plaintext, 'combined AES-GCM 跨实现（ESM→IIFE）往返一致')

  // AAD / tag 篡改必须被拒绝（typed CryptoError, code=decrypt-failed）
  const tamperedTag = vmBytes(context, reference.tag)
  tamperedTag[0] = (tamperedTag[0] ?? 0) ^ 0xff
  const tamperCode = await failureCode(() =>
    iife.aesGcmDecrypt({ key: vmKey, iv: vmIv, ct: vmParts.ct, tag: tamperedTag, aad: vmAad }),
  )
  v.check(
    tamperCode === 'decrypt-failed',
    'IIFE 注入篡改 tag 被拒绝（CryptoError code=decrypt-failed）',
  )
  const wrongAad = vmBytes(context, utf8('walnut-crypto-sdk:other-aad'))
  const aadCode = await failureCode(() =>
    iife.aesGcmDecrypt({ key: vmKey, iv: vmIv, ct: vmParts.ct, tag: vmParts.tag, aad: wrongAad }),
  )
  v.check(aadCode === 'decrypt-failed', 'IIFE AAD 不匹配被拒绝（CryptoError code=decrypt-failed）')
  let typedError = false
  try {
    await iife.aesGcmDecrypt({ key: vmKey, iv: vmIv, ct: vmParts.ct, tag: tamperedTag, aad: vmAad })
  } catch (error) {
    typedError = iife.isCryptoError(error)
  }
  v.check(typedError, 'AES 篡改错误是 typed CryptoError（isCryptoError=true）')

  // ---------- 4. RSA-OAEP-SHA256：ESM 生成/加密 ↔ IIFE 解密（双向） ----------
  const pem = await esm.generateRsaOaepKeyPairPem({ crypto: webcrypto })
  v.check(
    pem.publicKey.includes('BEGIN PUBLIC KEY') && pem.privateKey.includes('BEGIN PRIVATE KEY'),
    'ESM 生成 RSA-OAEP 2048 密钥对（PEM）',
  )
  v.check(
    esm.RSA_OAEP_MODULUS_LENGTH === 2048 && iife.RSA_OAEP_MODULUS_LENGTH === 2048,
    'RSA 模长常量 2048 保留',
  )

  const rsaPlain = 'rsa-oaep-verify-payload'
  const rsaCipher = await esm.rsaOaepEncrypt(pem.publicKey, rsaPlain, { crypto: webcrypto })
  const rsaDecryptedVm = await iife.rsaOaepDecrypt(pem.privateKey, vmBytes(context, rsaCipher))
  v.check(iife.bytesToUtf8(rsaDecryptedVm) === rsaPlain, 'ESM RSA 加密 → IIFE/VM 解密一致')

  const rsaCipherVm = await iife.rsaOaepEncrypt(pem.publicKey, 'rsa-oaep-from-vm')
  const rsaDecryptedEsm = await esm.rsaOaepDecrypt(pem.privateKey, outerBytes(rsaCipherVm), {
    crypto: webcrypto,
  })
  v.check(esm.bytesToUtf8(rsaDecryptedEsm) === 'rsa-oaep-from-vm', 'IIFE RSA 加密 → ESM 解密一致')

  const rsaTampered = outerBytes(rsaCipher)
  rsaTampered[0] = (rsaTampered[0] ?? 0) ^ 0xff
  const rsaCode = await failureCode(() =>
    esm.rsaOaepDecrypt(pem.privateKey, rsaTampered, { crypto: webcrypto }),
  )
  v.check(rsaCode === 'decrypt-failed', 'RSA-OAEP 篡改密文被拒绝（code=decrypt-failed）')

  // ---------- 5. v1 信封：seal/open 双向 + encode/decode 跨实现一致 ----------
  const v1Plain = 'v1-envelope-verify: 中文 / emoji 🔐'
  const envelope = await esm.sealV1Envelope({
    plaintext: v1Plain,
    recipientPublicKeyPem: pem.publicKey,
    crypto: webcrypto,
  })
  v.check(
    envelope.enc === 'AES_256_GCM' &&
      typeof envelope.key === 'string' &&
      typeof envelope.iv === 'string' &&
      typeof envelope.ct === 'string' &&
      typeof envelope.tag === 'string',
    'ESM sealV1Envelope 产出 {enc,key,iv,ct,tag}',
  )
  const openedVm = await iife.openV1Envelope(
    vmToContext(context, envelope) as Record<string, unknown>,
    pem.privateKey,
  )
  v.check(openedVm === v1Plain, 'ESM v1 seal → IIFE/VM open 往返一致')

  const vmEnvelope = await iife.sealV1Envelope({
    plaintext: v1Plain,
    recipientPublicKeyPem: pem.publicKey,
  })
  const openedEsm = await esm.openV1Envelope(
    JSON.parse(JSON.stringify(vmEnvelope)) as Record<string, unknown>,
    pem.privateKey,
    { crypto: webcrypto },
  )
  v.check(openedEsm === v1Plain, 'IIFE v1 seal → ESM open 往返一致')

  const encoded = esm.encodeV1RequestEnvelope(envelope)
  const decodedVm = iife.decodeV1RequestEnvelope(encoded)
  v.check(
    decodedVm.enc === envelope.enc &&
      decodedVm.key === envelope.key &&
      decodedVm.iv === envelope.iv &&
      decodedVm.ct === envelope.ct &&
      decodedVm.tag === envelope.tag,
    'ESM encodeV1RequestEnvelope → IIFE decodeV1RequestEnvelope 字段一致',
  )
  const encodedVm = iife.encodeV1RequestEnvelope(
    vmToContext(context, envelope) as Record<string, unknown>,
  )
  const decodedEsm = esm.decodeV1RequestEnvelope(encodedVm)
  v.check(
    encodedVm === encoded && decodedEsm.ct === envelope.ct,
    'IIFE encode → ESM decode 与 ESM 编码逐字节一致',
  )

  // 篡改 v1 密文应失败（typed CryptoError）
  const tamperedEnvelope = { ...envelope, ct: `${String(envelope.ct).slice(0, -4)}AAAA` }
  const v1Code = await failureCode(() =>
    esm.openV1Envelope(tamperedEnvelope, pem.privateKey, { crypto: webcrypto }),
  )
  v.check(v1Code === 'decrypt-failed', 'v1 信封篡改密文被拒绝（code=decrypt-failed）')

  // ---------- 6. pure-JS fallback 子路径：主包隔离 / 外部依赖 / VM 互操作 ----------
  const fallbackDir = path.join(v.distDir, 'rsa-purejs')
  const fallbackSources: Record<string, string> = {}
  for (const name of ['index.js', 'index.cjs', 'index.d.ts', 'rsa-purejs.iife.js']) {
    const file = path.join(fallbackDir, name)
    const present = existsSync(file)
    v.check(present, `dist/rsa-purejs/${name} 存在`)
    fallbackSources[name] = present ? readFileSync(file, 'utf8') : ''
  }
  const fallbackEsm = fallbackSources['index.js'] ?? ''
  const fallbackCjs = fallbackSources['index.cjs'] ?? ''
  const fallbackDts = fallbackSources['index.d.ts'] ?? ''
  const fallbackIife = fallbackSources['rsa-purejs.iife.js'] ?? ''
  const fallbackIifePath = path.join(fallbackDir, 'rsa-purejs.iife.js')
  const fallbackIifeBytes = existsSync(fallbackIifePath) ? statSync(fallbackIifePath).size : 0

  // 主入口 / 主 IIFE 绝不引用 fallback 或 node-rsa。
  const mainEsmSpecs = collectModuleSpecifiers(v.esm, 'esm')
  const mainCjsSpecs = collectModuleSpecifiers(v.cjs, 'cjs')
  v.check(
    !mainEsmSpecs.includes('node-rsa') && !mainCjsSpecs.includes('node-rsa'),
    '主入口 ESM/CJS 不 import/require node-rsa',
  )
  v.check(
    !v.iife.includes('node-rsa') && !v.min.includes('node-rsa'),
    '主 IIFE / 混淆产物不包含 node-rsa',
  )
  v.check(
    !v.iife.includes('createPureJsRsaProvider') &&
      !v.min.includes('createPureJsRsaProvider') &&
      !v.esm.includes('createPureJsRsaProvider'),
    '主入口 / 主 IIFE 不导出 / 不内联纯 JS provider 实现',
  )

  // fallback 子路径：ESM/CJS 仅把 node-rsa 当外部依赖；d.ts / IIFE / 常量齐全。
  const fallbackEsmSpecs = collectModuleSpecifiers(fallbackEsm, 'esm')
  const fallbackCjsSpecs = collectModuleSpecifiers(fallbackCjs, 'cjs')
  v.check(
    fallbackEsmSpecs.length === 1 && fallbackEsmSpecs[0] === 'node-rsa',
    `fallback ESM 仅外部依赖 node-rsa（实际：${fallbackEsmSpecs.join(', ') || '无'}）`,
  )
  v.check(
    fallbackCjsSpecs.length === 1 && fallbackCjsSpecs[0] === 'node-rsa',
    `fallback CJS 仅外部依赖 node-rsa（实际：${fallbackCjsSpecs.join(', ') || '无'}）`,
  )
  v.check(
    fallbackEsm.includes('createPureJsRsaProvider') &&
      fallbackEsm.includes('PURE_JS_RSA_KEYGEN_RANDOM_BYTES'),
    'fallback ESM 暴露 createPureJsRsaProvider 与随机常量',
  )
  v.check(
    fallbackDts.includes('createPureJsRsaProvider') &&
      fallbackDts.includes('PureJsRsaRandomSource'),
    'fallback d.ts 含 createPureJsRsaProvider / PureJsRsaRandomSource',
  )
  v.check(
    fallbackIife.includes('WalnutCryptoRsaPureJs') &&
      !/\brequire\s*\(/.test(fallbackIife) &&
      !/node:crypto/.test(fallbackIife) &&
      !/\beval\s*\(/.test(fallbackIife) &&
      !/\bnew\s+Function\b/.test(fallbackIife),
    'fallback IIFE 自包含（node-rsa browser 入口内联；无 require / node:crypto / eval）',
  )

  const vmRandomShim = {
    getRandomValues: (target: Uint8Array): Uint8Array => {
      const bytes = randomBytes(target.length)
      for (let index = 0; index < target.length; index += 1) target[index] = bytes[index] ?? 0
      return target
    },
  }
  const { sandbox: fallbackSandbox, context: fallbackContext } = loadIifeInVm(
    fallbackIife,
    { TextEncoder, TextDecoder, atob, btoa, crypto: vmRandomShim },
    'rsa-purejs.iife.js',
  )
  const fallbackApi = fallbackSandbox.WalnutCryptoRsaPureJs as unknown as PureJsRsaVmApi | undefined
  v.check(
    typeof fallbackApi?.createPureJsRsaProvider === 'function',
    'VM 加载 fallback IIFE 并暴露 createPureJsRsaProvider',
  )
  const fallbackGlobalKeys = verifyVmGlobalKeys(v, fallbackSandbox, 'WalnutCryptoRsaPureJs', [
    'TextEncoder',
    'TextDecoder',
    'atob',
    'btoa',
    'crypto',
  ])

  let fallbackVmKeygenMs = 0
  let fallbackRandomBytesUsed = 0
  let fallbackRandomEnsureCalls: number[] = []

  if (fallbackApi !== undefined) {
    v.check(
      fallbackApi.PURE_JS_RSA_PSS_SALT_LENGTH === 32 &&
        fallbackApi.PURE_JS_RSA_KEYGEN_RANDOM_BYTES === 512 * 1024 &&
        fallbackApi.PURE_JS_RSA_RECOMMENDED_RANDOM_POOL_BYTES === 512 * 1024,
      'fallback 常量：PSS salt32 / keygen 预留 512KiB / 建议池 512KiB',
    )
    const vmProvider = fallbackApi.createPureJsRsaProvider()
    v.check(
      vmProvider.kind === 'pure-js' &&
        vmProvider.capabilities.nonExportable === false &&
        vmProvider.capabilities.oaepSha256 === true &&
        vmProvider.capabilities.pssSha256 === true,
      'VM pure-js provider：kind= pure-js、nonExportable=false、OAEP/PSS 能力为真',
    )
    const vmKeygenStarted = performance.now()
    const vmPair = await vmProvider.generateKeyPair()
    fallbackVmKeygenMs = Math.round(performance.now() - vmKeygenStarted)
    const vmPublicPem = await vmProvider.exportPublicKeyPem(vmPair.publicKey)
    const vmPrivatePem = await vmProvider.exportPrivateKeyPem(vmPair.privateKey)
    v.check(
      vmPublicPem.startsWith('-----BEGIN PUBLIC KEY-----') &&
        vmPrivatePem.startsWith('-----BEGIN PRIVATE KEY-----') &&
        !vmPublicPem.includes('\r') &&
        !vmPrivatePem.includes('\r') &&
        !vmPublicPem.endsWith('\n') &&
        !vmPrivatePem.endsWith('\n'),
      'VM pure-js keygen → SPKI/PKCS#8 PEM（LF、无尾随换行）',
    )

    const hostOaepPublic = await importHostKey(vmPublicPem, 'spki', 'RSA-OAEP', 'encrypt')
    const hostOaepPrivate = await importHostKey(vmPrivatePem, 'pkcs8', 'RSA-OAEP', 'decrypt')
    const vmAesKey = Uint8Array.from({ length: 32 }, (_, index) => index + 1)
    const vmKeyBlob = Uint8Array.from({ length: 60 }, (_, index) => (index * 3) % 256)

    const hostCipher32 = new Uint8Array(
      await webcrypto.subtle.encrypt({ name: 'RSA-OAEP' }, hostOaepPublic, vmAesKey),
    )
    const vmPlain32 = await vmProvider.decryptOaep({
      privateKey: vmPair.privateKey,
      ciphertext: vmBytes(fallbackContext, hostCipher32),
    })
    v.check(
      toBase64(outerBytes(vmPlain32)) === toBase64(vmAesKey),
      'WebCrypto RSA-OAEP-SHA256 加密 32B aesKey → VM pure-js 解密逐字节相等',
    )
    const hostCipher60 = new Uint8Array(
      await webcrypto.subtle.encrypt({ name: 'RSA-OAEP' }, hostOaepPublic, vmKeyBlob),
    )
    const vmPlain60 = await vmProvider.decryptOaep({
      privateKey: vmPair.privateKey,
      ciphertext: vmBytes(fallbackContext, hostCipher60),
    })
    v.check(
      toBase64(outerBytes(vmPlain60)) === toBase64(vmKeyBlob),
      'WebCrypto 加密 60B key|iv|tag blob → VM pure-js 解密逐字节相等',
    )

    const vmCipher32 = await vmProvider.encryptOaep({
      publicKey: vmPair.publicKey,
      plaintext: vmBytes(fallbackContext, vmAesKey),
    })
    v.check(vmCipher32.length === 256, 'VM pure-js 加密 32B → 256B 密文')
    const hostPlain32 = new Uint8Array(
      await webcrypto.subtle.decrypt({ name: 'RSA-OAEP' }, hostOaepPrivate, outerBytes(vmCipher32)),
    )
    v.check(
      toBase64(hostPlain32) === toBase64(vmAesKey),
      'VM pure-js 加密 32B → WebCrypto 解密逐字节相等',
    )

    const maxPlain = Uint8Array.from({ length: 190 }, (_, index) => index % 251)
    const hostCipher190 = new Uint8Array(
      await webcrypto.subtle.encrypt({ name: 'RSA-OAEP' }, hostOaepPublic, maxPlain),
    )
    const vmPlain190 = await vmProvider.decryptOaep({
      privateKey: vmPair.privateKey,
      ciphertext: vmBytes(fallbackContext, hostCipher190),
    })
    v.check(
      toBase64(outerBytes(vmPlain190)) === toBase64(maxPlain),
      '边界 190B：WebCrypto 加密 → VM pure-js 解密逐字节相等',
    )
    const vmCipher190 = await vmProvider.encryptOaep({
      publicKey: vmPair.publicKey,
      plaintext: vmBytes(fallbackContext, maxPlain),
    })
    v.check(vmCipher190.length === 256, '边界 190B：VM pure-js 密文 256B（未触发分块）')
    const hostPlain190 = new Uint8Array(
      await webcrypto.subtle.decrypt(
        { name: 'RSA-OAEP' },
        hostOaepPrivate,
        outerBytes(vmCipher190),
      ),
    )
    v.check(
      toBase64(hostPlain190) === toBase64(maxPlain),
      '边界 190B：VM pure-js 加密 → WebCrypto 解密逐字节相等',
    )

    const longCode = await failureCode(() =>
      vmProvider.encryptOaep({ publicKey: vmPair.publicKey, plaintext: new Uint8Array(191) }),
    )
    v.check(
      longCode === 'payload-too-large',
      'VM pure-js 191B → payload-too-large（预卡，不产出 512B）',
    )

    const tamperedFallback = vmBytes(fallbackContext, hostCipher32)
    tamperedFallback[0] = (tamperedFallback[0] ?? 0) ^ 0xff
    const fallbackTamperCode = await failureCode(() =>
      vmProvider.decryptOaep({
        privateKey: vmPair.privateKey,
        ciphertext: tamperedFallback,
      }),
    )
    v.check(fallbackTamperCode === 'decrypt-failed', 'VM pure-js 篡改密文 → decrypt-failed')

    const wrongFallbackPem = await esm.generateRsaOaepKeyPairPem({ crypto: webcrypto })
    const wrongFallbackPrivate = await vmProvider.importPrivateKey(wrongFallbackPem.privateKey)
    const wrongKeyCode = await failureCode(() =>
      vmProvider.decryptOaep({
        privateKey: wrongFallbackPrivate,
        ciphertext: vmBytes(fallbackContext, hostCipher32),
      }),
    )
    v.check(wrongKeyCode === 'decrypt-failed', 'VM pure-js 错误私钥 → decrypt-failed')
    const shortCipherCode = await failureCode(() =>
      vmProvider.decryptOaep({
        privateKey: vmPair.privateKey,
        ciphertext: vmBytes(fallbackContext, hostCipher32.subarray(0, 255)),
      }),
    )
    v.check(shortCipherCode === 'decrypt-failed', 'VM pure-js 255B 密文 → decrypt-failed')

    const pssMessage = utf8('walnut-crypto-sdk:purejs-pss')
    const vmSignature = await vmProvider.signPss({
      privateKey: vmPair.privateKey,
      message: pssMessage,
    })
    v.check(vmSignature.length === 256, 'VM pure-js PSS 签名 256B')
    const hostPssPublic = await importHostKey(vmPublicPem, 'spki', 'RSA-PSS', 'verify')
    const hostPssPrivate = await importHostKey(vmPrivatePem, 'pkcs8', 'RSA-PSS', 'sign')
    const pssSignedByVm = await webcrypto.subtle.verify(
      { name: 'RSA-PSS', saltLength: 32 },
      hostPssPublic,
      outerBytes(vmSignature),
      pssMessage,
    )
    v.check(pssSignedByVm, 'VM pure-js PSS（显式 SHA-256/salt32）→ WebCrypto RSA-PSS 验证通过')
    const tamperedSignature = outerBytes(vmSignature)
    tamperedSignature[0] = (tamperedSignature[0] ?? 0) ^ 0xff
    const pssBad = await vmProvider.verifyPss({
      publicKey: vmPair.publicKey,
      message: pssMessage,
      signature: vmBytes(fallbackContext, tamperedSignature),
    })
    v.check(pssBad === false, 'VM pure-js PSS 篡改签名 → verify=false')
    const hostSignature = new Uint8Array(
      await webcrypto.subtle.sign({ name: 'RSA-PSS', saltLength: 32 }, hostPssPrivate, pssMessage),
    )
    const pssFromHost = await vmProvider.verifyPss({
      publicKey: vmPair.publicKey,
      message: pssMessage,
      signature: vmBytes(fallbackContext, hostSignature),
    })
    v.check(pssFromHost === true, 'WebCrypto RSA-PSS 签名 → VM pure-js verify=true')
  }

  // 无全局 crypto、只注入 random source 的 VM（miniapp wx 池形态）：RNG 注入 +
  // 耗尽 fail-closed + keygen 随机消耗。固定种子流让消耗可重复；真实素数搜索是
  // 长尾（v0.4.5 发版电池 339,633 B），不能把某次样本当作稳定上界。
  let deterministicCounter = 0
  const nextInjectedBytes = (length: number): Uint8Array => {
    const bytes = new Uint8Array(length)
    let offset = 0
    while (offset < length) {
      const block = createHash('sha256')
        .update(`walnut-crypto-sdk:rsa-purejs-test:${deterministicCounter}`)
        .digest()
      deterministicCounter += 1
      const take = Math.min(block.length, length - offset)
      bytes.set(block.subarray(0, take), offset)
      offset += take
    }
    return bytes
  }
  const rngState = {
    used: 0,
    failAfter: Number.POSITIVE_INFINITY,
    ensureCalls: [] as number[],
  }
  const injectedRandom = {
    ensureCapacity: async (needed: number) => {
      rngState.ensureCalls.push(needed)
      if (rngState.used + needed > rngState.failAfter) throw new Error('random pool insufficient')
    },
    fillRandom: (target: Uint8Array) => {
      if (rngState.used + target.length > rngState.failAfter) throw new Error('random exhausted')
      const bytes = nextInjectedBytes(target.length)
      for (let index = 0; index < target.length; index += 1) target[index] = bytes[index] ?? 0
      rngState.used += target.length
    },
  }
  const { sandbox: randomSandbox } = loadIifeInVm(
    fallbackIife,
    { TextEncoder, TextDecoder, atob, btoa, rsaPool: injectedRandom },
    'rsa-purejs.iife.js',
  )
  v.check(randomSandbox.crypto === undefined, 'VM 无全局 crypto（仅注入 random source）')
  const randomApi = randomSandbox.WalnutCryptoRsaPureJs as unknown as PureJsRsaVmApi | undefined
  if (randomApi !== undefined) {
    const randomProvider = randomApi.createPureJsRsaProvider({ random: randomSandbox.rsaPool })
    const beforeKeygen = rngState.used
    const randomPair = await randomProvider.generateKeyPairPem()
    fallbackRandomBytesUsed = rngState.used - beforeKeygen
    fallbackRandomEnsureCalls = [...rngState.ensureCalls]
    v.check(
      rngState.ensureCalls.includes(randomApi.PURE_JS_RSA_KEYGEN_RANDOM_BYTES),
      `VM 注入 RNG：keygen 前调用 ensureCapacity(${randomApi.PURE_JS_RSA_KEYGEN_RANDOM_BYTES})`,
    )
    v.check(
      fallbackRandomBytesUsed > 8_000 &&
        fallbackRandomBytesUsed < randomApi.PURE_JS_RSA_RECOMMENDED_RANDOM_POOL_BYTES,
      `VM 无全局 crypto + 固定种子注入 RNG keygen 成功（固定样本消耗 ${fallbackRandomBytesUsed}B；推荐池 ${randomApi.PURE_JS_RSA_RECOMMENDED_RANDOM_POOL_BYTES}B 是长尾余量，非上界保证）`,
    )
    v.check(
      randomPair.publicKey.startsWith('-----BEGIN PUBLIC KEY-----'),
      'VM 注入 RNG keygen 产出 SPKI PEM',
    )
    const randomPublic = await randomProvider.importPublicKey(randomPair.publicKey)
    const randomPrivate = await randomProvider.importPrivateKey(randomPair.privateKey)
    const randomAesKey = Uint8Array.from({ length: 32 }, (_, index) => 0xa0 + index)
    const randomCipher = await randomProvider.encryptOaep({
      publicKey: randomPublic,
      plaintext: randomAesKey,
    })
    const randomPlain = await randomProvider.decryptOaep({
      privateKey: randomPrivate,
      ciphertext: randomCipher,
    })
    v.check(
      toBase64(outerBytes(randomPlain)) === toBase64(randomAesKey),
      'VM 无全局 crypto + 注入 RNG 的 OAEP 往返一致',
    )
    const randomSignature = await randomProvider.signPss({
      privateKey: randomPrivate,
      message: 'injected-rng',
    })
    v.check(
      (await randomProvider.verifyPss({
        publicKey: randomPublic,
        message: 'injected-rng',
        signature: randomSignature,
      })) === true,
      'VM 无全局 crypto + 注入 RNG 的 PSS 往返一致',
    )

    rngState.failAfter = 0
    const exhaustedEncrypt = await failureCode(() =>
      randomProvider.encryptOaep({ publicKey: randomPublic, plaintext: randomAesKey }),
    )
    v.check(
      exhaustedEncrypt === 'unsupported',
      'VM 注入 RNG 耗尽 → CryptoError(unsupported)（fail-closed，不回落 Math.random）',
    )
    const exhaustedKeygen = await failureCode(() => randomProvider.generateKeyPairPem())
    v.check(
      exhaustedKeygen === 'unsupported',
      'VM 注入 RNG 池不足 → keygen CryptoError(unsupported)',
    )
    rngState.failAfter = Number.POSITIVE_INFINITY
    const recoveredCipher = await randomProvider.encryptOaep({
      publicKey: randomPublic,
      plaintext: randomAesKey,
    })
    const recoveredPlain = await randomProvider.decryptOaep({
      privateKey: randomPrivate,
      ciphertext: recoveredCipher,
    })
    v.check(
      toBase64(outerBytes(recoveredPlain)) === toBase64(randomAesKey),
      'VM 注入 RNG 恢复后 provider 继续工作（randomBytes 注入已还原）',
    )
  }

  // ---------- 7. P-256 / ES256 子路径：产物隔离、golden 向量、WebCrypto ↔ pure-js ↔ Node 互验 ----------
  const p256Dir = path.join(v.distDir, 'p256')
  const p256Files: Record<string, string> = {}
  for (const name of ['index.js', 'index.cjs', 'index.d.ts', 'p256.iife.js']) {
    const present = existsSync(path.join(p256Dir, name))
    v.check(present, `dist/p256/${name} 存在`)
    p256Files[name] = present ? readFileSync(path.join(p256Dir, name), 'utf8') : ''
  }
  const pureP256Dir = path.join(v.distDir, 'p256-purejs')
  const pureP256Files: Record<string, string> = {}
  for (const name of ['index.js', 'index.cjs', 'index.d.ts', 'p256-purejs.iife.js']) {
    const present = existsSync(path.join(pureP256Dir, name))
    v.check(present, `dist/p256-purejs/${name} 存在`)
    pureP256Files[name] = present ? readFileSync(path.join(pureP256Dir, name), 'utf8') : ''
  }
  const p256EsmText = p256Files['index.js'] ?? ''
  const p256CjsText = p256Files['index.cjs'] ?? ''
  const p256DtsText = p256Files['index.d.ts'] ?? ''
  const p256IifeText = p256Files['p256.iife.js'] ?? ''
  const pureP256EsmText = pureP256Files['index.js'] ?? ''
  const pureP256CjsText = pureP256Files['index.cjs'] ?? ''
  const pureP256DtsText = pureP256Files['index.d.ts'] ?? ''
  const pureP256IifeText = pureP256Files['p256-purejs.iife.js'] ?? ''

  // 主入口 / 主 IIFE 保持不含 noble / P-256 子路径：主包体积与 v1 行为不变。
  const mainSpecsAfterP256 = [
    ...collectModuleSpecifiers(v.esm, 'esm'),
    ...collectModuleSpecifiers(v.cjs, 'cjs'),
  ]
  v.check(
    !mainSpecsAfterP256.some((name) => name.includes('noble') || name.includes('p256')),
    '主入口 ESM/CJS 不 import noble / P-256 子路径',
  )
  v.check(
    !v.esm.includes('verifyP256Sha256') &&
      !v.esm.includes('createPureJsP256Provider') &&
      !v.iife.includes('WalnutCryptoP256') &&
      !v.min.includes('WalnutCryptoP256'),
    '主入口 / 主 IIFE / 混淆产物不内联 / 不导出 P-256 实现',
  )

  const p256EsmSpecs = collectModuleSpecifiers(p256EsmText, 'esm')
  const p256CjsSpecs = collectModuleSpecifiers(p256CjsText, 'cjs')
  v.check(
    p256EsmSpecs.length === 1 && p256EsmSpecs[0] === '@noble/hashes/sha2.js',
    `p256 ESM 仅外部依赖 @noble/hashes/sha2.js（实际：${p256EsmSpecs.join(', ') || '无'}）`,
  )
  v.check(
    p256CjsSpecs.length === 1 && p256CjsSpecs[0] === '@noble/hashes/sha2.js',
    `p256 CJS 仅外部依赖 @noble/hashes/sha2.js（实际：${p256CjsSpecs.join(', ') || '无'}）`,
  )
  v.check(
    p256EsmSpecs.every((name) => !name.includes('noble/curves')) &&
      p256CjsSpecs.every((name) => !name.includes('noble/curves')) &&
      !p256IifeText.includes('PURE_JS_P256_KEYGEN_RANDOM_BYTES') &&
      !p256IifeText.includes('createPureJsP256Provider'),
    'p256（WebCrypto）ESM/CJS/IIFE 不引用 @noble/curves / pure-js 实现',
  )
  v.check(
    p256DtsText.includes('verifyP256Sha256') &&
      p256DtsText.includes('P256Provider') &&
      p256DtsText.includes('P256_KID_PATTERN'),
    'p256 d.ts 含 P-256 API / 类型 / 常量',
  )
  v.check(
    p256IifeText.includes('WalnutCryptoP256') &&
      !/\brequire\s*\(/.test(p256IifeText) &&
      !/node:crypto/.test(p256IifeText) &&
      !/\beval\s*\(/.test(p256IifeText) &&
      !/\bnew\s+Function\b/.test(p256IifeText),
    'p256 IIFE 自包含（内联 SHA-256；无 require / node:crypto / eval）',
  )

  const expectedPureP256Specs = [
    '@noble/curves/abstract/weierstrass.js',
    '@noble/curves/nist.js',
    '@noble/hashes/sha2.js',
  ]
  const pureP256EsmSpecs = collectModuleSpecifiers(pureP256EsmText, 'esm')
  const pureP256CjsSpecs = collectModuleSpecifiers(pureP256CjsText, 'cjs')
  v.check(
    JSON.stringify(pureP256EsmSpecs) === JSON.stringify(expectedPureP256Specs),
    `p256-purejs ESM 外部依赖仅 noble（实际：${pureP256EsmSpecs.join(', ') || '无'}）`,
  )
  v.check(
    JSON.stringify(pureP256CjsSpecs) === JSON.stringify(expectedPureP256Specs),
    `p256-purejs CJS 外部依赖仅 noble（实际：${pureP256CjsSpecs.join(', ') || '无'}）`,
  )
  v.check(
    pureP256DtsText.includes('createPureJsP256Provider') &&
      pureP256DtsText.includes('createP256PureJsProvider') &&
      pureP256DtsText.includes('PURE_JS_P256_KEYGEN_RANDOM_BYTES') &&
      !/from\s+['"]@noble\//.test(pureP256DtsText) &&
      !/import\s*\(\s*['"]@noble\//.test(pureP256DtsText),
    'p256-purejs d.ts 含 pure-JS API 且不 import noble 类型',
  )
  v.check(
    pureP256IifeText.includes('WalnutCryptoP256PureJs') &&
      !/\brequire\s*\(/.test(pureP256IifeText) &&
      !/node:crypto/.test(pureP256IifeText) &&
      !/\beval\s*\(/.test(pureP256IifeText) &&
      !/\bnew\s+Function\b/.test(pureP256IifeText),
    'p256-purejs IIFE 自包含（内联 noble curves/hashes；无 require / node:crypto / eval）',
  )

  // Node exports 解析 + golden 向量（ESM / CJS / pure-js 四方一致）。
  const p256EsmApi = (await import(
    pathToFileURL(path.join(p256Dir, 'index.js')).href
  )) as unknown as P256VmApi
  const p256CjsApi = require('@walnut/crypto-sdk/p256') as unknown as P256VmApi
  const pureP256EsmApi = (await import(
    pathToFileURL(path.join(pureP256Dir, 'index.js')).href
  )) as unknown as P256PureJsVmApi
  const pureP256CjsApi = require('@walnut/crypto-sdk/p256-purejs') as unknown as P256PureJsVmApi
  v.check(
    typeof p256EsmApi.verifyP256Sha256 === 'function' &&
      typeof p256CjsApi.verifyP256Sha256 === 'function',
    'Node exports 解析：import / require "@walnut/crypto-sdk/p256" 可用',
  )
  v.check(
    typeof pureP256EsmApi.createPureJsP256Provider === 'function' &&
      typeof pureP256CjsApi.createPureJsP256Provider === 'function' &&
      typeof pureP256EsmApi.createP256PureJsProvider === 'function' &&
      typeof pureP256CjsApi.createP256PureJsProvider === 'function',
    'Node exports 解析：import / require "@walnut/crypto-sdk/p256-purejs" 可用（含 CJS require(esm) noble）',
  )

  const goldenSignatureRaw = Buffer.from(P256_GOLDEN.signatureHex, 'hex')
  const goldenSignatureB64 = goldenSignatureRaw.toString('base64url')
  const goldenFingerprint = p256EsmApi.p256Fingerprint(P256_GOLDEN.spki)
  v.check(
    goldenFingerprint.fp === P256_GOLDEN.fp && goldenFingerprint.kid === P256_GOLDEN.kid,
    'golden SPKI → fp / kid 与 protocol / ADR 向量一致',
  )
  v.check(
    pureP256EsmApi.p256Fingerprint(P256_GOLDEN.spki).kid === P256_GOLDEN.kid &&
      pureP256CjsApi.p256Fingerprint(P256_GOLDEN.spki).kid === P256_GOLDEN.kid,
    'pure-js ESM/CJS 派生同一 kid（同值对拍）',
  )
  v.check(
    p256EsmApi.isP256Spki(P256_GOLDEN.spki) &&
      !p256EsmApi.isP256Spki(`${P256_GOLDEN.spki}=`) &&
      !p256EsmApi.isP256Spki('AAAA'),
    'isP256Spki 接受 canonical SPKI、拒绝 padding / 非法输入',
  )
  v.check(
    (await p256EsmApi.verifyP256Sha256(
      P256_GOLDEN.spki,
      P256_GOLDEN.message,
      goldenSignatureB64,
    )) &&
      (await p256CjsApi.verifyP256Sha256(
        P256_GOLDEN.spki,
        P256_GOLDEN.message,
        goldenSignatureB64,
      )) &&
      (await pureP256EsmApi.verifyP256Sha256(
        P256_GOLDEN.spki,
        P256_GOLDEN.message,
        goldenSignatureB64,
      )) &&
      (await pureP256CjsApi.verifyP256Sha256(
        P256_GOLDEN.spki,
        P256_GOLDEN.message,
        goldenSignatureB64,
      )),
    'golden ES256 签名：WebCrypto ESM/CJS + pure-js ESM/CJS 全部 verify=true',
  )
  v.check(
    nodeVerifyP256(P256_GOLDEN.spki, P256_GOLDEN.message, goldenSignatureRaw),
    'Node crypto（dsaEncoding=ieee-p1363）验证 golden ES256 签名',
  )

  // WebCrypto IIFE（VM）：生成 / 签名 / 验签，与宿主 / Node 双向互验。
  const { sandbox: p256Sandbox, context: p256Context } = loadIifeInVm(
    p256IifeText,
    { crypto: webcrypto, TextEncoder, TextDecoder },
    'p256.iife.js',
  )
  const p256VmApi = p256Sandbox.WalnutCryptoP256 as unknown as P256VmApi | undefined
  v.check(
    typeof p256VmApi?.verifyP256Sha256 === 'function',
    'VM 加载 p256 IIFE 并暴露 WalnutCryptoP256',
  )
  const p256VmGlobalKeys = verifyVmGlobalKeys(v, p256Sandbox, 'WalnutCryptoP256', [
    'crypto',
    'TextEncoder',
    'TextDecoder',
  ])
  let p256WebCryptoCrossOk = false
  let p256HighSOk = false
  if (p256VmApi !== undefined) {
    v.check(
      await p256VmApi.verifyP256Sha256(P256_GOLDEN.spki, P256_GOLDEN.message, goldenSignatureB64),
      'VM WebCrypto 验证 golden 签名',
    )
    p256HighSOk = await p256VmApi.verifyP256Sha256(
      P256_GOLDEN.spki,
      P256_GOLDEN.message,
      vmBytes(p256Context, p256HighSVariant(goldenSignatureRaw)),
    )
    v.check(p256HighSOk, 'VM WebCrypto 接受 high-S（ADR：无 low-S wire 约束）')
    const vmPair = await p256VmApi.generateP256KeyPair()
    v.check(
      p256EsmApi.isP256Spki(vmPair.spki) &&
        vmPair.kid === p256EsmApi.p256Fingerprint(vmPair.spki).kid,
      'VM WebCrypto keygen → canonical SPKI + 一致 kid',
    )
    const vmSig = await p256VmApi.signP256Sha256(vmPair.privateKey, 'vm-webcrypto-to-host')
    v.check(
      (await p256EsmApi.verifyP256Sha256(vmPair.spki, 'vm-webcrypto-to-host', vmSig)) &&
        nodeVerifyP256(vmPair.spki, 'vm-webcrypto-to-host', Buffer.from(vmSig, 'base64url')),
      'VM WebCrypto 签名 → 宿主 WebCrypto + Node crypto 验证通过',
    )
    const hostPair = await p256EsmApi.generateP256KeyPair()
    const hostSig = await p256EsmApi.signP256Sha256(hostPair.privateKey, 'host-to-vm-webcrypto')
    v.check(
      await p256VmApi.verifyP256Sha256(hostPair.spki, 'host-to-vm-webcrypto', hostSig),
      '宿主 WebCrypto 签名 → VM WebCrypto 验证通过',
    )
    v.check(
      (await p256VmApi.verifyP256Sha256(vmPair.spki, 'tampered-message', vmSig)) === false,
      'VM WebCrypto 篡改消息 → verify=false',
    )
    p256WebCryptoCrossOk = true
  }

  // pure-JS IIFE（VM）：无 crypto 可加载 / 验签；无 RNG 的 keygen fail-closed。
  const { sandbox: pureBareSandbox } = loadIifeInVm(
    pureP256IifeText,
    { TextEncoder, TextDecoder },
    'p256-purejs.iife.js',
  )
  const pureBareApi = pureBareSandbox.WalnutCryptoP256PureJs as P256PureJsVmApi | undefined
  v.check(
    typeof pureBareApi?.createPureJsP256Provider === 'function',
    'VM（无 crypto）加载 p256-purejs IIFE 并暴露 WalnutCryptoP256PureJs',
  )
  v.check(
    typeof pureBareApi?.createP256PureJsProvider === 'function',
    'pure-js 导出 ADR 命名别名 createP256PureJsProvider',
  )
  v.check(pureBareSandbox.crypto === undefined, 'p256-purejs bare VM 无全局 crypto（miniapp 形态）')
  const pureBareGlobalKeys = verifyVmGlobalKeys(v, pureBareSandbox, 'WalnutCryptoP256PureJs', [
    'TextEncoder',
    'TextDecoder',
  ])
  if (pureBareApi !== undefined) {
    v.check(
      pureBareApi.PURE_JS_P256_KEYGEN_RANDOM_BYTES === 256 &&
        pureBareApi.PURE_JS_P256_SIGN_RANDOM_BYTES === 128 &&
        pureBareApi.PURE_JS_P256_RECOMMENDED_RANDOM_POOL_BYTES === 4096,
      'pure-js 常量：keygen 预留 256B / sign 128B / 建议池 4KiB',
    )
    v.check(
      await pureBareApi.verifyP256Sha256(P256_GOLDEN.spki, P256_GOLDEN.message, goldenSignatureB64),
      'VM 无 crypto：pure-js verify golden 签名（验签不需要 RNG）',
    )
    const noRng = await failureCode(() => pureBareApi.createPureJsP256Provider().generateKeyPair())
    v.check(
      noRng === 'unsupported',
      'VM 无 crypto 且未注入 random：keygen fail-closed → CryptoError(unsupported)',
    )
  }

  // pure-JS IIFE（VM）+ 注入 wx 池形态 random source（无全局 crypto）。
  const p256RngState = {
    used: 0,
    failAt: Number.POSITIVE_INFINITY,
    ensureCalls: [] as number[],
  }
  const p256InjectedRandom = {
    ensureCapacity: async (needed: number) => {
      p256RngState.ensureCalls.push(needed)
      if (p256RngState.used + needed > p256RngState.failAt) {
        throw new Error('p256 random pool insufficient')
      }
    },
    fillRandom: (target: Uint8Array) => {
      if (p256RngState.used + target.length > p256RngState.failAt) {
        throw new Error('p256 random pool exhausted')
      }
      const bytes = randomBytes(target.length)
      for (let index = 0; index < target.length; index += 1) {
        target[index] = bytes[index] ?? 0
      }
      p256RngState.used += target.length
    },
  }
  const { sandbox: pureRandomSandbox, context: pureRandomContext } = loadIifeInVm(
    pureP256IifeText,
    { TextEncoder, TextDecoder, p256Pool: p256InjectedRandom },
    'p256-purejs.iife.js',
  )
  const pureRandomApi = pureRandomSandbox.WalnutCryptoP256PureJs as P256PureJsVmApi | undefined
  v.check(
    pureRandomSandbox.crypto === undefined,
    'VM p256-purejs 无全局 crypto（仅注入 random source）',
  )
  let p256PureJsInteropOk = false
  let p256PureJsGoldenOk = false
  let p256VmPureJsKeygenMs = 0
  let p256VmPureJsSignMs = 0
  let p256VmRandomUsed = 0
  let p256VmEnsureCalls: number[] = []
  if (pureRandomApi !== undefined) {
    const provider = pureRandomApi.createPureJsP256Provider({
      random: pureRandomSandbox.p256Pool,
    })
    v.check(
      provider.kind === 'pure-js' &&
        provider.capabilities.nonExportable === false &&
        provider.capabilities.es256 === true,
      'VM pure-js provider：kind=pure-js / nonExportable=false / es256=true',
    )

    const keygenStarted = performance.now()
    const pair = await provider.generateKeyPair()
    p256VmPureJsKeygenMs = Math.round(performance.now() - keygenStarted)
    p256VmRandomUsed = p256RngState.used
    p256VmEnsureCalls = [...p256RngState.ensureCalls]
    v.check(
      p256InjectedRandom.ensureCapacity !== undefined &&
        p256VmEnsureCalls.includes(pureRandomApi.PURE_JS_P256_KEYGEN_RANDOM_BYTES),
      `VM 注入 RNG：keygen 前 ensureCapacity(${pureRandomApi.PURE_JS_P256_KEYGEN_RANDOM_BYTES})`,
    )
    v.check(p256VmRandomUsed === 96, `VM pure-js keygen 随机消耗 96B（实测 ${p256VmRandomUsed}B）`)
    v.check(
      p256EsmApi.isP256Spki(pair.spki) && pair.kid === p256EsmApi.p256Fingerprint(pair.spki).kid,
      'VM pure-js keygen → canonical SPKI + 一致 kid',
    )

    const signStarted = performance.now()
    const vmPureJsSig = await provider.sign({
      privateKey: pair.privateKey,
      message: 'vm-purejs-to-host',
    })
    p256VmPureJsSignMs = Math.round(performance.now() - signStarted)
    v.check(
      p256VmEnsureCalls.includes(pureRandomApi.PURE_JS_P256_SIGN_RANDOM_BYTES) ||
        p256RngState.ensureCalls.includes(pureRandomApi.PURE_JS_P256_SIGN_RANDOM_BYTES),
      `VM 注入 RNG：sign 前 ensureCapacity(${pureRandomApi.PURE_JS_P256_SIGN_RANDOM_BYTES})`,
    )
    p256VmEnsureCalls = [...p256RngState.ensureCalls]
    v.check(
      p256RngState.used - p256VmRandomUsed === 48,
      `VM pure-js sign 随机消耗 48B（实测 ${p256RngState.used - p256VmRandomUsed}B）`,
    )
    v.check(
      (await p256EsmApi.verifyP256Sha256(pair.spki, 'vm-purejs-to-host', vmPureJsSig)) &&
        nodeVerifyP256(pair.spki, 'vm-purejs-to-host', Buffer.from(vmPureJsSig, 'base64url')),
      'VM pure-js 签名 → 宿主 WebCrypto + Node crypto 验证通过',
    )
    v.check(
      await provider.verify({
        publicKey: pair.publicKey,
        message: 'vm-purejs-to-host',
        signature: vmPureJsSig,
      }),
      'VM pure-js 自验 = true',
    )

    const hostPairForPure = await p256EsmApi.generateP256KeyPair()
    const hostSigForPure = await p256EsmApi.signP256Sha256(
      hostPairForPure.privateKey,
      'host-to-vm-purejs',
    )
    v.check(
      await provider.verify({
        publicKey: hostPairForPure.spki,
        message: 'host-to-vm-purejs',
        signature: hostSigForPure,
      }),
      '宿主 WebCrypto 签名 → VM pure-js 验证通过（含 high-S）',
    )
    v.check(
      await provider.verify({
        publicKey: P256_GOLDEN.spki,
        message: P256_GOLDEN.message,
        signature: vmBytes(pureRandomContext, p256HighSVariant(goldenSignatureRaw)),
      }),
      'VM pure-js 接受 high-S golden 签名',
    )

    const goldenHandle = await provider.importPrivateKeyJwk(
      vmToContext(pureRandomContext, goldenP256Jwk()),
    )
    v.check(
      (await provider.exportPublicKey(goldenHandle.publicKey)) === P256_GOLDEN.spki,
      'VM pure-js 导入 golden JWK → 同一 SPKI',
    )
    const goldenVmSig = await provider.sign({
      privateKey: goldenHandle,
      message: P256_GOLDEN.message,
    })
    p256PureJsGoldenOk = goldenVmSig === goldenSignatureB64
    v.check(
      p256PureJsGoldenOk,
      'VM pure-js 导入 golden JWK → RFC 6979 确定性签名与 protocol / Node 向量逐字节一致',
    )
    v.check(
      nodeVerifyP256(P256_GOLDEN.spki, P256_GOLDEN.message, Buffer.from(goldenVmSig, 'base64url')),
      'VM pure-js golden 签名 → Node crypto 验证通过',
    )
    const exportedJwk = await provider.exportPrivateKeyJwk(goldenHandle)
    v.check(
      exportedJwk.kty === 'EC' &&
        exportedJwk.crv === 'P-256' &&
        exportedJwk.alg === 'ES256' &&
        exportedJwk.ext === true,
      'VM pure-js exportPrivateKeyJwk 归一化（kty/crv/alg/ext）',
    )
    const restoredProvider = pureRandomApi.createPureJsP256Provider({
      random: pureRandomSandbox.p256Pool,
    })
    const restored = await restoredProvider.importPrivateKeyJwk(
      vmToContext(pureRandomContext, exportedJwk),
    )
    const restoredSig = await restoredProvider.sign({
      privateKey: restored,
      message: P256_GOLDEN.message,
    })
    v.check(
      restoredSig === goldenSignatureB64,
      'VM pure-js 导出的 JWK 封存 → 新 provider 恢复 → 同一确定性签名',
    )

    const usedBeforeExhaustion = p256RngState.used
    p256RngState.failAt = usedBeforeExhaustion
    const exhaustedSign = await failureCode(() =>
      provider.sign({ privateKey: pair.privateKey, message: 'exhausted' }),
    )
    v.check(
      exhaustedSign === 'unsupported',
      'VM pure-js 注入 RNG 耗尽 → CryptoError(unsupported)（fail-closed，不回落 Math.random）',
    )
    v.check(
      await provider.verify({
        publicKey: pair.publicKey,
        message: 'vm-purejs-to-host',
        signature: vmPureJsSig,
      }),
      'VM pure-js RNG 耗尽仍可验签（验签不需要随机）',
    )
    p256RngState.failAt = Number.POSITIVE_INFINITY
    const recoveredSig = await provider.sign({
      privateKey: pair.privateKey,
      message: 'recovered',
    })
    v.check(
      await provider.verify({
        publicKey: pair.publicKey,
        message: 'recovered',
        signature: recoveredSig,
      }),
      'VM pure-js 注入 RNG 恢复后继续签名',
    )
    v.check(
      (await provider.verify({
        publicKey: pair.publicKey,
        message: 'tampered-message',
        signature: vmPureJsSig,
      })) === false,
      'VM pure-js 篡改消息 → verify=false',
    )
    p256PureJsInteropOk = true
  }

  // pure-JS IIFE（VM）默认使用 VM 内 WebCrypto CSPRNG（Node / mobile WebView 形态）。
  const { sandbox: pureAmbientSandbox } = loadIifeInVm(
    pureP256IifeText,
    { TextEncoder, TextDecoder, crypto: webcrypto },
    'p256-purejs.iife.js',
  )
  const pureAmbientApi = pureAmbientSandbox.WalnutCryptoP256PureJs as P256PureJsVmApi | undefined
  if (pureAmbientApi !== undefined) {
    const ambientProvider = pureAmbientApi.createPureJsP256Provider()
    const ambientPair = await ambientProvider.generateKeyPair()
    const ambientSig = await ambientProvider.sign({
      privateKey: ambientPair.privateKey,
      message: 'ambient-rng',
    })
    v.check(
      await pureP256EsmApi.verifyP256Sha256(ambientPair.spki, 'ambient-rng', ambientSig),
      'VM pure-js 未注入 random 时使用 VM 内 WebCrypto CSPRNG，签名可被宿主 pure-js 验证',
    )
  }

  // ---------- 8. 读数 ----------
  v.finish({
    singleLine: !/[\r\n]/.test(v.min.replace(/\r?\n$/, '')),
    vmLoadedWithoutNodeGlobals: typeof bareApi?.aesGcmEncrypt === 'function',
    aesGcmKatMatchesNode: toBase64(esmParts.ct) === toBase64(reference.ct),
    aesGcmAadBinding: aadCode === 'decrypt-failed',
    rsaOaepRoundTrip: rsaDecryptedEsm.length > 0,
    v1EnvelopeRoundTrip: openedEsm === v1Plain && openedVm === v1Plain,
    obfuscated: /_0x[0-9a-f]+/i.test(v.min),
    walnutGlobalKept: v.min.includes(spec.globalName),
    vmGlobalKeys: bareGlobalKeys,
    vmGlobalKeysInjected: injectedGlobalKeys,
    noEvalOrNewFunction:
      !/\beval\s*\(/.test(v.min) &&
      !/\bnew\s+Function\b/.test(v.min) &&
      !/\beval\s*\(/.test(v.iife) &&
      !/\bnew\s+Function\b/.test(v.iife),
    apiShapeComplete,
    fallbackIifeBytes,
    fallbackVmKeygenMs,
    fallbackRandomBytesUsed,
    fallbackRandomEnsureCalls,
    fallbackGlobalKeys,
    p256EsmBytes: v.info('p256/index.js').bytes,
    p256EsmGzipBytes: v.info('p256/index.js').gzipBytes,
    p256IifeBytes: v.info('p256/p256.iife.js').bytes,
    p256IifeGzipBytes: v.info('p256/p256.iife.js').gzipBytes,
    p256PureJsEsmBytes: v.info('p256-purejs/index.js').bytes,
    p256PureJsEsmGzipBytes: v.info('p256-purejs/index.js').gzipBytes,
    p256PureJsIifeBytes: v.info('p256-purejs/p256-purejs.iife.js').bytes,
    p256PureJsIifeGzipBytes: v.info('p256-purejs/p256-purejs.iife.js').gzipBytes,
    p256GoldenOk: goldenFingerprint.kid === P256_GOLDEN.kid,
    p256WebCryptoCrossOk,
    p256PureJsInteropOk,
    p256HighSOk,
    p256PureJsGoldenOk,
    p256VmPureJsKeygenMs,
    p256VmPureJsSignMs,
    p256VmRandomUsed,
    p256VmEnsureCalls,
    p256VmGlobalKeys,
    pureBareGlobalKeys,
    failures: v.failures,
  })
}

await main()
