---
docType: roadmap
owner: lead
---

# 浏览器端（admin-web）路线图

> **当前事实**：请求签 v3-only（已认证 `sk1-` / 未登录与 MFA-pending `pk1-` 的 v3-pre；无版本模式、无 v2 回退，40129 reserved）；响应签 v3-only（`resp-v3`、恒发 `X-Response-Sign-Version: 3` + `X-Nonce`；`auth.response-sign.runtime` 1.5.0 只有 `errorShell` / `anonymous` / `signFree` / `extraPaths`）；设备身份 SDK 三端收编；错误码表现层 `@walnut/error-presentation` 已接三端（40117 CAP 回退、40118 锁屏、40102 原因、40606/40607 设备页、40114/15 落点）。详见 [签名与加密体系](/content/shared/sign)、[SDK 消费矩阵](/content/shared/sdk-consumption) 与 [路线图总览](./index)。

> **定位**：`apps/admin` 浏览器 SPA 的载体路线图。它是管理员与普通用户共用的 Web 入口（2026-12-16
> 起承载 `admin + app` 双 realm），不是 C 端独立站点。共享前置、realm 与 clientType 的口径见
> [路线图总览](./index.md)；Auth 内核与批次见 [Auth 路线图](./auth.md)。
>
> **状态**：进行中（2026-12-16 最终同步）。登录面（账号密码 / 短信 / 邮箱 / 扫码 / OAuth / 桌面一键登录）与 R1 生产化
> 已在本地分支落地（未 push）；策略 / 会话 / MFA 管理 UI 也已由 2026-12-15 夜间审计补齐（`/system/auth-policy`、`/me/tabs/security/tab3`、`tab2`）；
> **双 realm、能力驱动登录、app 自助页、统一 OPAQUE 与策略页新字段已实现**（本地分支已分多批提交，未 push；实现批次 `55c65056..cef6ef77`，其后含清理与文档提交，详见 git log）；
> C 端独立 Web 站点明确暂不做（app 用户复用 admin-web）。K7a / K7b / K7c 已完成（K7c 自动化）；miniapp / mobile-app
> 作为 admin / app 会话确认端。
>
> **一句话判断**：admin-web 的「双域登录 + 会话 + 扫码登录 + app 自助（含身份 / MFA / 资料）+ Policy Center + 桌面诊断」
> 工程已闭环（三端手工闭环已有 Web 实际证据）；接下来以真机 / 人工证据、运营观察（30 天观察 / 告警接线）与
> 最终验证为主，并守住「一个载体一份客户端」。

## 0. 定位与边界

- **一个载体一份客户端**：`@walnut/admin` 是 admin-web 的唯一客户端；桌面壳加载同一份构建产物，
  不为桌面复制业务面。
- **账号域双域（2026-12-16 实现）**：admin-web 同时承载 `admin` 与 `app` 账号；realm 由账号决定，
  登录页不选 realm；管理面 API 仍保持 admin-only，app 用户进入 `AppSelfService` 自助页与 realm 隔离菜单。
- **不建独立 app Web 站点**：app 用户复用 admin-web 同一构建与安全机制（ADR 0043）；C 端独立
  Web 产品入口如立项另评，不改造为第二套客户端。
- **扫码登录是 admin-web 的登录面**：二维码由 admin-web 创建、轮询、兑换；确认动作由已登录的
  确认端按中立票 + 严格同域矩阵完成（admin 会话确认 admin 票 / app 会话确认 app 票；桌面壳 /
  mobile-app / miniapp）。admin 产物内的确认页在桌面壳加载时复用，并按票的 realm 展示；移动端另有原生确认页。

## 1. 现状基线（代码证据）

| 能力         | 现状                                                                                                                                                                                                                                                                                                                                                                                              | 主要证据                                                                                                                                                                                                                |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 框架与形态   | Vue 3 + Vite 8 + Naive UI，浏览器 SPA，默认端口 3100                                                                                                                                                                                                                                                                                                                                              | `apps/admin`                                                                                                                                                                                                            |
| 登录 tab     | 账号密码（统一 OPAQUE：userName / 已验证邮箱 / 手机号）、短信 OTP、邮箱 OTP、扫码等 tab；按统一 `GET /auth/capabilities` 挑选可用 tab（失败回落公开设置），保留独立表单；忘记口令 / OAuth / 密码强度检查随能力与策略显隐                                                                                                                                                                          | `apps/admin/src/views/auth/src/index.vue`、`apps/admin/src/api/auth/opaque.ts`、`apps/admin/src/utils/auth/password.ts`                                                                                                 |
| 自助 / 双域  | app 用户登录进入 `AppSelfService`（账号资料含 age / 身份绑定 / OAuth 列表解绑 / MFA 卡片 / 会话撤销 / 偏好 / 退出 / OPAQUE 口令卡）；header 用户中心 `Me → AppSelfService → hidden`；`PATCH /system/user/preference` 双域；管理面 API 仍 admin-only；`/system/auth-policy` 可编辑 `allowed_login_channels` / `require_mfa_setup`；`/desktop/diagnostics` 只读诊断页（loopback 状态 / LNA / 探测） | `apps/admin/src/views/app/self-service/index.vue`、`apps/admin/src/layout/default/TheHeader/src/user-center-route.ts`、`apps/admin/src/views/system/auth-policy/`、`apps/admin/src/views/desktop/diagnostics/index.vue` |
| OAuth / 三方 | GitHub / Gitee OAuth（SSE 通道）、Google One Tap                                                                                                                                                                                                                                                                                                                                                  | `apps/admin/src/views/auth/src/shared/other.vue`、`apps/admin/src/views/auth/src/hooks/useGoogleOneTap.ts`                                                                                                              |
| 桌面一键登录 | 登录 tabs 之外的独立入口；失败 / 放弃后回落密码 / 验证码，不二次弹扫码                                                                                                                                                                                                                                                                                                                            | `apps/admin/src/views/auth/src/common/DesktopLoginButton.vue`                                                                                                                                                           |
| 扫码登录     | 创建 ticket → 轮询状态 → 显式 exchange；ticket 只在控制器内存，不写 storage / URL；40109 只撤当前设备 RT 后重建票；只认更大 version                                                                                                                                                                                                                                                               | `apps/admin/src/views/auth/src/common/QR.vue`、`apps/admin/src/views/auth/src/common/qr-login.ts`                                                                                                                       |
| 扫码确认页   | `/qr/confirm` 路由与确认控制器；realm 感知（按票的 target / allowedRealms 展示），只消费 `QrScanResponse` 白名单字段，不持有 Web AT / RT，默认焦点在「拒绝」                                                                                                                                                                                                                                      | `apps/admin/src/router/routes/mainout.ts`、`apps/admin/src/views/qr/qr-confirm.ts`                                                                                                                                      |
| 会话         | AT 内存化 + 刷新恢复；RT 走 HttpOnly cookie；CSRF / Origin / Referer 校验；跨端 token 混用拒绝                                                                                                                                                                                                                                                                                                    | Auth R1 记录与 `apps/server/libs/auth/src/modules/**`                                                                                                                                                                   |
| 策略管理 UI  | **已落地（2026-12-16，CL-01）**：`/system/auth-policy`（System 菜单下可见 `AuthPolicy`），列表 / 详情 / 编辑 / 启停、`reason`、`expectedVersion`（冲突 40003）、显式 / 继承切换、visitor 只读；会话管理 / MFA 管理 UI 亦已补齐                                                                                                                                                                    | `apps/admin/src/views/system/auth-policy/`、`apps/admin/src/views/me/tabs/security/{tab2,tab3}/`；[实施报告](../reports/auth-module-audit-2026-12-15-implementation.md)                                                 |
| 生产化       | 强制开关、key ring / kid、高角色 step-up、日志脱敏、`test:security`、runbook                                                                                                                                                                                                                                                                                                                      | [R1 计划](../plans/auth-r1-production-hardening-plan.md)                                                                                                                                                                |

## 2. 阶段

### R1 · 登录面与生产化收口（已完成，本地分支，未 push）

- **目标**：浏览器侧所有既有登录方式可用、会话可恢复、扫码登录可用，且生产化开关与安全基线可回滚。
- **范围**：
  - 登录 tab（OPAQUE / 短信 / 邮箱 / 扫码）与 OAuth、Google One Tap；
  - 桌面一键登录入口与深链降级；
  - 扫码登录状态机、确认页、40109 换账号提示；
  - AT 内存化、RT cookie、CSRF / Origin、跨端 token 拒绝。
- **依赖**：Auth 内核、Q1 / Q2 扫码端点与 Web UI、H1 深链解析。
- **验收**：登录 → 刷新 → 权限 → 踢人 → 绝对过期；QR create → scan → confirm → exchange 全链；
  确认端拿不到 Web token；ticket 不进 URL / storage / 日志；构建与 e2e 绿。
- **状态**：已完成（本地分支，未 push）。真实浏览器 e2e 已覆盖；D4a Web 侧真实 e2e 已补（2026-12-14 快照 4 passed）；OS 协议唤起 Electron / 桌面原生确认框 / 窗口焦点属桌面端，仍待人工。

### R2 · 运营与策略管理（计划）

- **目标**：让运营在 admin-web 内管理端策略、会话与审计，而不是靠 API / SQL。
- **范围**：
  - `auth_client_policy` 的策略 CRUD UI（复用 R2 后端与契约）；
  - 在线会话 / 设备会话的查看与踢出入口（复用既有会话端点）；
  - Auth 审计与指标的运营视图（复用 R3-B0 指标与审计表）；
  - 权限点与菜单的显式登记，避免新增页面绕过授权。
- **依赖**：R2 后端（已完成）、R3-B0 指标（已完成）；不需要 K7。
- **验收**：策略改动经 UI 落库并可审计；权限不足的入口不可见且服务端仍拒绝；会话踢出在全端生效；
  不新增第二套会话 / 权限表；`lint` / `types` / e2e 绿。
- **状态**：已完成（2026-12-16，CL-01 / CL-02 / CL-03；策略页已含新字段；真机 / 人工运营证据按台账补）。

### R3 · 运营化与长期（登记）

- **目标**：把 admin-web 从「可登录」推进到「可运营、可观测、可回滚」。
- **范围（候选）**：策略灰度与变更预览、审计检索与导出、扫码 / 设备登录的风险看板、
  多实例运维入口；具体项由运营需求触发，不在本页预排。
- **依赖**：R2 运营面、R3 多实例与观测（R3-B1 / B2 已完成）。
- **验收**：每个新增运营动作都有审计、权限与回滚路径；不改变登录协议与会话模型。
- **状态**：登记。

## 3. 暂缓与触发条件

| 项                             | 处置                  | 触发条件 / 说明                                                                                                           |
| ------------------------------ | --------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| C 端 Web（app realm 独立站点） | 暂缓                  | 不建独立站点；app 用户由 admin-web 双 realm + `AppSelfService` 承载（ADR 0043，已实现）                                   |
| 策略管理 UI                    | 已落地（2026-12-16）  | 原「计划（时点未定）」条目已关闭：`/system/auth-policy` 与策略 / 会话 / MFA UI 随 2026-12-15 审计交付（待所有者复核）     |
| Q4 SSE 扫码状态推送            | 正式 won't-do（O-19） | 轮询 P0 足够；事件总线已就绪但无强体验需求，未来另立项                                                                    |
| D4b loopback 探测 UI           | 已实现（2026-12-17）  | 见 [桌面端路线图](./desktop.md) 与 ADR 0049；admin 提供入口、`/desktop/diagnostics` 与显式点击探测；真实 LNA 弹窗人工门禁 |
| 扫码抗截图 / 抗翻拍（Q5）      | 正式 won't-do（O-19） | 只提高攻击成本而非安全边界，且损失可访问性 / 兼容性；无真实劫持证据；残余风险如实文档化                                   |
| 跨 realm 权限 / 自动桥接       | 不做                  | 双域入口按账号 realm 隔离菜单 / 权限，管理面 API 恒 admin-only；跨 realm 确认 / 越权不打开                                |

## 4. 未决决策

1. **策略管理 UI 的时点与范围（已落地第一版，2026-12-16）**：策略 CRUD、会话管理（列表 / 按 sid 撤销 / revoke-all）与 MFA 管理入口均已放入 admin-web；设备密钥管理入口仍待拍板。
2. **设备密钥管理入口**：D1 的设备密钥端点只允许 admin-desktop；admin-web 是否展示只读列表，
   需要所有者与安全评审拍板。
3. **C 端 Web 是否立项**：当前不立项；app 用户复用 admin-web 双 realm 能力（已实现）；若未来立项另建独立客户端。
4. **扫码安全增强**：Q5 的触发条件与验收口径。

## 5. 与其他文档的关系

- **共享大纲**：[路线图总览](./index.md)。
- **Auth 模块**：[权限与认证（Auth）路线图](./auth.md)。
- **执行顺序**：[Auth 全链路交付路线图](../plans/auth-full-chain-delivery-roadmap.md)。
- **扫码 / 桌面快捷登录**：[自建扫码 + 本机桌面端一键登录计划](../plans/self-built-qr-device-login-plan.md)。
- **生产化 / 授权**：[R1](../plans/auth-r1-production-hardening-plan.md)、
  [R2](../plans/auth-r2-policy-management-plan.md)、
  [R3](../plans/auth-r3-multi-instance-observability-plan.md)。
- **多端形态**：[ADR 0039](../adr/0039-multi-end-client-selection.md)、
  [ADR 0040](../adr/0040-desktop-shell-loopback-integration.md)。
- **客户端共享 SDK（规划）**：[四端客户端 JSSDK 路线图](./client-sdk.md) ｜
  [日志与可观测 SDK 路线图](./logging-sdk.md)。admin-web 是日志 L2 的首个接入端与认证 A1 的首批消费者；
  当前均未开工。
