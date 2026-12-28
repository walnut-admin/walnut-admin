import type { MobileHttpClient } from '@/http/fetch-client'
import { describe, expect, it, vi } from 'vitest'
import { createSharedApi } from './shared'

type SharedClient = Pick<MobileHttpClient, 'get' | 'decryptResponseField'>

function setup() {
  const get = vi.fn()
  const decryptResponseField = vi.fn()
  const client = { get, decryptResponseField } as unknown as SharedClient
  return { get, decryptResponseField, api: createSharedApi({ client }) }
}

const provinces = [
  {
    code: '110000',
    name: '北京市',
    pcode: '0',
    depth: 0,
    isLeaf: false,
    children: [
      {
        code: '110100',
        name: '市辖区',
        pcode: '110000',
        children: [
          { code: '110101', name: '东城区', pcode: '110100' },
          { code: '110102', name: '西城区', pcode: '110100' },
        ],
      },
    ],
  },
  { code: '310000', name: '上海市', pcode: '0', depth: 0, isLeaf: false },
]

const feedbackTree = [
  {
    code: '110000',
    name: '北京市',
    pcode: '0',
    children: [
      {
        code: '110100',
        name: '市辖区',
        pcode: '110000',
        children: [
          { code: '110101', name: '东城区', pcode: '110100' },
          { code: '110102', name: '西城区', pcode: '110100' },
        ],
      },
    ],
  },
]

describe('createSharedApi', () => {
  it('区划 children 传 pcode=0；feedback 传逗号 codes 并汇总节点数 / 根节点', async () => {
    const { get, api } = setup()
    get.mockResolvedValueOnce(provinces).mockResolvedValueOnce(feedbackTree)

    await expect(api.listProvinces()).resolves.toEqual(provinces)
    await expect(api.getAreaFeedback(['110000'])).resolves.toEqual({
      count: 4,
      rootNames: ['北京市'],
    })
    expect(get).toHaveBeenNthCalledWith(1, {
      url: '/shared/area/children',
      params: { pcode: '0' },
    })
    expect(get).toHaveBeenNthCalledWith(2, {
      url: '/shared/area/feedback',
      params: { codes: '110000' },
    })
  })

  it('vendor keys：GET /auth/keys 的 B 用设备私钥解包，仅返回掩码 / 长度', async () => {
    const { get, decryptResponseField, api } = setup()
    get.mockResolvedValueOnce({ B: 'envelope-B' })
    decryptResponseField.mockResolvedValueOnce('baidu-ak-123456')

    const result = await api.getVendorKeys()
    expect(result).toEqual({
      baiduKeyMasked: 'bai…56',
      baiduKeyLength: 15,
    })
    expect(get).toHaveBeenCalledWith({ url: '/auth/keys' })
    expect(decryptResponseField).toHaveBeenCalledWith('envelope-B')
    expect(JSON.stringify(result)).not.toContain('baidu-ak-123456')
  })

  it('sts 临时凭证：三个 RSA 信封字段逐字段解密，返回 region/bucket 与掩码长度', async () => {
    const { get, decryptResponseField, api } = setup()
    const id = 'STS.mock-access-key-id'
    const secret = 'mock-access-key-secret'
    const token = 'mock-security-token'
    get.mockResolvedValueOnce({
      region: 'cn-hangzhou',
      bucket: 'walnut-s14-bucket',
      accessKeyId: 'env-id',
      accessKeySecret: 'env-secret',
      stsToken: 'env-token',
    })
    decryptResponseField.mockImplementation(async (encoded: string) => {
      if (encoded === 'env-id') return id
      if (encoded === 'env-secret') return secret
      if (encoded === 'env-token') return token
      throw new Error('unexpected envelope')
    })

    const result = await api.getStsToken()
    expect(result).toEqual({
      region: 'cn-hangzhou',
      bucket: 'walnut-s14-bucket',
      accessKeyIdMasked: `${id.slice(0, 3)}…${id.slice(-2)}`,
      accessKeyIdLength: id.length,
      accessKeySecretLength: secret.length,
      stsTokenMasked: `${token.slice(0, 3)}…${token.slice(-2)}`,
      stsTokenLength: token.length,
    })
    expect(decryptResponseField).toHaveBeenCalledTimes(3)
    expect(decryptResponseField).toHaveBeenNthCalledWith(1, 'env-id')
    expect(decryptResponseField).toHaveBeenNthCalledWith(2, 'env-secret')
    expect(decryptResponseField).toHaveBeenNthCalledWith(3, 'env-token')
    expect(JSON.stringify(result)).not.toContain(secret)
    expect(JSON.stringify(result)).not.toContain(token)
  })

  it('无权限 40105 原样抛出且不进入解密；缺字段 fail-closed', async () => {
    const { get, decryptResponseField, api } = setup()
    get.mockRejectedValueOnce(Object.assign(new Error('No Access Permission'), { code: 40105 }))
    await expect(api.getVendorKeys()).rejects.toMatchObject({ code: 40105 })
    expect(decryptResponseField).not.toHaveBeenCalled()

    get.mockResolvedValueOnce({})
    await expect(api.getStsToken()).rejects.toThrow(/accessKeyId/)
  })
})
