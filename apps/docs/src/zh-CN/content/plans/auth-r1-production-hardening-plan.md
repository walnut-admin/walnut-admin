# Auth R1 生产化收口实施计划

> **状态**：已完成（工作区；2026-12-13 更新；**2026-12-17 遗留全部关闭**）· 立项 2026-12-11 · 基线 HEAD `fcbf6e3b`。批次 1 / 2 / 3 的代码、测试与文档已收口；文末实施记录保留各批当时的验收读数，未 commit / 未 push 的提交状态以 git 为准。**2026-12-17 追记**：R1 遗留（R1-2A/2B/2C、R1-3C-2..8、R1-4/5）已全部关闭或正式 won't-do，理由与证据见 [遗留台账](./auth-module-audit-2026-12-15-ledger.md) §2；`test:security` 复审修复后最终 **92 specs / 805 tests** 并在本地隔离环境运行（修复波次前基线为 39 specs / 321 tests）。
> **定位**：把 [Auth 路线图](../roadmap/auth.md) 的 R1「生产化收口」拆成可执行批次、文件级改动与机械验收判据，供后续实施 Agent 直接照做。批次口径与历史偏差以 [多端认证与权限升级计划](./auth-multi-client-upgrade-plan.md) 为真源，本文件只补 R1 的执行细节；现状证据以 [认证与权限复审](../review/backend/auth-audit-2026-12-11.md) 与代码为准。
> **读者**：实施 Agent（按批执行）+ 主对话（调度与核验）+ 次日所有者（读遗留）。
> **一句话目标**：让 Auth 的强制开关、密钥轮换、高角色敏感操作与端侧凭据存储四件事达到「生产默认可依赖、可观测、可回滚」，且**不新增数据表**。

## 1. 状态、基线、依赖与范围

### 1.1 基线

- 服务端内核（登录/刷新/会话/MFA/授权/数据权限/多端三维模型）已完成主路径；强制开关、RT reuse、绝对上限、会话管理 API 均有实现与单测。
- 独立审计（`c5763841` 快照）点名的默认配置 P0 与高角色目标保护已在后续提交收口；本计划**不重复**这些已闭合项。
- **本计划写于 `fcbf6e3b` 之后的脏工作区**：工作区有其它 Agent 的并行改动（例如 `AUTH_DEVICE_TRUST_DAYS` 的校验、CI workflow 的调整）。实施任何一批前，先 `git status` + `git diff -- <目标文件>` 确认现状；若目标文件已被并行改动覆盖，按「现状优先、计划只补缺口」处理，不要整段重写。
- 本文引用路径的行号会漂移，一律以文件与符号为准。

### 1.2 依赖

| 依赖                                  | 用途                                                  | 缺失时的处理                                                     |
| ------------------------------------- | ----------------------------------------------------- | ---------------------------------------------------------------- |
| PostgreSQL + Redis（本地 dev 栈）     | 批次 1/2 的 integration / API 用例                    | 按测试夹具文档起栈；缺失时该批验收判「未通过」，不得只跑单测充数 |
| `.env.keys`（根目录，1Password 共享） | 解密 `apps/server/env-local/`（API/integration 需要） | 只在代码与文档里写默认值，不改 `env-encrypted/`（见 §7.2）       |
| `ENV_KEYS` GitHub Secret              | CI 的 DB-backed auth job                              | fork PR 按现有 notice 跳过；合并前在受信环境跑同一组 spec        |

### 1.3 范围

**做**（用户已拍板 ROI = 高 + 中高 + 中）：

1. `AUTH_CLIENT_ENFORCE` / `AUTH_REALM_ENFORCE` 生产化：配置校验、启动日志、存量会话识别与清理、观测、回滚。
2. JWT key ring + `kid`：AT/RT 各自独立的 key ring，签发带 kid、验签按 kid 选 key、轮换/回滚 runbook。
3. 高角色目标 step-up + 审计：root/developer 目标的改密/清密/锁屏重置/禁用，补二次认证与 actor/target/reason 审计字段。
4. admin AT 内存化 + sessionKey 存储降级 + CSRF 核查 + 小程序安全存储边界文档化。
5. 运维收口：日志脱敏机械核查、限流/锁定阈值文档化、指标（40120-40124 / reuse / av 失配 / 活跃会话）、轮换与回滚演练、关键用例进 CI。

**不做**（登记，不在本轮）：

- miniapp / mobile 真实登录（真实端登录属路线图 R5 / P1-8，依赖产品登录路线）。
- 独立 `sys_permission`、策略 CRUD/UI、多实例事件总线、Prometheus 端点（R2/R3）。
- JWT 非对称 / JWKS（路线图触发条件未到；Google 的远程 JWKS 不在此列，保持不动）。
- 审批流（双人复核）：需新表/新角色/新 UI，成本高于本批 ROI；作为触发式登记，见 §14。
- `auth_client_policy` 的任何 schema 变更。

### 1.4 口径

- **默认拒绝 + 可观察**：任何新安全档位先 observe 记录，再 enforce；每个强制开关有回滚路径。
- **零新表、零新列**：本计划全部批次不改数据库 schema；唯一的数据写入是撤销既有 RT 行与清 Redis 会话键。
- **不新增全局 `APP_GUARD`**：守卫顺序是安全语义，`apps/server/apps/api/test/architecture/guard-order.drift.spec.ts` 会拦。
- **不写会腐烂的计数**：本文用「判据 + 真源路径」表达范围，不写包数/端点数/用例数。

## 2. 结论先行（实施前必须知道的六件事）

1. **两个强制开关目前是「无校验的裸 env」**：`AUTH_CLIENT_ENFORCE` / `AUTH_REALM_ENFORCE` 只在 `apps/server/libs/config/src/modules/auth.config.ts` 里被读取，既不在 `EnvironmentVariables`（`apps/server/libs/config/src/validation.ts`），也不在 `ProcessEnv`（`apps/server/libs/types/src/process.d.ts`）。写错值（例如 `AUTH_REALM_ENFORCE=yes`）会**静默回落观察模式**，没有任何启动反馈。R1 的第一件事是让开关变成可校验、可打印、可回滚的部署参数。
2. **`av` bump 不能替代会话清理**：INCR authzVersion 只让旧 AT 失效；跨域 RT 仍在 `auth_refresh_token` 里现役，refresh 依然能换出新 AT。清理必须**撤销 RT 行**（必要时同时删 Redis 会话键）。
3. **realm 强制已经是跨域旧会话的即时闸门**：`apps/server/libs/auth/src/modules/jwt/access-payload.validator.ts` 与 `apps/server/libs/auth/src/modules/refresh/shared/refresh.shared.service.ts` 在开关打开后分别对 AT 校验与 refresh 轮换拒绝（40121）。因此上线顺序可以是「先开强制 → 再清数据」，AT 不会多活。
4. **key ring 的保留期按 RT JWT 的滑动 TTL 算，不是绝对上限**：每次轮换都用当前 key 重签 RT（`updateRefreshToken` / `generateRefreshToken` 都调用 `generateJwtRefreshToken`），只有「改 key 后尚未轮换过的行」需要旧 key，而它们的 JWT 过期时间 ≤ `JWT_REFRESH_TOKEN_EXPIRE`。文档里不要写「保留到绝对上限」这种更宽松但没必要的口径。
5. **AT 内存化的真正难点是 sessionKey，不是 AT 本身**：服务端 `AUTH:SESSIONS` 只存 `SHA-256(sessionKey)`，refresh 不会重发原文（`AuthTokenRotationDTO` 不含 sessionKey）。AT 进内存、sessionKey 丢 = 所有已登录请求在签名守卫处 40112（`sign.guard` 对已登录请求拒绝降级单因子）。方案必须是「AT 只进内存 + sessionKey 进 sessionStorage（+ 同源标签页传递）」，见 §6.1。
6. **桌面壳的 clientType 是一致的**：`apps/desktop/src/main/loopback.ts` 的 `applyDesktopClientTypeHeader` 会把 admin 产物写死的 `admin-web` **改写成** `admin-desktop`（不只是补缺失），所以登录与后续刷新声明一致，`AUTH_CLIENT_ENFORCE` 不会误伤桌面。唯一残留风险是「注入规则上线前就已登录的桌面会话」（RT 行是 `admin-web`，刷新声明 `admin-desktop`）—— 用 observe 日志确认后再切。

## 3. 批次总览

| 批次   | 主题                    | 包含                                                                                                                        | 可独立验收                                  | 依赖                                                          |
| ------ | ----------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------- |
| 批次 1 | **可切强制**            | 开关配置化 + 启动日志 + 存量会话清理工具 + 40120-40124 指标基线 + 上线/回滚 runbook                                         | 是（observe/enforce/回滚三态各有用例）      | 无                                                            |
| 批次 2 | **可轮换 + 可 step-up** | 2A：AT/RT key ring + kid + 轮换 runbook；2B：高角色目标 step-up + 审计                                                      | 是（2A 与 2B 文件面基本不交叉，可并行）     | 批次 1 的 config/validation 改动（避免同文件冲突）            |
| 批次 3 | **端侧凭据 + 运维收口** | 3A：admin AT 内存化 + sessionKey + 刷新恢复；3B：CSRF 结论与小程序存储边界；3C：日志脱敏门禁、阈值文档、指标与 CI、演练记录 | 是（3A 前端可单独回滚；3C 以门禁/文档为主） | 3A 依赖批次 1 的开关语义（401 终态用例）；3C 依赖前两批的产物 |

**建议执行顺序**：1 → 2A ∥ 2B → 3A ∥ 3C（3B 随 3A 一起）。每批一个 Agent、每批至少一个独立 commit；2A/2B 允许两个 Agent 并行，但二者都改 `validation.ts`/`process.d.ts` 时**串行提交**。

## 4. 批次 1：可切强制（开关 + 存量清理 + 观测）

### 4.1 目标

把 `AUTH_CLIENT_ENFORCE` / `AUTH_REALM_ENFORCE` 从「代码里读一下的 env」升级为「部署可审计的安全档位」：启动可见、值域受校验、存量会话可识别可清理、任何一步可回退。

### 4.2 文件级改动

| 现有文件                                                                     | 改什么                                                                                                                                                                                                                                                                                                             | 验收点                                                               |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| `apps/server/libs/config/src/modules/auth.config.ts`                         | `buildAuthConfig` 补 `realmEnforceExplicit` / `clientEnforceExplicit`（是否由 env 显式设置）；保持默认 `false`（观察）                                                                                                                                                                                             | 单测：未设置 → observe + explicit=false；`1`/`true` → enforce        |
| `apps/server/libs/config/src/validation.ts`                                  | `EnvironmentVariables` 增加 `AUTH_CLIENT_ENFORCE` / `AUTH_REALM_ENFORCE` / `AUTH_RT_REUSE_GRACE_SECONDS` / `AUTH_CLIENT_MAX_SESSIONS` / `AUTH_CLIENT_ON_NEW_LOGIN` / `AUTH_CLIENT_REPLACE_SCOPE` / `AUTH_DEFAULT_ABSOLUTE_TTL_ADMIN` / `AUTH_DEFAULT_ABSOLUTE_TTL_APP` 的可选校验；`validateConfig` 增加跨字段规则 | 脏值启动失败；prod 未显式设置强制开关的行为按 §4.5 决策              |
| `apps/server/libs/types/src/process.d.ts`                                    | 同步上述键（`process-env.drift.spec.ts` 双向对账，缺一不可）                                                                                                                                                                                                                                                       | `apps/server/libs/config/src/__tests__/process-env.drift.spec.ts` 绿 |
| `apps/server/apps/api/src/main.ts`                                           | 启动时打印生效值（`[AuthConfig]` 行），不含任何 secret                                                                                                                                                                                                                                                             | 单测覆盖纯格式化函数；启动日志可 grep                                |
| `apps/server/libs/auth/src/modules/jwt/access-payload.validator.ts`          | 在每个受控拒绝点补 `[AuthMetrics]` 结构化行（40120/40121/40123），沿用 `logger.warn` 通道                                                                                                                                                                                                                          | 单测：拒绝时日志含 `[AuthMetrics]` 与 code；不含 token/jti 原文      |
| `apps/server/libs/auth/src/modules/refresh/shared/refresh.shared.service.ts` | 同上补 40120/40121/40122/40123（40124 已有 `rt_reuse_detected`）                                                                                                                                                                                                                                                   | 同上                                                                 |
| `apps/server/libs/auth/src/modules/shared/shared.service.ts`                 | 登录入口 realm mismatch 的 observe/enforce 分支补 `[AuthMetrics]`（与 `[AuthRealmObserve]` 并存）                                                                                                                                                                                                                  | 同上                                                                 |
| `apps/server/libs/auth/src/modules/session/session-management.module.ts`     | 注册并导出新的会话维护服务                                                                                                                                                                                                                                                                                         | 模块装配不破坏现有 e2e/API 用例                                      |
| `apps/server/package.json`                                                   | 新增 `auth:sessions:maintenance:dev`（本地构建+运行）与 `auth:sessions:maintenance`（只跑已构建产物）                                                                                                                                                                                                              | 本地可执行 dry-run                                                   |
| `.github/workflows/ci.yml`                                                   | 把批次 1 新增的 API spec 加入现有 `auth-api` job 的 `run` 行（沿用「secrets 不进 if」的既有写法）                                                                                                                                                                                                                  | CI job 实际执行新 spec                                               |

**建议新增文件**（以下为新增清单，路径以实施时为准；文件放 fenced 块避免文档门禁把未建路径当现存路径校验）：

```text
apps/server/libs/config/src/utils/auth-runtime-summary.ts        # 纯函数：把生效配置格式化成启动日志行（不含 secret）
apps/server/libs/config/src/__tests__/auth-runtime-summary.spec.ts
apps/server/libs/auth/src/modules/shared/auth-metric.log.ts      # 统一 [AuthMetrics] 行格式（纯函数）
apps/server/libs/auth/src/modules/shared/__tests__/auth-metric.log.spec.ts
apps/server/libs/auth/src/modules/session/session-maintenance.service.ts       # 识别/撤销跨域与跨端存量会话
apps/server/libs/auth/src/modules/session/session-maintenance.dto.ts           # 过滤条件与结果类型（纯类型）
apps/server/libs/auth/src/modules/session/__tests__/session-maintenance.service.spec.ts
apps/server/apps/cli/src/auth-session-maintenance.ts             # CLI 入口（bootstrap AppModule，WALNUT_ADMIN_BOOTSTRAP_TASKS=off）
apps/server/apps/api/test/api/auth/auth-r1-enforce.api-spec.ts   # 真实 PG/Redis：legacy 会话 + observe/enforce/回滚
```

### 4.3 配置契约（批次 1 定稿）

| env                                        | 类型                                   | 默认                     | 说明                                                                 |
| ------------------------------------------ | -------------------------------------- | ------------------------ | -------------------------------------------------------------------- |
| `AUTH_CLIENT_ENFORCE`                      | `0`/`1`/`true`/`false`（大小写不敏感） | 未设置 = `false`（观察） | 请求声明的 `clientType` × RT 行/会话记录的端不一致是否拒绝（40121）  |
| `AUTH_REALM_ENFORCE`                       | 同上                                   | 未设置 = `false`（观察） | `clientType` 推导的 realm × 会话/RT 行 realm 不一致是否拒绝（40121） |
| `AUTH_RT_REUSE_GRACE_SECONDS`              | 非负整数                               | `10`                     | 已存在；本批补启动校验（`0` 合法）                                   |
| `AUTH_CLIENT_MAX_SESSIONS`                 | 非负整数                               | `5`                      | 已存在；db 无策略行时的兜底                                          |
| `AUTH_DEFAULT_ABSOLUTE_TTL_ADMIN` / `_APP` | 非负整数（秒）                         | 7 天 / 30 天             | 已存在；本批补启动校验                                               |

**prod 未显式设置的处置（决策点 D-1）**：推荐 `NODE_ENV=production` 且两个开关都未显式设置时**启动失败**，错误信息点名两个 env 与 runbook；dev/stage 未设置保持观察。理由：生产化收口的意义就是「不靠默认值碰运气」，而显式设置的成本只有一行部署配置。若产品/运维不接受启动失败，退化为「启动 `warn` + 每次请求只 warn 一次」的降级方案。

### 4.4 存量会话识别与清理

**判据**（一个现役 RT 行算「存量异常」当且仅当）：

```sql
SELECT rt.id, rt.user_id, rt.device_id, rt.client_type, rt.realm, u.realm AS user_realm
FROM auth_refresh_token rt
JOIN sys_user u ON u.id = rt.user_id
WHERE rt.revoked = false
  AND rt.expired_at > now()
  AND (
    rt.realm <> u.realm
    OR rt.realm <> (CASE rt.client_type
        WHEN 'miniapp' THEN 'app'
        WHEN 'mobile-app' THEN 'app'
        ELSE 'admin' END)
    OR rt.client_type NOT IN ('admin-web', 'admin-desktop', 'miniapp', 'mobile-app')
  )
```

**维护服务规格**（`SessionMaintenanceService`）：

- `preview(filter)`：返回 `{ total, byClientType, byRealm, userIds, rows }`，**不写**。
- `apply(filter)`：单事务内按 id 批量 `UPDATE auth_refresh_token SET revoked = true, revoke_reason = 'forceQuitOnline' WHERE id = ANY(...) AND revoked = false`；随后对 `session_id` 非空的行调 `AuthSessionService.revokeSession(userId, deviceId, sessionId)` 删 Redis 会话键（失败只 warn，不阻断——RT 已撤销，AT 最迟一个 AT TTL 自然死）。
- `filter`：`--user <uuid>` / `--device <d1_...>` 用于定向；默认全量。UUID 归一比较（去连字符 + 小写）与现有服务同口径。
- 每个受影响用户发一条 `AuthAuditService` 事件（`security_policy` + `reason: 'legacy-cross-realm-cleanup'`），便于审计回放。
- 输出：`--json` 给机器读；默认人读摘要。`--dry-run` 为**默认**，`--apply --yes` 才写（`--apply` 缺 `--yes` 直接拒绝）。

**为什么是 CLI 而不是受控端点**：清理是低频、一次性、破坏性的运维动作；端点会新增一个常驻的高危攻击面（还要配权限码、`sys_log_operate`、菜单），CLI 复用现有 `apps/cli` 构建链（`apps/server/apps/cli/src/data-source.cli.ts` 是同一模式的先例），不需要新权限点。

### 4.5 零停机上线顺序（写进 runbook，实施时落到文档）

1. **部署批次 1 代码**：默认观察，行为零变化；确认启动日志出现 `[AuthConfig]` 且值为 observe。
2. **观察窗口**：收集 `[AuthClientObserve]` / `[AuthRealmObserve]` 与 `[AuthMetrics]`。确认没有持续出现的合法端误报（重点看桌面壳与 miniapp 声明）。
3. **dry-run 清理**：`pnpm walnut auth:cleanup:legacy -- --dry-run --json`（生产镜像用 `docker compose exec backend node dist/apps/cli/src/auth-session-maintenance.js --dry-run --json`），保存报告。
4. **打开 `AUTH_REALM_ENFORCE=1`**（生产行在服务器挂载的 `deploy/env/.env.production`，不改仓库 `env-encrypted/`）：滚动重启；跨域旧 AT 立即 40121、跨域 RT 刷新立即 40121。
5. **打开 `AUTH_CLIENT_ENFORCE=1`**（确认桌面 observe 日志干净后再开）：滚动重启。
6. **apply 清理**：撤销剩余 RT 行 + 删会话键，收敛会话列表与数据面。
7. **回滚**：把对应 env 改回 `0`（或删除）并滚动重启即可恢复观察；**已撤销的会话不能恢复**（需要用户重新登录），这是清理的唯一不可逆面。

### 4.6 测试

| 层级                 | 用例                                                                                                                                               | 落点                                                                                                                    |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| unit                 | 开关解析：未设置/`1`/`true`/`0`/脏值；explicit 标记；prod 未设置的启动规则；数值 env 的 0/负数/非数字                                              | `apps/server/libs/config/src/__tests__/auth.config.spec.ts`、`apps/server/libs/config/src/__tests__/validation.spec.ts` |
| unit                 | 启动摘要纯函数：observe/enforce 文案、key ring kid 列表、**不含 secret**                                                                           | 新增 `auth-runtime-summary.spec.ts`                                                                                     |
| unit                 | `[AuthMetrics]` 行格式与敏感字段过滤                                                                                                               | 新增 `auth-metric.log.spec.ts`                                                                                          |
| unit                 | 维护服务：分类判据（realm 不一致/端非法/正常行）、dry-run 不写、apply 只撤现役行、Redis 删除失败只 warn                                            | 新增 `session-maintenance.service.spec.ts`                                                                              |
| API（真实 PG/Redis） | 构造 legacy 行（SQL 插 `auth_refresh_token` + Redis 会话键）→ observe 下 refresh 成功；enforce 下 refresh 40121；关回开关后新会话正常              | 新增 `auth-r1-enforce.api-spec.ts`                                                                                      |
| API                  | 维护服务 dry-run 报告数量、apply 后行 `revoked=true` 且 `revoke_reason` 正确、会话键被删、用户仍能重新登录                                         | 同上                                                                                                                    |
| API                  | 启动摘要不可通过 HTTP 触达（仅日志）；`GET /auth/sessions` 不再出现被清理的行                                                                      | 同上                                                                                                                    |
| 回归                 | 既有 `apps/server/apps/api/test/api/auth/client-account.api-spec.ts`（强制开关全链）、`refresh-rotation.api-spec.ts`、`jwt-guard.api-spec.ts` 全绿 | 现有文件                                                                                                                |

### 4.7 验收判据（机械核对）

- `pnpm -C apps/server test` 绿，且 `process-env.drift.spec.ts` 绿（新增 env 键两侧同步）。
- `pnpm -C apps/server test:integration apps/api/test/api/auth/auth-r1-enforce.api-spec.ts` 绿。
- 本地起服务后，启动输出包含 `[AuthConfig]` 行且 `AUTH_REALM_ENFORCE` 显示 observe/enforce 与来源（env/default）。
- 维护 CLI：空库 dry-run 输出 `total=0` 且 exit 0；构造 fixture 后 `--apply --yes` 改变行状态且 `--dry-run` 不变。
- `pnpm walnut lint:docs-refs` / `lint:doc-ts` / `format:check` 绿。

## 5. 批次 2：可轮换 + 可 step-up

### 5.1 批次 2A：JWT key ring + kid

#### 5.1.1 设计

- **两个独立 ring**：AT 用 `jwt.access`，RT 用 `jwt.refresh`；不共享 secret、不共享 kid 命名空间。Google 的远程 JWKS、`RT_ENCRYPTION_KEY`、`MFA_ENCRYPTION_KEY`、`APP_COOKIE_SECRET`、`AUTH_OPAQUE_SECRET` 全部不动。
- **env 形态**（当前 secret 沿用现有键，减少迁移面）：

| env                                                    | 说明                                                            |
| ------------------------------------------------------ | --------------------------------------------------------------- |
| `JWT_ACCESS_TOKEN_SECRET`                              | 当前 AT 签名 secret（已有，保持）                               |
| `JWT_ACCESS_TOKEN_KID`                                 | 当前 AT kid，`[A-Za-z0-9_-]`，1–16 字符；未设置时默认 `default` |
| `JWT_ACCESS_TOKEN_PREVIOUS_KEYS`                       | 历史 AT key，`kid:secret;kid:secret`（base64/hex 不含 `:`/`;`） |
| `JWT_REFRESH_TOKEN_SECRET` / `_KID` / `_PREVIOUS_KEYS` | 同上，RT 独立一套                                               |

- **签发**：`signAsync(..., { keyid: currentKid })`（jsonwebtoken 的 `keyid` 写 header `kid`，payload 不变）。
- **验签**：按 header `kid` 选 key；`kid` 缺失 → 当前 key（兼容 `fcbf6e3b` 之前签发的 token 与两阶段上线）；`kid` 未命中 → 受控拒绝。
- **受控错误**：AT 未知 kid → 复用 40101（`WalnutAdminExceptionAccessTokenExpired`）；RT 未知 kid → 复用 40102（`RefreshTokenExpired`）。不新增 40125 之类的契约码：客户端对这两个码的语义（重登 / 刷新失败）已经正确，新增码只会扩散到 admin/miniapp 的终态映射。若产品明确要「可区分的运维信号」，用日志/指标而不是响应码。
- **两阶段上线**（避免滚动升级窗口）：
  1. 阶段一：只部署 key ring 代码，ring 里只有当前单 key（`kid=default` 或显式 `k1`）——该阶段签发的 token 也带 kid，但验签行为与今天等价。
  2. 阶段二：全量实例都支持 key ring 后，再切换 `CURRENT` 并把旧 key 放入 `PREVIOUS_KEYS`。
- **保留期**：`PREVIOUS_KEYS` 至少保留到「切换时刻 + `JWT_REFRESH_TOKEN_EXPIRE` + 时钟余量」；AT 侧 `PREVIOUS_KEYS` 至少保留到「切换时刻 + AT TTL」。用 `[AuthMetrics] jwt_old_kid_used` 观察旧 key 是否还在被使用，归零后即可移除。
- **回滚**：把 `KID`/`SECRET` 换回旧 key、把新 key 放进 `PREVIOUS_KEYS` 并滚动重启 —— 新签发的 token 回到旧 key，期间签发的 token 仍可验。

#### 5.1.2 文件级改动

| 现有文件                                                        | 改什么                                                                                                                                                  |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/server/libs/config/src/modules/jwt.config.ts`             | 暴露 `access.kid` / `access.previousKeys` / `refresh.kid` / `refresh.previousKeys`（从 `process.env` 读取，保持 registerAs 形态）                       |
| `apps/server/libs/config/src/validation.ts`                     | 校验 kid 形态、重复 kid、当前 kid 不在 previous、previous secret 最小长度（复用 `SECRET_MIN_LENGTH` 口径）；`AUTH_JWT_*` 键补进 `EnvironmentVariables`  |
| `apps/server/libs/types/src/process.d.ts`                       | 同步新增键                                                                                                                                              |
| `apps/server/libs/token/src/token.service.ts`                   | `generateJwtAccessToken` / `generateJwtRefreshToken` 带 `keyid`；`verifyAccessToken` 用按 header 解析 secret 的函数；错误仍返回 null（socket 语义不变） |
| `apps/server/libs/token/src/token.module.ts`                    | 注册/导出 key ring 服务                                                                                                                                 |
| `apps/server/libs/auth/src/modules/jwt/jwt-access.strategy.ts`  | 从 `secretOrKey` 换成 `secretOrKeyProvider`（按 kid 选 key），保留 `algorithms: ['HS256']`                                                              |
| `apps/server/libs/auth/src/modules/refresh/refresh.strategy.ts` | 同上（RT ring）                                                                                                                                         |
| `apps/server/apps/api/src/main.ts`                              | 启动摘要补 `[AuthKeys]`：当前 kid + previous kid 列表（**不打印 secret**）+ 保留期提示                                                                  |
| 批次 1 新增的指标行模块（见下）                                 | 新增 `jwt_kid_unknown` / `jwt_kid_missing` / `jwt_old_kid_used` 三个事件名                                                                              |

**建议新增文件**：

```text
apps/server/libs/token/src/key-ring.ts                 # 纯函数：解析 env、按 kid 取 key、无 kid 回退、错误类型
apps/server/libs/token/src/key-ring.service.ts         # Injectable：从 ConfigService 构建 AT/RT ring
apps/server/libs/token/src/__tests__/key-ring.spec.ts
apps/server/libs/token/src/__tests__/key-ring.service.spec.ts
apps/server/libs/auth/src/modules/refresh/__tests__/refresh.strategy.spec.ts   # 已有同名则扩写，不新建
```

> `refresh.strategy.spec.ts` 已存在，实施时扩写；上表把它列在「建议新增」仅为提醒核对，落地按「存在则改」处理。

#### 5.1.3 轮换与回滚 runbook（写进文档，不在代码里）

1. 生成新 secret（≥ 32 字符随机），确定新 kid（如 `k2`）。
2. 先做 **AT**：`JWT_ACCESS_TOKEN_KID=k2`、`JWT_ACCESS_TOKEN_SECRET=<new>`、`JWT_ACCESS_TOKEN_PREVIOUS_KEYS=k1:<old>`；滚动重启。
3. 观察 `jwt_old_kid_used` 归零（≥ AT TTL + 时钟余量）→ 删除 `k1` 并滚动重启。
4. 再做 **RT**：同样的三步，但保留期按 `JWT_REFRESH_TOKEN_EXPIRE` 计时；RT 的 `PREVIOUS_KEYS` 不要与 AT 混用。
5. 回滚：把 `KID`/`SECRET` 指回旧 key，新 key 进 `PREVIOUS_KEYS`，滚动重启；不要从 `PREVIOUS_KEYS` 里删任何可能仍在被验证的 key。
6. 演练记录：在 dev 环境完整走一遍「加 key → 旧 token 仍可用 → 删 key → 旧 token 40101」，把命令与结果写进夜间留痕。

#### 5.1.4 测试

| 层级 | 用例                                                                                                                                                                                                                                                        |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| unit | 解析 `kid:secret;kid:secret`：合法/空串/缺冒号/重复 kid/当前 kid 出现在 previous/secret 过短                                                                                                                                                                |
| unit | 签发：AT header `kid` = 当前 kid；RT header 同理；payload 不变（仍只有 `jti/sid`）                                                                                                                                                                          |
| unit | 验签：kid 命中当前 → 通过；命中 previous → 通过；未知 kid → `verifyAccessToken` 返回 null / strategy 走 40101；无 kid → 当前 key 通过并记 `jwt_kid_missing`                                                                                                 |
| unit | 旧 key 删除后，旧 kid 的 token 被拒；`jwt_old_kid_used` 只在 previous 命中时出现                                                                                                                                                                            |
| unit | 两阶段兼容：单 key、无 kid 的旧 token 仍通过                                                                                                                                                                                                                |
| API  | 用旧 key 手工签一枚 AT（测试助手已有 `resignAccessToken` 模式）→ 通过；从 ring 移除旧 key 后 → 40101                                                                                                                                                        |
| API  | 登录 → 断言 AT header kid；refresh → 断言新 AT 的 kid 是当前 key；RT 行解密后的 JWT header 也带 kid                                                                                                                                                         |
| 回归 | `apps/server/libs/token/src/__tests__/token.service.spec.ts`、`apps/server/libs/token/src/__tests__/jwt.config.spec.ts`、`apps/server/libs/auth/src/modules/refresh/__tests__/refresh.strategy.spec.ts` 全绿；WS 握手 + 心跳用的 `verifyAccessToken` 仍可用 |

#### 5.1.5 验收判据

- 单测覆盖「命中 / 未知 / previous / 删除后拒绝 / 无 kid」五态。
- 启动日志出现 `[AuthKeys]`，只含 kid 与数量，不含 secret（用一个单测断言摘要字符串不包含 secret 值即可机械核对）。
- 在 dev 完整走一遍轮换 runbook，旧 token 在保留期内可用、删除后 40101。
- `pnpm -C apps/server test` 与受影响 API spec 绿；无数据库迁移。

### 5.2 批次 2B：高角色 step-up + 审计

#### 5.2.1 判定口径（先对齐，再实现）

现状：`DataScopeService.assertTargetUserProtected` 对 root/developer/safe user 目标是**硬拒绝**（非 root 操作者 40105），`data-scope.service.ts` 与 `SysUserCrudService.update` 已接线。本批**不放松**这条硬闸，只补两件事：

1. **root 操作者操作受保护目标**（改密/清密/锁屏重置/禁用）→ 需要 step-up（二次认证）。动机：root AT 被窃取时，攻击者不能仅凭一枚 AT 重置另一个 root 的口令。
2. **审计字段**：所有对受保护目标的管理端敏感操作，事件里必须有 `actorId` / `targetUserId` / `reason` / `operation`。

**关于「非 root ALL 管理员操作 root 必须 step-up」的口径**：与 P1-2 的硬拒绝冲突。推荐保持硬拒绝（step-up 不豁免）；若产品坚持「step-up 通过后放行非 root」，必须同批引入**双人审批**并重建威胁模型（否则等于把 root 提权链重新打开）。这是决策点 D-2。

#### 5.2.2 实现形态

- **复用现有 step-up 基础设施**，不新造票据：`SecuritySensitiveService`（Redis `sensitive_op:<userId>:<deviceId>:<level>`，15 分钟）+ `POST /security/sensitive/verify` + admin 的 `sensitiveVerify` 拦截器。现有 `@WalnutAdminGuardRequireSensitive` 是**静态**装饰器，不能按目标条件触发，因此新增一个**条件守卫**：

```ts
export interface IWalnutAdminSensitiveTargetOptions {
  level: IWalnutAdminConstSecurityLevel
  type: IWalnutAdminConstSecuritySensitiveType
}
```

- 守卫逻辑：从 `req.params.userId` / `req.params.id` / `req.body.id` 解析目标 id（UUID 归一）→ `DataScopeService.isProtectedTargetUser(targetId)`（把现有私有方法提升为公开，或经端口暴露）→ 非受保护目标直接放行 → 受保护目标要求 `SecuritySensitiveService.hasPermission(actor, deviceId, level)`；不满足则抛 40119，`meta` 带 `level` / `operationType` / `availableMethods`（与现有 `sensitive.guard` 完全同形，客户端零改动）。
- **操作类型绑定**：现有 `sensitive_op:<user>:<device>:<level>` 不区分 operationType（一次验证解锁同 level 的所有操作）。新守卫在放过前额外校验 `ISensitivePermissionData.operationType === options.type`（只对高角色目标收紧，不改既有端点的既有语义）。
- 接入点（按目标是否受保护条件触发）：
  - `apps/server/apps/api/src/modules/auth/modules/opaque/admin/opaque.admin.controller.ts` 的改密 start/finish、清密；
  - `apps/server/apps/api/src/modules/system/identity/user_lock.controller.ts` 的锁屏重置；
  - `apps/server/apps/api/src/modules/system/identity/user.controller.ts` 的 update（仅当 `dto.status === false`，即禁用）与 delete（同族，建议一并纳入）。
- **审计**：
  - `AuthAuditService` 新增事件类型 `admin_sensitive`（`success` / `failure`），字段 `actorId` / `targetUserId` / `reason` / `meta.operation`；在 `AuthOpaqueAdminService` 与 `user_lock.controller` 成功路径、以及 `user.controller` 的禁用/删除成功路径发出。
  - 可选 `reason` 入参：三个 opaque admin DTO 增加可选 `reason?: string`（≤ 200 字符），锁屏重置加可选 `?reason=`；未提供时用机器枚举（`admin-password-change` / `admin-password-clear` / `admin-lock-reset` / `admin-user-disable` / `admin-user-delete`）。`sys_log_operate` 已记录请求体，reason 进审计表无需新列。
- **契约**：`packages/platform-any/contract/src/security.ts` 的 `WalnutAdminConstSecuritySensitiveType` 增加 `USER_ADMIN_MANAGE`（additive，会触发 contract 快照 diff，属预期）。若不想动契约，退化为复用 `IDENTITY_MANAGE`（语义略勉强），二选一由决策点 D-3 定。

#### 5.2.3 文件级改动

| 现有文件                                                                                | 改什么                                                                   |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `apps/server/libs/system/src/data-scope/data-scope.service.ts`                          | `isProtectedTargetUser` 从 private 提升为 public（语义不变），供守卫调用 |
| `apps/server/libs/guards/src/guards/sensitive.guard.ts`                                 | 保持不动；新增的条件守卫独立成文件，避免改动既有 40119 语义              |
| `apps/server/libs/guards/src/index.ts`                                                  | 导出新装饰器/守卫                                                        |
| `apps/server/apps/api/src/modules/auth/modules/opaque/admin/opaque.admin.controller.ts` | 三个端点挂新装饰器                                                       |
| `apps/server/apps/api/src/modules/system/identity/user_lock.controller.ts`              | 锁屏重置挂新装饰器 + 成功路径发审计                                      |
| `apps/server/apps/api/src/modules/system/identity/user.controller.ts`                   | update（status=false）/ delete 挂新装饰器 + 成功路径发审计               |
| `apps/server/libs/auth/src/modules/audit/auth-audit.service.ts`                         | 新增 `ADMIN_SENSITIVE` 事件常量与类型（仍只写结构化日志，不新增表）      |
| `apps/server/libs/auth/src/modules/opaque/admin/opaque.admin.service.ts`                | 成功路径发 `admin_sensitive` 事件（actor/target/reason/operation）       |
| `apps/server/apps/api/src/modules/auth/modules/opaque/dto/opaque.dto.ts`                | 三个 admin DTO 增加可选 `reason`                                         |
| `packages/platform-any/contract/src/security.ts`                                        | 增加 `USER_ADMIN_MANAGE`（如决策选 A）                                   |

**建议新增文件**：

```text
apps/server/libs/guards/src/guards/sensitive-target.guard.ts
apps/server/libs/guards/src/guards/__tests__/sensitive-target.guard.spec.ts
apps/server/apps/api/test/api/auth/auth-r1-step-up.api-spec.ts
```

#### 5.2.4 测试矩阵（与 §9 呼应）

| 层级 | 用例                                                                                                                                                       |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| unit | 守卫：目标非受保护 → 放行且不查 sensitive；受保护 + 无验证 → 40119（meta 完整）；有验证但 operationType 不符 → 40119；有验证且匹配 → 放行；无 user → 40101 |
| unit | 目标 id 解析：`params.userId` / `params.id` / `body.id`；无 id → 放行（非目标端点）                                                                        |
| unit | `AuthAuditService`：`admin_sensitive` 事件的 actor/target/reason 序列化；不可序列化时吞掉并 warn                                                           |
| API  | 非 root（含 dataScope=ALL）操作 root 目标（改密/清密/锁屏重置/禁用）→ **40105**（即使先做 step-up 仍 40105）                                               |
| API  | root 操作 root 目标：未 step-up → 40119；走 `POST /security/sensitive/verify` 完成验证 → 20000；审计日志含 actor/target/reason                             |
| API  | root 操作普通目标 → 不触发 40119（保持现状）；普通目标的既有 scope 判定不受影响                                                                            |
| 回归 | `apps/server/apps/api/test/api/auth/admin-target-protection.api-spec.ts`、`data-scope-ceiling.api-spec.ts`、`authorization-matrix.api-spec.ts` 全绿        |

#### 5.2.5 验收判据与回滚

- 上述 API 用例绿；40119 的 `meta` 与客户端 `sensitiveVerify` 拦截器可解析（不新增客户端映射）。
- 回滚：移除装饰器 + 守卫（revert 提交）即可；不引入运行时开关（安全控制不应有「一键关掉」的默认口）。若运维需要应急，走「发布回退」而不是 env。

## 6. 批次 3：端侧凭据 + 运维收口

### 6.1 3A：admin AT 内存化 + sessionKey 降级 + 刷新恢复

#### 6.1.1 目标与边界

- AT 不再落任何持久化存储（localStorage / IndexedDB / sessionStorage），只存模块级 `ref`；XSS 在页面生命周期外拿不到 AT。
- RT 保持 HttpOnly cookie（不变）。
- sessionKey 从「localStorage 24h 滑动」降级为「sessionStorage 24h 滑动」：同标签页刷新可恢复，关标签页即消失；不落 `localStorage`。
- 刷新恢复：同标签页 F5 → sessionKey 在 sessionStorage → 调 `POST /auth/refresh` 换新 AT → 继续；新标签页 → 通过同源 `BroadcastChannel` 向已打开标签页要 sessionKey，拿不到则回登录页（不进入「有 AT 但所有签名请求 40112」的半可用态）。
- **明确不做的**：不新增「重发 sessionKey」端点（要动签名协议的轮换语义）；不改 RT cookie；不改小程序代码（边界文档化，见 §6.2）。

#### 6.1.2 文件级改动

| 现有文件                                                       | 改什么                                                                                                                                                                                                                      |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/admin/src/store/modules/user/access-token.ts`            | 去掉 `useAppStorageAsync`；改为模块级 `ref`；hydrate 时**删除**遗留的持久化 AT（`removeStorageItemsContaining(localStorage, AppConstPersistKey.ACCESS_TOKEN)`）；保留 `getAccessTokenValue` 同步读（socket / monitor 依赖） |
| `apps/admin/src/store/modules/app/app-security.ts`             | `AUTH_SESSION_KEY` 的 storage 换成 `asyncSessionStorage`（新适配器），TTL 仍 24h 滑动；hydrate 逻辑不变                                                                                                                     |
| `apps/admin/src/const/persistent.ts`                           | `ACCESS_TOKEN` 保留为「legacy 待清理键」，注释写明不再写入；新增 `HAS_SESSION`（布尔标记，非凭据）                                                                                                                          |
| `apps/admin/src/store/modules/user/user-auth.ts`               | 登录成功/refresh 成功时写 `HAS_SESSION`；`Signout` 清 `HAS_SESSION`；`clearTokens` 同步清                                                                                                                                   |
| `apps/admin/src/router/guard/index.ts`                         | 注册新的 restore 守卫（在 `beforeEach` 之前）                                                                                                                                                                               |
| `apps/admin/src/App/src/bootstrap.ts`                          | 无需新增步骤（restore 在路由守卫内完成，`setupSign` 已先行）；确认 `store-hydration` 仍 await sessionKey hydrate                                                                                                            |
| `packages/platform-web/client/src/persistent/storage/async.ts` | 不改；新适配器独立成文件                                                                                                                                                                                                    |

**建议新增文件**：

```text
packages/platform-web/client/src/persistent/storage/sessionStorage.ts     # AsyncSessionStorage（与 localStorage.ts 同形）
apps/admin/src/store/modules/user/session-key-sync.ts                    # BroadcastChannel：publish / request（只传 sessionKey，不传 AT）
apps/admin/src/router/guard/modules/restore-auth.ts                      # 一次性 restore 守卫（singleton promise）
apps/server/apps/api/test/architecture/client-token-storage.drift.spec.ts # 机械守卫：AT 不持久化、sessionKey 用 sessionStorage、restore 守卫已注册
```

#### 6.1.3 恢复流程（守卫内，顺序固定）

1. 内存已有 AT → 放行。
2. 目标路由在白名单（登录页等）→ 放行。
3. 无 `HAS_SESSION` 且无 sessionKey → 放行（未登录）。
4. sessionStorage 无 sessionKey → `BroadcastChannel` 请求一次（超时 ~300ms）；仍无 → 清 `HAS_SESSION`，放行到登录页。
5. 调 `POST /auth/refresh`（cookie RT，SignFree）→ 成功写 AT；失败按错误码走既有拦截器终态（40121/40123/40124）或静默回登录（40102）。
6. 并发导航共享同一个 restore promise，避免多标签/多次导航重复刷新。

#### 6.1.4 测试

| 类型                            | 用例                                                                                                                                                   |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 架构 drift（新增 spec）         | `access-token.ts` 不含 `useAppStorageAsync`；`AUTH_SESSION_KEY` 使用 `asyncSessionStorage`；`bootstrap` 不再持久化 AT；`ACCESS_TOKEN` 只出现在清理逻辑 |
| 单测（client 包）               | `sessionStorage.ts` 适配器：get/set/remove 委托正确；TTL 滑动语义与 `async.ts` 一致（复用现有 storage 测试模式）                                       |
| 单测（admin 无法直接跑 vitest） | 用 drift spec + e2e 的 DevTools 断言替代；如后续 admin 接入 vitest，则补 restore 守卫单测                                                              |
| e2e（可选，时间允许）           | 登录 → DevTools 断言 localStorage 无 AT → F5 → 仍在首页；新标签页 → 正常（BroadcastChannel）或回登录页（无其它标签）                                   |
| 回归                            | `packages/platform-web/client/src/auth-error.test.ts` 的 40121-40124 终态映射不变；`Signout` 仍 try/finally 清本地态                                   |

#### 6.1.5 回滚

- 前端回滚 = 回退 admin 提交并重新构建产物（无服务端依赖）；`HAS_SESSION` 多写一个布尔无害。
- 若 sessionStorage 在某些浏览器隐私模式不可用：降级为内存（关标签页即需重登），不阻塞登录。

### 6.2 3B：CSRF 结论与小程序存储边界

- **CSRF 主路径已完成**：cookie `SameSite=Lax`（`apps/server/libs/cookie/src/cookie.service.ts`）+ `/auth/refresh` `/auth/signout` 的 `AuthRequestOriginGuard`（`apps/server/apps/api/src/modules/auth/auth-request-origin.guard.ts`）+ API 级跨站用例（`apps/server/apps/api/test/api/auth/refresh-rotation.api-spec.ts`）。本批只做：
  1. **核查覆盖面**：列出所有「仅凭 cookie 产生副作用」的端点，确认都在 Origin 守卫内；新增端点若漏挂，在 `permissions`/路由门禁之外补一条文档清单。
  2. **结论落文档**：不引入 double-submit token。理由：AT 改内存后 XSS 收益下降；cookie 全部 Lax；副作用端点有 Origin 校验；引入 token 需要新的下发/轮换/失败语义，成本高于收益。**触发条件**：未来若放宽 `SameSite=None`、或出现跨站嵌入/第三方回调直接产生副作用的场景，再评估。
- **小程序存储边界**（只文档 + 复核，不改 miniapp 代码）：
  - 现状（`apps/miniapp/src/api/auth-token.ts`）：AT/sessionKey 在 `wx` storage；RT jti 与 deviceId 分键；退出/终态清 RT。微信无 OS 级 keychain，明文存储是平台限制，不是可修的实现缺陷。
  - 边界口径写入 `apps/docs/src/zh-CN/content/backend/permissions/token-session.md`：`wx` storage 不作为安全边界；RT 的安全性由「短 AT + 轮换 + reuse detection + 设备绑定 + 绝对上限」保证；真实登录（R5）时再评估加密存储/设备证明。
  - 复核现有单测（`apps/miniapp/src/api/auth-token.test.ts`）覆盖「终态清 RT」「写失败退化内存」；缺哪条补哪条（不改生产代码）。

### 6.3 3C：运维收口

| 项                  | 交付                                                                                                                                                                                                                                                                            | 落点                                                                                                                                            |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 日志脱敏全量核查    | 新增机械 spec：扫描 `apps/server/libs` 与 `apps/server/apps/api/src` 的 logger 调用，禁止裸插值 `jti` / `refreshToken` / `accessToken` / `sessionKey` / `password` / `secret` / `verifyCode`（允许 `digestLogIdentifier(...)` / `mask(...)` / 仅长度）；豁免需登记 owner+reason | 新增 arch spec（见本节末的新增清单）                                                                                                            |
| 限流/锁定阈值文档化 | 表格：阈值 → 值 → 真源（env 或常量名 + 文件）；不抄会腐烂的数字                                                                                                                                                                                                                 | `apps/docs/src/zh-CN/content/backend/permissions/request-security.md`                                                                           |
| 指标                | `[AuthMetrics]` 事件补齐：40120 / 40121 / 40122 / 40123 / 40124、`rt_reuse_detected`（已有）、`jwt_kid_unknown` / `jwt_old_kid_used`、av 失配（`authzVersionStale` 计数）；活跃会话 = `auth_refresh_token` 现役行 SQL                                                           | `apps/docs/src/zh-CN/content/backend/permissions/audit-metrics.md` + 维护 CLI `--stats`                                                         |
| 迁移/回滚演练       | 4 个 runbook：强制开关上线、存量清理、AT 轮换、RT 轮换；每个含「前置检查 / 命令 / 判据 / 回滚 / 不可逆面」                                                                                                                                                                      | 新增 runbook 文档 + `apps/docs/.vitepress/config/zh.ts` 登记（路径见本节末的新增清单）                                                          |
| CI 门禁             | 把批次 1/2 的 API spec 加入 `.github/workflows/ci.yml` 的 `auth-api` job；新增 `apps/server` 的 `test:security` 脚本（一组关键 spec 的固定清单）                                                                                                                                | `apps/server/package.json` + workflow                                                                                                           |
| 配置文档            | 新 env 键、默认值、prod 建议、回滚方式                                                                                                                                                                                                                                          | `apps/docs/src/zh-CN/content/backend/configuration.md` 与 `apps/docs/src/zh-CN/content/monorepo/env-management.md`（只补键与判据，不写 secret） |

**CI vs prepush**：推荐「CI 的 `auth-api` job 跑 `test:security`」而不是新增 prepush 段。理由：该组用例需要隔离 PG + Redis + 全量 AppModule，冷跑分钟级；prepush 已有 `openapi` 段会引导 AppModule，但没有隔离库/种子，直接塞 security 组会把推送前门禁拉长且易受本地环境影响。若后续决定进 prepush，按 `tooling/scripts/src/ci/prepush.ts` 的段格式加 `test:security` 并给预算，不在本批默认开启。

**建议新增文件**：

```text
apps/server/apps/api/test/architecture/log-redaction.drift.spec.ts   # 日志脱敏机械门禁
apps/docs/src/zh-CN/content/backend/permissions/runbook.md           # 4 个 runbook（开关/清理/AT 轮换/RT 轮换）
```

## 7. 数据、配置与迁移影响

### 7.1 数据

- **零 DDL**：无新表、无新列、无索引变更。
- **数据写入**（仅批次 1 的维护工具）：`auth_refresh_token.revoked` / `revoke_reason` 从 `false`/`null` 变为 `true`/`forceQuitOnline`；Redis `AUTH:SESSIONS:*` 对应键被删除。每行原值不保留（无 `revoked_at` 列），审计靠 CLI 的 JSON 报告与 `[AuthAudit]` 事件。
- **不可逆性**：撤销不可回滚（与现有 `signout` 语义一致）；误操作的恢复只能靠数据库备份。

### 7.2 配置

- 新增 env 键：两个强制开关（已有读取，补校验/文档）、四个 JWT key ring 键、四个已有但未校验的数值键。
- **不在本任务改 `apps/server/env-encrypted/`**：`pnpm walnut encrypt-env` 会全量重建 `.env.keys` 并使 CI 的 `ENV_KEYS` 失效，成本远大于收益。部署侧在服务器挂载的 `deploy/env/.env.production` 显式设置（`deploy/docker-compose.yml` 是 bind mount 该文件）；仓库内只保留代码默认值与文档。
- `apps/server/env-local/` 是 gitignored 的本地明文，测试按现有 setup 流程解密，不需要新键即可跑（默认 observe / 单 key）。

### 7.3 迁移

- 无数据库迁移。
- 有**部署态迁移**：开关值、key ring 值、admin 构建产物（AT 内存化）。上线顺序见 §4.5 与 §5.1.3。

## 8. 接口、契约与错误码变化

| 面               | 变化                                                                                                                                        | 兼容性                                                                                                                  |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| AT/RT JWT header | 新增 `kid`                                                                                                                                  | 对客户端透明；旧 token 无 kid 仍可验（当前 key）                                                                        |
| 错误码           | 不新增。未知 kid → 40101（AT）/ 40102（RT）；强制开关 → 既有 40121                                                                          | 客户端既有终态映射（`packages/platform-web/client/src/auth-error.ts`）无需改动                                          |
| 40119 `meta`     | 高角色 step-up 复用既有字段（`level` / `operationType` / `availableMethods`）；`operationType` 可能取新值 `user_admin_manage`（若决策选 A） | 客户端按字符串展示，未知值不崩；admin 的 `sensitiveVerify` 只消费 level/methods                                         |
| DTO              | 三个 opaque admin DTO + 锁屏重置新增可选 `reason`                                                                                           | additive；`openapi.json` 与 `@walnut/api-types` 需重新生成（`pnpm -C apps/server openapi:export` + `openapi:generate`） |
| 审计             | `[AuthAudit]` 新增 `admin_sensitive` 事件                                                                                                   | 日志消费方按 `event` 过滤，新增类型不破坏既有查询                                                                       |
| 维护 CLI         | 新增仓库内命令（非 HTTP 面）                                                                                                                | 不影响 API 契约                                                                                                         |

## 9. 测试矩阵

> 命名口径：unit = `*.spec.ts`（`pnpm -C apps/server test`）；API = `*.api-spec.ts`（`test:integration` 配置，真实 HTTP + PG/Redis）；integration = `*.int-spec.ts`（同一套隔离库）；arch = `test/architecture/*.drift.spec.ts`（纯静态/反射）。

| 面                   | 批次 1                                                                        | 批次 2                                                                            | 批次 3                                                               |
| -------------------- | ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| unit                 | 开关解析、启动摘要、指标行、维护服务分类                                      | key ring 解析/签发/验签五态；step-up 守卫矩阵；审计事件                           | sessionStorage 适配器（client 包）                                   |
| API（真实 PG/Redis） | legacy 会话 observe/enforce/回滚；清理 dry-run/apply                          | 旧 kid token 通过/删除后 40101；非 root → 40105；root 无/有 step-up → 40119/20000 | 401 终态在 restore 后仍正确（若加 e2e）                              |
| integration          | 迁移/清扫不影响现役行；绝对过期/reuse 回归                                    | refresh 轮换在新 key 下写行、旧行 revoke_reason 不变                              | —                                                                    |
| 多账号多 realm       | admin root/developer/受限/普通/visitor；app realm 用户（synthetic legacy 行） | step-up：root vs 非 root actor、root/developer/safe id 目标、普通目标             | —                                                                    |
| 边界                 | 空库 dry-run、脏 client_type、`session_id=NULL` 行、Redis 键缺失              | 未知 kid、无 kid、重复 kid、previous 为空、时钟偏差                               | sessionStorage 不可用（隐私模式）、BroadcastChannel 无响应、并发导航 |
| 回滚                 | 关闭开关后跨域 refresh 恢复；清理不可逆需重登                                 | 换回旧 kid 后旧 key 继续签发/验签                                                 | 前端回退产物即可                                                     |

**现成可复用的夹具**（不要重造）：

- `apps/server/apps/api/test/api/helpers/account-matrix.ts`（仿生产账号矩阵）、`auth-login.ts`（root fixture）、`seed-permissions.ts`（受限委派管理员）、`client-login.ts`（多端登录 + `resignAccessToken`）、`signed-cookie.ts`（签名设备 cookie）。
- `apps/server/apps/api/test/api/auth/client-account.api-spec.ts` 的「进程级 env 切换 + afterAll 还原」写法，用于 enforce 三态用例。
- `apps/server/apps/api/test/api/auth/admin-target-protection.api-spec.ts` 的「非 root ALL vs root 目标」HTTP 链路，用于 step-up 用例。

## 10. 实施顺序与依赖

```text
批次 1（开关 + 清理 + 指标基线）
   └─> 批次 2A（key ring）   ┐
   └─> 批次 2B（step-up）    ├─ 可并行；先改 validation.ts 的一方先提交，另一方 rebase
                              ┘
   └─> 批次 3A（AT 内存化）  ┐
   └─> 批次 3C（运维收口）   ├─ 3C 的 CI 段要等 1/2 的 spec 落地后再加文件清单
                              ┘
批次 3B（CSRF/小程序边界）随 3A 一起，文档为主
```

- 批次 1 必须先做：它定义的 env 键与校验会与 2A 的 `validation.ts` 改动同文件，先落地可减少冲突。
- 2A/2B 的验收互不依赖；若只有一个实施 Agent，按 2A → 2B 串行（2A 的 key ring 改动会触碰 `token.service.ts`，是 refresh/step-up 链的共同底座）。
- 3A 与 3C 可并行；3A 的 drift spec 放在 server 的 arch 目录，由 `pnpm -C apps/server test` 执行，因此 3A 交付后 **CI 的 unit 段就能拦住 AT 回退**。

## 11. 验收判据（可机械核对）

按批次逐条勾；任一条不满足即该批未完成。

**批次 1**

- `pnpm -C apps/server test` 绿（含 `process-env.drift.spec.ts`、新增 config/summary/metric/维护服务 spec）。
- `pnpm -C apps/server test:integration apps/api/test/api/auth/auth-r1-enforce.api-spec.ts` 绿。
- 启动日志含 `[AuthConfig]`，值 = observe/enforce 与来源；不含任何 secret。
- 维护 CLI：空库 `--dry-run` exit 0 且 `total=0`；fixture 下 `--dry-run` 不改库、`--apply --yes` 改行且幂等（重复 apply 不重复计数）。
- 关闭开关后，同一 legacy 会话的 refresh 恢复成功（回滚用例）。

**批次 2A**

- key ring 单测五态全覆盖（命中当前 / 命中 previous / 未知 / 无 kid / 删除后拒绝）。
- 启动日志含 `[AuthKeys]` 且不含 secret；AT/RT 的 `kid` 互不串用。
- dev 轮换演练记录（命令 + 结果）进夜间留痕。
- 无 DB 迁移；`pnpm -C apps/server test` 与 `refresh-rotation`/`jwt-guard` API spec 绿。

**批次 2B**

- `auth-r1-step-up.api-spec.ts` 绿：非 root → 40105（step-up 后仍 40105）；root 无 step-up → 40119；root 有 step-up → 20000；审计日志含 actor/target/reason。
- `admin-target-protection` / `data-scope-ceiling` / `authorization-matrix` 回归绿。
- 契约变更（若有）后 `pnpm -C apps/server openapi:export` + `openapi:generate` 的 diff 已提交，`walnut contract:routes` / `contract:permissions` 绿。

**批次 3**

- 新增 arch drift spec（AT 不持久化 / sessionKey 用 sessionStorage / restore 注册 / 日志脱敏）在 `pnpm -C apps/server test` 下绿。
- 文档门禁：`pnpm walnut lint:docs-refs`、`lint:doc-ts`、`lint:doc-budget`、`pnpm walnut format:check` 绿；VitePress 构建（含死链）绿。
- CI `auth-api` job 的 spec 清单包含批次 1/2 的新增 API spec；`test:security` 脚本本地可跑。
- 4 个 runbook（开关/清理/AT 轮换/RT 轮换）在文档站可达（sidebar 已登记）。

## 12. 风险与回滚

| 风险                                    | 影响                                          | 缓解                                                                                   | 回滚                                                  |
| --------------------------------------- | --------------------------------------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| 开强制后合法端被误判 40121              | 用户被登出                                    | 先 observe 窗口看 `[AuthClientObserve]`/`[AuthRealmObserve]`；重点核对桌面壳与历史会话 | 关闭对应 env + 滚动重启（< 1 个发布周期）             |
| 清理误伤现役合法会话                    | 用户需重登                                    | dry-run 报告人工核对；`--user`/`--device` 定向；单事务按 id 更新                       | 撤销不可逆；恢复只能靠备份。因此默认 dry-run + 先观察 |
| 旧 key 删除过早                         | 40101/40102 风暴                              | 保留期按 AT TTL / RT 滑动 TTL 计时；`jwt_old_kid_used` 归零才删                        | 把旧 key 放回 `PREVIOUS_KEYS` + 滚动重启              |
| 两阶段上线顺序做反（先切 key 后上代码） | 滚动窗口内旧实例签发的无 kid token 被新实例拒 | runbook 强制「先代码、后换 key」；无 kid 回退当前 key 兜底                             | 同 key ring 回滚                                      |
| step-up 阻断 root 日常运维              | 运维无法改密/解锁                             | 验证方式覆盖 password/sms/mfa；`admin_critical` 已有可用方法                           | 发布回退（无运行时开关）                              |
| AT 内存化导致新标签页不可用             | 体验下降                                      | sessionStorage + BroadcastChannel；无响应则回登录页并提示                              | 回退 admin 产物；或临时保留「新标签页需重登」         |
| sessionKey 丢失引发 40112 循环          | 页面全红                                      | restore 守卫在「无 sessionKey」时直接回登录页，不发签名请求                            | 同 3A 回滚                                            |
| CI 的 DB-backed job 依赖 `ENV_KEYS`     | fork PR 跳过                                  | 沿用现有 notice；合并前受信环境跑同一清单                                              | 不涉及                                                |
| 维护 CLI 误连生产库                     | 误撤会话                                      | 默认 dry-run；连接串来自 `DATABASE_PG_*`；输出目标 host/name 并要求 `--yes` 才 apply   | 备份恢复                                              |

## 13. 留痕要求（实施完成后追加到 overnight-worklog）

按 [`overnight-worklog.md`](./overnight-worklog.md) 的约定，在**当日节**内追加；不新建文件、不改历史行。模板：

```text
### Auth R1 生产化收口（批次 N）

#### 范围与前置
- 输入：plans/auth-r1-production-hardening-plan.md（本文件）；基线 <commit>；工作区状态 <clean/dirty 说明>
- 本批只做 <批次号>；未做项见遗留登记

#### 阶段表
| 阶段 | 内容 | 执行 | 状态 | commit |
| --- | --- | --- | --- | --- |
| 1 | <子项> | Agent | 已完成 | <hash> |
| 2 | <子项> | Agent | 已完成 | <hash> |

#### 时间线
| 时间 | 事件 |
| --- | --- |
| HH:MM | <关键节点：首次实现 / 复审发现 / 修复 / 门禁结果> |

#### 决策记录
1. <本批实际拍板/偏离计划之处；偏离必须写「为什么」与「影响面」>

#### 遗留登记
| ID | 来源 | 级别 | ROI | 处理 | 说明 |
| --- | --- | --- | --- | --- | --- |
| R1-N | <来源> | P? | 高/中/低 | 本轮做/下轮/登记不实施 | <原因与触发条件> |

#### 门禁记录
- `<命令>`：<结果摘要，含耗时；不要只写「绿」>
- 迁移：<无 / 名称 + up/down/重复 up 结果>
- 回滚演练：<命令 + 观测结果>
```

留痕硬要求：

- 每条 commit 必须能对应到本文件的批次/子项编号；实现与计划不一致时，先在留痕的「决策记录」写清偏差，再改代码。
- 验收命令与输出摘要必须出现在「门禁记录」；不允许只写「已测试」。
- 新增 `TODO` / `FIXME` 必须带 `R1-N` 遗留 ID。
- 不写会腐烂的计数（用例数只在当次门禁里出现）。

## 14. 需产品拍板的点（含推荐默认）

| 编号 | 问题                                                                       | 推荐默认                                                                     | 备选与影响                                                                                              |
| ---- | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| D-1  | prod 未显式设置 `AUTH_CLIENT_ENFORCE` / `AUTH_REALM_ENFORCE` 时怎么办      | **启动失败**，错误信息点名两个 env 与 runbook                                | 启动 warn 后按观察运行：部署省事，但「生产化」变成口号；选它需在发布检查清单里加人工核对                |
| D-2  | 非 root（dataScope=ALL）操作 root/developer 目标是否允许「step-up 后放行」 | **不允许**（保持 40105 硬拒绝；step-up 只约束 root 操作者）                  | 放行需同批引入双人审批 + 新表/新角色；否则重开 root 提权链，不推荐                                      |
| D-3  | step-up 的 `operationType` 是否新增 contract 值 `user_admin_manage`        | **新增**（additive，契约快照 diff 属预期，语义清晰）                         | 复用 `identity_manage`：不动契约，但 operationType 绑定会把「身份管理」的验证复用到用户管理上，语义含糊 |
| D-4  | 新标签页的 sessionKey 体验                                                 | **sessionStorage + 同源 BroadcastChannel 传递**；无响应回登录页              | 纯 sessionStorage（新标签页必须重登）：实现最小，但多标签办公场景体验差                                 |
| D-5  | 是否引入 CSRF double-submit token                                          | **不引入**（SameSite=Lax + Origin 守卫 + AT 内存化已覆盖；登记触发条件）     | 引入需新 token 下发/轮换/失败语义与客户端改造，ROI 低                                                   |
| D-6  | 未知 kid 是否新增响应码（如 40125）                                        | **不新增**，复用 40101/40102，用日志/指标区分                                | 新增码要同步 contract、i18n、admin/miniapp 终态映射；收益只是排障便利                                   |
| D-7  | 审批流（双人复核）是否进 R1                                                | **不进**，登记为触发式（当产品要求「非 root 经审批操作高角色目标」时再立项） | 进 R1 需要新表 + 审批 UI + 通知，成本与 ROI 不匹配                                                      |

## 15. 非范围与已登记

- 已由既有提交闭合、本计划**不重复做**：默认注册关闭、defaultRole 双层 safe-role、visitor 只读收口、高角色目标硬拒绝、缓存 after-commit + 世代、心跳校验会话、jti 日志摘要化、`SameSite=Lax` + Origin 守卫、桌面/管理端 `x-client-type` 接线、OAuth 端白名单。证据见 [夜间任务留痕](./overnight-worklog.md) 的 2026-12-11 节与 [多端认证与权限升级计划](./auth-multi-client-upgrade-plan.md) 的批次进度。
- 本计划**明确不做**：miniapp/mobile 真实登录与安全存储实现、`auth_client_policy` CRUD/UI、多实例事件总线、Prometheus 端点、独立权限表、JWT RS256/JWKS、审批流、`user_oauth` 收口、`security-tab2`/`linkType` 等半成品清理（属于路线图 R2/R3 与既有遗留 W-23~W-31）。
- **后续进展（2026-12-14）**：上述「不做」项已由后续批次接续——app realm 登录 B2–B4 已落地；mobile-app 的 Android Keystore 安全存储已落地（真机 Keystore 验证待补）；策略 CRUD 已落地（K7b 后按 `(realm, clientType)`）；`security-tab2` 已收敛为 `me/mfa-status`。
- 文档回写（批次 3 完成时）：`apps/docs/src/zh-CN/content/roadmap/auth.md` 的 R1 状态与 M1 判据、`apps/docs/src/zh-CN/content/backend/permissions/index.md` 的能力矩阵、`apps/docs/src/zh-CN/content/backend/modules/auth.md` 的开关默认值段落 —— 只改与事实不符处，不复制本计划正文。

## 批次 1 实施记录

> **日期**：2026-12-11 ｜ **实施**：实施 Agent ｜ **状态**：代码/测试/文档已完成；**未 commit / 未 push**。
> **基线**：工作区 dirty（其它 Agent 的并行改动仍在途，例如设备信任期、微信通道、JWT/refresh/session 收口）。本批只改批次 1 需要的文件；`refresh/**`、`mfa/**`、`password/**`、`session/**`、`jwt/access-payload.validator.ts` 一律未触碰。

### 1. 文件清单

**配置与启动可见**

```text
apps/server/libs/config/src/utils/auth-enforce.ts                 # 两个开关的唯一解析口径（脏值抛受控错误）
apps/server/libs/config/src/utils/auth-runtime-summary.ts         # [AuthConfig] 启动摘要纯函数（不打印 secret）
apps/server/libs/config/src/modules/auth.config.ts                # realmEnforceExplicit / clientEnforceExplicit
apps/server/libs/config/src/validation.ts                         # 8 个 AUTH_* env 的启动校验 + assertAuthEnforceEnv
apps/server/libs/types/src/process.d.ts                           # 同步 ProcessEnv 键（drift spec 双向对账）
apps/server/apps/api/src/main.ts                                  # 启动打印 [AuthConfig] + prod 未显式设置 warn
```

**存量会话清理（只读 dry-run 默认）**

```text
apps/server/libs/auth/src/modules/maintenance/session-maintenance.dto.ts
apps/server/libs/auth/src/modules/maintenance/session-maintenance.basic.repository.ts
apps/server/libs/auth/src/modules/maintenance/session-maintenance.service.ts
apps/server/libs/auth/src/modules/maintenance/session-maintenance.cli.ts
apps/server/libs/auth/src/modules/maintenance/session-maintenance.cli.logger.ts
apps/server/libs/auth/src/modules/maintenance/session-maintenance.module.ts
apps/server/libs/auth/src/auth.module.ts                          # 装配/导出 SessionMaintenanceModule
apps/server/libs/auth/src/index.ts                                # barrel 导出
apps/server/apps/cli/src/auth-session-maintenance.ts              # CLI 入口（WALNUT_ADMIN_BOOTSTRAP_TASKS=off）
apps/server/package.json                                          # auth:sessions:maintenance 脚本
tooling/scripts/src/lib/commands.ts                               # pnpm walnut auth:cleanup:legacy
```

**观测基线**

```text
apps/server/libs/exceptions/src/auth-response-metrics.ts          # 40120-40124 → 指标事件 + 结构化行（敏感键过滤）
apps/server/libs/exceptions/src/exception.filter.ts               # 全局拒绝出口统一计数 + [AuthMetrics] warn
apps/server/libs/exceptions/src/index.ts                          # 导出指标模块
```

**测试**

```text
apps/server/libs/config/src/__tests__/auth-enforce.spec.ts
apps/server/libs/config/src/__tests__/auth-runtime-summary.spec.ts
apps/server/libs/exceptions/src/__tests__/auth-response-metrics.spec.ts
apps/server/libs/auth/src/modules/maintenance/__tests__/session-maintenance.service.spec.ts
apps/server/libs/auth/src/modules/maintenance/__tests__/session-maintenance.cli.spec.ts
apps/server/apps/api/test/api/auth/auth-r1-enforce.api-spec.ts
```

### 2. 开关契约（批次 1 定稿）

| env                               | 类型 / 值域                                          | 默认             | 来源标记                                           | 非法值行为                        |
| --------------------------------- | ---------------------------------------------------- | ---------------- | -------------------------------------------------- | --------------------------------- |
| `AUTH_CLIENT_ENFORCE`             | `0`/`1`/`true`/`false`（大小写不敏感、允许首尾空白） | 未设置 = observe | 显式设置 → `source=env`；未设置 → `source=default` | 启动失败，错误点名 env 与合法值域 |
| `AUTH_REALM_ENFORCE`              | 同上                                                 | 未设置 = observe | 同上                                               | 同上                              |
| `AUTH_ALLOW_OBSERVE_IN_PROD`      | `0`/`1`/`true`/`false`                               | 未设置 = 不豁免  | 不打印                                             | 其它值启动失败                    |
| `AUTH_RT_REUSE_GRACE_SECONDS`     | 非负整数                                             | `10`             | 不打印                                             | `-1` / 非数字启动失败             |
| `AUTH_CLIENT_MAX_SESSIONS`        | 非负整数                                             | `5`              | 不打印                                             | 同上                              |
| `AUTH_CLIENT_ON_NEW_LOGIN`        | `reject` / `replace` / `allow`                       | 内置策略默认     | 不打印                                             | 其它值启动失败                    |
| `AUTH_CLIENT_REPLACE_SCOPE`       | `same_client` / `all_clients`                        | 内置策略默认     | 不打印                                             | 其它值启动失败                    |
| `AUTH_DEFAULT_ABSOLUTE_TTL_ADMIN` | 非负整数（秒）                                       | 7 天             | 不打印                                             | `-1` / 非数字启动失败             |
| `AUTH_DEFAULT_ABSOLUTE_TTL_APP`   | 非负整数（秒）                                       | 30 天            | 不打印                                             | 同上                              |

启动日志示例（可 grep `[AuthConfig]`；不含任何 secret）：

```text
[AuthConfig] nodeEnv=production realmEnforce=observe(source=default) clientEnforce=observe(source=default) reuseGraceSeconds=10 maxSessions=5 absoluteTtlAdmin=604800s absoluteTtlApp=2592000s
```

**D-1（prod 未显式设置是否启动失败）**：Review 后已收紧为 **fail-closed**：`NODE_ENV=production` 且任一强制开关未显式设置时 `validateConfig` 启动失败；`AUTH_ALLOW_OBSERVE_IN_PROD=1` 是唯一显式豁免（观察窗口临时用，需在发布检查清单登记）。dev / stage 未设置仍为 observe。

### 3. 存量会话清理 CLI

判据（一个现役 RT 行算存量异常，多选原因）：

- 行 `realm` ≠ `sys_user.realm`（`user_realm_mismatch`）；
- 行 `realm` ≠ `getRealmByClientType(client_type)`（`client_realm_mismatch`）；
- `client_type` 不在 `admin-web` / `admin-desktop` / `miniapp` / `mobile-app` 之内（`unknown_client_type`）。

命令：

```bash
# 本地（构建 + 运行；根入口同样走 dev 脚本）
pnpm walnut auth:cleanup:legacy -- --dry-run --json
pnpm walnut auth:cleanup:legacy -- --user <uuid> --device <d1_...>
pnpm walnut auth:cleanup:legacy -- --apply --yes --expect-db walnut_pg --expect-host db.internal

# 生产镜像（只跑已构建产物；backend 容器已注入 WORKER_STANDALONE=true）
docker compose exec backend node dist/apps/cli/src/auth-session-maintenance.js --dry-run --json
docker compose exec backend node dist/apps/cli/src/auth-session-maintenance.js --apply --yes --expect-db walnut_pg

# 观察窗口内两个开关尚未全设时，CLI 进程需显式豁免启动闸（仅该进程，不改服务端配置）
docker compose exec -e AUTH_ALLOW_OBSERVE_IN_PROD=1 backend node dist/apps/cli/src/auth-session-maintenance.js --dry-run --json
```

行为：

- **默认 dry-run**：只读 `auth_refresh_token` × `sys_user`，输出 `total` / `byClientType` / `byRealm` / `byReason` / `userIds` 与逐行摘要；**不写**。
- `--apply --yes`：单事务锁读候选 → 按 id 批量 `UPDATE ... SET revoked = true, revoke_reason = 'forceQuitOnline' WHERE revoked = false`；提交后逐行删 `AUTH:SESSIONS` 会话键（失败只 warn，不回滚 PG 撤销）；每个受影响用户发一条 `[AuthAudit] security_policy`，`reason='legacy-cross-realm-cleanup'`。CLI 用只转发 `AuthAudit` / `SessionMaintenanceService` 的 stderr logger，审计与 Redis 失败在 `--json` 模式下仍可见（stdout 保持干净）。
- **幂等**：重复 `--apply --yes` 读到空候选集 → `revoked=0`，不重复审计。
- **连接通道**：清理走管理通道（`DATABASE_PG_USER/PASS`），与迁移 / `db:export` / seed 同源。原因是 `sys_user` 开了 FORCE RLS：运行时 `walnut_app` 连接在没有请求级数据权限描述符时 JOIN 会得到空集，dry-run 会假报 `total=0`。管理通道只在首次查询时惰性连接，API 进程不调用维护服务就不会多开池。
- **输出白名单**：只序列化 id / user / device / clientType / realm / sessionId / reasons；jti / encrypted_token / sessionKey 原文不进入报告与日志。
- **目标库断言**：启动先打 `[SessionMaintenance] target pg=<host>:<port>/<db> role=<role>`（不含密码），并写入 `--json` 报告；`--apply` 强制 `--yes`，`--expect-db` / `--expect-host` 不匹配即拒绝执行。CLI 入口在动态 import AppModule 前自行设置 `WALNUT_ADMIN_BOOTSTRAP_TASKS=off` 与 `WORKER_STANDALONE=true`，跳过 bootstrap（含非幂等 rotateAppKey）与 cron。

### 4. 上线顺序（runbook，批次 1 范围）

1. **部署批次 1 代码**（两个开关都不设置）：行为零变化；确认启动日志出现 `[AuthConfig]` 且两值为 `observe(source=default)`。
2. **观察窗口**：收集 `[AuthClientObserve]` / `[AuthRealmObserve]` / `[AuthMetrics]`（40120-40124）；重点核对桌面壳与 miniapp 声明。
3. **dry-run 清理**：本地 `pnpm walnut auth:cleanup:legacy -- --dry-run --json`；生产镜像 `docker compose exec -e AUTH_ALLOW_OBSERVE_IN_PROD=1 backend node dist/apps/cli/src/auth-session-maintenance.js --dry-run --json`（观察窗口开关未全设时豁免仅作用于该 CLI 进程）。核对 target（host/port/db/role）与每一行（尤其 `--user` / `--device` 定向结果）。
4. **打开 `AUTH_REALM_ENFORCE=1`**（生产行写在服务器挂载的 `deploy/env/.env.production`，不改仓库 `env-encrypted/`）：滚动重启。跨域旧 AT 立即 40121，跨域 RT 刷新立即 40121。
5. **打开 `AUTH_CLIENT_ENFORCE=1`**：确认 `[AuthClientObserve]` 干净后再开；滚动重启。
6. **apply 清理**：`docker compose exec backend node dist/apps/cli/src/auth-session-maintenance.js --apply --yes --expect-db <name> --expect-host <host> --json`（先核对 target，再执行；缺少 `--yes` 或断言不匹配会被拒绝），收敛会话列表与数据面。
7. **回滚**：把对应 env 改回 `0`（或删除）并滚动重启即可恢复观察。**已撤销的会话不能恢复**（用户需重新登录），这是清理的唯一不可逆面；误操作的恢复只能靠数据库备份。

### 5. 观测基线

- **计数**：40120（`authz_version_stale` / av 失配）、40121（`client_mismatch`）、40122（`client_not_allowed`）、40123（`session_absolute_expired`）、40124（`rt_reuse_detected`）在全局异常过滤器统一计数；生产可观测面是 `[AuthMetrics] <event> {...}` 日志行（进程内计数器给单测/诊断）。
- **活跃会话**：`pnpm -C apps/server auth:sessions:maintenance:dev -- --stats`（或生产镜像 `node dist/apps/cli/src/auth-session-maintenance.js --stats`）输出 `[AuthMetrics] active_sessions total=… byClientType=… byRealm=…`（现役行 = `revoked=false AND expired_at > now()`）。
- **隐私**：指标行只允许 code / method / path 等白名单字段；`jti` / `token` / `sessionKey` / `password` / `secret` / `verifyCode` / `cookie` / `authorization` 一律 `[redacted]`，嵌套对象不展开。

### 6. 与计划的偏差（为什么）

1. **指标落点改为全局异常过滤器**：计划建议在 `access-payload.validator.ts` / `refresh.shared.service.ts` / `shared.service.ts` 的拒绝点补行；这三个文件（及整个 `refresh/**`、`session/**`）正由另一 Agent 收口，本批不能改。过滤器是所有受控拒绝的唯一出口，覆盖同样完整，且不新增对认证内核的耦合。后续如果要区分「40121 来自 AT 校验还是 refresh 轮换」，再在各拒绝点加更细的 event 名即可。
2. **维护服务落在 `modules/maintenance/` 而不是 `modules/session/`**：`session/**` 在 J 区域，不改其模块文件；新模块由 `auth.module.ts` 装配，HTTP 面不暴露端点。
3. **回滚 API 用例在同一 AppModule 内 mock 两个 `is*Enforced`**：第二次全量装配成本高；env→boolean 的接线由 config 单测覆盖，integration 验证的是「开关关掉后 refresh 链恢复」的运行时语义。
4. **CLI 运行时依赖 workspace 包 dist**：`apps/cli` 经 Node 直接执行，`@walnut/contract` / `@walnut/utils` 解析到各自 `dist`；并行开发期间改了包源码但没重建 dist 会以「does not provide an export named …」失败。本地跑 CLI 前先 `pnpm --filter <包> build`（或跑一次全量 `pnpm build`）。

### 7. 回滚

- 开关：`AUTH_REALM_ENFORCE=0` / `AUTH_CLIENT_ENFORCE=0`（或删除）→ 滚动重启。
- 数据：`--apply` 不可逆；恢复只能靠备份。默认 dry-run、按 user/device 定向与 JSON 报告是仅有的防误伤手段。
- 代码：回退本批文件即可；未新增依赖、未改数据库 schema。

### 8. 门禁记录（本批）

```text
pnpm -C apps/server exec vitest run --config ./apps/api/vitest.config.ts \
  libs/config/src/__tests__/auth-enforce.spec.ts \
  libs/config/src/__tests__/auth-runtime-summary.spec.ts \
  libs/exceptions/src/__tests__/auth-response-metrics.spec.ts \
  libs/auth/src/modules/maintenance/__tests__/session-maintenance.service.spec.ts \
  libs/auth/src/modules/maintenance/__tests__/session-maintenance.cli.spec.ts
→ 5 files / 84 tests passed

pnpm -C apps/server exec vitest run --config ./apps/api/vitest.config.ts \
  libs/config/src/__tests__/process-env.drift.spec.ts \
  libs/config/src/__tests__/auth.config.spec.ts \
  libs/config/src/__tests__/validation.spec.ts
→ 3 files / 40 tests passed（drift 双向对账绿）

pnpm -C apps/server test:integration apps/api/test/api/auth/auth-r1-enforce.api-spec.ts
→ 7 tests passed（真实 HTTP + 临时 PG/Redis；teardown 只 drop 本轮库，Redis 残留 0）

pnpm -C apps/server auth:sessions:maintenance:dev -- --dry-run --json
→ {"total":0,...,"target":{"host":"127.0.0.1","port":5432,"database":"walnut_pg","role":"walnut"}}（dev 库只读 dry-run，不写）
pnpm -C apps/server auth:sessions:maintenance:dev -- --stats
→ [AuthMetrics] active_sessions total=0 byClientType={} byRealm={}
pnpm -C apps/server auth:sessions:maintenance -- --apply
→ exit 1（缺少 --yes，未连接数据库）
pnpm -C apps/server auth:sessions:maintenance -- --apply --yes --expect-db other_db
→ exit 1（target 断言不匹配，未写）
pnpm walnut auth:cleanup:legacy -- --dry-run --json
→ 通过（根入口参数经 -- 透传给服务端脚本）

pnpm -C apps/server types:check
→ P0 修复后本批文件 0 错误；全仓剩余 1 条来自并行在途文件（mfa.cache.spec.ts）
```

**并行改动窗口的两次阻断（已恢复）**：integration 首次跑分别撞上并行 Agent 写入中的 `wechat-auth.service.ts`（`payload` 重复声明）与 `security.module.ts`（MiniAppSignService 依赖未接线）；两者收敛后重跑 7/7 绿。CLI 首次运行还遇到 `@walnut/contract` / `@walnut/utils` 的 dist 落后于源码（并行 Agent 改了 contract / utils 未重建），本地 `pnpm --filter @walnut/contract build` 与 `pnpm --filter @walnut/utils build` 后通过；这是本地产物问题，CI 全量构建会覆盖。

## 批次 2 实施记录

> 实施日期：2026-12-12。范围：2A JWT key ring + kid、2B 高角色目标 step-up + 审计。**未 commit / 未 push**（实施 Agent 无提交权限）。

### 1. 文件清单

2A（key ring / kid）：

- `apps/server/libs/config/src/utils/jwt-key-ring.ts`（新增）：纯函数真源 —— `kid:secret;kid:secret` 解析、kid 形态 / 重复 / current 与 previous 互斥 / previous secret 下限校验、按 kid 选 key、`[AuthKeys]` 摘要格式化。
- `apps/server/libs/config/src/__tests__/jwt-key-ring.spec.ts`（新增）。
- `apps/server/libs/config/src/modules/jwt.config.ts`：`jwt.access.{kid,previousKeys}` / `jwt.refresh.{kid,previousKeys}` 透传 env。
- `apps/server/libs/config/src/validation.ts` + `apps/server/libs/types/src/process.d.ts`：新增 `JWT_ACCESS_TOKEN_KID` / `JWT_ACCESS_TOKEN_PREVIOUS_KEYS` / `JWT_REFRESH_TOKEN_KID` / `JWT_REFRESH_TOKEN_PREVIOUS_KEYS`；`validateConfig` 调 `assertJwtKeyRingEnv`（启动 fail-closed）。
- `apps/server/libs/token/src/key-ring.service.ts`（新增）：AT / RT 两套 ring 的 Injectable；签发 key、按 header kid 验签、`jwt_old_kid_used` / `jwt_kid_unknown` / `jwt_kid_missing` 三个 `[AuthMetrics]` 行、passport `secretOrKeyProvider`。
- `apps/server/libs/token/src/token.service.ts`：AT / RT 签发写 `keyid`；`verifyAccessToken` 按 kid 选 key（未知 kid 仍返回 null，socket 语义不变）。
- `apps/server/libs/token/src/token.module.ts` / `index.ts`：注册并导出 `JwtKeyRingService`。
- `apps/server/libs/auth/src/modules/jwt/jwt-access.strategy.ts`、`.../refresh/refresh.strategy.ts`：`secretOrKey` → `secretOrKeyProvider`（按 kid 选 key，仍钉死 HS256）。
- `apps/server/apps/api/src/main.ts`：启动打印 `[AuthKeys]`（只含 kid / TTL / 保留期提示）。
- `apps/server/libs/token/src/__tests__/key-ring.service.spec.ts`（新增）、`token.service.spec.ts`、`.../jwt/__tests__/jwt-access.strategy.spec.ts`、`.../refresh/__tests__/refresh.strategy.spec.ts`（扩写）。
- `apps/server/apps/api/test/api/auth/auth-r1-keyring.api-spec.ts`（新增，真实 HTTP）。
- `apps/server/apps/api/src/socket/__tests__/socket.middleware.spec.ts`：构造器新增 key ring 依赖。

2B（step-up + 审计）：

- `packages/platform-any/contract/src/security.ts`：`WalnutAdminConstSecuritySensitiveType` 增加 `USER_ADMIN_MANAGE`（additive；contract 快照已更新）。
- `apps/server/libs/security/src/sensitive/sensitive.service.ts`：新增 `hasPermissionForOperation`；`checkVerificationStatus` 增加可选 `requiredOperationType`。
- `apps/server/libs/security/src/sensitive/sensitive.config.ts`：`ADMIN_CRITICAL` 的 `USER_ADMIN_MANAGE` 覆盖 `sms → email → mfa`（password 通道本就不可用）。
- `apps/server/libs/system/src/data-scope/data-scope.service.ts`：`isProtectedTargetUser` / `isRootActor` 提升为 public（语义不变）。
- `apps/server/libs/guards/src/guards/sensitive-target.guard.ts`（新增）+ `libs/guards/src/index.ts`：条件守卫 `WalnutAdminGuardRequireSensitiveForTarget`。
- `apps/server/libs/auth/src/modules/audit/auth-audit.service.ts`：新增 `ADMIN_SENSITIVE = 'admin_sensitive'` 事件。
- `apps/server/libs/auth/src/modules/opaque/admin/opaque.admin.service.ts`：改密 finish / 清密成功路径审计（reason 可传）。
- `apps/server/apps/api/src/modules/auth/modules/opaque/admin/opaque.admin.controller.ts`：三个端点挂条件守卫；DTO 增加可选 `reason`（≤ 200）。
- `apps/server/apps/api/src/modules/system/identity/user_lock.controller.ts`：锁屏重置挂条件守卫 + 成功审计（`?reason=`）。
- `apps/server/apps/api/src/modules/system/identity/user.controller.ts`：update（`status === false`）/ delete 挂条件守卫 + 成功审计。
- `apps/server/libs/guards/src/guards/__tests__/sensitive-target.guard.spec.ts`（新增）、`libs/security/.../sensitive.service.spec.ts`、`libs/auth/.../opaque.admin.scope.spec.ts`（扩写）。
- `apps/server/apps/api/test/api/auth/admin-target-protection.api-spec.ts`（扩写为 step-up 矩阵 + 审计断言）。

### 2. 2A 设计要点与五态

- **两套独立 ring**：`jwt.access` / `jwt.refresh`，kid 命名空间不共享；Google 远程 JWKS、`RT_ENCRYPTION_KEY`、`MFA_ENCRYPTION_KEY`、`APP_COOKIE_SECRET`、`AUTH_OPAQUE_SECRET` 均未动。
- **env**：`JWT_ACCESS_TOKEN_KID` / `JWT_ACCESS_TOKEN_PREVIOUS_KEYS=kid:secret;kid:secret`，RT 同形；当前 secret 沿用 `JWT_*_TOKEN_SECRET`。kid 未设置 = `default`（阶段一零配置）。
- **五态**：
  | 状态     | 判据                     | 结果                                                                 |
  | -------- | ------------------------ | -------------------------------------------------------------------- |
  | current  | header.kid = 当前 kid    | 用当前 key 验签                                                      |
  | previous | header.kid 命中 previous | 用 previous key 验签 + `[AuthMetrics] jwt_old_kid_used`              |
  | unknown  | header.kid 不在 ring     | 受控拒绝：AT 40101 / RT 40102（**不新增契约码**）+ `jwt_kid_unknown` |
  | missing  | 无 kid / 非 JWT          | 回落当前 key + `jwt_kid_missing`（两阶段上线兼容）                   |
  | expired  | token 自身 `exp` 已过    | 验签层拒绝（previous key 的过期 token 同样拒绝）                     |
- **启动失败面**：kid 非法（非 `[A-Za-z0-9_-]` / >16）、previous 重复 kid、当前 kid 出现在 previous、previous secret < 32 字符、当前 secret 缺失 → `validateConfig` 直接抛错。
- **保留期**：previous key 至少保留「切换时刻 + `JWT_REFRESH_TOKEN_EXPIRE` + 时钟余量」；AT 侧到「切换时刻 + AT TTL」即可。`[AuthKeys]` 输出 `previousKeyRetention>=max(accessTtl, refreshTtl)` 作为提示，`jwt_old_kid_used` 归零后再删 previous。
- **两阶段上线**：阶段一只部署 ring 代码（单 key、token 也带 kid，验签行为等价）；阶段二全量实例支持 ring 后再切 `KID` / `SECRET` 并把旧 key 放进 `PREVIOUS_KEYS`。

#### 2A 轮换 runbook（AT / RT 分开做）

> 关键前提：**无 kid 的旧 token 只回落 current，`PREVIOUS_KEYS` 保护不到它**。
> 切换 current 之前必须先让所有存量 token 都变成「带阶段一 kid」的 token；
> AT / RT 各有独立的**切换前观察闸**。`[AuthKeys]` 的 `previousKeyRetention>=…`
> 只是**切换后**的保留期，不能替代切换前闸。

**阶段一（只部署 ring 代码，不换 secret）**

1. 显式设置并写进变更单：`JWT_ACCESS_TOKEN_KID=<stage1-kid>`（如 `k1`）、`JWT_REFRESH_TOKEN_KID=<stage1-kid>`（如 `r1`）。不要留空 —— 留空时实际生效 kid 是 `default`，后续 `PREVIOUS_KEYS` 必须写 `default:<old>`，照抄示例会全量 40101/40102。
2. 部署后核对启动日志：`[AuthKeys] access.currentKid=k1 refresh.currentKid=r1`，`previousKids=-`。
3. 观察 `[AuthMetrics] jwt_kid_missing{"kind":"access"}` / `{"kind":"refresh"}`：这是「还没有 kid 的老 token」的计数。

**AT 轮换**

4. 生成新 secret（≥ 32 字符随机）与新 kid（如 `k2`）。
5. **切换前闸**：阶段一部署后至少等满一个 AT TTL，且 `jwt_kid_missing{kind=access}` 归零（或明确选择维护窗口强制所有客户端重登）。未归零就切 = 未带 kid 的旧 AT 全部 40101。
6. 设置 `JWT_ACCESS_TOKEN_KID=k2`、`JWT_ACCESS_TOKEN_SECRET=<new>`、`JWT_ACCESS_TOKEN_PREVIOUS_KEYS=k1:<old>`（`k1` 必须等于阶段一**实际生效**的 kid）；滚动重启。核对 `[AuthKeys] access.currentKid=k2 access.previousKids=k1`。
7. 观察 `[AuthMetrics] jwt_old_kid_used{kind=access}` 归零（≥ AT TTL + 时钟余量）后，删除 `k1` 并滚动重启；此时旧 kid 的 AT → 40101。

**RT 轮换**

8. **切换前闸**：阶段一部署后至少等满一个 `JWT_REFRESH_TOKEN_EXPIRE`，且 `jwt_kid_missing{kind=refresh}` 归零；否则自阶段一以来未刷新过的 RT 行（无 kid）会在切 current 后立即 `missing → current(新 key)` 签名失败 → 40102，表现为一批用户被强制重登。不能等满 TTL 时，明确选择维护窗口并在窗口内强制重登（清 RT 行 / 全端登出）。
9. 设置 `JWT_REFRESH_TOKEN_KID=r2`、`JWT_REFRESH_TOKEN_SECRET=<new>`、`JWT_REFRESH_TOKEN_PREVIOUS_KEYS=r1:<old>`（`r1` = 阶段一实际 kid）；滚动重启。RT 的 ring 不与 AT 混用。
10. 观察 `jwt_old_kid_used{kind=refresh}` 归零（≥ `JWT_REFRESH_TOKEN_EXPIRE`）后再删 `r1`。

**多实例 / 回滚**

11. 多实例部署（R3 之前单 backend 容器不触发）：先把**新 key 放进所有实例的 `PREVIOUS_KEYS`（current 不动）→ 全量重启 → 再切 current**，避免未重启实例不认识新 kid。滚动重启期间不要只重启一部分就切 current。
12. **回滚**：把 `KID` / `SECRET` 指回旧 key，新 key 放进 `PREVIOUS_KEYS`，全量滚动重启；不要从 `PREVIOUS_KEYS` 删任何可能仍在被验证的 key。回滚后的旧实例同样要能识别新 kid（走第 11 步顺序）。
13. **演练记录**：`key-ring.service.spec.ts` 覆盖「previous 命中 → 可用」「previous key 签发的过期 token → 拒绝」「从 ring 退役 previous → 拒绝」；`auth-r1-keyring.api-spec.ts` 覆盖真实 HTTP 的「previous kid AT → 20000 / unknown kid → 40101 / 缺 kid → current 回落」。

### 3. 2B 判定矩阵与审计

| 操作者                      | 目标                         | 操作                                               | 结果                                                                                                                   |
| --------------------------- | ---------------------------- | -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 非 root（含 dataScope=ALL） | root / developer / safe user | 改密 / 清密 / 锁屏重置 / 禁用 / 删除               | **40105**（既有硬闸；step-up 不豁免，未放松）                                                                          |
| root                        | 受保护目标（非本人）         | 同上，未 step-up                                   | **40119**，meta 带 `level=admin_critical` / `operationType=user_admin_manage` / `availableMethods` / `preferredMethod` |
| root                        | 受保护目标                   | 同上，已完成同 level + 同 operationType 的 step-up | 20000                                                                                                                  |
| root / 非 root              | 普通目标                     | 同上                                               | 既有数据权限判定，不触发 step-up                                                                                       |
| 任意                        | 无目标 id（list / 批量）     | —                                                  | 不触发（守卫直接放行）                                                                                                 |
| 任意                        | 本人                         | —                                                  | 不触发（自操作）                                                                                                       |
| root                        | 受保护目标                   | `PUT /system/user/:id` 且 `status !== false`       | 不触发（`onlyWhenDisabling`；布尔 `false` 与字符串 `'false'` 都算禁用）                                                |

- **复用现有基础设施**：`sensitive_op:<userId>:<deviceId>:<level>`（15 分钟）+ `POST /security/sensitive/verify`；客户端 `sensitiveVerify` 拦截器零改动。
- **operationType 绑定**：`hasPermissionForOperation` 要求授权数据里的 `operationType` 匹配；不匹配时 `checkVerificationStatus(..., requiredOperationType)` 重新下发挑战，而不是误报 `needsVerification=false`。既有静态 `sensitive.guard` 仍只按 level 判，不改既有端点语义。
- **审计**：`[AuthAudit] admin_sensitive`，字段 `actorId` / `targetUserId` / `reason` / `meta.operation`。step-up 拒绝（`step-up-required`）与通过（`step-up-passed`）由守卫记录；业务成功由服务 / 控制器记录（`admin-password-change` / `admin-password-clear` / `admin-lock-reset` / `admin-user-disable` / `admin-user-delete`），可选 reason 归一后最长 200 字符。**不记录 secret / 口令 / 验证码 / OPAQUE 记录**。
- **豁免登记**：条件守卫只作用于 HTTP 管理端。内部服务调用（如 `SysUserCrudService.delete` 的单测/系统通道、未来的自动任务）不经过 HTTP 装饰器，天然不触发 step-up —— 这是分层边界，不是漏洞；如果未来出现新的 HTTP 管理端点操作高角色目标，必须显式挂本守卫。锁屏重置 / 改密 / 清密 / 用户 update·delete 之外没有新增豁免。
- **运维前置**：root 操作者必须先绑定至少一种安全验证方式（安全邮箱 / 手机 / TOTP）。三者都没有时 `checkVerificationStatus` 会先抛 40000 `noVerifyMethodAvailable`（fail-closed），不会降级成无验证放行。
- **回滚**：移除装饰器 + 守卫即可（revert），不引入运行时开关（安全控制不应有默认「一键关掉」的路径）。

### 4. 门禁记录（本批）

```text
# 2A 单测
pnpm -C apps/server exec vitest run --config ./apps/api/vitest.config.ts \
  libs/config/src/__tests__/jwt-key-ring.spec.ts \
  libs/token/src/__tests__/key-ring.service.spec.ts \
  libs/token/src/__tests__/token.service.spec.ts \
  libs/auth/src/modules/refresh/__tests__/refresh.strategy.spec.ts \
  libs/auth/src/modules/jwt/__tests__/jwt-access.strategy.spec.ts
→ 5 files / 79 tests passed

# 2B 单测（守卫 / 服务 / opaque admin）
→ libs/guards sensitive-target + libs/security sensitive.service + opaque.admin.scope
→ 43 tests passed

# 全量单测
pnpm -C apps/server exec vitest run --config ./apps/api/vitest.config.ts
→ 225/226 files passed；唯一失败为并行 Agent 在途的 wechat 端点清单
  （libs/guards/src/guards/__tests__/risk.sensitivity.spec.ts 要求为 /auth/wechat/** 显式归类，
   非本批新增路由）

# 定向 integration（真实 PG + Redis）
refresh-rotation / jwt-guard / auth-session / admin-target-protection / auth-r1-keyring
→ 5 files / 58 tests passed（teardown 只 drop 本轮库，Redis 残留 0）

# 类型
pnpm -C apps/server types:check
→ 本批 0 错误；剩余 3 错误在并行在途文件
  （apps/api/test/api/auth/client-account.api-spec.ts 的 delete env、
   libs/cache/src/service/__tests__/mfa.cache.spec.ts 的 TokenTtl 端口新方法）

# 契约
packages/platform-any/contract：vitest run -u → 1 snapshot updated（USER_ADMIN_MANAGE）
```

### 5. 与计划的偏差与未完成项

1. **解析器落在 `libs/config/src/utils/jwt-key-ring.ts`，不是 `libs/token/src/key-ring.ts`**：启动校验在 infra 层（`validateConfig`），`libs/token` 是 tech-assemble，反向 import 会违反 ADR 0022 的分层方向；token 侧只消费同一份纯函数。
2. **指标事件未并入 `libs/exceptions` 的 `IWalnutAdminAuthMetric`**：`jwt_kid_*` 不是 4012x 响应码映射，且只在 key ring 选 key 时产生；tag 行由 `JwtKeyRingService` 直接输出，格式仍为 `[AuthMetrics] <event> {...}`，采集器按前缀检索不受影响。
3. **RT 的 previous key 只做单测**：API 级轮换需要改 env 并重启进程；`key-ring.service.spec.ts` 已分别覆盖 AT / RT 两套 ring 的 current / previous / unknown / missing / 过期。
4. **未做**：把 `jwt_kid_*` 接入 3C 的指标聚合文档（属批次 3C）；未新增 Prometheus 端点（本路线图不做）。
5. **环境流程约束（Review P1-4）**：本批为跑 integration 执行过 `pnpm setup-env`，覆盖了在用 `env-local/`（含本地微信凭据）。后续批次**不得对正在使用的 env-local 直接跑 setup-env**；需要解密时先备份该目录，或在独立 worktree 里跑，覆盖前确认没有未提交的本地 env 修改。本批未恢复、未打印 / 比对任何 secret（由 owner 自行填回本地微信两键）。

## 批次 1 Review

> 第三轮只读复审（2026-12-12）。范围：`AUTH_CLIENT_ENFORCE` / `AUTH_REALM_ENFORCE` 开关与启动摘要、存量会话清理 CLI、40120-40124 指标基线、兼容/回滚与测试。**除本节外未改代码，未 commit / 未 push。** 本节追加在批次 2 记录之后，避免改动批次 2 的在途内容；引用行号以当前工作区为准（会漂移）。

### 结论

**不予通过：先修 P0-1；P1 建议同批修复，或由 owner 明确签字接受后再合并。**

功能面完整度合格：开关解析/显式来源、启动摘要不含 secret、dry-run/apply/幂等、40120-40124 计数与敏感字段过滤、真实 PG/Redis 的 observe/enforce/回滚链路都有测试；本次复跑的相关单测与 API 用例全绿。阻断项是一个类型门禁回归（P0）和六项生产安全/可运维缺口（P1）：

- 空字符串数值 env 被解析成 0（`AUTH_RT_REUSE_GRACE_SECONDS=` 会真的关掉 reuse 宽限）；
- 清理 CLI 的 `[AuthAudit]` 与 Redis 失败警告被 `logger:false` 吞掉；
- 破坏性 `--apply` 缺 `--yes` / 目标库断言；
- 生产镜像里 runbook 给的 CLI 命令不可执行；直接 `node` 又会跑 bootstrap（含非幂等 `rotateAppKey`）；
- 批次 1 新增 API spec 未进 CI；
- prod 未显式设置开关仍是 warn-only 的 fail-open。

P2 共 13 项，见下表（含与 R2 policy env 的 split-brain、指标 cardinality、SQL 与 contract 漂移、Redis 删除失败不可重试等）。

### P0（必须修，合并阻断）

**P0-1 `process.d.ts` 的必填声明打破既有 spec 的类型检查**

- 位置：`apps/server/libs/types/src/process.d.ts:62-63`；`apps/server/apps/api/test/api/auth/client-account.api-spec.ts:88-89`。
- 影响：本批把 `AUTH_CLIENT_ENFORCE` / `AUTH_REALM_ENFORCE` 加进 `ProcessEnv` 时用了必填 `string`；既有（HEAD 已存在、当前未修改）的 `delete process.env.AUTH_REALM_ENFORCE` / `delete process.env.AUTH_CLIENT_ENFORCE` 触发 TS2790。`pnpm -C apps/server types:check` 当前 4 错，其中这 2 条由本批引入；prepush 的 `types` 段与 CI 必红。实施记录第 750 行「剩余错误全部来自并行 Agent（client-account 的 delete env 类型）」的归因不成立：该文件在 HEAD 中已存在且工作区未修改。
- 最小修复：把两个属性改为可选（`AUTH_CLIENT_ENFORCE?: string` / `AUTH_REALM_ENFORCE?: string`）；或把既有测试两行改成 `Reflect.deleteProperty(process.env, ...)`（本批新 spec 已是此写法）。优选可选声明：`process.env` 的语义本来就是「可能未设置」，`process-env.drift.spec.ts` 只按键名对账、不受影响。
- 验证：`pnpm -C apps/server types:check` 应只剩并行在途文件的错误；在受信环境回归 `client-account.api-spec.ts`。

### P1（建议同批修，或由 owner 明确接受）

**P1-1 空字符串数值 env 被解析成 0**

- 位置：`apps/server/libs/config/src/modules/auth.config.ts:5-10`（`readNumber`），调用点 `:114`、`:116`、`:119-120`。
- 影响：`Number('') === 0`，所以 `AUTH_RT_REUSE_GRACE_SECONDS=` / `AUTH_CLIENT_MAX_SESSIONS=` / `AUTH_DEFAULT_ABSOLUTE_TTL_*=` 的「空键」（dotenv 常见写法）会变成 0，而不是默认值。`AUTH_RT_REUSE_GRACE_SECONDS=0` 是真实语义（无宽限），并发刷新会被判 40124；`validation.ts:41-47` 明确把空串视同未配置，两边口径不一致；启动摘要会打印 0。
- 修复：`readNumber` 开头加 `if (value === undefined || value.trim() === '') return fallback`；为四个数值键补 `''` / 纯空白单测（`auth.config.spec.ts`）。

**P1-2 清理 CLI 的审计与 Redis 失败警告被 `logger:false` 吞掉**

- 位置：`apps/server/apps/cli/src/auth-session-maintenance.ts:34`；`apps/server/libs/auth/src/modules/maintenance/session-maintenance.service.ts:72-135`；`apps/server/libs/auth/src/modules/maintenance/session-maintenance.cli.ts:210`；`apps/server/libs/auth/src/modules/audit/auth-audit.service.ts:96-113`。
- 影响：Nest 的 `logger:false` 会 `Logger.overrideLogger(false)`；`AuthAuditService.emit` 走 `Logger('AuthAudit')`，`apply` 的 warn 也走 Logger，全部不输出。CLI 却打印「审计事件见 [AuthAudit] security_policy」；生产实际只有计数，没有每用户审计，也没有 Redis 删除失败告警。
- 修复：CLI 注入写 stderr 的 `LoggerService`（保证 `--json` 的 stdout 干净），或让 `apply` 把审计事件作为结构化结果返回、由 CLI 打到 stderr；补 CLI 级捕获 stderr 的测试。

**P1-3 `--apply` 缺确认与目标库断言**

- 位置：`apps/server/apps/cli/src/auth-session-maintenance.ts:62-69`、`:37-48`；计划 `:527`。
- 影响：`--apply` 只依赖默认 dry-run 与一行 stderr 的 host/name；没有 `--yes`、没有 expected db/host 校验，误连生产/备份库时会直接不可逆撤销。计划风险表明确要求「要求 --yes 才 apply」，实现没有对应旗标（解析器反而会把 `--yes` 当未知参数拒绝）。
- 修复：`--apply` 强制 `--yes`；加 `--expect-db` / `--expect-host` 不匹配即退出；把 target（host/port/db/role，不含密码）写进 `--json` 报告。

**P1-4 生产 runbook 命令与部署产物不匹配；直接 node 会跑 bootstrap**

- 位置：`apps/server/package.json:37`；`apps/server/Dockerfile`（第 20-22 行、第 50 行）；`apps/server/apps/api/src/modules/techniques/task/bootstrap-task.module.ts:33-45`；计划 `:697`、`:700`。
- 影响：生产镜像只有 node + prod deps（无 pnpm、无 nest devDependency），runbook 的 `pnpm -C apps/server auth:sessions:maintenance` 在容器内不可执行；镜像也没有提供该包装命令。可直接 `node dist/apps/cli/src/auth-session-maintenance.js`，但 runbook 没写；且这样调用是否安全取决于环境：backend 容器里 compose 注入了 `WORKER_STANDALONE=true`，AppModule 会跳过 bootstrap；`docker run` 直接起镜像或宿主机 checkout 没有这个 env，会执行 6 个 bootstrap（含非幂等 `rotateAppKey`）。本地脚本每次 `nest build cli -c infra/nest/dev.json`，在生产宿主上跑还会用 dev 构建覆盖 `dist`。
- 修复：CLI 入口在 `NestFactory.create` 前自行设置 `WALNUT_ADMIN_BOOTSTRAP_TASKS=off`；runbook 改为 `docker compose exec backend node dist/apps/cli/src/auth-session-maintenance.js ...`；build/run 拆开，生产只跑已构建产物。

**P1-5 批次 1 API spec 未进 CI**

- 位置：`.github/workflows/ci.yml:593`；计划 `:88`。
- 影响：`auth-r1-enforce.api-spec.ts` 没有被任何 workflow 或 prepush 引用；`auth-api` job 只跑 authorization-matrix / visitor-semantics。强制开关与清理的回归只在本地有效。
- 修复：把新 spec 加进 `auth-api` 的 run 行（fork notice 同步），或按批次 3 计划建 `test:security` 固定清单。

**P1-6 prod 未显式设置开关仍 fail-open（warn-only）**

- 位置：`apps/server/apps/api/src/main.ts:49-54`；`apps/server/libs/config/src/utils/auth-runtime-summary.ts:45-71`；计划 `:114`、`:576`。
- 影响：D-1 最终选 warn 而非启动失败；部署漏配两行时生产继续 observe，只有两条 `console.warn`（绕过 Winston，`logs/error` 文件里看不到），没有 per-request 一次性提示或 /health 可观测字段。一次漏看日志就把「生产化强制」变成默认关闭。
- 修复：二选一：运维确认后按 D-1 收紧为 `validateConfig` 失败；或保留 warn 但加机械闸（发布检查清单 / 部署脚本检查 `[AuthConfig]`，或 health 暴露 observe/enforce）。warn 改走 `Logger`。需 owner 对退化方案签字。

### P2（登记，不阻断本批）

| ID    | 位置                                                                          | 影响                                                                                                                                                                           | 建议                                                                                                                             |
| ----- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| P2-1  | `auth-runtime-summary.ts:38-39`；`client-policy.env.ts`（R2 在途）            | 摘要的 maxSessions / absoluteTtl 读 `auth.client`，R2 运行时改读 `resolveClientPolicyEnv()`；env=0 / 大小写差异时摘要与生效值不一致。                                          | R2 落地后摘要复用同一解析函数；或删掉这三个「legacy 默认」字段。                                                                 |
| P2-2  | `validation.ts:280-290`；`client-policy.env.ts:74-85`                         | 启动校验把枚举 trim/lower 后接受（`REPLACE` 通过），R2 读取器只接受精确小写，运行时静默回退默认，等于绕过「脏值启动失败」。                                                    | 两处共用一个解析函数；R2 文件当前在改，登记到其批次。                                                                            |
| P2-3  | `exception.filter.ts:68-73`                                                   | `path` 直接取自 `request.path`；带 id 的路径产生无界标签 cardinality；40121 也不区分 AT 校验 vs refresh。                                                                      | 用路由模板 / 归一化 path；后续在拒绝点补子事件名。                                                                               |
| P2-4  | `refresh.shared.service.ts:308-314`；`exception.filter.ts:63-74`              | 同一次 40124 可能同时出现 `rt_reuse_detected_in_tx` 与 `rt_reuse_detected` 两条 `[AuthMetrics]`；按前缀粗聚合会重复计数。                                                      | 文档固定 filter 的 `rt_reuse_detected` 为权威计数，或去掉 in-tx 重复行。                                                         |
| P2-5  | `session-maintenance.basic.repository.ts:96-103`                              | SQL 硬编码四个 clientType 与 realm CASE；contract 新增端类型时会把它判成 unknown 并批量撤销。                                                                                  | 从 `ClientTypeList` / `getRealmByClientType` 生成谓词，或加 drift spec。                                                         |
| P2-6  | `session-maintenance.basic.repository.ts:51-55`                               | 只检查 `DATABASE_PG_USER/PASS` 存在，不校验 `rolbypassrls/rolsuper`；误配成运行时 app 角色时 `sys_user` 被 RLS 过滤，dry-run 假报 `total=0`。                                  | 启动时查 `current_user` 的 bypassrls/rolsuper，非管理角色受控报错；打印 role。                                                   |
| P2-7  | `session-maintenance.service.ts:52-70`                                        | Redis 删除失败只计数；行已 revoked，重复 `--apply` 读到空集，泄漏的会话键不再重试（AT 可活到 TTL）。                                                                           | 增加 `--sessions-only` / 按 `revoke_reason=forceQuitOnline` 重试未删键；或输出失败行清单。                                       |
| P2-8  | `session-maintenance.basic.repository.ts:64-75`                               | 管理 DataSource 只复制 host/port/database，没有 ssl / statement_timeout；TLS-only 生产库连不上，长事务无上限。                                                                 | 复用 app DataSource 的 ssl/extra/timeout 配置。                                                                                  |
| P2-9  | `session-maintenance.cli.ts:179-198`                                          | 人读 dry-run 无上限打印全部行；大库会刷屏并淹没摘要。                                                                                                                          | 默认摘要 + 前 N 行，`--json` 保留全量或加 `--limit`。                                                                            |
| P2-10 | `auth-r1-enforce.api-spec.ts:71-83`、`:124-134`、`:158-212`                   | 只覆盖 client + realm 同时开的组合行（实际先命中 client 闸）；没有 realm 单闸的 API 隔离、另一用户 legacy 行不被误撤、`--device`、expired/revoked 不计入 active stats 的用例。 | 补 isolate 用例、第二用户行、expired/revoked 行断言；realm 单闸已有 `refresh.reuse.spec` / `jwt-access.strategy.spec` 单测兜底。 |
| P2-11 | `main.ts:51-54`                                                               | `[AuthConfig]` 与 prod warn 走 `console.log/warn`，绕过 Winston；生产若只采集 `logs/application-*.log` / `logs/error-*.log`，启动摘要与告警不在文件里。                        | 改用 `Logger.log/warn`，保持 `[AuthConfig]` 可 grep。                                                                            |
| P2-12 | `session-maintenance.service.ts:120-135`；`auth-session-maintenance.ts:40-48` | 审计事件没有 actor（谁执行 CLI），`--json` 也没有 target/role/timestamp；回放只能看到「哪个用户被清理」。                                                                      | 事件补 `actor` / `meta.actor`，报告补 target/role/timestamp（不含密码）。                                                        |
| P2-13 | 计划 `:693-701`；`auth-enforce.ts:38-42`                                      | runbook 只在计划文档里，docs 站 / sidebar 无入口；启动错误指向 repo 内 plan 路径。                                                                                             | 批次 3 提前落 runbook 页并从启动消息指向文档站；或在 deploy README 加一节。                                                      |

### 门禁结果（本次复跑）

- 单测（本批 5 个文件）：`pnpm -C apps/server exec vitest run --config ./apps/api/vitest.config.ts ...` → 5 files / 84 tests passed。
- 配置与 drift（3 个文件）：同上命令 → 3 files / 45 tests passed（含 `process-env.drift.spec.ts` 双向对账）。
- API（真实 PG/Redis）：`pnpm -C apps/server test:integration apps/api/test/api/auth/auth-r1-enforce.api-spec.ts` → 1 file / 7 tests passed；teardown 只 drop 本轮库，Redis 残留 0。
- 类型：`pnpm -C apps/server types:check` → **FAIL**，4 errors / 3 files；本批 2 条见 P0-1，另 2 条为并行在途文件（`auth-r1-keyring.api-spec.ts:6`、`mfa.cache.spec.ts:46`）。实施记录第 750 行的归因不成立，该门禁记录不能作为通过依据。
- ESLint（本批 9 个源文件）：通过。
- `oxfmt --check`（本批 11 个文件）：通过。
- `pnpm walnut lint:docs-refs`：通过（396 篇活文档）。
- 未复跑：全量 `pnpm test`、`pnpm prepush`、docs build；CI 未接新 spec（见 P1-5）。

### 兼容 / 回滚 / 与其它批次的衔接

- 默认 observe 行为零变化；显式 `0/false` 与未设置通过 `source=env/default` 可区分；脏值启动失败（P1-1 的空串语义是唯一死角）。
- 强制打开后：旧 AT 在 validator 处 40121，旧 RT 在 refresh 处 40121；清理撤销 RT 行并删会话键，晚于 enforce 执行是安全顺序。回滚把 env 改回 `0` 即可恢复 observe；`--apply` 不可逆，与记录一致。
- 与 R1 批次 2：`main.ts` 已出现 `[AuthKeys]`（2A 在途），启动摘要顺序无冲突；但 `process.d.ts` / `validation.ts` / `auth.config.ts` 与 2A 同文件，P0-1 的修复要按 hunk 与 2A 协调，避免把 2A/微信段的改动带进批次 1 提交。
- 与 R2 批次 A：P2-1 / P2-2 是 config 与 policy env 的 split-brain；R2 落地前必须收敛，否则「启动摘要」不再等于「生效值」。
- 与 R1 批次 3：40120-40124 的错误码与映射未改，3A 的 401 终态映射不受影响；3C 的日志脱敏需把 `userId/deviceId/sessionId` 视为允许字段，并注意 CLI 的 `logger:false` 让 `[AuthAudit]` 完全不可见（P1-2）。

### 遗留

- **P0-1 修复**是本批唯一合并阻断；修后必须重跑 `pnpm -C apps/server types:check`。
- P1-3 / P1-4 / P1-6 的推荐方案已在本轮修复结果中落地（`--apply --yes` + 目标断言 / 生产镜像 node 入口 / D-1 fail-closed）；若 owner 不接受，合并前回退对应 hunk 即可。
- P1-5 已接入 `auth-api` job；批次 3 的 `test:security` 固定清单可在此基础上继续收敛。
- P2-13 的 runbook 页、P2-1 / P2-2 的 config 收敛分别留给批次 3 与 R2；登记不丢失。
- 本次复审未改任何代码、未 commit、未 push；除本节外，本文件只追加了本 Review。

### 修复结果（2026-12-12，实施 Agent）

| 项                             | 状态 | 修复与证据                                                                                                                                                                                                                                                                                             |
| ------------------------------ | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| P0-1 process.d.ts 必填声明     | 已修 | `AUTH_CLIENT_ENFORCE` / `AUTH_REALM_ENFORCE` 改为可选 `?: string`；`pnpm -C apps/server types:check` 本批 0 错误（全仓剩余错误均来自并行在途文件）                                                                                                                                                     |
| P1-1 空串数值 env              | 已修 | `readNumber` 空串 / 纯空白回落默认值；单测覆盖四个数值键（`AUTH_RT_REUSE_GRACE_SECONDS=` 不再变成 0）                                                                                                                                                                                                  |
| P1-2 CLI 审计/警告被吞         | 已修 | CLI 注入 stderr `LoggerService`，只转发 `AuthAudit` / `SessionMaintenanceService`；单测含 `AuthAuditService.emit` 真实落 stderr 断言                                                                                                                                                                   |
| P1-3 `--apply` 缺确认/目标断言 | 已修 | 缺 `--yes` 直接拒绝；`--expect-db` / `--expect-host` 不匹配拒绝；target（host/port/db/role）进 `--json`；单测覆盖                                                                                                                                                                                      |
| P1-4 生产命令不可执行          | 已修 | CLI 入口动态 import AppModule 前设置 `WALNUT_ADMIN_BOOTSTRAP_TASKS=off` + `WORKER_STANDALONE=true`；package 拆 `auth:sessions:maintenance:dev`（本地构建+运行）与 `auth:sessions:maintenance`（只跑产物）；runbook 改 `docker compose exec backend node dist/apps/cli/src/auth-session-maintenance.js` |
| P1-5 新 spec 未进 CI           | 已修 | `.github/workflows/ci.yml` 的 `auth-api` job 加入 `auth-r1-enforce.api-spec.ts`，notice 同步；`pnpm walnut lint:workflows` 通过                                                                                                                                                                        |
| P1-6 prod 未设置仍 fail-open   | 已修 | `validateConfig` 在 `NODE_ENV=production` 且任一强制开关未显式设置时启动失败；`AUTH_ALLOW_OBSERVE_IN_PROD=1` 为唯一显式豁免；单测覆盖两开关缺失 / 单开关缺失 / 豁免 / dev 放行                                                                                                                         |

修复后复跑：

- 单测（config / exceptions / maintenance）：`pnpm -C apps/server exec vitest run --config ./apps/api/vitest.config.ts libs/config libs/exceptions/src libs/auth/src/modules/maintenance` → 12 files / 191 tests passed。
- API：`pnpm -C apps/server test:integration apps/api/test/api/auth/auth-r1-enforce.api-spec.ts` → 1 file / 7 tests passed。
- 类型：`pnpm -C apps/server types:check` → 本批 0 错误；全仓剩余 1 条来自并行在途文件（mfa.cache.spec.ts）。
- CI workflow：`pnpm walnut lint:workflows` → 通过。
- CLI 冒烟：`--dry-run --json` 输出 target；`--apply` 缺 `--yes` exit 1；`--expect-db` 不匹配 exit 1（均未写库）。
- 文档：`pnpm walnut lint:docs-refs` / `lint:doc-ts` / 本批文件 `oxfmt --check` 通过。
- 未 commit / 未 push。

## 批次 2 Review

> 第三轮只读复审（2026-12-12）。范围：2A JWT key ring / kid（配置解析、签发与验签五态、轮换与回滚）与 2B 高角色目标 step-up + 审计（守卫矩阵、40105/40119 优先级、真实 HTTP 用例）。**除本节外未改任何代码，未 commit / 未 push。** R1 批次 1 正在改 `process.d.ts` / `validation.ts` / `main.ts`，本节按当前工作区状态核对两批共存；行号以当前工作区为准（会漂移）。

### 结论

**不予通过：先修 P0-1（生成物门禁）；P1 建议同批修复，或由 owner 明确签字接受后再合并。**

安全语义面基本成立：AT/RT 两套独立 ring；签发写 `kid`；current / previous / unknown / missing 四态选 key（AT 的 expired 由验签层判）；未知 kid 复用 40101 / 40102 不新增契约码；启动期 fail-closed（非法 kid、重复 kid、current 与 previous 冲突、previous secret 过短、当前 secret 缺失）；`[AuthKeys]` 摘要不含 secret；step-up 只约束 root 操作者且不放松 40105 硬闸；审计字段 actor / target / reason / operation 完整。以上均有代码与单测/真实 HTTP 用例支撑，本次复跑的定向单测与契约测试全绿。

阻断项是**生成物未随 DTO / 契约变更重生成**（prepush 的 `openapi` 段与 CI 的 openapi job 必红）；另有四项 P1：previous-keys 解析错误会把 secret 打进启动日志、RT 轮换 runbook 会立即打死存量无 kid RT、新 API spec 的 env 清理会污染同 worker 的后续 spec、以及本轮为跑 integration 执行 `pnpm setup-env` 覆盖了 env-local（流程事故，见 P1-4）。

### P0（必须修，合并阻断）

**P0-1 OpenAPI / 生成类型未随 2B 的 DTO 与契约变更重生成**

- 位置：`apps/server/openapi.json` 的三份 admin DTO schema（`AuthOpaqueStartChangePasswordForAdminDTO` / `AuthOpaqueFinishChangePasswordForAdminDTO` / `AuthOpaqueClearPasswordForAdminDTO`）与 `SecuritySensitiveVerifyRequestDTO.operationType.enum`；`packages/generated/api-types/src/schema.d.ts`。DTO 真源 `apps/server/apps/api/src/modules/auth/modules/opaque/dto/opaque.dto.ts:186-209`，契约真源 `packages/platform-any/contract/src/security.ts:30-45`。
- 影响：三份 admin DTO 新增了可选 `reason`，敏感操作枚举新增了 `user_admin_manage`；当前 `openapi.json` 的三份 schema 仍只有 `id/start`、`id/finish`、`id`，verify 枚举仍停在 `identity_manage`，`schema.d.ts` 同样缺值。prepush 的 `openapi` 段（`tooling/scripts/src/ci/prepush.ts:227-250`，含 `git diff --cached` 复核）会重导出并比对，CI 的 openapi job（`.github/workflows/ci.yml:443`）走同一命令，二者必红；`@walnut/api-types` 作为前端类型真源也在静默说谎。
- 最小修复：在环境可用（PG/Redis + 已解密的 env-local，**不要为此再跑 setup-env**）的机器上执行 `pnpm -C apps/server openapi:export` 与 `pnpm -C apps/server openapi:generate`，提交 `apps/server/openapi.json` + `packages/generated/api-types/src/schema.d.ts`，再跑 `pnpm -C apps/server openapi:check` 确认两段都绿。`openapi.json` 正被并行批次共用，重导前先确认其它 DTO 改动已收敛，避免把别人的 diff 带进 2B 提交。
- 验证：`pnpm -C apps/server openapi:check` 绿；`git diff` 只含 2B 的 `reason` 与 `user_admin_manage` 增量；`auth-r1-keyring` / `admin-target-protection` API spec 不受影响。

### P1（建议同批修，或由 owner 明确接受）

**P1-1 previous-keys 解析失败时把 secret 原文打进启动错误**

- 位置：`apps/server/libs/config/src/utils/jwt-key-ring.ts:94-99`。
- 影响：`parseJwtPreviousKeys` 在「缺冒号 / kid 为空」时把整段 `entry` 用 `JSON.stringify` 拼进错误文案。最常见的误配就是把旧 secret 直接写进 `JWT_*_PREVIOUS_KEYS`（漏了 `kid:`，或把 `:` 写成 `=`），此时**整个旧签名密钥**会随启动失败打印到 stderr / CI 日志。摘要面（`formatJwtKeyRingSummary`）确实不含 secret，但错误通道漏了。
- 最小修复：错误文案只报段序号与长度（如「第 2 段非法（length=…）」），或只回显冒号前的 kid 侧并固定提示「secret 不打印」；补单测：把 secret 当整段输入时，`toThrow` 的 message `not.toContain(secret)`。
- 验证：`pnpm -C apps/server exec vitest run --config ./apps/api/vitest.config.ts libs/config/src/__tests__/jwt-key-ring.spec.ts`。

**P1-2 RT 轮换 runbook 会立即打死存量「无 kid」RT，且阶段一 kid 未固化**

- 位置：本文件「批次 2 实施记录」的 2A 轮换 runbook（`JWT_*_KID` / `PREVIOUS_KEYS` 三步）；代码 `apps/server/libs/config/src/utils/jwt-key-ring.ts:157-162`（无 kid → current）。
- 影响：无 kid 的 token **只回落 current**，`PREVIOUS_KEYS` 保护不到它。部署阶段一之后，历史 RT 行（签发时还没有 kid）只有在该用户刷新过一次后才会变成带 kid 的新 RT；轮到阶段二把 RT 的 `KID/SECRET` 切到新 key 时，所有「自阶段一以来还没刷新的 RT」会立刻 `missing → current(新 key)` → 签名失败 → 40102，admin 端按终态清会话，表现为一批用户被强制重登（RT TTL 越长面越大）。runbook 现在读起来是「阶段一部署完就可以切」，缺一道「等满一个 `JWT_REFRESH_TOKEN_EXPIRE` / 观察 `jwt_kid_missing{kind=refresh}` 归零」的前置闸。
- 另：阶段一若没有显式设置 `_KID`，实际 kid 是 `default`；runbook 示例写 `PREVIOUS_KEYS=k1:<old>`。照抄会让阶段一签发的 AT/RT（kid=`default`）全部 unknown → 40101 / 40102。必须写明「previous 里的 kid 必须等于阶段一实际生效的 kid（未配置时是 `default`）」。
- 最小修复（runbook）：AT 与 RT 各自加切换前闸——AT：部署阶段一后等 ≥ AT TTL 且 `jwt_kid_missing{kind=access}` 归零；RT：等 ≥ `JWT_REFRESH_TOKEN_EXPIRE` 且 `jwt_kid_missing{kind=refresh}` 归零（或明确选择维护窗口强制重登）。阶段一的 kid 写进变更单，阶段二 `PREVIOUS_KEYS` 用它。`[AuthKeys]` 的 `previousKeyRetention>=…` 只是**切换后**的保留期，不能替代这道**切换前**的观察闸。
- 验证：dev 用一枚 pre-ring RT（无 kid）走「阶段一 → 不刷新 → 直接切 RT current」复现 40102，再按修正后的 runbook（等待 / 强制轮换）确认不出现。

**P1-3 key-ring API spec 的 env 清理会污染同 worker 的后续 spec**

- 位置：`apps/server/apps/api/test/api/auth/auth-r1-keyring.api-spec.ts:88-93`。
- 影响：`afterAll` 把 `JWT_ACCESS_TOKEN_KID` / `JWT_ACCESS_TOKEN_PREVIOUS_KEYS` 置为 `''`，注释称「空串与未配置同语义」。实际不是：`@IsOptional()` 只跳过 `null/undefined`，`@Matches(/^[\w-]{1,16}$/)` 会拒绝空串（本次已用 class-validator 实测：`kid=''` → 1 条 matches 错误）。集成/API 配置是 `isolate:false` + `fileParallelism:false`（`tooling/vitest-config/index.ts:54`），直接写 `process.env` 不会随文件结束还原（`unstubEnvs` 只还原 `vi.stubEnv`）。因此若本文件不是同轮最后一个 AppModule spec，后续 spec 的 `createApiApp()` 会在 `validateConfig` 直接失败。当前 5 文件定向跑通过很可能只是文件排序侥幸。
- 最小修复：`beforeAll` 快照原值，`afterAll` 逐键还原——原值为 `undefined` 时用 `Reflect.deleteProperty(process.env, key)`（与 `apps/server/apps/api/test/api/auth/auth-r1-enforce.api-spec.ts:110-111` 同款），否则写回原字符串；同时改掉那句错误注释。若批次 1 把 `process.d.ts` 的可选化扩到 JWT 键，这里可直接 `delete`。
- 验证：把本 spec 与 `refresh-rotation` / `jwt-guard` 放同一轮、调整文件顺序各跑一次，均绿。

**P1-4（流程事故登记）`pnpm setup-env` 覆盖了 env-local**

- 事实：2A 为跑 integration 执行过 `pnpm setup-env`，把用户本地 `apps/server/env-local/` 覆盖为 `env-encrypted/` 的解密结果，其中包含用户自己的微信 AppID/Secret。按任务约束，本次**未尝试恢复、未打印/比对任何 secret**。
- 影响：真机微信登录/绑定联调所需的本地凭据丢失（代码与 CI 不受影响）；若其它并行批次正依赖 env-local 的本地修改，也可能被同一动作覆盖。这是流程风险，不是代码缺陷。
- 处置：owner 用自己的来源重新填回 env-local 的微信两键（不经过本 Review、不入库）；后续任何批次**不要对正在使用的 env-local 直接跑 `setup-env`**——需要解密时先备份该目录，或在独立 worktree 里跑；确需覆盖前先确认没有未提交的本地 env 修改。建议在 `apps/server/AGENTS.md` 或 env 文档补一句这个边界（文档改动归批次 3 / owner）。

### P2（登记，不阻断本批）

| ID    | 位置                                                                                                           | 影响                                                                                                                                                                                                                                                                                                                     | 建议                                                                                                                                                                                                    |
| ----- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P2-1  | `validation.ts:317-347`；`jwt-key-ring.ts:127-129`                                                             | `JWT_*_KID=` 这类模板空值在 ring 里等价于未配置（trim 后回落 `default`），却在类校验层被 `@Matches` 拒绝 → 启动失败且文案像「kid 非法」，与仓库「空串视同未配置」口径不一致。                                                                                                                                            | 给两个 KID 加**只 trim、不 lower** 的 `@Transform`（空/纯空白 → undefined；不能复用 `toOptionalNormalizedString`，它会把 kid 小写化、改变 previous 匹配）；补 `validation.spec.ts` 的 `''` / 空白用例。 |
| P2-2  | `apps/server/apps/api/src/main.ts:59-65`                                                                       | `[AuthKeys]` 走 `console.log`，绕过 Winston；与批次 1 P2-11 同源。生产只采集 `logs/*.log` 时，轮换核对信号（runbook 依赖）不可见。                                                                                                                                                                                       | 与批次 1 一起改 `Logger.log`，保留 `[AuthKeys]` 前缀。                                                                                                                                                  |
| P2-3  | `sensitive-target.guard.ts:94-99`、`:166-177`；`data-scope.service.ts:352-359`；`role.repo.service.ts:102-110` | 守卫在 `ValidationPipe` 之前用原始 `params/body` 调 `isProtectedTargetUser`（只有 root 操作者会走到），非 UUID 目标会先打一条 PG uuid 转换错误 → 50000 而不是 40099，并制造日志噪声。                                                                                                                                    | 解析后先做 UUID 形态判断（不匹配返回 null，交给 pipe 报 40099），或复用 `WalnutAdminPipeUuid` 的纯校验；补 `params.id='junk'` 用例。                                                                    |
| P2-4  | `apps/server/apps/api/src/modules/system/identity/user_lock.controller.ts:271`、`:294-297`                     | `?reason=a&reason=b` 在 Express 查询解析下是数组，`reason?.trim()` 直接 TypeError → 50000。                                                                                                                                                                                                                              | `typeof reason === 'string'` 收窄（或给 query 加 string pipe）；补重复 query 用例。                                                                                                                     |
| P2-5  | 计划 §5.1.1「两阶段上线」；`key-ring.service.ts:83-101`                                                        | 滚动重启切换 CURRENT 时，未重启实例不认识新 kid，重启实例签发的 AT/RT 在旧实例上 40101 / 40102（反向由 previous 兜住）。当前 `deploy/docker-compose.yml` 是单 backend 容器，暂不触发。                                                                                                                                   | R3 多实例前补「先把新 key 放进所有实例的 PREVIOUS_KEYS（current 不动）→ 全量重启 → 再切 current」，或用蓝绿 / 维护窗口；现在就把三步写进 runbook。                                                      |
| P2-6  | `refresh.strategy.ts:19`；本文件五态表「expired → 验签层拒绝」                                                 | AT 成立，RT 不成立——RT 的过期由 `auth_refresh_token.expired_at` 行判，JWT 层故意 `ignoreExpiration: true`。口径写成「验签层拒绝」会误导轮换判断，且 RT 过期态没有用例。                                                                                                                                                  | 五态表拆 AT/RT 两列，RT 的 expired 标注「行级判定」；补一条 RT 过期行 → 40102 的用例。                                                                                                                  |
| P2-7  | `auth-r1-keyring.api-spec.ts:103-153`；`admin-target-protection.api-spec.ts:223-469`                           | 缺口：RT 的 kid 只有 provider 单测，没有 HTTP 级「previous RT 可刷新 / 未知 kid → 40102 / 新签 RT header 带 kid」；step-up 矩阵没覆盖 developer/safe 目标、自操作、operationType 不匹配（真实 Redis 数据）、`status:'false'` 字符串端到端，以及「非 root 先完成 step-up 仍 40105」。                                     | 按计划 §5.1.4 / §5.2.4 补齐；至少补 RT 40102 与 safe/developer 目标两条，其余登记。                                                                                                                     |
| P2-8  | 计划 §5.2.3 建议文件清单与 §11 验收；`sensitive.controller.ts:71-76`                                           | 计划仍指向 step-up 专用 spec 文件名，但实现扩写了 `admin-target-protection.api-spec.ts`，机械验收照计划找不到文件。另 `/security/sensitive/check` 不把 `type` 传给 `checkVerificationStatus`，ADMIN_CRITICAL 的预检按 level 判「已验证」，而新守卫按 operationType 收紧；客户端靠 40119 可自愈，但预检与守卫语义不一致。 | 计划改成「扩写既有 spec」；`check` 端点补 `operationType` 透传，或文档写明预检不保证 operationType 绑定。                                                                                               |
| P2-9  | `.github/workflows/ci.yml:593`                                                                                 | 2A / 2B 的新 API spec（keyring、扩写后的 admin-target-protection）不在 `auth-api` job；计划把 CI 接线放到 3C。keyring 接线回归只能靠本地 / 人工。                                                                                                                                                                        | 与批次 1 P1-5 一起在 3C 建 `test:security` 固定清单；在此之前至少在 PR 描述登记已手工跑过。                                                                                                             |
| P2-10 | `sensitive-target.guard.ts:77`、`:168`                                                                         | 新守卫引入 2 条 `ts/no-unsafe-member-access`（`request.body` 是 any）。当前 lint 不做 `--max-warnings`，不阻断；其它守卫多为 0 warning。                                                                                                                                                                                 | 局部收窄：`const body = request.body as Record<string, unknown>`。                                                                                                                                      |
| P2-11 | 计划 §5.2.1 与守卫注释                                                                                         | root 若没有任何可用 step-up 通道（安全邮箱 / 手机 / TOTP 都未绑定），`checkVerificationStatus` 会先抛 40000 `noVerifyMethodAvailable` 而不是 40119，root 将无法对受保护目标做任何改密 / 清密 / 锁屏重置 / 禁用 / 删除。这是 fail-closed 的正确方向，但属运维前置条件。                                                   | runbook 明写「root 必须先绑定至少一种安全验证方式」；或守卫把 40000 收敛成带 `availableMethods: []` 的 40119（需产品确认客户端表现）。                                                                  |

### 门禁结果（本次复跑）

- 2A / 2B 定向单测（8 文件）：`pnpm -C apps/server exec vitest run --config ./apps/api/vitest.config.ts ...`（jwt-key-ring / key-ring.service / token.service / jwt-access.strategy / refresh.strategy / sensitive-target.guard / sensitive.service / opaque.admin.scope）→ **8 files / 114 tests passed**。
- 契约：`pnpm --filter @walnut/contract test` → **5 files / 55 tests passed**（`USER_ADMIN_MANAGE` 快照已更新）。
- 全量单测：`pnpm -C apps/server test` → **228 files / 1 failed / 1994 passed / 1 skipped**；唯一失败是 `libs/guards/src/guards/__tests__/risk.sensitivity.spec.ts` 报未归类的 `/auth/wechat/**` 与 `/security/sign/miniapp/key`（未跟踪的并行 Agent 路由，非 2A / 2B 新增）。
- 类型：`pnpm -C apps/server types:check` → **FAIL 1 error**：`libs/cache/src/service/__tests__/mfa.cache.spec.ts:46` 的 `IWalnutAdminTokenTtl` 缺 `getRefreshTokenExpireSeconds`（未跟踪并行文件）；2A / 2B 文件 0 错误。
- ESLint（2A / 2B 21 个源 / 测试文件）：0 error / 2 warning（P2-10）。
- `oxfmt --check`（2A / 2B 15 个源文件 + 本计划文档）：通过。
- OpenAPI：**未通过（P0-1）**——未重生成；未在本机跑 `openapi:check`（需引导 AppModule + PG/Redis，静态核对已足以判定必红）。
- 未复跑：`test:integration` / API spec（避免与并行批次争用 PG/Redis 与集成库；实现记录称 5 files / 58 tests 绿，但 P1-3 使「全量 integration 的文件顺序」仍有风险）、`pnpm prepush`、docs build。
- R1 批次 1 的修复已进工作区（`AUTH_*` 可选、`AUTH_ALLOW_OBSERVE_IN_PROD`、prod fail-closed）；2A 的 `assertJwtKeyRingEnv` 仍在 `validateConfig` 内（`validation.ts:486-488`），`[AuthKeys]` 仍在 `main.ts:57-65`，两批无代码冲突。

### 测试质量

- 2A 单测确实覆盖 AT / RT 两套 ring 的 current / previous / unknown / missing；AT 的 expired 与「删除 previous 后拒绝」在 `token.service.spec.ts` 覆盖；RT 的过期由行级语义承担，未在 JWT 层测（P2-6）。API 级只覆盖 AT（登录 / refresh / previous / unknown / 缺 kid），RT 的 HTTP 面缺失（P2-7）。
- 2B 的 API 用例是真实 HTTP + 完整 AppModule + PG / Redis，step-up 走真实 `POST /security/sensitive/verify` + TOTP（不是直接写 Redis 授权键），并对 `AuthAuditService.emit` 断言 actor / target / reason / operation；质量好于只 mock 守卫的单测。缺口集中在目标类型（developer / safe / self）与 operationType 不匹配（P2-7）。
- 未发现「mock 自证」：守卫单测的 mock 只驱动分支，真实接线由 API 用例兜住；`sensitive.service` 的 operationType 绑定有独立 Redis mock 用例。

### 兼容 / 回滚 / 与其它批次的衔接

- 零配置部署行为与今天等价：两套 ring 都是「单 current key + kid=default」，签发带 kid，验签 missing→current；旧 AT / RT 继续可用。
- 切换 AT / RT current 时，**带 kid** 的旧 token 由 `PREVIOUS_KEYS` 兜住，**不带 kid** 的旧 token 只认 current——这是 P1-2 的核心，必须用观察闸 / 维护窗口覆盖，不能只靠保留期。
- 回滚同样要防「回滚后的旧实例不认识新 kid」的混合窗口（P2-5）；单实例无此问题。
- 与 R1 批次 1：`process.d.ts` / `validation.ts` / `main.ts` 同文件，2A 的 JWT 键声明目前是必填 `string`（`process.d.ts:85-90`），批次 1 只把两个 `AUTH_*` 改为可选；当前无 `delete process.env.JWT_*`，故无 TS2790。若批次 1 的可选化扩面，JWT 键应一起改 `?:`，P1-3 的 `Reflect.deleteProperty` 也随之更自然。提交时按 hunk 拆分，别把微信 / 批次 1 的改动带进 2A / 2B。
- 与 R2：step-up 的 `USER_ADMIN_MANAGE` 是新契约值（快照已更）；若 R2 的 policy 管理新增同 level 操作，注意 `sensitive_op` 单键覆盖会互相顶掉（一次同 level 验证覆盖同 level 的 operationType），当前只有本操作使用 ADMIN_CRITICAL，暂无实际影响。
- 与批次 3：P2-2 的日志通道、runbook 上文档站、`test:security` CI 清单与 `jwt_kid_*` 指标聚合文档都归 3C。

### 遗留

- **P0-1** 是唯一合并阻断；修后必须重跑 `pnpm -C apps/server openapi:check`。
- P1-1 / P1-3 是低成本代码 / 测试修复，建议同批做；P1-2 是 runbook 必改项（否则生产轮换按文档执行会强制一批用户重登）；P1-4 需 owner 恢复本地微信凭据并接受流程约束。
- P2-5 / P2-7 / P2-9 分别留给「扩容前」「测试补齐」「批次 3 的 CI 清单」；P2-11 的 root step-up 前置条件应进 runbook。
- 本次复审未改任何代码、未 commit、未 push；除本节外，本文件未做其它改动。**未执行 `pnpm setup-env`，未恢复 / 打印任何 secret。**

### 批次 2 Review 修复结果（2026-12-12）

**P0-1 已修复（OpenAPI / 生成类型）**

- 先重建 `@walnut/contract` dist（CLI 运行时消费 dist；不重建时新枚举不会进 schema），再在最终代码上跑 `pnpm -C apps/server openapi:export` + `openapi:generate`，已更新 `apps/server/openapi.json` 与 `packages/generated/api-types/src/schema.d.ts`。
- 生成物断言：三份 admin DTO 均含 `reason: { type: string, maxLength: 200 }`；`SecuritySensitiveVerifyRequestDTO.operationType.enum` 已含 `user_admin_manage`；`schema.d.ts` 的 `WalnutAdminConstSecuritySensitiveType` 同步。
- 一致性证明：连续两次「export + generate」产物的逐字节比对均为 identical（openapi.json / schema.d.ts）；`pnpm -C apps/server openapi:check` 在**临时 `GIT_INDEX_FILE`**（只把两件生成物写进临时 index，不碰真实暂存区）下两段均通过。真实 index 未 stage / 未 commit，因此 prepush 的 `git diff --cached` 仍会显示 vs HEAD 的差异，提交后才会绿；本批未为过闸而 stage / commit。
- 注意：重导产物包含并行批次已收敛的 route / DTO 增量（wechat / miniapp 等），这是当前工作区的真实状态，未手改生成物。

**P1-1 已修复（错误通道不回显 secret）**

- `parseJwtPreviousKeys` 的「缺冒号 / kid 为空」错误改为只报 `第 N 段非法（length=…）`，不再 `JSON.stringify(entry)`；`jwt-key-ring.spec.ts` 新增两条断言（整段 secret / 第二段误配），均断言 message 不含 secret。
- 验证：`libs/config/src/__tests__/jwt-key-ring.spec.ts` → 21 tests passed。

**P1-2 已修复（RT 轮换 runbook）**

- runbook 重写：阶段一必须先显式设置并记录 AT/RT 的 stage-1 kid（否则实际是 `default`，`PREVIOUS_KEYS` 必须写 `default:<old>`）；AT 切换前闸 = ≥ AT TTL 且 `jwt_kid_missing{kind=access}` 归零；RT 切换前闸 = ≥ `JWT_REFRESH_TOKEN_EXPIRE` 且 `jwt_kid_missing{kind=refresh}` 归零（或维护窗口强制重登）；`previousKeyRetention` 只是切换后保留期，不能替代切换前闸；多实例按「先加 previous → 全量重启 → 再切 current」。
- 代码依据补测：`refresh.strategy.spec.ts` 新增「无 kid 的 pre-ring RT + 已切 current → 只拿 current secret，验签失败」，把「无 kid 只回落 current」的 40102 机理钉住。

**P1-3 已修复（env 污染）**

- `auth-r1-keyring.api-spec.ts` 改为 `beforeAll` 快照、`afterAll` 逐键还原：原值 `undefined` → `Reflect.deleteProperty`，否则写回原字符串；不再写空串。新增用例验证「undefined 原值删除键 / 字符串原值写回」。
- 验证：keyring + refresh-rotation + jwt-guard 同一轮两种文件顺序（keyring 首 / keyring 尾）均 3 files / 33 tests passed。

**P1-4 已登记**

- 计划「与计划的偏差与未完成项」第 5 条与 overnight-worklog 决策记录第 7 条已明确：后续批次不得对在用 `env-local/` 直接跑 `setup-env`，需先备份或在独立 worktree 解密；本批未恢复 / 打印任何 secret。

**P2**

- 按 Review 登记，不扩本批范围（P2-1…P2-11 保持登记）。

**本轮门禁**

- 2A 单测：`jwt-key-ring` / `key-ring.service` / `token.service` / `jwt-access.strategy` / `refresh.strategy` → 5 files / 82 tests passed（新增 3 条）。
- 2B 单测：守卫 / 服务 / opaque admin / sensitive guard → 43 tests passed（未改实现，复跑）。
- 定向 integration：`auth-r1-keyring` 7/7；keyring + refresh-rotation + jwt-guard 两种顺序各 33/33；`admin-target-protection` 17/17。
- `pnpm -C apps/server types:check` → 0 error（并行在途文件的剩余错误已由对应批次收敛）。
- `openapi:export` / `openapi:generate` 已执行；双跑逐字节一致；枚举与 `reason` 已在两件生成物中核对。
- `pnpm walnut lint:docs-refs` / `lint:doc-ts` + 本批文件 `oxfmt --check` / ESLint 均绿。
- 未 commit / 未 push。

## 最终 integration 收口（2026-12-12）

> 范围：2B step-up 落地后，既有 integration spec 里「root 操作者 + root 目标」的旧夹具。**只改测试夹具，未改 `sensitive-target.guard` 与 40105/40119 语义，未 commit / 未 push。**

- **`user-lock-password.api-spec.ts` Q6**：目标原由 `registerRootUserFixture` 创建（root）。2B 后 root→root 命中受保护目标，本 spec 的 root actor 又未绑定任何验证方式，先撞 P2-11 的 40000。目标改为普通用户（`seedPermissionChainUser`），钉的是 §11「root 操作普通目标 → 不触发 step-up」；step-up 矩阵继续由 `admin-target-protection.api-spec.ts` 覆盖。
- **同源收口**：`opaque-admin.api-spec.ts` 的管理端改密/清密目标、`user.api-spec.ts` 的 clearPassword 目标同样从 root fixture 换成普通用户；前者给目标补 `MePermissions.AUTH.OPAQUE.CHANGE_PASSWORD` 以保留 me 通道改密用例。管理员权限判定与 40105 硬闸均未放松。（**2026-12-16 追记**：`MePermissions.AUTH.OPAQUE.CHANGE_PASSWORD` 权限点已随自服务去权限点移除，OPAQUE 改密现为无权限点双域自助；本条测试夹具记录保留为历史。）
- **复跑**：全量 integration 命令（auth / system / app-monitor / integration-auth / integration-db）→ 62 files / 571 tests 全绿；`pnpm -C apps/server test` → 228 files / 1998 passed + 1 skipped；`types:check` 0 error；`lint:docs-refs` / `lint:doc-ts` 与本批文件 `oxfmt --check` 全绿。**未 commit / 未 push。**

## 批次 3 实施记录

> **日期**：2026-12-12 ｜ **实施**：实施 Agent ｜ **状态**：3A/3B/3C 代码、测试、文档已完成；**未 commit / 未 push**。
> **基线**：工作区 dirty（R2 批次 B、小程序 Batch B、设备域等在途）。本批只改 3A/3B/3C 需要的文件；**未改** `packages/platform-any/contract/src/permissions.ts`、`libs/guards/src/authorization/**`、`libs/system/src/data-scope/**`、`apps/miniapp/**`；`wechat/**` **仅 R1-3C-1 改了出站日志**（`wechat-api.service.ts`）；也**未对在用 `env-local/` 跑 `setup-env`**。

### 1. 文件清单

**3A：admin AT 内存化 + sessionKey 恢复**

```text
packages/platform-web/client/src/persistent/storage/sessionStorage.ts              # 新增 AsyncSessionStorage（不可用时退化内存）
packages/platform-web/client/src/persistent/storage/sessionStorage.test.ts         # 新增适配器单测
apps/admin/src/store/modules/user/access-token.ts                                 # 去持久化；hydrate 只清理 legacy AT
apps/admin/src/store/modules/user/session-marker.ts                               # 新增 HAS_SESSION 布尔标记
apps/admin/src/store/modules/user/session-key-sync.ts                             # 新增 BroadcastChannel 同步（publish/request/signout）
apps/admin/src/store/modules/user/session-key-sync.types.ts                       # 同步模块类型面
apps/admin/src/store/modules/user/user-auth.ts                                    # 登录/刷新/登出/clearTokens 接线
apps/admin/src/store/modules/app/app-security.ts                                  # sessionKey → asyncSessionStorage + legacy 迁移
apps/admin/src/store/modules/app/session-key-storage.ts                           # 新增 localStorage → sessionStorage 一次性迁移
apps/admin/src/const/persistent.ts                                                # ACCESS_TOKEN 标 legacy；新增 HAS_SESSION
apps/admin/src/router/guard/modules/restore-auth.ts                               # 新增一次性恢复决策（纯函数 + 依赖注入）
apps/admin/src/router/guard/modules/restore-auth.guard.ts                         # 新增真实 store / channel / router 接线
apps/admin/src/router/guard/index.ts                                              # restore 注册在 beforeEach 之前
apps/admin/src/App/src/bootstrap.ts                                               # store hydrate 后初始化 session-key-sync
apps/admin/vitest.config.ts                                                       # 新增 admin 单测配置（jsdom + @ 别名）
apps/admin/src/store/modules/user/__tests__/{access-token,session-marker,session-key-sync}.test.ts
apps/admin/src/store/modules/app/__tests__/session-key-storage.test.ts
apps/admin/src/router/guard/modules/__tests__/restore-auth.test.ts
apps/admin/package.json / pnpm-lock.yaml                                          # 仅接入既有 vitest / jsdom / @walnut/vitest-config
apps/server/apps/api/test/architecture/client-token-storage.drift.spec.ts         # 新增存储边界机械门禁
```

**3B：CSRF 结论 + 小程序存储边界（文档为主，无生产代码改动）**

```text
apps/docs/src/zh-CN/content/backend/permissions/request-security.md               # CSRF 覆盖面表 + 不引入 double-submit 结论 + 触发条件
apps/docs/src/zh-CN/content/backend/permissions/token-session.md                  # admin 端侧凭据存储 + 小程序存储边界
```

**3C：运维收口**

```text
apps/server/apps/api/test/architecture/log-redaction.drift.spec.ts                # 新增日志脱敏机械门禁（含扫描器自测；R1-3C-5 纳入 middleware + 裸字段断言）
apps/server/apps/api/src/middleware/src/logger.middleware.ts                     # 入站日志 url 去 query；query/params/body 全环境脱敏（R1-3C-5）
apps/server/apps/api/src/middleware/src/__tests__/logger.middleware.spec.ts      # 新增入站日志脱敏单测（3 tests）
apps/server/apps/api/src/modules/auth/modules/opaque/user/opaque.user.controller.ts             # MITM warn userName 改 digest（S3 复验）
apps/server/apps/api/src/modules/auth/modules/opaque/user/__tests__/opaque.user.log-privacy.spec.ts  # 新增 MITM 日志脱敏单测
apps/server/libs/sms/src/aliyun/aliyun.sms.service.ts                            # 日志 / 错误路径手机号改 digest（S3 复验）
apps/server/libs/sms/src/aliyun/__tests__/aliyun.sms.service.spec.ts             # 新增短信日志脱敏单测
apps/server/libs/auth/src/modules/oauth/github/github.strategy.ts                # email maskEmail → digest（统一日志口径）
apps/server/libs/auth/src/modules/oauth/gitee/gitee.strategy.ts                  # 同上
apps/server/libs/auth/src/modules/oauth/__tests__/oauth-log-privacy.spec.ts      # 补 strategy 的 email 摘要用例
apps/server/libs/utils/src/mask.ts                                               # 入站敏感键 / maskRequestSensitiveFields / scrubSensitiveLogText 共享真源（P1-4）
apps/server/libs/utils/src/__tests__/mask.spec.ts                                # 共享脱敏函数单测
apps/server/libs/crud/src/operate-log/operate-log.decorator.ts                   # requestData 写前脱敏；url 只记 path（P1-4）
apps/server/libs/crud/src/operate-log/__tests__/operate-log.decorator.spec.ts    # 新增 LEAK_REAUTH_TOKEN / LEAK_RESET_TOKEN / LEAK_FINISH 用例
apps/server/libs/app-domain/src/error/error.service.ts                           # body/query 共用脱敏；path 去 query；message/stack 清洗 jti（P1-4）
apps/server/libs/app-domain/src/error/__tests__/error.service.spec.ts            # 新增错误上报脱敏用例
apps/server/libs/security/src/risk/modules/rate.service.ts                       # rate-limit warn identifier 改 digest（P1-4 drift 命中）
apps/server/libs/auth/src/modules/wechat/wechat-api.service.ts                    # 失败日志改 method + pathname（R1-3C-1 收口）
apps/server/libs/auth/src/modules/wechat/__tests__/wechat-api.service.spec.ts     # 带 query/hash 的日志脱敏单测
apps/server/libs/guards/src/interceptors/request/decrypt.interceptor.ts           # request.url → request.path（去 query）
apps/server/libs/guards/src/interceptors/response/encrypt.interceptor.ts          # 同上
apps/server/package.json                                                          # 新增 test:security 固定清单
.github/workflows/ci.yml                                                          # auth-api job 改跑 test:security；fork notice 同步
apps/docs/src/zh-CN/content/backend/permissions/runbook.md                        # 新增 4 个 runbook + 回滚矩阵
apps/docs/src/zh-CN/content/backend/permissions/audit-metrics.md                  # Auth R1 指标家族 + 日志门禁说明
apps/docs/src/zh-CN/content/backend/permissions/request-security.md               # 限流 / 锁定阈值速查
apps/docs/src/zh-CN/content/backend/configuration.md                              # 认证 env 键 / 默认值 / 生产口径
apps/docs/src/zh-CN/content/monorepo/env-management.md                            # 勿覆盖在用 env-local + Auth R1 键指针
apps/docs/src/zh-CN/content/backend/permissions/index.md                          # 能力矩阵补 3A/3B/3C
apps/docs/src/zh-CN/content/backend/modules/auth.md                               # 开关默认值与 prod fail-closed
apps/docs/src/zh-CN/content/roadmap/auth.md                                       # R1 / M1 状态回写
apps/docs/.vitepress/config/zh.ts                                                 # sidebar 登记 runbook 页
```

### 2. 3A 设计要点

- **AT 只存内存**：`access-token.ts` 的 `ref` 不再挂 `useAppStorageAsync`；`hydrateAccessTokenStorage()` 只做两件事 —— 用 `removeStorageItemsContaining(localStorage, ACCESS_TOKEN)` 删旧版本遗留值，发现遗留值时写 `HAS_SESSION` 线索。`getAccessTokenValue()` 保持同步读，socket / monitor 不受影响。
- **sessionKey 存 sessionStorage**：`app-security.ts` 的 `AUTH_SESSION_KEY` 换成 `asyncSessionStorage`，TTL 仍 24h 滑动；适配器在隐私模式 / 配额错误时退化进程内 Map（当前标签页可用，刷新需重登），不阻塞登录。
- **一次性迁移**：启动时把 localStorage 的旧 sessionKey 原样搬进 sessionStorage 并删旧值（sessionStorage 不可用时也删，失败方向是要求重登而不是把签名材料留在磁盘）；随后写 `HAS_SESSION`。
- **HAS_SESSION 是非凭据布尔标记**：放 localStorage，让新标签页知道「可能有会话可恢复」；不含任何 token。
- **BroadcastChannel**：`request` 广播允许任一已打开标签页应答；`publish` 同步登录 / 刷新的 sessionKey；`signout` 让其它标签页执行 `SignoutFromPeer()`（不再广播回去）。只传 sessionKey，AT 永不跨标签页。
- **restore 守卫顺序**：内存有 AT → 放行；白名单（登录等）→ 放行；无 `HAS_SESSION` 且无 sessionKey → 按未登录放行；无 sessionKey → 请求其它标签页（300ms），仍无 → 清标记回登录页；有 key → `POST /auth/refresh`。并发导航共享同一个 restore promise。
- **硬约束**：缺 sessionKey 时**不刷新**（否则得到「有 AT、所有签名请求 40112」的半可用态）；RT 仍是 HttpOnly cookie，后端 token 协议零改动；OPAQUE 登录流程未动（只在 `ExecuteCoreFnAfterAuth` 成功后补 marker / 广播）。

### 3. 3B 结论

- **CSRF 覆盖面**：判定为「仅凭浏览器自动携带 cookie 就能产生副作用」的端点只有 `POST /auth/refresh` 与 `POST /auth/signout`，两者都挂 `AuthRequestOriginGuard` + `JwtRefreshGuard`；MFA verify 需要 `Authorization: Bearer`（跨站页面无法自动携带），设备 / 会话管理端点同样需要 AT。结论落 `request-security.md` §5.6。
- **不引入 double-submit token（D-5）**：AT 内存化降低 XSS 收益、cookie 全 Lax、cookie-only 副作用端点有 Origin 闸；重新评估触发条件（放宽到 `SameSite=None`、跨站嵌入直接产生副作用、新增 cookie-only 写端点）已写进同一节。
- **小程序存储边界**：`wx` storage 是持久化设施、不是安全边界；AT/sessionKey 与 RT jti 分键，终态清 RT。边界与「真实登录（R5）再评估安全存储 / 设备证明」的口径写入 `token-session.md` §2.3。复核 `apps/miniapp/src/api/auth-token.test.ts` / `axios-client.test.ts`：终态（40101/40102/40120/40123/40124）清 AT/RT、写失败退化内存已有用例，**无需补测、未改小程序代码**。

### 4. 3C 设计要点

- **日志脱敏门禁**：`log-redaction.drift.spec.ts` 静态扫描 `libs/{auth,guards,token,security,exceptions}` 与 `apps/api/src/modules/{auth,system/identity}`、`socket` 的 logger / console 调用；禁止裸插值 `jti` / token / sessionKey / password / secret / verifyCode，以及可能带 query 的 `path` / `url`；允许 `digestLogIdentifier` / `mask*` / 仅长度 / 类型判断。扫描器自测覆盖「裸插值 → 红」「脱敏 → 放过」「多行调用」。
- **URL 面顺手修复**：`decrypt.interceptor.ts` / `encrypt.interceptor.ts` 的 `request.url` 改为 `request.path`（`req.path` 本来不含 query，按安全表达式放行）。
- **微信通道收口（R1-3C-1 已关闭）**：`wechat-api.service.ts` 的 transport / HTTP 失败日志改为 `method + pathname`；新增 `toLogPathname()`（URL parse 失败时按 `?` / `#` 截断）保证调用方即使违约把 query / hash 放进 URL，也不会进日志。`log-redaction.drift.spec.ts` 的临时豁免已删除，微信目录重新纳入通用扫描；单测新增「带 query/hash 的 base URL，日志仍只有 pathname」用例。
- **入站请求日志脱敏（R1-3C-5，P1 收口）**：`LoggerMiddleware` 的 `Request Start` / `Request End` 不再记录 `originalUrl`（OAuth 回调的 `code` / `state`、微信的 `access_token` 都在 query），`url` 只取 `req.path`，缺失时回退 `originalUrl.split('?')[0]`；`query` / `params` / `body` 去掉生产分支，所有环境都走脱敏。日志专用 extraKeys（`code` / `js_code` / `phoneCode` / `loginCode` / `bindTicket` / `access_token` / `state` / `ticket` / `nonce` / `sign` / `signature`）只在本中间件使用，**不进**全局 `DEFAULT_SENSITIVE_KEYS`（避免 operate-log 快照把业务 `code` 打码）；`phoneCode` 另做精确键整值掩码（`maskSensitiveFields` 对含 `phone` 的键按手机号格式局部掩码，OTP 验证码不是手机号，命中不了会原样返回）。新增 `logger.middleware.spec.ts` 用 `LEAK_*` 标记钉 url / query / params / body；`log-redaction.drift.spec.ts` 的 `SCAN_ROOTS` 增加 `apps/api/src/middleware`，并补 `url: req.originalUrl` / `body: req.body` 字段级断言（对象字段赋值不会被模板插值扫描器命中）。
- **R1-3C-5 S3 复验补齐**：extraKeys 再补 `verifyCode` / `identifier` / `userName` / `reauthToken` / `resetToken`。`reauthToken` 在 start 腿只验不消费，日志读者可在 300s 内改口令 / 绑 MFA；`resetToken` 不绑 device/sid，日志读者可重置口令。`log-redaction.drift.spec.ts` 增加「敏感键清单只增不减」门禁（从源码数组读取，删任意键即红）。同批把认证面残留原文改 digest：`opaque.user.controller.ts` 的 MITM warn（userName）、`aliyun.sms.service.ts` 全部日志 / 错误路径（手机号）、`github` / `gitee` strategy 的 email（`maskEmail` → `digestLogIdentifier`，与 oauth service 既有口径一致）。
- **R1-3C-5 P1-4 DB / 审计面收口**：敏感键清单下沉 `libs/utils/src/mask.ts`（`REQUEST_LOG_SENSITIVE_KEYS` + `maskRequestSensitiveFields` + `scrubSensitiveLogText`），logger / operate-log / error reporter 共用，并补 `finish`（OPAQUE registration record，与 `sys_user_identity.value` 同一份凭据材料）。`operate-log.decorator.ts` 的 `requestData` 在写 jsonb 前脱敏（`raw_*` 旁路列同样只接脱敏后数据），`url` 改记 `request.path`；`error.service.ts` 的 body / params / query 走同一脱敏，`path` 改 `req.path`，message / stack 用 `scrubSensitiveLogText` 清洗 `(jti)=(...)` 等 `key=value` 形态；新 identifier 规则在 `rate.service.ts` 命中并修掉的 rate-limit warn 原文。`log-redaction.drift.spec.ts` 的 `SENSITIVE_IDENTIFIER` 补 `reauthToken` / `resetToken` / `identifier` / `userName` / `finish`，`SCAN_ROOTS` 纳入 `libs/crud/src`、`libs/app-domain/src`。
- **D4a verifier 脱敏补充（2026-12-14，`99dc8b24`）**：`verifier` 加入 `REQUEST_LOG_SENSITIVE_KEYS` / `SENSITIVE_TEXT_KEYS` 与 `log-redaction.drift.spec.ts` 的敏感键基线；claim 请求体不再原样落日志 / 审计（logger middleware / operate-log 单测覆盖）。
- **CI**：`apps/server/package.json` 新增 `test:security` 固定清单（authorization-matrix / visitor-semantics / auth-r1-enforce / auth-r1-keyring / refresh-rotation / auth-session / session-management）；`.github/workflows/ci.yml` 的 `auth-api` job 改跑 `pnpm test:security`，fork PR 无 `ENV_KEYS` 时显式 skip + `::notice::`，不伪造绿灯。
- **runbook**：新增 `runbook.md` 四个流程（强制开关 / 存量清理 / AT 轮换 / RT 轮换），每节含前置检查 / 命令 / 判据 / 回滚 / 不可逆面，另有统一回滚矩阵；sidebar 已登记。
- **阈值与指标**：`request-security.md` 新增阈值速查（OTP / 登录限流 / 失败登录 / reuse 宽限 / 绝对 TTL / 设备信任 / 敏感操作 / 签名 / CAP），只写「值 + 真源」；`audit-metrics.md` 新增 `[AuthConfig]` / `[AuthKeys]` / 40120-40124 / `jwt_kid_*` / `active_sessions` / `admin_sensitive` 的指标家族。**未引入 prom-client / 新指标库**（R3 B0 负责）。

### 5. TDD 红 → 绿

| 阶段                      | 红                                                                                            | 绿                                                                                                           |
| ------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| 3A 前端（admin）          | 5 个测试文件因模块不存在全部失败                                                              | `pnpm --filter @walnut/admin test` → 5 files / 19 tests（本批）通过                                          |
| 3A 适配器（client）       | `sessionStorage.test.ts` 失败（模块不存在）                                                   | 3 tests 通过；client 全量 14 files / 62 tests                                                                |
| 3A 存储边界 drift         | `client-token-storage.drift.spec.ts` 2 条红：HAS_SESSION 断言误判注释、3B 文档尚未写          | 修正断言（只看凭据键引用）+ 3B 文档落地后 7 tests 通过                                                       |
| 3B 文档                   | 小程序边界段落不存在 → drift 红                                                               | `token-session.md` §2.3 落地 → 绿                                                                            |
| 3C 日志门禁               | 首版扫描器抓到 `request.url` / `req.path` 等 URL 插值 → 红                                    | 收窄为「query-bearing」判据 + 修 2 个拦截器 → 4 tests 通过                                                   |
| 3C 微信收口               | 临时豁免覆盖 `wechat-api.service.ts` 的 `path=`（query 可能含 secret/js_code）                | 改成 `method + pathname`、删除豁免；微信单测「带 query/hash 仍不泄漏」通过                                   |
| 3C 入站日志（R1-3C-5）    | `logger.middleware.spec.ts` 3 条红：url 带 query、query/params/body 原文进日志                | url 只留 path、全环境脱敏 + 精确键兜底 → 3 tests 通过                                                        |
| S3 复验（R1-3C-5 补）     | logger 新键 5 个 / drift 键清单 11 vs 16 / opaque + SMS + OAuth 日志共 7 条红                 | extraKeys 补齐 5 键 + 四处改 digest → 5 files / 14 tests 绿                                                  |
| P1-4 审计面（R1-3C-5 补） | operate-log requestData / error payload 原文 + drift 新 identifier 命中 rate.service → 4 条红 | 共享敏感键下沉 utils；requestData 掩码 / error 共用脱敏 + path / scrub / rate digest → 8 files / 36 tests 绿 |

### 6. 门禁记录（本批）

```text
pnpm --filter @walnut/admin test
→ 6 files / 25 tests passed（本批 5 files / 19 tests；另有在途 user-permission 6 tests）
pnpm --filter @walnut/admin types:check
→ 0 error（TNB）
pnpm --filter @walnut/client test
→ 14 files / 62 tests passed
pnpm --filter @walnut/client types:check
→ 0 error

pnpm -C apps/server exec vitest run --config ./apps/api/vitest.config.ts \
  apps/api/test/architecture/client-token-storage.drift.spec.ts \
  apps/api/test/architecture/log-redaction.drift.spec.ts \
  libs/auth/src/modules/shared/__tests__/shared.service.spec.ts \
  libs/auth/src/modules/otp/__tests__/otp.strategy.spec.ts \
  libs/auth/src/modules/opaque/user/__tests__/opaque.user.strategy.spec.ts \
  libs/auth/src/modules/otp/shared/__tests__/otp.shared.service.spec.ts \
  libs/auth/src/modules/opaque/core/__tests__/opaque.core.service.spec.ts
→ 7 files / 47 tests passed

# R1-3C-1 收口后追加
pnpm -C apps/server exec vitest run --config ./apps/api/vitest.config.ts \
  libs/auth/src/modules/wechat/__tests__
→ 4 files / 36 tests passed
pnpm -C apps/server exec vitest run --config ./apps/api/vitest.config.integration.ts \
  apps/api/test/api/auth/wechat/wechat-login.api-spec.ts
→ 1 file / 15 tests passed（真实 PG/Redis + 微信 HTTP stub；只 drop 本轮库，Redis 残留 0，未 FLUSH DB 0）

pnpm -C apps/server types:check
→ 本批 0 error；全仓仍有并行在途文件的类型错误（authorization-matrix / device / deleted），
  数量随并行改动漂移，本批文件未新增错误

pnpm walnut lint:workflows
→ actionlint 通过
pnpm walnut lint:docs-refs
→ 398 篇活文档，0 条不存在引用
pnpm walnut lint:doc-ts
→ 157 个 ts 块 + 5 个 json 块全部可解析
本批文件 oxfmt --check / ESLint（admin / client / server 定向）
→ 全部通过
pnpm walnut build:docs
→ VitePress 渲染与死链检查阶段通过；末尾 pagefind 后处理因本机 npx 解析到
  apps/pagefind/lib/runner/bin.cjs 失败（环境问题，非文档死链）
  → 2026-12-14 已修：`indexingCommand` 直接调 workspace 内 pagefind CLI，build:docs 本地 exit 0（298 pages）

# R1-3C-5 收口（入站日志）
pnpm -C apps/server exec vitest run --config ./apps/api/vitest.config.ts \
  apps/api/src/middleware/src/__tests__/logger.middleware.spec.ts \
  apps/api/test/architecture/log-redaction.drift.spec.ts
→ 2 files / 7 tests passed（logger middleware 3 + drift 4）
pnpm -C apps/server types:check
→ 0 error（tsrs）
本批 3 文件 oxfmt --check / 定向 ESLint
→ 全部通过
pnpm walnut lint:docs-refs / lint:doc-ts / lint:doc-budget
→ 400 篇活文档 0 条不存在引用；161 个 ts 块 + 6 个 json 块可解析；7 个常驻文件均在预算内

# R1-3C-5 S3 复验补齐
pnpm -C apps/server exec vitest run --config ./apps/api/vitest.config.ts \
  apps/api/src/middleware/src/__tests__/logger.middleware.spec.ts \
  apps/api/test/architecture/log-redaction.drift.spec.ts \
  apps/api/src/modules/auth/modules/opaque/user/__tests__/opaque.user.log-privacy.spec.ts \
  libs/sms/src/aliyun/__tests__/aliyun.sms.service.spec.ts \
  libs/auth/src/modules/oauth/__tests__/oauth-log-privacy.spec.ts
→ 5 files / 14 tests passed（logger 3 + drift 4 + opaque 1 + sms 2 + oauth 4）
pnpm -C apps/server types:check
→ 0 error（tsrs）
本批 10 文件 oxfmt --check / 定向 ESLint
→ 全部通过

# R1-3C-5 P1-4 DB / 审计面收口
pnpm -C apps/server exec vitest run --config ./apps/api/vitest.config.ts \
  apps/api/src/middleware/src/__tests__/logger.middleware.spec.ts \
  apps/api/test/architecture/log-redaction.drift.spec.ts \
  apps/api/src/modules/auth/modules/opaque/user/__tests__/opaque.user.log-privacy.spec.ts \
  libs/sms/src/aliyun/__tests__/aliyun.sms.service.spec.ts \
  libs/auth/src/modules/oauth/__tests__/oauth-log-privacy.spec.ts \
  libs/crud/src/operate-log/__tests__/operate-log.decorator.spec.ts \
  libs/app-domain/src/error/__tests__/error.service.spec.ts \
  libs/utils/src/__tests__/mask.spec.ts
→ 8 files / 36 tests passed
pnpm -C apps/server types:check
→ 0 error（tsrs）
本批 9 文件 oxfmt --check / 定向 ESLint
→ 全部通过
pnpm walnut lint:docs-refs / lint:doc-ts / lint:doc-budget
→ 全部通过
```

### 7. 与计划的偏差 / 决策

1. **admin 接入 vitest**：计划 §6.1.4 写「admin 无法直接跑 vitest，用 drift + e2e 替代」；本批为实现「先写前端测试」的要求，给 admin 增加最小 vitest 配置（jsdom + `@` 别名）。测试只覆盖纯逻辑（AT 内存、sessionKey 迁移、BroadcastChannel、restore 决策），不启动完整应用；未引入新测试框架，只用仓库既有的 vitest / jsdom / `@walnut/vitest-config`。
2. **增加 legacy sessionKey 迁移**：计划只写「storage 换成 sessionStorage、hydrate 逻辑不变」。若不迁移，升级后所有在用用户第一次刷新都会被迫重登（sessionStorage 无 key）。实现按「复制 → 删 localStorage」迁移，失败方向是要求重登；已写入 `token-session.md` 的端侧存储表。
3. **BroadcastChannel 由启动序列初始化**：计划建议 `session-key-sync.ts` 自带 publish/request；实现拆成「纯工厂 + 单例接线」，工厂可注入 fake channel 单测，真实接线在 `bootstrap.ts`（store hydrate 后、router 前）。`SignoutFromPeer` 避免广播回环。
4. **日志门禁增加 URL 面规则**：计划只列 jti / token / sessionKey / password / secret / verifyCode；实现额外禁止可能带 query 的 `path` / `url`，并顺手把两个拦截器的 `request.url` 改为 `request.path`。微信通道的 `path=` 最初因在途登记为 R1-3C-1；小程序 Batch B 完成后已改为 `method + pathname` 并删除临时豁免。
5. **`test:security` 选了 7 个 spec**：计划列四个主 spec + 「关键 refresh/session 子集」；实现取 `refresh-rotation` / `auth-session` / `session-management` 三条。未进 prepush（按计划 §6.3 的理由：需要隔离 PG/Redis + 全量 AppModule，冷跑分钟级）。
6. **`phoneCode` 需要精确键兜底**：计划只要求 logger 专用 extraKeys；但 `maskSensitiveFields` 对含 `phone` 的键会走手机号局部掩码，OTP 验证码不是手机号时 `maskPhone` 会原样返回。实现因此在 extraKeys 之外再做一次精确键整值掩码（`[MASKED]`），没有改动全局 `DEFAULT_SENSITIVE_KEYS`。

### 8. 未完成 / 遗留登记

| ID              | 来源 | 级别 | 处理                                | 说明                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --------------- | ---- | ---- | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1-3C-1         | 3C   | P2   | 已完成（Review 确认可收口）         | `wechat-api.service.ts` 的 transport / HTTP 失败日志改为 `method + pathname`，`toLogPathname()` 剥掉 query/hash；`log-redaction.drift.spec.ts` 的临时豁免已删除，微信目录重新纳入通用扫描；新增带 query/hash 的日志脱敏单测                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| R1-3C-2         | 3C   | P3   | 登记                                | `test:security` 未在本地执行（本批禁止对在用 env-local 跑 setup-env，且需要隔离 PG/Redis）；CI `auth-api` job 会跑固定清单                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| R1-3C-3         | 3A   | P3   | 登记                                | e2e 的 DevTools 断言（localStorage 无 AT / F5 恢复 / 新标签页）未跑：需要完整栈；行为已由 admin 单测 + drift spec 覆盖                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| R1-3C-4         | 3C   | P3   | 已修复（2026-12-14）                | `pnpm walnut build:docs` 的 pagefind 后处理曾在本机失败（npx 路径解析），与文档死链无关。2026-12-14 已修：`indexingCommand` 直接调 workspace 内 pagefind CLI，本地 `build:docs` exit 0（298 pages）；CI 侧未单独复验                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| R1-3C-5         | 3C   | P1   | 已完成（TDD；含 S3 / P1-4 复验）    | `LoggerMiddleware` 的 `url` 只记 path；`query` / `params` / `body` 全环境脱敏 + 共享 extraKeys（`phoneCode` 精确键兜底）。新增 `logger.middleware.spec.ts` 3 tests；`log-redaction.drift.spec.ts` 的 `SCAN_ROOTS` 纳入 middleware，并补 `url: req.originalUrl` / `body: req.body` 字段级断言。S3 复验再补 `verifyCode` / `identifier` / `userName` / `reauthToken` / `resetToken`，新增「敏感键清单只增不减」门禁；opaque MITM warn / aliyun SMS / oauth strategy 的原文改 digest。P1-4 把清单下沉 `libs/utils/src/mask.ts` 并补 `finish`；operate-log `requestData` 写前脱敏、`url` 只记 path，error reporter 共用脱敏 + `path` 去 query + message/stack 清洗 jti，drift 扫描根扩到 `libs/crud` / `libs/app-domain` |
| R1-3C-6（P2-1） | 3C   | P2   | 登记（owner / reason / 判据见下表） | drift 扫描器对字符串拼接 / 间接变量 / error 对象的漏报与误报；本批只覆盖直接模板插值与 middleware 字段赋值                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| R1-3C-7（P2-2） | 3C   | P2   | 登记（owner / reason / 判据见下表） | 微信单测的 hash / fallback / axios error / getPhoneNumber 负向断言盲区；R1-3C-1 只收口出站日志，未扩测试面                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| R1-3C-8（P2-4） | 3C   | P2   | 登记（owner / reason / 判据见下表） | 其它认证面 URL / PII 日志（`sign.guard.ts` raw debug、`error.service.ts` path、operate-log url、SMS 手机号）；不在本批扫描根或不属于模板插值形态                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

**P2 遗留登记（不声称 3C 日志脱敏已全量收口）**

| ID              | owner                        | reason（为什么不在本批）                                                                                                    | 判据（何时可关闭）                                                                    |
| --------------- | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| R1-3C-6（P2-1） | 3C 后续批次（Auth R1 owner） | 扫描器只认 logger 调用里的直接模板插值；拼接 / 间接变量 / error 对象需要语法级分析，超出本批 P1 的改动面与风险预算          | 扫描器自测补「变量拼接 / 间接赋值 / error 对象」三类用例且各能红；仓库扫描仍 0 误报   |
| R1-3C-7（P2-2） | 微信 legacy 维护批次         | R1-3C-1 只改了出站日志与 `toLogPathname`；hash / fallback / axios error / getPhoneNumber 分支缺少「日志不含凭据」的负向断言 | `wechat-api.service.spec.ts` 对四类分支各补一条脱敏断言并全绿；`leak` 标记扫描为 0    |
| R1-3C-8（P2-4） | 3C 后续批次（Auth R1 owner） | `sign.guard.ts` / `error.service.ts` / operate-log / SMS 分散在认证面与审计面，有的受全局默认键影响，需逐点设计脱敏口径     | 每个点改为 masked / 仅 path 输出并补定向单测；相关目录纳入 `SCAN_ROOTS` 后扫描 0 违规 |

- **未 commit / 未 push**。本批所有改动仍在工作区，提交时按 3A / 3B / 3C 拆 hunk，避免把并行在途文件（device / authorization-matrix 等）带进本批提交。

## Auth 内核审计 P1（S3）实施记录（2026-12-12）

### 已修

1. **MFA 首绑/换绑必须再认证**：`IAuthReauthOperation` 新增 `MFA_ENROLL`；
   TOTP `generate`/`bind` 与 WebAuthn `register/options`/`register/verify` 统一要求一次性
   reauth ticket（旧口令或 OTP），start 腿只验不消费、写因子前才 GETDEL 消费。
   零启用因子不再等于放行 —— `mfa_setup=true + 备用码耗尽` 的脏状态无法用第一因子 AT 自绑；
   既有 verified/trusted 判据保留（已配置账号仍需第二因子证明）。
   `reauth/start|finish|otp/send|otp/verify` 挂 `MFAFree`：否则 `mfa_setup=false` 的用户
   拿不到票、也就永远绑不上 MFA（首绑死锁）。admin 的 `/mfa-required` TOTP / WebAuthn
   弹窗已接 `reauthModal`（当前口令 OPAQUE / 已验证邮箱或手机 OTP），generate+bind 共用同一枚票。
2. **`mfa_setup` 同事务收敛**：备用码耗尽停用 totp 行、`updateStatus(false)` 停用最后一个
   因子时，同 `em` 立即把 `sys_user.mfa_setup` 置 false（不再等日 cron）。
3. **OPAQUE 登录账号维度限流/锁定**：`login/start` 10 次/60s（只做 handshake、不验凭据），
   `login/finish` 4 次/60s（签名验算面）；tracker `userName + realIp`，超限 42901。
   配置写**专用 metadata key**（`AUTH_OPAQUE_LOGIN_THROTTLE_SERVICE_KEY`），不复用全局
   `THROTTLE_SERVICE_KEY` —— 否则全局 throttler 也会按 realIp 套登录限流，多账号共用出口 IP
   时被误伤。**硬拒绝只在 finish 腿，且按 `identifier + 来源 IP`**（start 仍靠 throttle）；
   全局 identifier count 只用于告警/CAP，不直接 15 分钟硬拒。OTP 重置成功、口令/OTP reauth
   成功、管理员改密/清密后 `clearIdentifierFailures` 清零（带 IP 只清该 IP，管理员场景清全部 IP）。
   `reauth/otp/send|verify` 改挂 OTP 通道自己的 `sendEnable` / `authEnable`（不再挂
   `APP_AUTH_OPAQUE.authEnable`）：OPAQUE 总开关关闭 + OTP-only 登录时仍能取 MFA_ENROLL 票首绑。
4. **生产日志脱敏**：`failedLogin` / GitHub / Gitee / `opaque.user.service` 的
   identifier / userName / email 原文改为 `digestLogIdentifier`（IP 保留）。
5. **OTP 锁定与 SMS bizId**：发新码成功即清旧失败计数；短信错码保留 bizId 到重试上限，
   成功或达上限才消费（避免一枚错码作废正确码）。

### TDD / 门禁

- 红→绿：先写失败断言（MFA 再认证、`mfa_setup`、OPAQUE throttle/lock、日志摘要、
  OTP 计数/bizId），实现后定向 spec 全绿。
- 真实 HTTP 闭环：`user-mfa.api-spec`（首绑 generate→bind→verify）、
  `sensitive-totp.api-spec`、`authz-p0.api-spec` 的 first-setup / factor-change、
  `opaque-admin.api-spec`、`reauth-forgot-password.api-spec`（OPAQUE 关闭 + OTP-only
  登录 → reauth/otp 取票 → MFA 首绑）全绿。
- 限流回归：专用 metadata 与全局 `THROTTLE_SERVICE_KEY` 隔离；13 个不同账号 login/start
  不触发 42900，同一账号 login/finish 第 5 次仍 42901；`opaque-admin` 用例间清限流桶。
- `pnpm -C apps/server types:check` / admin `types:check` / e2e `types:check` 全绿；
  本批文件定向 ESLint 全绿；`apps/api/test/architecture` 全绿。

### 遗留

| ID   | 说明                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S3-1 | 已完成：admin `/mfa-required` 两个弹窗接入 `reauthModal`（口令 / OTP 两条腿），generate+bind 共用 `reauthToken`；40103/40119 有「重新验证」入口。E2E J6/J10 与协议 client 已补票；旧 MFA API spec 已按同一口径更新。S3 当时 miniapp 无 MFA 首绑面；后续小程序 MFA / 扫码确认客户端 UI 已落地，服务端 K7c 已放开并完成自动化联调（真机证据待补）。                                                                                                                                                                                                                                                        |
| S3-2 | `openapi.json` / `packages/generated/api-types` 未随 DTO 重生成：并行批次仍有 DTO 在途，统一收口后再跑 `openapi:check`，避免固化他人在途改动。                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| S3-3 | 已收窄到 **identifier + IP**：硬拒绝只在 `login/finish`（start 只靠 10/60 throttle），只接收**凭据校验失败**（口令错误 / 未知用户），auth guard 读取错误标记后显式 `countTowardsIdentifierLock:true`；匿名 handshake、client-error、协议/参数错误、限流本身一律不计。全局 identifier count 只告警/CAP，不硬拒；IP A 的攻击不会锁 IP B 的受害者。OTP 重置/reauth 成功、管理员改密/清密后清零（带 IP 只清该 IP）。剩余：官方客户端「口令错误」本地判定后走 `login/client-error`（匿名可伪造），因此不计入锁定；账号锁定只覆盖能到达 server finish 校验的凭据失败（含未知用户名产生的摘要键，无可锁账号）。 |
| S3-4 | OPAQUE 动态限流沿用 `@nestjs/throttler` 进程内存储：多副本部署前仍需按 `libs/throttle` 的既有约束处理（共享存储或边缘限流）。                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

- **未 commit / 未 push**。本批改动仍在工作区，提交时与并行批次（device / authorization-matrix / log.auth metrics）拆开。
