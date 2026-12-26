/* eslint-disable no-template-curly-in-string -- 这里断言的就是 workflow 里的 GitHub Actions 表达式字面量 */
/**
 * diagnose-server 工作流：输入边界与采集信号的回归用例。
 *
 * 1) `tail_lines` 是手动触发的 number 输入，不代表可信：远端统一归一化到 1..500，
 *    空/非纯数字回落 40，只把归一化后的值交给 `docker logs --tail`。
 * 2) 采集器仍单段失败不截断后续段、job 不变红，但关键段失败/空结果要转成 `::warning::`
 *    与末尾「采集摘要」，避免全绿被误读成「采集成功 / 数据齐全」。
 * 行为用例抽出 workflow 的远端脚本在 bash 里用桩执行；日志脱敏不在本轮范围（见报告）。
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
import { REPO_ROOT } from '../../lib/repo-root.ts'
import { findBash } from '../check-workflow-shell.ts'

interface WorkflowInput {
  description?: string
  required?: boolean
  type?: string
  default?: unknown
}

interface WorkflowStep {
  name?: string
  uses?: string
  env?: Record<string, string>
  with?: {
    script?: string
    envs?: string
    command_timeout?: string
    [key: string]: unknown
  }
}

interface WorkflowJob {
  name?: string
  'timeout-minutes'?: number
  steps?: WorkflowStep[]
}

interface WorkflowDoc {
  on?: {
    push?: unknown
    pull_request?: unknown
    workflow_dispatch?: { inputs?: Record<string, WorkflowInput> }
  }
  permissions?: Record<string, string>
  jobs: Record<string, WorkflowJob>
}

const workflow = parseYaml(
  readFileSync(join(REPO_ROOT, '.github/workflows/diagnose-server.yml'), 'utf8'),
) as WorkflowDoc

const job = workflow.jobs.diagnose
const step = job?.steps?.[0]
const script = step?.with?.script ?? ''

describe('diagnose-server.yml —— 输入声明与接线', () => {
  it('仅手动触发，权限仍只有 contents: read', () => {
    expect(workflow.on?.workflow_dispatch).toBeDefined()
    expect(workflow.on?.push).toBeUndefined()
    expect(workflow.on?.pull_request).toBeUndefined()
    expect(workflow.permissions).toEqual({ contents: 'read' })
  })

  it('tail_lines 仍是 number 输入（默认 40），说明写明 1..500 的范围与越界处理', () => {
    const input = workflow.on?.workflow_dispatch?.inputs?.tail_lines
    expect(input?.type).toBe('number')
    expect(input?.default).toBe(40)
    expect(input?.required).toBe(false)
    expect(input?.description).toContain('1..500')
    expect(input?.description).toContain('钳')
    expect(input?.description).toContain('回落 40')
  })

  it('tail_lines 经 step env 接 inputs.tail_lines，并经 envs 传入远端脚本', () => {
    expect(Object.keys(workflow.jobs)).toEqual(['diagnose'])
    expect(step?.uses).toBe('appleboy/ssh-action@v1.2.5')
    expect(step?.env?.TAIL_LINES?.trim()).toBe('${{ inputs.tail_lines }}')
    expect((step?.with?.envs ?? '').split(',').map((name) => name.trim())).toContain('TAIL_LINES')
    expect(step?.with?.command_timeout).toBe('5m')
    expect(job?.['timeout-minutes']).toBe(10)
  })
})

describe('diagnose-server.yml —— 采集脚本结构', () => {
  const segmentLines = () =>
    script.split('\n').filter((line) => line.trimStart().startsWith('run_segment '))

  it('七个关键采集段都经 run_segment 执行，失败/空结果走 ::warning:: 与末尾摘要', () => {
    expect(script).toContain('run_segment() {')
    expect(script).toContain('record_issue() {')
    expect(script).toContain('return 0')
    expect(script).toContain('::warning::')
    expect(script).toContain('job 绿≠采集成功')
    expect(script).toContain('job 绿≠数据齐全')
    expect(script).toContain('=== 采集摘要（job 绿≠采集成功）===')

    expect(segmentLines()).toHaveLength(7)
    for (const needle of [
      'docker ps -a --format',
      'docker logs walnut-backend --tail "$TAIL_LINES"',
      'docker logs walnut-worker --tail "$TAIL_LINES"',
      'docker exec walnut-backend sh -c',
      'docker exec prod-postgres psql',
      'df -hP /',
    ]) {
      expect(
        segmentLines().some((line) => line.includes(needle)),
        `${needle} 应经 run_segment 执行`,
      ).toBe(true)
    }
  })

  it('原来的裸 `|| true` 吞错写法不再回归；--tail 仍加引号', () => {
    expect(script).not.toMatch(/docker (?:logs|ps|exec)[^\n]*\|\|\s*true/)
    expect(script).not.toMatch(/df -h[^\n]*\|\|\s*true/)
    expect(script).toContain('--tail "$TAIL_LINES"')
    expect(script).toContain('case "${TAIL_LINES:-}" in')
    expect(script).toContain("''|*[!0-9]*)")
    expect(script).toContain('TAIL_LINES=500')
    expect(script).toContain('TAIL_LINES=1')
    expect(script).toContain('TAIL_LINES=40')
  })
})

const bash = findBash()
const run = bash === null ? it.skip : it

type SegmentKey = 'ps' | 'backend' | 'worker' | 'image' | 'pg' | 'df'

/** workflow 里七个采集段在告警/摘要里使用的段名（顺序即采集顺序） */
const SEGMENTS = [
  '容器列表（docker ps -a）',
  'backend 日志',
  'worker 日志',
  'backend 镜像内容核查',
  'PostgreSQL 表清单（\\dt）',
  'PostgreSQL 角色清单（\\du）',
  '根分区磁盘',
]

interface RunOptions {
  tailLines?: string
  fail?: SegmentKey | 'all'
  empty?: SegmentKey | 'all'
  cdFails?: boolean
  envFile?: boolean
}

interface RunResult {
  status: number | null
  output: string
  warnings: string[]
  tailCalls: string[]
}

/**
 * 远端脚本运行桩：
 * - docker / df / cd 用函数覆盖，不碰真实容器、磁盘与部署目录；
 * - 每个被调用的命令先打一行 `DOCKER_CALL:` / `DF_CALL:` 标记，既是段内输出也便于断言参数；
 * - `STUB_FAIL=<key|all>` 让对应命令返回 1（stderr 有错误行），`STUB_EMPTY=<key|all>` 让它返回 0
 *   且零输出；`STUB_CD_FAIL=1` 模拟部署目录不可进入；
 * - 空结果分支必须在打标记之前 return，否则桩自己的标记会把「空」填成非空。
 */
const STUBS = [
  'stub_fails() { [ "${STUB_FAIL:-}" = "all" ] || [ "${STUB_FAIL:-}" = "$1" ]; }',
  'stub_empty() { [ "${STUB_EMPTY:-}" = "all" ] || [ "${STUB_EMPTY:-}" = "$1" ]; }',
  'docker() {',
  '  case "$1 $2" in',
  '    "ps -a")',
  '      if stub_empty ps; then return 0; fi',
  '      printf \'DOCKER_CALL: %s\\n\' "$*"',
  "      if stub_fails ps; then printf 'PS_ERROR_LINE\\n' >&2; return 1; fi",
  "      printf 'CONTAINER_LINE: walnut-backend|example/backend:v1|Up 1 hour\\n'",
  '      return 0',
  '      ;;',
  '    "logs walnut-backend")',
  '      if stub_empty backend; then return 0; fi',
  '      printf \'DOCKER_CALL: %s\\n\' "$*"',
  "      if stub_fails backend; then printf 'BACKEND_ERROR_LINE\\n' >&2; return 1; fi",
  "      printf 'BACKEND_LOG_LINE\\n'",
  '      return 0',
  '      ;;',
  '    "logs walnut-worker")',
  '      if stub_empty worker; then return 0; fi',
  '      printf \'DOCKER_CALL: %s\\n\' "$*"',
  "      if stub_fails worker; then printf 'WORKER_ERROR_LINE\\n' >&2; return 1; fi",
  "      printf 'WORKER_LOG_LINE\\n'",
  '      return 0',
  '      ;;',
  '    "exec walnut-backend")',
  '      if stub_empty image; then return 0; fi',
  '      printf \'DOCKER_CALL: %s\\n\' "$*"',
  "      if stub_fails image; then printf 'IMAGE_ERROR_LINE\\n' >&2; return 1; fi",
  "      printf 'node_modules/typeorm/typeorm.js\\nnode_modules/typeorm/cli.js\\n'",
  "      printf 'dist/apps/cli/src/data-source.cli.js\\n'",
  '      return 0',
  '      ;;',
  '    "exec prod-postgres")',
  '      if stub_empty pg; then return 0; fi',
  '      printf \'DOCKER_CALL: %s\\n\' "$*"',
  "      if stub_fails pg; then printf 'PG_ERROR_LINE\\n' >&2; return 1; fi",
  "      printf 'PG_RESULT_LINE\\n'",
  '      return 0',
  '      ;;',
  '  esac',
  '  printf \'DOCKER_CALL: %s\\n\' "$*"',
  '  return 0',
  '}',
  'df() {',
  '  if stub_empty df; then return 0; fi',
  '  printf \'DF_CALL: %s\\n\' "$*"',
  "  if stub_fails df; then printf 'DF_ERROR_LINE\\n' >&2; return 1; fi",
  "  printf 'Filesystem Size Used Avail Use%% Mounted on\\n/dev/vda1 40G 12G 28G 30%% /\\n'",
  '  return 0',
  '}',
  'cd() {',
  '  if [ "${STUB_CD_FAIL:-0}" = "1" ]; then return 1; fi',
  '  return 0',
  '}',
].join('\n')

function runScript(options: RunOptions = {}): RunResult {
  const root = mkdtempSync(join(tmpdir(), 'walnut-diagnose-workflow-'))
  try {
    const deployDir = join(root, 'deploy')
    mkdirSync(deployDir, { recursive: true })
    if (options.envFile !== false) {
      writeFileSync(
        join(deployDir, '.env'),
        'POSTGRES_USER="walnut"\nPOSTGRES_DB="walnut"\n',
        'utf8',
      )
    }
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      STUB_FAIL: options.fail ?? '',
      STUB_EMPTY: options.empty ?? '',
      STUB_CD_FAIL: options.cdFails ? '1' : '0',
    }
    delete env.TAIL_LINES
    if (options.tailLines !== undefined) env.TAIL_LINES = options.tailLines

    const result = spawnSync(bash!, ['-c', `${STUBS}\n${script}`], {
      cwd: deployDir,
      encoding: 'utf8',
      env,
    })
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
    const lines = output.split(/\r?\n/)
    return {
      status: result.status,
      output,
      warnings: lines
        .filter((line) => line.startsWith('::warning::'))
        .map((line) => line.slice('::warning::'.length)),
      tailCalls: [
        ...output.matchAll(/^DOCKER_CALL: logs walnut-(?:backend|worker) --tail (\S+)\r?$/gm),
      ].map((match) => match[1]!),
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

/** 单引号包裹的 bash 字面量（用例里的输入原样传入，不经二次求值） */
function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`
}

describe('diagnose-server.yml —— 远端脚本行为', () => {
  run('全部采集段有输出时不告警，七段采集与摘要完整', () => {
    const result = runScript({ tailLines: '40' })
    expect(result.status).toBe(0)
    expect(result.warnings).toEqual([])
    for (const expected of [
      '=== 容器列表（docker ps -a）===',
      '=== backend 日志（tail 40）===',
      '=== worker 日志（tail 40）===',
      '=== backend 镜像内容核查（migration 依赖）===',
      '=== PostgreSQL 表清单（\\dt）===',
      '=== PostgreSQL 角色清单（\\du）===',
      '=== 根分区磁盘（df -hP /）===',
      'CONTAINER_LINE: walnut-backend|example/backend:v1|Up 1 hour',
      'BACKEND_LOG_LINE',
      'WORKER_LOG_LINE',
      'typeorm.js',
      'cli.js',
      'data-source.cli.js',
      'PG_RESULT_LINE',
      'DF_CALL: -hP /',
      'DOCKER_CALL: logs walnut-backend --tail 40',
      'DOCKER_CALL: logs walnut-worker --tail 40',
      'DOCKER_CALL: exec prod-postgres psql -U walnut -d walnut -c \\dt',
      'DOCKER_CALL: exec prod-postgres psql -U walnut -d walnut -c \\du',
      '=== 采集摘要（job 绿≠采集成功）===',
      '所有采集段均有输出（exit 0）；仍需逐段阅读内容判断证据是否齐全。',
    ]) {
      expect(result.output, expected).toContain(expected)
    }
  })

  run('tail_lines 归一化片段逐例验证：1..500 钳制、非纯数字回落 40 且告警', () => {
    const normalizeStart = script.indexOf('case "${TAIL_LINES:-}" in')
    expect(normalizeStart, '远端脚本应保留 tail_lines 的 case 归一化片段').toBeGreaterThanOrEqual(0)
    const rest = script.slice(normalizeStart)
    const match = /^[ \t]*esac[ \t]*\r?$/m.exec(rest)
    expect(match, '归一化片段应以 esac 结束').not.toBeNull()
    const normalizeBlock = rest.slice(0, match!.index + match![0].length)

    const cases: Array<{ raw: string | undefined; expected: string; warning: string | null }> = [
      { raw: '40', expected: '40', warning: null },
      { raw: '1', expected: '1', warning: null },
      { raw: '500', expected: '500', warning: null },
      { raw: '000040', expected: '40', warning: null },
      { raw: '0', expected: '1', warning: '小于下限 1，已钳到 1' },
      { raw: '0000', expected: '1', warning: '小于下限 1，已钳到 1' },
      { raw: '501', expected: '500', warning: '超过上限 500，已钳到 500' },
      {
        raw: '9999999999999999999999999999999999999999',
        expected: '500',
        warning: '超过上限 500，已钳到 500',
      },
      { raw: '', expected: '40', warning: '为空或非纯数字，已回落默认值 40' },
      { raw: undefined, expected: '40', warning: '为空或非纯数字，已回落默认值 40' },
      { raw: '-5', expected: '40', warning: '为空或非纯数字，已回落默认值 40' },
      { raw: '12.5', expected: '40', warning: '为空或非纯数字，已回落默认值 40' },
      { raw: '1e2', expected: '40', warning: '为空或非纯数字，已回落默认值 40' },
      { raw: 'abc', expected: '40', warning: '为空或非纯数字，已回落默认值 40' },
      { raw: '40; echo pwned', expected: '40', warning: '为空或非纯数字，已回落默认值 40' },
      { raw: ' 40', expected: '40', warning: '为空或非纯数字，已回落默认值 40' },
      { raw: '40 ', expected: '40', warning: '为空或非纯数字，已回落默认值 40' },
      { raw: '40\n500', expected: '40', warning: '为空或非纯数字，已回落默认值 40' },
    ]

    const harness = [
      'set -u',
      'record_issue() { printf \'::warning::%s\\n\' "$1"; }',
      'normalize_tail() {',
      normalizeBlock,
      '  printf \'RESULT=%s\\n\' "$TAIL_LINES"',
      '}',
      ...cases.flatMap(({ raw }, index) => [
        `printf '%s\\n' '---CASE ${index}---'`,
        raw === undefined ? 'unset TAIL_LINES' : `TAIL_LINES=${shellQuote(raw)}`,
        'normalize_tail',
      ]),
    ].join('\n')
    const result = spawnSync(bash!, ['-c', harness], {
      encoding: 'utf8',
      env: { ...process.env, TAIL_LINES: 'stale' },
    })
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
    expect(result.status).toBe(0)
    expect(output).not.toMatch(/integer expression expected|Illegal number/)

    const sections = new Map<number, { warnings: string[]; tail: string | null }>()
    let current: { warnings: string[]; tail: string | null } | null = null
    for (const line of (result.stdout ?? '').split(/\r?\n/)) {
      const marker = /^---CASE (\d+)---$/.exec(line)
      if (marker) {
        current = { warnings: [], tail: null }
        sections.set(Number(marker[1]), current)
        continue
      }
      if (current === null) continue
      if (line.startsWith('::warning::')) current.warnings.push(line.slice('::warning::'.length))
      if (line.startsWith('RESULT=')) current.tail = line.slice('RESULT='.length)
    }
    expect(sections.size).toBe(cases.length)

    cases.forEach(({ raw, expected, warning }, index) => {
      const label = JSON.stringify(raw)
      const section = sections.get(index)
      expect(section, `${label} 应输出一段结果`).toBeDefined()
      expect(section?.tail, label).toBe(expected)
      if (warning === null) {
        expect(section?.warnings, label).toEqual([])
      } else {
        expect(section?.warnings, label).toHaveLength(1)
        expect(section?.warnings[0], label).toContain(warning)
      }
    })
  })

  run(
    '完整脚本里 docker logs 只拿到归一化后的值（0/超限/超大数/非法输入/空值）',
    () => {
      const cases: Array<{ raw: string; expected: string; warning: string }> = [
        { raw: '0', expected: '1', warning: '小于下限 1，已钳到 1' },
        { raw: '501', expected: '500', warning: '超过上限 500，已钳到 500' },
        {
          raw: '9999999999999999999999999999999999999999',
          expected: '500',
          warning: '超过上限 500，已钳到 500',
        },
        { raw: '40; echo pwned', expected: '40', warning: '为空或非纯数字，已回落默认值 40' },
        { raw: '', expected: '40', warning: '为空或非纯数字，已回落默认值 40' },
      ]
      for (const { raw, expected, warning } of cases) {
        const label = JSON.stringify(raw)
        const result = runScript({ tailLines: raw })
        expect(result.status, label).toBe(0)
        expect(result.tailCalls, label).toEqual([expected, expected])
        expect(result.output, label).not.toMatch(/integer expression expected|Illegal number/)
        expect(result.warnings, label).toHaveLength(1)
        expect(result.warnings[0], label).toContain(warning)
        expect(result.output, label).toContain(`- ${result.warnings[0]}`)
        expect(result.output, label).toContain('=== 采集摘要（job 绿≠采集成功）===')
      }
    },
    60_000,
  )

  run('七段全部非 0 退出：脚本仍 exit 0 且段段继续，逐段告警并汇总 7 条', () => {
    const result = runScript({ tailLines: '40', fail: 'all' })
    expect(result.status, '采集段失败不应让 job 变红').toBe(0)
    expect(result.warnings).toHaveLength(SEGMENTS.length)
    for (const segment of SEGMENTS) {
      const expected = `采集段「${segment}」失败（exit 1）`
      expect(result.warnings.join('\n'), segment).toContain(expected)
      expect(result.output, segment).toContain(`- ${expected}`)
    }
    for (const line of [
      'PS_ERROR_LINE',
      'BACKEND_ERROR_LINE',
      'WORKER_ERROR_LINE',
      'IMAGE_ERROR_LINE',
      'PG_ERROR_LINE',
      'DF_ERROR_LINE',
    ]) {
      expect(result.output, `${line} 证明该段 stderr 也被采回`).toContain(line)
    }
    expect(result.warnings.join('\n')).toContain('job 绿≠采集成功')
    expect(result.output).toContain('本次采集有以下异常/校正')
  })

  run('七段全部 exit 0 但零输出：仍告警空结果并继续，不把空数据当成功', () => {
    const result = runScript({ tailLines: '40', empty: 'all' })
    expect(result.status, '空结果不应让 job 变红').toBe(0)
    expect(result.warnings).toHaveLength(SEGMENTS.length)
    for (const segment of SEGMENTS) {
      const expected = `采集段「${segment}」空结果（exit 0 但无输出）`
      expect(result.warnings.join('\n'), segment).toContain(expected)
      expect(result.output, segment).toContain(`- ${expected}`)
    }
    expect(result.warnings.join('\n')).toContain('job 绿≠数据齐全')
    expect(result.output).toContain('本次采集有以下异常/校正')
    expect(result.output).not.toContain('DOCKER_CALL:')
    expect(result.output).not.toContain('DF_CALL:')
  })

  run('无法进入部署目录时告警，但其余采集段继续', () => {
    const result = runScript({ tailLines: '40', cdFails: true })
    expect(result.status).toBe(0)
    expect(result.warnings).toHaveLength(1)
    expect(result.warnings[0]).toContain('无法进入部署目录 /home/ubuntu/walnut-admin/deploy')
    expect(result.output).toContain('- 无法进入部署目录 /home/ubuntu/walnut-admin/deploy')
    expect(result.output).toContain('BACKEND_LOG_LINE')
    expect(result.output).toContain('PG_RESULT_LINE')
    expect(result.output).toContain('DF_CALL: -hP /')
  })

  run('部署 .env 不可读时告警，并明确 PG 段用了回落用户名/库名', () => {
    const result = runScript({ tailLines: '40', envFile: false })
    expect(result.status).toBe(0)
    expect(result.warnings).toHaveLength(1)
    expect(result.warnings[0]).toContain('部署目录的 .env 不可读')
    expect(result.output).toContain(
      'DOCKER_CALL: exec prod-postgres psql -U postgres -d postgres -c \\dt',
    )
    expect(result.output).toContain('PG_RESULT_LINE')
  })
})
