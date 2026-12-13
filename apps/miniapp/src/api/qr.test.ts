import type { HttpClient } from '@/http/http-client'
import { AuthRoutes, WalnutAdminConstAppResponseCode as ResponseCode } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { MiniAppHttpError } from '@/http/http-client'
import { createQrApi, describeMiniAppQrError, MiniAppQrError, toMiniAppQrError } from './qr'

const TICKET = 't'.repeat(43)
const SCAN_RESPONSE = {
  state: 'ATTACHED' as const,
  version: 3,
  matchCode: '123456',
  origin: 'https://admin.example.com',
  uaLabel: 'Chrome 142 / Windows',
  region: '上海',
  createdAt: 1_760_000_000_000,
  expiresAt: 1_760_000_120_000,
  account: { userNameMasked: 'a***n' },
}

function clientWith(
  options: {
    post?: (config: { url: string; data?: unknown }) => Promise<unknown>
  } = {},
) {
  const post = vi.fn(options.post ?? (async () => SCAN_RESPONSE))
  return { client: { post } as unknown as Pick<HttpClient, 'post'>, post }
}

describe('createQrApi', () => {
  it('scan 走 /auth/qr/scan，body 只带 ticket', async () => {
    const { client, post } = clientWith()
    const api = createQrApi(client)

    await expect(api.scan(TICKET)).resolves.toEqual(SCAN_RESPONSE)
    expect(post).toHaveBeenCalledExactlyOnceWith({
      url: AuthRoutes.QR_SCAN,
      data: { ticket: TICKET },
    })
  })

  it('confirm 显式发送 approve / deny', async () => {
    const { client, post } = clientWith({
      post: async () => ({ state: 'APPROVED', version: 4 }),
    })
    const api = createQrApi(client)

    await expect(api.confirm({ ticket: TICKET, decision: 'approve' })).resolves.toEqual({
      state: 'APPROVED',
      version: 4,
    })
    expect(post).toHaveBeenCalledExactlyOnceWith({
      url: AuthRoutes.QR_CONFIRM,
      data: { ticket: TICKET, decision: 'approve' },
    })
  })

  it('业务码由 API 层收敛成可分支的 QrError', async () => {
    const { client } = clientWith({
      post: async () => {
        throw new MiniAppHttpError(ResponseCode.QR_TICKET_SCANNER_MISMATCH, 'mismatch')
      },
    })

    await expect(createQrApi(client).scan(TICKET)).rejects.toMatchObject({
      name: 'MiniAppQrError',
      code: 'SCANNER_MISMATCH',
      httpCode: ResponseCode.QR_TICKET_SCANNER_MISMATCH,
    })
  })
})

describe('toMiniAppQrError / 文案', () => {
  it('40054 → SCANNER_MISMATCH，文案明确「暂不能确认」而不是成功', () => {
    const error = toMiniAppQrError(
      new MiniAppHttpError(ResponseCode.QR_TICKET_SCANNER_MISMATCH, 'mismatch'),
    )

    expect(error.code).toBe('SCANNER_MISMATCH')
    expect(describeMiniAppQrError(error)).toContain('暂不能确认')
  })

  it('40122 → CLIENT_NOT_ALLOWED，文案说明当前端尚未开放', () => {
    const error = toMiniAppQrError(
      new MiniAppHttpError(ResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED, 'not allowed'),
    )

    expect(error.code).toBe('CLIENT_NOT_ALLOWED')
    const message = describeMiniAppQrError(error)
    expect(message).toContain('当前端')
    expect(message).toContain('暂不能确认')
  })

  it('40114 → MFA_REQUIRED；40121/40123/40124 → SESSION_ENDED', () => {
    expect(
      toMiniAppQrError(new MiniAppHttpError(ResponseCode.UNAUTHORIZED_MFA_REQUIRED, 'mfa')).code,
    ).toBe('MFA_REQUIRED')
    for (const code of [
      ResponseCode.UNAUTHORIZED_CLIENT_MISMATCH,
      ResponseCode.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED,
      ResponseCode.UNAUTHORIZED_RT_REUSE_DETECTED,
    ]) {
      expect(toMiniAppQrError(new MiniAppHttpError(code, 'session')).code).toBe('SESSION_ENDED')
    }
  })

  it('40050/40051/40053/40057/50301 都有独立分类', () => {
    const cases: Array<[number, string]> = [
      [ResponseCode.QR_TICKET_INVALID, 'INVALID'],
      [ResponseCode.QR_TICKET_EXPIRED, 'EXPIRED'],
      [ResponseCode.QR_TICKET_ALREADY_SCANNED, 'ALREADY_SCANNED'],
      [ResponseCode.QR_TICKET_LIMIT, 'RATE_LIMITED'],
      [ResponseCode.SERVICE_UNAVAILABLE_ENDPOINT_DOWN, 'UNAVAILABLE'],
    ]

    for (const [httpCode, expected] of cases) {
      expect(toMiniAppQrError(new MiniAppHttpError(httpCode, 'x')).code).toBe(expected)
    }
  })

  it('已分类错误原样返回；未知错误透出原始 message', () => {
    const known = new MiniAppQrError('INVALID', 'known', 40050)
    expect(toMiniAppQrError(known)).toBe(known)
    expect(describeMiniAppQrError(new Error('decode failed'))).toBe('decode failed')
  })
})
