/**
 * `pnpm walnut auth:manifest` —— 生成 K6 准入覆盖清单（apps/server/auth-admission-coverage.json）。
 *
 * 清单必须由源码扫描生成（带 sourceDigest），否则生产 all/default-deny 的启动闸形同虚设。
 * 生成器依赖 `@walnut/contract` / `@walnut-server/*` 的源码别名，只能经 Vitest 执行；
 * 本命令只负责参数、环境变量、落点与摘要。用法：`pnpm walnut auth:manifest [--out <path>]`。
 */

import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import process from 'node:process'
import { runArgs } from '../lib/child-run.ts'
import { PreconditionError, ViolationError } from '../lib/errors.ts'
import { line, out } from '../lib/log.ts'
import { getPnpmBin } from '../lib/pnpm-launcher.ts'
import { REPO_ROOT } from '../lib/repo-root.ts'

/** 仓库内默认落点（随代码提交；CI 重新生成后 `git diff --exit-code` 校验） */
export const AUTH_MANIFEST_DEFAULT_RELATIVE_PATH = 'apps/server/auth-admission-coverage.json'

const SERVER_PACKAGE = '@walnut/server'
const GENERATOR_CONFIG = './apps/api/vitest.config.ts'
const GENERATOR_SPEC = 'apps/api/test/architecture/auth-manifest.generate.spec.ts'

export interface AuthManifestArgs {
  /** 绝对路径 */
  outPath: string
  help: boolean
}

export interface AuthManifestManifest {
  generatedAt: string
  sourceDigest: string
  totals: Record<string, number>
  allZero: boolean
}

export interface AuthManifestDeps {
  /** 子进程执行面（用例注入） */
  run?: typeof runArgs
  /** pnpm 可执行文件（缺省按仓库规则探测） */
  pnpmBin?: string
  /** 仓库根（用例注入） */
  repoRoot?: string
}

export function defaultAuthManifestPath(repoRoot: string = REPO_ROOT): string {
  return join(repoRoot, AUTH_MANIFEST_DEFAULT_RELATIVE_PATH)
}

export function usageText(): string {
  return [
    '用法：pnpm walnut auth:manifest [--out <path>]',
    '',
    `  --out <path>  清单落点（缺省 ${AUTH_MANIFEST_DEFAULT_RELATIVE_PATH}；相对路径按 cwd 解析）`,
    '  --help, -h    打印这段用法',
    '',
    '重新生成后提交清单；CI / 本地可用 `git diff --exit-code` 校验提交的清单是否过期。',
  ].join('\n')
}

export function parseAuthManifestArgs(
  argv: readonly string[],
  options: { repoRoot?: string; cwd?: string } = {},
): AuthManifestArgs {
  const cwd = options.cwd ?? process.cwd()
  let outPath = defaultAuthManifestPath(options.repoRoot)

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!

    if (arg === '--help' || arg === '-h') return { outPath, help: true }

    if (arg === '--out') {
      const value = argv[index + 1]
      if (value === undefined || value.trim() === '') {
        throw new PreconditionError(
          '--out 需要一个文件路径（例：--out apps/server/auth-admission-coverage.json）。',
        )
      }
      outPath = isAbsolute(value) ? value : resolve(cwd, value)
      index++
      continue
    }

    throw new PreconditionError(`不认识的参数「${arg}」。\n${usageText()}`)
  }

  return { outPath, help: false }
}

const REQUIRED_TOTALS = [
  'handlers',
  'controllers',
  'missingRealm',
  'missingCategory',
  'missingPublicReason',
  'classPublicUnscoped',
  'socketUncovered',
] as const

const MISSING_TOTALS = [
  'missingRealm',
  'missingCategory',
  'missingPublicReason',
  'classPublicUnscoped',
  'socketUncovered',
] as const

function readManifest(outPath: string): AuthManifestManifest {
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(outPath, 'utf8'))
  } catch (error) {
    throw new ViolationError(
      `清单没有写出来或不是合法 JSON：${outPath}（${error instanceof Error ? error.message : String(error)}）`,
    )
  }

  if (parsed === null || typeof parsed !== 'object') {
    throw new ViolationError(`清单不是对象：${outPath}`)
  }

  const manifest = parsed as Partial<AuthManifestManifest>
  if (
    typeof manifest.generatedAt !== 'string' ||
    typeof manifest.sourceDigest !== 'string' ||
    manifest.totals === null ||
    typeof manifest.totals !== 'object' ||
    typeof manifest.allZero !== 'boolean'
  ) {
    throw new ViolationError(
      '清单形状不对：需要 { generatedAt, sourceDigest, totals, allZero }。' +
        '生成器（auth-metadata.report.ts）与命令的契约脱钩了，先修生成器。',
    )
  }

  const totals = manifest.totals as Record<string, unknown>
  const invalid = REQUIRED_TOTALS.filter(
    (key) => typeof totals[key] !== 'number' || !Number.isInteger(totals[key]) || totals[key] < 0,
  )
  if (invalid.length > 0) {
    throw new ViolationError(`清单 totals 缺失或非法（必须是非负整数）：${invalid.join(' / ')}。`)
  }

  const missing = MISSING_TOTALS.reduce((sum, key) => sum + (totals[key] as number), 0)
  if (manifest.allZero !== (missing === 0)) {
    throw new ViolationError(
      `清单 allZero=${String(manifest.allZero)} 与实际缺失计数（${missing}）不一致：生成器自相矛盾。`,
    )
  }

  return manifest as AuthManifestManifest
}

/** 生成清单并返回读回的内容（落盘由生成器负责） */
export async function generateAuthManifest(
  args: AuthManifestArgs,
  deps: AuthManifestDeps = {},
): Promise<AuthManifestManifest> {
  const repoRoot = deps.repoRoot ?? REPO_ROOT
  const run = deps.run ?? runArgs

  // 先建目录：Vitest 里的 writeAuthMetadataReport 也会建，但命令层先建能在参数错误时更早给出人话。
  mkdirSync(dirname(args.outPath), { recursive: true })

  await run(
    deps.pnpmBin ?? getPnpmBin(),
    [
      '--filter',
      SERVER_PACKAGE,
      'exec',
      'vitest',
      'run',
      '--config',
      GENERATOR_CONFIG,
      GENERATOR_SPEC,
    ],
    {
      cwd: repoRoot,
      env: { ...process.env, AUTH_MANIFEST_OUT: args.outPath },
      hint: '扫描 apps/api/src + libs 的准入元数据并写出清单（Vitest 提供源码别名解析）',
      budgetDefaultMs: 5 * 60_000,
    },
  )

  return readManifest(args.outPath)
}

export function formatAuthManifestSummary(
  outPath: string,
  manifest: AuthManifestManifest,
  repoRoot: string = REPO_ROOT,
): string {
  const rel = relative(resolve(repoRoot), resolve(outPath))
  const displayPath = rel.startsWith('..') || isAbsolute(rel) ? outPath : rel.replaceAll('\\', '/')
  const missingKeys = [
    'missingRealm',
    'missingCategory',
    'missingPublicReason',
    'classPublicUnscoped',
    'socketUncovered',
  ] as const
  const missing = missingKeys.reduce((sum, key) => sum + (manifest.totals[key] ?? 0), 0)

  return (
    `${displayPath} generatedAt=${manifest.generatedAt} sourceDigest=${manifest.sourceDigest} ` +
    `handlers=${manifest.totals.handlers ?? 0} controllers=${manifest.totals.controllers ?? 0} ` +
    `missing=${missing} allZero=${manifest.allZero}`
  )
}

export async function main(
  argv: readonly string[] = process.argv.slice(2),
  deps: AuthManifestDeps = {},
): Promise<void> {
  const args = parseAuthManifestArgs(argv, { repoRoot: deps.repoRoot })

  if (args.help) {
    out(usageText())
    return
  }

  const manifest = await generateAuthManifest(args, deps)
  const summary = formatAuthManifestSummary(args.outPath, manifest, deps.repoRoot ?? REPO_ROOT)

  if (!manifest.allZero) {
    // 清单仍然写出（便于直接看计数），但生成命令必须红 —— 否则 CI 里「生成成功」会误导。
    throw new ViolationError(`清单已写出，但准入元数据未清零：${summary}`)
  }

  line('ok', summary)
}
