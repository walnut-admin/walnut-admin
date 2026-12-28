import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import {
  isWalnutAdminPolicyManagedSettingKey,
  WalnutAdminConstMigratedAppSettingKeys,
  WalnutAdminConstPolicyManagedSettingKeySet,
  WalnutAdminConstRetiredAppSettingKeys,
} from '@walnut-server/const/app/policy-setting'
import { WalnutAdminConstAppDefaultRole } from '@walnut-server/const/role'
import { describe, expect, it } from 'vitest'

/**
 * seed ↔ Policy Center 边界判据（静态，无 PG）：
 * - `db/seed/app_setting.json` 只保留 5 个前端配置键，不得回灌 auth / security / crypto /
 *   role-default 等已迁移或退役键；键名不在 Policy Center 管理集合内；
 * - 迁移 / 退役键清单不重叠（互斥语义：权威值 vs 代码不变量）；
 * - seed 的 `app-user` 默认角色与常量逐字一致（SELF 档位 / 不要求 MFA / 非只读）。
 */

interface ISeedSettingRow {
  id: string
  setting_name: string
  setting_key: string
  setting_value: string
  setting_type: string
  remark: string | null
}

interface ISeedRoleRow {
  id: string
  role_name: string
  description: string | null
  sort_order: number | null
  status: boolean
  data_scope: number
  is_super: boolean
  is_read_only: boolean
  require_mfa: boolean
  is_protected: boolean
}

const SEED_DIR = join(process.cwd(), 'db/seed')
const FRONT_SETTING_KEYS = [
  'app.functional.front',
  'app.functional.front.maskUrl',
  'app.functional.front.hijackRefresh',
  'app.functional.front.watermark',
  'app.functional.front.transition',
] as const

function readSeed<T>(name: string): T[] {
  return JSON.parse(readFileSync(join(SEED_DIR, name), 'utf8')) as T[]
}

const settingRows = readSeed<ISeedSettingRow>('app_setting.json')
const roleRows = readSeed<ISeedRoleRow>('sys_role.json')

describe('seed app_setting ↔ Policy Center 边界', () => {
  it('app_setting.json 恰为 5 个前端键，且无重复 / 无 policy-managed 键', () => {
    const keys = settingRows.map((row) => row.setting_key)
    expect(new Set(keys).size).toBe(keys.length)
    expect(new Set(keys)).toEqual(new Set(FRONT_SETTING_KEYS))

    for (const row of settingRows) {
      expect(isWalnutAdminPolicyManagedSettingKey(row.setting_key), row.setting_key).toBe(false)
      expect(row.setting_type, row.setting_key).toBe('functional')
      expect(() => JSON.parse(row.setting_value), row.setting_key).not.toThrow()
      expect(row.setting_key.startsWith('app.auth.'), row.setting_key).toBe(false)
      expect(row.setting_key.startsWith('app.global.'), row.setting_key).toBe(false)
      expect(row.setting_key.startsWith('app.crypto.'), row.setting_key).toBe(false)
    }
  })

  it('迁移键（16）/ 退役键（2）互不重叠且集合稳定', () => {
    const migrated = new Set<string>(WalnutAdminConstMigratedAppSettingKeys)
    const retired = new Set<string>(WalnutAdminConstRetiredAppSettingKeys)
    expect(migrated.size).toBe(16)
    expect(retired.size).toBe(2)
    for (const key of retired) {
      expect(migrated.has(key), `${key} 同时出现在迁移与退役集合`).toBe(false)
    }
    expect(WalnutAdminConstPolicyManagedSettingKeySet.size).toBe(18)
    expect(retired.has('app.crypto.hkdfInfo')).toBe(true)
    expect(retired.has('app.default.role')).toBe(true)
  })

  it('seed app-user 角色与 const 逐字一致（SELF / 启用 / 不要求 MFA / 非只读）', () => {
    const appUserRoles = roleRows.filter((row) => row.role_name === 'app-user')
    expect(appUserRoles).toHaveLength(1)
    expect(appUserRoles[0]).toMatchObject({
      id: WalnutAdminConstAppDefaultRole.ID,
      role_name: WalnutAdminConstAppDefaultRole.NAME,
      data_scope: 5,
      status: true,
      is_super: false,
      is_read_only: false,
      require_mfa: false,
      is_protected: false,
    })
  })
})
