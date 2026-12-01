/**
 * `pnpm walnut contract:diff` —— 拿 `main` 的 openapi.json 当基线，跑 oasdiff 的 breaking diff
 * （C11 / D11）。
 *
 * ## 为什么门禁主体在 CI
 *
 * 契约的破坏性变更只有在**合并前**才拦得住：合并之后 main 自己与自己的基线不再有 diff。
 * 所以 CI 的 openapi job 是权威闸门（`.github/workflows/ci.yml` 里装 oasdiff 后跑本命令），
 * 本地这一段是提前量、按 oasdiff 的**可用性**降级：
 *
 * | 环境 | 有 oasdiff | 有 docker | 都没有 |
 * |------|-----------|-----------|--------|
 * | 本地 | 真跑 | `tufin/oasdiff` 容器里跑 | `SkippedError`（退出码 3，不判红） |
 * | CI（GITHUB_ACTIONS=true） | 真跑 | 同左 | `PreconditionError`（退出码 2，**红**） |
 *
 * CI 的红是有意的：workflow 里装了 oasdiff，装不上说明那份接线坏了；把「工具没装上」读成
 * 「没有 breaking」正是本仓反复防的那种静默失效。
 *
 * ## docker 通道的定性
 *
 * docker 回退**只服务本地**，定位是 best-effort：默认镜像 `tufin/oasdiff:latest`，可用
 * `OASDIFF_DOCKER_IMAGE` 覆盖（钉版本 / 换镜像源）。CI 权威闸门始终用钉版二进制，docker
 * 通道装没装、镜像拉不拉得动都不进入 CI 判据 —— 别把它当第二个权威通道。
 *
 * ## 基线从哪来
 *
 * `git show <ref>:apps/server/openapi.json`，ref 优先 `origin/main`（本地存在的最新远端基线），
 * 其次本地 `main`。都没有（新分支 / 浅克隆 / 只在 PR 上）时**本地**输出提示并跳过；
 * CI 侧由 workflow 先 `git fetch --no-tags --depth=1 origin main`，缺基线按前置条件不满足判红。
 *
 * ## 档位（C12：WARN 收敛后收紧）
 *
 * `--fail-on WARN`：UNIGNORED 的 ERR 与 WARN 都非零退出（INFO 只打计数）。C11 起步档是
 * `--fail-on ERR`、WARN 放行 —— 那会让**新增的 WARN 级 breaking 静默通过**；C12 为存量
 * 80 条 WARN 建了同款账本（见下），档位随之收紧。新增的 WARN 若确实可接受，逐条入账并
 * 在 PR 里说明来源；否则修掉。
 *
 * ## 两份放行账本
 *
 * 1. **ERR 账本**：`tooling/scripts/contract/oasdiff-approved-breakings.txt`（`--err-ignore`）。
 *    当前分支相对 main 的 ERR 级 breaking 里有一部分是**已评审、已执行**的批次变更（C6 的
 *    required / min-max 收紧、C10-2 的 lang enum）。匹配是「方法 + 路径 + 说明文本」的精确
 *    组合：同一端点新增一条**不同**的 ERR 级 breaking 不会被这张表放过去。
 * 2. **WARN 账本**：`tooling/scripts/contract/oasdiff-warn-ignore.txt`（`--warn-ignore`）。
 *    80 条存量 WARN 逐条注明来源批次（C0 / C2 / C6），形态与匹配口径同 ERR 账本。
 *
 * 两份账本都是「相对 main 的一次性账本」：合并进 main 之后这些行自然失效，届时整表清空即可
 * —— 文件缺失或为空都合法，行为 = 无已批准项，直接按 `--fail-on WARN` 出结果。
 */

import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { ChildRunError, runArgs, runSync } from '../lib/child-run.ts'
import { PreconditionError, SkippedError, ViolationError } from '../lib/errors.ts'
import { err, lineErr, out } from '../lib/log.ts'
import { REPO_ROOT } from '../lib/repo-root.ts'

/** 被比较的当前文档（相对仓库根） */
export const OPENAPI_FILE = 'apps/server/openapi.json'
/** 已批准的 breaking 放行表（相对仓库根；格式见文件头） */
export const APPROVED_BREAKINGS_FILE = 'tooling/scripts/contract/oasdiff-approved-breakings.txt'
/** 已批准的 WARN 放行账本（C12；格式与匹配口径同 ERR 放行表） */
export const WARN_IGNORE_FILE = 'tooling/scripts/contract/oasdiff-warn-ignore.txt'
/** 基线 ref 的优先顺序：远端跟踪分支优先（本地 main 可能落后） */
export const BASELINE_REFS = ['origin/main', 'main'] as const
/** 本地 docker 回退用的镜像（best-effort；可用 OASDIFF_DOCKER_IMAGE 覆盖钉版本 / 换源） */
export const DEFAULT_OASDIFF_DOCKER_IMAGE = 'tufin/oasdiff:latest'
/**
 * 判红档位：**WARN**（C12 起）。UNIGNORED 的 ERR 与 WARN 都非零退出；INFO 只打计数。
 *
 * C11 起步档是 `ERR`（存量 80 条 WARN 未入账），那会让新增的 WARN 静默通过；账本建好后
 * 收紧到 WARN。别退回 ERR：那等于把「仅凭 spec 无法确认」的形态重新变成静默通道。
 */
export const FAIL_ON = 'WARN'

/**
 * 纯函数：docker 回退镜像的最终取值。
 *
 * `OASDIFF_DOCKER_IMAGE`（去首尾空白后非空）优先于默认值 —— docker 回退的镜像 tag 允许
 * 使用者钉版本 / 换镜像源，而不改脚本。空白字符串视为未设置，避免 `--` 传进 docker 变成空镜像。
 */
export function resolveDockerImage(env: NodeJS.ProcessEnv = process.env): string {
  return env.OASDIFF_DOCKER_IMAGE?.trim() || DEFAULT_OASDIFF_DOCKER_IMAGE
}

/** 本进程是否在 GitHub Actions 里（决定「工具/基线缺失」是红还是跳过） */
export function isCi(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.GITHUB_ACTIONS ?? '').toLowerCase() === 'true'
}

/** 探测一个可执行文件是否真的能启动（PATH 查找 + 版本输出）；任何失败都返回 false */
function probeCommand(command: string, args: readonly string[]): boolean {
  try {
    const result = spawnSync(command, [...args], {
      stdio: 'ignore',
      // 30s 而不是 10s：Windows 上 20MB 的 Go 二进制在杀软扫描 / 满载时启动可超过 10s，
      // 10s 实测把一次真跑判成「工具缺失」（2026-12-01 本机一次 13s 的 contract:diff 即此）。
      // 探测失败只会退化成「跳过未验证」，不该因为一台忙机器而误判。
      timeout: 30_000,
      windowsHide: true,
      // 不传 shell：Windows 上 `oasdiff` 由 CreateProcess 按 PATH 解析到 .exe，
      // `docker` 同理解析到 docker.exe；shell:true 只会把参数再交给一层 cmd。
      shell: false,
    })
    return result.status === 0
  } catch {
    return false
  }
}

/** 本机 PATH 上的 oasdiff（`oasdiff --version` 真的能跑） */
export function hasOasdiffBinary(): boolean {
  return probeCommand('oasdiff', ['--version'])
}

/** 本机 docker 守护进程可用（只装 CLI 但 daemon 没起不算） */
export function hasDockerDaemon(): boolean {
  return probeCommand('docker', ['info', '--format', '{{.ServerVersion}}'])
}

/** `git show <ref>:<path>` 是否能取到（ref 存在且文件在该提交里） */
export function baselineAvailable(ref: string): boolean {
  return runSync('git', ['cat-file', '-e', `${ref}:${OPENAPI_FILE}`], { cwd: REPO_ROOT }).code === 0
}

/** oasdiff 的执行形态：本机二进制，或 docker 容器 */
export type OasdiffRunnerKind = 'binary' | 'docker'

/**
 * 组装 oasdiff 的 argv（纯函数：二进制 / docker 两条通道的差异只在这里）。
 *
 * 两条通道都显式给 `--fail-on WARN`（**不依赖工具的默认值**：1.41.0 实测默认不断红，
 * 只打印统计）、`--err-ignore`（已批准 ERR breaking 的放行表）与 `--warn-ignore`
 * （存量 WARN 账本）。
 */
export function oasdiffArgs(
  kind: OasdiffRunnerKind,
  files: { base: string; revision: string; approved: string; warnIgnored: string },
  dockerImage = DEFAULT_OASDIFF_DOCKER_IMAGE,
): string[] {
  if (kind === 'binary')
    return [
      'breaking',
      files.base,
      files.revision,
      '--fail-on',
      FAIL_ON,
      '--err-ignore',
      files.approved,
      '--warn-ignore',
      files.warnIgnored,
    ]
  // docker：整个临时目录挂到 /specs，容器内的路径全部是绝对路径（镜像的 WORKDIR 不依赖）
  return [
    'run',
    '--rm',
    '-v',
    `${path.dirname(files.base)}:/specs`,
    '-w',
    '/specs',
    dockerImage,
    'breaking',
    '/specs/base.json',
    '/specs/current.json',
    '--fail-on',
    FAIL_ON,
    '--err-ignore',
    '/specs/approved-breakings.txt',
    '--warn-ignore',
    '/specs/warn-ignore.txt',
  ]
}

/** oasdiff 输出末尾的统计行（`119 changes: 39 error, 80 warning, 0 info`） */
export interface DiffTally {
  changes: number
  errors: number
  warnings: number
  infos: number
}

/** 纯函数：从 oasdiff 的 text 输出里读统计行；读不到返回 null（调用方用通用文案兜底） */
export function parseTally(output: string): DiffTally | null {
  // 零差异时 oasdiff 打的是 `No changes detected`（1.41.0 实测），没有统计行。
  // 全部 change 都被 ignore 时打的是 `No breaking changes to report, but the specs are
  // different.`（C12 收紧到 --fail-on WARN 后全量入账即此形态）—— 两者都读成全 0。
  if (/No changes(?: detected)?/i.test(output))
    return { changes: 0, errors: 0, warnings: 0, infos: 0 }
  if (/No breaking changes to report/i.test(output))
    return { changes: 0, errors: 0, warnings: 0, infos: 0 }
  const match = /(\d+) changes?: (\d+) errors?, (\d+) warnings?, (\d+) infos?/i.exec(output)
  if (match === null) return null
  return {
    changes: Number(match[1]),
    errors: Number(match[2]),
    warnings: Number(match[3]),
    infos: Number(match[4]),
  }
}

/**
 * 选基线 ref：优先 origin/main，其次 main；**ref 存在且该提交里有 openapi.json** 才算可用。
 *
 * 只看 ref 不够：浅克隆 / 早期提交里可能有 ref 但没有生成物（openapi.json 是后加的），
 * 那种情况要落到下一个候选，而不是直接跳过。
 */
export function pickBaselineRef(refs: readonly string[] = BASELINE_REFS): string | null {
  for (const ref of refs) {
    const resolved =
      runSync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd: REPO_ROOT })
        .code === 0
    if (resolved && baselineAvailable(ref)) return ref
  }
  return null
}

/** 可选参数：`--verbose` 打印 oasdiff 的完整清单（默认只在失败时回放） */
function wantsVerbose(argv: readonly string[]): boolean {
  return argv.includes('--verbose')
}

export async function main(): Promise<void> {
  const verbose = wantsVerbose(process.argv.slice(2))
  if (!existsSync(path.join(REPO_ROOT, OPENAPI_FILE)))
    throw new PreconditionError(
      `${OPENAPI_FILE} 不存在：先 \`pnpm walnut openapi:check:export\` 产出生成物。`,
    )

  const ref = pickBaselineRef()
  if (ref === null) {
    const message =
      '本地没有可用的 main 基线（origin/main 与 main 都取不到 openapi.json）。' +
      '常见于刚建的分支 / 浅克隆：`git fetch origin main` 后重试；CI 由 workflow 负责这一步。'
    if (isCi()) throw new PreconditionError(message)
    throw new SkippedError(`${message}（本地按可用性跳过；CI 的 openapi job 是权威闸门）`)
  }

  const binary = hasOasdiffBinary()
  const docker = !binary && hasDockerDaemon()
  if (!binary && !docker) {
    const message =
      '本机没有 oasdiff，也没有可用的 docker daemon。安装方式见 ' +
      'https://github.com/oasdiff/oasdiff#installation（Windows 有 amd64 二进制包）；' +
      '或装 Docker 后用 tufin/oasdiff 镜像。'
    if (isCi()) throw new PreconditionError(`${message} CI 必须可用（GITHUB_ACTIONS=true）。`)
    throw new SkippedError(`${message}（本地按可用性跳过；CI 的 openapi job 是权威闸门）`)
  }
  const kind: OasdiffRunnerKind = binary ? 'binary' : 'docker'

  const workDir = mkdtempSync(path.join(tmpdir(), 'walnut-contract-diff-'))
  try {
    const baseFile = path.join(workDir, 'base.json')
    const revisionFile = path.join(workDir, 'current.json')
    const approvedFile = path.join(workDir, 'approved-breakings.txt')
    const warnIgnoreFile = path.join(workDir, 'warn-ignore.txt')

    // 基线用 `git show` 落盘（不是 git worktree / 不是子模块）：只读、不碰工作区。
    // maxBuffer 必须放宽：openapi.json 已超过 1MB，spawnSync 的默认上限会让 stdout 变空
    // 且退出码非零，看上去像「基线不存在」。
    const show = runSync('git', ['show', `${ref}:${OPENAPI_FILE}`], {
      cwd: REPO_ROOT,
      maxBuffer: 64 * 1024 * 1024,
    })
    if (show.code !== 0 || show.stdout.trim() === '')
      throw new PreconditionError(
        `从 ${ref} 读 ${OPENAPI_FILE} 失败：${show.stderr.trim() || '空输出'}。先 git fetch origin main。`,
      )
    writeFileSync(baseFile, show.stdout)
    copyFileSync(path.join(REPO_ROOT, OPENAPI_FILE), revisionFile)
    // 放行表允许缺失或为空：合并进 main 后整表清空（甚至删文件）是文档承诺的路径。
    // 缺失时落一个空文件 —— oasdiff 的 --err-ignore / --warn-ignore 需要一个可读路径，
    // 空文件 = 无已批准项。
    const approvedPath = path.join(REPO_ROOT, APPROVED_BREAKINGS_FILE)
    if (existsSync(approvedPath)) copyFileSync(approvedPath, approvedFile)
    else writeFileSync(approvedFile, '')
    const warnIgnorePath = path.join(REPO_ROOT, WARN_IGNORE_FILE)
    if (existsSync(warnIgnorePath)) copyFileSync(warnIgnorePath, warnIgnoreFile)
    else writeFileSync(warnIgnoreFile, '')

    const chunks: string[] = []
    const command = kind === 'binary' ? 'oasdiff' : 'docker'
    const args = oasdiffArgs(
      kind,
      {
        base: baseFile,
        revision: revisionFile,
        approved: approvedFile,
        warnIgnored: warnIgnoreFile,
      },
      resolveDockerImage(),
    )
    let exitCode = 0
    try {
      await runArgs(command, args, {
        cwd: REPO_ROOT,
        output: { write: (text) => chunks.push(text) },
        note: () => {},
        heartbeatMs: 0,
        // docker 首次拉镜像要下载；10 分钟与 prepush 的默认段预算同口径
        budgetDefaultMs: 10 * 60_000,
        timeoutHint:
          '   oasdiff 超过 10 分钟没有结束。本地 docker 回退可能卡在拉镜像（tufin/oasdiff）；' +
          '单独跑 `docker pull tufin/oasdiff` 看网络，或改用本机二进制。',
      })
    } catch (error) {
      if (error instanceof ChildRunError && error.exitCode === 1) exitCode = 1
      else throw error
    }

    const output = chunks.join('')
    const tally = parseTally(output)
    const counts =
      tally === null
        ? '（统计行没读到，见下方清单）'
        : `${tally.errors} 处 error / ${tally.warnings} 处 warning / ${tally.infos} 处 info`
    out(
      `契约 diff（oasdiff，基线 ${ref}，${kind === 'binary' ? '本机二进制' : 'docker'}）：${counts}`,
    )

    if (exitCode === 0) {
      if (verbose) out(output.trimEnd())
      else if (tally !== null && (tally.errors > 0 || tally.warnings > 0))
        out(
          `未入账的 breaking 为 0（已入账的 ERR / WARN 见两份账本；加 --verbose 看 oasdiff 原始输出）。`,
        )
      return
    }

    // 非零：未批准的 breaking（ERR 或 WARN 级）。完整清单是唯一能定位的线索，必须打出来
    // （--verbose 与否都打）。
    err(output.trimEnd() || '（oasdiff 没有输出，只有非零退出码）')
    lineErr(
      'violation',
      `修法：要么回退这次破坏性变更；要么把它逐条加进 ${APPROVED_BREAKINGS_FILE}（ERR 级）` +
        `或 ${WARN_IGNORE_FILE}（WARN 级），带理由与来源批次。`,
    )
    throw new ViolationError(
      `${tally?.errors ?? '若干'} 处未批准的 ERR / ${tally?.warnings ?? '若干'} 处未入账的 WARN breaking change` +
        `（基线 ${ref}，档位 fail-on ${FAIL_ON}）`,
    )
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
}
