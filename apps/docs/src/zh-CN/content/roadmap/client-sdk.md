# 四端客户端 JSSDK 路线图（认证编排 / 日志可观测 / 签名与风控边界）

> **定位**：回答「四端技术栈不同，哪些客户端逻辑可以下沉到 `packages`、哪些不能、先后怎么排」。
> 它是 [路线图总览](./index.md) 的共享层子路线图：**认证编排**的详细阶段挂在 [Auth 路线图](./auth.md)，
> **日志与错误上报**的详细阶段单独成页 [日志与可观测 SDK 路线图](./logging-sdk.md)；本页只做总体边界、
> 包分层、跨模块顺序与「不做清单」。
>
> **状态**：**调研完成（2026-12-18），未开工**。A0（认证编排可行性）与 L0（日志行业调研）已完成；
> A1 起的实现批次与 L1 起的日志批次都还是「计划 / 登记」，没有改业务源码。本文所有「计划」不代表已排期。
>
> **2026-12-19 更新**：签名 SDK 试点已落地并随 Round2 集成并入 `main`（未 push）—— 新增 `@walnut/sign-sdk`，mobile-app / miniapp 的 native 会话签名与
> admin 的纯签名原语改为消费 SDK（构建 / 文档 / 测试见 [请求签名 SDK](../shared/sign-sdk.md) 与
> [ADR 0051](../adr/0051-client-sdk-auth-and-logging-boundaries.md) 的 Implementation Progress）；A1 起的认证批次与 L1 起的日志批次仍未开工。
>
> **Round2 发现（2026-12-19，已记录）**：① **CORS 头契约**——`RequestHeaders` 成为签名头唯一真源（`SIGN_MODE` /
> `SIGN_KEY_ID`），CORS `allowHeader` 由 `Object.values(RequestHeaders)` 自动派生；新增签名头必须先进契约，否则
> 移动端原生预检会被浏览器拒；重建 contract + server dist 后 Android stock 真机预检 / MFA / profile 全链路通过
> （`cors-sign-headers-round2.md`）。② **日志敏感泄露**——mobile debug 构建的 Capacitor 桥 `methodData` 会打印
> session JWT / RT / signKey，F4 以 `loggingBehavior:'none'` 关闭（不是日志 SDK，见 [logging-sdk](./logging-sdk.md) §0.2）。
> ③ **mobile step-up**——`trusted=false` 的 TOTP 会话轮换 AT 仍 `mfaVerified=false`（设备信任语义）；客户端以按
> `sid` + AT `exp` 的本地 step-up 标记（`apps/mobile-app/src/session/mfa-step-up.ts`）做 UX fail-closed 放行，
> 服务端 `AUTH:MFA:VERIFIED` 缓存 / MFA Guard 仍是安全权威。这只说明认证编排的端内差异，不改变 A1 尚未开工与
> 「40122 先裁决」的结论；见 `mobile-defects-round2.md` §9、`qr-trust-round2.md`。
>
> **证据口径**：现状与代码证据来自 2026-12-18 的 `main` @ `72986db6` 快照；调研全文（含逐文件证据、
> 接口草案、风险 / 测试 / ROI）在 gitignored 的夜间留痕目录，不随仓库发布；本页是可长期维护的结论。

## 0. 先读：四端不等于四份认证代码

- **四端是四个载体**（`admin-web` / `admin-desktop` / `miniapp` / `mobile-app`），但**只有三份前端认证代码**：
  `apps/admin` 与 `apps/desktop` 共用同一份 admin 渲染产物；desktop 的认证相关增量在主进程（设备密钥、
  loopback 反代、深链、原生确认）与 loopback 的 `x-client-type` 纠正。**不要为 desktop 复制一套认证实现**。
- **共享下沉的判据**沿用 [ADR 0037](../adr/0037-component-sinking-criteria.md)（通用性 / 可参数化 / 真实消费）
  与 [ADR 0035](../adr/0035-platform-any-purity-admission.md)（platform-any 必须零平台专有 API）；
  认证域额外两条硬门槛：**跨端安全语义已对齐**、**可独立回滚**。
- **路由获取 / 构造不下沉**：vue-router 动态路由、构建期 page registry、`wx.reLaunch`、静态 hash 路由表
  是三种不同运行时；可下沉的只有「认证边界决策」的纯函数。
- **UI 不进入共享层**：不建弹窗 / toast / 导航 port 给共享包调用；共享层只返回决策与事件，由宿主执行。
- **不做「大而全 auth-core」**：包名、分层都以「内容」命名（[ADR 0001](../adr/0001-package-naming.md) 反对
  `core` / `shared` 这类空泛名）；建议候选包名 `auth-flow`（落地时再注册 scope）。

## 1. 现状与关键发现（2026-12-18）

| 面                        | 现状（有代码证据）                                                                                                                                                                                                                                                           | 结论                                                                                                                                                          |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 认证 / 刷新 / 重试 / 守卫 | admin（含 desktop 渲染层）、miniapp、mobile-app 各自实现「错误码分类 → 刷新 / 重签 / 清态 / 跳转」；三套常量与三套 `if` 顺序，语义高度相似；admin 的 `authRetry` 已是「纯函数 + 依赖注入」的正面样板                                                                         | **可下沉**：错误语义、重试规划、守卫决策、刷新单飞；**不可**：拦截器、传输、存储、路由、UI                                                                    |
| 账户 / 会话安全语义       | **已发现漂移**：`@walnut/client/auth-error.ts` 与 admin 把 `40122` 当会话终态（清态 + 撤 RT）；miniapp / mobile-app 明确把 `40122` 当「能力拒绝、保留会话」                                                                                                                  | **先裁决再抽表**：否则把漂移固化进共享包；详见 [Auth 路线图](./auth.md) §2.8 / §5                                                                             |
| 启动恢复 / 守卫           | admin 有纯恢复决策（跨标签页 sessionKey + refresh）；miniapp 是 page registry + onShow + 重定向循环保护；mobile 是静态路由 + realm 能力门控                                                                                                                                  | 只共享「登录边界判断」；动态路由 / 权限投影 / 锁屏 / MFA 留宿主                                                                                               |
| 日志 / 错误上报           | Web：可选 Sentry（异常 / tracing / replay）；开发态 `unplugin-turbo-console` 只增强 console、**不落盘**；验收脚本的 Playwright `console` 采集只写测试日志；客户端无统一日志、无落盘、无采集端点。miniapp / mobile-app 几乎无日志与全局错误捕获；desktop 主进程仅 `console.*` | **另一条更高优先级线**：先收紧现有 Sentry 的 v11 数据采集面，再建统一日志核心、Web 采集与薄 ingest；详见 [日志与可观测 SDK 路线图](./logging-sdk.md)          |
| 请求签名 / 风控           | 2026-12-19 起已有 `@walnut/sign-sdk` 试点（native 会话签名 + admin 单 / 双因子纯签名原语，消费 `@walnut/utils/sign-raw` 与 `RequestHeaders`）；CAP / device / 密钥生命周期 / 拦截器仍在各端；服务端 CAP / Device / Sign / Risk 守卫与 Policy Center 不变；仍无「风控 SDK」包 | **签名已部分下沉**（canonical 组装 + HMAC + 协议头，见 §3.3）；**不造风控 SDK**：风控判定仍在服务端，客户端只做信号与挑战求解；签名头改 `RequestHeaders` 契约 |

**一句话**：可下沉的是「**纯决策与端口编排**」，不是「认证整套」；而当前最值得先做的，是**统一错误语义**与**日志隐私 / 可观测补齐**，不是重写认证框架。

## 2. 建议包分层（候选，未创建）

| 包 / 位置                                                               | 内容                                                                                                                                                | 约束                                                                                                                       |
| ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| platform-any 候选目录 `auth-flow`（候选包名 `auth-flow`，未创建）       | `errors`（错误语义表）、`retry`（每类最多一次的重试规划）、`guard`（登录边界决策）、`session`（刷新单飞 / 会话版本，A2）、`events`（认证事件订阅）  | 纯 TS；只依赖 `@walnut/contract`；不依赖 `@walnut/http` / `@walnut/client` / Vue / axios / wx；单包 + 子路径，不拆一串小包 |
| platform-any 候选目录 `logging`（候选包名 `logging`，未创建）           | 事件 schema、脱敏、采样 / 去重、批量 / 队列 / 重试、`beforeSend`、ports（transport / buffer / clock）                                               | 纯 TS；不依赖 DOM / Vue / Node / wx / 某个第三方 SDK；不依赖 auth-flow                                                     |
| platform-web 候选目录 `logging`（候选包名 `logging-web`，后置，未创建） | Web / Desktop renderer / Mobile WebView 的全局错误、生命周期 flush、fetch / beacon 传输、IndexedDB 缓冲、可选 Web Vitals                            | 等 Web 适配稳定、出现第二个真实消费者后再升包；MVP 可先放 app 内薄适配，不进 `@walnut/client` 主包                         |
| 既有 `@walnut/http`                                                     | 实例 + 拦截器接缝 + 信封解包                                                                                                                        | **不把认证策略 / 日志写进 `@walnut/http`**；由宿主把 auth-flow 决策 / 日志钩子接进拦截器                                   |
| 既有 `@walnut/client`                                                   | 浏览器 / Vue 工具；`auth/opaque`、`auth/password`、`auth-error` 等                                                                                  | miniapp 不可依赖（platform-web）；`auth-error` 的 40122 口径待裁决                                                         |
| 既有 `@walnut/utils` / `@walnut/contract`                               | 纯函数（`sign-raw`、`http-envelope` 等） / 错误码与路由契约                                                                                         | 不把领域编排塞进 `@walnut/utils`；契约仍是唯一前后端真源                                                                   |
| 端内适配                                                                | miniapp 端内 `logging` 目录（wx，候选）、mobile-app 端内 `logging` 目录（候选）、`apps/desktop/src/main`（Node 日志）、`apps/admin` 的 Web 日志适配 | 平台能力（WASM、wx API、Keystore、Electron）留端                                                                           |

**依赖方向**：`contract → auth-flow / logging（platform-any）→ 各端`。auth-flow 只发认证事件（枚举 + reason，**无凭据**）；logging 订阅它并上传；**auth-flow 不依赖 logging**。

**包落地检查**（实现时做，本次不做）：workspace 自动纳入、`walnut` 元数据与 turbo tags、类型 / 单测脚本、boundaries 门禁、release 归属；**不改 catalog / lockfile**。

## 3. 阶段总览（两条主线 + 一条边界线）

### 3.1 Track A · 认证编排（详见 [Auth 路线图](./auth.md) §2.8）

| 批次   | 目标                                                                                              | 状态                           | 依赖 / 备注                                                                                                                      |
| ------ | ------------------------------------------------------------------------------------------------- | ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| **A0** | 四端现状矩阵、可下沉边界、包分层与接口草案、风险 / 测试 / ROI、ADR 草案                           | **已完成（2026-12-18，调研）** | 未改业务代码；见本页与 Auth 路线图                                                                                               |
| **A1** | `auth-flow`（候选包名）的 `errors` + `retry`；admin / miniapp / mobile 三端接线；跨端决策矩阵测试 | **计划（P1，MVP）**            | **前置**：40122 语义裁决；包名 / 位置拍板；[ADR 0051](../adr/0051-client-sdk-auth-and-logging-boundaries.md)（`Proposed`）已登记 |
| **A2** | `guard` 认证边界决策 + `session` 刷新单飞 / 版本协调                                              | **计划（P1/P2）**              | A1 落地后；先一端试点；admin 可后接或不接                                                                                        |
| **A3** | OPAQUE 登录多步协议编排（ports；不做加密实现）                                                    | **登记**                       | 触发：A1/A2 稳定后重复成本仍高，或新端 / 新流程出现                                                                              |
| **A4** | 认证事件接入日志 SDK（不含凭据），用于排障 / 4012x 观察                                           | **计划（与日志 L2/L3 同步）**  | 依赖 logging 事件 schema；不建通用事件总线                                                                                       |

**MVP（A1）范围**：只做错误语义分类 + 重试规划与三端接线；**不改**传输、拦截器结构、UI、存储；不包含 CAP 重试（admin 处理方式不同）、40109 自愈流程、MFA 跳转、OPAQUE。验收：跨端同一 code → 同一语义；决策矩阵 / parity 测试；三端既有 auth 测试全绿；admin 的 40122 变化单独测试；`boundaries` 绿。

**明确不做（长期）**：全量 `AuthClient` 框架、拦截器通用化、transport / storage 抽象统一、路由对象 / 动态路由下沉、UI port、通用事件总线、**风控** SDK（签名已单独以 `@walnut/sign-sdk` 试点收口，见 §3.3）。

### 3.2 Track L · 日志与可观测（详见 [日志与可观测 SDK 路线图](./logging-sdk.md)）

| 批次   | 目标                                                                                                  | 状态                           | 备注                                            |
| ------ | ----------------------------------------------------------------------------------------------------- | ------------------------------ | ----------------------------------------------- |
| **L0** | 四端日志盘点、行业调研、方案与隐私基线、阶段计划                                                      | **已完成（2026-12-18，调研）** | 本页与 [日志路线图](./logging-sdk.md)           |
| **L1** | Sentry v11 隐私收紧（`dataCollection` / `beforeSend` / Replay 敏感区 / 开关语义）+ 客户端凭证日志门禁 | **计划（P0，优先小 PR）**      | 现有 Sentry 已在 stage/prod 启用；见日志路线图  |
| **L2** | `logging`（候选包名）纯核心 + Web 采集（全局错误 / 认证关键事件 / 关键网络失败）+ 本地缓冲            | **计划（P0）**                 | 先 Web；Desktop renderer 共用                   |
| **L3** | 服务端 `client-logs` ingest、校验 / 限流 / 二次脱敏 / 保留 / 查询；`requestId` 关联                   | **计划（P0）**                 | 与现有 winston 体系衔接；DB 迁移如涉及另批      |
| **L4** | Miniapp / Mobile / Desktop main 适配；平台实时日志作为补充 sink                                       | **计划（P1）**                 | 小程序包体预算、真机门禁；先全局错误 + 关键事件 |
| **L5** | 看板 / 告警 / 采样调优 / 隐私复核 / 用户反馈日志包                                                    | **计划（P1/P2）**              | 运营闭环                                        |
| **L6** | RUM / Web Vitals、sourcemap CI、Replay 扩大、OTel、原生崩溃桥、风控行为信号                           | **登记**                       | 触发 + 隐私评审后再立项                         |

**总顺序建议**：L1（隐私止血）与 A1（认证语义对齐）可并行，都是小批次；随后 L2 → L3 打通 Web 日志闭环；A2 与 L4 按人力排；A3 / L6 登记。

### 3.3 Track S · 请求签名与风控模块（边界线）

- **2026-12-19 试点落地 `@walnut/sign-sdk` 并随 Round2 集成**：触发条件「同一签名通道被 2+ 客户端复用且 header 组装高度重复」已成立（native 通道在 miniapp / mobile-app 各一份，admin 也有独立 HKDF/HMAC 链路）。试点只收口「签名原文规范化 + HMAC-SHA256（WebCrypto / 纯 JS 回退）+ 协议头 + 可插拔 keyProvider/signer」；`@walnut/utils/sign-raw` 仍是 wire 同源最底层，密钥生命周期 / 加密 / 拦截器仍在各端。**不建风控 SDK**；`X-Sign-Mode` / `X-Sign-Key-Id` 已进 `RequestHeaders`，CORS allowlist 自动带出。tsdown 产出 ESM / CJS / `.d.ts` / 单文件 IIFE，javascript-obfuscator 后处理单行 `.min.js`；集成后 Android stock 真机与三端单测 / 构建通过（`sign-sdk-round2.md`、`cors-sign-headers-round2.md`）。
- **不做独立「风控模块 SDK」**：CAP / 设备指纹 / signKey / 服务端 Risk 守卫与 Policy Center 已在；风控的可信判定在服务端，客户端只是信号与挑战求解。行业共识（OWASP）是指纹「是信号不是身份」、可伪造 / 会漂移，不能作为在线封禁唯一依据；CAPTCHA 是最后手段，token 必须服务端校验。
- **可以做的**：把风控 / 认证的**结果事件**（如能力拒绝、CAP 挑战失败、4012x）接入日志（不含凭据）用于观察；签名 / 风控策略继续由服务端 Policy Center 与既有守卫承担。
- **触发条件**：同一签名通道被 2+ 客户端复用且 header 组装高度重复 → 评估仅含 canonical 组装与策略的 `request-sign` 候选包；出现真实的行为风控需求且隐私评审通过 → 评估信号采集，先登记。

## 4. 暂缓与触发条件

| 项                                 | 处置                    | 触发条件 / 说明                                                                                                |
| ---------------------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------- |
| 全量 auth-core / 通用认证框架重写  | **不做（或长期登记）**  | 出现新端 / 新登录协议且现有包化边界无法承接，或现有三端重复成本被证明高于抽象成本；不是本轮方向                |
| 通用事件总线包                     | **不做**                | 3 个消费点用 typed callback / 端口即可；日志 SDK 订阅 auth 事件不反向依赖                                      |
| 路由对象 / 动态路由 / 守卫整链下沉 | **不做**                | 各端运行时不同；只能共享认证边界纯决策；动态路由 / 权限 / 锁屏 / MFA 留宿主                                    |
| OPAQUE 全流程编排（A3）            | **登记**                | A1/A2 稳定后仍重复显著，或新端 / 新流程出现；加密 / WASM 资产留端                                              |
| 请求签名 SDK                       | **2026-12-19 试点落地** | 触发条件成立：native 会话签名与 admin 签名原语已收口到 `@walnut/sign-sdk`；见 ADR 0051 Implementation Progress |
| 风控模块 SDK                       | **登记（不立项）**      | 行为风控需求 + 隐私评审通过；客户端只是信号，判定仍在服务端                                                    |
| 全量 transport / storage 抽象      | **不做**                | `@walnut/http` 已给机制层；fetch / axios / wx / Keystore 差异真实；只为统一而统一会造出低价值大框架            |
| Session Replay / 全量行为埋点扩大  | **暂缓**                | 先完成 L1 隐私审计（含现有 Sentry Replay 的 mask / 采样）；无明确排障需求不做                                  |
| 用户反馈附带本地日志包             | **登记**                | 有用户反馈渠道与隐私流程后；参考本地优先 + 触发式上报思路                                                      |
| 日志平台 / 看板采购                | **暂缓**                | 先自建薄 ingest + 现有 Sentry；数据量或运营需求证明不足时再评估                                                |

## 5. 未决决策（需 lead / 所有者拍板）

1. **40122 终态语义**（admin 当终态清会话并撤 RT；miniapp / mobile 当能力拒绝保留会话）：建议统一为「能力拒绝、保留会话」，admin 单独改并补 e2e；裁决前 A1 不开工。
2. **包名 / 位置**：建议候选包名 `auth-flow`（`platform-any`，单包 + 子路径）；`logging` 同理。避开 ADR 0001 反对的 `core` / `shared`；确定后再注册 scope 与完整包名。
3. **ADR 0051**：已以 [ADR 0051](../adr/0051-client-sdk-auth-and-logging-boundaries.md)（`Proposed`，覆盖认证编排与日志可观测两条线）登记边界；**2026-12-19 签名 SDK 试点已实现（Part 修订 Decision 5）；A1 / L1 均未开工**。
4. **A1 / L1 排期与 owner**：建议两者并行：L1 是隐私止血小 PR；A1 是认证语义对齐 MVP。两条线都不应对业务做「大改」。
5. **日志采集边界**：是否采集假名化 `userHash` / `sessionHash` / `deviceHash`、匿名登录前事件、保留期与删除、隐私声明 / 同意；建议默认最小化 + 法务确认（详见日志路线图 §7）。
6. **Sentry Replay / Tracing 保留**：现有 `tracesSampleRate: 1.0`、Replay 10% / 错误 100% 的成本与合规需 owner 复核；若不能证明安全，先关闭或大幅采样。
7. **A2 刷新协调器是否必须三端统一**：建议不必须；先 miniapp / mobile 试点，admin 可后接或不接。
8. **A3 / 签名 / 风控是否立项**：签名 SDK 已按用户要求试点落地（ADR 0051 仍 Proposed，是否升格为正式决策待评审）；A3 仍登记；风控 SDK 仍不立项。

## 6. 与其他文档的关系

- **共享大纲**：[路线图总览](./index.md)。
- **认证模块**：[权限与认证（Auth）路线图](./auth.md)（§2.8 客户端认证编排 SDK）。
- **日志**：[日志与可观测 SDK 路线图](./logging-sdk.md)（收集 / 整理 / 脱敏 / 上传与四端适配）。
- **各端**：[浏览器端](./admin-web.md) ｜ [桌面端](./desktop.md) ｜ [移动端](./mobile-app.md) ｜ [小程序](./miniapp.md)。
- **判据 / 决策**：[ADR 0001 包命名](../adr/0001-package-naming.md) ｜
  [ADR 0035 platform-any 纯度](../adr/0035-platform-any-purity-admission.md) ｜
  [ADR 0037 组件下沉判据](../adr/0037-component-sinking-criteria.md) ｜
  [ADR 0041 HTTP 上收](../adr/0041-http-uplift-to-platform-any.md) ｜
  [ADR 0039 多端选型](../adr/0039-multi-end-client-selection.md) ｜
  [ADR 0051 客户端 SDK 下沉边界](../adr/0051-client-sdk-auth-and-logging-boundaries.md)。
- **相关计划**：[Auth 全链路交付路线图](../plans/auth-full-chain-delivery-roadmap.md)、
  [最终收口计划](../plans/auth-permission-audit-final-closure-plan.md)。
- **证据留痕**：2026-12-18 夜间 task-7（可行性报告与行业调研在 gitignored 的 `verification-artifacts/`，不入库）；
  Round2 的签名 SDK / CORS / mobile step-up 证据见同目录 `reports/sign-sdk-round2.md`、`cors-sign-headers-round2.md`、
  `mobile-defects-round2.md`、`qr-trust-round2.md`。
