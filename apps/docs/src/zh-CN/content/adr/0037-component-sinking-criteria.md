# ADR-0037: 组件下沉判据与业务组件留置原则

**Date:** 2026-12-03
**Status:** Accepted

## Context

ADR 0034 重建 `@walnut/ui` 后，UI 分层四包（base / composite / motion / plugin）已承载 37 个
组件。admin 的 `apps/admin/src/components/` 仍剩 42 个组件目录 / 17,384 行（2026-12-02 实测，
不含已迁四包的组件与资产文件）。是否继续下沉、下沉到哪一层、哪些永远留在 admin，需要一个
可机械执行的判据，而不是逐组件临场判断。

本 ADR 的判据直接来自 2026-12-02 的全量盘点：剩余行数的 80.6% 集中在
`Form / Table / Tree / CRUD / Global/AI / DevSettings / VerifyAuth / AppLock` 八个业务壳里，
"继续下沉"的实际含义是"把约 3,400 行可复用件从 14,000 行业务壳里剥出来"，而不是把大头迁走。

## Decision 1: 下沉判据（三层筛）

组件满足全部三层才下沉；任何一层不满足就留 admin：

1. **通用性**：组件不绑定特定业务方向——没有 store / api / router 的硬 import，
   宿主状态一律走 props 或座位（seat）注入。
2. **可参数化**：宿主耦合点能以有限 props / 座位表达。若"解耦"需要组件理解宿主业务
   （如知道 STS token 从哪个 API 来、知道菜单 store 的结构），它还没到下沉时机。
3. **消费真实性**：以真实生产消费面排优先级（非 demo 标签 / schema 使用），不以行数、
   不以"看起来通用"排。demo-only 组件下沉收益记零。

判据的机械守卫是 `lint:ui-layers`（`@/` 别名禁入、vue-i18n / 模板 `$t` 禁入、
依赖方向矩阵、optional peer 三处登记）——迁移后哪个组件违规，门禁直接红。

## Decision 2: 业务组件不下沉（红线）

以下四类**永远留在 admin**，不因"技术上可解耦"而迁移：

- **编排壳**：`Form / Table / CRUD`（三者与 store / i18n / 权限 / 字典渲染同生共死，
  合计约 4,700 行；ADR 0034 Decision 4 维持有效并扩展到 CRUD）。
- **业务薄壳**：绑定具体 API 的组件——`RoleSelect`（`@/api/system/role`）、
  `AvatarUpload`（user-profile store + AliOSS + Cropper）、`Dict`/`DictLabel` 若不完成
  generic 化则留置（本次 generic 化后下沉，见 Decision 4）。
- **宿主能力域**：`Global/*`（AI / Cap / DevSettings / ForceQuit / VerifyAuth——自带
  store、composable、util 的能力域，不是 UI 层）与 `App/*` 宿主壳件
  （AppLock / AppSearch / AppSettings / AppAuthorize / AppDarkMode / AppLocalePicker /
  AnimatedLogo）。
- **虚拟模块依赖**：依赖 `virtual:*` 或宿主构建期注入的组件——`IconPicker`
  （`virtual:icon/*`）、`LocaleSelect`（locale store + router，app 级语言切换器）。

## Decision 3: Vendor 三方封装 = plugin 子目录 + optional peer

第三方插件的 Vue 封装全部下沉，形态为**单包 `@walnut/ui-plugin` 的子目录**
（`plugin/src/components/<Name>/`，每个三方一组 optional peer），不拆兄弟包：

- 单消费方期拆 `ui-codemirror` / `ui-echarts` 类兄弟包只增加 6 份登记面（manifest、
  turbo tags、ui-layers 规则、peer 三处登记），收益不抵样板。
- optional peer 三处登记（`peerDependencies` + `peerDependenciesMeta.optional` +
  `devDependencies`）由 `lint:ui-layers` 的 `undeclared-dependency` 机械核对。
- 三个例外需要超出 peer 的契约并文档化：`tinymce`（4.4 MB public 资产不可打包，宿主自备）、
  `cropperjs`（`isCustomElement` 是消费者 Vue 编译配置）、`ali-oss`（STS provider 必须
  props 注入，包入口禁止调宿主 API）。
- 分两批：第一批不依赖 Modal 的 6 个（Mindmap / CodeMirrorMerge / CodeMirror / ECharts /
  Tinymce / Cropper）；第二批依赖 Modal 的 3 个（JSONEditor / LocationPicker / OSSUpload），
  以 Modal 先迁 composite 为前置。

## Decision 4: 本轮迁移范围（2026-12-02 拍板）

- **直接迁 5 个**：`ApiSelect`（`IWalnutTableListState` 迁 contract）、`DemoCard`、
  `ButtonRetry`、`AppFullScreen`、`AppNotAuthorized`（后两者是 Modal / Table 的前置解耦件）。
- **解耦后迁 7 个**：`Modal / Drawer / Descriptions`（advanced 三件，Modal 是 11 个文件的
  枢纽）、`Dict / DictLabel`（generic 化：收 `options` / `fetchOptions` / `tagType` props，
  字典 store 不进包；**实现偏差说明（2026-12-03）**：实际落地为 `options` / `labelResolver` /
  `loading`，`tagType` 在 `DictLabel` —— 按 ADR 不回溯惯例保留 Decision 原文）、
  `CountryCallingSelect`（geo store 改 `defaultCountry` prop）、
  `PhoneNumberInput`（libphonenumber optional peer）。
- **generic 化加做 `AreaCascader`**（3 个 area API 改 loader props），随解耦批迁 composite。
- **留置但做一项前置解绑**：`BaseAPIType`（`apps/admin/src/api/base.ts`，绑定 admin axios
  实例的 110 行）解绑迁平台包——这是将来 headless 的最小前置，本次不做 headless 本体。
- **新增两个座位**：`UI_THEME_SEAT`（dark）与 `UI_LOCALE_SEAT`（locale），支撑 Vendor 批的
  主题 / 语言参数化；不为 Dict 新增座位（props 即可，不把业务字典契约固化进 base）。
- **headless（form-core / table-core）不启动**：触发条件不变——第二个前端 app 或独立
  设计系统出现时再议。

## Alternatives considered

- **Form/Table headless 本轮启动**：逻辑层只有 534 + 373 行，真正贵的是视图层 874 + 725 行与
  类型层 616 + 495 行；单消费方期收益为零，仅保留 BaseAPIType 解绑这一最小前置。
- **Tree 迁包**：技术上最便宜的大块头（仅 i18n / permission 两个耦合点），但 ADR 0034
  Decision 4 红线一旦开口，Form/Table 的"永不迁包"失去一致性。维持红线；未来若要迁，
  单独出 ADR 例外。
- **Vendor 拆兄弟包**：见 Decision 3，单消费方期是纯样板。
- **Business 全量 generic 化**：`AvatarUpload` 三重耦合 + 仅 1 个生产页，成本/收益比最差，
  明确不做。
- **维持 Vendor 全留 admin**：用户方向明确"第三方插件的 Vue 封装都可以下沉"；optional peer
  形态已被 plugin 包（Password / SignPad）验证，扩大到 9 个是同一模式的延伸。

## Consequences

- 正面：admin `components/` 从 42 目录 / 17,384 行降到约 30 目录 / 13,500 行量级；四包的
  组件面从 37 扩到约 49；Vendor 封装获得包边界与 peer 契约。
- 负面（延续 ADR 0034 的事故教训）：组件发现的三处机制（Form componentMap、Vite resolver 的
  `UI_PACKAGE_COMPONENTS`、`components.d.ts`）依旧互不认识，每批迁移必须三处同步 + 冒烟；
  composite 的 `sideEffects` 需从 `false` 改白名单（`CountryCallingSelect/icon.css` 与
  Modal 全局样式迁入所致）。
- 中性：`LocaleSelect` 与 `AppLocalePicker` 功能重叠，两者都留 admin；`RemoteSelect` 实测
  不存在（0 命中），相关计划条目作废。

## 2026-12-03 追记：`virtual:*` 红线收口到宿主薄壳

> 按 ADR 不回溯惯例，正文 Decision 不改写；本追记只声明口径修订与后续事实。

- **Decision 2 第 4 条修订为：红线约束的是组件本体对虚拟模块的直接依赖，不是「组件永远不能
  迁」。** 把 `virtual:*` 的读取收口到宿主薄壳、以 `icons` / `sets` 这类普通 props 注入清单后，
  组件本体可按 Decision 1 的判据迁包；虚拟模块的 import 仍然只出现在宿主
  （`rg 'virtual:icon' packages/platform-web` 的源码面为 0）。这条口径取代正文里
  「`IconPicker`（`virtual:icon/*`）……永远留在 admin」的举例。
- **IconPicker 按此口径迁入 `@walnut/ui-composite`**：`virtual:icon/list` / `virtual:icon/set`
  的 import 留在 `apps/admin/src/components/Extra/IconPicker/index.vue`（薄适配器，组件本体收
  `icons: string[]` / `sets?: string[]`，`sets` 缺省时从图标前缀派生）；4 处 `$t` 改
  `useUiT()`（带英文 fallback），模板里的 naive 组件全部显式 import，本地分页取代
  `@walnut/client` 的分页 mock（该导出已删除）。admin 的三处发现机制不变：componentMap 仍指向
  适配器路径，resolver 与 `components.d.ts` 零改动。
- **Decision 2 的其余三条不变**：编排壳、业务薄壳、宿主能力域仍留 admin；`LocaleSelect`
  仍因 locale store + router 留置（与虚拟模块无关）。组级判据已同步到
  [`packages/platform-web/ui/README.md`](https://github.com/walnut-admin/walnut-admin/blob/main/packages/platform-web/ui/README.md)
  §3.2 前置与 §3.2 第 3 条。

## Related

- [ADR 0034](./0034-ui-package-phased-rebuild.md) — UI 重建的纯净度硬约束与批次划分（Decision 2
  的"重三方不进包"被本篇 Decision 3 取代，按不回溯惯例原文不改，取代关系在此声明）
- [ADR 0017](./0017-package-reorganization.md) — platform-web 分组
- [UI 分层架构计划](../plans/ui-layer-architecture-plan.md) — 四包容器与座位契约
- [`packages/platform-web/ui/README.md`](https://github.com/walnut-admin/walnut-admin/blob/main/packages/platform-web/ui/README.md) —
  组级准入判据（§3 将随本轮更新）
- [package 抽离实施计划](../plans/package-extraction-plan.md) — 主计划与遗留项登记
