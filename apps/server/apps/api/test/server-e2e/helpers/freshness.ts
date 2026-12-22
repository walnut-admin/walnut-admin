import type { Dirent } from 'node:fs'
import { existsSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

/**
 * dist 新鲜度守卫。
 *
 * 本套跑的是 `dist/apps/api/src/main.js`；只检查「文件存在」会让源码改了却没重建的 run
 * 对着旧产物跑出假绿。启动前比较产物入口与源码树的最新 mtime，过期直接 fail 并提示构建。
 * 只影响测试入口：生产 `start:prod` 不做任何 mtime 检查。
 * LINK: apps/docs/src/zh-CN/content/testing/integration-testing.md
 */

/** 仅诊断用：设为 `1` 跳过新鲜度检查（会打印明确的跳过提示，不允许静默） */
export const SERVER_E2E_SKIP_FRESHNESS_ENV = 'SERVER_E2E_SKIP_FRESHNESS'

/** 参与新鲜度比较的源码目录（相对 apps/server） */
export const SERVER_E2E_FRESHNESS_SOURCE_DIRS = [
  'apps/api/src',
  'libs',
  'apps/api/migrations',
] as const

/**
 * 测试文件不参与比较：改 spec 不需要重新构建产物。
 * `__tests__/` 目录与 `*.spec.ts` / `*.test.ts` 都不进 dist 的运行时依赖。
 */
const TEST_FILE_PATTERN = /\.(?:spec|test)\.ts$/
const IGNORED_DIR_NAMES = new Set(['node_modules', 'dist', 'dist-stage', '.turbo', '__tests__'])

export interface NewestSourceFile {
  /** 相对 apps/server 的路径（统一正斜杠，便于跨平台报错） */
  relativePath: string
  mtimeMs: number
}

export interface AssertServerDistFreshOptions {
  /** apps/server 根目录 */
  serverRoot: string
  /** 产物入口；缺省 `dist/apps/api/src/main.js` */
  entryPath?: string
  /**
   * 跳过检查（诊断用）。缺省读 `SERVER_E2E_SKIP_FRESHNESS=1`。
   * 显式传 `false` 可强制检查（单测用）。
   */
  skip?: boolean
}

function toRelative(serverRoot: string, absolutePath: string): string {
  return path.relative(serverRoot, absolutePath).split(path.sep).join('/')
}

/** 深度优先找源码树里 mtime 最新的运行时 `.ts` 文件；没有源码时返回 null */
export function findNewestServerSourceFile(
  serverRoot: string,
  sourceDirs: readonly string[] = SERVER_E2E_FRESHNESS_SOURCE_DIRS,
): NewestSourceFile | null {
  let newest: NewestSourceFile | null = null

  const visit = (dir: string): void => {
    let entries: Dirent[]
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      // 目录不存在 / 无权限：跳过（源码目录缺失由 resolveServerEntry 之外的构建负责）
      return
    }

    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!IGNORED_DIR_NAMES.has(entry.name)) {
          visit(path.join(dir, entry.name))
        }
        continue
      }

      if (!entry.isFile() || !entry.name.endsWith('.ts') || TEST_FILE_PATTERN.test(entry.name)) {
        continue
      }

      const absolutePath = path.join(dir, entry.name)
      let mtimeMs: number
      try {
        mtimeMs = statSync(absolutePath).mtimeMs
      } catch {
        continue
      }

      if (newest === null || mtimeMs > newest.mtimeMs) {
        newest = { relativePath: toRelative(serverRoot, absolutePath), mtimeMs }
      }
    }
  }

  for (const relative of sourceDirs) {
    visit(path.join(serverRoot, relative))
  }

  return newest
}

/**
 * 启动子进程前的 fail-fast：产物缺失 / 早于最新源码都直接抛错。
 * 抛错信息里带构建命令；只有显式 `SERVER_E2E_SKIP_FRESHNESS=1` 才跳过（诊断用）。
 */
export function assertServerDistFresh(options: AssertServerDistFreshOptions): void {
  const skip = options.skip ?? process.env[SERVER_E2E_SKIP_FRESHNESS_ENV] === '1'
  if (skip) {
    process.stderr.write(
      `[server-e2e] 已按 ${SERVER_E2E_SKIP_FRESHNESS_ENV}=1 跳过 dist 新鲜度检查（仅供诊断，禁止用于结论）\n`,
    )
    return
  }

  const entryPath = options.entryPath ?? path.join(options.serverRoot, 'dist/apps/api/src/main.js')
  if (!existsSync(entryPath)) {
    throw new Error(
      `[server-e2e] 找不到构建产物 ${entryPath}。先跑 \`pnpm --filter @walnut/server build\`。`,
    )
  }

  const entryMtimeMs = statSync(entryPath).mtimeMs
  const newest = findNewestServerSourceFile(options.serverRoot)
  if (newest === null) {
    process.stderr.write('[server-e2e] 未发现参与新鲜度比较的源码 .ts 文件，跳过检查\n')
    return
  }

  if (entryMtimeMs >= newest.mtimeMs) {
    return
  }

  throw new Error(
    `[server-e2e] dist 产物不新鲜：${toRelative(options.serverRoot, entryPath)}` +
      `（${new Date(entryMtimeMs).toISOString()}）早于最新源码 ` +
      `${newest.relativePath}（${new Date(newest.mtimeMs).toISOString()}）。\n` +
      '测试跑的是 dist，不会替你构建；先跑 `pnpm --filter @walnut/server build` 再重试。\n' +
      `仅诊断时可设 ${SERVER_E2E_SKIP_FRESHNESS_ENV}=1（会明确打印跳过提示）。`,
  )
}
