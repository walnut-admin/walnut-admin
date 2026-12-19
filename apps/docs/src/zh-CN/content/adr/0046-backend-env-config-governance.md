# ADR-0046: 后端 env / config 治理——单一注册表、四类分类与禁止裸读 `process.env`

**Date:** 2026-12-16
**Status:** Accepted

## Context

后端环境变量持续膨胀：部署连接、密钥 / 凭据、OAuth / 微信 / WebAuthn、邮件、OSS、Socket、JWT /
加密根、指标与准入 kill switch 之外，还混入了运行期可调策略、历史开关与兼容兜底：

- `AUTH_REALM_ENFORCE` / `AUTH_CLIENT_ENFORCE` / `AUTH_ADMISSION_OBLIGATIONS` 等旧开关在代码与模板中
  留下多份历史口径；
- `AUTH_CLIENT_*`（并发 / 顶号 / 替换范围 / require_*）与 `AUTH_DEFAULT_ABSOLUTE_TTL_*` 与
  `auth_client_policy` 行及 contract 默认重复，存在 env 兜底层与策略行双真源；
- `AUTH_RT_REUSE_GRACE_SECONDS`、`AUTH_DEVICE_TRUST_DAYS` 等稳定默认值被当作公开 env；
- `app_setting` 的迁移键（通道开关、CAP、会话安全、角色模式）与 env、代码常量之间存在重复默认值；
- validation schema、`process.d.ts`、三份 `env-encrypted/.env.*` 模板、运行时读取点之间缺少机械对账，
  新增 / 删除 env 容易漂移；生产源码中的裸 `process.env` 读取也缺少边界。

2026-12-16 所有者要求把后端 env 收口并纳入专项治理（「大写环境变量有点多有点乱，值得开专项优化；
现在 env 里有没有哪些可以嵌入代码当中或者新做的策略中心的？」）。完整分类清单、迁移批次与交接
细节见 [后端 env / config 治理专项计划](../plans/backend-env-config-governance-plan.md)；同时进行的
Policy Center 演进见 [ADR 0045](./0045-internal-typed-policy-center-evolution.md)，配置键迁移见
[app_setting ↔ Policy Center 配置迁移计划](../plans/auth-config-policy-center-migration-plan.md)。

## Decision 1: 以单一 env 注册表登记分类、生命周期与消费者

- `apps/server/libs/config/src/env-registry.ts` 是后端 env 元数据的唯一真源，导出
  `ENV_REGISTRY` / `ENV_ENTRY_BY_NAME` / `RETIRED_ENV_REGISTRY`；每条登记包含 `name`、`group`、
  `type`、`secret`、`required`、`lifecycle`、`classification`、`template`、`inValidation`、
  `inProcessDts`、非密钥 `default`、`owner`、`consumers`、`description` 与可选 `policyFamily`。
- 按压力面分四类：
  - **A keep-env**：部署 / 密钥 / 外部提供方 / bootstrap / 应急 kill switch / 测试夹具，必须保留
    进程级配置面；
  - **B embed-default**：默认值已在代码 / contract / 常量，不再作为公开 env；
  - **C policy-center**：运行期可调但需要 schema、范围、版本、审计与生效模式的策略，迁入 Policy
    Center 有界策略族；迁移完成前仅保留内部过渡读取并在注册表标记 `policyFamily`；
  - **D remove**：废弃 / 与策略重复 / 重命名重复项，从代码 / schema / 模板移除，名字只留在
    `RETIRED_ENV_REGISTRY` 账本（replacement / reason / removedAt）供门禁核对。
- 生命周期区分 `validated`、`process-only`、`internal`、`runtime-provided`、`bootstrap`、`test-only`；
  密钥 / 凭据（`secret=true`）禁止登记默认值，诊断只允许暴露名称 / 存在性 / 指纹，不得回显值。

## Decision 2: schema、类型声明、模板与运行时读取机械对账

- `libs/config/src/__tests__/env-registry.spec.ts` 强制：registry ↔ `validation.ts` 的
  `EnvironmentVariables` ↔ `process.d.ts` 双向全等；`template=required` 的部署键必须出现在三份
  `env-encrypted/.env.*` 模板，生产专属键只在生产模板，模板不得出现未知 / retired / internal /
  test 键；源码中的 `process.env` 字面量读取必须已登记且不得读 retired / 未登记键。
- `apps/server/apps/api/test/architecture/env-access.drift.spec.ts` 禁止 allowlist 之外的裸
  `process.env`（详见 Decision 3），allowlist 条目必须仍真实存在并仍有读取，防止白名单腐烂；新的
  parity / drift 规格与既有 `process-env.drift.spec.ts`、`auth-cleanup.drift.spec.ts` 互补。
- 模板由 dotenvx 加密；删除废弃键只删 key 行 / 注释，不改其它密文与 `DOTENV_PUBLIC_KEY_*`。
  必填部署键由模板门禁强制；可选键允许只在模板注释 / 计划登记，不要求补密文。

## Decision 3: 禁止 allowlist 外裸读 `process.env`，运行时读取走受控访问器

- 生产源码只允许三处保留裸 `process.env`：配置层 `libs/config/src/**`、低层访问器
  `libs/const/src/app/env.ts`（`getProcessEnv()`）、TypeORM migration CLI
  `apps/cli/src/data-source.cli.ts`；其余运行时读取（cleanup、event-bus、cache、schedule /
  bootstrap 开关、swagger、CLI 维护 / openapi 入口等）统一改用 `getProcessEnv()` 或
  `ConfigService`。
- 禁止为兼容旧名在运行时保留第二套解析分支；被移除的 env 按未知键忽略，不回退到旧解析。
- 新增 env 必须按「registry → validation → process.d.ts → 模板（required 时，由密钥所有者加密）→
  消费者改用访问器 → 门禁」流程；废弃 env 按「移除消费者 → 移除 schema / 类型 → 删除模板 key 行 →
  断言遗留 env 被忽略 → 记入 retired 账本」流程。

## Decision 4: 与 Policy Center / `app_setting` 的边界

- **留在 env**：部署与基础设施连接、密钥 / 凭据 / 加密根、外部提供方基址（含
  `AUTH_PASSWORD_BREACH_API_BASE`）、bootstrap 与启动闸（`AUTH_ADMISSION_MODE` /
  `AUTH_ALLOW_OBSERVE_IN_PROD` / 覆盖清单）、应急回滚开关（如 `AUTH_EVENT_BUS_ENABLED`）与测试夹具；
  **不把密钥、数据库连接、外部供应商凭据、`AUTH_ADMISSION_*` 或内部 runner 开关搬进 Policy Center。**
- **迁入 Policy Center（C 类）**：`auth.client-policy`、`auth.cleanup.retention`、`auth.observation.thresholds`、
  `auth.risk.thresholds`、`auth.session.runtime`、`auth.event-bus.tunables` 均已登记并接消费；其中仅五个运行期
  调参族（cleanup / observation / risk / session / event-bus）为 `preview`（observe 只记录不生效、enforce 应用），
  安全族 / 不变量 / 例外 / bootstrap 恒 `enforce-only`；消费者只读统一 effective 门面 / `PolicyCenterRuntimeService`，
  读失败回落代码默认（fail-closed / 不静默放宽）。
- **嵌入代码 / 契约常量（B 类）**：移除 `AUTH_CLIENT_*` 与 `AUTH_DEFAULT_ABSOLUTE_TTL_*` 的公开 env
  兜底层，client policy 优先级为「策略行 > contract / Policy Center 默认」；绝对 TTL 默认从
  `@walnut/contract` 的 `REALM_POLICY` / 默认值派生；`AUTH_RT_REUSE_GRACE_SECONDS_DEFAULT = 10`、
  `AUTH_DEVICE_TRUST_DAYS_DEFAULT = 30`、cleanup 默认值（RT 7 天 / 日志 180 天 / dry-run false）落
  `libs/const` 常量作为 fail-closed 基准。
- **移除（D 类）**：`AUTH_REALM_ENFORCE` / `AUTH_CLIENT_ENFORCE` / `AUTH_ADMISSION_OBLIGATIONS` 已从
  代码 / schema / 模板 / 测试彻底移除（`main.ts` 不再输出遗留 warn）；`AUTH_CLIENT_*` / 默认 TTL env
  与 `client-policy.env.ts` 已删除；cleanup 三过渡 env、event-bus 两调参 env 与 `AUTH_EVENT_BUS_CHANNEL` /
  `INSTANCE_ID` / `APP_INSTANCE_ROLE` 已在 Phase 1–2 退役并进入 `RETIRED_ENV_REGISTRY`。
- **过渡期交接（已完成）**：cleanup 三个内部过渡 env 已随 `auth.cleanup.retention` 接线下线；event-bus /
  会话运行期调参 env 已随 `auth.event-bus.tunables` / `auth.session.runtime` 接线下线；通道由
  `APP_CACHE_PREFIX` 派生、实例标识自动生成、角色按进程入口派生并在启动摘要打印；`AUTH_EVENT_BUS_ENABLED`
  保留为应急回滚 env。

## Alternatives considered

- **保持现状：继续在散落的 `auth.config.ts` / `client-policy.env.ts` / `config` 校验里手写 env 与
  默认值**。短期改动少，但 schema、类型声明、模板与消费者会继续漂移，废弃开关与兜底层无法机械
  识别，密钥暴露面与误配置风险持续累积。
- **把所有运行期可调值（包括密钥、准入 kill switch）都迁入 Policy Center**。会让安全不变量与
  应急开关依赖 DB / 启动后的策略读取，故障时失去启动兜底并扩大误配置影响面；Policy Center 只收
  bounded tunable，不变量 / 密钥 / 启动闸 / 应急开关留在代码 / env。
- **保留 env 兜底层并继续以 env 调参为主**。会与策略行 / contract / `app_setting` 形成多份默认值，
  与「策略行 > contract 默认」的统一读取目标冲突；因此移除 `AUTH_CLIENT_*` / 默认 TTL env 与
  `client-policy.env.ts`，遗留 env 静默忽略而不回退。
- **暂不引入注册表，只靠代码评审与文档清单**。文档清单与常量会腐烂且没有被门禁校验；选择把
  分类 / 生命周期 / 模板期望登记为类型化 registry，并由测试与架构 drift spec 机械对账。

## Consequences

- 正面：后端 env 的分类、生命周期、模板落点与退役历史有单一真源；validation / `process.d.ts` /
  模板 / 运行时读取的漂移由测试拦截；密钥条目无默认值、诊断不泄露值；运行时 `process.env` 读取面
  收窄到明确 allowlist；与 Policy Center / `app_setting` 的边界清晰，减少重复默认值与旧开关。
- 负面：新增 / 删除 env 的流程更重（需同步 registry、schema、类型与模板）；历史部署 env 中的
  废弃键不再生效（依赖旧 env 调参的部署需把值迁到策略行 / 代码默认后重新部署）；运行期调参改由 Policy Center
  preview 族承载，运维需理解 observe（只预览）/ enforce（生效）/ 过期 observe 回落 enforce 语义，并查看运行期指标
  与日志；多实例跨实例缓存失效已随 2026-12-17 收口波次接入事件总线（见
  [ADR 0047](./0047-auth-multi-instance-readiness-shared-state.md)），实际多副本部署与演练仍属发布运维门禁。
- 中性：当前部署默认行为不变（reuse grace 10 秒、device trust 30 天、cleanup 7d / 180d / dry-run
  false、绝对 TTL admin 7 天 / app 30 天）；未知 env 不报错；`env-encrypted/` 密文值本次不改，
  只删除废弃 key 行；业务 config 继续由 `ConfigService` 消费。
- 约束：禁止新增 `WALNUT_ADMIN_*` 公开 env（进程级内部旗标仅脚本注入）；禁止重复 / 同义 env；
  密钥轮换只改部署密钥 / `env-local` 密文，不在日志 / 文档 / 错误信息打印值；模板校验只读 key 名 /
  是否加密，不读取或输出 `env-local/` 与 `.env.keys` 内容。
- 实施状态（2026-12-16 运行期 / 配置波次；已随 2026-12-17 收口 26 个本地提交提交，未 push）：
  - **Phase 0**：新增 `env-registry.ts` 与 `env-registry.spec.ts` / `env-access.drift.spec.ts`；删除旧
    `AUTH_REALM_ENFORCE` / `AUTH_CLIENT_ENFORCE` / `AUTH_ADMISSION_OBLIGATIONS` 与模板 key / 注释；删除
    `client-policy.env.ts` 及 `AUTH_CLIENT_*` / `AUTH_DEFAULT_ABSOLUTE_TTL_*` env 兜底，内嵌 reuse grace /
    device trust 默认值；运行时裸读迁到 `getProcessEnv()`；三份模板仅删除废弃 key 行，密文不变。
  - **Phase 1（已交付）**：cleanup 三内部过渡 env（`AUTH_RT_RETENTION_DAYS` / `AUTH_LOG_RETENTION_DAYS` /
    `AUTH_CLEANUP_DRY_RUN`）退役并进 retired 账本；refresh purge / legacy 报告 / 孤儿会话 / `sys_log_auth`
    purge / client policy audit 统一经 `resolveAuthCleanupConfigWithPolicy` 读 `auth.cleanup.retention`
    （preview 族：observe 不生效、enforce 应用、失败回落代码默认 7d / 180d / false）。
  - **Phase 2（已交付）**：`auth.event-bus.tunables` / `auth.session.runtime` 登记并接线；`AUTH_EVENT_BUS_PUBLISH_TIMEOUT_MS` /
    `AUTH_SOCKET_RECONCILE_INTERVAL_MS` / `AUTH_EVENT_BUS_CHANNEL` / `INSTANCE_ID` / `APP_INSTANCE_ROLE` 退役；
    通道由 `APP_CACHE_PREFIX` 派生、实例标识 `HOSTNAME` / `os.hostname()` / `randomUUID()` 自动生成、角色按进程入口
    `api` / `worker` / `cli` 派生，启动摘要 `[AuthConfig]` 打印计算身份；`AUTH_EVENT_BUS_ENABLED` 保留为唯一应急 env。
  - **当前快照**：`env-registry.ts` 91 条活跃（79 validated + 1 process-only + 1 internal + 2 runtime-provided +
    2 bootstrap + 6 test-only）+ 24 条 retired，以文件为准。
  - **Phase 3（可选 / 剩余）**：模板可选键补密文仍待密钥所有者；文档同步已随本批完成
    [后端 env / config 治理专项计划](../plans/backend-env-config-governance-plan.md) 与
    [app_setting ↔ Policy Center 配置迁移计划](../plans/auth-config-policy-center-migration-plan.md)；
    registry 生成文档表为可选后续。**2026-12-17 收口追记**：env 治理无未关闭工程台账项；
    可选键补密文属于密钥所有者 / 部署运维待办；`APP_CORS_ALLOW_ORIGINS` 等手工验证环境覆盖口径
    已补入 [三端闭环验证手册](../monorepo/three-end-closed-loop-verification.md)。

## Related

- [后端 env / config 治理专项计划（2026-12-16）](../plans/backend-env-config-governance-plan.md)
  — 完整分类、目标策略族、迁移批次、门禁与交接清单
- [app_setting ↔ Policy Center 配置迁移与优化计划](../plans/auth-config-policy-center-migration-plan.md)
  — 配置键迁移、缓存投影与清理交接
- [ADR 0045 内部有类型策略 / 能力中心演进](./0045-internal-typed-policy-center-evolution.md) — C 类
  策略族的目录 / 版本 / 审计 / 模式边界；外部 PDP 后置
- [ADR 0043 Auth realm 隔离与能力矩阵统一](./0043-auth-realm-capability-unification-and-unified-opaque.md)
- [ADR 0003 共享包不做环境变量默认值](./0003-no-env-defaults.md)
- [ADR 0012 前后端工具链分歧](./0012-toolchain-divergence.md)（env 加载与校验）
- [环境变量加密管理](../monorepo/env-management.md) ｜ [环境配置](../backend/configuration.md) ｜
  [认证运维 Runbook](../backend/permissions/runbook.md)
