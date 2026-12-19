/**
 * 单文件 IIFE 的「尽量混淆」后处理：tsdown IIFE → `dist/walnut-storage-sdk.min.js`（单行、无外部依赖）。
 * 策略 / seed / 硬约束在 `@walnut/scripts/lib/sdk-bundle`（四包共享，与 sign-sdk 同口径）：
 * 字符串数组 base64 + 标识符 hex 改名 + simplify；关 controlFlowFlattening / deadCodeInjection /
 * selfDefending；`renameGlobals: false` 保留 `WalnutStorageSDK` 全局契约，固定 seed 保证可重复构建。
 * 只写 dist/（gitignored）；不提交混淆产物。详见 README §构建。
 */
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { obfuscateIife, sdkBundleSpec } from '@walnut/scripts/lib/sdk-bundle'

interface ObfuscationResult {
  getObfuscatedCode: () => string
}

type Obfuscate = (sourceCode: string, options: Record<string, unknown>) => ObfuscationResult

const require = createRequire(import.meta.url)
// javascript-obfuscator 5.x 是 CJS（`module.exports = JavaScriptObfuscator`）：静态方法 `obfuscate` 可用。
const JavaScriptObfuscator = require('javascript-obfuscator') as { obfuscate: Obfuscate }

const root = path.resolve(import.meta.dirname, '..')
const spec = sdkBundleSpec('storage')

if (!JavaScriptObfuscator?.obfuscate) {
  console.error(
    '[storage-sdk] 无法加载 javascript-obfuscator（检查 devDependencies / pnpm install）。',
  )
  process.exit(1)
}

obfuscateIife({ root, spec, obfuscator: JavaScriptObfuscator })
