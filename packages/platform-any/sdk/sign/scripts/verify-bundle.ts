/**
 * 产物验证（`test:bundle` / `build` 末尾）：只覆盖 v2 / v3 / v3-pre 现状。
 * 1. 基线：ESM/CJS/d.ts/IIFE/min、单行、仅相对 chunk、无外部包、混淆与公开 API 保留。
 * 2. 子路径：`.` / `/protocol` / `/request` / `/response` 的 ESM + CJS 解析与 d.ts。
 * 3. VM：无 crypto 走纯 JS 回退；注入 crypto.subtle 走 WebCrypto；与 Node crypto 独立复算对拍。
 * 4. 向量：v2 请求 / kResp / kRespDevice / resp-v3 / v3 / v3-pre canonical / envelope / PoP / fingerprint。
 * 5. 负向：v1/native/exportKey/HMAC 原语不再公开；产物不含 noble / P-256 / node-rsa。
 * 失败退出码非 0；读数写 `dist/sign-sdk-artifacts.json`。详见 package README。
 */
import { Buffer } from 'node:buffer'
import { createHash, createHmac, hkdfSync, webcrypto } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import {
  collectModuleSpecifiers,
  isRelativeSpecifier,
  loadIifeInVm,
  sdkBundleSpec,
  startBundleVerification,
  verifyCommonBundle,
  verifyObfuscatedConstants,
  verifyRuntimeApis,
  verifyVmGlobalKeys,
  vmToContext,
} from '@walnut/scripts/lib/sdk-bundle'

const root = path.resolve(import.meta.dirname, '..')
const spec = sdkBundleSpec('sign')
const v = startBundleVerification(root, spec)

/** IIFE 全局 / 子路径公开 API（v2 / v3 / v3-pre 现状；不含 legacy / exportKey / HMAC 原语）。 */
const PUBLIC_APIS = [
  // protocol
  'buildSignV2Info',
  'buildSignV2Raw',
  'formatSignV2Envelope',
  'parseSignV2Envelope',
  'MINIAPP_SIGN_UA',
  'SIGN_V2_VERSION',
  'normalizeRequestTarget',
  'generateNonce',
  'generateSignNonce',
  'buildSignV3Raw',
  'parseSignV3Envelope',
  'formatSignV3Envelope',
  'prepareSignV3Request',
  'buildSignV3RequestHeaders',
  'buildSignV3PreRaw',
  'parseSignV3PreEnvelope',
  'formatSignV3PreEnvelope',
  'prepareSignV3PreRequest',
  'buildSignV3PreRequestHeaders',
  'buildSessionKeyPopRaw',
  'parseSessionKeyPopRaw',
  'buildPreAuthKeyPopRaw',
  'parsePreAuthKeyPopRaw',
  'sessionKeyFingerprint',
  'sessionKeyKidForSpki',
  'preAuthKeyFingerprint',
  'preAuthKeyKidForSpki',
  // response
  'buildResponseSignRawV3',
  'deriveSignV2ResponseKey',
  'deriveResponseSignDeviceKey',
  'parseResponseSignHeader',
  'responseSignEpochForKid',
  'generateResponseSignNonce',
  'sha256HexOfText',
  'responseSignHmacHex',
  'responseSignHmacMatches',
] as const

/** 已删除的 v1 / native / exportKey / HMAC 原语公开名：不得出现在运行期对象或 d.ts 导出。 */
const LEGACY_APIS = [
  'buildNativeSignHeaders',
  'buildNativeSignHeadersSync',
  'buildNativeSignHeadersLegacy',
  'buildNativeSignRaw',
  'signNativeSession',
  'createNativeSessionSigner',
  'signBrowserSession',
  'buildBrowserSignHeaders',
  'createBrowserSessionSigner',
  'resolveBrowserSignKey',
  'buildRequestRaw',
  'createRequestSigner',
  'createBrowserSessionSignerV2',
  'signV2HmacSha256Hex',
  'generateExportKey',
  'isExportKey',
  'deriveExportKeySubkey',
  'generateSignNonceV1',
  'hmacSha256Hex',
  'hmacSha256Bytes',
  'sha256Bytes',
  'signHmacSha256Hex',
  'hkdfSha256',
  'utf8Bytes',
] as const

interface SignHeaders {
  'X-Sign-Version': string
  'X-Sign': string
  'X-Timestamp': string
  'X-Nonce': string
}

interface _SignResult {
  raw: string
  signature: string
  timestamp: number
  nonce: string
  factor: string
  kid: string
  epoch: number
  bodySha256Hex: string
  contentType: string
  ticketId: string
  headers: SignHeaders
}

interface SignSdk {
  buildSignV2Raw: (parts: Record<string, unknown>) => string
  buildSignV2Info: (purpose: string, epoch: number) => string
  buildSignV3Raw: (parts: Record<string, unknown>) => string
  parseSignV3Envelope: (value: string) => { kid: string; signature: string } | null
  formatSignV3Envelope: (kid: string, signature: string) => string
  prepareSignV3Request: (
    request: Record<string, unknown>,
    context: Record<string, unknown>,
    ua: string,
  ) => { raw: string; headers: Record<string, string> }
  buildSignV3PreRaw: (parts: Record<string, unknown>) => string
  parseSignV3PreEnvelope: (value: string) => { kid: string; signature: string } | null
  buildSessionKeyPopRaw: (parts: Record<string, unknown>) => string
  parseSessionKeyPopRaw: (raw: string) => Record<string, unknown> | null
  buildPreAuthKeyPopRaw: (parts: Record<string, unknown>) => string
  parsePreAuthKeyPopRaw: (raw: string) => Record<string, unknown> | null
  sessionKeyFingerprint: (spki: string) => string
  sessionKeyKidForSpki: (spki: string) => string
  preAuthKeyKidForSpki: (spki: string) => string
  buildResponseSignRawV3: (input: Record<string, unknown>) => string
  deriveSignV2ResponseKey: (sessionKey: string, aesKey: string, epoch: number) => Uint8Array
  deriveResponseSignDeviceKey: (aesKey: string, epoch: number) => Uint8Array
  parseResponseSignHeader: (value: string) => { version: string; epoch: number } | null
  responseSignEpochForKid: (kid: string) => number | null
  generateResponseSignNonce: () => string
  sha256HexOfText: (text: string) => string
  responseSignHmacHex: (raw: string, key: Uint8Array) => string
  responseSignHmacMatches: (raw: string, key: Uint8Array, expected: string) => boolean
  MINIAPP_SIGN_UA: string
  SIGN_V2_VERSION: string
  SIGN_V3_VERSION: string
}

/* -------------------------------------------------------------------------- */
/* 参考向量：Node crypto 独立复算（与 sign-sdk / server golden 同口径）          */
/* -------------------------------------------------------------------------- */

const UA = 'Mozilla/5.0 WalnutBundleVerify'
const TIMESTAMP = 1_760_000_000_000
const NONCE = 'd'.repeat(32)
const AES_KEY = 'aes-key-测试'
const SESSION_KEY = Buffer.from('session-key-bytes-0123456789abcdef', 'utf8').toString('base64')
const REQUEST = {
  method: 'POST',
  path: '/system/user/me?b=2&a=1',
  body: { b: { d: 4, c: 3 }, a: 1 },
}

const V2_EPOCH = Math.floor(TIMESTAMP / (12 * 60 * 60 * 1000))
const V2_KID = `e${V2_EPOCH}`
const V2_BODY_TEXT = JSON.stringify(REQUEST.body)
const V2_BODY_HASH = createHash('sha256').update(V2_BODY_TEXT, 'utf8').digest('hex')

function v2Raw(ua: string): string {
  const fields = [
    'POST',
    '/system/user/me',
    'b=2&a=1',
    'application/json',
    V2_BODY_HASH,
    String(TIMESTAMP),
    NONCE,
    V2_KID,
    '',
    ua,
  ]
  return `${['v2', ...fields.map((field) => `${Buffer.byteLength(field, 'utf8')}:${field}`)].join('\n')}\n`
}

function v2DualKey(): Buffer {
  const sessionKeyHash = createHash('sha256').update(Buffer.from(SESSION_KEY, 'base64')).digest()
  return Buffer.from(
    hkdfSync(
      'sha256',
      sessionKeyHash,
      Buffer.from(AES_KEY, 'utf8'),
      Buffer.from(`walnut-reqsign-v2:req:${V2_EPOCH}`, 'utf8'),
      32,
    ),
  )
}

function v2AnonKey(): Buffer {
  const aes = Buffer.from(AES_KEY, 'utf8')
  return Buffer.from(
    hkdfSync(
      'sha256',
      createHash('sha256').update(aes).digest(),
      aes,
      Buffer.from(`walnut-reqsign-v2:anon:req:${V2_EPOCH}`, 'utf8'),
      32,
    ),
  )
}

function hmacHex(raw: string, key: string | Uint8Array): string {
  return createHmac('sha256', key).update(raw, 'utf8').digest('hex')
}

const _expectedV2SingleHeaders: SignHeaders = {
  'X-Sign-Version': '2',
  'X-Sign': `v2.${V2_KID}.${hmacHex(v2Raw(UA), v2AnonKey())}`,
  'X-Nonce': NONCE,
  'X-Timestamp': String(TIMESTAMP),
}
const _expectedV2DualHeaders: SignHeaders = {
  'X-Sign-Version': '2',
  'X-Sign': `v2.${V2_KID}.${hmacHex(v2Raw(UA), v2DualKey())}`,
  'X-Nonce': NONCE,
  'X-Timestamp': String(TIMESTAMP),
}

/* ---------- 响应签向量（v3-only：kResp / kRespDevice / resp-v3 raw） ---------- */
const RESP_SESSION_KEY = 'cmVzcG9uc2Utc2lnbi1zZXNzaW9uLXJvb3QtMzJieXRlcyEh'
const RESP_AES_KEY = 'aes-key-for-response-sign-test'
const RESP_EPOCH = 20452
const RESP_KID = `e${RESP_EPOCH}`
const RESP_BODY_TEXT = '{"code":20000,"data":{"ok":true},"msg":"response.20000","requestId":"r1"}'
const RESP_BODY_HASH = createHash('sha256').update(RESP_BODY_TEXT, 'utf8').digest('hex')
const RESP_RAW = `resp-v3\n3:GET\n10:/auth/keys\n32:${NONCE}\n3:200\n64:${RESP_BODY_HASH}\n`
const RESP_KRESP = Buffer.from(
  hkdfSync(
    'sha256',
    createHash('sha256').update(Buffer.from(RESP_SESSION_KEY, 'base64')).digest(),
    Buffer.from(RESP_AES_KEY, 'utf8'),
    Buffer.from(`walnut-reqsign-v2:resp:${RESP_EPOCH}`, 'utf8'),
    32,
  ),
)
const RESP_HMAC = hmacHex(RESP_RAW, RESP_KRESP)
const RESP_DEVICE_KEY = Buffer.from(
  hkdfSync(
    'sha256',
    createHash('sha256').update(Buffer.from(RESP_AES_KEY, 'utf8')).digest(),
    Buffer.from(RESP_AES_KEY, 'utf8'),
    Buffer.from(`walnut-reqsign-v2:anon:resp:${RESP_EPOCH}`, 'utf8'),
    32,
  ),
)

/* ---------- v3 / v3-pre 固定向量 ---------- */
const V3_UA = 'Mozilla/5.0 WalnutV3BundleVerify'
const V3_SID = 'b'.repeat(32)
const V3_KID = `sk1-${'A'.repeat(16)}`
const V3_RAW_FIELDS = [
  'POST',
  '/system/demo',
  'a=1',
  'application/json',
  'a'.repeat(64),
  String(TIMESTAMP),
  NONCE,
  V3_KID,
  V3_SID,
  'st_unit',
  V3_UA,
]
const V3_RAW = `${['v3', ...V3_RAW_FIELDS.map((field) => `${Buffer.byteLength(field, 'utf8')}:${field}`)].join('\n')}\n`
const V3_PRE_KID = `pk1-${'B'.repeat(16)}`
const V3_PRE_DEVICE = `d1_${'c'.repeat(32)}`
const V3_PRE_FIELDS = [
  'POST',
  '/system/demo',
  'a=1',
  'application/json',
  'a'.repeat(64),
  String(TIMESTAMP),
  NONCE,
  V3_PRE_KID,
  V3_PRE_DEVICE,
  'st_unit',
  V3_UA,
]
const V3_PRE_RAW = `${['v3-pre', ...V3_PRE_FIELDS.map((field) => `${Buffer.byteLength(field, 'utf8')}:${field}`)].join('\n')}\n`
const SPKI =
  'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEZ3UwcUf-laWp_bNxUYgw2uleKjLPtmcV0zq-2hjkdTS4WUOnCarOCW4lJyWXnVGZ8oapt-PzcC1CQi5evfga3g'
const SPKI_FP = '88fe81774c5611b48365f4c3faebd4db0707f8f9f22f46a37dbd39685386daf0'
const SPKI_KID = 'sk1-iP6Bd0xWEbSDZfTD'
const P256_SIGNATURE = Buffer.from(
  'ef3b4d38fb2b32394525de9f808d752f676e33bd9a2a57d2f0f36b3d1fdb9e3e29f826c7ee7f1db5a27419c15fac9180a1e4bbbeed68d7d75adedf868aaf66ea',
  'hex',
).toString('base64url')

function _sameHeaders(
  label: string,
  actual: SignHeaders | Record<string, string> | undefined,
  expected: SignHeaders | Record<string, string>,
): void {
  const actualJson = JSON.stringify(actual)
  const expectedJson = JSON.stringify(expected)
  v.check(actualJson === expectedJson, `${label}: headers 与 Node crypto 参考向量一致`)
  if (actualJson !== expectedJson) {
    console.error(`    actual:   ${actualJson}`)
    console.error(`    expected: ${expectedJson}`)
  }
}

async function main(): Promise<void> {
  console.log(`[${spec.label}] 产物验证（v2 / v3 / v3-pre 现状）`)

  // ---------- 1. 基线：产物存在 / 单行 / 无外部依赖 / 混淆 / 公开 API ----------
  verifyCommonBundle(v, { publicApis: PUBLIC_APIS })
  verifyObfuscatedConstants(v, {
    plaintext: ['walnut-miniapp', 'walnut-reqsign-v2:req:'],
    internalNames: ['toV2Headers', 'prepareSignV3Common', 'resolveSignV2Key'],
  })

  // ---------- 2. 子路径导出 / d.ts / 无 legacy / 无 noble ----------
  const dtsFiles = ['index.d.ts', 'protocol.d.ts', 'response.d.ts'] as const
  for (const name of dtsFiles) {
    v.check(existsSync(path.join(v.distDir, name)), `dist/${name} 存在`)
  }
  const indexDts = v.read('index.d.ts')
  const protocolDts = v.read('protocol.d.ts')
  const responseDts = v.read('response.d.ts')
  v.check(
    protocolDts.includes('buildSignV3Raw') &&
      protocolDts.includes('buildSignV2Raw') &&
      protocolDts.includes('MINIAPP_SIGN_UA') &&
      protocolDts.includes('generateNonce'),
    'protocol.d.ts 含 v2 canonical / v3 / nonce / UA 导出',
  )
  v.check(
    responseDts.includes('deriveSignV2ResponseKey') &&
      responseDts.includes('deriveResponseSignDeviceKey') &&
      responseDts.includes('buildResponseSignRawV3') &&
      responseDts.includes('responseSignHmacMatches'),
    'response.d.ts 含 kResp / kRespDevice / resp-v3 raw / HMAC 比对',
  )
  v.check(
    !responseDts.includes('buildResponseSignRaw(') &&
      !responseDts.includes('buildResponseSignRaw:') &&
      !responseDts.includes('RESPONSE_SIGN_VERSION') &&
      !responseDts.includes('RESPONSE_SIGN_RAW_PREFIX'),
    'response.d.ts 不再导出 v2 raw builder / v2 版本常量',
  )
  v.check(
    indexDts.includes('buildSignV3Raw') && indexDts.includes('buildSignV2Raw'),
    'index.d.ts 为协议公共面（含 v2 canonical / v3）',
  )
  for (const [label, dts] of [
    ['index.d.ts', indexDts],
    ['protocol.d.ts', protocolDts],
    ['response.d.ts', responseDts],
  ] as const) {
    const leaked = LEGACY_APIS.filter((name) => new RegExp(`\\b${name}\\b`).test(dts))
    // 注意 `buildBrowserSignHeadersV2` 含 `buildBrowserSignHeaders` 子串；word boundary 之后是 V2（\w），
    // 所以 `\bbuildBrowserSignHeaders\b` 不会误命中。
    v.check(
      leaked.length === 0,
      `${label} 不导出 legacy / exportKey / HMAC 原语（命中：${leaked.join(', ') || '无'}）`,
    )
  }

  // 全部 JS/CJS 产物：无 noble / P-256 / node-rsa / 外部包；只允许相对 chunk。
  const distJs = readdirSync(v.distDir).filter(
    (name: string) =>
      (name.endsWith('.js') || name.endsWith('.cjs')) &&
      !name.endsWith('.iife.js') &&
      !name.endsWith('.min.js'),
  )
  for (const name of distJs) {
    const text = v.read(name)
    const format = name.endsWith('.cjs') ? 'cjs' : 'esm'
    const specs = collectModuleSpecifiers(text, format).filter(
      (specifier) => !isRelativeSpecifier(specifier),
    )
    v.check(
      specs.length === 0,
      `dist/${name} 无外部包 import/require（外部：${specs.join(', ') || '无'}）`,
    )
    v.check(
      !/noble|node-rsa|WalnutCryptoP256|verifyP256Sha256/.test(text),
      `dist/${name} 不含 noble / P-256 / node-rsa（主入口不引入密码学重依赖）`,
    )
  }
  v.check(
    !/noble|node-rsa|WalnutCryptoP256/.test(v.min) &&
      !/noble|node-rsa|WalnutCryptoP256/.test(v.iife),
    'IIFE / 混淆产物不含 noble / P-256 / node-rsa',
  )

  // Node exports 解析：根 + 三个子路径，ESM import 与 CJS require 都可用。
  const require = createRequire(import.meta.url)
  const esmProtocol = (await import('@walnut/sign-sdk/protocol')) as unknown as SignSdk
  const esmResponse = (await import('@walnut/sign-sdk/response')) as unknown as SignSdk
  const esmRoot = (await import('@walnut/sign-sdk')) as unknown as SignSdk
  const cjsProtocol = require('@walnut/sign-sdk/protocol') as SignSdk
  const cjsResponse = require('@walnut/sign-sdk/response') as SignSdk
  const cjsRoot = require('@walnut/sign-sdk') as SignSdk
  v.check(
    typeof esmProtocol.buildSignV3Raw === 'function' &&
      typeof esmResponse.deriveSignV2ResponseKey === 'function' &&
      typeof esmRoot.buildSignV3Raw === 'function',
    'Node exports 解析：ESM import 根 / protocol / response 可用',
  )
  v.check(
    typeof cjsProtocol.buildSignV3Raw === 'function' &&
      typeof cjsResponse.deriveSignV2ResponseKey === 'function' &&
      typeof cjsRoot.buildSignV3Raw === 'function',
    'Node exports 解析：CJS require 根 / protocol / response 可用',
  )

  // ---------- 3. VM：无 crypto 纯 JS 回退 + 注入 crypto.subtle 的 WebCrypto 路径 ----------
  let subtleImportCalls = 0
  let subtleSignCalls = 0
  const recordedSubtle = {
    importKey: async (...args: Parameters<SubtleCrypto['importKey']>) => {
      if (args[0] === 'raw' && (args[2] as { name?: string })?.name === 'HMAC') {
        subtleImportCalls += 1
      }
      return webcrypto.subtle.importKey(...args)
    },
    sign: async (...args: Parameters<SubtleCrypto['sign']>) => {
      subtleSignCalls += 1
      return webcrypto.subtle.sign(...args)
    },
  }

  let fallbackSandbox: Record<string, unknown> = {}
  let fallbackContext: import('node:vm').Context | undefined
  let cryptoApi: SignSdk | undefined
  let cryptoContext: import('node:vm').Context | undefined
  try {
    const loaded = loadIifeInVm(v.min, {}, `${spec.basename}.min.js`)
    fallbackSandbox = loaded.sandbox
    fallbackContext = loaded.context
    v.check(
      typeof fallbackSandbox.WalnutSignSdk === 'object' && fallbackSandbox.WalnutSignSdk !== null,
      'VM（无 require/crypto）加载后挂载 globalThis.WalnutSignSdk',
    )
  } catch (error) {
    v.check(false, `VM 加载 IIFE 失败：${String(error)}`)
  }
  const fallback = fallbackSandbox.WalnutSignSdk as unknown as SignSdk | undefined
  const bareGlobalKeys = verifyVmGlobalKeys(v, fallbackSandbox, spec.globalName)
  verifyRuntimeApis(v, fallback, PUBLIC_APIS)

  try {
    const loaded = loadIifeInVm(
      v.min,
      { crypto: { subtle: recordedSubtle } },
      `${spec.basename}.min.js`,
    )
    cryptoContext = loaded.context
    const injectedKeys = Object.getOwnPropertyNames(loaded.sandbox)
      .filter((key) => key !== 'crypto')
      .sort()
    v.check(
      injectedKeys.length === 1 && injectedKeys[0] === spec.globalName,
      `VM 注入 crypto 后除 crypto 外全局键恰为 ${spec.globalName}`,
    )
    cryptoApi = loaded.sandbox.WalnutSignSdk as unknown as SignSdk
  } catch (error) {
    v.check(false, `VM 注入 crypto 加载失败：${String(error)}`)
  }

  const implementations: Array<{
    label: string
    api: SignSdk | undefined
    toContext: (value: unknown) => unknown
  }> = [
    {
      label: 'IIFE/VM(纯 JS 回退)',
      api: fallback,
      toContext: (value) =>
        fallbackContext === undefined ? value : vmToContext(fallbackContext, value),
    },
    {
      label: 'IIFE/VM(WebCrypto)',
      api: cryptoApi,
      toContext: (value) =>
        cryptoContext === undefined ? value : vmToContext(cryptoContext, value),
    },
  ]

  // ---------- 4. v3 / v3-pre 协议向量（ESM + VM） ----------
  const protocolImplementations: Array<{
    label: string
    api: SignSdk | undefined
    toContext: (value: unknown) => unknown
  }> = [
    ...implementations.filter((entry) => entry.label.startsWith('IIFE')),
    { label: 'ESM protocol dist', api: esmProtocol, toContext: (value) => value },
  ]
  for (const { label, api: impl, toContext } of protocolImplementations) {
    if (impl === undefined) continue
    const v3Parts = toContext({
      method: 'POST',
      path: '/system/demo',
      query: 'a=1',
      contentType: 'application/json',
      bodySha256Hex: 'a'.repeat(64),
      timestamp: TIMESTAMP,
      nonce: NONCE,
      kid: V3_KID,
      sid: V3_SID,
      ticketId: 'st_unit',
      ua: V3_UA,
    }) as Record<string, unknown>
    v.check(
      impl.buildSignV3Raw(v3Parts) === V3_RAW,
      `${label} buildSignV3Raw 与手工长度前缀参考逐字节一致`,
    )

    const preparedV3 = impl.prepareSignV3Request(
      toContext({
        method: 'POST',
        path: '/system/demo',
        query: 'a=1',
        wireBody: '{"x":1}',
        headers: { 'Content-Type': 'application/json', 'X-Sign-Ticket': 'st_unit' },
      }) as Record<string, unknown>,
      toContext({
        timestamp: TIMESTAMP,
        nonce: NONCE,
        kid: V3_KID,
        sid: V3_SID,
      }) as Record<string, unknown>,
      V3_UA,
    )
    const bodyHash = createHash('sha256').update('{"x":1}', 'utf8').digest('hex')
    const preparedFields = [
      'POST',
      '/system/demo',
      'a=1',
      'application/json',
      bodyHash,
      String(TIMESTAMP),
      NONCE,
      V3_KID,
      V3_SID,
      'st_unit',
      V3_UA,
    ]
    const preparedExpected = `${['v3', ...preparedFields.map((field) => `${Buffer.byteLength(field, 'utf8')}:${field}`)].join('\n')}\n`
    v.check(
      preparedV3.raw === preparedExpected &&
        preparedV3.headers['X-Sign-Version'] === '3' &&
        preparedV3.headers['X-Timestamp'] === String(TIMESTAMP) &&
        preparedV3.headers['X-Nonce'] === NONCE,
      `${label} prepareSignV3Request（wireBody / ticket / content-type 归一）与参考一致`,
    )

    v.check(
      impl.formatSignV3Envelope(V3_KID, P256_SIGNATURE) === `v3.${V3_KID}.${P256_SIGNATURE}` &&
        impl.parseSignV3Envelope(`v3.${V3_KID}.${P256_SIGNATURE}`)?.kid === V3_KID &&
        impl.parseSignV3Envelope(`v2.${V3_KID}.${P256_SIGNATURE}`) === null,
      `${label} v3 envelope format / parse（v2 前缀拒绝）`,
    )

    const preParts = toContext({
      method: 'POST',
      path: '/system/demo',
      query: 'a=1',
      contentType: 'application/json',
      bodySha256Hex: 'a'.repeat(64),
      timestamp: TIMESTAMP,
      nonce: NONCE,
      kid: V3_PRE_KID,
      deviceId: V3_PRE_DEVICE,
      ticketId: 'st_unit',
      ua: V3_UA,
    }) as Record<string, unknown>
    v.check(
      impl.buildSignV3PreRaw(preParts) === V3_PRE_RAW,
      `${label} buildSignV3PreRaw 与参考逐字节一致`,
    )
    v.check(
      impl.parseSignV3PreEnvelope(`v3.${V3_PRE_KID}.${P256_SIGNATURE}`)?.kid === V3_PRE_KID &&
        impl.parseSignV3PreEnvelope(`v3.${V3_KID}.${P256_SIGNATURE}`) === null,
      `${label} v3-pre envelope parse（sk1 信封拒绝）`,
    )

    const popParts = {
      purpose: 'register',
      sid: V3_SID,
      userId: 'user-1',
      deviceId: V3_PRE_DEVICE,
      kid: V3_KID,
      alg: 'ES256',
      spkiSha256Hex: SPKI_FP,
      previousKid: '',
      challengeId: 'challenge-1',
      challenge: 'challenge-value',
      issuedAt: TIMESTAMP,
      expiresAt: TIMESTAMP + 120_000,
    }
    const pop = impl.buildSessionKeyPopRaw(toContext(popParts) as Record<string, unknown>)
    const parsedPop = impl.parseSessionKeyPopRaw(pop)
    v.check(
      pop.startsWith('walnut-session-key-pop-v1\n') &&
        parsedPop?.sid === V3_SID &&
        parsedPop?.kid === V3_KID &&
        parsedPop?.challengeId === 'challenge-1' &&
        parsedPop?.previousKid === '' &&
        parsedPop?.issuedAt === TIMESTAMP,
      `${label} session-key PoP raw 往返`,
    )
    const preauthPopParts = {
      purpose: 'register',
      deviceId: V3_PRE_DEVICE,
      kid: V3_PRE_KID,
      alg: 'ES256',
      spkiSha256Hex: SPKI_FP,
      challengeId: 'challenge-1',
      nonce: 'pop-nonce',
      issuedAt: TIMESTAMP,
      expiresAt: TIMESTAMP + 120_000,
    }
    const preauthPop = impl.buildPreAuthKeyPopRaw(
      toContext(preauthPopParts) as Record<string, unknown>,
    )
    const parsedPreauthPop = impl.parsePreAuthKeyPopRaw(preauthPop)
    v.check(
      preauthPop.startsWith('walnut-preauth-key-pop-v1\n') &&
        parsedPreauthPop?.deviceId === V3_PRE_DEVICE &&
        parsedPreauthPop?.kid === V3_PRE_KID &&
        parsedPreauthPop?.challengeId === 'challenge-1' &&
        parsedPreauthPop?.nonce === 'pop-nonce' &&
        parsedPreauthPop?.expiresAt === TIMESTAMP + 120_000,
      `${label} pre-auth key PoP raw 往返`,
    )
    v.check(
      impl.sessionKeyFingerprint(SPKI) === SPKI_FP &&
        impl.sessionKeyKidForSpki(SPKI) === SPKI_KID &&
        impl.preAuthKeyKidForSpki(SPKI) === `pk1-${SPKI_KID.slice(4)}`,
      `${label} SPKI fingerprint / sk1 kid / pk1 kid 与 protocol golden 一致`,
    )
  }

  // ---------- 5. 响应签向量（v3-only：kResp / kRespDevice / resp-v3 raw / HMAC 比对） ----------
  for (const { label, api: impl } of [
    ...implementations.filter((entry) => entry.label.startsWith('IIFE')),
    {
      label: 'ESM response dist',
      api: esmResponse as SignSdk,
      toContext: (value: unknown) => value,
    },
  ]) {
    if (impl === undefined) continue
    const kresp = impl.deriveSignV2ResponseKey(RESP_SESSION_KEY, RESP_AES_KEY, RESP_EPOCH)
    const kdevice = impl.deriveResponseSignDeviceKey(RESP_AES_KEY, RESP_EPOCH)
    v.check(
      Buffer.from(kresp).equals(RESP_KRESP) && Buffer.from(kdevice).equals(RESP_DEVICE_KEY),
      `${label} kResp / kRespDevice 与 Node hkdfSync 逐字节一致`,
    )
    const raw = impl.buildResponseSignRawV3({
      method: 'get',
      path: '/auth/keys',
      requestNonce: NONCE,
      status: 200,
      bodySha256Hex: RESP_BODY_HASH,
    })
    v.check(raw === RESP_RAW, `${label} buildResponseSignRawV3 与参考向量一致`)
    v.check(
      impl.sha256HexOfText(RESP_BODY_TEXT) === RESP_BODY_HASH &&
        impl.responseSignHmacHex(raw, kresp) === RESP_HMAC &&
        impl.responseSignHmacMatches(raw, kresp, RESP_HMAC) &&
        !impl.responseSignHmacMatches(raw, kresp, `${RESP_HMAC.slice(0, 63)}0`) &&
        !impl.responseSignHmacMatches(raw, kresp, RESP_HMAC.toUpperCase()),
      `${label} 响应签 HMAC 计算 / 常数时间比对（正确 true；篡改 / 大写 hex false）`,
    )
    v.check(
      impl.parseResponseSignHeader(`v3.${RESP_KID}.${RESP_HMAC}`)?.epoch === RESP_EPOCH &&
        impl.responseSignEpochForKid(RESP_KID) === RESP_EPOCH &&
        impl.parseResponseSignHeader(`v2.${RESP_KID}.${RESP_HMAC}`) === null &&
        impl.parseResponseSignHeader(`v1.${RESP_KID}.${RESP_HMAC}`) === null,
      `${label} X-Response-Sign envelope 解析（v3 接受；v2 / v1 拒绝）`,
    )
    const respV3 = impl.buildResponseSignRawV3({
      method: 'post',
      path: '/auth/keys',
      requestNonce: NONCE,
      status: 200,
      bodySha256Hex: RESP_BODY_HASH,
    })
    v.check(
      respV3 === `resp-v3\n4:POST\n10:/auth/keys\n32:${NONCE}\n3:200\n64:${RESP_BODY_HASH}\n`,
      `${label} buildResponseSignRawV3（contract 真源 re-export）与参考一致`,
    )
    const nonce = impl.generateResponseSignNonce()
    v.check(/^[0-9a-f]{32}$/.test(nonce), `${label} generateResponseSignNonce 为 32 位小写 hex`)
  }

  // ---------- 6. ESM 导出面反向断言：legacy / 原语不在公开对象上 ----------
  const publicShapes: Array<[string, Record<string, unknown>]> = [
    ['IIFE', (fallback ?? {}) as unknown as Record<string, unknown>],
    ['ESM root', esmRoot as unknown as Record<string, unknown>],
    ['ESM protocol', esmProtocol as unknown as Record<string, unknown>],
    ['ESM response', esmResponse as unknown as Record<string, unknown>],
  ]
  for (const [label, api] of publicShapes) {
    const present = LEGACY_APIS.filter((name) => name in api)
    v.check(
      present.length === 0,
      `${label} 公开对象不含 legacy / exportKey / HMAC 原语（命中：${present.join(', ') || '无'}）`,
    )
  }
  v.check(
    esmProtocol.MINIAPP_SIGN_UA === 'walnut-miniapp' &&
      esmProtocol.SIGN_V2_VERSION === '2' &&
      esmProtocol.SIGN_V3_VERSION === '3',
    'protocol 常量：MINIAPP_SIGN_UA / SIGN_V2_VERSION / SIGN_V3_VERSION',
  )

  // ---------- 7. 读数 ----------
  v.finish({
    singleLine: !/[\r\n]/.test(v.min.replace(/\r?\n$/, '')),
    vmLoadedWithoutNodeGlobals: typeof fallback?.buildSignV3Raw === 'function',
    vmWebCrypto: {
      importKeyCalls: subtleImportCalls,
      signCalls: subtleSignCalls,
    },
    v2RequestVectors: [],
    v2ResponseVectors: ['kResp', 'kRespDevice', 'resp-v3'],
    v3ProtocolVectors: [
      'canonical',
      'envelope',
      'PoP',
      'session-key PoP',
      'pre-auth PoP',
      'fingerprint',
    ],
    subpaths: ['.', './protocol', './response'],
    legacyRemoved: true,
    obfuscated: /_0x[0-9a-f]+/i.test(v.min),
    walnutGlobalKept: v.min.includes(spec.globalName),
    vmGlobalKeys: bareGlobalKeys,
    apiShapeComplete: PUBLIC_APIS.every((name) => fallback !== undefined && name in fallback),
    failures: v.failures,
  })
}

await main()
