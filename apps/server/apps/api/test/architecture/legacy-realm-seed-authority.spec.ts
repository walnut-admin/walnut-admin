import * as fs from 'node:fs'
import * as path from 'node:path'
import * as process from 'node:process'
import { describe, expect, it } from 'vitest'
import {
  SEED_OWNED_MENU_IDS,
  SEED_OWNED_ROLE_IDS,
} from '../../migrations/20261228-ConvergeLegacyRealm'

/**
 * #38 的 seed 权威集合必须与当前 seed 全集一致：漏一个内置 ID，自定义同名行就可能抢走
 * 唯一键，随后部署 seed 重放会失败；多一个则会让迁移误保护已退役/不存在的行。
 */
describe('legacy realm 迁移的内置 seed 权威集合', () => {
  const seedDir = path.resolve(process.cwd(), 'db/seed')

  it('菜单全集与角色全集无遗漏、无重复、无漂移', () => {
    const menus = JSON.parse(
      fs.readFileSync(path.join(seedDir, 'sys_menu.json'), 'utf8'),
    ) as Array<{ id: string }>
    const roles = JSON.parse(
      fs.readFileSync(path.join(seedDir, 'sys_role.json'), 'utf8'),
    ) as Array<{ id: string }>

    expect(SEED_OWNED_MENU_IDS).toHaveLength(menus.length)
    expect(SEED_OWNED_ROLE_IDS).toHaveLength(roles.length)
    expect(new Set(SEED_OWNED_MENU_IDS).size).toBe(SEED_OWNED_MENU_IDS.length)
    expect(new Set(SEED_OWNED_ROLE_IDS).size).toBe(SEED_OWNED_ROLE_IDS.length)
    expect(new Set(SEED_OWNED_MENU_IDS)).toEqual(new Set(menus.map((row) => row.id)))
    expect(new Set(SEED_OWNED_ROLE_IDS)).toEqual(new Set(roles.map((row) => row.id)))
  })
})
