import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { MiniAppHttpError, unwrapEnvelope } from './http-client'

function errorOf(fn: () => unknown): MiniAppHttpError {
  try {
    fn()
  } catch (error) {
    return error as MiniAppHttpError
  }
  throw new Error('expected unwrapEnvelope to throw')
}

describe('unwrapEnvelope', () => {
  it('成功业务码返回信封里的 data', () => {
    expect(
      unwrapEnvelope(200, {
        code: WalnutAdminConstAppResponseCode.SUCCESS,
        msg: 'ok',
        data: { 'menu.title': '标题' },
      }),
    ).toEqual({ 'menu.title': '标题' })
  })

  it('非成功业务码抛 MiniAppHttpError 并带 code / msg', () => {
    const error = errorOf(() =>
      unwrapEnvelope(200, {
        code: WalnutAdminConstAppResponseCode.BAD_REQUEST,
        msg: 'bad',
        data: null,
      }),
    )

    expect(error).toBeInstanceOf(MiniAppHttpError)
    expect(error).toMatchObject({
      name: 'MiniAppHttpError',
      code: WalnutAdminConstAppResponseCode.BAD_REQUEST,
      message: 'bad',
    } satisfies Partial<MiniAppHttpError>)
  })

  it('非 2xx 且信封缺失时用状态码兜底', () => {
    expect(errorOf(() => unwrapEnvelope(502, '<html>oops</html>'))).toMatchObject({
      name: 'MiniAppHttpError',
      code: 502,
      message: 'HTTP 502',
    })
  })

  it('字符串响应体也会按统一信封解包（非 JSON content-type 的兜底）', () => {
    expect(
      unwrapEnvelope(
        200,
        JSON.stringify({ code: WalnutAdminConstAppResponseCode.SUCCESS, msg: 'ok', data: 42 }),
      ),
    ).toBe(42)
  })

  it('2xx 但信封缺失同样判错，不静默返回 undefined', () => {
    expect(errorOf(() => unwrapEnvelope(200, null))).toMatchObject({
      name: 'MiniAppHttpError',
      code: 200,
      message: 'HTTP 200',
    })
  })
})
