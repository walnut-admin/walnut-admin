import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Locale } from '@walnut/contract/i18n'
import { describe, expect, it } from 'vitest'
import { SERVER_ROOT } from './module-graph'

/**
 * `sys_lang.lang` 的封闭值集（C10-2 / D9）在 migration 里有一份**必然**存在的副本：
 * migration 经 Node 原生类型剥离按 ESM 加载，拿不到 `@walnut/contract` 的 workspace
 * 别名，只能把 contract `Locale` 的值逐字抄进 `LOCALE_VALUES`。
 *
 * 复制是必然的，**漂移不是**：这条 spec 读 migration 源码，把副本与 contract `Locale`
 * 做全等比对 —— 未来扩 Locale（如加 ja_JP）时会在这里红，提醒同步该副本，或明确改为
 * 由后续迁移（新约束 / DROP+ADD）承接本值集。
 */
const MIGRATION_FILE = 'apps/api/migrations/1793420000000-SysLangLocaleCheck.ts'

describe('sys_lang.lang（C10-2）：migration 值集副本 ≡ contract Locale', () => {
  const source = readFileSync(resolve(SERVER_ROOT, MIGRATION_FILE), 'utf8')

  it('migration 的 LOCALE_VALUES 副本 ≡ contract Locale，且该副本确实是 CHECK 的值源', () => {
    const literal = /const LOCALE_VALUES\s*=\s*\[([^\]]*)\]/.exec(source)
    if (!literal) throw new Error(`${MIGRATION_FILE} 里找不到 LOCALE_VALUES 字面量`)

    const [, rawValues = ''] = literal
    const migrationValues = [
      ...new Set((rawValues.match(/'[^']*'/g) ?? []).map((v) => v.slice(1, -1))),
    ]

    expect(
      migrationValues.sort(),
      'migration 的 LOCALE_VALUES 副本与 contract Locale 不一致：扩 Locale 时同步该副本，或由后续迁移承接值集',
    ).toEqual([...new Set(Object.values(Locale))].sort())

    // 副本若是死常量（CHECK 改成了别的字面量），上面的比对仍会假绿 —— 钉一下它确实进 CHECK。
    expect(source, 'LOCALE_VALUES 未被 ck_sys_lang_lang 的 CHECK 使用').toContain(
      'CHECK (lang IN (${LOCALE_VALUES.map',
    )
  })
})
