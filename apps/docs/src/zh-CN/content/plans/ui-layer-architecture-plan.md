# UI 层级架构计划（M2 · UI 分层专项）

> **定位**：把 `@walnut/ui` 从「一个包装了 M1 迁入组件的包」升级为**按层组织、按层约束**的架构专项。M2 因此不再是「再迁一批纯展示件」——`$t` 报错只是第一道裂缝，真正要回答的是：哪些组件属于同一层、层与层靠什么隔离、i18n 归谁、Form/Table 的红线怎么在新结构里表达。
> **读者**：仓库所有者（§9 待拍板）、执行 M2 的 agent（§8 是顺序，§5 是目标形态）。
> **权威边界**：分层模型与准入判据的**现行真源**是 [UI 目录组 README](https://github.com/walnut-admin/walnut-admin/blob/main/packages/platform-web/ui/README.md)（§3 判据 + §4 矩阵）；本篇 §3 保留判定顺序与设计理由，与组级冲突时以组级为准。包形态的既有约束（源码直消费 / peer 策略 / 纯净度硬约束）以 [ADR 0034](/content/adr/0034-ui-package-phased-rebuild) 为真源；M1 的迁移卡与三处同步机制见 [M1 计划](./ui-package-m1-plan.md)；批次骨架与 M2 的原始定义见 [主计划](./package-extraction-plan.md)。与代码冲突时以代码为准并回改本篇。
> **状态**：**P0–P5 已实施（2026-12-02）；B1–B5 组件下沉已实施（2026-12-03）；R5 IconPicker 迁 composite 已实施（2026-12-03）**。2026-12-02 用户给出五层方向并拍板四包方案；P0–P5、B1–B5 与 R5 均已落地（见下方「实施结果」），代码与文档以实施后口径为准。
> **口径**：本篇所有文件数 / 行数 / 依赖命中 / `$t` 处数均为 **2026-12-02 实测**（遍历 `apps/admin/src/components` 下 `.vue` / `.ts` / `.tsx`，按组件目录聚合；依赖按命中文件数计，`$t(` 按出现次数计）。数字会随迁移变化，执行时以代码为准。

## 实施结果

### P0–P5（2026-12-02）

P0–P5 已全部落地。本篇此后是**判据说明（§3–§6）+ 执行记录（§7 / §8）**的混合体：准入判据的现行真源在组级 README，本篇保留判定顺序与理由；迁移路线只作历史。

- **四包结构**：`packages/platform-web/ui/` 是目录组容器（无 `package.json`，不参与 turbo 包图），下挂 `base/`（`@walnut/ui`）、`composite/`（`@walnut/ui-composite`）、`motion/`（`@walnut/ui-motion`）、`plugin/`（`@walnut/ui-plugin`）四个源码直消费子包。组级规则真源在 `packages/platform-web/ui/README.md`，逐包事实在各子包 README。
- **P0–P5 结束时的组件归属**：base = DatePicker / InputNumber / Switch / DynamicTags / TimePicker / Input / ColorPicker / AbsImage / Icon / Message / Title / Arrow / Button；composite = Select / TreeSelect / Dropdown / Radio / Checkbox / ButtonConfirm / ButtonGroup / ButtonRetry / IconButton / Card / Copy / VerifyCode / CapsLockTooltip / EmailInput / Scrollbar / QRCode / JSON / TransitionSelect；motion = Transition / Flipper / FlipClock / TextScroll（+ 过渡名常量）；plugin = Password / SignPad。**这一行是 P0–P5 快照，B 批之后以本节「B1–B5」为准。**
- **P0–P5 结束时的 advanced / business 归属**：Form / Table / Tree / Descriptions / Modal / Drawer / CRUD / ApiSelect，以及 Dict / DictLabel / RoleSelect / AvatarUpload / AreaCascader / LocaleSelect 等留 admin；workspace 里没有 advanced / business 包。
- **P5 收尾**：`ApiSelect` 的消息能力改为 `@walnut/ui/message` 的 inject 座位（不再直连 admin 的 `useAppMessage`），为第二个前端 app 留出替换点；Form / Table 的 headless 拆分保持长期触发项（第二个前端 app 或独立设计系统）。

### B1–B5（2026-12-03）

B1–B5 在 P0–P5 的四包结构上按 [ADR 0037](/content/adr/0037-component-sinking-criteria) 完成组件下沉与 Vendor 封装搬迁。组件归属以各包 `src/components/` 目录与 README 为判据，本节只记批次动作。

- **B1（判据与前置解绑）**：ADR 0037 固化三层下沉判据；`BaseAPIType` 解绑宿主 axios 实例并迁 `@walnut/client`（`src/api/base.ts`，HTTP 客户端函数注入），`IWalnutTableListState` 上收 `@walnut/contract`（`src/pagination.ts`）。headless 本体不启动。
- **B2（composite 解耦批）**：ApiSelect / DemoCard / ButtonRetry（倒计时包装补全）/ AppFullScreen / AppNotAuthorized / DictLabel / Dict / Modal / Drawer / Descriptions 迁 composite；Dict / DictLabel 的字典取数与缓存留 admin 薄壳，Modal 的 `.modal-fullscreen` 让 composite 首次有非空样式、`sideEffects` 改白名单。
- **B3（composite / plugin 解耦批）**：CountryCallingSelect 的 geo store 改 `defaultCountry` prop 后迁 composite；AreaCascader 的三个 area API 改 loader props 后迁 composite；PhoneNumberInput（`libphonenumber-js` optional peer）迁 plugin。
- **B4（Vendor 第一批 + 两个座位）**：base 新增 `UI_THEME_SEAT` / `UI_LOCALE_SEAT`；Mindmap / CodeMirrorMerge / ECharts / Tinymce / Cropper / CodeMirror 迁 plugin，暗色 / 语言 / reducedMotion 分别走 theme / locale / accessibility 座位，能力库按 optional peer 三处登记。
- **B5（Vendor 收尾）**：JSONEditor / LocationPicker / OSSUpload 迁 plugin；JSONEditor 的暗色 CSS 随包（plugin `sideEffects` 扩到 `**/*.css`），LocationPicker 的 AK / 中心点 props 化，OSSUpload 的 STS 改 `stsProvider` prop 且入口不再调宿主 API；admin `components/Vendor/` 清空。
- **R5（IconPicker 收口适配器）**：宿主虚拟图标清单的读取留在 admin 薄适配器（`apps/admin/src/components/Extra/IconPicker/index.vue`），组件本体收 `icons` / `sets` props 迁 composite；ADR 0037 Decision 2 第 4 条按追记修订为「红线约束组件本体对 `virtual:*` 的直接依赖」，admin 三处发现机制零改动。
- **终态归属**：base 承接 naive 透传 / 零依赖原语，并持有 i18n / permission / message / accessibility / theme / locale 座位；composite 承接「在 naive / base 之上追加契约」的一层；motion 承接动效件与过渡名常量；plugin 承接三方能力封装。admin 残留 `UI/`（Form / Table / Tree）、`Advanced/`（CRUD / RoleSelect）、`Business/`（Dict / DictLabel 薄壳 + AvatarUpload）、`Extra/`（IconPicker 薄适配器 / LocaleSelect）、`App/` 与 `Global/` 宿主壳件。
- **不做**：Form / Table / CRUD / Tree 仍留 admin（ADR 0034 Decision 4 维持有效）；LocaleSelect / AvatarUpload 留 admin（宿主能力 / 业务薄壳）；headless（form-core / table-core）不启动；Tree 不迁。
- **既有行为遗留（已收口）**：CodeMirror 默认词条已移入包内（`CodeMirror/langs/zh-CN.ts`，默认加载器不再读宿主 public）；LocationPicker 标题改用宿主已有的 `app.base.location`（带英文 fallback）。两条均从「UI 分层遗留」移入架构待办的「已彻底关闭」，证据见 [architecture-todo](../monorepo/architecture-todo.md)。

## 0. 结论速览

| #   | 结论                                                                                                                                                   | 落点      |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | --------- |
| D1  | 分六层：`ui-base` / `ui-composite` / `ui-motion` / `ui-plugin` / `ui-advanced` / `ui-business`；**前四层设包，后两层留 admin**（不设包）               | §3        |
| D2  | 包粒度走**目录组多子包**（参考仓同构），不是单包多入口。决定性理由：i18n 类型泄漏会让分层守卫在单包形态下失效                                          | §4        |
| D3  | `@walnut/ui` **保留名字**作为 base 层（不 rename）：P0 的组容器化对消费方零改动；改名收益只是命名一致，成本是几十处引用与一条永久 allowlist            | §7        |
| D4  | 包层**一律禁止模板 `$t`**（含未来 business 包）：base 文案全走 props；composite 起可用 inject 座位；business 若成包用显式 `vue-i18n` peer，仍禁止 `$t` | §6        |
| D5  | Form / Table / CRUD / Tree **永不整体迁包**；红线由「准入判据 + 目标树没有 `ui-advanced` 包 + 新增包必须过登记面」三处表达，而不是一句口号             | §3.2 / §8 |

## 1. 实测：admin 组件全景（2026-12-02）

| 目录        | 文件 | 行数 | 职责                             | 代表组件（行数）                                                                                                                                  |
| ----------- | ---- | ---- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `UI/`       | 80   | 5873 | naive 透传 + 表单/表格/树骨架    | Form 2184 / Table 2137 / Tree 529 / Descriptions 193 / Modal 155 / Drawer 114 / Input 101 / IconButton 89 / Icon 85                               |
| `Extra/`    | 70   | 2873 | 单一功能的展示件与输入件         | CountryCallingSelect 509 / FlipClock 305 / IconPicker 280 / TextScroll 222 / PhoneNumberInput 198 / Scrollbar 191 / Password 175 / EmailInput 130 |
| `Advanced/` | 9    | 657  | 请求驱动的业务选择与 CRUD        | CRUD 427 / ApiSelect 195 / RoleSelect 35                                                                                                          |
| `Business/` | 11   | 360  | 字典 / 地区 / 上传               | AvatarUpload 128 / Dict 99 / AreaCascader 88 / DictLabel 45                                                                                       |
| `App/`      | 31   | 1321 | 应用壳（锁屏 / 搜索 / 设置）     | AppLock 724 / AppSearch 224 / AppSettings 69                                                                                                      |
| `Global/`   | 89   | 6926 | 全局能力（AI / 验证 / 开发面板） | AI 4537 / DevSettings 1163 / VerifyAuth 1083                                                                                                      |
| `Vendor/`   | 33   | 1904 | 三方库封装                       | OSSUpload 404 / Cropper 297 / SignPad 282 / LocationPicker 207 / CodeMirror 193 / Tinymce 150 / ECharts 140                                       |

三个直接结论：

1. **`UI/` 不是「一层」**。Form / Table / Tree 是复杂编排，Button / Icon 又带宿主 store（见 §2），真正符合「naive 薄封装」的只是其中一小撮。
2. **`Extra/` 也不是「一层」**。它同时装着零依赖的展示件（Title / Flipper / Transition）、要三方能力的输入件（Password / PhoneNumberInput）、以及直接读 store + router 的应用件（LocaleSelect）。
3. **`App/` 与 `Global/` 不属于五层模型**。它们是宿主应用面（锁屏、设置、AI 面板），不应被「ui-business」这个筐吸进去；`Global/AI` 更像参考仓的 `design/ai-agent` 那种独立能力域，将来若拆分是另一个专项。

## 2. 实测：依赖特征与 `$t`

依赖命中（文件数）与 `$t` 出现次数：

| 标记                       | `UI/` | `Extra/` | `Advanced/` | `Business/` | `App/` | `Global/` | `Vendor/` |
| -------------------------- | ----- | -------- | ----------- | ----------- | ------ | --------- | --------- |
| `naive-ui`                 | 23    | 14       | 1           | 1           | 3      | 3         | 2         |
| `@/store`                  | 11    | 3        | 1           | 1           | 11     | 14        | 4         |
| `@/router`                 | 1     | 1        | 0           | 0           | 3      | 0         | 0         |
| `@/api`                    | 0     | 0        | 2           | 1           | 1      | 4         | 1         |
| `@/locales` / `useAppI18n` | 11    | 3        | 0           | 2           | 3      | 3         | 3         |
| `$t(` 出现次数             | 17    | 15       | 0           | 2           | 18     | 12        | 2         |

关键事实（逐条都能复现）：

1. **`$t` 共 66 处、分布在 28 个文件**（2026-12-02 实测）。最重的不是 Extra，而是 `UI/Table`（10 处，3 个文件）、`App/AppLock`（9 处）、`Global/Cap`（5 处）。
2. **包内阻断只有 5 处**：`EmailInput` 1 处（placeholder）、`CapsLockTooltip` 1 处（tooltip 文案）、`QRCode` 3 处（expired / refresh / success）。这与 M1 批次 2 在包内跑 vue-tsc 报的 **5 处 TS2339** 一一对应（2026-12-02 六路计划实测）。
3. **直接 import `vue-i18n` 的只有 1 个文件**（`UI/Table` 的 `actions.vue`），其余 24 个文件走 `@/locales/index` 的 `useAppI18n`。也就是说：仓里绝大多数 i18n 消费是**宿主包装**，不是引擎直连——这正是包层可以零 i18n 的事实基础。
4. **`UI/Button` 与 `UI/Icon` 是「看起来像 base、实际上带宿主」的典型**：Button 用 `@/store/.../user-permission` 做 `auth` 权限判断（65 行），Icon 用 `@/store/.../user-preference` 的 `getFontSize` 做 px→rem（85 行）。行数少 ≠ 纯净，**准入必须看 import，不看体积**。
5. **`@/const/transition` 有 7 处 import**：2 处值消费（`Extra/TransitionSelect`、`store/.../setting-scope`）+ 5 处类型消费（Transition 自身、Form 2 处、2 个 demo 页）。这是「特殊组件层」跨 admin 的边界案例，迁 motion 层时必须一起上收。
6. **已迁 10 个组件里 7 个依赖宿主的 NaiveUiResolver**：Checkbox / Radio / DatePicker / InputNumber / Select / Dropdown / TreeSelect 的模板写 `<n-…>` 却不 import 组件，靠 admin 的 `NaiveUiResolver` 在构建期解析。包不是自包含的——第二个消费方必须复刻同样的 resolver 配置。base 层应改为**显式 import naive 组件**。

## 3. 分层模型与准入判据

### 3.1 六层定义

| 层 id          | 定义                                                        | 落地形态         | 典型组件                                                                                                            |
| -------------- | ----------------------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------- |
| `ui-base`      | naive 透传 + 零依赖的静态展示原语（Arrow / Title 类）       | 包（P0 起）      | DatePicker / InputNumber / Switch / DynamicTags / TimePicker / Arrow / Title                                        |
| `ui-composite` | 在 naive / base 之上追加契约或能力，产出新的字段 / 展示契约 | 包（P2 起）      | Select / TreeSelect / Dropdown / ButtonGroup / Card / EmailInput / QRCode                                           |
| `ui-motion`    | 过渡、翻牌、滚动文本等**时间维度**的展示                    | 包（P3 起）      | Transition / Flipper / FlipClock / TextScroll                                                                       |
| `ui-plugin`    | 以三方库为能力核心的封装（轻 / 重能力库均走 optional peer） | 包（P4 起）      | Password（zxcvbn）/ SignPad（signature_pad）/ Vendor 封装（CodeMirror / ECharts / Tinymce / Cropper / OSSUpload …） |
| `ui-advanced`  | 复杂表单/表格/树/弹层编排                                   | **admin 目录层** | Form / Table / Tree / CRUD                                                                                          |
| `ui-business`  | 依赖 api / store / router / 业务 i18n 的业务组件            | **admin 目录层** | Dict / DictLabel（仅取数薄壳）/ RoleSelect / AvatarUpload / LocaleSelect                                            |

`App/`、`Global/`、`Global/AI` 是**宿主应用面**，不在这六层里；不要为了「归层」把它们硬塞进 `ui-business`。

### 3.2 判定顺序（可机械执行）

对每个待迁组件按顺序问，命中即停。**先算全依赖面**：组件 import 的模块之外，**模板标签经
resolver 解析到的组件、组合到的 admin 组件、宿主构建期虚拟模块（`virtual:*`）都算依赖**。
命中 admin 组件 / `virtual:*` / `@/` 业务面且解耦不掉 → **留 admin**。

1. 有 `@/store` / `@/router` / `@/api` / `@/locales` / `vue-i18n` / `$t`？→ **先判断能否用 props / inject 解耦**（如 Button 的 `auth`、Icon 的 `getFontSize`、Scrollbar 的 `reducedMotion`）；解耦不掉 → `ui-business`，不进包。
2. import 了**轻三方能力库**（zxcvbn / signature_pad / html-to-image / libphonenumber 类）？→ `ui-plugin`，能力库走 **optional peer**（不进 `dependencies`）。
3. import 了**重三方**（cropperjs / echarts / codemirror / tinymce / ali-oss / mind-elixir /
   json-editor-vue 一类）？→ `ui-plugin`，能力库走 **optional peer**（ADR 0037 Decision 3 取代
   ADR 0034 的「重三方留 admin」）；宿主 public 资产（如 tinymce 脚本）与消费者
   编译配置（cropperjs 的 `isCustomElement`）留在消费方。**`virtual:*` 等宿主构建期虚拟模块仍留
   admin**。
4. 命中**组级 README §3.1** 的任一「不再透传」触发面（调用形态 / 值语义 / 跨渲染状态 /
   composite+ 能力 / i18n 文案座位）？→ `ui-composite`。**组合本身不是判据**：base 组件之间
   互相组合仍留 base（ButtonGroup 落 composite 是因为 `groups` 数组改变了调用形态，不是组合了 Button）。
5. 只 import `naive-ui`、轻工具（`vue` / `@vueuse/core` / `easy-fns-ts` / `lodash-es` / `@iconify/vue`）
   与平台包（按实际 import 登记），且仍是透传（组级 README §3.1）；或是零依赖的静态展示原语？→ `ui-base`。
6. 不 import `naive-ui`、且做过渡 / 动画 / 滚动等**时间维度**的展示？→ `ui-motion`。
7. 有 Table / Form / CRUD 级编排，或 import `@walnut/contract` 的分页/校验契约？→ `ui-advanced`。

**都不命中 → 留 admin**：不要为了「归层」硬塞进最接近的包。

**plugin 内的业务子件必须通过 slot / props 注入，不得内嵌 admin 组件。** `PhoneNumberInput`
曾是反例：本体只是 libphonenumber 的轻封装，但内嵌了读 store 的 `CountryCallingSelect`，整个组件
只能留在宿主。B3 批按「先解耦子件再一起迁」处理 —— `CountryCallingSelect` 的 geo store 改
`defaultCountry` prop 后迁 composite，`PhoneNumberInput` 随之内嵌包内子件迁 plugin。需要共享子件
时，把它做成 props / slot，或先把子件本身解耦。

**轻三方白名单**只有五项：`vue`、`@vueuse/core`、`easy-fns-ts`、`lodash-es`、`@iconify/vue`。平台包（`@walnut/client` / `@walnut/contract` / `@walnut/types` / `@walnut/utils`）不算三方，按实际 import 登记。

### 3.3 机械守卫（不靠人记）

1. **包边界 + `hoist: false`**：base 包里没有 `@/` 别名，也没有 `vue-i18n` 依赖，写错 import 在解析/类型阶段就失败；跨层依赖未声明同样解析失败。
2. **`turbo boundaries` 三轴 tag**：四包在各自 `turbo.json` 声明 `["kind-lib", "platform-web"]`，
   由根 `turbo.json` 的 allow 矩阵保证 `platform-web` 不被后端依赖；**层间方向（§4 矩阵）由
   `lint:ui-layers` 逐包核对**。`layer-*` 轴为将来 server lib 升包预留，当前未启用、也不承担
   UI 四包的层规则。
3. **`pnpm walnut lint:ui-layers`（新增，P1 交付）**：逐包扫描源码里的禁止说明符（`@/`、`vue-i18n`、模板 `$t`）与 `package.json` 的依赖方向；一条脚本同时守「层内禁止面」与「层间方向」，带负向自测（注入一条违规必须红）。
4. **`vue-tsc` 是 i18n 的天然探针**：base 的 TS 程序里没有 `vue-i18n`，任何 `$t` 都会 TS2339——M1 的 5 处报错就是这套机制的实证。**不要在 base 里加 `vue-i18n` 的类型依赖来消音**，那等于把探针拆掉。
5. **显式 import naive 组件**：base 层禁止依赖宿主 resolver 解析 `<n-…>`（§2 第 6 条）。

## 4. 包粒度：单包多入口 vs 目录组多子包

| 维度         | 单包多入口（`@walnut/ui/base/*` 等）                                                                                   | 目录组多子包（推荐）                                                                              |
| ------------ | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| 依赖隔离     | 只能靠 ESLint / 目录约定；base 文件仍能 import store                                                                   | 包边界 + `hoist: false`：base 根本没有 `@/` 与 vue-i18n，写错就解析失败                           |
| i18n 类型面  | 只要一个 composite 文件 import vue-i18n，整个包 program 获得 `$t` 增强 → base 写 `$t` 也能过 vue-tsc，**分层守卫失效** | base 的 program 里没有 vue-i18n，`$t` 必红（与 5 处 TS2339 同一机制）                             |
| peer 差异    | 各层 peer 取并集，消费者被迫接受 naive-ui + 重三方                                                                     | 每层自己的 peer：motion 只要 vue；plugin 重三方走 optional                                        |
| tree-shaking | 源码直消费下差异可忽略                                                                                                 | 同上                                                                                              |
| 发布演进     | 一个版本号，不能单独发                                                                                                 | 可单独发；本仓 `versioning.fixed` 仍锁步                                                          |
| 方向强制     | 只能脚本/约定                                                                                                          | `turbo boundaries` + 包依赖图双层                                                                 |
| 样板成本     | 低                                                                                                                     | 每包多一份 `package.json` / `turbo.json` / `tsconfig.json` / `eslint.config.ts` / README + 登记面 |

**推荐目录组多子包**。决定性理由不是 tree-shaking，而是**第二条**：i18n 的类型增强是「整个 TS program 级」的，单包形态下只要有一个组件引入 vue-i18n，base 层的 `$t` 就重新变成合法代码——M2 想建立的机械守卫会当场失效。参考仓的 `design/` 组（`ai-agent` / `media-viewer` / `feedback` 各自再拆子包，每个子包独立 manifest / turbo / vitest，组容器无 `package.json`）验证了这套形态在 Vue 3 monorepo 里可维护；本仓**只借形态，不借构建**——仍按 ADR 0034 走源码直消费，不做每包 vite build，也不做 facade 包（ADR 0034 明确否掉 vben 式双层薄包装）。

## 5. 目标形态

### 5.1 目标树

```text
packages/platform-web/ui/                      ← 目录组容器：无 package.json，只放组级 README / 转发 tsconfig
├── README.md                                  ← 六层模型 + 准入判据 + 依赖方向（组级唯一真源）
├── tsconfig.json                              ← 仅转发给 Vite 8 / rolldown 的 tsconfig 解析（不参与 typecheck）
├── base/                                      ← @walnut/ui（沿用名字）
│   ├── package.json  turbo.json  tsconfig.json  eslint.config.ts  README.md
│   └── src/
│       ├── i18n.ts                            ← 座位契约（key + identity fallback）；base 组件不消费
│       └── components/<Name>/{index.ts,index.vue,types.ts}
├── composite/                                 ← @walnut/ui-composite（P2）
│   └── src/components/<Name>/{index.ts,index.vue,types.ts}
├── motion/                                    ← @walnut/ui-motion（P3）
│   └── src/components/<Name>/{index.ts,index.vue,types.ts}
└── plugin/                                    ← @walnut/ui-plugin（P4 起；轻 / 重能力库均走 optional peer）
    └── src/components/<name>/{index.ts,index.vue,types.ts}
```

### 5.2 manifest 要素

```jsonc
// base：现 @walnut/ui 的 package.json 基本不变，只改 exports 的物理落点（说明符不变）
{
  "name": "@walnut/ui",
  "private": true,
  "type": "module",
  "exports": { "./*": "./src/*.ts" },
  "peerDependencies": { "vue": "catalog:", "naive-ui": "catalog:" },
  "dependencies": {
    "@iconify/vue": "catalog:",
    "@vueuse/core": "catalog:",
    "@walnut/client": "workspace:*",
    "@walnut/types": "workspace:*",
    "easy-fns-ts": "catalog:",
  }, // P1 扩建后按实际 import 登记（Icon 的 @iconify/vue、AbsImage / ColorPicker 的 @vueuse/core 等）
  "walnut": { "platform": "web", "type": "ui", "runtime": ["dom", "vue"] },
}
```

```jsonc
// composite：只登记它真正 import 的平台包与轻三方
{
  "name": "@walnut/ui-composite",
  "private": true,
  "type": "module",
  "exports": { "./*": "./src/*.ts" },
  "peerDependencies": { "vue": "catalog:", "naive-ui": "catalog:" },
  "dependencies": {
    "@vueuse/core": "catalog:",
    "@walnut/client": "workspace:*",
    "@walnut/hoc": "workspace:*",
    "@walnut/types": "workspace:*",
    "@walnut/ui": "workspace:*",
    "@walnut/ui-motion": "workspace:*",
    "@walnut/utils": "workspace:*",
    "easy-fns-ts": "catalog:",
  },
}
```

motion 的 peer 只有 `vue`；plugin 的 peer 是 `vue` + `naive-ui` + 每个插件的能力库（**optional peer** 三处登记：`peerDependencies` / `peerDependenciesMeta.optional` / `devDependencies`，不进 `dependencies`）。

### 5.3 依赖方向矩阵（目标态）

| 依赖方 ↓ / 被依赖 → | `@walnut/ui` | ui-composite | ui-motion | ui-plugin | `@walnut/hoc` |
| ------------------- | ------------ | ------------ | --------- | --------- | ------------- |
| `@walnut/ui`        | —            | ✗            | ✗         | ✗         | ✗             |
| ui-composite        | ✓            | —            | ✓         | ✗         | ✓             |
| ui-motion           | ✗            | ✗            | —         | ✗         | ✗             |
| ui-plugin           | ✓            | ✓            | ✓         | —         | ✓             |
| admin               | ✓            | ✓            | ✓         | ✓         | ✓             |

P0 曾是**过渡态**（composite 类组件仍在 `@walnut/ui` 里，包方向暂时是 ui → hoc）；P2a 把它们平移出去后矩阵已成立，现行状态以 §4 与组容器 README 为准。

### 5.4 机械登记面（每建一个包都要过）

`pnpm-workspace.yaml` 的 `packages` 加 `packages/platform-web/ui/*`（现有 `packages/platform-web/*` 只覆盖 platform-web 的下一级，匹配不到子包）与 `versioning.fixed` 成员；`tooling/commitlint-config/index.ts` 的 `SCOPES`；`knip.config.ts` 的 `workspaces`；`apps/admin/package.json` 的依赖；`turbo.json` 的层 tag 与 `boundaries.tags`；`lint:turbo-cache` 的目录-平台 tag 断言（子包在 `packages/platform-web/` 下，必须声明 `platform-web`）；文档三处（架构页包表 / 目录树 / package-scripts 的源码直消费行）与 `check-doc-refs.ts` 的 `ALLOWED_MISSING_PACKAGES`（新包落地前加、落地后删）。

## 6. `$t` / i18n 归属

### 6.1 为什么包内必报 TS2339

模板里的 `$t` 不是 Vue 的内建属性，而是 `vue-i18n` 随包发布的 d.ts 对 `ComponentCustomProperties` 的**模块增强**。机制有三层：

1. **类型层**：只有当 `vue-i18n` 出现在某个 TS program 里（任意文件 import 过它），增强才生效。admin 的 `apps/admin/src/locales/index.ts` import 了它，所以 admin 的组件写 `$t` 能过 vue-tsc；`@walnut/ui` 不 import，program 里没有增强 → `$t` 报 TS2339。
2. **运行时层**：`$t` 能执行，靠的是宿主 `app.use(i18n)` 时的 `globalInjection`。包一旦依赖它，就把「宿主必须装 vue-i18n 且开着全局注入」变成了隐式契约。
3. **结论**：给包加 `vue-i18n` 的 dev 依赖只能**消音**，消掉的同时也拆掉了 §3.3 第 4 条的探针——这正是单包方案最危险的地方。

### 6.2 规则

| 层                            | 允许 i18n 的方式                                                                              | 禁止                                                                   |
| ----------------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `ui-base`                     | 无。用户可见文案全部 props（默认值中性，可为空）                                              | `$t` / `vue-i18n` / `useI18n`；座位文件可住在 base，但 base 组件不调用 |
| `ui-composite`                | 公开文案走 props；包内共享文案走 `useUiT()` 座位（identity fallback）                         | `$t` / `vue-i18n` / `useI18n`                                          |
| `ui-motion` / `ui-plugin`     | 同 composite                                                                                  | 同上                                                                   |
| `ui-advanced` / `ui-business` | admin 内可用 `useAppI18n()`（显式 import 宿主包装）；若未来成包，用座位或显式 `vue-i18n` peer | `$t`（无论是否成包）                                                   |

**「只有 business 层可直接用宿主 `$t`」不成立，也不建议**：`$t` 的可用性依赖宿主的类型增强与全局注入，business 包一旦用它，就把 i18n 引擎与宿主启动顺序写进了包的隐式契约。business 层要 i18n，就显式 `import { useI18n } from 'vue-i18n'` 并把 `vue-i18n` 设为 peer——契约写在 `package.json` 里，而不是写在模板的魔法变量里。

### 6.3 座位契约（实施后的真实形态）

座位统一放在 base 包（最低层，上层都能 import），通过 `@walnut/ui/<seat>` 子路径可达；
**宿主 provide 的是对象座位，不是裸函数**。六个座位：

| 座位          | 模块 / 注入键                                         | 契约                                                                                                                       | 未 provide 时的 fallback                                                               |
| ------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| i18n          | `@walnut/ui/i18n` 的 `UI_I18N_SEAT`                   | `UiI18nSeat { t(key, params?, fallback?): string }`                                                                        | `useUiT()` 返回 identity：`fallback ?? key`，不崩、不猜语言                            |
| permission    | `@walnut/ui/permission` 的 `UI_PERMISSION_SEAT`       | `UiPermissionSeat { hasPermission(code): boolean }`                                                                        | `useUiPermission()` 返回 `() => true`（全允许；真正的边界在服务端）                    |
| message       | `@walnut/ui/message` 的 `UI_MESSAGE_SEAT`             | `UiMessageSeat { success? / error? / warning? / info?(msg) }`（四个方法均可选）                                            | `useUiMessage()` 返回空座位，调用方用可选链 `useUiMessage().info?.(msg)`，组件照常工作 |
| accessibility | `@walnut/ui/accessibility` 的 `UI_ACCESSIBILITY_SEAT` | `UiAccessibilitySeat { reducedMotion?: MaybeRefOrGetter<boolean> }`；取值函数 `useUiReducedMotion(): ComputedRef<boolean>` | 回退到 `prefers-reduced-motion` 媒体查询（`@walnut/client` 的共享监听）                |
| theme         | `@walnut/ui/theme` 的 `UI_THEME_SEAT`                 | `UiThemeSeat { isDark?: MaybeRefOrGetter<boolean> }`；取值函数 `useUiDarkMode(): ComputedRef<boolean>`                     | 恒为 `false`（亮色；暗色是宿主偏好，组件不替宿主猜）                                   |
| locale        | `@walnut/ui/locale` 的 `UI_LOCALE_SEAT`               | `UiLocaleSeat { locale?: MaybeRefOrGetter<string> }`；取值函数 `useUiLocale(): ComputedRef<string>`                        | 恒为 `en_US`（admin / contract 的默认语言）                                            |

实施后的 i18n 座位（`base/src/i18n.ts`）：

```ts
import type { InjectionKey } from 'vue'
import { inject } from 'vue'

export interface UiI18nSeat {
  t: (key: string, params?: Record<string, unknown>, fallback?: string) => string
}

export const UI_I18N_SEAT: InjectionKey<UiI18nSeat> = Symbol('walnut-ui-i18n-seat')

const identityTranslate: UiI18nSeat['t'] = (key, _params, fallback) => fallback ?? key

export function useUiT(): UiI18nSeat['t'] {
  return inject(UI_I18N_SEAT, null)?.t ?? identityTranslate
}
```

**为什么是对象座位**：早期草案写的是 `UiTranslate = (key, params?) => string` 的裸函数 +
`UI_I18N_KEY`。照那份实现时，宿主若按「座位」的直觉写 `inject(...)?.t` 会得到 `undefined`，
随后**静默退化成 identity** —— 不报错，只是永远显示 key。现在的契约把 `t` 包在对象里，key 名统一为
`UI_I18N_SEAT`，宿主与包层从同一模块 import；签名也补了第三个 `fallback` 参数（包内共享默认文案），
未 provide 或 key 缺失时按 `fallback ?? key` 返回。

宿主在 bootstrap 里 provide（admin 的实现见 `apps/admin/src/App/src/bootstrap.ts` 的
`ui-i18n-seat` / `ui-permission-seat` / `ui-message-seat` / `ui-accessibility-seat` /
`ui-theme-seat` / `ui-locale-seat` 六步）：

```ts
app.provide(UI_I18N_SEAT, {
  t: (key, params, fallback) => {
    if (!i18n.global.te(key)) return fallback ?? key
    return String(i18n.global.t(key, params ?? {}))
  },
})
```

座位放在 base 包里是因为它是最低层、上层都要能 import；**base 组件自己不调用它**，「base 零 i18n」
指的是零引擎、零字典、零文案，不是零契约。

### 6.4 当前 5 处的修法

| 组件              | 处数 | 位置                        | 修法                                                       |
| ----------------- | ---- | --------------------------- | ---------------------------------------------------------- |
| `EmailInput`      | 1    | placeholder                 | 改 `placeholderText` prop（默认空），调用方传 `$t(...)`    |
| `CapsLockTooltip` | 1    | tooltip 文案                | 改 `text` prop；`Password` 内部用 `useUiT()` 取值后传入    |
| `QRCode`          | 3    | expired / refresh / success | 改 `expiredText` / `refreshText` / `successText` 三个 prop |

P2 先给 `EmailInput` / `CapsLockTooltip` 用 props 解阻断（零新基建、零字典 key 耦合），`QRCode` 的 3 处随 P3 顺延；座位在 P2 落地，供 `CapsLockTooltip` 被 `Password` 嵌套时共享文案。两者不是二选一：**跨包边界用 props，包内共享用座位**。

## 7. M1 已迁组件的归属（历史口径）

> **这一节记录 M1 批次 1 的迁移快照，不是现行归属。** 现行归属见本文开头的「实施结果」（P0–P5
> 之后的四包终态）；本节只用于对照 M1 当时的分类与依赖，别据此判断某个组件现在住哪。

| 组件        | 实现要点                                                            | 实际依赖                           | 归属           |
| ----------- | ------------------------------------------------------------------- | ---------------------------------- | -------------- |
| DatePicker  | `<n-date-picker />` 纯透传                                          | vue（类型）                        | `ui-base`      |
| InputNumber | 透传 + `suffix` slot                                                | —                                  | `ui-base`      |
| Switch      | 透传 + checked / unchecked 文案 slot                                | naive-ui                           | `ui-base`      |
| DynamicTags | 透传                                                                | naive-ui                           | `ui-base`      |
| TimePicker  | 透传                                                                | naive-ui                           | `ui-base`      |
| Radio       | options → `n-radio-group` / `n-space` / `n-radio` + WithValue       | `@walnut/hoc/WithValue`            | `ui-composite` |
| Checkbox    | options → `n-checkbox-group` / `n-space` / `n-checkbox` + WithValue | `@walnut/hoc/WithValue`            | `ui-composite` |
| Select      | `renderOption` 的 tooltip 行为 + attrs                              | naive-ui / easy-fns-ts / WithValue | `ui-composite` |
| TreeSelect  | 值 / 路径 / 展开键派生，indeterminate 处理                          | easy-fns-ts                        | `ui-composite` |
| Dropdown    | 右键定位 + `useProps` + 命令式 hook                                 | `@walnut/client`                   | `ui-composite` |

**M1 当时的结论：现有 `@walnut/ui` 恰好是 5 个 base + 5 个 composite 的混合物**——这正是用户说的「层次不同的组件混在一个包里」的最小样本。P2a 已把 composite 类组件平移出去，现状见「实施结果」。

**原地演进 vs 新建组搬迁**：推荐**目录组容器 + 现有包整体下沉到 `base/`，包名不变**。

- 物理上：`packages/platform-web/ui` 变成容器，现有 `src/`、`package.json`、`turbo.json`、`tsconfig.json`、`eslint.config.ts`、`README.md` 整体平移到同目录的 `base/` 子目录；包内没有 `../` 相对 import，平移不改一行组件代码。
- 消费面上：`exports` 不变、包名不变 ⇒ resolver 的 10 条映射、componentMap 的 9 条 import、Form 的 9 个类型 import **全部零改动**。这是不 rename 换来的最大收益。
- 代价：只有 `pnpm-workspace.yaml` 的 glob 与 fixed 组、`knip.config.ts`、`turbo.json` tag、文档包表这些机械面。
- 不推荐「保留原位 + 新建 `ui-composite` 兄弟目录」：组容器与包目录重合会让「组」和「层」永远分不清；也不推荐改名 `ui-base`：2026-12-02 实测有 48 处引用、十余篇活文档，还要加一条永久 allowlist，换来的只是命名一致。

## 8. 迁移路线

每阶段的验收都包含三处同步（resolver / componentMap / `components.d.ts`）+ 手动冒烟——静默断渲染没有任何构建门禁能拦，这条不因分层而改变。

### P0 组容器与 base 收口（不改行为）

- 目标：目录组容器落地，现有包下沉 `base/`，包名保持 `@walnut/ui`；10 个组件行为不变。
- 前置：§9 的 D1–D3 拍板。
- 验收：`pnpm install` / `pnpm walnut boundaries` / `lint:turbo-cache` / `lint:exports` / admin `types:check` / `pnpm build` 绿；10 个组件的 demo 页与表单 schema 冒烟全过。

### P1 base 层扩建

- 目标组件：`Input` / `ColorPicker` / `AbsImage` / `Title` / `Message` / `Arrow`（零依赖静态原语）；先做三个宿主解耦：`Button`（`auth` → inject 权限座位或 prop）、`Icon`（`getFontSize` → prop，默认 16）、`ButtonRetry`（倒计时 → 纯展示件进 composite，持久化包装留 admin）。`Card` / `ButtonGroup` 组合了 base 组件，按 §3.2 归 composite，不进 base。
- 前置：`lint:ui-layers` 脚本与层 tag 就位；base 组件改显式 import naive 组件。
- 验收：base 包 `$t` 0、`@/` 0、`vue-i18n` 不在依赖；`Button` / `Icon` 的权限与字号行为在 admin 侧有等价回归（现有页面冒烟）。

### P2 composite 层

- 目标：把已迁的 composite 类组件平移出 base；从 admin 迁 `ButtonConfirm` / `ButtonGroup` / `ButtonRetry` / `IconButton` / `Card` / `Copy` / `VerifyCode` / `CapsLockTooltip` / `EmailInput` / `Scrollbar`（`reducedMotion` 改 `prefers-reduced-motion` 或 prop）。`IconPicker` 因 `virtual:icon/*` + admin `WModal` 未迁（见「实施结果」）；`Password` 带 zxcvbn，按 §3.2 归 plugin（P4）。
- **顺序约束（2026-12-02 实测）**：`QRCode` 与 `JSON` 用了 `<WTransition>`，`TransitionSelect` 用了 `@/const/transition`。这两样东西要到 P3 才进 motion 包，所以这三个组件**顺延到 P3 之后**迁 composite——否则 composite 会反向 import admin 的 `Extra/Transition` 与 `@/const/transition`，违反纯净度。
- 前置：§6.4 的 `EmailInput` / `CapsLockTooltip` 两处 `$t` 改为 props（`QRCode` 的 3 处随 P3 顺延）；座位落地并在 admin bootstrap provide；`Scrollbar` 与 store 解耦。
- 验收：composite 只依赖 base / motion / hoc / 平台包；`$t` 0；`pnpm build` + 冒烟。

### P3 motion 层

- 目标：`Transition` / `Flipper` / `FlipClock` / `TextScroll`；`@/const/transition` 上收进 motion 包（导出 `transitionNames` 与类型）；Transition 落地后紧接着把 P2 顺延的 `QRCode` / `JSON` / `TransitionSelect` 迁入 composite。
- 前置：admin 的 `settings-scope` store 与 Form 的 5 处类型 import 改为从 motion 包取。
- 验收：motion 的 peer 只有 `vue`，无 `naive-ui` 依赖；admin 里 `@/const/transition` 的 7 处 import 收敛为 0（迁移完成后删除该文件）。

### P4 plugin 层（轻三方试点）

> **历史路线**：本节是 P4 当时的范围（只迁 Password / SignPad）。B4–B5 已按 [ADR 0037](/content/adr/0037-component-sinking-criteria) Decision 3 把 Vendor 封装（含重三方）全部迁入 plugin，终态见「实施结果 · B1–B5」。

- 目标：`Password`（zxcvbn）/ `SignPad`（signature_pad）两个轻三方；`PhoneNumberInput`（libphonenumber）本应是轻三方，但内嵌读宿主 store 的 `CountryCallingSelect`，按 §3.2 前置条款留 admin。重三方与宿主虚拟模块（cropperjs / echarts / codemirror / tinymce / ali-oss / mind-elixir / json-editor-vue、`virtual:*`）**继续留 admin**，触发条件是第二个前端消费方或明确发布需求。
- 前置：`peerDependenciesMeta.optional` 的写法与 devDependencies 的 typecheck 形态在第一个插件上验证通过。
- 验收：plugin 无 `@/` import；每个插件一条 exports 子路径；admin 侧按需安装 peer 后冒烟。

### P5 advanced / business 边界（不迁包）

- 目标：不做包。三件事：① `ApiSelect` 去掉 `useAppMessage` 直连（改 inject 座位），使其具备「可升级」条件；② 在 `apps/admin` 包级指引写死「新增 UI 组件 = 改 componentMap + 跑 dts + 冒烟」；③ 把 Form / Table 的 headless 拆分列为长期触发项（触发条件：第二个前端 app 或独立设计系统）。
- 验收：workspace 里没有 advanced / business 包；文档与 lint 规则都指向本条；`pnpm walnut boundaries` 绿。

## 9. 风险与需拍板项

| #   | 事项                  | 选项 / 风险                                                                                                                          | 建议                                    |
| --- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------- |
| 1   | 包粒度                | 4 个子包 vs 1 个多入口包                                                                                                             | 4 个（§4：i18n 类型面是决定性理由）     |
| 2   | 命名体系              | `@walnut/ui` 保留为 base / 改名 `ui-base`                                                                                            | 保留（P0 对消费方零改动）               |
| 3   | `@walnut/ui` 去留     | 同上；若拍板改名，2026-12-02 实测成本是 48 处引用 + 活文档 + allowlist，建议放到首次 publish 时再做                                  | 保留                                    |
| 4   | i18n 通道             | props-only vs inject 座位                                                                                                            | 跨包 props、包内座位（§6）              |
| 5   | `@walnut/hoc` 的关系  | hoc 保持独立：`WithValue` 是 composite 的值转换依赖，`optimisticAsyncComponent` 是表单注册表与业务壳的异步包装；两者都不属于五层之一 | 保持独立，不并入 motion                 |
| 6   | Form / Table 红线     | 新架构下由「目标树没有 `ui-advanced` 包 + 新增包必须过登记面 + headless 拆分触发条件」表达；任何建包动作都要 ADR                     | 维持不迁                                |
| 7   | 组容器 tsconfig       | 参考仓实测：Vite 8 / rolldown 的 tsconfig 解析会越过包根再找一层，容器缺 tsconfig 时 `.vue` transform 全档失败                       | P0 先验证；命中就加转发 `tsconfig.json` |
| 8   | 三处同步              | resolver / componentMap / `components.d.ts` 互不认识，迁出后症状是构建全绿、页面静默不渲染                                           | 每阶段固定冒烟清单                      |
| 9   | 主计划 M2 的事实前提  | 主计划写「批次 2 仍无 i18n 依赖」，但 `EmailInput` / `CapsLockTooltip` / `QRCode` 实测用宿主 `$t`；M2 的定义需要随本篇改写           | 本篇落地时同步订正主计划 §M2            |
| 10  | fixed 组与 scope 增长 | 每加一个包都要进 `versioning.fixed`、commitlint `SCOPES`、knip；漏一条会被 `versioning-config.test.ts` / `change check` 拦           | 建包清单化（§5.4）                      |

## 10. 相关文档

- [M1 @walnut/ui 建包细致计划](./ui-package-m1-plan.md) — 10 个组件的迁移卡、三处同步、冒烟清单
- [Package 抽离实施计划](./package-extraction-plan.md) — M2 的原始定义与批次骨架（本篇改写其前提）
- [ADR 0034：`@walnut/ui` 分批重建](/content/adr/0034-ui-package-phased-rebuild) — 源码直消费、纯净度、批次划分
- [HOC 包实施计划](./hoc-package-plan.md) — `WithValue` 与异步壳的独立包定位
- [中期 M3-M7 实施计划](./mid-term-m3-m7-plan.md) — M2 之后的中期序列
- [架构地图](/content/monorepo/architecture) — 包的现行定位与「我要加 X，该放哪」
