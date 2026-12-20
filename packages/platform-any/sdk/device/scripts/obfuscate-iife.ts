/**
 * 单文件 IIFE 的「尽量混淆」后处理：tsdown IIFE → `dist/walnut-device-identity-sdk.min.js`
 * （单行、无外部依赖）。策略 / seed 复用 `@walnut/scripts/lib/sdk-bundle`（与既有 SDK 同口径）。
 * 只写 dist/（gitignored）；不提交混淆产物。详见 README §构建。
 */
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { obfuscateIife } from '@walnut/scripts/lib/sdk-bundle'
import { DEVICE_IDENTITY_BUNDLE_SPEC } from './bundle-spec.ts'

interface ObfuscationResult {
  getObfuscatedCode: () => string
}

type Obfuscate = (sourceCode: string, options: Record<string, unknown>) => ObfuscationResult

const require = createRequire(import.meta.url)
const JavaScriptObfuscator = require('javascript-obfuscator') as { obfuscate: Obfuscate }

const root = path.resolve(import.meta.dirname, '..')

if (!JavaScriptObfuscator?.obfuscate) {
  console.error(
    '[device-identity-sdk] 无法加载 javascript-obfuscator（检查 devDependencies / pnpm install）。',
  )
  process.exit(1)
}

obfuscateIife({ root, spec: DEVICE_IDENTITY_BUNDLE_SPEC, obfuscator: JavaScriptObfuscator })
