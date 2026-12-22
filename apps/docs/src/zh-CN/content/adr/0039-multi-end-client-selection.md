# ADR-0039: 多端客户端选型（Electron / Capacitor / Taro）

**Date:** 2026-12-03
**Status:** Accepted

> **状态追记（2026-12-10）**：小程序端已于 2026-12-09–10 从 Taro 4.3 迁移到
> weapp-vite 7 + wevu（Vue SFC 模式；分支 `feat/weapp-vite-migration`，批次与验收见
> `apps/miniapp/MIGRATION-PLAN.md` 与 `apps/miniapp/MIGRATION-DECISIONS.md`）。本文件中
> Decision 3 的 Taro + Webpack5 构建链、Decision 4 的「小程序 = Taro Vue 3」、Decision 5
> 的 `Taro.request` 传输实现，以及 Consequences 的「Vite 8 + Taro Webpack5 两套构建链」均为
> **迁移前的历史决策记录**；现行实现以本追记与 `mobile-miniapp-plan` 的现状口径为准。
> 决策方向本身（小程序作为独立端、共享层纯 TS 且不绑 axios、`platform-mini` 轴）不变。
>
> **2026-12-16 追记**：所有者批准 [ADR 0043](./0043-auth-realm-capability-unification-and-unified-opaque.md)
> 与 [ADR 0044](./0044-native-cap-strategy-and-miniapp-wxwebassembly-gate.md)：`admin-web` /
> `admin-desktop` 允许域扩为 `admin + app`；`mobile-app` / `admin-desktop` 接入标准 cap.js，
> 小程序在 WXWebAssembly 真机验证前维持 OTP-only 与 CAP 等价门禁（owner / expiry
> 2027-12-31）。本文关于端选型、Electron / Capacitor / weapp-vite 形态与共享层的结论继续
> 有效；原「原生载体无 CAP / 仅 admin 域」的过渡假设以 0043 / 0044 为准。
>
> **2026-12-16 最终实现更新**：miniapp 已全量接入标准 CAP 与统一 OPAQUE（`capSolver:'cap-wx'` /
> `opaqueClient:true`）；上段「WXWebAssembly 真机验证前维持 OTP-only 与 CAP 等价门禁（owner /
> expiry 2027-12-31）」已被 [ADR 0044](./0044-native-cap-strategy-and-miniapp-wxwebassembly-gate.md)
> 顶部追记取代——例外登记表为空、到期门禁已删除。真机 iOS / Android 兼容性仍未验证。

## Context

admin 是 Vue 3 + Vite 的浏览器 SPA。2026-12 要新增三个端：桌面客户端、移动 App 与微信小程序。
三端的目标不是各写一套业务面，而是复用既有 admin 生态与共享逻辑层：

- **桌面端是套壳**：渲染层加载既有 admin SPA 的本地构建产物，壳只补托盘 / 通知 / deep link /
  自动更新这些浏览器没有的能力，不新写桌面业务面。
- **移动 / 小程序端先验共享层**：App 用 Vue 3 + Vite 的 web 内核 + Capacitor 原生壳；小程序用
  Taro 的 Vue 3 编译器。两端各自拥有 UI、路由、构建链与发布节奏，共享的只有逻辑层。
- **共享层必须纯 TS**：零 Node API、零 DOM。小程序运行时没有 `process` / `Buffer`，App WebView
  也不等于桌面浏览器；共享包一旦引入平台专有 API，小程序产物就要 polyfill，主包体积与启动成本
  立刻失控。
- **后端认证面不能被新端拖着重写**：签名原文含 `User-Agent`、设备 cookie、CAP 与 socket.io，
  新端要接入的是既有协议，不是让后端为每一端开新协议。
- **单人维护，工具链心智是硬约束**：不做「将来可能」的跨端框架，不为没有第二个实现的抽象层
  付成本。

选型、主形态与签名策略于 2026-12-03 由所有者拍板；论证与文献口径在
[桌面端套壳选型调研](../industry-research/desktop-shell-research.md) 与
[mobile-app / miniapp 选型调研](../industry-research/mobile-miniapp-selection-research.md)。

## Decision 1: 桌面端 = Electron + electron-vite + electron-builder

- 壳选 **Electron 45**（electron-vite 6 + electron-builder 26.x 稳定线），不选 Tauri。
- 主形态是**打包本地 dist**：渲染层加载随安装包分发的 admin 构建产物；`loadURL` 远程站仅作
  演示 / 灰度模式保留。
- **第一版不签名、Windows-first**：Windows 产物走内网 / 可信渠道并随包交付 SmartScreen /
  Smart App Control 放行指引；macOS 等真实用户 / 需求与 Apple Developer、macOS runner 资源
  到位再开；Linux 不做。云签名服务不是默认选项。
- tags 走**路线 A**：`kind-app` + `platform-web`，与 admin 同构；主进程**零 workspace 内
  platform-node 依赖**，Node 能力来自 electron 生态的外部 npm 依赖；不新增 `platform-desktop`。
- 壳 API 收敛在单一 shim 模块（`src/preload/index.ts`，站点侧只经 `window.desktop` 调用），
  为将来换壳保留「只重写壳层」的期权。

实施批次、验收门禁与 P3 / P4 的分发口径见
[desktop-app-plan](../plans/desktop-app-plan.md) D3–D7。

## Decision 2: 移动端 = Vue 3 + Vite + Capacitor

- App 端用 **Vue 3 + Vite 的 web 内核 + Capacitor 9 原生壳**，web 产物是 Capacitor 的
  `webDir=dist`；Capacitor 只消费产物，与 Vue / Vite 版本零耦合。
- **Android debug APK 先行**：先用自签 debug 包把「可安装、可启动、可渲染真实后端数据」跑通；
  iOS 只要求 CI 能出安装包，真机测试等苹果账号与 macOS 构建资源到位再补。
- 原生工程落 `infra/native/android`（Capacitor 的 `android.path` 直接指过去），**不是 workspace 包**，
  不参与 pnpm / turbo 的包图；若工具链出现摩擦，回退到 app 内目录只改配置一行。
- 本批零业务内容，共享层经 `@walnut/contract` / `@walnut/utils` / `@walnut/client` 的接口接入。

## Decision 3: 小程序 = Taro 4.3.x Vue 3 + Webpack5

- 小程序用 **Taro 4.3.x 的 Vue 3 编译器 + 自带 Webpack5**，不与桌面 Vite 8 共链
  （Taro 的 Vite 编译器 peer 锁 `^4`）。
- 共享包接入走 **`mini.compile.include` + `webpackChain` alias 双层**：alias 负责解析（Taro 的
  mini resolver 只配 `mainFields`、不认 `exports` 的 `source` 条件），`compile.include` 负责让
  Babel 编译共享包源码；两层缺一不可。
- 新增 **`platform-mini`** 轴：allow = `platform-mini` / `platform-any`。小程序误引
  `@walnut/client` / `@walnut/http` / `@walnut/ui` 等 platform-web 包由 `pnpm walnut boundaries`
  直接判红，不依赖评审记忆。
- `project.config.json` 的 `appid` 先用 **`touristappid`** 占位；发布走**手动上传微信后台**，
  本仓不接 `miniprogram-ci`、不产出小程序发版资产。
- 主包 ≤ 2MB 由 `apps/miniapp/scripts/check-main-package-size.ts` 在 `build` 后置核对；UI 按端
  独立，不复用 web / mobile-app 的 UI（D5）。

> （2026-12-10 起小程序端已迁 weapp-vite，见上方追记：现行实现 = weapp-vite 7 + wevu，
> 共享包走 `resolve.conditions` 的 `source` 条件；`platform-mini` 轴与「小程序只消费
> platform-mini / platform-any」的约束不变，原决策留作历史。）

## Decision 4: uni-app / uni-app x 彻底出局

- **不做对照实验**：原计划的 UTS spike 与同页面性能实测全部取消。选型不以官方 benchmark 做
  决策，未来若翻案须另做实测。
- 理由：uni-app x 的 Vapor 只覆盖 App 端，小程序侧没有收益；App 端直接用 Vue 原生 H5 +
  Capacitor 更贴近现有 web 生态；传统 uni-app 的 App 平台官方时间表为 **2027 年初停维**，
  工程体验不能抵消长期维护风险。
- 最终形态是**两栈拆分**：App = Vue + Vite + Capacitor，小程序 = Taro Vue 3；跨端只共享逻辑、
  类型与传输接口，不共享 UI。
- （2026-12-10 起小程序端已迁 weapp-vite，见上方追记：本条「小程序 = Taro Vue 3」为历史口径，
  现行小程序栈为 weapp-vite 7 + wevu。）

## Decision 5: 共享层纪律与 HTTP adapter 缝隙

- 共享包只放**纯 TS**：零 Node API、零 DOM。`@walnut/contract` / `@walnut/types` /
  `@walnut/utils` 是三端的公共底座；新增能力按 [ADR 0035](./0035-platform-any-purity-admission.md)
  的纯度准入判据走。
- **不把 axios 绑进共享层**。跨端 HTTP 的缝隙是 `@walnut/client/api/base` 的
  `BaseAPIHttpClient` **结构接口**（get / post / put / delete 四方法，不绑定具体实现）：
  - desktop：不新写 adapter —— 渲染层就是 admin，既有 `AppAxios` 结构上满足该接口，传输由
    壳内 loopback 反代承担（[ADR 0040](./0040-desktop-shell-loopback-integration.md)）；
  - mobile-app：用 `fetch` 实现并 `import type BaseAPIHttpClient`；
  - miniapp：因 `platform-mini` 不能 import platform-web 包（哪怕只 import type），按同一形状
    本地声明接口并用 `Taro.request` 实现。
    （2026-12-10 起小程序端已迁 weapp-vite，见上方追记：现行传输实现为 axios +
    `@wevu/web-apis`，接缝仍是同一结构接口。）
- 新端的 adapter 均不引入 axios；共享层不认识业务拦截器与 UI。
- 后端对第一方桌面客户端的 UA 白名单（`@walnut/desktop/<semver>` 的显式放行）是桌面端准入的
  实现细节，口径与失败码归 [后端安全与 guard 链](../backend/modules/security.md) §1.1，不单独
  立 ADR —— 它属于 security 模块的既定行为，不是新的跨端架构决策。

## Decision 6: 发版资产口径

- tag `v*.*.*` → GitHub Release 自动附：Windows 未签名安装器（`WalnutAdmin-<version>.exe`）、
  `.blockmap`、`latest.yml`（electron-updater 的 GitHub provider），以及 Android
  `WalnutMobile-<version>-debug.apk`。
- Android 资产是 **debug APK**：debug keystore 由 Gradle 在 runner 上自动生成并自签，仓库 / CI
  不持有签名密钥；iOS / Mac 首版不做产物。
- **miniapp 无 Release 资产**：构建产物由人工上传微信后台，版本随 fixed 组但不挂 GitHub Release。
- 桌面安装器只在 tag 发布时构建（`cache: false`，不进 turbo 缓存池）；日常 bump 不产安装器。

## Alternatives considered

- **桌面壳选 Tauri**：二进制与内存更小，但与本仓 Vite 8 / 既有 admin 生态的组合没有大规模先例，
  且 Tauri 的 WebView 差异会让「加载本地 dist + session / 更新」这条链更绕；Tauri 对照 spike
  已取消，期权只靠 preload shim 红线保留（换壳只重写壳层）。理由与行业证据见
  [桌面端套壳选型调研](../industry-research/desktop-shell-research.md) §7 与 2026-12-03 追记。
- **桌面主形态用 loadURL 远程站**：壳体积更小、站点可热更新，但离线不可用、壳与站点发版强耦合，
  且远程内容不能开 Node 集成；因此远程站只作演示 / 灰度模式，主形态仍是打包本地 dist。
- **uni-app / uni-app x 单栈统一三端**：省一套 UI 与路由，但 Vapor 只覆盖 App 端、小程序侧无收益；
  传统 uni-app 的 App 平台 2027 年初停维，长期可维护性不成立。已明确出局且不做对照实验。
- **小程序复用桌面 Vite 链（Taro 的 Vite 编译器）**：Taro 的 Vite 编译器 peer 锁 `^4`，与桌面
  Vite 8 不兼容；生产走 Taro 自带 Webpack5 是更稳的路径，代价是双工具链维护。
- **抽跨端 UI 组件（ui-web / ui-mini 合并）**：小程序组件模型、样式隔离与 rpx 和 Web DOM
  不同构，跨端抽组件会把两端都做成四不像；本仓明确「UI 按端独立、逻辑层共享」，`ui-mini`
  只在出现第二个真实复用组件时触发制新建。

## Consequences

- 正面：三端共用 `@walnut/contract` / `@walnut/types` / `@walnut/utils` 与 `BaseAPIHttpClient`
  结构接口；admin 零改动即可进桌面壳；桌面壳保持薄，站点与壳可解耦发版；发版资产由 tag
  自动产出。
- 负面：两套构建链（Vite 8 + Taro Webpack5）带来双工具链心智；Electron 把一份 Chromium 摆在
  用户机器上，必须有更新通道；第一版桌面不签名、iOS 不出正式包，分发范围受限；miniapp 受
  2MB 主包与微信后台手动上传约束。
  （2026-12-10 起小程序端已迁 weapp-vite，见上方追记：本条「Vite 8 + Taro Webpack5」的双链
  描述已过时，小程序端构建链改由 weapp-vite 7 承载。）
- 中性：桌面壳与 mobile-app 声明 `platform-web`，miniapp 声明 `platform-mini`；三者的 tag 与
  allow 矩阵分别由根 `turbo.json` 和 `pnpm walnut lint:turbo-cache` 守住，不靠人工记忆。
- 约束：新端不得把 axios / DOM / Node API 塞进共享层；miniapp 不得 import platform-web 包；
  桌面主进程不得依赖 workspace 内 platform-node 包（路线 A 红线）。违反分别由
  `pnpm walnut boundaries`、`lint:turbo-cache` 与代码评审兜底。

## Related

- [desktop-app-plan](../plans/desktop-app-plan.md) — 桌面批次、D3–D7 与发版验收
- [mobile-miniapp-plan](../plans/mobile-miniapp-plan.md) — mobile / miniapp 批次、D1–D14 与
  platform-mini 轴
- [桌面端套壳选型调研](../industry-research/desktop-shell-research.md) — Electron / Tauri 论证与
  2026-12-03 定案追记
- [mobile-app / miniapp 选型调研](../industry-research/mobile-miniapp-selection-research.md) —
  Capacitor / Taro / uni-app 对比与 2026-12-03 定案追记
- [后端安全与 guard 链](../backend/modules/security.md) — 第一方桌面 UA 白名单的现行行为
- [ADR 0035 platform-any 纯度准入](./0035-platform-any-purity-admission.md) — 共享包准入判据
- [ADR 0040 桌面壳 loopback 集成](./0040-desktop-shell-loopback-integration.md) — 桌面端本地
  dist 的承载与反代
- [架构地图](../monorepo/architecture.md) — 三端落位与「我要加 X，该放哪」
