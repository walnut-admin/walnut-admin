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
import { createCipheriv, webcrypto } from 'node:crypto'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import {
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

function outerBytes(bytes: Uint8Array): Uint8Array {
  return new Uint8Array(Array.from(bytes))
}

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text)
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
    internalNames: ['resolveAesKey', 'parseRequestEnvelopeObject', 'importPemKey', 'splitKeyBlob'],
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

  // ---------- 6. 读数 ----------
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
    failures: v.failures,
  })
}

await main()
