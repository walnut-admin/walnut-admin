---
docType: reference
owner: monorepo
stability: iterating
stabilityReason: TypeScript 配置随工具链迁移演进，页内含轮次与日期注记，待收口后转稳定
---

# TypeScript 配置

## 概述

Walnut Admin 是一个**异构工具链**的全栈 monorepo——前端用 ESM + Vite + `moduleResolution: "bundler"`，后端用 ESM（`type: module`）+ NestJS CLI + SWC。两端的**模块系统已统一**（[ADR 0033](../adr/0033-server-esm-migration.md)），差异只剩「谁构建、产物长什么样、要不要装饰器元数据」。TypeScript 的配置策略还要区分**代码由谁执行**：被 Node 原生剥离类型执行的（bin / 构建脚本 / 配置）、被 Vite 编译的（浏览器 + Vue）、以及只有工具自己加载的（纯 JSON 预设）。

## 我们做了什么

### 1. 共享预设包 `@walnut/tsconfig`（2026-09-23 提取）

共享 tsconfig 从「根目录一份 `tsconfig.base.json`」改为**独立的预设包** [`tooling/tsconfig/`](https://github.com/walnut-admin/walnut-admin/tree/main/tooling/tsconfig)（包名 `@walnut/tsconfig`，纯 JSON、无源码）。三个预设**按运行环境**分，不按「项目 / 库」分：

| 预设                                                                                             | 面向环境                               | 内容                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------------ | -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`base.json`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/tsconfig/base.json) | 环境无关基线                           | `target: ESNext`、`module/moduleResolution: ESNext/bundler`、`strict`、`isolatedModules`、`verbatimModuleSyntax`、`noEmit`、`allowImportingTsExtensions`、`skipLibCheck`……`lib` 只有 `ESNext`（**不含 DOM**），且不含 `jsx` / `jsxImportSource` / `types` / `erasableSyntaxOnly` |
| [`ts.json`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/tsconfig/ts.json)     | Node / 纯逻辑 / 工具链 / 无 DOM 运行时 | `extends base` + **`erasableSyntaxOnly: true`**（由 Node 原生剥离类型执行的源码不许 `enum` / 非 ambient `namespace` / 构造函数参数属性）；小程序这类无 DOM 运行时也继承它（源码同样遵守 erasable 约束）                                                                          |
| [`vue.json`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/tsconfig/vue.json)   | 浏览器 + Vue                           | `extends base` + `lib: ["DOM", "ESNext", "DOM.Iterable"]` + `jsx: "preserve"` + `jsxImportSource: "vue"`                                                                                                                                                                         |

消费者不再写不同深度的 `../../../tsconfig.base.json`，而是**按包名继承**，并在 `devDependencies` 里声明 `@walnut/tsconfig: workspace:*`：

```jsonc
// 任意消费者包
{ "extends": "@walnut/tsconfig/vue.json" }
```

| 继承的预设     | 消费者                                                                                                                                                                             | 为什么是它                                                                                                                                                                                                                                    |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vue.json`     | `apps/admin`、`apps/docs`、`apps/mobile-app`、`packages/platform-web/{client,hoc}`、`packages/platform-web/ui/*`、`packages/generated/api-types`                                   | 由 Vite / vue-tsc 编译，需要 DOM + Vue JSX（api-types 只需要与 admin 相同的 `DOM` 面，本身不写 JSX）                                                                                                                                          |
| `ts.json`      | `packages/platform-any/{contract,http,types,utils-core}`、`packages/platform-any/sdk/*`（`sdk/sign`）、`apps/miniapp`、`@walnut/scripts`、`@walnut/release`、`@walnut/vite-config` | 「Node / 纯逻辑 / 工具链」环境；其中 `@walnut/contract` 的 `packages/platform-any/contract/scripts/build-barrel.ts`、两个工具链包的 bin 与 `@walnut/vite-config` 被 Vite 配置加载链路 import 的源码都由 Node 原生执行，必须只写「可擦除语法」 |
| `base.json`    | 仓库根 `tsconfig.json`、`@walnut/eslint-config`、`@walnut/commitlint-config`、`@walnut/vitest-config`                                                                              | 这些文件由 ESLint（经 jiti）/ commitlint 的 TS loader / Vitest 的 esbuild 加载，**不是** Node 原生执行 ⇒ 不需要 `erasableSyntaxOnly`                                                                                                          |
| 不继承任何预设 | `apps/server`                                                                                                                                                                      | 见第 3 节                                                                                                                                                                                                                                     |

预设包本身没有可检查的 TS 源码，所以它的 `types:check` 只是一句 `echo`（`tooling/tsconfig/package.json`）；而 `@walnut/eslint-config` 的预设是**真 TS 源码**，`types:check` 是真正的 `tsrs --noEmit`。

### 2. 前端包 extends `vue.json`

`apps/admin`、`apps/docs`、`packages/platform-web/*` 直接 extends `@walnut/tsconfig/vue.json`，仅声明自己的 `include`/`paths`：

```jsonc
// apps/admin/tsconfig.json
{
  "extends": "@walnut/tsconfig/vue.json",
  "compilerOptions": {
    "paths": { "@/*": ["./src/*"] },
  },
}
```

### 2.1 DOM lib 只在 `vue.json` 里（2026-08-08 下沉，2026-09-23 随提取落位）

基线（`base.json`）只保留 `lib: ["ESNext"]`——`DOM`/`DOM.Iterable` 由真正运行在浏览器的 `vue.json` 提供（`apps/admin`、`apps/docs`、`packages/platform-web/*`）。`platform-any` 的 `contract`/`types`/`utils-core` 与 SDK 目录组（`sdk/sign`）继承 `ts.json`，**看不到** `window`/`document` 等 DOM 全局，杜绝「平台无关包写出浏览器专用代码」的假阴性。

> 原先根 `tsconfig.base.json` 把 `jsx: "preserve"` + `jsxImportSource: "vue"` 放进了基线，于是纯逻辑包也悄悄拿到了 Vue JSX 支持——同一个假阴性。提取时把 `jsx` / `jsxImportSource` / `types` / `erasableSyntaxOnly` 全部挪出基线（`lib` 收紧为只有 `ESNext`），JSX 只在 `vue.json` 里出现。

### 3. 后端不 extends 任何预设（但模块语义已与基线一致）

`apps/server/tsconfig.json` 是**完全独立**的——不 extends 任何 `@walnut/tsconfig` 预设（`tsconfig.base.json` 已删除，其位置由 `base.json` 取代）。2026-11 的 ESM 迁移（[ADR 0033](../adr/0033-server-esm-migration.md)）之后，`module` / `moduleResolution` 与基线**同值**（`esnext` + `bundler`），CJS/ESM 分歧消失；仍然自包含的理由是**装饰器 / 发射 / 内部别名**三组约束——它们必须在组合根上显式可见（`rootDir` 与 assets 的 strip root 联动、`paths` 是内部 lib 的唯一真源、`emitDecoratorMetadata` 的开关直接决定 DI 行为）：

| 选项                     | `base.json`（前端/基线） | server（2026-11 起）                                                                                          |
| ------------------------ | ------------------------ | ------------------------------------------------------------------------------------------------------------- |
| `module`                 | `ESNext`                 | `esnext`（同值）                                                                                              |
| `moduleResolution`       | `bundler`                | `bundler`（同值；原为默认 `node10`）                                                                          |
| `target`                 | `ESNext`                 | `es2022`                                                                                                      |
| `experimentalDecorators` | —                        | `true`（NestJS 必需）                                                                                         |
| `emitDecoratorMetadata`  | —                        | `true`（NestJS 必需）                                                                                         |
| `noEmit`                 | `true`                   | `false`（SWC 需要 `.js` 产物）                                                                                |
| `verbatimModuleSyntax`   | `true`                   | 未设置（ESM 翻转后已无 CJS 冲突；同类约束由 `isolatedModules` + `import type` 纪律承担，ADR 0033 Decision 3） |
| `erasableSyntaxOnly`     | `true`（`ts.json`）      | 未设置（SWC 处理装饰器与发射）                                                                                |

> **2026-11-29 配置收敛（ADR 0032）**：后端 tsconfig 现在是**单真源**形态。
> `@walnut-server/*` 别名的唯一登记处是 `apps/server/tsconfig.json` 的 `compilerOptions.paths` ——
> Nest CLI 12 的 SWC builder 会把 `paths` + `pathsBasePath` 自动注入 `swcOptions`
> （`swc-defaults.js`），所以三份 `infra/swc/*.swcrc` 里手抄的 `jsc.paths` / `jsc.baseUrl`
> 已全部删除（保留 parser / transform / target / minify 等真实选项）。三份 nest 配置的
> `filenames` 折叠为 4 条（`apps/api/src` 为首位约定；再加 `apps/cli/src`、`apps/worker/src`、
> `libs` 通配 —— P2 实测 watch 覆盖全部四条，见 ADR 0033 Decision 6），三份 app tsconfig 的
> include 折叠为 `src/**/*` + `../../libs/*/src/**/*`；32 份零消费者的
> `libs/*/tsconfig.lib.json` 与三份 nest 配置里的 96 个 library project 块删除（仓库里没有
> `nest build <lib>` 的调用点）。`apps/api/tsconfig.app.json` 显式 `rootDir: "../../"`，
> `tsrs -p apps/api/tsconfig.app.json --noEmit` 从 3 条 TS6059 变为 0 诊断（迁移 Ledger D21
> 解除）。构建末尾 `infra/scripts/verify-build-assets.ts` 断言产物里没有未改写的
> `@walnut-server/…` / `@/…` 导入、每个 lib 的 `dist/libs/<name>/src/index.js` 与 api / worker
> 入口都在。
>
> **2026-11-30 ESM 翻转（ADR 0033）**：`module` 从 `commonjs` 改成 `esnext`、
> `moduleResolution` 从默认 `node10` 改成显式 `bundler`，`apps/server/package.json` 加
> `"type": "module"`。扩展名不由人写：Nest CLI 12 在 ESM 项目里自动给 SWC
> `module: { type: 'es6', resolveFully: true }`，把相对导入补成完整 specifier；`.swcrc` 一旦
> 写 `module` 会 deepMerge 覆盖它（`alias-table.drift.spec.ts` 机械拦）。产物门禁从「别名
> 残留」扩到 **ESM 三判据**：`package.json#type === module`、dist 下相对 specifier 带 Node ESM
> 可解析扩展名、入口是 ESM 语法。`nodenext` 仍然否决：替代路径要手写 2077 处 `.js` +
> 59 处 augment 漂移（ADR 0033 Decision 2）。
>
> 2026-08-08 收紧：后端启用 `strict: true`（仅保留 `strictPropertyInitialization: false`——NestJS
> 依赖注入属性由构造器装饰器初始化）。全仓 `tsc --noEmit` 零错误通过，含
> `noImplicitAny`/`strictBindCallApply`/`strictFunctionTypes`。
>
> 2026-11-29 再收紧（严格旗沿组合根逐旗推进，全部真修零豁免，见迁移 Ledger A26 / D19–D20——
> D21 的 rootDir 形态已随 ADR 0032 解除）：`noImplicitOverride` / `noImplicitReturns` / `noFallthroughCasesInSwitch` / `allowUnreachableCode: false` / `noUnusedLocals` / `noUnusedParameters` / `isolatedModules`（SWC 逐文件形态的对齐约束）。`strictPropertyInitialization: false` 是唯一刻意保留项。同日 `noUncheckedIndexedAccess` 全仓启用（预设 `base.json` 一处 + server 组合根一处），packages / server / admin 约 990 处索引访问全部真修。

### 4. 不用 TypeScript Project References

[ADR-0010](/content/adr/0010-no-ts-project-references.md) 明确否决了 Project References。

原因：

- 异构工具链不兼容（bundler vs node 模块解析）
- Vite/VitePress 不读 `references` 字段
- 后端有自己的 tsconfig，不参与交叉引用
- Turbo 的 `dependsOn: ["^build"]` 已解决构建顺序问题，不需要 TS 层面的引用

### 5. 类型检查作为独立任务

| 任务     | 前端                           | 后端                                                                     |
| -------- | ------------------------------ | ------------------------------------------------------------------------ |
| 类型检查 | `vue-tsc --noEmit`（TNB 引擎） | `oxlint --type-check --quiet`（类型感知 lint + 类型检查合跑，tsrs 后端） |
| 构建     | `vite build`（不做类型检查）   | `nest build`（SWC 编译）                                                 |

2026-11-28 起 `types:check` 的检查器已整批转正（[ADR-0031](/content/adr/0031-rust-toolchain-migration.md)）：

- **非 Vue 的 TS 包用 tsrs**（精确锁 `7.1.0`；清单以各包 `package.json` 的 `types:check` 为准，含 `@walnut/types`、`@walnut/commitlint-config`），根 `types:check:root` 同为 `tsrs -p tsconfig.json`。**server 例外**：`apps/server` 的 `types:check` 是 `oxlint --type-check --quiet`（tsrs 后端，类型感知 lint 与类型诊断同一次分析），见 [ADR 0031](/content/adr/0031-rust-toolchain-migration.md) Decision 2。
- **admin、docs、mobile-app、hoc、四个 UI 包、miniapp 都是 `vue-tsc --noEmit`**（判据：包内含 `.vue` 或 Vue JSX；miniapp 的 `tsconfig.json` 虽 extends `ts.json`，检查器仍是 `vue-tsc`），经 TNB 的 classic 外壳走 tsgo 7.x 引擎。docs 用 `vue-tsc` 而**不是** tsrs/tsc 的原因是工具能力而不是偏好：只有 `vue-tsc` 认 `.vue` 的 import，纯 `tsc` / tsrs 对 `.vitepress/theme/index.ts` 里那三个组件导入一律报 `TS2307`（"Cannot find module '../components/X.vue'"）—— 那 3 条错误**不是**类型错误，是检查器不认 SFC。docs 的 `types:check` 曾因此长期是 `echo skipped`（"全是 .vue 报错，没法收敛"），2026-11-28 接上 `vue-tsc` 后首跑即 **0 诊断**。
- docs 的类型检查面（`apps/docs/tsconfig.json` 的 `include`）：`.vitepress/**`（4 个配置 + 主题 + 3 个 `.vue` 组件）、`src/**` 下的 `.ts`/`.vue`，以及**本目录的 `eslint.config.ts`**。最后一项是在接 `vue-tsc` 时补上的 —— 它不在 `.vitepress/` 也不在 `src/`，此前的 `include` 漏了它，等于一个永远不进 program 的隐形空白。补上后立刻抓到一处真问题：`eslint.config.ts` 把规则写在顶层 `rules` 里，而 `@antfu/eslint-config@8` 的 `OptionsConfig` **没有**顶层 `rules`（运行时被工厂当未知键展开所以生效，类型上却不存在）⇒ 改为写进对应插件的 `overrides`。
- 纯 JSON 预设包 `@walnut/tsconfig` 的 `types:check` 仍是 `echo`（没有 TS 源码可查）。
- 本地 `typecheck:watch` **永久保留 `tsc --noEmit --watch`**：tsrs 在 Windows 上的 watch 是 NotImplemented（退出码 5）。

根 `turbo.json` 中 `types:check` 和 `build` 是**两个独立任务**，互不影响。

## 决策反转：从「不提取共享 tsconfig 包」到 `@walnut/tsconfig`

本文档此前有一节标题为「不提取共享 tsconfig 包（`@repo/tsconfig`）」，理由是「当前有 6 个共享包 + 3 个 tooling 包 + 3 个 app，root base + 各自 extends 已足够」。**该结论已于 2026-09-23 被推翻**（见 [ADR-0019](/content/adr/0019-tsconfig-presets-and-no-mjs.md)）。

旧判断只算了**数量**，没算**分化**：

1. **三个环境长出了不同需求**。基线里同时装着「Node 原生执行的可擦除语法约束」与「浏览器 + Vue 的 DOM/JSX」两类互斥假设，只能靠每个消费者自己覆盖——`erasableSyntaxOnly` 没法放进基线（会让浏览器包报错），DOM 与 Vue JSX 也不该发给纯逻辑包。拆成 `base` / `ts` / `vue` 后，「这个包在什么环境里跑」由**预设名**表达。
2. **每个消费者都在向上数目录深度**。`apps/*` 是两级、`packages/*/*` 是三级，同一个语义（继承共享基线）在不同文件里写成不同层数的 `../../../`；包一旦挪层，继承路径就得改。改成包名继承后，包挪到哪一层都不用动。
3. **提取的实际成本已经很低**。预设是纯 JSON，不需要构建、不需要 `tsc`；`turbo boundaries` 的 `tooling` + `platform-any` 标签已能覆盖它。

## 没做什么 / 为什么

### 不声明跨包 `paths`

按照 [ADR-0012](/content/adr/0012-toolchain-divergence.md)，`@walnut/contract` 和 `@walnut/utils` 在后端中通过 pnpm workspace symlink + `package.json` 的 `exports` 字段解析，不通过 tsconfig `paths`。这确保了开发环境和生产环境（如发布到 npm）的解析行为一致。

### 不直接参考后端的 tsconfig

后端的 `@walnut-server/*` 内部 lib 通过 tsconfig `paths` 映射（而非 pnpm workspace），这是它们唯一可行的解析方式——这些 lib 不是 pnpm workspace 包，没有 `package.json` 的 `exports` 字段。

### 不给预设包写 `types:check` 实体

`@walnut/tsconfig` 只有三个 `.json` 文件，没有可检查的 TS 源码，`types:check` 保留一句 `echo` 说明原因即可——为纯 JSON 预设跑 `tsc` 只会得到一个「没有输入文件」的错误。

---

## 相关 ADR

- [ADR-0010: No TypeScript Project References](/content/adr/0010-no-ts-project-references.md)
- [ADR-0012: Frontend-Backend Toolchain Divergence](/content/adr/0012-toolchain-divergence.md)
- [ADR-0019: 共享 tsconfig 预设包与「无 `.mjs`」约束](/content/adr/0019-tsconfig-presets-and-no-mjs.md)
- [ADR-0031: 前端工具链 Rust 化：oxfmt / oxlint / tsdown / tsrs / TNB](/content/adr/0031-rust-toolchain-migration.md)
