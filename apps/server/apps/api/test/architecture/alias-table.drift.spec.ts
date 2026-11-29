import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SERVER_ROOT } from './module-graph'

/**
 * 路径别名表的漂移守卫：`apps/server/tsconfig.json` 的 `compilerOptions.paths` 是**唯一真源**。
 *
 * 2026-11-29（ADR 0032）之前，三份 `infra/swc/{dev,stage,prod}.swcrc` 的 `jsc.paths` 是同一张表的
 * 三份手抄副本，本文件逐键对账四张表。Nest CLI 12 的 SWC builder 已把 tsconfig 的 `paths` +
 * `pathsBasePath` 自动注入 `swcOptions`（`swc-defaults.js`），手抄副本没有消费者；更糟的是
 * `deepMerge(swcOptions, swcrc)` 让两份表**互相掩盖错误**（实测：只改坏一份，产物仍然全绿）。
 * 副本删除后本文件改成守三件事：
 *
 * ① **tsconfig paths ↔ 磁盘**：`@/*` 指向 `apps/api/src`；每个 `@walnut-server/<name>` 指向
 *    `libs/<name>/src`，且键集合 ≡ 磁盘上含 `src/index.ts` 的 lib 目录集合；
 * ② **不许把镜像加回来**：三份 swcrc 出现 `jsc.paths` 或 `jsc.baseUrl` 即红（含篡改自测）；
 * ③ **不许写顶层 `module`**：产物格式的真源是 `package.json#type` + tsconfig（ESM），
 *    `.swcrc` 的 `module` 会被 Nest CLI deepMerge 覆盖掉它自动给的
 *    `module: { type: 'es6', resolveFully: true }` —— `type: module` 包里产出 CJS 即
 *    启动报 `exports is not defined`（P1 翻转时最易漏的一步）。
 *
 * 与 `lib-registration.drift.spec.ts` ① 的分工：那边守「注册面齐全」（新增 lib 必须登记）；
 * 本文件守「这张表本身没抄错」（值指到别的 lib / 指向不存在的目录 / 外来别名混入），以及
 * 「别名只有一份真源」这条架构约束。两边都红是 lib 注册问题；只这边红是 alias 表被抄错。
 *
 * 不守 `outDir`：产物目录归 `pnpm walnut lint:turbo-cache`（它顺 `tsConfigPath` 解析 outDir）。
 */

const TSCONFIG_FILE = 'tsconfig.json'
const SWCRC_FILES = [
  'infra/swc/dev.swcrc',
  'infra/swc/prod.swcrc',
  'infra/swc/stage.swcrc',
] as const
const SERVER_ALIAS_PREFIX = '@walnut-server/'
const API_ALIAS = '@/*'

type PathsTable = Record<string, string[]>

function readJson<T>(relativePath: string): T {
  return JSON.parse(readFileSync(resolve(SERVER_ROOT, relativePath), 'utf8')) as T
}

function readTsconfigPaths(): PathsTable {
  return readJson<{ compilerOptions: { paths: PathsTable } }>(TSCONFIG_FILE).compilerOptions.paths
}

/** 磁盘真源：libs/ 下含 src/index.ts 的目录名（排序） */
function readDiskLibs(): string[] {
  const libsRoot = resolve(SERVER_ROOT, 'libs')
  return readdirSync(libsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((name) => existsSync(resolve(libsRoot, name, 'src', 'index.ts')))
    .sort()
}

/** 别名名：`@walnut-server/<name>` / `<name>/*` 归并到 `<name>` */
function aliasLibNames(paths: PathsTable): string[] {
  return [
    ...new Set(
      Object.keys(paths)
        .filter((key) => key.startsWith(SERVER_ALIAS_PREFIX))
        .map((key) => key.slice(SERVER_ALIAS_PREFIX.length).replace(/\/\*$/, '')),
    ),
  ].sort()
}

/**
 * ① tsconfig paths ↔ 磁盘的问题集（纯函数；自测用合成对象跑同一套判定）。
 * `apiSrcExists` 由调用方传入（自测里不需要真实目录）。
 */
function collectTsconfigProblems(
  paths: PathsTable,
  diskLibs: readonly string[],
  apiSrcExists: boolean,
): string[] {
  const problems: string[] = []
  const keys = Object.keys(paths)

  if (JSON.stringify(paths[API_ALIAS]) !== JSON.stringify(['./apps/api/src/*']))
    problems.push(
      `${API_ALIAS} 应指向 ['./apps/api/src/*']，实际 ${JSON.stringify(paths[API_ALIAS])}`,
    )
  if (!apiSrcExists) problems.push('apps/api/src 不存在（@/* 的指向落空）')

  const aliased = aliasLibNames(paths)
  const missingKeys = diskLibs.filter((name) => !aliased.includes(name))
  if (missingKeys.length > 0)
    problems.push(`磁盘 libs 缺别名（没有对应 paths 键）：[${missingKeys.join(', ')}]`)

  const unknownKeys = keys.filter(
    (key) =>
      key !== API_ALIAS &&
      !(
        key.startsWith(SERVER_ALIAS_PREFIX) &&
        diskLibs.includes(key.slice(SERVER_ALIAS_PREFIX.length).replace(/\/\*$/, ''))
      ),
  )
  if (unknownKeys.length > 0)
    problems.push(`paths 里有不指向磁盘 lib 的未知键：[${unknownKeys.join(', ')}]`)

  for (const name of aliased) {
    const rootTargets = paths[`${SERVER_ALIAS_PREFIX}${name}`]
    const subTargets = paths[`${SERVER_ALIAS_PREFIX}${name}/*`]
    if (JSON.stringify(rootTargets) !== JSON.stringify([`./libs/${name}/src`]))
      problems.push(
        `${SERVER_ALIAS_PREFIX}${name} 应指向 [./libs/${name}/src]，实际 ${JSON.stringify(rootTargets)}`,
      )
    if (JSON.stringify(subTargets) !== JSON.stringify([`./libs/${name}/src/*`]))
      problems.push(
        `${SERVER_ALIAS_PREFIX}${name}/* 应指向 [./libs/${name}/src/*]，实际 ${JSON.stringify(subTargets)}`,
      )
    if (!existsSync(resolve(SERVER_ROOT, 'libs', name, 'src')))
      problems.push(`别名 ${SERVER_ALIAS_PREFIX}${name} 指向的 libs/${name}/src 不存在`)
  }

  return problems
}

/** 一份 swcrc 中与别名镜像 / 产物格式有关的形状（`jsc` 允许其它真实选项，如 parser / transform） */
interface ISwcrcAliasMirror {
  module?: unknown
  jsc?: { baseUrl?: unknown; paths?: unknown; [key: string]: unknown }
}

/** ② / ③ 一份 swcrc 是否把别名镜像或模块格式覆盖加回来了（空数组 = 干净） */
function collectMirrorProblems(swcrc: ISwcrcAliasMirror): string[] {
  const problems: string[] = []
  if (swcrc.module !== undefined)
    problems.push(
      '顶层 module 又出现了 —— .swcrc 会 deepMerge 覆盖 Nest CLI 的 es6/resolveFully；' +
        '产物格式真源是 package.json#type + tsconfig',
    )
  if (swcrc.jsc?.baseUrl !== undefined)
    problems.push(
      'jsc.baseUrl 又出现了 —— Nest CLI 会从 tsconfig 注入 pathsBasePath，副本没有消费者',
    )
  if (swcrc.jsc?.paths !== undefined)
    problems.push('jsc.paths 又出现了 —— 别名真源只有 tsconfig 一处（Nest CLI 自动注入 SWC）')
  return problems
}

describe('路径别名表：tsconfig 是唯一真源，值与磁盘逐项对账', () => {
  it('至少 65 条 paths（libs 只增不减，是地板不是等号）且含 @/* 键', () => {
    const paths = readTsconfigPaths()
    expect(Object.keys(paths).length).toBeGreaterThanOrEqual(65)
    expect(Object.keys(paths)).toContain(API_ALIAS)
  })

  it('tsconfig paths ≡ 磁盘 libs（键集合 / 每个值 / 目标目录存在）', () => {
    const diskLibs = readDiskLibs()
    expect(diskLibs.length).toBeGreaterThan(0)
    expect(
      collectTsconfigProblems(
        readTsconfigPaths(),
        diskLibs,
        existsSync(resolve(SERVER_ROOT, 'apps/api/src')),
      ),
    ).toEqual([])
  })

  it('自测：缺键 / 多键 / 改值 / @/* 指错四类都被 collectTsconfigProblems 抓到', () => {
    const diskLibs = ['const', 'utils']
    const ref: PathsTable = {
      '@/*': ['./apps/api/src/*'],
      '@walnut-server/const': ['./libs/const/src'],
      '@walnut-server/const/*': ['./libs/const/src/*'],
      '@walnut-server/utils': ['./libs/utils/src'],
      '@walnut-server/utils/*': ['./libs/utils/src/*'],
    }

    // 正例：完整表必须判绿（否则下面三条负对照没有意义）
    expect(collectTsconfigProblems(ref, diskLibs, true)).toEqual([])

    const withoutKey = { ...ref }
    delete withoutKey['@walnut-server/utils/*']
    expect(collectTsconfigProblems(withoutKey, diskLibs, true).join('\n')).toContain('应指向')

    const extra = { ...ref, '@walnut-server/zzz': ['./libs/zzz/src'] }
    expect(collectTsconfigProblems(extra, diskLibs, true).join('\n')).toContain('未知键')

    const changed = { ...ref, '@walnut-server/utils': ['./libs/const/src'] }
    expect(collectTsconfigProblems(changed, diskLibs, true).join('\n')).toContain('应指向')

    const badApi = { ...ref, '@/*': ['./apps/admin/src/*'] }
    expect(collectTsconfigProblems(badApi, diskLibs, true).join('\n')).toContain('@/* 应指向')
  })

  it.each(SWCRC_FILES)(
    '%s 不携带 jsc.paths / jsc.baseUrl / 顶层 module（别名与格式只由 tsconfig + package.json 注入）',
    (file) => {
      const swcrc = readJson<ISwcrcAliasMirror>(file)
      expect(collectMirrorProblems(swcrc)).toEqual([])
    },
  )

  it('自测：给 swcrc 塞回 baseUrl / paths / module 必须报红（证明镜像与格式覆盖回潮拦得住）', () => {
    expect(
      collectMirrorProblems({
        module: { type: 'commonjs' },
        jsc: { baseUrl: '.', paths: { '@/*': ['apps/api/src/*'] } },
      }),
    ).toHaveLength(3)
    expect(collectMirrorProblems({ module: { type: 'es6' } })).toEqual([
      expect.stringContaining('顶层 module 又出现了'),
    ])
    expect(collectMirrorProblems({ jsc: { parser: { syntax: 'typescript' } } })).toEqual([])
  })
})
