/**
 * `worktree:init` 的布局计算、参数解析与落盘方式。
 *
 * 真实链接行为也要覆盖：junction / symlink / 硬链接的分支各平台不同，纯函数测试不到
 * 「worktree 侧到底能不能读到主区内容」这件唯一重要的事。
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  applyArtifact,
  parseWorktreeInitArgs,
  planWorktreeArtifacts,
  resolveWorktreeLayout,
} from './worktree-init.ts'

const tempRoots: string[] = []

function makeTempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'walnut-worktree-init-'))
  tempRoots.push(root)
  return root
}

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  }
})

describe('parseWorktreeInitArgs —— 只认 --copy 与帮助', () => {
  it('缺省是链接模式', () => {
    expect(parseWorktreeInitArgs([])).toEqual({ copy: false, help: false })
  })

  it('--copy 打开拷贝降级', () => {
    expect(parseWorktreeInitArgs(['--copy'])).toEqual({ copy: true, help: false })
  })

  it('--help / -h 打印用法', () => {
    expect(parseWorktreeInitArgs(['--help']).help).toBe(true)
    expect(parseWorktreeInitArgs(['-h']).help).toBe(true)
  })

  it('其它参数按前置条件错误拒绝（不静默吞掉）', () => {
    expect(() => parseWorktreeInitArgs(['--forc'])).toThrow(/不认识的参数/)
  })
})

describe('resolveWorktreeLayout —— 主工作区与 linked worktree', () => {
  it('common-dir 是当前根的 .git ⇒ 主工作区', () => {
    const root = join(makeTempRoot(), 'repo')
    mkdirSync(join(root, '.git'), { recursive: true })
    const layout = resolveWorktreeLayout(root, join(root, '.git'))
    expect(layout.mainRoot).toBe(root)
    expect(layout.isWorktree).toBe(false)
  })

  it('common-dir 指向另一棵树的 .git ⇒ linked worktree，主仓库取父目录', () => {
    const base = makeTempRoot()
    const main = join(base, 'main')
    const worktree = join(base, 'wt')
    mkdirSync(join(main, '.git'), { recursive: true })
    mkdirSync(worktree, { recursive: true })
    const layout = resolveWorktreeLayout(worktree, join(main, '.git'))
    expect(layout.worktreeRoot).toBe(worktree)
    expect(layout.mainRoot).toBe(main)
    expect(layout.isWorktree).toBe(true)
  })
})

describe('planWorktreeArtifacts —— 只带这两个本地产物', () => {
  it('文件 .env.keys 与目录 apps/server/env-local', () => {
    const base = makeTempRoot()
    const layout = resolveWorktreeLayout(join(base, 'wt'), join(base, 'main', '.git'))
    expect(planWorktreeArtifacts(layout).map(({ label, kind }) => ({ label, kind }))).toEqual([
      { label: '.env.keys', kind: 'file' },
      { label: 'apps/server/env-local', kind: 'dir' },
    ])
  })
})

describe('applyArtifact —— worktree 侧真的读得到', () => {
  function seedMain(base: string): {
    main: string
    layout: ReturnType<typeof resolveWorktreeLayout>
  } {
    const main = join(base, 'main')
    const worktree = join(base, 'wt')
    mkdirSync(join(main, 'apps', 'server', 'env-local'), { recursive: true })
    writeFileSync(join(main, '.env.keys'), 'DOTENV_PRIVATE_KEY="test"\n')
    writeFileSync(join(main, 'apps', 'server', 'env-local', '.env.development'), 'A=1\n')
    return { main, layout: resolveWorktreeLayout(worktree, join(main, '.git')) }
  }

  it('默认链接：.env.keys 与 env-local 在 worktree 里可读', () => {
    const base = makeTempRoot()
    const { layout } = seedMain(base)
    for (const artifact of planWorktreeArtifacts(layout)) applyArtifact(artifact, false)

    expect(readFileSync(join(base, 'wt', '.env.keys'), 'utf8')).toBe('DOTENV_PRIVATE_KEY="test"\n')
    expect(
      readFileSync(join(base, 'wt', 'apps', 'server', 'env-local', '.env.development'), 'utf8'),
    ).toBe('A=1\n')
  })

  it('--copy：是独立副本，主区后续改动不会跟过来', () => {
    const base = makeTempRoot()
    const { layout } = seedMain(base)
    for (const artifact of planWorktreeArtifacts(layout)) applyArtifact(artifact, true)

    writeFileSync(join(base, 'main', '.env.keys'), 'DOTENV_PRIVATE_KEY="changed"\n')
    expect(readFileSync(join(base, 'wt', '.env.keys'), 'utf8')).toBe('DOTENV_PRIVATE_KEY="test"\n')
  })
})
