# ADR-0033: server 全面 ESM 迁移

**Date:** 2026-11-30
**Status:** Accepted

## Context

`apps/server` 是 Nest CLI 内部 monorepo（[ADR 0007](./0007-backend-libs-not-workspace.md)）。2026-11 之前它以 CJS 形态构建与运行：`apps/server/tsconfig.json` 是 `module: commonjs` + 默认的 `node10` 解析，SWC 产物是 `require` / `exports` 形态，`package.json` 没有 `type` 字段。三个前提在 2026-11 同时收紧：

1. **Nest 12 的核心包是 ESM-only。** `@nestjs/common` / `@nestjs/core` / `@nestjs/config` / `@nestjs/typeorm` 等在 12.x 里都是 `"type": "module"`，`exports` 只给 `./*.js`。CJS 服务之所以还能跑，靠的是 **Node 24 的 `require(esm)` 兼容通道** —— 那是过渡期的兜底，不是可以长期当作目标的形态：拿不到 ESM 的求值语义，且依赖升级 / 工具链收紧时它是先炸的那一环。
2. **TypeScript 7 移除 `node10` 解析与 `baseUrl`。** 后端组合根靠 `module: commonjs` 让 `moduleResolution` 落到默认 `node10`（迁移 Ledger 里一直记着「未显式声明 `moduleResolution`」）；TS7 之后这条路整条消失，`ignoreDeprecations: "6.0"` 只是在 6.0 外壳里续命。
3. **P0 拆出一颗生产雷。** `@walnut/contract` / `@walnut/utils` 的 `exports.import` 当时直指 `src/index.ts`：本地 workspace 符号链接能跑（Vite / Vitest / SWC 都做类型剥离），`pnpm deploy` 把包复制进镜像的 `node_modules` 后 Node 拒绝在 `node_modules` 里剥离类型（P0 实测 `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`），容器启动即失败。这颗雷是「源码条件与发布产物条件混用」的直接后果，也说明**双格式 dist 必须是真的**。

迁移按 P0 → P3 四批落地：P0 预置（双格式 dist、170 处 `import type`、lodash 子路径），P1 原子翻转（`type: module` + SWC ESM 发射 + 81 个清单外文件），P2 dev / watch 与运行面实测（含 OPAQUE ready 竞态收口），P3 部署面断言与真实部署实测。本篇记录最终形态、被否决的路径与遗留口径。

## Decision 1: 最终形态是 `type: module` + `esnext` / `bundler` + SWC `resolveFully`

四件事必须同批成立，缺一个就得到「一半 ESM」：

- `apps/server/package.json` 加 `"type": "module"` —— 决定 dist 下的 `.js` 被当 ESM 解析（`pnpm deploy` 会把它原样带进镜像）；
- `apps/server/tsconfig.json` 用 `module: esnext` + `moduleResolution: bundler` —— 与 `@walnut/tsconfig` 基线同一套模块语义，源码里的相对导入**不写** `.js`；
- SWC 的 `module: { type: 'es6', resolveFully: true }` **由 Nest CLI 自动注入**：ESM 项目且 tsconfig 的 `module` ≥ ES2015 时，CLI 的 `swcDefaultsFactory` 会给出这份选项，并把 `paths` 别名与无扩展名相对导入改写成带 `.js` 的完整 specifier（目录导入改写成 `/index.js`）；
- 三份 `infra/swc/*.swcrc` **不许写 `module` 段**：CLI 用 `deepMerge(swcOptions, swcrc)` 合并，`.swcrc` 里的 `module` 会覆盖掉自动注入的 `es6 + resolveFully`，产物回到 CJS 而 `type: module` 仍在 ⇒ 启动即 `exports is not defined`。`alias-table.drift.spec.ts` 对三份 swcrc 机械断言「没有顶层 `module`」（含塞回去的自测）。

同一批把 CJS 全局换成 ESM 形态：`__dirname` → `import.meta.dirname`（server 组合根、i18n、favicon、mailer 等处），因为 ESM 不再注入 `require` / `exports` / `__dirname` / `__filename`。

判据不是「配置里写了什么」，而是产物：`infra/scripts/verify-build-assets.ts` 在每次 `pnpm build` / `pnpm build:stage` 末尾断言 `package.json#type`、入口 ESM 语法（有 `import` / `export`、无 `require` / `module.exports`）、以及 dist 下相对 specifier 全部带 Node ESM 可解析扩展名（`public/**` 的静态资源除外）。

## Decision 2: 否决 `nodenext` —— bundler + resolveFully 把扩展名问题交给编译期

`module: nodenext` + `moduleResolution: nodenext`（Nest 12 官方模板形态）在本仓实测的代价：

- **相对导入逐处补 `.js`**：全仓口径 **2077 处**（server 源码、`libs/`、migrations / seed 的相对导入；Node ESM 不做扩展名推断，扩展名只能手写）；
- **augment 漂移 59 处**：`Express.User` 等声明合并面在 nodenext 解析下的类型口径变化（TS2339 ×55、TS7006 ×2、TS2322 ×1、TS2353 ×1）；
- 叠加 P0 已处理的 **170 × TS1272**（decorated signature 的 `import type`，见 Decision 3）。

而 `esnext` + `bundler` + SWC `resolveFully` 让「无扩展名相对导入」在**编译期**被改写成完整 specifier：源码保持 bundler 语义（与前端、packages 同一套写法，不看 `.js` 后缀），产物由 SWC 补齐。代价是类型检查器不再替产物把关 —— 这正是 Decision 1 那组产物断言存在的理由：**回归由产物断言守，不靠解析模式的严格性**。

否决不是「nodenext 不对」：如果这个仓哪天只产库、不产可执行产物，nodenext 才是更省心的选择。这里是「服务端产物 + 大量内部相对导入 + 装饰器」的组合，让手写 `.js` 的收益低于成本。

## Decision 3: 装饰器元数据是硬约束 —— 170 处定向 `import type`，且 ESLint 规则保持关闭

`emitDecoratorMetadata` + `isolatedModules` 下，装饰器签名里作为类型出现的类必须用 `import type` 引入：否则 ESM 的链接期会尝试解析一个「只在类型位置使用」的运行时绑定 —— CJS 时代它被 `undefined` 兜底掩盖，ESM 下是**链接期炸弹**（`SyntaxError` / `TypeError`，不是类型错误）。P0 按 TS1272 名单**定向**改了 **170 处 / 75 文件 / 45 个符号**，并用 AST diff 对照 HEAD 证明恰好只动这份名单。

安全规则（改 import 前的判据，不是风格偏好）：

- **class DTO**、**DI Service**、**ThrottlerStorage** / **Reflector** / **ModuleRef** 等被装饰器元数据或 DI token 引用的类，保持**值导入**；
- 只有「编译器能证明它只出现在类型位置」的符号才改成 `import type`；拿不准就别改 —— 症状是启动期 DI 报「Nest can't resolve dependencies」，而不是 `tsc` 报错。

`ts/consistent-type-imports` 因此**维持关闭**（`tooling/eslint-config/nest.ts`）：该规则的 autofix 会把「只在构造器签名里充当类型」的 DI 类改成 `import type`，而 `emitDecoratorMetadata` 依赖那个值引用生成 `design:paramtypes`；import 一被擦除，DI 要到启动时才炸。ESLint 没有「保留规则、只关 fix」的开关，且 `lint-staged` 的 `eslint --fix` 是不可控入口 —— 整条降级比赌「配置永远这么写」安全。复盘条件写在规则旁：装饰器元数据纪律与 lint 边界合并后再议。

## Decision 4: CJS 依赖的互操作口径（四类，各自有机械判据）

ESM 化后仍在 CJS 形态的第三方依赖，按下面的口径接入；**不要**在业务代码里各写一套：

1. **lodash 走方法子路径**：`import isNil from 'lodash/isNil.js'`（带 `.js`）。lodash 没有 `exports` 字段，Node ESM 不补扩展名，`lodash/isNil` 会 `ERR_MODULE_NOT_FOUND`；具名导入 `import { isNil } from 'lodash'` 在 CJS 互操作下拿到的是命名空间的属性，既触发 `ts/unbound-method`，也不保证静态分析可见。
2. **dayjs 插件补 `.js`**：`import utc from 'dayjs/plugin/utc.js'`（×2，`libs/utils/src/dayjs.ts`）。dayjs 本体是 CJS，默认导入在 ESM 下按 CJS 默认导出处理，无需额外 shim。
3. **阿里云 SDK 的 CJS 默认导出**：它们是 tsc 编译的 CJS（`exports.default = Client`）。Node ESM 的 default 导入拿到的是整个 `module.exports`（真正的类在 `.default` 上），而 Vite / Vitest / SWC 的互操作会先按 `__esModule` 解一层 —— 两种形态用 `libs/utils/src/cjs-interop.ts` 的 `cjsDefault()` 收敛（只解一层；递归解包会误伤「模块本来就导出名为 `default` 的值」）。两处消费（STS / 短信）各自 `cjsDefault<typeof Module>(Module)`，单测覆盖「命名空间 / 已解包 / 无 default / 嵌套一层」四种形态。
4. **只作类型消费的运行时包**：bull 的 `Queue` / `Job` 只在类型位置出现，按 `import type` 引入（`libs/queue`、`libs/mailer`、`app-domain/error`）；SWC 按用法擦除，产物里不留对 CJS 包的运行时绑定。

另有一条**运行时初始化**约束：`@serenity-kit/opaque` 的 wasm 初始化是模块顶层的 `ready` Promise，CJS 时代服务端从未 `await` 过它，协议可用性靠「模块加载到首个请求」的时间差。ESM 的模块求值时机更早、也更不可预测 ⇒ 在 `AuthOpaqueCoreService.onModuleInit` 里显式 `await opaque.ready`（幂等 Promise），把「就绪」变成启动契约而不是运气（P2 补了两条行为级单测：就绪接缝恰好调用一次、`onModuleInit` 返回的 Promise 在 ready 兑现前不 resolve）。

**P1 的清单外 81 文件（ESM 化的典型雷区清单）**：翻转之后启动链上仍有 81 个文件需要「只动导入行 / 最小互操作」，它们不归任何一条配置决策，但缺一条就启动失败：

| 类别                                    | 数量 | 症状                                                               |
| --------------------------------------- | ---- | ------------------------------------------------------------------ |
| lodash 子路径补 `.js`                   | ×92  | `ERR_MODULE_NOT_FOUND`（lodash 无 `exports`，Node 不补扩展名）     |
| dayjs 插件补 `.js`                      | ×2   | 同上                                                               |
| `cache.dto` 的 `Dayjs` 改 `import type` | ×1   | ESM 链接期解析一个只在类型位置的绑定（CJS 下被 `typeof` 兜底掩盖） |
| 阿里云 SDK CJS 默认导出 shim            | ×2   | 构造函数 `undefined`，或拿到模块命名空间而不是类                   |

判据：这四类都不是「类型洁癖」，而是**运行时错误**。将来新增同类依赖时先按这张表自检，再谈写法风格。

## Decision 5: contract / utils 双格式 dist 与部署面断言

`@walnut/contract` / `@walnut/utils` 的 `exports` 收敛为**四条件**（`source` / `types` 仍指 `src`，`import` → `dist/*.js`，`require` → `dist/*.cjs`，`default` → CJS）：ESM 是**真产物**而不是指回 TS 源码 —— 后者在 `pnpm deploy` 进 `node_modules` 后必炸（Context 第 3 条）。tsdown 在 `type: module` 的包里默认给 ESM 用 `.mjs`，这里显式 `outExtensions` 钉成 `.js` / `.cjs` 与手写 `exports` 逐字一致；产物**不开 minify**（压缩后的 re-export 对 cjs-module-lexer 不可见，ESM 侧具名导入会静默丢失）。

双格式的消费面因此是明确的：

| 消费方                                        | 条件                             | 产物         |
| --------------------------------------------- | -------------------------------- | ------------ |
| `apps/server`（`type: module`）               | `import`                         | `dist/*.js`  |
| `apps/admin` / `@walnut/client`（Vite）       | `source`                         | `src/*.ts`   |
| `apps/e2e` 的 `lib/protocol`（Node 原生执行） | `require`                        | `dist/*.cjs` |
| Vitest（server 的测试图）                     | `source`（显式排在 `import` 前） | `src/*.ts`   |

`verify-deploy-stage.ts`（P3）把 P0 那颗雷的**部署面**变成五条回归断言，接在 `pnpm deploy` 之后（`pnpm walnut deploy:verify-stage <stageDir>`）：

| #   | 断言                                                                        | 不守会怎样                                                            |
| --- | --------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| 1   | stage 根的 `package.json#type === "module"`                                 | pnpm deploy 没把 type 带进镜像 ⇒ 启动即 `Cannot use import statement` |
| 2   | `node_modules/@walnut/contract` 与 `@walnut/utils` 的 ESM dist 存在         | workspace 包只带源码 / 只带 CJS ⇒ 运行期解析失败                      |
| 3   | stage 内 `import.meta.resolve('@walnut/contract')` 以 `/dist/index.js` 结尾 | 解析到 `src/index.ts` = P0 雷的回归（`node_modules` 里不做类型剥离）  |
| 4   | `node --check dist/apps/api/src/main.js`                                    | 入口有语法错 / 按 CJS 解析 ESM ⇒ 镜像启动即挂                         |
| 5   | 入口没有未改写的 `@walnut-server/*` / `@/*` 别名                            | SWC 漏注入 paths ⇒ 启动时才 `MODULE_NOT_FOUND`                        |

退出码沿用仓库四态口径（2 = 前置未满足，3 = 未验证，1 = 查出违规），并在 WSL 的真实 staging 上实测通过（含「缺 stage 目录 ⇒ 2」的负对照）。Dockerfile / compose **零改动**：`type: module` 由 `pnpm deploy` 原样带进 stage 根，Node 按最近的 `package.json` 把 `.js` 当 ESM 解析。

## Decision 6: P2 实测订正了两条既有假设

两条都写进这里，避免后来者再按旧假设改配置：

1. **Nest CLI 12 的 watch 覆盖全部 filenames。** ADR 0032 写的「watch 只盯 `filenames[0]`」与实测不符：在 `libs` 下新增 / 修改 / 删除文件，四种情况都触发了重编译 + 自动重启（dev 下 `apps/api/src` 与 `libs` 两面都验过）。`apps/api/src` 放首位仍是约定（dev 的主入口），但「必须首位，否则 libs 不 watch」的因果**不成立**。
2. **Keyv 双实例的类身份问题没有演变成故障。** ESM 化前担心「`@keyv/redis` 被装成两份 ⇒ `Keyv` 类身份不同 ⇒ `instanceof` 判断失效」。P2 实测：两个副本的类身份**仍在**，但 cache-manager 12 改成 duck typing（按方法形状判断）后，dev 下 Redis 缓存读写实测正常 —— **担心的故障不发生**，不为它加 shim。

## Alternatives considered

- **`module: nodenext` + `moduleResolution: nodenext`** —— 否决，见 Decision 2：2077 处 `.js` + 59 处 augment 漂移，而 `bundler` + SWC `resolveFully` 在编译期解决同一问题，代价是产物要自己断言。
- **维持 CJS + Node 24 的 `require(esm)`** —— 可行但欠账：Nest 12 是 ESM-only，`require(esm)` 是兜底通道；同时 `module: commonjs` 的 `moduleResolution` 默认 `node10` 在 TS7 会消失，拖到那时再改要连带处理同一批 2077 处扩展名。
- **用 TypeScript Project References 组织 server 内部 lib 的模块边界** —— SWC 不读 `references`，构建与类型检查会变成两套解析（[ADR 0010](./0010-no-ts-project-references.md) 已否决 references 本身，这里再确认它对 ESM 迁移不构成替代方案）。
- **半翻转：只改 Nest 依赖到 ESM、产物保持 CJS（或反之）** —— `type: module` 与 CJS 产物的组合启动即炸；`type` 不写而依赖 ESM-only 则继续吃 `require(esm)` 的隐性约束。两种半翻转都比整批翻转更难回滚。

## Consequences

- **量**：P0–P3 合计约 **11.5–16 人日**（P0 预置 → P1 翻转 → P2 实测 → P3 部署面）。其中真正难的是**一次性面**（`import type` 定向改造、lodash 子路径、双格式 dist），后续维护面很小。
- **否决记录**：`nodenext` 的 **2077 处 `.js`** 是这次迁移最贵的备选学费 —— 记在这里不是因为它错，而是因为「将来某个批次想用 nodenext 收尾」时必须先回答：产物断言与 SWC 的 `resolveFully` 是否已经被移除。两条同时不在时才轮到重新评估。
- **migrations 走 Node 原生剥离**：TypeORM CLI 的 `-d ./apps/cli/src/data-source.cli.ts` 由 Node 24 直接执行（仓库禁 `tsx`，[ADR 0019](./0019-tsconfig-presets-and-no-mjs.md)），所以 `data-source.cli.ts` 只允许可擦除语法（无 `enum` / 参数属性 / 装饰器 / `namespace`），也不经 Nest DI 与 dotenvx 的运行时注入 —— 它自己用 `node:fs` 解析 `env-local/.env.<NODE_ENV>`。P3 在真实重建库上验证了全部迁移（ESM / Node 24 下）与 seed 双跑对拍逐行一致。
- **部署流程多一道断言**：`pnpm deploy` 之后跑 `deploy:verify-stage`，把「stage 产物形状」钉在部署面上；配置改错在这里红，而不是到容器启动才炸。
- **ESLint 的 `ts/consistent-type-imports` 永久关闭**（在装饰器元数据纪律变更前）：它现在是**显式**的取舍，不是疏忽。
- **文档面的判据**：`apps/server/AGENTS.md` 的产物「六判据」、`apps/server/infra/README.md` 的「路径映射 / 构建输入 / ESM 排障」、`monorepo/typescript.md` 的 server 形态，都以本篇为真源。

## Related

- [ADR 0002](./0002-dual-mode-consumption.md) — 双模式消费（本篇把后端侧从 `require` 条件推进到 `import` 条件）
- [ADR 0007](./0007-backend-libs-not-workspace.md) — 后端 lib 保留为 Nest CLI 内部 monorepo
- [ADR 0012](./0012-toolchain-divergence.md) — 前后端工具链分歧（CJS / ESM 分歧已被本篇消除，剩余差异是装饰器 / 发射约束）
- [ADR 0019](./0019-tsconfig-presets-and-no-mjs.md) — 共享 tsconfig 预设与「无 `.mjs`」约束
- [ADR 0032](./0032-backend-tsconfig-single-source-and-build-assertions.md) — 后端 tsconfig 单真源与产物断言
- [`monorepo/typescript.md`](/content/monorepo/typescript) — tsconfig 拓扑
- [`apps/server/infra/README.md`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/server/infra/README.md) — 产物目录 / strip root / 路径映射 / ESM 排障
