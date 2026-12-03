/**
 * 小程序主包体积核对（P0 实验一 / 风险 #4）。
 *
 * 微信小程序的主包上限是 **2MB**（不含分包）。共享层一旦把 Node polyfill 或大依赖
 * 拖进来，这个数字会先于功能爆炸 —— 所以把它做成构建后置检查，而不是等上传时才发现。
 *
 * 判据：
 *   - 读 `dist/app.json` 的 `subPackages` / `subpackages`，把这些目录排除在主包之外；
 *   - 开发期文件（project.config.json / project.private.config.json / sourcemap）不计入；
 *   - 其余所有文件的字节数求和，超过 2 * 1024 * 1024 退出 1 并列出最大的 10 个文件。
 *
 * 单独可跑：`pnpm --filter @walnut/miniapp check:size`。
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
