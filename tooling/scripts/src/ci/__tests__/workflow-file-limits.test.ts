/**
 * GitHub Actions 对「含表达式的单个 YAML 值」有 21,000 字符上限
 * （`Exceeded max expression length 21000`）。超限时整个 workflow 解析失败（0-job），
 * actionlint 不拦；release.yml 调用 deploy.yml，这里超限会让 release / deploy 两个工作流一起失效。
 *
 * 背景：deploy.yml 的 `Deploy on server` 步骤原始文本曾达 21,152 字符（含缩进与注释），
 * 已精简至 20,000 以下。本测试钉住该预算，并顺带扫描所有 workflow 的步骤与含表达式脚本值。
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { REPO_ROOT } from '../../lib/repo-root.ts'

const WORKFLOW_DIR = join(REPO_ROOT, '.github/workflows')
const STEP_LIMIT = 20_000
const GITHUB_EXPRESSION_LIMIT = 21_000

interface RawStep {
  source: string
  startLine: number
  endLine: number
}

/**
 * 按原始文本取一个步骤：从 `- name: <name>` 到下一个同级 `- ` 之前，含缩进。
 * 这比 YAML 解析后的值更保守（带注释、缩进与步骤间距），并与超限现场 21,152 的口径一致。
 */
function rawStepSource(source: string, stepName: string): RawStep {
  const lines = source.replace(/\r\n/g, '\n').split('\n')
  const start = lines.findIndex((line) => line.trimStart() === `- name: ${stepName}`)
  if (start < 0) throw new Error(`workflow 里找不到步骤「${stepName}」`)
  const indent = lines[start]?.match(/^\s*/)?.[0] ?? ''
  let end = lines.findIndex((line, index) => index > start && line.startsWith(`${indent}- `))
  if (end < 0) end = lines.length
  return { source: lines.slice(start, end).join('\n'), startLine: start + 1, endLine: end }
}

function workflowFiles(): string[] {
  return readdirSync(WORKFLOW_DIR)
    .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
    .sort()
}

describe('workflow 文件体积守卫（GitHub 21,000 字符表达式上限）', () => {
  it('deploy.yml 的 Deploy on server 原始步骤文本 ≤ 20,000 字符（留 ≥1,000 余量）', () => {
    const file = join(WORKFLOW_DIR, 'deploy.yml')
    const step = rawStepSource(readFileSync(file, 'utf8'), 'Deploy on server')
    expect(
      step.source.length,
      `Deploy on server 原始步骤 ${step.source.length} 字符（行 ${step.startLine}-${step.endLine}）；` +
        `GitHub 上限是 ${GITHUB_EXPRESSION_LIMIT}，预算 ${STEP_LIMIT}。` +
        '详细说明请移到步骤上方或文档，不要堆回 ssh script 的注释里。',
    ).toBeLessThanOrEqual(STEP_LIMIT)
  })

  it('所有 workflow 的具名步骤原始文本都在 20,000 字符预算内', () => {
    const overLimit: string[] = []
    for (const name of workflowFiles()) {
      const source = readFileSync(join(WORKFLOW_DIR, name), 'utf8')
      const lines = source.replace(/\r\n/g, '\n').split('\n')
      for (let index = 0; index < lines.length; index++) {
        const match = /^ {6}- name: (.+)$/.exec(lines[index] ?? '')
        if (match === null) continue
        const step = rawStepSource(source, match[1] ?? '')
        if (step.source.length > STEP_LIMIT) {
          overLimit.push(
            `${name}:${step.startLine} ${match[1]} = ${step.source.length} 字符（行 ${step.startLine}-${step.endLine}）`,
          )
        }
      }
    }
    expect(overLimit, '以下步骤超过 20,000 字符预算，请把说明移到步骤外或拆分步骤').toEqual([])
  })

  it('所有 workflow 中含表达式的 run / with.script 值 ≤ 20,000 字符（GitHub 按单个值计长）', () => {
    interface WorkflowStep {
      name?: string
      run?: unknown
      with?: Record<string, unknown>
    }
    interface WorkflowDoc {
      jobs?: Record<string, { steps?: WorkflowStep[] }>
    }

    const overLimit: string[] = []
    for (const name of workflowFiles()) {
      const source = readFileSync(join(WORKFLOW_DIR, name), 'utf8')
      const doc = parse(source) as WorkflowDoc
      for (const [jobId, job] of Object.entries(doc.jobs ?? {})) {
        for (const [index, step] of (job.steps ?? []).entries()) {
          const values: Array<[string, unknown]> = [
            ['run', step.run],
            ['with.script', step.with?.script],
          ]
          for (const [kind, value] of values) {
            if (typeof value !== 'string' || !/\$\{\{/.test(value)) continue
            if (value.length > STEP_LIMIT) {
              overLimit.push(
                `${name} jobs.${jobId}.steps[${index}]${step.name ? `（${step.name}）` : ''}.${kind} = ${value.length} 字符`,
              )
            }
          }
        }
      }
    }
    expect(
      overLimit,
      `含 ${{}} 的单个 YAML 值超过 ${STEP_LIMIT} 字符（GitHub 上限 ${GITHUB_EXPRESSION_LIMIT}）；` +
        '请把逻辑移到仓库脚本或拆分步骤',
    ).toEqual([])
  })
})
