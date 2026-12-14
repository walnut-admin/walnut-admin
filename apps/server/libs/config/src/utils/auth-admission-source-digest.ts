import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import process from 'node:process'

/**
 * K6 清单 `sourceDigest` 的唯一算法：生成器 / 构建产物 / 启动闸共用。
 *
 * 扫描面与 `auth-metadata.scan.ts` 同一文件清单，否则 digest 匹配也证明不了清单对应源码。
 * 除了 server 源码（`apps/api/src` + `libs`），还覆盖 `@walnut/contract` 源码 ——
 * `ClientType` / `Realm` / `getRealmByClientType` / `createDefaultClientPolicy` 直接决定准入语义。
 * 镜像里没有 `.git`，所以哈希源码字节而不是 commit；输入按相对路径排序 + 算法版本前缀。
 * LINK: apps/docs/src/zh-CN/content/backend/permissions/runbook.md
 */

/** 与 `auth-metadata.scan.ts` 相同的扫描根（仓库相对；cwd 必须是 `apps/server`） */
export const AUTH_ADMISSION_SOURCE_ROOTS = ['apps/api/src', 'libs'] as const

/** contract 扫描根（仓库相对）：准入语义常量与纯函数的来源 */
export const AUTH_ADMISSION_CONTRACT_SOURCE_ROOT = 'packages/platform-any/contract/src'

/** `pnpm build` 写在产物根下的 digest 文件名（镜像里由启动闸读取） */
export const AUTH_ADMISSION_SOURCE_DIGEST_ARTIFACT = 'auth-admission-source-digest.json'

/** digest 形态：带算法前缀，便于错误信息直接说明「这是什么」 */
export const AUTH_ADMISSION_SOURCE_DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/

/** 算法版本前缀：改哈希口径（含分隔符 / 排序 / 扫描面）时必须一起改，旧清单自然失配 */
const DIGEST_SCHEMA = 'walnut-auth-admission-source-v2'

const SKIP_DIRS = new Set(['node_modules', 'dist', 'dist-stage', '__tests__'])
const TEST_FILE = /\.(?:spec|test)\.ts$/
const DECLARATION_FILE = /\.d\.ts$/
const REPO_ROOT_MARKER = 'pnpm-workspace.yaml'

function isSourceFile(name: string): boolean {
  return name.endsWith('.ts') && !TEST_FILE.test(name) && !DECLARATION_FILE.test(name)
}

/**
 * 从 `serverRoot` 向上找 repo root（`pnpm-workspace.yaml` 标记）；找不到返回 null。
 *
 * 生产 dist-only 镜像没有 workspace 文件，此时 contract 源码不在扫描面里（只靠构建 artifact）；
 * 找不到不是错误。
 */
export function findAuthAdmissionRepoRoot(serverRoot: string = process.cwd()): string | null {
  let dir = resolve(serverRoot)

  for (;;) {
    if (existsSync(join(dir, REPO_ROOT_MARKER))) return dir
    const parent = dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

/** contract 扫描面文件（仓库相对路径）：读取时 base 是 repo root，不是 serverRoot */
export function isAuthAdmissionContractPath(file: string): boolean {
  return file.startsWith(`${AUTH_ADMISSION_CONTRACT_SOURCE_ROOT}/`)
}

function collectSourceFiles(dir: string, base: string, files: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue

    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue
      collectSourceFiles(full, base, files)
      continue
    }

    if (entry.isFile() && isSourceFile(entry.name)) {
      files.push(relative(base, full).replaceAll('\\', '/'))
    }
  }
}

/**
 * 递归列出扫描面内的所有 `.ts` 源文件（posix 相对路径，字典序）。
 *
 * server 面相对 `serverRoot`，contract 面相对 repo root（`packages/platform-any/contract/src/...`）。
 * 排除规则：隐藏目录、`node_modules` / `dist` / `dist-stage` / `__tests__`、`*.spec.ts` / `*.test.ts` / `*.d.ts`。
 */
export function listAuthAdmissionSourceFiles(serverRoot: string = process.cwd()): string[] {
  const root = resolve(serverRoot)
  const files: string[] = []

  for (const sourceRoot of AUTH_ADMISSION_SOURCE_ROOTS) {
    const abs = join(root, sourceRoot)
    if (existsSync(abs)) collectSourceFiles(abs, root, files)
  }

  // 找不到 repo root（dist-only 镜像）时跳过 contract 面，不报错：镜像靠构建 artifact。
  const repoRoot = findAuthAdmissionRepoRoot(root)
  if (repoRoot !== null) {
    const contractRoot = join(repoRoot, AUTH_ADMISSION_CONTRACT_SOURCE_ROOT)
    if (existsSync(contractRoot)) collectSourceFiles(contractRoot, repoRoot, files)
  }

  // 字典序（code unit）而不是 localeCompare：跨机器 / 跨 locale 必须同序，否则 digest 会漂。
  return files.sort()
}

/**
 * 扫描面源码的内容 digest：`sha256:<64 hex>`。
 *
 * 每个文件的输入是「相对路径 + `\0` + 内容 + `\0`」，文件之间按路径字典序排列。
 * 读取文件时按路径来源选 base：contract 路径 → repo root；server 路径 → serverRoot。
 */
export function computeAuthAdmissionSourceDigest(serverRoot: string = process.cwd()): string {
  const root = resolve(serverRoot)
  const repoRoot = findAuthAdmissionRepoRoot(root) ?? root
  const hash = createHash('sha256')
  hash.update(`${DIGEST_SCHEMA}\0`)

  for (const file of listAuthAdmissionSourceFiles(root)) {
    const base = isAuthAdmissionContractPath(file) ? repoRoot : root
    hash.update(`${file}\0`)
    hash.update(readFileSync(join(base, file)))
    hash.update('\0')
  }

  return `sha256:${hash.digest('hex')}`
}

/** 读构建产物里的 digest 文件；缺失 / 形态非法一律返回 null（调用方决定是否 fail-closed） */
export function readAuthAdmissionSourceDigestArtifact(file: string): string | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (parsed === null || typeof parsed !== 'object') return null
    const digest = (parsed as { sourceDigest?: unknown }).sourceDigest
    return typeof digest === 'string' && AUTH_ADMISSION_SOURCE_DIGEST_PATTERN.test(digest)
      ? digest
      : null
  } catch {
    return null
  }
}

function isServerSourceRoot(dir: string): boolean {
  // 必须是**源码**标记（.ts），不能只看目录：dist 根同样有 apps/api/src 与 libs（.js 产物），
  // 误判会把 dist 当源码树、算出空 digest。
  return (
    existsSync(join(dir, 'apps', 'api', 'src', 'main.ts')) &&
    existsSync(join(dir, 'libs', 'config', 'src', 'index.ts'))
  )
}

/**
 * 解析当前代码的源码 digest：源码树现算，否则读 dist 根的构建产物。
 * 源码树存在时不信任 artifact：两者不一致返回 null（fail-closed，让启动闸报 digest 不可用），
 * 只有源码树缺失（生产镜像）时才返回 artifact。
 */
export function resolveAuthAdmissionSourceDigest(
  searchDir: string = import.meta.dirname,
): string | null {
  let dir = resolve(searchDir)
  let artifactDigest: string | null = null

  for (;;) {
    if (artifactDigest === null) {
      const artifact = join(dir, AUTH_ADMISSION_SOURCE_DIGEST_ARTIFACT)
      if (existsSync(artifact)) {
        artifactDigest = readAuthAdmissionSourceDigestArtifact(artifact)
      }
    }

    if (isServerSourceRoot(dir)) {
      const sourceDigest = computeAuthAdmissionSourceDigest(dir)
      if (artifactDigest !== null && artifactDigest !== sourceDigest) return null
      return sourceDigest
    }

    const parent = dirname(dir)
    if (parent === dir) return artifactDigest
    dir = parent
  }
}
