import { resolve } from 'node:path'
import { defineConfig } from 'tsdown'

/**
 * 构建分两层，与 sign-sdk 同形，全部由 tsdown（Rolldown）产出：
 * 1. ESM（`.js`）+ CJS（`.cjs`）+ `d.ts`（单入口）；
 * 2. IIFE → `dist/walnut-storage-sdk.iife.js`（单文件、压缩）；随后 obfuscate-iife 产单行混淆
 *    `.min.js`，verify-bundle 在 Node VM 实测。
 * 产物内联 `@walnut/crypto-sdk` 与其 `@walnut/contract/crypto-wire`（都是 workspace 源码），
 * ESM/CJS/IIFE 都无外部包依赖；构建不要求先构建 crypto-sdk（alias 直接指向源码）。
 * 细节见 README §构建。
 */
const root = import.meta.dirname

const alias = {
  // 本包在目录组容器内（`packages/platform-any/sdk/storage`），依赖仍是同级 SDK 与 platform-any 下一级。
  '@walnut/crypto-sdk': resolve(root, '../crypto/src/index.ts'),
  '@walnut/contract/crypto-wire': resolve(root, '../../contract/src/crypto-wire.ts'),
}

const shared = {
  // 只内联 workspace 包（storage 的运行时依赖只有 crypto-sdk，contract 是其传递依赖）。
  deps: { alwaysBundle: [/^@walnut\/(crypto-sdk|contract)(\/|$)/], onlyBundle: false },
  alias,
  sourcemap: false,
  target: 'es2018',
  publint: false,
  attw: false,
  checks: { legacyCjs: false },
} as const

export default defineConfig([
  {
    ...shared,
    name: 'storage-sdk-esm-cjs',
    cwd: root,
    entry: { index: resolve(root, 'src/index.ts') },
    outDir: 'dist',
    format: ['esm', 'cjs'],
    outExtensions: ({ format }) => ({ js: format === 'es' ? '.js' : '.cjs' }),
    // types 条件仍指 src（仓库 types:check 不依赖构建）；dist 的 .d.ts 是给独立消费方的可选产物。
    // crypto-sdk 的别名类型（@walnut/crypto-sdk）要内联进 .d.ts；eager 让 tsc 生成器先加载
    // tsconfig 里的全部文件，避免 rolldown-plugin-dts 报 “Failed to emit declaration file”。
    dts: { tsc: { eager: true } },
    minify: false,
    clean: true,
    outputOptions: {
      exports: 'named',
      esModule: true,
      strict: true,
    },
  },
  {
    ...shared,
    name: 'storage-sdk-iife',
    cwd: root,
    entry: { 'walnut-storage-sdk': resolve(root, 'src/iife.ts') },
    outDir: 'dist',
    format: 'iife',
    globalName: 'WalnutStorageSDK',
    // tsdown 对 IIFE 会在入口名后自动补 `.iife`；这里只补 `.js`，最终为 `walnut-storage-sdk.iife.js`。
    outExtensions: () => ({ js: '.js' }),
    platform: 'browser',
    dts: false,
    minify: true,
    // 不复用 clean：前面的 ESM/CJS 配置已经清过；这里再清会把它们删掉。
    clean: false,
  },
])
