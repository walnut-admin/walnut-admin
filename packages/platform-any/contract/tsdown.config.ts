import { resolve } from 'node:path'
import { defineConfig } from 'tsdown'

/**
 * 包入口 + 公共模块，键名必须与 `src/<x>.ts` 文件名逐字一致。
 *
 * 这三处此前全靠人工同步（entries ⇄ `src/index.ts` barrel ⇄ `package.json` exports），
 * 漏登记的症状是**静默**的（dist 少产物 / 子路径 import 404 / barrel 少一个值）。
 * `__tests__/entries.drift.test.ts` 用文本解析本文件把缺口变成红测试 —— 改这张表后跑它。
 */
const entries = {
  index: resolve(import.meta.dirname, 'src/index.ts'),
  'app-auth': resolve(import.meta.dirname, 'src/app-auth.ts'),
  'auth-policy': resolve(import.meta.dirname, 'src/auth-policy.ts'),
  audit: resolve(import.meta.dirname, 'src/audit.ts'),
  cache: resolve(import.meta.dirname, 'src/cache.ts'),
  client: resolve(import.meta.dirname, 'src/client.ts'),
  cookie: resolve(import.meta.dirname, 'src/cookie.ts'),
  'crypto-wire': resolve(import.meta.dirname, 'src/crypto-wire.ts'),
  'data-scope': resolve(import.meta.dirname, 'src/data-scope.ts'),
  desktop: resolve(import.meta.dirname, 'src/desktop.ts'),
  device: resolve(import.meta.dirname, 'src/device.ts'),
  dict: resolve(import.meta.dirname, 'src/dict.ts'),
  domain: resolve(import.meta.dirname, 'src/domain.ts'),
  http: resolve(import.meta.dirname, 'src/http.ts'),
  i18n: resolve(import.meta.dirname, 'src/i18n.ts'),
  id: resolve(import.meta.dirname, 'src/id.ts'),
  identity: resolve(import.meta.dirname, 'src/identity.ts'),
  menu: resolve(import.meta.dirname, 'src/menu.ts'),
  mfa: resolve(import.meta.dirname, 'src/mfa.ts'),
  pagination: resolve(import.meta.dirname, 'src/pagination.ts'),
  'permission-match': resolve(import.meta.dirname, 'src/permission-match.ts'),
  permissions: resolve(import.meta.dirname, 'src/permissions.ts'),
  'policy-center': resolve(import.meta.dirname, 'src/policy-center.ts'),
  preference: resolve(import.meta.dirname, 'src/preference.ts'),
  response: resolve(import.meta.dirname, 'src/response.ts'),
  'response-code': resolve(import.meta.dirname, 'src/response-code.ts'),
  'response-sign': resolve(import.meta.dirname, 'src/response-sign.ts'),
  role: resolve(import.meta.dirname, 'src/role.ts'),
  routes: resolve(import.meta.dirname, 'src/routes.ts'),
  security: resolve(import.meta.dirname, 'src/security.ts'),
  'session-key': resolve(import.meta.dirname, 'src/session-key.ts'),
  'session-end': resolve(import.meta.dirname, 'src/session-end.ts'),
  setting: resolve(import.meta.dirname, 'src/setting.ts'),
  'sign-v3': resolve(import.meta.dirname, 'src/sign-v3.ts'),
  socket: resolve(import.meta.dirname, 'src/socket.ts'),
  sse: resolve(import.meta.dirname, 'src/sse.ts'),
  token: resolve(import.meta.dirname, 'src/token.ts'),
  'token-key': resolve(import.meta.dirname, 'src/token-key.ts'),
  'user-lock': resolve(import.meta.dirname, 'src/user-lock.ts'),
  validation: resolve(import.meta.dirname, 'src/validation.ts'),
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
  // `easy-fns-ts` 是唯一的外部运行时依赖，保持 external（不内联进产物）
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
