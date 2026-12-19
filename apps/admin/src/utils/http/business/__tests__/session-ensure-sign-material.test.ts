import type { SignerPort } from '@walnut/request/types'
import type { AxiosAdapter, AxiosResponse } from 'axios'
import { createBusinessAxiosClient } from '@walnut/request/axios'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ADMIN_CODE_OVERRIDES, ADMIN_ENDPOINTS } from '../overrides'
import { createAdminSessionPort } from '../session'

/**
 * 回归：`ensureSignMaterial(false)` 只读 store 当前 AES key，不得重取 `/security/sign/aes-key`。
 * 若 false 分支调 `SingletonPromiseSign()`，aes-key 请求的 prepare 会再次进这里并命中同一个
 * in-flight `SingletonPromise` → 自等待死锁（应用卡 splash）；force 分支仍须走 SingletonPromiseSign。
 */
const mocks = vi.hoisted(() => {
  const security = {
    getSignAesSecretKey: 'aes-key-1',
    clearSignAesKeyCalls: 0,
    clearSignAesKey() {
      security.getSignAesSecretKey = ''
      security.clearSignAesKeyCalls += 1
    },
  }
  return {
    security,
    singletonSign: vi.fn(async () => 'aes-key-reissued'),
  }
})

vi.mock('@/store/modules/app/app-security', () => ({
  useAppStoreSecurity: () => mocks.security,
}))
vi.mock('@/utils/http/interceptors/response/sign', () => ({
  SingletonPromiseSign: mocks.singletonSign,
}))
vi.mock('@/core', () => ({ AppCoreFn1: vi.fn(async () => true) }))
vi.mock('@/store/modules/app/app-geo-ip', () => ({
  useAppStoreGeoIP: () => ({ getDeviceId: 'd1_test' }),
}))
vi.mock('@/store/modules/user/user-auth', () => ({
  useAppStoreUserAuth: () => ({
    getAccessToken: 'AT',
    GetNewATWithRT: vi.fn(async () => 'AT_NEW'),
    Signout: vi.fn(async () => undefined),
  }),
}))
vi.mock('@/store/modules/user/user-profile', () => ({
  useAppStoreUserProfile: () => ({ getUserName: 'admin', getUserId: 'u1' }),
}))

describe('ensureSignMaterial（新 request 管线）', () => {
  beforeEach(() => {
    mocks.security.getSignAesSecretKey = 'aes-key-1'
    mocks.security.clearSignAesKeyCalls = 0
    mocks.singletonSign.mockClear()
  })

  it('已有 AES key 时 ensureSignMaterial(false) 只读当前 key，不触发 SingletonPromiseSign', async () => {
    const port = createAdminSessionPort()
    await expect(port.ensureSignMaterial()).resolves.toBe('aes-key-1')
    await expect(port.ensureSignMaterial(false)).resolves.toBe('aes-key-1')
    expect(mocks.singletonSign).not.toHaveBeenCalled()
  })

  it('无 AES key 时 ensureSignMaterial(false) 返回 null，不在请求准备阶段隐式取 key', async () => {
    mocks.security.getSignAesSecretKey = ''
    const port = createAdminSessionPort()
    await expect(port.ensureSignMaterial(false)).resolves.toBeNull()
    expect(mocks.singletonSign).not.toHaveBeenCalled()
  })

  it('force=true 时仍走 SingletonPromiseSign 重新签发（40112/40113 自愈路径）', async () => {
    mocks.singletonSign.mockResolvedValueOnce('aes-key-reissued')
    const port = createAdminSessionPort()
    await expect(port.ensureSignMaterial(true)).resolves.toBe('aes-key-reissued')
    expect(mocks.singletonSign).toHaveBeenCalledTimes(1)
  })

  it('signed 请求的 prepare 调 ensureSignMaterial(false) 时不重取 key（完整 runtime，不递归/不挂起）', async () => {
    const adapter: AxiosAdapter = async (config) =>
      ({
        data: { code: 20000, msg: 'ok', data: { ok: true } },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      }) as AxiosResponse
    let signInputHeaders: Record<string, string> | undefined
    const signer: SignerPort = {
      sign: vi.fn((input) => {
        signInputHeaders = input.headers
        return { 'X-Sign': 'browser-64hex', 'X-Nonce': 'n', 'X-Timestamp': '1' }
      }),
    }
    const client = createBusinessAxiosClient({
      profile: 'admin-web',
      originalConfig: { adapter },
      session: createAdminSessionPort(),
      signer,
      codeOverrides: ADMIN_CODE_OVERRIDES,
      endpoints: ADMIN_ENDPOINTS,
      effects: {},
    })
    await expect(client.get({ url: '/system/locale/message/zh_CN' })).resolves.toEqual({ ok: true })
    expect(signer.sign).toHaveBeenCalledTimes(1)
    expect(signInputHeaders?.Authorization).toBe('Bearer AT')
    expect(mocks.singletonSign).not.toHaveBeenCalled()
  })
})
