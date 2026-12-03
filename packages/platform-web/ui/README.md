# `packages/platform-web/ui` —— UI 目录组容器

> 本目录是 **UI 组件族的目录组容器**：自身**没有 `package.json`**，不是 workspace 包；
> 它装的是按层拆开的子包，并持有本族**唯一的组级规则真源**。
> 分层模型与准入判据以本篇为准；包形态的既有约束（源码直消费 / peer 策略 / 纯净度）以
> [ADR 0034](../../../apps/docs/src/zh-CN/content/adr/0034-ui-package-phased-rebuild.md) 为准；
> 迁移顺序见 [UI 层级架构计划](../../../apps/docs/src/zh-CN/content/plans/ui-layer-architecture-plan.md)。

|                |                                                                                                                                                                                                                                                                                |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 目录           | `packages/platform-web/ui`（容器；无 manifest，不参与 turbo / boundaries 的包图）                                                                                                                                                                                              |
| 子包           | [`base/`](./base/README.md) → `@walnut/ui`（沿用包名，消费方零改动）；[`composite/`](./composite/README.md) → `@walnut/ui-composite`（P2a 起）；[`motion/`](./motion/README.md) → `@walnut/ui-motion`（P3 起）；[`plugin/`](./plugin/README.md) → `@walnut/ui-plugin`（P4 起） |
| 组级文件       | `README.md`（本文件，规则真源）、`tsconfig.json`（仅转发，见 §6）                                                                                                                                                                                                              |
| workspace 登记 | `pnpm-workspace.yaml` 的 `packages` 必须含 `packages/platform-web/ui/*`（`packages/platform-web/*` 只覆盖下一级，匹配不到子包）                                                                                                                                                |

## 1. 为什么是目录组多子包

单包多入口形态下，只要任意一个文件 import 了 `vue-i18n`，**整个 TS program** 就会获得
`ComponentCustomProperties.$t` 的类型增强 —— base 层写 `$t` 也能过 `vue-tsc`，分层守卫当场失效。
拆成独立子包后，base 的 program 里没有 `vue-i18n`，任何 `$t` 都是 TS2339。

本仓**只借组形态，不借构建**：仍按 ADR 0034 源码直消费，不做每包 Vite build，也不做 facade 包。

## 2. 六层模型

| 层 id          | 定义                                                        | 落地形态         | 典型组件                                                                                                                     |
| -------------- | ----------------------------------------------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `ui-base`      | naive 透传 + 零依赖的静态展示原语                           | 包（P0 起）      | DatePicker / InputNumber / Switch / DynamicTags / TimePicker / Arrow / Title                                                 |
| `ui-composite` | 在 naive / base 之上追加契约或能力，产出新的字段 / 展示契约 | 包（P2 起）      | Select / TreeSelect / Dropdown / ButtonGroup / Card / EmailInput / IconPicker / QRCode / CountryCallingSelect / AreaCascader |
| `ui-motion`    | 过渡、翻牌、滚动文本等**时间维度**的展示                    | 包（P3 起）      | Transition / Flipper / FlipClock / TextScroll                                                                                |
| `ui-plugin`    | 以三方库为能力核心的封装                                    | 包（P4 起）      | Password（zxcvbn）/ SignPad（signature_pad）/ Vendor 封装（CodeMirror / ECharts / Tinymce / Cropper / OSSUpload …）          |
| `ui-advanced`  | 复杂表单 / 表格 / 树 / 弹层编排                             | **admin 目录层** | Form / Table / Tree / CRUD                                                                                                   |
| `ui-business`  | 依赖 api / store / router / 业务 i18n 的业务组件            | **admin 目录层** | Dict / DictLabel（仅取数薄壳）/ RoleSelect / AvatarUpload / LocaleSelect                                                     |

`App/`、`Global/`、`Global/AI` 是**宿主应用面**，不属于这六层；不要为了「归层」把它们塞进 `ui-business`。

## 3. 准入判据（按顺序问，命中即停）

### 3.1 「透传」的定义（避免按行数 / 组合密度判断）

透传 = 消费方的调用形态与值语义仍是 naive / base 的：既有的 props / slots / events 语义不变，
`v-model` 的值类型不变，新增的只有可选的自包含便利。满足这一条，即使内部有少量自包含的展示 /
交互便利（Input 的 `copiable`、ColorPicker 的 eyedropper、AbsImage 的 blob→base64、Button 的
权限座位），仍是 base。

以下任一发生，就不再是透传，落 composite：

- **调用形态变了**：options 数组替代子件 / slot、groups 数组、slot 作用域、命令式 inst；
- **值语义变了**：`valueType`（`@walnut/hoc/valueCodec` 的标量转换，Radio / Checkbox / Select
  用它接 `defineModel`）、TreeSelect 的 indeterminate 回填；分隔符序列化归 Form 层 codec，
  不改变 base 的透传判据；
- **引入跨渲染状态**：倒计时 / 持久化 / 异步请求 / 展开键派生；
- **消费 composite 及以上能力**：composite+ 组件、`@walnut/hoc`、`@walnut/ui-motion`；
- **消费 i18n 文案座位**（base 的文案一律走 props；permission 等非文案座位不在此列）。

**行数与组合密度不是判据**：DatePicker（14 行、单 naive）是 base 的极点；Checkbox
（`index.vue` 20 行，公开导出是接 `valueCodec` 的 options 组件）是 composite 的极点；
ButtonGroup（17 行、只组合 base Button）是 composite 的最薄样本；Scrollbar（单 `NScrollbar` +
命令式 inst + 无障碍座位）证明 composite 不等于「组合 ≥2 个组件」。

### 3.2 判定顺序

**前置：先算全依赖面。** 组件 import 的模块之外，**模板标签经 resolver 解析到的组件、组合到的
admin 组件、宿主构建期虚拟模块（`virtual:*`）都算依赖**。命中 admin 组件 / `virtual:*` / `@/`
业务面且解耦不掉 → **留 admin**。虚拟模块的读取若能收口到宿主薄壳、以普通 props 注入清单
（IconPicker 的 `icons` / `sets`），组件本体就不算「依赖 `virtual:*`」，可按后续条目继续判定 ——
2026-12-03 R5 批即按此口径把 IconPicker 迁入 composite，`apps/admin/src/components/Extra/IconPicker/`
只留注入虚拟清单的适配器。

1. 有 `@/store` / `@/router` / `@/api` / `@/locales` / `vue-i18n` / `$t`？→ 先判断能否用
   props / inject 解耦；解耦不掉 → `ui-business`，不进包。
2. import 了**轻三方能力库**（zxcvbn / signature_pad / html-to-image / libphonenumber 类）？→
   `ui-plugin`，能力库走 **optional peer**（不进 `dependencies`）。
3. import 了**重三方**（cropperjs / echarts / codemirror / tinymce / ali-oss / mind-elixir /
   json-editor-vue 一类）？→ `ui-plugin`（ADR 0037 Decision 3 取代 ADR 0034 的「重三方留
   admin」）：三方库走 **optional peer**，宿主 public 资产（如 tinymce 脚本）
   与消费者编译配置（cropperjs 的 `isCustomElement`）留在消费方并在 plugin README 记契约。
   **`virtual:*` 等宿主构建期虚拟模块的 import 仍留 admin**；读取收口到宿主薄壳、以 props
   注入清单后，组件本体不受此限（参见 §3.2 前置与 IconPicker）。
4. 命中 §3.1 的任一「不再透传」触发面（调用形态 / 值语义 / 跨渲染状态 / composite+ 能力 /
   i18n 文案座位）？→ `ui-composite`。**组合本身不是判据**：2026-12-03 复核时 30 个 composite
   组件中只有 10 个直接 import base 组件，其余靠追加的契约 / 能力落层；base 组件之间互相组合
   不算越层。
5. 只 import `naive-ui`、轻工具与平台包（`@walnut/client` / `@walnut/types` / `@walnut/utils` /
   `@walnut/contract`），且仍是透传（§3.1）；或是零依赖的静态展示原语？→ `ui-base`。
6. 不 import `naive-ui`、且做过渡 / 动画 / 滚动等**时间维度**的展示？→ `ui-motion`。
7. 有 Table / Form / CRUD 级编排，或 import `@walnut/contract` 的分页 / 校验契约？→ `ui-advanced`。

**都不命中 → 留 admin**：不要为了「归层」把它硬塞进最接近的包。

**plugin 内的业务子件必须通过 slot / props 注入，不得内嵌 admin 组件。** `PhoneNumberInput`
曾因此留在宿主：本体只是 libphonenumber 的轻封装，但内嵌了读 store 的 `CountryCallingSelect`。
B3 批先把 `CountryCallingSelect` 的 geo store 解耦成 `defaultCountry` prop 并迁入 composite，
`PhoneNumberInput` 才随之内嵌包内子件迁入 plugin。需要共享子件时，把它做成 props / slot，或先把
子件本身解耦。

**宿主状态一律走座位**：i18n / permission / message / accessibility / theme / locale / form-item 的
`InjectionKey` 与 composable 都住在 base 包的 `src/*.ts`（`@walnut/ui/<seat>` 可达），
逐座位契约、fallback 与消费者见 [base README](./base/README.md)。组件需要新的宿主能力时，
先加座位，不要在包内 import 宿主 store / router / api。form-item 是 per-field 座位：由 FormItem
包装层 provide，而不是宿主 bootstrap。

**轻三方白名单**只有五项：`vue`、`@vueuse/core`、`easy-fns-ts`、`lodash-es`、`@iconify/vue`。
平台包（`@walnut/client` / `@walnut/contract` / `@walnut/types` / `@walnut/utils`）不算三方，
按实际 import 登记。**体积不是判据，import 才是**：Button / Icon 这类小文件带宿主 store 的组件
必须先解耦，不能凭「看起来像 base」进包。

## 4. 依赖方向矩阵（目标态）

| 依赖方 ↓ / 被依赖 → | `@walnut/ui` | ui-composite | ui-motion | ui-plugin | `@walnut/hoc` |
| ------------------- | ------------ | ------------ | --------- | --------- | ------------- |
| `@walnut/ui`        | —            | ✗            | ✗         | ✗         | ✗             |
| ui-composite        | ✓            | —            | ✓         | ✗         | ✓             |
| ui-motion           | ✗            | ✗            | —         | ✗         | ✗             |
| ui-plugin           | ✓            | ✓            | ✓         | —         | ✓             |
| admin               | ✓            | ✓            | ✓         | ✓         | ✓             |

**过渡态已结束（2026-12-02 P2a）**：M1 迁入的 composite 类组件（Radio / Checkbox / Select /
TreeSelect / Dropdown）已平移到 `@walnut/ui-composite`，矩阵正式生效。P2b 又从 admin 迁入
ButtonConfirm / ButtonGroup / ButtonRetry（纯展示件）/ IconButton / Card / Copy / VerifyCode /
CapsLockTooltip / EmailInput / Scrollbar，composite → base 的边（`@walnut/ui`）由此真正使用。
P3 落地 `@walnut/ui-motion`（Transition / Flipper / FlipClock / TextScroll 与过渡名常量），
composite → motion 的边（QRCode / JSON / TransitionSelect）随之启用；motion 是四层包里唯一
**peer 只有 `vue`** 的层，且禁止 import `naive-ui`。
P4 落地 `@walnut/ui-plugin`（Password / SignPad），plugin → base / composite 的边
（`useUiT` / CapsLockTooltip / Icon）随之启用；三方能力库走 **optional peer**，不进
`dependencies`。B3 批把 `CountryCallingSelect` 解耦后迁入 composite、`PhoneNumberInput`
（libphonenumber optional peer）迁入 plugin，plugin → composite 的边由此真正使用，
见 [plugin README](./plugin/README.md)。B4 批起按 ADR 0037 Decision 3 把 Vendor 封装
（Mindmap / CodeMirrorMerge / CodeMirror / ECharts / Tinymce / Cropper …）迁入 plugin：
主题 / 语言 / 无障碍偏好分别走 base 的 `useUiDarkMode` / `useUiLocale` / `useUiReducedMotion`
座位，宿主 public 与编译配置契约写在 plugin README。B5 批收尾依赖 Modal 的三个
（JSONEditor / LocationPicker / OSSUpload，Modal 已在 B2 迁 composite）：JSONEditor 的暗色 CSS
随包分发（plugin 的 `sideEffects` 因此扩到 `**/*.css`），LocationPicker 的 AK / 中心点走 props，
OSSUpload 的 STS provider 走 props 且 `AliOSSClient` 单独子路径导出；admin 的 `Vendor/` 目录清空。
`pnpm walnut lint:ui-layers` 的依赖方向规则会按本表逐包核对 import；新增依赖前先查这张表，
不要在层与层之间开反向边。

## 5. 层内禁止面与机械守卫

| 守卫                         | 作用                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 包边界 + `hoist: false`      | base 的 program 里没有 `@/` 别名与 `vue-i18n`，写错 import 在解析 / 类型阶段就失败                                                                                                                                                                                                                                                                                                |
| `vue-tsc`                    | i18n 的天然探针：base 里写 `$t` 必是 TS2339。**不要**为消音给 base 加 `vue-i18n` 类型依赖                                                                                                                                                                                                                                                                                         |
| `pnpm walnut lint:ui-layers` | 逐子包扫源码：`@/` 别名、`vue-i18n` import、`.vue` 模板里的 `$t(`、`@walnut/ui/src/...` 深路径、**`naive-ui/(es\|lib)/...` 私有路径**、**跨层依赖方向（§4 矩阵）**、**motion 的 `naive-ui`（源码 + `package.json`）**、**plugin 的裸 import 必须在 manifest 三个依赖字段之一声明**、**plugin 的 optional peer 三处登记（peer / meta / dev，版本同为 `catalog:`）** —— 报文件 + 行 |
| `naive-ui` 私有路径          | `naive-ui/(es\|lib)/...` 不在 naive 的 exports 契约里，类型与组件只能从根入口取（根入口缺的派生类型在 `apps/admin/src/types/naive.ts` 按公开类型重组）。扫描 `apps/admin/src\|types/**` 与四个 UI 子包 `src/**`；存量 allowlist 已清零，规则保留防回流                                                                                                                            |
| `pnpm walnut boundaries`     | 包级方向由 M6 的三轴 tag（`kind-lib` + `platform-web`）表达；层间方向（§4 矩阵）由 `lint:ui-layers` 逐包核对，`layer-*` 轴为 L3/L5 预留、当前未启用                                                                                                                                                                                                                               |
| 显式 import naive 组件       | base 层禁止依赖宿主的 NaiveUiResolver 解析 `<n-…>`（第二个消费方必须能自包含）                                                                                                                                                                                                                                                                                                    |

`lint:ui-layers` 的扫描面是 `packages/platform-web/ui/*/src/**` 与 `apps/admin/src|types/**`
（admin 侧只查 UI 包深路径与 naive 私有路径），新增子包自动纳入，不需要改脚本。

**`sideEffects` 逐包声明（M4）**：`@walnut/ui`、`@walnut/ui-motion` 与 `@walnut/ui-composite` 有非空
`<style>` 块或 CSS import（base：Arrow 的旋转 / 过渡规则、Icon 的 `svg { outline: none }`；motion：
TextScroll 的全局 `@keyframes text_scroll_horizontal`、FlipClock / Flipper 的 scoped 样式；composite：
Modal 的全屏 `.modal-fullscreen` 规则与 CountryCallingSelect 的 `icon.css` 国旗样式），声明为
`["**/*.vue", "**/*.css"]`；`@walnut/ui-plugin` 声明为
`["**/on-demand.ts", "**/*.css"]`：**ECharts 的 `on-demand.ts` 在 import 时执行
`echarts.use([...])`**，B5 迁入的 **JSONEditor 又带 `json-editor-dark.css`**（随组件 import 的暗色
主题变量）。不写 `false` —— 否则支持 `sideEffects` 的打包器会把注册树与主题样式一起树摇掉。
**触发条件**：任一标 `false` 的子包新增非空 `<style>` / CSS import / 有副作用的模块，
必须同步把该包改成白名单 —— 否则支持 `sideEffects`
的打包器会把样式或副作用树摇掉（对外发布前尤其危险；当前 admin 的 Vite 8 构建只在裸包名解析处应用
`sideEffects`，相对 CSS import 不受影响，所以构建绿灯不能证明这条声明安全）。

## 6. 容器为什么有一份 `tsconfig.json`

Vite 8 / rolldown 在 transform `.vue` 时会解析 tsconfig，且实测会**越过包根再找一层**：
容器缺 tsconfig 时 `.vue` transform 全档失败。因此容器放一份**仅转发**的 `tsconfig.json`
（`extends` 到 `@walnut/tsconfig/vue.json`），它**不参与 typecheck** —— 子包自己的
`tsconfig.json` 才是类型检查的真源。判据由 admin 的生产构建验证（构建绿 = 解析正常）。

## 7. 新建子包必须过的登记面

1. `pnpm-workspace.yaml`：`packages` 的 glob 已覆盖 `packages/platform-web/ui/*`；把新包加入
   `versioning.fixed`（`versioning-config.test.ts` 会核对组成员与有 version 的包逐名相等）。
2. `tooling/commitlint-config/index.ts` 的 `SCOPES` 加新 scope；`knip.config.ts` 的 `workspaces`
   加 `'packages/platform-web/ui/<子包>'`。
3. 子包自己的 `package.json` / `turbo.json` / `tsconfig.json` / `eslint.config.ts` / `README.md`，
   `turbo.json` 的 tags 用三轴口径 `["kind-lib", "platform-web"]`（`lint:turbo-cache` 按目录前缀与轴覆盖断言）。
4. 消费方（`apps/admin/package.json`）按需加 `workspace:*` 依赖；exports 一律 `./*` 子路径通配，
   不建 barrel。
5. 文档三处（架构页包表 / 目录树 / package-scripts）与 `check-doc-refs.ts` 的
   `ALLOWED_MISSING_PACKAGES`：落地前加入、落地后删除。

## 8. 相关

- [base 子包](./base/README.md)（`@walnut/ui`）
- [composite 子包](./composite/README.md)（`@walnut/ui-composite`）
- [motion 子包](./motion/README.md)（`@walnut/ui-motion`）
- [plugin 子包](./plugin/README.md)（`@walnut/ui-plugin`）
- [ADR 0034：`@walnut/ui` 分批重建](../../../apps/docs/src/zh-CN/content/adr/0034-ui-package-phased-rebuild.md)
- [UI 层级架构计划](../../../apps/docs/src/zh-CN/content/plans/ui-layer-architecture-plan.md)
- [M1 迁移计划](../../../apps/docs/src/zh-CN/content/plans/ui-package-m1-plan.md)
