import type { BusinessRequestError } from '@walnut/request/errors'
import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios'
import { createBusinessAxiosClient } from '@walnut/request/axios'
import { isBusinessRequestError } from '@walnut/request/errors'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ADMIN_CODE_OVERRIDES, ADMIN_ENDPOINTS } from '../overrides'
import { createAdminTransforms } from '../request'

/**
 * admin 40011 / 40012 自愈回归（真实 `createAdminTransforms` + 新 axios 适配器 + mock 传输）。
 * 旧实现改 res.config 而重放用克隆 config → 下一轮不重新加密 → 重放旧密文 → 无限 40011。
 * 新层 recoverCrypto 在重放 state 恢复 plainBody + encrypted=false → prepare 用新公钥重新加密。
 * 依赖全部 mock（store / 加解密原语 / RSA 握手），只跑 admin 真实变换逻辑与新层。
 */
const mocks = vi.hoisted(() => {
  let keyVersion = 0
  const security = {
    clearRsaCalls: 0,
    getRsaCalls: 0,
    sendRsaCalls: 0,
    get getSignAesSecretKey() {
      return ''
    },
    get getSessionKey() {
      return ''
    },
    get getSignHKDFInfo() {
      return ''
    },
    get getClientRsaPubKey() {
      return 'client-pub-key'
    },
    clearServerRsaPubKey() {
      security.clearRsaCalls += 1
    },
    async getServerRsaPubKey() {
      security.getRsaCalls += 1
      keyVersion += 1 // 重新握手 = 新公钥：后续加密用 k1 / k2 ...
      return `server-pub-key-${keyVersion}`
    },
    async sendRsaPubKeyToServer() {
      security.sendRsaCalls += 1
    },
  }
  return {
    security,
    keyVersion: () => keyVersion,
    encrypt: vi.fn(async (value: string) => `enc:k${keyVersion}:${value}`),
    decrypt: vi.fn(async (value: string) => value),
    reset() {
      keyVersion = 0
      security.clearRsaCalls = 0
      security.getRsaCalls = 0
      security.sendRsaCalls = 0
      this.encrypt.mockClear()
      this.decrypt.mockClear()
    },
  }
})

vi.mock('@/store/modules/app/app-security', () => ({
  useAppStoreSecurity: () => mocks.security,
}))
vi.mock('@/store/modules/app/app-fingerprint', () => ({
  useAppStoreFingerprint: () => ({
    getFingerprint: 'fp',
    axiosReqInterceptorBuildFingerprint: () => 'fp',
  }),
}))
vi.mock('@/store/modules/app/app-locale', () => ({
  useAppStoreLocale: () => ({ getLocale: 'zh-CN' }),
}))
vi.mock('@/utils/http/interceptors/request/crypto', () => ({
  encryptRequestValue: mocks.encrypt,
}))
vi.mock('@/utils/http/interceptors/response/crypto', () => ({
  decryptResponseValue: mocks.decrypt,
}))

function createAdminClient(
  handler: (
    config: InternalAxiosRequestConfig,
    call: number,
  ) => { status: number; data: unknown } | Promise<{ status: number; data: unknown }>,
) {
  const calls: InternalAxiosRequestConfig[] = []
  const notify = vi.fn()
  const adapter: AxiosAdapter = async (config) => {
    calls.push(config)
    const result = await handler(config, calls.length)
    return {
      data: result.data,
      status: result.status,
      statusText: 'OK',
      headers: {},
      config,
    } as AxiosResponse
  }
  const client = createBusinessAxiosClient({
    profile: 'admin-web',
    originalConfig: { baseURL: '', adapter },
    transforms: createAdminTransforms(),
    codeOverrides: ADMIN_CODE_OVERRIDES,
    endpoints: ADMIN_ENDPOINTS,
    effects: { notify },
  })
  return { client, calls, notify }
}

function wireBody(config: InternalAxiosRequestConfig): Record<string, unknown> {
  return typeof config.data === 'string'
    ? (JSON.parse(config.data) as Record<string, unknown>)
    : (config.data as Record<string, unknown>)
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error('expected promise to reject')
}

beforeEach(() => {
  mocks.reset()
})

describe('admin 40011 自愈（先补失败用例：旧路径会无限重放旧密文）', () => {
  it('40011 → 重放请求是**新信封**（新公钥 k1、只包一层、不是旧密文/双层）；只重试一次；成功返回 data', async () => {
    const { client, calls, notify } = createAdminClient((_config, call) => {
      if (call === 1) return { status: 200, data: { code: 40011, msg: 'RSA decrypt failed' } }
      return { status: 200, data: { code: 20000, data: { saved: true } } }
    })

    const data = await client.post<{ saved: boolean }>({
      url: '/system/user/lock/preference',
      data: { password: 'p@ss' },
      _autoEncryptRequestData: ['password'],
    })

    expect(data).toEqual({ saved: true })
    expect(calls).toHaveLength(2)
    // 首次：用 k0 公钥信封；重放：RSA 旧公钥清掉并重新握手（k1），明文重新加密 → 新信封、只包一层。
    expect(wireBody(calls[0]!)).toEqual({ password: 'enc:k0:p@ss' })
    expect(wireBody(calls[1]!)).toEqual({ password: 'enc:k1:p@ss' })
    expect(JSON.stringify(wireBody(calls[1]!))).not.toContain('enc:k1:enc:')
    expect(JSON.stringify(wireBody(calls[1]!))).not.toContain('k0')
    // 自愈动作：清旧 RSA 公钥 → 重取（新公钥）；加密两次（首次 + 重放重新加密）
    expect(mocks.security.clearRsaCalls).toBe(1)
    expect(mocks.security.getRsaCalls).toBe(1)
    expect(mocks.encrypt).toHaveBeenCalledTimes(2)
    expect(mocks.encrypt).toHaveBeenNthCalledWith(1, 'p@ss')
    expect(mocks.encrypt).toHaveBeenNthCalledWith(2, 'p@ss')
    // 重放走 replayWithoutDedup
    expect(calls[1]!._cache_force_update).toBe(true)
    expect(calls[1]!._throttle).toBe(0)
    expect(notify).not.toHaveBeenCalled()
  })

  it('持久 40011：最多重放一次；二次仍 40011 → 抛错 + notify 一次；不再清公钥 / 不再加密（无死循环）', async () => {
    const { client, calls, notify } = createAdminClient(() => ({
      status: 200,
      data: { code: 40011, msg: 'RSA decrypt failed' },
    }))

    const error = await rejection(
      client.post({
        url: '/system/user/lock/preference',
        data: { password: 'p@ss' },
        _autoEncryptRequestData: ['password'],
      }),
    )

    expect(isBusinessRequestError(error)).toBe(true)
    expect((error as BusinessRequestError).code).toBe(40011)
    expect(calls).toHaveLength(2) // 首次 + 一次重放，仅此而已
    expect(wireBody(calls[0]!)).toEqual({ password: 'enc:k0:p@ss' })
    expect(wireBody(calls[1]!)).toEqual({ password: 'enc:k1:p@ss' })
    expect(mocks.security.clearRsaCalls).toBe(1) // 第二次 40011 不再尝试恢复
    expect(mocks.encrypt).toHaveBeenCalledTimes(2)
    expect(notify).toHaveBeenCalledTimes(1)
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ code: 40011, kind: 'crypto', message: 'RSA decrypt failed' }),
    )
  })

  it('空串 / null 字段不加密（保持旧条件：锁屏 default 模式可不带新密码，避免 40099）', async () => {
    const { client, calls } = createAdminClient(() => ({
      status: 200,
      data: { code: 20000, data: {} },
    }))
    await client.post({
      url: '/system/user/lock/preference',
      data: { password: '', oldPassword: null, mode: 'default' },
      _autoEncryptRequestData: ['password', 'oldPassword'],
    })
    expect(calls).toHaveLength(1)
    expect(wireBody(calls[0]!)).toEqual({ password: '', oldPassword: null, mode: 'default' })
    expect(mocks.encrypt).not.toHaveBeenCalled()
  })
})

describe('admin 40012 自愈（重发客户端公钥后重放；预算 1）', () => {
  it('40012 → 重发公钥（sendRsaPubKeyToServer(false)）→ 重放原密文 → 成功；只重发一次', async () => {
    const { client, calls, notify } = createAdminClient((_config, call) => {
      if (call === 1) return { status: 200, data: { code: 40012, msg: 'RSA pub key not found' } }
      return { status: 200, data: { code: 20000, data: { ok: true } } }
    })

    const data = await client.post({
      url: '/system/user/lock/preference',
      data: { password: 'p@ss' },
      _autoEncryptRequestData: ['password'],
    })

    expect(data).toEqual({ ok: true })
    expect(calls).toHaveLength(2)
    expect(mocks.security.sendRsaCalls).toBe(1)
    // 40012 只重发客户端公钥，不需要重新加密（与旧行为一致：重放同一密文）
    expect(wireBody(calls[0]!)).toEqual({ password: 'enc:k0:p@ss' })
    expect(wireBody(calls[1]!)).toEqual({ password: 'enc:k0:p@ss' })
    expect(mocks.encrypt).toHaveBeenCalledTimes(1)
    expect(calls[1]!._cache_force_update).toBe(true)
    expect(notify).not.toHaveBeenCalled()
  })

  it('持久 40012 → 只重发一次、只重放一次、最终抛错 + notify 一次', async () => {
    const { client, calls, notify } = createAdminClient(() => ({
      status: 200,
      data: { code: 40012, msg: 'RSA pub key not found' },
    }))

    const error = await rejection(
      client.post({
        url: '/system/user/lock/preference',
        data: { password: 'p@ss' },
        _autoEncryptRequestData: ['password'],
      }),
    )
    expect((error as BusinessRequestError).code).toBe(40012)
    expect(calls).toHaveLength(2)
    expect(mocks.security.sendRsaCalls).toBe(1)
    expect(notify).toHaveBeenCalledTimes(1)
  })
})
