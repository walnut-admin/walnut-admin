/**
 * 单文件 IIFE 的「尽量混淆」后处理：tsdown IIFE → `dist/walnut-sign-sdk.min.js`（单行、无外部依赖）。
 * 策略 / seed / 硬约束在 `@walnut/scripts/lib/sdk-bundle`（四包共享）：tsdown 负责 TS →
 * ESM/CJS/d.ts/IIFE；javascript-obfuscator 只做后处理（字符串数组 base64 + 标识符 hex 改名 +
 * 简化；关 controlFlowFlattening / deadCodeInjection / selfDefending）；`renameGlobals: false`
 * 保留 `WalnutSignSdk` 等全局契约，固定 seed 保证可重复构建。
 * 只写 dist/（gitignored）；不打印 / 不提交密钥与混淆产物。
 * LINK: apps/docs/src/zh-CN/content/shared/sign-sdk.md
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
const spec = sdkBundleSpec('sign')

if (!JavaScriptObfuscator?.obfuscate) {
  console.error(
    '[sign-sdk] 无法加载 javascript-obfuscator（检查 devDependencies / pnpm install）。',
  )
  process.exit(1)
}

obfuscateIife({ root, spec, obfuscator: JavaScriptObfuscator })
