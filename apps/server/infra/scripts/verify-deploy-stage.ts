/**
 * `pnpm deploy` 产物的部署面断言：真正进镜像的 stage 目录，而不是工作区 dist。
 * pnpm deploy 是另一套拷贝规则（workspace 包 package.json + dist 随镜像走，第三方依赖在
 * 目标目录重装）；漏带 package.json#type / ESM dist / 解析回 TS 源码都只在容器启动时爆炸。
 * 五条断言：package.json type=module；server 运行时依赖的 workspace dist 存在；stage 内
 * import.meta.resolve('@walnut/contract') 以 /dist/index.js 结尾；入口 node --check 通过；
 * 入口无未改写别名（与 verify-build-assets 同口径，故意复制字面量）。用法：
 * `node infra/scripts/verify-deploy-stage.ts [stageDir]`（省略时 build/image/server）。
 * 退出码四态：0 通过 / 1 违规 / 2 前置未满足 / 3 未验证。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import process from 'node:process'

/** 随部署产物必须存在的 workspace 包产物（判据：server runtime 依赖这 4 个 workspace 包的 ESM 入口）。 */
export const REQUIRED_STAGE_ARTIFACTS = [
  'node_modules/@walnut/contract/dist/index.js',
  'node_modules/@walnut/utils/dist/sign-raw.js',
  'node_modules/@walnut/sign-sdk/dist/protocol.js',
  'node_modules/@walnut/crypto-sdk/dist/p256/index.js',
] as const

/** 镜像 CMD 的入口（与 `apps/server/Dockerfile` 的 `CMD` 同一路径）。 */
export const STAGE_ENTRY = 'dist/apps/api/src/main.js'

/** 第 3 条断言解析的包：部署面上最容易指回源码的包。 */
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
 * 用子进程而不是在当前进程里解析：必须从 stage 目录出发，当前进程会解析到工作区链接。
 * `--input-type=module --eval` 的模块 URL 是 `<cwd>/[eval1]`，裸包解析从 cwd 往上找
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
