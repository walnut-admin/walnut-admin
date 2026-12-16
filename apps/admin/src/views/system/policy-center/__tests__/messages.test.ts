import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { POLICY_CENTER_TEXTS, translatePolicyCenterFallback } from '../messages'

/**
 * 策略中心 UI 文案 key × seed `sys_locale.json` / `sys_menu.json` / `sys_role_menu.json`
 * 对账：所有页面文案与菜单标题必须有 zh / en 双语；菜单页需挂在 System catalog 下并对
 * developer / admin 可见（visitor 不授）。
 */
function findSeedDir(startDir: string): string {
  let dir = startDir

  while (true) {
    const candidate = resolve(dir, 'apps/server/db/seed/sys_locale.json')
    if (existsSync(candidate)) return resolve(dir, 'apps/server/db/seed')

    const parent = dirname(dir)
    if (parent === dir) throw new Error(`sys_locale.json not found from ${startDir}`)
    dir = parent
  }
}

const seedDir = findSeedDir(process.cwd())

const LANG_ZH = 'a31ee391-d5dc-58e5-9318-decda4f7e62a'
const LANG_EN = 'caf7d119-be81-5a8c-bd5c-fa8a832dbd85'

interface LocaleRow {
  lang_id: string
  key: string
  value: string
}

interface MenuRow {
  id: string
  pid: string | null
  type: string
  path: string | null
  name: string | null
  component: string | null
  title: string | null
  permission: string | null
  realm: string
  status: boolean
  is_show: boolean
}

interface RoleMenuRow {
  role_id: string
  menu_id: string
}

interface RoleRow {
  id: string
  role_name: string
}

const localeRows = JSON.parse(
  readFileSync(resolve(seedDir, 'sys_locale.json'), 'utf8'),
) as LocaleRow[]
const menus = JSON.parse(readFileSync(resolve(seedDir, 'sys_menu.json'), 'utf8')) as MenuRow[]
const roleMenus = JSON.parse(
  readFileSync(resolve(seedDir, 'sys_role_menu.json'), 'utf8'),
) as RoleMenuRow[]
const roles = JSON.parse(readFileSync(resolve(seedDir, 'sys_role.json'), 'utf8')) as RoleRow[]

const seeded = new Map<string, { zh?: string; en?: string }>()
for (const row of localeRows) {
  if (row.lang_id !== LANG_ZH && row.lang_id !== LANG_EN) continue
  const entry = seeded.get(row.key) ?? {}
  if (row.lang_id === LANG_ZH) entry.zh = row.value
  else entry.en = row.value
  seeded.set(row.key, entry)
}

describe('策略中心 UI 文案 key × sys_locale seed', () => {
  it('文案表 key 唯一，且每条都有非空中英文兜底', () => {
    const i18nKeys = Object.values(POLICY_CENTER_TEXTS).map(([key]) => key)
    expect(new Set(i18nKeys).size).toBe(i18nKeys.length)

    for (const [key, [i18nKey, zh, en]] of Object.entries(POLICY_CENTER_TEXTS)) {
      expect(zh, `${key} 缺中文兜底`).toBeTruthy()
      expect(en, `${key} 缺英文兜底`).toBeTruthy()

      const zhFallback = translatePolicyCenterFallback(
        key as keyof typeof POLICY_CENTER_TEXTS,
        {},
        'zh_CN',
      )
      const enFallback = translatePolicyCenterFallback(
        key as keyof typeof POLICY_CENTER_TEXTS,
        {},
        'en_US',
      )
      expect(zhFallback).toBeTruthy()
      expect(enFallback).toBeTruthy()
      expect(zhFallback).not.toContain(i18nKey)
      expect(enFallback).not.toContain(i18nKey)
    }
  })

  it('全部 key（含菜单标题）在 seed sys_locale 同时存在 zh 与 en', () => {
    for (const [i18nKey] of Object.values(POLICY_CENTER_TEXTS)) {
      const entry = seeded.get(i18nKey)
      expect(entry?.zh, `${i18nKey} 缺中文 seed`).toBeTruthy()
      expect(entry?.en, `${i18nKey} 缺英文 seed`).toBeTruthy()
    }
  })
})

describe('策略中心菜单 / 角色授权 seed 对账', () => {
  const menu = menus.find((row) => row.type === 'menu' && row.name === 'PolicyCenter')

  it('策略中心菜单挂在 System catalog 下，component 对齐 admin 视图', () => {
    expect(menu).toBeDefined()
    expect(menu).toMatchObject({
      type: 'menu',
      path: 'policy-center',
      name: 'PolicyCenter',
      component: 'system/policy-center/index',
      title: 'sys.menu.system.policyCenter',
      permission: null,
      realm: 'admin',
      status: true,
      is_show: true,
    })
    const parent = menus.find((row) => row.id === menu?.pid)
    expect(parent).toMatchObject({ type: 'catalog', name: 'System', realm: 'admin' })
  })

  it('developer 与 admin 可见菜单；visitor 不授', () => {
    expect(menu).toBeDefined()
    const roleIdOf = (name: string) => roles.find((role) => role.role_name === name)?.id
    const granted = (roleName: string) => {
      const roleId = roleIdOf(roleName)
      return roleMenus.some((row) => row.role_id === roleId && row.menu_id === menu?.id)
    }

    expect(granted('developer')).toBe(true)
    expect(granted('admin')).toBe(true)
    expect(granted('visitor')).toBe(false)
  })
})
