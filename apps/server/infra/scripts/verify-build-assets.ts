/**
 * 构建后产物断言（挂在 `pnpm build` / `pnpm build:stage` 的尾巴上）。
 *
 * 背景一（静态资产）：Nest CLI 的 assets manager 用 tsconfig 的 effective rootDir 当 strip
 * root，而 SWC 产物布局由 `outDir + sourceRoot` 决定 —— 两者一旦不一致，i18n / public / views
 * 会被静默拷到 `dist/apps/api/src/apps/server/apps/api/src/...` 这类错误目录。
 * 2026-10 的实际后果：API 启动与业务路由都「看起来正常」（异常过滤器把 ENOENT 兜成
 * HTTP 200 + body code=50000，compose healthcheck 也不校验响应体），缺陷只会以 ERROR
 * 日志与缺失的邮件模板 / i18n 文案暴露 —— 因此必须在构建期红，不能拖到运行期才发现。
 *
 * 背景二（别名与入口）：`@walnut-server/*` / `@/*` 是编译期别名（tsconfig paths，Nest CLI 会
 * 自动注入 SWC）。它们**一旦漏注入**，SWC 不会报错，只是把 specifier 原样留在产物里（ESM 的
 * `import ... from` 或 CJS 的 `require(...)`），产物在启动时才 MODULE_NOT_FOUND。同理，某个
 * lib 的入口没落盘（filenames 漏了目录）也不会让构建失败。本脚本因此同时断言：
 *   - 产物里没有任何未改写的 `@walnut-server/…` / `@/…` 导入（import / require 两种形态）；
 *   - 根 tsconfig paths 推出的每个 lib 都有 `dist/libs/<name>/src/index.js`；
 *   - 每个构建入口（api / worker 的 `main.js`）都在，且是 ESM 语法；
 *   - package.json 的 `type` 是 `module`，且 dist 下相对 specifier 全部带 Node ESM 可解析扩展名。
 * 这组断言是「paths 单真源 + filenames 折叠 + ESM 产物格式」的**产物级**验收判据：
 * 配置改错了，这里红，而不是等到线上 502。
 *
 * 用法（在 apps/server 下）：node infra/scripts/verify-build-assets.ts <dist 根目录>
 *   pnpm build       -> ... && node infra/scripts/verify-build-assets.ts dist
 *   pnpm build:stage -> ... && node infra/scripts/verify-build-assets.ts dist-stage
 *
 * Node 24 原生类型剥离执行（仓库禁 .mjs / .cjs）。检查逻辑抽成纯函数便于单测
 * （apps/api/test/architecture/verify-build-assets.spec.ts）。
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import process from 'node:process'

/** 运行期/部署探针真正依赖的资产；新增必须随产物落盘的资源时同步这里。 */
export const REQUIRED_ASSETS = [
  // 静态资源（FaviconMiddleware / deploy compose 的 healthcheck 探针）
  'apps/api/src/public/favicon.ico',
  'apps/api/src/public/images/demo.png',
  // nestjs-i18n 的 JSON loader 目录（<产物>/apps/api/src/i18n）
  'apps/api/src/i18n/en_US/index.json',
  // 邮件模板（libs/mailer 从产物根回溯 apps/api/src/views）
  'apps/api/src/views/template/mailer/welcome.hbs',
] as const

/**
 * 默认构建必须产出的入口文件。cli 的 `data-source.cli.js` **必须在镜像里**：
 * 生产部署的 `migration:run`（.github/workflows/deploy.yml）以它为 `-d` 入口 ——
 * 早先 `build` 只跑 `nest build api`，而 `apps/api/tsconfig.app.json` 又把
 * `apps/cli/**` 排除掉，于是镜像里永远没有这个文件，v0.2.2–v0.2.5 的部署全部卡在
 * 迁移前的守卫上（线上库连表都没有）。现在 `build` 末尾同时 `nest build cli`。
 */
export const REQUIRED_ENTRIES = [
  'apps/api/src/main.js',
  'apps/worker/src/main.js',
  'apps/cli/src/data-source.cli.js',
] as const

/**
 * 编译期别名在产物里的残留形态。`from '…'` 在 CJS 产物里通常已经被改写成 require，但
 * dynamic import / 手写 `require` 的形态也要拦，所以两组都留。
 * 注释里出现裸别名（如文档示例）不算泄漏 —— 这里匹配的是**导入语句**。
 * `from\s*` 而不是 `from\s+`：minify 后的产物是 `from"…"`（无空格），P1 翻转后产物门禁
 * 要在压缩形态上也成立。
 */
const ALIAS_LEAK_PATTERNS = [
  /require\(\s*["']@walnut-server\//,
  /require\(\s*["']@\//,
  /\bfrom\s*["']@walnut-server\//,
  /\bfrom\s*["']@\//,
] as const

/** 返回 distRoot 下缺失的必需资产清单（空数组 = 全部就位）。 */
export function checkAssets(distRoot: string): string[] {
  return REQUIRED_ASSETS.filter((asset) => !existsSync(join(distRoot, asset)))
}

/** 返回 distRoot 下缺失的构建入口清单（空数组 = 全部就位）。 */
export function checkEntries(distRoot: string): string[] {
  return REQUIRED_ENTRIES.filter((entry) => !existsSync(join(distRoot, entry)))
}

/**
 * 从根 tsconfig 的 `compilerOptions.paths` 推出 lib 清单（`@walnut-server/<name>` 与
 * `@walnut-server/<name>/*` 都归并到 `<name>`，排序去重）。paths 是 lib 集合的唯一真源。
 */
export function readLibNamesFromTsconfig(tsconfigPath: string): string[] {
  const parsed = JSON.parse(readFileSync(tsconfigPath, 'utf8')) as {
    compilerOptions?: { paths?: Record<string, string[]> }
  }
  const paths = parsed.compilerOptions?.paths ?? {}

  return [
    ...new Set(
      Object.keys(paths)
        .filter((key) => key.startsWith('@walnut-server/'))
        .map((key) => key.slice('@walnut-server/'.length).replace(/\/\*$/, '')),
    ),
  ].sort()
}

/** 每个 lib 的产物入口（dist/libs/<name>/src/index.js）是否落盘；返回缺失清单。 */
export function checkLibArtifacts(distRoot: string, libNames: readonly string[]): string[] {
  return libNames.filter((name) => !existsSync(join(distRoot, 'libs', name, 'src', 'index.js')))
}

/** 递归收集 dist 下的 .js 文件（跳过 node_modules，返回仓库/产物内相对路径）。 */
export function collectJsFiles(distRoot: string): string[] {
  const files: string[] = []

  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === 'node_modules') continue
      const absolute = join(directory, entry.name)
      if (entry.isDirectory()) {
        walk(absolute)
      } else if (entry.isFile() && entry.name.endsWith('.js')) {
        files.push(relative(distRoot, absolute).replace(/\\/g, '/'))
      }
    }
  }

  walk(distRoot)
  return files.sort()
}

/** 产物里仍含编译期别名的 .js 文件清单（空数组 = 别名全部被改写）。 */
export function collectAliasLeaks(distRoot: string): string[] {
  const leaks: string[] = []

  for (const file of collectJsFiles(distRoot)) {
    const source = readFileSync(join(distRoot, file), 'utf8')
    if (ALIAS_LEAK_PATTERNS.some((pattern) => pattern.test(source))) leaks.push(file)
  }

  return leaks
}

/**
 * ESM 相对导入的合法扩展名（Node 的 ESM 解析不做扩展名补全）。
 * `.json` 需要 import attributes，但仍是合法 specifier；`.node` 是原生插件。
 */
const ESM_EXTENSIONS = ['.js', '.mjs', '.cjs', '.json', '.node'] as const

/** 从一段 JS 源码里提取相对 specifier（静态 import / re-export / dynamic import）。 */
export function extractRelativeSpecifiers(source: string): string[] {
  const specifiers = new Set<string>()
  const patterns = [
    // export { x } from './x' / import x from './x'（minify 后 from"./x" 也要命中）
    /\bfrom\s*(["'])(\.{1,2}\/[^"'\n]*)\1/g,
    // import './x'（副作用导入）
    /\bimport\s*(["'])(\.{1,2}\/[^"'\n]*)\1/g,
    // import('./x')
    /\bimport\s*\(\s*(["'])(\.{1,2}\/[^"'\n]*)\1\s*\)/g,
  ]
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) specifiers.add(match[2]!)
  }
  return [...specifiers]
}

/** specifier 是否带 Node ESM 可解析的扩展名（目录导入或裸相对路径都不行）。 */
export function hasEsmExtension(specifier: string): boolean {
  if (specifier.endsWith('/')) return false
  return ESM_EXTENSIONS.some((extension) => specifier.endsWith(extension))
}

/**
 * ESM 产物门禁：扫描 dist 下全部 .js（跳过 public 子目录的静态资源与 node_modules），
 * 相对 specifier 必须以 `.js/.mjs/.cjs/.json/.node` 结尾 —— 不以 `/` 结尾、不能无扩展名。
 *
 * 返回问题行清单（空数组 = 全部可解析）。由 `checkBuildOutput` 接线，构建末尾必跑。
 */
export function checkEsmSpecifiers(distRoot: string): string[] {
  const problems: string[] = []

  for (const file of collectJsFiles(distRoot)) {
    if (file.split('/').includes('public')) continue

    const source = readFileSync(join(distRoot, file), 'utf8')
    for (const specifier of extractRelativeSpecifiers(source)) {
      if (hasEsmExtension(specifier)) continue
      problems.push(
        specifier.endsWith('/')
          ? `ESM 目录导入不可解析（需要指向具体文件）：${file} -> ${specifier}`
          : `ESM 相对导入缺少扩展名（.js/.mjs/.cjs/.json/.node）：${file} -> ${specifier}`,
      )
    }
  }

  return problems
}

/** 断言 package.json 的 `type` 是 `module`（P1 翻转后 dist 下的 `.js` 才会被当成 ESM）。 */
export function checkPackageType(packageJsonPath: string): string[] {
  if (!existsSync(packageJsonPath)) return [`缺少 package.json：${packageJsonPath}`]

  const manifest = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as { type?: unknown }
  if (manifest.type !== 'module')
    return [
      `package.json 的 type 必须是 "module"，实际是 ${JSON.stringify(manifest.type)}：${packageJsonPath}`,
    ]

  return []
}

/**
 * 入口 ESM 语法断言：默认构建的两个入口必须是 ESM（有 import/export、没有 require/module.exports），
 * 且文件存在。由 `checkBuildOutput` 接线 —— `type: module` 下入口若残留 CJS，启动即
 * `exports is not defined`。
 */
export function checkEntryEsmSyntax(
  distRoot: string,
  entries: readonly string[] = REQUIRED_ENTRIES,
): string[] {
  const problems: string[] = []

  for (const entry of entries) {
    const absolute = join(distRoot, entry)
    if (!existsSync(absolute)) {
      problems.push(`缺少构建入口：${entry}`)
      continue
    }

    const source = readFileSync(absolute, 'utf8')
    if (!/^\s*(?:import|export)\b/m.test(source))
      problems.push(`入口不是 ESM 语法（没有 import/export）：${entry}`)
    if (
      /\brequire\s*\(/.test(source) ||
      /\bmodule\.exports\b/.test(source) ||
      /(?:^|[^\w$.])exports\s*[.[]/m.test(source)
    )
      problems.push(`入口残留 CJS 语法（require / module.exports / exports.*）：${entry}`)
  }

  return problems
}

/**
 * 全量产物断言（package type + 资产 + 入口 + lib index + 别名改写 + ESM specifier + 入口 ESM
 * 语法），返回问题行清单。空数组 = 产物形状与配置契约一致。
 *
 * `packageJsonPath` 显式传入（`main()` 给 `process.cwd()/package.json`），让本函数保持可单测：
 * spec 用 tmp 目录里的 fixture manifest，不依赖运行 spec 时的 cwd。
 */
export function checkBuildOutput(
  distRoot: string,
  tsconfigPath: string,
  packageJsonPath: string,
): string[] {
  const problems: string[] = []

  for (const problem of checkPackageType(packageJsonPath)) problems.push(problem)
  for (const asset of checkAssets(distRoot)) problems.push(`缺少必需资产：${asset}`)
  for (const entry of checkEntries(distRoot)) problems.push(`缺少构建入口：${entry}`)

  for (const lib of checkLibArtifacts(distRoot, readLibNamesFromTsconfig(tsconfigPath)))
    problems.push(`缺少 lib 产物入口：libs/${lib}/src/index.js`)

  for (const file of collectAliasLeaks(distRoot))
    problems.push(`产物仍含未改写的编译期别名导入：${file}`)

  // ESM 产物格式三判据（P1 起产物是 ESM；`public/**` 的静态资源不参与 specifier 扫描）
  for (const problem of checkEsmSpecifiers(distRoot)) problems.push(problem)
  for (const problem of checkEntryEsmSyntax(distRoot)) problems.push(problem)

  return problems
}

function main(): void {
  const distRoot = process.argv[2]

  if (distRoot === undefined || distRoot === '') {
    console.error('[verify-build-assets] 缺少参数：dist 根目录（如 dist / dist-stage）')
    process.exit(1)
  }

  const problems = checkBuildOutput(
    distRoot,
    join(process.cwd(), 'tsconfig.json'),
    join(process.cwd(), 'package.json'),
  )

  if (problems.length > 0) {
    console.error(`[verify-build-assets] ${distRoot} 有 ${problems.length} 个产物问题：`)
    for (const problem of problems) {
      console.error(`  - ${problem}`)
    }
    console.error(
      '[verify-build-assets] 资产问题多半是 Nest CLI assets 的 strip root 与 outDir 不再匹配；' +
        '别名 / ESM 产物问题看 infra/README.md「路径映射」与「构建输入」',
    )
    process.exit(1)
  }

  console.log(
    `[verify-build-assets] ${distRoot} 产物校验通过（${REQUIRED_ASSETS.length} 项资产、` +
      `${REQUIRED_ENTRIES.length} 个入口、lib index 与别名改写、package type / ESM specifier / 入口 ESM 语法）`,
  )
}

// 直跑守卫：被 spec import 时不执行（Node 24 原生支持的 import.meta.main）
if (import.meta.main) {
  main()
}
