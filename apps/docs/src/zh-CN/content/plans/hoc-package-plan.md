# HOC 包实施计划：`@walnut/hoc` 建立与两个 HOC 提纯迁入

> **定位**：本篇是 [Package 抽离实施计划](./package-extraction-plan.md) 中期批的**前置独立子计划**——2026-12-02 用户拍板：HOC 从 M1 的 UI 包中拆出、**单独成包并先行实施**（顺序：HOC → UI）。本篇覆盖建包、`WithValue` 迁入、以及**统一乐观壳 HOC 的设计与实施**（含既有 `createAsyncComponent` 的退役路线）。
> **读者**：执行本批的仓库所有者与 agent。按 §4 顺序执行，每步带验证命令与预期。
> **权威边界**：批次拆解与验收口径以主计划为真源；包形态约束以 [ADR 0034](/content/adr/0034-ui-package-phased-rebuild) 的源码直消费与纯净度决策为真源（HOC 比 UI 包更纯：**peer 仅 vue，不依赖任何组件库**）；**组件现状以代码为真源**——本篇消费面数字均为 2026-12-02 实测口径。
> **状态**：**HOC 批次已实施（2026-12-02）· 待 M1**（2026-12-02 用户拍板：HOC 独立成包、先于 M1 的 UI 包；同日追加拍板：**以乐观壳 / 骨架壳为默认体验，纯 spin 的旧异步组件退役**。实施经 review 修复：缓存键改 loader 身份、即时模式壳改流内 + 内容淡入、延迟模式加 stage 叠放）。
> **设计参照**：另一仓库 `front-end-of-zhenfei-2` 的 `@zhenfei/hoc`（Vue 3 异步组件高阶封装）。它的核心经验用于本计划：① **纯 Vue 自绘 loading / error，不依赖宿主组件库**（Walnut 现状恰好违反了这条）；② **乐观壳 + 骨架壳 + 「壳守到内容就绪」的守望链**才是重组件首帧的正确体验——纯 spin 会让页面在慢网下「转圈很久、内容突然出现」，视觉上很廉价。③ 该仓把能力拆成四个函数（async / deferred / optimistic / opener），Walnut **不照搬这种拆分**：合成**一个**函数、两种模式（即时 / 延迟），见 §2.2。

## 0. 结论先行

`@walnut/hoc` 第一批收**两个模块**：

| 模块                                                           | 来源                                                                                                   | 消费者（2026-12-02 实测）                                                                                                                   |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `WithValue`（值转换 HOC）                                      | admin 的 `src/components/HOC/WithValue.tsx` 迁入（109 行，逐字；原文件迁移后删除）                     | admin 内 Select / Radio / Checkbox 三个组件 import + ApiSelect / RoleSelect 两处 `WithValueProps` 显式 import                               |
| `createOptimisticAsyncComponent`（**统一乐观壳 HOC，新设计**） | 不是迁移——综合参考仓的 deferred / optimistic / opener 三层机制，**重新设计为一个函数两种模式**（§2.2） | 第一批接管 admin 现有 24 个 `createAsyncComponent` 消费文件（即时模式）；延迟模式（Modal / 重组件首次打开才加载）为同函数的能力，零额外代码 |

**旧 `createAsyncComponent` 退役**（2026-12-02 用户拍板）：admin 原 `utils/factory/asyncComponent.ts`（本批已删除）的纯 spin 方案在重组件上体验差（慢网下长时间转圈 + 内容突现）。本批把它替换为统一 HOC 的**即时模式**（挂载即加载，但加载期是**壳**而不是转圈）；24 处消费从 `createAsyncComponent(...)` 机械替换为 `createOptimisticAsyncComponent(...)`（零 options 即默认壳）。组件级骨架屏（每个重组件自己的骨架外观）是**后续渐进增强**，不阻塞本批。

**与参考仓的取舍**（用户明确「不要全量照搬」）：

| 参考仓模块                       | 本仓处置                                                                                                                                                                                                   |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createAsyncComponent`           | **不迁入**——被统一 HOC 的即时模式取代                                                                                                                                                                      |
| `createDeferredAsyncComponent`   | **并入**统一 HOC 的延迟模式（`triggerProp` 选项）                                                                                                                                                          |
| `createOptimisticAsyncComponent` | **并入**统一 HOC（`shell` 选项 + 默认壳）                                                                                                                                                                  |
| `createDeferredOpener`           | **简化后并入**统一 HOC 的撤壳守望链（最短展示 / 双 rAF / 兜底探测 / 硬上限 / `inert`）；**不做**它的 `resolveShellProps` / `resolveContentProps` / `containerAttrs` / 自定义 `isContentMounted` 那套回调面 |
| `loaderPreload`                  | **并入**统一 HOC（内部 promise 记忆化 + `preload()` 句柄）                                                                                                                                                 |

**拆包的直接收益**：旧 `createAsyncComponent` 把 naive-ui 的 `NSpin` / `NText` 焊进加载态——任何要用它的包/应用都被迫拖上 naive-ui。新方案自绘壳，`@walnut/hoc` 的 peer **只有 vue**。

## 1. 成品包架构定稿

### 1.1 目录树

```text
packages/platform-web/hoc/
├── package.json            ← §1.2 成品内容
├── turbo.json              ← §1.3
├── tsconfig.json           ← §1.4
├── vitest.config.ts        ← jsdom + @vitejs/plugin-vue（照 client 包；H2 起有测试）
├── README.md               ← 定位 + exports 口径 + 「不依赖组件库」约束 + 迁移史
└── src/
    ├── WithValue.tsx       ← 从 admin 逐字迁入（.tsx 单文件）
    ├── optimisticAsyncComponent.ts       ← 统一乐观壳 HOC（§2.2）
    ├── optimisticAsyncComponent.test.ts  ← 六条最小用例
    ├── hoc.css             ← walnut-hoc-spin keyframes + walnut-hoc-fade 过渡类
    └── css.d.ts            ← `declare module '*.css'`（tsc / vue-tsc 解析 css import）
```

无根 barrel（与 client / http 同口径：纯子路径消费，不建 `"."` 入口）——说明符 `@walnut/hoc/WithValue`、`@walnut/hoc/optimisticAsyncComponent`。包内相对 import 不动。

### 1.2 package.json 成品内容

```jsonc
{
  "name": "@walnut/hoc",
  "version": "0.1.24", // 与 versioning.fixed 单组现行版本一致（建包时抄任一成员）
  "private": true,
  "description": "Walnut Admin 的高阶组件包：值转换与异步组件工厂，不依赖任何组件库，源码直消费",
  "license": "MIT",
  "type": "module",
  // `.tsx` 一字面量 + `.ts` 通配：WithValue 是唯一的 .tsx 模块，走字面量；
  // optimisticAsyncComponent / 将来的纯 ts 模块走通配。说明符不带扩展名。
  "exports": {
    "./WithValue": "./src/WithValue.tsx",
    "./*": "./src/*.ts",
  },
  "scripts": {
    "build": "echo 'hoc: pure source, no build needed'",
    "lint": "eslint . --concurrency=4",
    "lint:fix": "eslint . --fix --concurrency=4",
    "test": "vitest run",
    "test:watch": "vitest",
    "types:check": "vue-tsc --noEmit", // .tsx 用 Vue JSX ⇒ vue-tsc（判据同 admin）
    "clean": "rimraf dist",
    "clean:all": "rimraf dist node_modules",
  },
  // dependencies = 两个模块的实际 import 枚举（§2 逐模块节）：
  // contract    ← WithValue 的 DictBooleanValueConst（运行时）
  // types       ← WithValue 的 Fn（纯类型）
  // easy-fns-ts ← WithValue 的 BaseDataType / StringOrNumber（纯类型）
  // lodash-es   ← WithValue 的 omit（运行时）
  // optimisticAsyncComponent 零外部依赖（自绘 spinner / error 只用 vue 的 h）
  "dependencies": {
    "@walnut/contract": "workspace:*",
    "@walnut/types": "workspace:*",
    "easy-fns-ts": "catalog:",
    "lodash-es": "catalog:",
  },
  // peer 只有 vue（**无 naive-ui**——这是本包与 UI 包的核心分野，也是提纯的目标）
  "peerDependencies": {
    "vue": "catalog:",
  },
  "devDependencies": {
    "@types/lodash-es": "catalog:",
    "@vitejs/plugin-vue": "catalog:",
    "@vue/test-utils": "catalog:", // 当前 catalog 未收，建测试时新增一条（Vue 3 官方测试库）
    "@walnut/tsconfig": "workspace:*",
    "@walnut/vitest-config": "workspace:*",
    "jsdom": "catalog:",
    "rimraf": "catalog:",
    "typescript": "catalog:",
    "vitest": "catalog:",
    "vue": "catalog:",
    "vue-tsc": "catalog:",
  },
  "engines": {
    "node": ">=24.15.0",
    "pnpm": ">=12.0.0",
  },
  "walnut": {
    "platform": "web",
    "type": "hoc",
    "runtime": ["vue"],
  },
}
```

要点：

- **不建本地 `eslint.config.ts`**：包内无 `.vue`，向上继承根 base 预设（与 client / http 同判据；`.tsx` 由 base 的 TS 规则覆盖）——因此也不需要 `@walnut/eslint-config` 依赖。若实施中发现 base 未覆盖 `.tsx`，再补本地 config 并回改本篇。
- **H2 起建包级 vitest**：`optimisticAsyncComponent` 是状态机（双模式 × 双缓存 × 撤壳时序），必须有测试（H2 步骤 2-3）。`vitest.config.ts` 用 `defineWalnutVitestConfig`（jsdom + `@vitejs/plugin-vue`，照 client 包）；用例与源码同目录（`src/*.test.ts`，共享预设默认扫描面）。`WithValue` 是纯值转换的既有代码迁移，不单独补测（验收走 admin 消费面）。

### 1.3 包级 turbo.json

```jsonc
{
  "extends": ["//"],
  "tags": ["shared", "platform-web"],
  "tasks": {
    "build": {
      "outputs": [],
    },
  },
}
```

`shared` 继承「不得依赖 app」；`platform-web` 让后端结构上无法依赖它；`build.outputs: []` 与 client 同款（build 是 echo，必须显式声明空产物）。

### 1.4 tsconfig.json

```jsonc
{
  "extends": "@walnut/tsconfig/vue.json",
  "compilerOptions": {
    "types": [],
  },
  "include": ["src/**/*.ts", "src/**/*.d.ts", "src/**/*.tsx"],
  "exclude": ["node_modules", "dist"],
}
```

### 1.5 机械登记面清单（H1 逐处动手）

| #   | 位置                                                                     | 动作                                                                                                                                    |
| --- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `pnpm-workspace.yaml` 的 `packages` 字段                                 | **不动**——`packages/platform-web/*` 通配已覆盖                                                                                          |
| 2   | `pnpm-workspace.yaml` 的 `versioning.fixed`                              | 成员列表加 `'@walnut/hoc'`（`versioning-config.test.ts` 机械拦）                                                                        |
| 3   | 包根 `turbo.json` / `tsconfig.json`                                      | §1.3 / §1.4                                                                                                                             |
| 4   | `apps/admin/package.json` 的 `dependencies`                              | 加 `"@walnut/hoc": "workspace:*"`（admin 是唯一消费方）                                                                                 |
| 5   | `tooling/commitlint-config/index.ts` 的 `SCOPES`                         | platform-web 段加 `'hoc'`（随 H0 一起登记，见 §4）                                                                                      |
| 6   | `knip.config.ts` 的 `workspaces`                                         | 加 `'packages/platform-web/hoc': { project: ['src/**/*.{ts,tsx}'] }`（不写 entry，按 exports 推导）                                     |
| 7   | `tooling/scripts/src/ci/check-doc-refs.ts` 的 `ALLOWED_MISSING_PACKAGES` | **删掉 `'@walnut/hoc'` 条目**（当前理由「规划中（M1 子计划）」；包落地后不删则门禁恒真——与建包同一提交）                                |
| 8   | 文档                                                                     | `architecture.md` 包表 / 目录树补 `hoc/`；`turbo.md` 包 tags 表加一行；`package-scripts.md` 补「源码直消费」行（`docs(docs)` 独立提交） |
| 9   | server 侧                                                                | **零动作**——不产 dist、不进 server 依赖，`verify-deploy-stage` 清单不受影响                                                             |

## 2. 逐模块设计与迁移

### 2.1 `WithValue`（逐字迁入）

- **原路径**：admin 的 `src/components/HOC/WithValue.tsx`（109 行；本批迁移后原文件删除）
- **import 清单**：`@walnut/types/universal`（`Fn`，类型）、`easy-fns-ts`（`BaseDataType` / `StringOrNumber`，类型）、`vue`（`ExtractPropTypes` / `PropType` / `defineComponent` / `ref` / `watch`）、`@walnut/contract`（`DictBooleanValueConst`，**运行时**，根入口 import——是否改 `@walnut/contract/dict` 子路径留给 M4 的 barrel 治理统一裁决）、`lodash-es`（`omit`，运行时）
- **实现逐字不改**（含 `defineComponent` 形态与 props 声明）。
- **迁移动作**：文件平移到 hoc 包的 `src/WithValue.tsx`（**2026-12-03 已按 ADR-0038 删除**，
  值语义改由 `src/valueCodec.ts` 承担），import 说明符零改写（它本来就只用 vue / contract / types / easy-fns-ts / lodash-es，无 `@/` 依赖）。
- **消费方改写（admin 侧）**：以 grep `components/HOC/WithValue` 的精确结果为准（2026-12-02 实测为 Select / Radio / Checkbox 各自的 `index.ts` / `types.ts`，加 ApiSelect / RoleSelect 两处 `WithValueProps` 类型 import）——全部改为 `@walnut/hoc/WithValue`（**注意**：这三个 UI 组件在 M1 才迁 UI 包；H1 阶段它们仍是 admin 组件、import 包说明符完全合法）。
- **删除原文件**：迁移完成后删掉 admin 的 `src/components/HOC/WithValue.tsx`（`HOC/` 目录随之清空则连目录删）。

### 2.2 `createOptimisticAsyncComponent`（统一乐观壳 HOC，新设计）

- **旧实现的原路径**：admin 的 `src/utils/factory/asyncComponent.ts`（69 行；本批被替换后删除）
- **现状问题（为什么退役）**：① `loadingComponent` 用 naive-ui `NSpin`、`ErrorComponent` 用 `NText`，把组件库焊进加载态；② **纯 spin 的体验在重组件上很差**——慢网下页面长时间只有一个转圈，内容到达时突现，既无布局占位也无「页面正在生长」的感知（2026-12-02 用户拍板退役的直接原因）。
- **设计原则**：**壳优先**。任何异步组件在加载期都应展示一个与最终内容同几何的壳（骨架屏 / 占位），而不是一个悬浮的转圈；壳的撤出要有节拍（最短展示 + 双 rAF + 淡出），内容就绪后再让位。**一个函数两种模式**，不按参考仓拆成四个。

```ts
// 形态示意，类型以实施终稿为准
interface IWalnutOptimisticOptions {
  // ── 模式 ──
  triggerProp?: string // 给定 = 延迟模式（渲染后不 import，首次该 attr 为真才加载）；不传 = 即时模式（挂载即加载，替代旧 createAsyncComponent 的 24 处用法）
  // ── 首帧壳 ──
  shell?: Component // 骨架 / 占位；不传用内置默认壳（自适应尺寸的居中占位 + 小型自绘 spinner）
  minVisibleMs?: number // 壳最短展示，默认 250（防闪）
  // ── 延迟模式：壳守到内容就绪 ──
  readyEvent?: string // 内容就绪事件名，默认 'contentReady'
  probeSelector?: string // 兜底探测选择器；不给则只等 readyEvent + 硬上限
  probeInterval?: number // 未就绪重探间隔，默认 500
  maxHoldMs?: number // 壳持有硬上限，默认 15000（防内容永不就绪时壳挡死）
  // ── 撤壳节奏 ──
  fadeMs?: number // 淡出时长，默认 200（注入 CSS 变量 --walnut-hoc-fade-ms）
  fadeTransition?: string // 淡出 Transition name，默认 'walnut-hoc-fade'（包内 css 提供）
  // ── 生命周期 ──
  destroyAfter?: number // 延迟模式：trigger 转假后延迟销毁实例（ms），默认 0 = 永不销毁
  transition?: string // 首次触发 / 重建时的 <Transition> name
  // ── 失败面 ──
  errorComponent?: Component // 默认自绘红字
  timeoutMs?: number // 默认 10000；0 = 不设超时
  onError?: (error: Error, retry: () => void, fail: () => void, attempts: number) => void // 默认 fetch 重试 3 次（保持现状策略）
}

export function createOptimisticAsyncComponent<T extends Component = Component>(
  loader: () => Promise<T>,
  options?: IWalnutOptimisticOptions,
): DefineComponent & { preload: () => Promise<T> }
```

**两种模式的行为**：

| 模式                     | 何时 `import()`                   | 加载期 UI                           | 撤壳条件                                                                                                                                                            |
| ------------------------ | --------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 即时（无 `triggerProp`） | 挂载即加载                        | 默认壳 / 自定义 `shell`             | loader resolve（+ `minVisibleMs` + 双 rAF + 淡出）                                                                                                                  |
| 延迟（有 `triggerProp`） | 首次 trigger 为真才加载；之后保活 | 壳**当拍**上屏（无 300ms 延迟语义） | `readyEvent` 或 `probeSelector` 探测到内容挂载或 `maxHoldMs` 硬上限（再走最短展示 + 双 rAF + 淡出）；trigger 转假时壳立即消失（不淡出）、按 `destroyAfter` 延迟销毁 |

**实现要点**（可参考另一仓库 `@zhenfei/hoc` 的 `deferredAsyncComponent` / `optimisticAsyncComponent` / `deferredOpener` 三个模块找灵感，但按下列简化，**不照抄**）：

- **模块级两个缓存，键 = loader 函数身份（不是源码文本）**：`resolvedLoaderCache`（已 resolve 组件；热路径同步挂载，零壳闪烁）+ loader promise 记忆化（`preload()` 与真实 import 共用同一 promise；失败不记账）。实现用 `WeakMap<Function, number>` + 递增 id 生成稳定键，两个 Map 以 id 为键。配套导出 `resetLoaderCaches()`（测试隔离用，生产零调用）。
  > **⚠ 为什么不能用 `loader.toString()` 作键（2026-12-02 review 抓到的真实 bug）**：参考仓用 loader 源码串做缓存键，前提是它的 loader 都手写在各自位置、源码文本天然不同。Walnut 的 `componentMap` 却在 `register()` **循环里**创建 loader——30 个懒加载项的 loader 源码文本**完全相同**，用文本作键会让它们共享同一缓存槽：任意含 ≥2 个懒加载表单项的表单，第二个字段起全部渲染成第一个字段的组件（生产产物已复现，属全站 schema 表单主路径）。函数身份键彻底消除这类碰撞——同一 wrapper 模块的多次实例共享同一 loader 闭包（热路径仍生效），不同闭包即使文本相同也互不影响。同类隐患：admin 有十九处 `createOptimisticAsyncComponent(() => import('./index.vue'))` 文本相同，此前只因 bundler 把说明符改写成各自 chunk 路径才没撞；身份键不再依赖打包器行为。
- **即时模式**：setup 即启动 loader；壳上屏 → `minVisibleMs` 补足 → 双 rAF → 淡出撤壳。
- **延迟模式**：`watch(triggerProp, immediate: true)`；首次真 → 启动；壳持有期给内容容器加 `inert` + `aria-hidden`（撤壳同拍摘除）；就绪事件 / 兜底探测 / 硬上限三路收敛到同一个「撤壳」出口（幂等）。
- **计时与帧**：原生 `setTimeout` / `requestAnimationFrame`（无 rAF 环境退化宏任务），unmount 全清。
- **自绘件**：`SpinnerIcon`（14px 内联 SVG 圆环，`animation: walnut-hoc-spin 1s linear infinite`）、`CenterBox`（内联样式撑满居中，**不用 UnoCSS**——包不在消费方扫描范围）、默认壳 = `CenterBox(SpinnerIcon())`、默认错误面 = 居中红字「加载失败」（`var(--walnut-hoc-error-color, #e88080)`）。
- **css**：`hoc.css` 承载 `@keyframes walnut-hoc-spin` 与 `walnut-hoc-fade` 过渡（`leave-active` 带 `pointer-events: none`），由 `optimisticAsyncComponent.ts` 直接 `import './hoc.css'`；`css.d.ts` 声明 `declare module '*.css'`。
- **明确不做**（参考仓有、本仓不需要的复杂面）：`resolveShellProps` / `resolveContentProps` / `containerAttrs` / 自定义 `isContentMounted` 回调 / 多来源 `readyEvent` 转发。壳拿固定 props（`visible` / `pending`），内容 props 就是宿主 attrs。
- **依赖**：零新增外部依赖（只用 vue 的 `h` / `defineComponent` / `shallowRef` / `ref` / `watch` / `onBeforeUnmount` / `Transition`）。

**消费方改写（admin 侧 24 个文件，2026-12-02 实测）**：

- `@/utils/factory/asyncComponent` → `@walnut/hoc/optimisticAsyncComponent`；函数名 `createAsyncComponent(...)` → `createOptimisticAsyncComponent(...)`（零 options = 即时模式 + 默认壳，机械替换）；删除原文件（`utils/factory/` 目录若清空则连目录删）。
- 组件级骨架屏（给 Vendor 重组件写各自的 `shell`）是**后续渐进增强**（§6），本批统一用默认壳；替换提交里不改任何组件的业务实现。

### 2.3 行为变更清单（本批唯一的行为差异，必须冒烟）

| 变更       | 前                                      | 后                                                        | 影响面                             |
| ---------- | --------------------------------------- | --------------------------------------------------------- | ---------------------------------- |
| 加载期 UI  | naive-ui `NSpin`（small，300ms 后出现） | 默认壳（居中自绘 spinner 盒，即时模式立即上屏）+ 淡出撤壳 | 24 个消费文件的 chunk 加载态       |
| error 视觉 | naive-ui `NText type="error"`「Error.」 | 自绘红字「加载失败」                                      | chunk 加载失败态（罕见）           |
| 可用能力   | 仅即时加载                              | 即时 + 延迟两种模式、`preload()` 预取、热路径零闪烁       | 旧 24 处调用形态不变（零 options） |
| 外部依赖   | naive-ui（NSpin / NText）               | 零（纯 vue 自绘）                                         | 包的 peer 收为仅 vue               |

**跨库 UI 豁免**：本批不涉及 UI 包（M1 独立），默认壳与错误面后续若需与 naive 主题联动，由宿主传 `shell` / `errorComponent` 覆盖，不在包内做主题适配。

## 3. 与 M1（UI 包）的关系

- **顺序**：本计划 H0–H2 先完成并验收，再启动 M1（用户 2026-12-02 拍板：先 hoc 再 ui）。
- **M1 计划的相应变化**：`@walnut/ui` 不再含 HOC（`WithValue` 不在其目录树、不为其依赖项、不为其迁移卡）；M1 的 §1.2.2 / §2.8 由本篇覆盖。M1 计划将由独立任务同步删改。
- **引用关系**：**`@walnut/ui` 依赖 `@walnut/hoc`**——UI 包的 Select / Radio / Checkbox 三个组件 import `@walnut/hoc/WithValue`，因此 M1 建 UI 包时其 `dependencies` 必须声明 `"@walnut/hoc": "workspace:*"`（M1 计划 §1.2 与主计划 §4 的依赖枚举已同步此口径）；`@walnut/hoc` **不**依赖 `@walnut/ui`（HOC 与组件库无关是本包的设计前提）。方向单向：admin → ui → hoc。

## 4. 步骤编排

**前置**：短期批 S1–S6 已完成、工作树干净。

### H0 · commitlint scope 登记（独立小提交，先于一切）

- `tooling/commitlint-config/index.ts` 的 SCOPES 加 `'hoc'` 与 `'ui'`（**一次登记两个**——M1 的 ui scope 也一并解决，避免 H2 与 M1 再各插一条登记提交）。
- 提交：`chore(commitlint-config): SCOPES 登记 hoc 与 ui`。
- 验证：`pnpm walnut lint:root` 绿。

### H1 · 建包 + 迁 WithValue（`feat(hoc)` 提交）

1. 按 §1.2–§1.4 建包骨架（package.json 的 exports 此刻只有 `./*` 一条——`WithValue` 是 `.tsx` 不在通配内，**同提交**加 `./WithValue` 字面量；否则 `lint:exports` 的通配命中检查虽过、但迁移后的 import 解析会失败）。
2. 按 §1.5 登记面：versioning.fixed、admin dependencies、knip、**删 doc-refs 的 `@walnut/hoc` 豁免条目**（与建包同提交）。
3. 迁移 §2.1 卡：文件平移 + 8 处消费方 import 改写（2026-12-02 落地实测：8 文件 / 8 条 import）+ 删原文件。
4. `pnpm install`（lockfile 只增 importers 段，catalog 零新增）。
5. 提交：`feat(hoc): 建立 @walnut/hoc 并迁入 WithValue`。

- 验证：`pnpm walnut boundaries` / `lint:turbo-cache` / `lint:exports` / `lint:lockfile` / `syncpack:lint` / `check-doc-refs` 全绿；`pnpm test`（versioning 锁步）；admin `types:check` 绿。
- **关键观察点**：admin 组件（Select/Radio/Checkbox）从包内 import `.tsx` 是否被 admin 的 Vite 正确编译（JSX 走 `jsxImportSource: vue`）——症状：构建红或运行时组件空白。出现即停下排查。

### H2 · 实现统一乐观壳 HOC + 退役旧 createAsyncComponent（`feat(hoc)` 提交）

1. 按 §2.2 落 `optimisticAsyncComponent.ts` + `hoc.css` + `css.d.ts`；**两类模块级缓存的复位钩子**（`resetLoaderCaches`）同批导出。
2. **建包级 vitest**（本批新增，理由见 §2.2 的实现复杂度：双模式 × 双缓存 × 撤壳时序是状态机）：`vitest.config.ts` 用 `defineWalnutVitestConfig`（jsdom 环境 + `@vitejs/plugin-vue`，照 client 包形态）；`package.json` 加 `test` / `test:watch` 脚本与 `vitest` / `jsdom` / `@vitejs/plugin-vue` / `@vue/test-utils`（先确认 catalog 有无，缺则补条目）devDeps；knip 的 project 保持 `src/**`（用例与源码同目录 `src/*.test.ts`）。
3. **用例最少覆盖六条**：即时模式壳→真组件；延迟模式未触发不加载；延迟模式触发后壳→就绪撤壳；热路径（第二次创建）无壳直挂；`destroyAfter` 销毁与重开重建；错误面（loader reject → `errorComponent`）。
4. 24 个消费文件机械替换（函数名 + import 来源）；删 admin 的 `src/utils/factory/asyncComponent.ts`。
5. 提交：`feat(hoc): 统一乐观壳异步组件接管旧 createAsyncComponent`（实现 + 测试 + 24 处替换可拆 2-3 个提交，按内容自定）。

- 验证：`pnpm --filter @walnut/hoc test` / `types:check` 绿；admin `types:check` 绿；admin `build` 绿；**冒烟 §5 清单**；`pnpm walnut lint:exports`（`./*` 通配此刻命中两个 .ts 模块）绿。

### H3 · 渐进增强（不排期）

见 §6。触发条件未满足时不预研到代码。

## 5. 手动冒烟清单（不可省）

壳 / 错误面只在 chunk 慢 / 失败时出现，**构建与类型检查都覆盖不到**。冒烟口径：

| #   | 打开哪                                                                                                                                         | 用什么验证                                                                                                                                               |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 任一含 Vendor 重组件页：Tinymce / CodeMirror / ECharts / OSSUpload / Cropper / Mindmap / JSONEditor / SignPad（如 system 设置、demo 编辑器页） | DevTools Network 节流（Slow 3G）下首次打开：加载期出现**默认壳**（居中自绘 spinner 盒，非 NSpin 的裸转圈），加载完成后壳**淡出**、组件渲染，无空白帧闪烁 |
| 2   | App 外壳件：`AppSearch`（顶栏搜索）、`AppSettings`（设置抽屉）、`AppLocalePicker`（语言切换）、`AppFullScreen`                                 | 节流下打开，壳出现即上屏（不再有 300ms 的「无反馈期」）、最终渲染正常                                                                                    |
| 3   | 表单含 `Base:Tinymce` / `Base:JSONEditor` 等的 schema 页（componentMap 的懒加载项）                                                            | 表单打开时对应字段的壳与最终渲染                                                                                                                         |
| 4   | `WithValue` 间接面：`ApiSelect` / `RoleSelect` 出现的表单（system/user、system/role 的新增 / 编辑）                                            | 值转换正确：字符串 / 数字 / 布尔字典值回显不串型                                                                                                         |
| 5   | 二次打开同一组件（热路径）                                                                                                                     | 不再出现壳（`resolvedLoaderCache` 命中，同步挂载）                                                                                                       |
| 6   | error 态（可选，模拟）：DevTools Network 把某个 chunk 置为 offline 后打开对应组件                                                              | 自绘红字「加载失败」出现（不出现 naive 的 `Error.` 文案样式）                                                                                            |

## 6. 渐进增强项（不排期，触发条件制）

统一 HOC 已覆盖参考仓的全部机制面（即时 / 延迟 / 壳 / 守望 / 预取），剩余的是**外观与用例级**的增强，按需驱动：

| 增强项                   | 内容                                                                                              | 触发条件                                                          |
| ------------------------ | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| 组件级骨架屏             | 给重组件（Tinymce / CodeMirror / ECharts / Mindmap 等）各写与真实内容同几何的 `shell`，替代默认壳 | 某个组件在慢网下「默认壳 → 内容」的几何跳变明显（目测或用户反馈） |
| 延迟模式的首个真实消费者 | 用 `triggerProp` 把 Modal / 重型查看器改为「首次打开才加载」                                      | 出现首屏被重 chunk 拖累的页面（Performance 面板实证），或用户要求 |
| 壳守望的扩展回调         | 参考仓的 `resolveShellProps` / `resolveContentProps` / 自定义 `isContentMounted`                  | 出现默认守望链覆盖不了的组件（如内容就绪信号既非 DOM 也非事件）   |
| preload 挂载点           | 在 `pointerenter` / `focus` 处调 `preload()` 预取（组件 wrapper 里一行）                          | 与「延迟模式的首个真实消费者」同批做                              |

**红线**：任何增强落地时，`resetLoaderCaches()` 必须在用例的 `beforeEach` 调用（模块级缓存跨用例残留会让断言假绿/假红）；用例与源码同目录（`src/*.test.ts`）。

## 7. 验收门禁

| 命令                                          | 预期                                                           |
| --------------------------------------------- | -------------------------------------------------------------- |
| `pnpm walnut boundaries`                      | 绿——tags `shared` + `platform-web`                             |
| `pnpm walnut lint:turbo-cache`                | 绿——包级 turbo.json、tags 合法、`build.outputs: []`            |
| `pnpm walnut lint:exports`                    | 绿——`./WithValue` 字面量目标存在、`./*` 通配命中               |
| `pnpm walnut syncpack:lint` / `lint:lockfile` | 绿——`workspace:*` + `catalog:` 锁步                            |
| `pnpm walnut check-doc-refs`                  | 绿——且 `ALLOWED_MISSING_PACKAGES` 已无 `@walnut/hoc` 条目      |
| `pnpm --filter @walnut/hoc test`              | 绿——H2 的六条用例（即时 / 延迟 / 热路径 / 销毁 / 错误 / 撤壳） |
| admin `pnpm types:check`                      | 绿——`.tsx` 经包说明符解析                                      |
| `pnpm --filter @walnut/admin build`           | 绿——无组件解析警告                                             |
| §5 冒烟清单                                   | 通过（尤其第 1 / 2 条的默认壳与淡出、第 5 条的热路径无壳）     |
| `pnpm prepush`                                | 全绿（最终以它为准）                                           |

## 8. 回滚策略（按提交粒度）

- **H0**：纯 scope 登记，可单独 revert，无功能影响。
- **H1**：revert 即回到迁移前——包目录消失、admin 依赖回退、lockfile 回退、doc-refs 豁免条目恢复、8 处 import 与 WithValue 文件回退，原子闭环。
- **H2**：revert 即回到 `NSpin` / `NText` 版（admin 原文件与 24 处 import 由 revert 还原）；注意 revert 后不要保留 `.turbo` 缓存导致的假绿——重跑 admin build 确认。- **彻底放弃本计划**：按 H2 → H1 → H0 逆序 revert。

## 9. 风险与红线

1. **`@/` 别名禁入包**：包 tsconfig 自包含（无 `@` alias）；迁移时只改消费方说明符，包内相对 import 不动。反过来 admin 也不得 import `@walnut/hoc/src/...` 深路径（只能走 `./WithValue` / `./*` 说明符）。
2. **`WithValue` 的 contract 根入口 import**：`import { DictBooleanValueConst } from '@walnut/contract'` 逐字保留（改子路径是 M4 barrel 治理的统一裁决项，不夹带进本批）。
3. **24 处消费面的行为差异**：调用形态不变（零 options），但**加载期 UI 从裸 spin 变成默认壳 + 淡出**、且**无 300ms 空窗**（即时模式立即上屏）——这是刻意的体验改进，不是回归；冒烟时按 §5 第 1 / 2 条在节流下看，不要只看构建绿。若某处消费方依赖「300ms 后才出现 loading」的旧观感（预期为零），在替换提交说明里记录。
4. **css import 的构建形态**：`import './hoc.css'` 在源码直消费下由 admin 的 Vite 处理（参考仓同形态已生产验证）；若 admin 的构建链对包内 css 有额外约束（UnoCSS 扫描 / CSS 模块化），在 H2 冒烟时确认产物含 `@keyframes walnut-hoc-spin` 与 `walnut-hoc-fade` 的 leave 类。
5. **不做顺手重构**：`WithValue` 迁移逐字搬；24 处替换只改函数名与 import 来源，不改组件业务实现、不配组件级骨架（§6）。混入重构会让回滚粒度失效。
6. **状态机必须有测试**：`optimisticAsyncComponent` 的双模式 / 双缓存 / 时序链是真实 bug 面（参考仓的 tests 目录就是必要性证据）；六条最小用例（§4 H2 步骤 3）不得砍。模块级缓存每例 `beforeEach` 复位。

## 10. 相关文档

- [Package 抽离实施计划](./package-extraction-plan.md) —— 上级文档：中期批次定位与验收口径
- [M1 UI 包细致计划](./ui-package-m1-plan.md) —— 后续批次（UI 包，HOC 不再属于它）
- [ADR 0034 UI 包分批重建](/content/adr/0034-ui-package-phased-rebuild) —— 源码直消费 / 纯净度 / 分批四条决策（HOC 沿用其形态、纯净度更高）
- [ADR 0035 platform-any 纯度准入](/content/adr/0035-platform-any-purity-admission) —— 判据来源
- [架构地图](/content/monorepo/architecture) —— 包表与「我要加 X，该放哪」的现行判据
