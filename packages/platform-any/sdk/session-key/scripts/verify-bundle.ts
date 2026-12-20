import { webcrypto } from 'node:crypto'
/**
 * 产物验证（`test:bundle` / `build` 末尾自动跑）：Node VM 实测无外部依赖 + 单行 + 公开 API。
 * 1. 产物：ESM/CJS/d.ts + IIFE + 混淆 `.min.js`；ESM/CJS 只允许相对 chunk；workspace 已内联。
 * 2. 单行：`walnut-session-key-sdk.min.js` 去尾换行后不含 CR/LF；IIFE 文本无 require / import。
 * 3. 混淆：含 `_0x…`、保留 `WalnutSessionKeySdk` 全局名、与 tsdown IIFE 不同。
 * 4. 运行时：VM 里取全局命名空间（除注入的 `crypto` / `TextEncoder` 外不泄漏其它全局），
 *    公开 API 真实存在；错误类型与内存 store 在 VM 内可用。
 * 失败退出码非 0；读数写 `dist/session-key-sdk-artifacts.json`。详见 README §构建。
 */
import path from 'node:path'
import process from 'node:process'
import {
  loadIifeInVm,
  startBundleVerification,
  verifyCommonBundle,
  verifyRuntimeApis,
  verifyVmGlobalKeys,
} from '@walnut/scripts/lib/sdk-bundle'
import { SESSION_KEY_BUNDLE_SPEC } from './bundle-spec.ts'

const root = path.resolve(import.meta.dirname, '..')
const spec = SESSION_KEY_BUNDLE_SPEC

/** 公开 API（运行时全局对象上必须存在的属性名；混淆器保留属性名）。 */
const PUBLIC_APIS = [
  'createSessionKeyManager',
  'createP256CryptoPort',
  'createMemorySessionKeyStore',
  'SessionKeyError',
  'isSessionKeyError',
  'isAmbiguousSessionKeyFailure',
  'sessionKeyErrorFromUnknown',
  'sanitizeSessionKeyReason',
  'validateStoredSessionKey',
  'toSessionKeyPublicRecord',
  'toSessionKeyLogView',
  'readPendingRotation',
  'DEFAULT_SESSION_KEY_CHALLENGE_RETRIES',
  'DEFAULT_SESSION_KEY_RECORD_TTL_MS',
] as const

const v = startBundleVerification(root, spec)
verifyCommonBundle(v, { publicApis: PUBLIC_APIS })

// VM：只注入标准 Web API（crypto / TextEncoder）；不提供 require / module / process / Buffer。
const sandboxGlobals = {
  crypto: webcrypto,
  TextEncoder,
}
const { sandbox } = loadIifeInVm(
  v.read('walnut-session-key-sdk.min.js'),
  sandboxGlobals,
  'walnut-session-key-sdk.min.js',
)
const injectedKeys = Object.keys(sandboxGlobals)
verifyVmGlobalKeys(v, sandbox, spec.globalName, injectedKeys)

const runtime = (sandbox as Record<string, unknown>)[spec.globalName]
verifyRuntimeApis(v, runtime, PUBLIC_APIS)

const api = runtime as Record<string, unknown>
v.check(
  typeof api.createSessionKeyManager === 'function',
  'VM 运行时：createSessionKeyManager 可调用',
)
v.check(
  typeof api.createMemorySessionKeyStore === 'function',
  'VM 运行时：createMemorySessionKeyStore 可调用',
)
v.check(typeof api.SessionKeyError === 'function', 'VM 运行时：SessionKeyError 可用')
try {
  const error = new (api.SessionKeyError as new (code: string) => { code: string; name: string })(
    'no-key',
  )
  v.check(
    error.name === 'SessionKeyError' && error.code === 'no-key',
    'VM 运行时：SessionKeyError 形状正确',
  )
} catch {
  v.check(false, 'VM 运行时：SessionKeyError 构造失败')
}

v.finish({
  publicApis: [...PUBLIC_APIS],
  vmGlobal: spec.globalName,
  runtimeEntry: 'index + errors (ESM/CJS) / iife',
  note: 'SDK 无外部运行时依赖；provider/store/transport 由宿主注入（IIFE 只暴露类与工厂）。',
})
process.exit(0)
