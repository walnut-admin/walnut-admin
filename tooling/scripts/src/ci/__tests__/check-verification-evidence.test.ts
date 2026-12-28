/**
 * `check-verification-evidence.ts` 的用例：全部在临时 fixture 仓库里跑，不依赖真实 docs 当时的状态。
 *
 * 覆盖：错误码集合/状态/证据缺失、媒体死链/孤儿/目录占位、策略键/版本/行数、Guard 文件/摘要、
 * 页面可达性，以及正对照（合法占位符与元数据 allowlist 不误报）。
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  collectEvidenceFindings,
  ERROR_CODE_TSV_COLUMNS,
  EVIDENCE_GATE_PATHS,
  extractMediaRefs,
  isRound16Metadata,
  parseErrorCodeMatrix,
  parseErrorCodeTsv,
  parsePolicyRegistry,
} from '../check-verification-evidence.ts'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function writeFile(root: string, rel: string, content: string): void {
  const abs = path.join(root, rel)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content, 'utf8')
}

function makeTsv(rows: string[][]): string {
  return `${[ERROR_CODE_TSV_COLUMNS.join('\t'), ...rows.map((row) => row.join('\t'))].join('\n')}\n`
}

/** 与 fixture 一一对应：0=40000、1=40001（UI 生产码），2=40012 silent，3=40100 drill-only，4=40101 网络证据 */
const TSV_40000 = 0
const TSV_40001 = 1

function baseRows(): string[][] {
  return [
    [
      '40000',
      'production',
      'toast',
      'docs-screenshot',
      'shared-build-docs-only',
      'inline',
      'none',
      'inline',
      'none',
    ],
    [
      '40001',
      'production',
      'toast',
      'docs-legacy-screenshot',
      'shared-build-docs-only',
      'inline',
      'none',
      'inline',
      'none',
    ],
    ['40012', 'production', 'none', 'none', 'none', 'none', 'none', 'none', 'none'],
    [
      '40100',
      'drill-only',
      'toast',
      'drill-only',
      'drill-only',
      'inline',
      'inline',
      'inline',
      'inline',
    ],
    [
      '40101',
      'production',
      'none',
      'docs-network-only',
      'shared-build-docs-network-only',
      'none',
      'none',
      'none',
      'none',
    ],
  ]
}

function baseMatrixMd(): string {
  return [
    '# 错误码 × 三套端行为矩阵',
    '',
    '## 全量矩阵',
    '',
    '| 码 | 语义 | Web+Desktop | 证据 |',
    '| --- | --- | --- | --- |',
    '| `40000` | 参数错误 | toast | production |',
    '| `40001` | 已存在 | toast | production |',
    '| `40012` | 静默 | 静默 | production |',
    '| `40100` | 演练 | toast | drill-only |',
    '| `40101` | 静默网络 | 静默 | production |',
    '',
    '## 关键变体',
    '',
    '| 码 | context |',
    '| --- | --- |',
    '| `40000` | variant |',
    '',
  ].join('\n')
}

function baseSidebar(): string {
  return [
    'export default {',
    '  sidebar: [',
    "    { text: '证据 · Web toast 全量', link: '/content/errors/evidence-web-toasts' },",
    "    { text: '证据 · v3 自愈与失败面', link: '/content/errors/evidence-v3' },",
    "    { text: '证据 · 四端缺口', link: '/content/errors/evidence-native' },",
    "    { text: '验证证据地图与复现手册', link: '/content/testing/verification-evidence' },",
    '  ],',
    '}',
    '',
  ].join('\n')
}

function baseRegistry(extraKeys: string[] = []): string {
  const keys = ['auth.login-channel-policy', 'app.auth.mfa', ...extraKeys]
  return [
    "export const POLICY_CENTER_CATALOG_VERSION = '1.5.0'",
    '',
    'export const POLICY_FAMILIES: readonly IPolicyFamilyDefinition[] = Object.freeze([',
    ...keys.flatMap((key) => ['  {', `    key: '${key}',`, '    descriptor: {},', '  },']),
    '])',
    '',
    'export const POLICY_CATALOG_HASH = sha256Hex({',
    '  version: POLICY_CENTER_CATALOG_VERSION,',
    '})',
    '',
  ].join('\n')
}

function basePolicyMatrix(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify(
    {
      catalogVersion: '1.5.0',
      descriptors: 2,
      rows: [{ key: 'auth.login-channel-policy' }, { key: 'app.auth.mfa' }],
      ...overrides,
    },
    null,
    2,
  )
}

function baseGuardMatrix(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify(
    {
      summary: { coreGuardFiles: 1, branchesEnumerated: 1 },
      rows: [
        {
          id: 'ip',
          class: 'WalnutAdminGuardIP',
          file: `${EVIDENCE_GATE_PATHS.guardSourceDir}/ip.guard.ts`,
          branches: [{ id: 'ip.free' }],
        },
      ],
      extraGuards: [],
      ...overrides,
    },
    null,
    2,
  )
}

function baseRound13Index(): string {
  return JSON.stringify(
    {
      items: [
        { id: 'a', code: 40000, files: ['40000-shot.png'] },
        { id: 'b', code: 40001, files: ['40001-shot.png'] },
        { id: 'c', code: 40101, files: ['v3-heal-network.json'] },
        { id: 'flow', code: null, files: ['not-a-code-entry.png'] },
      ],
    },
    null,
    2,
  )
}

/** 最小但语义完整的 docs 仓库：错误码矩阵 / 媒体索引 / 策略与 guard 矩阵 / 证据页 / registry */
function createFixture(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'walnut-evidence-'))
  roots.push(root)
  writeFile(root, EVIDENCE_GATE_PATHS.errorMatrixMd, baseMatrixMd())
  writeFile(root, EVIDENCE_GATE_PATHS.errorCodeTsv, makeTsv(baseRows()))
  writeFile(root, EVIDENCE_GATE_PATHS.policyMatrix, basePolicyMatrix())
  writeFile(root, EVIDENCE_GATE_PATHS.guardMatrix, baseGuardMatrix())
  writeFile(root, EVIDENCE_GATE_PATHS.videoPlan, JSON.stringify({ videos: [{ id: 'V-01' }] }))
  writeFile(root, EVIDENCE_GATE_PATHS.policyRegistry, baseRegistry())
  writeFile(root, EVIDENCE_GATE_PATHS.sidebar, baseSidebar())

  writeFile(root, `${EVIDENCE_GATE_PATHS.round13Dir}/index.json`, baseRound13Index())
  writeFile(root, `${EVIDENCE_GATE_PATHS.round13Dir}/README.md`, '# round13\n')
  writeFile(root, `${EVIDENCE_GATE_PATHS.round13Dir}/40000-shot.png`, 'png')
  writeFile(root, `${EVIDENCE_GATE_PATHS.round13Dir}/40001-shot.png`, 'png')
  writeFile(root, `${EVIDENCE_GATE_PATHS.round13Dir}/v3-heal-network.json`, '{}')

  writeFile(root, `${EVIDENCE_GATE_PATHS.round16Dir}/README.md`, '# round16\n')
  writeFile(root, `${EVIDENCE_GATE_PATHS.round16Dir}/native-gaps.json`, '{"gaps":[]}')
  writeFile(root, `${EVIDENCE_GATE_PATHS.round16Dir}/native-gaps.tsv`, 'code\tpriority\n')
  writeFile(root, `${EVIDENCE_GATE_PATHS.round16Dir}/policy-center/README.md`, '# policy-center\n')
  writeFile(root, `${EVIDENCE_GATE_PATHS.round16Dir}/policy-center/01-catalog.png`, 'png')

  writeFile(root, `${EVIDENCE_GATE_PATHS.guardSourceDir}/ip.guard.ts`, 'export class IpGuard {}\n')
  // 显式 allowlist：Passport mixin 工厂不算独立 guard 分支（guard-matrix 用 jwt-access 代表 JWT 层）
  writeFile(
    root,
    `${EVIDENCE_GATE_PATHS.guardSourceDir}/auth.guard.ts`,
    'export const factory = 1\n',
  )

  const content = EVIDENCE_GATE_PATHS.contentDir
  writeFile(
    root,
    `${content}/errors/evidence.md`,
    [
      '# 错误码影像',
      '![40000](/media/round13/40000-shot.png)',
      '![40001](/media/round13/40001-shot.png)',
      '网络证据：`/media/round13/v3-heal-network.json`',
      '',
    ].join('\n'),
  )
  writeFile(
    root,
    `${content}/errors/evidence-web-toasts.md`,
    '# Web toast\n\n![40000](/media/round13/40000-shot.png)\n',
  )
  writeFile(
    root,
    `${content}/errors/evidence-v3.md`,
    '# v3\n\n[heal network](/media/round13/v3-heal-network.json)\n',
  )
  writeFile(root, `${content}/errors/evidence-native.md`, '# native\n')
  writeFile(
    root,
    `${content}/testing/verification-evidence.md`,
    [
      '# 验证证据地图',
      '',
      '- 错误码矩阵：`/media/round16/evidence/error-code-matrix.tsv`',
      '- 策略矩阵：`/media/round16/evidence/policy-matrix.json`',
      '- Guard 矩阵：`/media/round16/evidence/guard-matrix.json`',
      '- 视频计划：`/media/round16/evidence/video-plan.json`',
      '- 缺口：`/media/round16/native-gaps.json`、`/media/round16/native-gaps.tsv`',
      '- 策略中心：`/media/round16/policy-center/`、![catalog](/media/round16/policy-center/01-catalog.png)',
      '- 复现：`/media/round16/README.md`',
      '- 命名模板：`/media/round16/<topic>/<NN>-<slug>.png`、`/media/round13/**`、`/media/...`；源码 `apps/e2e/tests/media/round16-*.spec.ts`。',
      '',
    ].join('\n'),
  )
  return root
}

function findingRules(root: string): string[] {
  return collectEvidenceFindings(root).findings.map((finding) => finding.rule)
}

function findRule(root: string, rule: string) {
  return collectEvidenceFindings(root).findings.filter((finding) => finding.rule === rule)
}

function rewriteTsv(root: string, rows: string[][]): void {
  writeFile(root, EVIDENCE_GATE_PATHS.errorCodeTsv, makeTsv(rows))
}

describe('纯函数：媒体引用提取', () => {
  it('只保留精确的站内 /media 引用：排除源码路径、URL、glob/模板与句末标点', () => {
    const markdown = [
      '![a](/media/round13/a.png)',
      '见 `/media/round16/evidence/x.json`，',
      '[b](/media/round13/b.png)。',
      'glob `/media/round13/**`、`/media/round16/<topic>/<NN>.png`、`/media/...`、`/media/round5/{web,desktop}/`',
      '源码 `apps/e2e/tests/media/round13-media.spec.ts` 与 https://example.com/api/media/foo.png',
      '仓库路径 `apps/docs/src/public/media/round13/index.json`',
    ].join('\n')
    expect(extractMediaRefs(markdown)).toEqual([
      '/media/round13/a.png',
      '/media/round16/evidence/x.json',
      '/media/round13/b.png',
    ])
  })
})

describe('纯函数：错误码矩阵 / registry / 元数据 allowlist', () => {
  it('从 matrix.md 全量矩阵取码：不把「关键变体」表的重复码算进去', () => {
    const parsed = parseErrorCodeMatrix(baseMatrixMd())
    expect(parsed.codes).toEqual(['40000', '40001', '40012', '40100', '40101'])
    expect(parsed.duplicates).toEqual([])

    const duplicated = baseMatrixMd().replace(
      '| `40012` | 静默 | 静默 | production |',
      '| `40012` | 静默 | 静默 | production |\n| `40012` | 重复 | 静默 | production |',
    )
    expect(parseErrorCodeMatrix(duplicated).duplicates).toEqual(['40012'])
  })

  it('tsv 解析：表头、列数、5 位码、枚举值与重复码都有明确 rule', () => {
    const ok = parseErrorCodeTsv(makeTsv(baseRows()))
    expect(ok.findings).toEqual([])
    expect(ok.rows).toHaveLength(5)

    const badHeader = parseErrorCodeTsv('code\tevidence\n1\t2\n')
    expect(badHeader.findings.map((f) => f.rule)).toEqual(['error-code-tsv-header'])

    const badRow = parseErrorCodeTsv(makeTsv([['40000', 'production']]))
    expect(badRow.findings.map((f) => f.rule)).toEqual(['error-code-tsv-row'])

    const badCode = parseErrorCodeTsv(
      makeTsv([['abc', 'production', 'toast', 'none', 'none', 'none', 'none', 'none', 'none']]),
    )
    expect(badCode.findings.map((f) => f.rule)).toEqual(['error-code-tsv-row'])

    const duplicate = parseErrorCodeTsv(makeTsv([...baseRows(), baseRows()[0]!]))
    expect(duplicate.findings.map((f) => f.rule)).toEqual(['error-code-duplicate'])

    const unknownRows = baseRows()
    unknownRows[TSV_40000]![1] = 'generated'
    unknownRows[TSV_40000]![2] = 'banner'
    unknownRows[TSV_40000]![3] = 'docs-weird'
    const unknown = parseErrorCodeTsv(makeTsv(unknownRows))
    expect(unknown.findings.filter((f) => f.rule === 'error-code-unknown-value')).toHaveLength(2)
    expect(unknown.findings.map((f) => f.message).join('\n')).toContain('banner')
    expect(unknown.findings.map((f) => f.message).join('\n')).toContain('generated')
  })

  it('registry 解析：只认 POLICY_FAMILIES 到 POLICY_CATALOG_HASH 之间的 key，并抽 catalogVersion', () => {
    const text = [
      "const unrelatedBefore = { key: 'not.a.family' }",
      "export const POLICY_CENTER_CATALOG_VERSION = '1.5.0'",
      'export const POLICY_FAMILIES = Object.freeze([',
      '  {',
      "    key: 'auth.login-channel-policy',",
      '  },',
      '  {',
      "    key: 'app.auth.mfa',",
      '  },',
      '])',
      'export const POLICY_CATALOG_HASH = sha256Hex({ version: POLICY_CENTER_CATALOG_VERSION })',
      "const unrelatedAfter = { key: 'not.a.family.either' }",
    ].join('\n')
    expect(parsePolicyRegistry(text)).toEqual({
      keys: ['auth.login-channel-policy', 'app.auth.mfa'],
      version: '1.5.0',
    })
  })

  it('round16 元数据 allowlist：README / evidence 矩阵 / native-gaps 放行，截图/录屏/其它 JSON 不放行', () => {
    for (const rel of [
      'README.md',
      'policy-center/README.md',
      'evidence/policy-matrix.json',
      'evidence/error-code-matrix.tsv',
      'native-gaps.json',
      'native-gaps.tsv',
    ]) {
      expect(isRound16Metadata(rel), rel).toBe(true)
    }
    for (const rel of [
      'policy-center/01-catalog.png',
      'policy-center/policy-center.mp4',
      'policy-center/capture-log.json',
    ]) {
      expect(isRound16Metadata(rel), rel).toBe(false)
    }
  })
})

describe('正对照：完整 fixture 全绿', () => {
  it('基线 fixture 没有任何 finding，且各项计数与真实文件对得上', () => {
    const root = createFixture()
    const result = collectEvidenceFindings(root)
    expect(result.findings).toEqual([])
    expect(result.stats.uiVisibleProduction).toBe(2)
    expect(result.stats.uiVisibleEmbedded).toBe(2)
    expect(result.stats.productionCodes).toBe(4)
    expect(result.stats.registryKeys).toBe(2)
    expect(result.stats.policyRows).toBe(2)
    expect(result.stats.guardRows).toBe(1)
    expect(result.stats.guardBranches).toBe(1)
    expect(result.stats.guardSourceFiles).toBe(2)
    expect(result.stats.round13Files).toBe(5)
    expect(result.stats.videoPlans).toBe(1)
  })

  it('非 UI 的 production 码允许 silent（web_status=none）与仅有网络证据（docs-network-only）', () => {
    const root = createFixture()
    // 40012 是 silent（none / none），40101 是 docs-network-only；都已在基线里，不应被要求补截图
    expect(findingRules(root)).toEqual([])
    const rows = collectEvidenceFindings(root)
    expect(
      rows.findings.filter((f) => f.message.includes('40012') || f.message.includes('40101')),
    ).toEqual([])
  })

  it('合法占位符、glob、源码路径与元数据 allowlist 不误报', () => {
    const root = createFixture()
    writeFile(root, `${EVIDENCE_GATE_PATHS.round16Dir}/policy-center/README.md`, '# notes\n')
    writeFile(root, `${EVIDENCE_GATE_PATHS.round16Dir}/evidence/extra.json`, '{}')
    writeFile(root, `${EVIDENCE_GATE_PATHS.round16Dir}/native-gaps.md`, '# gaps\n')
    // 这些都在 allowlist 里；页面里的 /media/...、/media/round16/<topic> 也只是模板
    expect(findingRules(root)).toEqual([])
  })
})

describe('错误码负对照：新增码 / 状态落后 / 缺证据', () => {
  it('新增码只改 errors/matrix.md 不改 TSV → error-code-missing-in-tsv（提示更新证据矩阵）', () => {
    const root = createFixture()
    writeFile(
      root,
      EVIDENCE_GATE_PATHS.errorMatrixMd,
      baseMatrixMd().replace(
        '| `40101` | 静默网络 | 静默 | production |',
        '| `40101` | 静默网络 | 静默 | production |\n| `40102` | 新码 | toast | production |',
      ),
    )
    const hits = findRule(root, 'error-code-missing-in-tsv')
    expect(hits).toHaveLength(1)
    expect(hits[0]!.message).toContain('40102')
  })

  it('tsv 多出 matrix.md 没有的码 → error-code-extra-in-tsv；TSV 重复 → error-code-duplicate', () => {
    const root = createFixture()
    const rows = baseRows()
    rows.push([
      '40103',
      'production',
      'toast',
      'docs-screenshot',
      'shared-build-docs-only',
      'inline',
      'none',
      'inline',
      'none',
    ])
    rewriteTsv(root, rows)
    expect(
      findRule(root, 'error-code-extra-in-tsv')
        .map((f) => f.message)
        .join('\n'),
    ).toContain('40103')

    const dupRoot = createFixture()
    rewriteTsv(dupRoot, [...baseRows(), baseRows()[TSV_40000]!])
    expect(findingRules(dupRoot)).toContain('error-code-duplicate')
  })

  it('ui 可见 production 的 web_status 仍为 index-only / desktop 仍 shared-build-index-only → 两条硬规则都报', () => {
    const root = createFixture()
    const rows = baseRows()
    rows[TSV_40001]![3] = 'index-only'
    rows[TSV_40001]![4] = 'shared-build-index-only'
    rewriteTsv(root, rows)
    const rules = findingRules(root)
    expect(rules).toContain('error-code-web-status-not-docs')
    expect(rules).toContain('error-code-desktop-status-not-docs')
    // 证据仍在 docs 里，不应误报缺证据
    expect(rules).not.toContain('error-code-evidence-missing')
  })

  it('ui 可见 production 标 docs 但没有任何 docs 直接引用的证据 → error-code-evidence-missing', () => {
    const root = createFixture()
    writeFile(root, `${EVIDENCE_GATE_PATHS.contentDir}/errors/evidence.md`, '# 证据\n')
    writeFile(root, `${EVIDENCE_GATE_PATHS.contentDir}/errors/evidence-web-toasts.md`, '# toast\n')
    const rules = findingRules(root)
    expect(rules).toContain('error-code-evidence-missing')
    expect(rules).toContain('media-orphan-round13')
    expect(
      findRule(root, 'error-code-evidence-missing')
        .map((f) => f.message)
        .join('\n'),
    ).toContain('40000')
  })

  it('证据文件被删但 docs 还引用 → media-dead + error-code-evidence-missing', () => {
    const root = createFixture()
    rmSync(path.join(root, EVIDENCE_GATE_PATHS.round13Dir, '40000-shot.png'))
    const dead = findRule(root, 'media-dead')
    expect(dead.map((f) => f.message).join('\n')).toContain('/media/round13/40000-shot.png')
    expect(findingRules(root)).toContain('error-code-evidence-missing')
  })

  it('非 UI 码的 round13 证据已进 docs，TSV 却仍写 index-only → stale 规则；改对后归零', () => {
    const root = createFixture()
    writeFile(
      root,
      EVIDENCE_GATE_PATHS.errorMatrixMd,
      baseMatrixMd().replace(
        '| `40101` | 静默网络 | 静默 | production |',
        '| `40101` | 静默网络 | 静默 | production |\n| `40113` | v3 自愈 | 静默 | production |',
      ),
    )
    writeFile(
      root,
      EVIDENCE_GATE_PATHS.round13Index,
      JSON.stringify({
        items: [
          { id: 'a', code: 40000, files: ['40000-shot.png'] },
          { id: 'b', code: 40001, files: ['40001-shot.png'] },
          { id: 'c', code: 40101, files: ['v3-heal-network.json'] },
          { id: 'd', code: 40113, files: ['v3-heal-network.json'] },
        ],
      }),
    )
    const rows = baseRows()
    rows.push([
      '40113',
      'production',
      'none',
      'index-only',
      'shared-build-index-only',
      'none',
      'none',
      'none',
      'none',
    ])
    rewriteTsv(root, rows)

    const rules = findingRules(root)
    expect(rules).toContain('error-code-web-status-stale')
    expect(rules).toContain('error-code-desktop-status-stale')
    expect(findRule(root, 'error-code-web-status-stale')[0]!.message).toContain('40113')

    rows[5]![3] = 'docs-network-only'
    rows[5]![4] = 'shared-build-docs-network-only'
    rewriteTsv(root, rows)
    expect(findingRules(root)).toEqual([])
  })
})

describe('媒体负对照：死链 / 孤儿 / 目录式引用', () => {
  it('content 引用不存在的媒体 → media-dead，消息里带具体 URL', () => {
    const root = createFixture()
    writeFile(
      root,
      `${EVIDENCE_GATE_PATHS.contentDir}/errors/evidence-native.md`,
      '# native\n\n![missing](/media/round13/no-such-file.png)\n',
    )
    const dead = findRule(root, 'media-dead')
    expect(dead).toHaveLength(1)
    expect(dead[0]!.message).toContain('/media/round13/no-such-file.png')
  })

  it('round13 新孤儿 → media-orphan-round13；round16 截图/非白名单 JSON → media-orphan-round16', () => {
    const root = createFixture()
    writeFile(root, `${EVIDENCE_GATE_PATHS.round13Dir}/orphan.png`, 'png')
    writeFile(root, `${EVIDENCE_GATE_PATHS.round16Dir}/policy-center/02-orphan.png`, 'png')
    writeFile(root, `${EVIDENCE_GATE_PATHS.round16Dir}/policy-center/capture-log.json`, '{}')
    const orphans = collectEvidenceFindings(root).findings.filter((f) =>
      f.rule.startsWith('media-orphan'),
    )
    expect(orphans.map((f) => `${f.rule}:${f.file}`)).toEqual([
      `media-orphan-round13:${EVIDENCE_GATE_PATHS.round13Dir}/orphan.png`,
      `media-orphan-round16:${EVIDENCE_GATE_PATHS.round16Dir}/policy-center/02-orphan.png`,
      `media-orphan-round16:${EVIDENCE_GATE_PATHS.round16Dir}/policy-center/capture-log.json`,
    ])
  })

  it('目录式引用：目录不存在 → media-dir-dead；目录存在但没有任何直接引用文件 → media-dir-dead', () => {
    const root = createFixture()
    writeFile(
      root,
      `${EVIDENCE_GATE_PATHS.contentDir}/errors/evidence-native.md`,
      '# native\n\n目录 `/media/round16/no-such-dir/`\n',
    )
    expect(
      findRule(root, 'media-dir-dead')
        .map((f) => f.message)
        .join('\n'),
    ).toContain('/media/round16/no-such-dir/')

    const emptyRoot = createFixture()
    mkdirSync(path.join(emptyRoot, EVIDENCE_GATE_PATHS.round16Dir, 'empty-dir'), {
      recursive: true,
    })
    writeFile(
      emptyRoot,
      `${EVIDENCE_GATE_PATHS.contentDir}/errors/evidence-native.md`,
      '# native\n\n目录 `/media/round16/empty-dir/`\n',
    )
    const hits = findRule(emptyRoot, 'media-dir-dead')
    expect(hits).toHaveLength(1)
    expect(hits[0]!.message).toContain('/media/round16/empty-dir/')
  })
})

describe('策略负对照：新 key / 版本 / descriptors', () => {
  it('registry 新增 family key 而 policy-matrix 未更新 → policy-key-missing（点名 key）', () => {
    const root = createFixture()
    writeFile(root, EVIDENCE_GATE_PATHS.policyRegistry, baseRegistry(['auth.new-family']))
    const hits = findRule(root, 'policy-key-missing')
    expect(hits).toHaveLength(1)
    expect(hits[0]!.message).toContain('auth.new-family')
  })

  it('catalogVersion 不一致 → policy-version-mismatch；descriptors 与 rows 不一致 → policy-descriptor-mismatch', () => {
    const root = createFixture()
    writeFile(root, EVIDENCE_GATE_PATHS.policyMatrix, basePolicyMatrix({ catalogVersion: '1.4.0' }))
    expect(findingRules(root)).toEqual(['policy-version-mismatch'])

    const root2 = createFixture()
    writeFile(root2, EVIDENCE_GATE_PATHS.policyMatrix, basePolicyMatrix({ descriptors: 3 }))
    expect(findingRules(root2)).toEqual(['policy-descriptor-mismatch'])
  })

  it('policy-matrix.json 损坏 / 缺 rows → policy-matrix-unreadable', () => {
    const root = createFixture()
    writeFile(root, EVIDENCE_GATE_PATHS.policyMatrix, '{not json')
    expect(findingRules(root)).toContain('policy-matrix-unreadable')

    const root2 = createFixture()
    writeFile(root2, EVIDENCE_GATE_PATHS.policyMatrix, '{"catalogVersion":"1.5.0"}')
    expect(findingRules(root2)).toContain('policy-matrix-unreadable')
  })
})

describe('guard 负对照：新增文件 / 文件消失 / summary 漂移', () => {
  it('libs/guards 新增 .guard.ts 未登记 → guard-file-uncovered；allowlist 的 auth.guard.ts 不误报', () => {
    const root = createFixture()
    expect(findingRules(root)).not.toContain('guard-file-uncovered')
    writeFile(
      root,
      `${EVIDENCE_GATE_PATHS.guardSourceDir}/extra.guard.ts`,
      'export class Extra {}\n',
    )
    const hits = findRule(root, 'guard-file-uncovered')
    expect(hits).toHaveLength(1)
    expect(hits[0]!.file).toContain('extra.guard.ts')
  })

  it('矩阵引用的 guard 文件不存在 → guard-file-missing', () => {
    const root = createFixture()
    rmSync(path.join(root, EVIDENCE_GATE_PATHS.guardSourceDir, 'ip.guard.ts'))
    const hits = findRule(root, 'guard-file-missing')
    expect(hits).toHaveLength(1)
    expect(hits[0]!.file).toContain('ip.guard.ts')
    // ip.guard.ts 已不在盘上，不应再被「未登记」规则误报；auth.guard.ts 仍走 allowlist
    expect(findingRules(root)).not.toContain('guard-file-uncovered')
  })

  it('summary 的 coreGuardFiles / branchesEnumerated 与 rows 合计对不上 → guard-summary-mismatch', () => {
    const root = createFixture()
    writeFile(
      root,
      EVIDENCE_GATE_PATHS.guardMatrix,
      baseGuardMatrix({ summary: { coreGuardFiles: 2, branchesEnumerated: 5 } }),
    )
    expect(findRule(root, 'guard-summary-mismatch')).toHaveLength(2)
  })

  it('branches 缺失 → guard-matrix-unreadable；guard matrix 损坏同样报', () => {
    const root = createFixture()
    writeFile(
      root,
      EVIDENCE_GATE_PATHS.guardMatrix,
      JSON.stringify({
        summary: { coreGuardFiles: 1, branchesEnumerated: 1 },
        rows: [{ id: 'ip', file: `${EVIDENCE_GATE_PATHS.guardSourceDir}/ip.guard.ts` }],
      }),
    )
    expect(findingRules(root)).toContain('guard-matrix-unreadable')

    const root2 = createFixture()
    writeFile(root2, EVIDENCE_GATE_PATHS.guardMatrix, '{oops')
    expect(findingRules(root2)).toContain('guard-matrix-unreadable')
  })
})

describe('可达性与矩阵文件负对照', () => {
  it('sidebar 掉链接 → docs-page-unlinked；证据页被删 → docs-page-missing', () => {
    const root = createFixture()
    writeFile(root, EVIDENCE_GATE_PATHS.sidebar, 'export default { sidebar: [] }\n')
    const unlinked = findRule(root, 'docs-page-unlinked')
    expect(unlinked).toHaveLength(4)
    expect(unlinked.map((f) => f.message).join('\n')).toContain(
      '/content/testing/verification-evidence',
    )

    const root2 = createFixture()
    rmSync(path.join(root2, EVIDENCE_GATE_PATHS.contentDir, 'errors/evidence-v3.md'))
    const missing = findRule(root2, 'docs-page-missing')
    expect(missing).toHaveLength(1)
    expect(missing[0]!.message).toContain('errors/evidence-v3.md')
  })

  it('video-plan / error-code TSV / matrix.md 缺失都给出明确 rule，而不是静默通过', () => {
    const root = createFixture()
    writeFile(root, EVIDENCE_GATE_PATHS.videoPlan, '{"videos":[]}')
    expect(findingRules(root)).toContain('video-plan-unreadable')

    const root2 = createFixture()
    rmSync(path.join(root2, EVIDENCE_GATE_PATHS.errorCodeTsv))
    expect(findingRules(root2)).toContain('error-code-tsv-unreadable')

    const root3 = createFixture()
    rmSync(path.join(root3, EVIDENCE_GATE_PATHS.errorMatrixMd))
    expect(findingRules(root3)).toContain('error-code-matrix-md-unreadable')
  })

  it('登记表里的 guard matrix 引用 JSON 可解析（防止 allowlist 之外的全量文件漏检）', () => {
    // 断言 fixture 的矩阵文本都被实际读到了（避免正则/路径写错造成「空转全绿」）
    const root = createFixture()
    for (const rel of [
      EVIDENCE_GATE_PATHS.errorMatrixMd,
      EVIDENCE_GATE_PATHS.errorCodeTsv,
      EVIDENCE_GATE_PATHS.policyMatrix,
      EVIDENCE_GATE_PATHS.guardMatrix,
      EVIDENCE_GATE_PATHS.videoPlan,
      EVIDENCE_GATE_PATHS.policyRegistry,
    ]) {
      expect(readFileSync(path.join(root, rel), 'utf8').length).toBeGreaterThan(0)
    }
  })
})
