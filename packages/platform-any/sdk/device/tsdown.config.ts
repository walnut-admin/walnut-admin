import { resolve } from 'node:path'
import { defineConfig } from 'tsdown'

/**
 * 构建分两层：ESM/CJS/d.ts（多入口 `.` / `./id` / `./key` / `./pop` / `./handshake` / `./errors`）+
 * IIFE → `dist/walnut-device-identity-sdk.iife.js` → obfuscate-iife 单行 `.min.js` → verify-bundle。
 * 产物内联 `@walnut/crypto-sdk`（含 contract crypto-wire 常量）；provider / store / transport / RNG /
 * 时钟全部由宿主注入。alias 直指源码，不要求先构建 workspace 依赖。
 */
const root = import.meta.dirname

const alias = {
  // 本包在 `packages/platform-any/sdk/device/`；crypto-sdk 在相邻目录，contract 在 platform-any 下一级。
  '@walnut/crypto-sdk': resolve(root, '../crypto/src/index.ts'),
  '@walnut/contract/device': resolve(root, '../../contract/src/device.ts'),
  '@walnut/contract/crypto-wire': resolve(root, '../../contract/src/crypto-wire.ts'),
}

const shared = {
  deps: {
    alwaysBundle: [/^@walnut\/(crypto-sdk|contract)(\/|$)/],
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
    name: 'device-identity-sdk-esm-cjs',
    cwd: root,
    entry: {
      index: resolve(root, 'src/index.ts'),
      id: resolve(root, 'src/id.ts'),
      key: resolve(root, 'src/key.ts'),
      pop: resolve(root, 'src/pop.ts'),
      handshake: resolve(root, 'src/handshake.ts'),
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
    name: 'device-identity-sdk-iife',
    cwd: root,
    entry: { 'walnut-device-identity-sdk': resolve(root, 'src/iife.ts') },
    outDir: 'dist',
    format: 'iife',
    globalName: 'WalnutDeviceIdentitySDK',
    // tsdown 对 IIFE 会在入口名后自动补 `.iife`；这里只补 `.js` → `walnut-device-identity-sdk.iife.js`。
    outExtensions: () => ({ js: '.js' }),
    platform: 'browser',
    dts: false,
    minify: true,
    // 不复用 clean：前面的 ESM/CJS 配置已经清过；这里再清会把它删掉。
    clean: false,
  },
])
