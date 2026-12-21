import { webcrypto } from 'node:crypto'
/**
 * 产物验证（`test:bundle` / `build` 末尾自动跑）：Node VM 实测无外部依赖 + 单行 + 公开 API。
 * 检查 ESM/CJS/d.ts + 多子路径 + IIFE + 混淆 min；ESM/CJS 仅相对 chunk、workspace 已内联；
 * min 单行且保留 `WalnutDeviceIdentitySDK` 与公开 API；VM 全局键仅该命名空间；错误 / 判据可用。
 * 失败非 0；读数写 `dist/device-identity-sdk-artifacts.json`。详见 README §构建。
 */
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import {
  loadIifeInVm,
  startBundleVerification,
  verifyCommonBundle,
  verifyRuntimeApis,
  verifyVmGlobalKeys,
} from '@walnut/scripts/lib/sdk-bundle'
import { DEVICE_IDENTITY_BUNDLE_SPEC } from './bundle-spec.ts'

const root = path.resolve(import.meta.dirname, '..')
const spec = DEVICE_IDENTITY_BUNDLE_SPEC

/** 公开 API（运行时全局对象上必须存在的属性名；混淆器保留属性名）。 */
const PUBLIC_APIS = [
  'createDeviceIdentity',
  'createDeviceIdManager',
  'createDeviceKeyManager',
  'createDeviceKeyCryptoPort',
  'createWebCryptoDeviceKeyCryptoPort',
  'createMemoryDeviceKeyStore',
  'createSignMaterialProvider',
  'runSignInitialPop',
  'parseSignChallenge',
  'buildSignInitialRequest',
  'validateSignInitialResponse',
  'fetchDeviceSigningMaterial',
  'isValidDeviceId',
  'isValidDeviceRsaKeyRecord',
  'isOldKeyProofRequiredError',
  'DeviceIdentityError',
  'isDeviceIdentityError',
  'DEVICE_RSA_KEY_TTL_MS',
  'WALNUT_DEVICE_ID_PREFIX',
] as const

const SUBPATH_ARTIFACTS = [
  'id.js',
  'id.cjs',
  'key.js',
  'key.cjs',
  'pop.js',
  'pop.cjs',
  'handshake.js',
  'handshake.cjs',
  'errors.js',
  'errors.cjs',
]

const v = startBundleVerification(root, spec)
verifyCommonBundle(v, { publicApis: PUBLIC_APIS })

for (const name of SUBPATH_ARTIFACTS) {
  v.check(fs.existsSync(path.join(v.distDir, name)), `子路径产物 dist/${name} 存在`)
}

// VM：只注入标准 Web API（crypto / TextEncoder / TextDecoder）；不提供 require / module / process / Buffer。
const sandboxGlobals = {
  crypto: webcrypto,
  TextEncoder,
  TextDecoder,
}
const { sandbox } = loadIifeInVm(
  v.read('walnut-device-identity-sdk.min.js'),
  sandboxGlobals,
  'walnut-device-identity-sdk.min.js',
)
const injectedKeys = Object.keys(sandboxGlobals)
verifyVmGlobalKeys(v, sandbox, spec.globalName, injectedKeys)

const runtime = (sandbox as Record<string, unknown>)[spec.globalName]
verifyRuntimeApis(v, runtime, PUBLIC_APIS)

const api = runtime as Record<string, unknown>
v.check(typeof api.createDeviceIdentity === 'function', 'VM 运行时：createDeviceIdentity 可调用')
v.check(typeof api.createDeviceIdManager === 'function', 'VM 运行时：createDeviceIdManager 可调用')
v.check(
  typeof api.createDeviceKeyManager === 'function',
  'VM 运行时：createDeviceKeyManager 可调用',
)
v.check(typeof api.createMemoryDeviceKeyStore === 'function', 'VM 运行时：内存 key store 可调用')
v.check(
  typeof api.isValidDeviceId === 'function' &&
    api.isValidDeviceId('d1_0123456789abcdef0123456789abcdef') === true &&
    api.isValidDeviceId('a'.repeat(64)) === false,
  'VM 运行时：isValidDeviceId 判据正确',
)
v.check(typeof api.DeviceIdentityError === 'function', 'VM 运行时：DeviceIdentityError 可用')
try {
  const error = new (api.DeviceIdentityError as new (code: string) => {
    code: string
    name: string
  })('key-unavailable')
  v.check(
    error.name === 'DeviceIdentityError' && error.code === 'key-unavailable',
    'VM 运行时：DeviceIdentityError 形状正确',
  )
} catch {
  v.check(false, 'VM 运行时：DeviceIdentityError 构造失败')
}

v.finish({
  publicApis: [...PUBLIC_APIS],
  vmGlobal: spec.globalName,
  runtimeEntry: 'index + id + key + pop + handshake + errors (ESM/CJS) / iife',
  note: 'SDK 无 HTTP / 无平台存储；crypto provider / store / transport / RNG / 时钟由宿主注入。',
})
process.exit(0)
