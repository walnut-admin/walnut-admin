/**
 * 小程序主包体积核对（实验一 / 风险 #4）。
 *
 * 微信小程序的主包上限是 **2MB**（不含分包）。共享层一旦把 Node polyfill 或大依赖
 * 拖进来，这个数字会先于功能爆炸 —— 所以把它做成构建后置检查，而不是等上传时才发现。
 *
 * 判据：
 *   - 读 `dist/app.json` 的 `subPackages` / `subpackages`，把这些目录排除在主包之外；
 *   - 开发期文件（project.config.json / project.private.config.json / sourcemap）不计入；
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

const MAIN_PACKAGE_LIMIT = 2 * 1024 * 1024
const DIST_DIR = path.resolve(import.meta.dirname, '..', 'dist')
const APP_JSON = path.join(DIST_DIR, 'app.json')

/** 开发者工具配置文件 / sourcemap 不属于代码包。 */
const EXCLUDED_FILES = new Set(['project.config.json', 'project.private.config.json'])
const EXCLUDED_EXTENSIONS = ['.map']

interface AppJson {
  subPackages?: { root: string }[]
  subpackages?: { root: string }[]
}

function readSubPackageRoots(): string[] {
  if (!existsSync(APP_JSON)) {
    return []
  }
  const appJson = JSON.parse(readFileSync(APP_JSON, 'utf8')) as AppJson
  return [...(appJson.subPackages ?? []), ...(appJson.subpackages ?? [])]
    .map((item) => item.root.replace(/^\/+|\/+$/g, ''))
    .filter(Boolean)
}

function walk(dir: string, files: { path: string; size: number }[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      walk(full, files)
      continue
    }
    if (EXCLUDED_FILES.has(entry.name)) {
      continue
    }
    if (EXCLUDED_EXTENSIONS.some((ext) => entry.name.endsWith(ext))) {
      continue
    }
    files.push({ path: full, size: statSync(full).size })
  }
}

function formatSize(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} KB（${(bytes / 1024 / 1024).toFixed(2)} MB）`
}

if (!existsSync(DIST_DIR)) {
  console.error(`[miniapp:size] 找不到 ${DIST_DIR}，先跑 build:weapp`)
  process.exit(1)
}

// 编译成功才有 app.json。缺它时如果继续算体积，会得到「主包 0.0 KB、通过」的假结论；
// bootstrap:weapp 的「产物存在」检查就落在这一条。
if (!existsSync(APP_JSON)) {
  console.error(`[miniapp:size] 找不到 ${APP_JSON}，编译产物不完整（先跑 build:weapp）`)
  process.exit(1)
}

const subPackageRoots = readSubPackageRoots()
const inSubPackage = (filePath: string) => {
  const relative = path.relative(DIST_DIR, filePath).replace(/\\/g, '/')
  return subPackageRoots.some((root) => relative === root || relative.startsWith(`${root}/`))
}

const mainFiles: { path: string; size: number }[] = []
walk(DIST_DIR, mainFiles)
const mainPackageFiles = mainFiles.filter((file) => !inSubPackage(file.path))
const mainSize = mainPackageFiles.reduce((sum, file) => sum + file.size, 0)
const totalSize = mainFiles.reduce((sum, file) => sum + file.size, 0)

const subPackageSummary =
  subPackageRoots.length > 0
    ? `（分包 ${subPackageRoots.length} 个，总计 ${formatSize(totalSize)}）`
    : ''

console.log(
  `[miniapp:size] 主包 ${formatSize(mainSize)} / 上限 ${formatSize(MAIN_PACKAGE_LIMIT)}${subPackageSummary}`,
)

if (mainSize > MAIN_PACKAGE_LIMIT) {
  const largest = [...mainPackageFiles].sort((a, b) => b.size - a.size).slice(0, 10)
  console.error('[miniapp:size] 主包超过 2MB，最大的文件：')
  for (const file of largest) {
    console.error(`  ${(file.size / 1024).toFixed(1)} KB  ${path.relative(DIST_DIR, file.path)}`)
  }
  process.exit(1)
}

/**
 * 真 DevTools「增强编译」安全门禁（`mangle:false`）：`wv build --minify` 默认压短标识符，而
 * DevTools 的 Babel es6→es5 把块级 let 升成函数级 var 且不重命名遮蔽闭包的绑定——weapp-vite 顶层
 * helper（e/t）被覆盖会 boot 失败；request runtime 里被压短的块级 `let` 同样可能遮蔽闭包
 * `codeOverrides`，让 40113 override 丢失、不重握手。故关闭标识符混淆（compress 保留，主包仍
 * <2MB）；本检查校验顶层 helper 长名与关键标识符未被压短，防 mangle 被误开 / CLI 覆盖回归。
 */
const VENDOR_DIR = path.join(DIST_DIR, 'weapp-vendors')
const TOP_LEVEL_HELPER_RE =
  /(?:^|[;\n])var ([A-Za-z_$][\w$]*)=Object\.defineProperty,([A-Za-z_$][\w$]*)=\(/

function assertDevToolsEnhanceSafe(): void {
  if (!existsSync(VENDOR_DIR)) return
  const violations: string[] = []
  for (const entry of readdirSync(VENDOR_DIR)) {
    if (!entry.endsWith('.js')) continue
    const file = path.join(VENDOR_DIR, entry)
    const head = readFileSync(file, 'utf8').slice(0, 4096)
    const match = TOP_LEVEL_HELPER_RE.exec(head)
    if (!match) continue
    const definePropertyName = match[1] ?? ''
    const exportAllName = match[2] ?? ''
    if (definePropertyName.length <= 2 || exportAllName.length <= 2) {
      violations.push(`${entry}: 顶层 helper 被压缩为 ${definePropertyName} / ${exportAllName}`)
    }
  }
  // 标识符混淆关闭的机械证据：request runtime 的关键标识符必须保持原名（mangle:false 时存在）。
  const commonFile = path.join(VENDOR_DIR, 'common.js')
  if (existsSync(commonFile)) {
    const common = readFileSync(commonFile, 'utf8')
    // 选择 v3-only request runtime 仍然存在的绑定：`resolveCodePolicy`（导出函数）与
    // `let recovered`（crypto retry 分支的块级局部）；mangle 开启后两者都会被压短。
    // （旧断言 `let switched` 属于已删除的 signVersionFallback 分支，不能再作为证据。）
    if (!common.includes('resolveCodePolicy') || !common.includes('let recovered')) {
      violations.push(
        'common.js: 标识符被混淆（mangle 未关闭）→ let→var 可能遮蔽闭包 codeOverrides，40113 override 丢失',
      )
    }
  }
  if (violations.length > 0) {
    console.error(
      '[miniapp:devtools] ❌ 产物不符合真 DevTools 增强编译安全约束（mangle 未关闭 / helper 被压短）：',
    )
    for (const line of violations) console.error(`  ${line}`)
    console.error(
      '  修复：保留 weapp-vite.config.ts 的 build.rolldownOptions.output.minify.mangle=false（详见该文件注释）。',
    )
    process.exit(1)
  }
  console.log('[miniapp:devtools] 标识符未混淆（mangle:false）+ 顶层 helper 长名 ✓ 增强编译安全')
}

assertDevToolsEnhanceSafe()
