/**
 * 生成物统一入口 —— `predev` / `prebuild` / `prebuild:stage` / `pretypes:check` 都跑它。
 *
 * ## 组件声明（`types/generated/components.d.ts`）是**提交进仓**的，这里不再生成
 *
 * 改：这份 dts 由 `unplugin-vue-components` 在**真实** dev / build 期间扫描出来并写出，
 * 我们把它纳入 git 跟踪（见 `.gitignore` 里那条按文件的例外）。于是：
 *
 *   · 干净检出 / 换台电脑：文件本来就在 ⇒ `pnpm dev`、`vue-tsc` 开箱可用（硬要求）；
 */
import { rmSync } from 'node:fs'
import { resolve } from 'node:path'
import process from 'node:process'
import { configureBuildLogger } from '@walnut/vite-config/utils'
import pkg from '../../package.json' with { type: 'json' }
import { legacyAutoImportDtsPath } from '../utils/paths.ts'
import { generateJSONSchemas } from './genJSONSchemas.ts'

/**
 * 已废除生成物的自愈清理（`unplugin-auto-import` 已移除，见 ADR 0020）。
 *
 * 为什么必须机械地删，而不是写在文档里让人自己删：那份 dts 是 **gitignored** 的 —— `git pull`
 * 到这次改动时它**不会被删掉**（git 不管未跟踪文件），而 `tsconfig.json` 的 include 是
 */
function removeLegacyGeneratedFiles() {
  rmSync(resolve(import.meta.dirname, '../..', legacyAutoImportDtsPath), { force: true })
}

async function main() {
  // 日志前缀取本 app 的包名（codegen 由 `node` 直接跑，另起进程）
  configureBuildLogger(pkg.name)
  removeLegacyGeneratedFiles()
  await generateJSONSchemas()
}

// 不吞异常：失败时打出来并以非零退出（这一步挂了，后面的 vite / vue-tsc 必然红得更难懂）
main().catch((error: unknown) => {
  console.error('生成物生成失败：', error)
  process.exitCode = 1
})
