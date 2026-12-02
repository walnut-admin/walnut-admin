import type { BaseAPIHttpClient } from './base'
import { describe, expect, it } from 'vitest'
import { BaseAPI } from './base'

interface Row {
  id: string
  name: string
  createdAt?: string
  updatedAt?: string
}

describe('base API', () => {
  it('url 由 appendRoute 拼出，写请求剔除 id 与时间戳', async () => {
    const calls: Array<[string, { url: string; data?: unknown }]> = []
    const record = (method: string, config: { url: string; data?: unknown }) => {
      calls.push([method, config])
      return Promise.resolve({} as never)
    }
    const client: BaseAPIHttpClient = {
      get: (config) => record('get', config),
      post: (config) => record('post', config),
      put: (config) => record('put', config),
      delete: (config) => record('delete', config),
    }
    const api = new BaseAPI<Row>({ client: () => client, baseAPI: '/system/user' })

    await api.list()
    await api.read('u-1')
    await api.create({ id: 'u-1', name: 'n', createdAt: 'c', updatedAt: 'u' })
    await api.update({ id: 'u-1', name: 'n2', createdAt: 'c', updatedAt: 'u' })

    expect(calls).toEqual([
      ['post', { url: '/system/user/list', data: undefined }],
      ['get', { url: '/system/user/u-1' }],
      ['post', { url: '/system/user', data: { name: 'n' } }],
      ['put', { url: '/system/user/u-1', data: { name: 'n2' } }],
    ])
  })
})
