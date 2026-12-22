# ADR-0032: 后端 tsconfig 单真源与产物断言

**Date:** 2026-11-29
**Status:** Accepted

> **后续（ADR 0033）**：Decision 5 的 `nodenext` 评估已结案 —— [ADR 0033](./0033-server-esm-migration.md)
> Decision 2 否决 `nodenext`，最终形态为 `type: module` + `esnext` / `bundler` + SWC `resolveFully`
> （「方向不变、落地形态不同」）。本篇其余 tsconfig 单真源 / 产物断言结论继续有效。

## Context

`apps/server` 是 Nest CLI 内部 monorepo（[ADR 0007](./0007-backend-libs-not-workspace.md)），
内部 lib 靠 tsconfig `paths` 解析，由 SWC 转译。2026-11 的配置审计发现同一件事被抄了多份：

- **`paths` 三份镜像**：根 `tsconfig.json` 的 `compilerOptions.paths` 是真源，三份
  `infra/swc/{dev,prod,stage}.swcrc` 各手抄一份 `jsc.baseUrl` + `jsc.paths`（10.1.16 时代
  Nest CLI 不注入 paths 的 workaround）；
- **32 份零消费者的 lib tsconfig**：`libs/*/tsconfig.lib.json` 只被三份 `infra/nest/*.json` 的
  library project 块引用，而本仓的构建命令只有 `nest build api` / `nest build worker` /
  `openapi:export` 里的 `nest build cli` —— 从没有 `nest build <lib>`；
- **96 个 library project 块**（32 × 3 份 nest 配置）；
- **33/34 行手抄 include**：三份 `apps/<app>/tsconfig.app.json` 逐 lib 列 `../../libs/<x>/src`

这些镜像互不联动，且**互相掩盖错误**：Nest CLI 12 的 SWC builder 先把 tsconfig 的 `paths`
注入 `swcOptions`（`lib/swc-defaults.js`），再用 `deepMerge(swcOptions, swcrc)` 合并 `.swcrc`。
实测把三份 swcrc 里同一个别名键改错、或只改坏根 tsconfig 的一份，构建仍然全绿（另一份表兜住了）。

另一个独立问题：TypeScript 7 把 `rootDir` 的默认值改为 tsconfig 所在目录。`apps/api` 的
tsconfig 覆盖 `apps/api/src` 与 `libs/*/src`，直接 `tsrs -p apps/api/tsconfig.app.json` 报 3 条
TS6059（迁移 Ledger D21 的既有形态）；日常门禁走根 tsconfig、构建走 SWC，所以一直没暴露。

## Decision 1: tsconfig `paths` 是别名的唯一真源，SWC 配置不再镜像

`apps/server/tsconfig.json` 的 `compilerOptions.paths` 保持 NestJS 官方标准形态（`@/*` +
每个 lib 两个键）。三份 `infra/swc/*.swcrc` 删除 `jsc.baseUrl` 与 `jsc.paths`，只保留 SWC
自己的真实选项（parser / transform / target / keepClassNames / minify / sourceMaps）。

Nest CLI 12 已把 tsconfig 的 `paths` 与 `pathsBasePath` 自动注入
（`swcDefaultsFactory` → `baseUrl` + `paths`），`.swcrc` 里再写一份没有消费者；保留它反而
让两份表互相屏蔽错误。守护面：`alias-table.drift.spec.ts` 对账 tsconfig ↔ 磁盘，并断言三份
swcrc 不允许再出现 `jsc.paths` / `jsc.baseUrl`。

## Decision 2: filenames / include 折叠为通配，删除零消费者的 lib tsconfig 与 library projects

- 三份 `infra/nest/*.json` 的 `compilerOptions.builder.options.filenames` 从 35 条折叠为 4 条：
  `apps/api/src`（首位 = dev 主入口的约定）、`apps/cli/src`、`apps/worker/src`、`libs`（目录递归，
  `libs/**/*.spec.ts` 仍被 tsconfig 的 exclude 挡掉）。
- 三份 `apps/<app>/tsconfig.app.json` 的 include 折叠为 `src/**/*` + `../../apps/api/src/**/*`
  （cli / worker 复用 api）+ `../../libs/*/src/**/*`。
- 删除 `tsconfig.lib.base.json` 与全部 `libs/*/tsconfig.lib.json`；三份 nest 配置的 `projects`
  只保留 api / cli / worker 三个 application 块。

> **2026-11-30 订正（ADR 0033 / P2 实测）**：本条原文写「`apps/api/src` **必须首位** —— Nest 的
> watch 只盯 `filenames[0]`」。P2 实测 **Nest CLI 12 的 watch 覆盖全部 filenames**：在 `libs` 下
> 新增 / 修改 / 删除文件都会触发重编译 + 自动重启。首位仍然保留（dev 的主入口写在最前更清楚），
> 但「不在首位就不 watch libs」的因果不成立，别按旧说法解释或改配置。

判据不是「行数少了」，而是**消费者为零**：lib tsconfig 只服务于 `nest build <lib>`，该命令在
仓库脚本与 CI 里都不存在。新增 lib 的注册面因此从 7 处收缩为 3 处（根 `paths` 2 键、ESLint
分层名单、drift spec 的分层矩阵），脚手架与守卫同步收缩。

## Decision 3: app tsconfig 显式 `rootDir: "../../"`，资产 strip root 保持 `apps/server`

`apps/api/tsconfig.app.json` 补 `"rootDir": "../../"`（cli / worker 已有），把「TS 程序根」与
SWC 产物布局（`dist/apps/api/src/...`、`dist/libs/*/src/...`）对齐。直接
`tsrs -p apps/api/tsconfig.app.json --noEmit` 从 3 条 TS6059 变为 0 诊断，per-app 独立检查
的形态从此可用。Nest assets manager 的 strip root（effective rootDir）仍等价
`apps/server/`，`dist` 里不会出现 `apps/server/...` 嵌套目录 —— 由构建末尾的产物断言机械核对。

## Decision 4: 产物级断言取代配置镜像，作为这套形态的验收判据

`infra/scripts/verify-build-assets.ts` 在原有静态资产清单之外增加三类断言（挂在
`pnpm build` / `pnpm build:stage` 的尾巴上）：

1. 遍历 `dist/**/*.js`（跳过 node_modules），不允许残留未改写的编译期别名 —— `require('@walnut-server/…')` /
   `require('@/…')` 与 `from '@walnut-server/…'` / `from '@/…'` 两种形态都拦（minify 后是
   `from"…"`，正则按无空格形态匹配）；别名漏注入时构建不再「静默成功」；
2. 从根 tsconfig paths 推出 lib 清单，逐个断言 `dist/libs/<name>/src/index.js` 落盘
   （不另手抄 lib 名单）；
3. 断言默认构建的两个入口 `dist/apps/api/src/main.js`、`dist/apps/worker/src/main.js` 存在
   （cli 不在默认构建内：`nest build api` 用 exclude 挡掉 `apps/cli/**`，只在 `openapi:export`
   单独产出）。

> **2026-11-30 口径更新（ADR 0033 / P1）**：产物断言已从「CJS 形态的 require 残留」扩到 **ESM
> 三判据** —— `package.json#type` 必须是 `module`、dist 下相对 specifier 必须带 Node ESM 可解析
> 扩展名（跳过 `public/**`）、入口必须是 ESM 语法（有 `import` / `export`、无 `require` /
> `module.exports`）。别名那条仍按两种写法都拦。判据的**性质**不变：配置改错的症状由产物级断言
> 在构建末尾变红，而不是到运行期才 `MODULE_NOT_FOUND` / `exports is not defined`。

造红自测（2026-11-29）：临时从根 tsconfig 与 prod.swcrc **同时**删掉
`@walnut-server/config` 两个键后重建，断言列出 12 个残留别名的产物文件、构建 exit 1；恢复后
重建 exit 0。

## Decision 5: `module: nodenext` 本轮不采用（评估后回退，单独立项）

官方 Nest 12 模板已用 `module: nodenext` + `moduleResolution: nodenext` +
`resolvePackageJsonExports: true`（package 无 `type: module` 时仍输出 CJS）。本仓实测该组合
在 server 上产生 **260 条诊断**，远超「受影响面 ≤20 处」的接受阈值：

- 170 × TS1272（decorated signature 里的类型必须 `import type`，`isolatedModules` +
  `emitDecoratorMetadata` 下强制）；
- 31 × TS2835（`@walnut/contract` 的源码是 ESM，相对导入需要 `.js` 扩展名）；
- 55 × TS2339 / 2 × TS7006 / 1 × TS2322 / 1 × TS2353（`Express.User` 等 augment 在 nodenext
  解析下的类型面漂移）。

回退为 `module: commonjs`（moduleResolution 仍是 node10）。这不是「nodenext 不对」，而是
一次需要逐文件 `import type` 化 + 契约包导入面治理的独立迁移；混在本轮会把「配置折叠」的
可回滚性弄丢。

> **2026-11-30 状态（已由 [ADR 0033](./0033-server-esm-migration.md) 推进）**：本决策「本轮不
> 采用」的后续批次已经落地，但**最终形态不是 nodenext** —— 是 `type: module` +
> `module: esnext` + `moduleResolution: bundler` + SWC 的 `module: { type: 'es6', resolveFully: true }`。
> 这里列出的 260 条诊断仍是那次评估的原始读数：`170 × TS1272` 在 P0 按名单定向处理（`import type`），
> `31 × TS2835` 由 bundler + `resolveFully` 在编译期消解（nodenext 的替代路径要手写 **2077 处**
> `.js`，见 ADR 0033 Decision 2），augment 漂移一类在 bundler 解析 + `type: module` 的形态下
> 类型检查 0 诊断（P1 / P2 实测）。nodenext 本身仍未被采纳。

## Alternatives considered

- **保留 swcrc 的 paths 镜像，只删其余手抄面** —— 否决：镜像没有消费者，且实测会掩盖另一份表
  的错误；产物断言已经能拦住别名漏注入，不需要第二张表。
- **保留 lib tsconfig 与 library projects** —— 否决：`nest build <lib>` 在仓库里没有调用点；
  32 份配置和 96 个 project 块是纯维护负担，删掉不影响任何构建命令。
- **让 api 的 rootDir 继续隐式推断** —— 否决：TS7 的默认值变成 tsconfig 目录，per-app 独立
  类型检查（`tsrs -p`）直接 TS6059；显式写 `../../` 与 cli / worker 对齐，且 strip root 等价。
- **本轮就上 `module: nodenext`** —— 回退（见 Decision 5），不是否决：260 条诊断需要独立批次
  逐项治理，混入配置折叠无法单独回滚。

## Consequences

- 新增后端 lib 只需改三处：根 `paths` 两个键、ESLint 分层名单、drift spec 的分层矩阵；
  `pnpm walnut scaffold:lib` 一键完成，`lib-registration.drift.spec.ts` 机械守。
- 构建期多了一道 1 秒级的产物扫描：别名未改写、lib 入口缺失、静态资产错位都会在 CI 的
  `build` 步骤红，而不是到运行期 MODULE_NOT_FOUND / ENOENT。
- `nest build <lib>` 不再可用（本来也没人用）。需要单独构建某个 lib 时，用 `nest build api`
  的全量产物或临时加回 project 块 —— 先问「谁消费这个产物」。
- `module: nodenext` 迁移作为独立事项跟进：受影响面与诊断分类已固化在本篇 Decision 5，
  开工时先处理 `@walnut/contract` 的 ESM 相对导入与 decorated signature 的 `import type`。
  **2026-11-30 结案**：该事项已由 [ADR 0033](./0033-server-esm-migration.md) 以另一条路径
  （`type: module` + `esnext` / `bundler` + SWC `resolveFully`）完成；nodenext 仍不是本仓的形态。
- 迁移 Ledger D21（per-app tsconfig 的 rootDir 形态）解除：`tsrs -p apps/api/tsconfig.app.json
  --noEmit` 0 诊断。

## Related

- [ADR 0007](./0007-backend-libs-not-workspace.md) — 后端 lib 保留为 Nest CLI 内部 monorepo
- [ADR 0012](./0012-toolchain-divergence.md) — 前后端工具链分歧（server 不 extends 预设）
- [ADR 0022](./0022-backend-lib-layering-and-composition-roots.md) — 后端 lib 分层与组合根
- [ADR 0033](./0033-server-esm-migration.md) — server 全面 ESM 迁移（推进本篇 Decision 5）
- [`monorepo/typescript.md`](/content/monorepo/typescript) — tsconfig 拓扑
- [`apps/server/infra/README.md`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/server/infra/README.md) — 产物目录 / strip root / 路径映射
