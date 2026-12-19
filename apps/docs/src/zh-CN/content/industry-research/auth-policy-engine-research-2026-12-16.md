# Auth 策略引擎与策略中心调研评估（2026-12-16）

> **状态**：调研 / 评估快照（as-of 2026-12-16，不随代码维护；与当前代码冲突时以代码、ADR 与实施计划为准）。
>
> **2026-12-16 所有者决策**：采纳「内部有类型策略 / 能力中心，外部 PDP 按触发条件后置」的方向，
> 详见 [ADR 0045](../adr/0045-internal-typed-policy-center-evolution.md)；**实施追记**：Policy
> Center-lite（contract 类型化声明 + 纯函数 resolver + `AuthPolicyService` 委托 + 策略页新字段 +
> 统一 `GET /auth/capabilities`）已落地；**2026-12-16 新波次已完成 Policy Center v1 后端 + Admin UI**
> （`sys_policy_value` / `sys_policy_revision` / `sys_policy_mode`、迁移 179361、目录 / effective /
> exceptions / revisions / diff / simulate / mode / rollback、`system:policy-center:*` 权限 / 菜单 /
> locale seed、`/system/policy-center` 五 tab / FamilyEditor / CodeMirrorMerge diff / 回滚 / 模式 / 例外 /
> simulate / 权限门控、16 个 `app_setting` 安全策略键迁移、HKDF 代码不变量；见
> [app_setting 迁移计划](../plans/auth-config-policy-center-migration-plan.md)）。仍需后续批次：observe
> 决策分支语义与接线（当前模式记录 / 审计 / 展示已落库，决策分支仍按 enforce 读取，无 fail-open）、
> cleanup / 观察 / 风险阈值消费接线；多实例实施延后。本文其余调研内容保持原始记录。
>
> **方法**：Walnut 仓库代码、迁移、schema、测试与文档对账 + 公开资料检索（OPA、Cedar、Cerbos、Casbin、OpenFGA、SpiceDB、OpenID AuthZEN 等）；检索与核对日期为 2026-12-16。外部产品能力按「官方文档可核对」为准；价格、公司归属等易变事实只作风险提示，不在本文展开。
>
> **边界**：只读调研，不改应用代码、不 commit。本文是决策输入与建议，不是实施计划或第二套设计真源；文中的「推荐」已在 ADR 0045 中由所有者确认/裁定的部分，以 ADR 与实施计划为准。
>
> **定位**：回答「后端是不是要先探索调研、实现一个策略引擎/策略中心」，盘点本仓已有的策略与配置层，对照业界 PDP（Policy Decision Point）与策略引擎选项，给出分阶段建议、外部引擎触发条件与所有者待决问题。
>
> **读者**：仓库所有者、Auth / 安全 / 后端架构负责人、后续排期与评审 Agent。
>
> **前情与避免重复**：PEP/PDP/PIP、RBAC/ABAC/ReBAC 与外部 PDP 的基础行业对比及标准（NIST、OPA、Cedar、OpenFGA 等）已在 [Auth 权限模块架构与加固行业调研（2026-12-15）](./auth-module-architecture-research-2026-12-15.md) 与 [多账号域/端类型/会话/授权收口调研](./auth-enforcement-architecture-research.md) 覆盖；[Sa-Token 与多端认证权限体系调研](./sa-token-auth-system-research.md) 已拆过认证框架形态。本文不重复这些基础对比，而是把「策略中心」与「策略引擎」作为独立对象，对照本仓现状与近期决策模式给出评估。现状实现真源见 [权限与安全总览](../backend/permissions/index.md)、[授权](../backend/permissions/authorization.md)、[数据权限](../backend/permissions/data-scope.md)、[审计与指标](../backend/permissions/audit-metrics.md)、[登录与账号域](../backend/permissions/login-account.md)、[Token 与会话](../backend/permissions/token-session.md)、[Auth R2 策略管理计划](../plans/auth-r2-policy-management-plan.md)、[Auth 多实例就绪评估](../plans/auth-multi-instance-readiness.md) 与 [ADR 0027](../adr/0027-data-scope-row-level-six-tier-and-rls.md)；审计决策见 [Auth 权限模块审计决策记录（2026-12-15）](../plans/auth-module-audit-2026-12-15-decisions.md)。

## 0. 结论先行

1. **值得探索并立项，但第一步不是引入外部策略引擎，而是把已有的碎片化策略/配置层收口成一个内部「有类型策略与能力中心」（typed policy & capability center）。** 策略中心解决「策略怎么定义、按什么优先级生效、怎么变更、怎么验证、怎么观测、怎么回滚」；策略引擎/PDP 只解决「一次请求怎么求值」。本仓当前更缺前者。
2. **本仓已经存在策略中心雏形，不是从零开始**：
   - `auth_client_policy` + `AuthClientPolicyService` / `AuthClientPolicyAdminService` + admin 页面：有 DB 行、可空继承、逐字段来源、乐观锁、reason、写后失效、审计事件与自锁保护，是最接近策略中心的一块；
   - `AuthPolicyService`：已是准入决策门面（entry / access / identity / refresh 与 CAP / Sign / MFA / Device / Risk / StepUp 义务），决策带受控 reason、fail-closed 与部分 `policyVersion`；
   - `AuthorizationProvider`：资源授权端口与 `RbacAuthorizationProvider` 默认实现，策略语义可替换绑定；`DataScopeService` 纯函数解析 + PG RLS 双保险；
   - `app_setting`：通用配置中心形态（Redis 缓存 + 进程内 memo + 通用 CRUD），承载 `app.auth.*`、`app.functional.*`、`app.global.*` 等开关与参数；
   - contract 静态矩阵、override 登记表、风险敏感度清单、风险/限流/清理配置：类型化、可测试、带漂移门禁，但变更仍靠代码/环境变量。
3. **真正缺的是统一的策略生命周期，而不是再写一个决策函数**：统一目录与 schema、单一有效值与来源优先级、版本历史/对比/回滚、可查询审计、dry-run/simulate、按规则的 observe→enforce 与阈值、统一 revision 缓存失效、决策日志中的策略版本、以及运营界面与 owner/expiry 流程。
4. **近期讨论的很多决策天然是策略/配置型决策**：realm 能力矩阵、统一 OPAQUE、admin-web 双域、CAP 原生等价门禁、观察阈值、保留期等，共同点是「跨载体、跨代码层、需要可解释与可回退的规则」。继续用散落的 TS 分支/常量/env/`app_setting` 行表达，会让每个决策继续触碰契约、服务分支、守卫、seed/迁移、admin UI、i18n 与多套 drift spec；把它们纳入内部策略中心更划算，也更容易 dry-run 和观测。
5. **外部 PDP（OPA、Cedar、Cerbos、OpenFGA、SpiceDB 等）应按触发条件后置，不建议现在引入**：本仓是单后端、强类型 NestJS、单实例部署（[多实例就绪评估](../plans/auth-multi-instance-readiness.md) 记录当前不做多副本），现有决策语义与 realm/floor/override/RLS 紧密耦合；现在引入会增加第二个运行时、策略分发链路、技能与审计成本，且无法替代「配置中心」类需求（保留期、开关、阈值、能力矩阵）。保留现有端口与 future decision API 即可。
6. **建议轨迹**：Phase 0 内部有类型策略中心（现在做，渐进、复用现有表与纯函数）→ Phase 1 决策组合/ABAC/数据权限统一（有需要时）→ Phase 2 在触发条件满足时通过端口接入外部 PDP（内部策略中心继续作为 PAP/目录/审计）。具体建议与待所有者拍板的问题见 §7。

## 1. 本仓现状：策略与配置层盘点

### 1.1 载体分层

| 层                 | 当前载体                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | 已具备的能力                                                                                                                                                                                                                                                                               | 主要缺口                                                                                                                                                                                                                                                                                                                                                  |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 契约内静态策略     | `packages/platform-any/contract/src/client.ts`：`CLIENT_PROFILES`（`allowedRealms` / `registrationRealm` / `cap` / `sign` / `mfaVerify` / `qrConfirm`）、`LOGIN_CHANNEL_ALLOWED_REALMS`、`REALM_SECURITY_FLOOR`、`createDefaultClientPolicy`、校验区间与枚举；`@walnut/contract/permission-match` 的权限匹配与 visitor 只读后缀                                                                                                                                                                                   | 类型安全、前后端同源、快照测试守护、编译期/CI 可验证                                                                                                                                                                                                                                       | 改矩阵/floor/默认值必须改代码并发版；无运行期版本、审计、dry-run、灰度；与 DB 行、env、seed 的优先级需要逐处理解                                                                                                                                                                                                                                          |
| 端级策略表         | `auth_client_policy`（唯一键 `(realm, client_type)`，配置列可空 = 继承）+ `AuthClientPolicyService` + `AuthClientPolicyAdminService` + `AuthClientPolicyRepositoryService` + admin `/system/auth-policy`（API 在 `SystemRoutes.AUTH_POLICY`）                                                                                                                                                                                                                                                                     | DB 行 > env > 内置默认逐字段解析；`sources` 暴露 row/env/default/invalid；`version` 乐观锁（冲突 40003）；`reason`、写后 after-commit 失效与事件总线；跨字段校验与自锁保护；realm floor 与 admin native 安全下限；脏行体检 cron；admin UI 列表/详情/编辑/启停                              | 只覆盖端级登录/会话/义务开关，不是全量策略目录；只有行级当前 version，没有 append-only revision/历史 diff/回滚 API；审计是 `policy_update` 结构化日志 + 通用操作日志，不是按策略键可查询的历史；无 simulate / 灰度 / 按规则 observe；跨实例失效依赖总线且读侧仍有 60 秒进程内缓存                                                                         |
| 通用配置表         | `app_setting` + `AppTechCacheAppSettingsService` + `AppSettingService` / `AppSettingRepositoryService`                                                                                                                                                                                                                                                                                                                                                                                                            | Redis `APP:SETTING` 缓存 + 进程内 memo；通用 CRUD、权限点、操作日志、刷新缓存；承载 `app.auth.*`（通道开关、注册开关、OTP 限流/日预算、MFA、密码、微信、OPAQUE、QR、deviceLogin 等）、`app.functional.*`（role 模式与前端开关）、`app.global.*`（IP/UA 白名单、CAPJS、forceQuit、HKDF 等） | 本质是「键/值配置」而非策略中心：逐 key 无统一 schema/值域校验（除 `app.functional.role` 的 defaultRole 等特判）、无 version/乐观锁/reason、默认值在 cache 默认对象 / seed / 迁移之间多处维护、读取方各自解析布尔/数值（如 `toSettingBoolean` 与 `+value === 1` 并存）、`APP_SETTING_CHANGED` 已定义映射但无发布/监听点（多实例阻塞项，见多实例就绪评估） |
| 准入决策层         | `apps/server/libs/auth/src/modules/admission/auth-policy.service.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                              | 纯对象入参、不依赖 guards；entry/access/身份一致性/refresh 决策；CAP/Sign/MFA/Device/Risk/StepUp 义务；受控 reason 枚举；读失败/缺元数据/缺事实的 fail-closed 口径；部分决策携带 `policyVersion`（如 `row:7` / `default:0`）                                                               | 规则以命令式 TS 分支表达；CAP 原生/override/admin 等价门禁分支集中且长；entry/access 决策没有 `policyVersion`，Risk/StepUp 为 `n/a`；没有统一决策信封、explain API 或可查询 decision log；新增规则要改代码与服务测试                                                                                                                                      |
| 资源授权与数据权限 | `apps/server/libs/guards/src/authorization/authorization.port.ts` + `rbac-authorization.provider.ts`；`libs/system/src/data-scope/*`；`libs/db/src/data-scope-rls.ts`                                                                                                                                                                                                                                                                                                                                             | 端口隔离（Guard 只依赖 `AuthorizationProvider`）；实时 membership + 派生缓存 + 版本/世代；visitor/root/effectiveRoleMode/目标保护语义；六档数据权限纯解析器 + RLS 数据库侧天花板；`AuthContextMemo` 请求级记忆化；`getDataScope` 已接入 ALS                                                | 语义大量硬编码在 TS（visitor 只读、root 短路、SWITCH/COMBINE、操作者有效角色 vs 目标绑定角色、目标保护、六档合并规则）；authz 与准入不共享统一决策对象/解释；数据权限失效点靠手工清单 + epoch；无 ABAC 属性面                                                                                                                                             |
| 静态例外与阈值登记 | `apps/server/libs/const/src/app/auth-admission-overrides.ts`（owner/reason/expiresAt、`adminNativeOnly`、`requiresSignAndMfa` 等）；`apps/server/libs/guards/src/guards/risk.sensitivity.ts`（端点 fail-close/fail-open 清单）；`risk.config.service.ts`（权重/阈值/TTL/频控）；`apps/server/libs/auth/src/modules/opaque/core/`（统一 OPAQUE 参数；旧 app 密码 KDF 常量已随 P2 硬切移除）；`login-intent.rate.service.ts`（分动作限流）；`lock-pwd-backoff.ts`（退避曲线）；`cleanup.ts`（保留期默认与 dry-run） | 部分登记带 owner/reason/expiry 且有过期/覆盖扫描测试；规则清晰、可单元测试；安全关键默认值可审计                                                                                                                                                                                           | 代码/环境变量驱动，改值需发版或重启；例外到期只在 CI/运行期体现，无 admin 视图、提醒或统一生命周期；风险/限流/退避/保留期阈值不在任何管理面；无常驻的 simulate / 影响评估                                                                                                                                                                                 |
| 发布与观测         | `AUTH_ADMISSION_MODE`（observe/entry/all/default-deny，生产禁止 observe，`AUTH_ALLOW_OBSERVE_IN_PROD=1` 限时豁免）；`AuthMetricsService` 的 admission observe / would_deny / policy cache 指标；`AuthAuditService` 结构化日志；操作日志；清理任务 runner 与 dry-run                                                                                                                                                                                                                                               | 全局模式开关与生产 fail-closed；受控标签/原因；启动摘要；runbook 与到期日纪律                                                                                                                                                                                                              | 模式是全局 env 且需重启；没有按策略/规则的 observe/enforce 与晋升阈值；没有策略版本级别的决策日志；审计散在结构化日志/操作日志，不等同于可回放策略历史；保留期靠 env 默认值                                                                                                                                                                               |

`auth_client_policy` 的 schema 演进见迁移 `1793440000000-MultiClientKernel.ts`（建表）、`1793500000000-AuthClientPolicyManagement.ts`（`version`、配置列可空、CHECK）、`1793550000000-AuthClientPolicyRealm.ts`（恢复 `realm` 与 `(realm, client_type)` 唯一键）、`1793560000000-DropAdminMobileClient.ts`（移除 `admin-mobile`、启用 admin 原生行）。

### 1.2 已经做对、应当保留的基础

- **默认拒绝与失败关闭**：`default-deny` / 入口策略读失败 fail-closed（审计决策 `D-04` / `D-05`）、权限/角色/数据权限缺上下文 fail-closed、服务端权威 realm/clientType、不能由客户端自报降档。
- **纯函数与可验证性**：准入决策可纯对象单测（如 `auth-policy.service.spec.ts`、`auth-policy.obligations.spec.ts` 与 `login-realm.golden.spec.ts` 的矩阵用例）；数据权限解析器纯函数；权限匹配器跨端共享；seed/migration/cache 默认值与覆盖清单有 parity/drift 门禁。
- **写路径与安全护栏**：`auth_client_policy` 的乐观锁、reason、after-commit 失效、自锁保护、跨字段校验；override 的 owner/expiry 机制；`DataScopeService` 的 epoch 失效与 RLS 事务级 GUC。
- **端口化**：`WALNUT_ADMIN_AUTHORIZATION_PROVIDER` 已允许未来替换资源授权实现；`AuthPolicyService` 与 guards 解耦；这为后续接外部 PDP 留了缝，不需要现在为外部引擎重写架构。
- **观测地基**：准入 observe/would_deny 指标、策略缓存命中/错误指标、清理 dry-run 与指标、结构化审计日志，都是策略中心 dry-run/observe 可直接复用的基础。

### 1.3 距离「策略中心」还缺什么

| 能力                       | 现状                                                                                                         | 缺口                                                                                                                                                     |
| -------------------------- | ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 统一策略目录与 schema      | 字段/常量/配置键分散在 contract、实体列、JSON key、TS 常量；说明散在注释与计划                               | 没有按策略族（policy family）登记的目录：策略键、作用域维度、类型/schema、默认值、owner、约束、消费者                                                    |
| 单一有效值与优先级         | `auth_client_policy` 有 row > env > default + floor；`app_setting` 主要是 DB 值 > 硬编码默认；其他层各有规则 | 每个 family 的优先级要逐处读代码；没有统一的「有效值 + 来源 + version」读取门面，也没有把「代码 floor 只能收紧」抽象成可验证规则                         |
| 版本历史、diff 与回滚      | 行级 `version` 是乐观锁计数；审计是日志                                                                      | 没有 append-only 的策略 revision（before/after/actor/reason/mode/effectiveAt/expiresAt），没有 diff、回滚与按策略键的历史查询                            |
| dry-run / simulate         | 只有清理任务 dry-run 和准入全局 observe；策略改动靠单测与人工推演                                            | 没有「拿一份策略草稿，对一组请求事实/主体事实计算新旧决策差异」的服务或 CLI；没有影响面报告（哪些端/域/端点会被改变）                                    |
| 灰度与晋升                 | 全局 `AUTH_ADMISSION_MODE` + runbook + 指标观察                                                              | 没有按策略族/规则的 observe/enforce 状态、样本阈值、到期自动提醒或晋升门禁；没有 canary/allowlist 维度；观察模式不能静默 fail-open                       |
| 缓存与分发                 | 端策略 60s Map + 事件总线；数据权限 epoch；app setting Redis + 进程 memo（跨实例失效事件未接线）             | 没有统一 revision/generation 语义；不同策略族的失效时机/一致性边界不一致；多实例前需补齐                                                                 |
| 决策解释与版本追踪         | 准入决策有 reason / 部分 policyVersion；授权与数据权限没有统一 decision 对象                                 | 没有请求级的统一 `PolicyDecision`（准入 + 义务 + 资源授权 + 数据权限）与 explain/decision log；审计日志不便于回答「当时用的是哪版策略、为什么放行/拒绝」 |
| 运营界面与流程             | 只有 `auth_client_policy` 的专用页面；`app_setting` 是通用 CRUD 表单                                         | 没有策略目录/影响评估/diff/历史/回滚/到期例外视图；高风险策略与普通站点配置共用 `app:setting:*` 权限语义                                                 |
| 测试与安全护栏的可复用框架 | 单测、drift spec、覆盖清单、golden 矩阵已有                                                                  | 缺少从同一策略目录自动生成矩阵/仿真的测试套件；新增策略族时靠复制既有测试模式                                                                            |

**判断**：现状是「多个半成品策略层 + 一个能工作的决策层」，可以称为策略中心的雏形，但还不是策略中心，更不是通用策略引擎。

## 2. 近期决策为什么是「策略中心」问题

### 2.1 共同模式

近期讨论中出现的一批决策——realm 能力矩阵、统一 OPAQUE、admin-web 双域、CAP 原生等价门禁、观察阈值、保留期——表面上是不同功能，实质都在回答同一类问题：

- **谁（哪个账号域/载体/通道/角色）能做什么？**（能力矩阵、通道矩阵、双域）
- **必须满足什么附加义务？**（CAP/Sign/MFA/Device/Risk/StepUp、realm floor、例外）
- **在什么条件下放行、何时从观察切到强制？**（observe/enforce、阈值）
- **数据/凭据/审计保留多久，怎么清理？**（retention、dry-run）
- **谁有权修改这些规则、依据是什么、何时到期、如何回退？**

它们当前会同时触达多层：`@walnut/contract` 静态常量/类型 → `AuthPolicyService` 分支 → guards/策略表行 → `app_setting` 开关 → seed/迁移 → admin UI/i18n → 单测/API spec/e2e/drift spec/覆盖清单。每增加一个组合，就要在多个地方同步，且「优先级/默认值/例外」的含义容易在 reviewer 与实现者之间漂移。

### 2.2 逐类决策的落点

| 决策类别                      | 当前主要落点（示例）                                                                                                                                                                                                                                | 继续散落的症状                                                                                                                                     | 策略中心可补的能力                                                                                                                  |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Realm / 载体 / 通道能力矩阵   | `CLIENT_PROFILES`、`LOGIN_CHANNEL_ALLOWED_REALMS`、`REALM_SECURITY_FLOOR`、`assertLoginEntryRealm`、`AuthPolicyService.evaluateEntry` / `evaluateCap`、策略表行、`AuthClientPolicyAdminService` 自锁逻辑                                            | 矩阵变更要改 contract + 多个服务分支 + 测试 + admin 文案；多域载体的入口/访问/self-lock 语义不一致时只能靠评审发现；无法对环境/端做小范围验证      | 把能力矩阵作为类型化策略族的只读投影或受控数据；一次性模拟「新增组合/调整允许域」对所有入口、义务、会话与 UI 的影响                 |
| 统一 OPAQUE / 登录通道服务域  | `LOGIN_CHANNEL_ALLOWED_REALMS`、OPAQUE core/controller、通道开关 `app.auth.opaque`、端声明元数据、注册开关 `newUserSignup` / `adminSignup`                                                                                                          | 通道 × realm × 载体 × 注册域的组合判断散在常量和多个登录服务；统一协议时容易改漏一个入口或 seed 默认值                                             | 把「通道可用域/载体/注册默认域/开关」收成一个可版本化、可模拟的策略族；旧/新矩阵可并跑对比                                          |
| admin-web 双域                | 载体 `allowedRealms`、`REALM_SECURITY_FLOOR`、端点 `@RequireRealm` / `@RequireClientType`、`AuthClientPolicyAdminService` 对「可承载该域的端」的判断、登录通道矩阵、admin 前端假定                                                                  | 改动一个矩阵会影响登录入口、已登录访问、会话/刷新一致性、数据权限（账号 realm 仍为权威）、审计与 UI；每个消费方各自解释矩阵                        | 矩阵作为单一策略真源；决策 API 统一消费；simulate 列出受影响的端点/端/会话；版本化后可灰度与回滚                                    |
| 原生 CAP 等价门禁             | `AuthPolicyService.evaluateCap` 的原生预认证/override/admin 回退分支；`auth-admission-overrides.ts` 的 `adminNativeOnly` + `requiresSignAndMfa` + `expiresAt`；策略表 `require_cap`；`cap.guard.ts`                                                 | 例外以代码登记表表达，新增载体/组合要继续扩分支；到期、owner、回退条件只能靠代码注释和 CI；修改前无法自动评估「哪些账号会因此免 CAP 或被要求 CAP」 | 把义务与等价门禁表达为组合策略（设备、签名、MFA、风险、策略开关、载体能力），例外文档化/可审计/可模拟；到期与依赖由策略中心统一检查 |
| 观察阈值 / 灰度晋升           | `AUTH_ADMISSION_MODE` 全局 env + `AUTH_ALLOW_OBSERVE_IN_PROD`；runbook 的 would_deny 观察与到期日；`auth.metrics.ts` 的 observe/would_deny 指标                                                                                                     | 观察是全局开关且需重启；每个新规则若要 observe 只能复用准入模式或另写日志；「阈值多少算收敛、谁批准切换」靠人工流程，没有规则级状态与到期机制      | 按策略族/规则的 `observe                                                                                                            | enforce` 状态、样本量与阈值配置、到期提醒、晋升/回滚审计；同时保留全局紧急开关（fail-closed 语义不变） |
| 保留期与清理                  | `libs/const/src/app/cleanup.ts` 的默认值 + `AUTH_RT_RETENTION_DAYS` / `AUTH_LOG_RETENTION_DAYS` / `AUTH_CLEANUP_DRY_RUN` env；cron 锁与指标                                                                                                         | 改保留期要改部署环境并重启；没有策略级版本/变更记录/影响预估；dry-run 与正式执行只靠环境变量切换                                                   | 把保留期/dry-run/清理计划作为带 schema、范围与审计的策略族；变更可模拟「将清理多少行/多少天」；与安全策略共用变更流程但保持不同权限 |
| 安全档位 / 风控 / 限流 / 退避 | `auth_client_policy.require_*` + `REALM_SECURITY_FLOOR`；`risk.config.service.ts` 权重/阈值/TTL；`apps/server/libs/auth/src/modules/opaque/core/`（统一 OPAQUE 参数，旧 app 密码常量已移除）；`login-intent.rate.service.ts`；`lock-pwd-backoff.ts` | 安全参数一部分在策略表、一部分在 TS 常量、一部分在 `app_setting`（CAPJS），运维无法统一查看；调整阈值要发版；缺少统一来源标注与变更审计            | 归类为不同类型的策略族：不变量/floor 留代码；有界可调参数进策略中心；每个值有来源、版本、审计和 simulate                            |
| 功能开关 / 注册域开关         | `app_setting` 的 `app.auth.*`（`authEnable`、`newUserSignup`、`adminSignup`、`sendEnable` 等）、`app.functional.*`                                                                                                                                  | 同类开关读取方式不一致、默认值多处重复、缺 schema/version/reason；`adminSignup` 这类安全相关开关与站点展示配置共用通用 CRUD 权限语义               | 统一键目录、schema、默认值来源与读取门面；高风险开关独立权限、审计、变更前影响评估；普通站点配置可保持轻量                          |

### 2.3 边界：不是所有东西都该变成配置

策略中心的反模式是「把安全设计全部外置成可改配置」。建议明确分四类，并在目录里标注类型：

| 类型                                          | 例子                                                                                                                                                                                         | 归属与约束                                                                                                    |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| **安全不变量 / 下限（invariant / floor）**    | 默认拒绝、错误码 owner、guard 顺序、服务端权威 realm/clientType、`REALM_SECURITY_FLOOR`、admin floor 的等价门禁、加密/KDF 参数、safe roles / root / developer 语义、RLS 系统通道 fail-closed | 留在代码/契约，策略中心可只读展示但**不能放宽**；DB 策略只能等于或严于 floor（monotonic），由纯函数与测试保证 |
| **有界可调策略（bounded tunable）**           | 会话并发/TTL/顶号策略、`require_*`（在 floor 允许范围内）、限流/风控阈值、保留期、开关、通道/能力矩阵中允许运营调整的组合                                                                    | 进策略中心：类型化 schema、值域校验、行级/策略级版本、audit、dry-run、observe/enforce、rollback               |
| **限时例外（time-bound exception）**          | `auth-admission-overrides.ts` 的原生 CAP 等价门禁、临时观察窗口、临时禁用某能力                                                                                                              | owner / reason / expiresAt 必填；到期即失败或拒绝；策略中心提供视图与提醒，CI/运行期继续强制；不得静默续期    |
| **应急与启动配置（bootstrap / kill switch）** | `AUTH_ADMISSION_MODE`、`AUTH_ALLOW_OBSERVE_IN_PROD`、密钥/供应商凭据、`AUTH_*` 部署 env                                                                                                      | 留在 env/部署系统；作为故障与发布兜底保留，明确 source 与限时约束；不把长期运营策略藏在 env 里                |

另一个边界：**外部 PDP 只求值授权/访问决策，不负责配置中心职责**。保留期、功能开关、观察阈值、能力矩阵若强行塞进 Rego/Cedar/CEL 策略，既失去类型与简单性，也会让「配置」与「授权」两套模型互相污染。

## 3. 行业对照：策略引擎与 PDP 选项

### 3.1 概念分层

- **PAP（Policy Administration Point）**：策略编写、校验、版本、发布、回滚——对应本仓要补的「策略中心」。
- **PDP（Policy Decision Point）**：对一次请求求值并给出决策——本仓的 `AuthPolicyService`、`AuthorizationProvider` 都是内置 PDP。
- **PEP（Policy Enforcement Point）**：执行决策（放行/拒绝/附加义务）——本仓的 guards / interceptors / services。
- **PIP（Policy Information Point）**：提供主体、资源、环境属性——本仓的 `AuthContext`、会话/RT、角色/部门/菜单、客户端策略、设备/风险事实。

外部「策略引擎」通常同时提供 PDP 运行时与某种 PAP/分发能力（如 OPA 的 bundle + decision log、Cerbos Hub、AWS Verified Permissions 的控制面）。在本仓，PIP 与 PEP 已经存在并强耦合业务语义；直接替换 PDP 之前，先把 PAP/策略中心补齐收益更高。

### 3.2 主要选项对比（截至 2026-12-16 核对）

| 选项                                | 模型与部署                                                                                                                                                                                                                                    | 版本 / 审计 / 发布能力                                                                                                                                           | 与本仓的匹配与成本                                                                                                                                                   | 结论                                                                          |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| **OPA / Rego**                      | 通用策略引擎，Rego v1；REST sidecar/daemon、Go SDK、WASM；CNCF graduated                                                                                                                                                                      | bundle 带 revision/签名，支持轮询/长轮询与持久化，decision log、status、决策诊断；策略即代码、可做 partial eval/compile                                          | 表达力与跨服务能力强；但需新增进程/服务与 bundle 分发链路、Rego 技能与策略测试；Node/TS 无原生 Go SDK，需 REST 或 WASM；面向通用策略，不提供 domain 化的 auth 语义   | 多服务/多语言 PEP 或需要统一 policy-as-code 平台时优先评估；现在不引入        |
| **Cedar**                           | 授权专用语言：PARC（principal/action/resource/context）、`permit`/`forbid`、默认拒绝、forbid 覆盖 permit、schema 校验；Rust 核心，形式化验证（Lean）；AWS Verified Permissions 托管、Cedarling 可嵌入 PDP；CNCF Sandbox（2025-10 接纳）       | 语言/分析能力强（schema 校验、策略分析）；AVP 提供托管存储/版本；自建仍需自己解决策略管理、分发、审计与决策日志                                                  | 语义比 OPA 更贴合授权，但 TS 运行时生态与自建控制面不如 OPA/授权平台成熟；引入后要映射现有 RBAC/数据权限/数据源；不覆盖配置中心需求                                  | 若未来需要强可分析/形式化授权语言，作为候选；现在不引入                       |
| **Cerbos**                          | Apache-2.0 无状态 PDP，YAML + CEL 策略即代码，支持 RBAC/ABAC/PBAC/ReBAC 风格与派生角色；sidecar/服务/DaemonSet/WASM ePDP；REST/gRPC/AuthZEN；PEP SDK 含 JS/TS                                                                                 | 开源 PDP 有策略单元测试、Admin API、本地/文件/Kafka 审计后端、`PlanResources` 查询计划；Cerbos Hub（商业控制面）提供策略编写/版本/测试/签名 bundle/审计聚合/回滚 | 比 OPA 更贴授权场景，AuthZEN + TS SDK 友好；但仍是新的外部运行时（或 Hub 商业依赖），策略语言/模型与现有 DB RBAC、数据权限、realm/floor 逻辑需要双份映射与同步       | 若未来走「policy-as-code + ABAC/PBAC」外部化，优先候选之一；现在不引入        |
| **Casbin**                          | Apache（Incubating）嵌入库，Node/TS 可用；model + policy、PERM、适配器（DB/文件/Redis 等）、watcher、RBAC/ABAC/匹配表达式                                                                                                                     | 依赖 adapter/watcher 自行实现持久化与一致性；有策略加载/过滤与角色管理；审计、dry-run、版本、灰度需应用自建                                                      | 可以嵌入现有回调，但 matcher 表达弱类型、需要维护第二套权限模型；与 `AuthorizationProvider` 职责重叠，不能替代策略中心生命周期；`sys_menu.permission` 仍是权限码真源 | 不推荐为本轮主路径；仅当只需要一个轻量可配置 matcher 且接受自建生命周期时考虑 |
| **OpenFGA**                         | CNCF Incubating；ReBAC（Zanzibar 风格）：authorization model + relationship tuples；`Check` / `ListObjects` / `ListUsers`、contextual tuples；Postgres/MySQL 等存储；查询一致性 `MINIMIZE_LATENCY` / `HIGHER_CONSISTENCY`（缓存默认关闭）     | model 版本化、`ReadChanges`；审计/一致性需应用配合；需双写 tuple（outbox/CDC）并处理缓存/读后写窗口                                                              | 只有在出现资源分享、组织层级、对象级关系查询（谁能看某对象/列出可见对象）且六档 + RLS 表达不了时才值得；当前数据权限以部门/角色为主，六档 + RLS 已覆盖               | 触发 ReBAC/list-objects 需求前不引入                                          |
| **SpiceDB / AuthZed**               | Zanzibar 风格关系引擎，schema + relationships；一致性模型含 ZedToken、`minimize_latency` / `at_least_as_fresh` / `at_exact_snapshot` / `fully_consistent`；Watch API（历史窗口通常约 24 小时，随 datastore）；Postgres/CockroachDB/Spanner 等 | 强因果一致性/关系图谱能力、Watch 审计基础、托管 AuthZed Cloud；自建运维与数据建模成本高（tuple 同步、一致性 token、GC 窗口）                                     | 适合多服务、强一致撤销、复杂关系图；对本仓当前单体 + 部门数据权限是过度设计                                                                                          | 仅在 ReBAC/强一致关系需求出现时评估                                           |
| **Oso**                             | 开源 `oso` 库已归档（2026-10-22，不再维护）；Oso Cloud 为专有 Polar 语言服务                                                                                                                                                                  | 开源库无后续修复；Cloud 长期路线与支持需自行评估                                                                                                                 | 不适合新采用；Polar 学习与厂商锁定风险高                                                                                                                             | 不推荐                                                                        |
| **OpenID AuthZEN**                  | PEP↔PDP 的标准授权 API（SARC：subject/action/resource/context → decision；evaluation/evaluations + search 端点；Authorization API 1.0 于 2026-01-11 发布 Final）                                                                              | 只标准化决策 API，不含策略语言、存储、PAP 生命周期                                                                                                               | 作为未来外部 PDP 的接口标准与内部决策信封的参考（可移植性），不是引擎，也不解决配置中心问题                                                                          | 可作为 future decision port 的形态参考；不必现在实现完整规范                  |
| **内部有类型策略中心 + 纯函数 PDP** | 复用现有 NestJS/TypeORM/Redis、`auth_client_policy`、`app_setting`、contract 与纯决策函数；策略族以 TS 类型/JSON Schema 描述，不做通用 DSL                                                                                                    | 版本/审计/dry-run/observe 可按需自建；与现有事务、缓存、数据权限、测试体系天然整合；可逐步导出到外部 PDP                                                         | 当前 ROI 最高：改动面可控、类型安全、单语言、可保持 fail-closed 与安全 floor；风险是范围膨胀成自研通用引擎/第二真源，需要严格边界                                    | **推荐作为 Phase 0 / Phase 1 主线**                                           |

补充：Oso 的 OSS 库已停止维护，仓库于 2026-10-22 归档（见 `github.com/osohq/oso`）；任何选型都不应把 Oso OSS 作为新依赖。AuthZEN 的出现让未来外部 PDP 的替换成本低于过去（PEP 侧可用统一接口），但不改变「先补内部策略中心」的优先级。

### 3.3 何时才值得上外部 PDP

沿用并细化 [授权文档](../backend/permissions/authorization.md) 与 `apps/server/libs/guards/src/authorization/authorization.port.ts` 注释已登记的触发条件：

1. **多服务 / 多语言 PEP 共享授权**：出现 NestJS 之外的网关、微服务、AI agent 或第三方组件需要同一套授权决策，且希望用独立 PDP 统一（AuthZEN 价值显现）。
2. **关系型授权（ReBAC）**：需要资源分享、组织层级继承、文件夹/项目成员传播、`ListObjects` 反查「某用户可见的所有对象」，且这些关系不适合用六档数据权限 + RLS 表达。
3. **外部/业务自助策略作者**：非开发人员需要持续编辑规则、预览影响、做策略测试与发布审批（需要真正的 PAP：playground、效果矩阵、签名 bundle、版本回滚、审计聚合）。
4. **策略复杂度/规模超过有类型服务可维护范围**：条件组合大量增长（多属性/多资源类型/跨域策略）、策略发布频率与代码发布解耦成为刚需。
5. **跨服务统一控制面与合规要求**：需要标准决策日志、独立审计/保留、形式化可分析性（如 Cedar 的分析能力）或独立团队运营策略。
6. **多租户 / 多产品统一授权**：租户自定义授权模型、跨产品共享角色/关系，且不能共用一个全局 `realm` 枚举。

**不是触发条件**：新增/调整 realm、clientType、登录通道、能力矩阵；调整默认 TTL/maxSessions/require_*；新增功能开关；调整观察阈值、保留期、限流/风控阈值；新增单个义务/端点。这些应走内部策略中心，强行引入外部 PDP 只会增加两层配置与同步成本。

## 4. 三条路线对比

| 维度         | A. 继续现状（散落策略/配置）                                                               | B. 现在引入外部 PDP / 策略引擎                                                                              | C. 现在建内部有类型策略中心，外部 PDP 按触发条件后置                                                         |
| ------------ | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| 近期 ROI     | 单个小改动看似最快；但每个策略型决策要跨 contract / 分支 / 表 / env / seed / UI / 测试同步 | 引入后授权表达力强；但需要先补策略分发、PIP 数据供给、审计、迁移与双套语义，短期交付慢                      | 复用既有表/纯函数/端口，增量收口即可减少新增规则成本，dry-run/audit 立刻可用于当前决策                       |
| 主要成本     | 隐性成本高：漂移、重复默认、测试膨胀、评审负担、无影响评估                                 | 新进程/服务或云服务、语言（Rego/CEL/Cedar）、bundle/控制面、可观测与值班、数据同步与一致性                  | 需要设计策略目录/版本/revision schema，避免范围膨胀；需要一次梳理现有策略族的 owner/优先级                   |
| 安全性       | 依赖代码评审与零散门禁；易出现优先级/默认值漂移与不可见的隐式策略                          | 强在通用授权与策略分析；但外部 PDP 故障/延迟引入新的 fail-open/closed 决策，且与现有 RLS/会话语义要重新对齐 | 把安全 floor 留在代码并做 monotonic 校验；高风险配置有 schema/审计/dry-run/自锁；与现有 fail-closed 口径一致 |
| 一致性与运维 | 缓存失效机制分散（端策略 TTL+bus、settings memo、数据权限 epoch），难以推理                | 需处理策略分发最终一致、tuple/属性同步、读后写、决策日志保留、容量与多实例                                  | 一个 revision/失效模型逐步统一；单实例下即可工作，多实例前按 readiness 清单补齐                              |
| 演进与退出   | 每次新决策继续加分支，未来接外部 PDP 仍要先把语义收口                                      | 若语义尚未收口，容易形成两套真源与迁移债务；厂商/语言锁定需额外治理                                         | 策略目录与决策信封为未来外部 PDP 留接口；可导出/映射到 OPA/Cedar/Cerbos/OpenFGA，不被单一引擎锁死            |
| 结论         | 仅可接受为短期现状，不建议继续作为默认路径                                                 | 现在过早；等 §3.3 触发条件出现再评估                                                                        | **推荐**：Phase 0 先做，Phase 1 按需统一组合/ABAC，Phase 2 按触发条件外部化                                  |

## 5. 推荐架构轨迹

### 5.1 目标形态（概念）

```mermaid
flowchart LR
  ADMIN["admin / CLI"] --> PC["策略中心（PAP）<br/>类型化目录 · schema 校验 · revision/审计 · simulate · observe/enforce"]
  PC --> STORE[("现有策略表 / 配置表<br/>+ 追加式策略历史")]
  PC -->|"编译/缓存 + 失效事件"| PDP["内部 PDP<br/>AuthPolicyService · AuthorizationProvider · DataScope"]
  REQ["请求"] --> GUARD["Guard / Interceptor / Service"] --> PDP
  PDP --> OBS["决策日志 · 指标 · 审计"]
  PDP -.->|"Phase 2 触发后"| EXT["外部 PDP<br/>OPA / Cedar / Cerbos / OpenFGA / SpiceDB"]
```

核心原则：

- **策略中心是 PAP + 解析/生命周期门面，不是通用表达式引擎**；PDP 仍是可纯函数测试的领域决策器。
- **代码拥有安全 floor 与不变量，数据库拥有有界可调策略，env 只做应急/启动配置**；每个 family 显式声明优先级与来源。
- **单一真源**：权限码仍是 `sys_menu.permission`；角色/数据权限源仍是 DB 表 + RLS；不新增 `sys_permission` 表；策略中心不复制业务事实，只管理策略定义与版本。
- **可解释**：每个决策可回答 `policyKey` / `version` / `source` / `reason` / `code`；每条策略有 owner、约束、最近变更人/原因。

### 5.2 Phase 0（现在做）：内部有类型策略/能力中心

目标：在不推翻现有结构的前提下，把「策略定义—变更—验证—发布—观测」闭环做出来。建议拆为可独立验收的批次（编号仅作建议，可按实际调整）：

| 批次（建议）                      | 范围                                                                                                                                                                                                                                                                                                                    | 验收判据                                                                                                                                                                                                     |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **P0-A 策略清单与边界**           | 先产出策略族清单：每族策略键、作用域维度（realm/clientType/channel/endpoint/global 等）、当前真源、优先级、默认值、owner、过期类型；明确「不变量 / 有界可调 / 限时例外 / 应急 env」分类；同步一份 ADR 或计划说明（建议但不越权代写）                                                                                    | 目录无遗漏地覆盖 §1 的现有层；每项有 owner 与归类；所有者确认边界（尤其哪些不能被 DB 放宽）                                                                                                                  |
| **P0-B 目录与门面**               | 在服务端引入薄的策略读取门面：按策略族返回 `{ value, source, version, readFailed }`；先适配 `AuthClientPolicyService` 与 Auth 相关的 `app_setting` 键，再纳入 contract 静态矩阵投影；统一布尔/数值/枚举解析与默认值来源，移除消费者各自解析的分叉；保持现有 `AuthPolicyService` / `AuthorizationProvider` 行为不变      | 消费者只读门面；有效值/来源与现有测试一致；`readFailed` 语义保持 fail-closed；单测覆盖各 family 的优先级与非法值回落                                                                                         |
| **P0-C 版本、审计与回滚**         | 为策略变更增加 append-only revision 记录（暂名 `policy_revision` 或按 family 建表，至少含策略键/作用域/before/after 快照或值、actor、reason、mode、effectiveAt、expiresAt、version）；保留现有乐观锁与自锁保护；补按策略键的历史/对比/rollback 能力（API + service；UI 可后置）                                         | 每次修改可从 revision 重放 before/after；回滚走同一校验与审计；日志/快照不泄露密钥或 PII；迁移可 expand/contract 回滚                                                                                        |
| **P0-D simulate / dry-run**       | 提供策略仿真入口（受权限保护的 API 或 CLI）：接受「草稿策略 + 事实样本/矩阵」，调用现有纯决策函数（`evaluateEntry` / `evaluateAccess` / `evaluateCap` / `evaluateMfa` / `evaluateSign` / `evaluateDevice` / 数据权限解析器）对比新旧结果；输出变更摘要与逐条差异；不写库、不改缓存                                      | 典型矩阵（realm × client × channel × endpoint/meta × subject 事实）可一键对比；对关键变更能列出受影响端/端点；不泄漏影子数据；仿真与真实决策走同一函数，避免第二实现                                         |
| **P0-E 观察与灰度**               | 为策略族/规则增加 `observe                                                                                                                                                                                                                                                                                              | enforce`状态与过期时间；指标/日志带策略键、版本、决策、reason；阈值可作为策略参数或运维配置，但「晋升 enforce」仍是显式变更；保留全局`AUTH_ADMISSION_MODE` 作为紧急兜底；生产禁止默认 observe 的规则继续有效 | observe 只观测不拒绝且不能变成静默 fail-open；生产观察窗口有到期与启动/运行期告警；指标受控标签不引入高基数/PII；回滚路径可演练 |
| **P0-F 高风险配置与能力矩阵收口** | 给 `app.auth.*` 等安全相关键补逐 key schema/值域/默认值单源与版本/reason；修复或明确 `APP_SETTING_CHANGED` 的发布/监听（多实例前置，见 readiness 清单）；把 realm / 载体 / 通道 / floor / 安全档位矩阵收成类型化描述符（先只读/编译自 contract，再评估哪些允许 DB 调整）；给 override 登记表加 admin 只读视图与到期检查 | 高风险开关改动有校验与审计；矩阵有单一描述符与 golden 矩阵测试；模拟能评估「新增/调整组合」的影响；默认值不再在 cache/seed/迁移三处漂移（parity 测试继续守护）                                               |
| **P0-G Admin 与测试门禁**         | 扩展 `/system/auth-policy` 或新页面：策略目录、有效值/来源、草稿 diff、simulate 结果、历史/回滚、到期例外；独立权限点与 VisitorDeny；补 golden 矩阵/性质测试（floor 单调收紧、优先级不变量、过期例外拒绝、readFailed fail-closed）                                                                                      | 权限最小化（读写/更新分离，高风险可要求额外权限）；visitor 不可见；危险操作有 reason 与自锁；单测/集成/e2e/文档门禁通过                                                                                      |

Phase 0 的关键克制：

- 不做通用 DSL、表达式解析器或插件系统；策略族用 TypeScript 类型 + 运行时校验（如现有 DTO/validator 体系）描述，决策仍是领域纯函数。
- 不一次性把所有 env/常量搬进 DB；先盘点、只把「有界可调」与「运营会改」的项迁移；安全不变量只做只读投影或校验约束。
- 不重写 guards/策略表；以适配器/门面包裹既有实现，保持回归可验证。

### 5.3 Phase 1：决策组合与统一（有需要时推进）

- **统一决策信封与解释**：把准入（entry/access/身份/刷新）+ 义务 + 资源授权（角色/权限）+ 数据权限组合成请求级决策结果，带 `policyKey` / `version` / `reason` / `code` / `obligations`；提供受控的 explain/decision log；通过 `AuthContextMemo` 复用 effective 角色、visitor、realm 事实（对应审计遗留 `AU-03`），避免每个 guard 重复计算。
- **数据权限策略化**：保留六档解析器与 RLS 作为执行天花板；把角色/部门/roleMode/visitor 特例等纳入同一策略目录与解释面；在确有属性需求（资源 owner、风险、区域等）时把 ABAC 属性接入解析层，而不是改写 RLS 语义。
- **策略族扩展**：把功能开关/能力矩阵/限流/风控/保留期等运营策略统一为带 schema、版本、审计、simulate 的 family；env 保留限时应急并显示 source；逐步合并重复默认值。
- **缓存/多实例**：统一 revision/generation 与失效事件（含 `app.setting.changed` 发布/监听与进程 memo 失效）；多实例部署前按 [多实例就绪评估](../plans/auth-multi-instance-readiness.md) 清单验证；缓存读取失败继续 fail-closed，不把失败结果固化。
- **分析与测试**：从目录自动生成矩阵测试与 simulate 回归语料（脱敏后的真实决策样本）；对 floor 单调性、优先级、冲突与过期做性质测试；高风险变更要求模拟差异 + 审批。

### 5.4 Phase 2：外部 PDP 的接入路径（触发后）

- **触发评估**：按 §3.3 逐项确认；任一触发后才立项 PoC，不提前引入。
- **分工**：内部策略中心继续作为 PAP/目录/审计/配置面；外部 PDP 只接资源授权/数据查询类决策（或特定跨服务决策），准入/义务/安全 floor 默认留在内部，除非有清晰证据迁移收益大于成本。
- **选型倾向**：
  - 需要 policy-as-code + ABAC/PBAC 与独立控制面 → 优先评估 Cerbos（AuthZEN、TS SDK、策略测试）或 OPA（通用、bundle/decision log、生态）；需要形式化/schema 约束 → Cedar（或 AVP，需评估云依赖）。
  - 需要 ReBAC / list-objects / 关系传播 → OpenFGA 或 SpiceDB（**只在关系模型确实出现后**）。
  - 需要跨语言/第三方互操作 → 以 AuthZEN 1.0 作为 PEP↔PDP 接口形态参考或实现。
  - 不选 Oso OSS（已归档）；Oso Cloud 需评估厂商长期路线。
- **迁移与一致性**：双读/影子决策（shadow）与新引擎对比后再切流；处理 tuple/属性同步（outbox/CDC）、策略分发最终一致与缓存窗口、fail-open/closed 分类、决策日志中的策略版本与保留期、回滚到内部实现；现有 `AuthorizationProvider` 端口与 `WALNUT_ADMIN_AUTHORIZATION_PROVIDER` 绑定是替换点，不重写 guards。
- **退出/防锁定**：策略目录与决策信封保持引擎中立；外部策略可导出/重新生成；契约测试覆盖外部 PDP 与内部预期差异，避免把领域语义永久嵌进某家 DSL。

### 5.5 明确不推荐

- 不把「策略中心」做成通用规则引擎/脚本语言；不为策略引入动态代码执行。
- 不把安全 floor/不变量/错误码 owner/加密与 KDF 参数暴露为可改 DB 配置。
- 不新增第二套角色/权限真源（`sys_permission` 仍不建；权限码仍以 `sys_menu.permission` 为准）。
- 不现在引入 OPA/Cedar/Cerbos/OpenFGA/Casbin 作为生产 PDP；不为「看起来架构先进」增加 sidecar/服务与策略分发链路。
- 不让观察模式在安全拒绝路径上静默 fail-open；不让策略历史/审计日志成为无保留期、无访问控制的日志垃圾场。
- 不把 `app_setting` 的所有键都塞进策略中心：普通站点展示配置可保持轻量，只把安全/策略相关 family 纳入严格流程。

## 6. 安全、一致性、迁移与测试关注点

| 面     | 关注点与建议                                                                                                                                                                                                                                                                                          |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 安全   | floor 只能收紧；DB/策略值不能放宽不变量；跨字段校验 + DB CHECK 双防线；停用端/移除最后 admin 端的自锁；高风险策略独立权限与 reason，必要时双人复核；VisitorDeny；审计脱敏；例外必须带 owner/expiry 且到期失败；严格区分服务端权威事实（AT/会话/账号 realm）与客户端声明                               |
| 一致性 | 每个 family 明确「有效值优先级 + 来源」；代码 floor > 策略值 > env > 默认（按 family 定义，但 floor 恒最高）；写策略 + 失效 + 审计在 after-commit 正确处理事务；版本/世代防并发回写；缓存读失败不固化、fail-closed；多实例前修好 `app.setting.changed` 与统一 revision/失效；不要混用多套缓存失效语义 |
| 迁移   | 复用现有表，按 expand/contract 推进；先加可空列/新表与双读，再切写/读，最后清理；seed/迁移/默认值维持 parity 测试；不静默丢策略配置；回滚脚本要明确；新策略族一次只迁一个，行为变更与基础设施变更分开提交/发布                                                                                        |
| 测试   | 决策纯函数 + golden 矩阵；优先级/非法值/读失败/过期/floor 单调性性质测试；simulate 与真实决策同一实现的一致性测试；seed/migration/cache parity 与 drift spec；真实 PG/Redis 集成（乐观锁、事务、失效）；真实 HTTP/API spec / server-e2e；覆盖清单与审计脱敏检查；回滚演练                             |
| 运维   | 策略变更走 observe→enforce（新规则默认最小影响面）；阈值/到期有指标与告警；保留期/dry-run 有显式记录；全局 kill switch 与按族回滚都写 runbook；监控策略缓存命中率、读失败、决策拒绝原因、策略版本分布；决策日志不含 PII/敏感字段                                                                      |

## 7. 建议与所有者待决问题

### 7.1 本文建议（非拍板）

1. **现在立项 Phase 0「内部有类型策略与能力中心」**，不引入外部 PDP；范围先覆盖 Auth 相关策略族与运营策略族（admission / 义务 / 端策略 / 能力矩阵 / 开关 / 阈值 / 保留期），按 §5.2 的批次渐进落地。
2. **先做「目录 + 门面 + revision/audit + simulate」**：策略清单与边界（P0-A）、统一读取/来源门面（P0-B）、追加式历史/回滚（P0-C）、基于纯函数的新旧决策模拟（P0-D）。这四项是当前决策效率与安全性的最大杠杆。
3. **安全底线留在代码并做单调约束**：`REALM_SECURITY_FLOOR`、默认拒绝、错误码 owner、guard 顺序、KDF/加密参数、safe/root/developer 语义不进可放宽的配置；策略中心只管理有界可调与限时例外，并把「是否允许 DB 调整」写进目录元数据。
4. **把高风险 `app_setting` 与能力矩阵纳入策略中心治理**：逐 key schema/默认值单源/版本/reason/审计；修复 `app.setting.changed` 跨实例失效或明确单实例边界；realm/client/channel 矩阵做成单一类型化描述符，提供矩阵级 simulate 与 golden 测试。
5. **保留并演进端口**：`AuthorizationProvider` 与未来统一决策信封保持引擎中立（参考 PEP/PDP 与 AuthZEN 的 SARC/decision 形态）；Phase 2 的外部 PDP 只替换绑定/新增端口实现，不在 guards/业务代码里直接依赖外部引擎。
6. **外部 PDP 按触发条件再评估**：以 §3.3 为唯一判据；若确需外部化，优先考虑「策略中心为 PAP、外部引擎为 PDP」的分工，并配 shadow/双读/一致性/审计/回滚方案。

### 7.2 需要所有者拍板的问题

以下问题的答案会改变 Phase 0 的范围、优先级与权限模型，请所有者复核时确认（本文不替所有者决定）：

1. **是否批准「内部策略中心 Phase 0」立项？** 是排在下一批，还是等现有 Auth 审计收口/多实例评估之后？是否接受只做内部有类型中心、暂不引入外部 PDP 的建议？
2. **策略中心的边界**：只收 Auth 相关策略（准入、义务、端策略、授权、数据权限），还是把 `app.auth.*` / `app.functional.*` / `app.global.*` 等 `app_setting` 键一并纳入目录与管理 UI？普通站点配置是否继续留在通用配置页？
3. **哪些东西必须保持代码/契约所有权？** 是否同意「安全 floor、默认拒绝、错误码 owner、guard 顺序、KDF/加密参数、safe/root/developer 语义只能由代码收紧，DB/env 不得放宽」？是否存在需要运营可调的例外？
4. **变更权限与流程**：策略写权限是只给 developer/root（延续现有 `system:auth:policy:*` 风格），还是要拆独立权限点？是否需要 reason + 审批/双人复核 + 定时生效 + 自动回滚？是否需要 admin 页面之外的 CLI/自动化入口？
5. **观察/阈值与发布**：是否希望由策略中心保存观察阈值/样本量并驱动「晋升 enforce」提示，还是继续使用 runbook + 指标 + 人工变更？生产 observe 的允许范围与到期策略是否接受继续沿用 `D-04` 口径？
6. **保留期/审计**：策略 revision、决策日志与审计日志分别保留多久？是否需要可查询的独立审计表/导出给合规或安全团队？是否要求决策日志记录策略版本与请求关联标识？
7. **外部 PDP 与外部作者**：未来一段时间内是否会引入多服务/多语言 PEP、多租户、组织层级/资源分享、非开发人员自助配策略、或外部 IdP/授权平台？如果没有，是否同意先不为 AuthZEN/外部引擎做额外接口承诺，只在端口与决策信封上保持兼容性？
8. **多实例**：是否确认继续维持当前单实例决策（多实例就绪评估的结论）？若近期会扩容，`app.setting.changed` 跨实例失效与统一 revision/缓存应优先于策略中心的其他批次。

---

## 8. 参考来源

### 8.1 行业资料（检索/核对日期：2026-12-16）

- Open Policy Agent — Integrating OPA（REST/sidecar、Go SDK、WASM、bundles/status/decision logs）：<https://www.openpolicyagent.org/docs/integration>
- Open Policy Agent — Bundles（revision、签名、轮询、最终一致）：<https://www.openpolicyagent.org/docs/management-bundles>
- Open Policy Agent — Decision Logs：<https://www.openpolicyagent.org/docs/management-decision-logs>
- Open Policy Agent — Kubernetes deployment patterns：<https://www.openpolicyagent.org/docs/deploy/k8s>
- CNCF — Open Policy Agent project：<https://www.cncf.io/projects/open-policy-agent-opa/>
- Cedar — How Cedar authorization works（PARC、permit/forbid、default deny）：<https://docs.cedarpolicy.com/auth/authorization.html>
- Cedar — Terms and concepts / policy syntax and schema：<https://docs.cedarpolicy.com/overview/terminology.html> · <https://docs.cedarpolicy.com/policies/syntax-policy.html>
- CNCF — Cedar project（Sandbox）：<https://www.cncf.io/projects/cedar/>
- Cerbos — Documentation（PDP、Hub、Synapse、AuthZEN、策略即代码）：<https://docs.cerbos.dev/cerbos/latest/index.html>
- Cerbos Hub — Concepts / Service Policy Decision Points（sidecar/service/DaemonSet、策略版本/审计）：<https://docs.cerbos.dev/cerbos-hub/concepts.html> · <https://docs.cerbos.dev/cerbos-hub/decision-points.html>
- Apache Casbin — Overview（model/policy、adapters、watchers、RBAC/ABAC）：<https://casbin.apache.org/docs/overview/>
- OpenFGA — Concepts（authorization model、tuples、Check/ListObjects/ListUsers、contextual tuples）：<https://openfga.dev/docs/concepts>
- OpenFGA — Query consistency modes（MINIMIZE_LATENCY / HIGHER_CONSISTENCY、缓存与读后写）：<https://openfga.dev/docs/interacting/consistency>
- Authzed / SpiceDB — Consistency（ZedToken、四种一致性级别、New Enemy Problem）：<https://authzed.com/docs/spicedb/concepts/consistency>
- Authzed / SpiceDB — Watch API（审计/变更流与历史窗口）：<https://authzed.com/docs/spicedb/concepts/watch>
- OpenID Foundation — Authorization API 1.0（AuthZEN）：<https://openid.net/specs/authorization-api-1_0.html>
- Oso — 开源库仓库（已归档/不再维护）：<https://github.com/osohq/oso>

### 8.2 本仓对照入口

- [Auth 权限模块架构与加固行业调研（2026-12-15）](./auth-module-architecture-research-2026-12-15.md)
- [多账号域/端类型/会话/授权收口调研](./auth-enforcement-architecture-research.md)
- [Sa-Token 与多端认证权限体系调研](./sa-token-auth-system-research.md)
- [Auth 权限模块审计决策记录（2026-12-15）](../plans/auth-module-audit-2026-12-15-decisions.md)
- [Auth 权限模块审计遗留台账（2026-12-15）](../plans/auth-module-audit-2026-12-15-ledger.md)
- [Auth R2 授权与策略管理实施计划](../plans/auth-r2-policy-management-plan.md)
- [Auth 内核重构计划（K0–K6）](../plans/auth-kernel-refactor-plan.md)
- [账号定 realm（K7）](../plans/auth-realm-from-account-plan.md)
- [Auth 多实例就绪评估](../plans/auth-multi-instance-readiness.md)
- [权限与安全总览](../backend/permissions/index.md)
- [授权](../backend/permissions/authorization.md) · [数据权限](../backend/permissions/data-scope.md) · [审计与指标](../backend/permissions/audit-metrics.md)
- [登录与账号域](../backend/permissions/login-account.md) · [Token 与会话](../backend/permissions/token-session.md) · [请求安全](../backend/permissions/request-security.md)
- [ADR 0027：数据权限行级设计（六档 + PG RLS 双保险）](../adr/0027-data-scope-row-level-six-tier-and-rls.md)
- 关键实现：`packages/platform-any/contract/src/client.ts`、`apps/server/libs/auth/src/modules/admission/auth-policy.service.ts`、`apps/server/libs/auth/src/modules/client/client-policy.service.ts`、`apps/server/libs/auth/src/modules/client/client-policy-admin.service.ts`、`apps/server/libs/guards/src/authorization/authorization.port.ts`、`apps/server/libs/guards/src/authorization/rbac-authorization.provider.ts`、`apps/server/libs/system/src/data-scope/data-scope.resolver.ts`、`apps/server/libs/system/src/data-scope/data-scope.service.ts`、`apps/server/libs/const/src/app/auth-admission-overrides.ts`、`apps/server/libs/guards/src/guards/risk.sensitivity.ts`、`apps/server/libs/security/src/risk/risk.config.service.ts`、`apps/server/libs/const/src/app/cleanup.ts`、`apps/server/libs/cache/src/service/appSettings.cache.ts`、`apps/server/libs/app-domain/src/setting/setting.service.ts`
