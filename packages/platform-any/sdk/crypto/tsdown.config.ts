import { resolve } from 'node:path'
import { defineConfig } from 'tsdown'

/**
 * 构建分两层（tsdown/Rolldown）：ESM+CJS+d.ts；IIFE → `walnut-crypto-sdk.iife.js`
 * → obfuscate-iife 单行 `.min.js` → verify-bundle VM 实测。主产物内联
 * `@walnut/contract/crypto-wire`，无外部包依赖；构建不要求先构建 contract（alias 直指源码）。
 * 纯 JS 兜底是独立子路径 `./rsa-purejs`：ESM/CJS/d.ts 落 `dist/rsa-purejs/`（`node-rsa` 为
 * 外部依赖），另产浏览器 IIFE 内联 node-rsa BigInt 入口；主入口 / 主 IIFE 绝不 import 它。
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
  {
    ...shared,
    name: 'crypto-sdk-rsa-purejs-esm-cjs',
    cwd: root,
    entry: { index: resolve(root, 'src/rsa-purejs.ts') },
    outDir: 'dist/rsa-purejs',
    format: ['esm', 'cjs'],
    outExtensions: ({ format }) => ({ js: format === 'es' ? '.js' : '.cjs' }),
    // 与主入口同口径：dist 的 .d.ts 是独立消费方的可选产物；types 条件仍指 src。
    dts: { tsc: { eager: true } },
    minify: false,
    clean: false,
    // node-rsa 是本包的 runtime dependency，默认 external（不内联进 fallback 子路径）。
    outputOptions: {
      exports: 'named',
      esModule: true,
      strict: true,
    },
  },
  {
    ...shared,
    name: 'crypto-sdk-rsa-purejs-iife',
    cwd: root,
    entry: { 'rsa-purejs': resolve(root, 'src/rsa-purejs.ts') },
    // 输出到子目录：主入口 verify 的「dist 根下所有 chunk 无外部依赖」规则仍只看主产物。
    outDir: 'dist/rsa-purejs',
    format: 'iife',
    globalName: 'WalnutCryptoRsaPureJs',
    outExtensions: () => ({ js: '.js' }),
    platform: 'browser',
    dts: false,
    minify: true,
    clean: false,
    // 浏览器 IIFE 是自包含的：内联 node-rsa 的 browser 入口（纯 BigInt + @noble/hashes）。
    deps: {
      alwaysBundle: [/^node-rsa(\/|$)/, /^@noble\/hashes(\/|$)/, /^@walnut\/contract(\/|$)/],
      onlyBundle: false,
    },
  },
])
