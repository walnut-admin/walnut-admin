import { resolve } from 'node:path'
import { defineConfig } from 'tsdown'

/**
 * 构建分两层（与 sign / crypto / storage / auth 同一约定）：
 * 1. ESM（`.js`）+ CJS（`.cjs`）+ `.d.ts`（多入口：`.` / `./errors`）；
 * 2. IIFE → `dist/walnut-session-key-sdk.iife.js`（单文件、压缩）；随后 `scripts/obfuscate-iife.ts`
 *    产出单行混淆 `.min.js`，`scripts/verify-bundle.ts` 在 Node VM 实测。
 *
 * 产物内联 `@walnut/sign-sdk/protocol`（含其 `@walnut/utils` / `@walnut/contract` 依赖）；
 * `@walnut/crypto-sdk` 只有 `import type`，不进入运行时代码（provider 由宿主注入）。
 * 构建不要求先构建 workspace 依赖（alias 直指源码）。细节见 README §构建。
 */
const root = import.meta.dirname

const alias = {
  // 本包在 `packages/platform-any/sdk/session-key/`；协议/工具来源在 platform-any 下一级。
  '@walnut/sign-sdk/protocol': resolve(root, '../sign/src/protocol.ts'),
  '@walnut/utils/sign-raw': resolve(root, '../../utils-core/src/sign-raw.ts'),
  '@walnut/utils/sign-header': resolve(root, '../../utils-core/src/sign-header.ts'),
  '@walnut/contract/http': resolve(root, '../../contract/src/http.ts'),
  '@walnut/contract/sign-v3': resolve(root, '../../contract/src/sign-v3.ts'),
}

const shared = {
  deps: {
    alwaysBundle: [/^@walnut\/(sign-sdk|crypto-sdk|utils|contract)(\/|$)/],
    onlyBundle: false,
  },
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
    name: 'session-key-sdk-esm-cjs',
    cwd: root,
    entry: {
      index: resolve(root, 'src/index.ts'),
      errors: resolve(root, 'src/errors.ts'),
    },
    outDir: 'dist',
    format: ['esm', 'cjs'],
    outExtensions: ({ format }) => ({ js: format === 'es' ? '.js' : '.cjs' }),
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
    name: 'session-key-sdk-iife',
    cwd: root,
    entry: { 'walnut-session-key-sdk': resolve(root, 'src/iife.ts') },
    outDir: 'dist',
    format: 'iife',
    globalName: 'WalnutSessionKeySdk',
    // tsdown 对 IIFE 会在入口名后自动补 `.iife`；这里只补 `.js` → `walnut-session-key-sdk.iife.js`。
    outExtensions: () => ({ js: '.js' }),
    platform: 'browser',
    dts: false,
    minify: true,
    // 不复用 clean：前面的 ESM/CJS 配置已经清过；这里再清会把它删掉。
    clean: false,
  },
])
