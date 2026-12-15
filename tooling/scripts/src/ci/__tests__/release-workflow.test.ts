/**
 * release.yml / apps/server/Dockerfile 的静态与行为约束（都来自真实发版事故）。
 *
 * 1) 镜像分层：Dockerfile 的 deps 桶必须与 release.yml 的 bucket_count 一一对应，
 *    不能退回 `COPY . .`（单层 42MB 每次发版重传，跨境上传可挂一小时）。
 * 2) 推送韧性：bake 只 load 不 push；push 必须走带 timeout 的重试循环。
 * 3) release notes 的 @ 转义：changelog 没有 @ 提及（grep 计数为 0）时不能再把
 *    release job 判失败（v0.2.6 的 GitHub Release 因此没建成）。
 */
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'
import { REPO_ROOT } from '../../lib/repo-root.ts'
import { collectShellBlocks, findBash } from '../check-workflow-shell.ts'

/**
 * 把 Node 的路径转成 Git Bash 能直接消费的 POSIX 路径。
 *
 * Windows 上 `tmpdir()` 返回 `C:\Users\...`：这种路径既不会被 Git Bash 当成 BASH_ENV
 * 文件读取，直接塞进 PATH 还会被冒号拆坏（`C` + `\Users...`）。Git Bash 认 `/c/Users/...`。
 */
const toBashPath = (filePath: string): string => {
  if (process.platform !== 'win32') return filePath
  return `/${filePath
    .replace(/\\/g, '/')
    .replace(/^([a-z]):\//i, (_match, drive: string) => `${drive.toLowerCase()}/`)}`
}

const workflowPath = join(REPO_ROOT, '.github/workflows/release.yml')
const workflow = readFileSync(workflowPath, 'utf8')
const dockerfile = readFileSync(join(REPO_ROOT, 'apps/server/Dockerfile'), 'utf8')

describe('apps/server/Dockerfile × release.yml —— 依赖层拆分约定', () => {
  it('显式 COPY 每个 deps/NN 桶，且桶数与 release.yml 的 bucket_count 一致', () => {
    const buckets = [...dockerfile.matchAll(/^COPY deps\/(\d{2})\/ \/app\/$/gm)].map(
      (match) => match[1],
    )
    const bucketCountMatch = /bucket_count=(\d+)/.exec(workflow)
    expect(bucketCountMatch, 'release.yml 的 staging 步骤应当定义 bucket_count').not.toBeNull()
    const bucketCount = Number(bucketCountMatch![1])
    expect(buckets).toHaveLength(bucketCount)
    expect(buckets).toEqual(
      Array.from({ length: bucketCount }, (_, index) => String(index).padStart(2, '0')),
    )
    expect(dockerfile).toContain('COPY app-overlay/ /app/')
    expect(dockerfile).not.toMatch(/^COPY \. \.$/m)
  })

  it('staging 仍会跑 deploy:verify-stage、裁剪源码树并归零 mtime', () => {
    expect(workflow).toContain('node apps/server/infra/scripts/verify-deploy-stage.ts')
    expect(workflow).toContain('find "$server_stage" -exec touch -h -d @0 {} +')
    expect(workflow).toContain('app-overlay')
  })
})

describe('release.yml —— 镜像构建与推送', () => {
  it('bake 只 load 到本地，不再在 bake-action 里 push', () => {
    expect(workflow).not.toMatch(/^\s+push: true\s*$/m)
    expect(workflow.match(/^\s+load: true\s*$/gm)?.length ?? 0).toBeGreaterThanOrEqual(2)
  })

  it('每个 push 都经过带 timeout 的重试循环，且默认 3 次 × 5 分钟', () => {
    expect(workflow).toContain('PUSH_TIMEOUT: 5m')
    expect(workflow).toContain('PUSH_ATTEMPTS: 3')
    expect(workflow).toContain('timeout --foreground --kill-after=30s "$PUSH_TIMEOUT" docker push')
    expect(workflow).toContain('attempt=$((attempt + 1))')
    // 不允许任何步骤绕过重试直接裸推
    const rawPush = workflow.split('\n').filter((line) => /^\s+docker push /.test(line))
    expect(rawPush).toEqual([])
  })
})

describe('release notes 的 @ 提及转义', () => {
  const bash = findBash()
  const mentionBlock = collectShellBlocks(workflow, 'release.yml').find((block) =>
    block.where.includes('Neutralize at-mentions'),
  )
  expect(mentionBlock, 'release.yml 应当有 Neutralize at-mentions 步骤').toBeDefined()
  const mentionScript = mentionBlock?.script ?? ''

  const runStep = (content: string, env: NodeJS.ProcessEnv = process.env) => {
    const dir = mkdtempSync(join(tmpdir(), 'walnut-release-notes-'))
    try {
      writeFileSync(join(dir, 'changelog-latest.md'), content)
      const result = spawnSync(bash!, ['-c', mentionScript], {
        cwd: dir,
        encoding: 'utf8',
        env,
      })
      return {
        status: result.status,
        stdout: result.stdout,
        stderr: result.stderr,
        body: readFileSync(join(dir, 'changelog-latest.md'), 'utf8'),
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  const run = bash === null ? it.skip : it

  run('changelog 没有 @ 提及时退出 0 并打印 0（v0.2.6 事故回归）', () => {
    const result = runStep('## 变更\n\n没有提及的发布说明\n')
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('已转义 0 处 @')
  })

  run('有 @ 提及时打断提及并把计数打印出来', () => {
    const result = runStep('由 @alice 与 @bob 提交\n')
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('已转义 2 处 @')
    expect(result.body).toContain('@\u200Balice')
    expect(result.body).toContain('@\u200Bbob')
  })

  run('perl 失败仍以非 0 退出（|| true 只兜 grep 无匹配）', () => {
    // 不能用 env.PATH：Git Bash 启动会 source /etc/profile 把 /usr/bin 重新前置，
    // 真实 perl 仍排在前面；PATH=/nonexistent 在 Linux 上测的也只是找不到 grep/wc。
    // 用 BASH_ENV 在非交互 bash 执行脚本前把假 perl 目录顶到 PATH 最前。
    const fakeBin = mkdtempSync(join(tmpdir(), 'walnut-fake-perl-'))
    try {
      const fakePerl = join(fakeBin, 'perl')
      writeFileSync(fakePerl, '#!/bin/sh\nexit 1\n')
      chmodSync(fakePerl, 0o755)
      const bashEnv = join(fakeBin, 'bash-env.sh')
      writeFileSync(bashEnv, `PATH='${toBashPath(fakeBin)}':"$PATH"\nexport PATH\n`)
      const result = runStep('由 @alice 提交\n', {
        ...process.env,
        BASH_ENV: toBashPath(bashEnv),
      })
      expect(result.status).not.toBe(0)
    } finally {
      rmSync(fakeBin, { recursive: true, force: true })
    }
  })
})
