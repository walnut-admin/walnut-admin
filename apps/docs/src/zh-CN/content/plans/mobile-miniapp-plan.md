# mobile-app / miniapp 新端：实施计划大纲

> **定位**：把 [mobile-app / miniapp 选型调研](../industry-research/mobile-miniapp-selection-research.md) 的结论落成**批次骨架**：每批做什么、按什么顺序、验收门禁是什么。「为什么」在调研篇，本篇只写「做什么、怎么验」；逐步操作手册不在本篇。
> **读者**：执行各阶段的 agent 与评审的仓库所有者。选型已于 2026-12-03 定案，P0 验证批通过后进入 P1。
> **权威边界**：批次拆解、验收口径与已拍板决策以本篇为真源；选型论证与对比数据以调研篇为真源；现状判断以[架构地图](../monorepo/architecture.md)为准。与代码冲突时以代码为准并回改本篇。
> **状态**：**规划中 · 未开工**（2026-12-03 立项；同日选型定案并重排 P0）。批次表随推进更新勾选；P0 验证批未过之前不进入 P1。
> **口径**：2026-12-03 口径；数量写判据不抄死数——包数以 `pnpm-workspace.yaml` 的 `packages` 字段为准，门禁段以 `tooling/scripts/src/ci/prepush.ts` 的表为准。**尚未存在的路径与包名在正文里不加反引号**（`lint:docs-refs` 会把反引号里的路径当真实引用）。

## 0. 已拍板决策

本节把**选型建议输入**固化为可执行决策；论证、对比数据与来源在调研篇，本篇不复述。

| 编号 | 决策项           | 结论                                                                                                                                                                                                                                                                                                                                   | 依据                                               |
| ---- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| D1   | 应用与位置       | 新增 apps/mobile-app（Vue 3 + Vite web 内核 + Capacitor 原生壳）与 apps/miniapp（Taro Vue 3 微信小程序）。目标拓扑草案里的 mobile-web 即 mobile-app 口径，仓库统一叫 mobile-app。                                                                                                                                                      | 调研篇 · 选型结论；目标拓扑草案（2026-12-03 输入） |
| D2   | 主选型方向       | **定案**：App 端 = Vue 3 + Vite + Capacitor；小程序 = Taro Vue 3（标准 Vue 生态两栈）。uni-app / uni-app x 彻底出局，**不做对照实验**（UTS spike 与性能实测取消）；理由：Vapor 只覆盖 App 端、小程序无收益，App 端直接用 Vue 原生 H5 + Capacitor。传统 uni-app 出局（官方 App 平台 2027 年初停维）。                                   | 调研篇 · 2026-12-03 追记定案                       |
| D3   | 共享层纪律       | 共享包只放纯 TS：零 Node API、零 DOM；HTTP 传输走 adapter 注入（App 端 CapacitorHttp，小程序端 Taro.request），**不在共享包绑死 axios**；共享包不认识业务拦截器与 UI。                                                                                                                                                                 | 调研篇 · 共享层与兼容矩阵                          |
| D4   | 工具链解耦       | miniapp 用 Taro 自带 Webpack5，**不与桌面 Vite 8 共链**；`@tarojs/*` 全家桶用 catalog 锁同一版本；两个 app 各自拥有构建配置，不共享桌面 Vite 插件表。                                                                                                                                                                                  | 调研篇 · Taro 编译链与兼容矩阵                     |
| D5   | UI 分端分包      | **UI 按端独立、只共享逻辑层**：不抽跨端 UI 组件。miniapp 不复用 web / mobile-app 的 UI；ui-web 对应既有 `@walnut/ui` 组的 base / composite / motion / plugin 子包（概念对应不改名）；ui-mini 触发制新建，首个可复用组件出现前留在 app 内。                                                                                             | 调研篇 · monorepo 组织经验与选型含义               |
| D6   | 原生壳位置       | 按目标拓扑草案放 infra/native/{android,ios}，Capacitor 的 androidPath / iosPath 指过去；若 PoC 出现工具链摩擦（Gradle / Xcode / CI 路径），回退到 app 内目录，只改配置一行。                                                                                                                                                           | 目标拓扑草案（2026-12-03 输入）                    |
| D7   | 本篇的真源地位   | 本篇是新端工作的**唯一执行真源**；[Package 抽离实施计划](./package-extraction-plan.md) 只保留接口与指针，不在那边展开新端批次。                                                                                                                                                                                                        | 2026-12-03 所有者口径                              |
| D8   | 前端共享 Zod 层  | **拍板建独立 schemas 包**（前端共享 Zod 校验层）。ADR 0016 是**后端**校验策略 ADR（NestJS class-validator + 自定义装饰器体系），不是全仓禁令；其触发条件第 1 条（前端接入 Zod）与第 4 条（3+ 前端共享同一后端）由本专项满足；后端 class-validator 维持现状。包名 / 形态（独立包，对齐目标拓扑草案的 schemas 位）与首个消费面在 P2 落。 | 2026-12-03 所有者拍板；ADR 0016 正文与触发条件     |
| D9   | i18n 拆包        | 方向拍板拆包（重开 ADR 0017 追记的「维持不建」红线）；形态按 [i18n 跨端调研](../industry-research/i18n-cross-end-research.md) 的推荐案评审后落（引擎无关 core 包 + 各端薄 adapter）；包建在 P2，不预建。                                                                                                                               | 2026-12-03 所有者拍板；i18n 调研篇                 |
| D10  | L4 headless 拆分 | 维持 ADR 0037 **不启动** headless 抽包；新端表单 / 表格端内实现（mobile-app 可消费 `@walnut/ui` 四层包基础能力，miniapp 用 Taro 生态组件）；未来 2+ 端出现同构表单规则的事实再重开 ADR 0037。                                                                                                                                          | 2026-12-03 所有者拍板；ADR 0037 Decision 4         |
| D11  | 顶层执行顺序     | 桌面端壳（Electron / Tauri 类套壳）为**第一批次**先行——更贴近现有 web 生态、只是壳选型；桌面端计划见 [desktop-app-plan.md](desktop-app-plan.md)。桌面端完成后再启动本篇的 mobile / miniapp 批次。                                                                                                                                      | 2026-12-03 所有者拍板                              |

## 1. 目标与原则

### 1.1 目标

- 在**不动桌面 admin 工具链与行为**的前提下，新增 App（Capacitor 壳）与微信小程序（Taro）两端。
- 共享层只承载逻辑、类型、schema 与传输接口；两端各自拥有 UI、路由、构建链与发布节奏。
- **UI 按端独立、逻辑层共享是已定边界**（2026-12-03）：miniapp 是独立的一套 UI，不复用 web / mobile-app 的 H5 UI；共享的只有逻辑层。不再作为待验证项。
- 每批可独立验收、独立回退；选型已于 2026-12-03 定案，P0 只验证共享层接入与真机分发链，不再做选型对比实测。
- 最终验收口径是一个业务闭环（登录 + 列表 + 表单）在桌面 / App / 小程序三端的业务数据与行为一致（UI 各自独立），而不是「能编译」。

### 1.2 原则

| 原则         | 含义                                                                                                        | 为什么                                                                  |
| ------------ | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| 端自治优先   | 每个 app 自己选构建器、自己管 UI；共享只放与平台无关的部分                                                  | Taro 与 Vite 8 的编译链没有交集，强行统一会把两边都拖慢                 |
| 纯度优先     | 共享包按 ADR 0035 的「零平台专有 API + ≥1 真实消费者」准入；宁可 app 内重复，不把 DOM / Node API 塞进共享包 | 小程序没有 `process` / `Buffer`，App WebView 与桌面浏览器的能力面也不同 |
| 数据说话     | 体积、兼容性与真机表现一律实测；官方 benchmark 只用于校准方法；选型已定案，不再做同页面性能对比             | 官方性能数据全部来自官方自测、零第三方复现；定案后不以宣传数据做决策    |
| 门禁先于功能 | P0 验证批未过不进 P1；每批有验收门禁；新增门禁走既有三表与钉死测试                                          | 先建骨架再验证共享层接入，会把「架构不可行」伪装成「实现问题」          |
| 不破既有     | 桌面 admin、`apps/e2e` 与现有共享包消费面语义不变                                                           | 新端不能以牺牲主产品稳定性为代价                                        |
| 小步可回退   | 按 app、按包、按批独立提交；回退方案在开工前写好                                                            | 新端失败形态常常是「能跑但不对」，需要能整段退回去                      |

### 1.3 不做清单（红线）

| 不做                                                          | 一句理由                                                                                                                                         |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| 不抽跨端 UI 组件                                              | 小程序组件模型、样式隔离与 rpx 和 Web DOM 不同构；跨端抽组件会把两端都做成四不像                                                                 |
| 不破 platform-any 纯度纪律                                    | 共享包一旦 import DOM / Node API，小程序产物就要 polyfill，主包体积与启动成本立刻失控                                                            |
| 不用 uni-app / uni-app x（2026-12-03 定案出局，未做对照实验） | Vapor 只覆盖 App 端（小程序 / H5 无收益）；App 端直接用 Vue 原生 H5 + Capacitor；传统 uni-app 的 App 平台 2027 年初停维。文献口径保留在调研篇 §7 |
| 共享包不引入 Node / DOM API                                   | 微信小程序运行环境没有 `process` / `Buffer` / `fs` / `crypto`；App WebView 也不等于浏览器全能力                                                  |
| 不在共享包绑死 axios                                          | axios 的默认 adapter 依赖 XHR；小程序与原生壳都要注入自己的传输实现，绑定即不可移植                                                              |
| miniapp 不与桌面共 Vite 链                                    | Taro 的 Vite 编译器 peer 锁 ^4，与桌面 Vite 8 不兼容；生产用其自带 Webpack5 最稳                                                                 |
| 不在 P0 通过前建 workspace 包 / 登记 versioning               | PoC 产物不进主干的 workspace 图，避免「验证失败还要拆包」的二次成本                                                                              |
| 不把现有 admin 页面整页搬到新端                               | 先最小闭环定位差异，再按真实业务页扩；整页搬迁会把桌面耦合原样带过去                                                                             |
| 不把 Capacitor / Taro 原生工程放进共享层                      | 原生工程不是 TS 包，位置按 D6；共享层只放可被两端编译的纯逻辑                                                                                    |
| 不引用第三方性能数字做架构决策                                | 所有性能声明必须自己的页面、自己的设备、自己的数据实测；官方数据只校准方法                                                                       |
| 不为「将来可能」预建 domain / ui-mini / config 包             | 没有 2+ 真实消费者或边界收益的包只会增加登记面与维护成本；schemas 与 i18n 已有 2026-12-03 拍板、按批次建，不在此列                               |

## 2. 目标拓扑与现状映射

### 2.1 目标拓扑草案（2026-12-03 输入）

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

### 2.2 现状映射（2026-12-03 核对）

先说判据：**草案里的一个目录不等于要新建一个包**。映射结果分三种——① 对应既有包（只加消费面或适配缝隙）；② 先留在 app 内、触发制；③ 确需新建包（过 ADR 0035 纯度准入 + 一般抽包门槛）。新建包一律补测试、过建包 checklist。

| 草案项           | 现状（2026-12-03）                                                                                                                                                                                                                                        | 结论                                                                                                                                                                                                             |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| apps/mobile-web  | 不存在；桌面 admin 是 Vue 3 + Vite 8 SPA，Capacitor 只消费 webDir 产物、与 Vue / Vite 版本零耦合                                                                                                                                                          | P1 新建 app；仓库口径 mobile-app。web 内核独立 Vite 配置，不复用 admin 的业务耦合面                                                                                                                              |
| apps/miniapp     | 不存在；Taro 4.x 对 Vue 3 一等支持，但 `@tarojs/plugin-framework-vue3` 的 peer 锁 Vite ^4 / Webpack ^5                                                                                                                                                    | P1 新建 app；生产走 Taro 自带 Webpack5（D4）                                                                                                                                                                     |
| packages/api     | 无独立 api 包。HTTP 机制在 `@walnut/http`（axios 实例与缓存 / 取消 / 限流等 adapters，platform-web），生成类型在 `@walnut/api-types`，`@walnut/client` 的 `api/base` 已有 `BaseAPIHttpClient` 的 getter 注入面（但包本身是 platform-web、依赖 DOM / Vue） | 对应既有三包 + **新增传输 adapter 缝隙**（P2）。小程序端不整体 import `@walnut/client` / `@walnut/http`，只消费经纯度审计的子路径与生成类型；是否把 BaseAPI 上收 platform-any 按触发制评估                       |
| packages/domain  | 不存在；业务逻辑现分在 admin 的 store / views 与 server 的领域 libs                                                                                                                                                                                       | 触发制：至少两端消费同一段非 UI 逻辑（2+ 真实消费者）才建；先留在各 app                                                                                                                                          |
| packages/schemas | 无跨端运行时 schema 包。后端 DTO 仍走 class-validator（ADR 0016 维持）；zod 4 只用于构建期 env 校验（配置在 `tooling/vite-config/src/env/`）；admin 表单没有 zod 校验层                                                                                   | **已拍板建包**（前端共享 Zod 校验层，D8）：独立包、对齐目标拓扑草案的 schemas 位；包名与首个消费面 P2 定。ADR 0016 是**后端**校验策略（class-validator 维持），前端不受其阻断；其触发条件第 1 / 4 条由本专项满足 |
| packages/types   | 既有 `@walnut/types`（纯类型、零运行时）                                                                                                                                                                                                                  | 直接消费，不新建                                                                                                                                                                                                 |
| packages/utils   | 既有 `@walnut/utils`（双端同源 + 平台无关纯函数，ADR 0035）                                                                                                                                                                                               | 直接消费；新增函数按纯度准入，不把「没地方放」的东西扔进去                                                                                                                                                       |
| packages/i18n    | 现内聚于 `apps/admin/src/locales/`；语言包真源在后端数据库，admin 的 messages 为空                                                                                                                                                                        | **方向已拍板拆包**（重开 ADR 0017 红线，D9）；形态按 [i18n 跨端调研](../industry-research/i18n-cross-end-research.md) 推荐案评审后落（core + 各端薄 adapter）；包建在 P2，不预建                                 |
| packages/config  | 现内聚于 `apps/admin/src/const/` 与构建期 env schema                                                                                                                                                                                                      | 跨端化触发制；先各自 app 内管理，满足 2+ 消费者或边界收益再建包                                                                                                                                                  |
| packages/ui-web  | 既有 `@walnut/ui` 组的 base / composite / motion / plugin 子包，组容器在 `packages/platform-web/ui/`                                                                                                                                                      | 概念对应，**不改名**；mobile-app 直接消费这些子包（platform-web 组）                                                                                                                                             |
| packages/ui-mini | 不存在                                                                                                                                                                                                                                                    | 触发制新建。判据：第二个小程序页面消费同一组件，或组件需要独立测试 / 版本边界；单页面内组件先留在 app                                                                                                            |
| infra/native     | 不存在                                                                                                                                                                                                                                                    | 按 D6 在 P1 / P4 建目录，**不建 workspace 包**（原生工程不是 TS 包）；Capacitor 配置指过去                                                                                                                       |

> 注：zod-evaluation 的 2026-11-04 订正把 zod 4 的消费者写在 admin 的构建配置；该配置已随 ADR 0030 迁到 `tooling/vite-config/src/env/`，本表按现状写。

## 3. 批次骨架

节点标记（沿用 Rust 工具链迁移计划的词汇）：**已落地** / **可直接实施**（前置满足即可开工）/ **需拍板**（所有者决定后才能开工）/ **触发制**（条件满足才排期）/ **观望**（不排期，持续观察上游与数据）/ **否决**（不做）。本篇未开工，因此没有「已落地」项。

**执行顺序（2026-12-03 拍板）**：桌面端壳（Electron / Tauri 类套壳）作为第一批次先行——更贴近现有 web 生态，只是壳选型；桌面端计划见 [desktop-app-plan.md](desktop-app-plan.md)。桌面端完成后再启动本篇的 mobile / miniapp 批次。

### 3.0 批次总览

| 批  | 内容                            | 前置              | 标记                             | 状态   |
| --- | ------------------------------- | ----------------- | -------------------------------- | ------ |
| P0  | 验证批：共享层接入 + 真机分发链 | —（所有者已拍板） | 可直接实施                       | 未开工 |
| P1  | workspace 准备批                | P0 验证批通过     | 需拍板（platform 轴 / tsconfig） | 未开工 |
| P2  | 共享层适配批                    | P1                | 可直接实施                       | 未开工 |
| P3  | miniapp 最小闭环                | P2                | 可直接实施                       | 未开工 |
| P4  | mobile-app Capacitor 壳最小闭环 | P2；可与 P3 并行  | 可直接实施                       | 未开工 |
| P5  | CI 与发版                       | P3 / P4           | 可直接实施                       | 未开工 |

### 3.1 P0 验证批：共享层接入 + 真机分发链

**目标**：先证明「两端共享逻辑层」在 Taro 编译链上成立，再证明 Capacitor 真机包与小程序分发链能跑通。**P0 验证批通过才进 P1。** 选型已于 2026-12-03 定案（D2），本批不做选型对比实验。

**实验一（必做，第一件事）：共享层接入小程序**

动作：

1. 在**不进 workspace** 的临时目录 / 分支搭最小 Taro Vue 3 demo，接入既有共享包（`@walnut/contract` / `@walnut/types` / `@walnut/utils` 等纯 TS 包）。
2. 验证 Taro 编译：`compile.include` 或「共享包以编译产物为入口」二选一，确认 pnpm 符号链接包能被 Taro 编译；产物检查无 `process` / `Buffer` 残留。
3. HTTP 注入：共享 API 层注入 `Taro.request` adapter，调通一个真实后端接口（登录或列表）。
4. 体积：主包 ≤ 2MB；产物分析确认共享层没有把大依赖拖进主包。

验收：上述四条逐条通过并留档（编译配置、接口记录、产物分析）。**不过关则两端共享逻辑层架构重设计**，不进入 P1。

**实验三：真机与分发链**

动作：

1. Capacitor 出 Android 真机包：相机拍照上传 + 本地存储登录态（Preferences）两个原生能力跑通；记录键盘与 safe-area 表现（Capacitor 9 `insetsHandling=native` 下 `env(safe-area-inset-*)` 的实际行为）。
2. iOS 仅要求 CI 能出安装包（构建通过、产物可安装）；真机测试等苹果账号 / macOS 构建资源到位再补。
3. 小程序分包 `preloadRule` 在真机（不是开发者工具）验证一次。

验收：Android 真机包可安装，两项原生能力可用且拒绝路径有记录；iOS 安装包由 CI 产出；小程序分包预下载真机生效。

**已取消的实验**：原「三端同页面打通」实验（原实验二）取消——miniapp 是独立的一套 UI，不可能复用 web / mobile-app 的 UI，复用的只有逻辑层；整页三端实验没有必要（边界结论见 §1.1）。原 uni-app x 对照实验（原实验四）取消——选型已定案、uni-app x 出局，不做 UTS spike 与性能实测（文献口径保留在调研篇 §7）。原实验要暴露的小程序坑（`<script setup>` 组件事件绑定、rpx / 样式隔离、分包 `preloadRule` 真机验证）并入 §3.4 的注意点与验收项，不丢。

**依赖**：无（所有者已拍板，可直接开工）。

**输出与门禁**：实验一与实验三的实测记录留档；两项都通过才进 P1。实验一不过关 → 重设计共享逻辑层；实验三不过关 → 修端侧工程或降级 iOS 范围，不阻塞共享层结论复用。

### 3.2 P1 workspace 准备批

**目标**：把两个 app 合法地放进 workspace，门禁全绿，且不改变桌面行为。

动作：

1. 建两个 app 骨架（各自官方模板；最小页面可跑）。mobile-app 的 web 内核用独立 Vite 配置；miniapp 用 Taro 自带 Webpack5。
2. 包名与提交 scope：两个 app 的包名在 @walnut 作用域下批内定，登记 commitlint 的 SCOPES 与文档三处（架构页 / turbo 包表 / package-scripts）。
3. versioning.fixed：两个 app 按现有 app 形态声明 version 并加进 `pnpm-workspace.yaml` 的 fixed 组；组成员数 == 有 version 的包数由 `versioning-config.test.ts` 机械拦。
4. turbo tags：mobile-app 建议 kind-app + platform-web；miniapp 的 platform 轴取值**待拍板**——复用 platform-web，或新增取值（如 platform-mini）。若新增，同批改 `tooling/scripts/src/ci/check-turbo-cache.ts` 的三轴白名单与根 `turbo.json` 的 boundaries 规则，并补反向断言；现行白名单只接受 platform-any / platform-web / platform-node。
5. tsconfig：mobile-app 建议用 `@walnut/tsconfig` 的 vue.json；miniapp **待拍板**（`ts.json` vs `vue.json`——vue.json 对 SFC 类型检查更自然；Taro 模板要求专属 compilerOptions 时做局部覆盖，不新增预设）。
6. catalog：`@tarojs/*` 与 `@capacitor/*` 进 catalog（`catalogMode: strict` 下包内只能写 `catalog:`）；`@tarojs/*` 全家桶锁同一版本（D4）；Capacitor 锁 9.x 线并跟随 minor。
7. 不把 miniapp 接进桌面 Vite 链：不 import `@walnut/vite-config`，不共享 Vite 插件表。

验收门禁：

- `pnpm install --frozen-lockfile` / `pnpm walnut boundaries` / `lint:turbo-cache` / `syncpack:lint` / `versioning-config.test.ts` 绿。
- 两个 app 的最小 dev / build 冒烟各一次；mobile-app 的 web 产物可被 Capacitor 消费（P4 才接壳，P1 只验 web）。
- 桌面 admin 的构建与 `apps/e2e` 既有用例不受影响（P1 不碰 admin 代码）。
- 新增 tags / catalog / fixed 成员三处与文档同步；knip 无新增误报（新包未消费的导出按触发制处理）。

**依赖**：P0 验证批通过；批内两项待拍板（platform 轴、miniapp tsconfig）先决。

### 3.3 P2 共享层适配批

**目标**：共享层在两端可用，且不违反纯度与工具链纪律。

动作：

1. **HTTP 传输 adapter 化**：定义最小传输接口（url / method / headers / body / response，错误归一），App 端注入 CapacitorHttp（或 fetch + 服务端 CORS），小程序端注入 Taro.request；共享层不 import axios、不直接调 fetch。`@walnut/client` 的 `api/base` 已有 `BaseAPIHttpClient` getter 注入面，可作为接口形状的参照；是否把 BaseAPI 上收 platform-any 按触发制评估（当前它在 platform-web，小程序只消费经审计的子路径）。
2. **schemas 包落地（前端 Zod 共享校验层，D8）**：新建独立 schemas 包，对齐目标拓扑草案的 schemas 位；包名与首个消费面批内定。技术前提已核实：ADR 0016 是**后端校验策略**（NestJS class-validator + 自定义装饰器体系），不是全仓禁令——其正文原话「The frontend has no runtime schema validation layer」，触发条件第 1 条（前端接入 Zod）与第 4 条（3+ 前端共享同一后端）正是本专项满足的。后端 class-validator 维持现状（封装重、短期不动，未来可能随生态演进拆除）。zod 是纯 JS、零依赖、不用 Node API，两端均可运行（调研篇 §4.3 已核）；首个消费面（登录 / 表单校验）在本批落。
3. **i18n core 建包挂接点（D9）**：拆包方向已拍板（重开 ADR 0017 追记的「维持不建」红线），形态按 [i18n 跨端调研](../industry-research/i18n-cross-end-research.md) 的推荐案评审后落——推荐案是「引擎无关 core 包（platform-any）+ 各端薄 adapter（admin / mobile 用 vue-i18n，小程序用 core 轻量 t()）」。本批只落 core 建包与 adapter 挂接点，不预建、不扩面；config 仍按原触发制留在 app 内。
4. 若新建包：五处注册面（entries / barrel / exports / 测试 / 文档）一次到位；补 `*.test.ts`；过 ADR 0035 评审并留记录。
5. **共享包产物审计**：小程序产物无 `process` / `Buffer` 残留；App 端 bundle 不因共享层引入 Node polyfill。

验收门禁：

- 同一接口在桌面 admin、mobile-app、miniapp 各调通一次（桌面行为不变）；两端校验错误文案一致。
- schemas 包建立并通过建包 checklist；同一 schema 在 App / 小程序各跑一次合法与失败路径，错误文案一致。
- i18n core 按推荐案评审结论建包或明确暂缓，app 侧 adapter 挂接点写入文档。
- 共享包纯度审计通过：零 Node API、零 DOM、零 Vue 运行时依赖（platform-any 部分）；新包过 ADR 0035。
- 小程序主包体积仍 < 2MB；产物分析无 Node polyfill。
- `pnpm test` / `pnpm types:check` / `boundaries` 绿；新包按建包 checklist 全绿。

**依赖**：P1；P0 实验一的共享层接入结论。

### 3.4 P3 miniapp 最小闭环

**目标**：登录 + 列表 + 表单一个业务闭环，在微信开发者工具与真机可用。

动作：

- 复用 P2 的 api adapter、schemas、types / utils；页面 UI 先写在 app 内（ui-mini 不建包）。**UI 按端独立**：miniapp 是独立的一套 UI，不复用 web / mobile-app 的 UI，只共享逻辑层（已定边界，不再验证）。
- 分包：主包只放入口与登录；列表 / 表单按业务域分包；配置 `preloadRule`。
- 注意点（原三端同页面实验的遗留清单，随实验取消转入本批）：① `<script setup>` 下 Taro 组件事件绑定（taro#15489）；② `designWidth` 与 rpx / 1px 边框；③ 组件样式隔离（`styleIsolation` / `addGlobalClass`）；④ 分包 `preloadRule` 仅真机生效（开发者工具不可信）。
- 登录态与 token 刷新走共享 adapter；错误码映射走 contract（若已有常量）。

验收门禁：

- 微信开发者工具 + iOS / Android 真机各一台：登录、列表分页、表单校验与提交、错误提示全通。
- 主包 < 2MB；分包预下载真机生效；首屏与列表滚动无阻断。
- 与桌面端对同一业务对象增改查结果一致（字段、枚举、错误码）。
- 小程序端无 Node polyfill、无 DOM API 运行时错误。

**依赖**：P2；可与 P4 并行。

### 3.5 P4 mobile-app Capacitor 壳最小闭环

**目标**：同一业务闭环装进 Capacitor 原生壳，两个原生能力验证。

动作：

- 按 D6 在 infra/native/android 与 infra/native/ios 生成原生工程，Capacitor 配置的 androidPath / iosPath 指过去；若工具链摩擦（Gradle / Xcode 路径、CI checkout、ignore 规则），回退 app 内目录——只改配置一行，不动业务代码。
- safe-area / 键盘：按 Capacitor 9 的 `insetsHandling` 行为处理（native 默认不注入 CSS 变量，用 `env(safe-area-inset-*)` 或设回 css）；覆盖键盘弹出与刘海 / 底部横条。
- 网络：CapacitorHttp 或 fetch + 服务端 CORS；与小程序共用同一 adapter 接口。
- 原生能力：相机拍照上传 + 本地存储登录态（Preferences）两项（P0 实验三已打样）；推送按产品优先级在上线前补，iOS 推送需真机与证书。
- 热更新**不接入**：P4 只留接口位置，方案在上线前拍板（见 §5）。

验收门禁：

- Android 模拟器 / 真机 + iOS 真机各一次：登录、列表、表单、返回键、safe-area、键盘全通。
- 原生能力两项跑通（权限申请、拒绝路径、重试）。
- 与桌面 / 小程序同业务数据一致；WebView 内图片 / 静态资源 iOS 不 hang。
- 壳内 web 产物与 P1 的 web build 同源（同一 dist，不二次分叉）。

**依赖**：P2；iOS 构建资源需提前确认（§5）。

### 3.6 P5 CI 与发版

**目标**：两端进 CI 冒烟与发版口径，不破既有不变量。

动作：

- CI 用 Node 24（Capacitor 9 CLI engines 要求 Node >= 24；仓库本身要求 Node >= 24.15.0）。
- 冒烟构建：web build + taro build:weapp + capacitor android assembleDebug + iOS 安装包（P0 实验三口径）一条流水线跑通；真机签名与发布仍留 Fastlane Match 文档与占位步骤。
- turbo 任务与缓存：两个 app 的 build 任务声明 outputs；新增配置文件进 globalDependencies（否则改配置不失效缓存）。
- 新门禁（如有）走三表 + `gate-wiring.test.ts` / `ci-workflow.test.ts`；prepush 表是唯一真源，不在本篇抄段清单。
- `apps/e2e` 不变量：`SIGN_USER_AGENT` 只一份、XFF 只加在 `/api/`、Redis 只按 deviceId 精确删不 FLUSH、一台机器同一时间一个全量 run；新端不接进 e2e 全量矩阵，直到有独立 profile 与数据隔离设计。
- 发版：两个 app 进 fixed 组后随全仓同版本；commit scope 用真实包名（批内登记）；不新增独立发版线。

验收门禁：

- CI 冒烟绿；android assembleDebug 产物可安装；iOS CI 出包可执行（人工按文档走一遍）。
- `pnpm prepush` 绿；`apps/e2e` 既有套件不受影响。
- 版本号与 fixed 组锁步；release 编排零改动或仅登记新包。

**依赖**：P3 / P4。

### 3.7 触发制项

| 项                 | 触发条件                                                    | 届时形态                                                                                                               |
| ------------------ | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 热更新方案         | 首个正式发版前                                              | Capawesome（官方推荐）/ Capgo（社区主流，注意 Apple 审核个例）/ 自建三选一；先做合规评估，不把 OTA 写进首版            |
| domain 包          | 2+ 真实消费者（至少两端消费同一段非 UI 逻辑）               | 纯 TS、零平台 API、过 ADR 0035；先抽函数，不抽「领域层」                                                               |
| ui-mini 建包       | 第二个小程序页面消费同一组件，或组件需要独立测试 / 版本边界 | 独立包（不与 ui-web 合并）；组件发现与构建面按 Taro 的方式                                                             |
| H5 端范围          | 首个真实 H5 需求                                            | 优先评估 mobile-app 的 web 内核直接复用；Taro H5 作为备选；不默认三端全开                                              |
| 鸿蒙               | 首个真实鸿蒙需求 + Taro / Capacitor 路径 PoC                | Taro 有 Harmony 方案、Capacitor 无官方路径；不预研到代码                                                               |
| BaseAPI / api 上收 | 第二个非 web 消费方 + 纯度审计通过                          | 从 `@walnut/client` 抽纯逻辑到 platform-any；先补测试再搬                                                              |
| i18n 包            | i18n 调研篇推荐案评审定案后（D9）                           | 按 [i18n 跨端调研](../industry-research/i18n-cross-end-research.md) 推荐案评审后建包（core + 各端 adapter），建包在 P2 |
| config 包          | P2 评审达到 2+ 消费者或边界收益                             | 过 ADR 0035；否则留 app 内                                                                                             |
| L4 headless 拆分   | 未来 2+ 端出现同构表单规则的事实（D10）                     | 重开 ADR 0037；当前维持不启动，新端表单 / 表格端内实现                                                                 |

## 4. 风险与回退

### 4.1 风险

| #   | 风险                                                 | 影响                                                                      | 应对                                                                                              |
| --- | ---------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| 1   | Taro 的 Vite 编译器 peer 锁 ^4                       | 若强行与桌面 Vite 8 共链，装不上或运行期异常                              | D4：miniapp 用 Taro 自带 Webpack5；不共享 Vite 插件表；未来 Taro 支持 Vite 8 再评估               |
| 2   | OTA 合规                                             | Apple 审核个例（2025 年 Capgo OTA 代码被标记的报告）；上架风险            | 上线前拍板；优先官方推荐的 Capawesome 或自建；OTA 只更新 web 资源，不绕审核边界                   |
| 3   | 共享包在 Taro 编译链下不可用                         | 共享层接入失败，两端共享逻辑层架构要重设计                                | P0 实验一先验（compile.include / 产物入口、符号链接包、Node 残留）；不过关即重设计，不带问题进 P1 |
| 4   | 小程序 2MB 主包                                      | 共享层或 UI 依赖把主包撑爆，审核 / 启动失败                               | 产物分析 + 分包；共享层零 Node polyfill；zod 体积纳入分析                                         |
| 5   | iOS 构建需 macOS 资源                                | P0 实验三的 CI 出包与 P4 / P5 的签名打包                                  | P0 前确认 macOS runner / 云构建预算；真机签名与发布留 P5，不阻塞 P3                               |
| 6   | Capacitor 9 的 `insetsHandling` / safe-area 行为变化 | 升级或新壳出现底部空白 / 键盘遮挡                                         | 用 `env(safe-area-inset-*)` 或显式设回 css；把键盘与刘海列入 P0 / P4 验收                         |
| 7   | 双工具链维护成本                                     | Taro Webpack5 + 桌面 Vite 8 两套心智                                      | D4 的代价；用 catalog 锁版本、各自脚本自治；不追求统一构建器                                      |
| 8   | 共享包被误用（小程序 import platform-web）           | 运行时炸或产物膨胀；boundaries 可能拦不住（miniapp 的 platform tag 待定） | P2 纯度审计 + 产物分析；miniapp 只消费经审计的子路径；必要时加 ESLint import 规则                 |
| 9   | P0 验证范围失控                                      | 验证变成半个产品，拖死主线                                                | P0 只做实验一 / 实验三清单内项目；超时先收敛结论，不设选型对比时间盒                              |
| 10  | 性能数字被误读                                       | 用官方 benchmark 或单页数据做全端决策                                     | 所有性能声明必须同页面 / 同设备 / 同业务数据实测；官方数据只校准方法                              |

### 4.2 回退

| 触发点               | 回退动作                                                                                                        | 影响面                    |
| -------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------- |
| P0 验证批未过        | 实验一不过 → 重设计共享逻辑层；实验三不过 → 修端侧工程或降级 iOS 范围，不进入 P1；PoC 目录 / 分支归档，不入主干 | 零                        |
| P1 后单个 app 不可行 | 摘除该 app 骨架 + fixed 成员 + commitlint scope + catalog 条目 + 文档登记                                       | 另一个 app 与桌面不受影响 |
| P2 新包不达标        | 删包与五处注册面；共享层改动按批回退                                                                            | 单包                      |
| D6 原生壳路径摩擦    | 把 androidPath / iosPath 改回 app 内目录（一行配置），原生工程随 app 走                                         | 目录布局                  |
| Taro 编译链问题      | 回到 Taro 默认 Webpack5（P1 起就是默认）；不引入 Vite 4 分支                                                    | miniapp                   |
| Capacitor 升级回归   | 锁回上一 minor（catalog 一条），按 P0 / P4 清单复测                                                             | mobile-app                |

## 5. 未决问题

| #   | 问题                       | 需要的决定    | 建议默认                                                                                                       | 最晚时点       |
| --- | -------------------------- | ------------- | -------------------------------------------------------------------------------------------------------------- | -------------- |
| U1  | miniapp 的 platform 轴取值 | 所有者 + 架构 | 复用 platform-web 改动最小；若需要机械阻止小程序依赖 DOM / 浏览器包，则新增 platform-mini 并同批改白名单与边界 | P1 建骨架前    |
| U2  | miniapp 的 tsconfig 预设   | 架构          | ts.json 是 Node 原生执行口径、不适合 SFC；选 vue.json + Taro 模板局部覆盖，不新增预设                          | P1             |
| U3  | 热更新方向                 | 所有者 + 合规 | 上线前在 Capawesome / Capgo / 自建中拍板；首版不带 OTA                                                         | 首个正式发版前 |
| U4  | iOS 构建资源               | 所有者        | P0 实验三只要求 CI 出安装包；真机测试等 macOS runner / 云构建与苹果账号到位再补                                | P0 实验三前    |
| U5  | ui-mini 建包时机           | 架构          | 触发制；第二个小程序页面消费同一组件时再评估                                                                   | 触发时         |
| U6  | schemas 包命名与首个消费面 | 架构          | 独立包、对齐目标拓扑草案 schemas 位；包名批内定；首个消费面（登录 / 表单）在 P2 落                             | P2             |
| U7  | i18n 推荐案评审            | 所有者 + 架构 | 按 i18n 跨端调研推荐案（core + 各端 adapter）评审定案；包在 P2 建                                              | P2 前          |

## 6. 相关文档

- [mobile-app / miniapp 选型调研](../industry-research/mobile-miniapp-selection-research.md) —— 选型论证与文献口径（姊妹篇；2026-12-03 追记含定案）
- [i18n 跨端调研](../industry-research/i18n-cross-end-research.md) —— i18n 拆包方向与 core + adapter 推荐案（D9 的形态依据）
- [Package 抽离调研](../industry-research/package-extraction-research.md) —— 抽包判据与平台分组的来源
- [Package 抽离实施计划](./package-extraction-plan.md) —— 共享包治理、UI 下沉与触发制口径的前序计划
- [架构地图](../monorepo/architecture.md) —— 「我要加 X，该放哪」的现行判据
- [ADR 0035 platform-any 纯度准入](../adr/0035-platform-any-purity-admission.md) —— 新建共享包的准入判据
- [ADR 0037 组件下沉判据](../adr/0037-component-sinking-criteria.md) —— UI 分包与业务组件留置的边界
- [ADR 0016 Validation Strategy](../adr/0016-validation-strategy.md) 与 [Zod 评估](../adr/zod-evaluation.md) —— 后端 class-validator 现状与 zod 触发条件
