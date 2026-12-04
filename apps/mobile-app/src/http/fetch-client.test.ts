import type { FetchHttpError } from './fetch-client'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { createFetchHttpClient } from './fetch-client'

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('createFetchHttpClient', () => {
  it('拼出 baseURL + path，并解包成功信封的 data', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        code: WalnutAdminConstAppResponseCode.SUCCESS,
        msg: 'ok',
        data: { 'menu.title': '标题' },
      }),
    )

    const client = createFetchHttpClient({
      baseURL: 'http://10.0.2.2:3000/w/v1',
      fetch: fetchMock,
    })

    await expect(client.get({ url: '/system/locale/message/zh_CN' })).resolves.toEqual({
      'menu.title': '标题',
    })
    expect(fetchMock).toHaveBeenCalledWith(
      'http://10.0.2.2:3000/w/v1/system/locale/message/zh_CN',
      expect.objectContaining({ method: 'GET', credentials: 'include' }),
    )
  })

  it('非成功业务码抛 FetchHttpError 并带 code', async () => {
    const client = createFetchHttpClient({
      baseURL: '/api',
      fetch: async () =>
        jsonResponse({
          code: WalnutAdminConstAppResponseCode.BAD_REQUEST,
          msg: 'bad',
          data: null,
        }),
    })

    await expect(client.get({ url: '/x' })).rejects.toMatchObject({
      name: 'FetchHttpError',
      code: WalnutAdminConstAppResponseCode.BAD_REQUEST,
      message: 'bad',
    } satisfies Partial<FetchHttpError>)
  })
})
