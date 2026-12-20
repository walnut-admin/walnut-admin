import type { CryptoRecoveryInput, SignerInput } from '@walnut/request/types'
import type {
  MobileSigningMaterial,
  MobileSigningPort,
  MobileSignResetInput,
} from '@/crypto/mobile-crypto-session'
import type { SessionStore } from '@/session/session'
import { buildBrowserSignHeaders } from '@/crypto/sign-engine'

/**
 * 单测用签名端口：固定 aesKey / hkdfInfo，不做真实 RSA 握手；签名算法仍走生产
 * `buildBrowserSignHeaders`（pure-js 模式，确定性）。真实握手的端到端路径见
 * `src/http/runtime.test.ts`（真实 WebCrypto + 本地 fake server）。
 */

export const TEST_AES_KEY = 'test-aes-key-0123456789abcdefghijklmnop'
export const TEST_HKDF_INFO = 'walnut-admin-api-sign-v1'

export interface TestSigningCalls {
  ensure: boolean[]
  invalidate: number
  recover: number
  resetDevice: number
  resetSignKey: MobileSignResetInput[]
}

export interface TestSigningPort extends MobileSigningPort {
  readonly calls: TestSigningCalls
  readonly material: MobileSigningMaterial
  setRecover: (handler: (input: CryptoRecoveryInput) => Promise<boolean> | boolean) => void
}

export function createTestSigningPort(options: {
  store: SessionStore
  now?: () => number
  nonce?: () => string
  material?: Partial<MobileSigningMaterial>
}): TestSigningPort {
  const now = options.now ?? (() => Date.now())
  const material: MobileSigningMaterial = {
    aesKey: options.material?.aesKey ?? TEST_AES_KEY,
    hkdfInfo: options.material?.hkdfInfo ?? TEST_HKDF_INFO,
  }
  const calls: TestSigningCalls = {
    ensure: [],
    invalidate: 0,
    recover: 0,
    resetDevice: 0,
    resetSignKey: [],
  }
  let recoverHandler: ((input: CryptoRecoveryInput) => Promise<boolean> | boolean) | null = null

  return {
    calls,
    material,
    setRecover(handler) {
      recoverHandler = handler
    },
    async ensureSignMaterial(force = false) {
      calls.ensure.push(force)
      const session = options.store.getSession()
      if (session === null || session.accessToken === '') return null
      return material
    },
    async invalidateSignMaterial() {
      calls.invalidate += 1
    },
    async sign(input: SignerInput) {
      const session = options.store.getSession()
      if (session === null || session.accessToken === '') return {}
      const supplied = input.material as MobileSigningMaterial | null | undefined
      return buildBrowserSignHeaders({
        mode: 'pure-js',
        method: input.method,
        path: input.path,
        ...(input.query === undefined ? {} : { query: input.query }),
        ...(input.body === undefined ? {} : { body: input.body }),
        sessionKey: session.sessionKey,
        material: supplied ?? material,
        timestamp: now(),
        nonce: options.nonce === undefined ? 'n'.repeat(32) : options.nonce(),
      })
    },
    async recoverCrypto(input: CryptoRecoveryInput) {
      calls.recover += 1
      return recoverHandler === null ? false : recoverHandler(input)
    },
    reset() {
      // no-op：静态材料端口无内存状态。
    },
    async resetDeviceIdentity() {
      calls.resetDevice += 1
    },
    async resetSigningKey(input: MobileSignResetInput = {}) {
      calls.resetSignKey.push(input)
      return material
    },
  }
}
