# `@walnut/utils`

> **平台无关的纯函数**都在这里（D5，2026-12-01 拍板）：
> ① **双端同源** —— **`sign-raw`**（请求签名原文 v2 canonical）与 **`object-paths`**（嵌套对象 ↔ 扁平 path），
> 判据是「两端是否对同一批字节 / 同一棵树负责」，各算各的必然漂移；
> ② **平台无关纯函数** —— **`error-boundary`**（事件处理器错误边界）、**`http-envelope`**
> （后端响应信封判据）、**`i18n-messages`**（语言包查表 / 形状判定）、**`list-filters`**
> （query 表单值 → 显式 filters）、**`nonce`**（签名 nonce）、**`transition-names`**
> （web 动效层与小程序共用的过渡名清单）：零平台专有 API，当前可能只有一端消费。
> 依赖浏览器 API 的工具（regex、单例 Promise、crypto 常量与 base64 变换、存储加解密装饰器）
> 2026-11 批次 4 起下沉到 `@walnut/client`（决策 D7）。

|               |                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 目录          | `packages/platform-any/utils-core`                                                                                                                                                                                                                                                                                                                                                     |
| 平台 / 运行时 | `platform: any` ｜ `type: utils` ｜ `runtime: web-crypto`（`package.json` 的 `walnut` 块；`nonce` 用 `crypto.getRandomValues`）                                                                                                                                                                                                                                                        |
| 消费方式      | **双模**：前端 Vite 经 `source` 条件直读 `src/*.ts`；后端（`type: module`）经 `import` 条件拿 `dist/*.js`，仍走 require 的 CJS 消费方（`apps/e2e` 的 `lib/protocol`）拿 `dist/*.cjs`（`tsdown` 双格式产出）。见 [ADR 0002](../../../apps/docs/src/zh-CN/content/adr/0002-dual-mode-consumption.md) / [ADR 0033](../../../apps/docs/src/zh-CN/content/adr/0033-server-esm-migration.md) |

> ⚠️ **目录名 ≠ 包名，这是有意的**：目录叫 `utils-core/`（ADR 0017 把当时的 `utils` 包拆成 `utils-core` + `types` 时留下的名字），包名从那时起一直是 **`@walnut/utils`**。写 `@walnut/utils-core` 会被 `pnpm walnut lint:docs-refs` 判为「不存在的包名」拦下 —— 证据：`tooling/scripts/src/ci/check-doc-refs.ts` 的豁免清单里专门写了这一条。

## 消费面（一句话）

**双端同源**（`sign-raw` / `object-paths`）由前后端消费同一份实现；**平台无关纯函数**
（`error-boundary` / `http-envelope` / `i18n-messages` / `list-filters` / `nonce`）当前可能只有
一端消费，但准入判据是纯度而不是「有没有第二个消费方」—— 它们零平台专有 API，所以进
`platform-any`，不进 `@walnut/client`。

| 消费方                                                             | 入口                             | 用途                                    |
| ------------------------------------------------------------------ | -------------------------------- | --------------------------------------- |
| `apps/server/libs/guards`（`sign.guard.ts` / `security.guard.ts`） | `@walnut/utils/sign-raw`         | v2 canonical 验签（与前端算同一段原文） |
| `apps/server/libs/utils`（`general.ts` re-export）                 | `@walnut/utils/object-paths`     | 审计日志的扁平化 diff                   |
| `apps/admin`（`store/modules/app/app-security.ts`）                | `@walnut/utils/nonce`            | 生成请求签名 nonce                      |
| `apps/admin`（组件 / 视图的事件处理器）                            | `@walnut/utils/error-boundary`   | 接住 naive-ui 回调返回的 rejection      |
| `apps/admin`（Table / ApiSelect / 设备列表）                       | `@walnut/utils/list-filters`     | 界面态 → 显式 filters 的 wire 构造      |
| `apps/miniapp`（`http/http-client.ts`）                            | `@walnut/utils/http-envelope`    | 信封判据（错误类留本端）                |
| `apps/miniapp`（`i18n/messages.ts`）                               | `@walnut/utils/i18n-messages`    | 语言包查表（加载 / 缓存留本端）         |
| `apps/mobile-app`（`http/fetch-client.ts`）                        | `@walnut/utils/http-envelope`    | 信封判据（错误类留本端）                |
| `@walnut/ui-motion`（`const/transition.ts` re-export）             | `@walnut/utils/transition-names` | web 过渡组件 / 选择器的过渡名清单       |
| `apps/miniapp`（`transitions/page-transition.ts`）                 | `@walnut/utils/transition-names` | 页面进场动画的三名字子集                |
| `@walnut/client`（`browser/shared.ts` re-export）                  | `@walnut/utils/object-paths`     | 前端同名的扁平化工具                    |

## 它是什么

纯运行时逻辑，**不碰 Vue、DOM、Node 专有 API**。运行时依赖只有 `@walnut/contract`
（`list-filters` 的 `isUuid` 判据与 wire 类型，contract 本身也是 platform-any）；第三方依赖为零。

边界：

- **平台无关的纯函数进来**（判据优先）：双端负责同一批字节 / 同一棵树的算法，或零平台专有 API、
  当前仅一端消费的函数；依赖浏览器 API 的工具留在 `@walnut/client`，后端专属的进
  `apps/server/libs/*`。
- **不引框架、不引第三方**：`dependencies` 只有 `@walnut/contract`。
- 依赖浏览器 API 的加密实现（`aesGcmEncrypt` 等）、crypto 常量与 base64 变换都在
  `@walnut/client` 的 `browser/crypto/{const,transformer}`，不在这里。

## 导出面

`exports` 的 `"."` 与 `"./*"` 与 `@walnut/contract` 同形（`source` / `types` → `src/*.ts`，`import` → `dist/*.js`，`require` / `default` → `dist/*.cjs`）。子路径入口与 tsdown 构建条目**一一对应**：

| 入口                 | 内容                                                                                                                                       |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `.`                  | 下列全部导出（`src/index.ts`，选择性 barrel，ADR 0013）                                                                                    |
| `./error-boundary`   | `withErrorBoundary`                                                                                                                        |
| `./http-envelope`    | `parseResponseEnvelope`，类型 `ResponseEnvelopeResult`                                                                                     |
| `./i18n-messages`    | `resolveMessage` / `isLocaleMessages`，类型 `LocaleMessages`                                                                               |
| `./list-filters`     | `buildWalnutListFilter` / `buildWalnutListFilters` / `toWalnutListParams`                                                                  |
| `./nonce`            | `generateNonce`                                                                                                                            |
| `./object-paths`     | `objectToPaths` / `pathsToObject`，类型 `ObjectToPathsOptions` / `PathRecord`                                                              |
| `./sign-raw`         | v2 canonical：`buildSignV2Raw` / `buildSignV2Info` / `parseSignV2Envelope` 等 + `splitPathAndQuery` / `stripApiPrefix` / `MINIAPP_SIGN_UA` |
| `./transition-names` | `transitionNames`（38 个，web animate.css 命名），类型 `ValueOfAppConstTransitionName`                                                     |

> 加文件前先问一句：它**零平台专有 API** 吗？是双端同源，还是纯到能脱离浏览器 / Node 运行？
> `tsdown.config.ts` 的 entries 表就是这条判据的物理形态（混进平台专有实现 = 判据被绕过了）。

## 怎么用

```ts
// ① 签名原文：前后端**必须**调同一个函数（各自手写一定会漂移，漂移的表现是 40112 / 签名不符）
import { buildSignV2Raw, splitPathAndQuery } from '@walnut/utils/sign-raw'

export function signRawFor(
  method: string,
  url: string,
  bodySha256Hex: string,
  timestamp: number,
  nonce: string,
  kid: string,
  ua: string,
): string {
  const { path, query } = splitPathAndQuery(url)
  return buildSignV2Raw({ method, path, query, bodySha256Hex, timestamp, nonce, kid, ua })
}
```

```ts
// ② 扁平化：后端用它做审计日志的字段级 diff，前端用它做同名工具（同一棵树、同一批 key）
import { objectToPaths } from '@walnut/utils/object-paths'

export function flattenedKeys(payload: Record<string, unknown>): string[] {
  return Object.keys(objectToPaths(payload))
}
```

## 依赖与边界

- **依赖**：`dependencies` 只有 `@walnut/contract`（`workspace:*`；`list-filters` 的 `isUuid` 与类型）。devDependencies：`@walnut/tsconfig`（`ts.json` 预设）、`@walnut/vitest-config`、`@walnut/eslint-config`、`typescript`、`tsdown`、`vitest`、`rimraf`、`@types/node`。测试链：`vitest` + `@walnut/vitest-config`（`vitest.config.ts` 一行 `defineWalnutVitestConfig()`）；`tsconfig.json` 继承 `@walnut/tsconfig/ts.json` 并自持 `types: ["node"]`。
- **消费者**：`apps/server`（两个 guard + `libs/utils`）与前端两侧 —— `@walnut/admin` 消费 `sign-raw` / `error-boundary` / `list-filters` / `nonce`，`@walnut/client` re-export `object-paths`，`apps/miniapp` 消费 `http-envelope` / `i18n-messages` / `sign-raw`，`apps/mobile-app` 消费 `http-envelope`。crypto / regex / queue / enhance 的消费方**已随实现搬到 `@walnut/client`**。
- **边界由 turbo tags 强制**：workspace 级 `turbo.json` 声明 `shared` / `pure` / `platform-any`，根 `turbo.json` 的 `boundaries.tags` 禁止 `shared` 依赖 app、禁止 `platform-any` 依赖 `platform-web` / `platform-node`（`pure` 是描述性标签，无对应规则）。由 `pnpm walnut boundaries` 拦。
- **测试**：`src/__tests__/` 下按模块分文件（`sign-raw` / `object-paths` 的迁移对拍，`error-boundary` / `http-envelope` / `i18n-messages` / `list-filters` / `nonce` 的行为用例）；`__tests__/` 另有两个结构门禁（entries / barrel / exports 三方一致、dist 双格式产物形状）。原来的 regex / queue / transformer / enhance 用例随实现一起搬进了 `@walnut/client`（`pnpm --filter @walnut/client test` 跑）。

## 已知限制与延后工作

- **`sign-raw` 的产物面是签名真源的唯一去处**：后端两个 guard 经 `import` 条件拿 `dist/sign-raw.js`（CJS 面 `dist/sign-raw.cjs` 仍产出，e2e 的 `lib/protocol` 走 `require`），所以没跑过 `pnpm build`（或 CI 的 `turbo run build --filter=@walnut/utils`）时，openapi 导出会 `Cannot find module` —— 这是**产物面**依赖，别用「源码直消费」的直觉推断它。缺 ESM 面在部署后才会炸，`verify-deploy-stage` 会把这一条提前成显式失败（ADR 0033 Decision 5）。
- **contract 在产物面是 external，不是内联**：老版本把 `@walnut/contract/crypto-wire` 打进产物（构建期快照而非引用），根因是 `crypto/const.ts` 住在这里；该文件已搬到 `@walnut/client`。S3 起 `list-filters` 运行时 import `@walnut/contract/id`，contract 声明在 `dependencies`，tsdown 的 DepsPlugin 会把它标成 external —— 产物里是 `from '@walnut/contract/id'`，不是第二份 `isUuid`。
- **server 侧纯函数部分上收（U3 批）**：`objectToPaths` / `pathsToObject` 已迁入本包（server 与 client 双端 re-export 消费）；`generateVerifyCode` / `sleep` / `regexMap` / `maskEmail` / `maskPhone` / `maskSensitiveFields` / `getPackageJsonData` / `AppDayjs` 仍为 server 专属（无跨端消费或 Nest/Node 耦合）。
- **构建产物不再包含声明文件**（随 tsdown 迁移解决）：`dts: false` —— `types` 字段指向 `src`，`dist` 只留**双格式产物**（`.js` / `.cjs`），没有 `d.ts`、也没有 sourcemap。迁移前的 dts 插件会把 `*.test.ts` 的 `.d.ts` 一起产出（产物面比公开面大），现在这条限制消失。
- **`test` 脚本不构建，构建由 turbo 图保证**（`test` 脚本只跑 `vitest run`，本包 `turbo.json` 的 `test.dependsOn` 含同包 `build`）：其中一个门禁用真实 `import()` 加载 dist 产物（`__tests__/dist-exports.test.ts`），跳过构建会测到旧产物 / 缺产物 —— 判据是 `packages/platform-any/utils-core/turbo.json`。直接把 `pnpm run build` 写进 `test` 脚本会与并行读 dist 的 e2e 竞态，别再改回去。
- **同源候选已按判据重判**：`LRUMap<K, V>` 与 `extractJSON` / `isBufferWaitingForJSON`（还在 `apps/admin/src/components/Global/AI/utils/` 下）只有前端消费，且判据是纯度优先（D5）—— 它们依赖浏览器存储 / 运行时形态，**不进这里**（ADR 0017 当时写的是「可选择性放入」）。
- **S3 上收的三个纯函数**（2026-12）：`withErrorBoundary` / `list-filters` / `generateNonce` 从
  `apps/admin/src/utils/{error,table,security}/` 逐字迁入，admin 侧直连 `@walnut/utils/*`、原文件已删。
  `list-filters` 依赖的 UUID 判据是 S1 上收的 `@walnut/contract/id`，本包不再写第二份正则。

## 相关

- [架构地图 · 共享包体系](../../../apps/docs/src/zh-CN/content/monorepo/architecture.md)（依赖图 / 各包职责 / 消费方式）
- [架构待办事项](../../../apps/docs/src/zh-CN/content/monorepo/architecture-todo.md)（A6 server 死依赖决策）
- ADR：[0002 双模式消费](../../../apps/docs/src/zh-CN/content/adr/0002-dual-mode-consumption.md) ｜ [0005 JIT vs 构建](../../../apps/docs/src/zh-CN/content/adr/0005-jit-vs-build.md) ｜ [0013 Barrel 策略](../../../apps/docs/src/zh-CN/content/adr/0013-barrel-exports-policy.md) ｜ [0017 包重组](../../../apps/docs/src/zh-CN/content/adr/0017-package-reorganization.md)
- 相关包：[`@walnut/client`](../../platform-web/client/README.md) ｜ [`@walnut/types`](../types/README.md) ｜ [`@walnut/contract`](../contract/README.md) ｜ [`@walnut/vitest-config`](../../../tooling/vitest-config/README.md)
- 决策记录：批次 4 · D7（`@walnut/utils` 收缩到双端同源）+ D6（`@walnut/types` 归前端）｜ S3 · D5（纯度优先：平台无关纯函数进本包，纯但仅前端消费也不进 client）
