import { resolve } from 'node:path'
import { defineConfig } from 'tsdown'

/**
 * 构建**平台无关纯函数**的子路径 + 包入口（之后）：双端同源的 `sign-raw` / `sign-header` /
 * `object-paths`，加「纯但当前仅一端消费」的 `error-boundary` / `http-envelope` /
 * `i18n-messages` / `list-filters` / `nonce`。
 * 别的工具不要去 client 那边复制进来 —— 后端的 CJS 消费面仍只有 `dist/object-paths.cjs`
 * 与 `dist/sign-raw.cjs`（`apps/server` 的 guards 与 `libs/utils` 各 require 其一）。
 */
const entries = {
  index: resolve(import.meta.dirname, 'src/index.ts'),
  'error-boundary': resolve(import.meta.dirname, 'src/error-boundary.ts'),
  'http-envelope': resolve(import.meta.dirname, 'src/http-envelope.ts'),
  'i18n-messages': resolve(import.meta.dirname, 'src/i18n-messages.ts'),
  'list-filters': resolve(import.meta.dirname, 'src/list-filters.ts'),
  'login-identifier': resolve(import.meta.dirname, 'src/login-identifier.ts'),
  nonce: resolve(import.meta.dirname, 'src/nonce.ts'),
  'object-paths': resolve(import.meta.dirname, 'src/object-paths.ts'),
  'sign-header': resolve(import.meta.dirname, 'src/sign-header.ts'),
  'sign-raw': resolve(import.meta.dirname, 'src/sign-raw.ts'),
  'transition-names': resolve(import.meta.dirname, 'src/transition-names.ts'),
}

export default defineConfig({
  entry: entries,
  // 双格式：CJS（`.cjs`，后端 require 的既成事实）+ ESM（`.js`，`exports.import` 的落点）。
  // ESM 必须是**真产物**而不是指向 `src/*.ts` 的 `import` 条件：本地 workspace 符号链接侥幸能跑，
  // `pnpm deploy` 进 node_modules 后 Node 拒绝类型剥离（ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING）。
  format: ['cjs', 'esm'],
  // tsdown 在 `type: module` 的包里默认给 ESM 用 `.mjs`；这里显式钉成 `.js`，
  // 与 `exports.import` / `module` 字段逐字一致（`dist/index.mjs` 会让手写 exports 对不上）。
  // 注意 rolldown 的 format 值是 `'es'` / `'cjs'`（不是 `'esm'`）。
  outExtensions: ({ format }) => ({ js: format === 'es' ? '.js' : '.cjs' }),
  // 包不发布、`types` 指源码、dist 的 `.map` 无消费者 ⇒ 关掉（迁移 Ledger C01 / 决策点 ③）
  sourcemap: false,
  clean: true,
  // 产物**不要开 minify**：压缩后的 re-export 对 cjs-module-lexer 不可见，
  // ESM 侧具名导入会静默丢失；压缩还会把 `from "x"` 写成 `from"x"`（产物门禁按两种形态匹配）
  minify: false,
  // types 指源码、dist 的 d.ts 无消费者 ⇒ 关掉，同时绕开 rolldown-plugin-dts 的坑
  dts: false,
  // exports 五条件的形状生成器表达不了 ⇒ 手写不动，关掉生成
  exports: false,
  // 本包的运行时依赖是 `@walnut/contract`（`list-filters` 的 `isUuid` / 类型）。tsdown 的
  // DepsPlugin 会把 `dependencies` 里的包自动标成 external（`@walnut/contract/id` 的子路径
  // 也在内），不会内联进产物；这行的 `easy-fns-ts` 是从 contract 的配置复制来的防御项 ——
  deps: { neverBundle: ['easy-fns-ts'] },
  outputOptions: {
    exports: 'named',
    // rolldown 默认 'if-default-prop'，纯具名导出入口不会带 __esModule，必须显式
    esModule: true,
    strict: true,
  },
  publint: false,
  attw: false,
})
