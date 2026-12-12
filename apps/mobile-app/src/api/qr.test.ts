import type { MobileHttpClient } from '@/http/fetch-client'
import { AuthRoutes, WalnutAdminConstAppResponseCode as ResponseCode } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { FetchHttpError } from '@/http/fetch-client'
import { createQrApi, describeMobileQrError, MobileQrError, toMobileQrError } from './qr'

const TICKET = 't'.repeat(43)

function createPostMock(handler: (url: string, data?: unknown) => unknown) {
  const post = vi.fn(async (config: { url: string; data?: unknown }) =>
    handler(config.url, config.data),
  )
  const client = { post } as unknown as Pick<MobileHttpClient, 'post'>
  return { api: createQrApi({ client }), post }
}

describe('qr scan / confirm API', () => {
  it('scan 只发送 ticket，路径来自 contract', async () => {
    const { api, post } = createPostMock(() => ({ state: 'ATTACHED', version: 1 }))

    await api.scan(TICKET)

    expect(post).toHaveBeenCalledWith({
      url: AuthRoutes.QR_SCAN,
      data: { ticket: TICKET },
    })
    expect(AuthRoutes.QR_SCAN).toBe('/auth/qr/scan')
  })

  it('confirm 发送显式 decision（approve / deny）', async () => {
    const { api, post } = createPostMock(() => ({ state: 'APPROVED', version: 2 }))

    await api.confirm({ ticket: TICKET, decision: 'approve' })
    await api.confirm({ ticket: TICKET, decision: 'deny' })

    expect(post).toHaveBeenNthCalledWith(1, {
      url: AuthRoutes.QR_CONFIRM,
      data: { ticket: TICKET, decision: 'approve' },
    })
    expect(post).toHaveBeenNthCalledWith(2, {
      url: AuthRoutes.QR_CONFIRM,
      data: { ticket: TICKET, decision: 'deny' },
    })
  })

  it('服务端业务码包装成 MobileQrError 并保留 httpCode', async () => {
    const { api } = createPostMock(() => {
      throw new FetchHttpError(ResponseCode.QR_TICKET_EXPIRED, 'expired')
    })

    await expect(api.scan(TICKET)).rejects.toMatchObject({
      name: 'MobileQrError',
      code: 'EXPIRED',
      httpCode: ResponseCode.QR_TICKET_EXPIRED,
    })
  })
})

describe('qr 错误码映射（§3.1 / §3.8）', () => {
  const cases: Array<[number, string]> = [
    [ResponseCode.QR_TICKET_INVALID, 'INVALID'],
    [ResponseCode.QR_TICKET_EXPIRED, 'EXPIRED'],
    [ResponseCode.QR_TICKET_STATE_CONFLICT, 'STATE_CONFLICT'],
    [ResponseCode.QR_TICKET_ALREADY_SCANNED, 'ALREADY_SCANNED'],
    [ResponseCode.QR_TICKET_SCANNER_MISMATCH, 'SCANNER_MISMATCH'],
    [ResponseCode.QR_EXCHANGE_INVALID, 'EXCHANGE_INVALID'],
    [ResponseCode.QR_EXCHANGE_DEVICE_MISMATCH, 'EXCHANGE_DEVICE_MISMATCH'],
    [ResponseCode.QR_TICKET_LIMIT, 'RATE_LIMITED'],
    [ResponseCode.UNAUTHORIZED_DUPLICATE_AUTH, 'DUPLICATE_AUTH'],
    [ResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED, 'CLIENT_NOT_ALLOWED'],
    [ResponseCode.SERVICE_UNAVAILABLE_ENDPOINT_DOWN, 'UNAVAILABLE'],
  ]

  it('40050–40057 / 40109 / 40122 / 50301 全部有分类', () => {
    for (const [httpCode, expected] of cases) {
      expect(toMobileQrError(new FetchHttpError(httpCode, 'boom'))).toMatchObject({
        code: expected,
        httpCode,
      })
    }
  })

  it('每个分类都有面向用户的中文文案', () => {
    for (const [httpCode] of cases) {
      expect(describeMobileQrError(new FetchHttpError(httpCode, 'raw server message'))).not.toBe('')
    }
  })

  it('未知错误保留原始 message；已包装的错误不重复包裹', () => {
    expect(describeMobileQrError(new FetchHttpError(40000, 'weird'))).toBe('weird')

    const wrapped = new MobileQrError('INVALID', 'already wrapped', 40050)
    expect(toMobileQrError(wrapped)).toBe(wrapped)
  })
})
