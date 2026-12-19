import type { Axios } from '@walnut/http/instance'
import type {
  CryptoRecoveryInput,
  RequestDraft,
  RequestState,
  RequestTransforms,
} from '@walnut/request/types'
import { SecurityRoutes } from '@walnut/contract'
import { recoverDeviceRegistration } from '@/api/sign-handshake'
import { ensureDeviceRsa, fillDeviceRandomBytes, getDeviceRsaProvider } from '@/utils/device-rsa'
import { decryptV1ResponseField, encryptV1RequestField, V1EnvelopeError } from '@/utils/v1-envelope'

/**
 * miniapp 字段加密 transforms（Round6 四端统一 v1 信封；与 admin `createAdminTransforms` 同语义）：
 * `_autoEncryptRequestData`（点路径，加密先于签名）→ server RSA 公钥 v1 请求信封；
 * `_autoDecryptResponseData` → 设备 RSA 私钥解 v1 响应信封（60B blob + 纯 JS AES-GCM）；
 * 40011 清/重取 server 公钥并重放；40012 重新 PoP 登记（`recoverDeviceRegistration`）后重放。
 * 不降级明文、不读 storage、不打印明文 / 密钥；预算由 runtime 的 crypto/sign 各 1 控制。
 */

interface MiniAppCryptoFlags {
  _autoEncryptRequestData?: unknown
  _autoDecryptResponseData?: unknown
}

const PUBLIC_PEM_HEADER = '-----BEGIN PUBLIC KEY-----'

let serverRsaPubKey = ''

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function keyList(keys: unknown): string[] {
  if (typeof keys === 'string' && keys !== '') return [keys]
  if (!Array.isArray(keys)) return []
  return keys.filter((key): key is string => typeof key === 'string' && key !== '')
}

function cryptoFlags(source: unknown): MiniAppCryptoFlags {
  if (source === null || typeof source !== 'object') return {}
  return source as MiniAppCryptoFlags
}

function readPath(root: Record<string, unknown>, path: string): unknown {
  let current: unknown = root
  for (const segment of path.split('.')) {
    if (current === null || typeof current !== 'object') return undefined
    current = (current as Record<string, unknown>)[segment]
  }
  return current
}

function writePath(root: Record<string, unknown>, path: string, value: unknown): void {
  const segments = path.split('.')
  let current: Record<string, unknown> = root
  for (let index = 0; index < segments.length - 1; index += 1) {
    const segment = segments[index] ?? ''
    const next = current[segment]
    if (next === null || typeof next !== 'object') {
      current[segment] = {}
    }
    current = current[segment] as Record<string, unknown>
  }
  current[segments[segments.length - 1] ?? ''] = value
}

export interface MiniAppTransformsDeps {
  /** GET `/security/rsa/public-key`（经同一 request runtime，sign-free）；可注入测试替身。 */
  getServerRsaPubKey: () => Promise<string>
  /** 可选测试注入（isolate:false 下不依赖 vi.mock；默认用真实设备端口 / 重新登记）。 */
  getDeviceRsaProvider?: typeof getDeviceRsaProvider
  fillDeviceRandomBytes?: typeof fillDeviceRandomBytes
  ensureDeviceRsa?: typeof ensureDeviceRsa
  recoverDeviceRegistration?: typeof recoverDeviceRegistration
}

/** 默认 server 公钥来源：axios GET（SIGN_FREE + auth auto，带 AT / deviceId）。 */
export function createServerRsaPubKeyLoader(getClient: () => Axios): () => Promise<string> {
  return async () => {
    if (serverRsaPubKey !== '') return serverRsaPubKey
    const value = await getClient().get<string>({ url: SecurityRoutes.RSA_PUBLIC_KEY })
    if (typeof value !== 'string' || !value.startsWith(PUBLIC_PEM_HEADER)) {
      throw new V1EnvelopeError('parse', '[miniapp] server RSA public key is malformed')
    }
    serverRsaPubKey = value
    return value
  }
}

/** 测试 / 40011 自愈用：清 server 公钥内存缓存（下一次 beforeSign 重新拉取）。 */
export function clearCachedServerRsaPubKey(): void {
  serverRsaPubKey = ''
}

export function createMiniAppTransforms(deps: MiniAppTransformsDeps): RequestTransforms {
  const getProvider = deps.getDeviceRsaProvider ?? getDeviceRsaProvider
  const fillRandomBytes = deps.fillDeviceRandomBytes ?? fillDeviceRandomBytes
  const ensureDevice = deps.ensureDeviceRsa ?? ensureDeviceRsa
  const recoverRegistration = deps.recoverDeviceRegistration ?? recoverDeviceRegistration
  return {
    async beforeSign(draft: RequestDraft, state: RequestState): Promise<void> {
      const keys = keyList(cryptoFlags(draft.source)._autoEncryptRequestData)
      if (keys.length === 0 || state.encrypted === true) return

      // 40011 恢复后的重放：用上一轮保存的明文（draft.data 已是旧密文）重新加密。
      if (state.plainBody !== undefined) {
        draft.data = cloneJson(state.plainBody)
      }
      state.encrypted = true
      if (draft.data === undefined || draft.data === null || draft.data === '') return

      const plainBody = cloneJson(draft.data) as Record<string, unknown>
      state.plainBody = plainBody
      const body = cloneJson(plainBody)
      const provider = getProvider()
      const publicKeyPem = await deps.getServerRsaPubKey()

      let changed = false
      for (const key of keys) {
        const plain = readPath(body, key)
        // 缺键 / null / 空串不加密（与 admin 同条件：锁屏 prefs 等可能不带字段）。
        if (typeof plain === 'string' && plain !== '') {
          const cipher = await encryptV1RequestField(plain, publicKeyPem, provider, fillRandomBytes)
          writePath(body, key, cipher)
          changed = true
        }
      }
      if (changed) draft.data = body
    },

    async afterSuccess(data, context) {
      const keys = keyList(cryptoFlags(context.source)._autoDecryptResponseData)
      if (keys.length === 0 || data === null || typeof data !== 'object') return data

      const session = await ensureDevice()
      const output = cloneJson(data) as Record<string, unknown>
      for (const key of keys) {
        const value = readPath(output, key)
        if (typeof value === 'string' && value !== '') {
          try {
            writePath(
              output,
              key,
              await decryptV1ResponseField(value, session.provider, session.privateKey),
            )
          } catch (error) {
            // 响应字段解密失败：fail-closed（保留原始错误阶段，不返回密文冒充明文）。
            if (error instanceof V1EnvelopeError) throw error
            throw new V1EnvelopeError('parse', '[miniapp] encrypted response field is malformed')
          }
        }
      }
      return output
    },

    async recoverCrypto({ state, error }: CryptoRecoveryInput): Promise<boolean> {
      if (error.code === 40011) {
        // 没有明文可恢复（没走加密 / 空 body）→ 不重放，避免无限 40011。
        if (state.plainBody === undefined) return false
        clearCachedServerRsaPubKey()
        await deps.getServerRsaPubKey()
        state.encrypted = false
        return true
      }
      if (error.code === 40012) {
        // server 丢了客户端公钥 → 重新 PoP 登记；重放后签名用同一 aesKey（若 server 也丢了
        // aesKey 会 40113 → sign 通道重取）。预算由 runtime 的 crypto/sign 各 1 控制。
        await recoverRegistration()
        return true
      }
      return false
    },
  }
}
