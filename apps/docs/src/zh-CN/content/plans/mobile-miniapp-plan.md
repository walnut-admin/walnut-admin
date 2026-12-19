# mobile-app / miniapp 新端：实施计划大纲

> **定位**：把 [mobile-app / miniapp 选型调研](../industry-research/mobile-miniapp-selection-research.md) 的结论落成**批次骨架**：每批做什么、按什么顺序、验收门禁是什么。「为什么」在调研篇，本篇只写「做什么、怎么验」；逐步操作手册不在本篇。
> **读者**：执行各阶段的 agent 与评审的仓库所有者。选型已于 2026-12-03 定案，P0 验证批通过后进入 P1。
> **权威边界**：批次拆解、验收口径与已拍板决策以本篇为真源；选型论证与对比数据以调研篇为真源；现状判断以[架构地图](../monorepo/architecture.md)为准。与代码冲突时以代码为准并回改本篇。
> **状态**：**进行中**（2026-12-03 立项；同日选型定案并重排 P0；第二轮拍板完成 platform 轴、i18n 形态、key 域与语言切换四项；**2026-12-04 M1**：mobile-app 骨架 + Capacitor Android 工程 + 本机 Android 栈落地，P0 实验三的 Android 壳段以模拟器覆盖；**2026-12-04 M2**：miniapp 骨架落地，P0 实验一的编译 / 产物 / 体积三项实测通过，真实请求与 automator 运行期验收留待开发者工具就绪；**2026-12-04 M3**：release 接 Android debug APK 资产（tag → `WalnutMobile-<version>-debug.apk`），PR CI 仍不含 gradle；**2026-12-04 M4**：三端 Bootstrap 冒烟脚本落地（desktop / mobile-app 的 `dev:smoke`、miniapp 的 `bootstrap:weapp`），均不进 turbo test / CI；**2026-12-09–10**：miniapp 迁移到 **weapp-vite 7 + wevu**（分支 `feat/weapp-vite-migration`），Taro 依赖与 Webpack5 构建链完整退场，L0 全绿；**2026-12-10–13**：miniapp 联调打通，app realm 登录（B2–B4：OTP / 账号密码）与 mobile-app 登录 / 扫码确认落地（自动化；真机证据待补）。批次表按实际进展标注；P0 / P1 已启动，P2 起按批次推进）。**2026-12-16/17 收口追记**：miniapp WXWebAssembly 全量上线
> （`cap-wx` + `opaqueClient:true`，CAP 等价例外 / 2027 门禁移除；DevTools 最终闭环通过；测试 530 用例 / build 主包
> 1.67 MB、真后端 e2e 1/1 41.46s、9 截图）；mobile-app 统一 OPAQUE / 标准 CAP / app MFA / 身份自助 allowlist 已实现；miniapp 信任设备默认关 /
> 协议 URL / keepalive / 设备单飞 / 迟到签名不重放已实现；真机 / 商店发布 / OS 级证据仍属外部人工发布门禁（AU-22），
> 见 [最终收口计划](./auth-permission-audit-final-closure-plan.md)。
> **口径**：2026-12-03 口径；数量写判据不抄死数——包数以 `pnpm-workspace.yaml` 的 `packages` 字段为准，门禁段以 `tooling/scripts/src/ci/prepush.ts` 的表为准。**尚未存在的路径与包名在正文里不加反引号**（`lint:docs-refs` 会把反引号里的路径当真实引用）。

## 0. 已拍板决策

本节把**选型建议输入**固化为可执行决策；论证、对比数据与来源在调研篇，本篇不复述。

| 编号 | 决策项             | 结论                                                                                                                                                                                                                                                                                                                                                                        | 依据                                                                                    |
| ---- | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| D1   | 应用与位置         | 新增 apps/mobile-app（Vue 3 + Vite web 内核 + Capacitor 原生壳）与 apps/miniapp（weapp-vite 7 + wevu 的微信小程序）。目标拓扑草案里的 mobile-web 即 mobile-app 口径，仓库统一叫 mobile-app。                                                                                                                                                                                | 调研篇 · 选型结论；目标拓扑草案（2026-12-03 输入）                                      |
| D2   | 主选型方向         | **定案**：App 端 = Vue 3 + Vite + Capacitor；小程序 = weapp-vite 7 + wevu（标准 Vue 生态两栈；原 Taro 4.3 已于 2026-12-09 迁移退场）。uni-app / uni-app x 彻底出局，**不做对照实验**（UTS spike 与性能实测取消）；理由：Vapor 只覆盖 App 端、小程序无收益，App 端直接用 Vue 原生 H5 + Capacitor。传统 uni-app 出局（官方 App 平台 2027 年初停维）。                         | 调研篇 · 2026-12-03 追记定案                                                            |
| D3   | 共享层纪律         | 共享包只放纯 TS：零 Node API、零 DOM；HTTP 传输走 adapter 注入（App 端 CapacitorHttp，小程序端 axios + `@wevu/web-apis`），**不在共享包绑死 axios**；共享包不认识业务拦截器与 UI。                                                                                                                                                                                          | 调研篇 · 共享层与兼容矩阵                                                               |
| D4   | 工具链解耦         | miniapp 用 weapp-vite 7（Vite 8 编译链）+ wevu，**不与桌面共享 Vite 插件表**；weapp-vite / wevu 严格同版本钉在 catalog，Wot UI 2.3.2 与 Tailwind 4 走官方兼容层 / 内置段；两个 app 各自拥有构建配置。                                                                                                                                                                       | 调研篇 · 编译链与兼容矩阵                                                               |
| D5   | UI 分端分包        | **UI 按端独立、只共享逻辑层**：不抽跨端 UI 组件。miniapp 不复用 web / mobile-app 的 UI；ui-web 对应既有 `@walnut/ui` 组的 base / composite / motion / plugin 子包（概念对应不改名）；ui-mini 触发制新建，首个可复用组件出现前留在 app 内。                                                                                                                                  | 调研篇 · monorepo 组织经验与选型含义                                                    |
| D6   | 原生壳位置         | 按目标拓扑草案放 infra/native/{android,ios}，Capacitor 的 androidPath / iosPath 指过去；若 PoC 出现工具链摩擦（Gradle / Xcode / CI 路径），回退到 app 内目录，只改配置一行。                                                                                                                                                                                                | 目标拓扑草案（2026-12-03 输入）                                                         |
| D7   | 本篇的真源地位     | 本篇是新端工作的**唯一执行真源**；[Package 抽离实施计划](./package-extraction-plan.md) 只保留接口与指针，不在那边展开新端批次。                                                                                                                                                                                                                                             | 2026-12-03 所有者口径                                                                   |
| D8   | 前端共享 Zod 层    | **拍板建独立 schemas 包**（前端共享 Zod 校验层）。ADR 0016 是**后端**校验策略 ADR（NestJS class-validator + 自定义装饰器体系），不是全仓禁令；其触发条件第 1 条（前端接入 Zod）与第 4 条（3+ 前端共享同一后端）由本专项满足；后端 class-validator 维持现状。包名定为 schemas（本仓 @walnut 作用域、platform-any 纯 TS）；首个消费面 = 新端表单校验（P2 共享层适配批落地）。 | 2026-12-03 所有者拍板；ADR 0016 正文与触发条件                                          |
| D9   | i18n 拆包          | **形态定案：方案 C**（2026-12-03 形态评审通过）：引擎无关 core 包（i18n-core，platform-any）承载 key 契约与拉取 / 缓存 / 版本协商 / 语言状态机；admin 与 mobile-app 用 vue-i18n adapter，miniapp 用 core 的轻量 t()。包建在 P2，不预建。                                                                                                                                    | 2026-12-03 所有者拍板；[i18n 调研追记](../industry-research/i18n-cross-end-research.md) |
| D10  | L4 headless 拆分   | 维持 ADR 0037 **不启动** headless 抽包；新端表单 / 表格端内实现（mobile-app 可消费 `@walnut/ui` 四层包基础能力，miniapp 用 Wot UI 组件）；未来 2+ 端出现同构表单规则的事实再重开 ADR 0037。                                                                                                                                                                                 | 2026-12-03 所有者拍板；ADR 0037 Decision 4                                              |
| D11  | 顶层执行顺序       | 桌面端壳（Electron）为**第一批次**先行——更贴近现有 web 生态、只是壳选型；桌面端计划见 [desktop-app-plan.md](desktop-app-plan.md)。桌面端完成后再启动本篇的 mobile / miniapp 批次。                                                                                                                                                                                          | 2026-12-03 所有者拍板                                                                   |
| D12  | 小程序 platform 轴 | 新增 platform-mini 取值（allow = platform-mini / platform-any），「小程序只能消费纯 TS 共享包」升级为 boundaries 机械门禁；桌面壳走路线 A（platform-web）不新增 platform-desktop——两处与[桌面篇](desktop-app-plan.md) D6 互认。                                                                                                                                             | 2026-12-03 所有者拍板（第二轮）                                                         |
| D13  | i18n key 命名空间  | **混合模式**：公共文案进公共域单点维护；端特有文案按端分域（mobile.* / miniapp.*）；key 类型按域生成；语言管理页按域筛选。该决策同时是将来「分组按需下发」的基础。                                                                                                                                                                                                          | 2026-12-03 所有者拍板（第二轮）；i18n 调研追记                                          |
| D14  | miniapp 语言切换   | **v1 就做应用内切换**（不是跟随系统语言）：切换 UI + TabBar / 导航栏标题热刷（`wx.setNavigationBarTitle` 逐页刷新）+ 用户偏好持久化（`wx.setStorageSync`）。core 的 setLocale 通道与 TabBar 刷新钩子按此设计。                                                                                                                                                              | 2026-12-03 所有者拍板（第二轮）；i18n 调研追记                                          |

**批内默认值（按建议落地，2026-12-03）**：

- miniapp 的 tsconfig 预设 = `ts.json`（无 DOM；weapp-vite 的 compilerOptions 做局部覆盖，不新增预设）。
- i18n 版本协商一期 = manifest 端点（GET /system/locale/manifest）；ETag 作备选，灰度下发二期。
- schemas 包名 = 本仓 @walnut 作用域下的 schemas 包（platform-any 纯 TS）；首个消费面 = 新端表单校验。
- nestjs-i18n 的 92 键维持「与前端字典无交集」现状（不并入 contract）。

> **2026-12-09 编译链改判（Taro → weapp-vite）**：原 D4「小程序用 Taro 自带 Webpack5」随选型调整作废。miniapp 现用 **weapp-vite 7（Vite 8 编译链）+ wevu**，与桌面共享 Vite 核心但不共享插件表；共享包改走 `resolve.conditions: ['source', ...defaultClientConditions]`，不再有 alias / compile.include 双层 hack。迁移批次与验收判据见 `apps/miniapp/MIGRATION-PLAN.md`，逐条决策与实测证据见 `apps/miniapp/MIGRATION-DECISIONS.md`。Taro 依赖与构建链已在迁移 Batch 5 完整退场，不保留回退路径。

## 1. 目标与原则

### 1.1 目标

- 在**不动桌面 admin 工具链与行为**的前提下，新增 App（Capacitor 壳）与微信小程序（weapp-vite + wevu）两端。
- 共享层只承载逻辑、类型、schema 与传输接口；两端各自拥有 UI、路由、构建链与发布节奏。
- **UI 按端独立、逻辑层共享是已定边界**（2026-12-03）：miniapp 是独立的一套 UI，不复用 web / mobile-app 的 H5 UI；共享的只有逻辑层。不再作为待验证项。
- **小程序端的共享包消费面靠 boundaries 机械拦**（D12）：platform-mini 的 allow 表 = platform-mini / platform-any，误引 platform-web 包直接判红，不再依赖评审记忆。
- 每批可独立验收、独立回退；选型已于 2026-12-03 定案，P0 只验证共享层接入与真机分发链，不再做选型对比实测。
- 最终验收口径是一个业务闭环（登录 + 列表 + 表单）在桌面 / App / 小程序三端的业务数据与行为一致（UI 各自独立），而不是「能编译」。

### 1.2 原则

| 原则         | 含义                                                                                                        | 为什么                                                                  |
| ------------ | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| 端自治优先   | 每个 app 自己选构建器、自己管 UI；共享只放与平台无关的部分                                                  | 小程序有独立编译链与分发节奏，强行统一插件表会把两边都拖慢              |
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
| 小程序不消费 platform-web 包（含 `@walnut/ui`）               | platform-mini 的 allow 表机械拦；小程序运行时不等于浏览器，UI 与传输都必须走小程序自己的实现                                                     |
| 不用 uni-app / uni-app x（2026-12-03 定案出局，未做对照实验） | Vapor 只覆盖 App 端（小程序 / H5 无收益）；App 端直接用 Vue 原生 H5 + Capacitor；传统 uni-app 的 App 平台 2027 年初停维。文献口径保留在调研篇 §7 |
| 共享包不引入 Node / DOM API                                   | 微信小程序运行环境没有 `process` / `Buffer` / `fs` / `crypto`；App WebView 也不等于浏览器全能力                                                  |
| 不在共享包绑死 axios                                          | axios 的默认 adapter 依赖 XHR；小程序与原生壳都要注入自己的传输实现，绑定即不可移植                                                              |
| miniapp 不与桌面共享 Vite 插件表                              | 小程序有独立的 weapp-vite 配置与编译期注入；共享桌面插件表会把浏览器假设带进来                                                                   |
| 不在 P0 通过前建 workspace 包 / 登记 versioning               | PoC 产物不进主干的 workspace 图，避免「验证失败还要拆包」的二次成本                                                                              |
| 不把现有 admin 页面整页搬到新端                               | 先最小闭环定位差异，再按真实业务页扩；整页搬迁会把桌面耦合原样带过去                                                                             |
| 不把 Capacitor 原生工程放进共享层                             | 原生工程不是 TS 包，位置按 D6；共享层只放可被两端编译的纯逻辑                                                                                    |
| 不引用第三方性能数字做架构决策                                | 所有性能声明必须自己的页面、自己的设备、自己的数据实测；官方数据只校准方法                                                                       |
| 不为「将来可能」预建 domain / ui-mini / config 包             | 没有 2+ 真实消费者或边界收益的包只会增加登记面与维护成本；schemas 与 i18n 已有 2026-12-03 拍板、按批次建，不在此列                               |

## 2. 目标拓扑与现状映射

### 2.1 目标拓扑草案（2026-12-03 输入）

```text
apps/
  mobile-web/       # Vue 3 + Vite + Capacitor（仓库口径统一叫 mobile-app）
  miniapp/          # weapp-vite + wevu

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

### 2.2 现状映射（2026-12-03 核对；2026-12-04 M1 更新 mobile-app / infra/native / api 缝隙三行）

先说判据：**草案里的一个目录不等于要新建一个包**。映射结果分三种——① 对应既有包（只加消费面或适配缝隙）；② 先留在 app 内、触发制；③ 确需新建包（过 ADR 0035 纯度准入 + 一般抽包门槛）。新建包一律补测试、过建包 checklist。

| 草案项           | 现状（2026-12-03）                                                                                                                                                                                                                                                                                                                                                                    | 结论                                                                                                                                                                                                                                           |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| apps/mobile-web  | **已建（2026-12-04 M1）**：apps/mobile-app（`@walnut/mobile-app`），Vue 3 + Vite 8 + Capacitor 9；web 内核独立 Vite 配置，首页经 fetch adapter 调通真实后端。Capacitor 只消费 webDir 产物、与 Vue / Vite 版本零耦合                                                                                                                                                                   | P1 的 mobile-app 段已落地；仓库口径 mobile-app。不复用 admin 的业务耦合面                                                                                                                                                                      |
| apps/miniapp     | **已迁移（2026-12-09–10）**：apps/miniapp（`@walnut/miniapp`），weapp-vite 7 + wevu + Vue 3 SFC + Wot UI 2.3.2 + Tailwind 4；共享层经 `resolve.conditions` 的 `source` 条件消费 platform-any 源码，产物无 `process` / `Buffer`；Taro 依赖与 Webpack5 链已完整退场                                                                                                                     | P1 的 miniapp 段已落地并完成框架迁移；L0 全绿、L1（真实请求 / DevTools 渲染 / automator）待开发者工具就绪后回归                                                                                                                                |
| packages/api     | 无独立 api 包。HTTP 机制在 `@walnut/http`（axios 实例与缓存 / 取消 / 限流等 adapters；2026-12-10 上收 platform-any，ADR 0041），生成类型在 `@walnut/api-types`，`@walnut/client` 的 `api/base` 已有 `BaseAPIHttpClient` 的 getter 注入面（但包本身是 platform-web、依赖 DOM / Vue）。**mobile-app 已用 fetch 实现该结构接口**（apps/mobile-app/src/http/fetch-client.ts），未引 axios | 对应既有三包 + **传输 adapter 缝隙已打样**（mobile-app 段）。小程序端复用 `@walnut/http` 的 `Axios` 实例与拦截器挂载点（信封解包仍在本端 `src/http/http-client.ts`），不 import `@walnut/client`；BaseAPI 是否上收 platform-any 仍按触发制评估 |
| packages/domain  | 不存在；业务逻辑现分在 admin 的 store / views 与 server 的领域 libs                                                                                                                                                                                                                                                                                                                   | 触发制：至少两端消费同一段非 UI 逻辑（2+ 真实消费者）才建；先留在各 app                                                                                                                                                                        |
| packages/schemas | 无跨端运行时 schema 包。后端 DTO 仍走 class-validator（ADR 0016 维持）；zod 4 只用于构建期 env 校验（配置在 `tooling/vite-config/src/env/`）；admin 表单没有 zod 校验层                                                                                                                                                                                                               | **已拍板建包**（D8）：包名定为 schemas（本仓 @walnut 作用域、platform-any 纯 TS）；ADR 0016 是**后端**校验策略（class-validator 维持），前端不受其阻断；其触发条件第 1 / 4 条由本专项满足。首个消费面 = 新端表单校验（P2）                     |
| packages/types   | 既有 `@walnut/types`（纯类型、零运行时）                                                                                                                                                                                                                                                                                                                                              | 直接消费，不新建                                                                                                                                                                                                                               |
| packages/utils   | 既有 `@walnut/utils`（双端同源 + 平台无关纯函数，ADR 0035）                                                                                                                                                                                                                                                                                                                           | 直接消费；新增函数按纯度准入，不把「没地方放」的东西扔进去                                                                                                                                                                                     |
| packages/i18n    | 现内聚于 `apps/admin/src/locales/`；语言包真源在后端数据库，admin 的 messages 为空                                                                                                                                                                                                                                                                                                    | **形态定案：方案 C**（重开 ADR 0017 红线，D9）——i18n-core（platform-any）建包 + admin / mobile-app 的 vue-i18n adapter + miniapp 轻量 t()；key 命名空间按 D13 混合分域；包建在 P2，不预建                                                      |
| packages/config  | 现内聚于 `apps/admin/src/const/` 与构建期 env schema                                                                                                                                                                                                                                                                                                                                  | 跨端化触发制；先各自 app 内管理，满足 2+ 消费者或边界收益再建包                                                                                                                                                                                |
| packages/ui-web  | 既有 `@walnut/ui` 组的 base / composite / motion / plugin 子包，组容器在 `packages/platform-web/ui/`                                                                                                                                                                                                                                                                                  | 概念对应，**不改名**；mobile-app 直接消费这些子包（platform-web 组）                                                                                                                                                                           |
| packages/ui-mini | 不存在                                                                                                                                                                                                                                                                                                                                                                                | 触发制新建。判据：第二个小程序页面消费同一组件，或组件需要独立测试 / 版本边界；单页面内组件先留在 app                                                                                                                                          |
| infra/native     | **已建（2026-12-04 M1）**：infra/native/android（Capacitor 9 的 `android.path` 直接指过去，未回退 app 内）；iOS 目录未建                                                                                                                                                                                                                                                              | 按 D6 落位；**不建 workspace 包**（原生工程不是 TS 包）。debug APK 已可在模拟器安装启动                                                                                                                                                        |

> 注：zod-evaluation 的 2026-11-04 订正把 zod 4 的消费者写在 admin 的构建配置；该配置已随 ADR 0030 迁到 `tooling/vite-config/src/env/`，本表按现状写。

## 3. 批次骨架

节点标记（沿用 Rust 工具链迁移计划的词汇）：**已落地** / **可直接实施**（前置满足即可开工）/ **需拍板**（所有者决定后才能开工）/ **触发制**（条件满足才排期）/ **观望**（不排期，持续观察上游与数据）/ **否决**（不做）。本篇已随 2026-12-09 的 miniapp 迁移提前启动并完成 L0 验收（分支 `feat/weapp-vite-migration`）；批次表按实际进展标注，未完成项见各批状态列。

**执行顺序（2026-12-03 拍板；2026-12-10 按实际进展更新）**：桌面端壳（Electron / Tauri 类套壳）原定第一批次先行——更贴近现有 web 生态，只是壳选型；桌面端计划见 [desktop-app-plan.md](desktop-app-plan.md)。实际 mobile-app / miniapp 批次已提前启动：mobile-app 骨架于 2026-12-04 落地，miniapp 于 2026-12-09–10 完成 weapp-vite 迁移并完成 L0 验收（分支 `feat/weapp-vite-migration`），不再等待桌面端完成。

### 3.0 批次总览

| 批  | 内容                            | 前置              | 标记       | 状态                                                                                                                                          |
| --- | ------------------------------- | ----------------- | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| P0  | 验证批：共享层接入 + 真机分发链 | —（所有者已拍板） | 可直接实施 | 进行中（实验三 Android 壳段已验；实验一编译 / 产物 / 体积已验，真实请求待 automator；preloadRule 未做）                                       |
| P1  | workspace 准备批                | P0 验证批通过     | 可直接实施 | 进行中（mobile-app / miniapp 骨架均已建；platform-mini 轴已落）                                                                               |
| P2  | 共享层适配批                    | P1                | 可直接实施 | 部分（`@walnut/http` 等 platform-any 包已落地；i18n-core 未建，按触发制保留）                                                                 |
| P3  | miniapp 最小闭环                | P2                | 可直接实施 | 已落地（框架迁移、登录 / 动态菜单 / 请求层均已接续；见[小程序路线图](./miniapp-roadmap.md)）                                                  |
| P4  | mobile-app Capacitor 壳最小闭环 | P2；可与 P3 并行  | 可直接实施 | 已落地（Capacitor 壳、登录、扫码确认、Android Keystore 安全存储；自动化，真机 Keystore 验证待补；见[移动端路线图](../roadmap/mobile-app.md)） |
| P5  | CI 与发版                       | P3 / P4           | 可直接实施 | 进行中（Android debug APK 资产已接 release tag；miniapp / iOS / PR 冒烟未接）                                                                 |

### 3.1 P0 验证批：共享层接入 + 真机分发链

**目标**：先证明「两端共享逻辑层」在 weapp-vite 编译链上成立，再证明 Capacitor 真机包与小程序分发链能跑通。**P0 验证批通过才进 P1。** 选型已于 2026-12-03 定案（D2），本批不做选型对比实验。

**实验一（必做，第一件事）：共享层接入小程序**

动作：

1. 在**不进 workspace** 的临时目录 / 分支搭最小 weapp-vite + wevu demo，接入既有共享包（`@walnut/contract` / `@walnut/types` / `@walnut/utils` 等纯 TS 包）。
2. 验证 weapp-vite 编译：`resolve.conditions` 的 `source` 条件解析共享包主入口与子路径；产物检查无 `process` / `Buffer` 残留。
3. HTTP 注入：小程序端用 axios + `@wevu/web-apis` 的 Web Runtime 注入，调通一个真实后端接口（登录或列表）。
4. 体积：主包 ≤ 2MB；产物分析确认共享层没有把大依赖拖进主包。

验收：上述四条逐条通过并留档（编译配置、接口记录、产物分析）。**不过关则两端共享逻辑层架构重设计**，不进入 P1。

**2026-12-10 迁移后实测（编译态）**：

- **接入方式**：`weapp-vite.config.ts` 配 `resolve.conditions: ['source', ...defaultClientConditions]`；`@walnut/contract` / `@walnut/utils` 的主入口与 `@walnut/utils/sign-raw` 子路径都解析到包内 `src`，不需要 alias / compile.include。
- **源码而非预编译产物**：`pnpm --filter @walnut/miniapp build:weapp`（`wv build`）通过；产物不含 `require('@walnut/contract')` 之类的外部引用，页面产物含 contract 常量与 utils 函数的输出。
- **产物证据**：`process.env` / `Buffer.*` / `fs` 等 Node 内建零命中（唯一的 `process` 是 Vue runtime 的方法名，不是 Node 全局）。
- **体积**：主包远低于 2MB；`apps/miniapp/scripts/check-main-package-size.ts` 已接进 `build` 后置（分包按 `app.json` 的 `subPackages` 排除），每次构建打印读数。
- **HTTP 注入**：`src/http/http-client.ts` 是纯信封逻辑（`unwrapEnvelope` / `MiniAppHttpError` / `HttpClient` 结构接口），`src/http/axios-client.ts` 用 `@walnut/http` 的 `Axios` 实例（2026-12-10 上收 platform-any，ADR 0041）+ `@wevu/web-apis` 的 Web Runtime 注入实现传输；信封解包 / 实例接缝均有单测；首页真实请求代码已就位，**运行期验收随 L1 automator**。
- **automator 挂点**：`test/weapp.e2e.spec.ts` + `test:weapp`；`cliPath` 可被 `MINIAPP_DEVTOOLS_CLI` 覆盖，`projectPath` 指向**应用根目录**（`project.config.json` 的 `miniprogramRoot` 指向 `dist/`；weapp-vite 不往产物复制 project.config）。开发者工具缺失时整组优雅 skip 并打印「安全设置 → CLI / HTTP」指引。

> 当前状态：第 1 / 2 / 4 条已满足并有上述实测；第 3 条的真实请求仍差「开发者工具 + 本机后端」下的运行期调用记录（automator 用例已就位，L0 的 headless 渲染已覆盖 mock 链路）。

**实验三：设备与分发链（模拟器先行，真机项留外部验证）**

动作：

1. **Android 壳段（2026-12-04 M1 已完成模拟器部分）**：Capacitor 出 Android debug 包，在 AVD（Pixel 6 / Android 15）安装、启动，WebView 渲染共享层数据并直连本机后端（`10.0.2.2:3000/w/v1`）。相机拍照上传 + 登录态安全存储两项原生能力**后续已落地**：登录态走自研 `WalnutSecureStorage` 插件写 Android Keystore（AES-256-GCM；自动化，真机 Keystore 验证待补），未采用 Preferences 明文方案。键盘与 safe-area 表现（Capacitor 9 `insetsHandling=native` 下 `env(safe-area-inset-*)` 的实际行为）在 P4 验收。
2. iOS 仅要求 CI 能出安装包（构建通过、产物可安装）；真机测试等苹果账号 / macOS 构建资源到位再补。
3. 小程序分包 `preloadRule` 的**触发行为**留外部验证一次（真机，不是开发者工具）—— 本条不阻塞 mobile-app 骨架；miniapp 批次落地后执行。

验收：Android debug 包可安装且能渲染真实后端数据（2026-12-04 已用模拟器验证）；两项原生能力在 P4 可用且拒绝路径有记录；iOS 安装包由 CI 产出；小程序分包 `preloadRule` 的触发行为在真机外部验证一次。

**已取消的实验**：原「三端同页面打通」实验（原实验二）取消——miniapp 是独立的一套 UI，不可能复用 web / mobile-app 的 UI，复用的只有逻辑层；整页三端实验没有必要（边界结论见 §1.1）。原 uni-app x 对照实验（原实验四）取消——选型已定案、uni-app x 出局，不做 UTS spike 与性能实测（文献口径保留在调研篇 §7）。原实验要暴露的小程序坑（`<script setup>` 组件事件绑定、rpx / 样式隔离、分包 `preloadRule` 真机验证）并入 §3.4 的注意点与验收项，不丢。

**依赖**：无（所有者已拍板，可直接开工）。

**输出与门禁**：实验一与实验三的实测记录留档；两项都通过才进 P1。实验一不过关 → 重设计共享逻辑层；实验三不过关 → 修端侧工程或降级 iOS 范围，不阻塞共享层结论复用。

### 3.2 P1 workspace 准备批

**目标**：把两个 app 合法地放进 workspace，门禁全绿，且不改变桌面行为。

动作：

1. [x] 两个骨架均已建（2026-12-04：M1 mobile-app = Vue 3 + Vite 8 + 独立配置；M2 miniapp 初始骨架，2026-12-09–10 迁移为 weapp-vite 7 + wevu，零业务内容）。
2. [x] 包名与 commitlint scope 已登记：`@walnut/mobile-app` / `mobile-app`、`@walnut/miniapp` / `miniapp`。文档三处（架构页 / turbo 包表 / package-scripts）的 miniapp 行已随 2026-12-04 文档批次补齐。
3. [x] 两个 app 都已加进 `pnpm-workspace.yaml` 的 fixed 组（组成员数 == 有 version 的包数由 `versioning-config.test.ts` 机械拦；2026-12-04 重跑绿）。
4. [x] **platform-mini 轴已落地（D12，2026-12-04 M2）**：根 `turbo.json` 的 `boundaries.tags` 增加 `platform-mini`（allow = platform-mini / platform-any）；`check-turbo-cache.ts` 的三轴取值白名单增加 `platform-mini`（错误文案同步），并补了两条钉死用例（合法值通过、`platform-minii` 近似拼写仍判红）；`apps/miniapp/turbo.json` 声明 `kind-app` + `platform-mini`。`pnpm walnut lint:turbo-cache` / `pnpm walnut boundaries` 绿。桌面壳走路线 A（platform-web）、不加 platform-desktop，与桌面篇 D6 互认。
5. [x] miniapp 的 tsconfig 从 `@walnut/tsconfig/ts.json` 起步（**无 DOM**），把 scripts / test / 配置拆到 `tsconfig.node.json`（只在那里给 Node 类型），`src/**` 只列 `miniprogram-api-typings` + `weapp-vite/client` 以挡住 `process` / `Buffer` 的类型面；weapp-vite / Vue SFC 类型检查下没有触发预设覆写，`erasableSyntaxOnly` 命中的构造函数参数属性已改成显式字段。
6. [x] weapp-vite 7.13.0 / wevu 7.13.0（严格同版本）、Wot UI 2.3.2、`@wevu/web-apis` 1.6.0、Tailwind 4.3.5、`@weapp-vite/eslint` 0.3.8 已进 catalog；`@weapp-vite/miniprogram-automator` 1.5.8 进 devDeps。旧 Taro 依赖与 catalog 条目已在迁移 Batch 5 删除。
7. [x] miniapp 拥有自己的 `weapp-vite.config.ts`，不 import `@walnut/vite-config`、不共享桌面 Vite 插件表；`@/*` 别名在配置的 `resolve.alias` 里指向 `src`。

验收门禁：

- [x] `pnpm install --frozen-lockfile` / `pnpm lint` / `pnpm types:check` / `pnpm test` / `pnpm walnut boundaries` / `lint:turbo-cache` / `syncpack:lint` / `format:check` / `lint:root` / `versioning-config.test.ts` 全绿（2026-12-04 M2 实测，25 个包全部参与）。
- [x] miniapp 的最小 build 冒烟已过（`wv build` + 主包体积门禁）；automator 用例已就位，开发者工具未装时优雅 skip。
- [x] 桌面 admin、server 与 `apps/e2e` 的既有 lint / types / test 不受影响（本批不碰这些包的代码；未跑全链路 Playwright）。
- [x] mobile-app / miniapp 的 tags、catalog、fixed 成员已同步；miniapp 的文档三处已补齐（见动作 2）。

**依赖**：P0 验证批通过（platform 轴与 miniapp tsconfig 已定案，见 D12 与批内默认值）。

> **2026-12-04 M1 的执行顺序说明**：本批把 mobile-app 骨架提前到 P0 实验一之前落地——mobile-app 走浏览器 WebView / Vite 链，不依赖小程序侧的共享层结论；P0 实验三的 Android 壳段已用模拟器覆盖。**P0 实验一（共享层接入）仍需 L1 运行期验收**，miniapp 段继续以它为前置，不因 mobile-app 段通过而放行。

> **迁移后的执行记录（2026-12-10）**：weapp-vite 骨架的构建期依赖已收口——`wv prepare` 再生 `.weapp-vite/` 类型声明并串进 `types:check`；`sass` 因 `@vue/compiler-sfc` 从共享 store 解析而进 `publicHoistPattern`；`@babel/core` override 收窄为 `@babel/core@^7`，weapp-vite 链解析 8.x；7.29.17 链来自 `@walnut/vite-config` 的 Babel 7 链，compodoc 2.0.0 已不依赖 Babel（见 `apps/miniapp/MIGRATION-DECISIONS.md` D17）。`@weapp-vite/eslint` 的 wevu / 小程序运行时预设负责编译宏与 `wx` 全局的 lint 面。
>
> **仍未完成的运行期项**：微信开发者工具未安装，`test:weapp` 目前只验证「编译 + 优雅 skip」；`test:runtime` 已覆盖 headless 渲染与 mock 网络，automator 的真实页面断言与本机后端请求记录待工具就绪后执行一次。

### 3.3 P2 共享层适配批

**目标**：共享层在两端可用，且不违反纯度与工具链纪律。

动作：

1. **HTTP 传输 adapter 化**：定义最小传输接口（url / method / headers / body / response，错误归一），App 端注入 CapacitorHttp（或 fetch + 服务端 CORS），小程序端注入 axios + `@wevu/web-apis`；共享层不绑定 axios、不直接调 fetch。`@walnut/client` 的 `api/base` 已有 `BaseAPIHttpClient` getter 注入面，可作为接口形状的参照；是否把 BaseAPI 上收 platform-any 按触发制评估（当前它在 platform-web，小程序只消费经审计的子路径）。
2. **schemas 包落地（前端 Zod 共享校验层，D8）**：新建独立 schemas 包（platform-any 纯 TS），对齐目标拓扑草案的 schemas 位；包名定为 schemas，首个消费面 = 新端表单校验（登录 / 表单先落）。技术前提已核实：ADR 0016 是**后端校验策略**（NestJS class-validator + 自定义装饰器体系），不是全仓禁令——其正文原话「The frontend has no runtime schema validation layer」，触发条件第 1 条（前端接入 Zod）与第 4 条（3+ 前端共享同一后端）正是本专项满足的。后端 class-validator 维持现状（封装重、短期不动，未来可能随生态演进拆除）。zod 是纯 JS、零依赖、不用 Node API，两端均可运行（调研篇 §4.3 已核）。
3. **i18n-core 建包与挂接（D9 / D13）**：形态已定案为方案 C（评审通过，见 [i18n 调研追记](../industry-research/i18n-cross-end-research.md)）——i18n-core（platform-any）承载 key 契约、拉取 / 缓存 / 版本协商 / 语言状态机；admin / mobile-app 用 vue-i18n adapter，miniapp 用 core 轻量 t()。本批落 core 建包、按 D13 混合域生成 key 类型、接 manifest 版本协商（GET /system/locale/manifest，ETag 作备选、灰度二期），以及各端 adapter 挂接点；不预建、不扩面，config 仍按原触发制留在 app 内。
4. 若新建包：五处注册面（entries / barrel / exports / 测试 / 文档）一次到位；补 `*.test.ts`；过 ADR 0035 评审并留记录。
5. **共享包产物审计**：小程序产物无 `process` / `Buffer` 残留；App 端 bundle 不因共享层引入 Node polyfill。

验收门禁：

- 同一接口在桌面 admin、mobile-app、miniapp 各调通一次（桌面行为不变）；两端校验错误文案一致。
- schemas 包建立并通过建包 checklist；同一 schema 在 App / 小程序各跑一次合法与失败路径，错误文案一致。
- i18n-core 按方案 C 建包；key 类型按公共域 / 端私有域生成；manifest 版本协商在 core 内接通（服务端端点契约先行），admin / mobile-app adapter 挂接点写入文档。
- 共享包纯度审计通过：零 Node API、零 DOM、零 Vue 运行时依赖（platform-any 部分）；新包过 ADR 0035。
- 小程序主包体积仍 < 2MB；产物分析无 Node polyfill。
- `pnpm test` / `pnpm types:check` / `boundaries` 绿；新包按建包 checklist 全绿。

**依赖**：P1；P0 实验一的共享层接入结论。

### 3.4 P3 miniapp 最小闭环

**目标**：登录 + 列表 + 表单一个业务闭环，在微信开发者工具与真机可用；并支持应用内语言切换（D14）。

动作：

- 复用 P2 的 api adapter、schemas、types / utils；页面 UI 先写在 app 内（ui-mini 不建包）。**UI 按端独立**：miniapp 是独立的一套 UI，不复用 web / mobile-app 的 UI，只共享逻辑层（已定边界，不再验证）。
- 分包：主包只放入口与登录；列表 / 表单按业务域分包；配置 `preloadRule`。
- 注意点（原三端同页面实验的遗留清单，随实验取消转入本批）：① wevu 组件 SFC 的样式与 slot 约束（组件样式放同名 wxss、页面直引 `index.vue`，见 `apps/miniapp/AGENTS.md`）；② `rem2rpx` 与 rpx / 1px 边框；③ 组件样式隔离（`styleIsolation` / `addGlobalClass`）；④ 分包 `preloadRule` 仅真机生效（开发者工具不可信）。
- 登录态与 token 刷新走共享 adapter；错误码映射走 contract（若已有常量）。
- **i18n 接线（D9 / D13 / D14）**：页面文案统一走 core 的 t()；设置页提供语言切换 UI，语言优先级与持久化语义由 core 统一。
- **切换生效**：setLocale 回调里统一刷新 TabBar 文案（`wx.setTabBarItem` 逐项）与当前页导航栏标题（`wx.setNavigationBarTitle`）；页面栈里各页在 onShow 时按 core 状态重设标题。
- **偏好持久化**：`wx.setStorageSync` 存语言码；冷启动 onLaunch 先读本地语言码与语言包缓存，避免首屏闪烁。

验收门禁：

- 微信开发者工具 + iOS / Android 真机各一台：登录、列表分页、表单校验与提交、错误提示全通。
- 主包 < 2MB；分包预下载真机生效；首屏与列表滚动无阻断。
- 应用内切换语言在真机可用：TabBar 与导航栏标题即时刷新，重启小程序后语言保持；冷启动首屏无语言闪烁。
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

- CI 用 Node 24（Capacitor 9 CLI engines 要求 Node >= 24；仓库本身要求 Node >= 24.24.0）。
- 冒烟构建：web build + `wv build` + capacitor android assembleDebug + iOS 安装包（P0 实验三口径）一条流水线跑通；真机签名与发布仍留 Fastlane Match 文档与占位步骤。**M3 边界**：Android `assembleDebug` 只在 release tag 跑，不进 PR CI；PR 里的 mobile-app 仍只走 turbo 的 lint / types:check / test / build（`vite build`）。
- turbo 任务与缓存：两个 app 的 build 任务声明 outputs；新增配置文件进 globalDependencies（否则改配置不失效缓存）。
- 新门禁（如有）走三表 + `gate-wiring.test.ts` / `ci-workflow.test.ts`；prepush 表是唯一真源，不在本篇抄段清单。
- `apps/e2e` 不变量：`SIGN_USER_AGENT` 只一份、XFF 只加在 `/api/`、Redis 只按 deviceId 精确删不 FLUSH、一台机器同一时间一个全量 run；新端不接进 e2e 全量矩阵，直到有独立 profile 与数据隔离设计。
- 发版：两个 app 进 fixed 组后随全仓同版本；commit scope 用真实包名（批内登记）；不新增独立发版线。

验收门禁：

- CI 冒烟绿；android assembleDebug 产物可安装；iOS CI 出包可执行（人工按文档走一遍）。
- `pnpm prepush` 绿；`apps/e2e` 既有套件不受影响。
- 版本号与 fixed 组锁步；release 编排按需扩 job（M3 已增 Android debug APK，不改既有镜像 / 部署链路）。

**2026-12-04 M3 落地记录（Android debug APK 资产已接）**：

- [x] `.github/workflows/release.yml` 新增 `android` job（与 desktop 并列、都 `needs: release`）：tag `v*.*.*` → ubuntu-latest + temurin JDK 21 → `turbo run build --filter=@walnut/mobile-app` → `cap sync android` → 版本对齐 → `./gradlew assembleDebug` → `WalnutMobile-<version>-debug.apk` 挂 Release（`gh release upload --clobber`）。
- [x] 签名口径 = **debug APK**：debug keystore 由 Gradle 在 runner 上自动生成并自签，仓库 / CI 不持有签名密钥；iOS / Mac 不做，miniapp 不挂资产（发布走用户手动上传微信后台）。
- [x] 版本对齐：`versionName` = `apps/mobile-app/package.json` 版本（workflow 先断言 tag = `v<version>`），`versionCode` = `major*1_000_000 + minor*1_000 + patch`；实现与单测在 `apps/mobile-app/build/android-version.ts`，由 `android:version` 脚本在打包前改写 build.gradle（不用 sed：派生规则 + 恰好命中一处的守卫）。
- [x] PR 门禁边界：`ci.yml` 零改动；mobile-app 的 turbo `build` 仍是 `vite build`（dry-run 任务表无 gradle），gradle 只在 release tag 跑。
- [x] 本机全链实测（2026-12-04）：APK **4,578,324 B（4.4 MB）**，`aapt dump badging` 读到 `versionName='0.1.24'` / `versionCode='1024'`，内嵌 `assets/public`（dist）与无 `server.url` 的 `capacitor.config.json`；mobile-app 构建不需要解密 env。
- [ ] 真实 tag 才能验证：ubuntu-latest 上 Android SDK 37 / build-tools 37 的预装或 AGP 自动安装、`gh release upload` 对同一 tag 的 `--clobber`、Gradle 缓存冷热行为。

> 现状边界：release APK 的 web 包走普通 `vite build`，壳内 API base 仍是构建期 `VITE_API_BASE_URL`（默认 `/api`，WebView 没有 Vite proxy）；正式可用的 HTTPS API 地址随 P4 的域名 / CORS 决策落地。M3 只接通「tag → 可安装 APK」的资产链，不改变 P4 的验收口径。

**依赖**：P3 / P4。

### 3.7 触发制项

| 项                 | 触发条件                                                    | 届时形态                                                                                                     |
| ------------------ | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| 热更新方案         | 首个正式发版前                                              | Capawesome（官方推荐）/ Capgo（社区主流，注意 Apple 审核个例）/ 自建三选一；先做合规评估，不把 OTA 写进首版  |
| domain 包          | 2+ 真实消费者（至少两端消费同一段非 UI 逻辑）               | 纯 TS、零平台 API、过 ADR 0035；先抽函数，不抽「领域层」                                                     |
| ui-mini 建包       | 第二个小程序页面消费同一组件，或组件需要独立测试 / 版本边界 | 独立包（不与 ui-web 合并）；组件发现与构建面按 weapp-vite + Wot UI resolver 的方式                           |
| H5 端范围          | 首个真实 H5 需求                                            | 优先评估 mobile-app 的 web 内核直接复用；小程序端不做 H5 构建（weapp-vite 的 H5 目标未接入）；不默认三端全开 |
| 鸿蒙               | 首个真实鸿蒙需求 + Capacitor / 小程序原生路径 PoC           | weapp-vite 与 Capacitor 均无官方 Harmony 路径；不预研到代码                                                  |
| BaseAPI / api 上收 | 第二个非 web 消费方 + 纯度审计通过                          | 从 `@walnut/client` 抽纯逻辑到 platform-any；先补测试再搬                                                    |
| i18n 分组按需下发  | 全量语言包成为主包体积 / 首屏负担                           | core 支持按前缀（`?prefix=`）分组拉取，服务端按前缀查询；一期不做                                            |
| i18n 版本协商升级  | manifest 一期出现缓存一致性问题，或需要灰度                 | ETag / If-None-Match 作备选；灰度下发按清单比例，二期评估                                                    |
| config 包          | P2 评审达到 2+ 消费者或边界收益                             | 过 ADR 0035；否则留 app 内                                                                                   |
| L4 headless 拆分   | 未来 2+ 端出现同构表单规则的事实（D10）                     | 重开 ADR 0037；当前维持不启动，新端表单 / 表格端内实现                                                       |

## 4. 风险与回退

### 4.1 风险

| #   | 风险                                                 | 影响                                                               | 应对                                                                                                                     |
| --- | ---------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| 1   | Wot UI 2.3.2 实验兼容层在真实构建 / DevTools 下不稳  | 组件页无法交付，UI 方案返工                                        | 按 D4 降级 TDesign（原生组件库），页面标签替换、验收判据不变；Wot UI 只承诺钉版 2.3.2                                    |
| 2   | OTA 合规                                             | Apple 审核个例（2025 年 Capgo OTA 代码被标记的报告）；上架风险     | 上线前拍板；优先官方推荐的 Capawesome 或自建；OTA 只更新 web 资源，不绕审核边界                                          |
| 3   | 共享包在 weapp-vite 解析链下不可用                   | 共享层接入失败，两端共享逻辑层架构要重设计                         | P0 实验一先验（`resolve.conditions` 主入口 / 子路径、pnpm 符号链接包、Node 残留）；不过关即重设计，不带问题进 P1         |
| 4   | 小程序 2MB 主包                                      | 共享层或 UI 依赖把主包撑爆，审核 / 启动失败                        | 产物分析 + 分包；共享层零 Node polyfill；zod 体积纳入分析                                                                |
| 5   | iOS 构建需 macOS 资源                                | P0 实验三的 CI 出包与 P4 / P5 的签名打包                           | P0 前确认 macOS runner / 云构建预算；真机签名与发布留 P5，不阻塞 P3                                                      |
| 6   | Capacitor 9 的 `insetsHandling` / safe-area 行为变化 | 升级或新壳出现底部空白 / 键盘遮挡                                  | 用 `env(safe-area-inset-*)` 或显式设回 css；把键盘与刘海列入 P0 / P4 验收                                                |
| 7   | 双构建配置维护成本                                   | 小程序 weapp-vite 与桌面 Vite 8 共享核心、插件表独立，仍需两套心智 | 用 catalog 锁版本、各自脚本自治；不追求统一插件表                                                                        |
| 8   | 共享包被误用（小程序 import platform-web）           | 运行时炸或产物膨胀；tag 取值缺失时 boundaries 拦不住               | platform-mini 的 allow 表只放 platform-mini / platform-any（D12），误引 platform-web 直接判红；P2 仍做纯度审计与产物分析 |
| 9   | P0 验证范围失控                                      | 验证变成半个产品，拖死主线                                         | P0 只做实验一 / 实验三清单内项目；超时先收敛结论，不设选型对比时间盒                                                     |
| 10  | 性能数字被误读                                       | 用官方 benchmark 或单页数据做全端决策                              | 所有性能声明必须同页面 / 同设备 / 同业务数据实测；官方数据只校准方法                                                     |
| 11  | 小程序语言切换遗漏页面（TabBar / 导航栏残留旧语言）  | 切换后观感不一致，用户误以为未生效                                 | setLocale 回调统一触发 TabBar / 导航栏刷新；验收含重启保持与冷启动无闪烁（D14）                                          |

### 4.2 回退

| 触发点                         | 回退动作                                                                                                        | 影响面                    |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------- | ------------------------- |
| P0 验证批未过                  | 实验一不过 → 重设计共享逻辑层；实验三不过 → 修端侧工程或降级 iOS 范围，不进入 P1；PoC 目录 / 分支归档，不入主干 | 零                        |
| P1 后单个 app 不可行           | 摘除该 app 骨架 + fixed 成员 + commitlint scope + catalog 条目 + 文档登记                                       | 另一个 app 与桌面不受影响 |
| P2 新包不达标                  | 删包与五处注册面；共享层改动按批回退                                                                            | 单包                      |
| D6 原生壳路径摩擦              | 把 androidPath / iosPath 改回 app 内目录（一行配置），原生工程随 app 走                                         | 目录布局                  |
| weapp-vite / Wot UI 兼容层问题 | 降级 TDesign（页面标签替换）或请求层回退 `wx.request` adapter；Taro 链已退场，不回退到 Taro                     | miniapp                   |
| Capacitor 升级回归             | 锁回上一 minor（catalog 一条），按 P0 / P4 清单复测                                                             | mobile-app                |
| platform-mini 门禁误伤         | 修正包的 tags 或调整 allow 表；不放宽 miniapp 的共享包消费面                                                    | 单包 / 门禁配置           |

## 5. 未决问题

| #   | 问题                    | 需要的决定    | 建议默认                                                                        | 最晚时点       |
| --- | ----------------------- | ------------- | ------------------------------------------------------------------------------- | -------------- |
| U1  | 热更新方向              | 所有者 + 合规 | 上线前在 Capawesome / Capgo / 自建中拍板；首版不带 OTA                          | 首个正式发版前 |
| U2  | iOS 构建资源            | 所有者        | P0 实验三只要求 CI 出安装包；真机测试等 macOS runner / 云构建与苹果账号到位再补 | P0 实验三前    |
| U3  | ui-mini 建包时机        | 架构          | 触发制；第二个小程序页面消费同一组件时再评估                                    | 触发时         |
| U4  | manifest 端点服务端落地 | 架构          | 服务端实现归属后端批次；P2 先定端点契约（路径 / 响应形状），前端 core 按契约接  | P2 前          |

**已关闭（2026-12-03 定案）**：原 U1 platform 轴 → D12（platform-mini）；原 U2 miniapp tsconfig → 批内默认值（ts.json）；原 U6 schemas 包命名与首个消费面 → 批内默认值（schemas + 新端表单校验）；原 U7 i18n 推荐案评审 → D9（方案 C）。原 U3 热更新与原 U4 iOS 资源保留为上表 U1 / U2；原 U5 ui-mini 建包时机保留为上表 U3。

## 6. 相关文档

- [mobile-app / miniapp 选型调研](../industry-research/mobile-miniapp-selection-research.md) —— 选型论证与文献口径（姊妹篇；2026-12-03 追记含定案）
- [i18n 跨端调研](../industry-research/i18n-cross-end-research.md) —— i18n 方案 C（core + adapter）定案与 2026-12-03 追记（D9 / D13 / D14 的形态依据）
- [Package 抽离调研](../industry-research/package-extraction-research.md) —— 抽包判据与平台分组的来源
- [Package 抽离实施计划](./package-extraction-plan.md) —— 共享包治理、UI 下沉与触发制口径的前序计划
- [架构地图](../monorepo/architecture.md) —— 「我要加 X，该放哪」的现行判据
- [ADR 0039 多端客户端选型](../adr/0039-multi-end-client-selection.md) —— Electron / Capacitor /
  小程序（原 Taro，2026-12-09 起 weapp-vite）与 uni-app 出局的选型定案、共享层纪律与发版资产口径
- `apps/miniapp/MIGRATION-PLAN.md` 与 `apps/miniapp/MIGRATION-DECISIONS.md` —— miniapp 从 Taro 到
  weapp-vite 的批次判据、逐条决策与实测约束
- [ADR 0035 platform-any 纯度准入](../adr/0035-platform-any-purity-admission.md) —— 新建共享包的准入判据
- [ADR 0037 组件下沉判据](../adr/0037-component-sinking-criteria.md) —— UI 分包与业务组件留置的边界
- [ADR 0016 Validation Strategy](../adr/0016-validation-strategy.md) 与 [Zod 评估](../adr/zod-evaluation.md) —— 后端 class-validator 现状与 zod 触发条件
