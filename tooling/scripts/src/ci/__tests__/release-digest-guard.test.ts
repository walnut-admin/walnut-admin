/* eslint-disable no-template-curly-in-string -- 行为用例直接拼接并执行 workflow 里的 shell 脚本字面量 */
/**
 * release.yml images job 的 digest 收口（I-08）。
 *
 * 成功路径：三个镜像的 digest 必须都是合法 sha256:<64 hex>，任一缺失 / 空 / n/a 都要让
 * Verify image digests 输出 ::error:: 并以非 0 退出，从而让 images job 失败。
 * 失败路径：Image digests（if: always()）仍写摘要与 n/a 诊断且自身不失败；Verify 不带 if，
 * 依赖 GitHub 默认 success() 在前序失败时跳过，不覆盖原始构建 / push 错误。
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
  if?: string
  uses?: string
  run?: string
  'continue-on-error'?: boolean | string
}

interface WorkflowJob {
  env?: Record<string, string | number>
  steps?: WorkflowStep[]
}

interface WorkflowDoc {
  jobs: Record<string, WorkflowJob>
}

const release = parseYaml(
  readFileSync(join(REPO_ROOT, '.github/workflows/release.yml'), 'utf8'),
) as WorkflowDoc
const imagesJob = release.jobs.images
const steps = imagesJob?.steps ?? []
const stepNamed = (name: string) => steps.find((step) => step.name === name)

const imageDigestsStep = stepNamed('Image digests')
const uploadStep = stepNamed('Upload digests (artifact)')
const verifyStep = stepNamed('Verify image digests')
const imageDigestsScript = imageDigestsStep?.run ?? ''
const verifyScript = verifyStep?.run ?? ''

type ImageName = 'nginx' | 'backend' | 'frontend'
const IMAGES: ImageName[] = ['nginx', 'backend', 'frontend']
const DIGESTS: Record<ImageName, string> = {
  nginx: `sha256:${'a'.repeat(64)}`,
  backend: `sha256:${'b'.repeat(64)}`,
  frontend: `sha256:${'f'.repeat(64)}`,
}
const TAG = 'v1.2.3'
const REGISTRY = 'ccr.ccs.tencentyun.com'
const IMAGE_NS = 'tron1997'

describe('release.yml —— images job digest 收口（I-08）', () => {
  it('保留失败路径诊断：Image digests 与 Upload 仍 always，Verify 不带 if（默认 success-only）', () => {
    expect(imageDigestsStep, 'release.yml 应当有 Image digests 步骤').toBeDefined()
    expect(uploadStep, 'release.yml 应当有 Upload digests (artifact) 步骤').toBeDefined()
    expect(verifyStep, 'release.yml 应当有 Verify image digests 步骤').toBeDefined()
    expect(imageDigestsStep?.if?.trim()).toBe('always()')
    expect(uploadStep?.if?.trim()).toBe('always()')
    expect(
      verifyStep?.if,
      'Verify 不能带 always/failure 条件，否则会在失败路径追加错误',
    ).toBeUndefined()
    expect(verifyStep?.['continue-on-error']).toBeUndefined()
    const names = steps.map((step) => step.name)
    const pushIndex = names.indexOf('Push backend + frontend images (timeout + retry)')
    const imageIndex = names.indexOf('Image digests')
    const uploadIndex = names.indexOf('Upload digests (artifact)')
    const verifyIndex = names.indexOf('Verify image digests')
    expect(pushIndex).toBeGreaterThan(-1)
    expect(imageIndex).toBeGreaterThan(pushIndex)
    expect(uploadIndex).toBeGreaterThan(imageIndex)
    expect(verifyIndex).toBeGreaterThan(uploadIndex)
  })

  it('digest 采集有有限重试，Verify 要求严格 sha256 并在失败时输出 ::error::', () => {
    expect(Number(imagesJob?.env?.DIGEST_ATTEMPTS)).toBe(3)
    expect(Number(imagesJob?.env?.DIGEST_RETRY_SECONDS)).toBe(5)
    expect(imageDigestsScript).toContain('while [ "$attempt" -le "$ATTEMPTS" ]')
    expect(imageDigestsScript).not.toContain('while true')
    expect(imageDigestsScript).toContain(`digest_regex='^sha256:[0-9a-f]{64}$'`)
    expect(verifyScript).toContain('sha256:[0-9a-f]{64}')
    expect(verifyScript).toContain('::error::')
    expect(verifyScript).toContain('process.exit(1)')
  })
})

const bash = findBash()
const run = bash === null ? it.skip : it

const shellPath = (value: string) => value.replace(/\\/g, '/')

// docker 桩：按镜像名记录调用次数；前 STUB_FAIL_TIMES 次模拟 registry 尚未就绪（return 1），
// 之后输出环境里指定的 digest（可为空 / n/a / 假值，用于验证采集端只接受真实 sha256）。
const dockerStub = [
  'docker() {',
  '  if [ "$1" != "buildx" ] || [ "$2" != "imagetools" ] || [ "$3" != "inspect" ]; then',
  '    printf "unexpected docker invocation: %s\\n" "$*" >&2',
  '    return 99',
  '  fi',
  '  local ref="$4"',
  '  local key="${ref##*/}"',
  '  key="${key%%:*}"',
  '  printf "%s\\n" "$ref" >> "$STUB_CALLS_FILE"',
  '  local count=0',
  '  if [ -f "$STUB_STATE_DIR/$key.count" ]; then',
  '    count=$(cat "$STUB_STATE_DIR/$key.count")',
  '  fi',
  '  count=$((count + 1))',
  '  printf "%s\\n" "$count" > "$STUB_STATE_DIR/$key.count"',
  '  if [ "$count" -le "$STUB_FAIL_TIMES" ]; then',
  '    printf "simulated registry lag for %s (attempt %s)\\n" "$ref" "$count" >&2',
  '    return 1',
  '  fi',
  '  case "$key" in',
  '    nginx) printf "%s\\n" "${STUB_NGINX_DIGEST:-}" ;;',
  '    backend) printf "%s\\n" "${STUB_BACKEND_DIGEST:-}" ;;',
  '    frontend) printf "%s\\n" "${STUB_FRONTEND_DIGEST:-}" ;;',
  '    *) return 98 ;;',
  '  esac',
  '}',
].join('\n')

function runDigestFlow(
  options: {
    digests?: Partial<Record<ImageName, string>>
    failTimes?: number
    attempts?: number
    retrySeconds?: number
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 'walnut-release-digest-'))
  try {
    const stateDir = join(dir, 'state')
    mkdirSync(stateDir)
    const summaryPath = join(dir, 'summary.md')
    const callsPath = join(dir, 'calls.log')
    writeFileSync(summaryPath, '')
    writeFileSync(callsPath, '')
    const digests = { ...DIGESTS, ...options.digests }
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      GITHUB_STEP_SUMMARY: shellPath(summaryPath),
      TAG,
      REGISTRY,
      IMAGE_NS,
      DIGEST_ATTEMPTS: String(options.attempts ?? 2),
      DIGEST_RETRY_SECONDS: String(options.retrySeconds ?? 0),
      STUB_CALLS_FILE: shellPath(callsPath),
      STUB_STATE_DIR: shellPath(stateDir),
      STUB_FAIL_TIMES: String(options.failTimes ?? 0),
      STUB_NGINX_DIGEST: digests.nginx,
      STUB_BACKEND_DIGEST: digests.backend,
      STUB_FRONTEND_DIGEST: digests.frontend,
    }
    const collect = spawnSync(bash!, ['-c', `${dockerStub}\n\n${imageDigestsScript}`], {
      cwd: dir,
      encoding: 'utf8',
      env,
    })
    const digestsFile = join(dir, 'digests.json')
    const parsed = existsSync(digestsFile)
      ? (JSON.parse(readFileSync(digestsFile, 'utf8')) as Record<string, string>)
      : null
    const summary = readFileSync(summaryPath, 'utf8')
    const calls = readFileSync(callsPath, 'utf8')
      .split('\n')
      .filter((line) => line !== '')
    const countOf = (image: ImageName) => {
      const file = join(stateDir, `${image}.count`)
      return existsSync(file) ? Number(readFileSync(file, 'utf8').trim()) : 0
    }
    const counts: Record<ImageName, number> = {
      nginx: countOf('nginx'),
      backend: countOf('backend'),
      frontend: countOf('frontend'),
    }
    const verify = spawnSync(bash!, ['-c', verifyScript], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env },
    })
    return {
      status: collect.status,
      output: `${collect.stdout ?? ''}${collect.stderr ?? ''}`,
      summary,
      parsed,
      calls,
      counts,
      verify: {
        status: verify.status,
        output: `${verify.stdout ?? ''}${verify.stderr ?? ''}`,
      },
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function runVerify(digestsJson: unknown) {
  const dir = mkdtempSync(join(tmpdir(), 'walnut-release-verify-'))
  try {
    writeFileSync(
      join(dir, 'digests.json'),
      typeof digestsJson === 'string' ? digestsJson : JSON.stringify(digestsJson),
      'utf8',
    )
    const result = spawnSync(bash!, ['-c', verifyScript], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env },
    })
    return {
      status: result.status,
      output: `${result.stdout ?? ''}${result.stderr ?? ''}`,
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('release.yml —— digest 采集与校验行为', () => {
  run('三个真实 sha256 摘要通过 Verify，digests.json 保持 tag / registry / 各镜像结构', () => {
    const result = runDigestFlow()
    expect(result.status, result.output).toBe(0)
    expect(result.parsed).toEqual({
      tag: TAG,
      registry: `${REGISTRY}/${IMAGE_NS}`,
      nginx: DIGESTS.nginx,
      backend: DIGESTS.backend,
      frontend: DIGESTS.frontend,
    })
    expect(result.calls).toEqual(IMAGES.map((image) => `${REGISTRY}/${IMAGE_NS}/${image}:${TAG}`))
    expect(result.counts).toEqual({ nginx: 1, backend: 1, frontend: 1 })
    expect(result.summary).toContain(`| nginx | \`${DIGESTS.nginx}\` |`)
    expect(result.summary).toContain(`| backend | \`${DIGESTS.backend}\` |`)
    expect(result.summary).toContain(`| frontend | \`${DIGESTS.frontend}\` |`)
    expect(result.verify.status, result.verify.output).toBe(0)
    expect(result.verify.output).toContain('三个镜像 digest 校验通过')
  })

  run('registry 偶发未就绪时在 ATTEMPTS 内重试，随后真实摘要通过', () => {
    const result = runDigestFlow({ failTimes: 1, attempts: 2 })
    expect(result.status, result.output).toBe(0)
    expect(result.counts).toEqual({ nginx: 2, backend: 2, frontend: 2 })
    expect(result.parsed?.nginx).toBe(DIGESTS.nginx)
    expect(result.parsed?.backend).toBe(DIGESTS.backend)
    expect(result.parsed?.frontend).toBe(DIGESTS.frontend)
    expect(result.output).toContain('::warning::')
    expect(result.verify.status, result.verify.output).toBe(0)
  })

  run('重试耗尽记为 n/a，采集步骤自身不失败，但成功路径 Verify 明确失败并列出镜像', () => {
    const result = runDigestFlow({ failTimes: 99, attempts: 2 })
    expect(result.status, 'Image digests 是 always 诊断步骤，不应自行失败').toBe(0)
    expect(result.parsed).toEqual({
      tag: TAG,
      registry: `${REGISTRY}/${IMAGE_NS}`,
      nginx: 'n/a',
      backend: 'n/a',
      frontend: 'n/a',
    })
    expect(result.counts).toEqual({ nginx: 2, backend: 2, frontend: 2 })
    expect(result.verify.status).not.toBe(0)
    expect(result.verify.output).toContain('::error::')
    for (const image of IMAGES) {
      expect(result.verify.output).toContain(`${image}="n/a"`)
    }
    expect(result.verify.output).not.toContain('校验通过')
  })

  run('inspect 返回的 n/a / 空串 / 非 64 位 sha256 不会被当成真实 digest', () => {
    for (const bad of ['n/a', '', 'sha256:abc', `sha256:${'A'.repeat(64)}`]) {
      const result = runDigestFlow({ digests: { backend: bad }, attempts: 1 })
      expect(result.status, `${JSON.stringify(bad)}: ${result.output}`).toBe(0)
      expect(result.parsed?.backend, `${JSON.stringify(bad)} 应落为 n/a`).toBe('n/a')
      expect(result.verify.status).not.toBe(0)
      expect(result.verify.output).toContain('::error::')
    }
  })

  run(
    '前序构建/push 失败时：诊断仍写 n/a 摘要与 digests.json，且不追加 ::error:: 掩盖原始错误',
    () => {
      const result = runDigestFlow({ failTimes: 99, attempts: 1 })
      expect(result.status, result.output).toBe(0)
      expect(result.output).not.toContain('::error::')
      expect(result.summary).toContain('## 镜像')
      for (const image of IMAGES) {
        expect(result.summary).toContain(`| ${image} | \`n/a\` |`)
      }
      expect(result.parsed).toEqual({
        tag: TAG,
        registry: `${REGISTRY}/${IMAGE_NS}`,
        nginx: 'n/a',
        backend: 'n/a',
        frontend: 'n/a',
      })
    },
  )

  run('Verify 拒绝缺失 / 空串 / n/a / 短摘要 / 大写 hex / 非法 JSON，并输出 ::error::', () => {
    const valid = {
      tag: TAG,
      registry: `${REGISTRY}/${IMAGE_NS}`,
      nginx: DIGESTS.nginx,
      backend: DIGESTS.backend,
      frontend: DIGESTS.frontend,
    }
    const cases: Array<[string, unknown]> = [
      ['n/a', { ...valid, backend: 'n/a' }],
      ['空串', { ...valid, frontend: '' }],
      [
        '缺失字段',
        {
          tag: TAG,
          registry: `${REGISTRY}/${IMAGE_NS}`,
          nginx: DIGESTS.nginx,
          backend: DIGESTS.backend,
        },
      ],
      ['短 sha256', { ...valid, nginx: 'sha256:abc' }],
      ['大写 hex', { ...valid, frontend: `sha256:${'A'.repeat(64)}` }],
      ['非法 JSON', '{not-json'],
      ['null', null],
    ]
    for (const [label, content] of cases) {
      const result = runVerify(content)
      expect(result.status, `${label}: ${result.output}`).not.toBe(0)
      expect(result.output, `${label} 应有 ::error::`).toContain('::error::')
    }
  })
})
