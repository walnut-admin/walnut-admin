/**
 * `contract:diff` 的机械审计：两条 oasdiff 通道的 argv、统计行解析、CI / 本地的分派口径、
 * 已批准 breaking 账本的形态。真跑（git show 基线 + oasdiff）由命令自己承担；这里钉的是
 * 「判据形态」——例如 docker 通道漏挂载、`--fail-on` 漏写（1.41.0 实测默认不断红），
 * 症状都是「门禁永远绿」。
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { REPO_ROOT } from '../../lib/repo-root.ts'
import {
  APPROVED_BREAKINGS_FILE,
  APPROVED_FINGERPRINTS_FILE,
  changeIgnoreLine,
  DEFAULT_OASDIFF_DOCKER_IMAGE,
  FAIL_ON,
  findUnapprovedChanges,
  hasOasdiffBinary,
  isCi,
  loadFingerprintApprovals,
  main,
  mergeIgnoreLedger,
  oasdiffArgs,
  oasdiffJsonArgs,
  parseBreakingChangesJson,
  parseTally,
  pickBaselineRef,
  resolveDockerImage,
  resolveFingerprintApprovals,
  WARN_IGNORE_FILE,
} from '../contract-diff.ts'

const files = {
  base: path.join(REPO_ROOT, 'tmp', 'base.json'),
  revision: path.join(REPO_ROOT, 'tmp', 'current.json'),
  approved: path.join(REPO_ROOT, 'tmp', 'approved-breakings.txt'),
  warnIgnored: path.join(REPO_ROOT, 'tmp', 'warn-ignore.txt'),
}

describe('oasdiffArgs —— 两条获取通道', () => {
  it('本机二进制：breaking + 两个文件 + 显式 fail-on WARN + 两份 ignore', () => {
    expect(oasdiffArgs('binary', files)).toEqual([
      'breaking',
      files.base,
      files.revision,
      '--fail-on',
      'WARN',
      '--err-ignore',
      files.approved,
      '--warn-ignore',
      files.warnIgnored,
    ])
  })

  it('docker：挂载临时目录到 /specs，容器内用绝对路径，入口仍是 oasdiff', () => {
    const argv = oasdiffArgs('docker', files)
    expect(argv.slice(0, 2)).toEqual(['run', '--rm'])
    expect(argv).toContain(`${path.dirname(files.base)}:/specs`)
    expect(argv).toContain(DEFAULT_OASDIFF_DOCKER_IMAGE)
    expect(argv).toContain('/specs/base.json')
    expect(argv).toContain('/specs/current.json')
    expect(argv).toContain('/specs/approved-breakings.txt')
    expect(argv).toContain('/specs/warn-ignore.txt')
    expect(argv).toContain('--fail-on')
    expect(argv).toContain(FAIL_ON)
  })

  it('镜像可被环境变量覆盖（本地 docker 回退不锁死 tag）', () => {
    expect(oasdiffArgs('docker', files, 'tufin/oasdiff:v1.41.0')).toContain('tufin/oasdiff:v1.41.0')
  })

  it('不依赖 oasdiff 的默认 fail-on：argv 里必须显式写出来（C12 起档位为 WARN）', () => {
    // 1.41.0 实测：不给 --fail-on 时只打印统计、退出码 0 —— 那会让这段门禁永远绿。
    // C12 起档位收紧到 WARN：ERR 与未入账的 WARN 都必须非零退出。
    expect(FAIL_ON).toBe('WARN')
    for (const kind of ['binary', 'docker'] as const) {
      const argv = oasdiffArgs(kind, files)
      expect(argv).toContain('--fail-on')
      expect(argv[argv.indexOf('--fail-on') + 1]).toBe(FAIL_ON)
      expect(argv).toContain('--warn-ignore')
    }
  })
})

describe('oasdiffJsonArgs —— fingerprint 账本取全量 changelist', () => {
  it('本机二进制：breaking + --format json，不带 ignore / fail-on（未批准变更留给最终判红）', () => {
    const argv = oasdiffJsonArgs('binary', { base: files.base, revision: files.revision })
    expect(argv).toEqual(['breaking', files.base, files.revision, '--format', 'json'])
    expect(argv).not.toContain('--err-ignore')
    expect(argv).not.toContain('--warn-ignore')
    expect(argv).not.toContain('--fail-on')
  })

  it('docker：挂载临时目录、容器内绝对路径、输出 json', () => {
    const argv = oasdiffJsonArgs('docker', { base: files.base, revision: files.revision })
    expect(argv.slice(0, 2)).toEqual(['run', '--rm'])
    expect(argv).toContain(`${path.dirname(files.base)}:/specs`)
    expect(argv).toContain(DEFAULT_OASDIFF_DOCKER_IMAGE)
    expect(argv).toContain('/specs/base.json')
    expect(argv).toContain('/specs/current.json')
    expect(argv).toContain('--format')
    expect(argv[argv.length - 1]).toBe('json')
  })
})

describe('resolveDockerImage —— OASDIFF_DOCKER_IMAGE 覆盖（不是注释里的空承诺）', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('未设置 / 空串 / 纯空白都落到默认镜像', () => {
    expect(resolveDockerImage({})).toBe(DEFAULT_OASDIFF_DOCKER_IMAGE)
    expect(resolveDockerImage({ OASDIFF_DOCKER_IMAGE: '' })).toBe(DEFAULT_OASDIFF_DOCKER_IMAGE)
    expect(resolveDockerImage({ OASDIFF_DOCKER_IMAGE: '   ' })).toBe(DEFAULT_OASDIFF_DOCKER_IMAGE)
  })

  it('覆盖值去首尾空白后生效（钉版本 tag / 换镜像源）', () => {
    expect(resolveDockerImage({ OASDIFF_DOCKER_IMAGE: ' tufin/oasdiff:v1.41.0 ' })).toBe(
      'tufin/oasdiff:v1.41.0',
    )
  })

  it('默认参数读 process.env（vi.stubEnv 走真实取值路径）', () => {
    vi.stubEnv('OASDIFF_DOCKER_IMAGE', 'example.test/oasdiff:pinned')
    expect(resolveDockerImage()).toBe('example.test/oasdiff:pinned')
  })
})

describe('parseTally —— 统计行', () => {
  it('多条目：changes / error / warning / info', () => {
    expect(parseTally('119 changes: 39 error, 80 warning, 0 info')).toEqual({
      changes: 119,
      errors: 39,
      warnings: 80,
      infos: 0,
    })
  })

  it('单条目走单数形态', () => {
    expect(parseTally('1 change: 1 error, 0 warning, 0 info')).toEqual({
      changes: 1,
      errors: 1,
      warnings: 0,
      infos: 0,
    })
  })

  it('零差异（`No changes detected`）读成全 0，而不是「读不到」', () => {
    expect(parseTally('No changes detected')).toEqual({
      changes: 0,
      errors: 0,
      warnings: 0,
      infos: 0,
    })
  })

  it('全部 change 被两份 ignore 吃掉（`No breaking changes to report…`）也读成全 0', () => {
    // C12 收紧到 --fail-on WARN 且全部条目入账后，1.41.0 打的是这句（不是 No changes）
    expect(parseTally('No breaking changes to report, but the specs are different.')).toEqual({
      changes: 0,
      errors: 0,
      warnings: 0,
      infos: 0,
    })
  })

  it('读不到统计行 ⇒ null（调用方用通用文案兜底，不瞎猜）', () => {
    expect(parseTally('')).toBeNull()
    expect(parseTally('something went wrong')).toBeNull()
  })
})

describe('isCi —— 本地跳过 / CI 判红的分派开关', () => {
  it('isCi：GITHUB_ACTIONS=true（大小写不敏感）才算 CI', () => {
    expect(isCi({ GITHUB_ACTIONS: 'true' })).toBe(true)
    expect(isCi({ GITHUB_ACTIONS: 'TRUE' })).toBe(true)
    expect(isCi({ GITHUB_ACTIONS: 'false' })).toBe(false)
    expect(isCi({})).toBe(false)
  })
})

/** 账本里的变更行（去掉空行与 # 注释） */
function ledgerLines(rel: string): string[] {
  return readFileSync(path.join(REPO_ROOT, rel), 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '' && !line.trimStart().startsWith('#'))
}

interface RawChange {
  id: string
  text: string
  level: number
  operation: string
  path: string
  fingerprint: string
}

const CHANGE_ERROR: RawChange = {
  id: 'api-path-removed-without-deprecation',
  text: 'API path removed without deprecation',
  level: 3,
  operation: 'GET',
  path: '/system/auth/policy/{clientType}',
  fingerprint: 'aaaaaaaaaaaa',
}

const CHANGE_WARN: RawChange = {
  id: 'response-required-property-removed',
  text: 'removed the required property `allOf[subschema #1]/data/items` from the response with the `200` status',
  level: 2,
  operation: 'GET',
  path: '/auth/sessions',
  fingerprint: 'bbbbbbbbbbbb',
}

const APPROVAL_ERROR = {
  severity: 'error',
  kind: CHANGE_ERROR.id,
  fingerprint: CHANGE_ERROR.fingerprint,
} as const

const APPROVAL_WARN = {
  severity: 'warning',
  kind: CHANGE_WARN.id,
  fingerprint: CHANGE_WARN.fingerprint,
} as const

function approvalLedger(
  entries: ReadonlyArray<{ severity: string; kind: string; fingerprint: string }> = [
    APPROVAL_ERROR,
    APPROVAL_WARN,
  ],
): Record<string, unknown> {
  return {
    batch: 'test-batch',
    baselineRef: 'origin/main',
    baselineCommit: '0'.repeat(40),
    rationale: 'test rationale',
    counts: {
      error: entries.filter((entry) => entry.severity === 'error').length,
      warning: entries.filter((entry) => entry.severity === 'warning').length,
    },
    entries,
  }
}

function parsedChanges(...changes: RawChange[]) {
  return parseBreakingChangesJson(JSON.stringify(changes))
}

describe('oasdiff JSON changelist 解析', () => {
  it('level 3 → error / level 2 → warning；保留 kind（id）/ fingerprint / operation / path / text', () => {
    expect(parsedChanges(CHANGE_ERROR, CHANGE_WARN)).toEqual([
      {
        severity: 'error',
        kind: CHANGE_ERROR.id,
        fingerprint: CHANGE_ERROR.fingerprint,
        method: 'GET',
        path: CHANGE_ERROR.path,
        text: CHANGE_ERROR.text,
      },
      {
        severity: 'warning',
        kind: CHANGE_WARN.id,
        fingerprint: CHANGE_WARN.fingerprint,
        method: 'GET',
        path: CHANGE_WARN.path,
        text: CHANGE_WARN.text,
      },
    ])
  })

  it('非法 JSON / 非数组 / 未知 level / 缺字段 / 重复 fingerprint 都 fail loudly', () => {
    expect(() => parseBreakingChangesJson('not json')).toThrow()
    expect(() => parseBreakingChangesJson('{}')).toThrow()
    expect(() =>
      parseBreakingChangesJson(JSON.stringify([{ ...CHANGE_ERROR, level: 1 }])),
    ).toThrow()
    const { fingerprint: _drop, ...withoutFingerprint } = CHANGE_ERROR
    expect(() => parseBreakingChangesJson(JSON.stringify([withoutFingerprint]))).toThrow()
    expect(() => parseBreakingChangesJson(JSON.stringify([CHANGE_ERROR, CHANGE_ERROR]))).toThrow(
      /重复 fingerprint/,
    )
  })
})

describe('fingerprint 审批账本校验', () => {
  it('合法账本：读出 metadata / counts / entries', () => {
    const ledger = loadFingerprintApprovals(JSON.stringify(approvalLedger()))
    expect(ledger.entries).toEqual([APPROVAL_ERROR, APPROVAL_WARN])
    expect(ledger.counts).toEqual({ error: 1, warning: 1 })
    expect(ledger.batch).toBe('test-batch')
  })

  it('格式错 / 缺字段 / 非法 severity / 重复 fingerprint / counts 不一致（批准条目缺失）都抛错', () => {
    expect(() => loadFingerprintApprovals('{oops')).toThrow()
    expect(() => loadFingerprintApprovals('[]')).toThrow()
    for (const key of ['batch', 'baselineRef', 'baselineCommit', 'rationale']) {
      const broken = approvalLedger()
      delete broken[key]
      expect(() => loadFingerprintApprovals(JSON.stringify(broken)), key).toThrow()
    }
    expect(() =>
      loadFingerprintApprovals(
        JSON.stringify(approvalLedger([{ ...APPROVAL_ERROR, severity: 'info' }])),
      ),
    ).toThrow()
    expect(() =>
      loadFingerprintApprovals(JSON.stringify(approvalLedger([{ ...APPROVAL_ERROR, kind: '' }]))),
    ).toThrow()
    expect(() =>
      loadFingerprintApprovals(JSON.stringify(approvalLedger([APPROVAL_ERROR, APPROVAL_ERROR]))),
    ).toThrow(/重复/)
    const missingOne = approvalLedger([APPROVAL_ERROR]) as {
      counts: { error: number; warning: number }
    }
    missingOne.counts = { error: 1, warning: 1 }
    expect(() => loadFingerprintApprovals(JSON.stringify(missingOne))).toThrow(
      /counts 与 entries 不一致/,
    )
  })
})

describe('fingerprint 审批 ↔ changelist 对账', () => {
  it('已批准变更还原成 `METHOD /path text` 行（ERR / WARN 分流）；多一条未批准变更不产生 ignore 行', () => {
    const ledger = loadFingerprintApprovals(JSON.stringify(approvalLedger()))
    const unapproved: RawChange = {
      ...CHANGE_WARN,
      fingerprint: 'cccccccccccc',
      path: '/auth/extra',
    }
    const resolved = resolveFingerprintApprovals(
      parsedChanges(CHANGE_ERROR, CHANGE_WARN, unapproved),
      ledger,
    )
    expect(resolved.errorLines).toEqual([`GET ${CHANGE_ERROR.path} ${CHANGE_ERROR.text}`])
    expect(resolved.warningLines).toEqual([`GET ${CHANGE_WARN.path} ${CHANGE_WARN.text}`])
    expect(resolved.approved).toEqual({ error: 1, warning: 1 })
    expect(resolved.unused).toEqual([])
    // 未批准的那条（/auth/extra）不在 ignore 行里 —— 最终 --fail-on WARN 会照常判红
    expect([...resolved.errorLines, ...resolved.warningLines].join('\n')).not.toContain(
      '/auth/extra',
    )
  })

  it('账本 severity / kind 与 oasdiff 实际输出不一致 → 抛错（批准的不是这条变更）', () => {
    const wrongSeverity = loadFingerprintApprovals(
      JSON.stringify(approvalLedger([{ ...APPROVAL_ERROR, severity: 'warning' }])),
    )
    expect(() => resolveFingerprintApprovals(parsedChanges(CHANGE_ERROR), wrongSeverity)).toThrow(
      /severity 与本次 oasdiff 输出不一致/,
    )

    const wrongKind = loadFingerprintApprovals(
      JSON.stringify(approvalLedger([{ ...APPROVAL_ERROR, kind: 'some-other-check' }])),
    )
    expect(() => resolveFingerprintApprovals(parsedChanges(CHANGE_ERROR), wrongKind)).toThrow(
      /kind 与本次 oasdiff 输出不一致/,
    )
  })

  it('账本里已不在本次 diff 的 fingerprint 只进 unused（不阻断），不伪造 ignore 行', () => {
    const ledger = loadFingerprintApprovals(
      JSON.stringify(
        approvalLedger([
          APPROVAL_ERROR,
          APPROVAL_WARN,
          { severity: 'warning', kind: 'stale-check', fingerprint: 'dddddddddddd' },
        ]),
      ),
    )
    const resolved = resolveFingerprintApprovals(parsedChanges(CHANGE_ERROR, CHANGE_WARN), ledger)
    expect(resolved.approved).toEqual({ error: 1, warning: 1 })
    expect(resolved.unused).toEqual(['dddddddddddd'])
  })

  it('同文本不同 fingerprint 的未批准变更必须进 unapproved（文本 ignore 不能当审批）', () => {
    const ledger = loadFingerprintApprovals(JSON.stringify(approvalLedger()))
    // 与已批准变更 method / path / text 逐字相同，但 fingerprint 不同 —— oasdiff 文本 ignore 会误放行
    const lookalike: RawChange = { ...CHANGE_ERROR, fingerprint: 'eeeeeeeeeeee' }
    const changes = parsedChanges(CHANGE_ERROR, lookalike)
    const resolved = resolveFingerprintApprovals(changes, ledger)
    expect(resolved.errorLines).toEqual([`GET ${CHANGE_ERROR.path} ${CHANGE_ERROR.text}`])

    const { unapproved, approvedByTextLedger } = findUnapprovedChanges(changes, ledger, {
      approvedText: '',
      warnText: '',
    })
    expect(approvedByTextLedger).toBe(0)
    expect(unapproved).toHaveLength(1)
    expect(unapproved[0]!.fingerprint).toBe('eeeeeeeeeeee')
    // 关键：两条变更还原出的 ignore 行逐字相同；只看二次 oasdiff 的文本 ignore 会把它一并放行
    expect(unapproved[0]!.line).toBe(resolved.errorLines[0])
    expect(changeIgnoreLine(changes[0]!)).toBe(unapproved[0]!.line)
  })

  it('审批只认原始文本账本：同文本在原始文本账本里才算已批准，不在则未批准', () => {
    const ledger = loadFingerprintApprovals(JSON.stringify(approvalLedger([APPROVAL_ERROR])))
    const lookalike: RawChange = { ...CHANGE_ERROR, fingerprint: 'eeeeeeeeeeee' }
    const changes = parsedChanges(lookalike)
    expect(
      findUnapprovedChanges(changes, ledger, { approvedText: '', warnText: '' }).unapproved,
    ).toHaveLength(1)

    const line = `GET ${CHANGE_ERROR.path} ${CHANGE_ERROR.text}`
    const matched = findUnapprovedChanges(changes, ledger, {
      approvedText: `${line}\n`,
      warnText: '',
    })
    expect(matched.unapproved).toEqual([])
    expect(matched.approvedByTextLedger).toBe(1)
  })

  it('文本账本注释 / 空行不参与审批，且按严重级各认各的账本（ERR 行不能放行 WARN）', () => {
    const parsed = parsedChanges(CHANGE_WARN)
    const line = changeIgnoreLine(parsed[0]!)
    expect(
      findUnapprovedChanges(parsed, null, { approvedText: `${line}\n`, warnText: '' }).unapproved,
    ).toHaveLength(1)
    const matched = findUnapprovedChanges(parsed, null, {
      approvedText: '',
      warnText: `# comment\n\n${line}\n`,
    })
    expect(matched.unapproved).toEqual([])
    expect(matched.approvedByTextLedger).toBe(1)
  })

  it('mergeIgnoreLedger：旧文本账本内容仍生效（注释 / 既有多行保留、与 fingerprint 行合并、去重）', () => {
    const merged = mergeIgnoreLedger(
      '# header\nGET /legacy/app err text\nGET /legacy/app err text\n\n',
      ['GET /new/app warn text', 'GET /legacy/app err text'],
    )
    expect(merged).toContain('# header')
    expect(merged.match(/^GET \/legacy\/app err text$/gm)).toHaveLength(1)
    expect(merged).toContain('GET /new/app warn text')
    expect(merged.endsWith('\n')).toBe(true)
    expect(mergeIgnoreLedger('', [])).toBe('')
    expect(mergeIgnoreLedger('', ['GET /only line'])).toBe('GET /only line\n')
  })
})

describe('已批准的 breaking 账本（文本 + fingerprint）', () => {
  it('每行都是 `METHOD /path <说明>` 形态（ignore 的匹配靠这三段；空表合法）', () => {
    // 合并进 main 后整表清空（甚至删文件）是文档承诺的路径：空表 = 无已批准项，
    // contract:diff 照常按 --fail-on WARN 出结果。所以这里只钉行形态，**不**要求非空。
    for (const rel of [APPROVED_BREAKINGS_FILE, WARN_IGNORE_FILE]) {
      const bad = ledgerLines(rel).filter(
        // 允许根路径 `GET /`（`\S*`）；其余路径仍须非空且带说明。
        (line) => !/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) \/\S* \S+/.test(line.trim()),
      )
      expect(bad, `${rel} 有非 \`METHOD /path <说明>\` 形态的行`).toEqual([])
    }
  })

  it('round18 批次：文本账本已清空，批准改由 fingerprint 账本承载（53 条 = 5 ERR / 48 WARN）', () => {
    // 本轮一次性快照（旧 1410 行都是已进 main 的死行，按生命周期清空）；合并入 main 后
    // fingerprint 账本也可删除，届时本用例随账本一起删。
    expect(ledgerLines(APPROVED_BREAKINGS_FILE)).toEqual([])
    expect(ledgerLines(WARN_IGNORE_FILE)).toEqual([])

    const ledgerPath = path.join(REPO_ROOT, APPROVED_FINGERPRINTS_FILE)
    const ledgerText = readFileSync(ledgerPath, 'utf8')
    const raw = JSON.parse(ledgerText) as { entries: Array<Record<string, unknown>> }
    const ledger = loadFingerprintApprovals(ledgerText)
    expect(ledger.entries).toHaveLength(53)
    expect(ledger.counts).toEqual({ error: 5, warning: 48 })
    expect(new Set(ledger.entries.map((entry) => entry.fingerprint)).size).toBe(53)

    // 条目只允许 { severity, kind, fingerprint }：不把变更的 path / text（会含旧术语）写回仓库
    for (const entry of raw.entries) {
      expect(Object.keys(entry).sort()).toEqual(['fingerprint', 'kind', 'severity'])
    }

    const byKind = ledger.entries.reduce<Record<string, number>>((acc, entry) => {
      const key = `${entry.severity}:${entry.kind}`
      acc[key] = (acc[key] ?? 0) + 1
      return acc
    }, {})
    expect(byKind).toEqual({
      'error:api-path-removed-without-deprecation': 3,
      'error:request-parameter-enum-value-removed': 2,
      'warning:request-property-removed': 4,
      'warning:request-parameter-removed': 2,
      'warning:response-required-property-removed': 42,
    })
  })

  it('真实仓库（有 oasdiff 且有 main 基线时）：整轮 contract:diff 全批准 → exit 0', async () => {
    // 单元测试环境通常不装 oasdiff，CI 的 openapi job 才是权威闸门；两样都具备才跑真实命令。
    if (!hasOasdiffBinary() || pickBaselineRef() === null) return
    await expect(main()).resolves.toBeUndefined()
  }, 180_000)
})
