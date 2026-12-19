# Auth 全链路交付路线图（2026-12-12）

> **状态**：工程执行收口、复审修复与最终自动化验证完成（2026-12-17；本地已提交 26 个 commit `eb8ee611..b34d55f5`，未 push；复审修复波次已在本地工作区完成、未提交） · 2026-12-12 按所有者口径重排 · **2026-12-17 收口更新**（`AU-01..AU-33` 全部关闭；
> 复审修复后自动化最终门禁通过，三端手工证据为修复波次前基线且已完成并留证，证据在 gitignored `verification-artifacts/2026-12-17-auth-closure/`；
> 外部发布门禁见 [最终收口计划](./auth-permission-audit-final-closure-plan.md)）。
> **定位**：把 Auth 从「内核能力已具备」推进到「所有端、所有登录方式、扫码与快捷登录在同一条真实链路上可交付」。
> 本文只写**顺序、依赖、验收、回滚与风险**；接口、DTO、数据流、错误码与文件面仍以各专项计划为准。
>
> **读者**：仓库所有者、调度 Agent、按批执行的实现 Agent、独立 Review Agent。
>
> **输入**：
> [Auth 路线图](../roadmap/auth.md) ·
> [Auth 内核重构计划](./auth-kernel-refactor-plan.md) ·
> [App realm 登录计划](./auth-app-realm-otp-plan.md) ·
> [自建扫码 + 本机桌面端一键登录计划](./self-built-qr-device-login-plan.md) ·
> [R1 生产化收口](./auth-r1-production-hardening-plan.md) ·
> [R2 授权与策略管理](./auth-r2-policy-management-plan.md) ·
> [R3 多实例与观测](./auth-r3-multi-instance-observability-plan.md) ·
> [夜间任务留痕](./overnight-worklog.md)。
>
> **边界**：本文不改代码、不改其他计划正文、不 commit / push；不打印 secret / token / 设备标识全值；
> 需要数量时以对应门禁或扫描结果为准，不写会腐烂的计数。
>
> **2026-12-16 最终新波次追记（已本地提交，2026-12-17 收口共 26 个 commit `eb8ee611..b34d55f5`，未 push；运行期 / 配置 / 测试波次已提交）**：miniapp WXWebAssembly 全量上线（`cap-wx` +
> `opaqueClient:true`，CAP 等价例外 / 2027 门禁移除；DevTools 闭环通过，iOS / Android 真机待人工）；
> 严格 `opaque-v1`；Policy Center v1 后端 + Admin UI（`/system/policy-center` 五 tab / FamilyEditor /
> CodeMirrorMerge diff / 回滚 / 模式 / 例外 / simulate / 菜单 + locale seed）+ `app_setting` 迁移 16 键；
> 运行期 / 配置 / 测试波次补齐 `observeStrategy`（preview 五族 / 安全族 enforce-only）、`PolicyCenterRuntimeService`、
> 五族消费接线、cleanup / event-bus / 身份过渡 env 退役、实例身份派生、legacy 回读移除、观察评估只读、simulate
> observation 与真实后端测试扩面（首批发现 3 个缺陷并修复、`it.fails` 转正）；env / config 治理 Phase 0–2
> （`env-registry` 91 活跃 + 24 retired）；详见 [ADR 0043](../adr/0043-auth-realm-capability-unification-and-unified-opaque.md)—
> [ADR 0046](../adr/0046-backend-env-config-governance.md)、[决策 O-13](./auth-module-audit-2026-12-15-decisions.md#o-13)、
> [realm 计划 §12.4](./auth-realm-capability-unification-plan.md#implementation-status)、
> [app_setting 迁移计划](./auth-config-policy-center-migration-plan.md)、[env 治理计划](./backend-env-config-governance-plan.md)
> 与 [夜间任务留痕](./overnight-worklog.md)。

> **2026-12-17 最终收口追记**：2026-12-16/17 收口波次完成 AU-01..04 架构收敛、AU-09 TOTP（永不重显 / 备用码 /
> 防重放）、AU-19 app 账号互联 / app MFA / 资料扩展、AU-18 多实例工程前置、AU-17 桌面 D4b、Q4/Q5 正式
> won't-do、AU-23 测试命名 / `test:security` 复审修复后 92 specs / 805 tests（修复前基线 39/321）、AU-25 fresh 启动 / fresh-seed 投影修复与 AU-30 观察 CLI / 监控基线；
> 三端最终闭环手工证据（修复波次前基线）见 [三端闭环手册](../monorepo/three-end-closed-loop-verification.md) §8，
> 复审修复后自动化最终读数见 [最终收口计划](./auth-permission-audit-final-closure-plan.md) §4 / §7；真实多副本 / 30 天观察 /
> 真机 / LNA / SmartScreen 等外部发布门禁与 `prepush` / push 未执行，不声称完成（本地 commit 已完成 26 个，未 push；
> 复审修复波次已在本地工作区完成、未提交）。见 [决策 O-14..O-27](./auth-module-audit-2026-12-15-decisions.md)
> 与 [最终收口计划](./auth-permission-audit-final-closure-plan.md)。

## 0. 2026-12-12 口径（先读）

### 0.1 明确不做

**微信高级生态取消，基础 openid 保留。** 以下方向取消，不再作为路线、不再投入新实现：

- 微信开放平台「网站应用」登录与 Web / PC 微信 OAuth；
- 微信「快速登录」与浏览器跨端微信会话桥；
- 小程序「手机号快速验证」组件作为登录主路径；
- 微信小程序扫码登录（用微信登录态确认 Web 二维码）。

基础 openid 能力**保留**：openid 模块、`sys_user_wechat` 表、openid 绑定与小程序 openid 登录
都在，默认由开关关闭；打开后按既有行为工作，不新增高级生态分支。高级生态相关代码只作为历史行为
与回归测试的对象，不再扩展。历史文档的状态见本文 §6。

### 0.2 登录方式收敛

新增登录面收敛为三条：

1. **账号密码**（手机号 / 邮箱标识 + 口令；app realm 使用服务端口令哈希与限流）；
2. **手机验证码（短信 OTP）**；
3. **邮箱验证码（邮件 OTP）**。

admin realm 既有的 OPAQUE、OTP、Google、GitHub / Gitee OAuth 保持现状，不因本路线删除或改协议；
本路线只要求它们接入统一的 `AuthContext` / `RealmGuard` / 声明式元数据，不再新增微信分支。

### 0.3 扫码与快捷登录

- **自建扫码**：Web 生成二维码，已登录的 **admin realm** 客户端确认后，Web 换取自己的会话。
  admin-web 的确认端是 **admin-desktop / miniapp / mobile-app 的 admin 会话**（K7c 已放开）；
  确认端永远拿不到 Web 的 AT / RT。
- **小程序扫码**：小程序作为 **app realm 已登录客户端**，扫 **app realm 的 Web 二维码**。
  小程序 `app-user` **不确认 admin-web**；跨 realm 确认需要单独的授权模型，不在本路线。
  当前仓库没有 app realm 的独立 Web 站点，Q-App 先用测试 Web 页 / e2e 验证这条链路，
  生产入口等 app realm Web 需求明确后再开。
- **桌面快捷登录**：Web 发现本机正在运行的桌面端，用户当面在桌面端原生确认后，Web 一键登录。
  深链是首期主路径；loopback 探测是增强路径，必须晚于深链闭环。固定端口、设备密钥与 summary
  签名的口径见 [ADR 0042](../adr/0042-desktop-quick-login-fixed-port-device-key.md)。
- **桌面 / 原生载体作为 admin-web 扫码确认端**：admin-desktop / miniapp / mobile-app 走同一套
  login intent 状态机；`admin-mobile` 曾是独立的 admin realm clientType，已在 K7c 完全删除，
  现役统一 `mobile-app`（无兼容层）。

### 0.4 执行铁律

1. **K 是功能批次的硬前置**：K2 解锁 B2 的 metadata / DTO / service 面；K3 解锁 B2 的 native
   预认证通道；K4 解锁 QR / device 端点。K4 冻结前，端点批一律 `blocked`，不是「可并行」。
2. **不用 mock 代替认证链**：集成测试与 e2e 必须启用真实 NestJS 进程、真实 HTTP、测试
   PostgreSQL、测试 Redis 与真实 cookie / token / 签名。外部短信 / 邮件供应商可以在 provider
   边界替换，OTP 的生成、缓存、校验、限流、审计必须真实执行。
3. **不造第二套会话**：扫码与快捷登录只调用既有 `generateAuthTokens`，不新增 token 类型、
   cookie 名或会话表；RT 仍按端策略走 HttpOnly cookie 或 body。
4. **realm 由账号决定、clientType 只描述载体**（2026-12-14 K7 已完成）：登录身份校验通过后读
   `sys_user.realm`，会话 / AT / RT 的 realm 都写这个值；请求自报的 clientType 只用于匿名入口
   白名单与载体画像，不参与 realm 推导；跨 realm 一律拒绝。

## 1. 目标链路

### 1.1 全链路图

```mermaid
flowchart LR
  subgraph Clients["客户端"]
    WEB["admin-web<br/>浏览器"]
    DESK["admin-desktop<br/>Electron 壳"]
    MOB["admin-mobile<br/>管理员 APP"]
    APPM["mobile-app<br/>app realm 壳"]
    MINI["miniapp<br/>app realm"]
  end

  subgraph AdminLogin["admin realm 登录"]
    APWD["账号密码 / OTP<br/>OPAQUE 既有"]
    AQR["自建扫码 ticket"]
    AQUICK["本机桌面端一键登录"]
  end

  subgraph Confirm["admin realm 确认端"]
    DCONF["admin-desktop<br/>原生确认 + 设备私钥"]
    MCONF["admin-mobile<br/>扫码确认"]
  end

  subgraph AppLogin["app realm 登录"]
    AOTP["手机 OTP / 邮箱 OTP"]
    APPWD["账号密码"]
    APPQR["app realm Web 扫码<br/>小程序扫码（预留）"]
  end

  WEB --> APWD
  WEB --> AQR
  WEB --> AQUICK
  AQR --> MCONF
  AQR --> DCONF
  AQUICK --> DCONF
  MCONF -->|"approve + exchange"| WEB
  DCONF -->|"approve + claim"| WEB

  DESK --> APWD
  MOB --> APWD
  APPM --> AOTP
  APPM --> APPWD
  MINI --> AOTP
  MINI --> APPWD
  MINI --> APPQR
```

> **图是立项时的历史形态（`admin-mobile` 已删除）**：图里把「admin-mobile」与「mobile-app」
> 分开是当时的双目标方案；K7c 起客户端只产出 `mobile-app`，服务端不再有 `admin-mobile`
> clientType，管理员与 app 账号由同一个 `mobile-app` 载体按账号 realm 分流。读图时把
> `admin-mobile` 换成「`mobile-app` 的 admin 会话」即可。

### 1.2 扫码与快捷登录时序（简化）

```mermaid
sequenceDiagram
  participant W as admin-web
  participant S as Auth 服务端
  participant D as admin-desktop
  participant M as 确认端（admin 会话）

  W->>S: 创建 QR ticket
  S-->>W: ticket + matchCode
  M->>S: scan / confirm
  S-->>M: approved（无 token）
  W->>S: exchange（ticket + 设备 cookie + Origin）
  S-->>W: admin-web AT / RT

  W->>S: 创建 device intent
  S-->>W: intentId + challenge
  W->>D: 深链唤醒（只带 intentId + challenge）
  D->>S: 取服务端签名摘要
  D->>D: 原生确认 + 设备私钥签名
  D->>S: approve
  W->>S: claim（verifier）
  S-->>W: admin-web AT / RT
```

## 2. 已完成基线

> 状态口径：**已完成（工作区）**（历史口径）表示代码与测试当时在工作区通过、尚未提交或合并；2026-12-17 收口后
> 实现已本地提交（26 个 commit `eb8ee611..b34d55f5`，未 push），后续提交状态以 `git status` / `git log` 为准。**在途** 表示已有部分文件，但批次验收未闭合。

| 领域              | 已完成 / 已具备                                                                                                                                                                                                                                                                                                                   | 证据与备注                                                                                                                                                                                                                                                                      |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 服务端认证内核    | 登录、刷新、会话、MFA、授权、数据权限主路径；AT + RT 行级轮换、Redis 在线会话、绝对 TTL、reuse detection、按 sid 踢与全端登出                                                                                                                                                                                                     | `libs/auth/src/modules/**`、`libs/guards/src/guards/**`、既有 API/integration                                                                                                                                                                                                   |
| 多端三维模型      | `realm` / `clientType` / `deviceId` 进 AT / RT / 会话 / 审计；`auth_client_policy` 端策略；40121–40124                                                                                                                                                                                                                            | `packages/platform-any/contract/src/client.ts`、迁移与集成测试                                                                                                                                                                                                                  |
| R1 生产化收口     | 强制开关、key ring / kid、高角色 step-up、admin AT 内存化与刷新恢复、CSRF/存储边界结论、日志脱敏门禁、`test:security` 与 runbook                                                                                                                                                                                                  | [R1 计划](./auth-r1-production-hardening-plan.md) 的实施/Review 记录                                                                                                                                                                                                            |
| R2 授权与策略管理 | 批次 A 策略 CRUD + 契约 + 审计；批次 B 权限匹配器下沉、执行级矩阵、数据权限边界、RLS 补强、Provider 扩展                                                                                                                                                                                                                          | [R2 计划](./auth-r2-policy-management-plan.md) 的实施/Review 记录                                                                                                                                                                                                               |
| R3-B0 观测地基    | 指标注册表、`/internal/metrics`、登录 / 4012x / RT reuse / authzVersion / policy cache 指标、标签白名单                                                                                                                                                                                                                           | [R3 计划](./auth-r3-multi-instance-observability-plan.md) 的 B0 记录                                                                                                                                                                                                            |
| Auth 内核 K0/K1   | 请求级 `AuthContext`、JWT facts、`RealmGuard` observe（零行为变化）、admission 指标与边界 drift spec                                                                                                                                                                                                                              | [K 计划](./auth-kernel-refactor-plan.md)、[夜间留痕](./overnight-worklog.md)                                                                                                                                                                                                    |
| S1–S5 / T1 修复   | 设备与 visitor 越权、CRUD/类级权限覆盖、MFA/OPAQUE 限流与日志、40109 自愈、OAuth 指标、auth api-spec 收集失败                                                                                                                                                                                                                     | [夜间留痕](./overnight-worklog.md) 的修复批次记录                                                                                                                                                                                                                               |
| app realm 计划    | 账号密码 + 手机 OTP + 邮箱 OTP 的接口、数据流、错误码、测试矩阵与 B2/B3/B4 批次已落地（后端 OTP / app 密码、小程序 OTP 登录页与密码 tab）                                                                                                                                                                                         | [App realm 计划](./auth-app-realm-otp-plan.md)                                                                                                                                                                                                                                  |
| 扫码 / 设备计划   | login intent 状态机与 QR / device 端点、桌面深链 / loopback / 设备密钥已落地（Q0–Q3、H0/H1/H2/H4、D0–D3、D4a/D4b；D4a Web 侧真实 e2e 4 passed）；小程序 DevTools automator 10/10（含扫码 mock）；**2026-12-17 收口**：D4b 已实现（ADR 0049），Q-App 由中立 QR 取代，Q4/Q5 正式 won't-do，M3 商店发布本轮不做 / 真机人工门禁 AU-22 | [自建扫码计划](./self-built-qr-device-login-plan.md)                                                                                                                                                                                                                            |
| 小程序历史        | weapp-vite 迁移与登录页已落地；微信 Batch A/B 有历史实现；**微信高级生态已取消；基础 openid 模块 / 表 / 绑定 / 小程序 openid 登录保留，默认关闭**                                                                                                                                                                                 | [小程序微信计划（历史）](./auth-miniapp-wechat-plan.md)、[小程序路线图](./miniapp-roadmap.md)                                                                                                                                                                                   |
| 桌面壳            | loopback 静态服务 + `/api` `/socket` 反代（固定端口 47821–47823 已落地）；deep link 已注册协议并完成解析 / 白名单 / 冷启动排队；本地发现面 `/v1/desktop/*` 与设备密钥原语已落地                                                                                                                                                   | `apps/desktop/src/main/loopback.ts`、`deeplink.ts`、`local-api.ts`、`device-key.ts`                                                                                                                                                                                             |
| 测试基建          | 真实 server-e2e 底座已完成（T）：真实子进程 + 真实 HTTP + 隔离 PG/Redis + 全链矩阵                                                                                                                                                                                                                                                | 集成测试按轮隔离 PG 库与 Redis 逻辑库 / 键前缀；e2e 有真实后端进程、独立 PG/Redis 栈与 baseline；`server-e2e` 已有真实子进程 + 真实 HTTP + 隔离 PG/Redis 的底座与全链矩阵；证据：`apps/server/apps/api/test/integration/`、`apps/server/apps/api/test/server-e2e/`、`apps/e2e/` |

## 3. 批次表

> 下表按所有者 2026-12-12 的工作流顺序分组：T → K → B → M → Q → H/D → K5/K6 + R3 + 最终 Review。
> **表内分组不等于严格串行**：`H0` / `Q0` / `M0a` 是无判定前置，可在 T 之后提前并行；
> `M2` 的真实扫码联调必须等 `Q1`；关键路径见 §3.8，依赖关系见 §3.9。
> 每批的验收都默认要求：真实 dev server（或 stage 产物）+ 测试 PostgreSQL + 测试 Redis +
> 真实 HTTP / e2e；只写「单测通过」不构成批次验收。

### 3.1 T · 真实集成测试底座

| 项   | 内容                                                                                                                                                                                                  |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 目标 | 把「真实认证链」变成可重复、可隔离、可并行、可清理的测试底座：真实 NestJS 子进程、真实 HTTP、测试 PG、测试 Redis、固定端口、迁移/seed、账号矩阵、日志脱敏与失败留证                                   |
| 依赖 | 无；复用现有 integration / e2e 隔离机制，不等待 K                                                                                                                                                     |
| 验收 | 子进程健康检查 → 登录 → 刷新 → 踢人 → 登出闭环；PG 每轮独立库 + Redis 租用逻辑库与 run 前缀；dev 库只读探针为 0 写入；端口冲突可检测；迁移/seed 幂等；失败保留日志且不含 token / 验证码 / cookie 原文 |
| 回滚 | 只改测试基建，revert 即可；本地可保留 in-process 快速模式，但 CI 与批次验收必须走真实子进程                                                                                                           |
| 状态 | **已完成**                                                                                                                                                                                            |

### 3.2 K · Auth 内核重构

| 批次 | 目标                                                                                                                                                | 依赖 | 验收（真实链路）                                                                                                                                                                                                   | 回滚 / 开关                                                                                     | 状态       |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- | ---------- |
| K2   | 元数据铺登录 / 刷新入口，`AUTH_ADMISSION_MODE=entry` 只强制 `@AuthFlow('login')` 的 Public 端点                                                     | K1   | 真实 HTTP：OTP / OPAQUE / OAuth 入口按声明端放行或 40122；非法声明 40099；admin-web 零回归；metadata 覆盖报告先 warning；启动摘要打印 mode 与来源                                                                  | `AUTH_ADMISSION_MODE=observe` 立即回滚；装饰器保留但 inert                                      | **已完成** |
| K3   | `AuthPolicyService` 接管 CAP / Sign / MFA / Device / Risk 义务；native 预认证 CAP 按 K 定义的条件生效，并为 admin-mobile 提供显式 CAP override 契约 | K2   | 真实 HTTP + 真实 PG/Redis：admin-web 仍要 CAP；app native 设备已验证且策略 `require_cap=false` 才跳过；admin-mobile 入口按显式 override 判定；策略读失败仍要求 CAP；无 cookie signout 可撤 RT；decision 指标可抓取 | 已收敛为唯一 policy 路径（K6 删除 `AUTH_ADMISSION_OBLIGATIONS`）                                | **已完成** |
| K3.5 | 全 handler 元数据回填（realm / client / 准入类别），覆盖报告与豁免表变绿                                                                            | K3   | 覆盖报告零缺失；每个 handler 恰好一个准入类别；`@AuthenticatedOnly` 逐条登记；`@AuthFlow` 集合 diff 为 0；真实 server 在 `entry` 模式下既有 API 冒烟全绿                                                           | 只加元数据，行为不变；revert 注解即可                                                           | **已完成** |
| K4   | `EnforceAll` + 删除 controller / strategy / service 里的手写准入                                                                                    | K3.5 | 真实 server：`all` 模式全量回归；`resolveClientContext` / `assertEndpointClientAllowed` 调用点清零；40121/40122 owner 正确；OAuth state 绑定；WS 握手；身份一致性始终 enforce；`test:security` / e2e 全绿          | `AUTH_ADMISSION_MODE=observe` 回滚准入；代码删除不可热回滚，需部署上一版                        | **已完成** |
| K5   | Permission / Role 迁全局管线，`default-deny` 运行期生效，覆盖门禁硬失败                                                                             | K4   | 真实 server：无准入类别的非 Public handler 40122；`AppKeyCurrent` 动态权限不被误杀；Throttler 在 Authorization 之前；40105/40106 与 429 优先级不变；e2e 全绿                                                       | 恢复 `@HasPermission` / `@HasRole` 的 `UseGuards`，移除全局 Authorization；覆盖门禁降回 warning | **已完成** |
| K6   | 删除旧开关与过渡装饰器，更新文档与计划状态                                                                                                          | K5   | cleanup drift spec：旧 env / `SignFreeNative` / `CapFreeNative` / 手写判定不再出现；文档门禁与 `build:docs` 全绿；e2e 全绿                                                                                         | 保留一个发布周期的 `observe` 能力；旧 env 删除后回滚需部署上一版                                | **已完成** |

### 3.3 B · app realm 登录

| 批次 | 目标                                                                                                                                                  | 依赖                                                     | 验收（真实链路）                                                                                                                                                                                                                                               | 回滚 / 开关                                                                                                                   | 状态                                          |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| B2   | 后端 OTP app realm（手机 + 邮箱）：白名单、realm 隔离、标识规范化、并发注册、限流、审计摘要、能力探测、40137 契约 / 异常 / i18n / ErrorMap / 文档同步 | K2（metadata / DTO / service 面）、K3（native CAP 用例） | 真实无 cookie 小程序客户端：`/auth/otp/send` / `verify` 全链；新用户自动建 app 用户；跨 realm 40137；admin OTP 零回归；`/auth/permissions`、`/system/user/me/profile` 不被 CAP 预认证误拦；限流与日预算；审计不含 PII；openapi / ErrorMap / i18n / 快照零 diff | 关闭 `app.auth.phone` / `app.auth.email` 的 `authEnable` / `sendEnable` → 50301；K 的 admission mode 回滚；代码回滚部署上一版 | **已完成**                                    |
| B3   | 小程序登录页改成「手机 / 邮箱 OTP」主卡片 + 可选 openid 登录（开关控制），删除手机号快速验证与 OPAQUE 必败表单；不删 `sys_user_wechat` / 微信模块     | B2                                                       | 小程序 runtime / 真机：发送倒计时、验证码登录、协议勾选、错误文案；`sys_locale` 双语言 key；登录页无 `getPhoneNumber`、无 OPAQUE 表单；openid 入口仅开关开启时出现；微信模块 / 表保留；admin 不受影响                                                          | 回滚小程序版本；`app.auth.wechat.authEnable=0` 保持不变                                                                       | **已完成（自动化；真机/runtime 待人工证据）** |
| B4   | app 账号密码：登录、设置、修改、reauth OTP；小程序密码 tab                                                                                            | B2、B3                                                   | 真实无 cookie 小程序：密码登录 / 设置 / 修改 / reauth ticket 全链；错误口令常数时间假校验；KDF 耗时与限流；reauth OTP 的 send/verify 开关与限流生效；admin OPAQUE 不受影响；OpenAPI 零 diff                                                                    | `app.auth.password.authEnable=0` → 50301；reauth ticket 消费即删；代码回滚部署上一版                                          | **已完成（自动化；真机/runtime 待人工证据）** |

### 3.4 M · 移动端（M0a / M0b / M1 / M2 为历史批次，`admin-mobile` 已随 K7c 删除）

> **历史标注**：下表 M0a / M0b / M1 / M2 的 `admin-mobile` 是立项时的过渡载体，迁移 179356
> 已完全删除（无兼容层）。现役实现统一为 `mobile-app` 的 admin / app 会话，管理员走
> OTP + MFA；批次记录保留，不再作为可执行目标。

| 批次 | 目标                                                                                                                                                                | 依赖                                     | 验收（真实链路）                                                                                                                                               | 回滚 / 开关                                         | 状态                                          |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | --------------------------------------------- |
| M0a  | admin-mobile 数据面：contract clientType / realm 映射 / DB CHECK / 策略种子 / 默认策略 / 维护任务；**无登录入口、无白名单**                                         | H0（契约常量与生成物）                   | contract 测试与快照；迁移 + 策略种子 parity；维护任务对 admin-mobile 的 `NOT IN` / `CASE` / `GROUP BY` 正确；无新端流量                                        | 新端无流量，revert；迁移可回滚                      | **已完成**                                    |
| M0b  | admin-mobile 登录入口允许集 + Risk / CAP / Sign 原生预认证通道（无 cookie 夹具）+ **K 的 admin-mobile CAP 契约扩展** + native sign 参数化                           | M0a、K3、K4、K 的 CAP 扩展               | 真实无 cookie admin-mobile：OPAQUE / OTP / MFA 登录；CAP 策略按显式 override 判定；Sign 与 Risk 不误杀；admin-web / admin-desktop 档位不变；`test:security` 绿 | 回退端点允许集 / 策略行；`AUTH_ADMISSION_MODE` 回滚 | **已完成**                                    |
| M1   | 移动壳登录：admin-mobile 走 admin realm（OPAQUE / OTP / MFA + signKey + 会话持久化）；mobile-app 走 app realm（B2/B4 的密码 / OTP）；按构建形态固定 `x-client-type` | M0b（admin-mobile）、B2/B4（mobile-app） | 真实设备 / 模拟器 + 真实后端：登录 → 刷新 → 权限 → 踢人 → 绝对过期；实际 header 与构建形态一致；mobile-app 请求不得打到 admin 端点；会话持久化与安全存储       | 按构建形态回退；服务端端点开关 / 允许集             | **已完成（自动化；真机/runtime 待人工证据）** |
| M2   | admin-mobile 扫码确认（解锁真实手机扫码）：相机 / 相册插件、权限、扫码页、确认页、深链 intent-filter；调 scan / confirm                                             | M1、Q1                                   | 真实手机扫码 admin-web 二维码：scan → confirm → Web exchange 全链；确认端响应不含 token；相机权限拒绝时降级提示；真实设备人工验收                              | 关闭入口；`app.auth.qrcode=0` → 50301               | **已完成（自动化；真机扫码待人工证据）**      |
| M3   | 发布配置：Android 签名、商店审核、真机矩阵、隐私合规复核                                                                                                            | M2                                       | 安装包可安装；真机矩阵（至少覆盖目标 Android 版本与屏幕）；隐私声明含相机 / 相册；回滚安装包可用                                                               | 回滚安装包；关闭服务端开关                          | **未开始**                                    |

### 3.5 Q · 自建扫码

| 批次  | 目标                                                                                                                                                        | 依赖        | 验收（真实链路）                                                                                                                                                                                                         | 回滚 / 开关                                            | 状态                              |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------ | --------------------------------- |
| Q0    | login intent 纯状态机：类型、Lua CAS、tombstone、deadline、单测；**无 HTTP、无限流/审计接线**                                                               | H0          | 真实 Redis：合法迁移全覆盖；非法迁移 CONFLICT；过期 EXPIRED；并发 confirm / exchange 只有一个赢家；租约过期收敛为 CONSUMED；键前缀受保护                                                                                 | 纯新增模块，revert                                     | **已完成**                        |
| Q1    | QR 服务端端点：ticket / status / scan / confirm / cancel / exchange + DTO + integration；显式校验 `attach/approve.realm === admin`；CAP 意图 `login-intent` | Q0、K4      | 真实 HTTP + 真实 PG/Redis：create → scan → confirm → exchange 全链；确认端拿不到 token；跨 realm 确认端换不到会话；重复兑换 40052；`matchCode` 展示；`onNewLogin=reject` 时 40109；所有 QR / device 端点开关关闭时 50301 | `app.auth.qrcode=0` → 50301；ticket 状态机 fail-closed | **已完成**                        |
| Q2    | Web 扫码 UI：API 模块、替换占位 QR 组件、状态机 UI、确认页、i18n                                                                                            | Q1          | admin 构建 + e2e 双 context：QR tab 仅在开关打开时渲染；无假二维码；状态轮询与过期刷新；确认页需要 admin 登录；40109 提示换账号 / 退出                                                                                   | 开关关 → tab 不渲染                                    | **已完成**                        |
| Q3    | 端点接线：审计 / `sys_log_auth` / 40109 预检 / Redis 限流 / 指标 / 日志 canary                                                                              | Q2、D4a     | e2e 全链；审计类型与 digest 正确；限流跨实例；日志不含 ticket / verifier / token / 手机号 / 邮箱原文；指标可抓取                                                                                                         | 只改行为参数，可回退常量                               | **已完成**                        |
| Q-App | 小程序扫码（app realm，P1）：已登录小程序扫 **app realm Web 二维码**，复用 login intent 状态机与扫码页；首期测试 Web 验收，生产入口待产品决策               | B3 / B4、Q1 | 小程序 runtime / 真机：扫码 → 确认 → app realm Web 会话；**不确认 admin-web**；跨 realm 明确拒绝；无 token 泄露                                                                                                          | 关闭 app realm 扫码入口；`app.auth.qrcode=0`           | **未开始**（P1；realm 边界见 §5） |
| Q4    | SSE 推送（可选）：`/auth/qr/events`、版本去重、断线重连；跨实例走 R3 事件总线                                                                               | Q3、R3-B1   | 双实例手测：事件跨实例可达；断线重连；轮询仍可降级                                                                                                                                                                       | 删除路由即回轮询                                       | **未开始 / 非关键路径**           |

### 3.6 H / D · 桌面快捷登录

> admin-desktop 的既有登录（loopback cookie + 设备 cookie + 签名）已在基线，H/D 只补
> 快捷登录、深链与 loopback 发现能力，不重写登录协议；admin-web 的既有登录同理。

| 批次 | 目标                                                                                                                                                           | 依赖                                                                                | 验收（真实链路）                                                                                                                                                  | 回滚 / 开关                                 | 状态                                                                             |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | -------------------------------------------------------------------------------- |
| H0   | 契约（路由 / 错误码 40050–40066 / 审计类型 / 桌面端口常量）+ 错误码生成物（异常类 / ErrorMap / 手抄码表 / i18n / OpenAPI / schema）+ 键前缀上收 + e2e 常量镜像 | 无                                                                                  | contract:lint / 快照 / ErrorMap / 手抄码表 / i18n / OpenAPI / schema 全等；e2e 常量镜像对账；纯新增                                                               | 纯新增，revert                              | **已完成**                                                                       |
| H1   | 深链解析 / 白名单 / 脱敏 / 冷启动排队 / renderer ready 握手 / 最小 IPC                                                                                         | H0                                                                                  | desktop 单测：合法路径与未知 host/path；超长与非法参数；fragment 提取；日志不含 ticket；冷启动排队不丢事件；现有 deep link 只聚焦主窗的行为被替换为可测试解析器   | 新解析器先只打日志；保留旧行为开关          | **已完成**                                                                       |
| H2   | loopback 固定端口 + `/v1/desktop/hello` + CORS / OPTIONS / PNA / Host / Origin / Sec-Fetch-Site 记录 / 限流；**只读握手，不判身份**                            | H0 + [ADR 0042](../adr/0042-desktop-quick-login-fixed-port-device-key.md)（已批准） | desktop 单测 + curl：Host 不匹配 403；Origin 缺失 / 不在白名单；OPTIONS；非 JSON；body 超限；限流；Windows excluded range 跳过并记日志；不读 / 不设 cookie        | `DESKTOP_LOCAL_API=0`                       | **已完成**                                                                       |
| H4   | 设备密钥原语：Ed25519 生成 / `safeStorage` 加解密 / 签名验签纯函数 + `auth_device_key` 表与 repo；**无注册端点**                                               | H0 + [ADR 0042](../adr/0042-desktop-quick-login-fixed-port-device-key.md)（已批准） | desktop 单测：生成 / 读取 / 加解密 / 签名验签；迁移 + repo；无注册端点                                                                                            | 表新增可 revert；首版 down 删表需在文档登记 | **已完成**                                                                       |
| D0   | device intent 端点：创建 / status / summary / detail / attach / approve / deny / claim + verifier + 签发 + integration；summary 服务端签名                     | Q0、K4                                                                              | 真实 HTTP + 真实 PG/Redis：create → attach → approve → claim 全链；summary 签名可验、篡改 / 过期拒绝；确认端拿不到 Web RT；重复 claim 40052；开关关闭 50301       | `app.auth.deviceLogin=0` → 50301            | **已完成**                                                                       |
| D1   | 设备密钥端点：注册 / 轮换 / 吊销 / 列表（密钥原语与表在 H4）                                                                                                   | H4、D0、K4                                                                          | 真实 HTTP：注册 → 轮换 → 吊销 → 列表；已吊销 key 不能签名；只允许 admin-desktop；迁移与集成测试绿                                                                 | 迁移可 revert；端点开关                     | **已完成**                                                                       |
| D2   | 桌面主进程：直连 summary + 验签、原生确认框、签名（H4 原语）、深链解析（H1）、IPC；壳内 detail / attach / approve                                              | D1、H1、D0                                                                          | 服务端 + 桌面端技术闭环（集成测试 / 手工 harness）：原生确认框只展示服务端签名摘要；renderer 伪造展示字段被忽略；签名错误 / 过期 / 不匹配拒绝；确认端不返回 token | 服务端 `app.auth.deviceLogin=0`；入口隐藏   | **已完成**                                                                       |
| D4a  | 深链-only Web UI（解锁深链一键登录）：创建 intent、打开 `walnut-admin://auth/device`、claim 轮询、40109、OTP / 密码降级；e2e 双 context                        | D2、D0、H1                                                                          | e2e：Web 创建 intent → 深链 → 桌面确认 → claim → admin-web 会话；未安装桌面端 / 用户取消 / 超时降级到密码或 OTP；40109 提示；不弹假确认                           | `app.auth.deviceLogin=0`；入口隐藏          | **已完成（Web 侧真实 e2e 4 passed；OS 深链 / Electron 原生确认等仍待人工证据）** |
| D3   | loopback 探测与唤醒：固定端口列表、`/v1/desktop/intent`、限流、Sec-Fetch-Site 记录                                                                             | D2、H2                                                                              | desktop 单测 + curl 冒烟：端口回退；LNA 权限态；202 状态；未知 Origin 无 ACAO；`Sec-Fetch-Site: cross-site` 记录；不判身份                                        | `DESKTOP_LOCAL_API=0`                       | **已完成**                                                                       |
| D4b  | loopback 探测 UI：LNA 权限态、固定端口探测、202 状态、失败降级、诊断页 / 兜底页；复用 D4a 入口                                                                 | D3、D4a                                                                             | e2e + admin 单测：探测成功走一键登录；失败降级深链 / 密码 / OTP；权限拒绝有提示；不阻塞 D4a                                                                       | `DESKTOP_LOCAL_API=0` / 隐藏入口            | **已实现（2026-12-17，ADR 0049）**；真实 LNA 弹窗 / OS 深链人工门禁待执行        |

### 3.7 K5 / K6 · R3 · 最终 Review

| 批次             | 目标                                                                                                                                 | 依赖                                    | 验收（真实链路）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | 回滚 / 开关                          | 状态                                                |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | --------------------------------------------------- |
| K5               | 见 §3.2                                                                                                                              | K4                                      | 见 §3.2                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | 见 §3.2                              | **已完成**                                          |
| K6               | 见 §3.2                                                                                                                              | K5                                      | 见 §3.2                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | 见 §3.2                              | **已完成**                                          |
| R3-B1            | 跨实例事件总线：会话撤销、authzVersion、policy 失效、OAuth SSE 结果投递；reconcile 兜底                                              | R3-B0                                   | 双实例 + 真实 Redis：A 踢人 B 可见；总线断开后 reconcile 收敛；重复 / 乱序 / 未知版本不炸；指标与 runbook                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | 关闭总线 → reconcile；配置回退       | **已完成**                                          |
| R3-B2            | 清理任务：RT 保留窗口、过期撤销批处理、孤儿 / legacy / policy / audit 收敛、dry-run、指标                                            | R3-B0                                   | 真实 PG/Redis：两次执行幂等；保留窗口正确；锁 / 失败 / 并发测试绿；不误删现役会话；指标可抓取                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | 关闭 cron；代码 revert               | **已完成**                                          |
| T2 / 最终 Review | 全链路系统性真实集成测试 + 独立 Review：所有端、所有登录方式、扫码、快捷登录、跨 realm、错误码、装饰器元数据、刷新 / 踢人 / 绝对过期 | T、K6、B4、M3、Q3、Q-App、D4b、R3-B1/B2 | 真实 dev server + 测试 PG/Redis + 真实 HTTP / e2e：矩阵全绿；无 mock 认证链；Review P0/P1 关闭或书面接受；runbook 可执行；文档与计划状态一致。自动化证据（2026-12-14 本地全量快照）：unit 301 files / 2783 tests passed（2 skipped）；security 19 files / 155 tests；integration 118 files / 1091 tests passed（1 skipped）；六模式（observe / entry / all / default-deny / admin-native / app-password）server-e2e 全绿；OpenAPI / build:docs / prepush 40/40（contract-diff 真跑）绿；CI 覆盖 test:security + server-e2e；M3 真机、B3/B4/M1 真机/runtime、M2 扫码、D4a OS 深链 / Electron 原生确认仍待人工证据；Q-App 产品面、D4b loopback UI 仍待人工/产品决策；e2e 与 DevTools automator 见下方 2026-12-14 自动化补充。 | 发布门禁，无业务回滚；失败则阻断发版 | **自动化部分完成（2026-12-14；真机 / 产品面待补）** |

> 2026-12-13 T2 自动化证据（**历史值**：当时专用 suite 名为 `admin-mobile`，K7c 后已改名
> `admin-native`）：`pnpm -C apps/server test` 2691 passed；`test:security` 154；`test:integration`
> 1073（本地全量）；四模式（observe/entry/all/default-deny）+ 两个专用 suite
> （admin-mobile / app-password）`test:server:e2e*`：observe 46 / entry 56 / all 53 /
> default-deny 51 / admin-mobile 12 / app-password 9，均 0 failed；CI 覆盖 `test:security`（154）+
> server-e2e。jwt-guard 已纳入 test:security（CAP 满足后 JWT 设备通道用例随 CI 执行）。
> 真机 / 产品面项见上表状态。
>
> 2026-12-14 T2 自动化证据（**本地全量快照**，计数按当日口径）：`pnpm -C apps/server test`
> 301 files passed / 1 skipped，2783 tests passed / 2 skipped / 0 failed；`test:security`
> 19 files / 155 tests passed；`test:integration` 118 files passed，1091 tests passed / 1 skipped
> （无文件级 beforeAll 失败）。六模式 `test:server:e2e*`：observe 35 passed / 46 skipped（5/5 files）、
> entry 45 / 36（6/4）、all 42 / 39（6/4）、default-deny 40 / 41（6/4）、admin-native 13 passed
> （1 file）、app-password 9 passed（1 file），均 0 failed。`openapi:check` exit 0（signKey 的
> `x-walnut-guards.mfa: free` 已重导）；`build:docs` exit 0（pagefind Indexed 298 pages）；
> `prepush` 40 段 40 段真跑通过（`contract-diff` 25.5s 真跑，0 error / 0 warning / 0 info；
> 本机 oasdiff v1.41.0 与 CI 钉版一致）。
> 真机 / 产品面项见上表状态。
>
> 2026-12-14 自动化补充（**本地快照**，计数按当日口径）：`pnpm --filter @walnut/e2e test`
> 18 files / 277 tests passed；其中 `tests/journey/device-login.spec.ts` 目标 run 4 passed（真实
> 浏览器点击 `DesktopLoginButton` → 创建 intent → 测试侧真实 admin-desktop 会话 + 临时 Ed25519
> 设备密钥 detail / summary / attach / approve → claim → Web 登录；含 deny 负向）。
> `pnpm --filter @walnut/miniapp test:weapp` 10 passed / 10（含扫码页 mock：mock `wx.scanCode`
> 返回 `walnut-admin://auth/qr#t=<ticket>` + mock `/auth/qr/scan`，验证 confirm 阶段 / 短码 /
> origin / 掩码账号 / ticket 上报）。仍未覆盖、留待人工：D4a 的 OS 协议真正唤起 Electron、桌面
> 原生确认框、窗口焦点、托盘、DPAPI / Keystore 跨重启；小程序真机相机 / 相册选择 / 微信原生
> 扫码 UI / 权限弹窗；D4b 已于 2026-12-17 实现（ADR 0049），真实 Chromium LNA 权限弹窗 / OS 深链 /
> SmartScreen 仍为人工发布门禁（AU-22）。

### 3.8 执行顺序（关键路径）

1. **T**（真实集成底座）与 **H0 / Q0 / M0a**（无判定前置）可先并行；这些前置不依赖 K。
2. **K2** → **K3** → **K3.5** → **K4**。K2 在途，优先收口；K3.5 不得与 K4 合并成一个不可评审的变更。
3. **B2** → **B3** → **B4**。B2 的 metadata / DTO / service 面在 K2 后开工，native 通道在 K3 后验收。
4. **M0b** → **M1** 与 **Q1** → **M2**：M0b 等 K 的 admin-mobile CAP 契约；M1 不依赖 Q1；
   M2 必须同时等 M1 与 Q1。真实手机扫码在 M2 验收。
5. **Q2** → **Q3**；**Q-App** 在 B3 / B4 与 Q1 之后。
6. **D0** → **D1** → **D2** → **D4a**；**D3** → **D4b** 是 loopback 增强，晚于深链闭环。
7. **M3** 在 M2 之后；**K5** → **K6** 在 K4 稳定后；**R3-B1 / R3-B2** 可与 K5/K6 并行，但 Q4 必须等 R3-B1。
8. **T2 / 最终 Review** 最后执行；它是发版门禁，不是“再跑一遍单测”。

### 3.9 依赖图

```mermaid
flowchart TB
  T["T 真实集成测试底座"]
  K2["K2 元数据 + EnforceEntry"]
  K3["K3 AuthPolicyService 义务"]
  K35["K3.5 元数据回填"]
  K4["K4 EnforceAll"]
  K5["K5 Permission/Role 全局"]
  K6["K6 清理旧开关"]

  H0["H0 契约 / 错误码生成物"]
  H1["H1 深链与 IPC"]
  H2["H2 loopback 本地通道"]
  H4["H4 设备密钥原语"]
  Q0["Q0 intent 状态机"]
  M0a["M0a admin-mobile 数据面"]
  M0b["M0b admin-mobile 原生预认证"]
  M1["M1 移动壳登录"]
  M2["M2 admin-mobile 扫码确认"]
  M3["M3 商店 / 真机矩阵"]
  Q1["Q1 QR 端点"]
  Q2["Q2 Web 扫码 UI"]
  Q3["Q3 审计 / 限流 / 40109"]
  QApp["Q-App 小程序扫码（app realm）"]
  Q4["Q4 SSE（可选）"]
  D0["D0 device intent 端点"]
  D1["D1 设备密钥端点"]
  D2["D2 桌面原生确认"]
  D3["D3 loopback 探测"]
  D4a["D4a 深链-only Web UI"]
  D4b["D4b loopback 探测 UI"]
  B2["B2 app realm OTP 后端"]
  B3["B3 小程序 OTP UI"]
  B4["B4 app 账号密码"]
  R3B0["R3-B0 观测地基（已完成）"]
  R3B1["R3-B1 事件总线"]
  R3B2["R3-B2 清理任务"]
  T2["T2 最终集成与 Review"]

  T --> K2
  K2 --> K3
  K3 --> K35
  K35 --> K4
  K4 --> K5
  K5 --> K6

  H0 --> Q0
  H0 --> H1
  H0 --> H2
  H0 --> H4
  H0 --> M0a
  K2 -->|"解锁 B2 metadata"| B2
  K3 -->|"解锁 B2 native CAP"| B2
  K4 -->|"解锁 QR / device 端点"| Q1
  K4 -->|"解锁 QR / device 端点"| D0
  K4 -->|"解锁 QR / device 端点"| D1
  Q0 --> Q1
  Q0 --> D0
  H4 --> D1
  D0 --> D1
  D1 --> D2
  H1 --> D2
  D2 --> D3
  H2 --> D3
  D2 --> D4a
  D0 --> D4a
  D3 -->|"loopback 发现增强"| D4b
  D4a -->|"解锁深链一键登录"| D4b
  Q1 --> Q2
  Q2 --> Q3
  D4a --> Q3
  Q3 --> Q4
  R3B0 --> R3B1
  R3B0 --> R3B2
  R3B1 --> Q4
  B2 --> B3
  B3 --> B4
  B4 --> M1
  B4 --> QApp
  Q1 --> QApp
  M0a --> M0b
  K3 --> M0b
  K4 --> M0b
  M0b --> M1
  M1 --> M2
  Q1 -->|"扫码端点"| M2
  M2 -->|"解锁真实手机扫码"| M3
  T --> T2
  B4 --> T2
  M3 --> T2
  Q3 --> T2
  QApp --> T2
  D4b --> T2
  K6 --> T2
  R3B1 --> T2
  R3B2 --> T2
```

### 3.10 后续 / 非关键路径（backlog，不进入当前批次顺序）

> 本节**不是批次**，不排期、不改变 §3.1–§3.7 的顺序与状态；只有触发条件成立时才进入评估。

| 项  | 名称                | 状态                  | 触发条件                                                           | 依赖                     | 边界与说明                                                                                                                                                                                                                    |
| --- | ------------------- | --------------------- | ------------------------------------------------------------------ | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q5  | 扫码抗截图 / 抗翻拍 | 正式 won't-do（O-19） | 未来出现真实扫码劫持 / 截图传播 / 冒充确认风险或所有者要求时再评估 | Q3 + M2 真实扫码链路稳定 | [调研](../industry-research/qr-screenshot-photo-protection-research.md)；**不把截屏检测当安全边界**；P0 仍是短 TTL + 一次性 + 发起端绑定 + `matchCode` + 显式确认。抗截图 / 抗翻拍 / 相机-only 只能做风险提示或提高攻击成本。 |

## 4. 测试策略

### 4.1 原则：不用 mock 代替认证链

- **允许替换的只有外部供应商边界**：短信、邮件、legacy 微信 API。替换点必须在 provider / HTTP
  client 边界，不得替换 OTP 生成、缓存、校验、失败计数、限流、realm 判定、审计。
- **认证链必须真实**：真实 NestJS 进程、真实 HTTP、真实 cookie、真实 AT / RT、真实签名、
  真实 Redis 会话、真实 PG 行、真实 Guard 顺序。禁止用「直接调用 service」代替 HTTP 用例，
  也禁止用内存 Map 代替 Redis 状态机。
- **测试客户端要与真实端同形**：浏览器带签名 device cookie 与 CAP；桌面走 loopback cookie；
  `mobile-app` / `miniapp` 走无 cookie 的 `x-device-id` + body RT + signKey（admin 与 app 会话同通道）；
  不得用 `WalnutApiClient` 的浏览器握手冒充原生端。
- **每个批次至少有一条跨层用例**：入口 → Guard → handler → DB/Redis → 审计 / 指标，而不是
  只测纯函数。

### 4.2 测试拓扑

```mermaid
flowchart LR
  RUN["测试 runner<br/>vitest / playwright"]
  CHILD["真实 NestJS 子进程<br/>固定测试端口"]
  PG["测试 PostgreSQL<br/>每轮独立库"]
  RD["测试 Redis<br/>租用逻辑库 + run 前缀"]
  BROWSER["Playwright 浏览器上下文<br/>admin-web / admin-desktop"]
  MINI["小程序 runtime / 真机"]
  DESK["Electron 主进程 harness"]

  RUN --> CHILD
  RUN --> BROWSER
  RUN --> MINI
  RUN --> DESK
  CHILD --> PG
  CHILD --> RD
  BROWSER -->|"真实 HTTP / cookie / 签名"| CHILD
  MINI -->|"真实 HTTP / body RT"| CHILD
  DESK -->|"深链 + loopback"| CHILD
```

### 4.3 隔离、迁移与清理

- **PostgreSQL**：每轮独立库名（带 run 身份），只 drop / create 本轮库；崩溃遗留由下一轮按前缀
  与年龄回收；绝不碰 dev 库。迁移与 seed 必须可重放，seed 校验纳入门禁。
- **Redis**：租用逻辑库（优先非 0），键前缀带 run 身份；清理按前缀 SCAN / UNLINK，**绝不 FLUSHDB**；
  dev 库只做只读探针。QR / device 的 intent、限流、tombstone 键必须落在同一租约内。
- **端口**：测试 server、socket、静态代理、loopback 探测端口都从测试配置读取；端口占用检测
  必须 fail-fast，不允许静默换端口导致用例连错实例。
- **日志与失败留证**：失败时保留 server stdout / stderr、HTTP 请求 id、审计摘要；日志脱敏
  （token、ticket、verifier、验证码、cookie、手机号 / 邮箱原文）必须有 canary 断言。
- **清理**：每轮结束撤销测试会话、清理 run 键、drop 测试库；清理失败要报错，不静默吞掉。

### 4.4 覆盖矩阵

| 端 / 链路                                    | 必测场景                                                                                                                                 |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| admin-web                                    | 账号密码 / OTP / OPAQUE 登录；刷新；页面刷新恢复 AT；RT HttpOnly；40121–40124 终态；会话列表 / 踢人 / 登出；QR tab；快捷登录入口         |
| admin-desktop                                | loopback cookie；设备 cookie / 签名；QR 确认；原生确认框；深链冷启动 / 二次实例；claim 后会话；确认端无 token                            |
| admin-mobile（历史值，K7c 已删除，不再签发） | 无 cookie 原生登录；Risk / CAP / Sign 预认证；扫码确认；相机权限；会话持久化；真机人工验收                                               |
| mobile-app（admin / app realm）              | admin 账号 OTP → MFA；app 账号密码 / OTP；body RT；刷新；跨 realm 拒绝；QR 确认（仅 admin 会话）；真机人工验收                           |
| miniapp（admin / app realm）                 | 手机 / 邮箱 OTP；账号密码；自动注册；限流 / 日预算；signKey；刷新；踢人；绝对过期；app realm 扫码；admin 账号 MFA + QR 确认              |
| 扫码（admin-web）                            | create → scan → confirm → exchange；matchCode；重复兑换；过期；取消；40109；跨 realm 确认端拒绝；开关关闭 50301                          |
| 快捷登录                                     | 深链创建 / 确认 / claim；未安装 / 取消 / 超时降级；loopback 探测成功与失败；40109；确认端拿不到 Web RT                                   |
| 跨 realm / 错误码                            | 40137、40121、40122、40099、40109、40050–40066 的触发点与 owner；错误文案；审计                                                          |
| 装饰器元数据                                 | 每个 handler 恰好一个准入类别；`@Public` 有 reason；`@AuthenticatedOnly` 登记；`@RequireRealm` / `@RequireClientType` 覆盖；豁免过期即红 |
| 会话 / 刷新                                  | RT 轮换、reuse detection、按 sid 踢、全端登出、绝对 TTL、过期行过滤、onNewLogin 策略                                                     |

### 4.5 人工验收

以下项不能只用 CI 结论代替，必须在批次记录里附人工证据（设备 / 系统 / 时间 / 结果）：

- 小程序真机相机 / 相册选择 / 微信原生扫码 UI / 权限弹窗，以及真机登录、刷新、踢人、绝对过期；
- admin-mobile Android 真机的安装、登录、扫码、相机权限；
- Windows Electron 的深链冷启动、二次实例、原生确认框、窗口焦点、托盘、DPAPI / Keystore 跨重启、loopback 探测；
- 真实 Chromium LNA 权限弹窗（D4b 已实现，弹窗本身仍为人工发布门禁）；
- 真实短信 / 邮件至少各一次到达性验证（可用测试号码 / 测试邮箱，不记录凭据）。

### 4.6 门禁

每个批次至少跑与本批相关的定向测试，并在合并前跑全量：

```bash
pnpm -C apps/server test
pnpm -C apps/server test:integration
pnpm -C apps/server test:security
pnpm -C apps/server test:server:e2e
pnpm -C apps/server test:server:e2e:entry
pnpm -C apps/server test:server:e2e:all
pnpm -C apps/server test:server:e2e:default-deny
pnpm -C apps/server test:server:e2e:admin-native
# 旧 test:server:e2e:app-password 已随 P2 统一 OPAQUE / 旧口令硬切删除
pnpm walnut e2e:default
pnpm walnut prepush
```

> `pnpm walnut prepush` 的 `test` 段只跑 turbo 的包级单测，**不含** `test:integration` /
> `test:security` / `test:server:e2e`；prepush 绿不能当作 T2 证据。T2 的矩阵证据必须来自
> 上面这些命令（含全部 server-e2e 专用模式）的真实输出。

文档批次追加：

```bash
pnpm walnut lint:docs-refs
pnpm walnut lint:doc-ts
pnpm walnut lint:doc-budget
pnpm walnut build:docs
```

## 5. 风险与阻塞

| 风险 / 阻塞                                                        | 影响                                                                                  | 处置                                                                                                                                                                                                                                                                              | 级别 / 归属       |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| admin-mobile 的 CAP 契约缺口                                       | M0b 无法按 app realm 的 native 例外跳过 CAP；M1/M2 被阻塞                             | 在 K 中增加**显式 override / policy intent**（限定 admin-mobile 登录入口，带 owner / reason / expiresAt；条件仍是设备已验证 + `policy.requireCap=false` + 策略读取成功）；不在 QR / device / 移动端手写豁免                                                                       | **阻塞 M0b**      |
| 桌面固定端口 / 设备密钥 / summary 签名（原 ADR 0040 随机端口冲突） | H2 / H4 / D3 的信任模型此前无正式决策；固定端口与随机端口 loopback 冲突               | **已由 [ADR 0042](../adr/0042-desktop-quick-login-fixed-port-device-key.md) 裁决**：固定端口 `47821/47822/47823`、Ed25519 设备密钥 + `auth_device_key`、服务端签名 summary、深链主路径 + loopback 增强；ADR 0040 的随机端口部分被取代。H2/H4/D1/D3 决策 unblocked，实现按批次顺序 | **已解决**        |
| 小程序个人主体只能走 OTP / 密码                                    | 不能依赖微信手机号快速验证；B3 的入口设计受限                                         | B2/B3/B4 按「手机 / 邮箱 OTP + 账号密码」设计；不把 `getPhoneNumber` 作为降级路径；legacy 微信默认关闭                                                                                                                                                                            | 已定              |
| 真实设备 / Electron 只能人工验收                                   | M2/M3、D2/D4a/D4b 的结论不能只靠 CI                                                   | 每批附人工证据；无证据不标记完成；CI 只证明服务端与自动化链路                                                                                                                                                                                                                     | 持续              |
| K3.5 / K4 元数据回填质量                                           | blanket `@AuthenticatedOnly` 或漏 socket / SSE 会让 K4 大面积 40122 或越权            | K3.5 出全量覆盖报告；K4 只 enforce + 删除，不补元数据；Review 按模块抽查；豁免必须有 owner / reason / expiresAt                                                                                                                                                                   | 高风险（阻断 K4） |
| K5 顺序变化                                                        | Throttler / Authorization 顺序错会导致限流语义变化或未授权请求绕过限流                | guard-order drift spec 与真实 e2e 双验；先 observe 对照再切 `default-deny`                                                                                                                                                                                                        | 高风险（K5）      |
| 小程序 app-user 扫 admin-web 的跨 realm 诉求                       | 若强行打开，会破坏 realm 隔离与权限模型                                               | 本路线明确不支持；Q-App 只做 app realm Web 扫码；要打开必须先做跨 realm 授权模型与所有者书面决策                                                                                                                                                                                  | 边界（不做）      |
| 无 app realm 生产 Web 站点                                         | Q-App 首期只能测试 Web / e2e 验收，不能对真实用户开放「小程序扫码登录 app realm Web」 | Q-App 仍按 P1 交付测试链路；生产入口需所有者决定是否新建 app realm Web 页面；若实际要扫 admin-web，属跨 realm 确认，当前不做，先补授权模型                                                                                                                                        | 产品缺口          |
| OTP 成本 / 短信轰炸                                                | 发送端与验证端被滥用，成本失控                                                        | 标识 + IP + 设备 + 全标识 + 通道日预算多层限流；60s 冷却；失败锁码；告警；不引入小程序不可用的图形验证码                                                                                                                                                                          | B2 / B4           |
| 密码 KDF 依赖与 CPU DoS                                            | 新增原生依赖可能影响构建 / 审计；KDF 计算阻塞连接                                     | 优先 Argon2id，构建 / 审计不过则 scrypt；短事务读 identity，不在 KDF 期间持有连接；限流前置                                                                                                                                                                                       | B4                |
| R3-B1 / R3-B2 已完成（剩余风险：极端时序 / 过期数据残留）          | 多副本踢人 / 策略失效在极端时序下仍非绝对；清理窗口内仍可能有短暂过期数据残留         | B1 事件总线 + reconcile 已落地；B2 清理任务 + 指标已落地；Q4 SSE 的前置（R3-B1）已满足                                                                                                                                                                                            | R3（已缓解）      |
| 测试基建与真实端漂移                                               | 单测 / 集成绿但真实端失败（T1 的历史教训）                                            | T 建真实子进程与无 cookie 原生夹具；每批至少一条跨层用例；禁止用浏览器客户端冒充原生端                                                                                                                                                                                            | T                 |
| 抗截图 / 抗翻拍是成本提升不是硬边界                                | 若当成安全需求，会得到误报高、可绕过、无法验收的控制；可能误伤相册测试与无障碍用户    | 只做风险提示 / 提高成本；P0 仍靠短 TTL + 一次性 + 发起端绑定 + `matchCode` + 显式确认；Q5 正式 won't-do（O-19；真实风险出现再评估）                                                                                                                                               | Q5（won't-do）    |

## 6. 与历史微信文档的关系

- [微信生态接入路线图](./wechat-ecosystem-roadmap.md) 与
  [小程序微信 Auth 子计划](./auth-miniapp-wechat-plan.md) 是**历史文档**：它们的微信外部登录、
  Web 微信 OAuth、手机号快速验证、微信扫码等前瞻部分**已取消**，不再作为路线。
- 基础 openid 能力不在取消范围：openid 模块、`sys_user_wechat` 表、openid 绑定与小程序 openid
  登录保留，默认开关关闭；打开后按既有行为工作，但不再扩展高级生态。
- 两份文档中的 Batch A / Batch B 实施记录、微信错误码与测试仍可作为 legacy 代码的证据；
  不得据此恢复微信高级生态，也不得把基础 openid 说成「已取消」。
- 小程序登录的当前口径以本文与 [App realm 登录计划](./auth-app-realm-otp-plan.md) 为准：
  OTP / 账号密码是主路径，基础 openid 登录是开关控制的可选项；
  小程序业务与框架路线以 [小程序路线图](./miniapp-roadmap.md) 为准。
- 微信模块的处理：基础 openid 保留、默认关闭、只维护不扩展；高级生态不实现、不恢复。若要删除
  基础 openid 或 `sys_user_wechat`，另立清理批次并先确认历史测试与数据迁移。

## 7. 完成定义与维护

### 7.1 批次完成定义

一个批次只有同时满足以下条件才算完成：

1. 代码与测试在工作区通过，且本批门禁全绿；
2. 至少一条真实 HTTP / 真实 PG/Redis（或 e2e）用例覆盖本批主链路；
3. 回滚 / 开关已验证或写明不可热回滚的部署回滚路径；
4. 文档（错误码、配置、Auth 手册、计划状态）与代码一致；
5. 夜间留痕记录范围、决策、遗留与门禁；
6. 真实设备 / Electron 批次附人工验收证据。

### 7.2 维护规则

- 本文是执行顺序真源；专项计划的接口与文件面优先于本文的概括。
- 批次状态变化时回改本文表格与路线图，不另起新篇。
- 依赖变化（尤其 K 的 admin-mobile CAP 扩展、ADR 0042 的端口 / 设备密钥口径、Q1 端点冻结）必须先回改本文，
  再允许下游批次开工。
- 不把微信高级生态重新写回路线；基础 openid 保留但默认关闭，历史文档只读。
