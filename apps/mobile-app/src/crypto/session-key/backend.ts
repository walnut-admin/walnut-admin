import type {
  P256KeyPair,
  P256PrivateKeyHandle,
  P256PrivateKeyJwk,
  P256Provider,
} from '@walnut/crypto-sdk/p256'
import type {
  SessionKeyCryptoPort,
  SessionKeyP256Provider,
  SessionKeyStorePort,
} from '@walnut/session-key-sdk'
import type { MobileWebCryptoProbe } from '../webcrypto'
import type { KeyValueStorage } from '@/session/storage'
import { createMemoryStorage } from '@/session/storage'
import { probeMobileWebCrypto } from '../webcrypto'
import {
  createEncryptedSessionKeyStore,
  createIndexedDbSessionKeyStore,
  MOBILE_SESSION_KEY_STORAGE_KEY,
  probeIndexedDbSessionKeyStore,
} from './store'

/**
 * mobile-app 的 P-256 后端选择（ADR 0055）：
 * 1) WebCrypto：`detectWebCryptoP256()` + 真实 keygen→sign→verify 自检；私钥固定 `extractable:false`；
 * 2) non-extractable 句柄只能随 IndexedDB 结构化克隆跨重载存活 → 无 IDB / 探针失败不假装安全，退回；
 * 3) 否则 `/p256-purejs`（动态 import；JWK 封套经 App Keystore 加密存储，密钥在 JS 内存可导出）；
 * 4) 选定后运行期不再切换（fail-closed）；重载 / 重新登录才重新探测。
 * LINK: apps/docs/src/zh-CN/content/adr/0055-session-p256-v3-request-signing.md
 */

export type MobileSessionKeyCryptoMode = 'webcrypto' | 'pure-js'
export type MobileSessionKeyStoreKind = 'indexeddb' | 'secure-storage'

/** pure-js 记录里 `material` 的封套形态（JSON 友好；不含 `d` 之外的会话信息）。 */
export const PURE_JS_MATERIAL_KIND = 'walnut-mobile-p256-jwk-v1'

export interface PureJsSessionKeyMaterial {
  readonly kind: typeof PURE_JS_MATERIAL_KIND
  readonly jwk: P256PrivateKeyJwk
  /** 生成时的 SPKI / kid：sign 时与导入私钥重新导出的公钥对拍，防「记录被换成另一把钥」。 */
  readonly spki: string
  readonly kid: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isPureJsSessionKeyMaterial(value: unknown): value is PureJsSessionKeyMaterial {
  return (
    isRecord(value) &&
    value.kind === PURE_JS_MATERIAL_KIND &&
    isRecord(value.jwk) &&
    typeof value.spki === 'string' &&
    typeof value.kid === 'string'
  )
}

/** 现有安全 RNG 口径：`crypto.getRandomValues`（缺失即抛错，绝不回退 `Math.random`）。 */
export function mobileSecureRandomBytes(length: number): Uint8Array {
  if (!Number.isInteger(length) || length < 1 || length > 65_536) {
    throw new Error('[mobile-app] invalid CSPRNG length')
  }
  const cryptoApi = globalThis.crypto
  if (cryptoApi === undefined || typeof cryptoApi.getRandomValues !== 'function') {
    throw new Error('[mobile-app] crypto.getRandomValues is unavailable')
  }
  const bytes = new Uint8Array(length)
  cryptoApi.getRandomValues(bytes)
  return bytes
}

const P256_SELF_TEST_MESSAGE = 'walnut-session-key-sdk:p256-self-test-v1'

/** 真 keygen → sign → verify 自检；顺带断言私钥不可导出（webcrypto 模式）。 */
async function runProviderSelfTest(
  provider: P256Provider,
  mode: MobileSessionKeyCryptoMode,
): Promise<P256KeyPair> {
  const pair = await provider.generateKeyPair({ extractablePrivate: false })
  if (typeof pair?.spki !== 'string' || pair.spki === '' || pair.kid === '') {
    throw new Error('key pair facts are missing')
  }
  if (mode === 'webcrypto') {
    const extractable = (pair.privateKey as { extractable?: unknown }).extractable
    if (extractable !== false) {
      throw new Error('private key is extractable; refusing non-extractable claim')
    }
  }
  const signature = await provider.sign({
    privateKey: pair.privateKey,
    message: P256_SELF_TEST_MESSAGE,
  })
  const verified = await provider.verify({
    publicKey: pair.publicKey,
    message: P256_SELF_TEST_MESSAGE,
    signature,
  })
  if (verified !== true) throw new Error('P-256 sign/verify self-test failed')
  return pair
}

async function loadPureJsP256Provider(
  randomBytes: (length: number) => Uint8Array,
): Promise<P256Provider> {
  // 纯 JS fallback 子路径：动态 import 保证 @noble/curves 只在 fallback chunk。
  const { createP256PureJsProvider } = await import('@walnut/crypto-sdk/p256-purejs')
  return createP256PureJsProvider({ randomBytes })
}

/**
 * 把 `@walnut/crypto-sdk` 的 P-256 provider 包成 session-key-sdk 的 crypto 端口。
 * webcrypto：`material` = non-extractable `P256PrivateKeyHandle`（含 CryptoKey 句柄）。
 * pure-js：`material` = 可 JSON 的 JWK 封套（静态由 Keystore 加密存储保护）；sign 时重新 import。
 */
export function createMobileSessionKeyCryptoPort(
  mode: MobileSessionKeyCryptoMode,
  provider: P256Provider,
): SessionKeyCryptoPort {
  return {
    async generate() {
      const pair = await provider.generateKeyPair({ extractablePrivate: false })
      if (mode === 'webcrypto') {
        const extractable = (pair.privateKey as { extractable?: unknown }).extractable
        if (extractable !== false) {
          throw new Error('[mobile-app] WebCrypto returned an extractable P-256 private key')
        }
        return {
          material: pair.privateKey,
          spki: pair.spki,
          fp: pair.fp,
          kid: pair.kid,
        }
      }
      const jwk = await provider.exportPrivateKeyJwk(pair.privateKey)
      const material: PureJsSessionKeyMaterial = {
        kind: PURE_JS_MATERIAL_KIND,
        jwk,
        spki: pair.spki,
        kid: pair.kid,
      }
      return { material, spki: pair.spki, fp: pair.fp, kid: pair.kid }
    },

    async sign(material, message) {
      if (mode === 'webcrypto') {
        const extractable = (material as { extractable?: unknown } | null)?.extractable
        if (extractable !== false) {
          throw new Error('[mobile-app] session P-256 key is not a non-extractable WebCrypto key')
        }
        return await provider.sign({ privateKey: material as P256PrivateKeyHandle, message })
      }
      if (!isPureJsSessionKeyMaterial(material)) {
        throw new Error('[mobile-app] session P-256 key material is malformed')
      }
      const privateKey = await provider.importPrivateKeyJwk(material.jwk, { extractable: false })
      // 记录里的 kid/SPKI 与私钥重新导出的公钥必须一致（防记录材料被换钥）。
      const publicKey = (privateKey as { publicKey?: { spki?: unknown; kid?: unknown } }).publicKey
      if (publicKey?.spki !== material.spki || publicKey?.kid !== material.kid) {
        throw new Error('[mobile-app] session P-256 key material does not match its SPKI')
      }
      return await provider.sign({ privateKey, message })
    },
  }
}

export interface MobileSessionKeyBackendOptions {
  /** `auto`（默认）→ 能 WebCrypto+IDB 就 WebCrypto，否则 pure-js；单测可强制。 */
  mode?: 'auto' | MobileSessionKeyCryptoMode
  /** pure-js 记录安全存储（app 传 `secureSessionStorage`；缺省内存，不落盘）。 */
  storage?: KeyValueStorage
  storageKey?: string
  /** 单测注入 IndexedDB 工厂；缺省 `globalThis.indexedDB`。 */
  idbFactory?: IDBFactory | null
  dbName?: string
  storeName?: string
  /** 单测注入：跳过 IndexedDB 探测（强制纯 JS 存储路径）。 */
  disableIndexedDb?: boolean
  probe?: MobileWebCryptoProbe
  /** 单测注入真实 provider（仍会执行真实签名自检）。 */
  webcryptoProvider?: P256Provider
  pureJsProviderFactory?: () => Promise<P256Provider>
  randomBytes?: (length: number) => Uint8Array
  now?: () => number
}

export interface MobileSessionKeyBackend {
  readonly mode: MobileSessionKeyCryptoMode
  readonly storeKind: MobileSessionKeyStoreKind
  readonly provider: P256Provider
  readonly crypto: SessionKeyCryptoPort
  readonly store: SessionKeyStorePort
  readonly idbAvailable: boolean
  /** 无秘密诊断信息（模式 / 存储 / 探测缺口）。 */
  describe: () => {
    mode: MobileSessionKeyCryptoMode
    storeKind: MobileSessionKeyStoreKind
    idbAvailable: boolean
    webcryptoProbe: MobileWebCryptoProbe
    webcryptoP256Detected: boolean
    selfTested: true
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error)
}

export async function createMobileSessionKeyBackend(
  options: MobileSessionKeyBackendOptions = {},
): Promise<MobileSessionKeyBackend> {
  const requested = options.mode ?? 'auto'
  const probe = options.probe ?? probeMobileWebCrypto()
  const randomBytes = options.randomBytes ?? mobileSecureRandomBytes
  // 动态 import：P-256 WebCrypto provider（~28kB）只在后端构建时按需加载，不膨胀首屏 main。
  const { createP256Provider, detectWebCryptoP256 } = await import('@walnut/crypto-sdk/p256')
  const webcryptoDetected = detectWebCryptoP256()
  const webcryptoAllowed = requested !== 'pure-js' && webcryptoDetected
  let webcryptoFailure: string | null = null

  if (webcryptoAllowed) {
    try {
      const provider = options.webcryptoProvider ?? createP256Provider()
      await runProviderSelfTest(provider, 'webcrypto')
      const factory =
        options.disableIndexedDb === true
          ? null
          : (options.idbFactory ?? globalThis.indexedDB ?? null)
      const idbAvailable =
        factory !== null &&
        (await probeIndexedDbSessionKeyStore({
          factory,
          ...(options.dbName === undefined ? {} : { dbName: options.dbName }),
          ...(options.storeName === undefined ? {} : { storeName: options.storeName }),
        }))
      if (factory !== null && idbAvailable) {
        return {
          mode: 'webcrypto',
          storeKind: 'indexeddb',
          provider,
          crypto: createMobileSessionKeyCryptoPort('webcrypto', provider),
          store: createIndexedDbSessionKeyStore({
            factory,
            ...(options.dbName === undefined ? {} : { dbName: options.dbName }),
            ...(options.storeName === undefined ? {} : { storeName: options.storeName }),
          }),
          idbAvailable: true,
          describe: () => ({
            mode: 'webcrypto',
            storeKind: 'indexeddb',
            idbAvailable: true,
            webcryptoProbe: probe,
            webcryptoP256Detected: true,
            selfTested: true,
          }),
        }
      }
      webcryptoFailure = 'IndexedDB unavailable for non-extractable key handles'
    } catch (error) {
      webcryptoFailure = messageOf(error)
    }
    if (requested === 'webcrypto') {
      throw new Error(
        `[mobile-app] WebCrypto P-256 backend unavailable: ${webcryptoFailure ?? 'unknown'}`,
      )
    }
  } else if (requested === 'webcrypto') {
    throw new Error('[mobile-app] WebCrypto P-256 is not available on this host')
  }

  let provider: P256Provider
  try {
    provider =
      options.pureJsProviderFactory === undefined
        ? await loadPureJsP256Provider(randomBytes)
        : await options.pureJsProviderFactory()
    await runProviderSelfTest(provider, 'pure-js')
  } catch (error) {
    throw new Error(`[mobile-app] P-256 pure-JS backend unavailable: ${messageOf(error)}`)
  }

  const store = createEncryptedSessionKeyStore({
    storage: options.storage ?? createMemoryStorage(),
    ...(options.storageKey === undefined ? {} : { storageKey: options.storageKey }),
  })

  return {
    mode: 'pure-js',
    storeKind: 'secure-storage',
    provider,
    crypto: createMobileSessionKeyCryptoPort('pure-js', provider),
    store,
    idbAvailable: false,
    describe: () => ({
      mode: 'pure-js',
      storeKind: 'secure-storage',
      idbAvailable: false,
      webcryptoProbe: probe,
      webcryptoP256Detected: webcryptoDetected,
      selfTested: true,
    }),
  }
}

/** 供 SDK 工厂直接用（结构兼容；不经过本文件的 crypto 封套）。 */
export type MobileSessionKeyP256Provider = SessionKeyP256Provider

export { MOBILE_SESSION_KEY_STORAGE_KEY }
