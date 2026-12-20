/**
 * `WalnutProtocolClient` 的 TOTP 调用点（Round8）：
 *
 * - `verifyTotpForDevice(secret)` 必须经共享账本 `freshTotpCode(secret)` 拿新时间步的码；
 * - `bindTotp()` 用新 secret 现算的码也要记进账本（bind 认领的当前步，紧接着的 verify 不能再碰）；
 * - **显式码路径 `verifyMfaCode(code)` 原样透传**（不经过 fresh helper）—— 备用码 / 同码重放
 *   这类测试仍能直接复现服务端的 40000，harness 没有把防重放「兜掉」。
 *
 * 这里 mock 掉 `freshTotpCode` 与 `root`（不碰真服务 / 不写 `.e2e` 账本）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { freshTotpCode } from '../totp-step.ts'
import { WalnutProtocolClient } from './client.ts'
import { AuthRoutes, SystemEndpointRoutes } from './contract.ts'

vi.mock('../totp-step.ts', () => ({
  freshTotpCode: vi.fn(async () => '000000'),
}))

beforeEach(() => {
  vi.mocked(freshTotpCode).mockClear()
  vi.mocked(freshTotpCode).mockResolvedValue('000000')
})

describe('walnutProtocolClient 显式 MFA 码路径（verifyMfaCode）', () => {
  it('原样发送调用方给的 code（同码重放测试不经过 fresh helper）', async () => {
    const client = new WalnutProtocolClient({ realIp: '127.0.0.1' })
    const root = vi.spyOn(client, 'root').mockResolvedValue({ accessToken: 'rotated' } as never)

    await client.verifyMfaCode('123456', { trusted: false })
    await client.verifyMfaCode('123456', { trusted: false })

    expect(root).toHaveBeenCalledTimes(2)
    expect(root.mock.calls.map((call) => [call[0], call[1], call[2]])).toEqual([
      ['POST', SystemEndpointRoutes.USER_MFA_TOTP_VERIFY, { code: '123456', trusted: false }],
      ['POST', SystemEndpointRoutes.USER_MFA_TOTP_VERIFY, { code: '123456', trusted: false }],
    ])
    expect(freshTotpCode, '显式码路径不应经过 freshTotpCode').not.toHaveBeenCalled()
  })
})

describe('walnutProtocolClient TOTP 调用点（freshTotpCode）', () => {
  it('verifyTotpForDevice 用 freshTotpCode(secret) 的新码走同一 verify 端点并透传 trusted', async () => {
    vi.mocked(freshTotpCode).mockResolvedValueOnce('654321')
    const client = new WalnutProtocolClient({ realIp: '127.0.0.1' })
    const root = vi.spyOn(client, 'root').mockResolvedValue({ accessToken: 'rotated' } as never)

    await client.verifyTotpForDevice('JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP', { trusted: false })

    expect(freshTotpCode).toHaveBeenCalledOnce()
    expect(freshTotpCode).toHaveBeenCalledWith('JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP')
    expect(root.mock.calls.map((call) => [call[0], call[1], call[2]])).toEqual([
      ['POST', SystemEndpointRoutes.USER_MFA_TOTP_VERIFY, { code: '654321', trusted: false }],
    ])
  })

  it('bindTotp 用 freshTotpCode 为刚生成的 secret 出码（把 bind 认领的步记进账本）', async () => {
    vi.mocked(freshTotpCode).mockResolvedValueOnce('111222')
    const client = new WalnutProtocolClient({ realIp: '127.0.0.1' })
    // 跳过真实 OPAQUE 再认证换票：本用例只验证 bind 的取码调用点
    vi.spyOn(
      client as unknown as { obtainReauthTicket: () => Promise<string> },
      'obtainReauthTicket',
    ).mockResolvedValue('reauth-ticket')

    const bindBody: unknown[] = []
    const root = vi.spyOn(client, 'root').mockImplementation((async (
      _method: string,
      path: string,
      body?: unknown,
    ) => {
      if (path === SystemEndpointRoutes.USER_MFA_TOTP_GENERATE) {
        return { totpId: 'user-1,device-1', secret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP' }
      }
      if (path === SystemEndpointRoutes.USER_MFA_TOTP_BIND) {
        bindBody.push(body)
        return { backupCodes: Array.from({ length: 10 }, (_, index) => `backup-${index}`) }
      }
      if (path === AuthRoutes.MFA_VERIFY) {
        return { accessToken: 'rotated' }
      }
      throw new Error(`[test] 意外的 root 调用：${_method} ${path}`)
    }) as never)

    const bound = await client.bindTotpWithBackupCodes()

    expect(bound.secret).toBe('JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP')
    expect(bound.backupCodes).toHaveLength(10)
    expect(freshTotpCode).toHaveBeenCalledOnce()
    expect(freshTotpCode).toHaveBeenCalledWith('JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP')
    expect(bindBody).toEqual([
      {
        name: 'e2e-totp',
        code: '111222',
        tempTotpId: 'user-1,device-1',
        reauthToken: 'reauth-ticket',
      },
    ])
    expect(root.mock.calls.map((call) => call[1])).toEqual([
      SystemEndpointRoutes.USER_MFA_TOTP_GENERATE,
      SystemEndpointRoutes.USER_MFA_TOTP_BIND,
      AuthRoutes.MFA_VERIFY,
    ])
  })
})
