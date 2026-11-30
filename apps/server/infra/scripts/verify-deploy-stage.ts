/**
 * `pnpm deploy --legacy --filter=@walnut/server --prod <stageDir>` 产物的**部署面断言**（ESM P3）。
 *
 * ## 它防的是哪一种失败
 *
 * P1 把后端翻成 ESM 之后，`dist` / `dist-stage` 的产物级门禁（`verify-build-assets.ts`）
 * 只覆盖**工作区里**的那份 dist。真正进镜像的是 `pnpm deploy` 复制 / 重装出来的 stage 目录：
 * 它是另一套文件拷贝规则（workspace 包的 `package.json` + `dist` 随镜像走，第三方依赖在目标
 * 目录重装），任何一处漏带 `package.json#type`、漏带 workspace 包的 ESM `dist`，或让包解析
 * 回 TS 源码，都只在**容器启动**时爆炸，而构建、lint、类型、单测全绿。
 *
 * 最典型的一条是 P0 修掉的「生产雷」的**部署面回归**：`@walnut/contract` 的 `exports.import`
 * 若指回 `src/index.ts`，`import.meta.resolve` 在 stage 目录里就会解析到 TS 源码 —— Node 在
 * `node_modules` 里不做类型剥离，容器启动即 `ERR_UNKNOWN_FILE_EXTENSION`。所以第 3 条断言直接
 * 在 stage 目录里跑 `import.meta.resolve('@walnut/contract')`，结果必须以 `dist/index.js` 结尾。
 *
 * ## 五条断言（对应 ESM P3 的验收面）
 *
 * | # | 断言 | 不守会怎样 |
 * |---|---|---|
 * | 1 | `<stageDir>/package.json` 的 `type === "module"` | pnpm deploy 没把 type 带进镜像 ⇒ 全部 `.js` 按 CJS 解析，启动即 `Cannot use import statement` |
 * | 2 | `node_modules/@walnut/contract/dist/index.js` 与 `node_modules/@walnut/utils/dist/sign-raw.js` 存在 | workspace 包只带了源码 / 只带了 CJS，运行期解析失败 |
 * | 3 | stage 目录里 `import.meta.resolve('@walnut/contract')` 以 `/dist/index.js` 结尾 | 解析到 `src/index.ts`（P0 雷的部署面回归）或解析不到 |
 * | 4 | `node --check <stageDir>/dist/apps/api/src/main.js` | 入口有语法错（含「按 CJS 解析 ESM 入口」），镜像启动即挂 |
 * | 5 | 入口里没有未改写的编译期别名（`require("@walnut-server/…")` / `from "@/…"`） | SWC 漏注入 paths 时产物在启动时才 MODULE_NOT_FOUND |
 *
 * 第 5 条的形态与 `verify-build-assets.ts` 的别名规则同口径（require 与 import 两种写法都拦，
 * minify 后的 `from"…"` 也拦）。**为什么这里不 import 它**：本脚本由 Node 原生执行 `.ts`，
 * ESM 解析必须写全扩展名；而 `apps/server/tsconfig.json` 没有 `allowImportingTsExtensions`
 * （ADR 0012：该文件自包含、不继承 `@walnut/tsconfig`），写 `./verify-build-assets.ts` 过不了
 * `types:check`。所以规则在这里留一份字面量 —— **改那边时同步这里**。
 *
 * ## 用法与退出码
 *
 * ```bash
 * # 在 apps/server 下（或经 `pnpm walnut deploy:verify-stage`，cwd = 仓库根）
 * node infra/scripts/verify-deploy-stage.ts ../../build/image/server
 * node infra/scripts/verify-deploy-stage.ts /tmp/walnut-esm-stage
 * ```
 *
 * 省略参数时断言 `build/image/server`（`deploy/README.md`「本地构建镜像」的默认落点）。
 *
 * 退出码遵循仓**四态**约定（唯一真源：`tooling/scripts/src/lib/errors.ts`）：
 * - `0` 通过（五条断言全绿）；
 * - `1` 查出违规（产物形状不对 —— 改构建 / 部署配置）；
 * - `2` 前置条件未满足（stage 目录或它的 `package.json` 不存在 —— 先把 deploy 跑出来）；
 * - `3` 未验证（探针跑不起来，如注入的 node 可执行文件不存在 —— 换台机器 / 装好工具重跑）。
 *
 * 注意不要把它读成「3 = 前置未满足」：那是 `2`；`3` 是「这一步压根没跑」。
 *
 * Node 24 原生类型剥离执行（仓库禁 .mjs / .cjs）。检查逻辑抽成纯函数便于单测
 * （apps/api/test/architecture/verify-deploy-stage.spec.ts）。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import process from 'node:process'

/** 随部署产物必须存在的 workspace 包产物（判据：server 的 `dependencies` 里只有这两个 workspace 包）。 */
export const REQUIRED_STAGE_ARTIFACTS = [
  'node_modules/@walnut/contract/dist/index.js',
  'node_modules/@walnut/utils/dist/sign-raw.js',
] as const

/** 镜像 CMD 的入口（与 `apps/server/Dockerfile` 的 `CMD` 同一路径）。 */
export const STAGE_ENTRY = 'dist/apps/api/src/main.js'

/** 第 3 条断言解析的包：P0 拆雷的对象，也是部署面上最容易指回源码的包。 */
export const RESOLVE_SPECIFIER = '@walnut/contract'

/**
 * 编译期别名在产物里的残留形态。与 `verify-build-assets.ts` 的 `ALIAS_LEAK_PATTERNS` 同口径
 * （`from\s*` 而不是 `from\s+`：minify 产物是 `from"…"`；`require` 与静态 `from` 两种写法都拦）。
 */
export const ALIAS_LEAK_PATTERNS = [
  /require\(\s*["']@walnut-server\//,
  /require\(\s*["']@\//,
  /\bfrom\s*["']@walnut-server\//,
  /\bfrom\s*["']@\//,
] as const

/** 默认 stage 目录（相对仓库根）：`deploy/README.md`「本地构建镜像」的落点。 */
export const DEFAULT_STAGE_DIR = 'build/image/server'

/** 单次探针的超时：node --check / import.meta.resolve 都是毫秒级，30 秒只用来收掉卡死。 */
const PROBE_TIMEOUT_MS = 30_000

export interface StageCheckOptions {
  /** 跑探针的 node 可执行文件（默认 `process.execPath`；单测注入 / 显式指定用）。 */
  nodeBin?: string
}

export interface StageCheckResult {
  /** 前置条件未满足（stage 不存在 / 不是 deploy 产物）—— main 映射成退出码 2。 */
  preconditions: string[]
  /** 探针跑不起来（不是产物的问题，是环境的问题）—— main 映射成退出码 3。 */
  unverified: string[]
  /** 断言不成立 —— main 映射成退出码 1。 */
  problems: string[]
  /** 通过项的读数（人看的证据；不影响判定）。 */
  evidence: string[]
}

/** 读 stage 根的 package.json；解析失败返回 null（调用方报成违规）。 */
function readStageManifest(stageDir: string): { type?: unknown } | null {
  try {
    return JSON.parse(readFileSync(join(stageDir, 'package.json'), 'utf8')) as { type?: unknown }
  } catch {
    return null
  }
}

/** 第 1 条：stage 的 package.json 必须把 `type: module` 带进镜像。 */
export function checkStagePackageType(stageDir: string): {
  problems: string[]
  evidence: string[]
} {
  const manifestPath = join(stageDir, 'package.json')
  if (!existsSync(manifestPath))
    return { problems: [`缺少 stage 的 package.json：${manifestPath}`], evidence: [] }

  const manifest = readStageManifest(stageDir)
  if (manifest === null)
    return { problems: [`stage 的 package.json 不是合法 JSON：${manifestPath}`], evidence: [] }

  if (manifest.type !== 'module')
    return {
      problems: [
        `stage 的 package.json 的 type 必须是 "module"（pnpm deploy 必须把它带进镜像），实际是 ${JSON.stringify(manifest.type)}`,
      ],
      evidence: [],
    }

  return { problems: [], evidence: [`package.json type=module（${manifestPath}）`] }
}

/** 第 2 条：workspace 包的 ESM dist 必须随包进部署。 */
export function checkStageArtifacts(stageDir: string): {
  problems: string[]
  evidence: string[]
} {
  const missing = REQUIRED_STAGE_ARTIFACTS.filter(
    (artifact) => !existsSync(join(stageDir, artifact)),
  )
  if (missing.length > 0)
    return {
      problems: missing.map(
        (artifact) => `部署产物缺少 workspace 包产物：${artifact}（ESM dist 没随包进 stage）`,
      ),
      evidence: [],
    }

  return {
    problems: [],
    evidence: [`workspace 包产物就位：${REQUIRED_STAGE_ARTIFACTS.join(' / ')}`],
  }
}

/**
 * 第 3 条：在 stage 目录里跑一次真实的 `import.meta.resolve`。
 *
 * 用子进程而不是在当前进程里 `import.meta.resolve`：解析必须**从 stage 目录出发**，
 * 当前进程的模块位置是仓库里的脚本，会解析到工作区链接而不是镜像里的那份 `node_modules`。
 * `--input-type=module --eval` 的模块 URL 是 `<cwd>/[eval1]`，裸包解析正是从 cwd 往上找
 * `node_modules` —— 这就是镜像里入口解析 workspace 包的同一条路径。
 */
export function checkContractResolve(
  stageDir: string,
  options: StageCheckOptions = {},
): { problems: string[]; unverified: string[]; evidence: string[] } {
  const nodeBin = options.nodeBin ?? process.execPath
  const probe = `process.stdout.write(import.meta.resolve(${JSON.stringify(RESOLVE_SPECIFIER)}))`
  const result = spawnSync(nodeBin, ['--input-type=module', '--eval', probe], {
    cwd: stageDir,
    encoding: 'utf8',
    env: process.env,
    timeout: PROBE_TIMEOUT_MS,
  })

  if (result.error !== undefined)
    return {
      problems: [],
      unverified: [
        `无法执行 import.meta.resolve 探针（${nodeBin}）：${result.error.message} —— 这一步没验证`,
      ],
      evidence: [],
    }

  if (result.status !== 0) {
    const detail = (result.stderr ?? '').trim().split('\n').slice(0, 3).join('\n')
    return {
      problems: [
        `在 stage 目录里解析 ${RESOLVE_SPECIFIER} 失败（退出码 ${String(result.status)}）：\n${detail}`,
      ],
      unverified: [],
      evidence: [],
    }
  }

  const resolved = (result.stdout ?? '').trim()
  const problems: string[] = []
  if (resolved.endsWith('/src/index.ts'))
    problems.push(
      `${RESOLVE_SPECIFIER} 解析到了 TS 源码：${resolved} —— 这正是 P0 拆掉的部署雷（node_modules 里不做类型剥离）`,
    )
  else if (!resolved.endsWith('/dist/index.js'))
    problems.push(`${RESOLVE_SPECIFIER} 的解析结果必须以 /dist/index.js 结尾，实际是：${resolved}`)

  return {
    problems,
    unverified: [],
    evidence: [`import.meta.resolve('${RESOLVE_SPECIFIER}') -> ${resolved}`],
  }
}

/** 第 4 条：入口必须能按 ESM 解析（`node --check`；stage 的 type=module 决定 `.js` 按 ESM 解析）。 */
export function checkEntrySyntax(
  stageDir: string,
  options: StageCheckOptions = {},
): { problems: string[]; unverified: string[]; evidence: string[] } {
  const entryPath = join(stageDir, STAGE_ENTRY)
  if (!existsSync(entryPath))
    return { problems: [`缺少镜像入口：${STAGE_ENTRY}`], unverified: [], evidence: [] }

  const nodeBin = options.nodeBin ?? process.execPath
  const result = spawnSync(nodeBin, ['--check', entryPath], {
    cwd: stageDir,
    encoding: 'utf8',
    env: process.env,
    timeout: PROBE_TIMEOUT_MS,
  })

  if (result.error !== undefined)
    return {
      problems: [],
      unverified: [`无法执行 node --check（${nodeBin}）：${result.error.message} —— 这一步没验证`],
      evidence: [],
    }

  if (result.status !== 0) {
    const detail = (result.stderr ?? '').trim().split('\n').slice(0, 5).join('\n')
    return {
      problems: [`镜像入口未通过 node --check：${STAGE_ENTRY}\n${detail}`],
      unverified: [],
      evidence: [],
    }
  }

  return { problems: [], unverified: [], evidence: [`node --check 通过：${STAGE_ENTRY}`] }
}

/**
 * 第 5 条：入口里不许残留未改写的编译期别名。
 *
 * 只扫入口文件（不是整份 dist）：deploy 只是复制 / 重装，产物内容与 `verify-build-assets`
 * 在构建末尾扫过的是同一份；这一条验的是「进镜像的那个入口」本身没带别名。
 */
export function collectEntryAliasLeaks(stageDir: string): string[] {
  const entryPath = join(stageDir, STAGE_ENTRY)
  if (!existsSync(entryPath)) return []

  const source = readFileSync(entryPath, 'utf8')
  return ALIAS_LEAK_PATTERNS.some((pattern) => pattern.test(source))
    ? [`镜像入口仍含未改写的编译期别名导入：${STAGE_ENTRY}`]
    : []
}

/**
 * 跑全部五条断言。纯函数式返回（不打印、不退出），由 `main` 映射成四态退出码；
 * 单测因此可以直接对 fixture 目录跑正反用例。
 */
export function runStageChecks(
  stageDir: string,
  options: StageCheckOptions = {},
): StageCheckResult {
  const result: StageCheckResult = { preconditions: [], unverified: [], problems: [], evidence: [] }

  if (!existsSync(stageDir) || !statSync(stageDir).isDirectory()) {
    result.preconditions.push(
      `stage 目录不存在或不是目录：${stageDir}（先跑 pnpm deploy --legacy --filter=@walnut/server --prod <stageDir>）`,
    )
    return result
  }
  if (!existsSync(join(stageDir, 'package.json'))) {
    result.preconditions.push(
      `stage 目录里没有 package.json：${stageDir}（不是 pnpm deploy 的产物）`,
    )
    return result
  }

  const packageType = checkStagePackageType(stageDir)
  result.problems.push(...packageType.problems)
  result.evidence.push(...packageType.evidence)

  const artifacts = checkStageArtifacts(stageDir)
  result.problems.push(...artifacts.problems)
  result.evidence.push(...artifacts.evidence)

  const contractResolve = checkContractResolve(stageDir, options)
  result.problems.push(...contractResolve.problems)
  result.unverified.push(...contractResolve.unverified)
  result.evidence.push(...contractResolve.evidence)

  const entrySyntax = checkEntrySyntax(stageDir, options)
  result.problems.push(...entrySyntax.problems)
  result.unverified.push(...entrySyntax.unverified)
  result.evidence.push(...entrySyntax.evidence)

  result.problems.push(...collectEntryAliasLeaks(stageDir))

  return result
}

/** 仓库根：`apps/server/infra/scripts` 往上三层。放在函数里 —— 被 spec import 时不摸 `import.meta.dirname`。 */
function repoRoot(): string {
  return join(import.meta.dirname, '../../..')
}

function main(): void {
  const stageArg = process.argv[2]
  const stageDir =
    stageArg === undefined || stageArg === ''
      ? join(repoRoot(), DEFAULT_STAGE_DIR)
      : isAbsolute(stageArg)
        ? stageArg
        : resolve(process.cwd(), stageArg)

  const result = runStageChecks(stageDir)

  for (const evidence of result.evidence) console.log(`[verify-deploy-stage]   ok  ${evidence}`)

  if (result.preconditions.length > 0) {
    console.error(`[verify-deploy-stage] 前置条件未满足（退出码 2）：${stageDir}`)
    for (const precondition of result.preconditions) console.error(`  - ${precondition}`)
    process.exit(2)
  }

  if (result.unverified.length > 0) {
    console.error(`[verify-deploy-stage] 未验证（退出码 3）：${stageDir}`)
    for (const unverified of result.unverified) console.error(`  - ${unverified}`)
    process.exit(3)
  }

  if (result.problems.length > 0) {
    console.error(`[verify-deploy-stage] ${stageDir} 有 ${result.problems.length} 个部署面问题：`)
    for (const problem of result.problems) console.error(`  - ${problem}`)
    console.error(
      '[verify-deploy-stage] 第 1/2 条多半是 pnpm deploy 没把 package.json#type 或 workspace 的 ESM dist 带进 stage；' +
        '第 3 条是 @walnut/contract 的 exports.import 指回了 TS 源码；' +
        '第 4/5 条看 infra/nest 的 SWC 配置与 verify-build-assets 的同类问题',
    )
    process.exit(1)
  }

  console.log(
    `[verify-deploy-stage] ${stageDir} 部署面校验通过（package type / workspace ESM dist / import.meta.resolve / 入口 node --check / 入口无别名）`,
  )
}

// 直跑守卫：被 spec import 时不执行（Node 24 原生支持的 import.meta.main）
if (import.meta.main) {
  main()
}
