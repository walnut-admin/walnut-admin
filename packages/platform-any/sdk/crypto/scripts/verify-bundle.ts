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
import { createCipheriv, randomBytes, webcrypto } from 'node:crypto'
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
  vmToRealm,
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
  'bytesToBase64',
  'bytesToUtf8',
  'concatBytes',
  'utf8ToBytes',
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
  'encodeV1RequestEnvelope',
  'encodeV1ResponseEnvelope',
  'encryptRequestField',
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

  // 跨实现：ESM 加密 → VM 解密；VM 加密 → ESM 解密（验证 realm 边界不影响字节口径）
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
    vmToRealm(context, envelope) as Record<string, unknown>,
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
    vmToRealm(context, envelope) as Record<string, unknown>,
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
        fallbackApi.PURE_JS_RSA_KEYGEN_RANDOM_BYTES === 128 * 1024 &&
        fallbackApi.PURE_JS_RSA_RECOMMENDED_RANDOM_POOL_BYTES === 256 * 1024,
      'fallback 常量：PSS salt32 / keygen 预留 128KiB / 建议池 256KiB',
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
  // 耗尽 fail-closed + keygen 随机消耗。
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
      const bytes = randomBytes(target.length)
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
      `VM 无全局 crypto + 注入 RNG keygen 成功（消耗 ${fallbackRandomBytesUsed}B；建议池 ${randomApi.PURE_JS_RSA_RECOMMENDED_RANDOM_POOL_BYTES}B）`,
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

  // ---------- 7. 读数 ----------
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
    failures: v.failures,
  })
}

await main()
