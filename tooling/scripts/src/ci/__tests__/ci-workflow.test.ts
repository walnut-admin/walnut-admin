/**
 * 把 CI workflow 里**必须成立的约束**钉住（都来自实测事故，改回去也不报错的那种）。
 *
 * 用测试而不是新门禁：测试本来就跑在 `pnpm test`（prepush 与 CI 都跑）里 ⇒ 零额外接线，
 * 而这里守的都是「某个 workflow 文件里的一行字」⇒ 测试是最省的正确工具。
 *
 * ## 构建类步骤只有一份逻辑
 * `ci/local-ci.ts` 的 `LOCAL_CI_STEPS` 是构建类步骤的唯一逻辑源：`ci.yml` 的 build job
 * 镜像同一条命令；本地专属的迁移 / worker 冒烟只住在步骤表里，GitHub CI 不碰数据库。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
import { resolveCommandArgv } from '../../lib/commands.ts'
import { REPO_ROOT } from '../../lib/repo-root.ts'
import { LOCAL_CI_STEPS } from '../local-ci.ts'

const ci = readFileSync(join(REPO_ROOT, '.github/workflows/ci.yml'), 'utf8')

type Step = (typeof LOCAL_CI_STEPS)[number]

interface WorkflowStep {
  name: string
  /** 这一步 `- name:` 之后、下一步之前的所有行（含注释与空行） */
  lines: string[]
}

/** 按步骤名切开 workflow：只认「缩进 + `- name:`」这一种写法，够本文件用 */
function stepsOf(workflow: string): WorkflowStep[] {
  const steps: WorkflowStep[] = []
  for (const line of workflow.split('\n')) {
    const match = /^\s*- name: (.+)$/.exec(line)
    if (match) {
      steps.push({ name: match[1]!.trim(), lines: [] })
      continue
    }
    steps.at(-1)?.lines.push(line)
  }
  return steps
}

function stepNamed(name: string): WorkflowStep {
  const step = stepsOf(ci).find((item) => item.name === name)
  expect(step, `ci.yml 里应当有「${name}」这一步`).toBeDefined()
  return step!
}

/** 单行 `run:` 的命令：去掉前导 `pnpm`，拆成词（内联脚本在这里直接判红） */
function runTokens(step: WorkflowStep): string[] {
  const runLine = step.lines.find((line) => /^\s+run: (?! \|)/.test(line))
  expect(runLine, `「${step.name}」应当是单行 run，不内联脚本`).toBeDefined()
  const command = runLine!.replace(/^\s+run: /, '').trim()
  expect(command.startsWith('pnpm '), `「${step.name}」应当经 pnpm 跑`).toBe(true)
  return command.slice('pnpm '.length).split(/\s+/)
}

/** workflow 里一条 `run:` **真正执行**的 argv：入口形态（`walnut …`）按命令表展开，其余原样 */
function executedArgv(step: WorkflowStep): string[] {
  const tokens = runTokens(step)
  return tokens[0] === 'walnut' ? resolveCommandArgv(tokens.slice(1)) : tokens
}

function stepInTable(id: string): Step {
  const step = LOCAL_CI_STEPS.find((item) => item.id === id)
  expect(step, `步骤表里应当有 ${id}`).toBeDefined()
  return step!
}

function argvOf(step: Step): readonly string[] {
  if (!('argv' in step)) throw new Error(`${step.id} 不是 argv 形态的步骤`)
  return resolveCommandArgv(step.argv)
}

interface ParsedWorkflowStep {
  id?: string
  name?: string
  run?: string
  uses?: string
  if?: string
  'working-directory'?: string
  'continue-on-error'?: boolean | string
  with?: Record<string, unknown>
}

interface ParsedWorkflowJob {
  name?: string
  services?: Record<string, unknown>
  env?: Record<string, unknown>
  if?: string
  steps?: ParsedWorkflowStep[]
}

interface ParsedWorkflow {
  jobs?: Record<string, ParsedWorkflowJob>
}

const ciDoc = parseYaml(ci) as ParsedWorkflow

describe('ci.yml —— 构建产物必须由**无缓存**的那次来担保', () => {
  it('build admin 带 `--force`（忽略 turbo 缓存）', () => {
    // 事故：v0.1.4 发版死在 Build admin（dts 被读到半写内容），而同一提交的 CI 因为命中 turbo
    // 缓存没真构建 ⇒ 绿。CI 必须自己真构建一次，否则这类 bug 只能在发版时暴露。
    const step = ci
      .split('\n')
      .find((line) => line.includes('turbo run build --filter=@walnut/admin'))
    expect(step, 'ci.yml 里应当有构建 admin 的那一步').toBeDefined()
    expect(step).toContain('--force')
  })

  it('构建之后仍然跑产物冒烟（不要为了省时间把它挪走/删掉）', () => {
    // 事故（V13）：构建绿 ≠ 跑得起来 —— 产物一执行就抛错、页面停在 splash，而 tsc/lint/build 全绿。
    const buildIndex = ci.indexOf('turbo run build --filter=@walnut/admin')
    const smokeIndex = ci.indexOf('pnpm walnut smoke:dist')
    expect(smokeIndex).toBeGreaterThan(buildIndex)
  })
})

describe('ci.yml × LOCAL_CI_STEPS —— 构建类步骤只有一份逻辑', () => {
  it('镜像步骤：workflow 里执行的 argv 就是步骤表那一步解析后的 argv（逐条，不是抽样）', () => {
    const mirrors = [
      ['Build server + shared packages', 'build-server'],
      ['Build admin', 'build-admin'],
      ['Smoke test the built admin bundle', 'smoke-dist'],
      ['Dist secret scan', 'lint-dist'],
    ] as const
    // 判据本身失效时也要红：一条都对不上说明 workflow 的步骤名改了，下面的循环会空转
    expect(mirrors.length).toBeGreaterThanOrEqual(4)
    for (const [name, id] of mirrors)
      expect(
        executedArgv(stepNamed(name)),
        `ci.yml 的「${name}」与步骤表 ${id} 不是同一条命令`,
      ).toEqual(argvOf(stepInTable(id)))
  })

  it('有意差异①：docs 构建在入口形态后面多一个 --cache-dir（turbo 的独立缓存目录），其余一致', () => {
    const executed = executedArgv(stepNamed('Docs build (dead-link check)'))
    const base = argvOf(stepInTable('build-docs'))
    expect(executed.slice(0, base.length)).toEqual(base)
    expect(executed.slice(base.length), '多出来的应当只有 --cache-dir 这一个').toHaveLength(1)
    expect(executed.at(-1)).toMatch(/^--cache-dir=/)
  })

  it('内联 bash 版不许回潮（它和 TS 实现是两套逻辑）', () => {
    // worker 冒烟只在本地 `LOCAL_CI_STEPS`（`pnpm walnut ci:local --only=worker-smoke`）里跑，
    // GitHub CI 不碰数据库、不启动 worker。盯的是**实际起 worker、断言日志**的命令，不是文件里
    // 出现某个文件名 —— 注释里提到 `.data/tokensList.json` 是在说明判据，不是在实现它。
    expect(ci).not.toContain('node dist/apps/worker/src/main.js')
    expect(ci).not.toMatch(/grep -\S+ .*cron jobs:/)
    // 原来的判据是「全文件不许出现 sha256sum」，它针对的是旧内联实现里
    // `sha256sum .data/tokensList.json` 的起止校验。openapi job 用
    // `sha256sum --check` 校验下载的 oasdiff 资产 —— 与 worker 冒烟无关，所以把断言收窄到
    expect(ci).not.toMatch(/sha256sum[^\n]*tokensList/)
  })
})

describe('ci.yml —— GitHub CI 不触碰数据库（openapi job 是纯静态 / 纯文件变换）', () => {
  const openapiJob = ciDoc.jobs?.openapi
  const openapiSteps = openapiJob?.steps ?? []
  const openapiRuns = openapiSteps.map((step) => step.run ?? '').join('\n')

  it('全 workflow 没有任何 job 声明 services（不启动 PG / Redis）', () => {
    // 反空转：解析失败时 jobs 为空会让下面的断言假绿
    expect(Object.keys(ciDoc.jobs ?? {})).toContain('openapi')
    const jobsWithServices = Object.entries(ciDoc.jobs ?? {})
      .filter(([, job]) => job.services !== undefined)
      .map(([id]) => id)
    expect(jobsWithServices).toEqual([])
  })

  it('openapi job 保持分支保护必需检查名（改名要同步分支保护与发版脚本）', () => {
    expect(openapiJob?.name).toBe('OpenAPI drift (export + generate)')
  })

  it('openapi job 不绑定 ENV_KEYS、不解密 env、不跑迁移 / 导出 / worker 冒烟', () => {
    expect(openapiJob).toBeDefined()
    expect(openapiSteps.length).toBeGreaterThan(5)
    expect(openapiJob?.env).toBeUndefined()
    expect(openapiRuns).not.toMatch(/\bmigration:run\b/)
    // 只认完整的 `pnpm openapi:check`（段①），不误伤 `pnpm openapi:check:schema`（段②）
    expect(openapiRuns).not.toMatch(/\bpnpm openapi:check(?:\s|$)/)
    expect(openapiRuns).not.toMatch(/ci:local/)
    expect(openapiRuns).not.toMatch(/worker-smoke|worker smoke/i)
    expect(openapiRuns).not.toMatch(/turbo run build/)
    expect(openapiRuns).not.toMatch(/\bpnpm build\b/)
    for (const step of openapiSteps) {
      expect(step.uses ?? '').not.toContain('decrypt-env')
      expect(
        step.if,
        `openapi job 的「${step.name}」不应带条件（整条 job 无 secret 分支）`,
      ).toBeUndefined()
    }
  })

  it('schema 漂移检查无条件运行，且保留的静态 / 契约步骤齐全', () => {
    const schemaStep = openapiSteps.find((step) => step.run?.trim() === 'pnpm openapi:check:schema')
    expect(schemaStep, 'openapi job 里应当无条件跑 openapi:check:schema').toBeDefined()
    expect(schemaStep?.['working-directory']).toBe('apps/server')
    const runs = openapiSteps.map((step) => step.run?.trim() ?? '')
    for (const command of [
      'pnpm walnut contract:lint',
      'pnpm walnut contract:routes',
      'pnpm walnut contract:coverage',
      'pnpm walnut contract:permissions',
      'pnpm walnut contract:i18n',
      'pnpm --filter @walnut/e2e exec vitest run lib/server-consts.test.ts',
      'pnpm walnut contract:diff',
    ])
      expect(runs, `openapi job 里应当有 ${command}`).toContain(command)
  })
})

describe('ci.yml —— Browser Mode 按需安装 / 根文件扫描测试补跑', () => {
  const qualitySteps = ciDoc.jobs?.quality?.steps ?? []
  const stepById = (id: string): ParsedWorkflowStep | undefined =>
    qualitySteps.find((step) => step.id === id)
  const stepNamed = (name: string): ParsedWorkflowStep | undefined =>
    qualitySteps.find((step) => step.name === name)

  it('计划步骤先跑、失败不拦 job（输出缺失时由 fail-open 条件兜底）', () => {
    const plan = stepById('test_plan')
    expect(plan, 'quality 里应当有 id=test_plan 的计划步骤').toBeDefined()
    expect(plan?.run?.trim()).toBe('pnpm exec node tooling/scripts/src/ci/ci-test-plan.ts')
    expect(plan?.['continue-on-error'], '计划步骤失败不应让 job 直接红，后面按保守分支继续').toBe(
      true,
    )
    const planIndex = qualitySteps.indexOf(plan!)
    const versionIndex = qualitySteps.indexOf(stepById('playwright_version')!)
    const installIndex = qualitySteps.indexOf(
      stepNamed('Install Chromium headless shell (Vitest Browser Mode)')!,
    )
    expect(planIndex).toBeGreaterThanOrEqual(0)
    expect(versionIndex, '计划必须在解析 Playwright 版本之前').toBeGreaterThan(planIndex)
    expect(installIndex, '安装步骤必须在安装前用同一份计划').toBeGreaterThan(planIndex)
  })

  it('解析版本 / 恢复缓存 / 安装三步共用同一个条件，且缺输出时仍执行（!= false）', () => {
    const condition = "steps.test_plan.outputs.browser_install != 'false'"
    for (const name of [
      'Resolve Playwright version',
      'Restore Playwright headless-shell cache',
      'Install Chromium headless shell (Vitest Browser Mode)',
    ]) {
      const step = stepNamed(name)
      expect(step, `应当有「${name}」这一步`).toBeDefined()
      expect(step?.if, `「${name}」必须受 browser_install 控制`).toBe(condition)
    }
  })

  it('只安装 Chromium headless shell（--only-shell），仍带 --with-deps 装系统依赖', () => {
    const install = stepNamed('Install Chromium headless shell (Vitest Browser Mode)')
    const run = install?.run?.trim() ?? ''
    expect(run).toBe(
      'pnpm --filter @walnut/admin exec playwright install --with-deps --only-shell chromium',
    )
  })

  it('缓存 key / restore-keys 使用 headless-shell 段，不会命中旧的完整 Chromium 缓存', () => {
    const restore = stepNamed('Restore Playwright headless-shell cache')
    const key = String(restore?.with?.key ?? '')
    const restoreKeys = String(restore?.with?.['restore-keys'] ?? '')
    expect(key).toMatch(/-playwright-.*-headless-shell-v\d+$/)
    expect(key).not.toMatch(/-playwright-.*-chromium-v\d+$/)
    for (const line of restoreKeys
      .split('\n')
      .map((item) => item.trim())
      .filter(Boolean)) {
      expect(line).toMatch(/-playwright-.*-headless-shell-$/)
      expect(line).not.toMatch(/-playwright-.*-chromium-$/)
    }
  })

  it('scripts 补跑只在 scripts_supplement != false 时执行，跑真正的包测试且排在 Tests 之后', () => {
    const supplement = stepNamed('Root-scanned tests (workflow / deploy / root config)')
    expect(supplement, '应当有根级扫描测试补跑步骤').toBeDefined()
    expect(supplement?.if).toBe("steps.test_plan.outputs.scripts_supplement != 'false'")
    expect(supplement?.run?.trim()).toBe('pnpm --filter @walnut/scripts test')
    const tests = stepNamed('Tests (affected)')
    expect(qualitySteps.indexOf(supplement!)).toBeGreaterThan(qualitySteps.indexOf(tests!))
  })

  it('没有任何 job / step 的 if 引用 secrets（会让整个 workflow 启动即失败）', () => {
    const offenders: string[] = []
    for (const [jobId, job] of Object.entries(ciDoc.jobs ?? {})) {
      if (typeof job.if === 'string' && job.if.includes('secrets'))
        offenders.push(`jobs.${jobId}.if`)
      for (const [index, step] of (job.steps ?? []).entries()) {
        if (typeof step.if === 'string' && step.if.includes('secrets'))
          offenders.push(`jobs.${jobId}.steps[${index}]${step.name ? `（${step.name}）` : ''}.if`)
      }
    }
    expect(offenders).toEqual([])
  })
})
