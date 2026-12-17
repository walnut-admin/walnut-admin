# Auth realm 隔离与能力矩阵统一设计（2026-12）

> **状态：工程收口（P0–P3 主路径 + 标准 CAP + P2 客户端 + miniapp 全量上线 + Policy Center v1 后端 + Admin UI / env 治理 + 运行期 observe/enforce / 消费接线 / 测试扩面 + 2026-12-17 收口：TOTP / app 账号互联 / app MFA / 资料扩展 / 多实例前置 / 桌面 D4b；残余人工 / 运营项见 §12 与台账 §4）** · 分支
> `feat/auth-module-audit` · 本地分支已本地提交（2026-12-17 收口共 26 个 commit `eb8ee611..b34d55f5`，未 push；实现批次 `55c65056..cef6ef77`，其后含清理、
> 文档与新波次改动，详见 git log；2026-12-17 独立多轮复审修复波次已在本地工作区完成、未提交，修复后自动化最终门禁通过）·
> 已登记 sidebar 与 [plans index](./index.md)；决策记录见
> [ADR 0043](../adr/0043-auth-realm-capability-unification-and-unified-opaque.md)、
> [ADR 0044](../adr/0044-native-cap-strategy-and-miniapp-wxwebassembly-gate.md)、
> [ADR 0045](../adr/0045-internal-typed-policy-center-evolution.md)、
> [ADR 0046](../adr/0046-backend-env-config-governance.md)、
> [ADR 0047](../adr/0047-auth-multi-instance-readiness-shared-state.md)、
> [ADR 0048](../adr/0048-totp-recovery-replay-and-app-realm-linking-mfa.md)、
> [ADR 0049](../adr/0049-desktop-loopback-progressive-enhancement-diagnostics.md)。
>
> **实施记录（2026-12-16）**：本页先行记录所有者批准的目标模型与分批设计（§1 为实施前基线）；
> P0 Policy Center-lite / 能力矩阵、P1 双域 / 自助 / 中立 QR、P2 统一 OPAQUE 与旧 app 口令硬切、
> CAP 标准接入与 P2 客户端实现均已提交到本地分支；**2026-12-16 最终新波次**（miniapp WXWebAssembly
> 全量上线 `cap-wx` + 统一 OPAQUE、严格 `opaque-v1`、Policy Center v1 后端 + Admin UI + `app_setting` 迁移 16 键、
> env / config 治理 Phase 0）与**运行期 / 配置 / 测试波次**（observeStrategy / 运行期门面 / preview 族消费接线 /
> cleanup 与 event-bus 过渡 env 退役 / 实例身份派生 / legacy 回读移除 / 观察评估只读 / 真实后端集成测试扩面）
> 与**2026-12-17 收口波次**（AU-01..04 架构收敛、AU-09 TOTP、AU-19 app 账号互联 / app MFA /
> 资料扩展、AU-18 多实例前置、AU-17 桌面 D4b、测试与文档对账）均已落地并随 2026-12-17 收口 26 个本地提交提交（未 push）。提交分组、迁移、验证读数与仍待人工 /
> 运营的事项统一见末节 §12（含 §12.5）；另有 [app_setting 迁移计划](./auth-config-policy-center-migration-plan.md)、
> [env 治理计划](./backend-env-config-governance-plan.md) 与 [最终收口计划](./auth-permission-audit-final-closure-plan.md)。
> 正文中「待实施 / 尚未实现 / 下一批」等表述保留为设计时点记录，实施结论以 §12、ADR 实施状态与当前代码为准。
>
> **2026-12-16 所有者确认（与下文待决项 / 草案差异以此为准）**：
>
> - **保留 realm 隔离 + 统一能力矩阵**（强类型声明 + 纯函数 resolver，Policy Center-lite）；
>   现阶段不引入外部策略引擎；策略字段经 seed / 配置与 admin 策略页生效（`allowed_login_channels` /
>   `require_mfa_setup` 已在策略页可编辑，2026-12-16 实现）。
> - **`admin-web` 与 `admin-desktop` 都同时支持 `admin` + `app` 两个 realm**（§9.2 Q2 已裁决为
>   开放，不再是「桌面端先保持 admin 先推荐」）；统一登录页、不选 realm，但**保留按登录方式
>   独立的既有表单**（§9.2 Q13：不重构成单一自动识别输入框）。
> - **统一 OPAQUE 口令**：admin 与普通用户均走 OPAQUE；旧 app Argon2id 及非 `opaque-v1` 格式 **硬切**、
>   不转换 / 不双写、经 OTP 重置；admin-web / mobile-app / admin-desktop OPAQUE；miniapp 原计划在
>   WXWebAssembly 验证前隐藏密码 tab / OTP-only，**2026-12-16 新波次已全量上线 `opaqueClient:true` +
>   `cap-wx` 与密码 UI**（详见 §12.4；真机兼容性清单保留）。
> - **口令强度检查**：由后端口令强度模块提供 k-anonymity 哈希前缀（弱口令 / 泄露集）查询 API；
>   客户端只发送 SHA-1 前缀，不在前端内置弱口令列表（§9.2 Q5 已裁决，替代「仅客户端规则」的
>   待决口径）。
> - **OPAQUE 开关**：保留全局 `app.auth.opaque` + 通过 `auth_client_policy` 按
>   `(realm, clientType)` 策略收窄；不新增 per-realm 独立开关（§9.2 Q12 已裁决）。
> - **公共注册只开放 app realm**；`admin` 自助注册关闭，管理员走管理端创建 / 邀请（§9.2 Q3
>   已裁决；同时修订 2026-12-15 决策 `D-01`）。
> - **扫码**：中立票 + 严格同域确认（§9.2 Q1 已裁决）；管理面 API 恒为 admin-only；菜单 / 页面 /
>   权限复用既有 realm 隔离角色 / 菜单；app 用户默认进入个人中心自助面（账号信息 / 口令 /
>   会话 / 退出 / 偏好；MFA / 身份 / 设备 / 锁屏先隐藏，§9.2 Q7 已裁决）。
> - **原生 CAP**：admin-desktop + mobile-app 标准 cap.js；CAP token 采用 cookie 优先 +
>   `X-Cap-Token` header 回落；miniapp 原计划保留等价门禁至 2027-12-31，**2026-12-16 新波次已改为
>   `cap-wx` 标准 CAP 全量上线并移除等价例外 / 2027 门禁（例外登记表为空）**；§9.2 Q9 已裁决，详见
>   ADR 0044、§12.4 与 [spike 记录](./miniapp-wxwebassembly-cap-opaque-spike.md)。
> - **记住我**：所有者 2026-12-16 决定（O-10）**保留既有加密保存口令行为，所有用户一致**
>   （admin realm 与后续在 admin-web / admin-desktop 登录的 app realm 普通用户；小程序仍只记
>   用户名、不保存密码），接受残余风险（同源 XSS / 本地解锁用户等可解密；OPAQUE 不阻止重放），
>   不改为「仅记用户名」；§9.2 Q11 已决。
> - **观察与回滚**：admin native 登录 30 天观察，miniapp / mobile-app 分别监控 / 回滚；默认阈值
>   （24h 登录失败 > 5% 或 2×7 日基线；15min 4012x / RT reuse > 1% 或 2×基线；MFA verify 失败率
>   > 5% 或 2×基线，指标 `walnut_auth_mfa_verify_total` 已落地；任何确认事件 / 人工 incident）；auth 后端 owner 负责、值班可通过
>   > admin API 停用 `(realm, clientType)` 策略、周报；见 [Runbook](../backend/permissions/runbook.md)。
> - **多实例**：工程前置已随 2026-12-17 收口闭环（AU-18 / ADR 0047），实际多副本部署 / staging 演练 / 30 天观察为外部发布门禁；独立评估见 [多实例就绪评估](./auth-multi-instance-readiness.md)；
>   **移动端**：本轮不做商店发布，debug APK 侧载 + [真机验收清单](./mobile-app-real-device-acceptance-checklist.md)。
>
> **定位**：按所有者已拍板的方向，给出「realm 继续做隔离边界、能力矩阵统一收敛」
> 的目标模型、现存实现差距、统一 OPAQUE 口令方案、admin-web 双 realm 与扫码矩阵、
> 策略层收敛评估、分批迁移与回滚、测试矩阵与待决问题。
>
> **前置阅读**：
> [账号定 realm（K7）计划](./auth-realm-from-account-plan.md)、
> [App realm 登录计划](./auth-app-realm-otp-plan.md)、
> [自建扫码 / 设备登录计划](./self-built-qr-device-login-plan.md)、
> [Auth 内核重构计划](./auth-kernel-refactor-plan.md)、
> [Auth R2 策略管理计划](./auth-r2-policy-management-plan.md)、
> [登录与账号域](../backend/permissions/login-account.md)、
> [Token 与会话](../backend/permissions/token-session.md)、
> [权限与安全总览](../backend/permissions/index.md)、
> [错误码目录](../backend/permissions/error-codes.md)、
> [小程序无 WASM 密码登录调研](../industry-research/miniapp-password-login-without-wasm-research.md)。
>
> **口径**：§1 实施前现状基于 `d8eba3f3` + Round 2 本地提交（`5bb3cba5..65936b1d`，未 push）快照；
> 实施后结论以 §12 与当前代码为准；行号会移动，**代码判断以符号名为准**。
> 既有决策 [D-01（OTP 注册域由可信载体决定）](./auth-module-audit-2026-12-15-decisions.md)
> 在 admin-web 双 realm 下不再成立，本计划以「registration policy + 默认 app 域」取代，
> 下文 §3.4 明确标注。
>
> **一句话目标**：把「谁是谁（realm）」与「怎么登录、能不能做某动作（载体能力 + 策略）」
> 彻底拆开。realm 只决定**账号属域、数据隔离、角色 / 菜单域、默认安全下限与默认角色**；
> 登录方式、MFA 义务、注册域、CAP / Sign / Device 门槛、扫码确认规则全部由
> **显式、可单测、默认拒绝的声明与策略** 推导，不再散落成 `realm === 'admin'` 分支。

## 0. 结论速查

| #   | 问题                                    | 结论                                                                                                                                                                                                                                                                                                  | 详见            |
| --- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| 1   | realm 还要不要保留                      | **保留**。realm 继续是账号域 / 权限域 / 数据隔离边界：`sys_user.realm`、角色与菜单的 realm 过滤、`DataScope` 的角色域过滤、默认安全下限、默认角色都按 realm 分。**不**做跨 realm 账号桥接、**不**合并 `admin` / `app` 数据面。                                                                        | §2              |
| 2   | 什么要统一                              | 口令只保留 **OPAQUE 一种**（admin + app 共用同一套协议、端点、存储格式与客户端实现）；admin-web 成为唯一 Web 应用，同时承载 admin / app 两个账号域；登录入口、能力探测、扫码规则、注册 / MFA / CAP / Sign / Device 义务由统一策略层按 `(realm, carrier, channel)` 声明推导。                          | §2、§4、§5      |
| 3   | 口令怎么统一                            | 统一走 OPAQUE。登录输入支持 `userName` / 已验证邮箱 / 已验证手机号，解析到账号后以账号 `userName` 作为 OPAQUE identifier；realm 由账号决定，没有 realm 入参。现有 app Argon2id `app-password-v1` **不转换、不双写、不兼容登录**，通过 OTP → OPAQUE 重置 / 首设迁移；`/auth/app/password/*` 最终删除。 | §4              |
| 4   | 小程序 OTP-only 过渡是否保留            | **设计时点**：无标准 `WebAssembly` 时先 OTP-only。**2026-12-16 新波次已全量上线** `opaqueClient:true` + `capSolver:'cap-wx'`（密码登录 / 设置 / 修改 UI + 强度检查，CAP 等价例外 / 2027 门禁移除）；iOS / Android 真机兼容性待人工，见 §12.4 与 ADR 0044。                                            | §4.8、§6、§12.4 |
| 5   | admin-web 如何同时服务普通用户          | `admin-web` 的载体能力允许域扩为 `[admin, app]`，但默认审批 / 注册域仍是 `app`。登录页不要求用户选 realm：OPAQUE / OTP 由账号决定；扫码票支持目标 realm 与确认端矩阵。登录后菜单 / 权限 / 数据范围仍按角色与菜单、且已按 realm 隔离。                                                                 | §5              |
| 6   | 扫码怎么覆盖两域                        | admin-web 仍是唯一 Web 发起端。票新增 `targetRealm`（可空 = 中立）与 `allowedRealms` 快照；确认端严格同域：admin 会话只能确认 admin 票，app 会话只能确认 app 票；`miniapp` / `mobile-app` 的 app 会话可确认 app 域的 admin-web 票；兑换按确认账号 realm 签发会话与 cookie。                           | §5.3            |
| 7   | 要不要先做通用 Policy Center / 策略引擎 | **现阶段不做独立策略引擎**。现有 `auth_client_policy` + `AuthPolicyService` + `AuthorizationProvider` 已接近 PDP/PEP 分工，真正缺的是**统一声明与决策解析**，不是通用 DSL。先落一个纯函数、强类型、默认拒绝的 auth 策略解析层；保留未来替换为 Policy Center 的端口与触发条件。                        | §3              |
| 8   | 原生端 CAP                              | `mobile-app` / `admin-desktop` 接入标准 cap.js 并删除 native 例外；**2026-12-16 新波次**：`miniapp` 经 WXWebAssembly 接入标准 CAP（`capSolver:'cap-wx'`）与统一 OPAQUE，原 2027 等价门禁 / 例外已移除（例外登记表为空）；DevTools 闭环通过，真机兼容性待人工。                                        | §6、§12.4       |
| 9   | 多实例、账号互联、app MFA、昵称         | **设计时点**均不在本计划、多实例延后、账号互联 / app MFA / 资料扩展暂停；**2026-12-17 收口已更新**：多实例工程前置已闭环（ADR 0047，外部发布门禁待执行）；账号互联 / app MFA / 资料扩展已实现（AU-19 / ADR 0048）；见 §12.5。                                                                         | §2.4、§9、§12.5 |
| 10  | 迁移代价与顺序                          | 先策略收敛（无用户可见变化）→ admin-web 双 realm 与扫码 → 统一 OPAQUE 与旧口令切换 → 清理旧端点 / 依赖 / 策略行。每阶段带策略行 kill switch、迁移 DOWN 与回滚说明。                                                                                                                                   | §7              |

## 1. 实施前现状盘点（代码事实，2026-12-16；历史基线）

### 1.1 三维模型与当前载体画像

`packages/platform-any/contract/src/client.ts` 已把三维身份拆出：`Realm`（账号 / 权限域）、
`ClientType`（载体形态）、`LoginChannel`（登录通道）。但「载体能做什么」与「载体允许承载哪个域」
仍混在同一个 `CLIENT_PROFILES` 里：

| clientType      | RT 通道 | CAP 通道 | 签名通道  | mfaVerify | qrConfirm | 当前 allowedRealms | 当前 registrationRealm |
| --------------- | ------- | -------- | --------- | --------- | --------- | ------------------ | ---------------------- |
| `admin-web`     | cookie  | `cap-js` | `browser` | true      | true      | `[admin]`          | `admin`                |
| `admin-desktop` | cookie  | `null`   | `browser` | true      | true      | `[admin]`          | `admin`                |
| `miniapp`       | body    | `null`   | `session` | true      | true      | `[app, admin]`     | `app`                  |
| `mobile-app`    | body    | `null`   | `session` | true      | true      | `[app, admin]`     | `app`                  |

当前登录通道 × realm 矩阵（`LOGIN_CHANNEL_ALLOWED_REALMS`）：

| 通道           | admin | app | 现行端 / 备注                                                                                                   |
| -------------- | ----- | --- | --------------------------------------------------------------------------------------------------------------- |
| `otp`          | 是    | 是  | 四端均可（端点 metadata 放行四端）                                                                              |
| `opaque`       | 是    | 否  | 仅 `admin-web` / `admin-desktop`；`login/*` 与全部口令自助端点都硬编码 `@RequireRealm(ADMIN)`                   |
| `app-password` | 否    | 是  | 仅 `miniapp` / `mobile-app`；Argon2id 哈希存 `sys_user_identity`，`metadata.format='app-password-v1'`           |
| `wechat`       | 否    | 是  | 仅 `miniapp`；legacy、默认关闭                                                                                  |
| `oauth`        | 是    | 否  | `admin-web` / `admin-desktop`（Google / GitHub / Gitee）                                                        |
| `qr`           | 是    | 否  | 票 / 状态 / 取消 / 兑换仅 Web 与桌面；scan / confirm 允许四端，但 `@RequireRealm(ADMIN)` 且票内绑定固定为 admin |

当前 realm 安全下限（`REALM_SECURITY_FLOOR`）与义务默认值：

- `admin`：`requireDevice=true`、`requireSign=true`、`requireMfa=true`；**仅非浏览器载体的
  `createDefaultClientPolicy` 才把 `requireMfa` 设为 true**；浏览器 admin-web 的 `requireMfa`
  默认 false，但 `mfa.guard` 仍会在用户未绑定 MFA 时抛 40114（`admin realm` 的守卫分支）。
- `app`：`requireDevice=true`、`requireSign=true`、`requireMfa=false`。
- 原生端 CAP 例外在 `auth-admission-overrides.ts` 中按端点 + 声明端显式登记（owner / expiresAt），
  并带 `requiresSignAndMfa` 的 admin 等价门禁；这是当前最小可行做法，但仍是**按 realm 特判**。

### 1.2 已经硬编码的 realm 分支（本次要收敛的对象）

| 位置                                                                  | 现状                                                                                                                                                                 | 问题                                                                                                  |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `contract/src/client.ts`                                              | `allowedRealms` / `registrationRealm` 与载体能力放在同一 profile；`LOGIN_CHANNEL_ALLOWED_REALMS` 是静态矩阵                                                          | 能力与策略耦合；admin-web 无法承载 app；registrationRealm 无法表达「同载体双域」                      |
| `auth-policy.service.ts`                                              | `evaluateMfa` 用 `adminRealm ? ... : ...`；`evaluateCap` 多处 `Realm.ADMIN` / `Realm.APP` 回退与 `adminNativeOnly` 分支；`evaluateCap` 默认回落 admin-web 最严档位   | 策略语义难一眼验证；新增载体 / realm 要改多处分支，测试矩阵易漏                                       |
| `mfa.guard.ts`                                                        | `if (!requireMfa && realm === Realm.APP && !isBrowserClientType(clientType))` 放行未绑 MFA 的 app 原生端                                                             | 用 realm 判断「是否要求 MFA 绑定」，而非显式策略字段                                                  |
| `client-policy.validation.ts` / `client-policy.service.ts`            | `admin realm` + 非浏览器 -> `requireMfa` 强制 true 的校验与 floor；`REALM_SECURITY_FLOOR[Realm.ADMIN]` 最后兜底                                                      | 规则正确但表达为 realm 判断；app MFA 一旦开启需要再改分支                                             |
| `otp.service.ts`                                                      | `resolveRegistrationRealm(clientType)` 由 `profile.registrationRealm` 推导；admin 域另看 `adminSignup` + `evaluateRealmEntry`；`app-otp` metadata                    | admin-web 放开 app 后，同一载体不能靠 profile 决定注册域；`adminSignup` 与 `newUserSignup` 语义会冲突 |
| `auth-password.service.ts`（forget）                                  | `findResetTarget` 硬编码 `user.realm === Realm.ADMIN`；forget 端点 `@RequireRealm(ADMIN)`、仅 Web / 桌面                                                             | app 用户无法通过 OTP 重置口令，迁移无出口                                                             |
| `opaque.user.controller.ts`                                           | 所有端点 `@RequireRealm(ADMIN)`；`login/*` 仅 `admin-web` / `admin-desktop`；`login/start` 只按 `userName` 查找，返回原始 string                                     | app 用户无 `userName` 概念；无法返回 canonical OPAQUE identifier                                      |
| 旧 app-password 模块（controller / service，已移除）                  | 独立 `Argon2id` 口令、独立 `/auth/app/password/*`、独立限流键与 `APP_PASSWORD_SET` 操作                                                                              | 与 OPAQUE 长期并存即「双口令真源」                                                                    |
| `login-intent.qr.service.ts` / `login-intent.ticket.service.ts` / Lua | `assertConfirmerRealm` / `assertAdminIntent` / consume Lua 全部写死 `realm === 'admin'`；`login-intent.audit.ts` 固定 `realm: Realm.ADMIN`                           | app 域票无法流转；审计 realm 不能反映实际账号域                                                       |
| `qr.controller.ts`                                                    | 全部端点 `@RequireRealm(ADMIN)`；scan / confirm 静态允许四端                                                                                                         | app 会话无法确认 app 票；也无法表达目标 realm                                                         |
| `mfa.guard` / `cap.guard` / `sign.guard` / `realm.guard`              | 多处以 `request.user.realm === Realm.APP ? ... : ...` 读默认；`generateAuthTokens` 用 `!isBrowser && requireCap` 拒绝签发                                            | 载体能力判断应看 `capSolver` 能力，而非「浏览器 / 原生」二元与 realm                                  |
| 管理端 API 的 `@RequireRealm(ADMIN)`                                  | `/system/user`、`/system/role`、`/system/menu`、`/system/device`、`/system/user/identity`、`/system/user/device`、`/system/user/lock`、MFA、auth-policy 等           | 需要区分「管理面保持 admin」「自助面可双域」；当前没有统一分类与漂移门禁                              |
| `admin` 前端                                                          | `x-client-type` 固定 `admin-web`；登录页 tab 由 `public settings` 的 `opaque/email/phone/qrcode` 决定；`/me` 页默认认为 admin 端可用；header 固定跳 `{ name: 'Me' }` | 没有统一能力探测；app 用户登录后可能掉进无菜单 / 无权限页；`/me` 子 tab 依赖 admin-only 端点          |
| `app-password` / `app.auth.password`                                  | 独立设置项 `app.auth.password`、seed 默认关闭、miniapp 有密码 tab / 设置页；mobile-app 密码 tab 占位                                                                 | 与统一 OPAQUE 的目标冲突；miniapp 无 WASM 下必须关闭密码入口                                          |

### 1.3 现有 admin / app 口令存储与端点

- **admin**：`sys_user_identity(type='password', purpose='login')`，`value` 为 AES-256-GCM 加密后的
  **OPAQUE registration record**；`metadata` 目前为 `{}`；`AuthOpaqueCoreService` 负责 start / finish /
  register / change；口令自助端点 `/auth/opaque/user/*`；管理员代操作 `/auth/opaque/admin/*`；
  重置走匿名 OTP `password/forget/{send,start,finish}`，TOTP/OTP reauth ticket 绑定 `sid`。
- **app**：同一张表同一 `(userId, type='password', purpose='login')`，但 `metadata.format='app-password-v1'`，
  `value` 是 AES 加密的 Argon2id JSON（`salt/hash/params`）；端点 `/auth/app/password/{login,set,change}` +
  `reauth/otp/{send,verify}`；登录标识是手机号 / 邮箱 canonical（`type` + `identifier`）；
  失败限流三档（标识 + IP / 设备 / 标识全局），KDF 前检查。
- **不兼容事实**：OPAQUE registration record 不能反推 Argon2id 哈希；同一行不能同时存两套 verifier；
  Argon2id 行无法直接变成 OPAQUE record（**除非服务端在某个时刻拿到明文口令**，见 §4.5 为何不做透明转换）。

### 1.4 当前扫码（Login Intent QR）

- 状态机：`login-intent.ticket.service.ts` 用 Redis Lua 原子迁移 `PENDING → ATTACHED → APPROVED → CONSUMING → CONSUMED`；
  票值有 `web`（deviceId / clientType / origin / uaLabel / region / ipHash）、`attach`（userId / realm /
  deviceId / clientType / sid）、`approve`（userId / realm / method）；键只有 `sha256(handle)`。
- 规则：create 只接受 Web 载体；scan / confirm 需要已登录会话，但服务层**显式校验
  `confirmer.realm === 'admin'`**，consume Lua 又校验 `attach.realm/approve.realm === 'admin'`；
  exchange 用票内 `web.clientType` 重建上下文，`user.realm` 即 admin。
- 审计：`login-intent.audit.ts` 的 `emit` 与 `sys_log_auth` 写死 `realm: Realm.ADMIN`；
  `login-intent.qr.service.ts` 的 `assertExchangePreflight` 只对 admin realm 做 40109 预检。
- 客户端：admin web 有发起端 + 确认页；miniapp / mobile-app 有扫描确认页，但
  `miniapp/pages/scan/entry.ts` 只对 admin 会话显示入口；`mobile-app/http/clientType.ts` 将
  `AuthRoutes.QR` 列入 `ADMIN_REALM_ONLY_PREFIXES`，app 会话在客户端就被拒绝（服务端也会拒绝）。

### 1.5 admin web 与菜单 / 自助面现状

- `apps/admin` 的动态路由来自 `GET /auth/permissions`（`permissionRouteTree` / `permissionMenuTree`）；
  服务端 `SysMenuSharedService.getCorePermissions` 已按 `user.realm` 过滤菜单，root 的全量短路也只覆盖本 realm。
- seed 中 app realm 只有两条菜单：根 catalog `menu:catalog:AppSelfService:app`（`path=app`、`is_show=false`）
  与一个 permission element `system:user:updateProfile`；**没有可渲染的页面 / 路由**，`app-user` 角色也只绑定该 element。
  admin-web 登录后 `AppCoreFn1` 若 `permissionRouteTree.length === 0` 会进「无权限」页；即便有权限，
  `indexMenuName` 也无法指向一个可进入的 app 自助页。
- 自助端点现状：
  - `/auth/permissions`、`/system/user/me/*`、`/auth/sessions` 已是 `@AuthenticatedOnly()`（双域共用，有
    `app-realm-self-service.drift.spec.ts` 守卫）；
  - `/system/user/preference` 的写入、`/system/user/identity`、`/system/user/device`、`/system/user/lock`、
    `/system/user/mfa/*`、`/system/user/lock/*` 等多是 `@RequireRealm(ADMIN)`；MFA 因子能力目前仍是 admin-only；
  - `/system/user`、`/system/role`、`/system/menu`、`/system/dept`、`/system/auth/policy` 等管理面均 `@RequireRealm(ADMIN)`。
- 管理端角色 / 菜单 DTO 已支持 `realm`（创建时可选 `app`，但非 root 不可写 app 域），但 **admin 前端表单尚未暴露
  realm 选择**；`app-user` 的默认角色是 `app` realm 的 `SELF` + 零菜单（仅有 `updateProfile` element）。

### 1.6 现有策略 / 配置层盘点

| 层                                               | 现在管什么                                                                                                                                                   | 优点                                                                                          | 局限（与本计划的关系）                                                                                                       |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `@walnut/contract` 静态声明                      | `Realm` / `ClientType` / `CLIENT_PROFILES` / `LOGIN_CHANNEL_ALLOWED_REALMS` / `REALM_SECURITY_FLOOR` / `createDefaultClientPolicy`                           | 前后端共享、快照测试、零运行时依赖、最易保证安全不变量                                        | 混入「能力」与「策略」；`allowedRealms` / `registrationRealm` 不能表达双域 Web；部分判断散落到 server 服务里                 |
| `auth_client_policy` + `AuthClientPolicyService` | 每 `(realm, clientType)` 一行：并发、会话上限、新登录策略、绝对 TTL、`require_device/sign/cap/mfa`、`status`；行 > env > 默认 + realm floor + security floor | 已有管理 CRUD、乐观锁、审计、reason、跨实例事件总线、诊断、seed parity 门禁；是天然的策略落点 | 缺登录方式白名单、MFA 绑定门槛、注册策略；`applyRealmFloor` / `applySecurityFloor` 与 `AuthPolicyService` 分支复杂           |
| `app_setting` + `AppSettingsCache`               | 通道开关、OTP 参数、`app.auth.opaque`、`app.auth.password`、`app.auth.qrcode`、`app.auth.wechat`、`app.auth.mfa`、功能角色等                                 | 设置页可改、缓存读快、已有静态设置约束                                                        | 全局而非按 realm / 载体；`newUserSignup` 与 `adminSignup` 在双域共享入口下语义冲突；进程内 memo 仅单实例安全（多实例已延后） |
| `AuthPolicyService`（准入 PDP）                  | entry / access / obligation（CAP / Sign / MFA / Device / Risk / StepUp）；静态 native override 表                                                            | 已有统一决策形状、reason 枚举、fail-closed readFailed 语义、单测好写                          | 决策形状内仍有大量 `Realm.ADMIN` 特判与 `adminNativeOnly` 回退分支；缺少载体能力字段的统一输入                               |
| `AuthorizationProvider`（RBAC 端口）             | 角色 / 权限 / 数据范围描述符；`sys_user_role` / `sys_role_menu` / `sys_menu` 实时推导                                                                        | 已抽象为端口，Guard 不直接依赖仓储；realm 过滤完整                                            | 是**授权**（能否做 / 看哪些行），不是登录方式 / 载体能力策略；不应并入 auth 策略引擎                                         |
| `DataScopeService` / RLS                         | 角色六档数据范围、部门子树、角色域过滤、RLS 第二层                                                                                                           | 与 realm 域过滤绑定、已有 AGENTS 与文档约束                                                   | 同样属于资源访问策略，不应被 auth policy 重写；本计划不改其语义                                                              |
| `LoginIntent`（QR / device）                     | 扫码状态机、绑定校验、消耗预检、审计                                                                                                                         | Lua 原子、迁移清晰、已有测试                                                                  | 票没有目标 realm 与允许域快照；realm 校验写死 admin                                                                          |

## 2. 目标模型

### 2.1 五个概念严格分层

1. **Realm（账号域 / 权限域）**：`sys_user.realm` 是唯一权威；决定默认角色、角色 / 菜单 / 权限的域过滤、
   数据权限角色域过滤、默认安全下限、QR 确认的域边界与审计域。realm 不是载体、不是租户、不是登录方式。
2. **Carrier / ClientType（载体能力）**：只描述**技术上能做什么**：RT 交付通道（cookie / body）、
   CAP 求解器能力、签名通道、是否具备 MFA 因子 UI、是否具备 QR 确认 UI、是否具备 OPAQUE 运行期
   （WASM / WebCrypto 等）、是否具备 Web OAuth。**不描述它是哪个 realm 的端。**
3. **Login channel / method（登录方式）**：OTP、OPAQUE、QR、OAuth、WeChat legacy 等；
   「通道能否服务某 realm / 载体」是声明，不是业务服务里的 `if`。
4. **Credential（凭据）**：统一 OPAQUE registration record（口令），OTP 验证码 / ticket，二维码 ticket，
   OAuth subject；凭证的格式与生命周期独立于 realm。
5. **Policy（运行时策略）**：默认值 + `auth_client_policy` 行 + `app_setting` + 声明矩阵，产出
   「允许 / 拒绝 / 义务 / 理由 / 策略版本」；所有决策默认拒绝（未知 realm / 载体 / 通道 / 规则即拒绝）。

### 2.2 目标载体能力矩阵

把现有 `CLIENT_PROFILES` 拆成「能力」与「允许域策略」两部分：

| clientType      | RT 通道 | CAP 求解能力                            | 签名      | MFA UI | QR 确认 UI | OPAQUE 客户端能力                   | 静态允许域上限（策略只能收窄，不能扩大） |
| --------------- | ------- | --------------------------------------- | --------- | ------ | ---------- | ----------------------------------- | ---------------------------------------- |
| `admin-web`     | cookie  | `cap-js`                                | `browser` | 有     | 有         | 有（浏览器 WASM / WebCrypto）       | `[admin, app]`                           |
| `admin-desktop` | cookie  | 暂保持无（按现状；是否接标准 CAP 另议） | `browser` | 有     | 有         | 有（Chromium WebView，随 admin 包） | `[admin]`（见 §9 待决 Q2）               |
| `miniapp`       | body    | 待 `WXWebAssembly` 验证（当前无）       | `session` | 有     | 有         | **无**（待验证，见 §6）             | `[admin, app]`                           |
| `mobile-app`    | body    | 标准 `cap-js`（P1 接入；当前过渡期无）  | `session` | 有     | 有         | 有（WebView WASM 待实测确认）       | `[admin, app]`                           |

> 「静态允许域上限」是安全天花板，运行时 `(realm, clientType)` 策略行可以 `status=false` 或
> `allowed_login_channels` 收窄；**任何策略行 / env 都不能超过上限**。策略读取失败时按上限 +
> 最严档位 fail-closed（见 §2.5）。

### 2.3 目标登录通道矩阵

| 通道                 | admin | app | 允许载体                                                                | 说明 / 变化                                                                                |
| -------------------- | ----- | --- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `otp`（sms / email） | 是    | 是  | 四端                                                                    | 保持；共享端点，realm 由账号决定；注册默认落到 app（见 §2.6）                              |
| `opaque`             | 是    | 是  | `admin-web`、`admin-desktop`（admin）、`mobile-app`；`miniapp` 暂不支持 | 从 admin-only 扩为双域；`miniapp` 由 `opaqueClient: false` 挡在能力层，不靠 realm 分支     |
| `qr`                 | 是    | 是  | 发起端：`admin-web`（admin-desktop 仅 admin）；确认端：四端（同域确认） | 新增目标 realm / 允许域 snapshot 与同域网关，见 §5.3                                       |
| `oauth`              | 是    | 否  | `admin-web`、`admin-desktop`                                            | 既有 admin 能力；是否允许 app 通过 OAuth 登录不在本计划（默认保持 admin-only，可策略关闭） |
| `wechat`             | 否    | 是  | `miniapp`                                                               | legacy、默认关闭，不扩展                                                                   |
| `app-password`       | 否    | 否  | —                                                                       | **废弃并移除**；不再作为长期通道（见 §4.6）                                                |

### 2.4 realm 专有 vs 统一：边界表

| 维度                                                        | 归属                     | 目标口径                                                                                                                                                                |
| ----------------------------------------------------------- | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 账号主行 `sys_user.realm`                                   | realm 专有               | 不变；账号不能通过换入口改 realm                                                                                                                                        |
| 角色 / 菜单 / 权限码的 realm 过滤                           | realm 专有               | 不变；`app` 用户只拿 app 菜单；管理面 API 与菜单仍 admin 域；跨域残留 junction 不放大权限（现有门禁保持）                                                               |
| 数据范围 / RLS / 部门域                                     | realm 专有               | 不变；`DataScope` 只认同 realm 角色；app-user 默认 `SELF`；本计划不改数据权限语义                                                                                       |
| 默认角色                                                    | realm 专有               | admin 走 `app.functional.role.defaultRole`；app 走 `app-user`；保持 `createForAuthUser` 的显式 realm 入参                                                               |
| 默认会话绝对 TTL / 会话上限 / 并发策略                      | 按 `(realm, clientType)` | 保持表驱动；新增 `(app, admin-web)` 行；默认值可在 `REALM_POLICY` 声明中按 realm 给出                                                                                   |
| realm 安全下限                                              | realm 声明               | admin：MFA 必须（非豁免场景），device/sign 必须；app：device/sign 必须、MFA 可选（app MFA 暂停）。由 `REALM_POLICY` 显式数据字段表达，不再散落 `if (realm === 'admin')` |
| 登录口令凭据                                                | **统一**                 | OPAQUE 唯一格式 + 统一端点 + 统一客户端；realm 只影响账号解析后的准入策略                                                                                               |
| 登录表单 / 能力探测 UX                                      | **统一**                 | 登录页不选 realm；OPAQUE / OTP 账号决定 realm；能力端点返回载体能力 + 通道可用性                                                                                        |
| 登录入口 / MFA / 注册 / CAP / Sign / Device 义务            | **统一策略**             | 由 `REALM_POLICY` + `LOGIN_CHANNEL_POLICY` + `auth_client_policy` + 能力字段解析，默认拒绝                                                                              |
| 扫码目标 / 确认 / 兑换                                      | **统一规则**             | 同一状态机支持 `targetRealm` / `allowedRealms` / 同域确认矩阵；不再写死 admin                                                                                           |
| 管理面接口（用户 / 角色 / 菜单 / 策略 / 日志）              | **admin 专有**           | 保持 `@RequireRealm(ADMIN)`；app 用户即使被授予 app 菜单也不会通过管理面接口（见 §5.4）                                                                                 |
| 自助面接口（profile / sessions / password / preference 等） | **双域统一**             | 改为 `@AuthenticatedOnly()` + 所有权 / 权限校验；按需开放，不扩大到管理面                                                                                               |
| 多租户 / 多实例 / 账号互联 / app MFA / 昵称                 | **不在本计划**           | 维持现状 / 登记待触发；不得顺手引入                                                                                                                                     |

### 2.5 realm 安全下限与策略失败语义（数据化）

建议把 `REALM_SECURITY_FLOOR` 升级为显式 `REALM_POLICY` 声明（仍放在 `@walnut/contract`，
前后端共享、快照测试、server 只读）：

| 字段                          | admin                            | app                                   | 用途                                                                                      |
| ----------------------------- | -------------------------------- | ------------------------------------- | ----------------------------------------------------------------------------------------- |
| `securityFloor.requireDevice` | true                             | true                                  | 下限：行值 / env 不能把它降为 false                                                       |
| `securityFloor.requireSign`   | true                             | true                                  | 同上                                                                                      |
| `securityFloor.mfa`           | `required`                       | `optional`（app MFA 暂停）            | 「是否必须完成 MFA」的域下限；admin native 强制 true，admin web 保持既有 visitor 豁免口径 |
| `mfaSetupRequired`            | true                             | false                                 | 未绑定 MFA 的用户是否被 `mfa.guard` 拦（替代 `realm === APP && !browser` 特判）           |
| `visitorMfaExempt`            | 当策略 `requireMfa=false` 时允许 | 当策略 `requireMfa=false` 时允许      | 保持 visitor-only 豁免语义；`requireMfa=true` 时绝不豁免                                  |
| `policyFailureMode`           | `strict`（读失败按最严）         | `floor`（读失败按域下限，不默认放行） | 把所有「策略不可用怎么办」写成数据；未知值按 `strict`                                     |
| `defaultSessionTtlSeconds`    | 7 天                             | 30 天                                 | 现有默认值上移到声明表                                                                    |
| `defaultRoleKey`              | `defaultRole`（设置）            | `app-user`                            | 注册默认角色，仅声明 / 引用                                                               |

MFA / CAP / Sign / Device 的决策输出仍保持现有 `IWalnutAdminAuth*Decision` 形状（`allow` / `obligations` /
`reason` / `policyVersion`），只是输入由统一解析器产出：`requireMfaSetup` 与 `requireMfa` 分开，
`cap` 看 `carrier.capSolver !== null` 且策略 `requireCap`；**不再用 `isBrowserClientType` 代替 CAP 能力**。
`generateAuthTokens` 中「原生端 `requireCap=true` 不可签发」的闸改为：
「`!carrierSupportsCap(clientType) && policy.requireCap` 不可签发」——mobile-app 接上标准 CAP 后即可
正常在 `requireCap=true` 的策略下登录；desktop / miniapp 若未具备 cap 能力仍会被该闸拦。

默认拒绝规则：

1. 未登记的 realm / clientType / channel / capability：拒绝，不回落「默认 admin」。
2. 策略行 / env / 声明缺字段：按声明默认，但不能高于静态上限；读失败按 `policyFailureMode`。
3. 注册 / 扫码 / 登录入口遇到策略读取失败：入口拒绝（`40122` / `policy_read_failed`），不把读失败
   当成默认启用（保持 2026-12-15 D-05 的口径）。
4. 任何新矩阵（通道 × realm、载体 × realm、QR 确认矩阵）都必须有纯函数全矩阵测试；未列为 true 的组合即 false。

### 2.6 注册策略目标（取代 D-01 的载体推导）

现状 `resolveRegistrationRealm(clientType)` 让 `admin-web` 默认注册 admin，靠 `adminSignup` 兜底。
admin-web 同时服务两域后这条路走不通：登录页没有 realm 选择器，同一个新手机号既能被当成普通用户，
也可能被配置成管理员。

目标：

- **默认自助注册域恒为 `app`**（所有载体、OTP / 后续可获得注册能力的通道）；`app-user` 默认角色。
  这是普通用户经 admin-web / 小程序 / App 注册的唯一默认路径。
- **admin realm 不通过统一登录入口自动建号**：新管理员由管理端创建 / 邀请或显式后台操作；
  `adminSignup` 语义降级为「管理员配置通道的显式开关，只在专门管理面 / 邀请流程消费」，
  不允许由匿名共享登录入口凭 identifier + 开关自动创建 admin。若所有者坚持保留自助 admin 注册，
  必须额外引入明确的 `registrationRealm` 策略与专用入口，不能复用普通登录页（见 §9 Q3）。
- 策略表达：`LOGIN_CHANNEL_POLICY[channel].registration` 声明 `allowedRealms` / `defaultRealm`；
  运行时叠加通道开关（`app.auth.<email|phone>.newUserSignup`）与端策略；结果总是显式 `{ allowed, targetRealm }`，
  未知/冲突返回拒绝（`40108`）。不再由 `profile.registrationRealm` 决定真实新账号域。
- 已有账号不受影响：登录身份解析到已有用户时，realm 永远读 `sys_user.realm`。

## 3. 统一策略层 vs Policy Center / 策略引擎评估

### 3.1 结论

**不建议现在先研究或实现一个通用 Policy Center / 策略引擎（OPA / Casbin / 自研 DSL）。**
建议先做一层**内部、强类型、纯函数、可单测的 auth 策略声明与解析层**，复用现有
`auth_client_policy`、`app_setting` 与 `AuthPolicyService` 的形状；把「策略」作为数据与决策函数收口，
保留未来替换为独立 Policy Center 的端口。

理由：

1. 当前问题不是缺少通用策略语言，而是**同一件事在 contract / 服务 / guard / SQL / 客户端里各写了一份
   realm 分支**。先统一声明与 resolver 就能消除分叉，收益直接且可验证。
2. 通用引擎会引入新的服务依赖、策略同步、延迟、缓存失效、fail-closed 语义与审计复杂度；
   多实例本身还是延后项，现有 `auth_client_policy` 的跨实例事件总线与 `app_setting` 的单实例 memo
   已明确是当前边界（AU-18），现在加外部 PDP 会把边界进一步放大。
3. 已有两块好的分层不应被重写：`AuthorizationProvider`（RBAC 授权 / 数据范围）与 `DataScope` / RLS
   是资源访问决策，不是登录 / 身份策略。混进一个「万能 Policy Center」会让登录链依赖授权引擎，
   增加启动 / 故障面。
4. 现有 `auth_client_policy` 已经是按 `(realm, clientType)` 的配置真源，且有管理 CRUD、乐观锁、reason 审计、
   版本 / sources / 诊断、seed parity 门禁；缺的是**声明层与字段**，不是第二套策略存储。

判断标准：如果未来出现「多租户 / 每租户独立策略」「策略由大量非开发人员自助编辑」「需要跨服务共享 PDP」
「策略即代码 + 版本回放 + 仿真」等需求，再把本计划的声明 / resolver 契约接到 Policy Center；
**本计划定义的声明与决策输出形状就是未来的策略 schema**，到时只需替换解析实现，不动 guard 与业务服务。

### 3.2 目标策略解析层（内部 Policy Center-lite）

```text
请求事实                        声明（contract，冻结）                         运行时配置
─────────────                   ─────────────────────────────                 ───────────────
clientType  declaration         CLIENT_CAPABILITIES                            auth_client_policy
account.realm (已认证/解析后)    REALM_POLICY                                  app_setting
channel (login/reauth/forget)   LOGIN_CHANNEL_POLICY                         env（仅兜底）
endpoint metadata               QR_CONFIRM_MATRIX                            （声明默认）
device / risk / sign facts      REGISTRATION_POLICY
        │                              │                                             │
        └──────────────────────────────┼─────────────────────────────────────────────┘
                                       ▼
                    纯函数 AuthPolicyResolver（默认拒绝、无 DB / Redis 依赖）
                                       │
        ┌──────────────────────────────┼──────────────────────────────────┐
        ▼                              ▼                                  ▼
 登录入口决策                    访问 / 义务决策                       派生能力 / 管理视图
 resolveLoginEntry             resolveObligations                   getCapabilities / policy admin
 resolveRegistration           （cap / sign / mfa / device）        （source / version / reason）
 resolveQrConfirmation         resolveExchange
```

- 位置建议：声明放在 `packages/platform-any/contract/src/client.ts` 同目录的新策略声明文件（或直接扩展现
  `client.ts` 并导出）；纯函数放在 `apps/server/libs/auth/src/modules/` 下新增的 policy 模块（目录实施时创建；
  不 import guards，与现有 `AuthPolicyService`「policy 不依赖 guards」的边界一致）；Nest 适配层留在
  `AuthPolicyService`（注入 policy service / settings / config），对外决策形状保持兼容。
- 所有 `auth-policy.service.ts` / `mfa.guard.ts` / `cap.guard.ts` / `sign.guard.ts` /
  `realm.guard.ts` / `otp.service.ts` / `auth-password.service.ts` / `login-intent.*` 都调用 resolver，
  业务文件不再出现 `realm === Realm.ADMIN` 的决策分支。唯一允许出现 realm 字面量的地方是：
  声明文件本身、数据面（`user.realm` 持久化 / 迁移 / seed）、以及显式测试夹具。
- 决策输出继续带 `reason` 受控枚举、`policyVersion`（`row:version` / `default:0`）与 `readFailed` 信号；
  观测指标 / 日志复用现有形状，避免前端与审计出现第二套口径。

### 3.3 具体 schema / contract / cache / seed 变化

| 面                         | 变更                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| contract 声明              | ① `CLIENT_PROFILES` 拆能力字段：`capSolver: 'cap-js' \| 'cap-wx' \| null`、`opaqueClient: boolean`、`qrConfirm`、`mfaFactorUi` 等；`allowedRealms` 改为 `CARRIER_REALM_CEILING`（静态上限）。② `REALM_POLICY`：安全下限、`mfaSetupRequired`、`policyFailureMode`、默认 TTL / 默认角色引用。③ `LOGIN_CHANNEL_POLICY`：通道允许 realm、所需载体能力、`registration` 默认域。④ 新增 `QR_CONFIRM_MATRIX`。⑤ 更新 `LOGIN_CHANNEL_ALLOWED_REALMS` 为派生视图（或移除重复常量，保留兼容导出）。 |
| contract 路由 / DTO / 快照 | 新增 `GET /auth/capabilities`（或扩展现有能力端点）；统一 OPAQUE 登录 start DTO；更新 `packages/generated/api-types`、contract 快照、i18n 文案与错误码表。                                                                                                                                                                                                                                                                                                                               |
| `auth_client_policy` 表    | 新增 `allowed_login_channels jsonb NULL`（NULL = 按 `LOGIN_CHANNEL_POLICY` 默认；显式数组 = 白名单，空数组 = 该端禁用全部登录方式）；新增 `require_mfa_setup boolean NULL`（NULL = 按 `REALM_POLICY`；用于 app MFA 开启 / 特殊端覆盖）。原字段保留；`status` 仍是总开关。新增迁移（编号实施时顺延）追加列；实体 / repo / admin DTO / sources / diagnostics / validation 同步。                                                                                                           |
| 注册配置                   | `app_setting` 保留 `app.auth.<email\|phone>` 开关字段作为通道发送 / 验证 / 允许自助注册的开关；`adminSignup` 不再参与共享登录入口的自动建号（P3 可移除或改为管理面专用）；真实目标域由 `REGISTRATION_POLICY` 返回 `app`。若后续需要运营配置目标域，再新增 `app.auth.registration` 设置或表（不在 P0/P1 引入）。                                                                                                                                                                          |
| 密码设置                   | `app.auth.opaque` 扩为统一口令开关（`authEnable` / `register` / `change` / `forget` 对双域生效）；`app.auth.password` 标记废弃并在旧端点移除时一并删除；seed / cache 默认值同步。                                                                                                                                                                                                                                                                                                        |
| 缓存                       | `AuthClientPolicyService` 的 60s 进程内缓存键保持 `realm:clientType`；新字段自动进入 `resolveWithMeta` / `sources`；写后 after-commit 清缓存 + 事件总线广播（现有）；`readFailed` 不写缓存（现有）。`app_setting` 设置继续走既有 `APP:SETTING` + 进程 memo（设计时点单实例边界；2026-12-17 收口已通过 `app.setting.changed` 事件总线 + 重连清缓存 + 60s TTL 补齐跨实例失效）。                                                                                                           |
| seed / 迁移                | ① 新增 `(app, admin-web)` 策略行（P1 启用；默认全 NULL、`status=true`；P0 可先 `status=false` 占位）；② 保留 `(admin, miniapp/mobile-app)` 启用行；③ `(admin-web)` 的能力上限在 contract 中，不在 DB；④ seed 补 app realm 菜单 / 角色授权（§5.4）与 `sys_locale` 新文案；⑤ policy seed parity / audit 测试同步新行与列；⑥ 不改 `sys_log_auth` 历史 CHECK，保留 `password` 值用于历史审计。                                                                                               |

### 3.4 对现有决策的修订标注

- **D-01（OTP 注册域由可信载体决定 + `adminSignup` 默认关闭）**：在 admin-web 双 realm 下，
  「可信载体」不再能唯一决定注册域（同一 admin-web 同时可承载两个域）。本计划修订为：
  **载体只声明能力上限；注册目标域由 `REGISTRATION_POLICY` 决定，默认 `app`；admin 自助注册默认关闭**。
  在实现完成前，共享登录入口不得因为 `adminSignup=1` 自动创建 admin 账号（安全优先，见 §9 Q3）。
- **AU-05（原生 CAP/Lock deviceId）**：本计划覆盖其中 CAP 部分（mobile-app 标准 CAP、miniapp 待验证）；
  Lock 的原生路径仍按原台账另行处理。
- 其余审计结论（默认拒绝、策略读失败 fail-closed、refresh 错误三态、事务锁）保持不变，并作为本计划的
  验收基线。

## 4. 统一 OPAQUE 口令架构

### 4.1 原则与标识模型

- **唯一口令模型**：admin 与 app 账号都只存 OPAQUE registration record；不保留 Argon2id 登录路径，
  不做双写、不做双读、不做双 KDF。
- **唯一口令标识（OPAQUE userIdentifier）**：使用账号的 `userName`（稳定、唯一、已用于现有 admin
  OPAQUE 与 registration record 绑定）。登录输入可以不是 `userName`：
  - 输入 `userName`：直接解析；
  - 输入已验证邮箱 / 手机号：按 `sys_user_identity(type='emailAddress'/'phoneNumber', purpose='login')`
    的 canonical + alias / legacy 兼容查找（复用 `SysUserIdentitySharedService.findLoginIdentity`，
    要求 `isLoginIdentityUsable(..., { requireVerified: true })`）；
  - 解析到账号后，服务端在 start 响应中返回 canonical `userName`，客户端在 finish 时以它作为
    OPAQUE `identifiers.client`；服务端始终用 `user.userName` 与 `app.name` 做 OPAQUE 标识。
- **realm 由账号决定**：登录 start / finish 请求都**没有 `realm` 参数**。口令校验通过后，服务端读
  `user.realm`，再经统一 policy resolver 校验「载体是否允许该域 + 通道是否允许该域 + 该端策略是否启用」；
  不通过按既有语义拒绝（载体 / 通道不允许 → `40137`；端 / 方法策略关闭 → 受控 `40122` / `50301`）。
- **账号枚举防护**：未知标识、无 password 行、格式不是 OPAQUE（含 legacy app-password）、账号停用等，
  在 start 做等时假计算并统一 `40103`；不提前返回差异化错误（沿用现有 `AuthOpaqueCoreService` 的
  fake record + 等量 Redis 写路径）。finish 侧不重新暴露「账号是否存在」。
- **口令策略**：OPAQUE 服务端不见明文，强度策略只能放在客户端共享实现里统一：
  长度（沿用现有 8–128）、NFKC 归一、禁止与登录标识相同；所有 OPAQUE 客户端（admin-web、mobile-app）
  共用同一函数，并在 UI / 单测中验证。服务端可在协议层拒绝明显非法参数，但**不能**把服务端看不到的
  口令强度当作已服务端强制（在文档与安全评审中明确）。

### 4.2 存储格式与兼容规则

`sys_user_identity(type='password', purpose='login')` 保持唯一行；`value` 继续 AES-GCM 加密。

| 行形态                                           | `metadata.format`   | 读法                                                                                   |
| ------------------------------------------------ | ------------------- | -------------------------------------------------------------------------------------- |
| 新写入（admin / app / 重置 / 改密 / 管理端改密） | `'opaque-v1'`       | 唯一规范格式；记录 `algo: 'opaque'` 与协议版本                                         |
| 存量 admin OPAQUE 行                             | `{}`（无 format）   | 兼容读：无 format 且可解密为 OPAQUE registration record 的行按 OPAQUE 处理（现有行为） |
| 存量 app Argon2id 行                             | `'app-password-v1'` | **不按 OPAQUE 读取、不尝试登录**；视为「需重置口令」；不参与任何新登录路径             |
| 未来 / 未知显式 format                           | 其他值              | 一律按不可用（`40103`），不尝试猜测                                                    |

- 抽出唯一的写入 helper（例如 `AuthOpaqueCoreService.finishRegister/finishChangePassword` 共用的
  `writeOpaquePasswordIdentity(userId, registrationRecord, em)`），所有路径（注册 / 改密 / 忘记重置 /
  管理端改密）都写 `format: 'opaque-v1'`，不再出现 `metadata: {}` 与 app 格式分叉。
- 身份状态接口：`getUserIdentityStatus` / 口令状态展示需区分「有可用 OPAQUE 口令」与「仅残留 legacy
  行」；建议返回 `password.set` / `password.usable` / `password.resetRequired`（或等价字段），
  驱动前端展示「请重置 / 设置口令」。`isLoginIdentityUsable` 继续检查 `status/verified`。
- **不做透明转换**：服务端曾在旧 app-password 登录时见过明文，但利用登录瞬间的明文自动生成
  OPAQUE record 需要保留 / 处理明文并形成隐性双路径，违背「唯一口令模型」且扩大明文暴露面；
  **禁止**任何 Argon2id → OPAQUE 的离线 / 在线转换。迁移只能通过用户完成 OTP 证明后重新设置口令
  （首设 / 忘记重置）。

### 4.3 统一端点与 DTO

推荐把「公开登录」与「已登录自助」分开命名，保留 `/auth/opaque/admin/*` 作为管理端操作：

| 端点                                                           | 形态 / 守卫                                                                                          | 作用                                                                                     |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `POST /auth/opaque/login/start`（新规范）                      | `@Public` + `@AuthFlow('login')` + `@RequireRealm(admin, app)` + 载体能力/策略闸                     | 按 identifier 解析账号 → 返回 `{ start, identifier }`（identifier = canonical userName） |
| `POST /auth/opaque/login/finish`（新规范）                     | `@Public` + `@AuthFlow('login')` + 载体能力/策略闸 + OPAQUE login guard                              | 用 canonical userName + finish 验口令 → 签发 AT/RT/sessionKey                            |
| `POST /auth/opaque/login/client-error`                         | `@Public` 诊断入口；允许 admin-web / admin-desktop / mobile-app（app 无此能力时不开放）              | 上报客户端协议失败，恒 `40103`，审计脱敏                                                 |
| `POST /auth/opaque/user/reauth/start\|finish`                  | 已登录（`@AuthenticatedOnly`）+ 通道策略                                                             | 旧口令再认证，发一次性 ticket（300s，绑 userId/deviceId/sid/operation）                  |
| `POST /auth/opaque/user/reauth/otp/send\|verify`               | 已登录 + OTP 通道开关 / 限流                                                                         | 无口令 / 口令不可用用户的 OTP 再认证，发 ticket                                          |
| `POST /auth/opaque/user/register/start\|finish`（补挂 / 首设） | 已登录 + reauth ticket（operation=`register`）+ `app.auth.opaque.register` + 通道策略                | 设置 / 替换 OPAQUE record；成功后全端下线 + authzVersion INCR                            |
| `POST /auth/opaque/user/change-password/start\|finish`         | 已登录 + reauth ticket（operation=`change-password`）+ `app.auth.opaque.change` + 通道策略           | 改密；成功后全端下线 + authzVersion INCR                                                 |
| `POST /auth/opaque/user/password/forget/send\|start\|finish`   | `@Public` + `@AuthFlow('login')` + `@RequireRealm(admin, app)` + `app.auth.opaque.forget` + 通道开关 | 匿名 OTP → OPAQUE 重置；不再限定 `user.realm === admin`                                  |
| `POST /auth/opaque/admin/password/update/*\|clear`             | 保持 `@RequireRealm(ADMIN)` + `system:user:pass:update/clear` + data scope                           | 管理端改密 / 清密；写 `opaque-v1`、清 legacy 行同样生效                                  |

DTO / 契约要点：

- 新 `login/start` 请求：
  `{ identifier: string, identifierType?: 'userName' | 'email' | 'sms', start: string }`；
  兼容旧字段：若只传 `userName` 等价于 `identifierType='userName'`、`identifier=userName`。
  响应：`{ start: string, identifier: string }`（`identifier` 为 canonical userName；同时可带
  `expiresIn` 等非敏感字段，不返回 userId / realm / 账号枚举信息）。
- 新 `login/finish` 请求保持 `{ userName: string, finish: string }`（`userName` = start 返回的 canonical
  identifier）；响应保持 `AuthSuccessDTO`（与现有登录一致，含 `sessionKey` / `clientType` /
  `refreshToken` 按端通道）。
- 旧 `/auth/opaque/user/login/start|finish|client-error` 在 `admin-web` / `admin-desktop` 上保留为
  **过渡兼容别名**（返回旧 string start 形态），待所有第一方客户端切换、旧版本窗口结束后删除；
  它不再接受 app realm 新能力路径。兼容期必须有明确的删除批次与测试（见 §7）。
- 所有 OPAQUE 自助端点的 `@RequireRealm(ADMIN)` 改为 `@AuthenticatedOnly()` 或
  `@RequireRealm(ADMIN, APP)`；**载体能力**仍限制：`miniapp` 在 `WASM` 验证前不具备 `opaqueClient`，
  收到登录 / 设置 / 修改 / 重置请求由统一策略返回受控拒绝（不进入协议实现）。`admin-desktop`
  只允许 admin（若保持 §9 Q2 推荐）。

### 4.4 关键流程

**登录（admin 或 app）**：

1. 客户端收集 `identifier`（账号 / 邮箱 / 手机号）+ 明文口令，调用 `client.startLogin({ password })`；
   用共享客户端策略做本地长度 / NFKC 校验。
2. `POST /auth/opaque/login/start`：
   - 先按 `identifierType` 规范化并解析登录标识：`userName` → `sys_user` 精确查找；
     `email` / `sms` → `findLoginIdentity`（canonical → alias → legacy），要求 identity 已 verified 且
     usable，再取 `sys_user`；
   - 读 `(password, login)` 行：只有 OPAQUE 兼容格式才作为 registration record；缺失 / legacy /
     不可用 / 用户不存在都走等时假 OPAQUE 计算后抛 `40103`；
   - OPAQUE `server.startLogin`（`userIdentifier = user.userName`、`identifiers.server = app.name`）；
   - 写 `serverLoginState`（30s，键仍用 canonical userName + deviceId；scope `login`）；
   - 返回 `{ start: loginResponse, identifier: user.userName }`。
3. 客户端 `client.finishLogin`（`identifiers.client = start 返回的 identifier`，`identifiers.server = app.name`）
   校验 `serverStaticPublicKey`；失败调 `client-error`（审计，不计入账号锁定）。
4. `POST /auth/opaque/login/finish`：
   - `loginAttemptGuard.assertIdentifierNotLocked` 在协议校验前执行；限流键用 canonical userName / 规范化
     identifier 的摘要（**Redis 键不落邮箱 / 手机号原文**）；
   - 验证 finish → 写临时 sessionKey（30s）→ `getAccessTokenPayloadWhenUserExisted`；
   - 校验 `assertLoginEntryRealm` / 统一 policy resolver：账号 realm × 载体能力/上限 × 通道策略；
   - `generateAuthTokens` 创建会话 / AT / RT / device 绑定；浏览器类载体写 `RT_JTI` cookie，
     非浏览器类载体 body 返回 jti（现有 helper）。
5. 任意失败统一 `40103`；超出限流 `42901`（含 `retryAfterSec`）；审计标识按通道与原 realm 规则脱敏
   （app realm 写摘要 / 不落邮箱手机号原文；admin 保持既有口径）。

**首设 / 补挂**（app 普通用户从 OTP 登录后设置首枚口令）：

1. 已登录用户先 `reauth/otp/send` → `reauth/otp/verify`（OTP purpose=`reauth`，绑当前 sid/device）拿 ticket；
   或旧 OPAQUE 口令 `reauth/start|finish`（已有 OPAQUE 记录时）。
2. `register/start`：服务端只验 ticket（不消费），按 `user.userName` 生成 registrationResponse。
3. 客户端 `finishRegistration`（`identifiers.client = userName`）→ `register/finish` 原子消费 ticket，
   写 `opaque-v1` 行，全端下线 + authzVersion INCR。
4. 之后用户用 OPAQUE 口令登录（admin-web / mobile-app）。

**改密**：与首设同一机制，`reauth`（旧 OPAQUE 口令或 OTP）→ `change-password/start|finish`。
对 legacy app-password 用户没有 OPAQUE 旧口令，走 OTP reauth + `register`/重置，不尝试 Argon2 校验。

**忘记口令（两域共用）**：

1. `forget/send`：按邮箱 / 手机号查 identity（要求 verified、usable、用户 status 正常、**不限制 realm**）；
   未命中静默 `true`（不枚举）；发码 purpose=`password-reset`。
2. `forget/start`：验码 → 生成 OPAQUE registrationResponse、一次性 resetToken（600s，绑 userId/type/identifier）
   → 返回 `{ start, resetToken, userName, expiresIn }`（`userName` 为 canonical identifier）。
3. `forget/finish`：消费 resetToken → `writeOpaquePasswordIdentity` → 全端下线 + authzVersion INCR；
   对 legacy app 用户同样覆盖为 `opaque-v1`（账号已被 OTP 证明，覆盖安全）。
4. 不再检查 `user.realm === admin`；同时移除 `opaque.user.controller` 上 forget 的 `@RequireRealm(ADMIN)`。

### 4.5 现有 app Argon2id 账号迁移（不转换）

**硬原则**：不读取 / 不验证 / 不双写旧 Argon2id 行作为登录凭据；没有自动升级；不保留「先旧口令登录再写
OPAQUE」的双 verifier 窗口。旧行只作为「该账号需要重新设置口令」的残留状态。

迁移步骤（放在 P2，配合 admin-web 双 realm 已可登录）：

| 步骤 | 动作                                                                                                                                                                                           | 用户可见 / 行为                                                                                        |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| 1    | 上线统一 OPAQUE 端点；admin-web / mobile-app 具备 OPAQUE 客户端；`app.auth.opaque` 双域可用                                                                                                    | 新用户可 OTP 登录后首设 OPAQUE 口令；旧 app-password 行仍不被 OPAQUE 读取                              |
| 2    | 准备迁移报告：按 `sys_user_identity.metadata->>'format' = 'app-password-v1'` 统计受影响账号（metadata 是明文 JSONB，不需要解密 value）；导出备份供回滚参考                                     | 运营知道影响面                                                                                         |
| 3    | 切断旧口令登录：关闭 `app.auth.password`（若环境曾开启），随后部署移除 `/auth/app/password/*` / 客户端密码入口；miniapp 密码入口在此前已隐藏；旧客户端收到受控 404 / 503（建议 50301）         | 旧 app 用户输入旧口令登录 → 统一 `40103`；界面提示改用 OTP 或「忘记口令 / 设置口令」；OTP 登录始终可用 |
| 4    | 用户恢复：admin-web / mobile-app 上 OTP 登录 → 首设 OPAQUE 口令；或匿名「忘记口令」→ OTP 验码 → 重置为 OPAQUE                                                                                  | 完成即写 `opaque-v1`，旧行被覆盖；全端下线重新登录                                                     |
| 5    | 宽限期（建议至少 30 天或按所有者决定）后执行清理：删除仍为 `app-password-v1` 的 password identity 行（或迁移为 `legacy-app-password-v1` 仅审计），解除 `@node-rs/argon2` 依赖与相关常量 / 配置 | 未重置口令的用户仍可 OTP 登录后再设置；不再存无用旧 verifier                                           |
| 6    | 删除旧代码路径与设置：`app-password` 模块 / strategy / DTO / hash / `app.auth.password` 设置 / 客户端 API 与页面 / 文档中的 B4 描述                                                            | 只剩 OPAQUE 一种口令实现                                                                               |

回滚语义：

- **口令切换是前向兼容优先**：一旦用户已把旧行覆盖为 OPAQUE，回退到旧代码会让该用户无法用旧
  app-password 登录（旧代码只认 Argon2）。因此回滚策略是：步骤 2 的备份仅用于极端回滚；正常回滚路径是
  保留 OTP 登录（两域都可用），必要时由管理端 OTP 重置 / 用户忘记口令重设。切换前必须做备份与通知决策。
- 旧端点上线的兼容窗口只用于「端点已部署但功能未切」的部署顺序，不作为长期双口令方案。
- `sys_log_auth.type` 的 `password` 历史值保留 CHECK 兼容；新登录统一写 `opaque`（审计按账号 realm 记录），
  不再产生新的 `password` 类型登录行。

### 4.6 `/auth/app/password/*` 的去留

- **不再演进**：`/auth/app/password/*` 与 `app-password` 模块是过渡性 B4 方案；不参与新能力矩阵。
- **P2 切换后移除**（不是长期保留兼容）：`login` / `set` / `change` / `reauth/otp/*` 五个端点及
  `AppPasswordService` / `AppPasswordStrategy` / `AppPasswordGuard` / Argon2 `hash` 一并删除；
  旧 `AuthRoutes.APP_PASSWORD*` 常量与生成物移除。若部署窗口需要短期兼容，只保留「关闭态返回 50301」
  的参数化外壳，不处理任何口令。
- 客户端：miniapp 移除 / 隐藏密码 tab 与密码设置页（当前 `app-capabilities` 的 `password` 字段改为
  `false` 或在统一能力端点中不暴露 OPAQUE 能力）；mobile-app 占位密码 tab 改为 OPAQUE tab；
  admin-web 密码 tab 使用统一 OPAQUE。
- `LoginChannel.APP_PASSWORD` 从 contract 与测试中删除；旧审计 / 日志字符串不删历史数据。

### 4.7 安全属性、限流、审计与错误码

- **安全属性**：口令永不出现在服务端内存（OPAQUE 协议使服务端仅见 registration record 与握手消息）；
  不再有服务端 Argon2 哈希 / 明文比较路径；registration record 仍 AES-GCM 加密存储，并走现有
  `valueHash` / `select:false` / `encryptValue` 约束。
- **失败限流**：
  - `login/start` 与 `login/finish` 沿用专用 OPAQUE 限流（start 10/60s；finish 4/60s，按 identifier + IP），
    不能复用会把多账号并进同一 IP 桶的全局 throttle（现有 `AUTH_OPAQUE_LOGIN_THROTTLE_SERVICE_KEY` 设计保留）；
  - 失败锁定按账号 canonical 标识 + IP（`loginAttemptGuard`）三档：按解析出的 canonical userName 计算，
    保证同账号用邮箱 / 手机号 / 用户名猜测共享同一失败预算；Redis 键只用摘要，不落邮箱 / 手机号原文；
  - 账号不存在 / legacy 行 / 无口令行的 start 同样跑假计算与等量写入，不能通过时间差枚举；
  - 速率限制在 CAP / 签名 / 设备校验之后、OPAQUE 计算之前；协议解码失败与凭据错误区分内部计数、
    对外仍 `40103`（现有 `isCredentialValidationFailure` 逻辑沿用）。
- **会话失效**：改密 / 重置成功全端下线 + authzVersion INCR（保持现有 signout 事务语义）；
  管理端改密 / 清密同样清 login attempt 计数；`register/finish` 保持全端下线语义。
- **审计与隐私**：
  - 登录成功 / 失败写 `sys_log_auth`，`type='opaque'`，`realm` 写账号 realm（登录前失败无账号时按声明端 /
    载体策略回退，不能固定 admin）；`identifier` 对 app 账号写摘要（复用 `digestLogIdentifier` 口径），
    admin 保持既有策略；绝不写口令、registration record、ticket、sessionKey。
  - `sys_log_auth` 的 `client_type` 接受四端；`realm` CHECK 已有 admin/app。
  - OPAQUE `client-error` 仍只记失败日志，不计入账号锁定；`serverStaticPublicKey` 不匹配保留 MITM warn。
- **错误码**：
  - `40103`：所有凭据失败（未知标识、无 / legacy 口令行、口令错、finish 无效）；
  - `40137`：账号 realm 不被载体 / 通道允许（如 admin-desktop 上的 app 账号、未开放 OPAQUE 的载体）；
  - `40122`：端 / 通道策略关闭或载体不允许（由 resolver 统一产生）；
  - `42901`：限流 / 锁定（带 `retryAfterSec`）；`40000`（客户端策略校验拦截）/ `50301`（通道开关关闭）；
  - 不新增「账号存在但需重置」的登录错误码，避免枚举；重置提示只出现在 OTP 成功后的已认证上下文或
    「忘记口令」流程中。

### 4.8 客户端复用与各端职责

- 抽出共享 OPAQUE 客户端模块（建议放 `packages/platform-web` 或等价共享层；只依赖 `@serenity-kit/opaque`
  的惰性加载、共享 password policy、协议步骤与错误上报），供 **admin-web 与 mobile-app** 复用：
  - `login({ identifier, identifierType, password })`：start（拿 canonical identifier）→ finish → 保存会话；
  - `reauthWithPassword` / `register` / `changePassword` / `resetWithOtp`；
  - 统一校验 `serverStaticPublicKey` 与 `identifiers.server = app.name`，失败上报 `client-error`；
  - 惰性加载 WASM，不把 OPAQUE 塞进首屏（保持 admin 现有 C15 性能约束）。
- **admin-web**：登录页 OPAQUE tab 改为「账号 / 邮箱 / 手机号 + 口令」；「记住我」沿用既有加密
  保存口令行为（所有用户一致，所有者 2026-12-16 接受残余风险；见 §9.2 Q11 / 决策 O-10），不声称
  提供对抗 XSS / 本地解锁用户的安全边界；能力端点控制 tab 显隐；app realm 登录后走 app 菜单 / 自助页。
- **mobile-app**：验证 WebView 的 WASM / WebCrypto 可用性；通过后接入共享 OPAQUE 客户端并替换占位 tab；
  在客户端能力中按标准 CAP 接入（§6）；若 WASM 实测不通过，保持 OTP + 待验证，不伪造密码登录。
- **miniapp**：无标准 `WebAssembly` → `opaqueClient: false`，**只保留 OTP（+ legacy 微信默认关闭）**；
  隐藏密码登录 / 设置 / 修改入口（能力端点返回不可用）；`/auth/app/password/*` 删除后不保留旧 API。
  WXWebAssembly 验证由独立 agent / 批次负责，通过后再讨论打开 OPAQUE；在此之前不引入纯 JS OPAQUE。

## 5. admin-web 双 realm 与扫码

### 5.1 Client profile / 策略变更

- **不建设独立的 app 专属 Web 站点**：现有 admin-web 是唯一 Web 载体，普通用户与管理员共用同一构建、
  同一登录页与同一套认证 / 安全机制；差异只体现在账号 realm、菜单/角色权限与可访问自助页面。
- `CLIENT_PROFILES.admin-web`：
  - 能力字段保持：`refreshToken: 'cookie'`、`capSolver: 'cap-js'`、`sign: 'browser'`、`mfaFactorUi: true`、
    `qrConfirmUi: true`、`opaqueClient: true`；
  - 静态允许域上限：`[admin, app]`（旧的 `allowedRealms: [admin]` 改为上限）；
  - `registrationRealm` 移除（由 `REGISTRATION_POLICY` 决定，默认 app）。
- `auth_client_policy` 新增 `(app, admin-web)` 行：
  - `status=true`（P1 启用；P0 可先占位关闭），配置列 NULL 继承；
  - 默认 `requireDevice=true`、`requireSign=true`、`requireCap` 由 `cap-js` 能力推导为 true（后台可显式关）、
    `requireMfa=false`、`requireMfaSetup=false`；
  - `allowed_login_channels` NULL = 默认允许 `otp / opaque / qr`（按 `LOGIN_CHANNEL_POLICY`）；后续可在策略页
    临时关掉 OPAQUE 做灰度 / 回滚。
- `(admin, admin-web)` 行保持启用；`admin-web` 上的 app 账号不会套用 admin 行的会话 TTL / 策略，
  因为策略键始终是 `(sessionRealm=user.realm, clientType=admin-web)`。
- `admin-desktop`：推荐 P1 保持上限 `[admin]`（现有管理工具定位）；是否允许普通用户使用桌面端作为
  §9 Q2 待所有者决定。若未来开放，只需扩上限 + 新增 `(app, admin-desktop)` 策略行，不改架构。

### 5.2 登录 UX（realm 不由用户选择）

- **密码 / OTP**：登录页不出现 realm 选择器；账号属于哪个 realm 由服务端解析后的 `sys_user.realm` 决定。
  用户在统一输入框输入用户名 / 邮箱 / 手机号；若该账号被当前载体 / 策略拒绝，返回既有 `40137` /
  受控提示（不暴露账号是否存在，保持文案与码语义）。
- **能力驱动显隐**：admin 前端不再只读 `public settings` 拼 tab，而消费统一的
  `GET /auth/capabilities`（公开、只回布尔 / 枚举，不含标识与密钥）：
  - 返回 `carrier`（clientType、是否有 OPAQUE 客户端能力、CAP、QR 确认等）与
    `channels`（otp email/sms、opaque、qr、oauth、wechat 的可用性；可附 `realms` 供诊断，但 UI 不要求选 realm）；
  - 仅当「载体能力 + 通道可用性 + 至少一个允许 realm 允许该方法」为真时显示入口；
  - 旧 `/auth/app/capabilities` 作为兼容别名 / 迁移到统一端点；admin 的 `public settings` 保留非认证用配置。
- **登录后进入**：
  - 服务端返回的 AT/RT/session 写 `realm = user.realm`；admin-web 的 cookie RT 通道不变；
  - admin 前端 `ExecuteCoreFnAfterAuth` 不按 realm 分支；统一拉 profile / permissions，
    按服务端返回的 `permissionRouteTree` / `permissionMenuTree` 构建动态路由；
  - `app` 用户拿到的 app realm 菜单（见 §5.4）作为其首页；不出现 admin 菜单；
  - 若 app 角色没有任何可用页面，走现有「无权限」页而不是崩溃；`app-user` 默认必须有可用自助页；
  - 头部「个人中心」入口按路由是否存在 / 菜单权限决定，不硬跳不存在的 `Me`。
- **浏览器 cookie / CSRF / Origin**：`admin-web` 仍是浏览器类载体，沿用 RT cookie、Origin guard、签名通道；
  普通用户与管理员共用同一套 CSRF / 签名 / CAP 机制；app 用户若策略要求 CAP，同样完成 CAP。

### 5.3 QR 双 realm 设计

#### 票数据与创建

- `ILoginIntentRecord`（QR 票）增加：
  - `targetRealm: IWalnutAdminRealm | null`：创建时由调用方 / 服务端策略确定；`null` 表示中立票
    （允许的 realm 由 `allowedRealms` 决定）。
  - `allowedRealms: readonly IWalnutAdminRealm[]`：创建时由服务端按 Web 载体的允许域上限 × QR 通道策略
    snapshotted（admin-web 为 `[admin, app]`；admin-desktop 为 `[admin]`）。
- `POST /auth/qr/ticket`：
  - DTO 可增加可选 `targetRealm?: 'admin' | 'app'`；服务端只在它属于 Web 载体允许域且 QR 策略允许时接受，
    否则 `40099` / `40122`（由 resolver 决定），不能信任客户端任意扩大范围。
  - 推荐默认（无 selector 的统一登录页）：不传 `targetRealm`，票为**中立票**；由确认端账号 realm 决定
    最终会话 realm。这样 admin-web 无需 realm 选择器即可同时支持普通用户与管理员扫码。
  - 管理员 / 桌面专属入口（例如 admin-desktop 或未来显式管理员登录路由）可传 `targetRealm: 'admin'`，
    此时票只接受 admin 会话确认；`admin-desktop` 默认强制 `admin`。
- 旧票兼容：没有 `targetRealm` / `allowedRealms` 的 v1 记录（滚动升级窗口）按
  `targetRealm='admin'`、`allowedRealms=['admin']` 处理（fail-safe：不会让旧 admin 票被 app 会话兑换）。

#### 确认端矩阵（严格同域）

| 票目标                       | 确认端 admin 会话（admin-web/desktop/miniapp/mobile-app） | 确认端 app 会话（admin-web/desktop/miniapp/mobile-app） |
| ---------------------------- | --------------------------------------------------------- | ------------------------------------------------------- |
| `targetRealm = 'admin'`      | 允许（若该载体 qrConfirm UI 可用）                        | **拒绝**（`40054` scanner mismatch）                    |
| `targetRealm = 'app'`        | **拒绝**（`40054`）                                       | 允许                                                    |
| `targetRealm = null`（中立） | 允许（兑换后 admin realm 会话）                           | 允许（兑换后 app realm 会话）                           |

- 规则本质：**确认端会话 realm 必须属于票的 `allowedRealms`；若 `targetRealm` 非空则必须相等。**
  不允许 admin 会话确认 app 票（反之亦然）——避免跨域误签与审计歧义；若未来产品要求管理员代普通用户
  扫码，需单独立项并改变安全模型（见 §9 Q1）。
- 载体维度：`admin-web` 第二会话可作为确认端（`/qr/confirm`），`admin-desktop` / `miniapp` / `mobile-app`
  同；确认端载体必须有 `qrConfirm` UI 能力。`miniapp` / `mobile-app` 的 **app 会话**需要：
  - 服务端 scan / confirm 允许 app realm（不再 `@RequireRealm(ADMIN)`）；
  - miniapp 扫码入口显隐从「仅 admin 会话」改为「admin 会话或 app 会话（且 qrcode 开关开启）」；
  - mobile-app 客户端 `ADMIN_REALM_ONLY_PREFIXES` 移除 `AuthRoutes.QR`（改为双域可用，由服务端按票校验）；
  - 确认页文案区分普通用户登录 / 管理员登录，展示目标 realm / 账号域提示；ticket 仍只在内存。

#### 服务端流程变化

1. `scan` / `attach`：
   - 在 attach 前由 resolver 校验 `confirmer.realm` 与票 `targetRealm` / `allowedRealms`；不匹配返回
     `40054`（不写 attach、不计入绑定尝试；或按现有失败映射统一处理）；匹配后 Lua 写入 `attach.realm`；
   - Lua `LUA_ATTACH` 保持同绑定幂等 / 尝试上限；不写死 realm。
2. `confirm` / `approve`：
   - 同样校验 realm 矩阵；`approve` 仍写入 `approve.realm`（来自会话权威值）；
   - 确认页/票状态可展示 `approved.realm`（可选，用于「切换账号」提示；不泄露额外账号信息）。
3. `exchange`：
   - consume 前预检：
     - `assertExchangePreflight` 对**任意 realm** 按 `approve.realm` 执行 40109 预检（不再跳过非 admin）；
     - 校验票内 `attach.realm === approve.realm`、`approve.realm ∈ allowedRealms`、若 `targetRealm` 非空则相等；
     - QR 开关 / 策略 status 在校验时重新读取，读失败 fail-closed；票 snapshotted 的允许域与当前上限取交集；
   - consume Lua 把硬编码 `attach.realm ~= 'admin'` 改为：`attach/approve` realm 相等、属于传入的
     `allowedRealms`、匹配 `targetRealm`（非空时）；错误映射复用 `REALM_MISMATCH`（→ 40054 / 40060）；
   - 签发：用户 = `approve.userId`，`user.realm` 即会话 realm；`web.clientType` 重建端上下文；
     RT 行 / 会话 / AT claim 写 `user.realm`；cookie 仍按 `isBrowserClientType(web.clientType)` 写入；
     `generateAuthTokens` 的策略读取按 `(user.realm, web.clientType)`（app 用户走 `(app, admin-web)` 行）；
   - 若账号被停用 / 角色禁用 / 策略停用 / 40109，保持回滚语义（未签发才 abort，签发后 fail-closed tombstone）。
4. 审计：
   - `LoginIntentAuditService` 的 `emit` 与 `sys_log_auth` 写实际 `realm`（确认账号 realm；失败无账号时用
     票目标 / 声明端回退），不再固定 admin；`identifier` 仍为 `qr:<intentRef>`；不写 token / 账号原文；
   - `login-intent.device.service.ts`（桌面一键登录）仍可 target admin（desktop 仅 admin）；若未来 desktop
     双域，同一状态机复用 `targetRealm` / `allowedRealms`。

#### 控制器 metadata 变化

- `QrController`：
  - ticket / status / cancel / exchange：`@AuthFlow('login')` + `@RequireRealm(Realm.ADMIN, Realm.APP)`
    - `@RequireClientType(ADMIN_WEB, ADMIN_DESKTOP)`（入口由载体上限与策略进一步收窄）；
  - scan / confirm：`@RequireRealm(Realm.ADMIN, Realm.APP)` + `@RequireClientType` 四端；具体目标/确认矩阵
    在 service 中按票校验（不再用 controller 层 realm 写死）。
  - 不接受 `@RequireRealm(any)` 式的宽放；任何入口仍需声明允许域与载体能力。

### 5.4 菜单 / 角色 / 自助页与前端行为

**保持原则**：

- 角色 / 菜单的 realm 隔离不改：app 用户只拿 app realm 菜单，看不到 admin 菜单。
- 管理面 API 保持 admin realm；app 用户即使被授予 app 菜单，也不能通过任何 `@RequireRealm(ADMIN)` 管理接口。
- 自助面接口改为双域 `@AuthenticatedOnly()` + 所有权 / 权限：`/auth/permissions`、`/system/user/me/*`、
  `/auth/sessions` 已具备；统一 OPAQUE 自助端点（§4.3）加入；`/system/user/preference` 写入建议同样改为
  `@AuthenticatedOnly()`（仅操作 `user.userId` 自身），供 app 用户使用偏好设置；其余 `/system/user/identity`、
  `/system/user/device`、`/system/user/lock`、MFA 端点按产品节奏决定（账号绑定 / 锁屏不属于本计划必要面，
  默认先 hide 或保留 admin-only；见 §9 Q7）。

**app realm 的菜单与默认自助页**：

- 现状 seed 的 app realm 没有可渲染页面，必须补：
  - 建议新增 / 调整 app realm 菜单树：一个可见（或默认首页）自助路由，例如
    `name: 'Me'`、`path: 'me/:tab?/:child_tab?'`、`component: 'me/index'`（复用现有 `/me` 页面并做
    capability/permission 门控），或新建 `views/me/app-self/index.vue` 作为独立最小自助页，避免 admin `/me`
    子 tab 调 admin-only 接口。**推荐方案**：新建最小 app 自助页（账号信息 + 安全：OPAQUE 口令设置/修改 +
    会话列表/下线），复用 `/auth/sessions` 与统一 OPAQUE API；控制面最小、无 admin 依赖。
  - 同时给 `app-user` 角色授予该页面菜单 + 必要的 permission element（例如 `system:user:updateProfile`、
    会话管理无需 permission 可直接用、偏好若开放则加 preference 权限 element）。
  - 若采用复用 `me/index`：必须按 `realm` / 权限隐藏 admin-only tab（身份绑定、MFA、设备锁屏、偏好写入），
    否则 app 用户打开页面会持续 40122；不推荐在 P1 做这样的大改造。
- **管理员授予更多菜单 / 角色**：
  - 管理端角色 / 菜单接口已支持 `realm` 字段与 realm-write 判据（app 域写入仅 root / 系统通道）；
  - 但 admin 前端角色 / 菜单表单尚未暴露 `realm`，需要补选择器 / 列表筛选 / 菜单所属域展示，否则运营
    无法通过 UI 给 app 用户建 app 角色 / 菜单；P1/P2 可先以 seed / 运维脚本满足默认 app-user，UI 补齐列为
    后续批次（见 §9 Q7）。
  - 授予 app 菜单时只应选择 app 域菜单且页面依赖的 API 必须是双域自助端点；若误配指向 admin-only API，
    服务端返回 40122，前端提示无权限（不静默降级）。
- **header / 路由**：
  - 头部「个人中心」跳转目标改为「存在且当前用户有权限的菜单路由名」；app 用户没有 `Me` 路由时隐藏或跳
    默认 app 自助页，不硬跳 `{ name: 'Me' }`；
  - 登录后 `indexMenuName` 由 app 菜单树生成；空菜单走「无权限」页；
  - 菜单树 / 路由名在 `(realm, name)` 唯一约束下可同名并存（如两域都有 `Me`），单次会话只加载一个 realm 的树。
- **数据范围**：app-user 默认 `data_scope=5`（SELF）；`DataScopeService` 按用户 realm 过滤绑定角色，
  `RbacAuthorizationProvider` 的权限 / 数据范围快照带 realm 校验；本计划不改这些实现，只补
  「app 用户从 admin-web 登录后访问管理面 → 40122；访问自助面 → 成功」的 API / 集成测试。

### 5.5 安全守卫与义务变化

| 点                                      | 变化                                                                                                                                                                                                                                |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 登录入口准入（`assertLoginEntryRealm`） | 改为统一 resolver：载入 `CARRIER_REALM_CEILING` + `(user.realm, clientType)` 策略 `status` + `allowed_login_channels` + `LOGIN_CHANNEL_POLICY`；不通过维持 `40137`（载体/通道不允许）或 `40122`（策略禁用）；OPAQUE finish 也调用。 |
| `assertCarrierRealm` / 一致性 / 刷新    | 继续使用载体上限 + 策略键 `(realm, clientType)`；`(app, admin-web)` 行存在后，app 会话在 admin-web 刷新 / 验签正常；不一致仍 `40121`。                                                                                              |
| CAP                                     | `requireCap` 的默认由 `capSolver` 能力决定；`generateAuthTokens` 的拒签闸从 `!isBrowser && requireCap` 改为 `!carrierSupportsCap && requireCap`；admin native override 仍只覆盖无 CAP 能力且显式登记的载体；具体见 §6。             |
| MFA                                     | `evaluateMfa` 基于 `REALM_POLICY` + `require_mfa_setup` + `require_mfa` + visitor 集合；admin realm 的策略读失败 / 停止维持最严；app realm 维持域名下限；删除 `mfa.guard` 的 `realm === APP && !browser` 特判，改读决策字段。       |
| Sign / Device                           | 规则已按策略读取；默认 realm / clientType 回退改为 resolver 显式输入，未知输入拒绝；`getWalnutAdminDeviceId` 的 cookie/header 现状保持。                                                                                            |
| `RealmGuard` / admission mode           | 不降低 `default-deny`；入口 metadata 仍要求 `@RequireRealm` / `@RequireClientType` 声明；新增 / 变更端点的覆盖账本与漂移测试同步。                                                                                                  |
| `LoginIntent` 预检 / 审计               | 去掉 admin 写死；按 `approve.realm` 做 40109 预检与审计 realm；策略禁用 / 读失败 fail-closed。                                                                                                                                      |
| 端点分类漂移门禁                        | 将「管理面 admin-only」与「自助面 authenticated-only」写成显式 registry / 测试，防止后续有人把管理面改成 AuthenticatedOnly 或把自助面重新加回 admin realm。                                                                         |

### 5.6 迁移与测试（admin web 双 realm）

- 迁移顺序：先上 contract / resolver / `(app, admin-web)` 关闭占位行 → 开发 app 自助页与菜单 seed →
  开启 `(app, admin-web)` 策略行 → 再开 OPAQUE 双域（P2）。未完成 OPAQUE 前，app 用户可先用 OTP 登录
  admin-web（无需等口令迁移）。
- 回滚开关：把 `(app, admin-web)` 行 `status=false` 即可立即阻止 app 账号在 admin-web 登录 / 刷新 /
  兑换（策略关闭）；admin web 的静态上限可保留 `[admin, app]`，不需要回滚代码。二维码票已有 snapshot，
  关闭后 exchange 仍按当前策略 fail-closed。
- 测试见 §8。

## 6. CAP 与 native 通道

### 6.1 mobile-app 优先接入标准 CAP

目标：让 `mobile-app` 不再依赖「native 免 CAP 例外」，而是像 admin-web 一样完成标准 cap.js PoW。

- 能力：`mobile-app` WebView 具备标准 `WebAssembly` / `WebCrypto` 时，加载 cap.js 求解器；profile
  `capSolver = 'cap-js'`。先做真机 / 模拟器验证（WebView 版本、CSP、内存占用、离线可用性），失败则保持
  OTP + 现有等价门禁并登记。
- 传输：移动端当前 `fetch(credentials: 'omit')`，没有 cookie jar。需要为 CAP token 增加非浏览器交付通道：
  - 方案推荐：`POST /security/cap/redeem` 响应仍返回 token；非浏览器客户端保存 token，在请求头
    `X-Cap-Token` 携带；`CapGuard` 读取优先级 `cookie`（浏览器）→ `X-Cap-Token`（非浏览器 / 载体匹配），
    不改变浏览器路径与错误码（40116 / 40117）。
  - 需同步 `CapGuard` 的 token 缓存键（deviceId + token）与 `@CapFree` 矩阵测试；不得用伪造 `DEVICE_ID`
    cookie 绕开。
- 策略与服务端：
  - `CLIENT_PROFILES.mobile-app.capSolver = 'cap-js'` 后，`createDefaultClientPolicy` 会自动给
    `requireCap` 默认 true；部署时用策略行显式开启 / 灰度（先 `require_cap=false`，客户端稳定后切 true）；
  - 删除 `auth-admission-overrides.ts` 中对 `mobile-app` 的 adminNativeOnly 条目（保留 `miniapp` 的，
    如果还需要）；`generateAuthTokens` / `CapGuard` / `SignGuard` 不再因「原生」自动降档；
  - 服务端仍保留 `capSolver: null` 的安全 fail-closed：若策略 `requireCap=true` 且载体无 CAP 能力，
    登录签发直接 `40122`（不发放无法满足义务的会话）。
- 验收：mobile-app admin 与 app 会话均在策略要求下完成 CAP 后登录 / 刷新；无 `@CapFree` 滥用；
  CAP 失败返回 40116 / 40117 正确；性能可接受。

### 6.2 miniapp 等待 `WXWebAssembly` 验证

- 在独立 agent 完成 WXWebAssembly 真机验证前：`miniapp.capSolver = null`、`opaqueClient = false`；
  小程序只 OTP（+ legacy 微信默认关闭）；登录页 / 设置页不展示密码与 CAP 表单。
- 保留现有 admin-native CAP 等价例外（owner / expiresAt / `requiresSignAndMfa`），但把它明确为
  「无 CAP 能力载体的过渡门禁」；一旦 miniapp 具备标准 / 兼容 CAP，再走与 mobile-app 相同的策略开启与
  例外清理。验证失败则维持 OTP-only 与例外，不得降级成无门禁。
- 小程序 OPAQUE 与 CAP 都可能依赖 `WXWebAssembly`，但两者是独立验证门；未通过前不引入纯 JS OPAQUE。

## 7. 分阶段实施批次

> 每个批次都必须可独立评审、可灰度、可回滚。批次之间不合并成一个大变更；每批先落策略开关 / 迁移
> 注释 / 测试，再改运行路径。并行批次（auth/session/MFA/guards/throttle/miniapp/desktop）合入前需 rebase
> 本计划的 contract / resolver / drift spec 改动，避免冲突面扩大。

### P0 · 策略声明与解析层（无用户可见变化）

范围：

- contract 新增 / 重构 `CLIENT_CAPABILITIES`、`REALM_POLICY`、`LOGIN_CHANNEL_POLICY`、`QR_CONFIRM_MATRIX`、
  `REGISTRATION_POLICY`；更新 `client.ts` 导出与快照；`admin-web` 上限先扩为 `[admin, app]` 但用策略保持
  关闭（`(app, admin-web)` 占位 `status=false`，或 resolver 开关）。
- server 新增纯函数 `AuthPolicyResolver`（decision shapes、全矩阵单测、默认拒绝 / 读失败语义）；
  `AuthPolicyService` 与 guards 逐步委托（先双跑 / 对照测试，再替换分支）。
- `auth_client_policy` 迁移：新增 `allowed_login_channels`、`require_mfa_setup` 列；entity / repo /
  admin DTO / sources / diagnostics / validation / admin UI 只读展示；seed parity 测试更新（new row / columns）。
- 新增统一 `GET /auth/capabilities` 契约与实现骨架；`AppAuthCapabilitiesService` 迁移 / 兼容。
- 注册策略改为 resolver 输出；共享入口 admin 自动建号默认关闭（即使旧 `adminSignup=1` 也不由共享入口建
  admin；如影响现有测试按新策略更新）；无 DB 数据破坏。
- 补齐架构 drift spec：决策链禁止新增 `realm === 'admin'` 分支（声明 / 数据面 / 测试白名单）；
  `app-realm-self-service` / permission coverage registry 更新。

退出条件：新旧决策对照测试一致（除有意修正的注册策略 / admin-web 上限）；所有既有自动化绿；
策略管理 API 能读到新字段 sources / version；无用户可见回归。

回滚：迁移 DOWN / 关闭新字段继承；旧服务实现保留路径直到 P1 切换通过。

### P1 · admin-web 双 realm（OTP + QR + 菜单自助）

范围：

- 启用 `(app, admin-web)` 策略行（P0 占位行 `status=true`）；`admin-web` 登录 / 刷新 / 退出 / 会话列表
  支持 app 会话；cookie 通道不变；`generateAuthTokens` 策略键正确。
- QR 双 realm：票 `targetRealm` / `allowedRealms` 快照、Lua / service / controller / audit / preflight 去 admin
  写死；确认矩阵；客户端（admin-web、miniapp、mobile-app 的 app 会话扫码入口与客户端端点 allowlist）调整；
  旧票 fail-safe。
- 登录能力端点 `GET /auth/capabilities` 接线 admin 登录页（OPAQUE/OTP/QR tab 按能力 + 策略显隐）；
  `pickEnabledTab` 等逻辑改用统一能力数据；app 用户可经 OTP / QR 登录 admin web。
- app realm 最小自助页 + seed 菜单 / app-user 授权；admin 前端 header / 路由 / 空菜单体验；
  自助端点分类调整（preference 写入等按决策）；管理面仍 admin-only。
- MFA 守卫 / `require_mfa_setup` 数据化切换（保持现有 admin / app 行为）；`client-policy.validation` 基于声明。
- 若 owner 批准 Q2 开放 desktop：同步扩 desktop 上限与策略行；默认不开放。

退出条件：app 普通用户可在 admin web 用 OTP / QR 登录获得 app realm 会话并能访问默认自助页；admin 用户
行为零回归；app 会话不能访问任何 admin 管理接口 / 菜单；QR 跨域确认被拒；`(app, admin-web)` 关闭即可回滚。
`GET /auth/permissions` 返回 app 菜单树与可进入的自助路由。

### P2 · 统一 OPAQUE 与旧 app 口令切换

范围：

- 后端统一 OPAQUE：identifier 解析（userName / email / sms）、新 `login/start` 返回 canonical identifier、
  finish / reauth / register / change / forget 双域开放；载体能力闸（miniapp 无 `opaqueClient`）；
  `writeOpaquePasswordIdentity` 统一写 `opaque-v1`；`findResetTarget` 去 admin 限制；审计 realm / 脱敏；
  限流键按 canonical 账号摘要；错误码与 i18n / OpenAPI / contract 快照更新。
- 共享 OPAQUE 客户端模块；admin-web 登录页密码 tab 支持三标识 + OPAQUE；mobile-app 验证 WASM 并接入
  密码 tab；miniapp 隐藏密码入口 / 能力 false。
- 旧 app-password 切换：迁移报告 / 备份；关闭旧端点与客户端入口；OTP → OPAQUE 重置 / 首设路径验证；
  旧行保持拒绝；宽限期后清理脚本。
- 临时兼容别名 `/auth/opaque/user/login/*` 保留（仅 admin-web/desktop 旧客户端）并按发布窗口删除。
- 策略行 `(app, admin-web)` / `(app, mobile-app)` 的 OPAQUE 通道开启；可通过 `allowed_login_channels`
  灰度一个端 / 一个 realm。

退出条件：admin / app 均仅 OPAQUE 口令；admin-web + mobile-app 可登录、设置、改密、OTP 重置；miniapp 仅
OTP；旧 app-password 登录全部 `40103` / 受控关闭；无口令明文 / Argon2 新写入；全矩阵 API / 集成测试绿。

回滚：策略层可临时关闭某 `(realm, clientType)` 的 OPAQUE 通道；旧端点在本批结束前仍可保留关闭态外壳，
但凭证切换本身前向优先（见 §4.5 备份与 OTP 兜底）。

### P3 · 清理与收口

范围：

- 删除 `/auth/app/password/*` 控制器 / 模块 / strategy / DTO / Argon2 hash / `@node-rs/argon2` 依赖 /
  `LoginChannel.APP_PASSWORD` / `app.auth.password` 设置 / miniapp & mobile 旧 API 与页面；
  `sys_log_auth` 历史 CHECK 保留。
- 删除旧 OPAQUE 兼容别名端点；清理 legacy app-password 行（宽限期后）；可选回填 admin OPAQUE 行 metadata。
- 删除 `mobile-app` 的 CAP override 条目（标准 CAP 稳定后）；若 miniapp 已验证 WXWebAssembly，再单独开批
  接入 OPAQUE / CAP；否则保持 OTP-only 与过渡门禁并更新台账。
- 文档状态同步：`login-account.md`、`error-codes.md`、`auth.md`、`permissions/index.md`、roadmap、
  `auth-app-realm-otp-plan.md`（标注 B4 已由 OPAQUE 取代）、`auth-realm-from-account-plan.md`（admin-web 上限 /
  D-01 修订）、本页登记 sidebar / plans index（由文档最终批次执行）。
- 清理临时 feature flags / 过渡策略注释 / 旧客户端支持分支。

退出条件：运行时 / contract / seed / 文档无旧口令双轨与硬编码 realm 分支；架构 drift spec 全绿；
所有人工证据（真机、WASM、CAP）有记录或明确登记未验证项。

## 8. 测试矩阵

### 8.1 纯函数 / 策略矩阵（必须全矩阵枚举）

| 维度                                      | 断言                                                                                                                 |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `realm × clientType × channel` 登录准入   | OPAQUE 双域；QR 双域；OTP 双域；OAuth admin-only；WeChat app-only；未知组合拒绝；策略禁用拒绝                        |
| 载体能力 × realm 上限                     | 任何策略行 / env 不能超过上限；`admin-desktop` app 被拒；`miniapp` OPAQUE 被能力闸拒                                 |
| `requireCap` / `capSolver`                | `admin-web` 默认 true；`mobile-app` 接 CAP 后 true 可签发；无 capSolver + `requireCap=true` 拒签                     |
| MFA floor / visitor / `require_mfa_setup` | admin visitor 豁免仅在 `requireMfa=false`；admin 非豁免强制；app native 未绑不强制；策略读失败按 `policyFailureMode` |
| 注册策略                                  | 默认 app；admin 不因 `adminSignup=1` 在共享入口自动建号；未知通道 / 读失败拒绝；已有账号 realm 不变                  |
| QR 确认矩阵                               | `target=admin/app/null` × confirmer `admin/app` × 四端；跨域一律拒；旧 v1 票按 admin-only                            |
| 策略版本 / sources / validation           | 新字段 sources（row/env/default/invalid）；非法值回落；跨字段校验（在线端 device/sign、requireCap 与能力）           |

### 8.2 后端 API / 集成（真实 PG + Redis）

| 场景                              | 关键断言                                                                                                                                                                                        |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| admin-web app 用户 OTP / QR 登录  | AT/RT/session realm=app；cookie RT；刷新成功；策略读 `(app, admin-web)`；无 admin 权限 / 菜单；可访问自助端点                                                                                   |
| admin-web app 用户 QR             | app 会话（miniapp/mobile-app/admin-web）扫 app 票成功；admin 会话扫 app 票 40054；target admin 票只接受 admin；中立票按账号 realm；兑换后会话 / cookie / 审计 realm 正确；40109 预检对 app 生效 |
| OPAQUE 双域登录                   | userName/email/sms 三种标识解析；admin/app 登录成功；admin-desktop app 40137；miniapp 被能力闸拒；未知 / 缺行 / legacy 行等时 40103；错误口令限流 42901；审计不落原文                           |
| 口令设置 / 改密 / 重置            | OTP reauth ticket 操作绑定与 sid 绑定；register/change 写 `opaque-v1` 并全端下线 + av 递增；forget 双域发码静默、重置成功覆盖 legacy 行                                                         |
| legacy app-password               | 旧登录端点关闭 / 40103；格式不被 OPAQUE 读取；OTP 登录仍可用；OTP 重置后变 OPAQUE；旧行不产生新 `password` 审计                                                                                 |
| 令牌 / 刷新 / 登出 / 会话管理     | app 会话在 admin-web 刷新、40120/40121 语义不变；session list 按 realm/clientType 过滤；signout cookie 清理                                                                                     |
| 端点隔离                          | app 会话调管理面接口 40122；admin 会话调 app-only 旧端点 / 受限通道拒绝；自助端点双域成功；`/auth/keys` 仍 admin                                                                                |
| CAP mobile-app（标准 CAP 落地后） | challenge / redeem + header token；策略 `requireCap=true` 登录 / 请求成功；失败 40116/40117；无 CAP 能力载体拒签                                                                                |
| 策略管理面                        | 新字段列表 / 详情 / PATCH / 启停 / 乐观锁 / reason 审计 / 缓存失效 / seed parity；`(app, admin-web)` 启停生效                                                                                   |
| 数据范围                          | app 用户从 admin-web 访问自己数据面 / 自助接口正常，跨角色域残留不放大；管理面仍 admin-only                                                                                                     |

### 8.3 客户端 / 端到端

- admin-web：能力 tab 显隐（含仅 app / 仅 admin / 双域）；密码三标识登录；QR 两种确认端；app 用户登录后
  默认页 / 菜单 / header / 无权限页；`(app, admin-web)` 停用后回退；OPAQUE 客户端 server static key 校验。
- mobile-app：OTP；OPAQUE 登录 / 设置 / 改密（WASM 实测通过后）；标准 CAP；app / admin 会话端点约束；
  app 会话扫 app 票，admin 会话扫 admin 票。
- miniapp：OTP-only 能力隐藏密码；扫码入口与 app 会话确认 app 票；不请求 `/auth/app/password/*`。
- 架构 drift spec：`auth-metadata` / permission coverage / authenticated-only ledger / realm authority /
  app-realm-self-service / policy seed parity / channel matrix snapshot / error code table 同步更新。
- 真实环境人工验收：移动真机 WASM / CAP、微信 DevTools / 真机 WXWebAssembly（独立批次）、admin web E2E。

## 9. 风险与待所有者决策

### 9.1 风险与缓解

| 风险                                           | 影响                                    | 缓解 / 监控                                                                                                                                         |
| ---------------------------------------------- | --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| 旧 app 用户口令被切断，用户不知道如何重置      | 普通用户无法用旧密码登录                | 保留 OTP 登录；admin-web / mobile-app 提供「忘记口令 / 设置口令」入口；迁移前通知与报告；宽限期保留旧行说明；清理延后                               |
| 回滚到旧代码后 OPAQUE 用户无法用旧 app 口令    | 回滚窗口的用户口令不可用                | 切换前备份旧行；回滚时以 OTP 登录 / 重置为兜底；口令切换前向优先说明；不承诺回滚恢复旧 Argon2 登录                                                  |
| admin-web 放开 app 后越权访问管理面            | app 用户看到 / 调用 admin 数据          | 管理面保持 `@RequireRealm(ADMIN)`；菜单 / 权限 / 数据范围 realm 过滤；漂移测试 + API 集成测试；`(app, admin-web)` 可一键停用                        |
| 扫码跨域误签 / 目标不清                        | app 账号误入 admin 或管理员误授普通用户 | 同域确认矩阵；target/allowedRealms 快照；确认页展示域；旧票 fail-safe；服务端 Lua 与 service 双重校验                                               |
| 策略字段增加导致默认放宽 / 读失败放行          | 登录或保护端降档                        | resolver 默认拒绝；静态上限不可突破；读失败不缓存并拒绝入口；全矩阵单测 + policy validation；能力字段由代码声明而非配置                             |
| 注册策略改动导致新管理员无法自助注册           | 运营流程变化                            | 管理端创建 / 邀请流程作为标准路径；若保留 adminSignup，仅管理面专用并单独立项；owner 决策 Q3                                                        |
| mobile-app CAP / WASM 真机不达预期             | 标准化进度受阻                          | 策略先以 `requireCap=false` 灰度；失败保留显式过渡门禁，不降为无 CAP；miniapp 维持 OTP-only；单独验证批次                                           |
| 策略缓存单实例 / 多实例不一致                  | 多副本策略不生效或旧值残留              | 多实例按 AU-18 延后；沿用 auth_client_policy 事件总线；不在本计划新增第二套缓存；多实例前先补跨实例失效                                             |
| 「Policy Center」范围膨胀                      | 延期交付 / 引入新故障面                 | 本计划只做声明 + 纯函数 resolver；通用引擎按 §3.5 触发条件立项；Authorization / DataScope 不并入                                                    |
| 现有 admin 前端 / 客户端旧缓存版本兼容         | 登录 start 响应形状变更导致旧客户端失败 | 新登录端点 + 旧别名过渡窗口；客户端同步发布；旧别名有明确删除批次；客户端版本最低要求监控                                                           |
| 记住我保存口令（admin 现有行为，所有用户沿用） | 共享电脑 / XSS / 本地解锁用户可解密口令 | 所有者 2026-12-16 已决定保留并接受残余风险（O-10）；小程序只记用户名；可选后续加固（TTL、登出 / 改密清理、non-extractable key）未实现，不阻塞本计划 |

### 9.2 待所有者拍板（plain language）

1. **统一登录页的扫码目标**：推荐「中立票 + 同域确认」——用户扫码时用哪个账号，登录后就是哪个账号的
   realm，页面上不需要「普通用户 / 管理员」选择器；同时接口保留可选 `targetRealm`，供桌面端或未来专属
   入口使用。若所有者要求 admin-web 必须预先指定「这次只允许管理员登录」的二维码，需要明确入口 UX
   （单独管理员登录页 / 切换器）并接受它是产品层选择，不影响账号 realm 权威。
2. **桌面端是否也服务普通用户**：推荐先保持桌面端 `[admin]`，避免扩大载体范围；如果产品希望普通用户
   也用桌面壳，需要确认是否同时接入标准 CAP / 桌面快捷登录的 app 语义。
3. **admin 自助注册**：推荐统一登录入口**只默认注册 app 普通用户**；管理员由管理端创建 / 邀请。
   现有 `adminSignup` 若仍需要，是否接受只在专门管理入口 / 邀请流程生效？或彻底取消？
4. **旧 app 口令的过渡体验**：推荐硬切换，不验证旧 Argon2（不做双口令）；用户通过 OTP / 忘记口令重设。
   是否接受这个断点？宽限期多久、是否需要短信 / 邮件通知、旧行何时清理？
5. **口令强度规则**：OPAQUE 服务端看不到明文，强度 / HIBP / 长度只能客户端约束；是否接受只做客户端
   （8–128、NFKC、不得等于标识）还是要求额外的客户端 HIBP / 弱口令表？
6. **miniapp 的 OTP-only 期限**：确认 WXWebAssembly 验证通过前一直只开 OTP；密码 tab 是隐藏还是保留
   「暂不可用」提示？验证失败时是否长期接受 OTP-only？
7. **app 用户默认自助范围**：推荐 app-user 默认只有「账号信息 + 口令设置/修改 + 会话管理 + 退出」；
   偏好写入是否开放？设备管理 / 身份绑定 / 锁屏 / MFA 对 app realm 是否先隐藏（推荐是）？
   管理端角色 / 菜单 UI 的 realm 选择器是否放 P1 或后续？
8. **admin 能否给 app 角色授予更多页面**：如果授予，是只授予 app realm 菜单 + 双域自助 API（推荐），
   还是希望部分原 admin 页面（管理面 API）也可被 app 域使用？后者会突破 realm 隔离，需另立安全评审。
9. **移动端标准 CAP 与传输**：是否确认采用标准 cap.js + `X-Cap-Token` header（无 cookie jar）方案？
   验证 WebView WASM 不通过时的降级策略（OTP-only / 临时例外）是否接受？
10. **策略层范围**：是否同意先做「强类型声明 + 纯函数 resolver」，不立项通用 Policy Center / 外部策略
    引擎？新策略字段是先在 seed / 配置生效，还是 P1 就要求 admin policy 页面可编辑？
11. **记住我（已决，2026-12-16，O-10）**：admin 现有「记住我」会加密保存口令；所有者决定**保留**
    并接受残余风险，所有用户一致（admin 与后续在 admin-web / admin-desktop 登录的 app realm
    普通用户；小程序保持只记用户名），不改为仅记用户名。详见决策记录 O-10 与调研 §5.4。
12. **OPAQUE / app.auth.opaque 开关粒度**：推荐保留全局 `app.auth.opaque` + 通过 `auth_client_policy`
    的 `allowed_login_channels` 按 `(realm, clientType)` 收窄；是否需要再拆成 per-realm 独立设置？
13. **admin-web 的 OPAQUE 登录标识输入**：推荐一个输入框支持「用户名 / 邮箱 / 手机号」并在客户端自动识别
    （服务端仍显式 `identifierType`）；是否需要单独的标识类型切换 / 标签？

### 9.3 更新台账建议（仅记录，不改台账文件）

- 新增条目建议（编号由台账 owner 分配，不在此抢占）：
  - **realm / 能力矩阵统一 + 策略 resolver**：状态「待确认 / 下批」，owner 为 Auth 后端 + contract；触发条件：
    所有者批准本设计。关联 D-01 修订、`LOGIN_CHANNEL_POLICY`、`auth_client_policy` 新列、`GET /auth/capabilities`。
  - **旧 app-password → OPAQUE 迁移与清理**：状态「待确认」，owner Auth + DB；触发条件：P2 批准；关联数据
    影响面报告、备份、宽限期、`@node-rs/argon2` 移除。
  - **QR 双 realm 目标 / 确认矩阵**：状态「待确认」，owner Auth / QR + 客户端；触发条件：P1 批准；关联
    `login-intent` 票 v2、Lua、审计 realm、miniapp / mobile-app 入口。
  - **mobile-app 标准 CAP / miniapp WXWebAssembly**：拆分自 AU-05；状态「下批 / 验证中」，owner 客户端 + 安全；
    触发条件：真机验证通过或失败止损。
  - **admin-web 双 realm 菜单 / 自助页与角色菜单 UI realm 支持**：状态「待确认」，owner Admin 前端 + Auth；
    与 AU-16（Q-App / app 扫码）合并跟踪或关闭原条目。
- 既有条目建议更新（仅建议）：
  - AU-01 / AU-02 / AU-03 / AU-06 等与策略解析 / 事务 / 有效角色重复的条目，在本计划落地后核对是否缩小范围；
  - AU-05 拆分 CAP（本计划覆盖）与 Lock（保留）；
  - AU-15（mobile-app 密码 tab）由本计划 §4.8 取代，完成后关闭；
  - AU-16（小程序扫 app 域名二维码 / 无 app Web 站点）在本计划 §5.3 后调整为「app 域 admin-web 确认」，
    原 Q-App 不再独立建站；
  - AU-18（多实例）工程前置已随 2026-12-17 收口波次闭环（ADR 0047；外部发布门禁见多实例就绪清单 §13），非本计划设计时点的「保持登记」；
  - AU-19（B5 账号互联 / app MFA / 资料扩展）已随 2026-12-17 收口波次实现（ADR 0048 / O-16），非设计时点的「暂停」。
- 文档更新由最终文档批次同步：`backend/permissions/login-account.md`、`error-codes.md`、`authorization.md`、
  `data-scope.md`、`backend/modules/auth.md`、`roadmap/auth.md`、`roadmap/miniapp.md`、`roadmap/admin-web.md`；
  本页登记 `.vitepress/config/zh.ts` sidebar 与 `plans/index.md`。

## 10. 文件触点清单（实施参考，不含改动）

**contract / 生成物**

- `packages/platform-any/contract/src/client.ts`（拆分能力与上限、通道策略、注册策略）
- `packages/platform-any/contract/src/` 下的策略声明文件（新增声明 / 纯函数，若采用独立文件；实施时创建）
- `packages/platform-any/contract/src/routes.ts`（capabilities、OPAQUE 登录新路由、旧路由标记）
- `packages/platform-any/contract/src/identity.ts`（OPAQUE 客户端错误 / password 格式常量若共享）
- `packages/platform-any/contract/src/audit.ts`（`APP_PASSWORD` 废弃标注；历史值保留）
- `packages/platform-any/contract/src/response-code.ts` / 快照 / i18n（错误文案与客户端映射）
- `packages/generated/api-types`、`apps/server/openapi.json`（DTO / 路由）

**server（libs/auth、libs/guards、libs/identity、libs/const、libs/cache、apps/api）**

- `libs/auth/src/modules/admission/auth-policy.service.ts`（委托 resolver；去 realm 分支）
- `libs/auth/src/modules/` 下新增 policy 模块（resolver / 声明读取 / 纯测试；实施时创建）
- `libs/auth/src/modules/client/**`（实体 / service / 校验 / 管理面 / DTO 新字段；admin-web 行）
- `libs/auth/src/modules/opaque/**`（identifier 解析、canonical identifier、`opaque-v1` 写入、双域、
  新 login 端点 / 旧别名）、`modules/password/auth-password.service.ts`（forget 双域、操作常量）
- 已移除的旧 app-password 模块（P2 / P3 删除）、`modules/app/app-capabilities.*`（统一能力）
- `libs/auth/src/modules/otp/**`（注册策略、审核 / 审计）、`modules/shared/shared.service.ts`（CAP 能力闸）、
  `modules/jwt/access-payload.validator.ts`、`modules/refresh/**`（策略键）
- `libs/auth/src/modules/login-intent/**`（票字段、Lua、QR / device service、audit、preflight）
- `libs/auth/src/modules/mfa/**`（admin-only 保持；决策走新字段）
- `libs/guards/src/guards/{realm,mfa,cap,sign,device,authorization}.ts`、`authorization/rbac-authorization.provider.ts`
- `libs/identity/src/user_identity/**`（格式识别 / 状态 / legacy 清理）、`user/shared/user.shared.service.ts`
- `libs/const/src/app/{setting,auth-admission-overrides}.ts`、`libs/cache/src/service/appSettings.cache.ts`
- controllers：`opaque.user.controller.ts`、`opaque.admin.controller.ts`、`opaque.login.controller.ts`（旧 app-password controller 已移除）、
  `qr.controller.ts`、`otp.controller.ts`、`auth.controller.ts`、`session.controller.ts`、
  `system/identity/{user.me,user_preference,user_identity,user_device,user_lock}.controller.ts`、
  `system/auth-policy/*`、`system/role/*`、`system/menu/*`
- migrations / seed：`auth_client_policy` 新列与 `(app, admin-web)` 行、`sys_menu` / `sys_role` / `sys_role_menu` /
  `sys_locale` / `app_setting`（opaque、password 废弃）；`db/seed/sys_*.json`
- 测试：`test/api/auth/opaque/**`、`qr/**`、`otp/**`、`test/architecture/*drift.spec.ts`、
  `client-policy-seed.parity.spec.ts`、`permission-coverage.registry.ts`、`auth-admission-coverage.json`

**客户端**

- `apps/admin/src/views/auth/**`（能力驱动 tab、统一 OPAQUE 标识、QR 目标提示）、`api/auth/{opaque,qr,otp}.ts`、
  `store/modules/user/user-auth.ts`、`api/request` / interceptors、`store/modules/app/app-setting-backend.ts`
- `apps/admin/src/views/me/**`（若复用 / 新建 app 自助页）、`router/**`、`layout/**/dropdown.vue`、
  `views/qr/**`、`views/system/{auth-policy,role,menu}/**`、`locales/**`
- `apps/mobile-app/src/http/{clientType,fetch-client}.ts`（QR 端点 allowlist、CAP header、OPAQUE）、
  `api/otp.ts`、新增 OPAQUE API、`views/login/index.vue`、session / secure-storage、`views/scan/**`
- `apps/miniapp/src/api/{app-capabilities,auth-capabilities,otp}.ts`、`pages/login/**`、`pages/scan/entry.ts`、
  `components/PageShell/index.vue`、`app-page-registry.ts`（旧 app 密码 API / 页面已移除）
- `apps/desktop`（双域与标准 CAP 已实现；仍只做承载 / 代理，不新造登录协议）

## 11. 参考

- [账号定 realm（K7）计划](./auth-realm-from-account-plan.md)
- [App realm 登录计划](./auth-app-realm-otp-plan.md)
- [自建扫码 / 本机桌面一键登录计划](./self-built-qr-device-login-plan.md)
- [Auth 内核重构计划](./auth-kernel-refactor-plan.md)
- [Auth R2 策略管理计划](./auth-r2-policy-management-plan.md)
- [Auth 权限模块审计决策记录](./auth-module-audit-2026-12-15-decisions.md)
- [Auth 权限模块审计遗留台账](./auth-module-audit-2026-12-15-ledger.md)
- [登录与账号域](../backend/permissions/login-account.md)
- [Token 与会话](../backend/permissions/token-session.md)
- [权限与安全总览](../backend/permissions/index.md)
- [授权](../backend/permissions/authorization.md)
- [数据权限](../backend/permissions/data-scope.md)
- [错误码目录](../backend/permissions/error-codes.md)
- [MFA](../backend/permissions/mfa.md)
- [认证全链](../backend/modules/auth.md)
- [小程序无 WASM 密码登录调研](../industry-research/miniapp-password-login-without-wasm-research.md)
- [小程序账号登录技术方案调研](../industry-research/miniapp-login-research.md)

## 12. 实施状态（2026-12-16，最终记录） {#implementation-status}

> 本节由最终文档同步补充，用于替代 header 与正文中「待排期 / 尚未实现」的实施前表述。
> 提交口径：分支 `feat/auth-module-audit` 从 `95719150` 起已本地提交（2026-12-17 收口共 26 个 commit `eb8ee611..b34d55f5`，**未 push**；实现批次
> `55c65056..cef6ef77`，其后含清理与文档提交，详见 git log）；含历史审计批次、Round 2 提交、决策 /
> 计划 / ADR 文档提交、P0–P3 / CAP / P2 客户端实现提交，以及最终清理与文档同步提交。最终清理移除了
> `LoginChannel.APP_PASSWORD`（`sys_log_auth` 历史 `password` 值仅为存量行保留）、`MePermissions` /
> 偏好与 OPAQUE 改密权限点（seed 菜单元素与角色授权同步清理）、CI app-password e2e step，并修正
> `AuthCapabilitiesController` 使用精确 `/auth/capabilities` 前缀。偏好 PATCH 与 OPAQUE 改密现为无权限点
> 双域自助。

### 12.1 交付分组与提交

| 批次                  | 内容                                                                                                                                                                                                                                 | 主要提交                                                                    |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| 决策 / 文档           | ADR 0043 / 0044 / 0045、本计划、策略调研与 Round 2 文档同步                                                                                                                                                                          | `3bedef74` · `c4cd53af` · `0b6384ef` · `51f50bb3`                           |
| P0 策略 / 能力矩阵    | contract 强类型声明 `auth-policy.ts`；server 纯 resolver / `AuthPolicyService` 委托；`allowed_login_channels` / `require_mfa_setup` 迁移与策略页字段；统一 `GET /auth/capabilities`；app-only 自助注册；MFA 验证结果指标             | `55c65056` · `e70b2c1d` · `732a62cf` · `5f83ad97`                           |
| P1 双域 / 自助 / QR   | admin-desktop 双域策略行启用；登录入口策略；中立 QR 票 + 同域确认 + 审计 realm；admin 能力驱动登录与 app 自助页；miniapp 能力门控 QR；mobile-app app 会话 QR                                                                         | `6c75064b` · `70cebb81` · `f869c41e` · `994a2fd1` · `d3f1b81e`              |
| CAP 标准              | desktop / mobile-app `cap-js`、四行 `require_cap` 归一、`X-Cap-Token` header 回落、mobile cap.js 客户端、删除 desktop/mobile native 例外、miniapp 硬门禁常量                                                                         | `c6dc774f`（+ `55c65056` 之前已落地的 CAP / deviceId 基础）                 |
| P2 统一 OPAQUE / 硬切 | contract 统一 OPAQUE 与口令强度路由；server 统一登录 / canonical identifier / `opaque-v1` / legacy 不读 / 口令强度 API / 删除旧 app-password 模块与依赖；`@walnut/client` 共享原语；admin 与 mobile-app 客户端接入；miniapp 移除密码 | `2e6dbb17` · `fe9e4d63` · `e08a1a6a` · `37e70764` · `0509ebb9` · `cef6ef77` |

迁移：`1793570000000-AuthClientPolicyChannels`（新列 + app×Web / Desktop 占位行）、
`1793580000000-EnableAppWebDesktopClients`（启用 `(app, admin-web)` / `(app, admin-desktop)`）、
`1793590000000-EnableStandardCapForDesktopMobile`（desktop / mobile 四行 `require_cap = NULL`）。
旧 app-password 行不迁移、保留为惰性残留；宽限期后的清理是运营动作，尚未执行。

### 12.2 验证读数（汇总自实现提交时的代理记录；2026-12-16 历史快照，非当前口径）

- 服务端 unit / architecture（2026-12-16 历史快照）：**313 文件 / 3113 通过 + 2 跳过**；定向 PG/Redis API 规格通过
  （统一 OPAQUE、QR 登录 / Q3、OTP 双域、`cap-guard-header` 5/5、mobile-app 签名、策略 / 迁移规格）。
- 契约 / 客户端（2026-12-16 历史快照）：contract **153**；`@walnut/client` **93**；admin **254**；mobile-app **205**；
  miniapp **431**；desktop **185**；`pnpm types:check` **25/25** 通过；admin / mobile-app / miniapp
  构建通过；OpenAPI 校验、contract routes / permissions / i18n、boundaries、`lint:seed` / lockfile /
  syncpack / secrets 与文档门禁均通过。
- 诚实边界：未声称全量服务端 integration；2026-12-17 复审修复后最终自动化门禁通过（`test:security` 92 files /
  805 tests；server unit / architecture 348 文件通过 / 3477 passed + 1 skipped；contract 153；admin 42 / 376；
  miniapp 54 / 542 + runtime 7 / 25；desktop 15 / 209 + `test:loopback` 9；mobile 28 / 237；tooling scripts
  1259 / 4 skipped；根 types 25/25、root test 30/30、lint 25/25 0 errors；OpenAPI / api-types hash 未变、
  auth manifest `sourceDigest=sha256:76c50924…`；修复前基线为 Batch A 21/199、Batch B 22/194、role 8、
  server-e2e 5/46/3 skipped、`test:security` 39/321，仅作历史对比）；真机 mobile CAP / OPAQUE、`miniapp`
  WXWebAssembly iOS / Android 真机、宽限期后的旧行清理、生产看板 / 告警实际接线、30 天观察、`prepush` / push
  均未完成。上述读数不作「全部已验证」口径。

### 12.3 残余与后续

- **人工验收**：移动端真实设备 CAP / OPAQUE / Keystore / QR（见
  [移动端真机验收清单](./mobile-app-real-device-acceptance-checklist.md)，`AU-22`）；`miniapp`
  iOS / Android 真机与低版本基础库兼容性（DevTools 闭环已通过；人工兼容性清单保留，不再有 OTP-only +
  2027 等价门禁）。
- **运营动作（外部发布门禁）**：`app-password-v1` 旧行在宽限期（计划建议至少 30 天，按所有者决定）后的清理；
  生产 Prometheus 抓取 / 看板 / 告警规则实际接线（2026-12-17 已交付 `deploy/monitoring/` 与活跃会话聚合 / 只读
  观察 CLI，生产接线与 30 天墙钟观察仍未执行）；旧库遗留 `app_setting` 迁移键物理清理可选。
- **策略中心后续批次**：**Policy Center v1 后端 + Admin UI + 运行期 observe/enforce 语义 + 消费接线已落地**
  （目录 / effective / revision / diff / simulate / mode / rollback、`/system/policy-center` 五 tab / FamilyEditor /
  CodeMirrorMerge diff / 回滚 / 模式 / 例外 / simulate / 权限门控 + 菜单 / 角色授权 / locale seed、`app_setting` 16 键迁移；
  `observeStrategy` preview 五族 vs 安全族 enforce-only；`PolicyCenterRuntimeService` / `decidePolicyRuntimeValue`；
  cleanup / risk / observation / session runtime / event-bus 五族消费接线；观察评估只读、不自动晋升；simulate
  observation 输入；legacy 回读移除与 `OtpSettingService.getAdminSignupEnabled` 删除；**fresh-seed 默认值 / failClosed
  投影与 Catalog render-key 已于 2026-12-17 收口**）。多实例跨进程缓存失效已随 AU-18 / ADR 0047 闭环；OpenAPI /
  schema / auth manifest 最新集成生成物已由最终验证批次刷新并双跑一致（已随 26 个本地提交提交，未 push）。
- **旧台账项（2026-12-17 全部关闭）**：`AU-09`（TOTP secret hygiene / 备用码 / 防重放）已实现关闭；`AU-19`（app
  账号互联 / app MFA / 资料扩展）已实现关闭；`AU-17`（桌面 D4b）已实现关闭；`AU-18` / `AU-30` 工程关闭、外部发布
  门禁单列；`AU-29` / `AU-31` / `AU-32` / `AU-33` 已关闭；剩余外部人工 / 运维项见 [遗留台账](./auth-module-audit-2026-12-15-ledger.md) §4。

### 12.5 2026-12-17 最终收口波次（已本地提交，26 commits，未 push；复审修复波次已在本地工作区完成、未提交）

- **架构收敛（O-14）**：DB after-commit helper / `withQueryRunnerTransaction` opt-in / OAuthLoginService /
  EffectiveRoleLoader + ALS memo / 真实场景夹具拆分（AU-01..04）；证据见台账 §1。
- **TOTP 与 app realm（O-15 / O-16，ADR 0048）**：旧 TOTP secret / 二维码永不重显；备用码重生成（再认证 +
  因子证明 + 限流 + 原子整组替换 + no-store + 审计）；TOTP 时间步 Redis 原子单调 CAS（±30s / TTL 180s /
  故障 50302）；app 账号绑定 / 解绑 canonical + advisory lock + 40000 + 不自动合并 + keep-one 含 OAuth +
  authzVersion bump；app MFA 策略驱动 / AT `mfaSetupRequired` / 双域自助 / `SysUserMfaTotpStatusGuard`；
  资料 age 等校验 + admin / miniapp UI；真实 API 13 场景。
- **多实例工程前置与运维边界（O-17 / O-21，ADR 0047）**：CAP `AUTH_CAP_TOKEN_STORE=file | redis`、
  `app.setting.changed` / `auth.policy.changed` / `auth.client_policy.changed` 跨实例失效与重连清缓存、OPAQUE
  GETDEL、实例身份 / 日志 / worker 心跳、socket websocket、nginx upstream / SSE、活跃会话 scrape 聚合 +
  `deploy/monitoring/` + 只读观察 CLI；双实例真实 PG/Redis 15 测试 + metrics 6（2026-12-17 最终验证）；实际多副本部署 /
  staging 演练 / 30 天生产观察为外部发布门禁。
- **桌面 D4b（O-18，ADR 0049）**：loopback 状态快照 / 只读 IPC / `/desktop/diagnostics` / 兜底页修复 / 显式
  点击渐进探测（LNA / 固定端口 / 202 / 60s / 深链降级）；`test:loopback` 9 / desktop 209 / admin 376（复审修复后快照；
  修复前基线为 4/4、desktop 198 / admin 328）；
  真实 Chromium LNA 弹窗 / OS 深链 / SmartScreen 为 AU-22 人工门禁。
- **残余硬化 / 测试 / 文档（O-22 / O-23 / O-24 / O-25 / O-26 / O-27）**：legacy `session_id=NULL` 按 sid 40401；
  R2-6..12 修复；会话维护契约；启动摘要改 Nest Logger；异常指标路径归一；测试命名 drift 守卫 + 106 标题；
  `test:security` 复审修复后 92 specs / 805 tests（修复前基线 39/321）；fresh 启动 / fresh-seed 投影 /
  Catalog render-key；**复审修复波次（O-27）**：APP:SETTING 形状校验 / 投影锁 / 失败 overlay、FunctionalGuard
  完整形状 fail-closed、Policy Center 加固、身份 / 登出、TOTP / 备用码、基础设施与四端客户端（详见
  [决策 O-27](./auth-module-audit-2026-12-15-decisions.md) 与 [最终收口计划 §7](./auth-permission-audit-final-closure-plan.md)）；
  三端手工闭环证据（修复波次前基线）与外部门禁记录见
  [三端闭环手册](../monorepo/three-end-closed-loop-verification.md) §8 与
  [最终收口计划](./auth-permission-audit-final-closure-plan.md)。

### 12.4 2026-12-16 最终新波次（已本地提交，26 commits，未 push）

- **miniapp WXWebAssembly 全量上线**：contract `CLIENT_CAPABILITIES` 将 `miniapp` 切为
  `capSolver:'cap-wx'`、`opaqueClient:true`；标准 CAP WASM 与 OPAQUE WASM / glue 经
  `apps/miniapp/scripts/extract-wasm-assets.ts` 抽取到 `src/assets/wasm`；统一 OPAQUE 登录 / 用户
  端点接受 miniapp；密码登录 / 设置 / 修改 UI + 强度检查落地；迁移 `1793600000000-EnableMiniappWasmCapOpaque`；
  移除 miniapp CAP 等价例外、`2027-12-31` 门禁常量 / env / overrides（例外登记表为空）；
  `auth-request-origin.guard.ts` 新增原生载体 servicewechat.com Referer 豁免。**证据**：unit 512/51
  files、production build 主包 1688.4 KB/2048.0 KB、automator 既有 e2e 10/10、真实后端
  `MINIAPP_REAL_AUTH_E2E=1` auth-wasm e2e 1/1（cap-wx 能力 / CAP token 缓存命中 / OTP 登录 / OTP
  重认证设密 / OPAQUE 登录 / refresh 轮换 / 旧口令拒绝 / 改密 / 新口令登录；console 0 error）；
  DevTools 无 `selectComponent('.page-shell')`，QR 入口由能力声明 + 既有 mock 扫码页 automator 覆盖。
  **未验证**：iOS / Android 真机、低版本基础库、性能 / 内存，人工兼容性清单保留。
- **严格 `opaque-v1`**：`libs/identity/src/user_identity/opaque-format.ts` 仅接受
  `metadata.format === 'opaque-v1'`；缺失 metadata / 旧 `app-password-v1` / 未知显式格式一律不按
  OPAQUE 读取（`resetRequired`、40103 等时假计算、OTP 重置覆盖）；旧格式识别分支删除，历史 migration /
  audit 保留；旧 app-password 模块 / 路由 / 设置 / 依赖已移除。
- **Policy Center v1 后端 + Admin UI + `app_setting` 迁移**：新领域模块
  `apps/server/libs/auth/src/modules/policy-center/**`；迁移 `1793610000000-PolicyCenter` 建
  `sys_policy_value` / `sys_policy_revision` / `sys_policy_mode`；四类边界（invariant /
  bounded-tunable / time-bound-exception / bootstrap-kill-switch），不变量只读、revision append-only +
  CAS + reason / actor + 审计 + rollback；admin API `/system/policy-center/*` 与权限点
  `system:policy-center:{list,read,update,simulate,rollback}` seed（developer 全授、admin
  list/read/simulate、visitor/root 不授）；seed 同步落 System 菜单 `PolicyCenter` + developer/admin
  角色授权 + zh/en locale keys；**Admin UI** `/system/policy-center` 五 tab / schema FamilyEditor /
  CodeMirrorMerge diff + 回滚 / 模式到期校验 / 例外视图 / simulate 多 section 干跑 / 权限门控与
  zh/en 文案已落地，admin 32 文件 / 287 用例（新增 34 用例 / 3 文件）、typecheck/build、定向
  eslint/oxfmt、`lint:seed`、seed drift specs 16 用例通过；16 个 `app_setting` 安全策略键迁入
  `sys_policy_value`，`app.crypto.hkdfInfo` 改 `WalnutAdminConstCryptoHKDFInfo`，`app.default.role` 并入
  `app.functional.role`，seed 仅 5 前端键 + `lint:seed` 禁入，通用 setting 写迁移 / 退役键 40000 并委托
  Policy Center，`APP:SETTING` 投影合并策略值。**边界**：observe / enforce 模式记录 / 审计 / 到期 /
  effective / simulate 已落库；**运行期波次**已补齐 `observeStrategy` / `PolicyCenterRuntimeService` / 五族消费接线 /
  过期 observe 回落 enforce / 观察评估只读 / simulate observation / legacy 回读移除；旧库遗留行运行时忽略，物理清理
  可选；OpenAPI / schema / auth manifest 最新集成生成物已刷新并经最终验证批次双跑核对，已随 26 个本地提交提交（未 push）。
- **env / config 治理 Phase 0–2**：`env-registry.ts`（2026-12-16 运行期波次后快照 91 活跃 = 79 validated +
  1 process-only + 1 internal + 2 runtime-provided + 2 bootstrap + 6 test-only，24 retired）+ parity / drift 门禁 +
  禁止 allowlist 外裸读 `process.env`；移除 `AUTH_REALM_ENFORCE` / `AUTH_CLIENT_ENFORCE` /
  `AUTH_ADMISSION_OBLIGATIONS`、`AUTH_CLIENT_*` / `AUTH_DEFAULT_ABSOLUTE_TTL_*` / `client-policy.env.ts`、
  `AUTH_RT_REUSE_GRACE_SECONDS` / `AUTH_DEVICE_TRUST_DAYS` 公开 env；**Phase 1** cleanup 三内部过渡 env 退役
  （消费 `auth.cleanup.retention`）；**Phase 2** event-bus 两调参 env 退役（消费 `auth.event-bus.tunables`）、
  `AUTH_EVENT_BUS_CHANNEL` 由 `APP_CACHE_PREFIX` 派生、`INSTANCE_ID` 自动生成、`APP_INSTANCE_ROLE` 按进程入口派生
  （启动摘要打印计算身份），`AUTH_EVENT_BUS_ENABLED` 保留应急 env；Phase 3 可选模板密钥补密文仍待密钥所有者；
  见 [ADR 0046](../adr/0046-backend-env-config-governance.md) 与 [env 治理计划](./backend-env-config-governance-plan.md)。
- **运行期 / 配置 / 测试波次**：真实后端集成 / server-e2e 扩面（`opaque-boundary`、`miniapp-cap-advanced`、
  `policy-center-api`、`policy-center-app-setting`、`policy-runtime-api`、`policy-runtime-session`、
  `policy-runtime-consumers`、`seed-policy-setting-boundary`、`auth-wave-migrations`、`auth-miniapp-policy-state`、
  `miniapp-policy-center.server-e2e`、`policy-runtime-e2e.server-e2e`；真实子进程 + 真实 HTTP/PG/Redis）；首批发现
  并修复 3 个缺陷（defaultRole DI、179349 重放作用域、revisions 分页 / UUID 校验 50000），原 `it.fails` 转正。
