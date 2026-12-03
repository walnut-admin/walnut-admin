# package 抽离与封装调研（2026-12）

> **状态：调研 · 2026-12-01 定版（七路调研：仓内四路 + 业界三路）**
>
> **定位**：industry-research 栏目的专项调研——给「package 抽离 / 封装」专项提供事实基线与
> 外部对照。配套实施计划见
> [plans/package-extraction-plan.md](../plans/package-extraction-plan.md)，它负责「怎么做、怎么验」；
> 本篇只回答「现状是什么、业界怎么做、据此该往哪走」——不写实施步骤，也不排批次。调研结论的
> 落点统一指向计划文档（见 §7）。
>
> **读者**：评审与执行该专项的仓库所有者与 agent。
>
> **证据口径**：仓内数字均来自 2026-12-01 的四路并行盘点（前端 / 后端 / packages 与 tooling /
> 文档考古），业界结论来自同日联网核对（13 个项目 + Turborepo / Nx 官方文档）。数字都带口径日期，
> 引用前请按代码重跑；与代码冲突时以代码为准并回改本篇。拍板记录以 §6 为准。
>
> **姊妹篇**：实施计划（批次拆解、验收判据、勾选状态）——本篇不重复，也不替它做决定。

## 0. 结论先行

**一句话：仓库的抽离状态比「很多内容没迁移」的预期健康得多——contract 已经是业界最严格的一档，
真正剩下的工作很小，且大头不是「再建包」，而是「把已有链路收口 + 分批重建 UI 包 + 清死面」。**

四条支撑结论：

1. **抽离状态健康**：前后端一体（contract）覆盖已很好，前端侧没有「该进 contract 却散落」的
   明显遗漏；后端侧只剩 4 个 wire 值未上收（2026-12-01 盘点）。纯前端可抽的少且小
   （合计不足 600 行，同一口径）。业务强相关面（views / store / http 拦截器 / Global 组件 / Form / Table）
   留在 app 是**正确形态**，不是欠账。
2. **contract 形态是业界最严格一档**：手写契约 + 双模构建 + 五条件 `exports` + `types` 指向源码 +
   OpenAPI 生成物 + 三道漂移门禁（entries drift / dist-exports / 路由与权限 parity）。13 个样本里
   没有比本仓更严的；formbricks / supabase 的「生成物 + 漂移检查」与本仓 `openapi:check` 同构。
3. **后端不可整库升包，这是两条硬红线**：Nest DI 依赖 `design:paramtypes` 装饰器元数据，
   tsdown / rolldown 不发射；SWC 把 `filenames` 指到包外源码后「构建 exit 0 但产物逃出 dist」。
   所以方向只能是**按值上收、不按库搬**——这不是欠账，是 ADR 0007 的正确延续（其 CJS/ESM
   理由虽已被 ADR 0033 消除，两条硬红线仍独立成立）。
4. **剩余工作三档，量很小**：短期＝那 4 个 wire 值上收 + client 死面清理 + 三个纯函数进
   `@walnut/utils`；中期＝UI 包分批重建 + 两个 composable 下沉 + 包治理四项（dist barrel /
   `sideEffects` / 深路径说明符禁令 / tag 分轴）；长期＝Form/Table 的 headless 拆分与「第二个
   Node 产品线」触发项。

### 0.1 三档概览

| 档位       | 内容（结论，不是步骤）                                                                 | 去向                                            | 触发 / 前置                                                                            |
| ---------- | -------------------------------------------------------------------------------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------- |
| 短期第一批 | 加密信封类型、UUID 判据、批量 id 分隔符按值上收；设备 id 先补 e2e 漂移门禁             | `@walnut/contract`                              | 无（server 留 re-export 壳）                                                           |
| 短期第一批 | `withErrorBoundary` / `list-filters` / `nonce` 三个纯函数上收                          | `@walnut/utils`（platform-any）                 | 纯度判据：零平台 API + ≥1 真实消费者                                                   |
| 短期第一批 | 退役 `createWalnutStore` + pinia 声明、删 `useDraggableElement`、处置 `useExpireTimer` | `@walnut/client`（收缩）                        | 仓内 0 消费（2026-12-01 盘点；`useExpireTimer` 为零**外部**消费，client 内部两处在用） |
| 中期       | UI 包分批重建：批次 1 = 纯透传 + 值转换，批次 2 = 纯展示件                             | 新建 UI 包（源码直消费起步）                    | 决策 1 的纯净度硬约束；按序推进，无触发条件                                            |
| 中期       | `useAppDark` / `openOAuthWindow` 下沉 client                                           | `@walnut/client`                                | `useAppDark` 零改 wrapper；`openOAuthWindow` 改 1 处 import                            |
| 中期       | contract 根 barrel 收敛、共享包补 `sideEffects: false`、深路径说明符禁令、tag 分轴     | `@walnut/contract` / 各共享包 / 根 `turbo.json` | 见 §5.3                                                                                |
| 长期触发   | Form / Table / Tree / CRUD 的 headless 拆分                                            | 独立项目                                        | 第二个前端 app 或独立设计系统                                                          |
| 长期触发   | 后端 lib 整库升包（`pg-column-op` / `pg-list.builder` 等）                             | 自建 dist 的 workspace 包                       | 第二个 Node 产品线或对外发布（ADR 0007）                                               |
| 永不       | Form / Table / CRUD / Tree 整体迁包；vben 式 `@core` 双层包装                          | —                                               | 见 §5.2                                                                                |

## 1. 调研方法与证据口径

七路调研的分工（全部 2026-12-01 同日完成）：

| 路     | 范围                                                              | 产出               |
| ------ | ----------------------------------------------------------------- | ------------------ |
| 仓内 1 | 前端 admin：目录规模、包消费面、可抽候选、组件耦合面              | §3.1               |
| 仓内 2 | 后端 server：六层分层、整库升包障碍、按值上收候选、构建约束       | §3.2               |
| 仓内 3 | packages 与 tooling：三种包形态、契约注册面、边界机制、新建包成本 | §3.3 / §3.4        |
| 仓内 4 | 文档考古：在站与已删除文档、ADR 失真点、历史判定复用              | §2                 |
| 业界 1 | 分层模型与共享面形态（13 项目）                                   | §4.1 / §4.2        |
| 业界 2 | UI 包质量与边界机制（含反面教材）                                 | §4.3 / §4.6 / §4.7 |
| 业界 3 | 粒度判据与方法论（Turborepo / Nx / 社区共识）                     | §4.4 / §4.5        |

口径纪律三条：

- **数字必须带日期或转判据**。本篇出现的行数 / 引用处数都标「（2026-12-01 盘点）」；包数、文件数
  这类会腐烂的计数尽量写成判据（「全部 workspace 包」「有 version 的包」）。
- **调研不写实施步骤**。批次拆解、验收命令、提交顺序归计划文档；本篇只给「结论 → 建议去向」。
- **业界引用给外链**（GitHub / 官方文档），仓内文档互链用站内链接。

## 2. 历史文档考古

### 2.1 找回的文档与它们的结局

| 文档                                                                                       | 现状                                                            | 关键内容                                                                                        | 判定                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------ | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [2026-07-26 内部 lib 抽取建议](/content/archive/2026-07-26-lib-extraction-recommendations) | 在站归档（原 `apps/server/docs/`）                              | 从当时的 `apps/server/apps/api/src` 向 `libs/` 抽取 24 个候选，Tier 1/2/3 三档、17 步           | **已执行完毕（批 0-10）**：Tier 1/2/3 基本全落地；`delay` 抽出后成死库删除、`context` 并入 `als`。头部与索引曾口径矛盾，**2026-12-01 已订正**（见 §2.4）                                                                            |
| [2026-09-24 架构台账历史](/content/archive/2026-09-24-architecture-ledger-history)         | 在站归档                                                        | 台账（ledger）演进史                                                                            | 历史留痕，仍有效                                                                                                                                                                                                                    |
| `docs/architecture/` 八篇                                                                  | **已删除**（2026-07-29，commit `9087d703`）                     | 当年设计 5 个包（shared / axios / core / ui / ai）与 5 个 Phase                                 | 5 包设计**全作废**；Phase 1-5 大半已实现；「后端 lib 不升包」的判断存活至今（ADR 0007）                                                                                                                                             |
| `docs/monorepo.md`、`docs/migration-guide/08-phase2-packages.md`                           | 已删除（同日）                                                  | 最早的拆分方案                                                                                  | 全部过时，仅存历史价值                                                                                                                                                                                                              |
| [package 下沉提案](/content/plans/package-sinking-proposal)                                | 在站，**2026-12-01 起标注「已被 package-extraction 系列取代」** | C1-C13 候选与 P0-P2 分档                                                                        | **部分反转、部分落地**（已逐条注明现实归属）：C1/C5 的前提（`@walnut/ui` 存在）被 2026-11 删除 UI 反转；C3 已落地；C4 大部分完成；C6 权限码反而做了（提案原判 P2 暂不做）；C2（退役 `createWalnutStore`）转入本轮决策 3；C7/C8 未做 |
| [后端架构调研](/content/industry-research/backend-architecture-review/)                    | 在站，决策定版                                                  | 六条决策 D0-D5                                                                                  | 仍有效。D4 的 platform-node 包 POC **实测否决**（SWC 搬源码静默失败）——这是硬红线的直接来源                                                                                                                                         |
| [Vue3 + NestJS 全栈架构](/content/industry-research/07-fullstack-architecture)             | 在站                                                            | 早期全栈形态                                                                                    | Zod 推荐已被 [ADR 0016](/content/adr/0016-validation-strategy) 推翻；`@walnut/axios` 名称过时；契约专题已被 [契约方案评估](/content/industry-research/frontend-backend-contract-assessment) 取代                                    |
| ADR 0001 / 0004 / 0007 / 0012 / 0019 / 0020 / 0022 / 0033                                  | 有效                                                            | contract 直连、后端 lib 不升包、server tsconfig 自包含、禁 tsx / 隐式全局、六层分层、server ESM | 活口径，专项不得违反                                                                                                                                                                                                                |

**现行活文档基线**（写计划时必须与它们对齐，不能另立一套）：

- [monorepo 架构地图](/content/monorepo/architecture)（含「我要加 X 放哪」判据表）；
- [架构待办](/content/monorepo/architecture-todo)（架构债唯一真源，D 编号与 C 编号的裁决记录都在那里）；
- [前后端契约收口计划](/content/plans/contract-completion-plan)（contract 侧的批次与已完成面）；
- [契约方案评估](/content/industry-research/frontend-backend-contract-assessment)（路线判定）。

### 2.2 判定表：已实现 / 已反转 / 仍有效 / 未做

按「今天的代码还认不认」四类归档，避免把历史建议当现状读：

| 判定             | 条目                                                                                                                                                            | 依据 / 现状                                                                              |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| 已实现           | lib 抽取三档 17 步；contract 双端直连；双模构建 + 五条件 `exports`；platform-any / platform-web 分组；ESLint 六层分层禁令；OpenAPI 生成 + `openapi:check`       | §3.2 / §3.3；ADR 0004 / 0017 / 0022 / 0023                                               |
| 已反转           | `@walnut/ui` 抽包（2026-08 建、2026-11 删；2026-12 决策 1 又改为「中期分批重建」——这是**反转的反转**，口径已按时间线写清：建 → 删 → 中期重建）                  | 现行口径见架构地图的 UI 行；决策 1 见 §6                                                 |
| 已反转           | 共享运行时校验（Zod / Standard Schema）——曾被 [Vue3 + NestJS 全栈架构](/content/industry-research/07-fullstack-architecture) 推荐，被 ADR 0016 推翻             | ADR 0016 的四个触发条件一个都没触发；前端表单是 naive-ui 规则、server 是 class-validator |
| 仍有效           | ADR 0007（后端 lib 不升 workspace 包）、ADR 0004（contract 无包装层）、ADR 0022（六层 + 组合根）、ADR 0019 / 0020（禁 tsx、禁隐式全局）、ADR 0033（server ESM） | 本轮不重新讨论这些决策；ADR 0033 只消除了 0007 的 CJS/ESM 理由，不消除两条硬红线         |
| 未做             | 旧提案 C7（`mask` 系列双端化）、C8（contract 注释体检）；旧提案 C2（退役 `createWalnutStore`）已转入本轮决策 3                                                  | 本轮 §3.2 的 C1/C2/C4 是另一套编号（见下），已纳入决策 2                                 |
| 未做（明确不做） | `@walnut/i18n` / `@walnut/security`（旧提案 C9 / C10；ADR 0017 曾规划、从未建）；旧提案 C12（字典 / 格式化 / 环境 / 存储 key）、C13（UI 巨型组件）              | 理由见旧提案 §3；决策 1 只重开「小型 UI 组件」，不重开巨型组件；C11（zod）见「已反转」   |

**两套编号互不相关**：旧提案的 C1-C13 是「包下沉候选」编号（C1/C5 UI、C2 `createWalnutStore`、
C3 权限门禁、C4 OpenAPI 请求体、C6 权限目录、C7 mask、C8 注释体检、C9-C13 不建）；本轮契约上收的
C1-C4 是「wire 值上收」编号（C1 信封、C2 UUID 判据、C3 设备 id、C4 批量 id 分隔符）。引用时必须带
「旧提案」或「本轮」前缀，不能混用。

### 2.3 docs/architecture 八篇与 git 恢复命令

2026-07-29 的 `9087d703` 一次性删除了 `docs/architecture/`（README + 01 / 02 / 03 / 04 / 05 /
07 / 08，**没有 06**）。当年的五包设计（shared / axios / core / ui / ai）全作废，但两类内容仍有
考古价值：`03-package-boundaries.md` 的边界推理、`08-refactor-plan.md` 的五 Phase 拆分。

恢复方式（只读，不检出到工作树）：

```bash
# 先看这一版目录里到底有哪些文件
git ls-tree -r --name-only 9087d703^ docs/architecture

# 逐篇读（示例：总览与边界）
git show 9087d703^:docs/architecture/README.md
git show 9087d703^:docs/architecture/01-overview.md
git show 9087d703^:docs/architecture/02-workspace-layout.md
git show 9087d703^:docs/architecture/03-package-boundaries.md
git show 9087d703^:docs/architecture/04-toolchain.md
git show 9087d703^:docs/architecture/05-tsconfig-strategy.md
git show 9087d703^:docs/architecture/07-known-issues.md
git show 9087d703^:docs/architecture/08-refactor-plan.md
```

**结论**：这批文档不需要恢复进站点。它们的设计前提（5 个包、axios 作为共享 HTTP 层）与今天的
形态（`@walnut/http` 只放机制、拦截器留 admin）已不相容；唯一需要继承的是「后端 lib 不升包」的
判断，而它已经活在 ADR 0007 与架构待办里。

### 2.4 archive 文档头部曾有矛盾口径（2026-12-01 已订正）

订正前，[归档的 lib 抽取建议](/content/archive/2026-07-26-lib-extraction-recommendations) 头部写着
「这是一份**未被执行的内部 lib 抽取计划**」，而归档索引 [archive/index](/content/archive/index) 对
同一篇的归宿写的是「已执行完毕（批 0-10）」。两者矛盾。以代码与 ADR 0022 的层表为准，真值是
**已执行完毕**；头部那句是归档时的误标（把「没有提升为 workspace 包」误写成「没有执行」——
它提议的落点本来就是 `apps/server/libs/` 的内部 lib）。

2026-12-01 已订正：归档文档头部改为「已执行完毕（批 0-10 落地）」并注明 `delay` 死库删除、
`context` 并入 `als`；索引行保持「已执行完毕」。本篇保留这段考古是提醒读者：**不要从旧摘要里
读「未执行」**。其余失真点（ADR 0017 / 0022 / 0007、架构地图的 UI 口径）也已在同日回填，
见 §2.5。

### 2.5 已订正的失真点（2026-12-01 回填）

下表记录「订正前写过什么、现在的真值是什么」。原文按 ADR 惯例不回溯改写，订正以追记 / 注释落点：

| 文档                                                                     | 订正前                                                                                                                  | 订正后（现状）                                                                                                                       |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| [ADR 0017](/content/adr/0017-package-reorganization)                     | 未勾选清单（UI / i18n / security 的 Phase 3.x）与现状不符；`createWalnutStore` 的「24 个 store 去样板」收益描述已不成立 | 已加 2026-12-01 追记：UI 转中期分批重建、i18n / security 不建、`createWalnutStore` 零消费纳入退役                                    |
| [ADR 0022](/content/adr/0022-backend-lib-layering-and-composition-roots) | 层表里还留着已不存在的 `context`（并入 `als`）与 `delay`（已删）；tech-base 计数与现状不符                              | 已加「2026-12-01 按现状订正过两处」注记；权威清单指向 `apps/server/eslint.config.ts` 的层名单                                        |
| [ADR 0007](/content/adr/0007-backend-libs-not-workspace)                 | 文中「34 个 lib」是旧口径                                                                                               | 已加「2026-12-01 追记：当前计数以目录为准」，并写明差额来自 `delay` / `context`                                                      |
| [monorepo 架构地图](/content/monorepo/architecture)                      | 「可复用 UI 组件暂不进 packages」                                                                                       | 已改为「2026-12-01 拍板中期分批重建」+ 纯净度硬约束 + 按序推进（**无触发条件**）；触发条件只保留给 Form / Table 的长期 headless 拆分 |
| [package 下沉提案](/content/plans/package-sinking-proposal)              | 状态「提案·待拍板」                                                                                                     | 头部标注「已被 package-extraction 系列取代」+「现实归属」表逐条注明 C1-C13 去向                                                      |

## 3. 仓内现状盘点

### 3.1 前端 admin：规模与候选去向

规模（2026-12-01 盘点，TS + Vue 口径）：`apps/admin/src` 727 个文件 / 57,003 行。

| 目录                      | 行数（2026-12-01）                                                                                               | 判定                       |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------- | -------------------------- |
| views                     | 22,389（其中 demo 7,450）                                                                                        | 留 app（业务页面）         |
| components                | 20,507：UI 6,357 / Global 6,926 / Extra 2,873 / Vendor 1,904 / App 1,321 / Advanced 657 / Business 360 / HOC 109 | 按组件族分别判定（见下表） |
| store                     | 4,338（23 个 `defineStore` + 类型声明）                                                                          | 留 app（单 app 状态）      |
| layout / App              | 2,668 / 1,374                                                                                                    | 留 app                     |
| api                       | 1,638                                                                                                            | 留 app（端点函数）         |
| utils / hooks             | 1,376 / 1,081                                                                                                    | 少数纯函数可抽             |
| router / socket / locales | 996 / 162 / 53（`messages: {}`，语言包在后端）                                                                   | 留 app                     |

包消费面（2026-12-01 盘点）：`@walnut/client` 被 94 个文件消费、contract 93、api-types 88、
types 30、http 11、utils 1。**上述共享包全部有真实消费，没有死包**——这一条直接否掉「包建多了」
的判断。

抽离候选按「去向」而非「目录」列（判据见 §4.1 与决策 5）：

| 候选                                                                                          | 规模（2026-12-01）                                                                                                                                                             | 判据                                                                                                                                              | 去向                 | 时机                        |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- | --------------------------- |
| `withErrorBoundary`                                                                           | 43 行 / 38 个文件引用                                                                                                                                                          | 纯 Promise 错误边界，零平台 API                                                                                                                   | `@walnut/utils`      | 短期                        |
| `list-filters`                                                                                | 140 行 / 3 个直接引用（覆盖全部 Table / CRUD 链路）                                                                                                                            | 只依赖 contract 类型                                                                                                                              | `@walnut/utils`      | 短期                        |
| `nonce`                                                                                       | 12 行 / 1 处                                                                                                                                                                   | 纯 crypto 取随机数                                                                                                                                | `@walnut/utils`      | 短期（可并入）              |
| `useAppDark`                                                                                  | 62 行 / 14 处                                                                                                                                                                  | 碰 `localStorage`（浏览器 API）                                                                                                                   | `@walnut/client`     | 中期（参数化 `storageKey`） |
| `openOAuthWindow`                                                                             | 所在 `apps/admin/src/utils/window/open.ts` 共 28 行，多数 import 方用的是 `openExternalLink`；`openOAuthWindow` 本体约 7 行、仅 1 个消费文件（`other.vue`，import + 1 处调用） | 碰 `window`；同文件的 `openExternalLink` 依赖路由，留 admin                                                                                       | `@walnut/client`     | 中期                        |
| UI A 类：DatePicker / InputNumber / Switch / DynamicTags / TimePicker / Dropdown / TreeSelect | 约 345 行（20 / 29 / 31 / 21 / 21 / 94 / 129）                                                                                                                                 | 纯透传；前五个只依赖 naive-ui，**Dropdown 运行时依赖 `@walnut/client`**（`useProps` / `isInSetup`），**TreeSelect 依赖 `easy-fns-ts`**            | 新 UI 包             | 中期批次 1                  |
| UI C 类：`HOC/WithValue` + Select / Radio / Checkbox                                          | 约 255 行（109 / 64 / 46 / 36）                                                                                                                                                | 值转换；WithValue 依赖 `@walnut/contract` + `@walnut/types/universal` + `easy-fns-ts` + `lodash-es`，Select / Radio / Checkbox 依赖 `easy-fns-ts` | 新 UI 包             | 中期批次 1                  |
| UI B 类：EmailInput / Password / Transition / QRCode / CapsLockTooltip / AbsImage 等          | 各 45-175 行                                                                                                                                                                   | 纯展示，无 store / router / i18n                                                                                                                  | 新 UI 包             | 中期批次 2                  |
| UI D 类：Icon / Button / Card / Input / Modal / Drawer / Scrollbar 等                         | —                                                                                                                                                                              | 依赖 store / router / i18n                                                                                                                        | 暂不迁（先去耦再议） | 长期                        |
| UI E 类：Form 2,180 / Table 2,135 / Tree 528 / CRUD 427                                       | —                                                                                                                                                                              | 与业务 / 应用能力同生共死                                                                                                                         | **永不整体迁**       | 仅 headless 拆分立项        |

**纯净度评估结论**：A / C 两类的依赖只有两类——**平台基建包**（`@walnut/client` 的 hooks 与类型、
`@walnut/types`、`@walnut/contract`）与**轻三方**（`easy-fns-ts` 的类型工具、`lodash-es` 的 `omit`）。
**store / i18n / router / 业务依赖仍为零**——决策 1 的纯净度判据看的是这条轴，未被打破。重三方
（echarts / codemirror / tinymce 类）仍不进包。注意 Dropdown 与 TreeSelect 的依赖是**运行时**
（不是纯类型），迁移时这两个包要随 UI 包一起声明可用的平台基建依赖与三方依赖；UI 包本身仍只把
`vue` / `naive-ui` 设 peer。

删除清理（短期）：

- admin：`apps/admin/src/utils/persistent/Cookie.ts`（4 行 shim → 消费方直连
  `@walnut/client/browser/cookie`）。
- client 死面：`createWalnutStore`（0 消费，pinia 仍在依赖声明）、`useDraggableElement`（死导出）、
  `useExpireTimer`（零**外部**消费；client 内部 `persistent/storage/{sync,async}.ts` 两处在用）。
- 可选：`~/*` 别名（tsconfig 有声明、Vite 未定义、全仓 0 使用）建议移除声明；
  `const/menu.ts` 与 `const/app.ts` 里的 contract 再导出 shim 酌情直连。

**保留（2026-12-02 改判，不再列为删除项）**：`apps/admin/src/hooks/app/useAppTextSelection.ts`
——全局选区监听 / 工具函数，`apps/admin/src/layout/default/index.vue:54` 已有调用点；此前「调试残留」
的判定是误判，待接入更多场景。

**明确不抽**（留 app 是正确形态）：views 全部、api 端点函数、store/modules、router/guard、
`apps/admin/src/utils/http/interceptors/`（业务安全策略）、components 的 Business / App / Global /
Vendor 四族、layout、App、socket、locales、持久化迁移（绑 app 版本）、Form / Table 的类型面
（与组件同生共死）。

**组件迁移的最大风险不是编译，是静默不渲染**：Form 的
`apps/admin/src/components/UI/Form/src/components/FormItem/componentMap.ts` 显式注册组件；
`apps/admin/vite.config.ts` 的 resolver 扫 `src/components/**` 并以 `W` 前缀自动注册；
`apps/admin/types/generated/components.d.ts` 提交进仓。历史上出现过「组件迁包后 componentMap
悬空，构建全绿但页面静默不渲染」的事故。**任何 UI 组件迁包都必须三处同步 + 手动冒烟**，
这条是计划文档的硬前置（决策 1 的分批约束也源于此）。

### 3.2 后端 server：六层与两条硬红线

规模（2026-12-01 盘点，`apps/server/libs` 生产面口径）：731 个 TS 文件 / 53,142 行，另有测试 103 个文件；
`@walnut-server/*` 全仓 1,927 处引用 / 628 个文件。

六层（真源 = `apps/server/eslint.config.ts` 的层名单，`lib-registration.drift.spec.ts` 机械对账）：

| 层                        | libs                                                                                             | 行数   |
| ------------------------- | ------------------------------------------------------------------------------------------------ | ------ |
| 基建                      | config / const / db / decorators / exceptions / pipes / types / utils                            | 6,423  |
| 技术设施（tech-base）     | als / blpath / cookie / crypto / lock / queue / sse / cache / throttle / mailer / sms / rsa / ip | 4,716  |
| 技术装配（tech-assemble） | repository / list / crud / scope-resolver / token                                                | 3,735  |
| identity 内核             | identity                                                                                         | 7,918  |
| 领域                      | system 11,787 / auth 5,370 / security 3,636                                                      | 20,793 |
| 装配                      | guards 3,412 / app-domain 6,145                                                                  | 9,557  |

健康 / 日志 / 事件 / cron 不建 lib，留在 app 组合根（ADR 0022 Decision 4）。

**整库升包 = 全军覆没**。每个 lib 都有整库级障碍，归并为两条硬红线：

1. **装饰器元数据红线**：Nest DI 依赖 `design:paramtypes`；tsdown / rolldown 不发射该元数据。
   把 `@Injectable()` 类搬进包后，运行期**静默** DI 失败（不是构建错误）。
2. **SWC 搬源码红线**（ADR 0007 追记，2026-11-03 实测）：把 `filenames` 指向
   `../../packages/...` 后，构建 exit 0 但产物写到 `apps/packages/...`（逃出 dist），
   `start:prod` 才 `MODULE_NOT_FOUND`；`stripLeadingPaths: true` 会塌掉 Dockerfile 的 CMD；
   跨包 `include` 上提 strip root 会让 `verify-build-assets` 变红。

因此后端方向是**按值上收，不按库搬**。按值候选（2026-12-01 复核仍全部未做）：

| 编号 | 内容           | 现状（双写）                                                                                                                                                                                                                                                                                                           | 去向                                                                         |
| ---- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| C1   | 加密信封类型   | request 信封**两处同名 interface**（`apps/server/libs/rsa/src/rsa.service.ts` 与 `apps/admin/src/utils/http/interceptors/request/crypto.ts`）；response 信封由 server 组装、admin 在 `apps/admin/src/utils/http/interceptors/response/crypto.ts` 解构 `{ cipher, key }`，**没有同名 interface**——形状真源在 rsa 组装处 | contract 的 `crypto-wire` 模块新增 request / response 两个命名 interface     |
| C2   | UUID 判据      | `apps/server/libs/pipes/src/base/uuid.pipe.ts` 的 `UUID_REGEX` 与 admin 侧 `apps/admin/src/utils/table/list-filters.ts` 的正则副本（多处同形副本）                                                                                                                                                                     | contract 新增 pattern / 守卫；server 留 re-export 壳                         |
| C4   | 批量 id 分隔符 | `apps/server/libs/const/src/app/config.ts` 的 `idSeparator: ','` 与 `apps/admin/src/components/UI/Table/src/hooks/useTableAPI.ts` 的 `join(',')`                                                                                                                                                                       | contract 常量                                                                |
| C3   | 设备 id 形式   | `apps/server/libs/const/src/app/device.ts`；e2e 有三份副本（`apps/e2e/scripts/redis-gc.ts`、`apps/e2e/lib/device-fixtures.ts`、`apps/e2e/lib/redact.ts`），无门禁                                                                                                                                                      | **先补 e2e 副本进 `device-id-form.drift.spec.ts`，暂不搬值**（前端无消费者） |

注意：`packages/platform-any/contract/src/crypto-wire.ts` **已经存在**，但它当前只放
`AES_GCM_WIRE` 长度常量与 `AppKeyTypeConst`，**不含信封类型**——C1 是「在既有模块里补
request / response 两个 interface」，不是新建模块。response 侧当前没有同名 interface 可搬，
它只是解构 server 组装好的 `{ cipher, key }`；命名 interface 要按 rsa 组装处的形状新写。
这一点容易在计划里写成「新建 crypto-wire」，需纠偏。

server-only 维持（有明文决策，不迁）：缓存键 / setting 键（contract 注释与 e2e
`apps/e2e/lib/server-consts.ts` 头注释都写明 server-only，靠 `apps/e2e/lib/server-consts.test.ts`
文本对账）、队列 / 进程 / cron / 事件 / 策略名、`pg-column-op.ts` 与 `pg-list.builder.ts`
（唯一消费者；ADR 0007 的触发条件 = 第二个 Node 产品 / 对外发布，届时走「包自建 dist +
装饰器元数据对拍」而不是搬源码）。

**新包 / 新值上收必须同步的构建约束**（计划文档的红线，调研结论）：

- server 是 `type: module`（ADR 0033）；contract / utils 的「类型读 src、运行时读 dist」意味着裸
  `pnpm dev` 需要 dist 存在，turbo 的 `dev dependsOn ^build` 是兜底。
- `pnpm deploy --prod` 必须带新包的 ESM dist；`verify-deploy-stage.ts` **硬编码**了 contract / utils
  的 dist 断言，新增运行时包要同步。
- migration 经 Node 类型剥离执行，拿不到 `@walnut-server/*` 别名；值上收后 migration 仍要抄字面量，
  必须保留 drift 门禁。
- **`exports` 形态按包形态分**：Compiled 包（contract / utils 类）必须带 `types` → `src` 条件
  （运行时走 dist）；JIT 源码直消费包（client / http / 未来的 UI 包）的 `exports` 直接指
  `./src/*.ts`，**不设 dist 条件**。把 JIT 包写成五条件 dist 会破坏「源码直消费 + 空 outputs」的
  形态；把 Compiled 包写成纯 src 会破坏 server 侧的运行时解析（`pnpm deploy` 后 Node 拒绝
  node_modules 内的类型剥离）。

**机械门禁同步清单**（server 侧改动时逐个检查）：
`apps/server/apps/api/test/architecture/alias-table.drift.spec.ts`、
`apps/server/apps/api/test/architecture/lib-registration.drift.spec.ts`、
`apps/server/apps/api/test/architecture/verify-build-assets.spec.ts`、
`apps/server/apps/api/test/architecture/verify-deploy-stage.spec.ts`、
`apps/e2e/scripts/affected-plan.ts`、`tooling/scripts/src/scaffold/scaffold-lib.ts`、
`pnpm-workspace.yaml` 的 `versioning.fixed`。

### 3.3 packages / tooling：三种包形态与契约注册面

workspace 包按目录分五组（apps / platform-any / platform-web / generated / tooling），全部
`private: true`，同属单一 `versioning.fixed` 组（组长必须等于「有 version 的包数」，由
`tooling/release/src/release/__tests__/versioning-config.test.ts` 机械拦）。包数以
`pnpm-workspace.yaml` 的 `packages` 字段为准，本文不抄数字。

三种包形态（另有生成物形态）：

| 形态       | 包                                  | 机制                                                                                                                               | `build` 产物           |
| ---------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| 双模构建   | `@walnut/contract`、`@walnut/utils` | tsdown `format: ['cjs','esm']`，产物 `.js` / `.cjs`，`dts: false`，`exports` 五条件（source / types / import / require / default） | 有，进 turbo `outputs` |
| 源码直消费 | `@walnut/client`、`@walnut/http`    | `exports` 的 `./*` 直指 `./src/*.ts`；`build` 只是一句 echo，包级 turbo `build.outputs: []`；vue / pinia 是 peer                   | 无                     |
| 纯类型     | `@walnut/types`                     | `exports` 直指 `.d.ts`，零运行时                                                                                                   | 无                     |
| 生成物     | `@walnut/api-types`                 | openapi-typescript 从 `apps/server/openapi.json` 产出，零手写；`build.outputs: []`                                                 | 无                     |

`exports` 的五条件形状（jsonc 片段，键序由 ESLint 管、格式由 oxfmt 管）：

```jsonc
{
  ".": {
    "source": "./src/index.ts",
    "types": "./src/index.ts",
    "import": "./dist/index.js",
    "require": "./dist/index.cjs",
    "default": "./dist/index.cjs",
  },
  "./*": {
    "source": "./src/*.ts",
    "types": "./src/*.ts",
    "import": "./dist/*.js",
    "require": "./dist/*.cjs",
    "default": "./dist/*.cjs",
  },
}
```

**contract 的模块注册面 = 五处 + 快照**（新增一个模块要同时改，漏一处是静默的）：

1. `packages/platform-any/contract/src/<x>.ts`（模块本体）；
2. `packages/platform-any/contract/tsdown.config.ts` 的 `entries`（键名与文件名逐字一致）；
3. `packages/platform-any/contract/src/index.ts` 的具名 barrel（禁 `export *`、禁 default）；
4. `packages/platform-any/contract/package.json` 的 `exports`（`./*` 通配，但 entries 门禁逐模块对账）；
5. `packages/platform-any/contract/__tests__/entries.drift.test.ts`（把上面四处的缺口变成红测试）。

**配套两道闸**：`packages/platform-any/contract/__tests__/dist-exports.test.ts`（禁 default、要求具名、
空产物名单对齐）与 `packages/platform-any/contract/src/__snapshots__/` 的契约快照（显式 `-u` 才更新；
全部常量值受守护，改值会 diff）。**注册面是「五处 + 快照」，不是常见的「三处」。**

包级纪律另有机械守卫：`tooling/scripts/src/ci/check-turbo-cache.ts` 要求每个 workspace 包都有包级
`turbo.json`、`extends: ["//"]`、`tags` 非空且 kebab 无重复，`platform-any/*` 必须含
`platform-any` tag 等；prepush / CI 跑 `turbo boundaries`。

**新建包的真实成本**：`tooling/scripts/src/scaffold/scaffold-lib.ts` 覆盖 15 步 checklist（目录组、
package.json、`versioning.fixed` 登记、catalog + lockfile、包级 turbo、tsconfig 预设、ESLint、
测试注册、构建注册、commitlint SCOPES、knip、文档三处、门禁类包的六步接线、最终验证）。
计划文档引判据即可，不要抄全清单。

### 3.4 契约覆盖度结论

- **已覆盖**：权限码（116 个，2026-12-01 盘点）、路由、响应码、字典类型名、菜单、角色、设置、
  MFA、Socket / SSE、校验长度等，全部在 contract；admin 侧没有「该进 contract 却散落」的核心遗漏。
- **前端专属不进 contract**：断点、Tab、过渡、注入 key、存储 key、`isDev`。判定清晰且一致
  （存储 key 两端语义不相交：admin 是 localStorage 键，server 是带 `__Host-` / `__Secure-` 的
  cookie 与 Redis 键）。
- **server-only 有据可查**：缓存键 / setting 键 / 队列 / cron / 事件 / 策略名都有明文决策或
  e2e 对账文件；只差 §3.2 的四个 wire 值。
- **生成链路已是最佳实践**：`apps/server/openapi.json` 由单一组合点导出 → api-types 生成 →
  `openapi:check`（导出 + schema 两段 git diff）挂 prepush / CI。样本里 supabase / formbricks 的
  漂移门禁与此同构。

## 4. 业界调研（2026-12-01 联网，13 项目 + 方法论）

样本选择标准：与本源同形的三类——Vue 后台模板（vben / soybean / element-plus / vueuse）、
全栈 SaaS monorepo（cal.com / dub / documenso / formbricks / typebot / infisical / supabase）、
Nest 后端（twenty / novu）。目的不是「找最好的项目抄」，而是校准本仓的判据。

### 4.1 分层模型与判据

- [vben v5](https://github.com/vbenjs/vue-vben-admin)：四层 + 明文判据（业界最像决策树的东西）。
  `@core/base/*` 零内部依赖（README 明文「请勿引入 workspace 依赖」）→ `@core/*`（composables /
  preferences / ui-kit，框架无关）→ `@vben/*`（constants / icons / locales / stores / types / utils
  薄封装）→ `@vben/effects/*`（access / common-ui / hooks / layouts / plugins / request）→ apps。
  vben 的 `packages/effects/README.md` 给出四条进 effects 判据：①状态管理（pinia / 异步副作用）②用户偏好
  （碰 localStorage）③导航路由 ④**依赖某个组件库或重三方库**。
- [vueuse](https://github.com/vueuse/vueuse)：「依赖决定分层」。`shared` 零 dependencies、peer 仅 vue；
  三方进 `integrations`（optional peer）；生态绑定推独立包。
- [element-plus](https://github.com/element-plus/element-plus)：依赖图即分层（constants(0 依赖) →
  utils → hooks/directives → components → 装配包）；**peer 策略范本**：peer 仅 vue，其它运行时库
  一律 dependencies；`internal/eslint-config` 按目录分组 `no-restricted-imports`（叶子组禁大部分
  `@element-plus/*`，逐层放宽）。
- [soybean-admin](https://github.com/soybeanjs/soybean-admin)：8 包全源码直消费、零边界机制；
  `@sa/materials` 是**纯 Vue + CSS 变量、不依赖 naive-ui** 的 UI 包（组件库版本留 app）。

**本仓采纳的判据** = vben 四条 + 第 ⑤ 条**消费者数量**（只有一个 app 用且不需独立测试 → 留 app）。
不抄它的双层薄包装（`@vben/constants` 只是再导出 core）——本仓包数少，双层是纯样板。

### 4.2 共享面三形态与 Nest 侧判据

跨端共享只有三种合法形态（样本全覆盖）：

| 形态                     | 样本                                                                                                                                                                                   | 要点                                     |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| 手写契约包               | novu `@novu/shared`（唯一跨端包，DTO / 枚举 / 常量）、cal.com `types` + `platform/types`（内部类型 vs 对外 DTO 分开）、twenty `twenty-shared`（单包 20 子路径分域）、supabase `common` | 只放两端运行时共享物；不共享「肥客户端」 |
| schema 驱动 RPC          | tRPC（cal.com / documenso）、GraphQL codegen（twenty）、oRPC（typebot）                                                                                                                | 强绑定单一前端栈；跨语言消费方出现时失效 |
| spec 生成类型 + 漂移门禁 | supabase `api-types`（openapi-typescript + `verify-production-types`）、formbricks `api-v3-schemas`（hey-api 生成 zod + `schemas:check`）                                              | **所有样本的生成物都有漂移检查**         |

两条关键事实：

1. **单部署单元不需要契约包**：[dub](https://github.com/dubinc/dub) 的类型全在它自己的 `apps/web/lib`；
   只有渲染进程与业务进程分离部署时 contract 才成为必需。本仓 admin（SPA）+ server（Nest）正是
   分离部署——contract 是必需品，且形态正确（手写契约 + 生成物各管一段）。
2. **Nest 侧判据（twenty + novu 双实证）**：单 Nest app = 单包 + 内部模块（twenty 的
   `twenty-server` + `ModulesModule`）；**出现第二个 Nest 消费方（worker / CLI / webhook 进程）
   才把 dal / shared 升 workspace 包**（novu 四进程才有 `libs/dal`）。novu 另把「通用 shared」与
   「web shared」分开（`@novu/shared` vs `@novu/shared-web`），避免 DOM 代码拖进 Nest——与本仓
   platform-any / platform-web 分组同构。

反面教材 [Infisical](https://github.com/Infisical/infisical)：物理分仓（前后端各一份 lockfile）、
前端手写 API 类型、零机械一致性。它证明「契约重要时，假 monorepo 会退化成人工同步」。

### 4.3 UI 包质量三档

| 档                 | 样本                                                                                                                                                                    | 形态                               |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| 干净               | dub `@dub/ui`（运行时零 workspace 依赖，peer next / react，发 npm）、twenty-ui（仅 base-ui / tabler / clsx / datepicker / zod）、soybean materials（纯 Vue + CSS 变量） | 包不认识业务 store / router / i18n |
| 中间               | vben effects 的 UI 部分（依赖组件库，但用子路径隔离重三方：`./echarts`、`./tiptap`）                                                                                    | 重三方不进主入口                   |
| 被污染（公认反面） | cal.com `ui → lib`（lib 含 sharp / ical / tsdav 服务端重依赖）、documenso `ui → lib`、supabase `ui → common`、typebot `ui → next + zod`                                 | UI 包反向拖进服务端 / 框架依赖     |

**本仓重建约束由此导出**：peer 只有 vue + naive-ui；运行时零 workspace 业务依赖；重三方
（echarts / codemirror / tinymce 类）不进 UI 包，留 Vendor 或将来 plugins 子路径。

构建形态的三阶段（本仓的当前定位是第 ① 阶段）：

1. **源码直消费**（vben effects / soybean；单消费者期）：无 build，`exports` 指 src；
2. **双条件 exports**（`development` / `production` → src，`default` → dist；发 npm 或多消费者时）；
3. **rolldown preserveModules + sideEffects 保留 style**（元素库真按需引入才做，当前属过度设计）。

vben 的坑值得记：内部工具包 `types` 指 dist、turbo `typecheck dependsOn ^stub`，否则读到陈旧
类型假绿；本仓 contract 的 `types` → src + turbo `test dependsOn ^build` 已经避开这一类。

### 4.4 粒度判据

- **Turborepo**：没有「包数 checklist」。官方边界能力 `turbo boundaries` 只抓两类违规——**导入
  包目录之外的文件**、**导入未在 package.json 声明的依赖**；tags 规则可 deny / allow，官方标注
  为 experimental。仓库结构指南的形态是 `apps/`（应用与服务）与 `packages/`（库与工具）分离，
  每个包像「自己的小项目」。
- **Nx**：官方原话是「**没有正确的项目数量**」。该拆的信号 = 测试拖慢 CI / 多 owner / 架构不可见；
  不该拆 = 「总是一起改」/ 配置成本非零 / 早期高频变动。并明确「**复用可能只是拆包的副作用**
  （Reuse might emerge as a positive side effect）」——可复用不是拆包主因。
- **社区共识**：2+ 真实消费者，或存在非复用型边界收益（平台隔离 / 生成物隔离 / 独立 build /
  ownership）；Sandi Metz「错误的抽象比重复更贵」；rule of three；单消费者持续存在的包应评估
  反向 inline。

**合成的本仓判据**（计划文档直接引用这一条）：

> 抽包门槛 = **2+ 真实消费者，或存在非复用型边界收益**；只靠「避免重复」一条时等第二个消费者。
> platform-any 的准入另加纯度前置：**零平台 API 依赖 + ≥1 真实消费者**（决策 5）。

### 4.5 internal package 三形态（Turborepo 官方）

| 形态         | 机制                                    | 代价                                                            |
| ------------ | --------------------------------------- | --------------------------------------------------------------- |
| Just-in-Time | 包直接导出 TS 源码，消费方 bundler 编译 | 不能用 TS `paths`；包 build 不能被 turbo 缓存；消费方必须能转译 |
| Compiled     | 包自己 `tsc` 出 dist，`types` 指源码    | 配置更多；`outputs` 要登记否则缓存白做                          |
| Publishable  | 为 npm 发布准备，最严                   | 要预判外部消费者；需要 changesets 类工具                        |

本仓映射：`@walnut/client` / `@walnut/http` / `@walnut/api-types` ≈ JIT；`@walnut/contract` /
`@walnut/utils` ≈ Compiled（还多一层 CJS 双模，比官方示例更严）；`@walnut/types` 是纯类型包
（JIT 特例，不是第四形态）。官方 TypeScript 指南推荐内部包 `types` → src + `default` → dist，
与本仓五条件 `exports` 同源。

### 4.6 边界机制对照

| 层            | 工具                           | 能 / 不能                                         | 本仓现状                                           |
| ------------- | ------------------------------ | ------------------------------------------------- | -------------------------------------------------- |
| 包图          | `turbo boundaries`（tag 规则） | 传递规则；实验性；只管 workspace 包，不管包内分层 | 已用，deny 黑名单五条                              |
| import 说明符 | ESLint `no-restricted-imports` | 廉价、报到行；适合目录 / 层分组                   | 已用（server 六层 + admin / 前端包禁令）           |
| 文件图        | dependency-cruiser             | 能表达六层方向、禁绕入口、no-circular；配置成本高 | 已判**不引**（架构待办 D19）；madge 0 环在 prepush |
| 死代码        | knip                           | 反向抽包信号，不是边界工具                        | 已用（`exit 0`，不进硬门禁）                       |

行业事实：**边界靠工具强制是少数派**（抽查 cal.com / dub / documenso / formbricks 的 turbo 配置
均无 tags；cal.com 有包级环靠全源码活着）；「靠切分天然单向 + 约定」是主流；vben 的
`check:circular` 只 warn 不 fail 是反面。本仓的三道闸（turbo boundaries + ESLint 分层 +
drift spec）已是超样本水准。

### 4.7 反面教材

- **Infisical**：物理分仓 + 前端手写 API 类型 + 零机械一致性 → 契约退化为人工同步。
- **typebot**：40+ 域小包 → 单个 app 背 30 条 workspace 依赖；其 `packages/schemas` 依赖 `prisma`
  （契约依赖 ORM 生成物，只适合同仓全源码）；`ui` 硬依赖 next + zod。三条都是「粒度太细 +
  纯净度失控」的组合症状。
- **cal.com / documenso**：`ui → lib` 的反向依赖（UI 包拖进服务端重依赖）。

## 5. 与本仓的映射

### 5.1 可以借鉴什么

| 外部结论                                                | 本仓现状                                                   | 动作（结论层）                                   |
| ------------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------ |
| vben effects 四条判据 + 消费者数量                      | 没有成文判据，靠人判断                                     | 写进计划作为「新代码进哪个包」的判据（§4.1）     |
| element-plus 的 peer 策略                               | `@walnut/client` 的 vue / pinia 是 peer；UI 包重建可用同款 | UI 包 peer 只放 vue + naive-ui（决策 1）         |
| soybean materials 的纯净度                              | 本仓 UI 组件多数直接读 store / i18n                        | 重建时用 prop / inject 契约替代 store 读取       |
| Turborepo internal package 三形态                       | 已有 JIT / Compiled / 纯类型三实例                         | 新包按「谁执行源码」选形态，不发明第四种         |
| Nx「没有正确项目数」                                    | 单一 fixed 组 + 少包                                       | 不为「看起来模块化」拆包；按 2+ 消费者或边界收益 |
| documenso 的 server-only / client-only / universal 三分 | platform-any / platform-web / backend tag 三分             | 判据同构，保留                                   |
| 生成物 + 漂移门禁（supabase / formbricks）              | `openapi:check` 已同构                                     | 不需新增机制，只需把剩余手写面收口               |

### 5.2 明确不抄什么

- **vben 的 `@core` ↔ `@vben` 双层薄包装**：本仓包数少，薄包装只增加样板与解析成本。
- **vben 的全 dependencies 策略**：UI 包把 vue / naive-ui 放 dependencies 会让消费方出现双实例；
  本仓跟 element-plus 的 peer 策略。
- **typebot 的 40+ 域小包**：单 app 背几十条依赖是负资产；本仓按「域在 app 内、包只放共享物」
  划分。
- **cal.com / documenso 的 `ui → lib`**：UI 包一旦依赖服务端重依赖，就再也不能被浏览器廉价导入。
- **Infisical 的物理分仓**：契约一旦重要，分仓只能靠人工同步，机械门禁全部失效。
- **element-plus 的阶段 ③（preserveModules + sideEffects 保留 style）**：本仓没有「按需引入
  元素库」的需求，当前做属于过度设计。

### 5.3 抓到的本仓具体改进点

这四条是「方法论 × 本仓实测」交叉出来的，属于包治理而非抽离本身；计划文档可择机纳入中期。

1. **contract 根 barrel 是运行时大桶**：`packages/platform-any/contract/scripts/build-barrel.ts`
   用 `readdirSync` 全量 re-export，`dist/index.cjs` 因此把全部模块拉进入口。Vercel 的实测口径是
   barrel 会拖慢 dev 启动与服务端冷启动（量化见
   [Vercel 博客](https://vercel.com/blog/how-we-optimized-package-imports-in-next-js)）。三种修法
   三选一：文档化「热路径必须走子路径」/ barrel 改显式清单生成 / 加测试断言根导出集等于公共 API
   清单。**先量化热路径再定**（从 admin 的实际 import 分布统计，不靠猜）。**注意**：不要把它写成
   「删 barrel」——ADR 0013 的 barrel 政策仍在。
2. **共享包缺 `sideEffects: false`**：2026-12-01 实查 `@walnut/contract` / `@walnut/types` /
   `@walnut/utils` / `@walnut/client` / `@walnut/http` / `@walnut/api-types`，它们的
   `package.json` 都没有该字段。对纯函数 / 常量包，这是 tree-shaking 的免费收益（UI 包重建时
   更关键：样式副作用要显式保留）。
3. **深路径说明符禁令（附六层看守的现状纠偏）**：`apps/server/eslint.config.ts`
   已经用 `no-restricted-imports` 按层登记 libs、按 rank 禁止上行依赖，未登记分层的 lib
   fail-closed（禁全部 `@walnut-server/*`），另有本地规则禁跨 lib 相对路径逃逸。所以「六层无工具
   看守」的说法不成立；**真正的缺口**是 workspace 包层面的两条说明符禁令——禁
   `@walnut/*/src/*` 与 `@walnut/*/dist/*` 深路径、禁相对路径穿透包目录。
   dependency-cruiser 已由架构待办 D19 判「不引」，不要在本专项重开。
4. **tag 混轴**：现有 tags（**示例，不穷举**：`shared` / `pure` / `platform-any` / `platform-web` /
   `platform-node` / `backend` / `generated` / `frontend` / `app` / `tooling` / `e2e` / `docs`）是扁平一组，
   语义轴混在一起。建议前缀分轴
   `kind:`（app / lib / tooling / generated）+ `platform:`（any / web / node）+ 可选 `layer:`；
   先快照现有允许边再改，成熟子图从 deny 升 allow（platform-any 只许依赖 platform-any 等）。
   这是一次配置迁移，不是抽包，计划里单列。

另有一条**不建议做**：`tsgo` 整图与分包 `types:check` 的取舍需要实测，不先验选择；也不引入 TS
`paths`（tsgo 移除 `baseUrl`，Turborepo 官方同样不推荐）。

## 6. 已拍板决策记录（2026-12-01）

| #   | 决策              | 结论                                                                                                                                                                                                                                                                                                                                                                                    | 调研依据                                                                       |
| --- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| 1   | UI 组件包         | **中期分批重建**（推翻架构地图现行「暂不进 packages」口径）。源码直消费起步（无 build、`exports` 指 src、包级 turbo `build.outputs: []`）；vue / naive-ui 设 peer；纯净度硬约束：不依赖 store / i18n / router / 业务包，重三方不进包；不做 vben 式双层；批次 1 = A 类纯透传 + C 类值转换，批次 2 = B 类纯展示件；Form / Table / CRUD / Tree **永不整体迁**（headless 拆分是长期触发项） | §3.1（候选分档与迁移风险）、§4.1（判据）、§4.3（纯净度三档与构建三阶段）、§5.2 |
| 2   | 契约上收          | 纳入短期第一批：C1 加密信封类型、C2 UUID 判据、C4 批量 id 分隔符上收 `@walnut/contract`；C3 设备 id **优先补 e2e drift 门禁**（前端无消费者，暂不搬值）。server 侧保留 re-export 壳，不动既有 `@walnut-server/*` 引用面                                                                                                                                                                 | §3.2（双写现状与构建约束）、§3.4（覆盖度）、§4.2（共享面形态）                 |
| 3   | client 死面清理   | 纳入短期：退役 `createWalnutStore` + pinia 声明；删 `useDraggableElement` 死导出；处置 `useExpireTimer`（零外部消费，client 内部两处在用）                                                                                                                                                                                                                                              | §3.1（零外部消费实测）；ADR 0017 的收益描述已不成立（§2.5）                    |
| 4   | 旧文档            | **全量订正**：包下沉提案标注被取代并逐条注明 C1-C13 现实归属；ADR 0017 / 0022 / 0007 的失真点；archive 头部矛盾；架构地图的 UI 口径                                                                                                                                                                                                                                                     | §2（考古与失真清单）                                                           |
| 5   | platform-any 准入 | **纯度优先**：准入 = 零平台 API 依赖 + ≥1 真实消费者；密码学 / 安全类仍要求双端逐字节同源（sign-raw / object-paths 维持现状）。因此 `withErrorBoundary`、`list-filters` 这类「纯但当前仅前端消费」的函数**进 `@walnut/utils`（platform-any），不是 client**                                                                                                                             | §4.5（JIT / 纯类型边界）、§4.1（依赖决定分层）、§3.1（候选实测）               |

## 7. 结论与开放点：如何喂给实施计划

### 7.1 三档结论 → 计划的批次骨架

以下是**结论**，不是步骤；批次编号、验收命令、提交顺序由
[实施计划](../plans/package-extraction-plan.md) 决定。

| 档             | 计划应承接的结论                                                                                                                                                                                            | 判据 / 验收方向                                                                                |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| 短期第一批     | ① 契约四值（C1 / C2 / C4 上收 + C3 门禁优先）；② client 死面（`createWalnutStore` / `useDraggableElement` / `useExpireTimer`）；③ 三个纯函数进 `@walnut/utils`；④ admin 死文件（Cookie shim）；⑤ 旧文档订正 | 动 contract 必须五处注册面 + 快照；server 留 re-export 壳；`pnpm types:check` / `pnpm test` 绿 |
| 中期第一批     | UI 包批次 1（A 类 + C 类），源码直消费；componentMap / vite resolver / `components.d.ts` 三处同步 + 手动冒烟                                                                                                | 包内 `grep` 不到 store / router / i18n / 业务 import；demo 页逐项走查                          |
| 中期第二批     | UI 包批次 2（B 类纯展示件）；`useAppDark` / `openOAuthWindow` 下沉 client（`useAppDark` 零改 wrapper；`openOAuthWindow` 改 1 处 import）                                                                    | 消费方零改动或仅 import 路径变化；包 peer 声明正确                                             |
| 中期（可并行） | 包治理：contract 根 barrel 收敛、共享包补 `sideEffects: false`、深路径说明符禁令、tag 分轴                                                                                                                  | §5.3 的三选一与分轴方案；先快照允许边                                                          |
| 长期触发       | Form / Table / Tree / CRUD 的 headless 拆分；后端 lib 整库升包（自建 dist + 装饰器元数据对拍）；element-plus 阶段 ③                                                                                         | 第二个前端 app / 第二个 Node 产品线 / 对外发布（ADR 0007）                                     |
| 永不           | Form / Table / CRUD / Tree 整体迁包；双层薄包装；typebot 式域小包；Infisical 式分仓                                                                                                                         | §5.2                                                                                           |

### 7.2 交给计划的硬约束（调研结论）

这些是「计划不能违背的事实」，不是计划内容：

1. **`exports` 形态按包形态分**：Compiled 包（contract / utils 类）必须带 `types` → `src`，
   运行时给 dist；JIT 源码直消费包（client / http / 未来的 UI 包）的 `exports` 直接指
   `./src/*.ts`，不设 dist 条件。缺 `types` → `src` 会破坏 Compiled 包的「类型从源码读」口径；
   给 JIT 包加 dist 条件则会把它变成另一种形态（并让空 `outputs` 的约定失效）。
2. **源码直消费包的 `build` 必须声明空 `outputs`**（包级 turbo `build.outputs: []`），否则根
   `build` 每次都报「no output files found」并让缓存失真。
3. **server 侧新增运行时包**要同步 `verify-deploy-stage` / `verify-build-assets` 的硬编码断言、
   `alias-table` / `lib-registration` 的 drift spec、`scaffold-lib`、e2e `affected-plan`、
   `pnpm-workspace.yaml` 的 `versioning.fixed`。
4. **migration 永远拿不到 `@walnut-server/*` 别名**：值上收后 migration 仍抄字面量，drift 门禁
   不能删。
5. **commitlint scope、knip、文档三处**（架构地图 / turbo 文档 / package-scripts）是新建包的
   固定登记面；漏登记的症状是发版归属错或文档失真，不会让构建红。
6. **contract 改动 = 五处注册面 + 快照**；任何「只改 `src/<x>.ts`」的计划都不完整。
7. **UI 包迁移必须三处同步**（componentMap / vite resolver / `components.d.ts`）并手动冒烟；
   「构建绿」不是守卫（历史事故）。
8. **不要写死包数 / 文件数 / 引用处数**：判据写成「全部 workspace 包」「有 version 的包」
   「platform-any 组」，数字带口径日期。

### 7.3 开放点（留给计划或后续拍板）

| #   | 开放点                                          | 现状 / 倾向                                                 |
| --- | ----------------------------------------------- | ----------------------------------------------------------- |
| 1   | UI 包的最终包名与目录组                         | 待定；不影响「源码直消费 + 纯净度」两条结论                 |
| 2   | UI 包是否需要独立测试 runner                    | admin 无 vitest；若建包测试，需在包级 turbo 注册 test 任务  |
| 3   | contract 根 barrel 的收敛形态                   | 三选一未选（§5.3 第 1 条）；先量化热路径再定                |
| 4   | tag 分轴是否本轮做                              | 属配置迁移，可与抽离并行；需先快照允许边                    |
| 5   | `useAppDark` 的参数化契约                       | `storageKey` 由 app 注入；`useAppDark` 的其余依赖需逐个确认 |
| 6   | C3 设备 id 的 e2e 副本是否本轮纳入门禁          | 决策 2 定为「优先补门禁」；补哪几份副本待计划确认           |
| 7   | `~/*` 别名与 `const` shim 的清理                | 属零风险卫生项，可随短期批带走，也可单列                    |
| 8   | Form / Table 的 headless 触发条件是否需要更具体 | 当前判据 = 第二个前端 app 或独立设计系统                    |

### 7.4 本篇与计划的分工

- **本篇**：现状事实、业界对照、判据、决策记录、开放点。引用本篇时请带 § 号（如「§3.2 的
  两条硬红线」），计划文档据此组织批次，不再重抄证据。
- **[实施计划](../plans/package-extraction-plan.md)**：批次拆解、验收命令、提交顺序、勾选状态；
  与本篇冲突时，事实以本篇（及其口径日期）为准，执行细节以计划为准。
- 数字会随代码演进变化：引用前重跑，不要抄死读数。

## 相关文档

- [monorepo 架构地图](/content/monorepo/architecture) —— 「我要加 X 放哪」判据与包清单
- [架构待办](/content/monorepo/architecture-todo) —— 架构债唯一真源（D 编号 / C 编号的裁决）
- [前后端契约收口计划](/content/plans/contract-completion-plan) —— contract 侧已完成面与批次
- [package 下沉提案](/content/plans/package-sinking-proposal) —— 上一轮候选（C1-C13）与判定依据
- [契约方案评估](/content/industry-research/frontend-backend-contract-assessment) —— 路线判定
- [ADR 0004 直接契约消费](/content/adr/0004-direct-contract-consumption) /
  [ADR 0007 后端 lib 不升包](/content/adr/0007-backend-libs-not-workspace) /
  [ADR 0017 包重组](/content/adr/0017-package-reorganization) /
  [ADR 0022 后端分层与组合根](/content/adr/0022-backend-lib-layering-and-composition-roots) /
  [ADR 0033 server ESM](/content/adr/0033-server-esm-migration)
- [2026-07-26 内部 lib 抽取建议（归档）](/content/archive/2026-07-26-lib-extraction-recommendations) ——
  「按值不按库」的历史来源

## 引用来源（业界，2026-12-01 核对）

| 主题                            | 来源                                                                         | 用到的结论                                                |
| ------------------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------- |
| 分层与 effects 判据             | https://github.com/vbenjs/vue-vben-admin                                     | 四层模型、四条 effects 判据、双层薄包装的反面             |
| UI 包纯净度（正）               | https://github.com/soybeanjs/soybean-admin                                   | materials 纯 Vue + CSS 变量、零边界机制                   |
| 组件库分层 / peer / ESLint 分组 | https://github.com/element-plus/element-plus                                 | 依赖图分层、peer 仅 vue、目录分组 `no-restricted-imports` |
| 依赖决定分层                    | https://github.com/vueuse/vueuse                                             | shared 零依赖、三方进 integrations                        |
| UI 包被污染（反）               | https://github.com/calcom/cal.com                                            | `ui → lib` 拖进服务端重依赖                               |
| UI 包干净样本                   | https://github.com/dubinc/dub                                                | 运行时零 workspace 依赖、peer next / react                |
| server-only / client-only 三分  | https://github.com/documenso/documenso                                       | 包内三分法与 `ui → lib` 反例                              |
| 生成物 + 漂移门禁               | https://github.com/formbricks/formbricks                                     | `api-v3-schemas` 生成 zod + `schemas:check`               |
| 粒度失控（反）                  | https://github.com/baptisteArno/typebot.io                                   | 40+ 域小包、schemas 依赖 prisma、ui 依赖 next + zod       |
| 分仓导致人工同步（反）          | https://github.com/Infisical/infisical                                       | 物理分仓、手写 API 类型、零机械一致性                     |
| spec 生成 + 校验                | https://github.com/supabase/supabase                                         | `api-types` + `verify-production-types`                   |
| 单 Nest app 单包                | https://github.com/twentyhq/twenty                                           | `twenty-server` + 内部模块；twenty-shared 子路径分域      |
| 多进程才拆 dal                  | https://github.com/novuhq/novu                                               | `libs/dal` 随四进程出现；shared vs shared-web             |
| internal package 三形态         | https://turborepo.dev/docs/core-concepts/internal-packages                   | JIT / Compiled / Publishable；`types` → src               |
| 仓库结构与边界                  | https://turborepo.dev/docs/crafting-your-repository/structuring-a-repository | apps / packages 分离；跨包目录 import 是违规              |
| `turbo boundaries`              | https://turborepo.dev/docs/reference/boundaries                              | 两类违规、tags deny / allow、experimental                 |
| 项目粒度                        | https://nx.dev/docs/concepts/decisions/project-size                          | 无正确项目数；拆分 / 不拆分的信号                         |
| barrel 成本量化                 | https://vercel.com/blog/how-we-optimized-package-imports-in-next-js          | 根 barrel 对 dev 启动与冷启动的影响                       |
| 错误抽象的代价                  | https://sandimetz.com/blog/2016/1/20/the-wrong-abstraction                   | 「错误的抽象比重复更贵」                                  |
| AHA programming                 | https://kentcdodds.com/blog/aha-programming                                  | 避免过早抽象                                              |
| pnpm catalogs                   | https://pnpm.io/catalogs                                                     | catalog 统一版本                                          |
| knip monorepo                   | https://knip.dev/features/monorepos-and-workspaces                           | 死代码 / 反向抽包信号                                     |

## 追记（2026-12-03）：新端驱动的 packages 拓扑展望

> 本节**只追加**：前文的现状盘点、三档结论与 §6 的决策记录一字不改，仍然是本篇的活口径。

背景：仓库计划新增 apps/mobile-app（Vue 3 + Vite 构建 web 内核、Capacitor 打原生壳）与
apps/miniapp（Taro + Vue 3 的微信小程序）。两端的选型调研见同目录的
[mobile-miniapp-selection-research.md](./mobile-miniapp-selection-research.md)，实施计划见
[../plans/mobile-miniapp-plan.md](../plans/mobile-miniapp-plan.md)。本节的唯一任务是回答一个问题：
**所有者给出的目标拓扑草案，按本仓的现状与判据看，每一项各自落在哪里**——不排批次、不建包。

选型已于 2026-12-03 定案（Capacitor 一栈 + Taro 一栈的「标准 Vue 生态两栈拆分」），uni-app x 出局、
不做对照实验；下面的映射按主案生效。定案依据与文献口径以选型篇的 2026-12-03 追记为准。

### 目标拓扑草案（2026-12-03 输入）

```text
apps/
  mobile-web/       # Vue 3 + Vite + Capacitor（仓库口径统一叫 mobile-app）
  miniapp/          # Taro Vue

packages/
  api/              # API 请求和接口定义
  domain/           # 业务领域逻辑
  schemas/          # Zod / 数据检验
  types/            # TypeScript 类型
  utils/            # 纯 JS/TS 工具
  i18n/             # 国际化
  config/           # 跨端配置
  ui-web/           # Web UI
  ui-mini/          # 小程序 UI

infra/
  native/
    android/
    ios/
```

**这是外部输入草案，按本仓判据映射落地**：草案列的是概念，不是建包清单；每一项是否成立、以什么
名字与形态落地，取决于下表的现状对齐与判据，最终由实施计划逐批拍板。草案里的 mobile-web 与
仓库口径的 mobile-app 是同一物的两个名字，落地统一用后者。

### 草案概念 ↔ 本仓现状

| 草案概念     | 本仓现状（2026-12-03 核对）                                                                                                                                                                                                                                                                                        | 落地判据 / 去向                                                                                                                                                                                                                                                                                                                                                                            |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| api          | 已由既有包分担：`@walnut/client` 的 `BaseAPI` / `BaseAPIType`（HTTP 客户端以结构接口 `BaseAPIHttpClient` 注入，不绑实现）、`@walnut/http` 的 axios 机制层（拦截器 / 缓存 / 取消 / 节流）、`@walnut/api-types` 的 OpenAPI 生成物。admin 的端点函数在 `apps/admin/src/api/`，按 §3.1 的判定留 app                    | 不新建同义包。缺的是**传输 adapter 缝隙**：`@walnut/http` 的 `Axios` 构造只收 axios 的 `AxiosRequestConfig` 与拦截器三元组，没有独立传输抽象（axios 的 `adapter` 配置可作临时注入点，但没有为 Capacitor / Taro 定义过契约）；Taro 的 `Taro.request` 不是 axios，小程序侧只能另实现 `BaseAPIHttpClient` 结构面。缝隙形态与端点是否上收（2+ 真实重复才上收）由实施计划定，共享包不绑死 axios |
| domain       | 不存在。业务逻辑现在分布在 admin 的 `views` / `store` 与 server 的领域 lib（后者不升包，ADR 0022）                                                                                                                                                                                                                 | 触发制新建：只有「新端与 admin 复用同一份业务规则」的 2+ 真实消费者出现才成立；进 platform-any 另须 ADR 0035 的纯度准入。方向是共享规则，不是把 admin 的 store 搬成 domain 包                                                                                                                                                                                                              |
| schemas      | 没有 Zod 契约层。ADR 0016 是**后端校验策略 ADR**（NestJS class-validator + 自定义装饰器体系），不是全仓禁令；其正文原话「The frontend has no runtime schema validation layer」。zod 4 当前只用于构建期 env 校验（见 [ADR 0016](../adr/0016-validation-strategy.md) 与 [zod-evaluation](../adr/zod-evaluation.md)） | **已拍板建包**（前端共享 Zod 校验层）：ADR 0016 的触发条件第 1 条（前端接入 Zod）与第 4 条（3+ 前端共享同一后端）由本专项满足；后端 class-validator 维持现状。schemas 独立包（对齐草案 schemas 位）建包方向已定，包名 / 形态与首个消费面在共享层适配批落                                                                                                                                   |
| types        | `@walnut/types`：纯类型、零运行时，当前消费方在前端                                                                                                                                                                                                                                                                | 直接复用，不新建同义包。跨端常量与 wire 契约在 `@walnut/contract`、纯类型在 `@walnut/types`（架构地图的两行判据）                                                                                                                                                                                                                                                                          |
| utils        | `@walnut/utils`：platform-any，纯度准入 = 零平台专有 API + ≥1 真实消费者（ADR 0035）                                                                                                                                                                                                                               | 直接复用；新端的纯函数按同一纯度判据进包，不建「移动端工具包」。共享层纪律（纯 TS、零 Node API、零 DOM）与这条准入同向                                                                                                                                                                                                                                                                     |
| i18n         | 内聚在 admin：vue-i18n 实例 + `messages: {}`，语言包真源在后端数据库（`apps/admin/src/locales/`）；主计划 §1.3 原列 `@walnut/i18n` 维持不建，2026-12-03 已重开（见右栏）                                                                                                                                           | **方向已拍板拆包**（所有者重开 ADR 0017 追记的「维持不建」红线）：深度调研落地为同目录 [i18n-cross-end-research.md](./i18n-cross-end-research.md)；推荐形态是「引擎无关 core 包（platform-any）+ 各端薄 adapter（admin / mobile 用 vue-i18n，小程序用 core 轻量 t()）」，推荐案待评审定案。包建在共享层适配批，不预建                                                                      |
| config       | 跨端常量已归 `@walnut/contract`；admin 自己的常量与运行时配置在 `apps/admin/src/const/`；构建期 env schema 在 `@walnut/vite-config`                                                                                                                                                                                | 触发制。只有出现「新端与 admin 必须读同一份运行时配置、且它不属于 contract 的常量面」的事实时才新建；否则复用既有三处                                                                                                                                                                                                                                                                      |
| ui-web       | 已有四层 UI 包：`@walnut/ui`（base）/ `@walnut/ui-composite` / `@walnut/ui-motion` / `@walnut/ui-plugin`；源码直消费、peer 仅 vue / naive-ui、三方能力库走 optional peer（ADR 0037）                                                                                                                               | **概念对应、不改名、不另建 ui-web 包**。mobile-app 的 web 内核与 admin 同为 Vue + 浏览器，可消费四层（peer 与样式假设在移动端是否成立由实施计划验证）；miniapp 不能复用——无 DOM，naive-ui 不可用                                                                                                                                                                                           |
| ui-mini      | 不存在                                                                                                                                                                                                                                                                                                             | 触发制新建。它是 Taro 运行时上的第一方组件层，依赖形态与四层 UI 包不同（不是浏览器，也没有 naive-ui），组归、peer 与准入要新写；包名与目录在立项时按仓内命名判据定，草案的 ui-mini 只是概念占位                                                                                                                                                                                            |
| infra/native | 仓库没有 infra 顶层目录，也没有 android / ios 工程                                                                                                                                                                                                                                                                 | 触发制新建，且**不属于 packages 抽离**：它是应用外壳工程，落在实施计划的端侧构建段与仓库结构判据里；packages 侧不为它预先造任何包                                                                                                                                                                                                                                                          |

表外补充：

- 草案没有列 contract：跨端常量与 wire 契约仍由 `@walnut/contract` 独立承担（ADR 0004 无包装层），
  不并进草案的 types 位。
- 共享层纪律横贯所有共享包：**纯 TS、零 Node API、零 DOM**——ADR 0035 的纯度判据在这条纪律下
  直接可用。Taro 默认不编译 node_modules，pnpm 符号链接形态的共享包由谁转译（Taro 侧编译配置，
  还是共享包自建产物）必须在实施计划里显式回答；这是构建问题，不是拓扑映射本身。
- 草案的层级里没有「生成物」位：`@walnut/api-types` 的可再生性（`openapi:check` 双段门禁）是
  现有契约链的组成部分，新端消费 API 类型时沿用，不复制生成链路。

**与本篇的关系**：本节不改本篇的任何结论——§0 的三档剩余工作、§6 的五项决策、§7 的硬约束继续
有效，新端工作的执行真源是 [mobile-miniapp-plan.md](../plans/mobile-miniapp-plan.md)。建包判据
继续适用：一般门槛 = **2+ 真实消费者，或存在非复用型边界收益**（主计划
[§1.1](../plans/package-extraction-plan.md)）；进 platform-any 另加 ADR 0035 的纯度准入。草案里的
每个 packages 条目在被判据接纳前都只是概念，不构成建包承诺。

**2026-12-03 补充拍板**：桌面端壳（Electron / Tauri 类套壳）加入新端清单，作为**第一批次**先行
——它更贴近现有 web 生态，只是壳选型。拓扑草案树本身不改（仍是外部输入原样）；桌面端计划另文
（尚未存在），建成后与本篇互链。
