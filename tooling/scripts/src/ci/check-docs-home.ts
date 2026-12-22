/**
 * 文档站「单一真源」门禁：`apps/docs/` 之外的 Markdown 必须能归入白名单
 * （政策见 `apps/docs/src/zh-CN/content/monorepo/markdown-source-of-truth.md`）。
 *   - 豁免（exempt）：AGENTS / CHANGELOG / vendor / skills / changeset / 仓库入口 / 包 README；
 *   - 待迁移（pending）：仍是工程文档但暂留原处的显式清单（只减不增）；
 *   - 违规（violation）：其余 docs 站外的 Markdown —— 新文档必须写进文档站。
 * 只挡「第二个文档家」：内容真假、死链与引用另由 build:docs / lint:docs-refs 负责。
 */

import fs from 'node:fs'
import path from 'node:path'
import { PreconditionError, ViolationError } from '../lib/errors.ts'
import { lsFilesWithUntracked } from '../lib/git.ts'
import { err, line, lineErr, out } from '../lib/log.ts'
import { REPO_ROOT } from '../lib/repo-root.ts'

/** 文档站根（目录，含 `src/` 与 `public/`）：此目录下的 Markdown 视为在「文档之家」内。 */
export const DOCS_HOME_PREFIX = 'apps/docs/'

export interface ExemptRule {
  id: string
  label: string
  reason: string
  test: (relPath: string) => boolean
}

const isRootEntry = (relPath: string): boolean =>
  relPath === 'README.md' || relPath === 'CONTEXT.md' || relPath === 'TODO.md'

/** 包 / 模块级 README：随包发布的局部 API / 使用契约，不是跨端产品文档。 */
export function isPackageReadme(relPath: string): boolean {
  if (/^(?:packages|tooling)\/.+\/README\.md$/.test(relPath)) return true
  if (/^apps\/server\/libs\/.+\/README\.md$/.test(relPath)) return true
  if (/^apps\/server\/(?:apps\/worker|db\/(?:seed|demo)|infra)\/README\.md$/.test(relPath))
    return true
  if (relPath === 'deploy/env/README.md') return true
  return false
}

/** 永久豁免：不属产品文档，或必须与代码 / 资产 / 工具同目录的入口说明。 */
export const EXEMPT_RULES: readonly ExemptRule[] = [
  {
    id: 'agent-instructions',
    label: 'Agent 指引（AGENTS / CLAUDE）',
    reason: '跨工具读取的常驻操作规则，必须能按目录就近发现；不是产品文档。',
    test: (p) => /(?:^|\/)(?:AGENTS|CLAUDE)\.md$/.test(p),
  },
  {
    id: 'release-history',
    label: '发布历史（CHANGELOG / changelog-latest）',
    reason: '发版工具生成的逐版记录，按包分布是发布链的输入；不是现行产品文档。',
    test: (p) => /(?:^|\/)CHANGELOG\.md$/.test(p) || p === 'changelog-latest.md',
  },
  {
    id: 'vendor-license',
    label: '第三方资产 / 许可证',
    reason: '第三方逐字节资产与许可证必须随资产同目录保留。',
    test: (p) => /(?:^|\/)public\/vendor\//.test(p) || /(?:^|\/)licen[cs]e\.md$/i.test(p),
  },
  {
    id: 'agent-skills',
    label: 'Agent skills（.claude/skills）',
    reason: 'Agent 技能定义与参考表，由 .claude/skills 目录自动发现；不是产品文档。',
    test: (p) => /^\.claude\/skills\//.test(p),
  },
  {
    id: 'changeset-tooling',
    label: 'changeset 工具说明',
    reason: 'changeset CLI 的 README，属于发版工具配置。',
    test: (p) => /^\.changeset\//.test(p),
  },
  {
    id: 'repo-entry',
    label: '仓库入口（root README / CONTEXT / TODO）',
    reason: 'GitHub 首屏入口、领域上下文指针与产品待办入口；入口本身应在仓库根。',
    test: isRootEntry,
  },
  {
    id: 'asset-provenance',
    label: '资产来源 / 生成说明',
    reason: 'SVG / WASM 资产的产地、哈希与生成命令必须与资产同目录，改动资产时同步看。',
    test: (p) =>
      p === 'apps/admin/.svg/README.md' || p === 'apps/miniapp/src/assets/wasm/README.md',
  },
  {
    id: 'historical-draft',
    label: '历史草稿（明确留存）',
    reason: 'apps/server/TODO.md 是原 server 仓草稿；已由用户决定作为历史留着并标注非 backlog。',
    test: (p) => p === 'apps/server/TODO.md',
  },
  {
    id: 'package-readme',
    label: '包 / 模块级 README',
    reason:
      'workspace 包、server 内部库、worker / seed / infra 的局部 API 与使用入口，随代码评审与发布；跨端产品规则写文档站。',
    test: isPackageReadme,
  },
]

export interface PendingGroup {
  id: string
  reason: string
  files: readonly string[]
}

/**
 * 待迁移清单：允许暂留 docs 站外，但只减不增 —— 删除 / 迁移一个就从这里去掉。
 * 新增条目必须在 `markdown-source-of-truth.md` 的待迁移表里说明去向，并在 PR 里说明为什么不直接进文档站。
 */
export const PENDING_GROUPS: readonly PendingGroup[] = [
  {
    id: 'e2e-ops',
    reason:
      'E2E 操作手册 / project 用例说明；待并入 testing/e2e-testing.md 与 testing/real-device.md',
    files: [
      'apps/e2e/README.md',
      'apps/e2e/tests/journey/README.md',
      'apps/e2e/tests/pages/README.md',
      'apps/mobile-app/test/e2e/README.md',
    ],
  },
  {
    id: 'app-readme',
    reason: '应用级 README 仍是该端唯一完整说明；待迁入文档站四端章后收成指针',
    files: [
      'apps/desktop/README.md',
      'apps/miniapp/README.md',
      'apps/mobile-app/README.md',
      'apps/server/README.md',
    ],
  },
  {
    id: 'deploy-ops',
    reason: '部署手册与文档站 ci-cd / release / configuration 重叠；待合并后收成短指针',
    files: ['deploy/README.md'],
  },
  {
    id: 'miniapp-migration',
    reason:
      'D1–D28 迁移决策与实测约束；仍被 miniapp AGENTS / README / ADR 引用，待迁 docs archive 或 miniapp 架构页',
    files: ['apps/miniapp/MIGRATION-DECISIONS.md'],
  },
  {
    id: 'api-test-register',
    reason: 'API 测绘历史底稿与设计问题台账；被 backend 模块页大量引用，待迁 docs 后再删',
    files: [
      'apps/server/apps/api/test/api/DESIGN-ISSUES.md',
      'apps/server/apps/api/test/api/DESIGN-ISSUES-ARCHIVE.md',
      'apps/server/apps/api/test/api/ENDPOINTS.md',
    ],
  },
  {
    id: 'ai-design-notes',
    reason: 'Global/AI 组件的设计说明；docs 站暂无对应 feature 页，待迁 frontend/features 后删除',
    files: [
      'apps/admin/src/components/Global/AI/docs/business-design.md',
      'apps/admin/src/components/Global/AI/docs/composables.md',
      'apps/admin/src/components/Global/AI/docs/mode-view-transition.md',
    ],
  },
]

/** 待迁移文件 → 组（便于报错时给出理由）。 */
export const PENDING_BY_FILE: ReadonlyMap<string, PendingGroup> = new Map(
  PENDING_GROUPS.flatMap((group) => group.files.map((file) => [file, group] as const)),
)

export function isInsideDocsHome(relPath: string): boolean {
  return relPath.startsWith(DOCS_HOME_PREFIX)
}

export type HomeClass =
  | { kind: 'exempt'; ruleId: string; label: string }
  | { kind: 'pending'; groupId: string }
  | { kind: 'violation' }

/** 纯函数：给一个 docs 站外的仓库相对路径，判定它归哪一档。 */
export function classifyOutsideDoc(relPath: string): HomeClass {
  const p = relPath.replace(/\\/g, '/').replace(/^\.\//, '')
  for (const rule of EXEMPT_RULES) {
    if (rule.test(p)) return { kind: 'exempt', ruleId: rule.id, label: rule.label }
  }
  const pending = PENDING_BY_FILE.get(p)
  if (pending !== undefined) return { kind: 'pending', groupId: pending.id }
  return { kind: 'violation' }
}

export interface DocsHomeReport {
  scanned: number
  exempt: number
  pending: number
  violations: string[]
  /** 待迁移清单里已不存在 / 已改名的文件（清单腐化） */
  stalePending: string[]
}

/** 纯函数：扫描 docs 站外文件集合（便于单测注入）。 */
export function scanDocsHome(files: readonly string[]): DocsHomeReport {
  const outside = files
    .map((f) => f.replace(/\\/g, '/'))
    .filter((f) => !isInsideDocsHome(f))
    .sort()
  let exempt = 0
  let pending = 0
  const violations: string[] = []
  for (const file of outside) {
    const cls = classifyOutsideDoc(file)
    if (cls.kind === 'exempt') exempt += 1
    else if (cls.kind === 'pending') pending += 1
    else violations.push(file)
  }
  const present = new Set(outside)
  const stalePending = [...PENDING_BY_FILE.keys()].filter((f) => !present.has(f)).sort()
  return { scanned: outside.length, exempt, pending, violations, stalePending }
}

/** docs 站外的 Markdown 扫描面：tracked ∪ untracked-not-ignored；过滤掉索引里已删但盘上不存在的。 */
export function listOutsideDocs(): string[] {
  return lsFilesWithUntracked('*.md')
    .filter((f) => !isInsideDocsHome(f))
    .filter((f) => fs.existsSync(path.join(REPO_ROOT, f)))
    .sort()
}

export function main(): void {
  const files = listOutsideDocs()
  if (files.length === 0) {
    throw new PreconditionError(
      '扫描面为空（docs 站外 Markdown 0 篇）—— 拒绝把「扫不到东西」当绿灯',
    )
  }
  const report = scanDocsHome(files)
  const pendingFiles = files.filter((f) => classifyOutsideDoc(f).kind === 'pending')

  out(
    `文档单一真源：docs 站外扫描 ${report.scanned} 篇 Markdown（豁免 ${report.exempt} ｜ 待迁移 ${report.pending} ｜ 违规 ${report.violations.length}）`,
  )
  out('  政策：apps/docs/src/zh-CN/content/monorepo/markdown-source-of-truth.md')

  for (const file of report.stalePending) {
    lineErr(
      'violation',
      `待迁移清单有已删除 / 改名的条目：${file}（从 check-docs-home.ts 的 PENDING_GROUPS 移除）`,
    )
  }
  if (report.violations.length > 0) {
    for (const file of report.violations) {
      lineErr('violation', `docs 站外的 Markdown 不在白名单：${file}`)
    }
    err('')
    err(
      '处置：产品 / 测试 / 迁移文档写进 apps/docs/src/zh-CN/content/（或并入现有真源页）；确实不是产品文档的，在 check-docs-home.ts 的 EXEMPT_RULES 按类别加规则并写理由；待迁移的加入 PENDING_GROUPS 并在政策页登记。',
    )
  }
  if (report.violations.length > 0 || report.stalePending.length > 0) {
    throw new ViolationError(
      `docs 站外 Markdown 违规 ${report.violations.length} 篇、待迁移清单腐化 ${report.stalePending.length} 条（明细见上）`,
    )
  }

  line('ok', 'docs 站外 Markdown 全部可归类（无非白名单新增）')
  if (pendingFiles.length > 0) {
    out(`  待迁移 ${pendingFiles.length} 篇（不阻断；只减不增）：`)
    for (const group of PENDING_GROUPS)
      out(`    ${group.id}: ${group.files.length} 篇 —— ${group.reason}`)
  }
}
