# ADR-0034: `@walnut/ui` 分批重建

**Date:** 2026-12-02
**Status:** Accepted

## Context

`@walnut/ui` 曾于 2026-08 建立、2026-11 整体删除。删除的直接触发是抽包后 Form 的组件注册表悬空，
`Base:Switch` 构建全绿、页面静默不渲染；随后口径是「可复用 UI 组件暂不进 packages」，透传组件全部
回到 `apps/admin/src/components/UI/`。

2026-12-01 的盘点把这条口径重新打开：admin 的 `components/UI` 仍有 6,357 行（2026-12-01 口径），
其中 A 类纯透传（DatePicker / InputNumber / Switch / DynamicTags / TimePicker / Dropdown /
TreeSelect）与 C 类值转换（`HOC/WithValue` + Select / Radio / Checkbox）的依赖面是干净的——只有
naive-ui、平台基建包（contract / client / types）与轻三方（`easy-fns-ts` / `lodash-es`），
**零 store / i18n / router / 业务依赖**。2026-12-01 用户推翻「暂不重建」，改为**中期分批重建**；
本篇记录的约束直接来自上次事故与业界纯净度样本（dub / twenty-ui / vben effects / soybean
materials / element-plus 的 peer 策略）。

## Decision 1: 源码直消费起步，不做构建产物

`@walnut/ui` 放 `platform-web` 组：`private: true`、`type: module`、`exports` 的 `./*` 直指
`./src/*.ts`；包级 `turbo.json` 的 `build.outputs: []`，`build` 不产出 dist。它只被前端 bundler
消费，**不能进入后端 `dependencies`**——`platform-web` 的 boundaries 规则自动禁止后端依赖它。

到「发 npm」或「出现 ≥2 个前端消费方」时才进入构建阶段 ②：双条件 `exports`
（`development` / `production` → src，`default` → dist）+ `publishConfig`，并与包发布化同步做。
`preserveModules` + 保留 style 的 `sideEffects` 是元素库真按需引入才需要的阶段 ③，当前属过度设计。

## Decision 2: 纯净度硬约束

- `peerDependencies` **只放 `vue` + `naive-ui`**（catalog 版本）；不把两者放进 `dependencies`，
  避免消费方出现双实例（element-plus 的 peer 策略）。
- 运行时 workspace 依赖**只允许平台包**（`@walnut/contract` / `@walnut/client` / `@walnut/types`），
  且按组件的实际 import 如实登记；**零 store / i18n / router / 业务包依赖**。组件需要 app 状态时
  用 props / inject 契约，不 import store。
- 轻三方（`easy-fns-ts` / `lodash-es`；批次 2 再补 `@zxcvbn-ts/core` / `@vueuse/core`）进
  `dependencies`；**重三方（echarts / codemirror / tinymce 类）不进包**——留 admin 的 Vendor，
  将来走 `./plugins/<x>` 子路径或 optional peer。

## Decision 3: 批次划分

- **批次 1 = A 类纯透传 + C 类值转换**：DatePicker / InputNumber / Switch / DynamicTags /
  TimePicker / Dropdown / TreeSelect，以及 `HOC/WithValue` + Select / Radio / Checkbox。
- **批次 2 = B 类纯展示件**：EmailInput / Password / Transition / QRCode / CapsLockTooltip /
  AbsImage 等。

每批迁入前逐个 grep 确认零 `@/` 业务 import；依赖清单按实际 import 登记，不按「看起来需要」预抄。
批次 2 起把「新增 UI 组件 = 改 componentMap + 跑 dts 生成 + 冒烟」写进 `apps/admin` 包级指引。

## Decision 4: Form / Table / CRUD / Tree 永不整体迁包

它们与 store / router / i18n / 业务同生共死，迁包等于把 app 关注点拖进包。headless 拆分是**长期
触发项**（第二个前端 app 或独立设计系统），不是顺手迁包的候选。同样不做 vben 式
`@core` ↔ `@vben` 双层薄包装——本仓包数少，双层是纯样板。

## Alternatives considered

- **维持 2026-11 的「可复用 UI 组件暂不进 packages」**：上次失败是组件注册表没同步，不是「组件
  不该进包」的证据；维持现状会把已经验证干净的 A / C 类组件继续锁在单 app 里。
- **把 `components/UI` 全量迁入（Form / Table / CRUD / Tree 一并）**：D / E 类组件依赖 store /
  router / i18n 与业务，迁包会把它们一起拖进来，正是 Decision 4 要排除的形态。
- **做 `@core` ↔ `@vben` 式双层薄包装**：本仓包数少，薄包装只增加样板与解析成本。
- **重三方随组件进包**：会把 UI 包变成「第二个 admin」，也是 cal.com / documenso 式
  `ui → lib` 反向依赖的入口；纯净度硬约束明确排除。
- **先建 dist 再迁组件**：单消费者期没有发布需求，构建产物只增加缓存与类型口径的维护面；
  源码直消费是 vben effects / soybean 的单消费者期形态。

## Consequences

- 正面：组件获得包边界，三方依赖与 app 状态不再混入；`platform-web` tags 自动保证后端不可能依赖
  UI 包；批次化让每次迁移的消费面可控。
- 负面（最高风险）：admin 的组件发现机制有三处彼此不认识——Form 的显式 componentMap、Vite 的
  component resolver、提交进仓的 `components.d.ts`。迁出组件后不同步的症状是**构建全绿、页面
  静默不渲染**，没有任何构建门禁能拦；三处同步 + 手动冒烟是每批的硬步骤。
- 中性：UI 包暂不设独立测试 runner，验收靠 admin 的 `types:check` 与生产预览手测；是否需要包级
  `test` 任务留到批次 2 之后按实际测试面决定。
- 中性：最终包名与目录组在 M1 建包批定稿；本 ADR 只固定「源码直消费 + 纯净度 + 批次划分」三条。

## 2026-12-03 追记：ADR 0037 对 Decision 2 / Decision 4 的后续

> 按 ADR 不回溯惯例，正文 Decision 不改写；本追记只声明取代关系与后续事实。

- **Decision 2 中「重三方（echarts / codemirror / tinymce 类）不进包」一句已被
  [ADR 0037](./0037-component-sinking-criteria.md) Decision 3 取代**：Vendor 的 Vue 封装
  （Mindmap / CodeMirror / CodeMirrorMerge / ECharts / Tinymce / Cropper / JSONEditor /
  LocationPicker / OSSUpload）已全部迁入 `@walnut/ui-plugin`，三方能力库按 **optional peer**
  三处登记（`peerDependencies` + `peerDependenciesMeta.optional` + `devDependencies`），
  不随组件进 `dependencies`。宿主侧契约（tinymce 的 public 资产、cropperjs 的
  `isCustomElement`、ali-oss 的 `stsProvider`）写在
  [plugin README](https://github.com/walnut-admin/walnut-admin/blob/main/packages/platform-web/ui/plugin/README.md)。
  ADR 0037 同时保留了本文的两条边界：`virtual:*` 等宿主构建期虚拟模块仍留 admin；
  组件不读宿主 store / router / api。
- **Decision 4（Form / Table / CRUD / Tree 永不整体迁包）维持有效**：Form / Table / Tree 与
  CRUD 仍在 admin `components/`，本轮只完成 headless 的最小前置解绑 —— `BaseAPIType` 迁
  `@walnut/client`（`src/api/base.ts`，HTTP 客户端函数注入），不启动 form-core / table-core。
- **Decision 1 / Decision 3 的其余约束不变**：源码直消费、`vue` / `naive-ui` 仅 peer、
  平台包与轻工具依赖、批次化迁移与三处发现机制同步仍然有效。`IWalnutTableListState` 上收
  `@walnut/contract`（`src/pagination.ts`）与 `BaseAPIType` 同属「按值前置解绑」，不改变包边界。

## Related

- [ADR 0017](./0017-package-reorganization.md) — platform-web 分组与 2026-12-01 追记（UI 删除与重建口径）
- [ADR 0005](./0005-jit-vs-build.md) — 前端 only 包 JIT（源码直消费）的原始决策
- [ADR 0028](./0028-top-level-tooling-directory.md) — 顶层目录分组，`platform-web` 组的边界前提
- [package 抽离实施计划](../plans/package-extraction-plan.md) — M1 / M2 的批次与验收
- [package 抽离调研](../industry-research/package-extraction-research.md) — 纯净度样本与三阶段构建形态
