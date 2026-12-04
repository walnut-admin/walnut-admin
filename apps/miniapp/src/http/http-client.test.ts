import type { HttpRequestFn, TaroHttpError } from './http-client'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { createTaroHttpClient } from './http-client'

function okRequest(data: unknown, statusCode = 200): HttpRequestFn {
  return vi.fn(async () => ({ statusCode, data, header: {} }))
}

describe('createTaroHttpClient', () => {
  it('拼出 baseURL + path，并把请求交给注入的 request（GET 不传 data）', async () => {
    const request = okRequest({
      code: WalnutAdminConstAppResponseCode.SUCCESS,
      msg: 'ok',
      data: { 'menu.title': '标题' },
    })
    const client = createTaroHttpClient({
      baseURL: 'http://127.0.0.1:3300/w/v1',
      request,
    })

    await expect(client.get({ url: '/system/locale/message/zh_CN' })).resolves.toEqual({
      'menu.title': '标题',
    })
    expect(request).toHaveBeenCalledWith({
      url: 'http://127.0.0.1:3300/w/v1/system/locale/message/zh_CN',
      method: 'GET',
    })
  })

  it('带 data 的 POST 请求原样透传', async () => {
    const request = okRequest({
      code: WalnutAdminConstAppResponseCode.SUCCESS,
      msg: 'ok',
      data: null,
    })
    const client = createTaroHttpClient({ baseURL: '', request })

    await client.post({ url: '/x', data: { a: 1 } })

    expect(request).toHaveBeenCalledWith({ url: '/x', method: 'POST', data: { a: 1 } })
  })

  it('非成功业务码抛 TaroHttpError 并带 code / msg', async () => {
    const client = createTaroHttpClient({
      baseURL: '',
      request: okRequest({
        code: WalnutAdminConstAppResponseCode.BAD_REQUEST,
        msg: 'bad',
        data: null,
      }),
    })

    await expect(client.get({ url: '/x' })).rejects.toMatchObject({
      name: 'TaroHttpError',
      code: WalnutAdminConstAppResponseCode.BAD_REQUEST,
      message: 'bad',
    } satisfies Partial<TaroHttpError>)
  })

  it('非 2xx 且信封缺失时用状态码兜底', async () => {
    const client = createTaroHttpClient({
      baseURL: '',
      request: okRequest('<html>oops</html>', 502),
    })

    await expect(client.get({ url: '/x' })).rejects.toMatchObject({
      name: 'TaroHttpError',
      code: 502,
      message: 'HTTP 502',
    })
  })

  it('字符串响应体也会按统一信封解包（非 JSON content-type 的兜底）', async () => {
    const client = createTaroHttpClient({
      baseURL: '',
      request: okRequest(
        JSON.stringify({ code: WalnutAdminConstAppResponseCode.SUCCESS, msg: 'ok', data: 42 }),
      ),
    })

    await expect(client.get({ url: '/x' })).resolves.toBe(42)
  })
})
