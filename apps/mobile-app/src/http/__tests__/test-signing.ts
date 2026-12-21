import type { CryptoRecoveryInput } from '@walnut/request/types'
import type {
  MobileSigningMaterial,
  MobileSigningPort,
  MobileSignResetInput,
} from '@/crypto/mobile-crypto-session'
import type { SessionStore } from '@/session/session'

/**
 * 单测用签名材料端口：固定 aesKey / hkdfInfo，不做真实 RSA 握手。
 * **请求签 v3-only**：v2 `sign` / sign-engine 已删除；本端口只提供签名材料 / 自愈 / reset 形状。
 * 请求签名由真实 session-key manager（v3 / pk1 v3-pre）在组合根里完成。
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
