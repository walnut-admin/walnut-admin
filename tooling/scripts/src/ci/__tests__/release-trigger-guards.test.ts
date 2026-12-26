/* eslint-disable no-template-curly-in-string -- 这里断言的就是 workflow 里的 GitHub Actions 表达式字面量 */
/**
 * 发布触发与基础镜像预暖的输入守卫。
 *
 * release.yml：guard 是唯一根作业，校验 ref_type=tag、vX.Y.Z 且等于 apps/admin 版本（fixed 组真源），
 * 其余作业都经 needs 链依赖它；seed 资产版本也只能取同一真源。
 * warm-registry-base.yml：target_tag 必须落在 base- 专用命名空间，说明与远程脚本同时拒绝发布
 * tag / 共享别名。行为用例直接执行抽出的脚本（docker 用桩），静态用例钉住依赖图与 env 接线。
 */
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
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
  'continue-on-error'?: boolean | string
  with?: { script?: string; envs?: string; [key: string]: unknown }
}

interface WorkflowJob {
  name?: string
  needs?: string | string[]
  if?: string
  'continue-on-error'?: boolean | string
  steps?: WorkflowStep[]
}

interface WorkflowDoc {
  env?: Record<string, string>
  on: {
    push?: { tags?: string[] }
    workflow_dispatch?: {
      inputs?: Record<
        string,
        { description?: string; default?: unknown; type?: string; required?: boolean }
      >
    }
  }
  jobs: Record<string, WorkflowJob>
}

const workflowDir = join(REPO_ROOT, '.github/workflows')
const release = parseYaml(readFileSync(join(workflowDir, 'release.yml'), 'utf8')) as WorkflowDoc
const warm = parseYaml(
  readFileSync(join(workflowDir, 'warm-registry-base.yml'), 'utf8'),
) as WorkflowDoc

const guardStep = release.jobs.guard?.steps?.find(
  (step) => step.name === 'Require vX.Y.Z release tag and matching version',
)
const guardScript = guardStep?.run ?? ''

const warmStep = warm.jobs.warm?.steps?.[0]
const warmScript = warmStep?.with?.script ?? ''

const packSeedStep = release.jobs.release?.steps?.find((step) => step.name === 'Pack seed asset')
const packSeedScript = packSeedStep?.run ?? ''

function needsOf(job: WorkflowJob): string[] {
  if (job.needs === undefined) return []
  return Array.isArray(job.needs) ? job.needs : [job.needs]
}

/** 作业是否直接或间接需要 guard（有环也不会无限递归；actionlint 另有图校验） */
function reachesGuard(jobId: string, seen: Set<string> = new Set()): boolean {
  if (jobId === 'guard') return true
  if (seen.has(jobId)) return false
  seen.add(jobId)
  const job = release.jobs[jobId]
  if (!job) return false
  return needsOf(job).some((need) => reachesGuard(need, seen))
}

describe('release.yml —— 发布 tag 守卫覆盖全部作业', () => {
  it('保留 tag push 触发与 workflow_dispatch 入口（push tag 路径不被破坏）', () => {
    expect(release.on.push?.tags).toEqual(['v*.*.*'])
    expect(release.on.workflow_dispatch?.inputs?.skip_deploy).toBeDefined()
    expect(release.env?.TAG?.trim()).toBe('${{ github.ref_name }}')
  })

  it('guard 是唯一根作业，所有其它作业都直接或间接 needs guard', () => {
    const ids = Object.keys(release.jobs)
    expect(ids).toEqual(
      expect.arrayContaining([
        'guard',
        'verify',
        'images',
        'release',
        'desktop',
        'android',
        'deploy',
      ]),
    )
    expect(ids.filter((id) => needsOf(release.jobs[id]!).length === 0)).toEqual(['guard'])
    for (const id of ids) {
      for (const need of needsOf(release.jobs[id]!)) {
        expect(ids, `${id} 的 needs 引用了不存在的作业 ${need}`).toContain(need)
      }
    }
    for (const id of ids.filter((id) => id !== 'guard')) {
      expect(reachesGuard(id), `${id} 必须依赖 guard，否则 guard 失败时仍可能启动`).toBe(true)
    }
  })

  it('guard 无条件且不吞错，其他作业的 job 级 if 不能用状态函数绕过失败的 needs', () => {
    expect(release.jobs.guard).toBeDefined()
    // guard 若带 if: false / continue-on-error，会把“失败”变成跳过或成功，下游就可能继续。
    expect(release.jobs.guard?.if).toBeUndefined()
    expect(release.jobs.guard?.['continue-on-error']).toBeUndefined()
    for (const step of release.jobs.guard?.steps ?? []) {
      expect(step.if, 'guard 的步骤不能带 if，否则校验可能被跳过').toBeUndefined()
      expect(step['continue-on-error'], 'guard 的步骤不能吞掉失败').toBeUndefined()
    }
    // 这四种状态函数会覆盖 needs 失败后的隐式 success()；其中 always/failure/cancelled
    // 可能让下游在 guard 失败后仍然运行。现有 deploy 的 `if: !inputs.skip_deploy` 不含它们。
    for (const [id, job] of Object.entries(release.jobs)) {
      if (id === 'guard') continue
      expect(
        job.if ?? '',
        `${id} 的 job 级 if 不能用 always/failure/cancelled 绕过失败的 guard`,
      ).not.toMatch(/\b(?:always|failure|cancelled)\s*\(/)
    }
  })

  it('guard 从 github.ref_type / github.ref_name 取值，并核对 apps/admin 版本真源', () => {
    expect(
      guardStep,
      'release.yml 应当有 Require vX.Y.Z release tag and matching version 步骤',
    ).toBeDefined()
    expect(
      release.jobs.guard?.steps?.some((step) => step.uses === 'actions/checkout@v7'),
      'guard 必须先 checkout 才能读取 tag 里的 apps/admin/package.json',
    ).toBe(true)
    expect(guardStep?.env?.REF_TYPE?.trim()).toBe('${{ github.ref_type }}')
    expect(guardStep?.env?.RELEASE_TAG?.trim()).toBe('${{ github.ref_name }}')
    expect(guardScript).toContain('if [ "$REF_TYPE" != "tag" ]')
    expect(guardScript).toContain('tag_regex=')
    expect(guardScript).toContain('=~ $tag_regex')
    expect(guardScript).toContain(
      `version=$(node -p "require('./apps/admin/package.json').version")`,
    )
    expect(guardScript).toContain('if [ "v${version}" != "${RELEASE_TAG}" ]; then')
  })
})

const bash = findBash()
const run = bash === null ? it.skip : it

function withPackageFixture<T>(files: Record<string, string>, runInFixture: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'walnut-release-guard-'))
  try {
    for (const [relative, content] of Object.entries(files)) {
      const target = join(dir, relative)
      mkdirSync(join(target, '..'), { recursive: true })
      writeFileSync(target, content, 'utf8')
    }
    return runInFixture(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function runGuard(refType: string, refName: string, packageVersion = '0.4.1') {
  return withPackageFixture(
    {
      'apps/admin/package.json': JSON.stringify({ version: packageVersion }),
    },
    (cwd) => {
      const result = spawnSync(bash!, ['-c', guardScript], {
        cwd,
        encoding: 'utf8',
        env: { ...process.env, REF_TYPE: refType, RELEASE_TAG: refName },
      })
      return {
        status: result.status,
        output: `${result.stdout ?? ''}${result.stderr ?? ''}`,
      }
    },
  )
}

describe('release.yml —— guard 脚本行为', () => {
  run('合法发布 tag（tag push 或选 tag 的 dispatch）且等于 apps/admin 版本时通过', () => {
    for (const tag of ['v0.4.1', 'v0.0.0', 'v1.2.3', 'v10.20.30']) {
      const result = runGuard('tag', tag, tag.slice(1))
      expect(result.status, `${tag}: ${result.output}`).toBe(0)
      expect(result.output).toContain(`Release tag 校验通过：${tag}`)
    }
  })

  run('非 tag 的 dispatch（误选分支）失败并提示改选发布 tag', () => {
    const result = runGuard('branch', 'docs/ci-systematic-review')
    expect(result.status).not.toBe(0)
    expect(result.output).toContain('::error::')
    expect(result.output).toContain('ref_type=branch')
    expect(result.output).toContain('vX.Y.Z')
    expect(result.output).toContain('workflow_dispatch')
    expect(result.output).not.toContain('校验通过')
  })

  run('ref_type=tag 但名字不是合法发布版本时同样拒绝', () => {
    const invalid = [
      'main',
      'v1.2',
      'v1.2.3.4',
      '1.2.3',
      'v1.2.3-rc.1',
      'v1.2.3+build.1',
      'v01.2.3',
      'release/v1.2.3',
      'v1.2.3\nv1.2.4',
      '',
    ]
    for (const tag of invalid) {
      const result = runGuard('tag', tag)
      expect(result.status, `${JSON.stringify(tag)} 应被拒绝`).not.toBe(0)
      expect(result.output, `${JSON.stringify(tag)} 应有错误注解`).toContain('::error::')
      expect(result.output, `${JSON.stringify(tag)} 不应打印通过`).not.toContain('校验通过')
    }
  })

  run('tag 形态合法但与 apps/admin/package.json 版本不一致时拒绝（I-03）', () => {
    const result = runGuard('tag', 'v0.4.1', '0.4.0')
    expect(result.status).not.toBe(0)
    expect(result.output).toContain('::error::')
    expect(result.output).toContain('v0.4.1')
    expect(result.output).toContain('v0.4.0')
    expect(result.output).toContain('apps/admin/package.json')
    expect(result.output).toContain('不一致')
    expect(result.output).not.toContain('校验通过')
  })
})

describe('warm-registry-base.yml —— target_tag 限定 base- 专用命名空间', () => {
  it('默认值仍通过，输入说明明确要求 base- 前缀并禁止发布 tag / 共享别名', () => {
    const targetInput = warm.on.workflow_dispatch?.inputs?.target_tag
    expect(targetInput?.default).toBe('base-node-24.24.0')
    expect(targetInput?.description).toContain('base-')
    expect(targetInput?.description).toContain('vX.Y.Z')
    expect(targetInput?.description).toContain('禁止')
    expect(targetInput?.description).toContain('latest')
  })

  it('远程脚本经 env 读取 TARGET_TAG，黑名单、命名空间白名单与字符校验都在 docker 之前', () => {
    expect(warmStep).toBeDefined()
    expect(warmStep?.env?.TARGET_TAG?.trim()).toBe('${{ inputs.target_tag }}')
    expect(warmStep?.env?.SOURCE_IMAGE?.trim()).toBe('${{ inputs.source_image }}')
    expect(warmScript).toContain('v[0-9]*.[0-9]*.[0-9]*|latest|stable)')
    expect(warmScript).toContain('base-[A-Za-z0-9]*)')
    expect(warmScript).toContain('*[!A-Za-z0-9._-]*)')
    expect(warmScript.indexOf('base-[A-Za-z0-9]*)')).toBeLessThan(warmScript.indexOf('docker pull'))
  })

  it('source_image 用纯 bash case 负向字符类校验，不依赖 pipefail 敏感的 printf | grep -q', () => {
    expect(warmScript).toContain('case "$SOURCE_IMAGE" in')
    expect(warmScript).toContain('*[!A-Za-z0-9._:/@-]*)')
    expect(warmScript).toContain('source_image 含非法字符')
    // grep -q / -Eq 提前退出会让 printf 收到 SIGPIPE；pipefail 把成功的校验变成 exit 141。
    expect(warmScript).not.toMatch(/\|\s*grep\b/)
    expect(warmScript).not.toContain("grep -Eq '^[A-Za-z0-9._:/@-]+$'")
    // 字符校验必须在任何 docker 调用之前
    expect(warmScript.indexOf('*[!A-Za-z0-9._:/@-]*)')).toBeLessThan(
      warmScript.indexOf('docker pull'),
    )
  })

  it('docker login 用 here-string 喂 stdin，不回到 printf 管道（docker 不读 stdin 时 pipefail 会 141）', () => {
    const loginLine = warmScript
      .split(/\r?\n/)
      .find((line) => line.trimStart().startsWith('docker login '))
    expect(loginLine).toBe(
      'docker login "$REGISTRY" -u "$TCR_USERNAME" --password-stdin <<< "$TCR_PASSWORD"',
    )
    // printf/echo 管道喂 docker login：docker 不读 stdin（测试桩/异常实现）时上游收到 SIGPIPE，
    // pipefail 会把成功的登录误判为 exit 141。密码仍走 stdin，不进命令行参数。
    expect(warmScript).not.toMatch(/\|\s*docker\s+login\b/)
    expect(warmScript).not.toMatch(/printf[^\n]*\|\s*docker\b/)
    expect(loginLine).not.toMatch(/--password\s/)
  })
})

function runWarm(targetTag: string, sourceImage = 'node:24.24.0-bookworm-slim') {
  // 只用原脚本做 source_image / target_tag 校验与最终 docker 参数拼装；docker 换成桩，
  // 既不碰真实 registry，也能断言非法输入连 docker pull / login / push 都没执行。
  const stubbed = [
    'docker() {',
    '  printf "DOCKER_CALL: %s\\n" "$*"',
    '  return 0',
    '}',
    '',
    warmScript,
  ].join('\n')
  const result = spawnSync(bash!, ['-c', stubbed], {
    encoding: 'utf8',
    env: {
      ...process.env,
      SOURCE_IMAGE: sourceImage,
      TARGET_TAG: targetTag,
      TCR_USERNAME: 'test-user',
      TCR_PASSWORD: 'test-password',
    },
  })
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  return {
    status: result.status,
    output,
    calls: output.split('\n').filter((line) => line.startsWith('DOCKER_CALL: ')),
  }
}

describe('warm-registry-base.yml —— 远程脚本行为', () => {
  run(
    '默认 base-node-24.24.0 与 base- 命名空间内的 tag 仍正常 pull / tag / push 到 backend',
    () => {
      for (const tag of ['base-node-24.24.0', 'base-pnpm-10.1', 'base-A_b.c-2']) {
        const result = runWarm(tag)
        expect(result.status, `${tag}: ${result.output}`).toBe(0)
        expect(result.calls).toContain('DOCKER_CALL: pull node:24.24.0-bookworm-slim')
        expect(result.calls).toContain(
          `DOCKER_CALL: tag node:24.24.0-bookworm-slim ccr.ccs.tencentyun.com/tron1997/backend:${tag}`,
        )
        expect(result.calls).toContain(
          `DOCKER_CALL: push ccr.ccs.tencentyun.com/tron1997/backend:${tag}`,
        )
      }
    },
  )

  run('发布 tag、共享别名、base- 命名空间外或含非法字符的 tag 一律拒绝且不调用 docker', () => {
    const invalid = [
      'v0.4.1',
      'v1.2.3-rc.1',
      'latest',
      'stable',
      'node-24.24.0',
      'Base-node-24.24.0',
      'base',
      'base-',
      'base-.node',
      'base-_node',
      'base-node/24.24.0',
      'base-node:24.24.0',
      'base-node 24.24.0',
      'base-node-24.24.0\n',
      'base-node\nv0.4.1',
      '-base-node',
      '',
    ]
    for (const tag of invalid) {
      const result = runWarm(tag)
      expect(result.status, `${JSON.stringify(tag)} 应被拒绝`).not.toBe(0)
      expect(result.output, `${JSON.stringify(tag)} 应有 ERROR`).toContain('ERROR:')
      expect(result.calls, `${JSON.stringify(tag)} 不应触达 docker`).toEqual([])
    }
  })

  run('发布 tag / 共享别名走明确的黑名单提示（提示改用 base- 前缀）', () => {
    for (const tag of ['v0.4.1', 'v1.2.3-rc.1', 'latest', 'stable']) {
      const result = runWarm(tag)
      expect(result.status, `${tag} 应被拒绝`).not.toBe(0)
      expect(result.output).toContain('不得使用发布 tag')
      expect(result.output).toContain('base-')
      expect(result.calls).toEqual([])
    }
  })

  run('source_image 的既有白名单仍生效（没有为改 target_tag 放松其它输入）', () => {
    const result = runWarm('base-node-24.24.0', 'node:24.24.0 bookworm')
    expect(result.status).not.toBe(0)
    expect(result.output).toContain('source_image 含非法字符')
    expect(result.calls).toEqual([])
  })

  run('source_image 白名单内的默认镜像、带 registry/摘要的引用仍正常预暖', () => {
    const images = [
      'node:24.24.0-bookworm-slim',
      'ghcr.io/Acme_Org/base@sha256:ABC123def',
      'registry.example.com:5000/ns/image.name:tag-1',
    ]
    for (const image of images) {
      const result = runWarm('base-node-24.24.0', image)
      expect(result.status, `${image}: ${result.output}`).toBe(0)
      expect(result.calls).toContain(`DOCKER_CALL: pull ${image}`)
      expect(result.calls).toContain(
        `DOCKER_CALL: tag ${image} ccr.ccs.tencentyun.com/tron1997/backend:base-node-24.24.0`,
      )
      expect(result.calls).toContain(
        'DOCKER_CALL: push ccr.ccs.tencentyun.com/tron1997/backend:base-node-24.24.0',
      )
    }
  })

  run('source_image 为空、含换行/空白/非法字符时一律拒绝并提示“source_image 含非法字符”', () => {
    const invalid = [
      '',
      '\n',
      'node:24.24.0\n',
      'node:24.24.0\nv0.4.1',
      'node:24.24.0 bookworm',
      'node:24.24.0;rm -rf /',
      'node$',
      'node:24.24.0?x=1',
    ]
    for (const image of invalid) {
      const result = runWarm('base-node-24.24.0', image)
      expect(result.status, `${JSON.stringify(image)} 应被拒绝`).not.toBe(0)
      expect(result.output, `${JSON.stringify(image)} 的错误文案`).toContain(
        'source_image 含非法字符',
      )
      expect(result.calls, `${JSON.stringify(image)} 不应触达 docker`).toEqual([])
    }
  })

  run('source_image 以 - 开头仍被拒绝（保留原有防选项注入守卫）', () => {
    const result = runWarm('base-node-24.24.0', '-node:24.24.0')
    expect(result.status).not.toBe(0)
    expect(result.output).toContain('source_image 不能以 - 开头')
    expect(result.calls).toEqual([])
  })

  run('docker login 走 here-string：docker 桩不读 stdin 也不触发 141；密码不进 argv', () => {
    // base-pnpm-10.1 是 CI 上暴露 141 的输入；同一路径重复验证，钉住 SIGPIPE 竞态不再回归。
    for (let attempt = 0; attempt < 10; attempt++) {
      const result = runWarm('base-pnpm-10.1')
      expect(result.status, `attempt ${attempt}: ${result.output}`).toBe(0)
      expect(result.calls).toContain(
        'DOCKER_CALL: login ccr.ccs.tencentyun.com -u test-user --password-stdin',
      )
      expect(result.calls.join('\n')).not.toContain('test-password')
    }
  })
})

describe('workflow 脚本：pipefail 下不使用 printf/echo | grep -q 做校验', () => {
  it('所有 .github/workflows 中不存在会提前关闭管道的 grep -q 校验（含 deploy origin 诊断）', () => {
    const hits: string[] = []
    const files = readdirSync(workflowDir).filter(
      (name) => name.endsWith('.yml') || name.endsWith('.yaml'),
    )
    for (const name of files) {
      const lines = readFileSync(join(workflowDir, name), 'utf8').split(/\r?\n/)
      for (const [index, line] of lines.entries()) {
        if (line.trimStart().startsWith('#')) continue
        if (
          /\b(?:printf|echo)\b[^|\n]*\|\s*grep\b[^\n]*(?:\s-[A-Za-z]*q\b|\s--quiet\b)/.test(line)
        ) {
          hits.push(`${name}:${index + 1}: ${line.trim()}`)
        }
      }
    }
    expect(
      hits,
      'printf/echo 接 grep -q 时 grep 会提前退出，pipefail 下上游收到 SIGPIPE（exit 141）；改用 case / here-string',
    ).toEqual([])
  })
})

function runPackSeed(tag: string, packageVersion = '9.9.8') {
  return withPackageFixture(
    {
      // 根 package.json 恒为 0.0.1，故意与发布版本不同：资产名只能取 fixed 组真源。
      'package.json': JSON.stringify({ version: '0.0.1' }),
      'apps/admin/package.json': JSON.stringify({ version: packageVersion }),
      'apps/server/db/seed/example.json': '{"ok":true}\n',
    },
    (cwd) => {
      const stubbed = ['pnpm() {', '  return 0', '}', '', packSeedScript].join('\n')
      const result = spawnSync(bash!, ['-c', stubbed], {
        cwd,
        encoding: 'utf8',
        env: { ...process.env, TAG: tag },
      })
      const packDir = join(cwd, 'apps/server/db/.pack')
      const assets = existsSync(packDir)
        ? readdirSync(packDir).filter((name) => name.endsWith('.tar.gz'))
        : []
      return {
        status: result.status,
        output: `${result.stdout ?? ''}${result.stderr ?? ''}`,
        assets,
      }
    },
  )
}

describe('release.yml —— seed 资产版本取 fixed 组真源（I-06）', () => {
  it('seed 资产从 apps/admin/package.json 取版本并显式核对 tag，不再读根 package.json', () => {
    expect(packSeedStep, 'release.yml 应当有 Pack seed asset 步骤').toBeDefined()
    expect(packSeedScript).toContain(
      `VERSION=$(node -p "require('./apps/admin/package.json').version")`,
    )
    expect(packSeedScript).not.toContain(`require('./package.json').version`)
    expect(packSeedScript).toContain('if [ "v${VERSION}" != "$TAG" ]; then')
    expect(packSeedScript).toContain('seed 资产版本')
  })

  run('根 package.json 是 0.0.1 时资产仍按 apps/admin 版本命名（9.9.8）', () => {
    const result = runPackSeed('v9.9.8')
    expect(result.status, result.output).toBe(0)
    expect(result.assets).toContain('walnut-admin-seed-9.9.8.tar.gz')
    expect(result.assets).not.toContain('walnut-admin-seed-0.0.1.tar.gz')
  })

  run('tag 与 apps/admin 版本不一致时 Pack seed asset 拒绝打包', () => {
    const result = runPackSeed('v9.9.9')
    expect(result.status).not.toBe(0)
    expect(result.output).toContain('seed 资产版本 v9.9.8 与发布 tag v9.9.9 不一致')
    expect(result.assets).toEqual([])
  })
})
