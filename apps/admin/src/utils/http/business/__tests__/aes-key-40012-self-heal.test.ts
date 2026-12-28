import type { Axios } from '@walnut/http/instance'
import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios'
import { createBusinessAxiosClient } from '@walnut/request/axios'
import { isBusinessRequestError } from '@walnut/request/errors'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { signAesKeyAPI } from '@/api/security/sign'
import { bindAppAxios } from '@/utils/http/instance'
import { ADMIN_CODE_OVERRIDES, ADMIN_ENDPOINTS } from '../overrides'

/**
 * F6 根因回归（真实 `signAesKeyAPI` + 真实 request runtime / ADMIN_* 策略 + mock 传输）：
 *
 * `/aes-key` 是在 SDK `ensureSigningMaterial` 任务内发出的。若它返回 40012 仍走请求层
 * `recoverCrypto`，恢复动作会调 `sendRsaPubKeyToServer → registerKey`，排队到当前任务之后 →
 * 自等待到 bootstrap 20s 超时。因此 `signAesKeyAPI` 必须带 `heal.crypto:false`，让 40012 立即
 * 冒泡（由 `app-security.getSignAesKey` 在队列外做一次重登记）；**其它端点**的 40012 自愈不变。
 */

const mocks = vi.hoisted(() => ({
  recoverCrypto: vi.fn(async () => true),
  notify: vi.fn(),
}))

function createAdminClient(
  handler: (
    config: InternalAxiosRequestConfig,
    call: number,
  ) => { status: number; data: unknown } | Promise<{ status: number; data: unknown }>,
) {
  const calls: InternalAxiosRequestConfig[] = []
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
    transforms: { recoverCrypto: mocks.recoverCrypto },
    codeOverrides: ADMIN_CODE_OVERRIDES,
    endpoints: ADMIN_ENDPOINTS,
    effects: { notify: mocks.notify },
  })
  bindAppAxios(client as unknown as Axios)
  return { client, calls }
}

function rsaPubKeyNotFound() {
  return { status: 200, data: { code: 40012, msg: 'RSA Public Key Not Found' } }
}

beforeEach(() => {
  mocks.recoverCrypto.mockClear()
  mocks.notify.mockClear()
})

describe('/aes-key 的 40012 不再进入请求层 crypto 自愈（F6：避免 SDK 队列自等待）', () => {
  it('真实 signAesKeyAPI：40012 → 不调用 recoverCrypto、只发一次请求、立即抛 40012', async () => {
    const { calls } = createAdminClient(() => rsaPubKeyNotFound())

    const error = await signAesKeyAPI().then(
      () => null,
      (caught: unknown) => caught,
    )

    expect(isBusinessRequestError(error)).toBe(true)
    expect(error).toMatchObject({ code: 40012, kind: 'crypto' })
    // 没有进入 40012 自愈（否则真实环境会 sendRsaPubKeyToServer → registerKey 排队自等待）。
    expect(mocks.recoverCrypto).not.toHaveBeenCalled()
    expect(calls).toHaveLength(1)
    expect(String(calls[0]?.url)).toContain('/security/sign/aes-key')
    expect(calls[0]?._walnut?.policy?.heal?.crypto).toBe(false)
  })

  it('残余④：/aes-key 40012（自愈前的一次失败）不自动 toast；错误原样抛出由 getSignAesKey 自愈 / 上层承接', async () => {
    const { calls } = createAdminClient(() => rsaPubKeyNotFound())

    const error = await signAesKeyAPI().then(
      () => null,
      (caught: unknown) => caught,
    )

    expect(error).toMatchObject({ code: 40012 })
    expect(calls).toHaveLength(1)
    expect(calls[0]?._walnut?.policy?.notify).toBe('none')
    // 旧行为：crypto 动作 fallthrough 会 notify → 自愈成功后仍残留一次 toast（挂载后）。
    expect(mocks.notify).not.toHaveBeenCalled()
  })

  it('对照：普通端点业务错误仍会 notify（静默只在 /aes-key 请求级收窄，未动全局 notify）', async () => {
    const { client } = createAdminClient(() => ({
      status: 200,
      data: { code: 40000, msg: 'Bad Request' },
    }))

    const error = await client.get({ url: '/system/user/me/profile' }).then(
      () => null,
      (caught: unknown) => caught,
    )

    expect(error).toMatchObject({ code: 40000, kind: 'request-invalid' })
    expect(mocks.notify).toHaveBeenCalledTimes(1)
  })

  it('对照组：普通端点 40012 仍走 recoverCrypto → 只重放一次（自愈预算未被收窄）', async () => {
    const { client, calls } = createAdminClient(() => rsaPubKeyNotFound())

    const error = await client
      .post({
        url: '/system/user/lock/preference',
        data: { password: 'p@ss' },
        _autoEncryptRequestData: ['password'],
      })
      .then(
        () => null,
        (caught: unknown) => caught,
      )

    expect(error).toMatchObject({ code: 40012 })
    expect(mocks.recoverCrypto).toHaveBeenCalledTimes(1)
    expect(calls.length).toBeGreaterThanOrEqual(2)
  })
})
