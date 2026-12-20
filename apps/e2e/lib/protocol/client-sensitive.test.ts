/**
 * `WalnutProtocolClient.rootWithStepUp`（Round7 一次性 X-Sign-Ticket 迁移）：
 * 40119 → 真实 `POST /security/sensitive/verify` → 同一方法/路径/body 带票重放一次。
 *
 * mock `freshTotpCode` / `root`（不碰真服务 / 不写 `.e2e` 账本）；只钉客户端协议编排。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { freshTotpCode } from '../totp-step.ts'
import { WalnutProtocolClient, WalnutProtocolRequestError } from './client.ts'
import { RequestHeaders, SecurityRoutes, SystemEndpointRoutes } from './contract.ts'

vi.mock('../totp-step.ts', () => ({
  freshTotpCode: vi.fn(async () => '246810'),
}))

const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP'
const TARGET = '/system/device/d1_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/ban'

function challengeMeta(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    needsVerification: true,
    level: 'account_critical',
    operationType: 'user_admin_manage',
    availableMethods: ['mfa'],
    preferredMethod: 'mfa',
    challengeId: 'ch_abc123',
    challengeExpiresAt: Date.now() + 120_000,
    ...overrides,
  }
}

function sensitiveRequired(meta?: Record<string, unknown>): WalnutProtocolRequestError {
  return new WalnutProtocolRequestError(
    'PATCH',
    TARGET,
    200,
    40119,
    'Sensitive Operation Required',
    meta,
  )
}

interface RecordedCall {
  method: string
  path: string
  body?: unknown
  headers?: Record<string, string>
}

beforeEach(() => {
  vi.mocked(freshTotpCode).mockClear()
  vi.mocked(freshTotpCode).mockResolvedValue('246810')
})

describe('rootWithStepUp（40119 → verify → X-Sign-Ticket 重放）', () => {
  it('真实流程：TOTP 新时间步码换票，然后带票重放同一 body 一次', async () => {
    const client = new WalnutProtocolClient({ realIp: '127.0.0.1' })
    client.setTotpSecret(SECRET)

    const calls: RecordedCall[] = []
    const root = vi.spyOn(client, 'root').mockImplementation((async (
      method: string,
      path: string,
      body?: unknown,
      headers?: Record<string, string>,
    ) => {
      calls.push({ method, path, body, headers })
      if (calls.length === 1) throw sensitiveRequired(challengeMeta())
      if (calls.length === 2) return { ticket: 'st_one_time', expiresAt: 123 }
      return true
    }) as never)

    const result = await client.rootWithStepUp('PATCH', TARGET, { locked: true })

    expect(result).toBe(true)
    expect(root).toHaveBeenCalledTimes(3)
    expect(calls).toEqual([
      { method: 'PATCH', path: TARGET, body: { locked: true }, headers: {} },
      {
        method: 'POST',
        path: SecurityRoutes.SENSITIVE_VERIFY,
        body: {
          level: 'account_critical',
          operationType: 'user_admin_manage',
          method: 'mfa',
          credential: '246810',
          challengeId: 'ch_abc123',
        },
        headers: undefined,
      },
      {
        method: 'PATCH',
        path: TARGET,
        body: { locked: true },
        headers: { [RequestHeaders.SIGN_TICKET]: 'st_one_time' },
      },
    ])
    expect(freshTotpCode).toHaveBeenCalledOnce()
    expect(freshTotpCode).toHaveBeenCalledWith(SECRET)
  })

  it('默认要求首腿 40119：首次即 20000 会失败（敏感守卫回归保护）', async () => {
    const client = new WalnutProtocolClient({ realIp: '127.0.0.1' })
    const root = vi.spyOn(client, 'root').mockResolvedValue(true as never)

    await expect(client.rootWithStepUp('PATCH', TARGET, { locked: true })).rejects.toThrow(
      /首次即成功、没有 40119/,
    )
    expect(root).toHaveBeenCalledOnce()
    expect(freshTotpCode).not.toHaveBeenCalled()
  })

  it('显式 allowDirect:true 才接受首次 20000，不发 verify、不取 TOTP', async () => {
    const client = new WalnutProtocolClient({ realIp: '127.0.0.1' })
    const root = vi.spyOn(client, 'root').mockResolvedValue(true as never)

    await expect(
      client.rootWithStepUp('PATCH', TARGET, { locked: true }, { allowDirect: true }),
    ).resolves.toBe(true)

    expect(root).toHaveBeenCalledOnce()
    expect(freshTotpCode).not.toHaveBeenCalled()
  })

  it('显式 stepUp.method + credential：不取 fresh TOTP 码（email / 备用码等由调用方给）', async () => {
    const client = new WalnutProtocolClient({ realIp: '127.0.0.1' })
    const calls: RecordedCall[] = []
    vi.spyOn(client, 'root').mockImplementation((async (
      method: string,
      path: string,
      body?: unknown,
      headers?: Record<string, string>,
    ) => {
      calls.push({ method, path, body, headers })
      if (calls.length === 1) {
        throw sensitiveRequired(challengeMeta({ availableMethods: ['email'] }))
      }
      if (calls.length === 2) return { ticket: 'st_email', expiresAt: 1 }
      return true
    }) as never)

    await client.rootWithStepUp('DELETE', TARGET, undefined, {
      stepUp: { method: 'email', credential: '654321' },
    })

    expect(calls[1]?.body).toMatchObject({
      method: 'email',
      credential: '654321',
      level: 'account_critical',
      operationType: 'user_admin_manage',
      challengeId: 'ch_abc123',
    })
    expect(freshTotpCode).not.toHaveBeenCalled()
  })

  it('verifyTotpForDevice 成功登记 secret：后续 step-up 复用它出码', async () => {
    const client = new WalnutProtocolClient({ realIp: '127.0.0.1' })
    let targetCalls = 0
    vi.spyOn(client, 'root').mockImplementation((async (
      _method: string,
      path: string,
      _body?: unknown,
      _headers?: Record<string, string>,
    ) => {
      if (path === SystemEndpointRoutes.USER_MFA_TOTP_VERIFY) return { accessToken: 'rotated' }
      if (path === SecurityRoutes.SENSITIVE_VERIFY) return { ticket: 'st_2', expiresAt: 1 }
      targetCalls += 1
      if (targetCalls === 1) throw sensitiveRequired(challengeMeta())
      return true
    }) as never)

    await client.verifyTotpForDevice(SECRET)
    await client.rootWithStepUp('PATCH', TARGET)

    expect(freshTotpCode).toHaveBeenCalledTimes(2)
    expect(vi.mocked(freshTotpCode).mock.calls.map((call) => call[0])).toEqual([SECRET, SECRET])
  })
})

describe('rootWithStepUp 负向：不绕过、不猜挑战', () => {
  it('非 40119 错误原样抛出，不尝试 step-up', async () => {
    const client = new WalnutProtocolClient({ realIp: '127.0.0.1' })
    const root = vi
      .spyOn(client, 'root')
      .mockRejectedValue(new WalnutProtocolRequestError('PATCH', TARGET, 200, 40000, 'Bad Request'))

    await expect(client.rootWithStepUp('PATCH', TARGET)).rejects.toMatchObject({ code: 40000 })
    expect(root).toHaveBeenCalledOnce()
    expect(freshTotpCode).not.toHaveBeenCalled()
  })

  it('40119 缺 challengeId 等 meta 字段：报错且不发 verify', async () => {
    const client = new WalnutProtocolClient({ realIp: '127.0.0.1' })
    client.setTotpSecret(SECRET)
    const root = vi.spyOn(client, 'root').mockRejectedValue(sensitiveRequired(undefined))

    await expect(client.rootWithStepUp('PATCH', TARGET)).rejects.toThrow(/meta 缺/)
    expect(root).toHaveBeenCalledOnce()
    expect(freshTotpCode).not.toHaveBeenCalled()
  })

  it('没有 TOTP secret 且没显式 credential：拒绝发起 verify', async () => {
    const client = new WalnutProtocolClient({ realIp: '127.0.0.1' })
    const root = vi.spyOn(client, 'root').mockRejectedValue(sensitiveRequired(challengeMeta()))

    await expect(client.rootWithStepUp('PATCH', TARGET)).rejects.toThrow(/无法为 40119 提供凭据/)
    expect(root).toHaveBeenCalledOnce()
    expect(freshTotpCode).not.toHaveBeenCalled()
  })

  it('显式 method 不在 availableMethods：拒绝（不降级成别的验证方式）', async () => {
    const client = new WalnutProtocolClient({ realIp: '127.0.0.1' })
    const root = vi.spyOn(client, 'root').mockRejectedValue(sensitiveRequired(challengeMeta()))

    await expect(
      client.rootWithStepUp('PATCH', TARGET, undefined, {
        stepUp: { method: 'email', credential: '654321' },
      }),
    ).rejects.toThrow(/不在该 40119 的 availableMethods/)
    expect(root).toHaveBeenCalledOnce()
  })
})
