/**
 * 单文件 IIFE 的「尽量混淆」后处理：tsdown IIFE → `dist/walnut-sign-sdk.min.js`（单行、无外部依赖）。
 * 选型（见 README §构建）：tsdown 负责 TS → ESM/CJS/d.ts/IIFE；javascript-obfuscator 只做后处理
 * （字符串数组 base64 + 标识符 hex 改名 + 简化；关 controlFlowFlattening / deadCodeInjection /
 * selfDefending）；`renameGlobals: false` 保留 `WalnutSignSdk` 等全局契约，固定 seed 保证可重复构建。
 * 只写 dist/（gitignored）；不打印 / 不提交密钥与混淆产物。
 * LINK: apps/docs/src/zh-CN/content/shared/sign-sdk.md
 */
import { Buffer } from 'node:buffer'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'

interface ObfuscationResult {
  getObfuscatedCode: () => string
}

type Obfuscate = (sourceCode: string, options: Record<string, unknown>) => ObfuscationResult

const require = createRequire(import.meta.url)
// javascript-obfuscator 5.x 是 CJS（`module.exports = JavaScriptObfuscator`）：静态方法 `obfuscate` 可用，
// 也可以 `new JavaScriptObfuscator(source, options).getObfuscatedCode()`；这里用静态方法。
const JavaScriptObfuscator = require('javascript-obfuscator') as { obfuscate: Obfuscate }

const root = path.resolve(import.meta.dirname, '..')
const distDir = path.join(root, 'dist')
const inputFile = path.join(distDir, 'walnut-sign-sdk.iife.js')
const outputFile = path.join(distDir, 'walnut-sign-sdk.min.js')

if (!fs.existsSync(inputFile)) {
  console.error(`[sign-sdk] 找不到 ${inputFile}；先运行 tsdown。`)
  process.exit(1)
}

const source = fs.readFileSync(inputFile, 'utf8')

const code = JavaScriptObfuscator.obfuscate(source, {
  compact: true,
  controlFlowFlattening: false,
  deadCodeInjection: false,
  debugProtection: false,
  disableConsoleOutput: false,
  identifierNamesGenerator: 'hexadecimal',
  log: false,
  numbersToExpressions: false,
  renameGlobals: false,
  selfDefending: false,
  simplify: true,
  splitStrings: false,
  stringArray: true,
  stringArrayCallsTransform: false,
  stringArrayEncoding: ['base64'],
  stringArrayIndexShift: true,
  stringArrayRotate: true,
  stringArrayShuffle: true,
  // 全部可编码字符串进字符串数组（含 HKDF info / 固定 UA / 头名），避免关键常量仍以明文躺在产物里。
  stringArrayThreshold: 1,
  transformObjectKeys: false,
  unicodeEscapeSequence: false,
  seed: 20261219,
  sourceMap: false,
  target: 'browser',
}).getObfuscatedCode()

// 单行硬约束：除去文件末尾的换行，正文不得出现 CR/LF（注释 / 模板字符串都由混淆器 compact 掉）。
const singleLine = code.trim()
if (/[\r\n]/.test(singleLine)) {
  console.error('[sign-sdk] 混淆产物不是单行；拒绝写出（检查 obfuscator compact 配置）。')
  process.exit(1)
}
if (!singleLine.includes('WalnutSignSdk')) {
  console.error('[sign-sdk] 混淆产物丢失 WalnutSignSdk 全局名；拒绝写出。')
  process.exit(1)
}

fs.writeFileSync(outputFile, `${singleLine}\n`, 'utf8')
console.log(
  `[sign-sdk] obfuscated: ${path.basename(inputFile)} ${Buffer.byteLength(source, 'utf8')} B -> ` +
    `${path.basename(outputFile)} ${Buffer.byteLength(singleLine, 'utf8')} B（单行）`,
)
