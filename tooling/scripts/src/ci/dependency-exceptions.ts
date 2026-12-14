/**
 * 依赖安全例外登记的解析与校验（根目录 `dependency-exceptions.yaml` 是唯一真源）。
 *
 * 它取代了旧的 `pnpm-workspace.yaml#audit.ignore`（大段 GHSA 哈希 + 注释块）：结构化字段
 * （criteria / packages / owner / review-by / reason / advisories）让审计门禁、OSV 投影与
 * auto-triage 规则投影都从同一处机械消费，解析器对格式做严格校验（坏文件直接抛，
 * 不会静默退化成空集把门禁变绿）。
 */

import fs from 'node:fs'
import path from 'node:path'
import { parse as parseYaml } from 'yaml'
import { REPO_ROOT } from '../lib/repo-root.ts'

/** 例外登记文件（仓库根相对） */
export const DEPENDENCY_EXCEPTIONS_FILE = 'dependency-exceptions.yaml'

/** 允许的判据取值：① 仅 docs 站 / ② 仅构建期 / ③ 装了不加载 */
export const EXCEPTION_CRITERIA = ['docs-only', 'build-only', 'not-loaded'] as const
export type ExceptionCriterion = (typeof EXCEPTION_CRITERIA)[number]

/** GHSA 形态（大小写敏感的小写字母 / 数字，三段四字符） */
export const GHSA_PATTERN = /^GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/

/** 30 天内到期提醒窗口（天） */
export const REVIEW_DUE_SOON_DAYS = 30

export interface ExceptionGroup {
  id: string
  title: string
  criteria: ExceptionCriterion[]
  packages: string[]
  owner: string
  reviewBy: string
  reason: string
  advisories: string[]
}

/** 扁平化的例外条目：每个 GHSA 一条，带上所属分组的元数据 */
export interface ExceptionEntry {
  ghsa: string
  groupId: string
  groupTitle: string
  criteria: ExceptionCriterion[]
  packages: string[]
  owner: string
  reviewBy: string
  reason: string
}

function asRecord(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`${what} 不是对象`)
  }
  return value as Record<string, unknown>
}

function requireString(value: unknown, what: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new TypeError(`${what} 必须是非空字符串（实际：${JSON.stringify(value)}）`)
  }
  return value
}

function requireStringArray(value: unknown, what: string): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new TypeError(`${what} 必须是非空字符串数组（实际：${JSON.stringify(value)}）`)
  }
  return value.map((item, index) => requireString(item, `${what}[${index}]`))
}

/** 严格解析真实存在的 `YYYY-MM-DD`（拒绝 2 月 30 日、缺零等写法） */
export function isStrictIsoDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (match === null) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const check = new Date(Date.UTC(year, month - 1, day))
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  )
}

function requireDate(value: unknown, what: string): string {
  const date = requireString(value, what)
  if (!isStrictIsoDate(date)) {
    throw new TypeError(`${what} 不是真实存在的 YYYY-MM-DD 日期：${JSON.stringify(date)}`)
  }
  return date
}

function parseCriteria(value: unknown, what: string): ExceptionCriterion[] {
  const raw = requireStringArray(value, what)
  for (const item of raw) {
    if (!(EXCEPTION_CRITERIA as readonly string[]).includes(item)) {
      throw new TypeError(
        `${what} 含非法判据：${JSON.stringify(item)}（允许：${EXCEPTION_CRITERIA.join(' / ')}）`,
      )
    }
  }
  return raw as ExceptionCriterion[]
}

function parseGroups(doc: unknown): ExceptionGroup[] {
  const root = asRecord(doc, `${DEPENDENCY_EXCEPTIONS_FILE} 顶层`)
  if (root.version !== 1) {
    throw new TypeError(
      `${DEPENDENCY_EXCEPTIONS_FILE} 的 version 必须是 1（实际：${JSON.stringify(root.version)}）`,
    )
  }
  if (!Array.isArray(root.groups) || root.groups.length === 0) {
    throw new TypeError(`${DEPENDENCY_EXCEPTIONS_FILE} 的 groups 必须是非空数组`)
  }
  const seenIds = new Set<string>()
  return root.groups.map((rawGroup, index) => {
    const what = `groups[${index}]`
    const group = asRecord(rawGroup, what)
    const id = requireString(group.id, `${what}.id`)
    if (seenIds.has(id)) throw new TypeError(`例外分组 id 重复：${id}`)
    seenIds.add(id)
    const title = requireString(group.title, `${what}.title`)
    const criteria = parseCriteria(group.criteria, `${what}.criteria`)
    const packages =
      group.packages === undefined ? [] : requireStringArray(group.packages, `${what}.packages`)
    const owner = requireString(group.owner, `${what}.owner`)
    if (!owner.startsWith('@') || owner.length <= 1) {
      throw new TypeError(`${what}.owner 必须以 @ 开头（实际：${JSON.stringify(owner)}）`)
    }
    const reviewBy = requireDate(group['review-by'], `${what}.review-by`)
    const reason = requireString(group.reason, `${what}.reason`)
    const advisories = requireStringArray(group.advisories, `${what}.advisories`)
    for (const [advisoryIndex, advisory] of advisories.entries()) {
      if (!GHSA_PATTERN.test(advisory)) {
        throw new TypeError(
          `${what}.advisories[${advisoryIndex}] 不是合法 GHSA id：${JSON.stringify(advisory)}`,
        )
      }
    }
    return { id, title, criteria, packages, owner, reviewBy, reason, advisories }
  })
}

/** 严格解析例外登记文本，返回按分组顺序 / advisories 顺序扁平化的条目（GHSA 全文件唯一） */
export function parseDependencyExceptions(text: string): ExceptionEntry[] {
  let doc: unknown
  try {
    doc = parseYaml(text)
  } catch (error) {
    throw new TypeError(
      `${DEPENDENCY_EXCEPTIONS_FILE} 不是合法 YAML：${error instanceof Error ? error.message : error}`,
    )
  }
  const groups = parseGroups(doc)
  const seenAdvisories = new Set<string>()
  const entries: ExceptionEntry[] = []
  for (const group of groups) {
    for (const advisory of group.advisories) {
      if (seenAdvisories.has(advisory)) {
        throw new TypeError(`例外登记的 GHSA 重复：${advisory}（分组 ${group.id}）`)
      }
      seenAdvisories.add(advisory)
      entries.push({
        ghsa: advisory,
        groupId: group.id,
        groupTitle: group.title,
        criteria: [...group.criteria],
        packages: [...group.packages],
        owner: group.owner,
        reviewBy: group.reviewBy,
        reason: group.reason,
      })
    }
  }
  return entries
}

/** 从仓库根读取并解析例外登记（文件缺失 / 格式非法直接抛） */
export function readDependencyExceptions(): ExceptionEntry[] {
  const file = path.join(REPO_ROOT, DEPENDENCY_EXCEPTIONS_FILE)
  return parseDependencyExceptions(fs.readFileSync(file, 'utf8'))
}

/** 取全部登记 GHSA（去重、保持原顺序） */
export function extractExceptionGhsas(entries: readonly ExceptionEntry[]): string[] {
  return [...new Set(entries.map((entry) => entry.ghsa))]
}

/**
 * 校验复核到期：`reviewBy < today` 为 overdue；`today ≤ reviewBy ≤ today + 30` 为 dueSoon。
 *
 * 纯函数：不读时钟，`today` 由调用方传入（YYYY-MM-DD）；按 GHSA 去重。
 */
export function reviewDueReport(
  entries: readonly ExceptionEntry[],
  today: string,
): { overdue: ExceptionEntry[]; dueSoon: ExceptionEntry[] } {
  const dueUntil = isoDateAfterDays(today, REVIEW_DUE_SOON_DAYS)
  const seen = new Set<string>()
  const overdue: ExceptionEntry[] = []
  const dueSoon: ExceptionEntry[] = []
  for (const entry of entries) {
    if (seen.has(entry.ghsa)) continue
    seen.add(entry.ghsa)
    if (entry.reviewBy < today) overdue.push(entry)
    else if (entry.reviewBy <= dueUntil) dueSoon.push(entry)
  }
  return { overdue, dueSoon }
}

/** 生成日 + N 天（纯日期运算；拒绝不存在的日期，避免 2 月 30 日静默滚成 3 月 2 日） */
export function isoDateAfterDays(date: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  if (match === null) throw new TypeError(`日期必须是 YYYY-MM-DD：${JSON.stringify(date)}`)
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const base = Date.UTC(year, month - 1, day)
  const check = new Date(base)
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    throw new TypeError(`不是真实存在的日期：${date}`)
  }
  return new Date(base + days * 86_400_000).toISOString().slice(0, 10)
}

/** 今天的 UTC 日期（`YYYY-MM-DD`）；配置生成只认日期，不写时刻 */
export function todayIsoDate(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10)
}
