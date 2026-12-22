# ADR-0051: 客户端 SDK 的下沉边界——认证编排与日志可观测的纯内核 + 端适配

> **历史决策记录**：本文只记录当时的决定与背景；当前签名 / 加密 / 密钥体系与 SDK 分层以 [签名与加密体系](../shared/sign.md) 为准。

**Date:** 2026-12-18
**Status:** Proposed

> **2026-12-22 审计复核（`Status` 仍为 `Proposed`）**：本条是边界提案，**未整体实施**；落地方案被
> [ADR 0052](./0052-client-business-request-layer-and-business-group.md)（请求层）与
> [ADR 0053](./0053-client-sdk-four-packages-and-session-key-policies.md)（四包）部分取代 ——
> `auth-flow` 单包路径被替换为 `@walnut/request` + `@walnut/auth-sdk`；**Decision 4 的日志可观测
> L1+ 仍未开工**（无 logging SDK）。Decision 1「只下沉纯编排 / 端口，UI / 路由 / 传输 / 存储实现
> 留端」与「不建通用风控 SDK」继续有效。Decision 5 中「不建独立请求签名 SDK」已被现实修订：
> 既有 `@walnut/sign-sdk` 继续作为签名协议真源（Round12–14 收窄为 `/protocol` `/response`），
> 其后又新增 `@walnut/session-key-sdk` / `@walnut/device-identity-sdk`（ADR 0055 / 0056）。
> 现行协议与 SDK 分层以 [签名与加密体系](../shared/sign.md) 为准。

> **2026-12-22 追记（Sentry 移除，Decision 4 的 L1 关闭）**：用户裁决不采用云端 Sentry，也不自部署（2C4G 资源带不动）；
> 仓库内 Sentry 集成已整体移除（`@sentry/vue` / `@sentry/replay` / `@sentry/vite-plugin`、运行时初始化、`VITE_BUILD_SENTRY*`
> env schema、构建插件、相关测试与文档页；`pnpm-workspace` 的 catalog / override / allowBuilds 与 lockfile 同步清掉）。
> Decision 4 的 **L1「现有 Sentry 隐私收紧」随之关闭**，错误上报改用 [轻量错误监控路线图](../roadmap/error-monitoring.md)
> 的自建方案（错误捕获 + 自建 ingest / 聚合 / 告警，不接第三方后端）；「不把第三方当唯一日志体系」与日志可观测 L2+ 的方向
> 不变，**日志 SDK 仍未开工**。`Status` 仍为 `Proposed`。下文 Decision 4 / Alternatives / Consequences 的 Sentry 原句保留为
> 决策时点记录，以本追记与路线图为准。

> **2026-12-19 Round5 追记**：`Status` 仍为 `Proposed`（日志 L1+ 未开工；通用认证框架 / 风控 SDK 不做）。Decision 2 的 `auth-flow` 单包路径已被 ADR 0052 / 0053 取代；四个 SDK 已落地，Round5 完成独立审计与加固（见 [Round5 四 SDK 独立审计](/content/shared/sign)）。本文 Round3 / Round4 的「未落地 / 未接入 / 当前仅 admin」是当时快照，现行状态以 Round4 / Round5 追记与 ADR 0053 为准。
>
> **2026-12-19 Round6 追记**：`exportKey` 最终统一为**客户端加密根**（所有认证方式在客户端获得，服务端不签发；旧 `sessionDataKey` / `sessionExportKey` 已移除）；native 四端统一 browser-only（设备 RSA + PoP + `/aes-key`）；auth-sdk 的 A7 跨实例 refresh 去重 / `restore()` 移除 / `SessionEndReason` 统一到 contract 已落地；sign-sdk 增 `exportKey` 通用 helper、crypto-sdk 增 `RsaProvider` + 纯 JS fallback、storage-sdk 增 `.bak` 自动恢复 / `.anchor` / 同步记录层。摘要见 [Round6 实现摘要](/content/shared/sign) 与 [台账 §15](../plans/auth-module-audit-2026-12-15-ledger.md)。

## Context

四端（`admin-web` / `admin-desktop` / `miniapp` / `mobile-app`）的技术栈与运行时不统一，但客户端有大量
重复的**纯编排**逻辑，以及一块几乎空白的**日志 / 错误上报**能力。2026-12-18 的夜间调研（task-7）盘点出：

- **认证**：admin 与 desktop 共用同一份 admin 渲染层，desktop 只多主进程设备密钥 / loopback / 深链；
  实际是 **admin（含 desktop）+ miniapp + mobile-app 三份前端认证代码**。三端各自维护「错误码分类 → 刷新 /
  重签 / 清态 / 跳转」、刷新单飞、启动恢复、守卫判断与 OPAQUE 多步流程；语义相似、载具不同。
- **已有漂移**：admin 的 `@walnut/client` `auth-error.ts` 把 `40122` 与 40121 / 40123 / 40124 一起视为
  会话终态并 `Signout`；miniapp 与 mobile-app 则明确把 `40122` 当「能力拒绝、保留会话」。服务端
  `WalnutAdminExceptionClientNotAllowed` 的语义是「当前登录入口 / 端点不允许该 clientType」。共享分类表
  之前必须先统一口径，否则会把漂移固化进共享层。
- **日志 / 可观测**：Web 有可选的 Sentry（异常 / Tracing / Replay，stage / prod 已启用），但
  `Sentry.init` 未配置 `dataCollection` / `beforeSend`；按 Sentry v11 文档，未设置 `dataCollection` 时
  默认采集面较大（userInfo / cookies / HTTP headers / HTTP bodies / URL query 等），存在凭据 / PII 风险。
  开发态的 `unplugin-turbo-console` 只增强 `console`、**不落盘**；验收脚本的 Playwright `console` 采集只写
  `verification-artifacts/`，不是产品遥测；仓库没有浏览器扩展。miniapp 与 mobile-app 几乎没有日志 /
  全局错误上报，desktop 主进程只有 `console.*`，服务端没有客户端日志 ingest。
- **既有约束**：[ADR 0001](./0001-package-naming.md) 反对 `core` / `shared` 这类空泛包名；
  [ADR 0035](./0035-platform-any-purity-admission.md) 要求 platform-any 只放零平台专有 API 的代码；
  [ADR 0037](./0037-component-sinking-criteria.md) 要求通用性 / 可参数化 / 真实消费；
  [ADR 0041](./0041-http-uplift-to-platform-any.md) 已把 HTTP 机制层上收，但那只解决「实例 + 拦截器接缝」，
  不是认证策略或日志管道。

因此需要一篇 ADR 明确：哪些客户端逻辑可以下沉、以什么形态、先做什么、以及明确不做什么。本文只记录
边界与方向，不把「调研完成」写成「已实现」。

## Decision 1: 只下沉纯决策与端口编排；路由、传输、存储、加密、UI 不下沉

**下沉（platform-any）**：认证错误码 → 语义分类、每类最多一次的重试规划、认证边界的守卫决策、
刷新单飞 / 迟到响应保护 / 会话清理顺序（端口编排）、认证事件（枚举 + reason，**不含 token**）。

**不下沉（留各端）**：

- 路由对象 / 动态路由注册 / 菜单到路由构造 / 页面注册表 / `wx.reLaunch` 等跳转 API；
- 请求/响应拦截器挂载、传输实现（axios / fetch / wx）、baseURL / env、header 组装；
- 存储实现与加密（cookie / 加密 storage / Android Keystore）、密钥与 key 管理；
- OPAQUE / RSA / HMAC 密码学实现与 WASM 资产、CAP 求解、设备指纹；
- 登录后的 profile / 菜单 / 权限 / socket / 深链 / 监控业务；
- 弹窗 / toast / 按钮状态等 UI。

**边界判据**：不 import Vue / vue-router / Pinia / axios / wx / DOM / Node；宿主耦合点能用有限 ports /
决策输入表达；≥2 个真实消费者；跨端安全语义已对齐；可独立回滚。**不建 UI port，不建通用事件总线**；
共享层只返回决策 / 事件，由宿主执行。**不为 desktop 复制认证实现**（它复用 admin 渲染层）。

## Decision 2: 先做 `auth-flow` 的 `errors` + `retry`，再按门槛扩 `guard` / `session`

- 在 `platform-any` 新增**一个**候选包（候选名 `auth-flow`，未创建；完整 scope 包名在落地时登记），
  单包 + 子路径：`errors`、`retry`，后续按门槛加 `guard`、`session`、`events`。仅依赖 `@walnut/contract`
  与必要的纯类型；不依赖 `@walnut/http` / `@walnut/client`。
- **A1（MVP）**：错误语义分类 + 重试规划；admin / miniapp / mobile 三端逐个接线；**不改传输、不改
  拦截器结构、不改 UI、不改存储**；CAP 重试（admin 分支不同）、40109 自愈、MFA 跳转、OPAQUE 不入 A1。
- **A2（计划）**：`guard` 只做「未登录 → 登录 / 已登录在登录页 → 首页 / 能力拒绝」的认证边界决策；
  `session` 只做刷新单飞 + 会话版本守卫 + 提交顺序，通过端口回调让宿主持有清态 / 权限重拉 / 广播。
  admin 的 intake（profile / 动态路由 / 权限 / 锁屏）不共享；admin 是否接入 A2 由实现时验证决定，
  **不追求三端一次性统一**。
- **A3（登记）**：OPAQUE 登录多步协议编排只在触发条件成立时做「协议驱动 + crypto / api ports」；
  密码学、WASM、登录后业务留端。
- 决策矩阵与 parity 测试是接线前置：同一错误码在各端必须得到同一语义；每端动作映射符合现行
  （或裁决后）行为。**不建通用事件总线**；认证事件用 typed callback / 端口，日志 SDK 订阅它。

## Decision 3: 先统一 `40122` 语义，再抽共享分类表

- 建议统一为 **capability-denied（能力拒绝、保留会话）**：`40122` 不是会话终态；admin 从终态集合剥离，
  单独展示拒绝原因并补回归（这是相对现状的可见行为变化，需安全 owner / 所有者确认）。
- 若所有者决定保留 admin 现状，共享分类表只暴露 `capability-denied` 语义，由 admin 在宿主显式做
  兼容映射；**不得**把 `40122` 藏进 `session-terminal`。
- 裁决前 A1 不开工。其他跨端口径分歧（CAP 重试、40109 自愈、签名 / RT 路由白名单）各自先列决策
  矩阵，不混入 A1；未对齐前宁可留端内。

## Decision 4: 日志可观测独立成线；先隐私止血，再薄核心 + Web 采集 + 服务端 ingest

- **先做现有 Sentry 的隐私收紧（L1，P0 小 PR）**：显式 `dataCollection`（默认关 userInfo / cookies /
  headers / bodies / query，按最小需要开）、`beforeSend` / `beforeBreadcrumb` 脱敏、`VITE_BUILD_SENTRY === 'true'`
  开关统一、复核 Replay / Tracing 采样与敏感区域 mask / block；补客户端凭证日志门禁（参考服务端
  `log-redaction.drift.spec.ts` 与 e2e 的 `redact` 规则）。**不把 Sentry 当唯一日志体系**，也不重造异常 SDK。
  （**2026-12-22 追记：Sentry 已移除，本项关闭**；错误监控改走 [轻量错误监控路线图](../roadmap/error-monitoring.md)，
  L1 目标收敛为凭证日志门禁 + 脱敏基线。）
- **核心**：在 `platform-any` 新增候选包 `logging`（未创建；完整 scope 包名落地时登记）：事件 schema、
  脱敏、采样 / 去重、批量 / 队列 / 重试、`beforeSend`、ports（clock / buffer / transport / consent）；纯 TS，
  不依赖 DOM / Vue / Node / wx / 第三方 SDK / auth-flow。**本地缓冲 + 批处理 + 有界队列**；本地写缓冲前
  脱敏一次，服务端入库前二次脱敏；事件只放假名 hash，不放 token / 密码 / OTP / sessionKey / 原始 deviceId /
  邮箱手机号。
- **端适配**：Web 适配（MVP 可先在 admin 内薄适配）→ 候选 `logging-web` 待 Web 稳定、第二个消费者出现后
  再升包；miniapp / mobile-app 端内适配；desktop 主进程 Node 文件日志另做；小程序可接
  `wx.getRealtimeLogManager` 作为补充 sink，不把它当唯一后端。
- **服务端**：`client-logs` ingest（DTO 校验、大小 / 条数 / 频率限制、来源校验、二次脱敏、保留 / 清理、
  查询），接入现有 winston 体系；与 `requestId` 关联；DB 迁移如涉及另批。匿名登录前事件单独评估。
- **隐私 / 合规**：默认不采凭据 / PII；`debug` / `info` 生产默认不上报（dev console / 采样）；错误与关键认证
  事件优先；同意 / 撤回、保留期、删除与隐私声明需所有者 / 法务确认；参考 OWASP Logging / Bot Management、
  Sentry / Datadog 的 `beforeSend` + dataCollection + consent 做法，以及 PIPL / 网络安全法的适用边界。
- **不做**：全量实时日志 / 全量行为埋点 / 产品分析平台 / 全量 Session Replay 扩大 / 日志与风控的
  在线准入判断。用户反馈附带本地日志包、RUM / OTel / 原生崩溃桥为登记项。

## Decision 5: 不建独立的请求签名 SDK / 风控模块 SDK

- 请求签名：`@walnut/utils` 的 `sign-raw` 已是 wire 同源最底层；三端 signer 的 header / key / 运行时差异
  真实存在，统一成全平台签名 SDK 会把安全边界藏进大接口。签名实现、短时密钥（signKey / CAP token）与
  验签守卫留端与服务端；共享只做 40112 / 40113 重签一次的语义与（候选的）路由用途表。
- 风控：CAP / 设备指纹 / signKey / 服务端 Risk 守卫与 Policy Center 已在；客户端只是信号与挑战求解，
  风控的可信判定在服务端（OWASP：指纹是信号不是身份，可伪造 / 会漂移 / 会碰撞；CAPTCHA 是最后手段，
  token 必须服务端校验、单次消费）。**不建「客户端风控 SDK」**；只把风控 / 认证的结果事件（不含凭据）
  接入日志用于观察。
- **触发条件**：同一签名通道被 2+ 客户端复用且 header 组装高度重复 → 再评估仅含 canonical 组装与策略
  的候选包；出现真实行为风控需求且隐私评审通过 → 再评估信号采集。当前均不立项。

## Alternatives considered

- **做一个全覆盖的 `auth-core` / 通用认证框架，把拦截器、存储、路由、UI 一起上收**：平台差异
  （axios / fetch / wx、路由运行时、加密 / Keystore、WASM、弹窗）没有统一抽象；会把安全关键逻辑藏进
  大接口，并可能让 platform-any 依赖 Vue / axios / DOM，违反 ADR 0035。拒绝。
- **把纯函数直接放进 `@walnut/utils`**：错误分类、重试规划是认证领域规则，不是通用纯工具；塞进 utils 会让
  「纯函数工具包」变成领域转储场，也不利于单独评审 / 边界测试。拒绝（候选 `auth-flow` 单包）。
- **先统一 transport / storage，再统一认证**：需要改动三端全部请求层与存储实现，成本 / 风险远高于收益；
  `@walnut/http` 已提供机制层接缝。拒绝。
- **继续只靠现有 Sentry，不建统一日志 SDK**：能覆盖 Web 异常，但 miniapp / mobile / desktop main 近乎空白，
  业务 / 认证 / 网络上下文四端不统一，Sentry 也无自动的客户端日志脱敏配置；无法回答「谁、在哪端、哪个
  requestId 下、做了什么失败」。拒绝（但 Sentry 保留为异常 / 性能 / 可选 replay 后端）。
  （**2026-12-22 追记：Sentry 已移除**，错误监控改走自建路线；本备选不再成立。）
- **先买一套第三方日志 / RUM 平台或自建全量日志平台**：四端适配与隐私边界仍需自研；成本与绑定风险在
  需求未证明前过高。选择「薄核心 + 端适配 + 可插拔 transport + 服务端薄 ingest」，保留后续 OTel / 云 RUM
  的替换空间。
- **建独立请求签名 SDK / 风控 SDK**：现有 `sign-raw`、signer、CAP、设备指纹、服务端守卫已覆盖；客户端
  不是安全判定方，行业也把客户端指纹当不可信信号。拒绝（只在触发条件成立时再评估）。
- **只修 `40122` 漂移，不做任何 SDK 边界规划**：修漂移仍要做（A1 前置），但三端重复的错误分类 / 重试 /
  守卫决策会继续各自漂移；记录本 ADR 作为后续批次边界。拒绝只看单点。

## Consequences

**正面**

- 三端共享一份错误语义 / 重试规划 / 守卫决策真源，减少漂移；`40122` 在首次共享前被显式裁决。
- 先做 L1 隐私止血，能在不新建 SDK 的前提下降低现有 Sentry 的凭据 / PII 风险；日志线有明确的分层与
  阶段，不再把 dev 插件 / 验收脚本 / 第三方上报误当既有能力。（**2026-12-22 追记：Sentry 已移除，L1 关闭**；
  脱敏基线 / 凭证日志门禁保留，错误监控见 [轻量错误监控路线图](../roadmap/error-monitoring.md)。）
- 每批可独立回滚；不改变传输、存储、路由、UI；不引入不能替换的第三方绑定。
- 不造签名 / 风控 SDK，守住安全边界与「服务端判定」原则。

**负面 / 代价**

- 新增包与文档注册面（候选 `auth-flow`、`logging`）；A1 / A2 的并发 / 竞态测试要写扎实，否则会引入
  比重复更贵的回归。
- A2 可能永远只做纯函数 / 部分端接入（admin 的刷新后权限重拉、广播、跨标签页恢复耦合较深）；接受
  「不追求三端全接」。
- L1 收紧 Sentry 后，可观测上下文会变少；需要以 `requestId` / 白名单事件逐步补，而不是重新放开 raw
  header / body。（**2026-12-22 追记：Sentry 已移除**；该条由自建错误监控的「最小上下文 + 白名单」边界取代。）
- 日志 SDK 的隐私 / 合规边界（采集字段、保留期、同意）需要所有者 / 法务持续参与，不是纯工程决策。

**中性 / 进行中**

- 截至 Round2 **Status: Proposed**：A0（认证可行性）与 L0（日志行业调研）已完成（2026-12-18）；**2026-12-19
  签名 SDK 试点已实现**（部分修订 Decision 5，见 Implementation Progress），但 A1（认证编排）与 L1（日志）
  仍未开工。`40122` 裁决、包名 / 完整 scope、`logging` 优先级与采集边界仍待 lead / 所有者拍板。
- 现有 `@walnut/client/auth/opaque` 暂留 platform-web（admin、mobile 使用；miniapp 不可依赖）；
  是否在 A3 收敛只影响协议编排，不迁移密码学 / WASM。
- 完整调研证据（四端矩阵、接口草案、风险 / 测试 / ROI、行业来源）在 gitignored 的夜间留痕目录，不入库；
  可长期维护的结论同步在 `roadmap/client-sdk.md`、`roadmap/logging-sdk.md`、`roadmap/auth.md`。

## Implementation Progress

### 2026-12-19 · 签名 SDK 试点（用户直接要求；Status 仍为 Proposed）

- **范围**：把「签名原文规范化 → HMAC-SHA256 → 协议头」抽成正式的 `@walnut/sign-sdk`（2026-12-19 起在 `packages/platform-any/sdk/sign`，迁入 SDK 目录组容器，包名与消费方不变）：
  native 会话签名（miniapp / mobile-app）与浏览器 admin 的单 / 双因子签名原语；仍不做风控 SDK、不做通用认证框架。
- **触发条件**：Decision 5 写的「同一签名通道被 2+ 客户端复用且 header 组装高度重复」已成立 —— native 通道的
  `X-Sign-Mode` / `X-Sign-Key-Id` / `X-Sign` / `X-Nonce` / `X-Timestamp` 与 HMAC/回退逻辑此前在 mobile-app、miniapp
  各一份，admin 也有一份独立的 HKDF/HMAC 链路。用户据此要求以签名为试点跑通「TS 源码直用 + 多端产物 + 接入 + 文档 + 测试」。
- **落地**：SDK 复用 `@walnut/utils/sign-raw`（wire 同源）与 `@walnut/contract/http` 的 header 常量，提供 `keyProvider` /
  `signer` 端口；`tsdown` 产出 ESM / CJS / `.d.ts` / 单文件 IIFE，javascript-obfuscator 后处理出单行混淆 `.min.js`，
  Node VM 实测无外部依赖、与 ESM / Node crypto 同向量。mobile-app 与 miniapp 的 sign 实现、admin 的纯签名原语已改为消费 SDK；
  signKey 单飞 / 存储、admin 加密与拦截器、请求适配仍留端。
- **CORS 契约头**：Android stock 实测发现 preflight 缺 `X-Sign-Mode` / `X-Sign-Key-Id`（原 `RequestHeaders` 无这两项，
  CORS allowlist 由 `Object.values(RequestHeaders)` 派生）。已在 `RequestHeaders` 增加 `SIGN_MODE` / `SIGN_KEY_ID`，
  SDK 与 CORS allowlist 同源；与另一批 `cors-fix-2` 的改动合并时以契约为唯一真源。
- **对 Decision 5 的关系**：本试点**部分修订**了「不建独立请求签名 SDK」的结论：仅限 canonical 组装 + HMAC + 协议头，
  「不建风控 SDK / 客户端不是安全判定方」不变；`Status` 保持 `Proposed`，是否把该试点升格为正式决策（或新增 ADR）待评审。
  认证编排（A1/A2）、日志线（L1+）仍未开工。
- **集成收口（2026-12-19）**：sign SDK 分支已并入 `main` @ `192f323c`（未 push）；与 `cors-fix-2` 统一为
  `@walnut/contract` 的 `RequestHeaders` 为唯一真源（`SIGN_MODE` / `SIGN_KEY_ID`，CORS `allowHeader` 自动派生），
  重建 contract + server dist 后 Android stock 真机 `OPTIONS` 204 含两个签名头并经 MFA / profile / signout
  全链路复测通过（`cors-sign-headers-round2.md`）；`@walnut/sign-sdk` 单测 / 构建、mobile / miniapp / admin
  试点与全仓 build / types / test 在集成回归通过（`sign-sdk-round2.md`、`integration-round2.md`）。
  **`Status` 仍为 `Proposed`**：Decision 5 只被签名试点部分修订；认证编排 A1/A2 与日志 L1+ **没有开工**
  （`auth-flow` / `logging` 候选包未创建）；`40122` 终态语义后由 2026-12-19 追记裁决（见文末）。
- **证据**：包 README 与文档站「请求签名 SDK」页；逐条测试 / 产物读数见 gitignored 的
  `verification-artifacts/2026-12-18-overnight/reports/sign-sdk-round2.md`（不入库）。

### 2026-12-19 · Round3 收口（Status 仍为 Proposed）

- **签名 SDK：迁入 `sdk/sign` + native 头 v1 三头**：`@walnut/sign-sdk` 位于 `packages/platform-any/sdk/sign`（包名 / 版本 /
  消费方不变）；native 默认只发 `X-Sign: v1.<kid>.<hmac>` + `X-Nonce` + `X-Timestamp`（不再发 `X-Sign-Mode` /
  `X-Sign-Key-Id`），服务端 `SignGuard` 双解析（旧裸 64 hex + key id 兼容窗口；`RequestHeaders.SIGN_MODE` / `SIGN_KEY_ID`
  与 CORS allowHeader 暂留，sunset 分窗口）。真实验证：mobile 新 APK 冷设备全链路 + legacy 兼容 PASS、v1 4/4；miniapp
  auth-wasm 1/1、capture 10/10、v1 12/12、服务端 native 验签 52 + 浏览器 30；两端 40112 / 40113 = 0；`mobile-app-sign.api-spec`
  10/10（`sign-headers.md`、`e2e-round3-mobile.md`、`e2e-round3-miniapp.md`）。
- **业务请求层：ADR 0052（Accepted）部分取代本 ADR Decision 1 / 2 的落地路径**：新增 `@walnut/request` @
  `packages/business/request`（`business` 目录组与 platform-any / platform-web 同级；仍 `kind-lib` + `platform-any` +
  `layer-infra`，**不新造 platform tag**）；admin 默认接入（旧拦截器保留 + `USE_LEGACY_INTERCEPTORS` 回滚），
  拥有响应码策略 / 重试预算 / 单飞 / 陈旧守卫 / `40102-rotate` / `40122` 兼容 override，并通过 `SessionPort` 等端口反向注入
  认证 / 签名能力（当时「零 import 认证 / 签名 SDK」；**Round7 F1 修订**：仅 `response-sign.ts` 可 import `@walnut/sign-sdk` 纯 crypto 原语，见 ADR 0052 Decision 2 追记；仍不 import 认证 / 会话 SDK）。**A1 不再另起 `auth-flow` 包**；请求策略不再按原计划先由认证编排承载。
  真实 Web 28/28、probe 4/4、analyzer 7/7、Desktop 18/18 + 12/12；Web 首跑暴露 `ensureSignMaterial(false)` 自等待死锁，
  经 `9bef81e9` 修复后通过（`request-layer-implementation.md`、`e2e-round3-web.md`、`e2e-round3-desktop.md`）。
- **认证编排（A1 / A2）：未落地**：`auth-sdk` 原型（5 files / 55 tests，当时全绿）已按新分层方向**暂停并移出 workspace**；
  `packages/platform-any/sdk/auth` 不存在、三端 `package.json` 依赖与 workspace / commitlint / attribution / knip 登记全部还原
  （workspace diff = 0）；原型仅存于 gitignored 的 `prototypes/auth-sdk/`。认证 / 会话编排继续待调研与拍板，不得写成已完成。
- **存储 / 加密 / 密钥 SDK：先调研后实施（未创建）**：`crypto-sdk` / `storage-sdk` 只有行业调研与计划；`storage-sdk` 有
  Web + 小程序多端需求可先立项，`crypto-sdk` 当前仅 admin 一个真实消费者 → 先 PoC / 内部 core 或用户批准例外；Android
  保留原生 Keystore、小程序首轮不做 RSA、40119 不进 crypto-sdk。前置已修：服务端 sign.cache 日志脱敏、响应解密
  fail-closed、IDB vault 初始化竞态、40011（request 层）；`extractable` / 存储 v2 / 密钥对单记录 / 小程序旧明文迁移未做。
  见 [计划](/content/shared/sign) 与 [行业调研](/content/shared/sign)。
- **日志可观测（L1+）**：仍未开工。**`40122` 终态语义已由 2026-12-19 追记裁决**：admin 删除 legacy terminal override，
  新管线走 canonical「能力拒绝、保留会话」（capability-denied）；旧回滚拦截器保留 legacy 终态 + revoke 为回滚窗口。
- **Status 仍为 `Proposed` 的原因**：Decision 5 只被签名试点部分修订；Decision 1 / 2 的落地路径被 ADR 0052 部分取代；
  A1 / L1 未落地、认证 SDK 暂停、存储加密仅调研；是否把签名 / 请求层试点升格为正式决策仍待评审（40122 已裁决，见文末追记）。
- **证据**：gitignored 的 `verification-artifacts/2026-12-19-round3/reports/`（`sdk-layout.md`、`sign-headers.md`、
  `request-layer-implementation.md`、`e2e-round3-web.md`、`e2e-round3-desktop.md`、`e2e-round3-mobile.md`、
  `e2e-round3-miniapp.md`、`crypto-prefixes.md`、`storage-crypto-summary.md`、`final-round3-summary.md`）。

### 2026-12-19 · 后续裁决（`40122`，Round3 追记）

- 所有者拍板：`40122`（当前客户端类型或端策略不允许访问）统一为 **capability-denied** —— 只拒绝本次请求、保留会话
  （不 refresh / 不重试 / 不 revoke / 不清态 / 不跳登录），与 miniapp / mobile-app 一致。Decision 3 的「待所有者裁决」由此关闭。
- admin 删除 legacy terminal override，新管线走 canonical capability（`onCapabilityDenied` 显示服务端文案）；旧回滚拦截器
  （`USE_LEGACY_INTERCEPTORS=true`）仍保留 40122 终态 + revoke 为回滚窗口，不回写 canonical 判定。
  详见 [ADR 0052](./0052-client-business-request-layer-and-business-group.md) Decision 3 追记与
  [认证台账](../plans/auth-module-audit-2026-12-15-ledger.md) §11。

### 2026-12-19 · Round4（四 SDK 落地；Status 仍为 `Proposed`）

- **用户批准并落地四个 SDK 包**：`@walnut/sign-sdk`（已有）、`@walnut/crypto-sdk`（无状态密码学机制）、`@walnut/storage-sdk`（记录 v2 / AAD / keyring / rotation + Web adapter）、`@walnut/auth-sdk`（会话状态机 + 端口注入）。包级规则、依赖方向与不变量见 [ADR 0053](./0053-client-sdk-four-packages-and-session-key-policies.md) 与 [SDK 目录组 README](https://github.com/walnut-admin/walnut-admin/blob/main/packages/platform-any/sdk/README.md)；落地记录见 `crypto-sdk-implementation.md`、`storage-sdk-implementation.md`、`auth-sdk-implementation.md`、`auth-sdk-miniapp-mobile.md`（gitignored）。
- **认证 / 会话编排按新形态落地，而非原 Decision 2 的 `auth-flow` 单包**：`auth-sdk` 在 Decision 1 的端口编排边界内实现了会话记录 / version / refresh 单飞 / 签名材料协调 / 清理 / step-up 事件，**不拥有**错误码表 / 重试预算 / revoke / `endSession`（这些留给 `@walnut/request`）；**不依赖** crypto / storage / request / sign。admin（含 desktop 渲染层，`allowedClientTypes:['admin-desktop']`）、miniapp、mobile-app 均已真实接入；`SessionPort` 结构镜像由 `@walnut/request` 定义。A1 的 `auth-flow` 路径按 [ADR 0052](./0052-client-business-request-layer-and-business-group.md) 已不再另起；A2 的「session」能力由 auth-sdk 承接，路由 / 恢复 / 守卫决策仍留端。
- **`@walnut/request` 三端真实接入**：admin `./axios`、mobile `./fetch`、miniapp `createBusinessRuntime` + axios 胶水；旧 admin / miniapp 拦截器仅作回滚窗口。详见 ADR 0052 的 Round4 追记与 [客户端 JSSDK 路线图](../roadmap/client-sdk.md)。
- **存储 / 加密 / 密钥 SDK 从「调研」进入实现**：Web vault 主密钥改为 non-extractable + 旧数据迁移（Phase A，已接 admin）；设备 RSA 私钥改为 non-extractable CryptoKey 新槽位（Phase B，新装默认、旧装一次性显式开关灰度，**默认不自动迁移**）；v1 wire / server / DB 未改。`storage-sdk` 的 miniapp / mobile adapter 已并入（`1d90e755`，合并 `6b8070bc`）：miniapp 记录 v2 + keyring + AAD + v1 双读迁移；mobile 原生 Keystore 保根 + 记录 v2 规范 AAD；**Round4 最终 HEAD 真实端已补**：miniapp DevTools（keyring 230 B / v1→v2 真实迁移；发现并修复 keyring `not found` 文案 bug `bfd5b2b0`）与 mobile AVD 重打 APK（v2 AAD 14/14 + 无明文）均 PASS；**真机**未做。
- **与 0051 的关系**：Decision 1 的「纯编排下沉、UI / 路由 / 传输 / 存储实现留端」与「不建通用认证框架」仍成立；Decision 2 的 `auth-flow` 单包与 A1 路径被 0052 / 0053 取代；Decision 3（40122）已裁决；Decision 5 的「不建风控 SDK」不变（签名 SDK 已单独落地）。**`Status` 仍为 `Proposed`**：Decision 4 的日志可观测线（L1+）仍未开工，Decision 1 中「auth-sdk 仅做纯编排、不接管协议」仍只是现行实现而非终局评审；`logging` / `logging-web` 尚未创建。
- **未做 / 未验证**：日志 L1+；RSA Phase B 旧装默认自动迁移与真实多标签 / 真实后端全链路 E2E；旧拦截器退役与 legacy A/B；miniapp / mobile **真机**（Round4 最终 HEAD 已补 DevTools / AVD 真实端 E2E：miniapp auth-wasm 1/1、capture 10/10、v1 12/12、signout 1×200；mobile 重打 APK 冷设备全链路 + 旧 APK 兼容 PASS；**非真机**，见台账 §13.6）；miniapp `40122` 真实 DevTools 注入 / TOTP `mfa_verify`；桌面跨端真实 CUA 未获授权（替代自动化真实跨端 17/17；`5dba86a7` 修复 device intent 审计；真实安装版完整登录回归仍为人工门禁）；mobile kid 轮换。不得把这些写成通过。
- **证据**：[ADR 0053](./0053-client-sdk-four-packages-and-session-key-policies.md) · [台账 §13](../plans/auth-module-audit-2026-12-15-ledger.md) · gitignored `verification-artifacts/2026-12-19-round3/reports/`（`crypto-sdk-implementation.md`、`storage-sdk-implementation.md`、`auth-sdk-implementation.md`、`auth-sdk-miniapp-mobile.md`、`web-rsa-nonextractable.md`、`real-boundary-integration.md`、`qr-album-e2e.md`、`e2e-round4-miniapp.md`、`e2e-round4-mobile.md`、`final-round4-summary.md`）。

### 2026-12-19 · Round5（四 SDK 审计 / 打包 / 错误码 / RSA；Status 仍为 `Proposed`）

- **四 SDK 独立审计与修复**：sign / crypto 无 P0/P1；storage P0-1（mobile AAD 失败清空全部）与 P1-1/2（admin 坏值 blocking、miniapp 空 keyring 覆盖）已修；auth P1-1~4 + 高优 P2 已修；**auth P1-5 已落地**（`5d16f00f`：`@walnut/request/refresh-policy`；auth-sdk 只留一次 issue + merge + version / stale / 单飞 / 清理 / 事件 / signMaterial 机制）。另完成四包 tsdown 打包一致化（ESM / CJS / `.d.ts` / IIFE / 混淆单行 `.min.js` / `verify-bundle`；version 0.2.8；`ec1c561e`）、storage Web adapter 迁出至 `@walnut/client`（`af240b4d`）、85 码错误码矩阵（`f276dbf4`）、RSA 去旧装 + 四端覆盖矩阵（`479026ec`）与媒体落页。摘要见 [Round5 四 SDK 独立审计](/content/shared/sign)。
- **对本 ADR Decision 的影响**：Decision 1 的「纯编排下沉、UI / 路由 / 传输 / 存储实现留端」与「不建通用认证框架」仍成立；Decision 2 的 `auth-flow` 路径由 ADR 0052 / 0053 取代；Decision 3（40122）已裁决；Decision 5 的「不建风控 SDK」不变（签名 SDK 已落地）。**auth-sdk 现已只做纯编排机制**：错误码 / 重试 / 失败清态迁 `@walnut/request/refresh-policy`（`5d16f00f`）；`restore()` 保留为机制、无生产调用；`SessionEndReason` 词表仍手抄、A7 跨实例锁只串行不去重仍是残余（见 [审计摘要](/content/shared/sign)）。
- **未做 / 未验证**：日志 L1+；真机、旧 v0.2.8 APK → 新桥接完整升级 E2E、miniapp 录屏、旧拦截器退役；RSA 新装唯一路径真实多标签 + 真实后端 E2E；**R1 已落地**（`2d0f8b16`：三个握手 / 公钥端点收窄 Web / Desktop + 非 AuthFlow Public 声明端 enforce），**R1b 候选** `/auth/keys`、`/shared/ali/sts`，**R2–R4** 见 [四端覆盖矩阵](/content/shared/sign)；锁屏 `@DecryptRequest` 不盲目收窄；`x-client-type` 仍是自报。
- **证据**：`verification-artifacts/2026-12-19-round5/reports/`（`sdk-audit-*.md`、`*-audit-fixes.md`、`auth-layer-complete.md`、`rsa-r1-client-type.md`、`sdk-build-consistency.md`、`sdk-layering.md`、`error-code-matrix.md`、`rsa-four-end-coverage.md`、`final-round5-summary.md`；gitignored）· [台账 §14](../plans/auth-module-audit-2026-12-15-ledger.md) · [ADR 0053](./0053-client-sdk-four-packages-and-session-key-policies.md)。

### 2026-12-19 · Round6（native RSA / exportKey / auth P2 / storage 加固；Status 仍为 `Proposed`）

- **auth-sdk（只机制，边界不变）**：A7 跨实例 refresh 共享新增可选 `RefreshSharePort`（admin 以同源 `BroadcastChannel` 纯内存实现，不落盘 AT）；`restore()` 连同 `RestoreOptions` / `SessionRestoreResult` / `canRestore` 等**移出 SDK**（三端恢复各归端）；`SessionEndReason` 唯一真源迁 `@walnut/contract`（pure type）；refresh 增 `timeoutMs` / `signal`（三端默认 15s）；signMaterial persist 串行 + clear 失败 best-effort。auth-sdk **仍不拥有**错误码表 / 重试 / 失败清态 / revoke / `endSession`（在 `@walnut/request`）。单测 **8 files / 77**。
- **sign-sdk**：`exportKey` 通用 helper（`generateExportKey` / `isExportKey` / `deriveExportKeySubkey`，无 OPAQUE 特化；CSPRNG fail-closed）；旧 `session-key.ts` / `sessionExportKey` / `sessionDataKey` 口径移除。单测 **7 files / 78**。详见 [Auth 路线图 §2.9](../roadmap/auth.md)。
- **crypto-sdk**：新增 `RsaProvider`（WebCrypto 优先）+ 可选子路径 `@walnut/crypto-sdk/rsa-purejs`（`node-rsa@2.1.0` 纯 JS 兜底；WebCrypto 操作失败不降级）；主入口 / 主 IIFE 不加载 node-rsa。单测 **7 files / 91**。
- **storage-sdk / client**：`.bak` last-known-good 自动恢复 + `.anchor` 单调检测（本地一致性，不宣称 anti-rollback 安全边界）；`sealRecordSync` / `openRecordSync` 泛化到同步记录层（miniapp 注入纯 JS AES）；`clearMemory` / `retire` 零化 raw key best-effort；miniapp 30 天 rotate → reencryptAll → retire；Web `rotate({ retireOldKeys: true })` / `retireOldKeys()` / `closeStorageVault()`。storage-sdk **4 / 52**、client **22 / 130**。
- **native 四端 browser-only**：miniapp / mobile 登录后设备 RSA + PoP + `/aes-key` + 浏览器式 HMAC；旧 native `signKey` 退役（40112 / `/sign/miniapp/key` 40122）；`exportKey` 与 `sessionKey` 分离（前者客户端加密根、后者签名根）见 [Round6 实现摘要](/content/shared/sign) §2–§3。
- **对本 ADR Decision 的影响**：Decision 1 的「纯编排下沉、UI / 路由 / 传输 / 存储实现留端」与「不建通用认证框架」仍成立；Decision 4 的日志 L1+ 仍未开工；Decision 5 的「不建风控 SDK」不变。**`Status` 仍为 `Proposed`**。
- **未做 / 未验证**：日志 L1+；真实 DevTools / 真机 / 真实浏览器多标签 refresh E2E；旧 v0.2.8 APK 已在 AVD 做升级 E2E（升级后需重验 TOTP、CAP 未覆盖、未在最终 HEAD 重打重跑）；旧拦截器退役与 legacy A/B；miniapp 字段加密 v1 未接；mobile 真 Keystore RSA 未做。
- **证据**：gitignored `verification-artifacts/2026-12-19-round6/reports/`（`auth-p2-refresh.md`、`export-key-unified.md`、`rsa-provider-impl.md`、`native-miniapp-rsa.md`、`native-mobile-rsa.md`、`native-server-browser.md`、`storage-hardening.md`、`storage-upgrade-e2e.md`、`final-round6-summary.md`）· [台账 §15](../plans/auth-module-audit-2026-12-15-ledger.md) · [Round6 实现摘要](/content/shared/sign)。
- **2026-12-20 · Round7 追记（Sign v2 / ticket / 响应签名 / R2-B；`Status` 仍为 `Proposed`）**：四 SDK 边界继续成立 —— v2 只新增 canonical / 信封 / **HKDF purpose + epoch** 派生（`sign-sdk`），响应验签与 ticket 编排在 `@walnut/request`（business），设备 RSA / `aesKey` 信封复用 crypto-sdk，`sessionKey`（签名根）/ `exportKey`（客户端加密根）分离不变；**未新增 SDK 包、未改分层**。旧 native `signKey` 由 Round7 彻底删除（`/security/sign/miniapp/key` 40400；旧拦截器 / `USE_LEGACY_INTERCEPTORS` / `LEGACY_TERMINAL_*` / `SIGN_CREDENTIALS` 移除）。日志 L1+ 仍未开工。详见 [Round7 实现摘要](/content/shared/sign)。

### 2026-12-22 · Sentry 移除与自建错误监控路线（`Status` 仍为 `Proposed`）

- **用户裁决**：不使用云端 Sentry，也不自部署（2C4G 资源带不动）；错误监控改为自建轻量方案。仓库内 Sentry 集成已彻底移除：
  `@sentry/vue` / `@sentry/replay` / `@sentry/vite-plugin` 依赖，`apps/admin/src/App/src/scripts/sentry.ts` 与 bootstrap 步骤，
  `useAppEnvSentry`，`VITE_BUILD_SENTRY*` env schema，vite-config 的 Sentry 插件与 `vendor-replay` 分包，admin 构建的
  sourcemap 开关，相关测试 / 旧文档页 / pnpm catalog 与 lockfile；admin 构建固定 `sourcemap: false`，公开产物 0 `.map`。
  `apps/admin/env-encrypted/.env.production`、`.env.stage` 的 Sentry 键已移除（保留原有密钥，可用既有 `.env.keys` 解密验证）。
- **路线**：新页 [轻量错误监控路线图](../roadmap/error-monitoring.md) 承接 Sentry 的异常 / 告警诉求（自建捕获、ingest、
  聚合、脱敏、采样、webhook、保留、2C4G 预算与 E0–E4 分期）；不做 Replay / Tracing / RUM，这些仍在日志 SDK 的登记项。
  [日志与可观测 SDK 路线图](../roadmap/logging-sdk.md) 的 L1 收敛为「凭证日志门禁 + 脱敏基线」，不再包含 Sentry 隐私收紧；
  日志 SDK 仍未开工，`logging` 候选包未创建。
- **证据**：`verification-artifacts/round17/sentry-removal/report.md`（gitignored；含移除清单、grep 残留、types / test / build / format 读数）。

## Related

- [ADR 0001 包命名](./0001-package-naming.md) — 候选包名不使用 `core` / `shared`
- [ADR 0035 platform-any 纯度准入](./0035-platform-any-purity-admission.md) — 下沉代码的纯度门槛
- [ADR 0037 组件下沉判据](./0037-component-sinking-criteria.md) — 通用性 / 可参数化 / 真实消费
- [ADR 0041 `@walnut/http` 上收](./0041-http-uplift-to-platform-any.md) — HTTP 机制层已共享，认证策略不在其中
- [ADR 0039 多端客户端选型](./0039-multi-end-client-selection.md) — 四端形态与 desktop 复用 admin 渲染层
- [四端客户端 JSSDK 路线图](../roadmap/client-sdk.md) — A / L / S 三条线的阶段与不做清单
- [日志与可观测 SDK 路线图](../roadmap/logging-sdk.md) — 现状、行业参考、L0–L6 与隐私基线
- [轻量错误监控路线图](../roadmap/error-monitoring.md) — Sentry 移除后的自建错误监控方向（E0–E4）
- [权限与认证（Auth）路线图](../roadmap/auth.md) — §2.8 客户端认证编排 SDK（C0–C4）
- [ADR 0052 客户端业务请求层与 business 目录组](./0052-client-business-request-layer-and-business-group.md) — 部分取代本 ADR Decision 1 / 2 的落地路径
- [ADR 0053 客户端 SDK 四包落地](./0053-client-sdk-four-packages-and-session-key-policies.md) — 四包落地、40122 / 同端替换与密钥迁移的现行策略
- [存储 / 加密 / 密钥 SDK 计划](/content/shared/sign) · [行业调研](/content/shared/sign) — 相邻低层 SDK 的先调研后实施
