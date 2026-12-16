# 权限与认证（Auth）路线图

> **2026-12-12 重新梳理（历史口径；登录面已由 2026-12-16 ADR 0043 统一 OPAQUE 修订）**：
> 微信高级生态取消；基础 openid 模块、`sys_user_wechat` 表、openid 绑定与小程序 openid 登录保留，
> 默认开关控制。登录面收敛为**统一 OPAQUE（旧 app 账号密码已硬切移除）、手机验证码、邮箱验证码**；
> 扫码改为**自建**（Web 二维码 + 确认端按中立票 / 同域矩阵确认）；桌面端做**本机设备发现 + 一键登录**。
> 取消项只有：微信开放平台「网站应用」、Web 微信 OAuth、手机号快速验证、微信扫码登录；基础 openid 不在此列。
>
> **执行顺序真源**：[Auth 全链路交付路线图](../plans/auth-full-chain-delivery-roadmap.md)。
> 本文只回答「Auth 基座还差什么、当前在哪个阶段、哪些明确不做」；批次、依赖、真实验收与回滚
> 以全链路路线图与各专项计划为准。
>
> **定位**：Auth 模块的中长期路线图。独立审查证据在
> [认证与权限复审](../review/backend/auth-audit-2026-12-11.md)，执行留痕在
> [夜间任务留痕](../plans/overnight-worklog.md)。
>
> **状态**：进行中（2026-12-16 最终同步）。服务端内核主路径已完成；R1 / R2 生产化与授权运营已在本地分支收口（未 push）
> （R2 的策略 / 会话 / MFA admin UI 已由 2026-12-15 夜间审计补齐）；R3 的 **B0–B2 已完成、B3–B4 延后实施**
> （多实例独立评估清单已建，见 [auth-multi-instance-readiness](../plans/auth-multi-instance-readiness.md)）；
> Auth 内核重构 **K0–K6 已完成**；app realm 登录 **B2–B4 已完成（自动化；真机 / runtime 证据待补；B4 旧 app 口令已硬切）**；
> 自建扫码 **Q0–Q3 已完成**、Q-App 能力由中立 QR + 同域确认覆盖；桌面快捷登录 **H / D 主路径已完成**，D4b 条件批准；
> **K7「账号定 realm」已完成：K7a / K7b / K7c 都已落地（K7c 为自动化完成，真机 / DevTools 证据待补）**，
> `admin-mobile` 已完全移除（无兼容层）。**2026-12-15 夜间全量审计 / 修复 / 独立复审已完成自动化部分**
> （历史批次已提交 `95719150..d05fafc2`；Round 2 审计项已提交 `5bb3cba5..65936b1d`；未 push）。
> **2026-12-16 所有者批准的 P0–P3 实现已提交**：realm 隔离 + 能力矩阵统一 / 统一 OPAQUE / admin-web +
> admin-desktop 双域 / 中立 QR / 标准 CAP / Policy Center-lite 已落地（本地分支已分多批提交，未 push；
> 实现批次 `55c65056..cef6ef77`，其后含清理与文档提交，详见 git log；见 ADR 0043 / 0044 / 0045 与
> [realm 计划 §12](../plans/auth-realm-capability-unification-plan.md)）。
>
> **2026-12-16 最终新波次（工作区未提交）**：miniapp 经 WXWebAssembly **全量上线** `cap-wx` + 统一
> OPAQUE（`opaqueClient:true`，密码登录 / 设置 / 修改 UI + 强度检查；CAP 等价例外 / 2027 门禁移除、
> 例外登记表为空；DevTools 闭环已通过，iOS / Android 真机待人工）；**严格 `opaque-v1`**（仅
> `opaque-v1` 可按 OPAQUE 读取，旧格式识别分支删除，历史迁移 / 审计保留）；**Policy Center v1 后端 +
> Admin UI + `app_setting` 迁移**（三表 179361、目录 / effective / revision / diff / simulate / mode /
> rollback、16 键迁移、HKDF 代码不变量、seed 仅 5 前端键；`/system/policy-center` 五 tab / FamilyEditor /
> CodeMirrorMerge diff / 回滚 / 模式 / 例外 / simulate / 权限门控 + System 菜单 `PolicyCenter` +
> developer/admin 角色授权 + zh/en locale keys；observe / enforce 决策分支当前仍 enforce-only）；
> **env / config 治理**（单一 `env-registry`、移除 `AUTH_CLIENT_*` / 默认 TTL /
> reuse grace / device trust 公开 env 与旧开关；cleanup 保留内部过渡 env）；见 ADR 0043—0046 与
> [app_setting 迁移计划](../plans/auth-config-policy-center-migration-plan.md) /
> [env 治理计划](../plans/backend-env-config-governance-plan.md)。
>
> **一句话判断**：Auth 基座已覆盖四端（含 miniapp）统一 OPAQUE / 标准 CAP、双域 Web / 桌面、中立 QR
> 同域确认、Policy Center v1 后端 + Admin UI 与基础策略解析；当前主线是**真机验收（mobile CAP / OPAQUE、miniapp
> iOS / Android）、observe 决策分支与消费接线、运营观察 / 旧行清理、OpenAPI / auth
> manifest 重生成与推送复核**；微信只保留基础 openid 能力，不再为高级生态保留新入口。
>
> **最新审计留痕**：[评审快照](../review/backend/auth-module-audit-2026-12-15.md)、
> [实施报告](../reports/auth-module-audit-2026-12-15-implementation.md)、
> [遗留台账](../plans/auth-module-audit-2026-12-15-ledger.md)、
> [决策记录](../plans/auth-module-audit-2026-12-15-decisions.md)（含 2026-12-16 所有者决策 O-01..O-10）、
> [总计划](../plans/auth-module-audit-plan.md)、
> [realm 能力矩阵统一计划](../plans/auth-realm-capability-unification-plan.md)、
> [WXWebAssembly spike](../plans/miniapp-wxwebassembly-cap-opaque-spike.md)、
> [移动端真机验收清单](../plans/mobile-app-real-device-acceptance-checklist.md)、
> [策略中心调研](../industry-research/auth-policy-engine-research-2026-12-16.md)。
>
> **2026-12-16 架构决策**：[ADR 0043](../adr/0043-auth-realm-capability-unification-and-unified-opaque.md)
> （realm 隔离 / 统一 OPAQUE / 双域 / 中立 QR）、
> [ADR 0044](../adr/0044-native-cap-strategy-and-miniapp-wxwebassembly-gate.md)
> （原生标准 CAP / `X-Cap-Token` / 小程序过渡门禁）、
> [ADR 0045](../adr/0045-internal-typed-policy-center-evolution.md)（内部策略中心 / 外部 PDP 后置）与
> [ADR 0046](../adr/0046-backend-env-config-governance.md)（后端 env / config 治理）。

## 0. 现状基线

### 0.1 已完成（有代码与测试证据）

| 能力       | 现状                                                                                                                                                                                                                                                                                                                                                                         | 主要证据                                                                                                                                                               |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 登录协议   | 统一 OPAQUE（admin + app；`POST /auth/opaque/login/{start,finish,client-error}`，canonical userName；四端 admin-web / admin-desktop / mobile-app / miniapp；旧 `/auth/opaque/user/login/*` 兼容别名；**仅 `opaque-v1` 可读**）、OTP（邮件 / 短信）、Google FedCM、GitHub / Gitee OAuth；均接入 clientContext；遗留 app 密码与非 `opaque-v1` 格式端点已移除 / `resetRequired` | `apps/server/libs/auth/src/modules/{opaque,otp,google,oauth}`、`packages/platform-any/contract/src/auth-policy.ts`、`libs/identity/src/user_identity/opaque-format.ts` |
| 令牌与会话 | AT + RT 行级轮换、Redis 在线会话、`session_id` 关联、绝对 TTL、reuse detection、会话列表 / 按 sid 踢 / 全端登出、cookie / header / body 三通道                                                                                                                                                                                                                               | `apps/server/libs/auth/src/modules/{refresh,session}`                                                                                                                  |
| 多端维度   | `realm` / `clientType` / `deviceId` 进 AT / RT / 会话 / 审计；`auth_client_policy` 端策略；跨端 token 混用拒绝；40121–40124                                                                                                                                                                                                                                                  | `packages/platform-any/contract/src/client.ts`、迁移与集成测试                                                                                                         |
| MFA        | 一次性 ticket、因子变更策略、verified 缓存绑 AT、step-up、首次绑定 reauth                                                                                                                                                                                                                                                                                                    | `apps/server/libs/auth/src/modules/mfa`、`libs/identity/src/user_mfa`                                                                                                  |
| 授权       | `AuthorizationProvider` + `PermissionMatcher`（精确 / 授予侧通配 / AND-OR / orRole / `*` 仅 root）；visitor 只读；高角色目标保护                                                                                                                                                                                                                                             | `apps/server/libs/guards/src/authorization`、`data-scope.service`                                                                                                      |
| 数据权限   | 六档 + PG RLS；`assertUserInScope`；系统通道豁免登记                                                                                                                                                                                                                                                                                                                         | `apps/server/libs/system/src/data-scope`                                                                                                                               |
| 安全链     | Device / Sign / CAP / Risk / MFA 按端策略消费；浏览器只认签名 device cookie；`SameSite=Lax` + Origin / Referer；refresh HS256                                                                                                                                                                                                                                                | `apps/server/libs/guards/src/guards`、`cookie.service`                                                                                                                 |
| 可观测     | 结构化 AuthAudit、Prometheus 指标（登录 / 4012x / RT reuse / authzVersion / policy cache / MFA verify 结果）、标签白名单、`/internal/metrics`                                                                                                                                                                                                                                | `apps/server/libs/observability`、[审计与指标](../backend/permissions/audit-metrics.md)                                                                                |
| 工程       | 注释 Lint、Auth 手册、数据库 / 接口 / ER 文档、`test:security`、日志脱敏门禁、runbook                                                                                                                                                                                                                                                                                        | `tooling/eslint-config`、`apps/docs/src/zh-CN/content/backend/permissions/**`                                                                                          |

### 0.2 已完成的生产化与重构批次

| 批次 / 领域                 | 状态                                                                             | 说明                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R1 生产化收口               | 已完成（本地分支，未 push）                                                      | 强制开关、key ring / kid、高角色 step-up、admin AT 内存化 + 刷新恢复、CSRF / 小程序存储边界结论、日志脱敏、`test:security`、runbook                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| R2 授权与策略管理           | 已完成批次 A / B（本地分支，未 push）                                            | 策略 CRUD + 契约 + 审计；权限匹配器下沉、执行级矩阵、数据权限边界、RLS 补强、Provider 扩展；**策略 / 会话 / MFA admin UI 已由 2026-12-15 审计补齐并提交本地分支**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| R3 多实例与观测             | B0 / B1 / B2 已完成；B3–B4 延后实施（2026-12-16 决策）                           | 指标地基、跨实例事件总线（含 60s socket reconcile 与 OAuth SSE 跨实例投递）、清理任务已落地；**多副本前置（B3：CAP Redis / appSettings 失效 / socket transports）与 runbook 定稿 / 演练（B4）未开始**（见 [R3 计划](../plans/auth-r3-multi-instance-observability-plan.md)）                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| B2–B4 app realm             | B2/B3 已完成；B4 旧 app 密码已硬切移除（由统一 OPAQUE 取代）                     | OTP 双通道、小程序登录 UI、realm 隔离；2026-12-16 统一 OPAQUE（canonical userName / 邮箱 / 手机号）与 `opaque-v1` 已落地，旧 `/auth/app/password/*` 已移除；真机 / runtime 人工证据待补                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Auth 内核 K0–K6             | 已完成（本地分支，未 push）                                                      | `AuthContext`、JWT facts、`RealmGuard`、`AuthPolicyService`、元数据回填、EnforceAll、default-deny、旧开关清理                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| K7 账号定 realm             | 已完成（K7c 自动化；真机 / DevTools 证据待补）                                   | K7a 契约 + 登录 / 会话权威（零可见、无 DB 迁移）；K7b `(realm, clientType)` 策略 / realm floor / CAP 等价门禁；K7c 放开 admin realm、补 MFA / 扫码允许集、移除 admin-mobile（无兼容层）；见 [K7 计划](../plans/auth-realm-from-account-plan.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| S1–S5 / T1 修复             | 已完成（本地分支，未 push）                                                      | 设备 / visitor 越权、CRUD / 类级权限覆盖、MFA / OPAQUE 限流与日志、40109 自愈、OAuth 指标、auth api-spec 收集失败                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 测试基建                    | 已完成 / 自动化部分完成                                                          | 集成测试按轮隔离 PG 库与 Redis 逻辑库 / 键前缀；e2e 有真实后端进程、独立 PG/Redis 栈与 baseline；T2 自动化矩阵已绿，2026-12-15 审计补充边界 API spec、seed parity drift spec 与真实场景 server-e2e；真机 / 桌面人工证据待补                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 2026-12-15 夜间审计         | 已完成（自动化；历史批次已提交、Round 2 已本地提交未 push）                      | 四路审计 + 修复 + 独立复审 + 真实 HTTP/PG/Redis 验证；无未处理复审 P0/P1；剩余项见 [遗留台账](../plans/auth-module-audit-2026-12-15-ledger.md)（AU-05/06/07/08/12/14 由 Round 2 本地提交关闭，AU-09/18/22 等见台账）；结果见 [评审快照](../review/backend/auth-module-audit-2026-12-15.md)                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 2026-12-16 所有者决策       | 已确认（D-01..D-13 获批；O-01..O-10 新决策）                                     | 保留 realm 隔离 + 能力矩阵统一；统一 OPAQUE / 旧 app Argon2id 硬切；admin-web / admin-desktop 双域；中立 QR；原生标准 CAP；内部策略中心；30 天观察与回滚；`active=false` 语义修正；清理保留期 7/180 天；多实例延后；移动端 debug APK 侧载 + 真机验收清单；「记住我」保留既有加密保存口令（所有用户一致，接受残余风险，O-10）（见 [决策记录](../plans/auth-module-audit-2026-12-15-decisions.md)）                                                                                                                                                                                                                                                                                                            |
| 2026-12-16 Round 2 本地提交 | 已提交（本地分支，未 push；提交范围 `5bb3cba5..65936b1d`）                       | CAP/Lock 原生 deviceId、Redis 限流共享存储、会话 DTO `deviceName` / `lastActiveAt`、WebAuthn 列表 / 解绑、miniapp 端侧存储加密、desktop QR 深链支持；复审修复已并入；新增对应单测 / API spec / 集成测试；多实例就绪评估文档                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 2026-12-16 P0–P3 实现       | 已提交（本地分支，未 push；实现批次 `55c65056..cef6ef77`，其后含清理与文档提交） | 类型化策略声明 + 纯 resolver；app-only 自助注册；双域 admin-web / admin-desktop；AppSelfService 自助页；中立 QR 同域确认；统一 OPAQUE + legacy 硬切 + 口令强度 API；标准 CAP + `X-Cap-Token`；MFA 结果指标；迁移 `179357/179358/179359`；后续清理 `MePermissions` / 自服务权限点与 seed 授权、`LoginChannel.APP_PASSWORD`、CI app-password e2e step；自动化 / 定向规格通过（详见 [realm 计划 §12](../plans/auth-realm-capability-unification-plan.md) 与 [决策 O-11](../plans/auth-module-audit-2026-12-15-decisions.md)）；真机 / 旧行清理 / 生产看板未完成                                                                                                                                                 |
| 2026-12-16 新波次（工作区） | 工作区实现（未提交）                                                             | miniapp WXWebAssembly 全量上线（`cap-wx` + `opaqueClient:true`，密码 UI / 强度检查，2027 门禁与等价例外移除，DevTools 闭环通过）；严格 `opaque-v1`（旧格式识别分支删除）；Policy Center v1 后端 + Admin UI + `app_setting` 迁移 179361（16 键、HKDF 常量、admin API + 权限 seed；`/system/policy-center` 五 tab / FamilyEditor / CodeMirrorMerge diff / 回滚 / 模式 / 例外 / simulate / 权限门控 + System 菜单 + developer/admin 授权 + zh/en locale；admin 32 文件 / 287 用例、typecheck/build、定向 eslint/oxfmt、`lint:seed`、seed drift specs 16 用例通过；observe 决策分支仍 enforce-only）；env / config 治理（`env-registry`、旧环境变量移除，见 ADR 0046）；OpenAPI / auth manifest 待集成批次重生成 |

### 0.3 未完成 / 明确边界

| 项                     | 现状                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | 影响 / 下一步                                                                                                                                                                                                         |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| K7 admin native        | K7a / K7b / K7c 已完成：miniapp / mobile-app 的管理员账号走 OTP + MFA；MFA / 扫码允许集已放开；`admin-mobile` 已删除                                                                                                                                                                                                                                                                                                                                                                           | 2026-12-15 夜间审计已覆盖自动化真实场景与边界；真机 / DevTools 证据仍待补                                                                                                                                             |
| 移动端                 | 客户端单载体化：删除 `VITE_MOBILE_APP_TARGET` / admin-mobile 构建目标，统一 `mobile-app`；安全存储已完成（真机 Keystore 证据待补）；服务端 `admin-mobile` 已删除；统一 OPAQUE、标准 CAP、app 会话 QR 与密码 tab 已实现（`0509ebb9` 等）                                                                                                                                                                                                                                                        | 管理员 OTP + MFA 与扫码已放开；真机 CAP / OPAQUE / Keystore 待验收；本轮不做商店发布，debug APK 侧载 + [真机验收清单](../plans/mobile-app-real-device-acceptance-checklist.md)                                        |
| 自建扫码               | Q0–Q3 已完成（端点、Web UI、审计 / 限流 / 40109）；admin-web 二维码已是正式能力；中立票 + 同域确认 + 审计实际 realm 已落地                                                                                                                                                                                                                                                                                                                                                                     | 小程序 / mobile-app 的 app 会话可确认 app 域票，跨域 `40054` 仍拒绝；旧 v1 票 fail-safe admin-only；admin-web 双域承载 app 登录                                                                                       |
| 桌面快捷登录           | H0–H4 / D0–D3 / D4a 已完成；D4b loopback 探测 UI 条件批准 / blocked；Round 2 本地提交已实现 QR 深链支持（`6d9525b7` / `65936b1d`，未 push）                                                                                                                                                                                                                                                                                                                                                    | 真实安装包 / 真实更新 / 真机人工证据待补；admin-desktop 双域 + 标准 CAP 已实现（`6c75064b` / `179358` / `179359`）                                                                                                    |
| 端侧凭据存储           | admin AT 已内存化 + 刷新恢复；移动端 AT / RT / signKey 已进 Android Keystore 安全存储（自动化；真机证据待补）；小程序端侧存储加密已由 Round 2 本地提交 `4770ca32` 实现（AES-256-GCM + 独立密钥文件，未 push；非 OS Keystore）                                                                                                                                                                                                                                                                  | 真机 Keystore / 重启恢复证据待补（见验收清单）                                                                                                                                                                        |
| 策略管理 UI            | **已落地（2026-12-16，CL-01 + Policy Center UI）**：`/system/auth-policy`（列表 / 详情 / 编辑 / 启停、reason、expectedVersion 40003、显式 / 继承、visitor 只读）；会话与 MFA 管理 UI 亦已补齐；已支持编辑 `allowed_login_channels` / `require_mfa_setup`；**Policy Center 页面 `/system/policy-center`**（Catalog & Effective Values / History & Rollback / Modes / Exceptions / Simulate 五 tab，schema 驱动 FamilyEditor、CodeMirrorMerge diff + 回滚、权限门控、System 菜单 + locale keys） | Policy Center v1 后端 + Admin UI 已落地；observe 决策分支仍 enforce-only，cleanup / 观察 / 风险阈值消费接线与 legacy 回读清理待后续（见 ADR 0045 / [迁移计划](../plans/auth-config-policy-center-migration-plan.md)） |
| 多实例                 | R3-B0–B2 已完成：指标、跨实例事件总线、socket reconcile、OAuth SSE 跨实例投递、清理任务；B3–B4 **延后实施**（2026-12-16 所有者决策）                                                                                                                                                                                                                                                                                                                                                           | 独立评估清单已产出（[auth-multi-instance-readiness](../plans/auth-multi-instance-readiness.md)）；限流共享存储由 Round 2 本地提交 `53fbd8c5` 实现（未 push），其余多副本前置待触发条件                                |
| Realm / 能力矩阵       | **已实现**：保留 realm 隔离 + contract 强类型声明 / 纯函数 resolver；admin-web / admin-desktop 双域（179358）；中立 QR 同域确认；公共注册仅 app；管理面恒 admin-only；统一 `GET /auth/capabilities`                                                                                                                                                                                                                                                                                            | 自动化 / 定向规格已过；真机与运营验证按台账 / 验收清单补；Policy Center v1 后端已落地（见下行）                                                                                                                       |
| 统一 OPAQUE            | **已实现**：admin 与普通用户统一 OPAQUE（canonical userName / 邮箱 / 手机号）；**仅 `opaque-v1` 可按 OPAQUE 读取**（旧 app Argon2id / 缺失 metadata / 未知格式硬切，不转换 / 双写 / 不读，OTP 重置；旧格式识别分支删除、历史迁移 / 审计保留）；口令强度 k-anonymity SHA-1 前缀 API；旧 app-password 模块 / 路由 / `@node-rs/argon2` 移除；「记住我」保留既有行为（O-10）；**miniapp 全量接入 OPAQUE（`opaqueClient:true` + 密码 UI）**                                                         | 旧行宽限期清理与真机验收待执行（本地分支未 push）；miniapp iOS / Android 真机待人工                                                                                                                                   |
| 原生 CAP               | **已实现**：四端标准 CAP（`admin-desktop` / `mobile-app` `cap-js`，`miniapp` `cap-wx` 经 WXWebAssembly）；CAP token cookie 优先 + `X-Cap-Token` 回落；miniapp CAP 等价例外与 2027 门禁移除（例外登记表为空）                                                                                                                                                                                                                                                                                   | miniapp DevTools 闭环已过（unit 512/51 files、build 主包 1688.4 KB/2048.0 KB、automator 10/10、真实后端 auth-wasm e2e 1/1）；iOS / Android 真机与兼容性清单待人工（ADR 0044）                                         |
| 策略中心               | **Policy Center v1 后端 + Admin UI 已实现**：三表 179361、目录 / effective / exceptions / revisions / diff / simulate / mode / rollback、`system:policy-center:*` 权限 / 菜单 / 角色授权 / locale seed、16 个 `app_setting` 键迁移、HKDF 代码不变量、通用 setting 禁写迁移键 + 缓存投影；`/system/policy-center` 五 tab + schema FamilyEditor + CodeMirrorMerge diff / 回滚 + 模式 / 例外 / simulate；observe / enforce 仅记录与展示，**决策分支仍 enforce-only**                              | cleanup / 观察 / 风险阈值消费接线与 legacy 回读清理待后续；多实例按 readiness 清单延后；OpenAPI / auth manifest 待集成批次重生成（ADR 0045 / 0046）                                                                   |
| 后端 env / config 治理 | **Phase 0 已落地**：单一 `env-registry.ts`（分类 / 生命周期 / 模板对账 / retired 账本）+ 禁止 allowlist 外裸读 `process.env`；移除 `AUTH_CLIENT_*` / `AUTH_DEFAULT_ABSOLUTE_TTL_*` / `AUTH_RT_REUSE_GRACE_SECONDS` / `AUTH_DEVICE_TRUST_DAYS` 与旧开关；cleanup 保留内部过渡 env                                                                                                                                                                                                               | Phase 1（cleanup 策略族接读 + 下线过渡 env）与 Phase 2（event-bus / 会话运行期调参）交接；见 ADR 0046 / [env 治理计划](../plans/backend-env-config-governance-plan.md)                                                |
| OpenAPI 安全元数据     | **已落地（2026-12-16）**：`x-walnut-guards` / `x-walnut-permission` / `x-walnut-role` / `x-walnut-role-mode` 自动注入；`currentRole` 为 `string \| null`，新签 AT 使用 `sid` 必填的 `IWalnutAdminIssuedAccessTokenPayload`                                                                                                                                                                                                                                                                     | 无（生成物随代码重导）                                                                                                                                                                                                |
| 微信高级生态           | 已取消（开放平台网站应用 / Web 微信 OAuth / 手机号快速验证 / 微信扫码登录）                                                                                                                                                                                                                                                                                                                                                                                                                    | 基础 openid 模块 / 表 / 绑定 / 小程序 openid 登录保留，默认开关控制；见 §4                                                                                                                                            |

## 1. 设计原则

1. **K 是硬前置**：先让 realm / 端 / 会话 / 授权判定点收口到 `AuthContext` + `RealmGuard` +
   `AuthPolicyService` + 声明式元数据，再新增 app realm、扫码、设备或新端；K2 解锁 B2 的
   metadata / DTO / service 面，K3 解锁 B2 的 native 预认证，K4 解锁 QR / device 端点。
2. **单一真源**：DB RBAC 四表是权限唯一真源；Redis / AT 只是派生缓存 / 快照；不新增第二套
   会话 / 权限表。扫码与快捷登录只调用既有 `generateAuthTokens`，不造第二套会话。
3. **默认拒绝 + 可观察**：新安全档位先 observe 记录、再 enforce；所有强制开关有回滚路径；
   K3.5 元数据回填与 K4 enforce 分开评审，避免一个 PR 同时改语义与改声明。
4. **契约先行**：realm / clientType / roleMode 用联合类型；端侧差异通过 policy / feature flag
   表达，不靠散落 if；声明式准入 / 权限 / 角色 metadata 与服务端同步投射进 OpenAPI 扩展
   （`x-walnut-guards` / `x-walnut-permission` / `x-walnut-role` / `x-walnut-role-mode`），
   生成物与契约同源（2026-12-16 更新：旧句「新 metadata 不进 contract / OpenAPI」已过期）。
5. **真实链测试**：认证链不用 mock 代替；集成测试与 e2e 必须真实 server 进程 + 真实 HTTP +
   测试 PG / Redis；外部短信 / 邮件只在 provider 边界替换。
6. **不做微信高级生态**：不再为微信开放平台、Web OAuth、手机号组件或微信扫码保留新入口；
   基础 openid 模块 / 表 / 绑定 / 小程序 openid 登录保留，默认关闭、只维护不扩展。

## 2. 当前阶段

### 2.1 K · Auth 内核重构（主线）

| 批次    | 目标                                                                                                       | 状态                                       |
| ------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| K0 / K1 | `AuthContext` 骨架、JWT facts、`RealmGuard` observe（零行为变化）                                          | 已完成（本地分支，未 push）                |
| K2      | 元数据装饰器 + 登录 / 刷新入口 `EnforceEntry` + 覆盖报告                                                   | 已完成                                     |
| K3      | `AuthPolicyService` 接管 CAP / Sign / MFA / Device / Risk 义务 + native 预认证 CAP                         | 已完成                                     |
| K3.5    | 全 handler 元数据回填（realm / client / 准入类别）                                                         | 已完成                                     |
| K4      | `EnforceAll` + 删除手写准入                                                                                | 已完成                                     |
| K5      | Permission / Role 迁全局 + `default-deny` + 覆盖门禁硬失败                                                 | 已完成                                     |
| K6      | 删除旧开关 / 过渡装饰器，文档与计划状态收口                                                                | 已完成                                     |
| K7a     | 契约 + 登录 / 会话权威：realm 由账号决定；零用户可见、无 DB 迁移                                           | 已完成                                     |
| K7b     | 策略 / 守卫 / 义务：realm 感知策略、realm floor、MFA / CAP / Sign / Device、数据权限                       | 已完成                                     |
| K7c     | 放开 miniapp / mobile-app 的 admin realm；补服务端 MFA / 扫码允许集；移除 admin-mobile；服务端单客户端收口 | 已完成（自动化；真机 / DevTools 证据待补） |

### 2.2 R · 生产化、授权与运维

- **R1 已完成（本地分支，未 push）**：强制开关、key ring / kid、高角色 step-up、admin AT 内存化、日志脱敏、
  `test:security` 与 runbook。
- **R2 已完成批次 A / B（本地分支，未 push）**：策略 CRUD、权限执行矩阵、数据权限边界、RLS 补强；
  **策略 / 会话 / MFA admin UI 已由 2026-12-15 夜间审计补齐并提交本地分支**。
- **R3-B0 / R3-B1 / R3-B2 已完成（本地分支，未 push）**：指标地基、跨实例事件总线、清理任务、保留窗口与 reconcile 兜底；
  **R3-B3（多副本前置）与 R3-B4（runbook 定稿 / 演练）延后实施（2026-12-16 决策）**。

### 2.3 B · app realm 登录

- **B2 已完成（自动化）**：后端 OTP app realm（手机 + 邮箱）+ realm 隔离 + 契约 + 测试。
- **B3 已完成（自动化；真机 / runtime 证据待补）**：小程序 OTP 主路径 + 可选 openid 登录（开关控制）
  - 删除手机号快速验证与 OPAQUE 必败表单；`sys_user_wechat` / 微信模块保留。
- **B4 历史实现已随 P2 硬切移除**：旧 app 账号密码（Argon2id / `/auth/app/password/*` / 小程序密码页）已删除；
  普通用户统一走 OPAQUE 或 OTP，仅 `opaque-v1` 可按 OPAQUE 读取（旧 `app-password-v1` / 缺失 / 未知格式
  行 `resetRequired` 并经 OTP 重置，旧格式识别分支删除、历史迁移 / 审计保留）；**miniapp 已随
  WXWebAssembly 全量上线支持统一 OPAQUE + 标准 CAP**（ADR 0043 / 0044）。
- **K7c 已完成（自动化）**：miniapp / mobile-app 的管理员账号走 OTP + MFA 获得 admin realm；
  旧 app 账号密码已移除，app / admin 统一 OPAQUE（四端，miniapp `opaqueClient:true`）。

### 2.4 M · 移动端（admin-mobile 历史 · mobile-app 现役）

- **M0a / M0b 已完成（历史）**：`admin-mobile` 数据面与登录入口曾按独立 clientType 落地；
  K7c 已完全移除，这条线**不再作为现役载体**，只保留为历史实施记录。
- **M1 已完成（自动化；真机 / runtime 证据待补）**：移动壳登录（现役统一 `mobile-app`，
  登录后按账号 realm 分流 MFA / 扫码）。
- **M2 已完成（自动化；真机扫码待补）**：扫码确认（现役由 `miniapp` / `mobile-app` 的
  admin 或 app 会话按中立票 / 同域矩阵承担，旧 `admin-mobile` 实现已删除；app 会话可确认 app 域票）。
- **客户端单载体化已完成（本地分支，未 push）**：删除 `VITE_MOBILE_APP_TARGET` / admin-mobile 构建目标，
  统一 `mobile-app`；登录后按账号 realm 分流 MFA / 扫码，`/scan` 只对 admin 会话开放。
- **移动端安全存储已完成（自动化；真机 Keystore 证据待补）**：自研 Capacitor 插件 +
  Android Keystore AES-256-GCM，fail-closed。
- **K7c 已完成（自动化）**：服务端删除 admin-mobile（无兼容层 / 老会话兼容）；管理员在
  mobile-app 走 OTP + MFA 获得 admin realm。
- **M3 本轮不做商店发布（2026-12-16 所有者决策）**：继续 debug APK 侧载，按
  [移动端真机验收清单](../plans/mobile-app-real-device-acceptance-checklist.md) 补齐真机矩阵 / Keystore /
  扫码 / 跨 realm / CAP / 桌面深链人工证据；正式签名与商店上架另触发。

### 2.5 Q · 自建扫码

- **Q0 已完成**：login intent 纯状态机（Redis Lua CAS、tombstone、deadline）。
- **Q1 已完成**：QR 端点（ticket / status / scan / confirm / cancel / exchange）。
- **Q2 已完成**：Web 扫码 UI + 确认页。
- **Q3 已完成**：审计 / 限流 / 40109 / 指标 / 日志 canary。
- **K7c 已完成**：admin-web 的确认端允许集扩到 `miniapp` / `mobile-app` 的 **admin 会话**；
  app 会话曾由 `@RequireRealm(admin)` 拒绝。
- **Q-App 由中立票 + 同域确认覆盖（2026-12-16 实现）**：app 会话可扫 / 确认 app 域票（admin-web
  双域承载 app 登录）；不新建 app 专属 Web 站点，跨 realm 仍拒绝；旧 v1 票 fail-safe admin-only。
- **Q4 暂缓（可选）**：SSE，依赖 R3-B1（已完成）；轮询是 P0。
- **Q5（backlog / 后期，不进入当前批次）**：扫码抗截图 / 抗翻拍。
  - **状态**：backlog / 后期；**不阻塞 Q0–Q3、M2**，也不改变现有批次顺序。
  - **触发条件**：生产出现扫码劫持、截图传播、冒充确认的真实风险，或所有者明确要求。
  - **依赖**：Q3 + M2 真实扫码链路稳定。
  - **调研**：[扫码抗截图 / 抗翻拍调研](../industry-research/qr-screenshot-photo-protection-research.md)。
  - **边界**：**不把截屏检测当安全边界**；P0 仍是短 TTL + 一次性 + 发起端绑定 + `matchCode`
    与显式确认。抗截图 / 抗翻拍 / 相机-only 只能做风险提示或提高攻击成本。

### 2.6 H / D · 桌面快捷登录

- **H0–H4 已完成**：契约 / 错误码生成物 / 固定端口 / 深链解析 / loopback 握手 / 设备密钥原语。
- **D0–D3 已完成**：device intent 端点、设备密钥注册 / 轮换 / 吊销、原生确认 + 深链闭环、
  loopback 探测与唤醒。
- **D4a 已完成（自动化；真机待补）**：深链-only Web UI + e2e。
- **D4b 条件批准 / blocked**：loopback 探测 UI；不得早于 D4a 真实证据稳定。

### 2.7 T · 真实集成测试与最终 Review

- **T**：真实 server 子进程 + 测试 PG / Redis + 真实 HTTP / e2e 底座；在功能批次之前建立。
- **T2 / 最终 Review**：K 完成后对所有端、所有登录方式、扫码、快捷登录、跨 realm、错误码、
  装饰器元数据、刷新 / 踢人 / 绝对过期做系统性真实集成测试与独立 Review。

## 3. 优先级矩阵

| 优先级 | 项                                             | ROI   | 成本  | 依赖                   |
| ------ | ---------------------------------------------- | ----- | ----- | ---------------------- |
| P0     | T 真实集成测试底座                             | 高    | 中    | 无                     |
| P0     | K2 → K3 → K3.5 → K4                            | 高    | 高    | K1                     |
| P0     | B2 app realm OTP                               | 高    | 高    | K2 / K3                |
| P1     | B3 小程序 OTP UI（B4 旧 app 密码已硬切移除）   | 高    | 中-高 | B2                     |
| P1     | Q0 / Q1 / Q2 自建扫码                          | 高    | 高    | K4、H0                 |
| P1     | H0 / H1 / H4 / D0 / D1 / D2 / D4a 桌面快捷登录 | 高    | 高    | K4、ADR 0042（已批准） |
| P1     | M1 移动端登录（M0a / M0b 已随 K7c 删除）       | 中-高 | 高    | K3 / K4、B2 / B4       |
| P1     | Q-App 小程序 app realm 扫码                    | 中-高 | 中    | B3 / B4、Q1            |
| P1.5   | M2 / M3 真实手机扫码与发布                     | 中-高 | 高    | Q1、M1                 |
| P1.5   | Q3 审计 / 限流 / 40109；D3 / D4b loopback 增强 | 中    | 中    | Q2 / D4a               |
| P2     | K5 / K6 授权全局化与清理                       | 中-高 | 高    | K4                     |
| P2     | R3-B1 / R3-B2 多实例与清理                     | 中-高 | 中    | R3-B0                  |
| P2     | Q4 SSE（可选）                                 | 中    | 中    | Q3、R3-B1              |
| P2     | admin 策略管理 UI                              | 中    | 中    | R2 后端                |
| P2     | 小程序端侧安全存储                             | 中    | 中    | B3 / B4                |

## 4. 取消、暂缓与触发条件

| 项                                                                                | 处置                        | 触发条件 / 说明                                                                                                                                           |
| --------------------------------------------------------------------------------- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 微信高级生态（开放平台网站应用 / Web 微信 OAuth / 手机号快速验证 / 微信扫码登录） | **已取消**                  | 不恢复；不再新增高级生态入口；基础 openid 模块 / 表 / 绑定 / 小程序 openid 登录保留，默认开关控制                                                         |
| 微信小程序扫码登录                                                                | **已取消**                  | 不恢复；小程序扫码只做 app realm 内                                                                                                                       |
| 小程序 app 会话确认 admin realm 票                                                | **不做**                    | 跨 realm 会破坏权限模型；中立票 + 同域确认只允许 app 会话确认 app 域票（2026-12-16 已实现）                                                               |
| admin-mobile 作为管理端载体                                                       | **已移除（K7c）**           | 完全移除，不做兼容层 / 老会话兼容；统一 `mobile-app`；审计历史值保留但不再签发                                                                            |
| 登录页选择 realm / 运行期切 realm                                                 | **不做**                    | realm 由账号决定；客户端不得按构建目标、本地开关或页面选项改 realm / clientType                                                                           |
| LAN 其他设备 / mDNS / UDP 发现                                                    | 暂缓                        | 只做 Web 发现本机桌面端；未来有明确多设备需求再评估                                                                                                       |
| 独立 `sys_permission` 表                                                          | 暂缓                        | 菜单权限无法满足、且 Provider 端口已稳定                                                                                                                  |
| ABAC / OpenFGA / Casbin                                                           | 暂缓                        | 资源分享 / 组织层级 / 策略即代码等明确需求                                                                                                                |
| SSO / OIDC / 外部 IdP                                                             | 暂缓                        | 多产品 / 企业客户 / 对外 OpenAPI                                                                                                                          |
| JWT 非对称 + JWKS                                                                 | 暂缓                        | HS256 + kid 足够单服务；多服务验签 / 对外暴露公钥需求                                                                                                     |
| Q4 SSE                                                                            | 暂缓（非关键路径）          | 轮询 P0 足够；R3-B1 事件总线就绪后再评估                                                                                                                  |
| 账号互联（手机号 ↔ 邮箱合并）                                                     | 暂缓                        | B4 之后按产品需求另立计划；B2 接受同一人两个 app 账号                                                                                                     |
| 小程序端侧安全存储                                                                | 已提交（本地分支，未 push） | AES-256-GCM + 独立密钥文件 + fail-closed（Round 2 本地提交 `4770ca32`，AU-12）；残余风险为防 storage 快照的纵深防御，不是 OS Keystore；真机安全评估另触发 |

## 5. 未决决策（需所有者拍板）

1. **K7c 的观察时长与回滚阈值（已决，2026-12-16）**：admin native 登录 30 天观察；miniapp / mobile-app
   分别监控 / 回滚；指标含登录失败率、4012x 安全错误 / RT reuse、MFA verify 失败率（指标待新增）、
   人工 incident / 活跃会话；默认阈值 24h 登录失败 > 5% 或 2×7 日基线、15min 4012x > 1% 或 2×基线、
   MFA verify 失败率 > 5% 或 2×基线、任何确认事件；auth 后端 owner 负责，值班可 admin API 停用
   `(realm, clientType)` 策略，周报；见 [Runbook](../backend/permissions/runbook.md)。
2. **admin native / miniapp CAP 与 WXWebAssembly（已全量上线，2026-12-16 新波次）**：mobile-app /
   admin-desktop 接入标准 cap.js；miniapp 经 WXWebAssembly 全量接入 `cap-wx` 与统一 OPAQUE，
   **原 CAP 等价门禁与 2027-12-31 到期常量已移除、例外登记表为空**；DevTools 闭环验证通过（见
   ADR 0044 / [spike](../plans/miniapp-wxwebassembly-cap-opaque-spike.md)），iOS / Android 真机兼容性
   清单仍待人工。
3. **桌面固定端口与设备密钥（已裁决，2026-12-12）**：[ADR 0042](../adr/0042-desktop-quick-login-fixed-port-device-key.md)
   已批准——loopback 固定端口 `47821 / 47822 / 47823`（顺序探测，Windows excluded range 记录并跳过）、
   只读 `hello` 与唤醒 `intent`、Ed25519 设备密钥（`safeStorage`）+ `auth_device_key`、服务端签名
   summary、深链主路径 + loopback 增强与逐级降级。ADR 0040 的随机端口部分被取代，其余反代结论保留；
   H2 / H4 / D1 / D3 的决策阻塞解除（unblocked，实现仍按批次顺序）。**2026-12-16 追记**：ADR 0043
   批准 admin-desktop 双域（admin + app），设备一键登录保持既有 admin 语义；扫码 QR 深链支持已在
   Round 2 本地提交实现（`6d9525b7` / `65936b1d`，未 push）。
4. **扫码的 realm 边界（已决并已实现，2026-12-16）**：中立票 + 严格同域确认；admin-web / admin-desktop 双域；
   admin 会话只能确认 admin 票、app 会话只能确认 app 票；miniapp / mobile-app 的 app 会话可确认 app 票
   （`70cebb81` / `994a2fd1` / `d3f1b81e`）。原 Q-App 不另建 app Web 站点（ADR 0043）。
5. **admin-mobile 的旧数据处置（已关闭，2026-12-16）**：旧 RT 行已由 179356 直接删除，策略行与 CHECK
   已收窄；审计历史值保留、不再签发；所有者确认内部环境**无旧 APK 依赖**，该项关闭。
6. **app 密码 KDF（被 ADR 0043 取代并已硬切，2026-12-16）**：原 Argon2id（B4）与旧 app-password
   模块 / 路由 / `@node-rs/argon2` 已移除；普通用户统一 OPAQUE，旧行经 OTP 重置；旧行宽限期
   清理为运营动作（尚未执行）。
7. **R3 事件总线与清理保留窗口（已决默认，2026-12-16）**：过期 RT 保留 7 天、`sys_log_auth` 保留
   180 天；上线首周 dry-run（由部署 env 开启）；多实例延后，独立评估见
   [auth-multi-instance-readiness](../plans/auth-multi-instance-readiness.md)。
8. **admin 策略管理 UI 的时点（已决 / 已落地，2026-12-16）**：R2 后端与 admin 配置页 `/system/auth-policy`
   均已落地（CL-01，随 2026-12-15 审计交付）；会话 / MFA UI 同步补齐（Round 2 本地提交 `3a3af38e` + `f465f005`
   补齐会话设备信息 / WebAuthn 列表解绑，未 push）；策略页已可编辑 `allowed_login_channels` /
   `require_mfa_setup`（P0 实现）。**2026-12-16 新波次**：Policy Center v1 后端（目录 / effective /
   exceptions / revisions / diff / simulate / mode / rollback）与 Admin UI `/system/policy-center`
   （五 tab / FamilyEditor / CodeMirrorMerge diff / 回滚 / 模式 / 例外 / simulate / 权限门控）已落地；
   observe 决策分支仍 enforce-only（见 ADR 0045 / [app_setting 迁移计划](../plans/auth-config-policy-center-migration-plan.md)）。
9. **小程序端侧安全存储（已实现并已本地提交）**：AES-256-GCM + 独立密钥文件 + fail-closed
   （Round 2 本地提交 `4770ca32`，AU-12 关闭，未 push；残余风险为防 storage 快照的纵深防御，不是 OS Keystore）。
10. **真实设备 / Electron 验收责任人（清单已建，待确认执行人）**：见
    [移动端真机验收清单](../plans/mobile-app-real-device-acceptance-checklist.md) 与 AU-22；本轮不做商店发布，
    继续 debug APK 侧载。
11. **记住我（已决，2026-12-16，O-10）**：保留既有加密保存口令行为，所有用户一致（admin realm 与
    后续在 admin-web / admin-desktop 登录的 app realm 普通用户；小程序保持只记用户名、不保存密码），
    所有者明确接受残余风险（同源 XSS / 本地解锁用户等可解密；OPAQUE 不阻止重放），不改为仅记用户名；
    不作为本轮验收阻塞，调研推荐保留为记录。
12. **策略中心 / 双域 / OPAQUE / env 治理（已实施主路径 + 新波次工作区）**：ADR 0043 / 0044 / 0045 / 0046 对应
    P0–P3、CAP 与 P2 客户端实现、最终清理与文档同步已提交本地分支（未 push；实现批次
    `55c65056..cef6ef77`，其后含清理、文档与 miniapp 全量上线 / Policy Center v1 / env 治理新波次，
    详见 git log）；验证读数、迁移与残余人工 / 运营项见 [realm 能力矩阵统一计划](../plans/auth-realm-capability-unification-plan.md) §12、
    [决策 O-11 / O-12](../plans/auth-module-audit-2026-12-15-decisions.md)、
    [app_setting 迁移计划](../plans/auth-config-policy-center-migration-plan.md) 与
    [env 治理计划](../plans/backend-env-config-governance-plan.md)（AU-28 / AU-29 关闭；AU-31 保留 observe 分支 / 消费接线 / legacy 清理）。

## 6. 里程碑与验收

| 里程碑                                          | 判据                                                                                                                                                                                                | 状态                                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M0 服务端内核                                   | 登录 / 刷新 / 会话 / MFA / 授权 / 数据权限主路径闭环；unit + integration 绿                                                                                                                         | 已完成                                                                                                                                                                                                                                                                                                                                                  |
| M1 生产化收口（R1）                             | 强制开关可切、AT / CSRF 加固、JWT kid、reuse 按端、CI 门禁                                                                                                                                          | 已完成（本地分支，未 push）                                                                                                                                                                                                                                                                                                                             |
| M2 授权运营（R2）                               | 策略 CRUD、权限执行级测试、数据权限边界、OpenAPI 元数据                                                                                                                                             | 批次 A/B + 策略 / 会话 / MFA UI 完成（本地分支，未 push）                                                                                                                                                                                                                                                                                               |
| M3 多实例（R3）                                 | 跨实例撤销 / 策略生效、指标、清理任务                                                                                                                                                               | B0–B2 已完成（本地分支，未 push）；B3–B4 延后实施（2026-12-16 决策）                                                                                                                                                                                                                                                                                    |
| M4 内核重构（K）                                | `AuthContext` / `RealmGuard` / `AuthPolicyService` / 声明式元数据 / EnforceAll                                                                                                                      | K0–K6 已完成                                                                                                                                                                                                                                                                                                                                            |
| M5 app realm 登录                               | 手机 / 邮箱 OTP + 统一 OPAQUE、小程序 UI、刷新 / 踢人 / 绝对过期闭环（B4 旧 app 密码已硬切移除）                                                                                                    | 已完成（自动化；真机待补；`opaque-v1` / legacy 硬切已实现）                                                                                                                                                                                                                                                                                             |
| M6 移动端                                       | mobile-app 登录（admin / app 账号）、扫码确认、真机矩阵                                                                                                                                             | 客户端单载体化与安全存储已完成；K7c 服务端放开已完成；M3 真机矩阵待做                                                                                                                                                                                                                                                                                   |
| M7 自建扫码                                     | Q0–Q3：QR 端点、Web UI、审计 / 限流 / 40109；小程序 app realm 扫码另列                                                                                                                              | Q0–Q3 已完成；admin 确认端已放开；Q-App 未开始                                                                                                                                                                                                                                                                                                          |
| M8 桌面快捷登录                                 | H0–H4 / D0–D4b：深链一键登录可用，loopback 探测为增强                                                                                                                                               | 主路径已完成；D4b blocked                                                                                                                                                                                                                                                                                                                               |
| M9 账号定 realm（K7）                           | K7a 权威 / K7b 策略义务 / K7c 放开 admin realm、MFA / 扫码、移除 admin-mobile、单客户端                                                                                                             | K7a / K7b / K7c 已完成（K7c 自动化；真机 / DevTools 证据待补）                                                                                                                                                                                                                                                                                          |
| M10 最终集成与 Review                           | 全端、全登录方式、扫码、快捷登录、跨 realm、错误码、装饰器元数据的真实集成测试与独立 Review                                                                                                         | 2026-12-15 夜间全量审计已交付自动化部分（真实场景矩阵 / 并发 / 独立复审）；真机 / 产品面待补；见[评审快照](../review/backend/auth-module-audit-2026-12-15.md)                                                                                                                                                                                           |
| M11 能力矩阵统一 / 统一 OPAQUE / CAP / 策略中心 | ADR 0043 / 0044 / 0045 / 0046：realm 隔离 + 双域 + 中立 QR + 统一 OPAQUE（严格 `opaque-v1`）+ 四端标准 CAP（含 miniapp `cap-wx`）+ Policy Center v1 后端 / Admin UI / `app_setting` 迁移 + env 治理 | 主路径已实现并提交本地；miniapp 全量上线 / Policy Center v1 后端 + Admin UI / env 治理 Phase 0 工作区未提交（未 push；实现批次 `55c65056..cef6ef77`，其后含清理、文档与新波次）；DevTools 闭环通过；真机（miniapp iOS/Android、mobile CAP/OPAQUE）/ 运营观察 / 旧行清理待补；observe 决策分支与消费接线待后续；OpenAPI / auth manifest 待集成批次重生成 |

## 7. 与其他文档的关系

- **执行顺序**：[Auth 全链路交付路线图](../plans/auth-full-chain-delivery-roadmap.md)（批次、依赖、
  真实验收、回滚、风险）。
- **账号定 realm**：[账号定 realm（K7）计划](../plans/auth-realm-from-account-plan.md)
  （K7a / K7b / K7c、admin-mobile 移除清单、drift spec）。
- **内核**：[Auth 内核重构计划](../plans/auth-kernel-refactor-plan.md)。
- **app realm**：[App realm 登录计划](../plans/auth-app-realm-otp-plan.md)。
- **扫码 / 快捷登录**：[自建扫码 + 本机桌面端一键登录计划](../plans/self-built-qr-device-login-plan.md)。
- **生产化 / 授权 / 多实例**：[R1](../plans/auth-r1-production-hardening-plan.md)、
  [R2](../plans/auth-r2-policy-management-plan.md)、[R3](../plans/auth-r3-multi-instance-observability-plan.md)。
- **现状审查**：[认证与权限复审（快照）](../review/backend/auth-audit-2026-12-11.md)（结论按当时保留）。
- **最新审计**：[Auth 权限模块全量审计与复审快照（2026-12-15）](../review/backend/auth-module-audit-2026-12-15.md)、
  [实施报告](../reports/auth-module-audit-2026-12-15-implementation.md)、
  [遗留台账](../plans/auth-module-audit-2026-12-15-ledger.md)、
  [决策记录](../plans/auth-module-audit-2026-12-15-decisions.md)、
  [总计划](../plans/auth-module-audit-plan.md)。
- **实现细节**：[Auth 手册](../backend/permissions/index.md)（模块地图 / 真源 / 流程图 / 错误码）。
- **留痕**：[夜间任务留痕](../plans/overnight-worklog.md)。
- **历史微信文档**：[微信生态接入路线图](../plans/wechat-ecosystem-roadmap.md)、
  [小程序微信 Auth 子计划](../plans/auth-miniapp-wechat-plan.md)：**高级生态已取消，不再作为路线**；
  基础 openid 能力保留（默认关闭）。仅保留历史实施与 legacy 代码证据。
