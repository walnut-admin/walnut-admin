/**
 * 产物验证（`test:bundle` / `build` 末尾自动跑）：Node VM 实测无外部依赖 + 单行 + 同向量 + 混淆。
 * 1. 无依赖：ESM/CJS 只允许相对 chunk；IIFE 在无 require/module/process/Buffer 的 vm 沙箱加载。
 * 2. 单行：`walnut-sign-sdk.min.js`（与 tsdown IIFE）去尾换行后不含 CR/LF。
 * 3. 同向量：VM IIFE（纯 JS 回退 + 注入 crypto.subtle）、ESM dist、Node crypto 三方一致。
 * 4. 混淆：`_0x…` 存在、内联常量不明文、公开全局名 / API 属性名保留。
 * 失败退出码非 0；读数写 `dist/sign-sdk-artifacts.json`。详见 package README。
 */
import { Buffer } from 'node:buffer'
import { createHash, createHmac, hkdfSync, webcrypto } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import vm from 'node:vm'
import { gzipSync } from 'node:zlib'

const root = path.resolve(import.meta.dirname, '..')
const distDir = path.join(root, 'dist')

const failures: string[] = []

function check(condition: unknown, message: string): void {
  if (!condition) {
    failures.push(message)
    console.error(`  ✗ ${message}`)
  } else {
    console.log(`  ✓ ${message}`)
  }
}

function readDist(name: string): string {
  const file = path.join(distDir, name)
  if (!fs.existsSync(file)) {
    failures.push(`缺少产物 ${name}`)
    console.error(`  ✗ 缺少产物 ${name}`)
    return ''
  }
  return fs.readFileSync(file, 'utf8')
}

function sizeOf(name: string): { bytes: number; gzipBytes: number; lines: number; sha256: string } {
  const text = readDist(name)
  const bytes = Buffer.byteLength(text, 'utf8')
  return {
    bytes,
    gzipBytes: gzipSync(Buffer.from(text, 'utf8')).length,
    lines: text === '' ? 0 : text.replace(/\r?\n$/, '').split(/\r?\n/).length,
    sha256: createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16),
  }
}

interface NativeResult {
  timestamp: number
  nonce: string
  keyId: string
  mode: string
  format?: string
  raw: string
  signature: string
  headers: Record<string, string>
}

interface BrowserResult {
  timestamp: number
  nonce: string
  factor: string
  raw: string
  signature: string
  headers: Record<string, string>
}

interface SdkShape {
  buildNativeSignRaw: (request: unknown, timestamp: number, nonce: string, ua?: string) => string
  buildNativeSignHeaders: (input: unknown) => Promise<Record<string, string>>
  buildNativeSignHeadersSync: (input: unknown) => Record<string, string>
  buildNativeSignHeadersLegacy?: (input: unknown) => Promise<Record<string, string>>
  buildNativeSignHeadersLegacySync?: (input: unknown) => Record<string, string>
  formatNativeSignHeaderValue?: (input: { kid: string; hmac: string }) => string
  parseNativeSignHeaderValue?: (value: string) => { format: string }
  signNativeSession: (
    request: unknown,
    credentials: unknown,
    options?: unknown,
  ) => Promise<NativeResult>
  buildBrowserSignHeaders: (
    request: unknown,
    credentials: unknown,
    options: unknown,
  ) => Promise<Record<string, string>>
  buildBrowserSignHeadersV2?: (
    request: unknown,
    credentials: unknown,
    options: unknown,
  ) => Promise<Record<string, string>>
  signBrowserSessionV2?: (
    request: unknown,
    credentials: unknown,
    options: unknown,
  ) => Promise<BrowserResult & { kid?: string; epoch?: number }>
  signBrowserSession: (
    request: unknown,
    credentials: unknown,
    options: unknown,
  ) => Promise<BrowserResult>
  hmacSha256Hex: (message: string, key: string) => string
  generateSignNonce: (now?: number) => string
  MINIAPP_SIGN_UA: string
}

const NATIVE_UA = 'walnut-miniapp'
const BROWSER_UA = 'Mozilla/5.0 WalnutBundleVerify'
const TIMESTAMP = 1_760_000_000_000
const NONCE = 'd'.repeat(32)
const SIGN_KEY = 'c'.repeat(64)
const SIGN_KEY_ID = 'kid-1'
const AES_KEY = 'aes-key-测试'
const HKDF_INFO = 'walnut-admin-api-sign-v1'
const SESSION_KEY = Buffer.from('session-key-bytes-0123456789abcdef', 'utf8').toString('base64')

const REQUEST = {
  method: 'POST',
  path: '/system/user/me?b=2&a=1',
  body: { b: { d: 4, c: 3 }, a: 1 },
}
const REQUEST_RAW = [
  'POST',
  '/system/user/me?b=2&a=1',
  'a=1&b.c=3&b.d=4',
  `timestamp=${TIMESTAMP}`,
  `nonce=${NONCE}`,
  `ua=${NATIVE_UA}`,
].join('|')

function hmac(raw: string, key: string | Uint8Array): string {
  return createHmac('sha256', key).update(raw, 'utf8').digest('hex')
}

function browserRaw(ua: string): string {
  return REQUEST_RAW.replace(`ua=${NATIVE_UA}`, `ua=${ua}`)
}

function dualKey(): Buffer {
  const sessionKeyHash = createHash('sha256').update(Buffer.from(SESSION_KEY, 'base64')).digest()
  return Buffer.from(
    hkdfSync(
      'sha256',
      sessionKeyHash,
      Buffer.from(AES_KEY, 'utf8'),
      Buffer.from(HKDF_INFO, 'utf8'),
      32,
    ),
  )
}

const NATIVE_HMAC = hmac(REQUEST_RAW, SIGN_KEY)
/** 默认 v1：只发 X-Sign（`v1.<kid>.<hmac>`）/ X-Nonce / X-Timestamp。 */
const expectedNativeHeaders = {
  'X-Sign': `v1.${SIGN_KEY_ID}.${NATIVE_HMAC}`,
  'X-Nonce': NONCE,
  'X-Timestamp': String(TIMESTAMP),
}
/** 旧五头（仅 legacy 构造器 / 旧客户端兼容窗口）。 */
const expectedLegacyNativeHeaders = {
  'X-Sign-Mode': 'native',
  'X-Sign-Key-Id': SIGN_KEY_ID,
  'X-Sign': NATIVE_HMAC,
  'X-Nonce': NONCE,
  'X-Timestamp': String(TIMESTAMP),
}
const expectedSingleHeaders = {
  'X-Sign': hmac(browserRaw(BROWSER_UA), AES_KEY),
  'X-Nonce': NONCE,
  'X-Timestamp': String(TIMESTAMP),
}
const expectedDualHeaders = {
  'X-Sign': hmac(browserRaw(BROWSER_UA), dualKey()),
  'X-Nonce': NONCE,
  'X-Timestamp': String(TIMESTAMP),
}

/* ---------- Sign v2 参考向量（Node crypto 独立复算；与 sign-sdk / server golden 同口径） ---------- */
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
  return `${['v2', ...fields.map((field) => `${Buffer.byteLength(field, 'utf8')}:${field}`)].join(
    '\n',
  )}\n`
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

const expectedV2SingleHeaders = {
  'X-Sign-Version': '2',
  'X-Sign': `v2.${V2_KID}.${hmac(v2Raw(BROWSER_UA), v2AnonKey())}`,
  'X-Nonce': NONCE,
  'X-Timestamp': String(TIMESTAMP),
}
const expectedV2DualHeaders = {
  'X-Sign-Version': '2',
  'X-Sign': `v2.${V2_KID}.${hmac(v2Raw(BROWSER_UA), v2DualKey())}`,
  'X-Nonce': NONCE,
  'X-Timestamp': String(TIMESTAMP),
}

function sameHeaders(
  label: string,
  actual: Record<string, string> | undefined,
  expected: Record<string, string>,
): void {
  const actualJson = JSON.stringify(actual)
  const expectedJson = JSON.stringify(expected)
  check(actualJson === expectedJson, `${label}: headers 与 Node crypto 参考向量一致`)
  if (actualJson !== expectedJson) {
    console.error(`    actual:   ${actualJson}`)
    console.error(`    expected: ${expectedJson}`)
  }
}

function loadIifeInVm(
  code: string,
  globals: Record<string, unknown> = {},
): { sandbox: Record<string, unknown>; context: vm.Context } {
  // 沙箱**刻意不提供** require / module / exports / process / Buffer / fetch / XMLHttpRequest / TextEncoder。
  const sandbox: Record<string, unknown> = { ...globals }
  const context = vm.createContext(sandbox)
  vm.runInContext(code, context, {
    filename: 'walnut-sign-sdk.min.js',
    timeout: 10_000,
  })
  return { sandbox, context }
}

/** 在 VM realm 内重建普通对象（跨 realm 的 prototype 不等于 `Object.prototype`，会破坏 `isPlainObject`）。 */
function vmToRealm(context: vm.Context, value: unknown): unknown {
  return vm.runInContext(`(${JSON.stringify(value)})`, context)
}

async function main(): Promise<void> {
  console.log('[sign-sdk] 产物验证')

  // ---------- 1. 单行 / 无外部依赖（文本 + 沙箱） ----------
  const minText = readDist('walnut-sign-sdk.min.js')
  const iifeText = readDist('walnut-sign-sdk.iife.js')
  const esmText = readDist('index.js')
  const cjsText = readDist('index.cjs')

  const minBody = minText.replace(/\r?\n$/, '')
  check(
    minBody.length > 0 && !/[\r\n]/.test(minBody),
    'dist/walnut-sign-sdk.min.js 单行（无 CR/LF）',
  )
  check(
    iifeText.length > 0 && !/[\r\n]/.test(iifeText.replace(/\r?\n$/, '')),
    'dist/walnut-sign-sdk.iife.js 单行（tsdown minify）',
  )
  check(!/\brequire\s*\(/.test(minText), 'IIFE 文本无 require(...)')
  check(
    !/^\s*import\s/m.test(minText) && !/\bfrom\s*["']/.test(minText),
    'IIFE 文本无 import/from 外部依赖',
  )
  // ESM/CJS 多入口允许拆共享 chunk（只允许相对路径 `./chunk`）；不允许任何裸包名外部依赖。
  check(
    !/\bfrom\s*["'](?!\.\/)/.test(esmText) && !/^\s*import\s*["'](?!\.\/)/m.test(esmText),
    'ESM dist 无外部包 import/from（仅允许相对 chunk）',
  )
  check(
    !/\brequire\s*\(\s*["'](?!\.\/)/.test(cjsText),
    'CJS dist 无外部包 require（仅允许相对 chunk）',
  )
  check(
    !/from\s*["']@walnut\//.test(esmText),
    'ESM dist 不引用 workspace 包（@walnut/utils 等已内联）',
  )
  check(
    !/require\s*\(\s*["']@walnut\//.test(cjsText),
    'CJS dist 不引用 workspace 包（@walnut/utils 等已内联）',
  )
  check(
    !/@walnut\/(utils|contract)/.test(esmText),
    'ESM dist 文本不含 @walnut/utils|contract 运行时引用',
  )
  check(
    !/@walnut\/(utils|contract)/.test(cjsText),
    'CJS dist 文本不含 @walnut/utils|contract 运行时引用',
  )
  for (const [label, text] of [
    ['IIFE', iifeText],
    ['min', minText],
    ['ESM', esmText],
    ['CJS', cjsText],
  ] as const) {
    check(!/\beval\s*\(/.test(text), `${label} 产物不含 eval(...)`)
    check(!/\bnew\s+Function\b/.test(text), `${label} 产物不含 new Function(...)`)
  }

  // ---------- 2. IIFE 在无依赖沙箱里加载并签名（纯 JS 回退路径） ----------
  let sandbox: Record<string, unknown> = {}
  let fallbackContext: vm.Context | undefined
  try {
    const loaded = loadIifeInVm(minText)
    sandbox = loaded.sandbox
    fallbackContext = loaded.context
    check(
      typeof sandbox.WalnutSignSdk === 'object' && sandbox.WalnutSignSdk !== null,
      'VM（无 require/crypto）加载后挂载 globalThis.WalnutSignSdk',
    )
  } catch (error) {
    failures.push(`VM 加载 IIFE 失败：${String(error)}`)
    console.error(`  ✗ VM 加载 IIFE 失败：${String(error)}`)
  }
  // 外层 IIFE 包裹后，混淆器引入的 `_0x…` 辅助变量不得泄漏成全局；只允许声明的全局名。
  const bareGlobalKeys = Object.getOwnPropertyNames(sandbox).sort()
  check(
    bareGlobalKeys.length === 1 && bareGlobalKeys[0] === 'WalnutSignSdk',
    `VM 全局键恰为 WalnutSignSdk（实际：${bareGlobalKeys.join(', ') || '无'}）`,
  )
  const fallback = sandbox.WalnutSignSdk as unknown as SdkShape | undefined

  // ---------- 3. WebCrypto 路径：VM 注入 crypto.subtle，记录成功调用 ----------
  let subtleImportOk = 0
  let subtleSignOk = 0
  const recordedSubtle = {
    importKey: async (...args: Parameters<SubtleCrypto['importKey']>) => {
      const key = await webcrypto.subtle.importKey(...args)
      subtleImportOk += 1
      return key
    },
    sign: async (...args: Parameters<SubtleCrypto['sign']>) => {
      const signature = await webcrypto.subtle.sign(...args)
      subtleSignOk += 1
      return signature
    },
  }
  let cryptoSetup = ''
  let cryptoApi: SdkShape | undefined
  let cryptoContextRef: vm.Context | undefined
  let cryptoInjectedGlobalKeys: string[] = []
  try {
    const loaded = loadIifeInVm(minText, { crypto: { subtle: recordedSubtle } })
    cryptoContextRef = loaded.context
    cryptoInjectedGlobalKeys = Object.getOwnPropertyNames(loaded.sandbox)
      .filter((key) => key !== 'crypto')
      .sort()
    cryptoApi = loaded.sandbox.WalnutSignSdk as unknown as SdkShape
    // 跨 realm 的普通对象在 `isPlainObject`（prototype === Object.prototype）下不算 plain object；
    // 真实浏览器 / 小程序只有一个 realm，不会遇到；VM 验证时在 VM 内重新构造输入，贴近真实运行。
    const vmInput = vmToRealm(cryptoContextRef, {
      method: REQUEST.method,
      path: REQUEST.path,
      body: REQUEST.body,
      signKey: SIGN_KEY,
      signKeyId: SIGN_KEY_ID,
      ua: NATIVE_UA,
      timestamp: TIMESTAMP,
      nonce: NONCE,
    })
    await cryptoApi.buildNativeSignHeaders(vmInput)
    cryptoSetup = 'vm-crypto'
  } catch (error) {
    cryptoSetup = `vm-crypto-failed:${String(error)}`
  }
  check(
    subtleImportOk > 0 && subtleSignOk > 0,
    `VM 注入 crypto.subtle 后实际走 WebCrypto（importKey=${subtleImportOk}, sign=${subtleSignOk}）`,
  )
  check(
    cryptoInjectedGlobalKeys.length === 1 && cryptoInjectedGlobalKeys[0] === 'WalnutSignSdk',
    `VM 注入 crypto 后除 crypto 外全局键恰为 WalnutSignSdk（实际：${cryptoInjectedGlobalKeys.join(', ') || '无'}）`,
  )

  // ---------- 4. ESM dist 加载 ----------
  const esm = (await import(
    pathToFileURL(path.join(distDir, 'index.js')).href
  )) as unknown as SdkShape
  check(
    typeof esm.buildNativeSignHeaders === 'function',
    'ESM dist 可 import 并取到 buildNativeSignHeaders',
  )
  const require = createRequire(import.meta.url)
  const selfEsm = (await import('@walnut/sign-sdk')) as unknown as SdkShape
  const selfCjs = require('@walnut/sign-sdk') as SdkShape
  check(
    typeof selfEsm.buildNativeSignHeaders === 'function' &&
      typeof selfCjs.buildNativeSignHeaders === 'function',
    'Node exports 解析可用（import "@walnut/sign-sdk" / require "@walnut/sign-sdk"）',
  )

  // ---------- 5. 同向量：VM IIFE vs ESM dist vs Node crypto ----------
  const implementations: Array<{
    label: string
    api: SdkShape | undefined
    toRealm: (value: unknown) => unknown
  }> = [
    {
      label: 'IIFE/VM(无 crypto 回退)',
      api: fallback,
      toRealm: (value) =>
        fallbackContext === undefined ? value : vmToRealm(fallbackContext, value),
    },
    {
      label: 'IIFE/VM(WebCrypto)',
      api: cryptoApi,
      toRealm: (value) =>
        cryptoContextRef === undefined ? value : vmToRealm(cryptoContextRef, value),
    },
    { label: 'ESM dist', api: esm, toRealm: (value) => value },
  ]

  for (const { label, api: impl, toRealm } of implementations) {
    if (impl === undefined) continue
    const request = toRealm(REQUEST) as typeof REQUEST
    const nativeInput = {
      ...request,
      signKey: SIGN_KEY,
      signKeyId: SIGN_KEY_ID,
      ua: NATIVE_UA,
      timestamp: TIMESTAMP,
      nonce: NONCE,
    }
    const miniappInput = toRealm({ ...nativeInput, mode: 'miniapp' }) as typeof nativeInput
    sameHeaders(
      `${label} native async`,
      await impl.buildNativeSignHeaders(nativeInput),
      expectedNativeHeaders,
    )
    sameHeaders(
      `${label} native sync`,
      impl.buildNativeSignHeadersSync(nativeInput),
      expectedNativeHeaders,
    )
    // v1 默认头与旧 mode 入参无关：传 miniapp 仍是同一套最小三头（不发 X-Sign-Mode）。
    sameHeaders(
      `${label} native mode=miniapp（v1 忽略 mode）`,
      await impl.buildNativeSignHeaders(miniappInput),
      expectedNativeHeaders,
    )
    // 旧五头构造器仍可显式产出（兼容窗口 / 迁移测试）。
    sameHeaders(
      `${label} legacy async`,
      await impl.buildNativeSignHeadersLegacy?.(nativeInput),
      expectedLegacyNativeHeaders,
    )
    sameHeaders(
      `${label} legacy sync`,
      impl.buildNativeSignHeadersLegacySync?.(nativeInput),
      expectedLegacyNativeHeaders,
    )
    check(
      impl.formatNativeSignHeaderValue?.({
        kid: SIGN_KEY_ID,
        hmac: NATIVE_HMAC,
      }) === expectedNativeHeaders['X-Sign'],
      `${label} formatNativeSignHeaderValue 与 v1 向量一致`,
    )
    check(
      impl.parseNativeSignHeaderValue?.(expectedNativeHeaders['X-Sign'])?.format === 'v1',
      `${label} parseNativeSignHeaderValue 识别 v1 信封`,
    )
    sameHeaders(
      `${label} browser single-factor`,
      await impl.buildBrowserSignHeaders(
        request,
        toRealm({ aesKey: AES_KEY }),
        toRealm({ ua: BROWSER_UA, timestamp: TIMESTAMP, nonce: NONCE }),
      ),
      expectedSingleHeaders,
    )
    sameHeaders(
      `${label} browser dual-factor`,
      await impl.buildBrowserSignHeaders(
        request,
        toRealm({ aesKey: AES_KEY, sessionKey: SESSION_KEY, hkdfInfo: HKDF_INFO }),
        toRealm({ ua: BROWSER_UA, timestamp: TIMESTAMP, nonce: NONCE }),
      ),
      expectedDualHeaders,
    )
    // ---------- Sign v2：X-Sign-Version: 2 + v2.<kid>.<hmac> + raw body hash canonical ----------
    check(
      typeof impl.buildBrowserSignHeadersV2 === 'function',
      `${label} 导出 buildBrowserSignHeadersV2`,
    )
    sameHeaders(
      `${label} v2 browser single-factor`,
      await impl.buildBrowserSignHeadersV2?.(
        request,
        toRealm({ aesKey: AES_KEY }),
        toRealm({ ua: BROWSER_UA, timestamp: TIMESTAMP, nonce: NONCE }),
      ),
      expectedV2SingleHeaders,
    )
    sameHeaders(
      `${label} v2 browser dual-factor`,
      await impl.buildBrowserSignHeadersV2?.(
        request,
        toRealm({ aesKey: AES_KEY, sessionKey: SESSION_KEY }),
        toRealm({ ua: BROWSER_UA, timestamp: TIMESTAMP, nonce: NONCE }),
      ),
      expectedV2DualHeaders,
    )
    const v2Result = await impl.signBrowserSessionV2?.(
      request,
      toRealm({ aesKey: AES_KEY, sessionKey: SESSION_KEY }),
      toRealm({ ua: BROWSER_UA, timestamp: TIMESTAMP, nonce: NONCE }),
    )
    check(v2Result?.raw === v2Raw(BROWSER_UA), `${label} signBrowserSessionV2 raw 与参考一致`)
    check(
      v2Result?.signature === expectedV2DualHeaders['X-Sign'].split('.')[2],
      `${label} signBrowserSessionV2 signature 与参考一致`,
    )
    check(
      v2Result?.kid === V2_KID && v2Result?.epoch === V2_EPOCH,
      `${label} signBrowserSessionV2 kid/epoch 与参考一致`,
    )
    const result = await impl.signNativeSession(
      request,
      toRealm({ signKey: SIGN_KEY, signKeyId: SIGN_KEY_ID }),
      toRealm({ ua: NATIVE_UA, timestamp: TIMESTAMP, nonce: NONCE }),
    )
    check(result.raw === REQUEST_RAW, `${label} signNativeSession raw 与参考一致`)
    check(result.signature === NATIVE_HMAC, `${label} signNativeSession signature 与参考一致`)
    check(
      result.headers['X-Sign'] === expectedNativeHeaders['X-Sign'],
      `${label} signNativeSession 默认 v1 信封与参考一致`,
    )
    const legacyResult = await impl.signNativeSession(
      request,
      toRealm({ signKey: SIGN_KEY, signKeyId: SIGN_KEY_ID }),
      toRealm({
        format: 'legacy',
        mode: 'miniapp',
        ua: NATIVE_UA,
        timestamp: TIMESTAMP,
        nonce: NONCE,
      }),
    )
    check(
      legacyResult.signature === NATIVE_HMAC && legacyResult.format === 'legacy',
      `${label} signNativeSession legacy 仍为裸 hmac 且 format=legacy`,
    )
    sameHeaders(`${label} signNativeSession legacy`, legacyResult.headers, {
      ...expectedLegacyNativeHeaders,
      'X-Sign-Mode': 'miniapp',
    })
    check(
      impl.buildNativeSignRaw(request, TIMESTAMP, NONCE) === REQUEST_RAW,
      `${label} buildNativeSignRaw 与参考一致`,
    )
  }

  // ---------- 6. 混淆验证 ----------
  check(minText.includes('WalnutSignSdk'), '混淆产物保留公开全局名 WalnutSignSdk')
  const publicApis = [
    'buildSignRaw',
    'buildNativeSignRaw',
    'buildNativeSignHeaders',
    'buildNativeSignHeadersSync',
    'buildNativeSignHeadersLegacy',
    'buildNativeSignHeadersLegacySync',
    'formatNativeSignHeaderValue',
    'parseNativeSignHeaderValue',
    'signNativeSession',
    'createNativeSessionSigner',
    'signBrowserSession',
    'buildBrowserSignHeaders',
    'buildBrowserSignHeadersV2',
    'signBrowserSessionV2',
    'createBrowserSessionSignerV2',
    'deriveSignV2RequestKey',
    'deriveSignV2ResponseKey',
    'buildSignV2Raw',
    'parseSignV2Envelope',
    'SIGN_V2_VERSION',
    'createBrowserSessionSigner',
    'createRequestSigner',
    'signHmacSha256Hex',
    'hmacSha256Hex',
    'generateSignNonce',
    'generateNonce',
  ]
  const missingApis = publicApis.filter((name) => !minText.includes(name))
  check(
    missingApis.length === 0,
    `混淆产物保留公开 API 属性名（缺失：${missingApis.join(', ') || '无'}）`,
  )
  const runtime = fallback as unknown as Record<string, unknown> | undefined
  const missingRuntimeApis = publicApis.filter(
    (name) => runtime === undefined || !(name in runtime),
  )
  check(
    missingRuntimeApis.length === 0,
    `VM 全局对象保留全部公开 API 属性（缺失：${missingRuntimeApis.join(', ') || '无'}）`,
  )
  check(/_0x[0-9a-f]+/i.test(minText), '混淆产物含 hex 改名标识符（_0x…）')
  check(
    !minText.includes('walnut-miniapp'),
    '混淆产物不再以明文包含内联 UA 常量 walnut-miniapp（字符串数组）',
  )
  check(!minText.includes('walnut-admin-api-sign-v1'), '混淆产物不再以明文包含 HKDF info 常量')
  check(
    !minText.includes('toNativeHeaders') &&
      !minText.includes('toLegacyNativeHeaders') &&
      !minText.includes('toBrowserHeaders'),
    '混淆产物不再保留内部函数名（toNativeHeaders/toLegacyNativeHeaders/toBrowserHeaders）',
  )
  check(
    minText !== iifeText && minText.length !== iifeText.length,
    '混淆产物与 tsdown IIFE 不同（确实经过后处理）',
  )

  // ---------- 7. 读数 ----------
  const artifactNames = fs
    .readdirSync(distDir)
    .filter((name) => name !== 'sign-sdk-artifacts.json')
    .sort()
  const artifacts: Record<string, ReturnType<typeof sizeOf>> = {}
  for (const name of artifactNames) {
    if (fs.statSync(path.join(distDir, name)).isFile()) artifacts[name] = sizeOf(name)
  }
  check(fs.existsSync(path.join(distDir, 'index.d.ts')), 'd.ts 产物存在（dist/index.d.ts）')

  const report = {
    package: '@walnut/sign-sdk',
    generatedBy: 'scripts/verify-bundle.ts',
    checks: {
      singleLine: minBody.length > 0 && !/[\r\n]/.test(minBody),
      iifeSingleLine: iifeText.length > 0 && !/[\r\n]/.test(iifeText.replace(/\r?\n$/, '')),
      vmLoadedWithoutRequire: typeof fallback?.buildNativeSignHeaders === 'function',
      vmWebCrypto: {
        importKeyCalls: subtleImportOk,
        signCalls: subtleSignOk,
        context: cryptoSetup,
      },
      obfuscated: /_0x[0-9a-f]+/i.test(minText),
      walnutGlobalKept: minText.includes('WalnutSignSdk'),
      vmGlobalKeys: bareGlobalKeys,
      vmGlobalKeysWithoutInjectedCrypto: cryptoInjectedGlobalKeys,
      noEvalOrNewFunction:
        !/\beval\s*\(/.test(minText) &&
        !/\bnew\s+Function\b/.test(minText) &&
        !/\beval\s*\(/.test(iifeText) &&
        !/\bnew\s+Function\b/.test(iifeText),
      apiShapeComplete: missingRuntimeApis.length === 0,
      failures,
    },
    artifacts,
  }
  fs.writeFileSync(
    path.join(distDir, 'sign-sdk-artifacts.json'),
    `${JSON.stringify(report, null, 2)}\n`,
    'utf8',
  )

  console.log('\n[sign-sdk] 产物读数：')
  for (const [name, info] of Object.entries(artifacts)) {
    console.log(
      `  ${name.padEnd(28)} ${String(info.bytes).padStart(7)} B  gzip ${String(info.gzipBytes).padStart(6)} B  ${info.lines} line(s)  sha256:${info.sha256}`,
    )
  }

  if (failures.length > 0) {
    console.error(`\n[sign-sdk] 产物验证失败：${failures.length} 项`)
    process.exit(1)
  }
  console.log('\n[sign-sdk] 产物验证通过。')
}

await main()
