/**
 * Release PR 必需检查名 ↔ 真实 workflow job 显示名的机械守卫。
 *
 * `RELEASE_PR_REQUIRED_CHECKS` 必须等于 `pull_request` 触发的 `.github/workflows/*.yml`
 * 里 job 的 `name`（GitHub 实际显示的 check 名）；tag / dispatch-only workflow 的同名 job
 * 不算 PR 的必需检查。历史漂移：job 改名而常量未改、单测重抄旧名，真实发版却永远等不到。
 *
 * 真源是解析出的真实 `jobs.*.name`（缺省回落 job id），不重抄期望；文档不参与判定。
 */

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { REPO_ROOT } from '@walnut/scripts/lib/repo-root'
import { describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
import { RELEASE_PR_REQUIRED_CHECKS } from '../release-pr.ts'

interface WorkflowJob {
  name?: unknown
}

interface WorkflowJobs {
  file: string
  pullRequest: boolean
  jobs: { id: string; name: string }[]
}

interface JobRef {
  file: string
  id: string
  name: string
}

const WORKFLOW_DIR = join(REPO_ROOT, '.github', 'workflows')
const REQUIRED_SOURCES = ['ci.yml', 'dependency-review.yml'] as const

/** `.github/workflows` 下全部 workflow（按文件名排序，失败信息稳定） */
function workflowFiles(): string[] {
  const files = readdirSync(WORKFLOW_DIR)
    .filter((file) => file.endsWith('.yml') || file.endsWith('.yaml'))
    .sort()
  if (files.length === 0) throw new Error(`${WORKFLOW_DIR} 下没有 workflow，无法校验必需检查名`)
  return files
}

/** GitHub 的 check 名：job 显式 `name`，省略时回落到 job id；这里不替它 trim 或归一化 */
function jobDisplayName(file: string, id: string, job: WorkflowJob | null | undefined): string {
  if (job === null || job === undefined || typeof job !== 'object') {
    throw new Error(`${file} 的 job ${id} 不是对象，无法读取 name`)
  }
  if (job.name === undefined || job.name === null) return id
  if (typeof job.name !== 'string' || job.name.trim() === '') {
    throw new Error(`${file} 的 job ${id} 的 name 不是非空字符串`)
  }
  return job.name
}

/**
 * 顶层 `on` 的声明。YAML 1.2 / 默认解析器给键 `on`；YAML 1.1 会把裸 `on` 解析成 boolean
 * true（对象键成为字符串 `true`）——两种都读，避免换解析器后把所有 workflow 静默判成非 PR。
 */
function triggersOf(doc: Record<string, unknown>): unknown {
  if ('on' in doc) return doc.on
  if ('true' in doc) return doc.true
  return undefined
}

/** GitHub 的 `on` 可以是单一事件字符串、事件数组或事件配置对象（同 gate-wiring 判定口径） */
function isPullRequestTrigger(triggers: unknown): boolean {
  if (typeof triggers === 'string') return triggers === 'pull_request'
  if (Array.isArray(triggers)) return triggers.includes('pull_request')
  return typeof triggers === 'object' && triggers !== null && 'pull_request' in triggers
}

function parsedWorkflows(files: readonly string[]): WorkflowJobs[] {
  return files.map((file) => {
    const raw = parseYaml(readFileSync(join(WORKFLOW_DIR, file), 'utf8')) as unknown
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error(`${file} 顶层不是映射，无法校验必需检查名`)
    }
    const doc = raw as Record<string, unknown>
    const jobs = doc.jobs
    if (jobs === undefined || jobs === null || typeof jobs !== 'object' || Array.isArray(jobs)) {
      throw new Error(`${file} 缺少 jobs 映射，无法校验必需检查名`)
    }
    return {
      file,
      pullRequest: isPullRequestTrigger(triggersOf(doc)),
      jobs: Object.entries(jobs as Record<string, WorkflowJob | null | undefined>).map(
        ([id, job]) => ({
          id,
          name: jobDisplayName(file, id, job),
        }),
      ),
    }
  })
}

const files = workflowFiles()
const workflows = parsedWorkflows(files)
const pullRequestWorkflows = workflows.filter((workflow) => workflow.pullRequest)
const prJobs: JobRef[] = pullRequestWorkflows.flatMap((workflow) =>
  workflow.jobs.map((job) => ({ ...job, file: workflow.file })),
)
const nonPrJobs: JobRef[] = workflows
  .filter((workflow) => !workflow.pullRequest)
  .flatMap((workflow) => workflow.jobs.map((job) => ({ ...job, file: workflow.file })))

/** 与发布侧判定同口径：按完整字符串相等匹配，不做大小写 / 空白归一化 */
function missingRequiredChecks(jobs: readonly JobRef[]): string[] {
  const present = new Set(jobs.map((job) => job.name))
  return RELEASE_PR_REQUIRED_CHECKS.filter((name) => !present.has(name))
}

/** 每项必需检查应恰好由一个 PR job 提供；缺失与重名都返回问题（主断言用） */
function requiredProviderIssues(jobs: readonly JobRef[]): string[] {
  const issues: string[] = []
  for (const name of RELEASE_PR_REQUIRED_CHECKS) {
    const count = jobs.filter((job) => job.name === name).length
    if (count !== 1) issues.push(`${name}: ${count} 个提供者`)
  }
  return issues
}

function requiredJobCountIn(file: string): number {
  const required = new Set(RELEASE_PR_REQUIRED_CHECKS)
  return prJobs.filter((job) => job.file === file && required.has(job.name)).length
}

describe('release PR 必需检查名 ↔ 真实 workflow job name', () => {
  it('必需检查名非空、不重复，且 ci.yml 与 dependency-review.yml 均为 PR 触发', () => {
    expect(RELEASE_PR_REQUIRED_CHECKS.length).toBeGreaterThan(0)
    for (const name of RELEASE_PR_REQUIRED_CHECKS) expect(name.trim()).not.toBe('')
    expect(new Set(RELEASE_PR_REQUIRED_CHECKS).size).toBe(RELEASE_PR_REQUIRED_CHECKS.length)
    expect(files).toEqual(expect.arrayContaining([...REQUIRED_SOURCES]))
    expect(pullRequestWorkflows.map((workflow) => workflow.file)).toEqual(
      expect.arrayContaining([...REQUIRED_SOURCES]),
    )
    expect(pullRequestWorkflows.map((workflow) => workflow.file)).not.toContain('release.yml')
    expect(workflows.some((workflow) => !workflow.pullRequest)).toBe(true)
    expect(nonPrJobs.length).toBeGreaterThan(0)
    expect(prJobs.length).toBeGreaterThanOrEqual(RELEASE_PR_REQUIRED_CHECKS.length)
  })

  it('触发解析：on 的字符串 / 数组 / 对象都认 pull_request，且兼容 YAML 1.1 的 true 键', () => {
    const docOf = (source: string): Record<string, unknown> =>
      parseYaml(source) as Record<string, unknown>
    for (const source of [
      'on: pull_request\njobs: {}\n',
      'on: [push, pull_request]\njobs: {}\n',
      'on:\n  pull_request:\n    branches: [main]\njobs: {}\n',
    ]) {
      expect(isPullRequestTrigger(triggersOf(docOf(source))), source).toBe(true)
    }
    for (const source of [
      'on: push\njobs: {}\n',
      'on: [push, workflow_dispatch]\njobs: {}\n',
      'on:\n  workflow_dispatch:\n    inputs: {}\njobs: {}\n',
      'on: pull_request_target\njobs: {}\n',
    ]) {
      expect(isPullRequestTrigger(triggersOf(docOf(source))), source).toBe(false)
    }
    const yaml11 = parseYaml('on: pull_request\njobs: {}\n', {
      schema: 'yaml-1.1',
    }) as Record<string, unknown>
    expect(yaml11.on).toBeUndefined()
    expect(triggersOf(yaml11)).toBe('pull_request')
    expect(isPullRequestTrigger(triggersOf(yaml11))).toBe(true)
  })

  it('每一项都在 pull_request 触发 workflow 的 job 显示名中存在，且恰好由一个 job 提供', () => {
    const missing = missingRequiredChecks(prJobs)
    expect(
      missing,
      `必需检查名不在 pull_request 触发 workflow 的 jobs.*.name 中：${missing.join('、')}。` +
        '请保持 release-pr.ts 的常量与 PR workflow job name 一致；' +
        `当前 PR job 名：${prJobs.map((job) => job.name).join('；')}`,
    ).toEqual([])
    expect(requiredProviderIssues(prJobs), '必需检查必须各由一个 PR workflow job 提供').toEqual([])
  })

  it('6 项全部来自 PR 触发的 ci.yml 与 dependency-review.yml（当前 5 + 1）', () => {
    expect(RELEASE_PR_REQUIRED_CHECKS).toHaveLength(6)
    expect(requiredJobCountIn('ci.yml')).toBe(5)
    expect(requiredJobCountIn('dependency-review.yml')).toBe(1)
    expect(requiredJobCountIn('ci.yml') + requiredJobCountIn('dependency-review.yml')).toBe(
      RELEASE_PR_REQUIRED_CHECKS.length,
    )
  })

  it('守卫自检：PR workflow 中真实 job 改名后同一判据会报缺失', () => {
    const target = prJobs.find((job) => RELEASE_PR_REQUIRED_CHECKS.includes(job.name))
    if (!target) throw new Error('PR workflow 中找不到必需检查对应的 job')
    const renamed = prJobs.map((job) =>
      job.name === target.name ? { ...job, name: `${job.name} (renamed)` } : job,
    )
    expect(missingRequiredChecks(renamed)).toEqual([target.name])
    expect(requiredProviderIssues(renamed)).toContain(`${target.name}: 0 个提供者`)
  })

  it('守卫自检：同一必需检查在 PR workflow 中出现两次会被判为重名', () => {
    const target = prJobs.find((job) => RELEASE_PR_REQUIRED_CHECKS.includes(job.name))
    if (!target) throw new Error('PR workflow 中找不到必需检查对应的 job')
    const duplicated = [...prJobs, { ...target, id: `${target.id}-duplicate` }]
    expect(requiredProviderIssues(duplicated)).toEqual([`${target.name}: 2 个提供者`])
  })

  it('守卫自检：非 PR 触发 workflow 的同名 job 不算覆盖', () => {
    const target = prJobs.find((job) => RELEASE_PR_REQUIRED_CHECKS.includes(job.name))
    if (!target) throw new Error('PR workflow 中找不到必需检查对应的 job')
    const prWithoutTarget = prJobs.filter((job) => job !== target)
    const nonPrWithSameName: JobRef[] = [...nonPrJobs, { ...target, file: 'non-pr-same-name.yml' }]
    expect(nonPrWithSameName.some((job) => job.name === target.name)).toBe(true)
    expect(missingRequiredChecks(prWithoutTarget)).toEqual([target.name])
    expect(requiredProviderIssues(prWithoutTarget)).toContain(`${target.name}: 0 个提供者`)
    // 若错误地把非 PR workflow 一起算进来，同名 job 会「补上」缺口；PR-only 判据必须报缺失。
    expect(missingRequiredChecks([...prWithoutTarget, ...nonPrWithSameName])).toEqual([])
  })
})
