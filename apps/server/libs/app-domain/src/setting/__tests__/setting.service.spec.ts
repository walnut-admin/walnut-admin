import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { describe, expect, it } from 'vitest'
import { AppSettingService } from '../setting.service'

/**
 * 通用 `app/setting` 写通道的迁移边界（ADR 0045）：
 * 迁移到 Policy Center / 代码不变量的键（`app.auth.*` / `app.global.*` / `app.functional.role` /
 * `app.default.role` / `app.crypto.hkdfInfo`）必须被通用接口拒绝（40000），不能绕过策略中心；
 * 通用前端 / 产品配置（`app.functional.front*`）照常写入并触发 APP:SETTING 投影重提取。
 */

interface FakeSettingRow {
  id: string
  settingKey: string
  settingValue: string
  settingType: string
  settingName?: string
}

class FakeSettingBasicRepo {
  readonly rows = new Map<string, FakeSettingRow>()
  private seq = 0

  async create(dto: Partial<FakeSettingRow>) {
    const row: FakeSettingRow = {
      id: `setting-${++this.seq}`,
      settingKey: dto.settingKey!,
      settingValue: dto.settingValue!,
      settingType: dto.settingType!,
      settingName: dto.settingName,
    }
    this.rows.set(row.id, row)
    return { ...row }
  }

  async readById(id: string) {
    const row = this.rows.get(id)
    if (row === undefined) {
      throw new Error(`setting ${id} not found`)
    }
    return { ...row }
  }

  async update(id: string, dto: Partial<FakeSettingRow>) {
    const row = this.rows.get(id)
    if (row === undefined) {
      throw new Error(`setting ${id} not found`)
    }
    Object.assign(row, dto)
    return { ...row }
  }
}

function createService(beforeKey: string) {
  const repo = new FakeSettingBasicRepo()
  repo.rows.set('existing', {
    id: 'existing',
    settingKey: beforeKey,
    settingValue: '{}',
    settingType: 'functional',
  })

  const calls: string[] = []
  const repoService = {
    extractAppSettingIntoCache: async () => {
      calls.push('extract')
      return 0
    },
  }

  const service = new AppSettingService(repo as never, {} as never, repoService as never)

  return { service, calls, repo }
}

function payload(settingKey: string, settingValue = '{}') {
  return {
    settingKey,
    settingName: 'x',
    settingValue,
    settingType: 'functional' as const,
  }
}

const MIGRATED_OR_RETIRED_KEYS = [
  'app.auth.email',
  'app.auth.opaque',
  'app.global.ipBlackList',
  'app.global.capjs.config',
  'app.functional.role',
  'app.default.role',
  'app.crypto.hkdfInfo',
] as const

describe('setting 写通道 → 策略 / 迁移键禁入', () => {
  it.each(MIGRATED_OR_RETIRED_KEYS)('create %s → 40000，不落库不刷新', async (key) => {
    const ctx = createService('app.functional.front')

    await expect(ctx.service.create(payload(key))).rejects.toBeInstanceOf(
      WalnutAdminExceptionBadRequest,
    )
    expect(ctx.repo.rows.size).toBe(1)
    expect(ctx.calls).toEqual([])
  })

  it.each(MIGRATED_OR_RETIRED_KEYS)('update 目标键为 %s → 40000，不更新不刷新', async (key) => {
    const ctx = createService(key)

    await expect(ctx.service.update('existing', payload(key))).rejects.toBeInstanceOf(
      WalnutAdminExceptionBadRequest,
    )
    expect(ctx.calls).toEqual([])
  })

  it('update 改名进入迁移键 → 拒绝（before 是通用键、dto 指向迁移键）', async () => {
    const ctx = createService('app.functional.front')

    await expect(ctx.service.update('existing', payload('app.auth.email'))).rejects.toBeInstanceOf(
      WalnutAdminExceptionBadRequest,
    )
    expect(ctx.calls).toEqual([])
  })

  it('通用前端键 create / update 照常写入并触发投影重提取', async () => {
    const ctx = createService('app.functional.front')

    const created = await ctx.service.create(payload('app.functional.front.watermark'))
    expect(created.settingKey).toBe('app.functional.front.watermark')
    expect(ctx.calls).toEqual(['extract'])

    await ctx.service.update('existing', payload('app.functional.front.maskUrl'))
    expect(ctx.calls).toEqual(['extract', 'extract'])
  })
})
