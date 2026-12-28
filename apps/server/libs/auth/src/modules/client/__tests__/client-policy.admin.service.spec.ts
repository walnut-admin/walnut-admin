import type { IWalnutAdminAccessTokenPayload } from '@walnut/contract'
import {
  WalnutAdminExceptionDataStale,
  WalnutAdminExceptionRequestDataError,
} from '@walnut-server/exceptions/base/400'
import { WalnutAdminExceptionServiceUnavailableDependencyDown } from '@walnut-server/exceptions/base/503'
import { ClientType, ClientTypeList } from '@walnut/contract'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WalnutAdminAuthAuditEvent } from '../../audit/auth-audit.service'
import { AuthClientPolicyAdminService } from '../client-policy-admin.service'
import { AuthClientPolicyService } from '../client-policy.service'

/**
 * 管理 service：乐观锁 / 缺行 upsert / NULL 继承 / 自锁保护 / 审计 / 缓存失效。
 * 用真实 AuthClientPolicyService + 内存 repo，验证两层组合后的语义（不是纯 mock 回放）。
 * 策略键只有 clientType 一维。
 */

afterEach(() => {
  vi.unstubAllEnvs()
})

type Row = Record<string, unknown>

interface IHarnessOptions {
  rows?: Row[]
  forceUpdateMiss?: boolean
  insertConflict?: boolean
  throwOnRead?: boolean
}

function adminActor(
  patch: Partial<IWalnutAdminAccessTokenPayload> = {},
): IWalnutAdminAccessTokenPayload {
  return {
    userName: 'it-admin',
    userId: '00000000-0000-4000-8000-000000000001',
    roleIds: [],
    roleNames: ['developer'],
    currentRole: null,
    roleMode: 'combinable',
    currentRoleName: 'developer',
    ct: 'admin-web',
    mfaSetup: true,
    mfaVerified: true,
    ...patch,
  }
}

function row(patch: Row = {}): Row {
  return {
    id: '10000000-0000-4000-8000-000000000001',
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
    ...patch,
  }
}

function createHarness(options: IHarnessOptions = {}) {
  const state = { rows: options.rows ?? [row()] }
  const repo = {
    findByClientType: async (clientType: string) => {
      if (options.throwOnRead === true) {
        throw new Error('relation "auth_client_policy" does not exist')
      }
      return state.rows.find((item) => item.clientType === clientType) ?? null
    },
    findAllRows: async () => state.rows,
    updateByClientTypeWithVersion: async (
      clientType: string,
      patch: Row,
      expectedVersion: number,
    ) => {
      if (options.forceUpdateMiss === true) return null
      const current = state.rows.find((item) => item.clientType === clientType)
      if (current === undefined || current.version !== expectedVersion) return null

      Object.assign(current, patch, {
        version: expectedVersion + 1,
        updatedAt: new Date('2026-12-12T00:00:00.000Z'),
      })
      return current
    },
    insertPolicy: async (insert: Row) => {
      if (options.insertConflict === true) {
        const error = new Error('duplicate key') as Error & { code: string }
        error.code = '23505'
        throw error
      }
      if (state.rows.some((item) => item.clientType === insert.clientType)) {
        const error = new Error('duplicate key') as Error & { code: string }
        error.code = '23505'
        throw error
      }
      const created = row({
        ...insert,
        id: '10000000-0000-4000-8000-000000000002',
        version: 1,
        createdAt: new Date('2026-12-12T00:00:00.000Z'),
        updatedAt: new Date('2026-12-12T00:00:00.000Z'),
      })
      state.rows.push(created)
      return created
    },
  }
  const policyService = new AuthClientPolicyService(
    { get: () => undefined } as never,
    repo as never,
  )
  const audit = { emit: vi.fn() }
  const service = new AuthClientPolicyAdminService(policyService, repo as never, audit as never)

  return { service, policyService, state, repo, audit }
}

describe('authClientPolicyAdminService：读', () => {
  it('list / read 返回生效值 + sources + version / updatedAt', async () => {
    const { service } = createHarness({ rows: [row({ maxSessions: 8, version: 3 })] })

    const list = await service.list()
    expect(list.map((item) => item.clientType)).toEqual([...ClientTypeList])
    expect(list).toHaveLength(4)
    expect(list[0]).toMatchObject({
      clientType: 'admin-web',
      maxSessions: 8,
      version: 3,
      updatedAt: '2026-12-01T00:00:00.000Z',
    })
    expect(list[0]?.sources.maxSessions).toBe('row')
    // 缺行端：version=0 / updatedAt=null / 默认值
    expect(list[1]).toMatchObject({ clientType: 'admin-desktop', version: 0, updatedAt: null })
    expect(list[2]).toMatchObject({
      clientType: 'miniapp',
      maxSessions: 5,
      requireMfa: false,
      version: 0,
      updatedAt: null,
    })

    const read = await service.read(ClientType.ADMIN_WEB)
    expect(read).toMatchObject({ clientType: 'admin-web', version: 3 })
    expect(read.absoluteTtlSeconds).toBe(7 * 24 * 60 * 60)
  })

  it('list / read 在 auth_client_policy 读失败时抛 50301（不把默认策略当当前值返回）', async () => {
    const { service } = createHarness({ throwOnRead: true })

    await expect(service.list()).rejects.toBeInstanceOf(
      WalnutAdminExceptionServiceUnavailableDependencyDown,
    )
    await expect(service.read(ClientType.ADMIN_WEB)).rejects.toBeInstanceOf(
      WalnutAdminExceptionServiceUnavailableDependencyDown,
    )
  })

  it('未知 clientType → 40099', async () => {
    const { service } = createHarness()
    await expect(service.read('bogus' as never)).rejects.toBeInstanceOf(
      WalnutAdminExceptionRequestDataError,
    )
  })
})

describe('authClientPolicyAdminService：update（乐观锁 / upsert / 三态）', () => {
  it('读失败时 update / updateStatus 均 50301，且不写库、不审计', async () => {
    const { service, audit, state } = createHarness({ throwOnRead: true })
    const before = JSON.stringify(state.rows)

    await expect(
      service.update(ClientType.ADMIN_WEB, { maxSessions: 6 }, 1, 'adjust', adminActor()),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionServiceUnavailableDependencyDown)
    await expect(
      service.updateStatus(ClientType.ADMIN_DESKTOP, false, 0, 'disable', adminActor()),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionServiceUnavailableDependencyDown)

    expect(JSON.stringify(state.rows)).toBe(before)
    expect(audit.emit).not.toHaveBeenCalled()
  })

  it('版本匹配：写显式字段，version+1，after-commit 失效缓存并审计', async () => {
    const { service, audit, policyService } = createHarness({ rows: [row({ version: 2 })] })
    const invalidate = vi.spyOn(policyService, 'invalidateAndPublish')

    const view = await service.update(
      ClientType.ADMIN_WEB,
      { maxSessions: 9, shareToken: true },
      2,
      'tighten policy',
      adminActor(),
    )

    expect(view).toMatchObject({
      clientType: 'admin-web',
      maxSessions: 9,
      shareToken: true,
      version: 3,
    })
    expect(invalidate).toHaveBeenCalledWith(ClientType.ADMIN_WEB)
    expect(audit.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        type: WalnutAdminAuthAuditEvent.POLICY_UPDATE,
        outcome: 'success',
        actorId: '00000000-0000-4000-8000-000000000001',
        clientType: ClientType.ADMIN_WEB,
        reason: 'tighten policy',
        meta: expect.objectContaining({
          fields: ['shareToken', 'maxSessions'],
          beforeVersion: 2,
          afterVersion: 3,
        }),
      }),
    )
  })

  it('版本不一致 → 40003', async () => {
    const { service, state } = createHarness({ rows: [row({ version: 5 })] })
    await expect(
      service.update(ClientType.ADMIN_WEB, { maxSessions: 9 }, 4, 'stale write', adminActor()),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionDataStale)
    expect(state.rows[0]?.version).toBe(5)
  })

  it('缺行 upsert：expectedVersion=0 插入；未显式配置的列全部 NULL（继承）', async () => {
    const { service, state } = createHarness({ rows: [row()] })

    const view = await service.update(
      ClientType.ADMIN_DESKTOP,
      { maxSessions: 7 },
      0,
      'configure desktop',
      adminActor(),
    )

    expect(view).toMatchObject({ clientType: 'admin-desktop', maxSessions: 7, version: 1 })
    const inserted = state.rows.find((item) => item.clientType === 'admin-desktop')
    expect(inserted).toBeDefined()
    expect(inserted).toMatchObject({
      clientType: 'admin-desktop',
      maxSessions: 7,
      requireDevice: null,
      requireSign: null,
      requireCap: null,
      requireMfa: null,
      requireMfaSetup: null,
      allowedLoginChannels: null,
      shareToken: null,
      status: true,
    })
  })

  it('缺行但 expectedVersion 非 0 → 40003', async () => {
    const { service } = createHarness({ rows: [] })
    await expect(
      service.update(ClientType.ADMIN_DESKTOP, { maxSessions: 7 }, 1, 'bad version', adminActor()),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionDataStale)
  })

  it('并发更新 affected=0 → 40003', async () => {
    const { service } = createHarness({ forceUpdateMiss: true })
    await expect(
      service.update(ClientType.ADMIN_WEB, { maxSessions: 9 }, 1, 'race', adminActor()),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionDataStale)
  })

  it('并发 upsert 撞唯一键 → 40003', async () => {
    const { service } = createHarness({ rows: [], insertConflict: true })
    await expect(
      service.update(ClientType.ADMIN_DESKTOP, { maxSessions: 9 }, 0, 'race', adminActor()),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionDataStale)
  })

  it('null = 恢复继承；undefined = 不动', async () => {
    const { service, state } = createHarness({
      rows: [row({ maxSessions: 9, shareToken: true, version: 2 })],
    })

    const view = await service.update(
      ClientType.ADMIN_WEB,
      { maxSessions: null },
      2,
      'restore inherit',
      adminActor(),
    )

    expect(view.maxSessions).toBe(5)
    expect(view.shareToken).toBe(true)
    expect(view.sources.maxSessions).toBe('default')
    expect(view.sources.shareToken).toBe('row')
    expect(state.rows[0]).toMatchObject({ maxSessions: null, shareToken: true })
  })

  it('标准 CAP 灰度 / 回滚：desktop / mobile-app 可显式 requireCap=false，null 恢复继承 true', async () => {
    const { service } = createHarness({ rows: [] })

    const off = await service.update(
      ClientType.ADMIN_DESKTOP,
      { requireCap: false },
      0,
      'cap gray',
      adminActor(),
    )
    expect(off.requireCap).toBe(false)
    expect(off.sources.requireCap).toBe('row')

    const back = await service.update(
      ClientType.ADMIN_DESKTOP,
      { requireCap: null },
      1,
      'cap rollback',
      adminActor(),
    )
    expect(back.requireCap).toBe(true)
    expect(back.sources.requireCap).toBe('default')
  })

  it('只有 reason（没有任何配置字段）→ 40099', async () => {
    const { service } = createHarness()
    await expect(
      service.update(ClientType.ADMIN_WEB, {}, 1, 'no fields', adminActor()),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionRequestDataError)
  })

  it('非法值 → 40099（maxSessions 越界 / TTL 越界 / 枚举非法）', async () => {
    const { service } = createHarness()
    for (const payload of [
      { maxSessions: 0 },
      { maxSessions: 101 },
      { maxSessions: 1.5 },
      { absoluteTtlSeconds: 0 },
      { absoluteTtlSeconds: 59 },
      { onNewLogin: 'bogus' },
      { replaceScope: 'bogus' },
      { allowedLoginChannels: ['bogus'] },
      { allowConcurrent: 'yes' },
    ]) {
      await expect(
        service.update(ClientType.ADMIN_WEB, payload as never, 1, 'invalid value', adminActor()),
        JSON.stringify(payload),
      ).rejects.toBeInstanceOf(WalnutAdminExceptionRequestDataError)
    }
  })

  it('跨字段：allow + maxSessions=1 / status=true + requireDevice=false → 40099', async () => {
    const { service } = createHarness({
      rows: [row({ onNewLogin: 'allow', replaceScope: 'all', version: 1 })],
    })
    await expect(
      service.update(ClientType.ADMIN_WEB, { maxSessions: 1 }, 1, 'cross', adminActor()),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionRequestDataError)

    const { service: service2 } = createHarness({
      rows: [row({ requireDevice: true, status: true })],
    })
    await expect(
      service2.update(ClientType.ADMIN_WEB, { requireDevice: false }, 1, 'cross', adminActor()),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionRequestDataError)
  })

  it('审计：who / clientType / reason / fields / 前后 version', async () => {
    const { service, audit } = createHarness({ rows: [row({ version: 4 })] })

    await service.update(
      ClientType.ADMIN_WEB,
      { maxSessions: 6 },
      4,
      'audit fields',
      adminActor({ userId: 'actor-1', userName: 'auditor' }),
    )

    expect(audit.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        type: WalnutAdminAuthAuditEvent.POLICY_UPDATE,
        outcome: 'success',
        actorId: 'actor-1',
        clientType: ClientType.ADMIN_WEB,
        reason: 'audit fields',
        meta: expect.objectContaining({
          fields: ['maxSessions'],
          beforeVersion: 4,
          afterVersion: 5,
        }),
      }),
    )
  })
})

describe('authClientPolicyAdminService：updateStatus（启停 / 自锁）', () => {
  it('停用当前请求端 → 40099', async () => {
    const { service } = createHarness({ rows: [row({ status: true })] })
    await expect(
      service.updateStatus(
        ClientType.ADMIN_WEB,
        false,
        1,
        'disable self',
        adminActor({ ct: 'admin-web' }),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionRequestDataError)
  })

  it('缺行端按默认启用计入：其他端未配置时仍可停用显式行', async () => {
    const { service, state } = createHarness({
      rows: [row({ clientType: 'admin-desktop', status: true })],
    })

    const view = await service.updateStatus(
      ClientType.ADMIN_DESKTOP,
      false,
      1,
      'disable desktop',
      adminActor({ ct: 'admin-web' }),
    )
    expect(view.status).toBe(false)
    expect(state.rows[0]?.status).toBe(false)
  })

  it('显式停用全部其他端后，最后一个启用端拒停 → 40099', async () => {
    const { service } = createHarness({
      rows: [
        row({ clientType: 'admin-desktop', status: false }),
        row({ clientType: 'miniapp', status: false }),
        row({ clientType: 'mobile-app', status: false }),
        row({ clientType: 'admin-web', status: true }),
      ],
    })
    await expect(
      service.updateStatus(
        ClientType.ADMIN_WEB,
        false,
        1,
        'disable last',
        adminActor({ ct: 'admin-desktop' }),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionRequestDataError)
  })

  it('停用非当前端且仍有其他启用端 → 成功并审计', async () => {
    const { service, audit } = createHarness({
      rows: [row({ clientType: 'admin-desktop', status: true })],
    })

    const view = await service.updateStatus(
      ClientType.ADMIN_DESKTOP,
      false,
      1,
      'disable desktop',
      adminActor({ ct: 'admin-web' }),
    )

    expect(view.status).toBe(false)
    expect(audit.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        type: WalnutAdminAuthAuditEvent.POLICY_UPDATE,
        clientType: ClientType.ADMIN_DESKTOP,
        meta: expect.objectContaining({ fields: ['status'], status: false }),
      }),
    )
  })

  it('当前请求端不是管理端也不影响全局最后一端判定', async () => {
    const { service } = createHarness({
      rows: [
        row({ clientType: 'admin-web', status: true }),
        row({ clientType: 'admin-desktop', status: false }),
        row({ clientType: 'miniapp', status: false }),
        row({ clientType: 'mobile-app', status: false }),
      ],
    })
    await expect(
      service.updateStatus(
        ClientType.ADMIN_WEB,
        false,
        1,
        'disable last',
        adminActor({ ct: 'miniapp' }),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionRequestDataError)
  })

  it('status=false 后允许 requireDevice=false；再次启用必须先把 device/sign 恢复', async () => {
    const { service } = createHarness({
      rows: [
        row({ clientType: 'admin-desktop', status: false, requireDevice: true, requireSign: true }),
      ],
    })

    const updated = await service.update(
      ClientType.ADMIN_DESKTOP,
      { requireDevice: false, requireSign: false },
      1,
      'relax while disabled',
      adminActor(),
    )
    expect(updated).toMatchObject({ status: false, requireDevice: false, requireSign: false })

    await expect(
      service.updateStatus(
        ClientType.ADMIN_DESKTOP,
        true,
        2,
        're-enable',
        adminActor({ ct: 'admin-web' }),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionRequestDataError)
  })
})
