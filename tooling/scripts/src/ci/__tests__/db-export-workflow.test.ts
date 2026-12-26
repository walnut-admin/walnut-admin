/* eslint-disable no-template-curly-in-string -- 断言 GitHub Actions 表达式字面量与假 docker 的 shell 参数展开 */
/**
 * db-export.yml 静态与行为约束：失败清理、Summary 输入安全与未脱敏文案口径。
 * - 开始前清残留；Export EXIT trap 清容器临时目录并保留原始退出码；artifact 上传后的 always
 *   Cleanup 才清服务器宿主 out，Download 失败也不能把真实数据留到下次。
 * - Summary 只展示 Package 校验后输出的 only；失败时说明 artifact 可用性与服务器清理状态。
 * - anonymize=false 仍套 seed 裁剪（sys_user 只留 visitor/admin 等），不是整库原样 dump。
 * 行为用例在临时目录用假 docker 执行 workflow 抽出的真实 shell；不连接真实 SSH / Docker。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
import { REPO_ROOT } from '../../lib/repo-root.ts'
import { findBash } from '../check-workflow-shell.ts'

interface WorkflowStep {
  name?: string
  id?: string
  uses?: string
  if?: string
  env?: Record<string, string>
  run?: string
  'continue-on-error'?: boolean | string
  with?: {
    script?: string
    envs?: string
    source?: string
    target?: string
    path?: string
    name?: string
    'retention-days'?: number
    'if-no-files-found'?: string
    [key: string]: unknown
  }
}

interface WorkflowDoc {
  on: {
    workflow_dispatch?: {
      inputs?: Record<
        string,
        { description?: string; default?: unknown; type?: string; required?: boolean }
      >
    }
  }
  jobs: { export: { steps: WorkflowStep[] } }
}

const workflowRaw = readFileSync(join(REPO_ROOT, '.github/workflows/db-export.yml'), 'utf8')
const workflow = parseYaml(workflowRaw) as WorkflowDoc
const steps = workflow.jobs.export.steps

function stepByName(name: string): WorkflowStep {
  const step = steps.find((item) => item.name === name)
  expect(step, `db-export.yml 里应当有「${name}」步骤`).toBeDefined()
  return step!
}

function stepIndexById(id: string): number {
  const index = steps.findIndex((item) => item.id === id)
  expect(index, `db-export.yml 里应当有 id=${id} 的步骤`).toBeGreaterThan(-1)
  return index
}

const runScriptOf = (step: WorkflowStep): string => step.run ?? step.with?.script ?? ''

const packageStep = stepByName('Package export tooling')
const prepareStep = stepByName('Prepare export directory on server')
const exportStep = stepByName('Export on server')
const downloadStep = stepByName('Download export from server')
const uploadStep = stepByName('Upload artifact (never a release asset)')
const cleanupStep = stepByName('Cleanup server export data')
const summaryStep = stepByName('Summary')
const warningStep = stepByName('Warn when export is not anonymized')

const packageScript = runScriptOf(packageStep)
const prepareScript = runScriptOf(prepareStep)
const exportScript = runScriptOf(exportStep)
const downloadScript = runScriptOf(downloadStep)
const cleanupScript = runScriptOf(cleanupStep)
const summaryScript = runScriptOf(summaryStep)

describe('db-export.yml —— 步骤顺序与 always 清理', () => {
  it('上传 artifact 之后才清理服务器，Summary 最后执行且两者都是 always()', () => {
    expect(uploadStep.uses).toBe('actions/upload-artifact@v7')
    expect(uploadStep.with?.path).toBe('db-export/out/')
    expect(stepIndexById('download')).toBeGreaterThan(steps.indexOf(exportStep))
    expect(stepIndexById('upload')).toBeGreaterThan(stepIndexById('download'))
    expect(stepIndexById('cleanup')).toBeGreaterThan(stepIndexById('upload'))
    expect(steps.indexOf(summaryStep)).toBeGreaterThan(stepIndexById('cleanup'))
    expect(cleanupStep.if).toBe('always()')
    expect(cleanupStep['continue-on-error']).toBeUndefined()
    expect(summaryStep.if).toBe('always()')
    // 不允许把服务器 out 的删除塞回 Download：那里失败时会跳过，且应等 artifact 上传完。
    expect(downloadScript).not.toContain('rm -rf')
    expect(downloadScript).not.toContain('sshpass -e ssh')
  })

  it('prepare 开始前清理宿主旧 out 与容器内旧导出目录', () => {
    expect(prepareScript).toContain(
      'rm -rf "$HOST_ROOT/export-files" "$HOST_ROOT/seed-tooling" "$HOST_ROOT/out"',
    )
    expect(prepareScript).toContain('rm -rf /app/seed-tooling /app/db-export')
    expect(prepareScript.indexOf('rm -rf "$HOST_ROOT/export-files"')).toBeLessThan(
      prepareScript.indexOf('docker exec -T "$BID" rm -rf /app/seed-tooling /app/db-export'),
    )
  })

  it('export 在拷贝前安装 EXIT trap，trap 只清容器内目录并保留原始退出码', () => {
    const trapPos = exportScript.indexOf('trap cleanup_on_exit EXIT')
    expect(trapPos).toBeGreaterThan(-1)
    expect(trapPos).toBeLessThan(exportScript.indexOf('docker cp "$BID":/app/db-export/. "$OUT/"'))
    expect(exportScript).toContain('rc=$?')
    expect(exportScript).toContain('trap - EXIT')
    expect(exportScript).toContain('exit "$rc"')
    const cleanupBody = /cleanup_container\(\) \{([\s\S]*?)\n\}/.exec(exportScript)?.[1] ?? ''
    expect(cleanupBody).toContain('rm -rf /app/seed-tooling /app/db-export')
    expect(cleanupBody).not.toContain('HOST_ROOT/out')
    expect(cleanupBody).not.toContain('rm -rf "$OUT"')
  })

  it('cleanup 脚本清理宿主 out 与容器内目录，任一失败都用非 0 退出', () => {
    expect(cleanupScript).toContain('rm -rf "$HOST_ROOT/out" "$HOST_ROOT/seed-tooling"')
    expect(cleanupScript).toContain('rm -rf /app/seed-tooling /app/db-export')
    expect(cleanupScript).toContain('exit "$status"')
    expect(cleanupScript).not.toContain('continue-on-error')
  })

  it('未新增关闭 host key 校验的位置；仅保留既有 Download scp 的一处残余风险', () => {
    const bypasses = workflowRaw.match(/StrictHostKeyChecking=no/g) ?? []
    expect(bypasses).toHaveLength(1)
    expect(downloadScript).toContain('StrictHostKeyChecking=no')
    expect(prepareScript).not.toContain('StrictHostKeyChecking=no')
    expect(exportScript).not.toContain('StrictHostKeyChecking=no')
    expect(cleanupScript).not.toContain('StrictHostKeyChecking=no')
  })
})

describe('db-export.yml —— Summary 不回显未校验 only 与失败状态文案', () => {
  it('package 在校验通过后才写 step output；Summary 只读该 output', () => {
    expect(packageStep.id).toBe('package')
    expect(packageStep.env?.ONLY?.trim()).toBe('${{ inputs.only }}')
    const validationPos = packageScript.indexOf('case "$ONLY" in')
    const outputPos = packageScript.indexOf('>> "$GITHUB_OUTPUT"')
    expect(validationPos).toBeGreaterThan(-1)
    expect(outputPos).toBeGreaterThan(validationPos)
    expect(packageScript).toContain('*[!A-Za-z0-9_,]*)')
    expect(packageScript).not.toContain("grep -Eq '^[A-Za-z0-9_,]+$'")
    expect(packageScript).toContain('printf \'only=%s\\n\' "$ONLY"')
    expect(summaryStep.env?.VALIDATED_ONLY?.trim()).toBe('${{ steps.package.outputs.only }}')
    expect(summaryStep.env?.PACKAGE_OUTCOME?.trim()).toBe('${{ steps.package.outcome }}')
    expect(summaryStep.env?.UPLOAD_OUTCOME?.trim()).toBe('${{ steps.upload.outcome }}')
    expect(summaryStep.env?.CLEANUP_OUTCOME?.trim()).toBe('${{ steps.cleanup.outcome }}')
    expect(JSON.stringify(summaryStep)).not.toContain('${{ inputs.only }}')
    for (const value of Object.values(summaryStep.env ?? {}))
      expect(value).not.toContain('${{ inputs.only }}')
    const summaryCode = summaryScript
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('#'))
      .join('\n')
    expect(summaryCode).not.toContain('inputs.only')
    expect(summaryCode).toContain('*[!A-Za-z0-9_,]*)')
    expect(summaryCode).not.toContain("grep -Eq '^[A-Za-z0-9_,]+$'")
    expect(summaryScript).toContain('（未展示：输入未通过校验或打包未成功）')
    expect(summaryScript).toContain('**不可用**')
    expect(summaryScript).toContain('服务器清理')
  })

  it('未脱敏文案准确：仍套 seed 裁剪策略、不含整库全部数据、仍可能含个人数据', () => {
    for (const text of [warningStep.run ?? '', exportScript, summaryScript]) {
      expect(text).toContain('不含整库全部数据')
      expect(text).toContain('仍可能含个人数据')
      expect(text).toContain('按真实生产数据对待')
      expect(text).not.toContain('原样导出')
    }
    expect(warningStep.run ?? '').toContain('仍套 seed 裁剪策略')
    expect(exportScript).toContain('仍套 seed 裁剪策略')
    expect(summaryScript).toContain('仍套用 seed 裁剪策略')
    expect(workflowRaw).not.toContain('原样导出')
    expect(workflowRaw).not.toContain('含真实生产数据')
    const anonymizeInput = workflow.on.workflow_dispatch?.inputs?.anonymize
    expect(anonymizeInput?.description).toContain('未脱敏')
    expect(anonymizeInput?.description).toContain('仍套 seed 裁剪')
    expect(anonymizeInput?.description).toContain('可能含个人数据')
    expect(anonymizeInput?.description).toContain('按真实生产数据对待')
  })
})

const bash = findBash()
const run = bash === null ? it.skip : it

const toPosix = (path: string): string => path.replaceAll('\\', '/')

function withTemp<T>(fn: (root: string) => T): T {
  const root = mkdtempSync(join(tmpdir(), 'walnut-db-export-'))
  try {
    return fn(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------
// Package 步骤：only 校验与 GITHUB_OUTPUT

function runPackageStep(only: string): {
  status: number | null
  output: string
  outputFile: string
} {
  return withTemp((root) => {
    mkdirSync(join(root, 'tooling/scripts/bin'), { recursive: true })
    writeFileSync(join(root, 'tooling/scripts/bin/db-export-pg.ts'), '// fixture\n')
    mkdirSync(join(root, 'tooling/scripts/src/db'), { recursive: true })
    writeFileSync(join(root, 'tooling/scripts/src/db/export-pg.ts'), '// fixture\n')
    mkdirSync(join(root, 'apps/server/db/seed'), { recursive: true })
    writeFileSync(join(root, 'apps/server/db/seed/sys_menu.json'), '{}\n')
    const outputPath = join(root, 'github-output.txt')
    const result = spawnSync(bash!, ['-c', packageScript], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, ONLY: only, GITHUB_OUTPUT: toPosix(outputPath) },
    })
    return {
      status: result.status,
      output: `${result.stdout ?? ''}${result.stderr ?? ''}`,
      outputFile: existsSync(outputPath) ? readFileSync(outputPath, 'utf8') : '',
    }
  })
}

describe('db-export.yml —— Package 步骤行为', () => {
  run('合法 only（含空值）打包成功并写出校验后的 step output', () => {
    for (const only of ['', 'sys_menu,sys_role']) {
      const result = runPackageStep(only)
      expect(result.status, `${only}: ${result.output}`).toBe(0)
      expect(result.outputFile).toBe(`only=${only}\n`)
    }
  })

  run('非法 only 在打包与输出前被拒绝（空格、引号、管道、换行、Markdown 等）', () => {
    const invalid = [
      'sys_menu, sys_role',
      'sys_menu`id`',
      'sys_menu|id',
      'sys_menu;id',
      '**owned**',
      'sys_menu\nsys_role',
    ]
    for (const only of invalid) {
      const result = runPackageStep(only)
      expect(result.status, `${JSON.stringify(only)} 应被拒绝`).not.toBe(0)
      expect(result.output).toContain('::error::only')
      expect(result.outputFile, `${JSON.stringify(only)} 不应产生 output`).toBe('')
      expect(result.output).not.toContain('only=')
    }
  })
})

// ---------------------------------------------------------------------------
// Summary 步骤：Markdown 只渲染校验值，失败时说明产物/清理状态

function runSummary(env: Record<string, string>): {
  status: number | null
  output: string
  body: string
} {
  return withTemp((root) => {
    const summaryFile = join(root, 'summary.md')
    const runtimeScript = summaryScript.replaceAll('${{ github.run_id }}', '4242')
    const result = spawnSync(bash!, ['-c', runtimeScript], {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        GITHUB_STEP_SUMMARY: toPosix(summaryFile),
        ANONYMIZE: 'true',
        PACKAGE_OUTCOME: 'success',
        VALIDATED_ONLY: '',
        DOWNLOAD_OUTCOME: 'success',
        UPLOAD_OUTCOME: 'success',
        CLEANUP_OUTCOME: 'success',
        ...env,
      },
    })
    return {
      status: result.status,
      output: `${result.stdout ?? ''}${result.stderr ?? ''}`,
      body: existsSync(summaryFile) ? readFileSync(summaryFile, 'utf8') : '',
    }
  })
}

describe('db-export.yml —— Summary 行为', () => {
  run('成功运行：展示校验后的 only、可用 artifact 与已清理状态', () => {
    const result = runSummary({ VALIDATED_ONLY: 'sys_menu,sys_role' })
    expect(result.status, result.output).toBe(0)
    expect(result.body).toContain('| only | `sys_menu,sys_role` |')
    expect(result.body).toContain('**可用**')
    expect(result.body).toContain('db-export-4242')
    expect(result.body).toContain('已清理宿主')
    expect(result.body).not.toContain('WARN')
  })

  run('空 only 展示「全部」占位；异常值不进入 Markdown', () => {
    const empty = runSummary({ VALIDATED_ONLY: '' })
    expect(empty.body).toContain('| only | `（全部）` |')
    for (const payload of ['sys_menu` | **owned**', 'sys_menu\n**owned**']) {
      const malicious = runSummary({ VALIDATED_ONLY: payload })
      expect(malicious.status, malicious.output).toBe(0)
      expect(malicious.body).not.toContain('owned')
      expect(malicious.body).not.toContain('sys_menu`')
      expect(malicious.body).toContain('（未展示：输入未通过校验或打包未成功）')
    }
  })

  run('前置校验失败：明确 artifact 不可用，不显示未校验输入', () => {
    const result = runSummary({
      PACKAGE_OUTCOME: 'failure',
      VALIDATED_ONLY: '',
      DOWNLOAD_OUTCOME: 'skipped',
      UPLOAD_OUTCOME: 'skipped',
      CLEANUP_OUTCOME: 'success',
    })
    expect(result.status, result.output).toBe(0)
    expect(result.body).toContain('（未展示：输入未通过校验或打包未成功）')
    expect(result.body).not.toContain('（全部）')
    expect(result.body).toContain('**不可用**')
    expect(result.body).toContain('下载步骤：`skipped`；上传步骤：`skipped`')
    expect(result.body).toContain('已清理宿主')
  })

  run('下载/清理失败且未脱敏：说明产物不可用、手工清理指引与准确的 WARN 口径', () => {
    const result = runSummary({
      ANONYMIZE: 'false',
      VALIDATED_ONLY: 'sys_menu',
      DOWNLOAD_OUTCOME: 'failure',
      UPLOAD_OUTCOME: 'skipped',
      CLEANUP_OUTCOME: 'failure',
    })
    expect(result.status, result.output).toBe(0)
    expect(result.body).toContain('**不可用**')
    expect(result.body).toContain('下载步骤：`failure`；上传步骤：`skipped`')
    expect(result.body).toContain('**失败**（`failure`）')
    expect(result.body).toContain('请手工删除宿主')
    expect(result.body).toContain('WARN')
    expect(result.body).toContain('仍套用 seed 裁剪策略')
    expect(result.body).toContain('不含整库全部数据')
    expect(result.body).toContain('仍可能含个人数据，请按真实生产数据对待')
    expect(result.body).not.toContain('原样导出')
  })

  run('artifact 上传成功但清理失败时，产物仍标可用、清理单独标失败', () => {
    const result = runSummary({
      VALIDATED_ONLY: 'sys_menu',
      UPLOAD_OUTCOME: 'success',
      CLEANUP_OUTCOME: 'failure',
    })
    expect(result.body).toContain('**可用**')
    expect(result.body).toContain('**失败**（`failure`）')
  })

  run('非预期 outcome 值被归一化为 unknown，不原样写入 Markdown', () => {
    const result = runSummary({
      UPLOAD_OUTCOME: 'success` | **x**',
      CLEANUP_OUTCOME: 'success` | **y**',
    })
    expect(result.status, result.output).toBe(0)
    expect(result.body).not.toContain('**x**')
    expect(result.body).not.toContain('**y**')
    expect(result.body).toContain('`unknown`')
  })
})

// ---------------------------------------------------------------------------
// 远端脚本：临时目录 + 假 docker 仿真（不连接 SSH / 真实 Docker）

const HOST_DB_EXPORT = '/home/ubuntu/walnut-admin/db-export'
const HOST_DEPLOY = '/home/ubuntu/walnut-admin/deploy'
const CONTAINER_SEED = '/app/seed-tooling'
const CONTAINER_OUT = '/app/db-export'

/** 把远端脚本的固定路径重写到临时目录；工作流里的真实路径另有静态断言钉住 */
function sandboxScript(script: string, root: string): string {
  const base = toPosix(root)
  return script
    .replaceAll(HOST_DB_EXPORT, `${base}/db-export`)
    .replaceAll(HOST_DEPLOY, `${base}/deploy`)
    .replaceAll(CONTAINER_SEED, `${base}/app/seed-tooling`)
    .replaceAll(CONTAINER_OUT, `${base}/app/db-export`)
}

const FAKE_DOCKER = [
  'docker() {',
  '  printf \'FAKE_DOCKER: %s\\n\' "$*" >> "$FAKE_LOG"',
  '  case "$1" in',
  '    compose)',
  '      printf \'%s\\n\' "$FAKE_BID"',
  '      return 0',
  '      ;;',
  '    exec)',
  '      shift',
  '      while [ "$1" = "-T" ]; do shift; done',
  '      if [ "$1" != "$FAKE_BID" ]; then',
  '        echo "unexpected exec target: $1" >&2',
  '        return 1',
  '      fi',
  '      shift',
  '      if [ "$1" = "rm" ] && [ "$2" = "-rf" ]; then',
  '        shift 2',
  '        if [ -n "$FAKE_RM_COUNT_FILE" ]; then',
  '          printf \'x\\n\' >> "$FAKE_RM_COUNT_FILE"',
  '          rm_count=$(wc -l < "$FAKE_RM_COUNT_FILE" | tr -d \' \')',
  '          if [ "$rm_count" -ge "$FAKE_RM_FAIL_FROM" ]; then',
  '            echo "fake cleanup rm failure" >&2',
  '            return 1',
  '          fi',
  '        fi',
  '        rm -rf "$@"',
  '        return 0',
  '      fi',
  '      mkdir -p "$FAKE_APP/db-export"',
  '      printf \'{"partial":true}\\n\' > "$FAKE_APP/db-export/sys_menu.json"',
  '      echo "fake export rc=$FAKE_EXPORT_RC"',
  '      return "$FAKE_EXPORT_RC"',
  '      ;;',
  '    cp)',
  '      shift',
  '      src="$1"',
  '      dst="$2"',
  '      src="${src#"$FAKE_BID":}"',
  '      dst="${dst#"$FAKE_BID":}"',
  '      mkdir -p "$dst"',
  '      cp -a "$src" "$dst"',
  '      return 0',
  '      ;;',
  '    *)',
  '      echo "unexpected docker invocation: $*" >&2',
  '      return 1',
  '      ;;',
  '  esac',
  '}',
].join('\n')

function runRemote(
  root: string,
  script: string,
  env: Record<string, string> = {},
): { status: number | null; output: string } {
  const runtimeScript = [FAKE_DOCKER, sandboxScript(script, root)].join('\n')
  const result = spawnSync(bash!, ['-c', runtimeScript], {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      FAKE_LOG: toPosix(join(root, 'docker.log')),
      FAKE_BID: 'fake-backend-id',
      FAKE_APP: toPosix(join(root, 'app')),
      FAKE_EXPORT_RC: '0',
      FAKE_RM_COUNT_FILE: toPosix(join(root, 'rm-count.log')),
      FAKE_RM_FAIL_FROM: '999',
      ...env,
    },
  })
  return {
    status: result.status,
    output: `${result.stdout ?? ''}${result.stderr ?? ''}`,
  }
}

function prepareRoot(root: string): void {
  mkdirSync(join(root, 'db-export/export-files'), { recursive: true })
  mkdirSync(join(root, 'deploy'), { recursive: true })
  mkdirSync(join(root, 'app'), { recursive: true })
}

/** 建一个最小工具包含量包（bin / seed-ref），供 Export 脚本真实解包 */
function createToolingTar(root: string): void {
  const result = spawnSync(
    bash!,
    [
      '-c',
      [
        'set -e',
        'mkdir -p payload/bin payload/seed-ref db-export/export-files deploy app',
        ': > payload/bin/db-export-pg.ts',
        ': > payload/seed-ref/sys_menu.json',
        'tar -czf db-export/export-files/seed-tooling.tar.gz -C payload .',
        'rm -rf payload',
      ].join('\n'),
    ],
    { cwd: root, encoding: 'utf8' },
  )
  expect(result.status, result.stderr).toBe(0)
}

describe('db-export.yml —— 远端清理行为仿真', () => {
  run('Prepare 开始前删掉旧宿主 out 与容器内导出目录', () => {
    withTemp((root) => {
      prepareRoot(root)
      mkdirSync(join(root, 'db-export/out'), { recursive: true })
      writeFileSync(join(root, 'db-export/out/stale.json'), 'stale\n')
      mkdirSync(join(root, 'app/db-export'), { recursive: true })
      writeFileSync(join(root, 'app/db-export/stale.json'), 'stale\n')
      mkdirSync(join(root, 'app/seed-tooling'), { recursive: true })
      const result = runRemote(root, prepareScript)
      expect(result.status, result.output).toBe(0)
      expect(existsSync(join(root, 'db-export/out'))).toBe(false)
      expect(existsSync(join(root, 'db-export/seed-tooling'))).toBe(false)
      expect(existsSync(join(root, 'db-export/export-files'))).toBe(false)
      expect(existsSync(join(root, 'app/db-export'))).toBe(false)
      expect(existsSync(join(root, 'app/seed-tooling'))).toBe(false)
      expect(existsSync(join(root, 'db-export'))).toBe(true)
    })
  })

  run('Export 成功：产物拷到宿主 out，容器目录清空，trap 不误删 out', () => {
    withTemp((root) => {
      createToolingTar(root)
      const result = runRemote(root, exportScript, { ANONYMIZE: 'true', ONLY: 'sys_menu' })
      expect(result.status, result.output).toBe(0)
      expect(readFileSync(join(root, 'db-export/out/sys_menu.json'), 'utf8')).toContain('partial')
      expect(existsSync(join(root, 'app/db-export'))).toBe(false)
      expect(existsSync(join(root, 'app/seed-tooling'))).toBe(false)
    })
  })

  run('Export 中途失败：原始非 0 退出码保留，容器目录由 trap 清理，随后 Cleanup 清宿主 out', () => {
    withTemp((root) => {
      createToolingTar(root)
      const result = runRemote(root, exportScript, {
        ANONYMIZE: 'false',
        ONLY: '',
        FAKE_EXPORT_RC: '5',
      })
      expect(result.status, result.output).toBe(5)
      expect(result.output).toContain('WARN anonymize=false')
      expect(result.output).toContain('仍套 seed 裁剪策略')
      expect(existsSync(join(root, 'app/db-export'))).toBe(false)
      expect(existsSync(join(root, 'app/seed-tooling'))).toBe(false)
      // EXIT trap 只负责容器目录；宿主 out 留给 runner 的 always Cleanup（不能在此误删）
      expect(existsSync(join(root, 'db-export/out'))).toBe(true)

      const cleanup = runRemote(root, cleanupScript)
      expect(cleanup.status, cleanup.output).toBe(0)
      expect(existsSync(join(root, 'db-export/out'))).toBe(false)
      expect(existsSync(join(root, 'db-export/seed-tooling'))).toBe(false)
      expect(existsSync(join(root, 'db-export/export-files'))).toBe(false)
      expect(existsSync(join(root, 'app/db-export'))).toBe(false)
      expect(existsSync(join(root, 'app/seed-tooling'))).toBe(false)
    })
  })

  run('导出失败且 trap 清理也失败：告警但退出码仍是原始失败码（不掩盖）', () => {
    withTemp((root) => {
      createToolingTar(root)
      const result = runRemote(root, exportScript, {
        ANONYMIZE: 'true',
        ONLY: '',
        FAKE_EXPORT_RC: '7',
        FAKE_RM_FAIL_FROM: '2',
      })
      // 第 1 次 rm 是开始前清理（成功），第 2 次是 trap 的失败清理（失败）
      expect(result.status, result.output).toBe(7)
      expect(result.output).toContain('WARN: 清理容器内导出目录失败')
      expect(result.status).not.toBe(0)
      // 清理确实失败会留下残留，末尾 always Cleanup 会再尝试并告警/失败
      expect(existsSync(join(root, 'app/db-export'))).toBe(true)
    })
  })

  run('Cleanup 独立步骤：即使导出已清理过，也清掉宿主 out/工具目录与容器残留', () => {
    withTemp((root) => {
      prepareRoot(root)
      mkdirSync(join(root, 'db-export/out'), { recursive: true })
      writeFileSync(join(root, 'db-export/out/sys_menu.json'), '{"secret":true}\n')
      mkdirSync(join(root, 'db-export/seed-tooling'), { recursive: true })
      mkdirSync(join(root, 'app/db-export'), { recursive: true })
      writeFileSync(join(root, 'app/db-export/sys_menu.json'), '{"secret":true}\n')
      mkdirSync(join(root, 'app/seed-tooling'), { recursive: true })
      const result = runRemote(root, cleanupScript)
      expect(result.status, result.output).toBe(0)
      expect(existsSync(join(root, 'db-export/out'))).toBe(false)
      expect(existsSync(join(root, 'db-export/seed-tooling'))).toBe(false)
      expect(existsSync(join(root, 'db-export/export-files'))).toBe(false)
      expect(existsSync(join(root, 'app/db-export'))).toBe(false)
      expect(existsSync(join(root, 'app/seed-tooling'))).toBe(false)
    })
  })

  run('Cleanup 找不到 backend 容器：清掉宿主 out，但非 0 退出提示容器清理未完成', () => {
    withTemp((root) => {
      prepareRoot(root)
      mkdirSync(join(root, 'db-export/out'), { recursive: true })
      writeFileSync(join(root, 'db-export/out/sys_menu.json'), '{"secret":true}\n')
      const result = runRemote(root, cleanupScript, { FAKE_BID: '' })
      expect(result.status, result.output).not.toBe(0)
      expect(result.output).toContain('找不到运行中的 backend 容器')
      expect(result.output).toContain('ERROR: 服务器清理不完整')
      expect(existsSync(join(root, 'db-export/out'))).toBe(false)
    })
  })
})
