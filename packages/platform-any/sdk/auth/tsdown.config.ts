import { resolve } from 'node:path'
import { defineConfig } from 'tsdown'

/**
 * 构建分两层，与 sign-sdk 同形，全部由 tsdown（Rolldown）产出：
 * 1. ESM（`.js`）+ CJS（`.cjs`）+ `d.ts`（多入口，保留既有子路径 `./ports` `./singleflight`
 *    `./step-up` `./session-port`）；
 * 2. IIFE → `dist/walnut-auth-sdk.iife.js`（单文件、压缩，暴露完整桶入口）；随后 obfuscate-iife
 *    产单行混淆 `.min.js`，verify-bundle 在 Node VM 实测。
 * 运行时不依赖任何 workspace 包（`@walnut/contract` 仅 type-only import，构建期也不产生外部引用）；
 * ESM/CJS/IIFE 都无外部包依赖。细节见 README §构建。
 */
const root = import.meta.dirname

const alias = {
  // 本包在目录组容器内（`packages/platform-any/sdk/auth`），依赖仍是 platform-any 下一级。
  '@walnut/contract': resolve(root, '../../contract/src/index.ts'),
}

const shared = {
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
    name: 'auth-sdk-esm-cjs',
    cwd: root,
    entry: {
      index: resolve(root, 'src/index.ts'),
      ports: resolve(root, 'src/ports.ts'),
      singleflight: resolve(root, 'src/singleflight.ts'),
      'step-up': resolve(root, 'src/step-up.ts'),
      'session-port': resolve(root, 'src/session-port.ts'),
    },
    outDir: 'dist',
    format: ['esm', 'cjs'],
    outExtensions: ({ format }) => ({ js: format === 'es' ? '.js' : '.cjs' }),
    // types 条件仍指 src（仓库 types:check 不依赖构建）；dist 的 .d.ts 是给独立消费方的可选产物。
    // 跨包 type-only 引用（@walnut/contract）在 dts 里内联/解析需要完整 program；与 crypto/storage 同口径。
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
    name: 'auth-sdk-iife',
    cwd: root,
    entry: { 'walnut-auth-sdk': resolve(root, 'src/iife.ts') },
    outDir: 'dist',
    format: 'iife',
    globalName: 'WalnutAuthSDK',
    // tsdown 对 IIFE 会在入口名后自动补 `.iife`；这里只补 `.js`，最终为 `walnut-auth-sdk.iife.js`。
    outExtensions: () => ({ js: '.js' }),
    platform: 'browser',
    dts: false,
    minify: true,
    // 不复用 clean：前面的 ESM/CJS 配置已经清过；这里再清会把它们删掉。
    clean: false,
  },
])
