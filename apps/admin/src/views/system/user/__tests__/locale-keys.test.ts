import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  WTablePresetCreatedAtColumn,
  WTablePresetStatusColumn,
  WTablePresetUpdatedAtColumn,
} from '@/components/UI/Table/src/utils/presetColumns'

/**
 * `/system/user` 表头文案 key × seed `sys_locale.json` 对账（Round13 F3）。
 * 表头解析（`components/UI/Table/src/utils/index.ts#getTableTranslated`）：列 key 命中 `app.base.*`
 * 后缀 → `t('app.base.<key>')`；否则 → `t('table.user.<key>')`。F3 的 `roles_count` 没进 seed，
 * 表头就回显原始 key。这里从 `index.vue` 的 `columns` 块提取列 key（+ preset 列），按同一条规则
 * 对账双语词条：新增列既无 base 兜底又无 `table.user.<key>` 时先红。
 */

function findSeedPath(startDir: string): string {
  let dir = startDir

  while (true) {
    const candidate = resolve(dir, 'apps/server/db/seed/sys_locale.json')
    if (existsSync(candidate)) return candidate

    const parent = dirname(dir)
    if (parent === dir) throw new Error(`sys_locale.json not found from ${startDir}`)
    dir = parent
  }
}

const LANG_ZH = 'a31ee391-d5dc-58e5-9318-decda4f7e62a'
const LANG_EN = 'caf7d119-be81-5a8c-bd5c-fa8a832dbd85'

interface LocaleRow {
  id: string
  lang_id: string
  key: string
  value: string
  created_at: string
  updated_at: string
}

const localeRows = JSON.parse(readFileSync(findSeedPath(process.cwd()), 'utf8')) as LocaleRow[]
const seeded = new Map<string, { zh?: string; en?: string }>()

for (const row of localeRows) {
  if (row.lang_id !== LANG_ZH && row.lang_id !== LANG_EN) continue
  const entry = seeded.get(row.key) ?? {}
  if (row.lang_id === LANG_ZH) entry.zh = row.value
  else entry.en = row.value
  seeded.set(row.key, entry)
}

/** 当前语言下载入的 `app.base.*` key（admin `onLoadMessage` 的口径：`startsWith('app.base')`）。 */
function baseI18nKeys(lang: 'zh' | 'en'): string[] {
  const langId = lang === 'zh' ? LANG_ZH : LANG_EN
  return localeRows
    .filter((row) => row.lang_id === langId && row.key.startsWith('app.base'))
    .map((row) => row.key)
}

const viewSource = readFileSync(resolve(import.meta.dirname, '../index.vue'), 'utf8')
const columnsBlock = viewSource.slice(
  viewSource.indexOf('columns: ['),
  viewSource.indexOf('formProps:'),
)

/** 列 key：`columns` 里的字面量 key + spread 的 preset 列（preset 新增请看 `presetColumns.ts`）。 */
const columnKeys = [
  ...[...columnsBlock.matchAll(/\bkey:\s*'([^']+)'/g)].map((match) => match[1]!),
  WTablePresetStatusColumn.key as string,
  WTablePresetCreatedAtColumn.key as string,
  WTablePresetUpdatedAtColumn.key as string,
]

describe('/system/user 表头文案 key × sys_locale seed（Round13 F3）', () => {
  it('从 index.vue columns 解析出的列 key 与页面一致（解析器不是空集 / 没漏列）', () => {
    expect(columnKeys).toEqual([
      'index',
      'userName',
      'nickName',
      'roles_count',
      'action',
      'status',
      'createdAt',
      'updatedAt',
    ])
  })

  it('每个列 key 在 zh / en 都能解析到已入库词条（base 后缀兜底优先，否则 table.user.<key>）', () => {
    for (const lang of ['zh', 'en'] as const) {
      const baseKeys = baseI18nKeys(lang)
      const uncovered: string[] = []

      for (const key of columnKeys) {
        const baseCovered = baseKeys.some((baseKey) => baseKey.endsWith(key))

        if (baseCovered) {
          // 与运行期一致：命中后缀就走 `t('app.base.<key>')`，这个 key 本身必须存在
          expect(seeded.get(`app.base.${key}`)?.[lang], `app.base.${key} 缺 ${lang}`).toBeTruthy()
          continue
        }

        uncovered.push(key)
        const entry = seeded.get(`table.user.${key}`)
        expect(
          entry?.[lang],
          `table.user.${key} 缺 ${lang} seed —— /system/user 表头会回显原始 key`,
        ).toBeTruthy()
      }

      // 当前只有 roles_count 走 table.user.* 分支（F3 的触发路径）；新增列若也走这条分支，
      // 上面的 table.user.<key> 断言会兜住，并在这里显式暴露该 key 已加入无 base 兜底集合。
      expect(uncovered).toEqual(['roles_count'])
    }
  })

  it('table.user.roles_count：双语值是可读文案（不是原始 key），且两行 id / 时间戳齐全', () => {
    expect(seeded.get('table.user.roles_count')).toEqual({
      zh: '角色数量',
      en: "Role's Count",
    })

    const rows = localeRows.filter((row) => row.key === 'table.user.roles_count')
    expect(rows).toHaveLength(2)
    expect(new Set(rows.map((row) => row.id)).size).toBe(2)
    // 主键不能与「同一 (lang_id, key) 的其它行」冲突（PG uq_locale_lang_key / seed 重复即灌库失败）
    expect(new Set(rows.map((row) => row.lang_id)).size).toBe(2)
    for (const row of rows) {
      expect(row.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
      expect(row.updated_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
    }
  })

  it('seed sys_locale 主键与 (lang_id, key) 全局唯一（重复行会让 db:seed:pg 撞唯一索引）', () => {
    expect(new Set(localeRows.map((row) => row.id)).size).toBe(localeRows.length)
    expect(
      new Set(localeRows.map((row) => `${row.lang_id}|${row.key}`)).size,
      'sys_locale seed 出现重复的 (lang_id, key)',
    ).toBe(localeRows.length)
  })
})
