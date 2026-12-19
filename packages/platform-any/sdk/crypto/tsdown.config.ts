import { resolve } from 'node:path'
import { defineConfig } from 'tsdown'

/**
 * 构建分两层，与 sign-sdk 同形，全部由 tsdown（Rolldown）产出：
 * 1. ESM（`.js`）+ CJS（`.cjs`）+ `d.ts`（单入口）；
 * 2. IIFE → `dist/walnut-crypto-sdk.iife.js`（单文件、压缩）；随后 obfuscate-iife 产单行混淆
 *    `.min.js`，verify-bundle 在 Node VM 实测。
 * 产物内联 `@walnut/contract/crypto-wire`（AES-GCM wire 常量），ESM/CJS/IIFE 都无外部包依赖；
 * 构建不要求先构建 contract（alias 直接指向源码）。细节见 README §构建。
 */
const root = import.meta.dirname

const alias = {
  // 本包在目录组容器内（`packages/platform-any/sdk/crypto`），依赖仍是 platform-any 下一级。
  '@walnut/contract/crypto-wire': resolve(root, '../../contract/src/crypto-wire.ts'),
}

const shared = {
  // 只内联 platform-any workspace 包；不引第三方运行时依赖。
  deps: { alwaysBundle: [/^@walnut\/contract(\/|$)/], onlyBundle: false },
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
    name: 'crypto-sdk-esm-cjs',
    cwd: root,
    entry: { index: resolve(root, 'src/index.ts') },
    outDir: 'dist',
    format: ['esm', 'cjs'],
    outExtensions: ({ format }) => ({ js: format === 'es' ? '.js' : '.cjs' }),
    // types 条件仍指 src（仓库 types:check 不依赖构建）；dist 的 .d.ts 是给独立消费方的可选产物。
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
    name: 'crypto-sdk-iife',
    cwd: root,
    entry: { 'walnut-crypto-sdk': resolve(root, 'src/iife.ts') },
    outDir: 'dist',
    format: 'iife',
    globalName: 'WalnutCryptoSDK',
    // tsdown 对 IIFE 会在入口名后自动补 `.iife`；这里只补 `.js`，最终为 `walnut-crypto-sdk.iife.js`。
    outExtensions: () => ({ js: '.js' }),
    platform: 'browser',
    dts: false,
    minify: true,
    // 不复用 clean：前面的 ESM/CJS 配置已经清过；这里再清会把它们删掉。
    clean: false,
  },
])
