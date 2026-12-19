# ADR-0045: Auth 策略中心演进——内部有类型策略 / 能力中心，外部 PDP 后置

**Date:** 2026-12-16
**Status:** Accepted

## Context

Auth 与安全策略目前分布在多层，彼此有重复但缺乏统一生命周期：

- `@walnut/contract` 的静态矩阵（载体画像、通道 / realm 允许域、安全下限、默认端策略）；
- `auth_client_policy` 表 + `AuthClientPolicyService` / admin 配置页（按 `(realm, clientType)`
  的行级策略，已有乐观锁 / reason / 审计 / 写后失效 / seed parity 门禁）；
- `app_setting` 通用键值配置（通道开关、注册开关、OTP、MFA、CAP、功能开关等，Redis + 进程
  memo）；
- `AuthPolicyService` 准入决策门面（entry / access / obligations），内部仍有 realm 分支与
  静态 override 表；
- `AuthorizationProvider` / `DataScopeService` / PG RLS 资源授权与数据权限；
- `auth-admission-overrides.ts`、`risk.sensitivity.ts`、清理保留期、限流 / 退避常量等静态
  例外与阈值登记。

2026-12-16 的调研评估了 OPA、Cedar、Cerbos、Casbin、OpenFGA、SpiceDB、Oso 与 OpenID
AuthZEN，结论是：本仓当前更缺的是**策略中心**（定义 / 优先级 / 版本 / 审计 / 验证 / 观测 /
回滚），而非通用策略引擎（一次请求怎么求值）；近期一批决策（realm 能力矩阵、统一 OPAQUE、
admin-web 双域、CAP 原生等价门禁、观察阈值、保留期）天然是跨载体、跨层、需可解释与可回退的
策略 / 配置型决策。调研与现状盘点见
[Auth 策略引擎与策略中心调研评估（2026-12-16）](../industry-research/auth-policy-engine-research-2026-12-16.md)。

本仓是单后端、强类型 NestJS、当前默认单实例部署（多实例工程前置已随 ADR 0047 补齐，实际多副本部署仍属外部发布门禁），安全下限与 realm /
RLS 语义紧密耦合。现在引入外部 PDP 会增加第二个运行时、策略分发链路、技能与审计成本，且
无法替代配置中心需求。

## Decision 1: 采用内部有类型策略 / 能力中心，外部策略引擎不现在引入

- 以**内部、强类型、可单测的策略与能力中心**作为演进主线，复用现有 NestJS / TypeORM / Redis、
  `auth_client_policy`、`app_setting`、contract 静态声明与纯决策函数；策略族用 TypeScript
  类型 + 运行时校验描述，**不做通用 DSL / 表达式引擎 / 动态代码执行**。
- 明确四类边界并逐项登记 owner / 类型 / 约束：
  1. **安全不变量 / 下限（invariant / floor）**：默认拒绝、错误码 owner、guard 顺序、服务端
     权威 realm / clientType、`REALM_SECURITY_FLOOR`、加密 / KDF 参数、safe / root / developer
     语义、RLS 系统通道 fail-closed——留在代码 / 契约，策略中心只读展示，**不能被 DB / env
     放宽**；
  2. **有界可调策略（bounded tunable）**：会话并发 / TTL / 顶号策略、floor 范围内的
     `require_*`、限流 / 风控阈值、保留期、功能开关、允许运营调整的能力矩阵组合——进策略
     中心，具备 schema、值域、版本、审计、dry-run、observe / enforce、回滚；
  3. **限时例外（time-bound exception）**：如临时观察窗口（原原生 CAP 等价门禁已随 miniapp 全量
     上线移除，当前例外登记表为空）——必须带 owner / reason / expiresAt，到期失败并提醒，
     不得静默续期；
  4. **应急与启动配置（bootstrap / kill switch）**：`AUTH_ADMISSION_MODE`、密钥 / 供应商
     凭据、`AUTH_*` 部署 env——留在 env / 部署系统作为故障与发布兜底，不把长期运营策略藏在
     env 里。
- 不新增第二套角色 / 权限真源：权限码仍以 `sys_menu.permission` 为准，角色 / 数据权限源仍是
  现有表 + RLS；不新增 `sys_permission` 表，不把 `AuthorizationProvider` 与 `DataScope` 的
  资源授权 / 数据权限语义并入登录策略引擎。
- 普通站点展示配置可继续留在通用配置页，不要求所有 `app_setting` 键都进入严格策略流程；
  纳入策略中心的只限安全 / 策略相关策略族。

## Decision 2: 策略中心的分期能力范围

按可独立验收的批次渐进落地（编号为建议，可按实际排期调整）：

- **策略目录与边界**：登记策略族清单（键、作用域维度、类型 / schema、默认值、优先级、owner、
  约束、消费者）与四类边界；覆盖协议层 / 准入 / 义务 / 配置 / 授权 / 数据权限 / 例外 / 观测层。
- **统一读取门面**：按策略族返回 `{ value, source, version, readFailed }`；先适配
  `AuthClientPolicyService` 与 Auth 相关 `app_setting` 键，再纳入 contract 静态矩阵投影；
  统一布尔 / 数值 / 枚举解析，消费者只读门面，读失败保持 fail-closed。
- **版本、审计与回滚**：append-only revision（策略键 / 作用域 / before / after / actor /
  reason / mode / effectiveAt / expiresAt / version），支持按策略键的历史、对比与回滚，回滚
  走同一校验与审计，日志脱敏；保留现有乐观锁与自锁保护。
- **simulate / dry-run**：受权限保护的 API 或 CLI，接受草稿策略 + 事实样本 / 矩阵，调用现有
  纯决策函数（`AuthPolicyService` 各决策 / 数据权限解析器）对比新旧结果，输出变更摘要与逐条
  差异；不写库、不改缓存；仿真与真实决策使用同一实现，避免第二套语义。
- **observe / enforce**：为策略族 / 规则提供 `observe | enforce` 状态与到期时间，指标 /
  日志带策略键、版本、决策与 reason；「晋升 enforce」是显式变更并留审计；生产禁止默认
  observe 的 fail-closed 规则继续有效；保留全局 `AUTH_ADMISSION_MODE` 作为紧急兜底。
- **高风险配置与能力矩阵收口**：给 `app.auth.*` 等安全相关键补逐 key schema / 值域 / 默认
  值单源 / 版本 / reason；修复或明确 `APP_SETTING_CHANGED` 跨实例失效（多实例前置）；
  realm / 载体 / 通道 / floor / 安全档位矩阵收为类型化描述符（先只读 / 编译自 contract，
  再评估哪些允许 DB 调整）；override 登记表提供只读视图与到期检查。
- **缓存失效与一致性**：统一 revision / generation 语义与失效事件；单实例下即可工作，多实例
  前按 [Auth 多实例就绪评估清单](../plans/auth-multi-instance-readiness.md) 补齐；读失败不
  缓存、不固化，继续 fail-closed。
- **Admin 与测试门禁**：策略目录、有效值 / 来源、草稿 diff、simulate 结果、历史 / 回滚、到期
  例外视图与独立权限点（visitor 不可见、危险操作带 reason 与自锁）——**Admin UI 编辑放到下一
  批**（2026-12-16 同日后续已落地，见实施状态）；本轮策略字段先通过 seed / 配置生效，不要求
  admin 策略页立即可编辑新字段。补齐 golden 矩阵 / 性质测试（floor 单调收紧、优先级不变量、
  过期例外拒绝、readFailed fail-closed）与真实 PG / Redis 集成、回滚演练。
- 统一决策信封与授权 / 数据权限组合（Phase 1）、外部 PDP 接入（Phase 2）按触发条件后推。

## Decision 3: 外部 PDP 的触发条件与接入分工

仅在以下任一触发条件出现时立项评估外部策略引擎 / PDP（以调研 §3.3 为唯一判据）：

1. 多服务 / 多语言 PEP 需要共享授权决策（NestJS 之外出现网关、微服务、第三方组件）；
2. 出现 ReBAC / 对象级关系查询（资源分享、组织层级、`ListObjects` 反查），六档数据权限 +
   RLS 表达不了；
3. 非开发人员需要持续自助编辑、预览、测试、发布策略（需要完整 PAP）；
4. 策略复杂度 / 规模超过有类型服务可维护范围，策略发布频率与代码发布解耦成为刚需；
5. 跨服务统一控制面与合规要求（标准决策日志、独立审计 / 保留、形式化分析或独立团队运营）；
6. 多租户 / 多产品统一授权，不能共用单一 realm 枚举。

- 上述之外（新增 / 调整 realm、clientType、登录通道、能力矩阵、默认 TTL / 并发 / `require_*`、
  功能开关、观察阈值、保留期、限流 / 风控阈值、单个义务或端点）均走内部策略中心，不触发
  外部 PDP。
- 若触发：内部策略中心继续作为 PAP（目录 / 版本 / 审计 / 配置面），外部引擎只接资源授权 /
  数据查询类 PDP 决策；准入 / 义务 / 安全 floor 默认留在内部，除非有清晰证据迁移收益大于
  成本。接入保持引擎中立：保留 `AuthorizationProvider` 端口与未来统一决策信封（参考
  AuthZEN SARC 形态），采用 shadow / 双读对比、明确失败方向（fail-open / closed）、策略
  发放最终一致窗口与回滚，不把领域语义永久嵌入某家 DSL。
- 选型倾向（触发后）：policy-as-code + ABAC/PBAC 评估 Cerbos / OPA；形式化 / schema 约束
  评估 Cedar；ReBAC 评估 OpenFGA / SpiceDB；跨语言互操作参考 AuthZEN 1.0；不选已归档的
  Oso OSS。选型必须另行 PoC 与评审，不在本 ADR 预先承诺。

## Alternatives considered

- **维持现状：继续用散落的 contract 常量 / TS 分支 / env / `app_setting` 表达策略**。
  短期单点改动看似最快，但每个策略型决策都要跨契约、服务分支、表、seed、UI、测试与文档
  同步，漂移、重复默认值与评审负担持续累积，且没有影响评估与回滚能力。
- **现在引入外部 PDP / 策略引擎（OPA / Cedar / Cerbos / OpenFGA / SpiceDB / Casbin / Oso）**。
  授权表达力强，但需要新增进程 / 服务、策略语言、bundle / 分发、可观测与值班，还要与现有
  realm / floor / RLS / 会话语义做双份映射；单后端、单实例现状下 ROI 低，且不能替代策略
  目录 / 配置中心需求。按触发条件后置。
- **自建通用 DSL / 规则引擎 / 插件系统**。表达力看似更高，但会引入第二套动态求值语义、
  类型安全下降、测试与安全审计复杂度上升；策略族用 TS 类型 + 运行时校验 + 领域纯函数更
  贴合本仓工程形态。
- **把所有 `app_setting` 与站点配置一并塞进策略中心**。会把普通站点展示配置（非安全 / 策略
  域）拖入重流程，增加不必要的 schema / 审批成本；应只收安全 / 策略相关 family。
- **把 `AuthorizationProvider` / `DataScope` 并入登录策略引擎做「万能策略中心」**。会扩大
  认证链的启动与故障面，混淆登录准入与资源授权 / 数据权限的职责边界；保持端口与领域解析器
  独立，仅在未来统一决策信封中组合。
- **把安全 floor / 不变量 / 错误码 owner / KDF 参数做成 DB 可改配置**。会让管理员或误配置
  放宽安全底线；必须由代码 / 契约拥有并保持单调收紧，策略中心只读投影或校验约束。

## Consequences

- 正面：复用现有表、纯函数与端口，增量补齐目录、版本、审计、dry-run、observe-enforce 与
  统一失效，立刻减少新增规则的分支同步成本；安全 floor 留在代码并做单调校验，默认拒绝与
  fail-closed 口径一致；策略中心保持引擎中立，为未来外部 PDP 留端口而不锁定厂商。
- 负面：需要设计策略目录 / revision schema 并梳理现有策略族 owner / 优先级；若范围控制不严
  易膨胀为自研通用引擎或第二真源；策略变更流程与 admin UI 工作量高于单点硬编码；跨实例
  跨实例缓存失效已随 2026-12-17 收口（AU-18 / ADR 0047）通过事件总线 + 重连清缓存 + 有界 TTL 补齐；真正多副本部署仍按 readiness 清单（外部发布运维门禁）。
- 中性：策略中心的 admin 编辑 UI 已覆盖现有 `auth_client_policy` 字段（含 `allowed_login_channels` /
  `require_mfa_setup`）；**2026-12-16 新波次已完成 Policy Center v1 后端 + Admin UI**（`sys_policy_value` /
  `sys_policy_revision` / `sys_policy_mode`、目录 / effective / revision / diff / simulate / rollback、
  observe-enforce 模式记录与审计、admin API 与权限 seed；admin `/system/policy-center` 五 tab /
  FamilyEditor / CodeMirrorMerge diff / simulate / 例外视图已落地，菜单、权限与 zh/en locale seed
  同步补齐）；**2026-12-16 运行期波次已补齐 observe / enforce 决策语义与消费接线**（显式 `observeStrategy`：
  仅五个运行期调参 preview 族可 observe 且只记 `would_apply` / `would_deny`、不应用候选值；安全族 / 不变量 /
  例外 / bootstrap 恒 `enforce-only`；过期 observe 回落 enforce；运行期门面 / 有界指标 / 去重日志 / 2s 缓存本地失效；
  观察评估只读、不自动晋升）；应急 kill switch 仍留在 env；`auth_client_policy` 的既有 CRUD /
  乐观锁 / 审计 / 自锁保护保留并对齐 revision。
- 约束：不新增 `sys_permission`；不把普通站点配置全量纳入；不把安全不变量下放为可放宽配置；
  不做动态代码执行；不让 observe 模式在安全拒绝路径静默 fail-open；策略历史 / 决策日志不得
  泄露密钥 / PII 且必须有保留期与访问控制；外部 PDP 仅在触发条件满足后立项。
- 实施状态（2026-12-16，最终实现记录）：**Policy Center-lite 已落地**（本地分支
  `feat/auth-module-audit` 已本地提交（2026-12-17 收口共 26 个 commit `eb8ee611..b34d55f5`，未 push）；实现批次 `55c65056..cef6ef77`，其后含清理与文档提交，
  详见 git log）：
  - 强类型策略声明集中到 `packages/platform-any/contract/src/auth-policy.ts`（载体能力、静态允许域
    上限、realm 安全下限 / 默认、登录通道策略、注册策略、QR 确认矩阵）；
  - 服务端纯函数 resolver `apps/server/libs/auth/src/modules/admission/auth-policy.resolver.ts`
    统一产出登录入口 / 注册 / QR 确认 / 访问与义务决策，`AuthPolicyService` 委托它；策略读取失败
    仍 fail-closed，策略行只能收窄静态声明上限；
  - `auth_client_policy` 新增 `allowed_login_channels` / `require_mfa_setup`（迁移 179357 / 179358 /
    179359），admin `/system/auth-policy` 已可编辑这两个字段并保留显式 / 继承、乐观锁与审计；
  - 统一公开 `GET /auth/capabilities` 由同一 resolver 的能力视图驱动。
  - **Policy Center v1 后端与 `app_setting` 迁移（2026-12-16 既有新波次已提交本地分支；运行期波次已随 2026-12-17 收口本地提交，26 commits，未 push）**：
    - 新领域模块 `apps/server/libs/auth/src/modules/policy-center/**`；迁移
      `1793610000000-PolicyCenter` 建 `sys_policy_value`（唯一 `policy_key`、jsonb `value`、
      乐观锁 `version`）、`sys_policy_revision`（append-only）、`sys_policy_mode`（observe /
      enforce + 到期）；四类边界 `invariant` / `bounded-tunable` / `time-bound-exception` /
      `bootstrap-kill-switch`，不变量只读（`app.crypto.hkdfInfo` 等）、revision 只追加 + CAS +
      reason / actor + 审计 + rollback 校验。
    - 统一目录 / effective（`{value, source, version, readFailed, mode}`）/ exceptions / revisions /
      diff / simulate / family update / mode / rollback；observe / enforce 模式已持久化、审计、
      到期感知、在 effective / simulate 暴露；**运行期波次已接入 observe 决策分支 / 消费接线**
      （见下方运行期 / 配置波次条目；安全族 enforce-only、preview 族 observe 仅记录不生效，无 fail-open）。
    - Admin API `GET /system/policy-center/{catalog,effective,exceptions,revisions,revisions/:id}`、
      `POST simulate`、`PATCH {app-settings,modes}`、`POST rollback`；权限点
      `system:policy-center:{list,read,update,simulate,rollback}` seed：developer 全授、admin
      `list/read/simulate`、visitor / root 不授；seed 同时落 System catalog 下可见菜单
      `PolicyCenter`（path `policy-center`，component `system/policy-center/index`，title
      `sys.menu.system.policyCenter`）及 `sys_role_menu` 授权：developer 菜单 + 全 5 权限、admin
      菜单 + `list/read/simulate`、visitor/root 不写显式授权；`sys_locale.json` 增加
      `sys.menu.system.policyCenter` 与 `sys.policyCenter.*` zh/en 文案。
    - **Admin UI（2026-12-16 已落地；已随 26 个本地提交提交，未 push）**：`/system/policy-center` 页面（System 菜单
      `PolicyCenter`）含五个 tab —— Catalog & Effective Values（目录 / 有效值 / 来源 / 模式 /
      readFailed 过滤与按边界 / 来源分组）、History & Rollback（revision 列表 / 详情 / 字段 diff +
      CodeMirrorMerge `before/after` 对比 / 回滚 modal）、Modes（observe / enforce + 到期校验）、
      Exceptions（限时例外状态视图）、Simulate（多 section dry-run 编辑器 + 结果表 / 摘要）。
      `FamilyEditor` 按 descriptor schema 驱动表单 + JSON 模式，提交带 CAS `expectedVersion` 与
      `reason`；invariant 与 dedicated-endpoint（如 `auth.client-policy`）行按只读禁用；页面按
      `system:policy-center:{list,read,update,simulate,rollback}` 做权限门控并支持 visitor 只读提示；
      zh/en 文案走 `sys_locale` + 页面 fallback。测试：admin 32 文件 / 287 用例（新增 34 用例 / 3
      文件：`apps/admin/src/api/system/__tests__/policy-center.test.ts`、
      `apps/admin/src/views/system/policy-center/__tests__/{policy-center,messages}.test.ts`）、
      admin typecheck/build、定向 eslint/oxfmt、`lint:seed` 与后端 seed drift specs（16 用例）通过。
    - `app_setting` 迁移：16 个键迁入 `sys_policy_value`（`app.auth.*` 10 个、
      `app.global.{capjs.config,forceQuit.config,ipBlackList,osWhiteList,browserWhiteList}` 5 个、
      `app.functional.role` 1 个并吸收 `app.default.role`）；`app.crypto.hkdfInfo` 退出为代码 /
      契约不变量 `WalnutAdminConstCryptoHKDFInfo`；seed 仅保留 5 个前端键 + `lint:seed` 禁入门禁；
      通用 `/app/setting` create / update 拒绝迁移 / 退役键（40000）并把写委托 Policy Center；
      `APP:SETTING` 缓存投影合并 `sys_policy_value`，角色默认校验共享并保持 epoch / authz 快照
      失效语义。
  - **2026-12-16 运行期 / 配置波次（已随 2026-12-17 收口 26 个本地提交提交，未 push）**：
    - descriptor 显式 `observeStrategy`（`preview` / `enforce-only`，目录版本 `1.1.0`）：仅
      `auth.cleanup.retention` / `auth.observation.thresholds` / `auth.risk.thresholds` /
      `auth.session.runtime` / `auth.event-bus.tunables` 为 preview；`auth.client-policy`、`app.auth.*`、
      `app.global.*`、`app.functional.role`、不变量、限时例外与 bootstrap 开关恒 enforce-only（更新 observe
      被拒 40099；库中遗留 observe 行在 effective / 运行期按 enforce 忽略）。
    - 运行期唯一门面 `PolicyCenterRuntimeService`（`WALNUT_ADMIN_POLICY_RUNTIME`）与纯函数
      `decidePolicyRuntimeValue`：enforce（含过期 observe 回落 enforce）才应用候选值；observe 返回基线并记录
      `would_apply` / `would_deny`；读取失败 / 非法 / 未知键回退基准；有界指标
      `walnut_auth_policy_runtime_decisions_total{policy_key,version,mode,decision,reason}` 与去重日志
      `[PolicyCenterRuntime]`（不含值 / PII / 密钥）；2s 进程内缓存，本地值 / mode / rollback 写入立即失效。
    - 五族消费接线：cleanup（refresh purge / legacy 报告 / 孤儿会话 / `sys_log_auth` purge / client policy
      audit）、risk（`SecurityRiskConfigService.resolveThresholds()` + 风险服务）、observation（只读评估
      `evaluateObservationWindow` + `PolicyCenterObservationService`，不自动晋升；simulate 支持 `observation`
      事实样本）、session runtime（reuse grace / device trust）、event-bus tunables（事件总线 / socket reconcile）。
    - legacy 清理：`app_setting` 迁移键回读移除（`APP:SETTING` 投影只来自 Policy Center，旧行忽略）、
      `OtpSettingService.getAdminSignupEnabled` 删除；旧库遗留行物理清理为可选运维动作。
    - 修复：`PolicyCenterService` defaultRole 校验 DI（具体 `SysRoleRepoService` + `@Inject` + module import，
      update / rollback / setting 委托共享 40000 判据）；migration 179349 重放限定 `app:miniapp`（不碰
      `admin:miniapp`、不覆盖 179350 归一、重放 no-op）；revisions 分页 / UUID 校验受控 40099 / 40002（不再 50000）。
    - 测试：真实后端集成 / server-e2e 扩面（`opaque-boundary`、`miniapp-cap-advanced`、`policy-center-api`、
      `policy-center-app-setting`、`policy-runtime-api`、`policy-runtime-session`、`policy-runtime-consumers`、
      `seed-policy-setting-boundary`、`auth-wave-migrations`、`auth-miniapp-policy-state`、
      `miniapp-policy-center.server-e2e`、`policy-runtime-e2e.server-e2e`；真实子进程 + 真实 HTTP/PG/Redis）；
      首批发现 3 个缺陷并已修复，原 `it.fails` 转正。
    - **2026-12-17 收口追记**：多实例跨进程缓存失效已闭环——`auth.policy.changed` 事件清除各实例
      `PolicyCenterRuntimeCache`（2s TTL + 重连清空），`AuthClientPolicyService` 监听
      `auth.client_policy.changed` / `auth.policy.changed` 并挂重连清空；`app.setting.changed`
      跨实例失效 `APP:SETTING` memo（60s TTL 兜底）。fresh-seed 缓存投影修复：迁移键默认值完整投影
      到 `APP:SETTING`（16 键，未读失败时保留 `failClosedValue`），旧 `app_setting` 迁移键行不参与
      投影，修复 fresh seed 登录页通道全关 / `JSON.parse(undefined)`；Catalog 筛选后表格陈旧由
      `PolicyCatalogGroups` render-key 组件 + jsdom 回归测试修复；新增只读观察评估 CLI
      `auth:observation:report`（不写库、不自动晋升）与 `deploy/monitoring/` 抓取 / 告警 / 看板
      基线。多副本部署与 30 天生产观察仍是外部发布运维门禁（见
      [ADR 0047](./0047-auth-multi-instance-readiness-shared-state.md) 与
      [Auth 多实例就绪评估清单](../plans/auth-multi-instance-readiness.md)）。
      **剩余**：旧库遗留 `app_setting` 行物理清理（可选运维）；OpenAPI / schema / auth manifest
      已刷新、双跑一致并随 26 个本地提交提交（未 push）；外部 PDP 不引入。
  - 多实例工程前置与发布边界见 [ADR 0047](./0047-auth-multi-instance-readiness-shared-state.md) 与
    [Auth 多实例就绪评估清单](../plans/auth-multi-instance-readiness.md)。
  - 计划与交接：见 [app_setting ↔ Policy Center 配置迁移计划](../plans/auth-config-policy-center-migration-plan.md)
    （已登记 sidebar / plans index）与 [后端 env / config 治理专项计划](../plans/backend-env-config-governance-plan.md)。

## Related

- [Auth 策略引擎与策略中心调研评估（2026-12-16）](../industry-research/auth-policy-engine-research-2026-12-16.md)
  — 现状盘点、行业对照、Phase 0 建议与外部 PDP 触发条件
- [Auth realm 隔离与能力矩阵统一设计](../plans/auth-realm-capability-unification-plan.md)
- [ADR 0043 Auth realm 隔离与能力矩阵统一](./0043-auth-realm-capability-unification-and-unified-opaque.md)
- [ADR 0044 原生 / 桌面端 CAP 策略与小程序 WXWebAssembly 过渡门禁](./0044-native-cap-strategy-and-miniapp-wxwebassembly-gate.md)
- [Auth R2 授权与策略管理计划](../plans/auth-r2-policy-management-plan.md)
- [Auth 多实例就绪评估清单](../plans/auth-multi-instance-readiness.md)
- [权限与安全总览](../backend/permissions/index.md) ｜
  [授权](../backend/permissions/authorization.md) ｜
  [审计与指标](../backend/permissions/audit-metrics.md)
- [ADR 0027 数据权限行级设计](./0027-data-scope-row-level-six-tier-and-rls.md) ｜
  [ADR 0022 后端领域 lib 分层与组合根](./0022-backend-lib-layering-and-composition-roots.md)
