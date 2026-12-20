import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { ALL_ERROR_CODES, SESSION_END_NOTICES } from '@walnut/error-presentation'
import { describe, expect, it } from 'vitest'
import { resolveAdminError } from '@/utils/http/business/error-presentation'

/**
 * 错误码 UI 文案 key × server seed `sys_locale.json` 对账。
 *
 * - `/not-allowed` 的 `type` 来自 resolver 的 `notAllowedType`，页面用 `app.base.<type>` 展示原因：
 *   `userAgent` / `riskTooHigh` / `tooManyRequests` / `capjsTokenInvalid` 4 个 key 本轮补齐
 *   （此前会回显原始 key）；全部 11 个 type 都必须 zh+en 有词条。
 * - 新设备页（40606/40607）、40118 复用锁屏页的专属文案、16 个 session-end reason 的 banner
 *   文案：resolver 的 copy key 必须已入 seed（zh+en），页面才能优先走 `t(key)` 而非中文 fallback。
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
  lang_id: string
  key: string
  value: string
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

function expectSeeded(key: string, label = key): void {
  const entry = seeded.get(key)
  expect(entry?.zh, `${label}: ${key} 缺中文 seed`).toBeTruthy()
  expect(entry?.en, `${label}: ${key} 缺英文 seed`).toBeTruthy()
}

describe('错误码 UI 文案 key × sys_locale seed', () => {
  it('not-allowed 的 11 个 type 全部有 app.base.<type> 双语词条（含本轮补齐的 4 个）', () => {
    const resolvedTypes = new Set<string>()
    for (const code of ALL_ERROR_CODES) {
      const resolution = resolveAdminError(code)
      if (resolution.page === 'not-allowed' && resolution.notAllowedType !== undefined) {
        resolvedTypes.add(resolution.notAllowedType)
      }
    }
    // 新集中表现算出的 not-allowed type（40606/40607 已改设备页；40666 死码 log-only）。
    expect([...resolvedTypes].sort()).toEqual(
      [
        'browser',
        'capjsTokenInvalid',
        'device',
        'ip',
        'notAllowed',
        'os',
        'tooManyRequests',
        'userAgent',
      ].sort(),
    )
    // 旧链接 / 演练兼容仍可能带这三个 type：deviceLocked/deviceBanned 重定向设备页，
    // riskTooHigh 是 40666 旧映射（死码）—— 词条一并保留，避免任何入口回显原始 key。
    const types = new Set<string>([...resolvedTypes, 'deviceLocked', 'deviceBanned', 'riskTooHigh'])
    expect(types.size).toBe(11)
    for (const type of types) expectSeeded(`app.base.${type}`, `not-allowed type=${type}`)

    // 4 个旧缺失 key 的中文必须是可读文案（不是 key / 空串）。
    for (const [type, expected] of [
      ['userAgent', '客户端标识不受支持'],
      ['riskTooHigh', '风险等级过高'],
      ['tooManyRequests', '请求过于频繁'],
      ['capjsTokenInvalid', '人机验证失败'],
    ] as const) {
      expect(seeded.get(`app.base.${type}`)?.zh, type).toBe(expected)
    }
  })

  it('设备页 / 40118 / 重检按钮 文案 key 已入 seed（zh+en）', () => {
    expectSeeded('app.base.recheckDevice')
    for (const code of [40606, 40607, 40118]) {
      const resolution = resolveAdminError(code)
      for (const key of [resolution.copy.titleKey, resolution.copy.messageKey]) {
        expect(key, `code ${code} copy key`).toBeTruthy()
        expectSeeded(key as string, `code ${code}`)
      }
    }
    expect(resolveAdminError(40606).copy.titleKey).toBe('errors.deviceLocked.title')
    expect(resolveAdminError(40607).copy.titleKey).toBe('errors.deviceBlocked.title')
    expect(resolveAdminError(40118).copy.titleKey).toBe('errors.accountLocked.web.title')
  })

  it('16 个 session-end reason 的 title/message key 已入 seed（zh+en，且中文与 resolver fallback 一致）', () => {
    const notices = Object.values(SESSION_END_NOTICES)
    expect(notices).toHaveLength(16)
    for (const notice of notices) {
      expectSeeded(notice.titleKey, `sessionEnd ${notice.reason}`)
      expectSeeded(notice.messageKey, `sessionEnd ${notice.reason}`)
      expect(seeded.get(notice.titleKey)?.zh, notice.titleKey).toBe(notice.fallbackTitle)
      expect(seeded.get(notice.messageKey)?.zh, notice.messageKey).toBe(notice.fallback)
    }
  })
})
