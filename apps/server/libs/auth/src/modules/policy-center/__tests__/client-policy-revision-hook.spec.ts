import type { IWalnutAdminAccessTokenPayload } from '@walnut/contract'
import { ClientType, Realm } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { AuthClientPolicyAdminService } from '../../client/client-policy-admin.service'
import { AuthClientPolicyService } from '../../client/client-policy.service'
import { canonicalScopeKey } from '../policy-center.registry'

function adminActor(): IWalnutAdminAccessTokenPayload {
  return {
    userName: 'revision-actor',
    userId: '00000000-0000-4000-8000-000000000010',
    roleIds: [],
    roleNames: ['developer'],
    currentRole: null,
    roleMode: 'combinable',
    currentRoleName: 'developer',
    realm: 'admin',
    ct: 'admin-web',
    mfaSetup: true,
    mfaVerified: true,
  }
}

function createHarness() {
  const state = {
    row: {
      id: '10000000-0000-4000-8000-000000000001',
      realm: 'admin',
      clientType: 'admin-web',
      allowConcurrent: null,
      shareToken: null,
      maxSessions: null,
      onNewLogin: null,
      replaceScope: null,
      absoluteTtlSeconds: null,
      requireDevice: null,
      requireSign: null,
      requireCap: null,
      requireMfa: null,
      allowedLoginChannels: null,
      requireMfaSetup: null,
      status: true,
      version: 1,
      createdAt: new Date('2026-12-01T00:00:00.000Z'),
      updatedAt: new Date('2026-12-01T00:00:00.000Z'),
    } as Record<string, unknown>,
  }
  const repo = {
    findByRealmAndClientType: async (realm: string, clientType: string) =>
      state.row.realm === realm && state.row.clientType === clientType ? state.row : null,
    findByRealm: async (realm: string) => (state.row.realm === realm ? [state.row] : []),
    findAllRows: async () => [state.row],
    updateByRealmAndClientTypeWithVersion: async (
      realm: string,
      clientType: string,
      patch: Record<string, unknown>,
      expectedVersion: number,
    ) => {
      if (
        state.row.realm !== realm ||
        state.row.clientType !== clientType ||
        state.row.version !== expectedVersion
      ) {
        return null
      }
      Object.assign(state.row, patch, {
        version: expectedVersion + 1,
        updatedAt: new Date('2026-12-16T00:00:00.000Z'),
      })
      return state.row
    },
    insertPolicy: async (insert: Record<string, unknown>) => {
      state.row = {
        id: '10000000-0000-4000-8000-000000000002',
        allowConcurrent: null,
        shareToken: null,
        maxSessions: null,
        onNewLogin: null,
        replaceScope: null,
        absoluteTtlSeconds: null,
        requireDevice: null,
        requireSign: null,
        requireCap: null,
        requireMfa: null,
        allowedLoginChannels: null,
        requireMfaSetup: null,
        status: true,
        version: 1,
        createdAt: new Date('2026-12-16T00:00:00.000Z'),
        updatedAt: new Date('2026-12-16T00:00:00.000Z'),
        ...insert,
      }
      return state.row
    },
  }
  const policyService = new AuthClientPolicyService(
    { get: () => undefined } as never,
    repo as never,
  )
  const audit = { emit: vi.fn() }
  const appended: Array<Record<string, unknown>> = []
  const policyCenterRepo = {
    findPolicyMode: vi.fn(async () => ({
      policyKey: 'auth.client-policy',
      scopeKey: canonicalScopeKey({ realm: 'admin', clientType: 'admin-web' }),
      scope: {},
      mode: 'observe',
      reason: 'observe window',
      expiresAt: new Date(Date.now() + 60_000),
      version: 1,
      updatedBy: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    })),
    appendRevision: vi.fn(async (input: Record<string, unknown>) => {
      appended.push(input)
      return { ...input, id: `rev-${appended.length}`, createdAt: new Date() }
    }),
  }
  const service = new AuthClientPolicyAdminService(
    policyService,
    repo as never,
    audit as never,
    policyCenterRepo as never,
  )
  return { service, state, appended, policyCenterRepo, audit }
}

describe('client policy admin → policy center revision hook', () => {
  it('update 在同一持久化调用后追加 client-policy revision（before/after/actor/reason/mode/version）', async () => {
    const h = createHarness()
    const actor = adminActor()
    const view = await h.service.update(
      Realm.ADMIN,
      ClientType.ADMIN_WEB,
      { maxSessions: 8 },
      1,
      'raise session cap',
      actor,
    )

    expect(view.maxSessions).toBe(8)
    expect(view.version).toBe(2)
    expect(h.policyCenterRepo.appendRevision).toHaveBeenCalledTimes(1)
    expect(h.appended[0]).toMatchObject({
      kind: 'client-policy',
      policyKey: 'auth.client-policy',
      scope: { realm: 'admin', clientType: 'admin-web' },
      scopeKey: canonicalScopeKey({ realm: 'admin', clientType: 'admin-web' }),
      actorId: actor.userId,
      actorName: actor.userName,
      reason: 'raise session cap',
      mode: 'observe',
      version: 2,
    })
    expect(h.appended[0]).toMatchObject({
      before: expect.objectContaining({ maxSessions: 5, version: 1 }),
      after: expect.objectContaining({ maxSessions: 8, version: 2 }),
    })
    expect(h.audit.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        meta: expect.objectContaining({ revisionId: 'rev-1' }),
      }),
    )
  })

  it('updateStatus 同样追加 revision（status before/after）', async () => {
    const h = createHarness()
    await h.service
      .updateStatus(
        Realm.ADMIN,
        ClientType.ADMIN_WEB,
        false,
        1,
        'temporarily disable desktop? no: admin-web disable must be blocked',
        adminActor(),
      )
      .catch(() => undefined)

    // 当前请求端是 admin-web：停用应被自锁保护拒绝，因此不产生 revision
    expect(h.appended).toHaveLength(0)

    // 停用另一个端（admin-desktop）应成功并记录 revision
    const h2 = createHarness()
    h2.state.row.clientType = ClientType.ADMIN_DESKTOP
    await h2.service.updateStatus(
      Realm.ADMIN,
      ClientType.ADMIN_DESKTOP,
      false,
      1,
      'disable desktop endpoint',
      adminActor(),
    )
    expect(h2.appended).toHaveLength(1)
    expect(h2.appended[0]).toMatchObject({
      scope: { realm: 'admin', clientType: 'admin-desktop' },
      reason: 'disable desktop endpoint',
      version: 2,
    })
    expect(h2.appended[0]).toMatchObject({
      before: expect.objectContaining({ status: true }),
      after: expect.objectContaining({ status: false }),
    })
  })
})
