/**
 * 由 `@walnut/error-presentation` resolver 现算「90 码 × 三套端」行为矩阵（不手抄表）。
 * 运行：`node_modules/.bin/jiti.cmd apps/e2e/scripts/round13-media/generate-error-matrix.ts`
 * 产物：`apps/docs/src/zh-CN/content/errors/matrix.md` + 本目录 artifacts 的 error-matrix.json。
 * LINK: apps/docs/src/zh-CN/content/errors/index.md
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  ALL_ERROR_CODES,
  ERROR_PRESENTATION_BASE,
  ERROR_PRESENTATION_OVERRIDES,
  resolveErrorPresentation,
  validateErrorPresentation,
} from '@walnut/error-presentation'

type Surface = 'web' | 'miniapp' | 'mobile'

const OUT_JSON = path.resolve(
  'verification-artifacts/2026-12-22-round13/media/artifacts/error-matrix.json',
)
const OUT_MD = path.resolve('apps/docs/src/zh-CN/content/errors/matrix.md')

const SURFACES: Surface[] = ['web', 'miniapp', 'mobile']

function pageLabel(surface: Surface, page: string | undefined, type?: string): string {
  if (page === undefined) return ''
  const web: Record<string, string> = {
    login: '/auth（登录页 banner）',
    'not-allowed': `/not-allowed?type=${type ?? 'notAllowed'}`,
    'mfa-required': '/mfa-required',
    'mfa-verified': '/mfa-verified',
    'account-locked': '/lock（AccountLockBanner）',
    'device-blocked': '/device-blocked',
    'device-locked': '/device-locked',
    'sign-recovery': '签名恢复流程',
    'step-up': 'VerifyAuth 弹窗',
  }
  const miniapp: Record<string, string> = {
    login: '登录页 banner',
    'mfa-required': '/pages/mfa/index?redirect=',
    'mfa-verified': '登录页 MFA 步骤',
    'account-locked': 'pages/account-locked',
    'device-blocked': 'pages/device-blocked',
    'device-locked': 'pages/device-locked',
    'sign-recovery': 'pages/sign-recovery',
    'step-up': 'pages/step-up',
  }
  const mobile: Record<string, string> = {
    login: '登录页 banner',
    'mfa-required': '/login?step=mfa',
    'mfa-verified': '登录页 MFA 步骤',
    'account-locked': '/account-locked',
    'device-blocked': '/device-blocked',
    'device-locked': '/device-locked',
    'sign-recovery': '/sign-recovery',
    'step-up': '/step-up',
  }
  const table = surface === 'web' ? web : surface === 'miniapp' ? miniapp : mobile
  return table[page] ?? page
}

/** 端行为摘要（人读）：主呈现 + 落点 + 动作/tag 的少量补充 */
function behaviorCell(surface: Surface, res: ReturnType<typeof resolveErrorPresentation>): string {
  const extras: string[] = []
  const page = pageLabel(surface, res.page, res.notAllowedType)
  if (res.ui === 'page') {
    extras.push(`\`${page || res.page || 'page'}\``)
    if (res.page === 'login') extras.push('回登录页')
  } else if (res.ui === 'modal') {
    if (res.code === 40116) extras.push('CAP 交互弹窗（cap-widget）')
    else if (res.code === 40117) extras.push('回退交互 CAP 弹窗')
    else if (res.page === 'step-up') extras.push('VerifyAuth 弹窗')
    else extras.push(`\`${page || 'dialog'}\``)
  } else if (res.ui === 'toast') extras.push('toast')
  else if (res.ui === 'inline') extras.push('页内 inline')
  else if (res.ui === 'console') extras.push('仅 console')
  else extras.push('静默')
  if (res.tags.includes('session-ended')) extras.push('终态')
  if (res.tags.includes('step-up')) extras.push('step-up')
  if (res.tags.includes('sign-recovery')) extras.push('sign-recovery')
  if (res.tags.includes('mfa-required')) extras.push('MFA 落点')
  if (res.tags.includes('rate-limited') || res.tags.includes('retry-after')) extras.push('限流')
  return extras.join(' · ')
}

const validation = validateErrorPresentation()
const stats = validation.stats

interface Row {
  code: number
  meaning: string
  group: string
  evidence: string
  locked: boolean
  surfaces: Record<Surface, Record<string, unknown>>
}

const rows: Row[] = []
for (const code of ALL_ERROR_CODES) {
  const base = ERROR_PRESENTATION_BASE[code]
  if (base === undefined) throw new Error(`BASE missing for ${code}`)
  const meaning = base.copy?.fallbackMessage ?? base.copy?.fallbackTitle ?? ''
  const surfaces = {} as Row['surfaces']
  for (const surface of SURFACES) {
    const res = resolveErrorPresentation({ code, surface })
    surfaces[surface] = {
      ui: res.ui,
      page: res.page ?? null,
      notAllowedType: res.notAllowedType ?? null,
      actions: res.actions,
      tags: res.tags,
      severity: res.severity,
      copyMessageKey: res.copy.messageKey ?? null,
      copyFallback: res.copy.fallbackMessage ?? null,
      behavior: behaviorCell(surface, res),
    }
  }
  rows.push({
    code,
    meaning,
    group: base.group,
    evidence: base.evidence,
    locked: base.locked === true,
    surfaces,
  })
}

// 关键变体（用真实 context 走 resolver，不手抄）
const variantContexts: Array<{ code: number; label: string; context: Record<string, unknown> }> = [
  {
    code: 40102,
    label: 'meta.revokeReason=updatePass',
    context: { meta: { revokeReason: 'updatePass' } },
  },
  {
    code: 40102,
    label: 'meta.revokeReason=deviceBanned',
    context: { meta: { revokeReason: 'deviceBanned' } },
  },
  { code: 40102, label: 'meta.revokeReason=rotate', context: { meta: { revokeReason: 'rotate' } } },
  { code: 40117, label: "stage='cap-refresh-failed'", context: { stage: 'cap-refresh-failed' } },
  { code: 40119, label: 'meta.challengeId 非空', context: { meta: { challengeId: 'ch_media' } } },
  {
    code: 40127,
    label: "meta.reason='rotation_in_progress'",
    context: { meta: { reason: 'rotation_in_progress' } },
  },
  { code: 40099, label: "stage='response-signature'", context: { stage: 'response-signature' } },
]
const variantRows = variantContexts.map(({ code, label, context }) => {
  const cells: Record<string, string> = {}
  for (const surface of SURFACES) {
    const res = resolveErrorPresentation({ code, surface, context })
    cells[surface] = behaviorCell(surface, res)
  }
  return { code, label, cells }
})

const evidenceNote = (row: Row): string => {
  if (row.evidence === 'drill-only') return 'drill-only（不伪造 UI）'
  if (row.evidence === 'reserved') return 'reserved'
  return 'production'
}

const md: string[] = []
md.push('---')
md.push('docType: error-code')
md.push('owner: auth')
md.push('---')
md.push('')
md.push('# 错误码 × 三套端行为矩阵')
md.push('')
md.push(
  '> **定位**：90 个 contract 码在 Web+Desktop / miniapp / mobile 上的**默认**用户侧表现（由 `@walnut/error-presentation` resolver 现算，不手抄）。',
)
md.push(
  '> **更新方式**：改表后重跑 `node_modules/.bin/jiti.cmd apps/e2e/scripts/round13-media/generate-error-matrix.ts` 重新生成本页。',
)
md.push(
  '> **变体**（`meta` / `stage`）见本页末尾；证据影像见 [错误码影像归档](/content/errors/evidence)；策略分层见 [错误码总览](/content/errors/)。',
)
md.push('')
md.push('## 读法')
md.push('')
md.push(
  '- **UI 形态**：`toast` / `inline`（页内）/ `modal`（弹层）/ `page`（路由或独立页）/ `none`（静默，仅逻辑）/ `console`（仅日志）。Web+Desktop 共用 `web` surface。',
)
md.push(
  '- **默认 context** = 普通响应（无 `meta` / `stage`）：`40102` 默认落登录页；`40119` 默认 silent（**带 `challengeId` 才弹 VerifyAuth / 进 step-up 页**，见变体）；`40117` 默认 silent（`stage=cap-refresh-failed` 时 Web 重弹 CAP）。',
)
md.push(
  '- **`locked` 列**：语义锁定码（端 override 不可改页面/标签/语义动作）；**证据**列 `drill-only` = 无生产 throw，只能 ErrorMap 演练，**不伪造 UI**。',
)
md.push('')
md.push('## 汇总（`validateErrorPresentation().stats` 实测）')
md.push('')
md.push('| 维度 | 读数 |')
md.push('| --- | --- |')
md.push(`| 总码 / BASE | ${stats.totalCodes ?? rows.length} / ${rows.length}（含 20000 SUCCESS） |`)
md.push(
  `| evidence | production ${rows.filter((r) => r.evidence === 'production').length} · drill-only ${rows.filter((r) => r.evidence === 'drill-only').length} |`,
)
const lockedCodes = rows.filter((r) => r.locked).map((r) => r.code)
md.push(`| 语义锁定（${lockedCodes.length}） | ${lockedCodes.map((c) => `\`${c}\``).join('、')} |`)
md.push(`| 三端 override | ${ERROR_PRESENTATION_OVERRIDES.length} 条 |`)
const webUi = new Map<string, number>()
const nativeUi = new Map<string, number>()
for (const row of rows) {
  const w = String(row.surfaces.web.ui)
  webUi.set(w, (webUi.get(w) ?? 0) + 1)
  const n = String(row.surfaces.miniapp.ui)
  nativeUi.set(n, (nativeUi.get(n) ?? 0) + 1)
}
md.push(`| Web ui 分布 | ${[...webUi.entries()].map(([k, v]) => `${k} ${v}`).join(' · ')} |`)
md.push(
  `| native（miniapp=mobile）ui 分布 | ${[...nativeUi.entries()].map(([k, v]) => `${k} ${v}`).join(' · ')} |`,
)
md.push('')
md.push(
  '> `40116`（CAP 弹窗）在 Web 是 modal、native 是 silent（自动求解）；`40119` 默认 silent，带 `challengeId` 时 Web=modal / native=page；`40117` 默认 silent，Web `cap-refresh-failed` 变体=modal。',
)
md.push('')
md.push('## 全量矩阵（90 码）')
md.push('')
md.push('<!-- doc-norm: history-ok reason="resolver fallback 文案含「本次登录」，非历史叙述" -->')
md.push('| 码 | 语义（resolver fallback） | 分组 | Web+Desktop | miniapp | mobile | 证据 | 锁定 |')
md.push('| --- | --- | --- | --- | --- | --- | --- | --- |')
for (const row of rows) {
  const cell = (s: Surface): string =>
    `${behaviorCell(s, resolveErrorPresentation({ code: row.code, surface: s }))}`.replaceAll(
      '|',
      '\\|',
    )
  md.push(
    `| \`${row.code}\` | ${row.meaning.replaceAll('|', '\\|')} | ${row.group} | ${cell('web')} | ${cell('miniapp')} | ${cell('mobile')} | ${evidenceNote(row)} | ${row.locked ? '是' : ''} |`,
  )
}
md.push('')
md.push('## 关键变体（meta / stage；默认行不体现）')
md.push('')
md.push('| 码 | context | Web+Desktop | miniapp | mobile |')
md.push('| --- | --- | --- | --- | --- |')
for (const v of variantRows) {
  md.push(
    `| \`${v.code}\` | ${v.label} | ${v.cells.web} | ${v.cells.miniapp} | ${v.cells.mobile} |`,
  )
}
md.push('')
md.push(
  '> **v3-only 语义**：`40112` 只由 `X-Sign-Version` 缺失 / `2` / 未知触发（v2 请求签已删）；`40113` 为 v3 时间窗越界；`40125`（缺会话 key → `sessionKeyHeal`）、`40126`（信封 / 签名 / nonce 无效 → 只重签）、`40113` 为静默自愈；`40127` 终态重登；`40128` 按 business 报错；`40129` 仅保留枚举 / **reserved（不再 emit；`X-Sign-Version: 2` 头实测 → `40112`）**，行内文案仅保留回退。见 [影像归档 · 后续⑧](/content/errors/evidence#web-v3)。',
)
md.push('')
md.push('## 与 `@walnut/request` 的分工')
md.push('')
md.push(
  '- **动作 / 预算 / 终态判定**（refresh、重试、清态、登出）归 `@walnut/request`；本表只描述**用户侧看到什么**；`retry` / `refresh` 是手动入口，不自动重试。',
)
md.push(
  '- **`onSessionExpired` 的 16 个 reason 文案**由 `describeSessionEndNotice` 唯一映射（`rotate` 不展示；`deviceBanned` 走设备页）；见 [40102 会话终止原因](/content/flows/auth-interactions#session-end)。',
)
md.push(
  '- 新增 / 修改一个码：按 `packages/business/error-presentation/README.md` §7 的步骤改 BASE / override + 测试；本页重跑生成器即可。',
)
md.push('')
md.push('## 相关')
md.push('')
md.push(
  '[错误码总览](/content/errors/) ｜ [错误码影像归档](/content/errors/evidence) ｜ [40102 / 40117 / 40119 关键交互](/content/flows/auth-interactions) ｜ [设备禁用 / 锁定流程](/content/flows/device-banned) ｜ [登录认证全流程](/content/flows/auth-login)',
)
md.push('')

mkdirSync(path.dirname(OUT_JSON), { recursive: true })
writeFileSync(
  OUT_JSON,
  `${JSON.stringify(
    {
      schema: 'round13-error-matrix-v1',
      generatedBy: 'apps/e2e/scripts/round13-media/generate-error-matrix.ts',
      source: '@walnut/error-presentation resolver',
      stats: {
        codes: rows.length,
        production: rows.filter((r) => r.evidence === 'production').length,
        drillOnly: rows.filter((r) => r.evidence === 'drill-only').length,
        locked: lockedCodes,
        overrides: ERROR_PRESENTATION_OVERRIDES.length,
        webUi: Object.fromEntries(webUi),
        nativeUi: Object.fromEntries(nativeUi),
      },
      rows,
      variants: variantRows,
    },
    null,
    2,
  )}\n`,
)
mkdirSync(path.dirname(OUT_MD), { recursive: true })
writeFileSync(OUT_MD, md.join('\n'))
console.log(`[round13-media] wrote ${OUT_JSON}`)
console.log(`[round13-media] wrote ${OUT_MD}`)
console.log(
  `[round13-media] codes=${rows.length} webUi=${JSON.stringify(Object.fromEntries(webUi))}`,
)
