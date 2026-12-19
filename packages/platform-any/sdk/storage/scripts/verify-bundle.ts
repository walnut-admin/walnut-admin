/**
 * 产物验证（`test:bundle` / `build` 末尾自动跑）：Node VM 实测无外部依赖 + 单行 + 同向量 + 混淆。
 * 1. 基线（四包共用）：ESM/CJS/d.ts/IIFE/min 存在、`.min.js` 单行、只允许相对 chunk、无外部
 *    require/import、混淆特征与公开 API 属性名保留（见 `@walnut/scripts/lib/sdk-bundle`）。
 * 2. VM：无 Node 全局加载 `walnut-storage-sdk.min.js` 并挂载 `globalThis.WalnutStorageSDK`；注入标准
 *    Web API（crypto/TextEncoder/TextDecoder）后验证记录 seal/open 与 AAD 绑定。
 * 3. 同向量：v2 记录前缀 / AAD 域分隔 JSON 数组与源码契约逐字节一致；ESM 与 IIFE 的 seal/open、
 *    parse/encode 双向往回；改名 / 改 key / 篡改密文被拒绝（typed StorageError）；内联 crypto-sdk 随记录实测。
 * 4. 读数写 `dist/storage-sdk-artifacts.json`。失败退出码非 0。详见 package README。
 */
import { Buffer } from 'node:buffer'
import { webcrypto } from 'node:crypto'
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
} from '@walnut/scripts/lib/sdk-bundle'

const root = path.resolve(import.meta.dirname, '..')
const spec = sdkBundleSpec('storage')
const v = startBundleVerification(root, spec)

interface StorageModule {
  sealRecord: (input: Record<string, unknown>) => Promise<string>
  openRecord: (input: Record<string, unknown>) => Promise<string>
  parseRecord: (encoded: string) => Record<string, unknown>
  encodeRecord: (record: Record<string, unknown>) => string
  buildRecordAad: (input: Record<string, unknown>) => Uint8Array
  isStorageError: (error: unknown) => boolean
  isEncodedRecord: (value: unknown) => boolean
  STORAGE_RECORD_PREFIX: string
  STORAGE_RECORD_AAD_DOMAIN: string
  STORAGE_RECORD_ALG: string
  STORAGE_RECORD_VERSION: number
  STORAGE_KEY_BYTES: number
  STORAGE_IV_BYTES: number
  STORAGE_TAG_BYTES: number
}

const PUBLIC_APIS = [
  'isStorageError',
  'StorageError',
  'assertKeyringState',
  'Keyring',
  'zeroizeBytes',
  'decryptLegacyValue',
  'assertKid',
  'assertNamespace',
  'assertRecordKey',
  'buildRecordAad',
  'encodeRecord',
  'isEncodedRecord',
  'MAX_PLAINTEXT_BYTES',
  'MAX_RECORD_CHARS',
  'normalizeExpiration',
  'openRecord',
  'parseRecord',
  'sealRecord',
  'STORAGE_IV_BYTES',
  'STORAGE_KEY_BYTES',
  'STORAGE_RECORD_AAD_DOMAIN',
  'STORAGE_RECORD_ALG',
  'STORAGE_RECORD_PREFIX',
  'STORAGE_RECORD_VERSION',
  'STORAGE_TAG_BYTES',
  'SecureVault',
  'createNonExtractableVaultKey',
  'openWebStorageVault',
  'WebStorageVault',
] as const

const NAMESPACE = 'walnut-verify'
const RECORD_KEY = 'session'
const KID = 'kid-1'
const EXP = 1_900_000_000_000
const PLAINTEXT = 'storage-sdk verify: 本地加密记录 v2 — 🔐'

function outerBytes(bytes: Uint8Array): Uint8Array {
  return new Uint8Array(Array.from(bytes))
}

async function failureOf(
  run: () => Promise<unknown>,
): Promise<{ code?: unknown; reason?: unknown }> {
  try {
    await run()
    return {}
  } catch (error) {
    const candidate = error as { code?: unknown; reason?: unknown }
    return { code: candidate.code, reason: candidate.reason }
  }
}

async function main(): Promise<void> {
  console.log(`[${spec.label}] 产物验证`)

  // ---------- 1. 基线 ----------
  verifyCommonBundle(v, { publicApis: PUBLIC_APIS })
  verifyObfuscatedConstants(v, {
    plaintext: ['walnut-storage-record-v2', 'walnut-storage:v2:', 'AES-256-GCM'],
    internalNames: ['decodeBase64Field', 'toStorageError', 'resolveAesKey'],
  })

  // ---------- 2. VM：无 Node 全局加载，再注入标准 Web API ----------
  const { sandbox: bareSandbox } = loadIifeInVm(v.min, {}, `${spec.basename}.min.js`)
  const bareApi = bareSandbox.WalnutStorageSDK as unknown as StorageModule | undefined
  v.check(
    typeof bareApi === 'object' && bareApi !== null && typeof bareApi.sealRecord === 'function',
    'VM（无 require/crypto/TextEncoder）加载后挂载 globalThis.WalnutStorageSDK 且 API 可调用',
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
  const iife = sandbox.WalnutStorageSDK as unknown as StorageModule
  const injectedGlobalKeys = verifyVmGlobalKeys(v, sandbox, spec.globalName, [
    'crypto',
    'TextEncoder',
    'TextDecoder',
  ])
  v.check(typeof iife.sealRecord === 'function', 'VM 注入 crypto/TextEncoder 后可调用 IIFE API')

  const esm = (await import(
    pathToFileURL(path.join(v.distDir, 'index.js')).href
  )) as unknown as StorageModule
  v.check(typeof esm.sealRecord === 'function', 'ESM dist 可 import 并取到 sealRecord')
  verifyRuntimeApis(v, esm, PUBLIC_APIS)
  // 包 exports 解析：Node ESM（import 条件）与 CJS（require 条件）都应拿到 dist 入口。
  const require = createRequire(import.meta.url)
  const selfEsm = (await import('@walnut/storage-sdk')) as unknown as StorageModule
  const selfCjs = require('@walnut/storage-sdk') as StorageModule
  v.check(
    typeof selfEsm.sealRecord === 'function' && typeof selfCjs.sealRecord === 'function',
    'Node exports 解析可用（import "@walnut/storage-sdk" / require "@walnut/storage-sdk"）',
  )

  // ---------- 3. 源码契约常量 / AAD KAT ----------
  v.check(esm.STORAGE_RECORD_PREFIX === 'walnut-storage:v2:', 'ESM 记录前缀 walnut-storage:v2:')
  v.check(
    iife.STORAGE_RECORD_PREFIX === esm.STORAGE_RECORD_PREFIX &&
      iife.STORAGE_RECORD_AAD_DOMAIN === esm.STORAGE_RECORD_AAD_DOMAIN &&
      iife.STORAGE_RECORD_ALG === esm.STORAGE_RECORD_ALG,
    'ESM/IIFE 的记录前缀 / AAD 域 / 算法常量一致',
  )
  v.check(
    esm.STORAGE_RECORD_VERSION === 2 &&
      iife.STORAGE_RECORD_VERSION === 2 &&
      esm.STORAGE_KEY_BYTES === 32 &&
      esm.STORAGE_IV_BYTES === 12 &&
      esm.STORAGE_TAG_BYTES === 16,
    'v2 记录常量（version=2 / key=32 / iv=12 / tag=16）保留',
  )

  const key = Uint8Array.from({ length: 32 }, (_, index) => index + 11)
  const aadInput = {
    namespace: NAMESPACE,
    recordKey: RECORD_KEY,
    kid: KID,
    version: 2,
    alg: 'AES-256-GCM',
    exp: EXP,
  }
  const expectedAad = JSON.stringify([
    'walnut-storage-record-v2',
    NAMESPACE,
    RECORD_KEY,
    KID,
    2,
    'AES-256-GCM',
    EXP,
  ])
  const esmAad = esm.buildRecordAad(aadInput)
  const vmKey = vmBytes(context, key)
  const vmRecord = {
    namespace: NAMESPACE,
    recordKey: RECORD_KEY,
    kid: KID,
    exp: EXP,
    key: vmKey,
  }
  const vmAad = iife.buildRecordAad({
    namespace: NAMESPACE,
    recordKey: RECORD_KEY,
    kid: KID,
    exp: EXP,
  })
  v.check(
    new TextDecoder().decode(outerBytes(esmAad)) === expectedAad &&
      new TextDecoder().decode(outerBytes(vmAad)) === expectedAad,
    'buildRecordAad 产出与源码契约（域分隔 JSON 数组）逐字节一致（ESM/IIFE）',
  )

  // ---------- 4. seal → open 往返：ESM → IIFE、IIFE → ESM ----------
  const encoded = await esm.sealRecord({
    ...vmRecord,
    key,
    plaintext: PLAINTEXT,
    crypto: webcrypto,
  })
  v.check(encoded.startsWith('walnut-storage:v2:'), 'ESM sealRecord 产出带 v2 前缀的序列化记录')
  v.check(
    esm.isEncodedRecord(encoded) && iife.isEncodedRecord(encoded),
    'isEncodedRecord 识别 v2 记录（ESM/IIFE）',
  )

  const openedVm = await iife.openRecord({
    encoded,
    namespace: NAMESPACE,
    recordKey: RECORD_KEY,
    key: vmKey,
  })
  v.check(openedVm === PLAINTEXT, 'ESM seal → IIFE/VM open 往返一致')

  const vmEncoded = await iife.sealRecord({
    key: vmKey,
    namespace: NAMESPACE,
    recordKey: RECORD_KEY,
    kid: KID,
    plaintext: PLAINTEXT,
    exp: EXP,
  })
  v.check(vmEncoded.startsWith('walnut-storage:v2:'), 'IIFE sealRecord 产出带 v2 前缀的序列化记录')
  const openedEsm = await esm.openRecord({
    encoded: vmEncoded,
    namespace: NAMESPACE,
    recordKey: RECORD_KEY,
    key,
    crypto: webcrypto,
  })
  v.check(openedEsm === PLAINTEXT, 'IIFE seal → ESM open 往返一致')

  // ---------- 5. parse / encode 跨实现一致（canonical 字段顺序） ----------
  const parsedEsm = esm.parseRecord(encoded)
  const parsedVm = iife.parseRecord(encoded)
  v.check(
    JSON.stringify(parsedEsm) === JSON.stringify(parsedVm),
    'parseRecord 字段在 ESM/IIFE 一致（v/alg/kid/ns/iv/ct/tag/exp）',
  )
  v.check(
    parsedEsm.v === 2 &&
      parsedEsm.alg === 'AES-256-GCM' &&
      parsedEsm.kid === KID &&
      parsedEsm.ns === NAMESPACE &&
      parsedEsm.exp === EXP,
    'parseRecord 读出 v2 元数据（kid/ns/exp）与写入一致',
  )
  v.check(
    iife.encodeRecord(parsedVm) === encoded && esm.encodeRecord(parsedEsm) === encoded,
    'encodeRecord(parseRecord(encoded)) 在 ESM/IIFE 均与原记录逐字节一致（canonical）',
  )

  // 无 expiry 的记录不写 exp 字段（v2 记录形状不变量）
  const noExpEncoded = await esm.sealRecord({
    key,
    namespace: NAMESPACE,
    recordKey: 'no-exp',
    kid: KID,
    plaintext: 'no-expiry-record',
  })
  const noExpRaw = JSON.parse(noExpEncoded.slice('walnut-storage:v2:'.length)) as Record<
    string,
    unknown
  >
  v.check(
    !('exp' in noExpRaw) && esm.parseRecord(noExpEncoded).exp === null,
    '无过期时间的记录省略 exp 字段（parseRecord 归为 null）',
  )

  // ---------- 6. AAD / 篡改拒绝 ----------
  const wrongNamespace = await failureOf(() =>
    iife.openRecord({
      encoded,
      namespace: 'walnut-other',
      recordKey: RECORD_KEY,
      key: vmKey,
    }),
  )
  v.check(
    wrongNamespace.code === 'corrupt' && wrongNamespace.reason === 'namespace-mismatch',
    'IIFE 换命名空间被拒绝（code=corrupt, reason=namespace-mismatch）',
  )

  const wrongRecordKey = await failureOf(() =>
    iife.openRecord({
      encoded,
      namespace: NAMESPACE,
      recordKey: 'other-key',
      key: vmKey,
    }),
  )
  v.check(wrongRecordKey.code === 'corrupt', 'IIFE 换记录 key（AAD 不匹配）被拒绝（code=corrupt）')

  const wrongKeyBytes = Uint8Array.from({ length: 32 }, (_, index) => index + 77)
  const wrongKey = await failureOf(() =>
    esm.openRecord({
      encoded,
      namespace: NAMESPACE,
      recordKey: RECORD_KEY,
      key: wrongKeyBytes,
      crypto: webcrypto,
    }),
  )
  v.check(wrongKey.code === 'corrupt', 'ESM 换 AES key 打开被拒绝（code=corrupt）')

  // 篡改密文（合法 base64，但仍改变 GCM 认证）→ AES-GCM 校验失败
  const rawCt = Buffer.from(String(parsedEsm.ct), 'base64')
  rawCt[0] = (rawCt[0] ?? 0) ^ 0xff
  const tampered = { ...parsedEsm, ct: rawCt.toString('base64') }
  const tamperedEncoded = esm.encodeRecord(tampered)
  const tamperCode = await failureOf(() =>
    esm.openRecord({
      encoded: tamperedEncoded,
      namespace: NAMESPACE,
      recordKey: RECORD_KEY,
      key,
      crypto: webcrypto,
    }),
  )
  v.check(tamperCode.code === 'corrupt', '篡改密文记录被拒绝（code=corrupt，AES-GCM 认证失败）')

  // 篡改 exp：AAD 绑定过期时间，改后必须解不开
  const tamperedExp = { ...parsedEsm, exp: EXP + 1 }
  const expCode = await failureOf(() =>
    iife.openRecord({
      encoded: esm.encodeRecord(tamperedExp),
      namespace: NAMESPACE,
      recordKey: RECORD_KEY,
      key: vmKey,
    }),
  )
  v.check(expCode.code === 'corrupt', '篡改 exp 记录被拒绝（AAD 绑定过期时间）')

  // typed error：IIFE 抛出的错误在 VM 内 isStorageError=true
  let typedError = false
  try {
    await iife.openRecord({
      encoded,
      namespace: 'walnut-other',
      recordKey: RECORD_KEY,
      key: vmKey,
    })
  } catch (error) {
    typedError = iife.isStorageError(error)
  }
  v.check(typedError, 'AAD 拒绝错误是 typed StorageError（isStorageError=true）')

  // ---------- 7. 读数 ----------
  v.finish({
    singleLine: !/[\r\n]/.test(v.min.replace(/\r?\n$/, '')),
    vmLoadedWithoutNodeGlobals: typeof bareApi?.sealRecord === 'function',
    recordRoundTrip: openedEsm === PLAINTEXT && openedVm === PLAINTEXT,
    aadKat: new TextDecoder().decode(outerBytes(esmAad)) === expectedAad,
    aadRejectsWrongNamespace: wrongNamespace.reason === 'namespace-mismatch',
    ciphertextTamperRejected: tamperCode.code === 'corrupt',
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
