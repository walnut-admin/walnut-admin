# Auth R2 授权与策略管理实施计划

> **状态**：已完成批次 A / B（工作区；2026-12-13 更新；**2026-12-16 注**：admin 策略 / 会话 / MFA UI 已由 2026-12-15 夜间审计补齐，见 CL-01 / CL-02 / CL-03 与 [实施报告](../reports/auth-module-audit-2026-12-15-implementation.md)；**2026-12-17 遗留全部关闭**：R2-1..18 已实现 / 已关闭 / 已被取代 / 正式 won't-do，含 R2-6..12 的 realm 级失效、floor / 读腿语义、`ClientTypeList`、读端点 realm 门与测试补齐；见 [台账](./auth-module-audit-2026-12-15-ledger.md) §2）· 立项 2026-12-11 · 基线 HEAD `fcbf6e3b`。后端 CRUD + 契约 + 审计、权限匹配器下沉、执行级矩阵、数据权限边界与 RLS 补强均已落地；**admin 策略配置页 `/system/auth-policy` 已接线（工作区）**。
> **定位**：把 [Auth 路线图](../roadmap/auth.md) 的 R2「授权与策略管理」拆成可执行批次、文件级改动与机械验收判据，供实施 Agent 直接照做。批次口径与历史偏差以 [多端认证与权限升级计划](./auth-multi-client-upgrade-plan.md) 为真源，现状证据以 [认证与权限复审](../review/backend/auth-audit-2026-12-11.md) 与代码为准；执行留痕追加到 [夜间任务留痕](./overnight-worklog.md)。
> **读者**：实施 Agent（按批执行）+ 主对话（调度与核验）+ 次日所有者（读遗留）。
> **用户已拍板**：立项时本轮先做「后端 CRUD + 契约 + 集成测试」，admin UI 下轮（**后续已由 2026-12-15 审计补齐**）；ROI 高 / 中高 / 中都要覆盖。
> **2026-12-16 状态注**：下文 §1.3「不做 admin 策略管理页面」与正文中的「admin UI 未做」均属立项时范围记录，保留不改写；当前事实是 AuthPolicy 可见菜单已挂在 System 下（`/system/auth-policy`，组件 `system/auth-policy/index`），策略 CRUD / 会话管理 / MFA 管理 UI 已落地，后端/前端行为以代码与 [遗留台账](./auth-module-audit-2026-12-15-ledger.md) 为准。
> **一句话目标**：让端级登录策略从「只能改库」变成「有契约、有权限、有审计、有乐观锁、可回滚」的后端配置面，同时把权限执行矩阵与数据权限边界从「静态覆盖门禁」推进到「真实执行级拒绝」。

## 1. 状态、基线、依赖与范围

### 1.1 基线

- `auth_client_policy` 已存在：计划写作时每 `client_type` 一行、`client_type` 单列唯一、无 `realm` 列（realm 由 contract 映射推导）；**后续 K7b / 迁移 179355 已恢复 `realm` 列并把唯一键改为 `(realm, client_type)`**。`AuthClientPolicyService` 的读取顺序是「进程内缓存 60s → DB 行 → 内置默认 + env」，表/查询失败不阻断登录。
- 迁移 `1793470000000-AuthDataCanon.ts` 已把内置策略按 `client_type` 播种；种子行的配置字段**全是非空值**，因此 `AUTH_CLIENT_MAX_SESSIONS` / `AUTH_CLIENT_ON_NEW_LOGIN` / `AUTH_CLIENT_REPLACE_SCOPE` 在「表里有行」的部署里**永远不生效**；`absolute_ttl_seconds` 是唯一可为 NULL 的字段（NULL = 按 env / 内置默认）。
- `auth_client_policy` 目前**没有写 API / service**：运营改策略只能改库；没有 `version`，没有 who/what/why 审计，没有写后缓存失效。
- 授权侧已有 `AuthorizationProvider` 端口与 `PermissionMatcher`（精确 + 授予侧通配 + AND/OR/`orRole` + `*` 仅 root）；`permission.guard` 只依赖端口。`orRole` 纯函数已实现但**没有生产调用方**。
- admin 的 `hasPermission` 仍是精确 `includes`（`apps/admin/src/store/modules/user/user-permission.ts`），与服务端通配符语义不一致。
- `authorization-matrix` 扫描器已能把 `@HasPermission` handler 生成 HTTP 用例，但 API 执行范围只到 `auth + system`；扫描器的 `scope` 是路径判据，且**没有排除 `@JwtFree` / `@JwtOptional` / `@Sse`**。
- 数据权限：`DataScopeService` 已按用户 realm 过滤角色；`assertUserInScope` 已有目标保护与部门天花板。设备反查（`current-active-user` / `history-users`）与 `deleted.recover` 等按 id 操作目前只有角色/权限门，**没有按目标用户/快照做 scope 判定**。
- RLS 运行时已有真实 PG 用例（`walnut_app` 非 superuser/非 bypassrls/非表 owner、FORCE RLS、anonymous fail-closed）；本批只补事务边界、策略表豁免与边界端点用例，不重写既有 RLS 机制。
- OpenAPI 的 `x-walnut-permission` / `x-walnut-role` / `x-walnut-guards` 已由 `swagger.document.ts` 的 `applySwaggerBearerAuth` 自动注入；本批**不新增机制**，只保证新端点被同一扫描面覆盖。
- 独立审计点名的 `W-26`（策略无 CRUD/UI、env 兜底失效）与 `W-27`（reuse 跨端、会话列表过期行、legacy sid）中，本计划只认领与策略/授权/数据权限边界直接相关的部分；RT/会话生命周期不在本批。

### 1.2 依赖

| 依赖                                         | 用途                                                   | 缺失时的处理                                                                  |
| -------------------------------------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------- |
| PostgreSQL + Redis（本地 dev 栈）            | 策略 CRUD、审计、缓存失效、RLS 与 API/integration 用例 | 按测试夹具文档起栈；缺失时该批验收判「未通过」，不得只跑单测充数              |
| `apps/server/env-local/`（`pnpm setup-env`） | server 的 ConfigModule 与集成测试                      | 不从仓库根跑后端；按 `apps/server/AGENTS.md` 在 `apps/server/` 下执行         |
| 隔离测试库 + Redis 租约                      | `test:integration` 与 API spec                         | 复用现有 `createIntegrationApp` / 账号矩阵夹具；禁止 `FLUSHDB`                |
| 现有 `auth_client_policy` 表与 `179347` 种子 | 策略行、parity 真源                                    | 迁移顺序见 §7.2；不新建第二张策略表                                           |
| `@walnut/contract` 快照测试                  | 路由 / 权限码 / 响应码 / 校验常量的跨端真源            | 契约改动必须显式更新快照并在留痕写偏差                                        |
| 并行 Agent 的工作区改动                      | 同一文件的冲突面                                       | 实施前先核对 `git status`；本计划涉及的文件若已被并行修改，先 rebase/对齐再动 |

### 1.3 范围

**做**（ROI 高 / 中高 / 中）：

1. `auth_client_policy` 的后端管理面：列表、详情、更新（含 upsert）、启停、乐观锁、审计、缓存失效、权限点与 seed。
2. env 兜底与 DB 行优先级固定：行值 > env > D5/内置默认；NULL = 继承；非法值运行时回落 + 启动校验/日志打印最终生效值。
3. 权限目录与执行级矩阵：保持 `sys_menu.permission` 为权限码真源；admin `hasPermission` 与服务端同语义；生成式矩阵从 `auth + system` 扩到 app-domain / app / techniques 等剩余 handler（分批，带豁免登记）。
4. 数据权限边界：设备反查/by-id 操作、`deleted.recover` / `deleted.deleteMany` 补 scope/角色；RLS 运行时补事务边界与策略表豁免验证；realm-aware data scope。
5. Provider 扩展：`getDataScope` 的真实消费方；ABAC / OpenFGA 只保留端口与触发条件，不实现引擎。

**不做**（登记，不在本轮）：

- admin 策略管理页面 / 表单 / API 函数；本轮只交付契约、OpenAPI 与生成物，UI 下轮接。
- 真实 miniapp / mobile 登录与端侧安全存储（路线图 R5 / P1-8）。
- 多实例事件总线、跨实例策略缓存失效、Prometheus 端点（R3）。
- 独立 `sys_permission` / `sys_role_permission` 表（D4 默认不建）。
- ABAC / OpenFGA / Casbin / 外部 IdP 引擎实现；只登记触发条件。
- RT 生命周期、reuse detection 跨端撤销、会话列表过期行、legacy `session_id=NULL`（W-27，另批）。
- JWT key ring / `kid`、CSRF double-submit（R1 计划）。

### 1.4 口径

- **单一真源**：`clientType` / `realm` 映射、策略默认值、路由、权限码、校验常量只在 `@walnut/contract`；`sys_menu.permission` 仍是权限码唯一载体；`auth_client_policy` 行是运行时策略唯一配置载体。
- **默认拒绝 + 可观察**：新增权限门先保证 least-privilege actor 被拒；新增写路径先保证审计与启动诊断可见。
- **不改 Guard 顺序**：不新增全局 `APP_GUARD`；`permission.guard` 仍只依赖 `WALNUT_ADMIN_AUTHORIZATION_PROVIDER`。
- **不写会腐烂的计数**：本文用「判据 + 真源路径 + 扫描器输出」表达范围，不写端点/用例/handler 数量。

## 2. 结论先行（实施前必须知道的事）

1. **env 兜底不是「优先级」而是「缺行兜底」**：`fromDefaults` 只在 `row === null` 时读 env；只要 `179347` 的种子行存在，`AUTH_CLIENT_MAX_SESSIONS` 等就永远不生效。要真正兑现「行值 > env > 默认」，必须让「未显式配置」在 DB 里可表达 —— 推荐把配置列改为可空，`NULL` = 继承 env/默认（见 D-3）。
2. **`absolute_ttl_seconds` 的 NULL 语义已经存在**：它是唯一「NULL = 继承」的字段；本批把同一语义推广到其余配置列，而不是新造一套「是否继承」布尔列。
3. **`clientType` 是闭集，策略 CRUD 不应有 create/delete**：合法的端只有 contract 的 `ClientTypeList`；`POST` 新端 / `DELETE` 端会让「端枚举」出现第二真源。`PATCH` 对缺行执行 upsert，就是「create」；「delete」等价于把字段置 NULL（继承），不需要物理删行。
4. **策略写路径的安全风险高于普通配置**：关闭 `require_device` / `require_sign` 等于降级安全链，关闭 `status` 等于停用整端。权限点必须独立于 `app:setting:update`；写路径必须有 reason、审计、乐观锁，并对「停用当前端 / 停用全部 admin 端」做自锁保护。
5. **visitor 的只读后缀白名单会放行 `:list` / `:read`**：策略列表/详情如果不挂 `@WalnutAdminDecoratorVisitorDeny()`，visitor 可以读到全局安全配置。所有策略端点必须显式 deny visitor。
6. **admin 的 `hasPermission` 与服务端不是一套语义**：服务端支持授予侧 `system:user:*` / `art.*`，admin 仍精确匹配；本批把纯函数下沉 contract，admin 复用同一实现，避免第二套匹配器。
7. **生成式矩阵的扫描面有牙，但执行面没跟上**：`authorization-matrix.scan.ts` 已扫 `apps/api/src` + `libs`，但 API spec 只执行 `scope === 'auth-system'`；扩面时必须先排除公开端（`@JwtFree`/`@JwtOptional`）与 SSE，否则会出现「公开端点被要求 40105」的假红。
8. **`getDataScope` 端口目前没有生产消费方**：`ALSRequestInterceptor` 直接注入 `DataScopeService`；把描述符解析改走端口，才能兑现「未来换 ABAC/OpenFGA 不改 Guard」的承诺。

## 3. 批次总览

| 批次   | 主题           | 包含                                                                                                                       | ROI            | 可独立验收                                       | 依赖                                                                    |
| ------ | -------------- | -------------------------------------------------------------------------------------------------------------------------- | -------------- | ------------------------------------------------ | ----------------------------------------------------------------------- |
| 批次 A | **策略可运营** | 契约 + 迁移 + 运行时解析（NULL/env/来源/启动日志）+ 管理 service/controller/DTO + 权限 seed + 审计 + 乐观锁 + 缓存失效     | 高             | 是（策略 API 闭环 + 单测 + 集成）                | 无（只依赖现有表与契约）                                                |
| 批次 B | **授权面收口** | 权限匹配器下沉 contract + admin 通配 + 生成式矩阵扩面 + 设备/deleted 数据权限边界 + RLS 运行时补强 + `getDataScope` 消费方 | 高 / 中高 / 中 | 是（B1/B2 与 B3/B4/B5 文件面基本不交叉，可并行） | B1 依赖 A 的契约；B2 依赖 A 的策略 controller 进入扫描面；B3/B4/B5 独立 |

**建议执行顺序**：A1 → A2 → A3 → A4 → A5 → A6 → A7；然后 B1 ∥ B2（B2 等 A4 的 controller 落地）→ B3 ∥ B4 ∥ B5 → B6 门禁。每批至少一个独立 commit；B1 与 B2 都动 `packages/platform-any/contract` 时串行提交，避免快照冲突。

## 4. 批次 A：策略可运营（后端 CRUD + 契约 + 集成）

### 4.1 A1 契约与错误码

**路由**（`packages/platform-any/contract/src/routes.ts`）：

- `SystemRoutes.AUTH_POLICY = '/system/auth/policy'`（controller 前缀）。
- 方法路由用相对字面量：`''`、`:clientType`、`:clientType/status`；不新增第二套「完整路径」常量。

**权限码**（`packages/platform-any/contract/src/permissions.ts`）：

- `SystemPermissions.AUTH.POLICY.LIST = 'system:auth:policy:list'`
- `SystemPermissions.AUTH.POLICY.READ = 'system:auth:policy:read'`
- `SystemPermissions.AUTH.POLICY.UPDATE = 'system:auth:policy:update'`

推荐理由：策略是系统级安全配置，不是站点业务设置；独立权限点避免「能改站点设置就能关设备/签名」的越权面。**不复用** `app:setting:update`。

**校验常量**（`packages/platform-any/contract/src/validation.ts`）：

- `CLIENT_POLICY_MAX_SESSIONS_MIN = 1`
- `CLIENT_POLICY_MAX_SESSIONS_MAX = 100`
- `CLIENT_POLICY_MIN_ABSOLUTE_TTL_SECONDS = 60`
- `CLIENT_POLICY_MAX_ABSOLUTE_TTL_SECONDS = 365 * 24 * 60 * 60`
- `CLIENT_POLICY_REASON_MIN_LENGTH = 4`
- `CLIENT_POLICY_REASON_MAX_LENGTH = 200`

**类型与纯函数**（`packages/platform-any/contract/src/client.ts`）：

- `IWalnutAdminClientPolicySource = 'row' | 'env' | 'default' | 'invalid'`
- `IWalnutAdminClientPolicyFieldSources`（每个配置字段一个 source；`status` 也在内）
- `IWalnutAdminClientPolicyAdminView`：`clientType` / `realm` / 每个配置字段的**生效值** / `absoluteTtlSeconds`（生效值，number）/ `status` / `version` / `updatedAt` / `sources`
- 不把 `version` / `updatedAt` / `sources` 塞进运行时 `IWalnutAdminClientPolicy`；运行时类型保持轻量，管理视图是独立 wire 形状。

**错误码**（`packages/platform-any/contract/src/response-code.ts`）：

- 新增 `BAD_REQUEST_DATA_STALE: 40003`（乐观锁版本不一致 / 并发写冲突）。
- 与 `40000` 区分：客户端可据此提示「配置已被他人修改，请刷新后重试」，而不是把它当普通参数错误。

**导出与快照**：

- `packages/platform-any/contract/src/index.ts` 选择性导出新增常量/类型/纯函数。
- `packages/platform-any/contract/src/index.test.ts` 的公开面/权限码/路由/响应码/校验常量快照按预期更新（快照 diff 是显式决策，不是噪音）。
- **提交边界**：新权限码/新路由常量在 controller 落地前会被 `contract:permissions` / `contract:routes` 判为「死常量/孤儿」；A1 与 A4 放在同一 commit（或 A1 不单独过 prepush），不要为了「先合契约」让门禁红着过夜。

### 4.2 A2 迁移、实体与仓库

**迁移**（建议新增 apps/server/apps/api/migrations/1793490000000-AuthClientPolicyManagement.ts）：

- `version integer NOT NULL DEFAULT 1`：乐观锁版本。
- 配置列全部改为可空：`allow_concurrent` / `share_token` / `max_sessions` / `on_new_login` / `replace_scope` / `require_device` / `require_sign` / `require_cap` / `require_mfa`。`status` / `client_type` / `id` / 时间列保持 NOT NULL。
- 把「仍是默认值」的配置字段**逐字段**归一为 `NULL`：某列等于该端 `createDefaultClientPolicy` 的内置默认（`absolute_ttl_seconds` 为 NULL、`max_sessions=5`、`on_new_login='reject'`、`replace_scope='same_client'`、布尔按端默认）→ 置 NULL；不等于默认 → 保留运营值。不要用 `updated_at = created_at` 判据：`179347` 的 TTL 归一会把种子行的 `updated_at` 改成 `now()`，按时间启发式会漏掉它们。逐字段归一让「运营只改了 maxSessions」的行仍保留该值，同时其余默认字段回到继承。手工把某字段设成恰好等于默认值也会变成继承（生效值不变，除非 env 覆盖）。
- 新增 CHECK：`max_sessions IS NULL OR max_sessions > 0`；`absolute_ttl_seconds IS NULL OR absolute_ttl_seconds > 0`；`version > 0`。
- DOWN：只给 R2 前就是 NOT NULL 的列回填默认值（`allow_concurrent` / `share_token` / `max_sessions` / `on_new_login` / `replace_scope` / `require_device` / `require_sign` / `require_cap` / `require_mfa`；`admin-web` 的 `require_cap=true`，其余端 `false`，其余按 contract 默认），`absolute_ttl_seconds` 本来就可空、保持 `NULL`（旧代码仍能走 env 兜底）；再 `SET NOT NULL`、删 CHECK、删 `version`。回填后旧代码可读。
- 迁移里的 `-- row:` 注释作为可机读种子真源迁到本文件（每端一行，配置字段为 `null`，`status=true`），供 parity spec 读取。

**实体**（`apps/server/libs/auth/src/modules/client/entity/client-policy.entity.ts`）：

- 配置字段类型改为可空联合（`boolean | null` / `number | null` / `string | null`），`version: number`。
- 注释写清 NULL 语义：`NULL = 未显式配置 → env → contract 默认`；`status` 不参与继承（无行 = 启用）。
- `@Column({ nullable: true, default: ... })` 的 `default` 只表达 DDL 默认，不表示「运行时缺省值」；运行时缺省由 service 解析。

**仓库**（`apps/server/libs/auth/src/modules/client/repo/client-policy.repo.service.ts`）：

- 读腿增加 `findRawByClientType(clientType, em?)`（含 `version` / `updatedAt`）与 `findAllRows(em?)`。
- 写腿增加 `updateByClientTypeWithVersion(clientType, patch, expectedVersion, em?)`：`UPDATE ... SET ..., version = version + 1, updated_at = now() WHERE client_type = $1 AND version = $2 RETURNING *`；`affected === 0` 由 service 转 40003。
- 插入腿 `insertPolicy(row, em?)`：唯一键冲突（`23505`）由 service 转 40003（并发 upsert 竞争）。
- 所有方法显式使用 `WalnutPGConnectionName`；事务内走传入的 `em`。

### 4.3 A3 运行时解析：行值 > env > 默认，NULL = 继承

**配置读取**（`apps/server/libs/config/src/modules/auth.config.ts`）：

- 新增可选 env（全部可选，未设置 = `undefined`，与「显式 false」区分）：
  - `AUTH_CLIENT_ALLOW_CONCURRENT`
  - `AUTH_CLIENT_SHARE_TOKEN`
  - `AUTH_CLIENT_REQUIRE_DEVICE`
  - `AUTH_CLIENT_REQUIRE_SIGN`
  - `AUTH_CLIENT_REQUIRE_CAP`
  - `AUTH_CLIENT_REQUIRE_MFA`
- 保留既有 `AUTH_CLIENT_MAX_SESSIONS` / `AUTH_CLIENT_ON_NEW_LOGIN` / `AUTH_CLIENT_REPLACE_SCOPE` / `AUTH_DEFAULT_ABSOLUTE_TTL_ADMIN` / `AUTH_DEFAULT_ABSOLUTE_TTL_APP`。
- 布尔 env 用 `readOptionalFlag`：只接受 `1` / `true` / `0` / `false`（大小写不敏感）；其它值返回 `undefined`。不要用 `readFlag`（它把 undefined 和 false 混在一起）。
- 启动校验层（`validation.ts`）对已知键做值域校验，脏值**启动失败**；解析层仍做防御性回落（单测 / 非启动链路注入的脏值）并记 error，不让策略服务因脏配置抛错。

**env 契约同步**：

- `apps/server/libs/config/src/validation.ts` 的 `EnvironmentVariables` 增加上述键的可选校验（数值 `@IsInt` / `@Min(0)`；枚举 `@IsIn([...])`；布尔用字符串可接受集）。校验是**启动失败**口径，不是静默回落。
- `apps/server/libs/types/src/process.d.ts` 的 `ProcessEnv` 同步声明（`process-env.drift.spec.ts` 双向对账，缺一不可）。
- 与 R1 计划同文件：若 R1 已改同一段，串行提交并保留 R1 的键。

**解析服务**（`apps/server/libs/auth/src/modules/client/client-policy.service.ts`）：

固定逐字段优先级：

1. 行存在且字段非 NULL 且合法 → 行值，`source = 'row'`。
2. 行缺失或字段 NULL，env 存在且合法 → env 值，`source = 'env'`。
3. 否则 → contract 默认，`source = 'default'`。
4. 行值存在但非法（例如运维绕过 CHECK 写进 0 / 未知枚举）→ 落到第 2/3 步，`source = 'invalid'`，并 `logger.error` 一次（带 clientType + 字段名，不带敏感值）。

字段细则：

- `allowConcurrent` / `shareToken` / `requireDevice` / `requireSign` / `requireCap` / `requireMfa`：无 env → contract 默认；`requireCap` 的默认仍按端（`admin-web=true`，其余 false）。
- `maxSessions`：合法区间 `[CLIENT_POLICY_MAX_SESSIONS_MIN, CLIENT_POLICY_MAX_SESSIONS_MAX]`；`0` / 负数 / 非整数 / 超上限 = 非法。
- `onNewLogin` / `replaceScope`：只认 contract 枚举；其它字符串 = 非法。
- `absoluteTtlSeconds`：行值 `NULL` 是「继承」而不是非法；行值 `<= 0` 或非整数 = 非法；env 同规则；最终由 `resolveAbsoluteTtlSeconds` 返回 `> 0` 的数字（admin 7 天 / app 30 天）。
- `status`：行存在取行值（`row`），无行取 `true`（`default`）；env 不参与。
- `realm`：始终由 `getRealmByClientType(clientType)` 派生，不接受入参覆盖；`resolve(realm, clientType)` 的 realm 入参继续保留但只做 debug 比对（兼容既有调用方）。

**新增只读方法**：

- `resolveWithSources(realm, clientType)`：返回 `{ policy, sources, raw, version, updatedAt }`；`policy.absoluteTtlSeconds` 保持「行值或 null」，最终 TTL 由 `resolveAbsoluteTtlSeconds` 另算，管理视图再把两者合成生效值。
- `listEffectivePolicies()`：按 `ClientTypeList` 顺序逐端返回 `resolveWithSources`；缺行合成 `version=0`、`updatedAt=null` 的视图。
- `invalidate(realm?, clientType?)`：写路径在 after-commit 调用；无参数清全部。

**缓存与 floor**：

- 保持 60s 进程内缓存；`resolve` 的缓存键仍是 `derivedRealm:clientType`。
- `applyRealmFloor` 只作用于「无该端行」的端；已配置端的 NULL 字段按继承解析后再参与 floor。`replaceScope` 仍不参与 floor；`shareToken` 仍是显式 opt-in。
- floor 计算里对 NULL 字段先解析成非空值，再做 min/max/or 合并；不要把 NULL 当 `false` / `0`。

**启动日志**：

- 新增纯函数（建议 apps/server/libs/auth/src/modules/client/client-policy.diagnostics.ts）把 `listEffectivePolicies()` 的结果格式化为一行结构化 JSON：`clientType`、每个字段的生效值与 source、`version`、`updatedAt`。
- `AuthClientPolicyService` 实现 `OnApplicationBootstrap`，在启动时调用一次 `logger.log('[AuthClientPolicy] ' + json)`；表/查询失败时 `logger.error` 并跳过，不阻断启动。
- 纯函数单测覆盖：全默认、env 覆盖、NULL 继承、非法值 source、缺行合成。

### 4.4 A4 管理 service、controller、DTO

**管理 service**（建议新增 apps/server/libs/auth/src/modules/client/client-policy-admin.service.ts）：

- `assertAdminRealmActor(user)`：`user.realm ?? 'admin' === 'admin'`，否则 40105（app realm 用户不允许管理 admin 安全策略；当前 app realm 也无 HTTP 登录入口，单测覆盖）。
- `list()` / `read(clientType)`：调 `AuthClientPolicyService.listEffectivePolicies` / `resolveWithSources`；不直接查库。
- `update(clientType, patch, expectedVersion, reason, actor, em?)`：
  - 校验 `clientType` 是 contract 枚举（DTO/pipe 先做一次，service 再做一次）。
  - 行存在：`expectedVersion` 必须等于当前 `version`；不匹配 → 40003；字段缺省由 DTO 校验先拒（40099）。
  - 行不存在：`expectedVersion` 必须为 `0`；非 0 → 40003；缺省 40099；插入新行（`version=1`）。
  - 只处理 payload 里**显式出现**的键（`Object.hasOwn`）；`null` = 置回继承，`undefined` = 不动；一个配置字段都没有（只有 reason）→ 40099。
  - 用「当前值 + patch」合成候选策略，跑下面的跨字段校验；通过后写库。
  - 写库用 `updateByClientTypeWithVersion`；`affected=0` → 40003（并发竞争）。
  - after-commit：`policyService.invalidate(undefined, clientType)` + `AuthAuditService.emit(POLICY_UPDATE)`（含 actorId、clientType、reason、变更字段、前后 version）。
- `updateStatus(clientType, status, expectedVersion, reason, actor, em?)`：
  - 复用 update 的版本检查与审计；额外做自锁保护：
    - 若 `status=false` 且 `clientType === (actor.ct ?? DefaultClientType)`（当前请求端）→ 40099。
    - 若 `status=false` 且该 realm 内**所有**已配置端都会被停用（没有其它 `status=true` 的端）→ 40099；至少保留一个 admin realm 端可用（app realm 只 warn，不硬拒）。
  - `status=false` 时允许 `requireDevice=false` / `requireSign=false`（端已停用，无流量）；`status=true` 时这两项必须为 true。重新启用前要先把这两项 PATCH 回 true，再调 status 端点（否则 status=true 的合并候选会被拒）。
- `assertCrossFieldRules(candidate)`（建议放 `client-policy.validation.ts`，纯函数 + 单测）：
  - `maxSessions` 在 `[1,100]`；
  - `absoluteTtlSeconds` 为 `null` 或 `[60, 365d]`；
  - `onNewLogin='allow'` 时 `maxSessions > 1`（allow 与单会话上限矛盾）；
  - `status=true` 时 `requireDevice=true` 且 `requireSign=true`（不允许在线端降级为无设备/无签名；停用端可豁免）；
  - `onNewLogin='replace'` 时 `replaceScope` 必须是枚举（DTO 已保证，service 再保证一次）。
- 校验失败统一 `WalnutAdminExceptionRequestDataError`（40099），`_devMsg` 点名字段与规则；不要新造 4xx 码。

**Controller**（建议新增 apps/server/apps/api/src/modules/system/auth-policy/auth-policy.controller.ts）：

> **2026-12-14 路由更新**：K7b（179355）起策略按 `(realm, clientType)` 双键，实际管理路由为
> `GET/PATCH /system/auth/policy/:realm/:clientType`；下表已按当前路由更新，早期计划里的
> `:clientType` 单键不再存在。

| 方法    | 路径                                            | 权限                                   | 说明                                                                                 |
| ------- | ----------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------ |
| `GET`   | `/system/auth/policy`                           | `SystemPermissions.AUTH.POLICY.LIST`   | 按 `(realm, clientType)` 返回全部策略行的生效视图 + sources；无分页/筛选（端是闭集） |
| `GET`   | `/system/auth/policy/:realm/:clientType`        | `SystemPermissions.AUTH.POLICY.READ`   | 单条策略详情；未知 realm / 端由校验 40099                                            |
| `PATCH` | `/system/auth/policy/:realm/:clientType`        | `SystemPermissions.AUTH.POLICY.UPDATE` | 部分更新；缺行 upsert；body 含 `expectedVersion` + `reason`；不含 `status`           |
| `PATCH` | `/system/auth/policy/:realm/:clientType/status` | `SystemPermissions.AUTH.POLICY.UPDATE` | 启停；body `{ status, expectedVersion, reason }`                                     |

- 所有策略端点全部挂 `@WalnutAdminDecoratorVisitorDeny()`（visitor 只读后缀会放行 `:list` / `:read`）。
- 写端点挂 `@WalnutTx()`，service 透传 `ctx.em`；读端点不强制事务。
- 写端点挂 `@WalnutAdminDecoratorOperateLog({ title: WalnutAdminConstDecoratorLogOperateTitle.AUTH_CLIENT_POLICY, action: WalnutAdminConstDecoratorLogOperateAction.UPDATE })`；`operation` 留空（migration 179341 已允许 NULL），避免新增 wire 枚举与字典 seed。
- 不挂 `@HasRole`：权限码是唯一门；root 由 permission guard 短路。硬编码 root/developer 会让「管理员只读」「未来自定义安全员」无法通过 seed 授权表达。
- 路由参数用 `WalnutAdminPipeParamEnum(ClientType)`（与错误演练端点同款）；`clientType` 非法 → 40099。

**DTO**（建议新增 apps/server/apps/api/src/modules/system/auth-policy/dto/auth-policy.dto.ts）：

- 响应视图：`AuthClientPolicyDTOView`（plain class，**不叫 `*DTOBase`**，避免被 DTO-entity drift 的 recoverable 清单要求登记；如要纳入 drift，另加 focused spec）。
  - `clientType` / `realm` / 配置字段（生效值）/ `absoluteTtlSeconds`（number）/ `status` / `version` / `updatedAt` / `sources`。
- 更新请求：`AuthClientPolicyDTOUpdateRequest`：
  - 每个配置字段可选且可空（`validateOptions: { optional: true, nullable: true }`），`null` = 恢复继承；
  - `expectedVersion` 必填整数 `>= 0`；
  - `reason` 必填字符串，长度 `[4,200]`；
  - 不出现 `clientType` / `realm` / `status`（全局 whitelist 会把多余字段判 40099）。
- 状态请求：`AuthClientPolicyDTOStatusRequest`：`status` 必填布尔、`expectedVersion`、`reason`。
- 列表响应：沿用 `CreateWalnutAdminResponseListDTO(AuthClientPolicyDTOView)` 的 `{ data, total }` 形状（`data` 是视图数组），便于 admin UI 下轮复用表格组件。
- 字段装饰器统一用 `@walnut-server/decorators/field`；不裸写 class-validator。`sources` 用嵌套 DTO（`AuthClientPolicySourcesDTO`）并 `@Expose`。

**模块装配**：

- `apps/server/libs/auth/src/modules/client/client.module.ts`：providers/exports 增加 `AuthClientPolicyAdminService`；`AuthAuditModule` 是 `@Global`，无需重复 import 但要在测试里保证模块图包含它。
- `apps/server/apps/api/src/modules/system/system-http.module.ts`：`imports` 增加 `AuthClientModule`，`controllers` 末尾增加 `AuthClientPolicyController`；不新建 HTTP 模块，保持 system 域 controller 清单一处。
- 不新增全局模块、不改 `app.module.ts` 的 `APP_GUARD` 顺序。

### 4.5 A5 权限 seed、审计与审计事件

**菜单 seed**（`apps/server/db/seed/sys_menu.json`）：

- 在 `System` 目录下新增一个隐藏 catalog（`name='AuthPolicy'`、`title='sys.menu.system.authPolicy'`、`is_show=false`、`path='system/auth-policy'`、`realm='admin'`、`permission=null`；i18n key 下轮随 UI 补），下面挂对应权限点的 element 行：
  - `system:auth:policy:list`
  - `system:auth:policy:read`
  - `system:auth:policy:update`
- element 行 `title=null`、`path=null`、`component=null`、`status=true`；不新增可见菜单，避免 admin UI 未落地时出现空页面。
- 新 id 用固定 UUID（与现有 seed 风格一致），不写会腐烂的计数。

**角色授权 seed**（`apps/server/db/seed/sys_role_menu.json`）：

- `developer`：全部策略权限点全授（update 需要 list/read 才能操作）。
- `admin`：只授 `list` / `read`（只读查看，避免普通管理员改安全档位）。
- `root`：不写 junction（permission guard 短路）。
- `visitor`：不授，且端点 `VisitorDeny`。
- grant 行用 seed 的 role id（`sys_role.json`）与新 menu id；不要手写角色名匹配。

**审计**：

- `apps/server/libs/const/src/decorator/logOperate.ts` 增加 server-only 标题 `AUTH_CLIENT_POLICY: '认证端策略'`；不新增 `WalnutAdminConstDecoratorLogOperateType`（避免 contract 审计快照/字典 seed 扩张）。
- `apps/server/libs/auth/src/modules/audit/auth-audit.service.ts` 增加事件 `POLICY_UPDATE: 'policy_update'`；`emit` 字段：
  - `actorId`（谁）、`clientType`（哪个端）、`reason`（为什么）、`meta: { fields, beforeVersion, afterVersion, status? }`（做了什么）。
  - 不记录 token / 口令 / 验证码；策略值本身是安全配置而非 secret，可记录变更字段与前后值，便于回放。
- `sys_log_operate` 由 `@WalnutAdminDecoratorOperateLog` 落库（who = user_id，what = request/response 快照，why = body.reason）；不新增审计表。
- 写路径的 `reason` 只进审计，不落 `auth_client_policy` 行（配置表不承载变更历史；历史看操作日志）。

### 4.6 A6 OpenAPI 与生成物

- 运行 `pnpm -C apps/server openapi:export`，再 `pnpm -C apps/server openapi:generate`。
- 提交 `apps/server/openapi.json` 与 `packages/generated/api-types/src/schema.d.ts` 的机械 diff；不手改生成物。
- `x-walnut-permission` / `x-walnut-role` / `x-walnut-guards` 由现有 `applySwaggerBearerAuth` 自动带上；`openapi-auth-contract.drift.spec.ts` 会遍历扫描器结果，新 controller 自动进入断言。
- 新 DTO 的 200 schema 必须真实：列表用 list response DTO，详情/更新/状态用 view DTO；不要 `@ApiExcludeEndpoint`。

### 4.7 A7 批次 A 测试

见 §8 的 unit / API / integration 行；A7 只做「跑绿 + 留痕」，不新增功能。

## 5. 批次 B：授权面收口

### 5.1 B1 权限匹配器下沉 contract + admin 通配

**目标**：服务端与 admin 用同一份「精确 + 授予侧通配 + `*` 仅 root」纯函数，消除第二套匹配器。

**做法**：

- 新增 packages/platform-any/contract/src/permission-match.ts（建议新增），把 `apps/server/libs/guards/src/authorization/permission-matcher.ts` 的纯函数与类型原样迁入：
  - `IWalnutAdminPermissionMatchMode` / `IWalnutAdminPermissionGrant` / `IWalnutAdminPermissionRequirement`
  - `matchesWalnutAdminPermission` / `matchesWalnutAdminPermissionList` / `matchesWalnutAdminPermissionRequirement` / `isWalnutAdminRootActor`
- 服务端 `permission-matcher.ts` 改为 thin re-export（`export * from '@walnut/contract/permission-match'`），保持既有 import 路径与测试不动；`permission.guard.ts` 可继续从本地文件导入，也可直接改 contract（二选一，保持全仓一处）。
- 新增 packages/platform-any/contract/src/permission-match.test.ts（建议新增），把现有 `permission-matcher.spec.ts` 的用例迁入或镜像；服务端 spec 保留一个 re-export smoke。
- admin `apps/admin/src/store/modules/user/user-permission.ts`：
  - `hasPermission(payload)` 改为 `matchesWalnutAdminPermission(this.permissions, payload)`；
  - `payload` 为空仍返回 false；
  - 不推断 root：root 的 `/auth/permissions` 返回本 realm 全量具体权限串，不需要 `*`；若传 `isRoot`，只能由服务端权威快照/角色快照提供，不能由 `permissions.includes('*')` 推断（非 root 的角色菜单也可能含 `*`，而服务端会拒绝它）。
  - `deletePermission` / `togglePermission` 的精确增删语义不变（通配授权下多一条精确码不影响结果，但不要用它做安全判断）。
- `orRole` 结论：**本批不接线**。`@HasRole` 已经承担角色门；把 role 作为 permission 的 OR 腿会让「有角色即绕过权限」成为隐式后门。保留 `matchesWalnutAdminPermissionRequirement` 作为纯函数与未来显式装饰器（如 `@HasPermissionOrRole`）的测试基座，并在注释写「无生产调用方，接线需单独评审」。
- 新增架构 drift spec（建议 apps/server/apps/api/test/architecture/authorization-port.drift.spec.ts）：guard/interceptor 只 import 端口符号与 contract 纯函数，不 import `RbacAuthorizationProvider` 具体类；`orRole` 无生产调用方（静态扫描 `matchesWalnutAdminPermissionRequirement(` 的调用文件，排除测试/定义文件）。

### 5.2 B2 生成式权限矩阵扩面

**目标**：从「auth + system 的 `@HasPermission` handler 对 least-privilege actor 必须拒绝」扩到扫描器能看到的全部非公开 handler，分批执行、可登记延后。

**扫描器改造**（`apps/server/apps/api/test/api/auth/authorization-matrix.scan.ts`）：

- `IHandlerInfo` 增加 `isPublic`（类/方法级 `WalnutAdminGuardJwtFree` / `WalnutAdminGuardJwtOptional`）与 `isStream`（`@Sse` / `@WebSocketGateway` 等无法用普通 HTTP 断言的面）。
- `scope` 从「auth-system / other」改为模块族：`auth-system`、`app-domain`（`libs/app-domain/**` + `apps/api/src/modules/app/**`）、`security`（`apps/api/src/modules/security/**`）、`techniques`（`apps/api/src/modules/techniques/**`）、`shared`（其余）。
- `scanAuthorizationMatrix()` 默认返回全部含权限元数据的 handler；API spec 按 scope 过滤执行。公开/流式 handler 不进入执行集，但仍在覆盖门禁的元数据扫描里。
- 保留「每个用例有非空权限与可执行路由」的自检；新增「公开 handler 不得同时有 `@HasPermission` 但未登记」的检查（防止漏扫）。

**执行计划**：

- 新增 apps/server/apps/api/test/api/auth/authorization-matrix.expectations.ts（建议新增）：
  - `DEFERRED_HANDLERS`：暂时不执行的 handler → `{ owner, reason, expiresAt }`；到期/悬空/重复即红（与 `permission-coverage.registry.ts` 同款）。
  - `PREEMPTION_CODES`：handler 在执行 permission guard 之前会先被其它 guard 拒绝的 → `{ codes: number[], reason }`（例如 `DevOnly` 404 / `FunctionalGuard` 40099 / `Sensitive` 40119）。只登记**真实先于权限门**的 handler，不能拿它兜「权限漏挂」。
- `authorization-matrix.api-spec.ts`：
  - 执行 `auth-system` + `app-domain` 两批（B2 先做这两批；`security` / `techniques` / `shared` 无 `@HasPermission` 或登记延后）。
  - 每批一个 `it`，失败清单打印 handler/verb/path/permission/code；期望码 = `[40105]`（有 `@HasRole` 时允许 `[40105, 40106]`）∪ `PREEMPTION_CODES[handler]`。
  - 使用同一台设备的 least-privilege actor（有角色、零权限），避免 device/initial 限流；空 body、随机 UUID 占位；断言只读 code，不依赖副作用。
- `apps/server/apps/api/test/architecture/authorization-matrix.scan.drift.spec.ts`：
  - 更新 scope 断言；新增「每个 scope 要么被执行、要么在 DEFERRED_HANDLERS 有登记」「每个 DEFERRED/PREEMPTION 都指向真实 handler」。
- 新策略 controller 位于 `apps/api/src/modules/system/**`，自然进入 `auth-system`；B2 不需要为它写额外用例。

### 5.3 B3 数据权限边界

**设备反查 / by-id 操作**：

- `DataScopeService` 增加非抛出的 `isUserInScope(actorUserId, targetUserId, em?)`：只做部门/本人天花板判定，不做高角色目标保护（设备反查需要按行过滤，而不是把整台设备判死）。
- `SysDeviceService`（`apps/server/libs/system/src/device/device.service.ts`）：
  - `getCurrentActiveUser(id)`：拿到设备当前在线用户后，用 `isUserInScope` 判定；不在 scope → 40105；不在线 → 保持空。
  - `getHistoryUsersByDeviceId(id)`：用 `isUserInScope` 过滤列表；全部越界 → 返回空数组（不泄露行存在性）。
  - `lock` / `unlock` / `ban` / `unban`：取设备**当前在线用户**（`findActiveUserByDeviceId`）；有在线用户且越界 → 40105；无在线用户（空闲设备）按既有权限/角色门放行。不要用历史绑定用户做写判定（`sys_user_device` 没有解绑、设备会被复用，历史全量判定会让部门管理员永久失去管理权）。
  - 设备 `list` 保持现状（`sys_device` 无 `user_id` 列，全局列表由角色门收口；不在本批引入 JOIN 过滤，避免大表查询放大）。在文档/注释写清这个刻意边界。
- 设备 `current-active-user` / `history-users` 已有 `@WalnutAdminDecoratorVisitorDeny()` 与 root/developer/admin 角色门；`lock` / `ban` 等写端点仍由权限点控制。本批只加 scope，不改守卫顺序。

**`deleted.recover` / `deleted.deleteMany`**：

- `SysDeletedService.recover(payload, em)` 增加 actor 参数；写前判定：
  - `deleted.deletedBy === actor.userId` → 允许（自己删的）。
  - 否则 actor 的数据权限必须是 `ALL`；否则 40105。
  - `deleted.modelName === SYS_USER`：无论数据权限，只有当前 realm 内启用 root/developer 角色的 actor 可恢复（`SYS_USER` 快照恢复的是账号本身，可能恢复高角色目标；快照里没有 role junction，无法做目标角色判定，只能收紧到高角色操作者）。判定用 `SysRoleRepoService.findRoleIdsByUserId` + `findByIds`，与 `DataScopeService.isRootActor` 同口径；建议把 `isRootActor` 提升为 `DataScopeService` 的公开 `isRootOrDeveloperActor` 复用。这是 service 层的第二道门；端点本身仍受 `system:deleted:recover` 权限点约束（root 由 permission guard 短路），developer 能否到达取决于其 role_menu 是否授予该权限点。
  - `deleted.modelName !== SYS_USER`：保持 `deletedBy` / ALL 判定。
- `deleted.deleteMany(ids)`（物理删除回收站行）：逐行按同一规则判定；任一不允许 → 40105（整批拒绝，不部分删除）。
- `recoverMine` 已有属主校验，保持不变。
- Controller 传 `@WalnutAdminDecoratorUser() user`；`recover` / `deleteMany` 的 `@HasRole` 保留（root/developer/admin），scope 是第二道。
- 不新增数据表/列；`sys_deleted` 的 RLS 仍按 `deleted_by` 兜底。

**realm-aware data scope**：

- `RbacAuthorizationProvider.getDataScope(userId, realm?, clientType?)`：
  - 读用户行；不存在 → `{ mode: CUSTOM, deptIds: [] }`（拒绝）。
  - `realm` 传入且与用户行 realm 不一致 → 记 warn，返回 `{ mode: CUSTOM, deptIds: [] }`（不把 admin 部门面泄露给 app 域调用）。
  - `clientType` 传入且 `getRealmByClientType(ct)` 与用户 realm 不一致 → 同样拒绝。
  - 都一致 / 未传 → `dataScopeService.resolveForUser(userId)`。
- `DataScopeService.computeForUser` 已按用户 realm 过滤角色；补单测：app realm 用户 + admin 角色 junction → 无有效角色 → CUSTOM 空集；admin 用户 + app 角色 junction → 只认 admin 角色。
- 不改 `DataScopeService` 的六档语义与 RLS 设置构造器。

### 5.4 B4 RLS 运行时补强

- 扩展 `apps/server/apps/api/test/integration/data/data-scope.rls.int-spec.ts`：
  - 同一连接上的事务边界：`BEGIN` + `set_config(..., true)` + 查询 → `COMMIT` 后在同一 `QueryRunner` 上再查 → 必须回到 anonymous（0 行），证明 GUC 是 transaction-local，不随连接池泄漏。
  - `auth_client_policy` 豁免：用 `walnut_app` 连接、无任何 `app.data_scope.*` GUC 直接 `SELECT count(*)` → 必须 > 0（登录链在 ALS 之外读策略；若有人给策略表加 RLS，登录会断）。
  - `sys_deleted` 的 scope 读：非 ALL actor 只能读 `deleted_by` 自己的行（应用层/RLS 双口径各一条）。
- 不重写既有注册表的 FORCE RLS / policy 形状断言。

### 5.5 B5 Provider 扩展

- `apps/server/libs/guards/src/interceptors/request/als.interceptor.ts`：
  - 注入 `WALNUT_ADMIN_AUTHORIZATION_PROVIDER`，用 `getDataScope(user.userId, user.realm, user.ct)` 取代直接 `dataScopeService.resolveForUser`。
  - `resolveUserDeptId` 仍走 `DataScopeService`（它不是授权决策，是 RLS 的账号部门输入）。
  - 端口调用失败时保持现有 fail-closed 语义：无描述符 → `buildWalnutDataScopeRlsSettings` 的 anonymous；不静默 ALL。
- `apps/server/libs/guards/src/authorization/authorization.port.ts` 注释补：`getDataScope` 的 realm/clientType 是 AT 权威值；实现必须做 realm 一致性校验；未来 ABAC/OpenFGA 只替换绑定。
- ABAC/OpenFGA 触发条件（写进本计划，不实现）：
  - 资源分享/组织层级/多产品统一授权，且 `ListObjects` 能显著简化查询 → OpenFGA（ReBAC）。
  - 权限规则频繁变更、业务自助配置、策略即代码 + 审计 → Casbin / Cerbos。
  - 对外 OIDC/SAML/SCIM、企业 SSO、多租户 → Casdoor / Keycloak / Logto。
  - 未触发不做 PoC；不新增 `sys_permission` / `sys_role_permission`。
- 新增单测：fake provider 返回自定义 descriptor，ALS 拦截器使用端口值而不是 `DataScopeService`；端口抛错时 anonymous fail-closed。

## 6. 文件级改动清单

> 标记 `(新)` 的是建议新增路径；现有路径以基线 `fcbf6e3b` 为准。路径放在 fenced 块里，避免文档门禁把未建路径当现存路径校验。

```text
[批次 A · 契约]
M packages/platform-any/contract/src/client.ts
M packages/platform-any/contract/src/routes.ts
M packages/platform-any/contract/src/permissions.ts
M packages/platform-any/contract/src/response-code.ts
M packages/platform-any/contract/src/validation.ts
M packages/platform-any/contract/src/index.ts
M packages/platform-any/contract/src/index.test.ts
M packages/platform-any/contract/src/__snapshots__/index.test.ts.snap

[批次 A · 迁移 / 实体 / 仓库]
A apps/server/apps/api/migrations/1793490000000-AuthClientPolicyManagement.ts   (新)
M apps/server/libs/auth/src/modules/client/entity/client-policy.entity.ts
M apps/server/libs/auth/src/modules/client/repo/client-policy.repo.service.ts
M apps/server/libs/auth/src/modules/client/client.module.ts
M apps/server/libs/auth/src/index.ts

[批次 A · 运行时 / 管理面]
M apps/server/libs/auth/src/modules/client/client-policy.service.ts
A apps/server/libs/auth/src/modules/client/client-policy-admin.service.ts      (新)
A apps/server/libs/auth/src/modules/client/client-policy.validation.ts         (新)
A apps/server/libs/auth/src/modules/client/client-policy.diagnostics.ts        (新)
A apps/server/apps/api/src/modules/system/auth-policy/auth-policy.controller.ts (新)
A apps/server/apps/api/src/modules/system/auth-policy/dto/auth-policy.dto.ts    (新)
M apps/server/apps/api/src/modules/system/system-http.module.ts
M apps/server/libs/config/src/modules/auth.config.ts
M apps/server/libs/config/src/validation.ts
M apps/server/libs/types/src/process.d.ts

[批次 A · 审计 / 权限 / seed]
M apps/server/libs/const/src/decorator/logOperate.ts
M apps/server/libs/auth/src/modules/audit/auth-audit.service.ts
M apps/server/db/seed/sys_menu.json
M apps/server/db/seed/sys_role_menu.json

[批次 A · 错误码 / i18n / 生成物]
M apps/server/libs/exceptions/src/base.exception.ts
M apps/server/libs/app-domain/src/error/error.controller.ts
M apps/server/apps/api/src/i18n/zh_CN/response.json
M apps/server/apps/api/src/i18n/en_US/response.json
M apps/server/openapi.json
M packages/generated/api-types/src/schema.d.ts

[批次 A · 测试]
M apps/server/libs/auth/src/modules/client/__tests__/client-policy.service.spec.ts
A apps/server/libs/auth/src/modules/client/__tests__/client-policy.admin.service.spec.ts (新)
A apps/server/libs/auth/src/modules/client/__tests__/client-policy.validation.spec.ts     (新)
A apps/server/libs/auth/src/modules/client/__tests__/client-policy.diagnostics.spec.ts   (新)
M apps/server/libs/config/src/__tests__/auth.config.spec.ts
M apps/server/apps/api/test/architecture/client-policy-seed.parity.spec.ts
A apps/server/apps/api/test/architecture/auth-client-policy.seed.drift.spec.ts           (新)
M apps/server/apps/api/test/integration/auth/auth.policy-schema.pg.int-spec.ts
A apps/server/apps/api/test/integration/auth/auth.client-policy.crud.pg.int-spec.ts      (新)
A apps/server/apps/api/test/api/system/auth-client-policy.api-spec.ts                    (新)

[批次 B · 权限匹配 / admin]
A packages/platform-any/contract/src/permission-match.ts                       (新)
A packages/platform-any/contract/src/permission-match.test.ts                  (新)
M apps/server/libs/guards/src/authorization/permission-matcher.ts
M apps/server/libs/guards/src/guards/permission.guard.ts
M apps/admin/src/store/modules/user/user-permission.ts
A apps/server/apps/api/test/architecture/authorization-port.drift.spec.ts      (新)

[批次 B · 矩阵扩面]
M apps/server/apps/api/test/api/auth/authorization-matrix.scan.ts
M apps/server/apps/api/test/api/auth/authorization-matrix.api-spec.ts
M apps/server/apps/api/test/architecture/authorization-matrix.scan.drift.spec.ts
A apps/server/apps/api/test/api/auth/authorization-matrix.expectations.ts      (新)

[批次 B · 数据权限 / RLS / Provider]
M apps/server/libs/system/src/data-scope/data-scope.service.ts
M apps/server/libs/system/src/device/device.service.ts
M apps/server/apps/api/src/modules/system/device/device.controller.ts
M apps/server/libs/system/src/deleted/deleted.service.ts
M apps/server/apps/api/src/modules/system/deleted/deleted.controller.ts
M apps/server/libs/guards/src/authorization/rbac-authorization.provider.ts
M apps/server/libs/guards/src/authorization/authorization.port.ts
M apps/server/libs/guards/src/interceptors/request/als.interceptor.ts
M apps/server/apps/api/test/integration/data/data-scope.rls.int-spec.ts
M apps/server/apps/api/test/integration/data/deleted.recycle.pg.int-spec.ts
M apps/server/apps/api/test/integration/device/device.user-device.monitor.pg.int-spec.ts
M apps/server/apps/api/test/api/system/data-scope/data-scope.dept.api-spec.ts
M apps/server/apps/api/test/api/system/device/device.api-spec.ts
M apps/server/apps/api/test/api/system/deleted/deleted.api-spec.ts
A apps/server/libs/guards/src/interceptors/request/__tests__/als.interceptor.spec.ts (新)
M apps/server/libs/guards/src/authorization/__tests__/rbac-authorization.provider.spec.ts
M apps/server/libs/system/src/data-scope/__tests__/data-scope.service.spec.ts
```

**不改**：`apps/server/apps/api/src/app/app.module.ts`（无新全局 guard）、`apps/server/apps/api/test/architecture/guard-order.drift.spec.ts`（守卫顺序不变）、`apps/server/libs/system/src/data-scope/data-scope.rls.ts`（RLS 构造器语义不变）、`packages/platform-any/contract/src/token.ts`（RT/AT 契约不变）。

## 7. 表、迁移、契约与错误码变化

### 7.1 表变化

| 表                   | 变化                                                                                                                            | 说明                                                                            |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `auth_client_policy` | `+ version integer NOT NULL DEFAULT 1`                                                                                          | 乐观锁；每次写 +1                                                               |
| `auth_client_policy` | 配置列 `DROP NOT NULL`                                                                                                          | `NULL` = 继承 env / contract 默认；`status` / `client_type` / `id` / 时间列不变 |
| `auth_client_policy` | `+ ck_client_policy_max_sessions_positive` / `+ ck_client_policy_absolute_ttl_positive` / `+ ck_client_policy_version_positive` | DB 层防御；应用层仍有 DTO + service 校验                                        |
| 其它表               | 无                                                                                                                              | 不新增表、不改 RT/会话/身份表                                                   |

### 7.2 迁移顺序

1. 代码与迁移同批发版（非蓝绿部署；单体单实例口径）。
2. `up`：加 `version` → 配置列 `DROP NOT NULL` → 逐字段把仍等于内置默认的配置归一为 `NULL` → 加 CHECK。
3. 重复 `up` 幂等（`IF NOT EXISTS` / `ADD COLUMN IF NOT EXISTS` / 约束存在性判断）。
4. `down`：只对 R2 前为 NOT NULL 的列 `COALESCE` 回填默认值（`absolute_ttl_seconds` 保持 NULL）→ `SET NOT NULL` → 删 CHECK → 删 `version`。
5. **回滚顺序**：先跑 `down`（回填默认值，旧代码可读）→ 再回旧代码。不要先回旧代码再跑 `down`，否则旧代码会读到 NULL。

### 7.3 契约变化

| 契约                                                                   | 变化                                 | 消费方                                             |
| ---------------------------------------------------------------------- | ------------------------------------ | -------------------------------------------------- |
| `SystemRoutes.AUTH_POLICY`                                             | 新增 `/system/auth/policy`           | controller、route parity、admin 下轮               |
| `SystemPermissions.AUTH.POLICY.{LIST,READ,UPDATE}`                     | 新增策略权限码                       | controller、seed、contract:permissions、admin 下轮 |
| `CLIENT_POLICY_*` 校验常量                                             | 新增会话数/TTL/reason 上下限         | DTO、service、admin 下轮                           |
| `IWalnutAdminClientPolicySource` / `IWalnutAdminClientPolicyAdminView` | 新增管理视图 wire 形状               | controller DTO、admin 下轮                         |
| `WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_STALE`               | 新增 `40003`                         | service、i18n、ErrorMap、admin 终态                |
| `permission-match` 纯函数                                              | 从 `libs/guards` 下沉 contract（B1） | server guard、admin store                          |
| 路由/权限/响应码快照                                                   | 按上述变化更新                       | `@walnut/contract` 快照测试                        |

### 7.4 错误码与文案

| 码      | 语义                                                       | 落点                                                                |
| ------- | ---------------------------------------------------------- | ------------------------------------------------------------------- |
| `40003` | 策略版本不一致（乐观锁/并发写）                            | `WalnutAdminExceptionDataStale`；`response.40003` zh/en；`ErrorMap` |
| `40099` | 参数/跨字段校验失败（会话数、TTL、reason、枚举、自锁保护） | 既有 `WalnutAdminExceptionRequestDataError`                         |
| `40105` | 无权限 / app realm 管理 admin 策略 / scope 越界            | 既有 `WalnutAdminExceptionNoAccessPermission`                       |
| `40106` | 角色门拒绝（保留既有 `@HasRole` 端点）                     | 既有 `WalnutAdminExceptionNoAccessRolePermission`                   |
| `40122` | 端被停用后旧 AT/RT 继续使用                                | 既有策略 `status` 消费点，本批不改语义                              |

### 7.5 不新增第二真源

- 端枚举只在 contract；server 不写 `ClientType` 字面量数组。
- 策略默认值只在 `createDefaultClientPolicy`；migration 的 `-- row:` 只是 parity 真源，不参与运行时。
- 权限码只在 contract + `sys_menu.permission`；不新增 `sys_permission`。
- 路由只在 contract `SystemRoutes`；controller 不写绝对路径字面量。
- 审计标题只在 server-only 常量；不复制到 contract。

## 8. 测试矩阵

### 8.1 单元测试

| 文件                                  | 用例                                                                                                                                                                                                        | 判据                                                          |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `client-policy.service.spec.ts`       | 行值优先；NULL + env；缺行 + env；无 env 默认；非法行值/非法 env 回落；`absoluteTtlSeconds` 0/负数；floor 对 NULL 字段；`status` 不继承；desktop/miniapp 的 `requireCap=false`、admin-web 为 true           | `policy` 生效值 + `sources` 与优先级表逐项一致                |
| `client-policy.admin.service.spec.ts` | 版本匹配成功；版本不一致 40003；缺行 `expectedVersion=0` 插入；缺行非 0 40003；并发更新 affected=0 40003；`null` 置继承；`undefined` 不动；app realm actor 40105；自锁保护；审计事件字段；after-commit 失效 | service 返回值 + repo 调用参数 + `AuthAuditService.emit` 入参 |
| `client-policy.validation.spec.ts`    | maxSessions 边界；TTL 边界；`onNewLogin=allow` + maxSessions=1；`status=true` + device/sign=false；`shareToken=true`；合法组合                                                                              | 返回 issue 列表为空/点名字段                                  |
| `client-policy.diagnostics.spec.ts`   | 全默认 / env / row / invalid / 缺行                                                                                                                                                                         | JSON 行含每个字段的 value + source，不含 secret               |
| `auth.config.spec.ts`                 | 新增布尔 env 的 `1/true/0/false/脏值`；数值 env 0/负数/非数字                                                                                                                                               | `undefined` 与 `false` 可区分；脏值回落                       |
| `permission-match.test.ts`            | 精确；`system:user:*` 正向；`art.*` 正向；反向不匹配；`*` 仅 root；数组 and/or；`orRole`；空集合                                                                                                            | 与服务端既有语义一致                                          |
| `data-scope.service.spec.ts`          | app realm 用户 + admin 角色 junction；admin 用户 + app 角色 junction；`isUserInScope` 六档                                                                                                                  | 描述符 / 布尔值与 realm 过滤一致                              |
| `rbac-authorization.provider.spec.ts` | `getDataScope` realm 不一致 / ct 推导 realm 不一致 / 一致 / 未传                                                                                                                                            | 不一致返回 CUSTOM 空集；一致走 `resolveForUser`               |
| `als.interceptor.spec.ts`             | fake provider 返回自定义 descriptor；provider 抛错                                                                                                                                                          | ALS 使用端口值；抛错时 anonymous fail-closed                  |

### 8.2 API 测试（真实 HTTP + 真实 PG/Redis 或应用内测试栈）

**策略 API**（建议 apps/server/apps/api/test/api/system/auth-client-policy.api-spec.ts）：

| 场景                                                               | 期望                                                                                     |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| root `GET` 列表 / 详情                                             | 20000；按 `ClientTypeList` 全量；每项有 `realm` / `sources` / `version` / `updatedAt`    |
| developer（seed 三权限）`GET` / `PATCH`                            | 20000；写后 `version` +1、`updatedAt` 变化、同实例 `resolve` 立即生效                    |
| admin（seed 只读）`GET` 20000 / `PATCH` 40105                      | 只读授权生效                                                                             |
| 零权限 actor / visitor                                             | 40105；visitor 即使 `:list` / `:read` 后缀也不放行（VisitorDeny）                        |
| app realm actor（service 单测，HTTP 无 app 登录入口）              | 40105                                                                                    |
| 未知 `clientType` / body 带 `realm` / 未知字段                     | 40099                                                                                    |
| `maxSessions=0` / `-1` / `101`                                     | 40099                                                                                    |
| `absoluteTtlSeconds=0` / `-1` / `59` / `31536001`                  | 40099；`null` 20000                                                                      |
| `onNewLogin` / `replaceScope` 未知枚举                             | 40099                                                                                    |
| 缺 `reason` / `reason` 过短 / `expectedVersion` 缺失               | 40099                                                                                    |
| 两个请求同 `expectedVersion` 并发                                  | 恰一个 20000、一个 40003                                                                 |
| 先 `status=false`，再 `PATCH requireDevice=false`                  | 20000（端已停用，允许降档）                                                              |
| `status=true` 时 `PATCH requireDevice=false` / `requireSign=false` | 40099                                                                                    |
| 停用当前请求端 / 停用最后一个 admin 端                             | 40099                                                                                    |
| 写后 `sys_log_operate` 有行                                        | title / action / user_id / request_payload.reason 正确                                   |
| 写后 `AuthAudit` 日志                                              | `[AuthAudit]` 含 `policy_update`、actorId、clientType、reason、version                   |
| 停用端后旧 AT 下一次请求                                           | 40122；重新启用后同一 AT 恢复 20000（策略门，不是撤销）                                  |
| OpenAPI                                                            | 新 operation 有 `x-walnut-permission`；`contract:coverage` / `routes` / `permissions` 绿 |

**权限矩阵**（`authorization-matrix.api-spec.ts`）：

- `auth-system` 全量 + `app-domain` 全量执行；每 handler 对零权限 actor 返回 40105（有 `@HasRole` 时 40106 可接受）或登记的 pre-emption code。
- 公开 handler（`@JwtFree` / `@JwtOptional`）与 SSE 不进入执行集；覆盖门禁仍要求元数据/豁免。
- 延后 handler 必须有 `{ owner, reason, expiresAt }`；过期/悬空/重复红。
- 新策略 controller 的各 handler 自动进入 `auth-system` 用例。

**数据权限边界**：

- 设备反查：department-limited actor 看同部门设备用户 → 20000；看其它部门设备用户 → 40105；history 列表只含 scope 内用户；root → 全量。
- 设备 by-id 写：设备当前在线用户越界 → 40105；在线用户在 scope 内 / 无在线用户 → 20000。
- `deleted.recover`：非 ALL actor 恢复他人删的行 → 40105；恢复自己删的行 → 20000；`SYS_USER` 快照非 root/developer → 40105；root → 20000；developer 若持有 `system:deleted:recover` 则 20000，否则被权限门先拒 40105。
- `deleted.deleteMany`：任一 id 越界 → 整批 40105，无部分删除。
- `recoverMine` 保持只恢复自己删的行。

### 8.3 集成测试（真实 PG/Redis）

| 文件                                                 | 用例                                                                                      | 判据                                                               |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `auth.policy-schema.pg.int-spec.ts`                  | 新列/可空/CHECK；`version` 默认 1；`ClientTypeList` 各行仍在；`walnut_app` 匿名读策略成功 | schema 断言 + `SELECT count(*) > 0`                                |
| `auth.client-policy.crud.pg.int-spec.ts`（建议新增） | 真实 repo 版本更新；事务回滚不失效缓存；并发更新恰一成功；after-commit 清缓存；审计行落库 | 真实 PG 的 `affected` / `version` / `updated_at`；Redis 缓存键删除 |
| `data-scope.rls.int-spec.ts`                         | 同连接事务边界 reset；策略表匿名读；`sys_deleted` 非 ALL 读                               | GUC 不泄漏；策略表不被 RLS 阻断；deleted 行按 deleted_by 过滤      |
| `deleted.recycle.pg.int-spec.ts`                     | recover/deleteMany 的 scope 与 SYS_USER 高角色限制                                        | 恢复/物理删除的允许/拒绝矩阵                                       |
| `device.user-device.monitor.pg.int-spec.ts`          | 设备反查 scope 过滤                                                                       | active/history 只返回 scope 内用户                                 |

### 8.4 多账号 / 多 realm / 权限矩阵

- 使用现有 `apps/server/apps/api/test/api/helpers/account-matrix.ts` 的 root / developer / delegatedAdmin / admin / visitorOnly / visitorBusiness / multiRole / disabled；策略 API 用 `seedPermissionChainUser` 精确授予 policy 权限，避免依赖 seed 菜单。
- app realm 的 HTTP 登录当前不可用（P1-8 未落地），因此 app realm 的 realm 门用 service 单测覆盖；不要伪造 app realm AT 打 HTTP（会与 40121/40122 的观察/强制开关混淆）。
- 多 realm 数据权限：app realm 用户 + admin 角色 junction / admin 用户 + app 角色 junction 的单测覆盖，证明 `computeForUser` 的 realm 过滤不泄漏。
- 权限矩阵的 least-privilege actor 使用「有角色、零权限」的 bare user；不要用 visitor（visitor 有只读后缀特例，会掩盖 40105）。

### 8.5 边界与负面用例

- `clientType` 非法 / `realm` 出现在 body / `status` 出现在 PATCH / 空 PATCH（只有 reason）→ 40099。
- `expectedVersion` 大于当前 / 小于当前 / 非整数 → 40003 或 40099（按语义：格式错 40099，版本不匹配 40003）。
- `reason` 只含空白 → 40099。
- `sources` 的 `invalid` 只在 DB 脏值时出现；API 写路径不应产生 `invalid`。
- 停用端后 refresh / AT 校验返回 40122（既有行为回归）；不要在本批改变错误码。
- 公开端点 / SSE 不进入矩阵执行；若扫描器误收，drift spec 红。

## 9. 实施顺序与依赖

| 顺序 | 子项                                                 | 依赖                           | 产出                                                     |
| ---- | ---------------------------------------------------- | ------------------------------ | -------------------------------------------------------- |
| A1   | 契约 + 错误码 + 校验常量 + 类型                      | 无                             | contract 快照更新；A4 落地后 `contract:permissions` 转绿 |
| A2   | 迁移 + 实体 + 仓库                                   | A1 的 `version`/可空语义       | 迁移 up/down 可逆、repo 版本写                           |
| A3   | 运行时解析 + 配置 env + 启动诊断                     | A2                             | `resolveWithSources` / sources / diagnostics             |
| A4   | 管理 service + controller + DTO + 模块               | A2/A3 + A1 权限码              | 策略端点可调用                                           |
| A5   | 权限/菜单 seed + 审计事件 + 操作日志标题             | A1/A4                          | developer/admin 授权、审计落库                           |
| A6   | OpenAPI 导出 + api-types 生成                        | A4                             | `openapi.json` / `schema.d.ts`                           |
| A7   | 批次 A 单测/API/集成 + 门禁                          | A1-A6                          | 批次 A 验收                                              |
| B1   | 匹配器下沉 + admin 通配 + `orRole` 决策 + 端口 drift | A1                             | 一套匹配器                                               |
| B2   | 矩阵扫描器扩面 + expectations + API 执行             | A4（新 controller 进入扫描面） | app-domain 执行级拒绝                                    |
| B3   | 设备/deleted scope + realm-aware data scope          | A1（权限码不变）               | 边界端点 40105 矩阵                                      |
| B4   | RLS 运行时补强                                       | B3                             | 事务边界/策略表豁免用例                                  |
| B5   | `getDataScope` 消费方 + 端口注释 + ABAC 触发条件     | B3/B4                          | ALS 走端口                                               |
| B6   | 全量门禁 + 留痕                                      | A7/B1-B5                       | prepush / docs / 迁移复跑                                |

**并行建议**：A2-A6 由一个 Agent 串行（同文件链）；B1 与 B2 可两个 Agent 并行（contract 快照串行提交）；B3/B4/B5 可一个 Agent 串行（都动 system/guards）。每批结束跑一次 `pnpm -C apps/server test`，B 批结束跑 `test:integration` 与 `prepush`。

## 10. 验收判据

### 10.1 批次 A

- [ ] `GET` 列表返回 `ClientTypeList` 全量，每项有派生 `realm`、生效值、`sources`、`version`、`updatedAt`；缺行端合成 `version=0`。
- [ ] `PATCH` 只改显式字段；`null` 恢复继承；`version` 每次 +1；`updatedAt` 变化；写后同实例 `resolve` 立即返回新值。
- [ ] 版本不匹配 → 40003；并发同版本恰一成功；缺行 upsert 用 `expectedVersion=0`。
- [ ] `maxSessions` / TTL / 枚举 / reason / 自锁保护 / device-sign 地板全部按 §4.4 拒绝或放行。
- [ ] root/developer 20000；admin 只读；零权限/visitor 40105；app realm service 层 40105。
- [ ] `sys_log_operate` 有 who/what/why；`[AuthAudit] policy_update` 含 actor/clientType/reason/version。
- [ ] 停用端后旧 AT 40122；重新启用后同一 AT 恢复（策略门语义，不是撤销）。
- [ ] 迁移 `up → 重复 up → down → up` 在隔离库通过；DOWN 回填后旧代码可读。
- [ ] `openapi.json` / `schema.d.ts` 与代码一致；`contract:routes` / `coverage` / `permissions` / `i18n` / `lint` 绿。
- [ ] env 优先级测试矩阵全绿；启动日志打印每端生效值与 source；非法 env/DB 值有 warn/error 且不阻断登录。
- [ ] seed parity：`sys_menu` 各权限点 element 行 + developer/admin 授权与 contract 权限码一致。

### 10.2 批次 B

- [ ] contract 的 `permission-match` 单测覆盖精确/通配/反向/`*`/AND/OR/orRole；server guard 与 admin store 都使用同一函数（grep 无第二份实现）。
- [ ] `orRole` 无生产调用方；drift spec 证明 guard/interceptor 只依赖端口与 contract 纯函数。
- [ ] 生成式矩阵执行 `auth-system` + `app-domain`；零权限 actor 全部受控拒绝；公开/SSE 不执行；延后 handler 有 owner/reason/expiresAt；无悬空/过期登记。
- [ ] 设备反查/history/by-id 写按 scope 拒绝越界；`deleted.recover`/`deleteMany` 按 deletedBy/ALL + SYS_USER 高角色限制；`recoverMine` 不回归。
- [ ] RLS：`walnut_app` 非 superuser/非 bypassrls/非表 owner；FORCE RLS；anonymous fail-closed；同连接事务边界 reset；`auth_client_policy` 匿名读成功。
- [ ] `getDataScope` 由 ALS 拦截器消费；fake provider 可替换；realm 不一致返回 CUSTOM 空集；端口抛错 fail-closed。
- [ ] 数据权限单测：app realm 用户不获得 admin 角色/data scope；admin 用户不获得 app 角色。
- [ ] `pnpm -C apps/server test` / `test:integration` / `pnpm types:check` / `pnpm lint` / `pnpm walnut boundaries` / `pnpm walnut format:check` / `pnpm prepush` 全绿。

### 10.3 文档与留痕

- [ ] `pnpm walnut lint:docs-refs`、`pnpm walnut lint:doc-ts`、`pnpm walnut build:docs` 绿。
- [ ] 本文件不写会腐烂的计数；新增路径都在 fenced 块或标注 `(新)`。
- [ ] `overnight-worklog.md` 按 §12 模板追加；遗留 ID 用 `R2-N`；新增 `TODO`/`FIXME` 必须带 `R2-N`。

## 11. 风险与回滚

| 风险                                          | 影响                         | 缓解                                                                            | 回滚                                                  |
| --------------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------- |
| 配置列改可空后旧代码读到 NULL                 | 旧实例把 null 当值，策略异常 | 同批发版；DOWN 先回填默认再回旧代码；发布检查清单写明顺序                       | 先 `down` 回填，再回旧代码                            |
| `version` 乐观锁让 admin 下轮/脚本写入失败    | 配置改不动                   | 本轮无 UI；API 文档明确 `expectedVersion`；40003 文案提示刷新重试               | 去掉版本条件（临时）或重试读-改-写；不回退迁移        |
| 停用当前端/最后一个 admin 端导致自锁          | 管理面不可用                 | 自锁保护（40099）；至少保留一个 admin 端；root 可通过 DB 应急                   | 手工把 `status=true` 写回（运维通道），再走 API       |
| 策略写权限过宽                                | 安全档位被降级               | 独立权限码；seed 只给 developer 写、admin 只读；reason + 审计；device/sign 地板 | 收回 role_menu grant；用审计回放恢复字段              |
| env 语义变化（NULL 继承）让生效值与旧部署不同 | 行为变化                     | 启动日志打印每端生效值 + source；新增 env 都是可选；迁移只归一未编辑行          | 把字段写回显式值（PATCH）或 `down` 回填               |
| 矩阵扩面把公开/限流/SSE 端点误判              | CI 假红                      | 扫描器排除 public/SSE；pre-emption 登记；单 session；随机 UUID/空 body          | 把误判 handler 移入 DEFERRED 并写原因；修扫描器后移除 |
| 设备严格 scope 阻断共享设备管理               | 运维不便                     | 严格口径只作用于反查/by-id 写；root/developer/ALL 可过；文档写明                | 回退 B3 的 device scope 代码；保留角色门              |
| `SYS_USER` recover 收紧到 root/developer      | 普通管理员不能恢复账号       | 高角色目标风险优先；root/developer 可操作；审计留痕                             | 回退 service 判定；或给 admin 单开审批通道（另批）    |
| RLS 策略表被误加 RLS                          | 登录链读策略失败             | `auth_client_policy` 继续豁免；RLS spec 断言匿名读成功                          | 移除误加策略/`DISABLE RLS`；重启实例                  |
| 多实例策略缓存 60s                            | 其它实例最长 60s 旧值        | 单实例口径；写后本地失效；R3 再做跨实例事件总线                                 | 重启实例或等待 TTL                                    |

## 12. 留痕模板

按 `overnight-worklog.md` 的约定，在当日节内追加；不新建文件、不改历史行。

```text
### Auth R2 授权与策略管理（批次 A/B）

#### 范围与前置
- 输入：plans/auth-r2-policy-management-plan.md（本文件）；基线 <commit>；工作区状态 <clean/dirty 说明>
- 本批只做 <批次号>；未做项见遗留登记

#### 阶段表
| 阶段 | 内容 | 执行 | 状态 | commit |
| --- | --- | --- | --- | --- |
| A1 | 契约/错误码/校验常量 | Agent | 已完成 | <hash> |
| A2 | 迁移/实体/仓库 | Agent | 已完成 | <hash> |
| A3 | 运行时解析/诊断 | Agent | 已完成 | <hash> |
| A4 | 管理 service/controller/DTO | Agent | 已完成 | <hash> |
| A5 | 权限 seed/审计 | Agent | 已完成 | <hash> |
| A6 | OpenAPI/api-types | Agent | 已完成 | <hash> |
| A7 | 批次 A 测试/门禁 | Agent | 已完成 | <hash> |
| B1 | 匹配器下沉/admin 通配 | Agent | 已完成 | <hash> |
| B2 | 矩阵扩面 | Agent | 已完成 | <hash> |
| B3 | 数据权限边界 | Agent | 已完成 | <hash> |
| B4 | RLS 运行时 | Agent | 已完成 | <hash> |
| B5 | getDataScope 消费方 | Agent | 已完成 | <hash> |

#### 决策记录
1. <实际拍板/偏离计划之处；偏离必须写「为什么」与「影响面」>

#### 遗留登记
| ID | 来源 | 级别 | ROI | 处理 | 说明 |
| --- | --- | --- | --- | --- | --- |
| R2-1 | <来源> | P? | 高/中/低 | 本轮做/下轮/登记不实施 | <原因与触发条件> |

#### 门禁记录
- `<命令>`：<结果摘要，含耗时；不要只写「绿」>
- 迁移：<名称 + up/down/重复 up 结果>
- 回滚演练：<命令 + 观测结果>
```

留痕硬要求：

- 每条 commit 对应到本文件的子项编号；实现与计划不一致时，先在「决策记录」写偏差，再改代码。
- 验收命令与输出摘要必须出现在「门禁记录」；不允许只写「已测试」。
- 新增 `TODO` / `FIXME` 必须带 `R2-N` 遗留 ID。
- 不写会腐烂的计数（用例数只在当次门禁记录里出现）。

## 13. 需拍板项（含推荐默认）

| 编号 | 问题                                                             | 推荐默认                                                                                             | 备选与影响                                                                            |
| ---- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| D-1  | 策略权限放在 `system:auth:policy:*` 还是 `app:auth:policy:*`     | **`system:auth:policy:*` + `/system/auth/policy`**：系统级安全配置，与 `sys_menu` 的 system 目录一致 | `app:*`：与站点设置同域，语义偏「业务配置」；迁移/seed 也要跟着 app 域走              |
| D-2  | 是否复用 `app:setting:update` 作为策略写权限                     | **不复用**：独立 `system:auth:policy:update`；seed 只给 developer 写、admin 只读                     | 复用：少几个权限码，但「能改站点设置」=「能关设备/签名」，越权面太大                  |
| D-3  | 配置列保持 NOT NULL 还是改可空 + NULL 继承                       | **可空 + NULL 继承**：真正兑现「行值 > env > 默认」，修 W-26                                         | 保持 NOT NULL：迁移小，但种子行存在时 env 永远不生效，只能把 env 文档写成「无行兜底」 |
| D-4  | 乐观锁用 `version` 还是 `updated_at`                             | **`version integer`**：整数比较、并发语义清晰、wire 稳定                                             | `updated_at`：少一列，但时间精度/时区/序列化比较易错，且无法表达「期望不存在」        |
| D-5  | 乐观锁冲突用新码 40003 还是复用 40000                            | **新码 40003 `BAD_REQUEST_DATA_STALE`**：客户端可区分「刷新重试」与「参数错」                        | 复用 40000：不动 contract/i18n/ErrorMap，但前端只能靠文案猜                           |
| D-6  | 是否给所有配置字段加 env                                         | **加**（布尔/数值/枚举全部可选）：优先级语义统一，部署可零行启动                                     | 只加现有 TTL/会话数/新登录/替换范围：布尔字段只能靠 DB 行，语义不统一                 |
| D-7  | admin `hasPermission` 的通配实现放哪                             | **下沉 `@walnut/contract/permission-match`**：服务端与 admin 同一份纯函数                            | 在 admin 复制一份：改动小，但两套语义必然漂移                                         |
| D-8  | `orRole` 是否接线                                                | **不接线**：`@HasRole` 已覆盖角色门；OR 进 permission 会让角色绕过权限                               | 接线：需要显式 `@HasPermissionOrRole` 语义与 least-privilege 评审，另批               |
| D-9  | 设备 by-id 写的 scope 用「当前在线用户」还是「全部历史绑定用户」 | **当前在线用户**：有在线用户则判定，空闲设备按既有权限门放行；历史绑定只用于读过滤                   | 全部历史绑定：设备复用会让部门管理员永久失去管理权，误伤面太大                        |
| D-10 | `SYS_USER` 快照 recover 的权限                                   | **root/developer only**：快照无 role junction，无法做目标角色判定                                    | 按 dept scope：普通管理员可恢复高角色账号，重开提权链                                 |
| D-11 | 矩阵扩面一次全开还是分批 + 登记                                  | **分批 + `DEFERRED_HANDLERS` 登记（owner/reason/expiresAt）**：先 auth-system + app-domain，其余登记 | 一次全开：假红/限流/外部依赖会把门禁变成噪音                                          |
| D-12 | admin 是否授予策略只读                                           | **是**：admin 只读 list/read；写只给 developer/root                                                  | 只给 developer：admin 看不到安全配置，排障成本高；写权限仍不放开                      |

## 14. 非范围与已登记

- **已具备、本批不重复做**：`AuthorizationProvider` 端口、`PermissionMatcher` 通配/`*`/AND-OR、覆盖门禁（含 libs 扫描与豁免登记）、OpenAPI `x-walnut-*` 元数据、数据权限六档 + RLS 运行时基础用例、账号矩阵与 API 测试夹具。
- **本批明确不做**：admin 策略页面/表单/API 函数；miniapp/mobile 真实登录；多实例事件总线；Prometheus 端点；独立 `sys_permission`；ABAC/OpenFGA/Casbin 引擎；JWT key ring/kid；CSRF double-submit；RT 生命周期/legacy sid/会话过期行。
- **文档回写（批次完成后）**：`apps/docs/src/zh-CN/content/roadmap/auth.md` 的 R2 状态与 M2 判据、`apps/docs/src/zh-CN/content/backend/permissions/` 的授权/数据权限页、`apps/docs/src/zh-CN/content/backend/configuration.md` 的 `AUTH_CLIENT_*` 段 —— 只改与事实不符处，不复制本计划正文；新增页面按 `apps/docs/AGENTS.md` 登记侧边栏（本文件按用户要求不改侧边栏）。

## 批次 A 实施记录

> 2026-12-12 · 实施 Agent · 基线 HEAD `fcbf6e3b` + 并行工作区改动
> 范围：只做批次 A（策略可运营），不含批次 B / admin UI。**未 commit、未 push。**

### 文件清单

契约：

```text
packages/platform-any/contract/src/client.ts
packages/platform-any/contract/src/routes.ts
packages/platform-any/contract/src/permissions.ts
packages/platform-any/contract/src/response-code.ts
packages/platform-any/contract/src/validation.ts
packages/platform-any/contract/src/index.ts
packages/platform-any/contract/src/index.test.ts
packages/platform-any/contract/src/__snapshots__/index.test.ts.snap
```

服务端（迁移 / 实体 / 仓库 / 运行时 / 管理面 / 装配）：

```text
apps/server/apps/api/migrations/1793500000000-AuthClientPolicyManagement.ts
apps/server/libs/auth/src/modules/client/client-policy.service.ts
apps/server/libs/auth/src/modules/client/client-policy-admin.service.ts
apps/server/libs/auth/src/modules/client/client-policy.env.ts
apps/server/libs/auth/src/modules/client/client-policy.validation.ts
apps/server/libs/auth/src/modules/client/client-policy.diagnostics.ts
apps/server/libs/auth/src/modules/client/client.module.ts
apps/server/libs/auth/src/modules/client/entity/client-policy.entity.ts
apps/server/libs/auth/src/modules/client/repo/client-policy.repo.service.ts
apps/server/libs/auth/src/index.ts
apps/server/apps/api/src/modules/system/auth-policy/auth-policy.controller.ts
apps/server/apps/api/src/modules/system/auth-policy/dto/auth-policy.dto.ts
apps/server/apps/api/src/modules/system/system-http.module.ts
```

审计 / 权限 / seed / 错误码：

```text
apps/server/libs/auth/src/modules/audit/auth-audit.service.ts
apps/server/libs/const/src/decorator/logOperate.ts
apps/server/libs/exceptions/src/base/400.ts
apps/server/libs/app-domain/src/error/error.controller.ts
apps/server/apps/api/src/i18n/zh_CN/response.json
apps/server/apps/api/src/i18n/en_US/response.json
apps/server/db/seed/sys_menu.json
apps/server/db/seed/sys_role_menu.json
```

为满足批次 A 语义而触达的两个既有文件：

```text
apps/server/libs/decorators/src/transformer/base/boolean.transformer.ts
apps/server/libs/auth/src/modules/jwt/jwt-access.guard.ts
```

生成物：

```text
apps/server/openapi.json
packages/generated/api-types/src/schema.d.ts
```

测试：

```text
apps/server/libs/auth/src/modules/client/__tests__/client-policy.service.spec.ts
apps/server/libs/auth/src/modules/client/__tests__/client-policy.admin.service.spec.ts
apps/server/libs/auth/src/modules/client/__tests__/client-policy.env.spec.ts
apps/server/libs/auth/src/modules/client/__tests__/client-policy.validation.spec.ts
apps/server/libs/auth/src/modules/client/__tests__/client-policy.diagnostics.spec.ts
apps/server/libs/decorators/src/field/__tests__/field-constraints.spec.ts
apps/server/apps/api/test/architecture/client-policy-seed.parity.spec.ts
apps/server/apps/api/test/architecture/auth-client-policy.seed.drift.spec.ts
apps/server/apps/api/test/integration/auth/auth.policy-schema.pg.int-spec.ts
apps/server/apps/api/test/integration/auth/auth.client-policy.crud.pg.int-spec.ts
apps/server/apps/api/test/api/system/auth-client-policy.api-spec.ts
apps/server/apps/api/test/api/app/error/error.api-spec.ts
```

### 决策记录（与计划的偏差）

1. **新增 env 不改 `auth.config.ts` / `validation.ts` / `process.d.ts`**：R1 正占用这三个文件。批次 A 用 `client-policy.env.ts` 直接解析原始 `process.env`（只读、纯函数、可单测），优先级语义与计划一致（行值 > env > 默认）。**遗留 R2-1**：R1 落地后把 `AUTH_CLIENT_ALLOW_CONCURRENT` / `AUTH_CLIENT_SHARE_TOKEN` / `AUTH_CLIENT_REQUIRE_*` 迁入 `auth.config.ts` + 启动校验 + `ProcessEnv` 声明，并补 `auth.config.spec.ts`；本批以 `client-policy.env.spec.ts` 覆盖同一解析口径。
2. **迁移时间戳用 `1793500000000`**：计划建议的 `1793490000000` 已被并行的小程序微信迁移占用。迁移仍满足幂等 up / down 回填 / 配置列可空 / 逐字段归一 / CHECK 可回滚。
3. **`179349` 之后的 miniapp 档位**：微信迁移显式写入 `on_new_login='replace'`（`replace_scope` 等于默认值，被本批归一为 NULL）。这不是批次 A 的数据，测试按「miniapp 允许 replace / 其余 NULL」断言；API/集成用例的复位逻辑会恢复该基线，避免污染后续 spec。
4. **`jwt-access.guard` 放行 40122**：`policy.status=false` 时 `validateAccessPayload` 抛 `ClientNotAllowed(40122)`，但 guard 旧 allowlist 只放行 40120/40121/40123，HTTP 被改写成 40101。批次 A 的验收判据要求停用端旧 AT 返回 40122，故把 40122 加入 allowlist 并保留其余错误收敛为 40101。
5. **boolean 字段请求变换保留 `undefined`**：`@WalnutAdminDecoratorFieldBoolean` 旧实现把缺省键物化成 `null`，PATCH 无法区分「没传」与「显式继承」。改为按 `TransformationType` 分方向：请求保留 `undefined`，响应仍 `undefined → null`（wire 不变），并补字段装饰器单测。
6. **最后一个 admin 端自锁只在单测覆盖**：HTTP 用例的 AT 均为 `admin-web`，停用 admin-web 会先被「当前请求端自锁」挡住；构造 `admin-desktop` AT 需要额外登录夹具，本批未扩。单测已覆盖「同 realm 无其它启用端 → 40099」，HTTP 覆盖「当前请求端 → 40099」。
7. **`AuthAudit` 的 API 断言用进程内计数器**：vitest 模块图里同一服务可能有多份类副本，实例/原型 spy 会漏；`policy_update` 事件字段（actorId / clientType / reason / before-after version）由 `client-policy.admin.service.spec.ts` 的 `emit` 入参用例逐字段断言。

### TDD 红 → 绿

- 红：新语义落地前先跑旧 `client-policy.service.spec.ts` → `10 failed | 8 passed`（env 不再经 `auth.config` 的默认值，sources / NULL 继承尚未实现）。
- 绿：改写为逐字段优先级 / NULL 继承 / invalid source / floor / 版本与诊断用例后，`__tests__` 目录 `63 passed`。
- 集成/API 红→绿过程中修掉的真实问题：旧 `ck_client_policy_max_sessions` 与新增 CHECK 同名语义（断言改为前缀匹配）；miniapp 的 `replace` 来自并行迁移（修正基线）；API 多 client 触发 `device/initial` 42900（改为单设备多账号切 AT）；同 client 登录需先 `setAuth(null)`（否则 anon 发双因子签名 → 40112）；同账号二次登录 40109（visitor 先换角色再登录）；40122 被 guard 改写（见决策 4）；审计观测面（见决策 7）。

### 门禁记录（本次执行）

- `pnpm exec vitest run --config ./apps/api/vitest.config.ts libs/auth/src/modules/client/__tests__`：6 文件 / 63 用例通过（含新增 env / validation / diagnostics / admin service）。
- `pnpm exec vitest run ... client-policy-seed.parity.spec.ts libs/decorators/.../field-constraints.spec.ts`：19 用例通过。
- `pnpm exec vitest run --config ./apps/api/vitest.config.integration.ts`（策略两份 spec）：2 文件 / 15 用例通过；globalSetup 已执行 migration → undo 全部 → 重跑（迁移可逆性）。
- `pnpm exec vitest run --config ./apps/api/vitest.config.integration.ts apps/api/test/api/system/auth-client-policy.api-spec.ts`：14 用例通过（CRUD / 乐观锁并发 / NULL 继承 / VisitorDeny / 审计 / 40122 / sys_log_operate）。
- `pnpm exec vitest run --config ./apps/api/vitest.config.integration.ts apps/api/test/api/auth/authorization-matrix.api-spec.ts`：10 用例通过（新 controller 自动进入 auth-system 矩阵）。
- `pnpm walnut contract:routes`：扫描 50 controller / 219 路由 / 159 常量，全量对齐。
- `pnpm walnut contract:permissions`：887 源文件 / 142 装饰器实参 / 119 contract 权限码，双向对齐。
- `packages/platform-any/contract`：`pnpm exec vitest run -u` → 55 用例通过、5 个快照更新（响应码 / 权限码 / 路由 / 校验常量 / 来源枚举）。
- `pnpm -C apps/server openapi:export` → `pnpm -C apps/server openapi:generate`：`openapi.json` 与 `schema.d.ts` 重导出；4 个新 operation 均带 `x-walnut-permission`，DTO 字段 nullable / min / max 与实现一致。
- `pnpm -C apps/server types:check`：**本批文件 0 错**；全仓剩余错误全部落在并行工作区的 auth 测试 / token key-ring / socket 等文件（示例：`wechat-login.api-spec.ts`、`client-account.api-spec.ts`、`admin-target-protection.api-spec.ts`、`mfa.cache.spec.ts`、`socket.middleware.spec.ts`），与本批无关。
- `pnpm exec eslint <本批文件>`：0 error / 0 warning。
- `pnpm walnut lint:seed`：本批新增的菜单 / 角色授权行通过；唯一失败是并行微信批次的 `sys_dict_data.json` 缺 `wechat` 值（与本批无关）。
- `pnpm walnut format:check`：本批文件逐个 `oxfmt --check` 通过；全仓命令仍列出并行 Agent 的未格式化文件。

### 遗留登记

| ID   | 来源                | 级别 | 处理          | 说明                                                                                          |
| ---- | ------------------- | ---- | ------------- | --------------------------------------------------------------------------------------------- |
| R2-1 | R1 占用 config 文件 | P2   | 下轮          | 新 env 键迁入 `auth.config.ts` + `validation.ts` + `ProcessEnv`；本批解析口径已隔离可复用     |
| R2-2 | 批次 A 测试         | P3   | 下轮（UI 批） | `admin-desktop` AT 登录夹具；补「停用最后一个 admin 端」的 HTTP 用例                          |
| R2-3 | 并行工作区          | P2   | 合并后        | 全量 `types:check` / `lint:seed` / `format:check` / `test:integration` 需在微信批次合入后复跑 |
| R2-4 | 生成物              | P3   | 发版前        | `openapi.json` 含并行微信端点；合并后按统一代码状态重导，避免提交半批 diff                    |

### 批次 B 完成情况

- 权限匹配器下沉 / admin 通配 / 生成式矩阵扩面 / 设备与 deleted 数据权限边界 / RLS 运行时补强 / `getDataScope` 消费方均已按上表 B1–B5 落地；`getDataScope` 端口与 orRole 接线也已接入。此处旧「未做」记录作废。

## 批次 A Review

> 2026-12-12 · Review Agent（第三轮）· 复审范围：批次 A（策略 CRUD + 契约 + 集成）。
> **未 commit、未 push。** 工作区另有并行 R1 / 小程序改动；本 review 未修改 token / config / wechat 文件。

### 结论

批次 A 的策略语义（row > env > default、NULL = 继承、status 不继承、floor 只约束未配置端、非法值 invalid 回落）、乐观锁 / 缺行 upsert / PATCH 三态、权限与审计、after-commit 缓存失效、40122 放行、迁移 / 契约 / seed parity 与计划一致，**未发现 P0**。

本轮修复 3 个 P1（均先写失败测试再修）：

| ID   | 位置（修前）                                                                       | 影响                                                                                                                                                                                                                                                                                  | 修复                                                                                                                                                                                                                                                                                                                                                                    |
| ---- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1-1 | `apps/server/libs/auth/src/modules/client/client-policy.service.ts:307`            | 运行时 `maxSessions` 只判 `> 0`：行 / env 的 `101` 被当作合法值，以 `source=row/env` 生效；与 §4.3「超上限 = 非法」及 DTO / contract 的 `[1,100]` 不一致，部署 env 或直改库可突破会话上限                                                                                             | 改用 `CLIENT_POLICY_MAX_SESSIONS_MIN/MAX` 判定（`client-policy.service.ts:308`）；新增单测 `client-policy.service.spec.ts:223`（101 → 默认 5 + `invalid`；100 仍合法）                                                                                                                                                                                                  |
| P1-2 | `apps/server/libs/auth/src/modules/client/client-policy-admin.service.ts:343`      | 停用端自锁是**跨行**不变量，但 `findAllRows` 无锁：两个并发 `PATCH /:clientType/status` 各停用一个 admin 端（admin-web 停 desktop、desktop 停 web）会同时通过「还有其它启用端」检查并各自提交 → 两个 admin 端同时停用、管理面自锁；行级 version 乐观锁只保护同一行，护不住这个场景    | repo 新增 `findAllRows(em, { lock: true })`（活跃事务内 `pessimistic_write`，与 refresh repo 同口径，`client-policy.repo.service.ts:73`），service 在判定前加锁（`client-policy-admin.service.ts:345`）；新增真实 PG 并发用例 `auth.client-policy.crud.pg.int-spec.ts:249`：修前 B 立即成功（用例红），修后 B 阻塞、A 提交后重读并 40099，最终 desktop=false / web=true |
| P1-3 | `apps/server/apps/api/test/integration/auth/auth.policy-schema.pg.int-spec.ts:241` | schema spec 断言四端配置列物理 NULL，依赖「本 spec 先于其它 spec 执行」；同一集成库上 `client-account.api-spec.ts` 恢复基线时写 `share_token=false`、并行迁移 spec 重放 179344/179347，全量 `test:integration` 会红（实测 `admin-desktop.share_token: expected false to equal null`） | `179350` 用例组新增 `beforeAll`：补回四行 → 还原 179350 前的逐字段默认值 → 重放 179350 `up`（同时覆盖重复 up 幂等）→ 恢复 179349 的 miniapp=replace 基线；断言验证迁移本身且与执行顺序无关。已在「先跑 client-account 再跑本 spec」下验证通过                                                                                                                           |

### P2 登记（本轮未修）

| ID    | 来源             | 级别 | 处理          | 说明                                                                                                                                                                                                                                                                                                                                                                                  |
| ----- | ---------------- | ---- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R2-5  | 启动配置第二解析 | P2   | 合并 R2-1     | `auth.config.ts` 仍把 `AUTH_CLIENT_*` / `AUTH_DEFAULT_ABSOLUTE_TTL_*` 解析成 `client.fallback*` / `absoluteTtl*`，`[AuthConfig]` 启动摘要按这组值打印；真正生效值来自 `client-policy.env.ts` 与 `[AuthClientPolicy]`。两边语义不同（`readNumber` 接受 0/负数且无上限；policy env 把 0 判 invalid），启动日志可能误导。R2-1 迁 env 时删掉 / 改标 fallback 字段，或让摘要直接读策略诊断 |
| R2-6  | `invalidate`     | P2   | 下轮          | 只传 realm 不传 clientType 时清全部缓存（当前无调用方）；按签名语义应收窄到该 realm，或把签名改成「全部 / 单端」二选一                                                                                                                                                                                                                                                                |
| R2-7  | 自锁保护边界     | P2   | 下轮          | 「最后一个 admin 端」只统计**有行**的端；缺行端默认 `status=true` 可用却不算「其它启用端」，所以只剩一条已配置行时无法停用它（过严，不是安全洞）。决定是否把缺行端计入可用集                                                                                                                                                                                                          |
| R2-8  | floor 来源标注   | P2   | admin UI 批   | floor 收紧字段的 `sources` 标成 `row`，但值可能来自另一行的 env / 默认（如 env `AUTH_CLIENT_MAX_SESSIONS`）；UI 显示「继承 / env / 显式」时会误报，可在 source 中区分「realm floor」                                                                                                                                                                                                  |
| R2-9  | 读腿 fail-open   | P2   | 下轮          | `loadRows` 把「取行」与「取 realm 行」放在同一个 try：后者失败会把已读到的行丢掉、回落默认（可能更宽松）。拆成两次读，floor 查询失败时保留 row                                                                                                                                                                                                                                        |
| R2-10 | 列表顺序真源     | P2   | 下轮          | `listEffectivePolicies` 用 `Object.values(ClientType)` 而非 contract `ClientTypeList`；当前同序，未来常量增删可能漂移                                                                                                                                                                                                                                                                 |
| R2-11 | 读端点 realm 门  | P2   | 下轮          | `list` / `read` 未做 admin realm actor 校验（写路径有）；当前 seed 不给 app realm 角色任何 `system:auth:policy:*`，但并行小程序已引入 app realm HTTP 登录，建议 service 层补 `assertAdminRealmActor`（或 controller 传 user）做纵深                                                                                                                                                   |
| R2-12 | 测试缺口         | P3   | 下轮（UI 批） | 无 HTTP「只有 reason / 空 PATCH」用例；无运行时行值 TTL 0 / 59 的 invalid 用例；upsert 的 23505 仅单测 mock，缺两事务真并发；`admin-desktop` AT 夹具仍缺（沿用 R2-2）                                                                                                                                                                                                                 |
| R2-13 | 并行工作区       | P2   | 合并后        | 当前工作区全量 `test:integration` 在 `client-account.api-spec.ts`「app realm 自助注册 40108」独立失败（期望 40108，实际抛非 Http 错误；单独复跑同样失败），不在批次 A 文件面；沿用 R2-3 的「合并后复跑」口径                                                                                                                                                                          |

### 门禁记录（本轮复审）

- `pnpm exec vitest run --config ./apps/api/vitest.config.ts libs/auth/src/modules/client/__tests__`：6 文件 / 65 用例通过（含新增 maxSessions 上限、并发自锁单测）。
- `pnpm exec vitest run --config ./apps/api/vitest.config.integration.ts`（策略两份 spec 一起）：2 文件 / 16 用例通过（含新增自锁并发；schema spec 在 client-account 之后复跑通过）。
- `pnpm exec vitest run ... apps/api/test/api/system/auth-client-policy.api-spec.ts`：14 用例通过。
- `pnpm exec vitest run ... apps/api/test/api/auth/authorization-matrix.api-spec.ts`：10 用例通过（新 controller 仍在 auth-system 矩阵内）。
- `pnpm exec vitest run --config ./apps/api/vitest.config.ts apps/api/test/architecture`：19 文件 / 141 用例通过。
- `pnpm walnut contract:routes` / `contract:permissions` / `contract:i18n` / `contract:coverage` / `contract:lint`：全绿（路由 196 条全覆盖；权限码 119 双向对齐；i18n 含 40003；Spectral 4 finding 全在 allowlist）。
- `packages/platform-any/contract`：55 用例通过（5 个快照未再变）。
- `pnpm -C apps/server types:check`：本批文件 0 错；剩余错误只在并行工作区（`wechat-auth.service.ts`、`mfa.cache.spec.ts`）。
- `pnpm exec eslint` + `oxfmt --check`（本批文件）：0 error / 格式通过。
- `pnpm walnut lint:seed`：本批菜单 / 授权行通过；唯一失败仍是并行微信批次的 `sys_dict_data` 缺 `wechat` 值（R2-3）。

### 复核结论

- 批次 A 可进入合并队列：3 个 P1 已修复并带测试，剩余为 P2 / P3 登记项。
- 明确：**未 commit、未 push**；未修改 token / config / wechat 文件。

## 最终 integration 收口（2026-12-12）

> 范围：179350 把内置策略行归一为 NULL 后，旧迁移重放 spec 的断言过期。**只改测试断言，未改迁移与策略服务，未 commit / 未 push。**

- `auth-residuals-migrations.int-spec.ts` 的 179347 重放用例按 R2 语义修正：`require_cap` 在内置行上
  已归一为 NULL（继承 contract / env 默认，admin-web=true、其余 false），已存在的 admin-desktop 行由
  `ON CONFLICT DO NOTHING` 保留 NULL；用例显式删除后由 179347 回填的 mobile-app 行仍取迁移字面值
  false。
- **R2-13 关闭**：`client-account.api-spec.ts` 的 app realm 自助注册 40108 失败已在小程序 Batch A
  口径下收口（测试改为允许建号 + 授予 app-user），详见 `auth-miniapp-wechat-plan.md` 的同名记录。
- 复跑：全量 integration 命令 62 files / 571 tests 全绿；server 全量单测 228 files / 1998 passed + 1 skipped；`types:check` 0 error；docs 门禁与 `oxfmt --check` 全绿。**未 commit / 未 push。**

## 批次 B 实施记录

> 2026-12-12 · 实施 Agent · 基线 HEAD `fcbf6e3b` + 并行工作区改动
> 范围：只做批次 B（授权面收口），不含 R1 批次 3 / 小程序 Batch B。**未 commit、未 push。**

### 文件清单

契约（B1）：

```text
packages/platform-any/contract/src/permission-match.ts
packages/platform-any/contract/src/permission-match.test.ts
packages/platform-any/contract/src/index.ts
packages/platform-any/contract/src/__snapshots__/index.test.ts.snap
packages/platform-any/contract/tsdown.config.ts
```

服务端授权面（B1 / B2 / B5）：

```text
apps/server/libs/guards/src/authorization/permission-matcher.ts
apps/server/libs/guards/src/authorization/__tests__/permission-matcher.spec.ts
apps/server/libs/guards/src/authorization/authorization.port.ts
apps/server/libs/guards/src/authorization/rbac-authorization.provider.ts
apps/server/libs/guards/src/authorization/__tests__/rbac-authorization.provider.spec.ts
apps/server/libs/guards/src/interceptors/request/als.interceptor.ts
apps/server/libs/guards/src/interceptors/request/__tests__/als.interceptor.spec.ts
```

admin（只改 hasPermission 一个文件；R1 批次 3 的 store 文件未动）：

```text
apps/admin/src/store/modules/user/user-permission.ts
apps/admin/src/store/modules/user/__tests__/user-permission.test.ts
```

矩阵扩面（B2）：

```text
apps/server/apps/api/test/api/auth/authorization-matrix.scan.ts
apps/server/apps/api/test/api/auth/authorization-matrix.expectations.ts
apps/server/apps/api/test/api/auth/authorization-matrix.api-spec.ts
apps/server/apps/api/test/architecture/authorization-matrix.scan.drift.spec.ts
apps/server/apps/api/test/architecture/authorization-port.drift.spec.ts
```

数据权限 / RLS / Provider（B3 / B4 / B5）：

```text
apps/server/libs/system/src/data-scope/data-scope.service.ts
apps/server/libs/system/src/data-scope/__tests__/data-scope.service.spec.ts
apps/server/libs/system/src/device/device.service.ts
apps/server/libs/system/src/device/__tests__/device.service.spec.ts
apps/server/apps/api/src/modules/system/device/device.controller.ts
apps/server/libs/system/src/deleted/deleted.service.ts
apps/server/libs/system/src/deleted/__tests__/deleted.service.spec.ts
apps/server/apps/api/src/modules/system/deleted/deleted.controller.ts
apps/server/libs/identity/src/user_device/shared/user_device.shared.service.ts
apps/server/apps/api/test/integration/data/data-scope.rls.int-spec.ts
apps/server/apps/api/test/integration/data/deleted.recycle.pg.int-spec.ts
apps/server/apps/api/test/integration/device/device.user-device.monitor.pg.int-spec.ts
```

### 决策记录（与计划的偏差）

1. **admin store 冲突**：R1 批次 3 的工作区改动占用 `apps/admin/src/store/**`（access-token / app-security / user-auth）与 `router/guard/**`。经拍板只改 `apps/admin/src/store/modules/user/user-permission.ts`（R1 文件清单不含它），其余 store / router 文件未动；`hasPermission` 改为调用 contract matcher。
2. **app-domain 作用域包含 `libs/app-domain`**：`SharedAliController` / `SharedAreaController` 位于 `libs/app-domain/src/shared/**`，按计划归入 `app-domain` 并执行，不再登记延后。`DEFERRED_HANDLERS` 只剩 `techniques/health` 的 5 个 handler（类级 root/developer 角色门先行，零权限 actor 无可观测的权限门）。
3. **`AppKeyController.getCurrent` 的权限门按路径参数分叉**：`AppKeyCurrentGuard` 只在 `type=RSA_PAIR` 时进入 `app:key:read` 判定，其余类型按登录态放行。矩阵用 `PARAM_VALUES` 给该 handler 配 `type=RSA_PAIR`，让它真实触达权限门；没有把 40099 写成「可接受拒绝」来兜底，`PREEMPTION_CODES` 保持为空。
4. **`isPublic` 当前无样本**：带权限元数据的 handler 里没有 JwtFree/JwtOptional 形态；drift spec 仍保留「公开 + 权限元数据必须登记」的判据，未来出现时先登记再放行。
5. **签名变化**：`SysDeletedService.recover(payload, actorUserId, em)`、`deleteMany(ids, actorUserId, em)`；`SysDeviceService.getCurrentActiveUser(id, actorUserId)`、`getHistoryUsersByDeviceId(id, actorUserId)`、`lock/unlock/ban/unban(id, actorUserId, em?)`。内部清理仍用 `deleteRealMany`（无 actor；只出现在测试清理 / 内部编排）。
6. **设备 scope 边界**：反查/history 按行过滤；by-id 写按**全部当前在线用户**判定（同一设备多行 `left=false` 时任一越界即 40105，D-9），无在线用户时要求 actor ∈ root/developer/admin；设备 `read` / `lock` / `unlock` / `ban` / `unban` 与 `list` 统一由 root/developer/admin 角色门收口（`sys_device` 无 `user_id` 列），service 侧保留同口径保守判据；SYS_USER 快照的 `recoverMine` 与 `recover` 共用高角色门（属主身份不能自助恢复账号）。
7. **`getDataScope` 每次请求读用户行**：按计划做 realm / clientType 一致性校验，代价是每请求一次 `sys_user` 读（system 事务）。登记 R2-14，后续可把 realm 校验合并进 DataScopeService 的描述符缓存。
8. **`getAllUsersByDeviceId` 返回类型收窄**：原 `Object.assign` 推断成 `{ lastActiveAt }`，设备 scope 过滤需要 `id`；改为 `IUserDevicePopulatedUser & { lastActiveAt }`，运行期形状不变。
9. **`orRole` 不接线（D-8）**：纯函数保留在 contract；`authorization-port.drift.spec.ts` 静态扫描生产代码，出现 `matchesWalnutAdminPermissionRequirement(...)` 调用即红。
10. **RLS 只补运行时用例**：`auth_client_policy` 保持豁免、RLS 构造器与注册表形状未改；新增的只是事务边界 / 策略表匿名读 / `sys_deleted` scope 断言。
11. **visitor 白名单是上限不是授权**：permission guard 的 visitor 分支先判后缀白名单，再要求 effective 权限集实际授予该权限串（复用普通分支 matcher，AND/OR 一致）；在线用户列表/详情、登录日志、用户列表、宿主机指标另加显式 `VisitorDeny`（固定 40105，不与角色门 40106 混用）。

### 运行时越权边界收口（R2-B Review，2026-12-12）

- **设备私有面**：`read` / `lock` / `unlock` / `ban` / `unban` 补 root/developer/admin 角色门；自定义角色即使持有 `system:device:read` 或 lock/ban 权限也只会得到 40106。设备 by-id 写的数据权限判定改为读取**全部** `left=false` 监控行（`findActiveUsersByDeviceId`），逐个 `isUserInScope`；空闲设备不再无条件放行，要求 actor ∈ root/developer/admin（controller 角色门 + service 保守判据双保险）。
- **visitor**：后缀白名单只作上限，必须由 effective 权限集实际授予；`/app/monitor/user/list|read`、`/system/log/auth/list`、`/system/user/list`、`/app/monitor/server/*` 显式 `VisitorDeny`。monitor server 的类级 `VisitorDeny` 写在 `@HasRole` 之后（装饰器自下而上），确保 visitor 先命中 40105 而不是角色门的 40106。
- **回收站**：`POST /system/deleted/me/recover` 恢复 `SYS_USER` 快照时复用 `assertCanManageSnapshot` 高角色门；非 root/developer 属主 40105，快照与账号均不复活。
- **快照/生成物**：`openapi.json` 补 5 个设备写/读 operation 的 `x-walnut-role` / `x-walnut-role-mode`。
- **TDD 红 → 绿**：红测先落 `device.service.spec`（空闲设备放行、单行 scope）、`device.api-spec`（自定义 read / 空闲设备写）、`visitor-semantics`（monitor/log/user/monitor-server 20000）、`deleted.api-spec`（非 root 属主恢复 SYS_USER 20000）；实现后定向 5 + 13 + 8 全绿，设备 scope 真实 PG 集成 21/21、授权矩阵 12/12、architecture 22 文件 / 169 用例、相关单测 60/60。

#### 复验 P2 收口（2026-12-12）

| 项                                       | 处置                                                                                                                                                                                                                                                                                        | 证据                                                                                 |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| P2-2 visitor user read 只断言 code       | 断言补全：读本人详情必须 20000 且 `data.id` = visitor；读他人详情必须 40401。红测复现根因：`mergeWalnutDataScopeFindWhere` 对象展开让 scope 的 `id` 覆盖 base 的 `id`，`readById` 任意 id 都返回当前用户行。修为同列 `And(Equal(...), Equal(...))` 合取（`id = A AND id = B` 恒假 → 404）。 | authorization-matrix 12/12；data-scope 单测 37/37；data-scope/user/deleted API 57/57 |
| P2-4 覆盖门禁把 SetMetadata 当授权       | 门禁改为双条件：权限元数据 + 能消费元数据的 guard。guard 集合 = `WalnutAdminGuardPermission` + 显式白名单 + 源码传递继承基类的自定义 guard（`AppKeyCurrentGuard` 自动识别）。补 5 条 fixture：裸 SetMetadata 负向、方法/类级 guard 正向、自定义继承正向、无关 guard 负向。                  | permission-coverage drift 16/16；architecture 23 文件 / 184 用例                     |
| P2-5 recoverMine SYS_USER 高角色门无测试 | 补 unit 3 条（非 root/developer 属主 40105 且不恢复、root 属主成功、非 SYS_USER 属主仍放行）+ 真实 PG 1 条（DEPT 属主 40105 且快照/账号均不复活、root 属主恢复成功并清快照）。                                                                                                              | deleted.service.spec 9/9；deleted.recycle.pg.int-spec 10/10                          |

### TDD 红 → 绿

- **admin 通配**：先跑 `user-permission.test.ts` → `TypeError: matchesWalnutAdminPermission is not a function`（contract dist 未重建）；重建 contract 后 6 用例通过。
- **contract 新模块**：首次 `vitest -u` 的 `entries.drift.test.ts` 报 `permission-match` 缺 tsdown entry / barrel 不一致；补 entry 并 build 后 6 文件 / 76 用例通过，公开面快照显式更新。
- **矩阵扩面**：`auth-system` 全绿后 `app-domain` 首跑红 —— `AppKeyController.getCurrent ... → 40099`（随机 UUID 走到「非 RSA_PAIR 放行分支」再被 enum pipe 拒）；加 `PARAM_VALUES` 后 128 个执行 handler（96 + 32）全绿。
- **设备 history**：首跑红 `[]` vs `[targetDeptA]` —— 用例只插了跨部门绑定、没插本部门 `sys_user_device` 行（服务读绑定历史而非 monitor 行）；补 fixture 后 21 用例通过。
- **服务端类型**：首跑 5 个错误（scope 联合类型、`getAllUsersByDeviceId` 的 id 推断、未用常量）；逐项修正后 0 error。
- **deleted scope 单测**：实现后补 6 个用例（owner / ALL / SYS_USER / 整批拒绝）；同批的真实 PG 集成用例覆盖 DEPT actor 拒绝与 root 放行。

### 门禁记录（本次执行）

- `pnpm --filter @walnut/contract exec vitest run`：6 文件 / 76 用例通过（含 permission-match 21 与条目/分发门禁）。
- `pnpm --filter @walnut/admin exec vitest run`：6 文件 / 25 用例通过。
- `pnpm -C apps/server test`：233 文件 / 2025 passed + 1 skipped。
- `pnpm exec vitest run --config ./apps/api/vitest.config.ts apps/api/test/architecture`：22 文件 / 162 用例通过（含新增 authorization-port drift / 矩阵执行计划 drift）。
- 矩阵 API：`authorization-matrix.api-spec.ts` 12 用例通过；执行 `auth-system` 96 + `app-domain` 32 个 handler；`techniques/health` 5 个 handler 登记延后。
- RLS 运行时：`data-scope.rls.int-spec.ts` 12 用例通过（同连接事务边界 / 策略表豁免 / sys_deleted scope）。
- 设备 scope：`device.user-device.monitor.pg.int-spec.ts` 21 用例通过（含 4 个 scope 边界用例）。
- 回收站 scope：`deleted.recycle.pg.int-spec.ts` 9 用例通过（含 3 个管理端 scope 用例）。
- 设备 / 回收站 API 回归：`device.api-spec.ts` 11 + `deleted.api-spec.ts` 7 用例通过。
- 全量 integration：`pnpm -C apps/server test:integration` → 101 文件 / 972 passed + 1 skipped（隔离 PG + Redis DB15；未 FLUSH DB0）。
- `pnpm -C apps/server types:check` / `pnpm --filter @walnut/contract types:check` / `pnpm --filter @walnut/admin types:check`：0 error。
- `pnpm walnut contract:routes`：50 controller / 219 路由 / 159 常量全量对齐；`contract:permissions`：891 源文件 / 142 装饰器实参 / 119 权限码双向对齐；`contract:lint` 4 finding 全在 allowlist；`contract:coverage` 196/196。
- 本批文件定向 ESLint 0 error、`oxfmt --check` 通过。

### 遗留登记

| ID    | 来源 | 级别 | 处理              | 说明                                                                                                                                                                                                                                                       |
| ----- | ---- | ---- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R2-14 | B5   | P2   | 下轮              | `getDataScope` 每请求读一次 `sys_user` 做 realm/ct 校验；可把 realm 校验并入描述符缓存键，或让 DataScopeService 返回 realm 供 provider 比对                                                                                                                |
| R2-15 | B3   | P3   | 登记              | 非 ALL actor 对**不可见**快照的 `recover` 仍是带 scope 读的 40401（不泄露存在性）；显式 40105 只在行可见（own / ALL）时触发。产品若要求统一 40105，需要额外的无 scope 存在性判定                                                                           |
| R2-16 | B3   | P3   | 已收口 2026-12-12 | 设备 HTTP 级边界已补：`read`/`lock`/`unlock`/`ban`/`unban` 与 `list` 同口径 root/developer/admin 角色门；by-id 写逐个校验全部 active monitor 行、空闲设备要求高角色；自定义角色用例（读 40106、空闲设备 lock/ban 40106）与 service 单测/真实 PG 集成均覆盖 |
| R2-17 | B2   | P3   | 登记              | `security` 作用域当前没有带权限元数据的 handler；将来新增时 drift spec 会强制「执行或登记延后」，无需改执行计划                                                                                                                                            |
| R2-18 | B1   | P3   | 发版前            | `@walnut/contract` 新增 `permission-match` 子路径后需要重建本地 dist；admin / 其他 dist 消费者在未 build 时会出现 `is not a function`（本轮已 build，dist 不入库）                                                                                         |
