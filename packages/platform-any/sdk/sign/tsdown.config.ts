import { resolve } from 'node:path'
import { defineConfig } from 'tsdown'

/**
 * 构建分两层，全部由 tsdown（Rolldown）产出：
 * 1. ESM（`.js`）+ CJS（`.cjs`）+ `d.ts`（多入口）；
 * 2. IIFE → `dist/walnut-sign-sdk.iife.js`（单文件、压缩）；随后 obfuscate-iife 产单行混淆 `.min.js`，verify-bundle 在 Node VM 实测。
 * 产物内联 `@walnut/utils`（sign-raw 真源）与 `@walnut/contract`（header 常量），ESM/CJS/IIFE 都无外部包依赖；
 * 构建不要求先构建这两个依赖（alias 直接指向源码）。细节见 README §构建。
 */
const root = import.meta.dirname

const alias = {
  // 本包在目录组容器内（`packages/platform-any/sdk/sign`），依赖仍是 platform-any 下一级。
  '@walnut/utils/sign-raw': resolve(root, '../../utils-core/src/sign-raw.ts'),
  '@walnut/utils/sign-header': resolve(root, '../../utils-core/src/sign-header.ts'),
  '@walnut/contract/http': resolve(root, '../../contract/src/http.ts'),
  '@walnut/contract/sign-v3': resolve(root, '../../contract/src/sign-v3.ts'),
}

const shared = {
  // 只内联这两个 platform-any workspace 包；不引第三方运行时依赖。
  deps: { alwaysBundle: [/^@walnut\/(utils|contract)(\/|$)/], onlyBundle: false },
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
    name: 'sign-sdk-esm-cjs',
    cwd: root,
    entry: {
      index: resolve(root, 'src/index.ts'),
      'browser-session': resolve(root, 'src/browser-session.ts'),
      'hmac-sha256': resolve(root, 'src/hmac-sha256.ts'),
      'native-session': resolve(root, 'src/native-session.ts'),
      nonce: resolve(root, 'src/nonce.ts'),
      protocol: resolve(root, 'src/protocol.ts'),
      'sign-raw': resolve(root, 'src/sign-raw.ts'),
    },
    outDir: 'dist',
    format: ['esm', 'cjs'],
    outExtensions: ({ format }) => ({ js: format === 'es' ? '.js' : '.cjs' }),
    // types 条件仍指 src（仓库 types:check 不依赖构建）；dist 的 .d.ts 是给独立消费方的可选产物。
    dts: true,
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
    name: 'sign-sdk-iife',
    cwd: root,
    entry: { 'walnut-sign-sdk': resolve(root, 'src/iife.ts') },
    outDir: 'dist',
    format: 'iife',
    globalName: 'WalnutSignSdk',
    // tsdown 对 IIFE 会在入口名后自动补 `.iife`；这里只补 `.js`，最终为 `walnut-sign-sdk.iife.js`。
    outExtensions: () => ({ js: '.js' }),
    platform: 'browser',
    dts: false,
    minify: true,
    // 不复用 clean：前面的 ESM/CJS 配置已经清过；这里再清会把它们删掉。
    clean: false,
  },
])
