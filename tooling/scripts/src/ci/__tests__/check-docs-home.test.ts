/**
 * `check-docs-home.ts` 的用例：
 *   - 正例：永久豁免类别（AGENTS / CHANGELOG / vendor / skills / changeset / 仓库入口 / 包 README…）放行；
 *   - 正例：待迁移清单里的文件归 pending（不阻断）；
 *   - 反例：docs 站外的新文档 / 被删旧文档复辟（如 MIGRATION-PLAN.md）判违规；
 *   - docs 站内（`apps/docs/`）不参与本门禁；
 *   - 待迁移清单腐化（文件已删除 / 改名）会报出来；
 *   - 真实仓库当前应 0 违规、0 腐化，且扫描面非空（防「扫不到 = 全绿」）。
 */
import { describe, expect, it } from 'vitest'
import {
  classifyOutsideDoc,
  EXEMPT_RULES,
  isPackageReadme,
  listOutsideDocs,
  PENDING_BY_FILE,
  PENDING_GROUPS,
  scanDocsHome,
} from '../check-docs-home.ts'

const ALL_PENDING = [...PENDING_BY_FILE.keys()]

describe('classifyOutsideDoc：永久豁免类别', () => {
  it.each([
    ['AGENTS.md', 'agent-instructions'],
    ['apps/admin/AGENTS.md', 'agent-instructions'],
    ['apps/server/CLAUDE.md', 'agent-instructions'],
    ['CHANGELOG.md', 'release-history'],
    ['apps/admin/CHANGELOG.md', 'release-history'],
    ['changelog-latest.md', 'release-history'],
    ['apps/admin/public/vendor/cap/README.md', 'vendor-license'],
    ['apps/admin/public/vendor/tinymce/license.md', 'vendor-license'],
    ['.claude/skills/be-check/SKILL.md', 'agent-skills'],
    ['.claude/skills/fe-walnut-crud/references/form-schemas.md', 'agent-skills'],
    ['.changeset/README.md', 'changeset-tooling'],
    ['README.md', 'repo-entry'],
    ['CONTEXT.md', 'repo-entry'],
    ['TODO.md', 'repo-entry'],
    ['apps/admin/.svg/README.md', 'asset-provenance'],
    ['apps/miniapp/src/assets/wasm/README.md', 'asset-provenance'],
    ['apps/server/TODO.md', 'historical-draft'],
    ['packages/business/request/README.md', 'package-readme'],
    ['tooling/scripts/README.md', 'package-readme'],
    ['apps/server/libs/db/README.md', 'package-readme'],
    ['apps/server/apps/worker/README.md', 'package-readme'],
    ['apps/server/db/seed/README.md', 'package-readme'],
    ['apps/server/db/demo/README.md', 'package-readme'],
    ['apps/server/infra/README.md', 'package-readme'],
    ['deploy/env/README.md', 'package-readme'],
  ])('%s → 豁免 %s', (file, ruleId) => {
    const cls = classifyOutsideDoc(file)
    expect(cls.kind).toBe('exempt')
    if (cls.kind === 'exempt') expect(cls.ruleId).toBe(ruleId)
  })

  it('包 README 判据不吞掉应用 README / 部署手册', () => {
    expect(isPackageReadme('packages/business/README.md')).toBe(true)
    expect(isPackageReadme('apps/e2e/README.md')).toBe(false)
    expect(isPackageReadme('apps/miniapp/README.md')).toBe(false)
    expect(isPackageReadme('deploy/README.md')).toBe(false)
  })
})

describe('classifyOutsideDoc：待迁移清单', () => {
  it.each([
    ['apps/e2e/README.md', 'e2e-ops'],
    ['apps/e2e/tests/journey/README.md', 'e2e-ops'],
    ['apps/e2e/tests/pages/README.md', 'e2e-ops'],
    ['apps/mobile-app/test/e2e/README.md', 'e2e-ops'],
    ['apps/desktop/README.md', 'app-readme'],
    ['apps/miniapp/README.md', 'app-readme'],
    ['apps/mobile-app/README.md', 'app-readme'],
    ['apps/server/README.md', 'app-readme'],
    ['deploy/README.md', 'deploy-ops'],
    ['apps/miniapp/MIGRATION-DECISIONS.md', 'miniapp-migration'],
    ['apps/server/apps/api/test/api/ENDPOINTS.md', 'api-test-register'],
    ['apps/server/apps/api/test/api/DESIGN-ISSUES.md', 'api-test-register'],
    ['apps/server/apps/api/test/api/DESIGN-ISSUES-ARCHIVE.md', 'api-test-register'],
    ['apps/admin/src/components/Global/AI/docs/business-design.md', 'ai-design-notes'],
    ['apps/admin/src/components/Global/AI/docs/composables.md', 'ai-design-notes'],
    ['apps/admin/src/components/Global/AI/docs/mode-view-transition.md', 'ai-design-notes'],
  ])('%s → 待迁移 %s', (file, groupId) => {
    const cls = classifyOutsideDoc(file)
    expect(cls.kind).toBe('pending')
    if (cls.kind === 'pending') expect(cls.groupId).toBe(groupId)
  })

  it('待迁移文件不重复登记、每组非空、都带理由', () => {
    expect(ALL_PENDING.length).toBe(new Set(ALL_PENDING).size)
    for (const group of PENDING_GROUPS) {
      expect(group.files.length, `${group.id} 是空组`).toBeGreaterThan(0)
      expect(group.reason.length, `${group.id} 缺理由`).toBeGreaterThan(15)
    }
  })
})

describe('classifyOutsideDoc：违规（反例）', () => {
  it.each([
    'apps/server/TESTING.md',
    'apps/e2e/NOTES.md',
    'apps/e2e/README2.md',
    'apps/e2e/tests/smoke/README.md',
    'apps/miniapp/MIGRATION-PLAN.md',
    'apps/miniapp/MIGRATION-IDEAS.md',
    'apps/server/apps/api/test/api/API-NOTES.md',
    'apps/admin/src/components/Global/AI/docs/NOTES.md',
    'packages/business/TODO.md',
    'docs/design.md',
    'apps/docs-notes/guide.md',
    'guides/getting-started.md',
  ])('%s → 违规', (file) => {
    expect(classifyOutsideDoc(file).kind).toBe('violation')
  })
})

describe('scanDocsHome：汇总与 docs 站边界', () => {
  it('docs 站内文件不计入扫描 / 豁免 / 待迁移 / 违规', () => {
    const files = [
      'apps/docs/src/zh-CN/content/backend/testing.md',
      'apps/docs/public/media/round16/README.md',
      'apps/docs/AGENTS.md',
      'AGENTS.md',
      ...ALL_PENDING,
    ]
    const report = scanDocsHome(files)
    expect(report.scanned).toBe(1 + ALL_PENDING.length)
    expect(report.exempt).toBe(1)
    expect(report.pending).toBe(ALL_PENDING.length)
    expect(report.violations).toEqual([])
    expect(report.stalePending).toEqual([])
  })

  it('白名单外的新 Markdown 进入 violations', () => {
    const report = scanDocsHome([...ALL_PENDING, 'apps/server/TESTING.md', 'design/notes.md'])
    expect(report.violations).toEqual(['apps/server/TESTING.md', 'design/notes.md'])
    expect(report.stalePending).toEqual([])
  })

  it('待迁移清单腐化：清单里文件不在了 → stalePending', () => {
    const [removed, ...rest] = ALL_PENDING
    const report = scanDocsHome(rest)
    expect(report.stalePending).toEqual([removed])
  })

  it('空扫描面交给 main 拒绝；纯函数返回 0 扫描', () => {
    expect(scanDocsHome([]).scanned).toBe(0)
  })
})

describe('真实仓库当前状态（文档单一真源门禁基线）', () => {
  const files = listOutsideDocs()
  const report = scanDocsHome(files)

  it('扫描面非空，且确实覆盖到豁免与待迁移两类', () => {
    expect(report.scanned).toBeGreaterThan(50)
    expect(report.exempt).toBeGreaterThan(30)
    expect(report.pending).toBeGreaterThan(0)
    expect(EXEMPT_RULES.length).toBeGreaterThanOrEqual(8)
  })

  it('docs 站外没有白名单外的 Markdown', () => {
    expect(report.violations).toEqual([])
  })

  it('待迁移清单没有腐化（每条都还在盘上）', () => {
    expect(report.stalePending).toEqual([])
  })
})
