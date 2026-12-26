/* eslint-disable no-template-curly-in-string -- 这里断言的就是 workflow 里的 GitHub Actions 表达式字面量 */
/**
 * e2e.yml 加固回归：integration 缺 ENV_KEYS 必须 fail-closed（只有 schedule / workflow_dispatch
 * 两个受信入口，缺 key 时 error + exit 1，不能 notice + 绿）；prepare / matrix 既有硬失败与
 * 有 secret 的正常路径不削弱；secrets 不写进 if，只用 job env 绑定的 DOTENVX_KEYS 判断。
 * I-21 注释口径：services 已支持 command（actionlint 窄豁免只覆盖 ci.yml，故保留 CONFIG SET）；
 * E2E_SKIP_BASELINE = workflow 不设置、本地排查逃生口仍在（不是已删）。
 * 静态用例钉住 YAML 接线、条件与文案；行为用例真跑 workflow 里抽出的 fail-closed shell。
 */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
import { REPO_ROOT } from '../../lib/repo-root.ts'
import { findBash } from '../check-workflow-shell.ts'

interface WorkflowStep {
  name?: string
  uses?: string
  if?: string
  env?: Record<string, string>
  run?: string
  'working-directory'?: string
  'continue-on-error'?: boolean | string
  with?: Record<string, unknown>
}

interface WorkflowJob {
  name?: string
  needs?: string | string[]
  if?: string
  env?: Record<string, string>
  steps?: WorkflowStep[]
  'continue-on-error'?: boolean | string
}

interface WorkflowDoc {
  on: Record<string, unknown>
  jobs: Record<string, WorkflowJob>
}

const WORKFLOW_PATH = join(REPO_ROOT, '.github/workflows/e2e.yml')
const WORKFLOW_SOURCE = readFileSync(WORKFLOW_PATH, 'utf8')
const workflow = parseYaml(WORKFLOW_SOURCE) as WorkflowDoc
const integration = workflow.jobs.integration
const prepare = workflow.jobs.prepare
const matrix = workflow.jobs.e2e

if (integration === undefined || prepare === undefined || matrix === undefined) {
  throw new Error('e2e.yml 应包含 prepare / e2e / integration 三个 job')
}

const GUARD_STEP_NAME = 'Require ENV_KEYS secret (fail closed)'
const guardStep = integration.steps?.find((step) => step.name === GUARD_STEP_NAME)
const guardScript = guardStep?.run ?? ''
const EMPTY_KEY_CONDITION = "env.DOTENVX_KEYS == ''"
const PRESENT_KEY_CONDITION = "env.DOTENVX_KEYS != ''"

function stepOf(job: WorkflowJob, name: string, jobId: string): WorkflowStep {
  const found = job.steps?.find((step) => step.name === name)
  if (found === undefined) throw new Error(`${jobId} job 里没有步骤「${name}」`)
  return found
}

/** 只认 workflow 里实际用到的两种 env 条件；出现别的写法就失败，避免条件语义悄悄变化 */
function keyConditionHolds(condition: string | undefined, keys: string): boolean {
  if (condition === EMPTY_KEY_CONDITION) return keys === ''
  if (condition === PRESENT_KEY_CONDITION) return keys !== ''
  throw new Error(`未识别的 DOTENVX_KEYS 条件：${String(condition)}`)
}

describe('e2e.yml —— integration 缺 ENV_KEYS 时 fail-closed', () => {
  it('触发入口只有 schedule 与 workflow_dispatch（两者都按受信仓库的全量运行处理）', () => {
    expect(Object.keys(workflow.on).sort()).toEqual(['schedule', 'workflow_dispatch'])
  })

  it('先把 ENV_KEYS 绑到 job 级 env，且任何 job / step 的 if 都不出现 secrets 上下文', () => {
    expect(integration.env?.DOTENVX_KEYS?.trim()).toBe('${{ secrets.ENV_KEYS }}')
    expect(prepare.env?.ENV_KEYS?.trim()).toBe('${{ secrets.ENV_KEYS }}')
    expect(matrix.env?.ENV_KEYS?.trim()).toBe('${{ secrets.ENV_KEYS }}')

    for (const [jobId, job] of Object.entries(workflow.jobs)) {
      expect(job.if ?? '', `${jobId} 的 job 级 if 不能引用 secrets`).not.toMatch(/\bsecrets\b/)
      for (const step of job.steps ?? []) {
        expect(
          step.if ?? '',
          `${jobId} / ${step.name ?? step.uses ?? 'unnamed step'} 的 step if 不能引用 secrets`,
        ).not.toMatch(/\bsecrets\b/)
      }
    }
  })

  it('缺 key 的守卫步骤明确 ::error:: + exit 1，且不会把失败藏起来', () => {
    expect(guardStep, `integration 应有「${GUARD_STEP_NAME}」步骤`).toBeDefined()
    expect(guardStep?.if).toBe(EMPTY_KEY_CONDITION)
    expect(guardStep?.['continue-on-error']).toBeUndefined()
    expect(guardScript).toContain('::error::')
    expect(guardScript).toContain('ENV_KEYS')
    expect(guardScript.toLowerCase()).toContain('integration')
    expect(guardScript).toMatch(/^exit 1$/m)

    expect(integration.if, 'integration 不能带 job 级 if 把缺 key 变成 skipped').toBeUndefined()
    expect(integration['continue-on-error'], 'integration 不能吞掉失败').toBeUndefined()
    // 不能再留下「跳过但仍成功」的 notice 分支
    for (const step of integration.steps ?? []) {
      expect(
        step.run ?? '',
        `${step.name ?? 'unnamed step'} 不应再通过 ::notice:: 静默跳过`,
      ).not.toContain('::notice::')
    }
    expect(integration.steps?.some((step) => step.name === 'Note skipped integration suite')).toBe(
      false,
    )
  })

  it('正常路径保留：有 key 才解密、才跑全量 suite；空 key 时只有守卫运行（互斥）', () => {
    const decrypt = stepOf(integration, 'Decrypt environment files', 'integration')
    expect(decrypt.uses).toBe('./.github/actions/decrypt-env')
    expect(decrypt.if).toBe(PRESENT_KEY_CONDITION)
    expect(decrypt.with?.keys).toBe('${{ env.DOTENVX_KEYS }}')

    const suite = stepOf(integration, 'Full integration suite (DB-backed)', 'integration')
    expect(suite.if).toBe(PRESENT_KEY_CONDITION)
    expect(suite['working-directory']).toBe('apps/server')
    expect(suite.run).toBe('pnpm test:integration')

    // 引用 DOTENVX_KEYS 的步骤只能有这三个已知分支，新增条件跳过的步骤必须先过这里
    const keyGated = (integration.steps ?? []).filter((step) =>
      (step.if ?? '').includes('DOTENVX_KEYS'),
    )
    expect(keyGated.map((step) => step.name).sort()).toEqual(
      [GUARD_STEP_NAME, 'Decrypt environment files', 'Full integration suite (DB-backed)'].sort(),
    )

    for (const keys of ['', 'any-key']) {
      const label = `DOTENVX_KEYS=${JSON.stringify(keys)} 时`
      expect(keyConditionHolds(guardStep?.if, keys), `${label}守卫`).toBe(keys === '')
      expect(keyConditionHolds(decrypt.if, keys), `${label}解密`).toBe(keys !== '')
      expect(keyConditionHolds(suite.if, keys), `${label} suite`).toBe(keys !== '')
    }

    // 守卫排在最前：空 key 时在解密 / 设置 redis 口令 / 跑 suite 之前就失败
    const names = (integration.steps ?? []).map((step) => step.name)
    const guardIndex = names.indexOf(GUARD_STEP_NAME)
    expect(guardIndex).toBeGreaterThan(-1)
    for (const later of [
      'Decrypt environment files',
      'Set redis password',
      'Full integration suite (DB-backed)',
    ]) {
      expect(guardIndex, `${later} 必须排在守卫之后`).toBeLessThan(names.indexOf(later))
    }
  })
})

const bash = findBash()
const run = bash === null ? it.skip : it

describe('e2e.yml —— fail-closed 守卫 shell 行为（真跑 workflow 里的脚本）', () => {
  run('空 key 分支：输出 ::error:: 并以非 0 退出，不会静默成功', () => {
    expect(guardScript, `找不到「${GUARD_STEP_NAME}」的脚本`).not.toBe('')
    const result = spawnSync(bash!, ['-c', guardScript], {
      encoding: 'utf8',
      env: { ...process.env, DOTENVX_KEYS: '' },
    })
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
    expect(result.status, output).not.toBe(0)
    expect(output).toContain('::error::')
    expect(output).toContain('ENV_KEYS')
    expect(output.toLowerCase()).toContain('integration')
    expect(output).not.toContain('::notice::')
  })
})

describe('e2e.yml —— prepare / matrix 既有的缺 key 硬失败不被削弱', () => {
  for (const [jobId, job] of [
    ['prepare', prepare],
    ['e2e', matrix],
  ] as const) {
    it(`${jobId}：解密步骤无条件执行，缺 ENV_KEYS 时 error + exit 1，然后才写 .env.keys / setup-env`, () => {
      const decrypt = stepOf(job, 'Decrypt environment files', jobId)
      expect(decrypt.if, `${jobId} 的解密不能加 if 跳过`).toBeUndefined()
      expect(decrypt.uses).toBeUndefined()
      const script = decrypt.run ?? ''
      const checkAt = script.indexOf('if [ -z "${ENV_KEYS}" ]; then')
      const errorAt = script.indexOf('::error::缺少 ENV_KEYS secret', checkAt)
      const exitAt = script.indexOf('exit 1', errorAt)
      const writeAt = script.indexOf('printf \'%s\\n\' "$ENV_KEYS" > .env.keys')
      const setupAt = script.indexOf('pnpm setup-env')
      const cleanupAt = script.indexOf('rm -f .env.keys', setupAt)

      expect(checkAt, '缺 key 判据必须保留').toBeGreaterThan(-1)
      expect(errorAt, '缺 key 必须有 ::error:: 注解').toBeGreaterThan(checkAt)
      expect(exitAt, '缺 key 必须 exit 1').toBeGreaterThan(errorAt)
      expect(writeAt, '写 .env.keys 必须排在缺 key 检查之后').toBeGreaterThan(exitAt)
      expect(setupAt, 'pnpm setup-env 必须排在写 .env.keys 之后').toBeGreaterThan(writeAt)
      expect(cleanupAt, '解密后必须删除 .env.keys').toBeGreaterThan(setupAt)
    })
  }
})

describe('e2e.yml —— I-21 注释口径与实现一致', () => {
  it('不再声称 services 不支持 command；解释保留 CONFIG SET 是因为 actionlint 窄豁免只覆盖 ci.yml', () => {
    expect(WORKFLOW_SOURCE, 'services 已支持 command，旧说法必须删掉').not.toMatch(
      /services\s*不支持/,
    )
    expect(WORKFLOW_SOURCE).not.toContain('GitHub 只认 image / env / ports / volumes / options')
    expect(WORKFLOW_SOURCE).toContain('services 已支持 `command:`')
    expect(WORKFLOW_SOURCE).toContain('.github/actionlint.yaml')
    expect(WORKFLOW_SOURCE).toContain('CONFIG SET')
    expect(WORKFLOW_SOURCE).toContain('保留既有实现')
  })

  it('统一 E2E_SKIP_BASELINE 口径：workflow 不设置、本地排查逃生口仍在（run.ts 仍读取）', () => {
    expect(WORKFLOW_SOURCE).not.toContain('`E2E_SKIP_BASELINE` 已删')
    expect(WORKFLOW_SOURCE).toContain('**workflow 不再设置它**')
    expect(WORKFLOW_SOURCE).toContain('**本地排查逃生口**')
    // workflow 本体（解析后的 YAML，不含注释）确实没有设置它
    expect(JSON.stringify(workflow.jobs)).not.toContain('E2E_SKIP_BASELINE')

    const runSource = readFileSync(join(REPO_ROOT, 'apps/e2e/scripts/run.ts'), 'utf8')
    expect(runSource, '本地逃生口实现仍在：run.ts 读取 E2E_SKIP_BASELINE').toContain(
      'E2E_SKIP_BASELINE',
    )
  })

  it('内联解密与 composite action 的分叉已记录，但 integration 仍走 composite、prepare/matrix 仍走内联', () => {
    expect(WORKFLOW_SOURCE).toContain('composite action')
    expect(WORKFLOW_SOURCE).toContain('分叉')
    const decryptUsages = Object.fromEntries(
      Object.entries(workflow.jobs).map(([jobId, job]) => [
        jobId,
        (job.steps ?? [])
          .filter((step) => step.name === 'Decrypt environment files')
          .map((step) => step.uses ?? 'run'),
      ]),
    )
    expect(decryptUsages.prepare).toEqual(['run'])
    expect(decryptUsages.e2e).toEqual(['run'])
    expect(decryptUsages.integration).toEqual(['./.github/actions/decrypt-env'])
  })
})
