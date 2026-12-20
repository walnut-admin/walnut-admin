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
> **状态**：工程主线收口（2026-12-17 最终同步；本地已提交 26 个 commit `eb8ee611..b34d55f5`，未 push；复审修复波次已在本地工作区完成、未提交）。服务端内核主路径已完成；R1 / R2 生产化与授权运营已在本地分支收口
> （R2 的策略 / 会话 / MFA admin UI 已由 2026-12-15 夜间审计补齐）；R3 的 **B0–B2 已完成；B3–B4 工程前置
> 已随 2026-12-17 收口波次闭环**（CAP 共享存储 / 跨实例失效 / 实例身份与心跳 / nginx / 观测；
> 实际多副本部署与 staging 演练 / 30 天观察仍是外部发布门禁，见
> [auth-multi-instance-readiness](../plans/auth-multi-instance-readiness.md)）；
> Auth 内核重构 **K0–K6 已完成**；app realm 登录 **B2–B4 已完成（自动化；真机 / runtime 证据待补；B4 旧 app 口令已硬切）**；
> 自建扫码 **Q0–Q3 已完成**、Q-App 能力由中立 QR + 同域确认覆盖；桌面快捷登录 **H / D 主路径 + D4b loopback 渐进增强已完成**；
> **K7「账号定 realm」已完成：K7a / K7b / K7c 都已落地（K7c 自动化 + 三端最终闭环完成，真机证据待补）**，
> `admin-mobile` 已完全移除（无兼容层）。**2026-12-15 夜间全量审计 / 修复 / 独立复审已完成自动化部分**
> （历史批次已提交 `95719150..d05fafc2`；Round 2 审计项已提交 `5bb3cba5..65936b1d`；未 push）。
> **2026-12-16 所有者批准的 P0–P3 实现已提交**：realm 隔离 + 能力矩阵统一 / 统一 OPAQUE / admin-web +
> admin-desktop 双域 / 中立 QR / 标准 CAP / Policy Center-lite 已落地（本地分支已分多批提交，未 push；
> 实现批次 `55c65056..cef6ef77`，其后含清理与文档提交，详见 git log；见 ADR 0043 / 0044 / 0045 与
> [realm 计划 §12](../plans/auth-realm-capability-unification-plan.md)）。
> **2026-12-17 最终收口与验证**：`AU-01..AU-33` 全部关闭（含架构收敛、TOTP 永不重显 / 备用码 / 防重放、app 账号互联 /
> app MFA / 资料扩展、多实例工程前置、桌面 D4b、Q4/Q5 正式 won't-do、测试命名 / 复审修复后 92 specs / 805 tests、fresh 启动修复、
> 观察 CLI / 监控基线）；三端最终闭环已完成并留证（Web / Desktop 最新 0.2.8 安装态 / Miniapp DevTools，
> 证据在 gitignored `verification-artifacts/2026-12-17-auth-closure/`，为**修复波次前手工基线**），见
> [三端闭环手册](../monorepo/three-end-closed-loop-verification.md) §8 与
> [最终收口计划](../plans/auth-permission-audit-final-closure-plan.md) §4 / §7；本地 commit 已完成（26 个，`eb8ee611..b34d55f5`，未 push），
> 外部发布门禁（真机 / LNA / SmartScreen / 多副本部署 / 30 天生产观察）与 `prepush` / push 未执行，不声称已完成；
> **2026-12-17 独立多轮复审与修复波次已在本地工作区完成（未提交）**，修复后完整自动化最终门禁通过（三端手工证据未重拍，以自动化 + desktop loopback Playwright 复核）。见决策 O-14..O-27。
>
> **2026-12-16 最终新波次（已本地提交，26 commits，未 push；运行期 / 配置 / 测试波次已提交）**：miniapp 经 WXWebAssembly **全量上线** `cap-wx` + 统一
> OPAQUE（`opaqueClient:true`，密码登录 / 设置 / 修改 UI + 强度检查；CAP 等价例外 / 2027 门禁移除、
> 例外登记表为空；DevTools 闭环已通过，iOS / Android 真机待人工）；**严格 `opaque-v1`**（仅
> `opaque-v1` 可按 OPAQUE 读取，旧格式识别分支删除，历史迁移 / 审计保留）；**Policy Center v1 后端 +
> Admin UI + `app_setting` 迁移**（三表 179361、目录 / effective / revision / diff / simulate / mode /
> rollback、16 键迁移、HKDF 代码不变量、seed 仅 5 前端键；`/system/policy-center` 五 tab / FamilyEditor /
> CodeMirrorMerge diff / 回滚 / 模式 / 例外 / simulate / 权限门控 + System 菜单 `PolicyCenter` +
> developer/admin 角色授权 + zh/en locale keys）；**运行期 / 配置 / 测试波次**补齐 observeStrategy（preview 五族 /
> 安全族 enforce-only）、`PolicyCenterRuntimeService`、五族消费接线、cleanup 3 + event-bus 2 + 通道 / 实例身份
> env 退役、实例身份派生、legacy `app_setting` 回读移除、观察评估只读（不自动晋升）、simulate observation、真实后端
> 测试扩面；**env / config 治理**（单一 `env-registry`、91 活跃 + 24 retired、公开 env 与旧开关移除）；见 ADR 0043—0046 与
> [app_setting 迁移计划](../plans/auth-config-policy-center-migration-plan.md) /
> [env 治理计划](../plans/backend-env-config-governance-plan.md)。
>
> **一句话判断**：Auth 工程收口覆盖四端统一 OPAQUE / 标准 CAP、双域 Web / 桌面、中立 QR 同域确认、
> Policy Center / env 治理、多实例工程前置与桌面 D4b；当前主线是**外部发布门禁**：真机验收（mobile CAP /
> OPAQUE、miniapp iOS / Android）、Chromium LNA / SmartScreen / OS 深链、多副本部署与 staging 演练、
> 30 天生产观察、旧行 / 旧配置清理与推送复核（复审修复后自动化最终门禁已完成，三端手工证据为修复前基线）；微信只保留基础 openid 能力。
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
>
> **2026-12-18 客户端 SDK 调研追记**：四端认证编排下沉的可行性研究（A0）已完成，结论是**只下沉
> 纯决策与端口编排**（错误语义 / 重试规划 / 认证守卫决策 / 刷新单飞），**不下沉**路由构造、传输、
> 存储、加密与 UI；A1（`auth-flow` 候选包的 errors + retry）仍为「计划」，未开工。调研同时发现
> **40122 终态语义在 admin 与 miniapp / mobile 之间不一致**（admin 清会话，miniapp / mobile 视为能力
> 拒绝保留会话）—— **2026-12-19 已裁决**：admin 对齐 capability-denied 并删除 legacy override（旧回滚拦截器保留 legacy 终态窗口），见 ADR 0052 追记。详见 [四端客户端 JSSDK 路线图](./client-sdk.md) §3 / §5；
> 日志线见 [日志与可观测 SDK 路线图](./logging-sdk.md)。
>
> **2026-12-19 Round2 更新（Auth 审计收口）**：F-04 / F-05 / F-06 / F-08（`MfaGuard`）/ AUTH-SEC-03 已在 Round2 修复，
> `R3-B2-W-03` 以新日期型结构 migration 关闭；**F-04 的读失败已 fail-closed（取代 2026-12-18 的 D-05 接受风险口径）**，
> **F-09 结构债务仍未做**。`monitor/user/state` 40099 根因未修（由 trust 写腿 / QR exchange touch `last_active_at`
> 兜底，建议另立项）；WebAuthn 绑定无专用审计事件、`mfa_verify` 无 factor、失败无 AuthAudit 的小缺口仍在；重复
> signout 40102 仍可观察；OTP 仅 root 有 email / phone 登录绑定（admin / developer 无，未改数据）。逐条最终状态见
> [台账](../plans/auth-module-audit-2026-12-15-ledger.md) §9 与
> [最终收口计划](../plans/auth-permission-audit-final-closure-plan.md) §9。Round2 真实端回归（root 邮箱 / 手机 OTP、
> WebAuthn + 备用码、QR 非相机扫码、Desktop 安装态、Android mobile APK）与外部发布门禁边界见各报告；
> **未 push**，最终 HEAD 的 e2e 复跑由最终 e2e Agent 记录。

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

| 批次 / 领域                     | 状态                                                                                 | 说明                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1 生产化收口                   | 已完成（本地分支，未 push）                                                          | 强制开关、key ring / kid、高角色 step-up、admin AT 内存化 + 刷新恢复、CSRF / 小程序存储边界结论、日志脱敏、`test:security`、runbook                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| R2 授权与策略管理               | 已完成批次 A / B（本地分支，未 push）                                                | 策略 CRUD + 契约 + 审计；权限匹配器下沉、执行级矩阵、数据权限边界、RLS 补强、Provider 扩展；**策略 / 会话 / MFA admin UI 已由 2026-12-15 审计补齐并提交本地分支**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| R3 多实例与观测                 | B0–B2 完成；B3–B4 工程前置已闭环（2026-12-17，ADR 0047）；外部发布门禁待执行         | 指标地基、跨实例事件总线（含 60s socket reconcile 与 OAuth SSE 跨实例投递）、清理任务已落地；**B3 工程项已落地**：CAP Redis 存储、appSettings / Policy Center / client-policy 跨实例失效、OPAQUE GETDEL、实例身份 / 日志 / worker 心跳、socket websocket、nginx upstream / SSE、活跃会话聚合与监控基线；**B4 工程文档已补，真实 staging 演练 / 多副本拓扑 / 30 天生产观察属外部发布门禁**（见 [多实例就绪清单](../plans/auth-multi-instance-readiness.md)）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| B2–B4 app realm                 | B2/B3 已完成；B4 旧 app 密码已硬切移除（由统一 OPAQUE 取代）                         | OTP 双通道、小程序登录 UI、realm 隔离；2026-12-16 统一 OPAQUE（canonical userName / 邮箱 / 手机号）与 `opaque-v1` 已落地，旧 `/auth/app/password/*` 已移除；真机 / runtime 人工证据待补                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Auth 内核 K0–K6                 | 已完成（本地分支，未 push）                                                          | `AuthContext`、JWT facts、`RealmGuard`、`AuthPolicyService`、元数据回填、EnforceAll、default-deny、旧开关清理                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| K7 账号定 realm                 | 已完成（K7c 自动化 + 三端最终闭环；真机证据待补）                                    | K7a 契约 + 登录 / 会话权威（零可见、无 DB 迁移）；K7b `(realm, clientType)` 策略 / realm floor / CAP 等价门禁；K7c 放开 admin realm、补 MFA / 扫码允许集、移除 admin-mobile（无兼容层）；见 [K7 计划](../plans/auth-realm-from-account-plan.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| S1–S5 / T1 修复                 | 已完成（本地分支，未 push）                                                          | 设备 / visitor 越权、CRUD / 类级权限覆盖、MFA / OPAQUE 限流与日志、40109 自愈、OAuth 指标、auth api-spec 收集失败                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 测试基建                        | 已完成 / 自动化部分完成                                                              | 集成测试按轮隔离 PG 库与 Redis 逻辑库 / 键前缀；e2e 有真实后端进程、独立 PG/Redis 栈与 baseline；T2 自动化矩阵已绿，2026-12-15 审计补充边界 API spec、seed parity drift spec 与真实场景 server-e2e；真机 / 桌面人工证据待补                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 2026-12-15 夜间审计             | 已完成（自动化；历史批次已提交、Round 2 已本地提交未 push）；2026-12-17 全部关闭     | 四路审计 + 修复 + 独立复审 + 真实 HTTP/PG/Redis 验证；无未处理复审 P0/P1；`AU-01..AU-33` 已全部关闭（含 2026-12-17 收口波次的架构 / TOTP / app realm / 多实例 / D4b / docs 项）；外部发布门禁见[最终收口计划](../plans/auth-permission-audit-final-closure-plan.md)；结果见 [评审快照](../review/backend/auth-module-audit-2026-12-15.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 2026-12-16 所有者决策           | 已确认（D-01..D-13 获批；O-01..O-10 新决策）                                         | 保留 realm 隔离 + 能力矩阵统一；统一 OPAQUE / 旧 app Argon2id 硬切；admin-web / admin-desktop 双域；中立 QR；原生标准 CAP；内部策略中心；30 天观察与回滚；`active=false` 语义修正；清理保留期 7/180 天；多实例延后（2026-12-17 收口已补齐工程前置）；移动端 debug APK 侧载 + 真机验收清单；「记住我」保留既有加密保存口令（所有用户一致，接受残余风险，O-10）（见 [决策记录](../plans/auth-module-audit-2026-12-15-decisions.md)）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 2026-12-16 Round 2 本地提交     | 已提交（本地分支，未 push；提交范围 `5bb3cba5..65936b1d`）                           | CAP/Lock 原生 deviceId、Redis 限流共享存储、会话 DTO `deviceName` / `lastActiveAt`、WebAuthn 列表 / 解绑、miniapp 端侧存储加密、desktop QR 深链支持；复审修复已并入；新增对应单测 / API spec / 集成测试；多实例就绪评估文档                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 2026-12-16 P0–P3 实现           | 已提交（本地分支，未 push；实现批次 `55c65056..cef6ef77`，其后含清理与文档提交）     | 类型化策略声明 + 纯 resolver；app-only 自助注册；双域 admin-web / admin-desktop；AppSelfService 自助页；中立 QR 同域确认；统一 OPAQUE + legacy 硬切 + 口令强度 API；标准 CAP + `X-Cap-Token`；MFA 结果指标；迁移 `179357/179358/179359`；后续清理 `MePermissions` / 自服务权限点与 seed 授权、`LoginChannel.APP_PASSWORD`、CI app-password e2e step；自动化 / 定向规格通过（详见 [realm 计划 §12](../plans/auth-realm-capability-unification-plan.md) 与 [决策 O-11](../plans/auth-module-audit-2026-12-15-decisions.md)）；真机 / 旧行清理 / 生产看板未完成                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 2026-12-16 新波次（已本地提交） | 既有实现与运行期 / 配置 / 测试波次均已本地提交（26 commits，未 push）                | miniapp WXWebAssembly 全量上线（`cap-wx` + `opaqueClient:true`，密码 UI / 强度检查，2027 门禁与等价例外移除，DevTools 闭环通过）；严格 `opaque-v1`（旧格式识别分支删除）；Policy Center v1 后端 + Admin UI + `app_setting` 迁移 179361（16 键、HKDF 常量、admin API + 权限 seed；`/system/policy-center` 五 tab / FamilyEditor / CodeMirrorMerge diff / 回滚 / 模式 / 例外 / simulate / 权限门控 + System 菜单 + developer/admin 授权 + zh/en locale；admin 32 文件 / 287 用例、typecheck/build、定向 eslint/oxfmt、`lint:seed`、seed drift specs 16 用例通过）；**运行期波次**：observeStrategy / 运行期门面 / 五族消费接线 / 观察评估只读 / legacy 回读移除 / 测试扩面（首批 3 个缺陷已修复、`it.fails` 转正）；env / config 治理 Phase 0–2（91 活跃 + 24 retired，见 ADR 0046）；OpenAPI / api-types / auth manifest 已由最终验证批次刷新、双跑一致并随 26 个本地提交提交（未 push）                                                                                                                                                                                                                           |
| 2026-12-17 复审修复与最终验证   | 复审修复已完成于本地工作区（未提交）；26 commits 已提交、未 push；外部发布门禁待执行 | 复审修复后最终自动化快照：server unit/architecture 348 文件通过 / 3477 passed + 1 skipped、contract 153、admin 42 / 376、miniapp 54 / 542 + runtime 7 / 25、desktop 15 / 209 + loopback 9、mobile 28 / 237、tooling scripts 1259 / 4 skipped、release 249；真实 PG/Redis `test:security` 92 files / 805 tests（DB0 unchanged、无 FLUSH）、定向 3/7、变更规格 3/73、server-e2e 9 passed/4 skipped 与 66/36 skipped、迁移 179362/179363/179364 测试通过；root types/test/lint 25/25、30/30、25/25 0 errors，format / boundaries / madge / syncpack / lockfile / workflows / secrets / seed / docs 全绿；OpenAPI hash `4ef923f6…` 未变、api-types `d779393a…` 未变、manifest `handlers=258` / `controllers=58` / `sourceDigest=sha256:76c50924…`；三端手工证据（gitignored `verification-artifacts/2026-12-17-auth-closure/`，Web 28 / Desktop 12 / Miniapp 9 截图）为修复波次前基线，修复后以自动化 + desktop loopback Playwright 复核；详见[最终收口计划](../plans/auth-permission-audit-final-closure-plan.md) §4 / §7 与[三端手册](../monorepo/three-end-closed-loop-verification.md) §8；修复前基线仅作历史对比 |

### 0.3 未完成 / 明确边界

| 项                     | 现状                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | 影响 / 下一步                                                                                                                                                                                                                       |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| K7 admin native        | K7a / K7b / K7c 已完成：miniapp / mobile-app 的管理员账号走 OTP + MFA；MFA / 扫码允许集已放开；`admin-mobile` 已删除                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | 2026-12-15 夜间审计已覆盖自动化真实场景与边界；三端最终闭环已通过，真机证据仍待补                                                                                                                                                   |
| 移动端                 | 客户端单载体化：删除 `VITE_MOBILE_APP_TARGET` / admin-mobile 构建目标，统一 `mobile-app`；安全存储已完成（真机 Keystore 证据待补）；服务端 `admin-mobile` 已删除；统一 OPAQUE、标准 CAP、app 会话 QR 与密码 tab 已实现（`0509ebb9` 等）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | 管理员 OTP + MFA 与扫码已放开；真机 CAP / OPAQUE / Keystore 待验收；本轮不做商店发布，debug APK 侧载 + [真机验收清单](../plans/mobile-app-real-device-acceptance-checklist.md)                                                      |
| 自建扫码               | Q0–Q3 已完成（端点、Web UI、审计 / 限流 / 40109）；admin-web 二维码已是正式能力；中立票 + 同域确认 + 审计实际 realm 已落地                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | 小程序 / mobile-app 的 app 会话可确认 app 域票，跨域 `40054` 仍拒绝；旧 v1 票 fail-safe admin-only；admin-web 双域承载 app 登录                                                                                                     |
| 桌面快捷登录           | H0–H4 / D0–D3 / D4a **与 D4b loopback 渐进增强 / 诊断 / 兜底页修复均已实现**（2026-12-17 收口，ADR 0049）；Round 2 已实现 QR 深链支持（`6d9525b7` / `65936b1d`）；2026-12-17 最新 NSIS 0.2.8 安装到 `D:\walnut-verify\installed-final`（loopback 47822、诊断页 / 登录 / MFA / Policy Center / 备用码 / signout 通过，12 截图）                                                                                                                                                                                                                                                                                                                                                                                                      | 真实自动更新首 tag / OS 深链 / LNA 弹窗 / SmartScreen / 托盘人工证据待补（AU-22）；admin-desktop 双域 + 标准 CAP 已实现（`6c75064b` / `179358` / `179359`）；证据见[三端手册](../monorepo/three-end-closed-loop-verification.md) §8 |
| 端侧凭据存储           | admin AT 已内存化 + 刷新恢复；移动端 AT / RT / sessionKey 已进 Android Keystore 安全存储（自动化；真机证据待补；Round6 起设备 RSA 私钥经 Keystore AES 包裹、`exportKey` 独立槽，旧 `signKey` 退役）；小程序端侧存储加密已由 Round 2 本地提交 `4770ca32` 实现（AES-256-GCM + 独立密钥文件，未 push；非 OS Keystore）                                                                                                                                                                                                                                                                                                                                                                                                                 | 真机 Keystore / 重启恢复证据待补（见验收清单）                                                                                                                                                                                      |
| 策略管理 UI            | **已落地（2026-12-16，CL-01 + Policy Center UI）**：`/system/auth-policy`（列表 / 详情 / 编辑 / 启停、reason、expectedVersion 40003、显式 / 继承、visitor 只读）；会话与 MFA 管理 UI 亦已补齐；已支持编辑 `allowed_login_channels` / `require_mfa_setup`；**Policy Center 页面 `/system/policy-center`**（Catalog & Effective Values / History & Rollback / Modes / Exceptions / Simulate 五 tab，schema 驱动 FamilyEditor、CodeMirrorMerge diff + 回滚、权限门控、System 菜单 + locale keys）；Catalog 筛选陈旧由 `PolicyCatalogGroups` render-key 修复 + jsdom 回归测试                                                                                                                                                           | Policy Center v1 后端 + Admin UI + 运行期 observe 语义 / 五族消费接线 / legacy 回读移除 / 多实例跨进程缓存失效已闭环（ADR 0045 / 0047）；旧行物理清理可选（见 [迁移计划](../plans/auth-config-policy-center-migration-plan.md)）    |
| 多实例                 | **工程前置已闭环（2026-12-17，AU-18 / ADR 0047）**：R3-B0–B2 + CAP 共享存储 / 跨实例失效 / 实例身份心跳 / socket websocket / nginx upstream+SSE / 观测基线；双实例真实 PG/Redis 15 测试 + metrics 6（最终验证）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | 实际多副本拓扑 / LB `real_ip` / Socket.IO adapter 产品决策 / staging 演练 / 30 天生产观察属**外部发布运维门禁**，未执行；见 [多实例就绪清单](../plans/auth-multi-instance-readiness.md) §13                                         |
| Realm / 能力矩阵       | **已实现**：保留 realm 隔离 + contract 强类型声明 / 纯函数 resolver；admin-web / admin-desktop 双域（179358）；中立 QR 同域确认；公共注册仅 app；管理面恒 admin-only；统一 `GET /auth/capabilities`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | 自动化 / 定向规格已过；真机与运营验证按台账 / 验收清单补；Policy Center v1 后端已落地（见下行）                                                                                                                                     |
| 统一 OPAQUE            | **已实现**：admin 与普通用户统一 OPAQUE（canonical userName / 邮箱 / 手机号）；**仅 `opaque-v1` 可按 OPAQUE 读取**（旧 app Argon2id / 缺失 metadata / 未知格式硬切，不转换 / 双写 / 不读，OTP 重置；旧格式识别分支删除、历史迁移 / 审计保留）；口令强度 k-anonymity SHA-1 前缀 API；旧 app-password 模块 / 路由 / `@node-rs/argon2` 移除；「记住我」保留既有行为（O-10）；**miniapp 全量接入 OPAQUE（`opaqueClient:true` + 密码 UI）**                                                                                                                                                                                                                                                                                              | 旧行宽限期清理与真机验收待执行（本地已提交，未 push）；miniapp iOS / Android 真机待人工                                                                                                                                             |
| 原生 CAP               | **已实现**：四端标准 CAP（`admin-desktop` / `mobile-app` `cap-js`，`miniapp` `cap-wx` 经 WXWebAssembly）；CAP token cookie 优先 + `X-Cap-Token` 回落；miniapp CAP 等价例外与 2027 门禁移除（例外登记表为空）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | miniapp DevTools 最终闭环已过（unit 530、build 主包 1.67 MB、真后端 auth-wasm e2e 1/1 41.46s、0 console errors、9 截图）；iOS / Android 真机与兼容性清单待人工（ADR 0044）                                                          |
| 策略中心               | **Policy Center v1 后端 + Admin UI + 运行期 observe 语义已实现**：三表 179361、目录 / effective / exceptions / revisions / diff / simulate / mode / rollback、`system:policy-center:*` 权限 / 菜单 / 角色授权 / locale seed、16 个 `app_setting` 键迁移、HKDF 代码不变量、通用 setting 禁写迁移键 + 缓存投影；`/system/policy-center` 五 tab + schema FamilyEditor + CodeMirrorMerge diff / 回滚 + 模式 / 例外 / simulate；`observeStrategy`（preview 五族 / 安全族 enforce-only）、`PolicyCenterRuntimeService` / `decidePolicyRuntimeValue`、有界指标 / 去重日志、五族消费接线、观察评估只读、simulate observation、legacy 回读移除；fresh-seed 默认值 / failClosed 投影与 Catalog render-key 已修复；只读观察 CLI / 监控基线已有 | 多实例跨进程缓存失效已随 AU-18 / ADR 0047 闭环；旧库遗留 `app_setting` 行物理清理可选；OpenAPI / auth manifest 已由最终验证批次双跑核对并随 26 个本地提交提交（未 push）；30 天生产观察属外部发布门禁（ADR 0045 / 0046 / 0047）     |
| 后端 env / config 治理 | **Phase 0–2 已落地**：单一 `env-registry.ts`（分类 / 生命周期 / 模板对账 / retired 账本，91 活跃 + 24 retired）+ 禁止 allowlist 外裸读 `process.env`；移除 `AUTH_CLIENT_*` / `AUTH_DEFAULT_ABSOLUTE_TTL_*` / `AUTH_RT_REUSE_GRACE_SECONDS` / `AUTH_DEVICE_TRUST_DAYS` 与旧开关；cleanup 三过渡 env 与 event-bus 两调参 env + 通道 / 实例身份三 env 退役，实例身份派生 / 启动摘要打印，`AUTH_EVENT_BUS_ENABLED` 保留应急                                                                                                                                                                                                                                                                                                             | Phase 3 可选：模板可选键补密文待密钥所有者；文档已同步；见 ADR 0046 / [env 治理计划](../plans/backend-env-config-governance-plan.md)                                                                                                |
| OpenAPI 安全元数据     | **已落地（2026-12-16）**：`x-walnut-guards` / `x-walnut-permission` / `x-walnut-role` / `x-walnut-role-mode` 自动注入；`currentRole` 为 `string \| null`，新签 AT 使用 `sid` 必填的 `IWalnutAdminIssuedAccessTokenPayload`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | 无（生成物随代码重导）                                                                                                                                                                                                              |
| 微信高级生态           | 已取消（开放平台网站应用 / Web 微信 OAuth / 手机号快速验证 / 微信扫码登录）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | 基础 openid 模块 / 表 / 绑定 / 小程序 openid 登录保留，默认开关控制；见 §4                                                                                                                                                          |

> **2026-12-19 Round3 追记（端侧存储 / 加密 / 认证 SDK）**：**认证 SDK 原型已暂停并移出 workspace（未落地；无三端接入）**；
> 存储 / 加密 / 密钥 SDK 仅完成行业调研与计划（[storage-crypto-sdk-plan](../plans/storage-crypto-sdk-plan.md)），
> `crypto-sdk` / `storage-sdk` 未创建。本轮已修前置：服务端 `sign.cache` debug 日志脱敏（只记 deviceId + payload length）、
> 响应解密 fail-closed（`ResponseDecryptError`；`/sign/aes-key` 自愈保留）、Web vault 初始化多标签竞态（IDB 单事务二次检查）；
> 40011 已由 `@walnut/request` 修（新旧路径）；`extractable` / 存储 v2 / 密钥对单记录 / 小程序旧明文迁移未做。
> 详见 `verification-artifacts/2026-12-19-round3/reports/crypto-prefixes.md` 与 `storage-crypto-summary.md`。
>
> **2026-12-19 Round4 追记**：① **四 SDK 已落地**：`@walnut/crypto-sdk`、`@walnut/storage-sdk`、`@walnut/auth-sdk`（+ 既有 `sign-sdk`）；`auth-sdk` 已接 admin / miniapp / mobile，不拥有错误码表 / 预算 / revoke，`endSession` 单飞仍在 request；② **`@walnut/request` 三端**（admin `./axios` / mobile `./fetch` / miniapp runtime + axios 胶水）；③ **`40122` capability 保留会话**、**同端新设备默认 `replace`**（`replace_scope=same_client`，无迁移）已落地并真实验证（多标签 40102 / 40011 / 40122 = 60/60）；④ **Web 主密钥 non-extractable（Phase A）+ RSA Phase B 灰度**；⑤ PG19 E2E / CI、Monitor 36、cache 白名单、Electron 45.8.2、指纹 App 锁（L1）已落地；一号码未做 / 需外部；F-09 仅边界登记；⑥ **桌面跨端一键登录**：CUA 授权超时未获批准（未冒充 CUA）；替代自动化修复前 15/17 暴露 device intent 审计缺口，`5dba86a7` 修复后 **17/17**（`login_intent_*` / `sys_log_auth(type=device)` 全链；win-unpacked，未安装 NSIS）。见 [ADR 0053](../adr/0053-client-sdk-four-packages-and-session-key-policies.md) 与 [台账 §13](../plans/auth-module-audit-2026-12-15-ledger.md)。**上文 Round3 的「未落地」仅为当时快照。**
>
> **2026-12-19 Round6 追记**：`exportKey` 最终统一为客户端加密根（§2.9；服务端不签发；旧 `sessionDataKey` / `sessionExportKey` 移除；`sessionKey` 仍为签名根）；native 四端 browser-only（设备 RSA + PoP + `/aes-key`；旧 native `signKey` 退役）；R2 PoP / R1b 同 controller 跨 realm / R4 锁屏 strict 已落地；auth P2 已清（A7 跨实例 refresh 共享、`restore()` 移出 SDK、`SessionEndReason` 统一到 contract、miniapp MFA `requireRefreshToken`、mobile 失败清态走 SDK、refresh 15s timeout / abort、signMaterial persist 串行）；error P2（40118 / 40119 / 40100 / notify 3s 去重）已落地。§0.3 中「signKey 已进 Android Keystore」「R1 / R2 / R3 / R4 保留」等为 Round5 时点：Round6 起 mobile 设备 RSA 私钥经 Keystore AES 包裹（API35+ 真 Keystore RSA 未做）、`exportKey` 独立槽；R1 已放开四端、R2-A / R3 / R4 已落地，**R2-B 旧钥 proof 未做**。最终 HEAD `fa6d86a3`，`pnpm prepush` 40/40（202.9s），`pnpm test` 40/40。详见 [Round6 实现摘要](../monorepo/round6-native-rsa-exportkey.md) 与 [台账 §15](../plans/auth-module-audit-2026-12-15-ledger.md)。

> **2026-12-20 Round7 追记（已落地）**：**Sign v2**（canonical 10 字段含 UA / `ticketId`；wire body SHA-256；Round7 时点默认 `dual`（Round8 起 `required`）；四端全量 + 匿名 `anon:req`）；**一次性 step-up ticket** 下发时 `POST /security/sensitive/verify` 的 40000 细分（`sensitiveChallengeInvalid|sensitiveChallengeMismatch|verificationFailed|verifyMethodNotAllowed|noVerifyMethodAvailable`）、缺 `challengeId` 40099；**改密 finish / MFA 凭证变更 / auth-policy 写**进 step-up 清单；**R2-B**：`POST /security/sign/reset` 的 fresh-login 读会话 `createdAt`（≤5min，refresh 不续期）**且要求完整登录 + MFA 已验（MFA-pending 不算，SEC-4）**，或内联 mfa/sms/email 单次校验（**不读旧 grant**）；`sign_key_reset` 审计；旧 15 分钟 `sensitive_op:*` 下线；响应签白名单覆盖 `/auth/sessions*` / `/auth/keys` / `/auth/device/key*` / `/auth/opaque/*`；`getAuthSessionKeyHash` Buffer 回水修 BUG-2；`/security/sign/*` + `/security/rsa/*` 的 `@WalnutAdminGuardMFAFree()` 修 BUG-1。**未实施**：DPoP / per-session 非对称 / RFC 9421 / mTLS / R1b 权限（仅文档）。详见 [Round7 实现摘要](../monorepo/round7-signing-hardening.md)。

> **2026-12-20 Round8 收尾（改密 reauth proof / SEC-5 / v1 sunset）**：`POST /auth/opaque/user/change-password/finish` 显式声明 `reauthOperation: 'change-password'` —— **仅当账号无任何可用 step-up 方式**（`getUserAvailableMethods(...).length === 0`）时，同一请求体内有效的一次性 reauth ticket（只验不消费）才等价 `X-Sign-Ticket`；`consumeReauthTicket` 仍由 handler 唯一消费；**OTP-only app 用户**完成 OTP reauth 后可直接改密，不再 `40000 noVerifyMethodAvailable`；**有 email / phone / TOTP 等可用方式时仍要求 `X-Sign-Ticket`（40119 + challenge），即使带有效 reauth ticket**；**仅此端点**，其他高敏端点不默认放宽。`SIGN_V2_MODE` 默认改 `required`（v1 sunset）；SEC-5（nonce 验签后记录 + `/security/sign/challenge` 20 次 / 60s / IP 限流）；sign / 响应签名指标。**DPoP / RFC 9421 Round8 决策：A 暂不立项、条件触发**；P1 其余项仍未做。详见 [Round7 实现摘要 §13](../monorepo/round7-signing-hardening.md) 与 [auth 模块 §2.6](../backend/modules/auth.md)。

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
- **R3-B0 / R3-B1 / R3-B2 已完成（本地已提交，未 push）**：指标地基、跨实例事件总线、清理任务、保留窗口与 reconcile 兜底；
  **R3-B3（多副本前置）与 R3-B4（runbook 定稿 / 演练）工程前置已随 2026-12-17 收口闭环（2026-12-16 决策曾延后；AU-18 / ADR 0047）**；实际多副本部署 / staging 演练 / 30 天生产观察为外部发布门禁。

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
- **客户端单载体化已完成（本地已提交，未 push）**：删除 `VITE_MOBILE_APP_TARGET` / admin-mobile 构建目标，
  统一 `mobile-app`；登录后按 AT payload（`mfaSetup` / `mfaVerified` / `mfaSetupRequired`）与 `(realm, clientType)` 策略分流 MFA（不按 realm 硬编码），扫码确认按同域矩阵对 admin / app 会话开放（跨域拒绝）。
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
- **Q4 正式 won't-do（O-19）**：SSE 是非关键路径优化，轮询已满足功能 / 安全；事件总线已就绪但当前无强体验需求，未来另立项。
- **Q5 正式 won't-do（O-19）**：扫码抗截图 / 抗翻拍只提高成本而非安全边界，且损失可访问性 / 兼容性；无真实劫持证据，保留残余风险说明。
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
- **D4b 已实现（2026-12-17，ADR 0049）**：loopback 探测 UI / 诊断页 / 兜底页修复；真实 Chromium LNA 权限弹窗仍是人工发布门禁（AU-22）。

### 2.7 T · 真实集成测试与最终 Review

- **T**：真实 server 子进程 + 测试 PG / Redis + 真实 HTTP / e2e 底座；在功能批次之前建立。
- **T2 / 最终 Review**：K 完成后对所有端、所有登录方式、扫码、快捷登录、跨 realm、错误码、
  装饰器元数据、刷新 / 踢人 / 绝对过期做系统性真实集成测试与独立 Review。

### 2.8 C · 客户端认证编排 SDK（`@walnut/auth-sdk` 已落地；三端接入）

> **定位**：Auth 的**客户端**共享层，不是新的登录协议，也不改变服务端 Auth 内核。可行性与边界见
> [四端客户端 JSSDK 路线图](./client-sdk.md)；执行批次与验收口径以该页与后续 ADR 为准。
>
> **2026-12-19 Round3 更新**：Track S 的签名 SDK（`@walnut/sign-sdk`）已落地并完成 native v1 头精简（`X-Sign: v1.<kid>.<hmac>` 三头 + 服务端双解析）；
> 业务请求层 `@walnut/request`（`packages/business/request`）已落地（仅 admin；ADR 0052），承担响应码 / 重试 / 单飞 / 陈旧守卫 /
> `40102-rotate` / `40122` 兼容 override；**认证 SDK 原型已暂停并移出 workspace（未落地）**，C1 不再另起 `auth-flow` 包；
> C1–C4 未开工；`40122` 终态语义 **2026-12-19 已裁决**（admin 新管线 capability-denied、删除 legacy override；旧回滚拦截器保留 legacy 终态窗口；见 ADR 0052 追记 / 台账 §11）。
> 存储 / 加密 / 密钥 SDK 先调研后实施（[计划](../plans/storage-crypto-sdk-plan.md)）。签名 / 请求层落地不改变本节的认证编排批次状态。
>
> **2026-12-19 Round4 更新**：`@walnut/auth-sdk` 已落地（`sdk/auth`，6 files / 65 tests）并完成 admin / miniapp / mobile 三端真实接入（三端 `SessionPort` adapter；`allowedClientTypes` 含桌面 `admin-desktop`）；`crypto-sdk` / `storage-sdk` 也已落地（Web / admin；storage 的 miniapp / mobile adapter 也已并入 `1d90e755`）。C 节按现行做法改写：**C1 的 `auth-flow` 不再另起**，错误语义 / 重试规划由 request 承担；**C2 的 session 由 auth-sdk 承接**，guard / 恢复 / 路由决策仍留端；C3 登记；C4 依赖日志线（未开工）。**不拥有**错误码表 / 重试预算 / revoke / `endSession`；真实多标签 40102 / 40011 / 40122 集成 60/60。见 [ADR 0053](../adr/0053-client-sdk-four-packages-and-session-key-policies.md)。
>
> **2026-12-19 Round5 更新（审计 / 错误码 / 分层；已含追补）**：auth-sdk 独立审计确认 **5 P1 + 12 P2**（无 P0）；**P1-1~4 已修**（mutation 队列 + 提交 guard、`endSession` revoke 后复核、`prepare` 复核会话、`d8f25937` / `a2118928`），5 项高优 P2 同批修复；**P1-5 已落地**（`5d16f00f`）：新增 **`@walnut/request/refresh-policy`**（`refreshWithPolicy` / `RefreshFailureClassifier` / `RefreshGuard`），三端组合根包装 `refreshAdminAuth` / `refreshMiniAppAuth` / `refreshMobileAuth`；auth-sdk **只留一次 issue + merge + version/stale/单飞/清理/事件/signMaterial 机制**，删除 `retryRotateRace` / `rotateRetryDelayMs` / `clearOnRefreshFailure` / `classifyRefreshFailure` / `refreshTokenMode` / `requireRefreshTokenOnRefresh` / `isRotateRaceError` 选项与 `refresh:rotate-race` 事件；**40102-rotate 重试 / 失败清态现归 request 外壳**。**仍保留**：`restore()` 留作机制、无生产调用；`SessionEndReason` 词表仍手抄（A6）；A7 跨实例 Web Lock 只串行不去重；miniapp MFA `requireRefreshToken`、mobile 直清 store 等 P2 未做。**错误码**：`DEFAULT_CODE_POLICY` 39 → **85** 码全覆盖 + [四端错误码决策矩阵](../backend/permissions/error-code-matrix.md)；**RSA**：去旧装并确认 **不是四端都 RSA**（Web / Desktop 有设备 RSA，miniapp / mobile 走 native `signKey`）；**R1 已落地**（`2d0f8b16`：3 个握手 / 公钥端点收窄 Web / Desktop + 非 AuthFlow Public 声明端 enforce；miniapp / mobile 已认证 / 匿名 → 40122）；**R1b 候选** `/auth/keys`、`/shared/ali/sts`；R2–R4 见 [四端覆盖矩阵](../shared/sign-four-end-coverage.md)。逐项见 [Round5 四 SDK 独立审计](../monorepo/sdk-audit-round5.md) 与 [认证台账 §14](../plans/auth-module-audit-2026-12-15-ledger.md)。**当前测试口径（HEAD `aea31caa`）**：auth-sdk **7 / 73**；request **8 / 181**；admin 52 / 450；miniapp 61 / 610；mobile 39 / 390；server 3631 passed / 6 skipped。

| 批次   | 目标                                                                                                    | 状态                                                                   |
| ------ | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| **C0** | 四端现状矩阵、可下沉 / 不可下沉边界、包分层、接口草案、ROI / 风险 / 测试策略（A0 调研）                 | **已完成（2026-12-18，调研）**                                         |
| **C1** | `auth-flow`（候选包名）的 `errors` + `retry`；admin / miniapp / mobile 接线；跨端决策矩阵与 parity 测试 | **已被取代（不另起包）**；错误语义 / 重试规划由 `@walnut/request` 承担 |
| **C2** | 认证边界 `guard` 决策 + `session` 刷新单飞 / 版本协调（ports）                                          | **session 已落地（`@walnut/auth-sdk` 三端）；guard / 恢复决策留端**    |
| **C3** | OPAQUE 登录多步协议编排（仅 ports；加密 / WASM 留端）                                                   | **登记**                                                               |
| **C4** | 认证事件接入日志 SDK（不含凭据），用于排障与 4012x 观察                                                 | **计划（与日志 L2/L3 同步）**                                          |

- **可下沉**：错误码 → 语义分类、每类最多一次的重试规划、登录边界守卫决策、刷新单飞 / 迟到响应保护、
  会话清理顺序（端口编排）、认证事件（枚举 + reason，无凭据）。
- **不可下沉**：路由对象 / 动态路由 / 页面注册与跳转 API、拦截器挂载与传输（axios / fetch / wx）、
  baseURL / env / header 组装、存储与加密实现（cookie / 加密 storage / Keystore）、OPAQUE / RSA / HMAC
  密码学与 WASM 资产、CAP 求解与设备指纹、登录后的 profile / 菜单 / 权限 / socket / 深链 / 监控业务、
  弹窗 / toast / 按钮状态等 UI。**不建 UI port、不建通用事件总线、不做全量 auth-core 重写。**
- **前置（已裁决，2026-12-19）**：`40122` 统一为 **capability-denied（保留会话）**；admin 删除 legacy override，
  `@walnut/client/auth-error.ts` canonical 终态收窄为 40121/40123/40124；仅旧回滚拦截器经 `LEGACY_*` 保留 40122 终态。
  新管线与 miniapp / mobile 对齐；详见 ADR 0052 Decision 3 追记与台账 §11。
- **建议包（现行）**：请求策略已由 `@walnut/request`（`packages/business/request`，ADR 0052）承担，不再另起 `auth-flow` 包；认证 SDK 已落 `sdk/auth`（`@walnut/auth-sdk`；命名避开 ADR 0001 反对的 `core` / `shared`）。边界见 [ADR 0051](../adr/0051-client-sdk-auth-and-logging-boundaries.md)（`Proposed`）与 [ADR 0053](../adr/0053-client-sdk-four-packages-and-session-key-policies.md)（`Accepted`）。
- **量级与排期**：C1 约 2–4 人日（含跨端决策矩阵、三端回归）；C2 约 3–5 天起（先一端试点，admin 可后接）；
  C3 只在触发条件成立时立项。**不追求三端一次性统一**，每端替换独立可回滚。

### 2.9 S · 客户端导出加密根 `exportKey`（2026-12-19 Round6 最终口径；本地 commit）

**用户最终拍板**：**所有认证方式的 `exportKey` 都在客户端侧获得，服务端不签发 / 不返回 / 不参与**。
OPAQUE 复用客户端 `finishOpaqueLogin().exportKey`；其他认证方式（OTP / Google / GitHub / Gitee / 微信 /
QR exchange / 桌面 device claim）认证成功后由客户端本地 CSPRNG 生成随机 64B。所有 HTTP 登录响应 /
SSE **不含** `exportKey`（也不含旧名 `sessionDataKey` / `sessionExportKey`）；登录后四端统一为同一个
`exportKey` 字段（64B base64url / 86 字符），同一消费 / 派生路径，**不按登录方式分支**。

**三个 key 的唯一语义（不要混用）**：

- `sessionKey`（已有，不改）：会话**签名**根密钥；OPAQUE 为协议双方共享，其他登录服务端生成；服务端知道；
  refresh 不重发；用于既有签名 / signKey 派生。
- `exportKey`（客户端加密根；64B base64url）：OPAQUE = 客户端 `finishOpaqueLogin().exportKey`（client-only、
  账号 + 口令稳定）；其他登录方式 = 登录成功后本地 CSPRNG 生成（per-session 随机）；**不发送服务端、不落库、
  不写日志**；仅存客户端内存（mobile 进 Keystore 独立槽）；refresh / MFA / rotate 保留当前值，登出 / 清会话清空。
- 不存在服务端签发的 `exportKey` / `sessionDataKey` 字段；服务端只保留 `sessionKey`。

**通用 helper（`@walnut/sign-sdk`，无 OPAQUE 特化）**：

- `EXPORT_KEY_BYTES = 64`、`EXPORT_KEY_LENGTH = 86`、`isExportKey(value)`（86 字符 / 64B base64url 校验）、
  `generateExportKey()`（CSPRNG 64B → base64url；不回落 `Math.random`，CSPRNG 不可用 fail-closed；miniapp
  可注入 `wx.getRandomValues` 随机池源）。
- `deriveExportKeySubkey(exportKey, { purpose, sessionId?, realm?, userId?, deviceId? })`：通用 HKDF-SHA256
  （`ikm=decode(exportKey)`；`salt="walnut:export-key:"+realm+":"+userId+":"+deviceId`；
  `info="walnut:export-key-subkey:v1:"+purpose+":"+sessionId`；32B base64url）。会话内子密钥传 `sessionId`；
  未来本地 KEK 传 `realm/userId/deviceId`；OPAQUE 与本地随机根走**同一 helper**、结果规则一致。

**已实现（Round6 最终口径，本地 commit）**：

- 服务端：`AuthSuccessDTO` / 各登录 controller / 微信 / device / QR / OAuth SSE / contract 均**不含**
  `exportKey` / `sessionDataKey`；`generateAuthTokens` 不再生成；OpenAPI / `@walnut/api-types` 重新导出无该字段。
- 四端：admin `app-security` 内存态（OPAQUE 传 `loginResult.exportKey`；其他登录在 `ExecuteCoreFnAfterAuth`
  登录分支本地生成；rotate 保留；登出清空）；miniapp 内存 `getExportKey()`（`applyAuthTokenPayload`：OPAQUE
  用 `options.exportKey`，其他登录本地生成）；mobile Keystore 独立槽 `EXPORT_KEY`（`applyAuthResponse` 同理）。
  不写 storage / cookie / 日志；`@walnut/auth-sdk` 不改。

**后续（未做 / 待拍板）**：

- S1 消费方：业务端使用 `exportKey` / `deriveExportKeySubkey` 的会话内加密流待按需求接入。
- S2 本地持久 KEK：**不按登录方式分叉**。OPAQUE 的 `exportKey` 跨登录稳定、其他登录的本地随机 `exportKey` 每次登录变，这只是密码学来源差异，**不设 OPAQUE 专用 vault 路线**；当前普通数据继续设备根（Android Keystore / miniapp keyring / Web non-extractable），高价值 vault 若需要用户秘密，统一采用 app 级解锁（本地 PIN / 生物识别门禁，冷启动或超时后解锁一次），不特化登录方式；当前未接。
- S3 OPAQUE 改密 / 重注册：`exportKey` 变化 → 未来基于它的 vault 需重包 / crypto-erase；当前未接入无迁移负担。
- 参考：[认证后加密 key 调研（OPAQUE/Signal/Telegram/WhatsApp）](../industry-research/auth-remember-me-credential-storage-research-2026-12-16.md)
  与 Round6 调研报告（gitignored）。

## 3. 优先级矩阵

| 优先级 | 项                                                 | ROI   | 成本  | 依赖                   |
| ------ | -------------------------------------------------- | ----- | ----- | ---------------------- |
| P0     | T 真实集成测试底座                                 | 高    | 中    | 无                     |
| P0     | K2 → K3 → K3.5 → K4                                | 高    | 高    | K1                     |
| P0     | B2 app realm OTP                                   | 高    | 高    | K2 / K3                |
| P1     | B3 小程序 OTP UI（B4 旧 app 密码已硬切移除）       | 高    | 中-高 | B2                     |
| P1     | Q0 / Q1 / Q2 自建扫码                              | 高    | 高    | K4、H0                 |
| P1     | H0 / H1 / H4 / D0 / D1 / D2 / D4a 桌面快捷登录     | 高    | 高    | K4、ADR 0042（已批准） |
| P1     | M1 移动端登录（M0a / M0b 已随 K7c 删除）           | 中-高 | 高    | K3 / K4、B2 / B4       |
| P1     | Q-App 小程序 app realm 扫码                        | 中-高 | 中    | B3 / B4、Q1            |
| P1.5   | M2 / M3 真实手机扫码与发布                         | 中-高 | 高    | Q1、M1                 |
| P1.5   | Q3 审计 / 限流 / 40109；D3 / D4b loopback 增强     | 中    | 中    | Q2 / D4a               |
| P2     | K5 / K6 授权全局化与清理                           | 中-高 | 高    | K4                     |
| P2     | R3-B1 / R3-B2 多实例与清理                         | 中-高 | 中    | R3-B0                  |
| P2     | Q4 SSE（可选）                                     | 中    | 中    | Q3、R3-B1              |
| P2     | admin 策略管理 UI                                  | 中    | 中    | R2 后端                |
| P2     | 小程序端侧安全存储                                 | 中    | 中    | B3 / B4                |
| P2     | C1 客户端认证错误语义 + 重试规划下沉（先裁 40122） | 高    | 中低  | 跨端口径裁决、决策矩阵 |
| P2     | C2 守卫决策 + 刷新单飞协调器                       | 中    | 中    | C1、并发 / 竞态测试    |

## 4. 取消、暂缓与触发条件

| 项                                                                                | 处置                                                                 | 触发条件 / 说明                                                                                                                                                                                                                                    |
| --------------------------------------------------------------------------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 微信高级生态（开放平台网站应用 / Web 微信 OAuth / 手机号快速验证 / 微信扫码登录） | **已取消**                                                           | 不恢复；不再新增高级生态入口；基础 openid 模块 / 表 / 绑定 / 小程序 openid 登录保留，默认开关控制                                                                                                                                                  |
| 微信小程序扫码登录                                                                | **已取消**                                                           | 不恢复；小程序扫码只做 app realm 内                                                                                                                                                                                                                |
| 小程序 app 会话确认 admin realm 票                                                | **不做**                                                             | 跨 realm 会破坏权限模型；中立票 + 同域确认只允许 app 会话确认 app 域票（2026-12-16 已实现）                                                                                                                                                        |
| admin-mobile 作为管理端载体                                                       | **已移除（K7c）**                                                    | 完全移除，不做兼容层 / 老会话兼容；统一 `mobile-app`；审计历史值保留但不再签发                                                                                                                                                                     |
| 登录页选择 realm / 运行期切 realm                                                 | **不做**                                                             | realm 由账号决定；客户端不得按构建目标、本地开关或页面选项改 realm / clientType                                                                                                                                                                    |
| LAN 其他设备 / mDNS / UDP 发现                                                    | 暂缓                                                                 | 只做 Web 发现本机桌面端；未来有明确多设备需求再评估                                                                                                                                                                                                |
| 独立 `sys_permission` 表                                                          | 暂缓                                                                 | 菜单权限无法满足、且 Provider 端口已稳定                                                                                                                                                                                                           |
| ABAC / OpenFGA / Casbin                                                           | 暂缓                                                                 | 资源分享 / 组织层级 / 策略即代码等明确需求                                                                                                                                                                                                         |
| SSO / OIDC / 外部 IdP                                                             | 暂缓                                                                 | 多产品 / 企业客户 / 对外 OpenAPI                                                                                                                                                                                                                   |
| JWT 非对称 + JWKS                                                                 | 暂缓                                                                 | HS256 + kid 足够单服务；多服务验签 / 对外暴露公钥需求                                                                                                                                                                                              |
| Q4 SSE                                                                            | 正式 won't-do（O-19）                                                | 轮询 P0 足够；事件总线已就绪但无强体验需求，未来另立项；残余风险与触发条件见 QR 计划                                                                                                                                                               |
| 账号互联（手机号 ↔ 邮箱合并）                                                     | 暂缓                                                                 | B4 之后按产品需求另立计划；B2 接受同一人两个 app 账号                                                                                                                                                                                              |
| 小程序端侧安全存储                                                                | 已提交（本地分支，未 push）                                          | AES-256-GCM + 独立密钥文件 + fail-closed（Round 2 本地提交 `4770ca32`，AU-12）；残余风险为防 storage 快照的纵深防御，不是 OS Keystore；真机安全评估另触发                                                                                          |
| 全量 auth-core 重写 / 通用事件总线                                                | **不做（或长期登记）**                                               | 出现新端 / 新登录协议且现有边界无法承接、重复成本被证明高于抽象成本；通用事件总线 3 个消费点不值得建包（见 [客户端 JSSDK 路线图](./client-sdk.md) §4）                                                                                             |
| 请求签名 SDK / 风控模块 SDK                                                       | **签名 SDK 已试点落地（2026-12-19）；风控模块 SDK 仍登记（不立项）** | 签名只收口 canonical 组装 + HMAC + 协议头（`@walnut/sign-sdk`，mobile-app / miniapp / admin 试点；ADR 0051 仍 `Proposed`）；密钥生命周期 / 加密 / 拦截器仍留端。风控仍由服务端判定，客户端不建 SDK；见 [客户端 JSSDK 路线图](./client-sdk.md) §3.3 |
| OPAQUE 登录全流程编排下沉（C3）                                                   | **登记**                                                             | C1 / C2 稳定后仍有明显重复，或新端 / 新登录流程出现；加密 / WASM 资产与登录后业务流水留端                                                                                                                                                          |

## 5. 未决决策（需所有者拍板）

1. **K7c 的观察时长与回滚阈值（已决，2026-12-16）**：admin native 登录 30 天观察；miniapp / mobile-app
   分别监控 / 回滚；指标含登录失败率、4012x 安全错误 / RT reuse、MFA verify 失败率（`walnut_auth_mfa_verify_total` 已落地）、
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
   180 天；上线首周 dry-run（由 Policy Center `auth.cleanup.retention` 控制，observe 不生效 / enforce 生效；
   旧清理 env 已退役）；**2026-12-17 更新**：多实例工程前置已闭环（O-17 / ADR 0047），实际多副本部署 / 演练 /
   30 天观察为外部发布门禁，见 [auth-multi-instance-readiness](../plans/auth-multi-instance-readiness.md) §13。
8. **admin 策略管理 UI 的时点（已决 / 已落地，2026-12-16）**：R2 后端与 admin 配置页 `/system/auth-policy`
   均已落地（CL-01，随 2026-12-15 审计交付）；会话 / MFA UI 同步补齐（Round 2 本地提交 `3a3af38e` + `f465f005`
   补齐会话设备信息 / WebAuthn 列表解绑，未 push）；策略页已可编辑 `allowed_login_channels` /
   `require_mfa_setup`（P0 实现）。**2026-12-16 新波次**：Policy Center v1 后端（目录 / effective /
   exceptions / revisions / diff / simulate / mode / rollback）与 Admin UI `/system/policy-center`
   （五 tab / FamilyEditor / CodeMirrorMerge diff / 回滚 / 模式 / 例外 / simulate / 权限门控）已落地；
   **运行期波次**补齐 observeStrategy / 运行期门面 / 五族消费接线 / 观察评估只读 / legacy 回读移除（见 ADR 0045 /
   [app_setting 迁移计划](../plans/auth-config-policy-center-migration-plan.md)；多实例缓存失效已于 2026-12-17 随 AU-18 / ADR 0047 闭环）。
9. **小程序端侧安全存储（已实现并已本地提交）**：AES-256-GCM + 独立密钥文件 + fail-closed
   （Round 2 本地提交 `4770ca32`，AU-12 关闭，未 push；残余风险为防 storage 快照的纵深防御，不是 OS Keystore）。
10. **真实设备 / Electron 验收责任人（清单已建，待确认执行人）**：见
    [移动端真机验收清单](../plans/mobile-app-real-device-acceptance-checklist.md) 与 AU-22；本轮不做商店发布，
    继续 debug APK 侧载。
11. **记住我（已决，2026-12-16，O-10）**：保留既有加密保存口令行为，所有用户一致（admin realm 与
    后续在 admin-web / admin-desktop 登录的 app realm 普通用户；小程序保持只记用户名、不保存密码），
    所有者明确接受残余风险（同源 XSS / 本地解锁用户等可解密；OPAQUE 不阻止重放），不改为仅记用户名；
    不作为本轮验收阻塞，调研推荐保留为记录。
12. **策略中心 / 双域 / OPAQUE / env 治理（已实施主路径 + 新波次已本地提交）**：ADR 0043 / 0044 / 0045 / 0046 对应
    P0–P3、CAP 与 P2 客户端实现、最终清理与文档同步已本地提交（2026-12-17 收口共 26 个 commit `eb8ee611..b34d55f5`，未 push；实现批次
    `55c65056..cef6ef77`，其后含清理、文档与 miniapp 全量上线 / Policy Center v1 / env 治理新波次，
    详见 git log）；验证读数、迁移与残余人工 / 运营项见 [realm 能力矩阵统一计划](../plans/auth-realm-capability-unification-plan.md) §12、
    [决策 O-11 / O-12](../plans/auth-module-audit-2026-12-15-decisions.md)、
    [app_setting 迁移计划](../plans/auth-config-policy-center-migration-plan.md) 与
    [env 治理计划](../plans/backend-env-config-governance-plan.md)（AU-28 / AU-29 / AU-31 / AU-32 / AU-33 关闭；AU-30 工程关闭、30 天观察待外部执行；多实例工程前置闭环，真机 / 旧行清理 / 实际多副本部署等外部门禁见台账与 [决策 O-13](../plans/auth-module-audit-2026-12-15-decisions.md#o-13)）。
13. **40122 终态语义与客户端认证 SDK（2026-12-18 登记；2026-12-19 Round3 更新 + 后续裁决 + Round4 落地 + Round5 审计与追补）**：canonical 按「能力拒绝、保留会话」实现；**2026-12-19 后续裁决：admin 删除 `overrides.ts` 的 40122 legacy terminal override，新管线走 capability-denied（保留会话、不 revoke/清态/跳登录）；仅 `USE_LEGACY_INTERCEPTORS=true` 旧回滚拦截器保留 legacy 终态 + revoke 窗口**（ADR 0052 追记 / 台账 §11）。**Round4**：认证 SDK 已以 `@walnut/auth-sdk` 落地并接 admin / miniapp / mobile；请求策略由 `@walnut/request` 承担（[ADR 0052](../adr/0052-client-business-request-layer-and-business-group.md)），不再另起 `auth-flow`；`40122` 不再待拍板；同端新设备默认 `replace` 已落地。**Round5**：P1-1~4 已修；**P1-5 已落地**（`5d16f00f`：错误码 / 重试 / 失败清态迁 `@walnut/request/refresh-policy`，auth-sdk 只留机制）；**R1 已落地**（`2d0f8b16`：3 端点收窄 + 非 AuthFlow Public 声明端 enforce；R1b 候选 `/auth/keys`、`/shared/ali/sts`；R2–R4 保留）。边界见 [ADR 0051](../adr/0051-client-sdk-auth-and-logging-boundaries.md)（`Proposed`）与 [ADR 0053](../adr/0053-client-sdk-four-packages-and-session-key-policies.md)（`Accepted`）。详见 [四端客户端 JSSDK 路线图](./client-sdk.md) §5 与 [Round5 审计摘要](../monorepo/sdk-audit-round5.md)。
14. **日志 / 可观测优先级与边界（2026-12-18，待裁）**：Sentry v11 的 `dataCollection` / `beforeSend` 未配置，
    建议先做隐私收紧小 PR；日志 SDK 建包、采集边界（假名 hash / 匿名登录前事件 / 保留期）与 owner 见
    [日志与可观测 SDK 路线图](./logging-sdk.md) §8。
15. **客户端 `exportKey` 的消费与本地 KEK（2026-12-19 Round6 最终口径，待裁）**：`exportKey` 统一在客户端获得（OPAQUE 用 `finishOpaqueLogin().exportKey`；其他登录成功本地 CSPRNG 生成 64B），服务端不签发 / 不返回（DTO / SSE 无字段）；四端同字段同消费 / 派生（`deriveExportKeySubkey`）。是否 / 何时消费它做会话内加密、本地高价值 vault 的统一 app 级解锁方案（**不按登录方式分叉**；OPAQUE exportKey 跨登录稳定、其他登录本地随机只是来源差异），待后续需求与用户拍板。详见 §2.9。

## 6. 里程碑与验收

| 里程碑                                          | 判据                                                                                                                                                                                                  | 状态                                                                                                                                                                                                                                                                                                                                                                                                        |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M0 服务端内核                                   | 登录 / 刷新 / 会话 / MFA / 授权 / 数据权限主路径闭环；unit + integration 绿                                                                                                                           | 已完成                                                                                                                                                                                                                                                                                                                                                                                                      |
| M1 生产化收口（R1）                             | 强制开关可切、AT / CSRF 加固、JWT kid、reuse 按端、CI 门禁                                                                                                                                            | 已完成（本地分支，未 push）                                                                                                                                                                                                                                                                                                                                                                                 |
| M2 授权运营（R2）                               | 策略 CRUD、权限执行级测试、数据权限边界、OpenAPI 元数据                                                                                                                                               | 批次 A/B + 策略 / 会话 / MFA UI 完成（本地分支，未 push）                                                                                                                                                                                                                                                                                                                                                   |
| M3 多实例（R3）                                 | 跨实例撤销 / 策略生效、指标、清理任务                                                                                                                                                                 | B0–B2 已完成；B3–B4 工程前置已闭环（2026-12-17，ADR 0047）；实际多副本部署 / staging 演练 / 30 天观察属外部发布门禁                                                                                                                                                                                                                                                                                         |
| M4 内核重构（K）                                | `AuthContext` / `RealmGuard` / `AuthPolicyService` / 声明式元数据 / EnforceAll                                                                                                                        | K0–K6 已完成                                                                                                                                                                                                                                                                                                                                                                                                |
| M5 app realm 登录                               | 手机 / 邮箱 OTP + 统一 OPAQUE、小程序 UI、刷新 / 踢人 / 绝对过期闭环（B4 旧 app 密码已硬切移除）                                                                                                      | 已完成（自动化；真机待补；`opaque-v1` / legacy 硬切已实现）                                                                                                                                                                                                                                                                                                                                                 |
| M6 移动端                                       | mobile-app 登录（admin / app 账号）、扫码确认、真机矩阵                                                                                                                                               | 客户端单载体化与安全存储已完成；K7c 服务端放开已完成；M3 真机矩阵待做                                                                                                                                                                                                                                                                                                                                       |
| M7 自建扫码                                     | Q0–Q3：QR 端点、Web UI、审计 / 限流 / 40109；小程序 app realm 扫码另列                                                                                                                                | Q0–Q3 已完成；admin 确认端已放开；Q-App 未开始                                                                                                                                                                                                                                                                                                                                                              |
| M8 桌面快捷登录                                 | H0–H4 / D0–D4b：深链一键登录可用，loopback 探测为增强                                                                                                                                                 | 主路径与 D4b 渐进增强 / 诊断已实现（ADR 0049）；真实 LNA / OS 深链 / SmartScreen 人工门禁待执行                                                                                                                                                                                                                                                                                                             |
| M9 账号定 realm（K7）                           | K7a 权威 / K7b 策略义务 / K7c 放开 admin realm、MFA / 扫码、移除 admin-mobile、单客户端                                                                                                               | K7a / K7b / K7c 已完成（K7c 自动化；真机 / DevTools 证据待补）                                                                                                                                                                                                                                                                                                                                              |
| M10 最终集成与 Review                           | 全端、全登录方式、扫码、快捷登录、跨 realm、错误码、装饰器元数据的真实集成测试与独立 Review                                                                                                           | 2026-12-15 夜间全量审计已交付自动化部分（真实场景矩阵 / 并发 / 独立复审）；真机 / 产品面待补；见[评审快照](../review/backend/auth-module-audit-2026-12-15.md)                                                                                                                                                                                                                                               |
| M11 能力矩阵统一 / 统一 OPAQUE / CAP / 策略中心 | ADR 0043 / 0044 / 0045 / 0046 / 0047 / 0048 / 0049：realm 隔离 + 双域 + 中立 QR + 统一 OPAQUE（严格 `opaque-v1`）+ 四端标准 CAP + Policy Center / env 治理 + TOTP / app realm + 多实例前置 + 桌面 D4b | 工程主路径已实现并本地提交（26 commits `eb8ee611..b34d55f5`，未 push）；三端手工闭环已有实际证据（Web / Desktop 安装态 0.2.8 / Miniapp DevTools，修复波次前基线）；真机 / OS / LNA / SmartScreen / 多副本部署 / 30 天观察属外部发布门禁，未执行不声称通过；最终验证（定向分批，修复前基线）已完成，修复波次后重验、push / CI 待执行；见[最终收口计划](../plans/auth-permission-audit-final-closure-plan.md) |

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
- **客户端共享 SDK**：[四端客户端 JSSDK 路线图](./client-sdk.md) ｜ [日志与可观测 SDK 路线图](./logging-sdk.md)。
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
