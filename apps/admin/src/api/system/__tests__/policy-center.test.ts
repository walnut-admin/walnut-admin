import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
}))

vi.mock('@/utils/http/instance', () => ({
  getAppAxios: () => ({
    get: mocks.get,
    post: mocks.post,
    patch: mocks.patch,
  }),
}))

const {
  getPolicyCenterCatalogAPI,
  getPolicyCenterEffectiveAPI,
  getPolicyCenterExceptionsAPI,
  listPolicyCenterRevisionsAPI,
  getPolicyCenterRevisionAPI,
  simulatePolicyCenterAPI,
  updatePolicyCenterFamilyValueAPI,
  updatePolicyCenterModeAPI,
  rollbackPolicyCenterAPI,
} = await import('../policy-center')

describe('策略中心 API 客户端：URL / method / params / body 映射', () => {
  beforeEach(() => {
    mocks.get.mockReset().mockResolvedValue({ data: 'ok' })
    mocks.post.mockReset().mockResolvedValue({ data: 'ok' })
    mocks.patch.mockReset().mockResolvedValue({ data: 'ok' })
  })

  it('catalog / exceptions 走 GET 契约端点', async () => {
    await getPolicyCenterCatalogAPI()
    expect(mocks.get).toHaveBeenLastCalledWith({ url: '/system/policy-center/catalog' })

    await getPolicyCenterExceptionsAPI()
    expect(mocks.get).toHaveBeenLastCalledWith({ url: '/system/policy-center/exceptions' })
  })

  it('effective 查询参数去掉空值，非空才附 params', async () => {
    await getPolicyCenterEffectiveAPI({ key: 'app.auth.qr', realm: 'admin', clientType: undefined })
    expect(mocks.get).toHaveBeenLastCalledWith({
      url: '/system/policy-center/effective',
      params: { key: 'app.auth.qr', realm: 'admin' },
    })

    await getPolicyCenterEffectiveAPI({ key: '', realm: '   ', clientType: undefined })
    expect(mocks.get).toHaveBeenLastCalledWith({ url: '/system/policy-center/effective' })

    await getPolicyCenterEffectiveAPI()
    expect(mocks.get).toHaveBeenLastCalledWith({ url: '/system/policy-center/effective' })
  })

  it('revisions 列表带分页与过滤参数；单条走 fillRoute 填 {id}', async () => {
    await listPolicyCenterRevisionsAPI({
      policyKey: 'app.auth.qr',
      kind: 'mode',
      actorId: 'u-1',
      page: 2,
      pageSize: 20,
      scopeKey: '',
    })
    expect(mocks.get).toHaveBeenLastCalledWith({
      url: '/system/policy-center/revisions',
      params: {
        page: 2,
        pageSize: 20,
        policyKey: 'app.auth.qr',
        kind: 'mode',
        actorId: 'u-1',
      },
    })

    await getPolicyCenterRevisionAPI('rev-123')
    expect(mocks.get).toHaveBeenLastCalledWith({
      url: '/system/policy-center/revisions/rev-123',
    })
  })

  it('simulate 走 POST 且只发送请求体', async () => {
    const payload = {
      matrix: false,
      capabilities: true,
      appSettings: [{ key: 'app.auth.qr', value: 1 }],
    }
    await simulatePolicyCenterAPI(payload)
    expect(mocks.post).toHaveBeenLastCalledWith({
      url: '/system/policy-center/simulate',
      data: payload,
    })
  })

  it('family value / mode 走 PATCH；rollback 走 POST', async () => {
    const familyPayload = {
      key: 'app.auth.qr',
      value: 1,
      expectedVersion: 2,
      reason: 'enable qr',
    }
    await updatePolicyCenterFamilyValueAPI(familyPayload)
    expect(mocks.patch).toHaveBeenLastCalledWith({
      url: '/system/policy-center/app-settings',
      data: familyPayload,
    })

    const modePayload = {
      policyKey: 'app.auth.qr',
      scope: {},
      mode: 'observe' as const,
      expiresAt: '2026-12-17T00:00:00.000Z',
      expectedVersion: 1,
      reason: 'observe qr',
    }
    await updatePolicyCenterModeAPI(modePayload)
    expect(mocks.patch).toHaveBeenLastCalledWith({
      url: '/system/policy-center/modes',
      data: modePayload,
    })

    const rollbackPayload = {
      revisionId: 'rev-1',
      target: 'before' as const,
      expectedVersion: 3,
      reason: 'rollback test',
    }
    await rollbackPolicyCenterAPI(rollbackPayload)
    expect(mocks.post).toHaveBeenLastCalledWith({
      url: '/system/policy-center/rollback',
      data: rollbackPayload,
    })
  })
})
