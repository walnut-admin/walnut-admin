import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { AUTH_CLEANUP_JOB_LIST } from '@walnut-server/const/app/cleanup'
import { describe, expect, it } from 'vitest'
import { AUTH_METRIC_LABELS, AUTH_METRIC_NAMES } from '../metrics.const'

/**
 * 部署监控表达式校验（防死选择器）：
 * - `job` / `instance` / `le` 是 Prometheus 抓取/直方图保留标签，业务指标用 `job`
 *   会被抓取侧重命名为 `exported_job` ⇒ 选择器 `{job="purge..."}` 永远空。
 * - 这里对 deploy/monitoring/alerts.yml + dashboard.json 的所有 `walnut_auth_*` 选择器
 *   做合成标签校验：标签必须在该指标声明集合或保留标签集合内；cleanup 指标不得再用
 *   `job` 匹配清理任务名。
 * - 不依赖 promtool（本机可能没有）；表达式结构断言兜底 dashboard 聚合口径。
 */

function findRepoRoot(): string {
  let current = dirname(import.meta.dirname)
  for (let depth = 0; depth < 10; depth += 1) {
    if (existsSync(join(current, 'deploy/monitoring/alerts.yml'))) return current
    const parent = resolve(current, '..')
    if (parent === current) break
    current = parent
  }
  throw new Error('repo root not found from monitoring-expressions.spec')
}

const REPO_ROOT = findRepoRoot()
const ALERTS_TEXT = readFileSync(join(REPO_ROOT, 'deploy/monitoring/alerts.yml'), 'utf8')
const DASHBOARD_TEXT = readFileSync(join(REPO_ROOT, 'deploy/monitoring/dashboard.json'), 'utf8')

const METRIC_NAME_TO_KEY = new Map<string, keyof typeof AUTH_METRIC_NAMES>(
  Object.entries(AUTH_METRIC_NAMES).map(([key, name]) => [
    name,
    key as keyof typeof AUTH_METRIC_NAMES,
  ]),
)
const KNOWN_METRICS = new Set(METRIC_NAME_TO_KEY.keys())

/** 直方图/汇总在 PromQL 侧可能带 `_bucket` / `_sum` / `_count` 后缀 */
function baseMetricName(name: string): string {
  if (KNOWN_METRICS.has(name)) return name
  for (const suffix of ['_bucket', '_sum', '_count']) {
    if (name.endsWith(suffix)) {
      const base = name.slice(0, -suffix.length)
      if (KNOWN_METRICS.has(base)) return base
    }
  }
  return name
}
const RESERVED_LABELS = new Set(['job', 'instance', 'le'])
const CLEANUP_JOB_SET = new Set<string>(AUTH_CLEANUP_JOB_LIST)

interface SelectorOccurrence {
  metric: string
  labels: Array<{ name: string; value: string }>
  source: string
}

function extractSelectors(text: string, source: string): SelectorOccurrence[] {
  const occurrences: SelectorOccurrence[] = []
  const selectorPattern = /\b(walnut_auth_[a-z0-9_]+)\s*\{([^}]*)\}/g
  for (const match of text.matchAll(selectorPattern)) {
    const metric = match[1]!
    const rawLabels = match[2] ?? ''
    const labels: Array<{ name: string; value: string }> = []
    const matcherPattern = /(\w+)\s*(?:=~|!~|!=|=)\s*"([^"]*)"/g
    for (const matcher of rawLabels.matchAll(matcherPattern)) {
      labels.push({ name: matcher[1]!, value: matcher[2]! })
    }
    occurrences.push({ metric, labels, source })
  }
  return occurrences
}

function extractDashboardExprs(): string[] {
  const parsed = JSON.parse(DASHBOARD_TEXT) as {
    panels?: Array<{ title?: string; targets?: Array<{ expr?: string }> }>
  }
  return (parsed.panels ?? []).flatMap((panel) =>
    (panel.targets ?? []).map((target) => target.expr ?? '').filter((expr) => expr !== ''),
  )
}

interface AlertBlock {
  name: string
  expr: string
  raw: string
}

/** 粗粒度解析 alert 块（支持单行 expr 与 YAML `|` 多行块；只依赖规则文件固定缩进形态） */
function extractAlertBlocks(text: string): AlertBlock[] {
  const blocks: AlertBlock[] = []
  let current: {
    name: string
    exprLines: string[]
    rawLines: string[]
    exprIndent: number
    collecting: boolean
  } | null = null

  const flush = (): void => {
    if (current === null) return
    blocks.push({
      name: current.name,
      expr: current.exprLines.join('\n').trim(),
      raw: current.rawLines.join('\n'),
    })
  }

  for (const line of text.split(/\r?\n/)) {
    const alertMatch = /^[ \t]*- alert:/.exec(line)
    if (alertMatch !== null) {
      flush()
      const name = line.slice(alertMatch[0].length).trim().split(/\s+/)[0] ?? ''
      current = { name, exprLines: [], rawLines: [line], exprIndent: 0, collecting: false }
      continue
    }
    if (current === null) continue

    current.rawLines.push(line)
    if (current.collecting) {
      if (line.trim() === '') {
        current.exprLines.push('')
        continue
      }
      const indent = line.length - line.trimStart().length
      if (indent > current.exprIndent) {
        current.exprLines.push(line.trim())
        continue
      }
      current.collecting = false
    }

    const trimmed = line.trim()
    if (!trimmed.startsWith('expr:')) continue
    const value = trimmed.slice('expr:'.length).trim()
    if (value === '|' || value === '>' || value === '|-' || value === '>-') {
      current.collecting = true
      current.exprIndent = line.length - line.trimStart().length
    } else {
      current.exprLines = [value]
    }
  }

  flush()
  return blocks
}

function annotationLabelRefs(raw: string): string[] {
  return [...raw.matchAll(/\{\{\s*\$labels\.(\w+)\s*\}\}/g)].map((match) => match[1]!)
}

function allMetricNamesIn(text: string): string[] {
  return [...text.matchAll(/\b(walnut_[a-z0-9_]+)\b/g)].map((match) => match[1]!)
}

describe('deploy/monitoring：指标选择器与标签合法性', () => {
  it('告警与仪表盘引用的指标名都在 metrics.const 真源里', () => {
    const names = [...allMetricNamesIn(ALERTS_TEXT), ...allMetricNamesIn(DASHBOARD_TEXT)]
    expect(names.length).toBeGreaterThan(0)
    for (const name of names) {
      const base = baseMetricName(name)
      expect(KNOWN_METRICS.has(base), `未知指标名（可能是拼写错误 / 已改名）: ${name}`).toBe(true)
    }
  })

  it('所有选择器标签都声明在指标标签集合或保留标签内', () => {
    const selectors = [
      ...extractSelectors(ALERTS_TEXT, 'alerts.yml'),
      ...extractSelectors(DASHBOARD_TEXT, 'dashboard.json'),
    ]
    expect(selectors.length).toBeGreaterThan(0)

    for (const selector of selectors) {
      const key = METRIC_NAME_TO_KEY.get(baseMetricName(selector.metric))
      expect(key, `未知指标: ${selector.metric}`).toBeDefined()
      const declared = new Set<string>(AUTH_METRIC_LABELS[key!])
      for (const label of selector.labels) {
        const allowed = declared.has(label.name) || RESERVED_LABELS.has(label.name)
        expect(
          allowed,
          `${selector.source}: ${selector.metric}{${label.name}=...} 的标签未声明（声明=${[...declared].join(',')}）`,
        ).toBe(true)
      }
    }
  })

  it('cleanup 指标不使用 job 标签匹配清理任务名（死选择器）', () => {
    const selectors = [
      ...extractSelectors(ALERTS_TEXT, 'alerts.yml'),
      ...extractSelectors(DASHBOARD_TEXT, 'dashboard.json'),
    ]
    for (const selector of selectors) {
      const key = METRIC_NAME_TO_KEY.get(baseMetricName(selector.metric))
      if (key === undefined) continue
      const declared = AUTH_METRIC_LABELS[key]
      if (!declared.includes('cleanup_job')) continue
      for (const label of selector.labels) {
        const dead =
          label.name === 'job' &&
          (label.value === 'walnut-auth' || CLEANUP_JOB_SET.has(label.value))
        expect(
          dead,
          `${selector.source}: ${selector.metric} 用 job=${label.value} 选清理任务（应使用 cleanup_job）`,
        ).toBe(false)
      }
    }
  })

  it('清理告警按 cleanup_job 分组/过滤，且包含逐任务语义', () => {
    expect(ALERTS_TEXT).toContain('by (cleanup_job)')
    expect(ALERTS_TEXT).toContain('cleanup_job="purgeExpiredRefreshTokens"')
    // 不能退回裸 `job="<清理任务名>"`（排除 cleanup_job 后缀子串）
    expect(ALERTS_TEXT).not.toMatch(/(?:^|\W)job="purgeExpiredRefreshTokens"/)
  })

  it('dashboard 活跃会话总数按 realm/client_type 聚合后求和（不丢桶）', () => {
    const exprs = extractDashboardExprs()
    expect(exprs).toContain(
      'sum by (job) (max by (job, realm, client_type) (walnut_auth_sessions_active))',
    )
    for (const expr of exprs) {
      expect(expr).not.toBe('sum(max by (job) (walnut_auth_sessions_active))')
    }
  })

  it('worker 心跳有存活/缺失告警覆盖', () => {
    expect(ALERTS_TEXT).toContain('walnut_auth_worker_heartbeat_timestamp_seconds')
    expect(ALERTS_TEXT).toContain('WalnutAuthWorkerHeartbeatStale')
    expect(ALERTS_TEXT).toContain('WalnutAuthWorkerHeartbeatMissing')
  })

  it('worker 心跳告警逐 series 保留 worker_instance/role 标签（禁止丢标签聚合）', () => {
    const metric = 'walnut_auth_worker_heartbeat_timestamp_seconds'
    const alerts = extractAlertBlocks(ALERTS_TEXT)
    const byName = new Map(alerts.map((alert) => [alert.name, alert]))
    const missing = byName.get('WalnutAuthWorkerHeartbeatMissing')
    const stale = byName.get('WalnutAuthWorkerHeartbeatStale')

    expect(missing, '缺 WalnutAuthWorkerHeartbeatMissing 告警').toBeDefined()
    expect(stale, '缺 WalnutAuthWorkerHeartbeatStale 告警').toBeDefined()
    expect(missing?.expr).toMatch(new RegExp(`absent\\(\\s*${metric}\\s*\\)`))
    // stale 必须逐 series 计算（保留 worker_instance/role），不得用会丢标签/掩盖陈旧实例的 max(...)
    expect(stale?.expr).toBe(`time() - ${metric} > 90`)
    expect(stale?.expr).not.toMatch(new RegExp(`\\b(?:max|min|avg|sum|count)\\s*\\(\\s*${metric}`))

    const declaredLabels = new Set<string>(AUTH_METRIC_LABELS.workerHeartbeat)
    const heartbeatAlerts = alerts.filter((alert) => alert.expr.includes(metric))
    expect(heartbeatAlerts.length).toBeGreaterThanOrEqual(2)

    for (const alert of heartbeatAlerts) {
      // 任何直接套在心跳指标上的聚合都必须 by (worker_instance, role) —— 否则丢标签/掩盖陈旧实例
      const aggregation = new RegExp(
        `\\b(max|min|avg|sum|count)(?:\\s+by\\s*\\(([^)]*)\\))?\\s*\\(\\s*${metric}\\b`,
      ).exec(alert.expr)
      if (aggregation !== null) {
        const groupLabels = (aggregation[2] ?? '')
          .split(',')
          .map((label) => label.trim())
          .filter((label) => label !== '')
        expect(
          groupLabels,
          `${alert.name} 对心跳指标做了丢标签聚合（必须按 worker_instance, role 分组）`,
        ).toEqual(expect.arrayContaining(['worker_instance', 'role']))
      }

      // 注解引用的 labels 必须是该指标声明的标签（避免聚合后注解渲染为空）
      for (const ref of annotationLabelRefs(alert.raw)) {
        expect(
          declaredLabels.has(ref) || RESERVED_LABELS.has(ref),
          `${alert.name} 注解引用未声明/未保留的标签 $labels.${ref}`,
        ).toBe(true)
      }
    }

    // stale 注解明确按实例/角色定位（修复 max 聚合后 label 丢失）
    expect(annotationLabelRefs(stale?.raw ?? '')).toEqual(
      expect.arrayContaining(['worker_instance', 'role']),
    )
    expect(missing !== undefined).toBe(true)
  })
})
