/**
 * deploy.yml 的登录 readiness 接线行为测试：光有 `db:auth-readiness` 命令不够 —— 它必须在
 * **seed / 数据平面之后、部署成功之前**真的被跑到，且默认严格、只有 workflow_dispatch +
 * `allow_auth_bootstrap=true` 才可能放行，失败判定要能被注解步骤取回。这些是「工作流字符串里
 * 的约定」，没有类型系统兜底，所以用解析 YAML 的用例钉住。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { REPO_ROOT } from '../../lib/repo-root.ts'

interface WorkflowStep {
  name?: string
  id?: string
  uses?: string
  if?: string
  env?: Record<string, string>
  run?: string
  with?: { script?: string; envs?: string; [key: string]: unknown }
}

interface WorkflowDoc {
  on: {
    workflow_call: { inputs: Record<string, { type?: string; default?: unknown }> }
    workflow_dispatch: { inputs: Record<string, { type?: string; default?: unknown }> }
  }
  jobs: { deploy: { steps: WorkflowStep[] } }
}

const SOURCE = readFileSync(join(REPO_ROOT, '.github/workflows/deploy.yml'), 'utf8')
const doc = parse(SOURCE) as WorkflowDoc
const steps = doc.jobs.deploy.steps

/** GitHub Actions 表达式字面量（普通字符串里的 `${{ }}` 会触发 no-template-curly-in-string） */
function ghExpr(expression: string): string {
  return `\${{ ${expression} }}`
}

function step(name: string): WorkflowStep {
  const found = steps.find((item) => item.name === name)
  if (found === undefined) throw new Error(`deploy.yml 里没有步骤「${name}」`)
  return found
}

function indexOfStep(name: string): number {
  const index = steps.findIndex((item) => item.name === name)
  if (index < 0) throw new Error(`deploy.yml 里没有步骤「${name}」`)
  return index
}

describe('deploy.yml：allow_auth_bootstrap 输入与默认值', () => {
  it('workflow_dispatch 与 workflow_call 都声明 allow_auth_bootstrap（boolean，默认 false）', () => {
    for (const trigger of [doc.on.workflow_dispatch, doc.on.workflow_call]) {
      expect(trigger.inputs.allow_auth_bootstrap).toMatchObject({ type: 'boolean', default: false })
    }
  })
})

describe('deploy.yml：readiness 的位置与执行命令', () => {
  it('顺序：Seed → Wait for health → Verify login readiness → Post-deploy verification', () => {
    const seed = indexOfStep('Seed reference data on server')
    const health = indexOfStep('Wait for health after seeding')
    const readiness = indexOfStep('Verify login readiness on server')
    const postVerify = indexOfStep('Post-deploy verification')

    expect(seed).toBeLessThan(health)
    expect(health).toBeLessThan(readiness)
    expect(readiness).toBeLessThan(postVerify)
    expect(steps[readiness]?.uses).toMatch(/^appleboy\/ssh-action@v\d+\.\d+\.\d+$/)
  })

  it('在 backend 容器里跑同一个 db-auth-readiness.ts，读 /app/env-local/.env.production', () => {
    const script = step('Verify login readiness on server').with?.script ?? ''
    expect(script).toContain('/app/seed-tooling/bin/db-auth-readiness.ts')
    expect(script).toContain('--env-file /app/env-local/.env.production')
    expect(script).toContain('docker compose exec -T backend node')
    // 只读（不写库）；工具链从同一个 tag 的 seed-tooling.tar.gz 重新拷入、跑完清掉
    expect(script).toContain('tar xzf seed-tooling.tar.gz')
    expect(script).toContain('rm -rf /app/seed-tooling')
    // 失败判定落盘，供注解步骤取回；脚本自己保留 exit code
    expect(script).toContain('/tmp/auth-readiness.log')
    expect(script).toContain('exit "$rc"')
    // 不碰任何数据库口令（连接参数只从容器内 env 文件读）
    expect(script).not.toContain('DATABASE_PG_PASS')
    expect(script).not.toContain('POSTGRES_PASSWORD')
  })

  it('--allow-bootstrap 只在 AUTH_BOOTSTRAP_ALLOWED=true 时追加，绝不无条件默认放行', () => {
    const readiness = step('Verify login readiness on server')
    const script = readiness.with?.script ?? ''

    expect(script).toMatch(
      /if \[ "\$\{AUTH_BOOTSTRAP_ALLOWED:-false\}" = "true" \]; then[\s\S]*?--allow-bootstrap/,
    )
    expect(script).toContain('set -- "$@" --allow-bootstrap')
    // 唯一出现 --allow-bootstrap 的地方是条件分支里的 `set -- "$@" --allow-bootstrap`；
    // 默认路径的命令行只带 "$@"，绝不会无条件带上放行旗标。
    expect(script.split('--allow-bootstrap').length - 1).toBe(1)
    expect(script).not.toMatch(/db-auth-readiness\.ts[^\n]*--allow-bootstrap/)
    // 环境变量从 Generate 步骤经 env 上下文传进 ssh-action
    expect(readiness.env).toEqual({
      AUTH_BOOTSTRAP_ALLOWED: ghExpr('env.AUTH_BOOTSTRAP_ALLOWED'),
    })
    expect(readiness.with?.envs).toContain('AUTH_BOOTSTRAP_ALLOWED')
  })

  it('generate 步骤：默认写 AUTH_BOOTSTRAP_ALLOWED=false，只有 workflow_dispatch 才允许 true', () => {
    const generate = step('Generate server env files')
    expect(generate.env?.ALLOW_AUTH_BOOTSTRAP).toBe(ghExpr('inputs.allow_auth_bootstrap'))
    const run = generate.run ?? ''
    expect(run).toContain('echo "AUTH_BOOTSTRAP_ALLOWED=false" >> "$GITHUB_ENV"')
    expect(run).toContain('echo "AUTH_BOOTSTRAP_ALLOWED=true" >> "$GITHUB_ENV"')
    expect(run).toMatch(/allow_bootstrap[\s\S]*?DEPLOY_EVENT_NAME[\s\S]*?workflow_dispatch/)
    expect(run).toContain('只接受 true/false')
  })
})

describe('deploy.yml：失败注解与 Summary', () => {
  it('失败注解步骤取回 /tmp/auth-readiness.log，并把 AUTH-READINESS FAILED 转成 ::error::', () => {
    const fetchStep = step('Fetch failure verdict (annotation)')
    expect(fetchStep.if).toBe('failure()')
    // readiness 日志只在 readiness 步骤本次 outcome=failure 时才取，避免更早步骤失败时读到
    // 上一轮部署残留的 /tmp/auth-readiness.log 并误标成本次失败。
    expect(step('Verify login readiness on server').id).toBe('verify_login_readiness')
    expect(fetchStep.env?.READINESS_OUTCOME).toBe(ghExpr('steps.verify_login_readiness.outcome'))
    const run = fetchStep.run ?? ''
    expect(run).toMatch(
      /if \[ "\$\{READINESS_OUTCOME:-\}" = "failure" \]; then[\s\S]*?\/tmp\/auth-readiness\.log/,
    )
    expect(run).toContain('/tmp/auth-readiness.log')
    expect(run).toContain('AUTH-READINESS FAILED')
    expect(run).toContain('AUTH-READINESS BOOTSTRAP-WARN')
    expect(run).toContain('::error::登录 readiness 判定')
  })

  it('deploy on server 开头清掉旧的 readiness 日志（防旧判定被当成本次）', () => {
    const script = step('Deploy on server').with?.script ?? ''
    expect(script).toContain('rm -f /tmp/auth-readiness.log')
  })

  it('summary 暴露 readiness 结果与 bootstrap 放行状态，并带 WARNING 横幅', () => {
    const summary =
      (step('Summary').run ?? '') + (step('Summary').env ? JSON.stringify(step('Summary').env) : '')
    expect(summary).toContain('AUTH_BOOTSTRAP_ALLOWED')
    expect(summary).toContain('登录 readiness bootstrap 放行')
    expect(summary).toContain('Verify login readiness on server')
    expect(summary).toContain('部署成功不等于登录可用')
  })
})

describe('deploy.yml：失败策略可读且不自相矛盾', () => {
  it('默认严格：任务注释与 step 文案都写清 fail-closed；bootstrap 只作显式窗口', () => {
    expect(SOURCE).toContain('默认严格（fail-closed）')
    expect(SOURCE).toContain('POST-VERIFY FAILED')
    expect(SOURCE).toContain('登录 readiness bootstrap 放行')
    // 部署成功判据不能被提前宣告：容器更新只是「后续还有门禁」
    expect(SOURCE).toContain('全部通过才算部署成功')
  })
})
