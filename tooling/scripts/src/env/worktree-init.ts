/**
 * 新 git worktree 的本地产物初始化（`pnpm walnut worktree:init`）。
 *
 * ## 它解决什么
 *
 * `git worktree` 只共享版本库对象，**不共享 gitignored 的本地产物**。新 worktree 里：
 * - 根 `.env.keys` 不在 ⇒ `pnpm setup-env` 直接失败（解密的前提）；
 * - `apps/server/env-local/` 不在 ⇒ openapi 导出要引导 AppModule，启动即因缺配置失败。
 *
 * 这两个都不是代码问题，复制一份又会在主区换密钥 / 改 env 后悄悄过期。所以默认把主仓库的
 * 同名路径**链接**进当前 worktree：
 * - 目录：Windows 用 junction（`fs.symlinkSync(..., 'junction')`，不需要管理员权限），POSIX 用目录 symlink；
 * - 文件：Windows 先试文件 symlink（Developer Mode / 管理员可用），没有权限时退化为**硬链接**
 *   （同一卷上无需权限，内容与主区是同一份 inode）；POSIX 用文件 symlink。
 *
 * 链接失败（跨盘、文件系统不支持）时用 `--copy` 降级为一次性拷贝；拷贝会提示不再跟随主区。
 * 目标已存在时一律跳过并提示，不覆盖用户已经准备好的文件。
 *
 * ## 为什么不打印、不复制密钥内容
 *
 * `.env.keys` 与 `env-local/` 是明文秘密。本模块只对**路径**做操作、只打印路径；`--copy` 用
 * `fs.cpSync` 直接落盘，绝不把内容写进日志或提交。
 *
 * ## 判定
 *
 * `git rev-parse --path-format=absolute --git-common-dir` 给出主仓库的 `.git` 目录：
 * - 主工作区里它是 `<主仓库根>/.git` ⇒ 父目录就是当前根，无需初始化；
 * - linked worktree 里它仍是**主仓库**的 `.git` ⇒ 父目录是主仓库根，与当前 worktree 根不同。
 * 路径比较走 `realpathSync`（Windows 再折叠大小写），junction / 盘符大小写不影响判定。
 */

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { PreconditionError } from '../lib/errors.ts'
import { line, out } from '../lib/log.ts'
import { REPO_ROOT } from '../lib/repo-root.ts'

/** 实际采用的落盘方式（只用于提示，--copy 是唯一不会自动同步的一种） */
export type LinkMethod = 'junction' | 'dir-symlink' | 'file-symlink' | 'hardlink' | 'copy'

export interface WorktreeLayout {
  /** 当前工作区根（linked worktree 或主工作区） */
  worktreeRoot: string
  /** 主仓库根（`--git-common-dir` 的父目录） */
  mainRoot: string
  /** 当前根与主仓库根不同 ⇒ 处于 linked worktree */
  isWorktree: boolean
}

export interface WorktreeArtifact {
  /** 打印用的仓库相对名 */
  label: string
  source: string
  dest: string
  kind: 'file' | 'dir'
}

export interface WorktreeInitArgs {
  copy: boolean
  help: boolean
}

const METHOD_LABEL: Record<LinkMethod, string> = {
  junction: 'Windows junction',
  'dir-symlink': '目录 symlink',
  'file-symlink': '文件 symlink',
  hardlink: '硬链接',
  copy: '拷贝（不会自动同步）',
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 跑一条只读 git 查询：argv 直传、不经 shell、时间有界。
 *
 * 与 `lib/git.ts` 的具名查询分开：这里需要把失败原因（stderr）原样报给用户，
 * 而那个模块的公开面刻意只返回 null / 抛 `PreconditionError`，不暴露原始查询能力。
 */
function runGit(args: readonly string[], cwd: string): string {
  const result = spawnSync('git', [...args], {
    cwd,
    encoding: 'utf8',
    stdio: 'pipe',
    timeout: 60_000,
    windowsHide: true,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  })
  if (result.error !== undefined)
    throw new PreconditionError(`无法执行 git：${result.error.message}`)
  if (result.status !== 0) {
    const detail = [result.stderr?.trim(), result.stdout?.trim()].filter(Boolean).join('\n')
    throw new PreconditionError(
      `git ${args.join(' ')} 失败（退出码 ${result.status ?? '未知'}）：${detail || '（没有输出）'}`,
    )
  }
  return result.stdout.trim()
}

/** 主仓库的 `.git` 目录（绝对路径） */
export function readCommonDir(cwd: string = REPO_ROOT): string {
  return resolve(cwd, runGit(['rev-parse', '--path-format=absolute', '--git-common-dir'], cwd))
}

function canonicalPath(path: string): string {
  try {
    return fs.realpathSync.native(path)
  } catch {
    // 路径可能尚未创建（用例里的布局计算）；退回词法解析即可
    return resolve(path)
  }
}

/** 两个路径是否指向同一目录（Windows 大小写不敏感） */
export function samePath(left: string, right: string): boolean {
  const a = canonicalPath(left)
  const b = canonicalPath(right)
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

/** 由当前根与 common-dir 推导布局（纯路径计算，便于单测） */
export function resolveWorktreeLayout(worktreeRoot: string, commonDir: string): WorktreeLayout {
  const root = resolve(worktreeRoot)
  const mainRoot = dirname(resolve(commonDir))
  return { worktreeRoot: root, mainRoot, isWorktree: !samePath(root, mainRoot) }
}

/** 需要从主仓库带过来的本地产物（顺序即打印顺序） */
export function planWorktreeArtifacts(layout: WorktreeLayout): WorktreeArtifact[] {
  return [
    {
      label: '.env.keys',
      source: join(layout.mainRoot, '.env.keys'),
      dest: join(layout.worktreeRoot, '.env.keys'),
      kind: 'file',
    },
    {
      label: 'apps/server/env-local',
      source: join(layout.mainRoot, 'apps', 'server', 'env-local'),
      dest: join(layout.worktreeRoot, 'apps', 'server', 'env-local'),
      kind: 'dir',
    },
  ]
}

/** 目录项是否已经存在（含断掉的符号链接：`existsSync` 对断链返回 false） */
function entryExists(path: string): boolean {
  try {
    fs.lstatSync(path)
    return true
  } catch {
    return false
  }
}

function linkDirectory(source: string, dest: string): LinkMethod {
  if (process.platform === 'win32') {
    // junction 只能指向目录，且不需要管理员权限 / Developer Mode
    fs.symlinkSync(source, dest, 'junction')
    return 'junction'
  }
  fs.symlinkSync(source, dest, 'dir')
  return 'dir-symlink'
}

function linkFile(source: string, dest: string): LinkMethod {
  if (process.platform !== 'win32') {
    fs.symlinkSync(source, dest, 'file')
    return 'file-symlink'
  }
  try {
    fs.symlinkSync(source, dest, 'file')
    return 'file-symlink'
  } catch (symlinkError) {
    try {
      // 同卷硬链接：内容与主区共享 inode，不需要额外权限；主区原地改写密钥时仍然同步
      fs.linkSync(source, dest)
      return 'hardlink'
    } catch (hardlinkError) {
      throw new PreconditionError(
        `无法为 ${dest} 创建文件链接：` +
          `symlink（${errorMessage(symlinkError)}），hardlink（${errorMessage(hardlinkError)}）。` +
          '跨盘或文件系统不支持链接时，改用 --copy 降级为一次性拷贝。',
      )
    }
  }
}

export function applyArtifact(artifact: WorktreeArtifact, copy: boolean): LinkMethod {
  fs.mkdirSync(dirname(artifact.dest), { recursive: true })
  if (copy) {
    fs.cpSync(artifact.source, artifact.dest, { recursive: artifact.kind === 'dir' })
    return 'copy'
  }
  return artifact.kind === 'dir'
    ? linkDirectory(artifact.source, artifact.dest)
    : linkFile(artifact.source, artifact.dest)
}

/** 解析参数：只认 `--copy` 与 `--help` / `-h` */
export function parseWorktreeInitArgs(argv: readonly string[]): WorktreeInitArgs {
  let copy = false
  for (const arg of argv) {
    if (arg === '--copy') {
      copy = true
      continue
    }
    if (arg === '--help' || arg === '-h') return { copy, help: true }
    throw new PreconditionError(`不认识的参数「${arg}」。用法：pnpm walnut worktree:init [--copy]`)
  }
  return { copy, help: false }
}

export function usageText(): string {
  return [
    '用法：pnpm walnut worktree:init [--copy]',
    '  在主仓库与当前 linked worktree 之间建立本地产物链接：',
    '    .env.keys                  <- 主仓库根（解密 env-local 的前提）',
    '    apps/server/env-local/     <- 主仓库同名目录（openapi 导出 / 后端启动的前提）',
    '  --copy  不建链接，改为一次性拷贝（跨盘或没有链接权限时用；之后不会跟随主区变化）',
    '  目标已存在时跳过并提示；不在 worktree 里运行时只提示、不做事。',
    '  完成后到当前 worktree 跑 pnpm install（node_modules 不共享）。',
  ].join('\n')
}

export function main(
  argv: readonly string[] = process.argv.slice(2),
  root: string = REPO_ROOT,
): number {
  const args = parseWorktreeInitArgs(argv)
  if (args.help) {
    out(usageText())
    return 0
  }

  const layout = resolveWorktreeLayout(root, readCommonDir(root))
  if (!layout.isWorktree) {
    line('ok', `当前是主工作区（${layout.worktreeRoot}），没有需要从别处链接的本地产物。`)
    return 0
  }

  out(`检测到 linked worktree：${layout.worktreeRoot}`)
  out(`主仓库：${layout.mainRoot}`)

  const artifacts = planWorktreeArtifacts(layout)
  const missing = artifacts.filter((artifact) => !fs.existsSync(artifact.source))
  if (missing.length > 0) {
    throw new PreconditionError(
      `主仓库缺少这些本地产物：${missing.map((artifact) => artifact.label).join('、')}。` +
        `请先在主仓库（${layout.mainRoot}）跑 pnpm setup-env 解密出 apps/server/env-local，` +
        '并确认根 .env.keys 已从 1Password 取回。',
    )
  }

  const serverDevEnv = join(artifacts[1]!.source, '.env.development')
  if (!fs.existsSync(serverDevEnv)) {
    throw new PreconditionError(
      '主仓库的 apps/server/env-local 里没有 .env.development：openapi:check 的导出段需要它。' +
        '先在主仓库跑 pnpm setup-env。',
    )
  }

  let created = 0
  let skipped = 0
  for (const artifact of artifacts) {
    if (entryExists(artifact.dest)) {
      line('warning', `${artifact.label} 已存在，跳过（要重建就先删掉它）`)
      skipped++
      continue
    }
    const method = applyArtifact(artifact, args.copy)
    line('ok', `${artifact.label} -> ${artifact.source}（${METHOD_LABEL[method]}）`)
    created++
  }

  out(`worktree 环境就绪：${created} 项新建，${skipped} 项已存在。`)
  if (args.copy) line('warning', '--copy 的拷贝不会跟随主仓库更新；换密钥或改 env 后要重新执行。')
  out(
    '下一步：在当前 worktree 跑 pnpm install（node_modules 不共享）；需要 workspace 包 dist 时再跑 pnpm build。',
  )
  return 0
}
