import type { Client } from 'pg'
import type { RedisClientType } from 'redis'
import type { ScenarioBaseline, ScenarioSettingBaselineRow } from './auth-scenario-fixtures'
import type { ServerE2eApiClient } from './client'
import type { ServerE2EIdentity } from './const'
import { RoleMode } from '@walnut/contract'
import { resetPolicySettingRow, restoreSettingsBaselineDirect } from './auth-scenario-db'
import {
  dataOf,
  SCENARIO_EMAIL_SETTING_KEY,
  SCENARIO_FUNCTIONAL_ROLE_KEY,
  SCENARIO_POLICY_SETTING_KEYS,
} from './auth-scenario-fixtures'

/**
 * 场景 settings 基线的写 / 读 / 恢复管理器（AU-04 拆分关注点）。
 * 所有写路径走真实 API（Policy Center / 通用 app_setting），保留 schema 校验、CAS、
 * revision、缓存投影与角色 epoch / 授权快照失效语义；删除 / 恢复时先经 API 回写再删行。
 */
export class ScenarioSettingsManager {
  private readonly settingRowIds = new Map<string, string>()
  private settingsMutated = false
  private scenarioEmailBaseline: ScenarioSettingBaselineRow | null = null

  constructor(
    private readonly ctx: {
      pg: Client
      redis: RedisClientType
      identity: ServerE2EIdentity
      baseline: ScenarioBaseline
      visitorRoleId: string
      getActiveRootClient: () => ServerE2eApiClient
    },
  ) {}

  hasMutated(): boolean {
    return this.settingsMutated
  }

  setScenarioEmailBaseline(row: ScenarioSettingBaselineRow | null): void {
    this.scenarioEmailBaseline = row
  }

  async refreshSettingCache(): Promise<void> {
    const response = await this.ctx.getActiveRootClient().root('POST', '/app/setting/cache/refresh')
    dataOf<boolean>(response, 'setting/cache/refresh')
  }

  async upsertSetting(
    key: string,
    settingName: string,
    settingType: 'auth' | 'global' | 'functional',
    settingValue: string,
    remark?: string | null,
  ): Promise<string> {
    this.settingsMutated = true
    const { pg } = this.ctx

    if (SCENARIO_POLICY_SETTING_KEYS.has(key)) {
      // 迁移键：经 Policy Center API 写（schema/校验/CAS/revision/缓存投影/角色 epoch 失效）
      const value = JSON.parse(settingValue) as unknown
      const versionRows = await pg.query<{ version: number }>(
        'SELECT version FROM sys_policy_value WHERE policy_key = $1 LIMIT 1',
        [key],
      )
      const expectedVersion = versionRows.rows[0]?.version ?? 0
      const response = await this.ctx
        .getActiveRootClient()
        .root('PATCH', '/system/policy-center/app-settings', {
          key,
          value,
          expectedVersion,
          reason: `auth scenario seed: ${settingName}`,
        })
      const data = dataOf<{ revision?: { id?: string } }>(response, `policy center update ${key}`)
      const id = typeof data.revision?.id === 'string' ? data.revision.id : `policy:${key}`
      this.settingRowIds.set(key, id)
      return id
    }

    const existing = await pg.query<{ id: string }>(
      'SELECT id FROM app_setting WHERE setting_key = $1',
      [key],
    )
    const existingId = existing.rows[0]?.id ?? this.settingRowIds.get(key)
    const payload = {
      settingKey: key,
      settingName,
      settingType,
      settingValue,
      ...(remark === undefined ? {} : { remark }),
    }
    if (existingId !== undefined) {
      const response = await this.ctx
        .getActiveRootClient()
        .root('PUT', `/app/setting/${encodeURIComponent(existingId)}`, payload)
      dataOf<{ id: string }>(response, `setting update ${key}`)
      this.settingRowIds.set(key, existingId)
      return existingId
    }

    const response = await this.ctx.getActiveRootClient().root('POST', '/app/setting', payload)
    const created = dataOf<{ id: string }>(response, `setting create ${key}`)
    if (typeof created.id !== 'string' || created.id === '') {
      throw new Error(`[auth-scenario][seed] setting create ${key} 未返回 id`)
    }
    this.settingRowIds.set(key, created.id)
    return created.id
  }

  async deleteSettingRow(key: string): Promise<void> {
    this.settingsMutated = true
    if (SCENARIO_POLICY_SETTING_KEYS.has(key)) {
      await resetPolicySettingRow(this.ctx.pg, key)
    } else {
      await this.ctx.pg.query('DELETE FROM app_setting WHERE setting_key = $1', [key])
    }
    this.settingRowIds.delete(key)
    await this.refreshSettingCache()
  }

  async readSettingRow(key: string): Promise<ScenarioSettingBaselineRow | undefined> {
    const { pg } = this.ctx
    if (SCENARIO_POLICY_SETTING_KEYS.has(key)) {
      const policyRows = await pg.query<{ value: unknown }>(
        'SELECT value FROM sys_policy_value WHERE policy_key = $1 LIMIT 1',
        [key],
      )
      const policyRow = policyRows.rows[0]
      if (policyRow !== undefined) {
        return {
          id: `policy:${key}`,
          settingKey: key,
          settingName: key,
          settingType: key === SCENARIO_EMAIL_SETTING_KEY ? 'auth' : 'functional',
          settingValue: JSON.stringify(policyRow.value),
          remark: null,
        }
      }
    }
    const rows = await pg.query<ScenarioSettingBaselineRow>(
      `SELECT id,
            setting_key AS "settingKey",
            setting_name AS "settingName",
            setting_type AS "settingType",
            setting_value AS "settingValue",
            remark
       FROM app_setting
      WHERE setting_key = $1
      LIMIT 1`,
      [key],
    )
    return rows.rows[0]
  }

  async restoreSettingTo(key: string, targetRow: ScenarioSettingBaselineRow | null): Promise<void> {
    const { pg, visitorRoleId } = this.ctx
    if (SCENARIO_POLICY_SETTING_KEYS.has(key)) {
      const current = await this.readSettingRow(key)
      if (targetRow === null) {
        if (current !== undefined) {
          // 先经 API 回写默认语义（触发角色 epoch / 授权快照失效），再删行并刷新缓存
          if (key === SCENARIO_FUNCTIONAL_ROLE_KEY) {
            await this.upsertSetting(
              key,
              'functional role (scenario restore)',
              'functional',
              JSON.stringify({
                scope: 'global',
                globalValue: RoleMode.COMBINE,
                localKey: 'roleMode',
                defaultRole: visitorRoleId,
              }),
            )
          }
          await this.deleteSettingRow(key)
        }
        return
      }

      if (current !== undefined && current.settingValue === targetRow.settingValue) {
        return
      }
      // 基线存在：经 Policy Center API 写回（schema 会收敛 legacy 字段）
      await this.upsertSetting(
        targetRow.settingKey,
        targetRow.settingName,
        targetRow.settingType,
        targetRow.settingValue,
        targetRow.remark,
      )
      return
    }

    if (targetRow === null) {
      // 目标无该行：先经 API 回写默认语义（触发授权快照/世代失效），再删行并刷新缓存
      if (key === SCENARIO_FUNCTIONAL_ROLE_KEY && this.settingRowIds.has(key)) {
        await this.upsertSetting(
          key,
          'functional role (scenario restore)',
          'functional',
          JSON.stringify({
            scope: 'global',
            globalValue: RoleMode.COMBINE,
            localKey: 'roleMode',
            defaultRole: visitorRoleId,
          }),
        )
      }
      const exists = await pg.query<{ id: string }>(
        'SELECT id FROM app_setting WHERE setting_key = $1',
        [key],
      )
      if (exists.rows.length > 0) {
        await this.deleteSettingRow(key)
      } else if (this.settingRowIds.has(key)) {
        await this.refreshSettingCache()
      }
      return
    }

    const current = await this.readSettingRow(key)
    if (current === undefined) {
      // 目标行被删：按目标 id 精确补回，再走 API 写通道刷新缓存/授权快照
      await pg.query(
        `INSERT INTO app_setting
         (id, setting_key, setting_name, setting_type, setting_value, remark)
       VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          targetRow.id,
          targetRow.settingKey,
          targetRow.settingName,
          targetRow.settingType,
          targetRow.settingValue,
          targetRow.remark,
        ],
      )
      this.settingRowIds.set(key, targetRow.id)
      await this.upsertSetting(
        targetRow.settingKey,
        targetRow.settingName,
        targetRow.settingType,
        targetRow.settingValue,
        targetRow.remark,
      )
      return
    }
    if (sameSettingRow(current, targetRow)) {
      return
    }
    // 全字段回写（name/type/key/value/remark 对齐目标）
    await this.upsertSetting(
      targetRow.settingKey,
      targetRow.settingName,
      targetRow.settingType,
      targetRow.settingValue,
      targetRow.remark,
    )
    if (current.id !== targetRow.id) {
      // 目标行 id 漂移（正常场景不会发生）：同步回目标主键，app_setting.id 无外部 FK 引用
      await pg.query('UPDATE app_setting SET id = $2 WHERE setting_key = $1', [
        targetRow.settingKey,
        targetRow.id,
      ])
      this.settingRowIds.set(key, targetRow.id)
    }
  }

  async setFunctionalRoleScope(
    scope: 'scope' | 'global',
    globalValue: 'combinable' | 'switchable' = RoleMode.COMBINE,
  ): Promise<void> {
    const value = JSON.stringify({
      scope,
      globalValue,
      localKey: 'roleMode',
      defaultRole: this.ctx.visitorRoleId,
    })
    await this.upsertSetting(
      SCENARIO_FUNCTIONAL_ROLE_KEY,
      'functional role (scenario)',
      'functional',
      value,
    )
  }

  /** 测试间重置：功能角色 / 邮箱验证码回到原始基线（邮箱缺失时回落场景启用快照） */
  async restoreSettings(): Promise<void> {
    const { baseline } = this.ctx
    await this.restoreSettingTo(
      SCENARIO_FUNCTIONAL_ROLE_KEY,
      baseline.settings[SCENARIO_FUNCTIONAL_ROLE_KEY] ?? null,
    )
    await this.restoreSettingTo(
      SCENARIO_EMAIL_SETTING_KEY,
      baseline.settings[SCENARIO_EMAIL_SETTING_KEY] ?? this.scenarioEmailBaseline,
    )
  }

  /** 最终清理：回到 seed 之前的原始基线（原本缺失的行删除） */
  async restoreOriginalSettings(): Promise<void> {
    const { baseline } = this.ctx
    await this.restoreSettingTo(
      SCENARIO_FUNCTIONAL_ROLE_KEY,
      baseline.settings[SCENARIO_FUNCTIONAL_ROLE_KEY] ?? null,
    )
    await this.restoreSettingTo(
      SCENARIO_EMAIL_SETTING_KEY,
      baseline.settings[SCENARIO_EMAIL_SETTING_KEY] ?? null,
    )
  }

  async restoreBaselineDirect(): Promise<void> {
    await restoreSettingsBaselineDirect({
      pg: this.ctx.pg,
      redis: this.ctx.redis,
      identity: this.ctx.identity,
      baseline: this.ctx.baseline,
    })
  }
}

function sameSettingRow(
  current: ScenarioSettingBaselineRow,
  targetRow: ScenarioSettingBaselineRow,
): boolean {
  return (
    current.settingKey === targetRow.settingKey &&
    current.settingName === targetRow.settingName &&
    current.settingType === targetRow.settingType &&
    current.settingValue === targetRow.settingValue &&
    (current.remark ?? null) === (targetRow.remark ?? null)
  )
}
