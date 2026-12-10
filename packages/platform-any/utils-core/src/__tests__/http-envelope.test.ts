import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { describe, expect, it } from 'vitest'

import { parseResponseEnvelope } from '../http-envelope'

describe('parseResponseEnvelope', () => {
  it('成功业务码返回信封里的 data', () => {
    expect(
      parseResponseEnvelope(200, {
        code: WalnutAdminConstAppResponseCode.SUCCESS,
        msg: 'ok',
        data: { 'menu.title': '标题' },
      }),
    ).toEqual({ ok: true, data: { 'menu.title': '标题' } })
  })

  it('非成功业务码返回失败结果并带 code / message', () => {
    expect(
      parseResponseEnvelope(200, {
        code: WalnutAdminConstAppResponseCode.BAD_REQUEST,
        msg: 'bad',
        data: null,
      }),
    ).toEqual({ ok: false, code: WalnutAdminConstAppResponseCode.BAD_REQUEST, message: 'bad' })
  })

  it('非 2xx 且信封缺失时用状态码兜底', () => {
    expect(parseResponseEnvelope(502, '<html>oops</html>')).toEqual({
      ok: false,
      code: 502,
      message: 'HTTP 502',
    })
  })

  it('字符串响应体也会按统一信封解包（非 JSON content-type 的兜底）', () => {
    expect(
      parseResponseEnvelope(
        200,
        JSON.stringify({ code: WalnutAdminConstAppResponseCode.SUCCESS, msg: 'ok', data: 42 }),
      ),
    ).toEqual({ ok: true, data: 42 })
  })

  it('2xx 但信封缺失同样判失败，不静默返回 undefined', () => {
    expect(parseResponseEnvelope(200, null)).toEqual({
      ok: false,
      code: 200,
      message: 'HTTP 200',
    })
  })

  it('2xx 但业务码不是 SUCCESS 时优先用业务码', () => {
    expect(parseResponseEnvelope(200, JSON.stringify({ code: 40000, msg: 'bad' }))).toEqual({
      ok: false,
      code: 40000,
      message: 'bad',
    })
  })
})
