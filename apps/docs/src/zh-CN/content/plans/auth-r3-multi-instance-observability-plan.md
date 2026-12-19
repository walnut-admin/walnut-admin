# Auth 模块 R3：运维、观测与多实例批次计划

> **状态：R3-B0 / B1 / B2 已完成；B3–B4 工程前置已闭环（2026-12-17，AU-18 / ADR 0047）；外部发布门禁待执行**
> （2026-12-13 更新；2026-12-17 追记；2026-12-11 立项 · 基线 `fcbf6e3b`）。本文只写「做什么、怎么验、怎么退」，
> 不改代码、不改侧边栏、不 commit/push；实施按 §6 的批次逐批落地。**收口追记**：B3 工程项（CAP Redis 存储、
> appSettings / Policy Center / client-policy 跨实例失效、OPAQUE GETDEL、实例身份 / 日志 / worker 心跳、socket websocket、
> nginx upstream / SSE、活跃会话聚合与监控基线）已落地；B4 runbook 已补，真实多副本拓扑 / LB `real_ip` / socket adapter
> 产品决策 / staging D1–D14 演练 / 30 天生产观察仍属外部发布门禁（见 [多实例就绪清单](./auth-multi-instance-readiness.md) §13）。
> 文末 R3-B* 遗留（R3-B0-W-01/02、B2-W-02 等）已由 2026-12-17 收口或转为外部门禁，见 [台账](./auth-module-audit-2026-12-15-ledger.md)。
>
> **定位**：把 [Auth 路线图](../roadmap/auth.md) 的 R3（运维、观测与多实例）拆成可执行批次。
> 现状判断以代码为准；与代码冲突时回改本文。批次与验收口径以本文为真源，历史审计结论
> 以 [认证与权限复审（2026-12-11 快照）](../review/backend/auth-audit-2026-12-11.md) 为准
> （该文是 `c5763841` 快照，后续修复以 [夜间任务留痕](./overnight-worklog.md) 为准）。
>
> **前置阅读**：[后端多端认证与权限升级计划](./auth-multi-client-upgrade-plan.md)（P0-P2 批次与偏差）、
> [Token 与会话](../backend/permissions/token-session.md)、[审计与指标](../backend/permissions/audit-metrics.md)、
> [设备与请求安全](../backend/permissions/request-security.md)、[数据域与 techniques](../backend/modules/system-data.md)。
>
> **一句话目标**：把「单实例能跑」变成「多副本可运维」——撤销与策略变更跨实例生效、
> 指标可抓取可告警、过期/孤儿/legacy 数据可收敛、事故有可执行 runbook。
>
> **2026-12-16 注**：本文已登记进文档站侧边栏（`.vitepress/config/zh.ts`）。页头
> 「不改侧边栏」与 §14 中「暂不可从侧边栏导航」是立项时任务约束的历史记录，当前导航状态以
> 侧边栏配置为准；R3 状态以页头 2026-12-17 追记为准（B0–B2 完成；B3–B4 工程前置闭环；外部发布门禁待执行）。

## 0. 状态、基线与依赖

### 0.1 文档状态

| 项         | 值                                                                              |
| ---------- | ------------------------------------------------------------------------------- |
| 状态       | 计划；R3-B0 / B1 / B2 已实施（见文末实施记录），B3-B4 未开始                    |
| 基线       | `fcbf6e3b`（工作区有并行改动；本文不依赖未提交改动）                            |
| 覆盖范围   | 服务端 Auth 域的跨实例一致性、指标、清理任务、多副本前置与运维 runbook          |
| 交付物     | 本文件（唯一新增文档）；实施批次见 §6                                           |
| 不在本文件 | 真实 miniapp/mobile 登录、策略 CRUD UI、完整 OTel 链路追踪、Redis/PG 高可用拓扑 |

### 0.2 现状基线（以代码为准）

| 面                         | 现状                                                                                                                                     | 证据                                                                                                                                                                                                                |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 部署形态                   | 1 个 api + 0/1 个 worker；`WORKER_STANDALONE=true` 时 api 让出 cron/bootstrap，worker 承接                                               | `deploy/docker-compose.yml`、`apps/server/apps/api/src/app/schedule.composition.ts`、[ADR 0025](../adr/0025-cron-single-instance-lock-and-bootstrap-ownership.md)                                                   |
| 撤销事件                   | `AUTH_SESSION_REVOKED` / `AUTH_AUTHZ_VERSION_BUMPED` 走进程内 `EventEmitter2`；socket 监听后断开本进程连接                               | `apps/server/libs/const/src/app/event.ts`、`apps/server/libs/auth/src/modules/session/session.service.ts`、`apps/server/libs/cache/src/service/authz.cache.ts`、`apps/server/apps/api/src/socket/socket.service.ts` |
| SSE                        | 只有 OAuth 登录结果投递（按签名设备 cookie 派生频道）；**没有** SSE 撤销通道                                                             | `apps/server/libs/sse/src/sse.service.ts`、`apps/server/apps/api/src/modules/auth/modules/oauth/github/github.controller.ts`                                                                                        |
| 策略缓存                   | `auth_client_policy` 每端一行；进程内 `Map` 缓存 60s；`invalidate()` 只清本进程；无 CRUD API                                             | `apps/server/libs/auth/src/modules/client/client-policy.service.ts`                                                                                                                                                 |
| 指标                       | 只有进程内计数 + 结构化日志：`[AuthzMetrics]`（每 500 次版本检查）、`[AuthAudit]`、`[AuthMetrics] rt_reuse_detected`；无 `/metrics` 端点 | `apps/server/libs/cache/src/service/authz.cache.ts`、`apps/server/libs/auth/src/modules/audit/auth-audit.service.ts`、`apps/server/libs/auth/src/modules/refresh/shared/refresh.shared.service.ts`                  |
| 清理：RT 物理回收          | `purgeExpiredRefreshTokens` 每小时 `DELETE ... WHERE expired_at < now()`（**立即删**）                                                   | `apps/server/libs/auth/src/modules/refresh/repo/refresh.pg.purge.service.ts`                                                                                                                                        |
| 清理：过期撤销             | `deleteExpiredRefreshToken` 每 2 小时把过期行标 `revoked` 并更新在线监控                                                                 | `apps/server/apps/api/src/modules/techniques/task/task.service.ts`、`apps/server/libs/auth/src/modules/refresh/shared/refresh.shared.service.ts`                                                                    |
| 清理：会话列表             | `findActiveByUserId` 已过滤 `expiredAt > now()`（历史 W-27 的「列表含过期行」已修）                                                      | `apps/server/libs/auth/src/modules/refresh/repo/refresh.repo.service.ts`                                                                                                                                            |
| 清理：legacy / 孤儿 / 审计 | 无 `session_id=NULL` 的专项收敛、无 Redis 孤儿会话清扫、`sys_log_auth` 无保留期任务、`auth_client_policy` 无脏行体检                     | 本文 §4（建议新增）                                                                                                                                                                                                 |
| CAP 存储                   | cap.js token 落进程内本地文件 `.data/tokensList.json`；启动期 warn 单实例前提                                                            | `apps/server/libs/security/src/cap/cap.service.ts`                                                                                                                                                                  |
| appSettings memo           | 进程内 memo；其他实例写 setting 不会失效本进程；已有 `invalidateMemoForExternalCacheRemoval()` 钩子                                      | `apps/server/libs/cache/src/service/appSettings.cache.ts`                                                                                                                                                           |
| 限流                       | `@nestjs/throttler` 进程内计数器；多副本会按副本数放大阈值                                                                               | `apps/server/libs/throttle/src/throttler.module.ts`                                                                                                                                                                 |
| socket 路由                | 无 Redis adapter；admin 客户端默认 transports；nginx 无反代长连接超时配置                                                                | `apps/server/apps/api/src/socket/socket.adapter.ts`、`apps/admin/src/socket/index.ts`、`deploy/nginx/conf.d/api.conf`                                                                                               |

### 0.3 依赖与前置

| 依赖          | 说明                                                                                     | 阻塞点                           |
| ------------- | ---------------------------------------------------------------------------------------- | -------------------------------- |
| R1 生产化收口 | `AUTH_CLIENT_ENFORCE` / `AUTH_REALM_ENFORCE` 仍默认观察；R3 不改变默认值                 | 无（R3 在观察模式下也能落地）    |
| R2 策略管理   | `auth_client_policy` 仍无 CRUD/UI；R3 只提供「缓存重载 + 跨实例失效」通道，写入口留给 R2 | R3 的 reload 端点只是过渡        |
| Redis 7+      | 现有 Redis 已支持 pub/sub；生产 `noeviction` + 禁用 `FLUSHDB/FLUSHALL`                   | 多副本必须共享同一 Redis 实例/库 |
| PostgreSQL    | 单节点即可；清理只做现有表，不新增表                                                     | 无                               |
| 指标依赖      | 建议新增 `prom-client`（catalog 统一版本）；走依赖安全三档处置，不绕过 `audit:check`     | 新增依赖需 catalog + 审计快照    |
| 多副本前置    | CAP 共享存储、appSettings 跨实例失效、socket 路由策略、bootstrap 归属                    | 见 §5；不满足时只能单副本        |

### 0.4 范围与非目标

**范围内**：

1. 跨实例事件总线：会话撤销、authzVersion 变更、policy 失效、setting 失效、OAuth SSE 结果投递。
2. 指标：Prometheus 文本端点、Auth 指标清单、标签基数约束、采集与告警建议。
3. 清理任务：过期 RT 保留窗口、过期撤销批处理、孤儿 Redis 会话、legacy `session_id=NULL`、`auth_client_policy` 脏行体检、`sys_log_auth` 保留期。
4. 多副本前置：CAP Redis 存储、appSettings 跨实例失效、socket 路由与 bootstrap 归属检查。
5. 运维 runbook 与演练步骤（先写在本文，实施后再拆分到 backend 文档页）。
6. 测试策略：单测、PG/Redis 集成、双实例、故障注入。

**非目标**：

- 不引入 Kafka / RabbitMQ / Redis Streams 作为事件主存储（见 §2.1 选型）。
- 不做完整 OpenTelemetry tracing（先 Prometheus 指标，OTel 作为后续桥接）。
- 不实现策略 CRUD/UI（R2）、不做独立权限表（D4/P2-5）。
- 不重做 RLS、设备证明、OPAQUE/OTP 登录协议。
- 不把审计日志做成可查询的分析库；「回放」以 `sys_log_auth` + `[AuthAudit]` 日志重放为准。
- 不修改真实 miniapp/mobile 客户端；socket 客户端改动只涉及 admin/desktop 壳。

## 1. 目标架构

### 1.1 组件与数据流

```mermaid
flowchart TB
  C["admin-web / admin-desktop"] --> N["nginx（TLS / 反代）"]
  N --> A1["api 副本 A"]
  N --> A2["api 副本 B"]
  W["worker（cron / Bull）"] --> R
  A1 --> R[("Redis<br/>会话键 / av / 策略缓存 / pub-sub")]
  A2 --> R
  A1 --> P[("PostgreSQL<br/>RT 行 / 审计 / 策略")]
  A2 --> P
  W --> P
  A1 --> M["/internal/metrics"]
  A2 --> M
  M --> PR["Prometheus（内网抓取）"]
  A1 -. "HTTP 撤销：删会话键 + INCR av" .-> R
  A1 -. "发布 auth.session.revoked / auth.authz.version.bumped" .-> R
  R -. "订阅并本地 emit" .-> A2
```

关键判据：

- **Redis 是撤销/授权的状态真源**：会话键删除、`AUTH:USER:VERSION` INCR 在 Redis 完成，任何实例的 HTTP 校验都立即读到。
- **事件总线只是「让其他实例立刻处理本进程的长连接/内存态」的提示**，不是状态真源。
- **PostgreSQL 是持久会话与审计真源**：RT 行、`sys_log_auth`、`auth_client_policy`。

### 1.2 跨实例踢人时序

```mermaid
sequenceDiagram
  autonumber
  participant U as 管理员/用户
  participant A as api 副本 A
  participant R as Redis
  participant B as api 副本 B
  participant S as B 上的 socket

  U->>A: DELETE /auth/sessions/:sid（或管理员 kick）
  A->>R: 撤销 RT 行（PG）+ 删除 AUTH:SESSIONS 键
  A->>R: INCR AUTH:USER:VERSION（如适用）
  A->>A: 本地 EventEmitter emit（本进程 socket 立即断）
  A-)R: PUBLISH auth.session.revoked {userId, deviceId, sessionId}
  A-)R: PUBLISH auth.authz.version.bumped {userId, version}
  R-->>B: 订阅消息
  B->>B: 去重 / 跳过自身 instanceId
  B->>S: 本地 EventEmitter → kickUserSockets
  S-->>U: FORCE_QUIT + disconnect
  Note over B: 若总线丢失：60s 内的 socket reconcile 按 Redis 状态兜底断开
```

### 1.3 策略变更时序

```mermaid
sequenceDiagram
  autonumber
  participant O as 运维 / R2 CRUD
  participant A as api 副本 A
  participant P as PostgreSQL
  participant R as Redis
  participant B as api 副本 B

  O->>P: UPDATE auth_client_policy（当前仍为 SQL/未来 R2 API）
  O->>A: POST /auth/client-policy/reload（过渡端点）
  A->>A: AuthClientPolicyService.invalidate()（本进程 60s Map）
  A-)R: PUBLISH auth.client_policy.changed {clientType?}
  R-->>B: 订阅消息
  B->>B: AuthClientPolicyService.invalidate(clientType?)
  Note over B: 下一次登录/刷新/Guard 读策略时回源 DB；无总线时最多等 60s TTL
```

### 1.4 设计原则

1. **本地优先、远端尽力**：本进程事件同步 emit，跨实例 publish 异步 best-effort；publish 失败不阻塞请求。
2. **状态兜底**：总线 at-most-once，不保证送达；Redis 状态 + 周期 reconcile 才是最终一致性来源。
3. **无 PII / 无凭据**：总线消息只带 id 与枚举；AT/RT/sessionKey 不进消息体。
4. **版本可演进**：信封带 `v`；破坏性变更换 channel 后缀并双发一版。
5. **基数可控**：指标标签只允许枚举值；userId / jti / deviceId / sessionId / IP / 原始路由不进标签。
6. **默认不新增表**：事件总线用 Redis pub/sub，不建事件表；清理只动现有表/键。

## 2. 跨实例事件总线

### 2.1 选型：Redis pub/sub，不用 Streams

| 方案                    | 优点                                              | 代价                                                                   | 结论                                              |
| ----------------------- | ------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------- |
| **Redis pub/sub**       | 现成 Redis、低延迟、无额外组件；at-most-once 足够 | 不持久、无回放、订阅者断线丢消息                                       | **推荐**：撤销状态在 Redis，丢失由 reconcile 兜底 |
| Redis Streams           | 可回放、consumer group                            | 需建 stream、裁剪、ack、重复消费处理；运维面变大                       | 不选；除非将来需要「事件审计/回放」独立存储       |
| Bull 队列               | 已有 Bull                                         | 延迟与消费模型不适合「立即踢人」；worker 消费不等于所有 api 实例都收到 | 不选                                              |
| socket.io Redis adapter | 房间广播跨实例                                    | 只解决 socket 房间，不覆盖 policy/settings；worker 无 socket           | 可选补充（§5.3），不作主通道                      |

**回放边界**：pub/sub 无回放。订阅者断线重连后不补发历史消息；重连回调触发一次
socket reconcile + 本地缓存失效。需要「谁在什么时候被踢」的可追溯性时，查
`sys_log_auth` 与 `[AuthAudit]` 日志，不用总线消息做审计真源。

### 2.2 通道与信封

- 通道：`${APP_CACHE_PREFIX}_AUTH_EVENTS_V1`（默认 `WALNUT_CACHE_AUTH_EVENTS_V1`），可被
  `AUTH_EVENT_BUS_CHANNEL` 覆盖。测试 run 用独立 `APP_CACHE_PREFIX` 隔离。
- 单通道多类型：Auth 事件低频，单通道便于订阅与排障；消息内 `type` 分发。
- 信封（`ts` 片段，实施时落在建议新增的 observability lib）：

```ts
export type AuthBusEventType =
  | 'auth.session.revoked'
  | 'auth.authz.version.bumped'
  | 'auth.client_policy.changed'
  | 'app.setting.changed'
  | 'auth.oauth.sse.ready'

export interface IAuthBusEnvelope<T = unknown> {
  /** 信封版本：字段语义破坏性变更时 +1，并切换 channel 后缀 */
  v: 1
  /** 消息 id（uuid），用于订阅端去重与日志关联 */
  id: string
  type: AuthBusEventType
  /** 发布时刻 ISO；订阅端只用于 lag 指标，不用于业务判定 */
  at: string
  /** 实例标识：INSTANCE_ID ?? HOSTNAME ?? randomUUID() */
  instanceId: string
  payload: T
}
```

载荷：

```ts
export interface IAuthSessionRevokedPayload {
  userId: string
  deviceId?: string
  sessionId?: string
}

export interface IAuthAuthzVersionBumpedPayload {
  userId: string
  version: number
}

export interface IAuthClientPolicyChangedPayload {
  /** 缺省 = 全部端；给了就只清该端 */
  clientType?: string
}

export interface IAppSettingChangedPayload {
  /** 变化 key 列表；空数组表示整表失效 */
  keys: string[]
}

export interface IAuthOAuthSseReadyPayload {
  /** sha256(sseClientId) 的前 32 hex；不把 deviceId 放进总线 */
  channelHash: string
}
```

### 2.3 消息清单

| 类型                         | 发布点                                                                  | 订阅点                                           | 幂等性             | 失败影响                             |
| ---------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------ | ------------------ | ------------------------------------ |
| `auth.session.revoked`       | `AuthSessionService.revokeSession` / `revokeSessionByClientType`        | socket 层 `kickUserSockets`                      | 断开幂等；重复无害 | 远端 socket 延迟到 reconcile（≤60s） |
| `auth.authz.version.bumped`  | `AppTechCacheAuthzService.bumpVersion`                                  | socket 层按 userId 断开                          | 断开幂等           | 同上；HTTP 已由 Redis av 拦截        |
| `auth.client_policy.changed` | `AuthClientPolicyService.invalidateAndPublish`（reload 端点 / R2 写入） | 各实例 `invalidate()`                            | 清 Map 幂等        | 远端最多等 60s TTL                   |
| `app.setting.changed`        | `AppTechCacheAppSettingsService.setAppSettings`                         | 各实例 `invalidateMemoForExternalCacheRemoval()` | 清 memo 幂等       | 远端最长等到下一次本地写入           |
| `auth.oauth.sse.ready`       | OAuth 回调（写 Redis 结果键后）                                         | OAuth SSE bridge（GETDEL + 本地投递）            | GETDEL 一次性      | 回调侧降级为「本进程直接投递」       |

**明确不做总线的事件**：

- **权限内容失效**（菜单/角色授权变更）：快照与世代都在 Redis，`AuthorizationProvider` 每次读 Redis/比对世代，跨实例天然生效；不需要广播。只有「已建立 socket 的断开」需要 `authz.version.bumped`。
- **审计事件回放**：`[AuthAudit]` 日志与 `sys_log_auth` 是审计真源，不做总线重放。

### 2.4 发布/订阅接线与降级

**发布路径**：

1. 调用方在**状态写腿之后**（DB 提交后 / Redis 删除后）调用 `bus.emit(type, payload)`。
2. `bus.emit` 先本地 `EventEmitter2.emit`（与现状一致，零延迟），再 `void publish()`。
3. `publish` 有 `AUTH_EVENT_BUS_PUBLISH_TIMEOUT_MS`（默认 500ms）超时；失败只记 error +
   指标 `walnut_auth_event_bus_publish_total{result="failure"}`，不抛出。
4. 消息体超过 4KB 拒绝发布并记 error（Auth 事件不应接近该上限）。

**订阅路径**：

1. 独立 subscriber 连接 `SUBSCRIBE` 通道；node-redis 负责断线重连与重新订阅。
2. 收到消息后：解析 → 校验 `v`/`type` → 跳过 `instanceId === self` → 本地去重
   （`Map<id, expiry>`，TTL 60s，容量上限 10k）→ `EventEmitter2.emit(type, payload)`。
3. 未知 `type` / 未知 `v` / JSON 非法：计数 `receive_total{result="unknown|invalid"}`，
   只 warn 一次（按 type 去重日志），不抛出。
4. 重连成功：`walnut_auth_event_bus_up=1`、`reconnects_total++`，并触发注册的
   `onReconnect` 回调（socket reconcile + 本地 cache 失效）。

**本地事件与远端事件的关系**：

- 本进程：`emit` 的本地 emit 是主路径；订阅端跳过自身消息，避免双踢/双计数。
- 其他进程：只有订阅端 emit；`@OnEvent` 监听器无需感知来源。
- 同一消息重复到达（重连/重试）：去重后只处理一次；断开本身也幂等。

**断线/Redis 故障降级**：

| 场景                | 行为                                                         | 兜底                                                    |
| ------------------- | ------------------------------------------------------------ | ------------------------------------------------------- |
| publisher 失败/超时 | 本地已 emit；记 error + 指标                                 | 远端 socket 由 reconcile 断开；HTTP 已由 Redis 状态拦截 |
| subscriber 断线     | `bus_up=0`；重连后重新订阅                                   | 重连回调触发 reconcile；期间远端 socket 最多延迟 60s    |
| Redis 整体不可用    | Auth 读写失败（fail-closed）；总线不可用                     | `/health/ready` 503；恢复后按会话/av 状态自然收敛       |
| worker 无 socket    | worker 也订阅（policy/settings 失效需要），socket 处理器空转 | 无副作用                                                |

### 2.5 socket reconcile（无总线也能收敛）

新增 api-only 的 `SocketReconcileService`：

- 启动后用 `setInterval`（默认 60s，`AUTH_SOCKET_RECONCILE_INTERVAL_MS`）扫描本进程 namespace 的连接。
- 对每个连接，按握手时写入的 `socket.data`（`userId` / `deviceId` / `sid` / `av` / `realm` / `ct`）批量校验：
  - `AUTH:SESSIONS:<userId>:<deviceId>:<sid>` 是否存在（不存在 → `session_missing`）；
  - `AUTH:USER:VERSION:<userId>` 是否等于 `socket.data.av`（不等 → `av_stale`）；
  - 批量按 50 个一组 `Promise.all`，避免逐连接串行。
- 批量读失败：记 warn + 指标，不逐连接断开（Redis 故障时不能误杀全部连接；HTTP 已 fail-closed）。
- 指标：`walnut_auth_socket_reconcile_total{reason}`、`..._last_success_timestamp_seconds`。

`SocketAuthMiddleware` 需把 `user.av` / `user.realm` / `user.ct` 一并写入 `socket.data`；
类型声明同步扩展。这样 reconcile 不需要重新解析 AT。

### 2.6 OAuth SSE 跨实例投递（真实缺口）

现状：OAuth 回调在哪个实例执行，就只向**该实例内存**里的 SSE 频道投递；SSE 连接在另一个实例时
`sendToClient` 返回 false，用户看不到登录结果。这不是「SSE 撤销」，而是多副本下 OAuth 登录的
投递缺口。

方案（不改契约、不把令牌放上总线）：

1. 回调成功后，把 `IWalnutAdminSseClientData` 载荷写入 Redis 键
   `AUTH:OAUTH:SSE:<sha256(sseClientId) 前 32 hex>`，TTL 30s。
2. `bus.emit('auth.oauth.sse.ready', { channelHash })`。
3. 各实例的 `OAuthSseBridgeService` 收到事件后，用 `GETDEL` 取载荷；取到就调用
   `AppTechSseService.sendToClient(sseClientId, payload)`（`sendToClient` 返回 false 说明本实例没有该频道，忽略）。
4. 回调实例本地也走同一套「先写 Redis + emit」；本地订阅会跳过自身消息，因此回调实例需要
   在 emit 前先尝试本地投递一次（与现状一致），避免自己收不到。
5. 30s 内无人取走：键自然过期；记录 `delivered=false` 指标。

安全边界：Redis 已是会话/授权状态存储；载荷 TTL 30s、GETDEL 一次性、总线只传 hash。若安全评审
不接受「AT 短暂落 Redis」，回退方案是 OAuth 回调走 sticky 路由（§13 D7）。

### 2.7 安全与容量

- 通道只在 Redis 内网；生产 Redis 必须 `requirepass`（现状已做）并建议 ACL 限制客户端命令。
- 消息不含 token、验证码、口令、PII；`deviceId` 只在 session payload 中（内部 id，非 PII），
  SSE 用 hash。
- 单通道消息量估算：登录/踢人/策略变更都是低频事件；不把心跳、每次权限校验放上总线。
- 发送端限制 4KB；订阅端限制 JSON 解析深度/大小，防止异常消息打爆内存。
- 日志只打 `type`、`id`、`instanceId`、`result`，不打完整 payload。

## 3. 指标

### 3.1 选型与端点

- **实现**：`prom-client` + 独立 `Registry`；不引入 OTel SDK（后续可用 OTel Prometheus exporter 桥接）。
- **端点**：raw Express 路由 `/internal/metrics`，与 `/health/*` 一样在 `NestFactory.create()`
  之后、`listen()` 之前挂载，逃逸 Nest 全局 guard/过滤器/响应包装。
- **开关**：`METRICS_ENABLED=true` 才挂载；未启用时路由不存在（404）。
- **鉴权**：`Authorization: Bearer <METRICS_TOKEN>`；token 长度 < 32 拒绝启动（fail-closed）。
  比较用 SHA-256 后 `timingSafeEqual`，避免长度/时序泄露。
- **响应**：`Content-Type: text/plain; version=0.0.4; charset=utf-8`，
  `Cache-Control: no-store`；只允许 GET。
- **公网隔离**：nginx 对 `/internal/` 直接 404（与 `/health/` 同款，含大小写兜底）；
  `post-verify.sh` 增加「公网 `/internal/metrics` 必须 404」检查。
- **采集**：Prometheus 在编排内网抓取 `backend:3000/internal/metrics`；若跨网络，走
  allowlist + TLS，不直接暴露公网。

### 3.2 指标清单

| 指标名                                                        | 类型      | 标签                                       | 来源 / 触发                                                                                           |
| ------------------------------------------------------------- | --------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `walnut_auth_sessions_active`                                 | Gauge     | `realm`, `client_type`                     | api-only 60s 轮询：`auth_refresh_token` 中 `revoked=false AND expired_at > now()` 按 realm/端分组计数 |
| `walnut_auth_login_attempts_total`                            | Counter   | `method`, `realm`, `client_type`, `result` | `SysLogAuthSharedService.recordAuth`（成功/失败统一入口）；method 取 contract 登录类型枚举            |
| `walnut_auth_security_errors_total`                           | Counter   | `code`, `scope`                            | `validateAccessPayload`（40120/40121/40122/40123）与 refresh 链（40123/40124）；scope = `http` / `ws` |
| `walnut_auth_rt_reuse_total`                                  | Counter   | `client_type`                              | refresh reuse detection（宽限期外）                                                                   |
| `walnut_auth_authz_version_mismatch_total`                    | Counter   | `source`                                   | `AppTechCacheAuthzService.isVersionCurrent` 失败时；source = `http` / `ws`（由调用方传入）            |
| `walnut_auth_policy_cache_total`                              | Counter   | `result`                                   | `AuthClientPolicyService.resolve`：`hit` / `miss` / `error`                                           |
| `walnut_auth_policy_reload_total`                             | Counter   | `result`, `origin`                         | reload 端点 / 总线失效；result = `ok` / `fail`，origin = `local` / `bus`                              |
| `walnut_auth_event_bus_up`                                    | Gauge     | 无                                         | 订阅连接状态：1/0                                                                                     |
| `walnut_auth_event_bus_publish_total`                         | Counter   | `type`, `result`                           | 发布成功/失败/超时                                                                                    |
| `walnut_auth_event_bus_receive_total`                         | Counter   | `type`, `result`                           | `ok` / `self` / `duplicate` / `unknown` / `invalid`                                                   |
| `walnut_auth_event_bus_lag_seconds`                           | Histogram | `type`                                     | 收到消息时 `now - at`，负值截 0；桶按 10ms/50ms/100ms/500ms/1s/5s/30s                                 |
| `walnut_auth_event_bus_reconnects_total`                      | Counter   | 无                                         | 订阅连接重连成功                                                                                      |
| `walnut_auth_socket_reconcile_total`                          | Counter   | `reason`                                   | `session_missing` / `av_stale` / `error`                                                              |
| `walnut_auth_socket_reconcile_last_success_timestamp_seconds` | Gauge     | 无                                         | 最近一次 reconcile 成功时刻                                                                           |
| `walnut_auth_cleanup_last_success_timestamp_seconds`          | Gauge     | `cleanup_job`                              | 清理任务最近成功时刻（Redis 记录，api 导出）                                                          |
| `walnut_auth_cleanup_last_deleted`                            | Gauge     | `cleanup_job`                              | 最近一次删除/处理行数                                                                                 |
| `walnut_auth_cleanup_last_duration_seconds`                   | Gauge     | `cleanup_job`                              | 最近一次耗时                                                                                          |
| `walnut_auth_cleanup_consecutive_failures`                    | Gauge     | `cleanup_job`                              | 连续失败次数（成功清零）                                                                              |
| `walnut_auth_cleanup_dry_run`                                 | Gauge     | `cleanup_job`                              | 1 = 只报告不删除                                                                                      |
| `walnut_auth_worker_heartbeat_timestamp_seconds`              | Gauge     | `worker_instance`, `role`                  | worker 每实例写 Redis 心跳键（TTL 45s）；api scrape 前扫描导出，逐实例 / role 一条 series             |

> cleanup 指标业务标签为 **`cleanup_job`**（`job` 是 Prometheus 抓取侧保留标签，2026-12-17 复审修复改名）；
> 告警表达式与看板统一用 `cleanup_job`。worker 无 HTTP 端点：心跳写 Redis 的每实例键，api 的
> `/internal/metrics` 在 scrape 前扫描并导出 `walnut_auth_worker_heartbeat_timestamp_seconds{worker_instance,role}`；
> 全无心跳时 Gauge 为空（触发 `absent(...)` 告警），scan 失败不清空为 0。

可选：`collectDefaultMetrics({ prefix: 'walnut_' })`（事件循环、内存、GC）；如果与现有监控重复可关闭。

### 3.3 标签基数约束（硬规则）

允许进标签的维度（只接受枚举/受控值）：

- `realm`：`admin` / `app`（2）
- `client_type`：`admin-web` / `admin-desktop` / `miniapp` / `mobile-app`（4，外加 `unknown` 兜底）
- `method`：contract 登录类型枚举（固定值集）
- `result` / `reason` / `origin` / `scope` / `code`：固定枚举
- `cleanup_job`：清理任务名（固定值集；**不要用 `job`**，那是抓取侧保留标签）
- `worker_instance`：实例 id（受控自动生成，按存活 worker 数有界）/ `role`：`api` / `worker`

**禁止进标签**：`userId`、`jti`、`sessionId`、`deviceId`、IP、邮箱/手机号、原始 URL、异常消息、
任意用户输入。单测断言 label 名集合，防止后续「顺手加一个 userId」。

### 3.4 采集与告警建议

Prometheus 抓取示例（内网）：

```yaml
scrape_configs:
  - job_name: walnut-auth
    metrics_path: /internal/metrics
    scheme: http
    authorization:
      type: Bearer
      credentials: <METRICS_TOKEN>
    static_configs:
      - targets: ['backend:3000']
```

仓库内基线配置路径：`deploy/monitoring/prometheus.yml`（抓取）、`deploy/monitoring/alerts.yml`（告警规则）、`deploy/monitoring/dashboard.json`（Grafana 看板）；生产实际接线仍属外部运维门禁。

告警从「症状」出发，阈值按环境调，不写死绝对请求量：

| 告警            | 判据（建议起点）                                                                                | 含义                                                 |
| --------------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| API 抓取失败    | `up{job="walnut-auth"} == 0` 持续 2m                                                            | 实例挂了或端点/网络不可达                            |
| 事件总线断开    | `walnut_auth_event_bus_up == 0` 持续 2m                                                         | 跨实例撤销退化为 reconcile                           |
| 总线发布失败    | `rate(walnut_auth_event_bus_publish_total{result!="ok"}[5m]) > 0`                               | Redis / 订阅端异常                                   |
| 总线 lag 升高   | `histogram_quantile(0.95, rate(walnut_auth_event_bus_lag_seconds_bucket[5m])) > 1`              | 实例/Redis/时钟异常                                  |
| RT 重用         | `increase(walnut_auth_rt_reuse_total[5m]) > 0`                                                  | 凭据泄露信号，需人工看审计                           |
| 40124 激增      | `rate(walnut_auth_security_errors_total{code="40124"}[5m])` 环比突增                            | 同上                                                 |
| 40120 激增      | 40120 占认证错误比例突增                                                                        | 角色/禁用变更或客户端未刷新                          |
| 策略缓存错误    | `rate(walnut_auth_policy_cache_total{result="error"}[5m]) > 0`                                  | DB/表异常，登录可能回落默认                          |
| 清理任务停摆    | `time() - max by (cleanup_job) (walnut_auth_cleanup_last_success_timestamp_seconds) > 2 * 周期` | cron/worker/锁异常                                   |
| 清理连续失败    | `max by (cleanup_job, instance) (walnut_auth_cleanup_consecutive_failures) > 0`                 | 删除/查询失败，需看日志                              |
| worker 心跳缺失 | `absent(walnut_auth_worker_heartbeat_timestamp_seconds)` 持续 2m                                | worker 未启动 / 心跳键全过期 / collector 失败        |
| worker 心跳陈旧 | `time() - walnut_auth_worker_heartbeat_timestamp_seconds > 90`（逐 series，不加 `max` 聚合）    | 任一实例心跳陈旧或消失；逐 series 避免被其他实例掩盖 |

> worker 心跳告警必须**逐 series** 评估（保留 `worker_instance` / `role` 标签），不能聚合成
> `max(...)`；否则单实例挂掉会被其他新鲜心跳掩盖。清理告警分组 / 过滤一律用 `cleanup_job`。

### 3.5 指标测试

- 单测：每个 `AuthMetricsService` 方法调用后 `registry.getMetricsAsJSON()` 计数正确；
  label 名集合与白名单一致；禁止标签不出现。
- 单测：`/internal/metrics` handler：无 token 401、错误 token 401、正确 token 200、
  非 GET 405、`Cache-Control: no-store`。
- 单测：清理指标使用 `cleanup_job`（不使用 `job`）；worker 心跳桥逐实例导出、scan 失败保留上次值、
  空心跳清空 Gauge；`monitoring-expressions.spec.ts` 校验 `deploy/monitoring/alerts.yml` 的表达式选择器 /
  分组 / 标签与 `cleanup_job`、逐 series 心跳口径。
- 集成：登录成功/失败各一次，断言 `login_attempts_total` 对应 label +1。
- 集成：构造 40120/40124，断言 `security_errors_total` / `rt_reuse_total` +1。
- 双实例：两个 registry 各自暴露本实例计数（不要求聚合）。

## 4. 清理任务

### 4.1 现状问题（按优先级）

1. **RT 物理回收会抢在「过期撤销 + 监控更新」之前**：`purgeExpiredRefreshTokens` 每小时立即
   `DELETE expired_at < now()`；`deleteExpiredRefreshToken` 每 2 小时才把过期行标 revoked 并
   更新 `app_monitor_user`。同一时刻触发时，purge 可能先删行，导致监控在线态永远不更新。
2. **过期撤销查询无 `revoked=false` 与批量上限**：`findExpiredTokens` 每次加载全部过期行，
   已撤销行每 2 小时被重复保存一次；保留窗口变长后成本线性增长。
3. **无孤儿会话清扫**：登录补偿失败、RT 撤销后会话删除失败、手工删 Redis 键等会留下
   `AUTH:SESSIONS:*` 无 RT 行的键，最长存活到 TTL。
4. **legacy `session_id=NULL` 无观测**：无法按 sid 踢；目前靠刷新回填与绝对 TTL 自然淘汰，
   但没有「还剩多少、是否该告警」的指标。
5. **`sys_log_auth` 无保留期**：追加型大表只增不减。
6. **`auth_client_policy` 无体检**：非法 `client_type`、`max_sessions <= 0`、
   `absolute_ttl_seconds <= 0` 等脏行不会被发现；读侧有部分兜底但没有告警。

### 4.2 任务清单

| 任务                              | 目标                        | 判据 / 保留窗口                                                                                   | 频率       | 锁             | 删除 / 变更                    | 指标                                     |
| --------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------- | ---------- | -------------- | ------------------------------ | ---------------------------------------- |
| `purgeExpiredRefreshTokens`（改） | 过期 RT 物理回收            | `expired_at < now - AUTH_RT_RETENTION_DAYS`（默认 7 天）                                          | 每小时     | `cronLock`     | DELETE                         | `last_deleted` / `last_success`          |
| `deleteExpiredRefreshToken`（改） | 过期行标 revoked + 监控更新 | `revoked=false AND expired_at < now()`，每批 1000，`SKIP LOCKED`                                  | 每 2 小时  | `cronLock`     | UPDATE                         | `last_deleted`                           |
| `purgeOrphanAuthSessions`（新增） | Redis 孤儿会话              | `AUTH:SESSIONS:*` 无对应 RT 行，且 `createdAt` 早于 1 小时                                        | 每日 04:10 | `cronLock`     | DEL                            | `last_deleted` / `dry_run`               |
| `reportLegacyRtRows`（新增）      | legacy 行可观测             | `session_id IS NULL` 的现役/过期行计数；**不自动回填**                                            | 每日 04:20 | 无需锁（只读） | 无                             | `last_deleted`（在这里语义是「发现数」） |
| `purgeAuthLogs`（新增）           | `sys_log_auth` 保留期       | `authenticated_at < now - AUTH_LOG_RETENTION_DAYS`（默认 180 天）                                 | 每日 04:30 | `cronLock`     | DELETE（批 5000，system 事务） | `last_deleted`                           |
| `auditClientPolicyRows`（新增）   | 策略脏行体检                | 非法 `client_type`；`max_sessions <= 0`；`absolute_ttl_seconds <= 0`；重复唯一键不可能（DB 约束） | 每日 04:40 | 无需锁（只读） | 无（只报告）                   | `last_deleted`（发现数）                 |

**为什么 RT 保留 7 天而不是立即删**：

- 给「过期撤销 + 监控更新」留出至少一个 2 小时周期，消除竞态；
- 保留复用检测/审计证据（revoked 行在过期后仍有排查价值）；
- 7 天与 admin 绝对 TTL 同量级，不会无限膨胀。

**为什么 legacy 不自动回填**：

- 刷新链已经在回填 `session_id`；绝对 TTL（admin 7 天 / app 30 天）会让 legacy 行自然过期；
- 批量解密 `encrypted_token` 取 sid 是敏感操作，收益仅是「提前可踢」，不值得在 R3 引入；
- 监控指标在部署后 7 天仍 >0 时再评估回填脚本（登记为遗留）。

**dry-run 先行**：新清理任务上线首周 `AUTH_CLEANUP_DRY_RUN=true`，只计数/打日志/写指标，
不删除；确认计数与抽样无误后再切 `false`。RT purge 的保留窗口改动不适用 dry-run（只改谓词）。

### 4.3 幂等、锁、批处理与失败重试

- **锁**：所有 `@Cron` 入口沿用 `AppTechCacheCronLockService.runExclusive`；
  拿不到锁返回 `null`（本次没跑），不伪装成「删了 0 行」。Redis 故障时 fail-open 执行，
  任务体按 SQL 谓词幂等，重复执行第二次必 0 行。
- **批处理**：删除任务用 `DELETE ... WHERE id IN (SELECT id ... LIMIT N FOR UPDATE SKIP LOCKED)`
  循环到 0 或达到单次上限；避免长事务与锁表。
- **失败重试**：任务失败不抛出（cron 会记录），下一次 tick 重试；连续失败计数写 Redis，
  由指标告警。不要在一次 tick 内无限重试。
- **RLS**：`sys_log_auth` 在数据权限注册表里，cron 无请求用户，必须走
  `runInWalnutSystemTransaction`（与设备 90 天清理同款），否则删除会被 RLS 过滤成 0 行。
- **时钟**：所有判据用 DB `now()`，不用应用时钟（多副本时钟偏差）。
- **审计**：清理任务的删除动作不写 `sys_log_auth`（那是登录审计），用
  `[CleanupTaskLog]` 结构化日志 + 指标；不要把清理混进 AuthAudit 事件类型。

### 4.4 清理指标落点

清理任务可能跑在 worker（`WORKER_STANDALONE=true`），worker 没有 HTTP 指标端点。采用
**Redis 记录 + api 导出**：

- 每次任务结束写 `AUTH:CLEANUP:<job>`（JSON，TTL 30 天）：
  `{ lastRunAt, lastSuccessAt, lastDeleted, lastDurationMs, consecutiveFailures, dryRun }`。
- api 的 metrics collector 在 scrape 时读这些键，set 对应 Gauge；读失败不影响其他指标。
- 这样 worker 的清理结果也能被 api 的 `/internal/metrics` 暴露，不需要 worker 开 HTTP。

### 4.5 清理测试

- 单测：保留窗口谓词（7 天前保留 vs 8 天前删除）；批处理循环；dry-run 不调用 delete；
  连续失败计数；锁被占用返回 `null`。
- 集成（PG+Redis）：
  - 插入 3 条过期行（1 小时前 / 8 天前 / 未过期），跑 purge，断言只删 8 天前；
  - 插入 2 条过期未撤销行，跑 revoke，断言都标 revoked 且返回给监控更新；
  - 造一个 Redis 会话键无 RT 行，跑 orphan sweep，断言删除；造一个 1 小时内的新会话，断言保留；
  - 造 `sys_log_auth` 200 天前/179 天前行，跑 retention，断言只删 200 天前；
  - 造 `max_sessions=0` / 非法 client_type 行，跑 policy audit，断言只报告不修改。
- 并发：同一任务 `Promise.all` 两次，断言一次执行、一次 `null`；任务体重复执行第二次 0 行。
- 失败注入：mock repo 第一次抛错，第二次成功；断言失败计数 +1、下次归零。

## 5. 多副本前置收口

> 这些不是「可选优化」：不解决就只能单副本。R3 把它们列为多副本上线的前置批次。

### 5.1 CAP token 存储改为 Redis（可切换）

- cap.js v4 支持 `config.storage`（`challenges` / `tokens` 的 store/read/delete/deleteExpired）。
- 新增 `AUTH_CAP_TOKEN_STORE=file|redis`（默认 `file`，保持现状；多副本必须 `redis`）。
- `redis` 模式：在 `SecurityCapService.onModuleInit` 给 `AppCapJS.config.storage` 赋值：
  - token key：`SECURITY:CAP_TOKEN:<capKey>`，值 = 过期时间戳，Redis TTL = 剩余秒数；
  - challenge key：`SECURITY:CAP_CHALLENGE:<capKey>`，值 = challenge JSON，TTL 随数据；
  - `deleteExpired` 为空实现（Redis TTL 负责回收）；
  - `noFSState=true`，不再写 `.data/tokensList.json`。
- 注意：`AppCapJS` 是模块级单例，`SecurityCapService` 在 `onModuleInit` 赋值 `config.storage`
  即可生效（cap.js 的 `_getToken` / `_storeToken` 每次调用都读 `config.storage`）。
- 失败语义：`redis` 模式下 Redis 不可用 = CAP 校验失败（40116/40117），**不**静默回落 file
  （回落会造成副本间 token 不一致）。
- 回滚：`AUTH_CAP_TOKEN_STORE=file` + 全副本重启；Redis 中未消费 token 丢失，用户重新过一次 CAP。
- 测试：单测 storage 适配器（store/get/delete/TTL）；staging 双副本各签一次、互相校验；
  CI 不做真双进程，登记为演练项。

### 5.2 appSettings 跨实例失效

- `AppTechCacheAppSettingsService.setAppSettings` 在写 Redis 后 `bus.emit('app.setting.changed', { keys })`。
- 订阅端调用 `invalidateMemoForExternalCacheRemoval()`（现有钩子）。
- 为什么必须做：`app.functional.role`（effectiveRoleMode）等配置影响授权计算；多副本下
  其他实例的 memo 不失效会让策略「看起来没生效」。
- 总线不可用时退化为「本进程写后立即生效，其他实例等到下一次本地写入/重启」，runbook 记录。

### 5.3 socket 路由与跨实例投递

当前约束：

- Socket.IO 默认先 HTTP long-polling 再 upgrade；无 sticky session 时，多副本下 polling
  握手可能命中不同实例而失败。
- 无 Redis adapter：`sendToUserRoom` 只投递到本实例连接。

推荐组合（按侵入从小到大）：

| 方案                                                    | 改动                                                                          | 能解决                                         | 残留                                                    |
| ------------------------------------------------------- | ----------------------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------- |
| A. admin/desktop 客户端固定 `transports: ['websocket']` | `apps/admin/src/socket/index.ts` 加 transports；nginx 加 `proxy_read_timeout` | 无 sticky 也能建连；连接生命周期内只在一个实例 | 房间广播仍只在本实例                                    |
| B. A + 事件总线（本文）                                 | 撤销类事件走总线，各实例踢本地 socket                                         | 踢人/av 失效跨实例                             | 业务 `sendToUserRoom`（如监控强制退出）仍可能只到本实例 |
| C. A + `@socket.io/redis-adapter`                       | 新增依赖与 adapter 初始化                                                     | 房间广播跨实例                                 | 运维面 +1（adapter 连接）                               |

R3 推荐 **B**（满足 Auth 撤销验收）；C 作为「业务实时消息也要跨实例」时的后续批次，不在 R3 强制。
nginx 需要为 websocket 增加 `proxy_read_timeout 3600s` / `proxy_send_timeout 3600s`，否则空闲连接
会被默认 60s 掐断。

### 5.4 bootstrap / cron 归属

- 多副本上线时，**每个 api 副本都必须 `WORKER_STANDALONE=true`**，并保证有且仅有一个 worker
  承接 cron/bootstrap；否则 N 个 api 各跑一遍 bootstrap（`rotateAppKey` 已幂等，但会放大 DB/Redis 压力）。
- 如果选择「无 worker，多 api」：cron 由 Redis 锁互斥（现状），bootstrap 仍会每副本执行一次；
  runbook 必须明确这一退化面。
- 启动日志增加：`[Instance] id=... role=api|worker workerStandalone=... eventBusChannel=... metrics=on|off`；
  `warnIfWorkerStandalone` 保持现有 warn。
- 验收：3 副本 + 1 worker 下，`SchedulerRegistry` 只有 worker 有 cron；api 启动日志各自打印实例 id。

### 5.5 运维 runbook

> 本节是 R3 的运维手册草稿；实施批 R3-B4 先按此执行演练，再拆到独立的 backend 运维页。
> 所有命令以 `deploy/docker-compose.yml` 的服务名为准；生产不要直接 `FLUSHDB`。

#### 5.5.1 多副本上线前检查清单

| 检查项              | 命令 / 判据                                                                         | 通过标准                                                                  |
| ------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| 共享 Redis          | 每个副本 `PING`；`PUBSUB NUMSUB <channel>`                                          | 所有副本连同一实例/库；subscriber 数 = api 副本数 + worker 数（都订阅时） |
| 共享 PostgreSQL     | `/health/ready`                                                                     | `checks.pg=up`、`checks.redis=up`                                         |
| cron/bootstrap 归属 | `docker compose ps`；api 容器 env `WORKER_STANDALONE=true`                          | 有且仅有 1 个 worker；api 副本不再注册 cron                               |
| 实例标识            | `docker compose logs <api> \| grep '\[Instance\]'`                                  | 每个副本 id 唯一；role=api；channel/metrics 值一致                        |
| CAP 存储            | 所有副本 `AUTH_CAP_TOKEN_STORE=redis`；A 签 challenge、B 校验                       | 双副本互认；file 模式下预期失败（说明前置未完成）                         |
| appSettings 失效    | A 改一个 setting，B 读                                                              | B 在秒级看到新值；`bus_up=1`                                              |
| socket 路由         | admin/desktop 构建包含 `transports:['websocket']`；nginx `proxy_read_timeout 3600s` | 长连接 10 分钟不发消息不被掐断                                            |
| 指标端点            | 内网带 token `GET /internal/metrics`；公网同路径                                    | 内网 200；公网 404；无 token 401                                          |
| 清理 dry-run        | `AUTH_CLEANUP_DRY_RUN=true`；看 `walnut_auth_cleanup_*`                             | 首周只报告不删除；计数可解释                                              |
| 强制开关            | 记录 `AUTH_CLIENT_ENFORCE` / `AUTH_REALM_ENFORCE` 当前值                            | R3 期间不改变；变更走独立演练                                             |
| 时钟                | 所有节点 NTP 同步                                                                   | 总线 lag 不以负值/大偏移告警                                              |

```bash
# 副本与 worker
docker compose ps
# 实例日志（每个副本应不同）
docker compose logs --tail=100 backend | grep '\[Instance\]'
# 总线订阅者数量（需要 REDIS_PASSWORD）
docker compose exec redis redis-cli -a "$REDIS_PASSWORD" PUBSUB NUMSUB WALNUT_CACHE_AUTH_EVENTS_V1
# 指标（内网；token 从部署密钥取，不要写进仓库）
curl -s -H "Authorization: Bearer $METRICS_TOKEN" http://backend:3000/internal/metrics | head
# 公网必须 404
curl -sk -o /dev/null -w '%{http_code}\n' https://api.example.com/internal/metrics
```

#### 5.5.2 事件总线故障

**症状**：`walnut_auth_event_bus_up=0`；`publish_total{result!="ok"}` 增长；A 踢人后 B 的 socket
没有立即断开（但 B 的 HTTP 旧 AT 已是 40101）；B 的日志没有 `[AuthEventBus] receive`。

**诊断顺序**：

1. Redis 是否可用：`PING`、`INFO clients`、内存是否触顶（`noeviction` 下写命令会失败）。
2. 通道是否有订阅者：`PUBSUB NUMSUB <channel>`；数量是否覆盖所有 api/worker。
3. 是否有通道名不一致：各副本启动日志的 `eventBusChannel` 是否相同；`APP_CACHE_PREFIX` 是否被
   某个副本覆盖成不同值。
4. 是否被 ACL/网络隔离：Redis ACL 是否允许 `SUBSCRIBE` / `PUBLISH`；容器网络是否只放通了部分副本。
5. 发布失败是否集中在某个 type（看 `publish_total{type,result}`）。

**处置**：

- Redis 正常但订阅者缺失：滚动重启对应副本；确认 `bus_up=1` 与 `PUBSUB NUMSUB` 恢复。
- 通道名不一致：统一 `APP_CACHE_PREFIX` / `AUTH_EVENT_BUS_CHANNEL` 后滚动重启。
- Redis 异常：按 §5.5.3 处理；总线恢复后 `reconnects_total` 增加、reconcile 触发。
- 无法立即恢复：接受「HTTP 立即失效 + socket ≤60s reconcile」的降级；不要手工删会话键来「催」，
  那会扩大影响面。

**恢复验证**：双副本踢人演练（§5.5.7 D1）重跑一次；`bus_up=1` 持续 10 分钟。

#### 5.5.3 Redis 故障 / 重启

**影响面**（Redis 是会话/授权的在线真源）：

| 丢失/故障                | 表现                                                             | 处理                                             |
| ------------------------ | ---------------------------------------------------------------- | ------------------------------------------------ |
| 连接失败                 | `/health/ready` 503；认证请求 401/5xx；总线 `up=0`               | 恢复 Redis；不要删 PG 行                         |
| 会话键丢失               | 所有 AT 下一次请求 40101；socket 握手失败                        | 用户重新登录；RT 行仍在 PG，按刷新链评估是否可用 |
| `AUTH:USER:VERSION` 丢失 | 旧 AT 的 `av>0` 一律 40120（fail-closed）；`av=0` 的旧 AT 仍可用 | 用户刷新/重登；监控 40120 峰值                   |
| policy 缓存丢失          | 回源 DB / 内置默认                                               | 无需操作；确认 DB 行可读                         |
| CAP Redis token 丢失     | 40116/40117                                                      | 用户重新过 CAP；不要切回 file 造成副本不一致     |

**步骤**：

1. 确认故障不是单副本网络问题：从多个副本 `PING`。
2. 看 Redis 日志/内存：`docker compose logs redis`、`INFO memory`；`noeviction` 下写失败要扩容或清无用键，
   **不要**改成 `allkeys-lru`（会淘汰锁与会话）。
3. 恢复/重启 Redis；等待 `/health/ready` 200、`bus_up=1`。
4. 观察 5-10 分钟：40101/40120/40124 比例、登录成功率、清理任务 `last_success`。
5. 事故记录：是否发生键丢失、影响用户范围、是否需要强制重登公告。

**禁止**：`FLUSHDB` / `FLUSHALL`（生产已 rename 为空串）；不要在故障中执行清理任务手工 SQL。

#### 5.5.4 策略变更与回滚

当前 `auth_client_policy` 没有 CRUD，写入仍是 SQL。变更流程：

1. 变更前导出目标行（`SELECT * FROM auth_client_policy WHERE client_type=...`）并存档。
2. 在事务中 `UPDATE`；校验 `max_sessions > 0`、`absolute_ttl_seconds > 0 OR NULL`、
   `client_type` 在 contract 枚举内、`status` 符合预期。
3. 调 `POST /auth/client-policy/reload`（root/developer），让所有实例清 60s 缓存。
4. 在另一个副本上登录/刷新，确认新策略生效（`max_sessions` / `on_new_login` / `require_*`）。
5. 回滚：用第 1 步快照恢复行，再次 reload；若错误行导致登录不可用，先把 `status=false`
   只停该端（影响面可控），再恢复正确值。

**注意**：`db:seed:pg` 会按 id upsert `app_setting` / 策略等仓内真源；线上手工改过的行必须走
`db:export:pg` 回灌仓库，否则下次部署被冲掉（见 `deploy/README.md` 的参考数据注入与回灌通道）。

#### 5.5.5 清理任务卡住 / 连续失败

**任务与窗口（R3-B2 已实现）**

| 任务（`cleanup_job` 标签）  | 频率       | 窗口 / 判据                                                                | dry-run |
| --------------------------- | ---------- | -------------------------------------------------------------------------- | ------- |
| `purgeExpiredRefreshTokens` | 每小时     | `expired_at < now() - AUTH_RT_RETENTION_DAYS`（默认 7 天）                 | 否      |
| `deleteExpiredRefreshToken` | 每 2 小时  | `revoked=false AND expired_at < now()`，批 1000 + SKIP LOCKED              | 否      |
| `purgeOrphanAuthSessions`   | 每日 04:10 | 无 RT 行且 `createdAt` 早于 1 小时的 `AUTH:SESSIONS:*`                     | 是      |
| `reportLegacyRtRows`        | 每日 04:20 | `session_id IS NULL` 计数（只读，不自动回填）                              | 只读    |
| `purgeAuthLogs`             | 每日 04:30 | `authenticated_at < now() - AUTH_LOG_RETENTION_DAYS`（默认 180 天）        | 是      |
| `auditClientPolicyRows`     | 每日 04:40 | 非法 `client_type` / `max_sessions<=0` / `absolute_ttl_seconds<=0`（只读） | 只读    |

1. 看指标：`walnut_auth_cleanup_last_success_timestamp_seconds{cleanup_job="<name>"}` 是否超过 2 个周期；
   `consecutive_failures` 是否 >0；`dry_run` 是否符合预期。`last_deleted` 对只读任务是「发现数」。
   同时看 `walnut_auth_worker_heartbeat_timestamp_seconds` 是否缺少本实例 / `role="worker"` 或 `time() - ts > 90`
   （worker 心跳写 Redis 每实例键、TTL 45s；告警见 `deploy/monitoring/alerts.yml` 的 Missing / Stale 两条）。
2. 看 Redis 记录：`GET AUTH:CLEANUP:<job>`（**裸键，不带 `WALNUT_CACHE_` 前缀**，TTL 30 天），
   值是 `{ lastRunAt, lastSuccessAt, lastDeleted, lastDurationMs, consecutiveFailures, dryRun }`。
3. 看锁：`TTL WALNUT_CACHE_CRON_LOCK:<job>` 与 `GET` 值；日志是否有
   `[CronLock] ... already running on another instance`。
4. 锁被占用：等 TTL 自然过期（300-900s）或确认无任务在跑后重启 worker；**不要**直接 `DEL` 锁
   除非能证明没有实例在执行（删锁会造成并发清理）。
5. 连续失败：查 `[CleanupTaskLog]` 的 error；RT/日志表锁、RLS、连接池、磁盘满都可能是原因。
   `purgeAuthLogs` 必须走 `runInWalnutSystemTransaction`（RLS 表，池级 DELETE 会被过滤成 0 行）；
   RT 保留窗口内（<7 天）的过期行**不是**故障，是留给监控更新的窗口。
6. 停止删除：`AUTH_CLEANUP_DRY_RUN=true`（对孤儿会话 / 日志生效；RT purge 与过期撤销不受影响），
   修复后切回 `false`。`AUTH_RT_RETENTION_DAYS` / `AUTH_LOG_RETENTION_DAYS` 调大只会延后回收。
7. worker 没起：`docker compose ps` 确认 worker running；worker 日志应有 `cron jobs: N`。
   没有 worker 时 api 若 `WORKER_STANDALONE=true` 则完全没有 cron（不是延迟，是彻底不跑）。
8. 恢复验证：看下一次 tick 的 `last_deleted` / `last_success`，再连续观察两个周期。

#### 5.5.6 CAP / socket / OAuth SSE 故障

| 现象                     | 可能原因                                 | 处置                                                                            |
| ------------------------ | ---------------------------------------- | ------------------------------------------------------------------------------- |
| 多副本后大量 40116/40117 | CAP 仍是 file 存储；副本间 token 不互认  | 全副本切 `AUTH_CAP_TOKEN_STORE=redis` 并重启；确认 Redis 键前缀一致             |
| socket 频繁断/连不上     | 仍是 polling + 无 sticky；nginx 60s 超时 | 客户端固定 websocket；nginx `proxy_read_timeout 3600s`；或回退单副本            |
| OAuth 登录页无结果       | 回调与 SSE 不在同一实例                  | 确认 `auth.oauth.sse.ready` 总线与 Redis 结果键；30s 内 GETDEL；否则回退 sticky |
| 总线恢复后仍不踢         | reconcile 未运行/间隔过大                | 看 `socket_reconcile_last_success`；检查 api 是否加载 SocketModule              |

#### 5.5.7 演练脚本

> 在 staging/预发执行，生产只做只读检查；每次演练记录「期望 / 实际 / 耗时 / 回滚」。

| 编号 | 演练          | 步骤                                                       | 期望                                                                           |
| ---- | ------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------ |
| D1   | 双副本踢人    | 2 api + 1 worker；用户在 B 建 socket；管理员在 A 踢该 sid  | B ≤1s 收到 FORCE_QUIT/disconnect；B 旧 AT 下一次请求 40101；A/B 审计各一条     |
| D2   | 总线故障降级  | `CLIENT KILL TYPE pubsub` 或阻断订阅连接；A 踢人；恢复订阅 | A 本地立即断；B 不早于 reconcile 周期断开（≤60s）；恢复后 `bus_up=1`           |
| D3   | 策略重载      | A 改 `max_sessions` 并 reload；B 连续登录                  | B 在下一次请求使用新策略；无重启；回滚后恢复                                   |
| D4   | 清理并发/失败 | 同时触发两次清理；再 mock 一次失败                         | 一次执行一次跳过；失败计数 +1，下一轮成功归零；dry-run 不删                    |
| D5   | Redis 重启    | staging 重启 Redis；观察 5 分钟                            | readiness 先 503 后恢复；认证 fail-closed 不静默放行；总线重连；无 PG 数据损坏 |
| D6   | CAP 跨副本    | A 签 challenge，B 校验；分别在 file/redis 模式             | file 失败（证明前置）；redis 成功；切回 file 可回滚                            |

## 6. 批次拆分

> 估算是量级，不是承诺；每批都以「单测 + 目标集成 + 文档/留痕」收口。

| 批次                     | 目标                       | 主要交付                                                                                                  | 依赖                     | 退出判据                                                      | 估算     |
| ------------------------ | -------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------ | ------------------------------------------------------------- | -------- |
| **R3-B0 观测地基**       | 先有指标，后续批次才能验收 | `prom-client` + observability lib + `/internal/metrics` + 登录/4012x/reuse/policy 指标 + nginx 404 + 测试 | 无                       | 指标端点可抓取、鉴权正确、公网 404、单测/集成绿               | 2-3 人日 |
| **R3-B1 事件总线**       | 撤销与 av 变更跨实例       | pub/sub 服务 + 信封 + 去重/重连 + socket 接线 + reconcile + 双实例测试                                    | B0（指标名）             | A 踢人 B ≤1s 断；总线断开 ≤60s 兜底；重复/乱序/未知版本不炸   | 4-6 人日 |
| **R3-B2 清理任务**       | 数据收敛且可观测           | RT 保留窗口 + 过期撤销批处理 + 孤儿/legacy/policy/audit 任务 + dry-run + 指标 + 测试                      | B0                       | 两次执行幂等；保留窗口正确；锁/失败/并发测试绿                | 3-4 人日 |
| **R3-B3 多副本前置**     | 解除单实例硬约束           | CAP Redis 存储（可切换）+ appSettings 失效 + socket transports/nginx 超时 + 实例日志 + 部署文档           | B1（appSettings 用总线） | 双副本 CAP 互认；setting 变更跨实例生效；websocket 长连接稳定 | 3-5 人日 |
| **R3-B4 runbook 与演练** | 可运维、可回滚             | 本文 runbook 定稿 + 演练记录 + 告警规则 + 文档回写（audit-metrics/system-data/security 的单实例表述）     | B0-B3                    | 5 个演练通过；文档无「没有指标端点/单实例」过期表述           | 2-3 人日 |

**并行建议**：

- B0 先做（指标是 B1/B2 的验收语言）。
- B1 与 B2 可并行（B2 不依赖总线）；但 B2 的指标读取依赖 B0。
- B3 的 CAP 部分可与 B1 并行；appSettings 部分依赖 B1 的总线。
- B4 在 B0-B3 完成后做；runbook 可在 B1/B2 期间先写草稿。

## 7. 文件级改动

> 本节是实现批次的预期改动清单，**不是本轮已改**。现有路径用反引号；建议新增的路径以
> 「建议新增」标注，不写进反引号（避免文档引用门禁把未建路径当失效引用）。

### 7.1 R3-B0 观测地基

| 动作 | 文件                                                                         | 改动                                                                |
| ---- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| 改   | `apps/server/package.json`                                                   | dependencies 增加 `prom-client`（catalog）                          |
| 改   | `pnpm-workspace.yaml`                                                        | catalog 增加 `prom-client` 版本                                     |
| 新增 | apps/server/libs/observability/src/index.ts                                  | lib barrel                                                          |
| 新增 | apps/server/libs/observability/src/observability.module.ts                   | `@Global` 模块；导入 metrics + event-bus 子模块                     |
| 新增 | apps/server/libs/observability/src/metrics/metrics.service.ts                | Registry、counter/gauge/histogram 工厂、`render()`                  |
| 新增 | apps/server/libs/observability/src/metrics/auth.metrics.ts                   | Auth 指标定义与方法（登录/错误/reuse/policy/bus/socket/cleanup）    |
| 新增 | apps/server/libs/observability/src/metrics/metrics.const.ts                  | 指标名与标签白名单                                                  |
| 改   | `apps/server/tsconfig.json`                                                  | paths 增加 `@walnut-server/observability` 与 `/*`                   |
| 改   | `apps/server/eslint.config.ts`                                               | `TECH_BASE_LIBS` 增加 `observability`                               |
| 改   | `apps/server/libs/config/src/validation.ts`                                  | `METRICS_ENABLED` / `METRICS_TOKEN` 校验（启用时必须 >=32 字符）    |
| 改   | `apps/server/libs/config/src/modules/app.config.ts`                          | metrics 配置命名空间                                                |
| 新增 | apps/server/apps/api/src/app/metrics.composition.ts                          | raw Express `/internal/metrics` 挂载、Bearer 校验、404/405          |
| 改   | `apps/server/apps/api/src/main.ts`                                           | 调用 `mountMetricsRoute`（在 probes 之后）                          |
| 改   | `apps/server/apps/api/src/modules/techniques/tech.module.ts`                 | import observability 模块                                           |
| 改   | `apps/server/apps/api/src/modules/techniques/tech-core.module.ts`            | worker 也 import（metrics/bus 服务可用）                            |
| 改   | `apps/server/libs/system/src/logs/auth/shared/log.auth.shared.service.ts`    | 注入 Auth metrics；`recordAuth` 计 login attempts                   |
| 改   | `apps/server/libs/auth/src/modules/audit/auth-audit.service.ts`              | 注入 Auth metrics；会话/踢人/step-up/reuse 事件计数                 |
| 改   | `apps/server/libs/cache/src/service/authz.cache.ts`                          | 注入 Auth metrics；版本失配/快照命中计数                            |
| 改   | `apps/server/libs/auth/src/modules/client/client-policy.service.ts`          | 注入 Auth metrics；cache hit/miss/error                             |
| 改   | `apps/server/libs/auth/src/modules/jwt/access-payload.validator.ts`          | `deps.metrics` 可选；40120/40121/40122/40123 计数，scope 由调用方传 |
| 改   | `apps/server/libs/auth/src/modules/refresh/shared/refresh.shared.service.ts` | 40123/40124 计数；policy 读失败计数                                 |
| 新增 | `apps/server/libs/observability/src/metrics/__tests__/*.spec.ts`             | 计数、标签白名单                                                    |
| 新增 | `apps/server/apps/api/src/app/__tests__/*.spec.ts`                           | 端点鉴权/方法/header                                                |
| 改   | `deploy/nginx/conf.d/api.conf`                                               | `/internal/` 404（`^~` + 大小写 `~*` 兜底）                         |
| 改   | `deploy/post-verify.sh`                                                      | 公网 `/internal/metrics` 必须 404                                   |
| 改   | `deploy/post-verify.test.sh`                                                 | 覆盖 metrics 404 失败分支                                           |

### 7.2 R3-B1 事件总线

| 动作 | 文件                                                                                         | 改动                                                  |
| ---- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| 新增 | apps/server/libs/observability/src/event-bus/event-bus.types.ts                              | 信封/载荷/类型守卫                                    |
| 新增 | apps/server/libs/observability/src/event-bus/event-bus.service.ts                            | 发布/订阅、去重、重连、指标                           |
| 新增 | apps/server/libs/observability/src/event-bus/event-bus.module.ts                             | 模块装配                                              |
| 改   | `apps/server/libs/const/src/app/event.ts`                                                    | 事件名/载荷类型（与现有 `AUTH_SESSION_REVOKED` 对齐） |
| 改   | `apps/server/libs/auth/src/modules/session/session.service.ts`                               | `eventEmitter.emit` → `bus.emit`（本地 + 跨实例）     |
| 改   | `apps/server/libs/cache/src/service/authz.cache.ts`                                          | `eventEmitter.emit` → `bus.emit`；发布 av 事件        |
| 改   | `apps/server/apps/api/src/socket/socket.middleware.ts`                                       | `socket.data` 增加 `av` / `realm` / `ct`              |
| 改   | `apps/server/apps/api/src/socket/socket.d.ts` / `apps/server/apps/api/src/socket/types.d.ts` | `socket.data` 类型扩展                                |
| 新增 | apps/server/apps/api/src/socket/socket-reconcile.service.ts                                  | 60s reconcile；批量校验会话/av                        |
| 改   | `apps/server/apps/api/src/socket/socket.module.ts`                                           | provide reconcile service                             |
| 改   | `apps/server/apps/api/src/socket/socket-core.module.ts`                                      | 确认 worker 只加载 SocketService（无 reconcile）      |
| 改   | `apps/server/libs/auth/src/modules/client/client-policy.service.ts`                          | `invalidateAndPublish` + `invalidate` 保留            |
| 改   | `apps/server/apps/api/src/modules/auth/auth.controller.ts` 或新 controller                   | `POST /auth/client-policy/reload`（root/developer）   |
| 新增 | apps/server/apps/api/src/modules/auth/modules/oauth/shared/oauth-sse-bridge.service.ts       | SSE ready 事件 → GETDEL → 本地投递                    |
| 改   | `apps/server/apps/api/src/modules/auth/modules/oauth/github/github.controller.ts`            | 回调写 Redis 结果 + publish（成功/失败）              |
| 改   | `apps/server/apps/api/src/modules/auth/modules/oauth/gitee/gitee.controller.ts`              | 同上                                                  |
| 改   | `apps/server/apps/api/src/modules/auth/modules/google/google.controller.ts`                  | 同上（如走 SSE）                                      |
| 改   | `apps/server/libs/sse/src/sse.service.ts`                                                    | 增加按 hash 匹配本地频道的能力（或在 bridge 内遍历）  |
| 新增 | `apps/server/libs/observability/src/event-bus/__tests__/*.spec.ts`                           | 去重、自身跳过、未知版本、发布失败                    |
| 新增 | apps/server/apps/api/test/integration/auth/multi-instance.auth.int-spec.ts                   | 双实例踢人/策略重载/断线重连                          |

### 7.3 R3-B2 清理任务

| 动作 | 文件                                                                         | 改动                                                                                     |
| ---- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| 改   | `apps/server/libs/auth/src/modules/refresh/repo/refresh.pg.purge.service.ts` | 保留窗口 `AUTH_RT_RETENTION_DAYS`；指标                                                  |
| 改   | `apps/server/libs/auth/src/modules/refresh/repo/refresh.repo.service.ts`     | `findExpiredTokens` 加 `revoked=false` + 批量；新增 `countActiveGrouped` / `countLegacy` |
| 改   | `apps/server/libs/auth/src/modules/refresh/shared/refresh.shared.service.ts` | `revokeExpiredRefreshTokenForCronJob` 批处理 + 指标                                      |
| 新增 | apps/server/libs/auth/src/modules/session/session-orphan.purge.service.ts    | 孤儿会话清扫（dry-run/锁/指标）                                                          |
| 改   | `apps/server/libs/auth/src/modules/session/session-management.module.ts`     | provide/export purge service                                                             |
| 新增 | apps/server/libs/system/src/logs/auth/log.auth.purge.service.ts              | `sys_log_auth` 保留期（system 事务/批处理）                                              |
| 改   | `apps/server/libs/system/src/logs/auth/log.auth.module.ts`                   | provide purge service                                                                    |
| 新增 | apps/server/libs/auth/src/modules/client/client-policy.audit.service.ts      | 策略脏行只读体检                                                                         |
| 改   | `apps/server/libs/auth/src/modules/client/client.module.ts`                  | provide audit service                                                                    |
| 改   | `apps/server/libs/const/src/app/task.ts`                                     | 新增 cron 任务名                                                                         |
| 改   | `apps/server/libs/config/src/modules/app.config.ts`                          | `AUTH_RT_RETENTION_DAYS` / `AUTH_LOG_RETENTION_DAYS` / `AUTH_CLEANUP_DRY_RUN`            |
| 新增 | apps/server/apps/api/migrations/<下一个编号>-AuthR3Indexes.ts                | 可选部分索引 `auth_refresh_token (expired_at) WHERE revoked=false`（计数/清理）          |
| 新增 | `apps/server/libs/auth/src/modules/session/__tests__/*.spec.ts`              | 谓词/幂等/dry-run                                                                        |
| 新增 | apps/server/apps/api/test/integration/auth/auth-cleanup.pg.int-spec.ts       | 清理前后计数/并发/失败重试                                                               |

### 7.4 R3-B3 多副本前置

| 动作 | 文件                                                      | 改动                                                                                                        |
| ---- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| 改   | `apps/server/libs/security/src/cap/cap.service.ts`        | `AUTH_CAP_TOKEN_STORE`；onModuleInit 注入 Redis storage                                                     |
| 新增 | apps/server/libs/security/src/cap/cap.storage.ts          | cap.js storage hooks（Redis TTL 适配）                                                                      |
| 改   | `apps/server/libs/cache/src/service/appSettings.cache.ts` | `setAppSettings` publish；订阅端失效 memo                                                                   |
| 改   | `apps/admin/src/socket/index.ts`                          | 若选方案 A：`transports: ['websocket']`                                                                     |
| 改   | `deploy/nginx/conf.d/api.conf`                            | websocket `proxy_read_timeout` / `proxy_send_timeout`                                                       |
| 改   | `deploy/docker-compose.yml`                               | 多副本模板：`METRICS_*` / `AUTH_CAP_TOKEN_STORE` / `INSTANCE_ID` / `APP_INSTANCE_ROLE`；注释说明 api 副本数 |
| 改   | `apps/server/apps/worker/README.md`                       | 多副本归属与 bootstrap 契约                                                                                 |
| 改   | `apps/server/apps/api/src/main.ts`                        | 启动日志打印实例 id/role/channel/metrics                                                                    |
| 新增 | `apps/server/libs/security/src/cap/__tests__/*.spec.ts`   | token/challenge 存取/TTL/删除                                                                               |
| 改   | `apps/server/libs/config/src/modules/auth.config.ts`      | `capTokenStore` 配置（或 app.config）                                                                       |

### 7.5 R3-B4 runbook 与文档

| 动作 | 文件                                                               | 改动                                                     |
| ---- | ------------------------------------------------------------------ | -------------------------------------------------------- |
| 改   | 本文                                                               | runbook/演练结果回填，状态改为已完成                     |
| 改   | `apps/docs/src/zh-CN/content/backend/permissions/audit-metrics.md` | 把「没有 Prometheus 端点」改为端点/指标清单/抓取方式     |
| 改   | `apps/docs/src/zh-CN/content/backend/modules/security.md`          | CAP 单实例段落改为「file 默认 / redis 多副本」           |
| 改   | `apps/docs/src/zh-CN/content/backend/modules/system-data.md`       | appSettings memo 多实例边界改为「总线失效」              |
| 改   | `apps/docs/src/zh-CN/content/backend/permissions/token-session.md` | 补跨实例撤销/总线/清理任务段落                           |
| 改   | `apps/docs/src/zh-CN/content/roadmap/auth.md`                      | M3 状态与判据回写                                        |
| 改   | `apps/docs/src/zh-CN/content/plans/overnight-worklog.md`           | 追加 R3 执行留痕（模板见 §12）                           |
| 新增 | apps/docs/src/zh-CN/content/backend/permissions/operations.md      | 实施后把 §5.5 runbook 拆成独立页并登记侧边栏（本轮不做） |

### 7.6 环境变量清单

| 变量                                | 默认                                 | 说明                                    |
| ----------------------------------- | ------------------------------------ | --------------------------------------- |
| `METRICS_ENABLED`                   | `false`                              | 是否挂载 `/internal/metrics`            |
| `METRICS_TOKEN`                     | 无                                   | 启用时必填，>=32 字符；Bearer 校验      |
| `AUTH_EVENT_BUS_ENABLED`            | `true`                               | 关闭后退化为纯进程内事件（单实例/回滚） |
| `AUTH_EVENT_BUS_CHANNEL`            | `${APP_CACHE_PREFIX}_AUTH_EVENTS_V1` | 通道名；测试用独立 prefix               |
| `AUTH_EVENT_BUS_PUBLISH_TIMEOUT_MS` | `500`                                | 发布超时；超时只记失败，不阻塞          |
| `INSTANCE_ID`                       | `HOSTNAME` 或随机                    | 实例标识；日志/信封                     |
| `APP_INSTANCE_ROLE`                 | `api`                                | `api` / `worker`；仅用于日志与指标区分  |
| `AUTH_SOCKET_RECONCILE_INTERVAL_MS` | `60000`                              | reconcile 周期                          |
| `AUTH_RT_RETENTION_DAYS`            | `7`                                  | 过期 RT 物理保留窗口（>=1）             |
| `AUTH_LOG_RETENTION_DAYS`           | `180`                                | `sys_log_auth` 保留窗口（>=30）         |
| `AUTH_CLEANUP_DRY_RUN`              | `false`                              | 新清理任务首周建议 `true`               |
| `AUTH_CAP_TOKEN_STORE`              | `file`                               | `file` / `redis`；多副本必须 `redis`    |

环境变量加在 `apps/server/env-encrypted/` 模板（由密钥所有者执行）；CI 通过 `ENV_KEYS`
解密。不要把 token 写进仓库明文。

## 8. 测试矩阵

| 层             | 场景                                            | 文件（建议）                 | 断言                                                  |
| -------------- | ----------------------------------------------- | ---------------------------- | ----------------------------------------------------- |
| 单测           | 信封校验：合法/非法 JSON/未知 type/未知 v       | observability event-bus spec | 非法不 emit；计数正确                                 |
| 单测           | 自身消息跳过、重复 id 去重、TTL 过期后可再收    | 同上                         | 只 emit 一次；`duplicate` 计数                        |
| 单测           | publish 超时/异常                               | 同上                         | 本地 emit 仍发生；`publish_total{failure}` +1；不抛出 |
| 单测           | 重连回调                                        | 同上                         | `reconnects_total` +1；注册回调被调用                 |
| 单测           | socket reconcile：会话缺失/av 落后/Redis 读失败 | socket-reconcile spec        | 缺失与落后断开；读失败不断开                          |
| 单测           | 指标标签白名单                                  | auth.metrics spec            | 无 userId/jti/deviceId；label 集合固定                |
| 单测           | 清理谓词/批处理/dry-run/失败计数                | cleanup specs                | 见 §4.5                                               |
| 单测           | CAP Redis storage 适配                          | cap.storage spec             | store/get/delete/TTL；file 模式不受影响               |
| 集成 PG+Redis  | 登录成功/失败指标                               | auth metrics int-spec        | `login_attempts_total` label 正确                     |
| 集成 PG+Redis  | 40120/40121/40123/40124 指标                    | auth errors int-spec         | 对应 code +1                                          |
| 集成 PG+Redis  | RT 保留窗口/过期撤销批处理/监控更新             | auth-cleanup int-spec        | 只删窗口外；revoked 行可被监控消费                    |
| 集成 PG+Redis  | 孤儿会话清扫                                    | auth-cleanup int-spec        | 删孤儿、留新会话、dry-run 不删                        |
| 集成 PG+Redis  | `sys_log_auth` 保留期                           | auth-cleanup int-spec        | 只删窗口外；system 事务生效                           |
| 集成 PG+Redis  | 策略脏行只读体检                                | client-policy audit spec     | 报告计数；DB 行不变                                   |
| 双实例         | A 实例踢人，B 实例 socket 断开                  | multi-instance int-spec      | B 收到 disconnect；B 旧 AT 下一次请求 40101           |
| 双实例         | A 策略 reload，B 下一次登录用新策略             | multi-instance int-spec      | B 的 `AuthClientPolicyService` 缓存已失效             |
| 双实例         | 重复消息/乱序消息                               | multi-instance int-spec      | 不重复断；不抛错                                      |
| 双实例         | subscriber 断开后重连                           | multi-instance int-spec      | `bus_up` 恢复；reconcile 触发                         |
| 故障注入       | 发布端 Redis 命令异常                           | 单测 mock                    | 请求不失败；本地撤销生效                              |
| 故障注入       | Redis 整体不可用（staging）                     | 演练                         | readiness 503；认证 fail-closed；恢复后收敛           |
| 故障注入       | 清理任务锁被占用/上次未完成                     | 集成                         | 返回 `null`；下一 tick 重试                           |
| 端到端（可选） | 2 api + 1 worker compose smoke                  | staging                      | 登录/刷新/踢人/指标抓取全通                           |

**双实例测试 harness 说明**：

- 复用 `apps/server/apps/api/test/integration/helpers` 的隔离 PG/Redis 租约。
- 两个 `AppModule` 实例在同一进程内创建，分别 `listen` 到不同端口；`SOCKET_PORT` / `APP_PORT`
  需在创建每个实例前设置（ConfigModule 在各自模块初始化时读取），不能两个实例共享同一值。
- 进程级 `WORKER_STANDALONE=true` 在测试启动前置位，避免两个实例各起 cron；bootstrap 不执行。
- socket 客户端用 `socket.io-client` 连 B 实例；A 实例调用撤销 API；断言 B 收到 `force:quit` /
  disconnect。
- 如果同进程双实例受 `AppCapJS` 单例/端口冲突影响，退化为「两个 Node 子进程 + 共享 PG/Redis」
  的 harness；优先同进程，失败再升级。

**测试门禁**：

- 单测进 `pnpm -C apps/server test`；集成进 `test:integration`；双实例若耗时可控，进集成套件，
  否则独立 `test:multi-instance` 并在 prepush/CI 显式跑（不留在本地脚本）。
- 指标/清理/双实例的关键断言必须进 CI，不允许「只本地跑」。

## 9. 实施顺序

```text
R3-B0 观测地基
  ├─ 1. observability lib 骨架 + prom-client catalog + tsconfig/eslint 注册
  ├─ 2. metrics service / auth metrics / 标签白名单
  ├─ 3. /internal/metrics raw route + nginx 404 + post-verify
  ├─ 4. 登录/4012x/reuse/policy 指标接线
  └─ 5. 单测 + 集成 + 文档草稿

R3-B1 事件总线（B0 后）
  ├─ 6. 信封/类型守卫/去重/重连/指标
  ├─ 7. session/av 事件接线 + socket.data 扩展
  ├─ 8. socket reconcile + 指标
  ├─ 9. policy reload 端点 + appSettings 失效（可与 B3 合）
  ├─ 10. OAuth SSE 跨实例投递
  └─ 11. 双实例/故障注入测试

R3-B2 清理任务（B0 后，可与 B1 并行）
  ├─ 12. RT 保留窗口 + 过期撤销批处理
  ├─ 13. 孤儿会话 / legacy 报告 / policy 体检 / auth log 保留
  ├─ 14. dry-run + Redis 清理指标 + 测试
  └─ 15. 可选索引迁移

R3-B3 多副本前置（CAP 可与 B1 并行）
  ├─ 16. CAP Redis storage + 切换开关 + 测试
  ├─ 17. appSettings 跨实例失效（依赖 B1）
  ├─ 18. socket transports / nginx 超时 / 启动日志
  └─ 19. compose/worker README 多副本契约

R3-B4 收口
  ├─ 20. runbook + 告警规则 + 演练
  ├─ 21. 文档回写（audit-metrics/security/system-data/token-session/roadmap）
  └─ 22. overnight-worklog 留痕 + 全量门禁
```

## 10. 验收判据

| 判据         | 验收方式                  | 通过标准                                                                                            |
| ------------ | ------------------------- | --------------------------------------------------------------------------------------------------- |
| 跨实例踢人   | 双实例集成 + staging 演练 | A 踢人后 B 的 socket ≤1s 断开（p95）；B 旧 AT 下一次请求 40101；总线不可用时 ≤60s 由 reconcile 断开 |
| 策略变更传播 | 双实例集成                | A reload 后 B 下一次登录/刷新在 2s 内使用新策略；无总线时 ≤60s TTL                                  |
| 消息健壮性   | 单测/集成                 | 重复、乱序、未知 type/v、非法 JSON 均不抛错；计数可见                                               |
| 总线降级     | 故障注入                  | publish 超时不阻塞请求；本地撤销仍生效；`bus_up=0` 告警                                             |
| 指标端点     | curl + 单测               | 正确 token 200；缺失/错误 token 401；公网 nginx 404；`Cache-Control: no-store`                      |
| 指标内容     | 抓取断言                  | 清单中指标全部出现；无 userId/jti/deviceId 标签；label 值在枚举内                                   |
| 清理幂等     | 集成                      | 连续执行第二次删除 0 行；并发执行一次成功一次跳过；失败重试成功                                     |
| 清理保留     | 集成                      | RT 1 小时前过期保留、8 天前删除；auth log 179 天保留、200 天删除；dry-run 不删                      |
| legacy/孤儿  | 集成 + 指标               | 孤儿会话被删；legacy 计数可查；不清空合法会话                                                       |
| 多副本前置   | staging                   | CAP 双副本互认；setting 变更跨实例生效；websocket 长连接不被 60s 掐断                               |
| 回滚         | 演练                      | 关总线/关指标/关清理/CAP 切 file 均可恢复；不丢已提交数据                                           |
| 文档         | 门禁                      | `lint:docs-refs` / `lint:doc-ts` / `build:docs` 绿；无「没有指标端点/单实例」过期表述               |
| 全量门禁     | CI/prepush                | `pnpm lint` / `types:check` / `test` / `test:integration` / `prepush` 绿                            |

**不把「用例数/指标条数/包数」写进验收**：这些数会腐烂；以「清单中的指标全部出现」
「测试矩阵中的场景全部通过」为判据。

## 11. 风险与回滚

| 风险                           | 影响                             | 缓解                                                                | 回滚                                                  |
| ------------------------------ | -------------------------------- | ------------------------------------------------------------------- | ----------------------------------------------------- |
| 总线消息重复/自回环            | socket 双踢、指标虚高            | `instanceId` 跳过自身 + 消息 id 去重；断开幂等                      | `AUTH_EVENT_BUS_ENABLED=false`（退化为进程内）        |
| 总线消息洪泛/大消息            | Redis/进程压力                   | 只发低频事件；4KB 上限；不把心跳/权限校验放上总线                   | 关闭总线；按 type 限流                                |
| 总线通道版本不一致（滚动发布） | 新实例收不到旧消息/反之          | 信封 `v`；破坏性变更换 channel 后缀 + 双发一版；未知版本只计数      | 回滚到旧 channel                                      |
| 指标端点泄露                   | 侦察面/指纹                      | Bearer token + nginx 404 + 内网抓取；token 不进日志                 | `METRICS_ENABLED=false` + 删 nginx 配置               |
| 指标基数爆炸                   | Prometheus 内存/查询变慢         | 标签白名单 + 单测断言；禁止 userId/jti/deviceId                     | 删标签/降级为日志                                     |
| 清理误删                       | 数据不可恢复                     | 保留窗口 + dry-run 首周 + 批处理 + 备份/PITR；`sys_log_auth` 先报告 | `AUTH_CLEANUP_DRY_RUN=true` / 停任务；已删数据靠 PITR |
| RT purge 与监控更新竞态        | 在线态长期错误                   | 7 天保留窗口；revoke 查询加 `revoked=false` + 批处理                | 调大保留窗口                                          |
| legacy 回填风险                | 解密敏感数据、批量写             | 本批不回填，只报告；自然过期                                        | 不启用回填                                            |
| CAP Redis 切换失败             | 登录 CAP 校验失败（40116/40117） | 默认 file；多副本显式 redis；staging 先验                           | `AUTH_CAP_TOKEN_STORE=file` + 重启                    |
| appSettings 失效风暴           | 每次 setting 写触发全实例清 memo | 低频写；事件只带 keys；可合并                                       | 关总线，回落 60s/下次写                               |
| socket transports 改动回归     | 老客户端/代理不兼容              | 先 staging；保留 polling 回退开关                                   | 恢复默认 transports                                   |
| 多副本 bootstrap 重复          | 启动期压力/重复轮换              | `WORKER_STANDALONE=true` + 单 worker；rotate 已幂等                 | 回到单副本                                            |
| 时钟偏差导致 lag 误报          | 告警噪声                         | lag 负值截 0；NTP；阈值放宽                                         | 调阈值/忽略 lag 告警                                  |

## 12. 留痕模板

实施批次完成后，按 [夜间任务留痕](./overnight-worklog.md) 的格式追加：

```text
## YYYY-MM-DD · Auth R3 <批次名>

### 范围与前置
- 输入：本计划 §X；基线：<commit>；工作区状态：<clean/dirty>
- 口径：不改表结构 / 不改契约 / <本批边界>

### 阶段表
| 阶段 | 内容 | 执行 | 状态 | commit |
| --- | --- | --- | --- | --- |
| A | <子任务> | Agent/主对话 | 待开始/进行中/已完成/阻塞/已回滚 | <sha> |

### 时间线
| 时间 | 事件 |
| --- | --- |
| HH:mm | <开始/完成/异常/回滚> |

### 决策记录
1. <本批实际拍板与理由；与计划的偏差要写明>

### 遗留登记
| ID | 来源 | 级别 | ROI | 处理 | 说明 |
| --- | --- | --- | --- | --- | --- |
| R3-W-01 | <批次> | P1/P2 | 高/中/低 | 本轮做/下轮/登记不实施 | <原因与触发条件> |

### 门禁记录
- 单测：<文件/用例数>；集成：<文件/用例数>；双实例：<结果>
- `pnpm lint` / `types:check` / `build` / `prepush`：<通过/失败段>
- 文档：`lint:docs-refs` / `lint:doc-ts` / `build:docs`：<结果>
- 演练：<演练名 + 期望/实际/耗时/回滚>
```

## 13. 拍板项

| 编号 | 决策               | 推荐                                                           | 备选                                     | 影响                                            |
| ---- | ------------------ | -------------------------------------------------------------- | ---------------------------------------- | ----------------------------------------------- |
| D1   | 事件总线选型       | **Redis pub/sub + reconcile 兜底**                             | Redis Streams / Bull / socket.io adapter | 决定是否需要事件持久化与 ack；推荐方案最轻      |
| D2   | 指标实现           | **`prom-client` 独立 Registry**                                | OTel SDK + Prometheus exporter           | 依赖数量/启动开销；OTel 可后续桥接              |
| D3   | 指标端点鉴权       | **Bearer token + nginx 404**                                   | IP allowlist / mTLS / sidecar            | 运维复杂度与泄露面                              |
| D4   | 清理保留窗口       | **RT 7 天、`sys_log_auth` 180 天**                             | 更短/更长（合规要求）                    | 误删风险与存储成本；需所有者确认                |
| D5   | 多副本 socket 路由 | **websocket-only（方案 A+B）**                                 | nginx sticky / Redis adapter             | 客户端改动 vs 运维改动；adapter 是后续可选项    |
| D6   | CAP 存储切换       | **file 默认、redis 多副本显式开启**                            | 直接默认 redis                           | 兼容性/回滚成本；推荐渐进                       |
| D7   | OAuth SSE 跨实例   | **Redis 30s 结果键 + GETDEL**                                  | sticky 路由 / 接受单实例限制             | 令牌短暂落 Redis 的安全评审；或牺牲多副本 OAuth |
| D8   | 策略重载端点       | **本轮加 `POST /auth/client-policy/reload`（root/developer）** | 等 R2 CRUD                               | 过渡 API 的权限/覆盖门禁成本；没有它只能等 60s  |
| D9   | 新 lib 归属        | **新建 tech-base `observability` lib（metrics + event-bus）**  | 塞进 `libs/cache` / `libs/sse`           | 注册成本 vs 职责混杂；推荐独立 lib              |

## 14. 关联与遗留映射

- 路线图 R3 三项（事件总线/指标/清理任务）分别落在 §2 / §3 / §4；「安全运营 runbook」
  落在 §7 与 §11。
- 留痕 W-31（多实例 socket 事件仅进程内、SSE 撤销映射、policy 60s 缓存跨实例）由
  §2 与 §5 收口；W-27 的「会话列表含过期行」在基线已修，本文只保留 legacy/孤儿部分。
- W-26（策略 CRUD/env 兜底）仍属 R2；本文只提供失效通道与 reload 过渡端点。
- W-30（用例名含批次编号）不影响本文；实施时测试命名按行为而非批次号。
- 文档侧边栏：按本次任务约束**不修改** `.vitepress/config/zh.ts`；本文暂不可从侧边栏导航，
  实施批 R3-B4 再登记（或由所有者决定是否提前加）。
  （2026-12-16 注：历史约束记录；本文现已登记侧边栏，此句不再代表现状。）

## 15. 参考

- [Auth 路线图](../roadmap/auth.md)
- [后端多端认证与权限升级计划](./auth-multi-client-upgrade-plan.md)
- [认证与权限复审（2026-12-11 快照）](../review/backend/auth-audit-2026-12-11.md)
- [夜间任务留痕](./overnight-worklog.md)
- [Token 与会话](../backend/permissions/token-session.md)
- [审计与指标](../backend/permissions/audit-metrics.md)
- [设备与请求安全](../backend/permissions/request-security.md)
- [数据域与 techniques](../backend/modules/system-data.md)
- [ADR 0025：定时任务单实例锁与 bootstrap 归属](../adr/0025-cron-single-instance-lock-and-bootstrap-ownership.md)
- [ADR 0022：后端 lib 分层与组合根](../adr/0022-backend-lib-layering-and-composition-roots.md)

## B0 实施记录

> 实施日期：2026-12-12 ｜ 范围：仅 §6 的 R3-B0（观测地基），**不做** B1 事件总线 / B2 清理任务 / B3 多副本前置 / B4 runbook 定稿。
> 工作区状态：dirty（R1 批次 3、R2 批次 B、小程序 Batch B 在途；本批未触碰其文件）。

### 范围与前置

- 输入：本计划 §3（指标）、§6（R3-B0 行）、§7.1（文件级改动）。
- 口径：不新增表 / 不改契约 / 不改 admin 与 miniapp / 不实现事件总线与清理；`prom-client` 是唯一新增依赖（走 catalog）。
- 未做（显式登记）：`walnut_auth_sessions_active` 只定义 Gauge 与 `setActiveSessions()` 接口，**尚未接 api 侧 60s 采集**（属可选指标；需要 api-only 的周期任务，放到 B2 清理批次一起做更省一条常驻定时器）。

### 阶段表

| 阶段 | 内容                                                                                                                     | 执行  | 状态   | commit |
| ---- | ------------------------------------------------------------------------------------------------------------------------ | ----- | ------ | ------ |
| A    | `prom-client` catalog + 依赖；`libs/observability` 骨架（Registry / 默认指标 / Auth 指标 / 标签白名单 / `@Global` 模块） | Agent | 已完成 | 未提交 |
| B    | `METRICS_ENABLED` / `METRICS_TOKEN` env 校验 + `app.metrics` 命名空间 + 启动闸                                           | Agent | 已完成 | 未提交 |
| C    | `/internal/metrics` raw Express 路由：Bearer 鉴权（SHA-256 + timingSafeEqual）、404/401/405/500、no-store                | Agent | 已完成 | 未提交 |
| D    | 指标接线：登录成功/失败、40120-40124、RT reuse、authzVersion 失配、policy 缓存                                           | Agent | 已完成 | 未提交 |
| E    | nginx `/internal/` 404（`^~` + `~*` 兜底）+ post-verify 硬条件 + 行为测试                                                | Agent | 已完成 | 未提交 |
| F    | 文档（audit-metrics §4.3.2 采集说明 / 标签规则 / scrape 示例）+ 本记录                                                   | Agent | 已完成 | 未提交 |

### 文件清单（R3-B0）

**新增**

- `apps/server/libs/observability/src/index.ts`
- `apps/server/libs/observability/src/observability.module.ts`
- `apps/server/libs/observability/src/metrics/metrics.const.ts`
- `apps/server/libs/observability/src/metrics/metrics.service.ts`
- `apps/server/libs/observability/src/metrics/auth.metrics.ts`
- `apps/server/libs/observability/src/metrics/__tests__/auth.metrics.spec.ts`
- `apps/server/apps/api/src/app/metrics.composition.ts`
- `apps/server/apps/api/src/app/__tests__/metrics.composition.spec.ts`
- `apps/server/apps/api/test/integration/auth/auth.metrics.pg.int-spec.ts`
- `apps/server/libs/config/src/utils/metrics.ts`
- `apps/server/libs/config/src/__tests__/metrics.spec.ts`

**修改**

- `pnpm-workspace.yaml`（catalog `prom-client: 15.1.3`）、`apps/server/package.json`
- `apps/server/tsconfig.json`（`@walnut-server/observability` 路径）
- `apps/server/eslint.config.ts`（`TECH_BASE_LIBS` 增加 `observability`）
- `apps/server/libs/config/src/validation.ts`、`libs/config/src/modules/app.config.ts`
- `apps/server/apps/api/src/main.ts`（挂载 + 启动日志，不打印 token）
- `apps/server/apps/api/src/modules/techniques/tech.module.ts`、`tech-core.module.ts`
- `apps/server/libs/system/src/logs/auth/shared/log.auth.shared.service.ts`（登录指标；同请求去重）
- `apps/server/libs/auth/src/modules/client/client-policy.service.ts`（policy 缓存 hit/miss/error）
- `apps/server/libs/cache/src/service/authz.cache.ts`（authzVersion 失配，`source` 由调用方传）
- `apps/server/libs/auth/src/modules/jwt/access-payload.validator.ts` + `jwt-access.strategy.ts`（40120-40123，scope=http）
- `apps/server/apps/api/src/socket/socket.middleware.ts`（scope=ws）
- `apps/server/apps/api/src/modules/app/monitor/user/user.controller.ts`（scope=http）
- `apps/server/libs/auth/src/modules/refresh/shared/refresh.shared.service.ts`（40123/40124 + RT reuse）
- `apps/server/apps/api/test/api/helpers/create-api-app.ts`（测试 app 与 main.ts 同形挂载）
- `deploy/nginx/conf.d/api.conf`、`deploy/post-verify.sh`、`deploy/post-verify.test.sh`
- `tooling/scripts/src/ci/__tests__/check-nginx-headers.test.ts`（`/internal/` 挡板 lint）
- `apps/docs/src/zh-CN/content/backend/permissions/audit-metrics.md`

### 决策记录

1. **4012x 的 Prometheus 计数落在抛出点，不落在异常过滤器**：R1-B1 的 `[AuthMetrics]` 行与进程内计数留在过滤器（日志口径不变）；Prometheus 计数在 `validateAccessPayload` / refresh 链只加一次，避免双计。
2. **登录尝试按请求去重**：`recordAuth` 可能被 auth guard（失败）与 AuthLog interceptor（tap error）各调一次；指标用 `WeakSet<request>` 每请求只计一次，审计写库行为不变。
3. **指标端点默认关闭 + 双层 fail-closed**：启动期 `assertMetricsEnv`（缺失/过短 token 直接启动失败）+ 运行期 `mountMetricsRoute` 不挂载；不留「启用但裸奔」的中间态。
4. **路由挂在 `app.init()` 之前**：与 `/health/*` 探针同一时机；集成测试 helper 也按生产同形挂载，避免「单测过了、真实 HTTP 404」。
5. **`@Global` ObservabilityModule 由 `AppTechModule` / `AppTechCoreModule` 各引一次**：api 与 worker 都要能注入指标；worker 不开 HTTP 端点，只复用 Registry 供 B1/B2。
6. **不引入 OTel / APM**：`prom-client` 独立 Registry，后续需要链路追踪时用 OTel exporter 桥接。

### 门禁记录

- 单测（本批新增/扩展）：`auth.metrics.spec.ts`（8）、`metrics.composition.spec.ts`（8）、`metrics.spec.ts`（17）、`log.auth.shared.service.spec.ts`（8）、`authz.cache.spec.ts`（11）、`client-policy.service.spec.ts`（新增 2）、`jwt-access.strategy.spec.ts`（新增 2）、`refresh.reuse.spec.ts`（新增 2）—— 目标文件全绿。
- 集成（真实 HTTP + PG + Redis）：`auth.metrics.pg.int-spec.ts` 5 用例全绿（401/405/200、Prometheus 文本、登录成功计数、真实 40120 计数、标签不含敏感值）。
- 部署脚本：`bash deploy/post-verify.test.sh` 16 用例全绿（含新增「公网指标探针 200 → 失败」）。
- 工具链：`check-nginx-headers.test.ts` 31 用例全绿（含 `/internal/` 挡板 lint）。
- 待跑/回填：`pnpm -C apps/server types:check`、`pnpm lint`、`pnpm walnut format:check`、`lint:docs-refs` / `lint:doc-ts` / `build:docs` 的最终结果见本轮交付回复。

### Review P1 修复（2026-12-12）

> 来源：R3-B0 独立 Review 的 2 条 P1（OAuth 业务失败计成 success、地理查询失败丢登录样本）与
> 顺手修的 1 条 P2（policy cache 读表异常同时计 error + miss）。只改指标 / 审计旁路，不改登录
> 成功与失败的判定、不新增表、不改契约。

| 问题                                | 根因                                                                                                   | 修复                                                                                                                                                                                                                                               |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OAuth 业务失败计 `result="success"` | 回调在 handler 内 catch 业务失败、仍返回 200 HTML；interceptor 的 `tap.next` 只看 handler 是否正常返回 | 回调 catch 调 `SysLogAuthSharedService.markAuthLogFailure(req, errMsg)` 写请求级失败标记（WeakMap）；`recordAuth` 读到标记后把 `success=true` 翻成 failure，指标与审计同步纠正。handler 内已显式采集失败风控，标记命中时 `recordAuth` 不再重复采集 |
| 地理查询失败丢登录样本              | `recordAuth` 先 `await getLocationFromBaidu` 再计指标；AK 缺失 / 百度异常抛 50302 时指标与审计都不执行 | 指标移到地理查询之前（clientType 解析本就是同步的）；`getLocationFromBaidu` 包 try/catch，失败只 warn 并落 `location=null`，不阻断审计与失败风控                                                                                                   |
| policy cache 单次 lookup 两条样本   | `resolve` 先计 `miss`，`loadRows` 读表异常再计 `error`                                                 | `loadRows` 返回内部 `readFailed` 信号；`resolve` 只在读表成功时计 `miss`，异常时只有 `error`（一次 lookup 恰好一条样本）                                                                                                                           |

**改动文件**：

- `apps/server/libs/system/src/logs/auth/shared/log.auth.shared.service.ts`（失败标记 + 指标前置 + geo 旁路）
- `apps/server/apps/api/src/modules/auth/modules/oauth/github/github.controller.ts`、`.../gitee/gitee.controller.ts`（catch 打失败标记；注入既有 `SysLogAuthSharedModule` 的导出服务）
- `apps/server/libs/auth/src/modules/client/client-policy.service.ts`（`resolveWithSourcesInternal` 内部信号）

**测试（先红后绿）**：

- `log.auth.shared.service.spec.ts`：请求级失败标记把后到的 success 记成 failure（审计 `success=false`、msg 取标记原因）；geo 抛 50302 时成功 / 失败登录指标照常各 +1，审计 `location=null`，失败风控照常收集。
- `github.controller.spec.ts` / `gitee.controller.spec.ts`：token 生成抛错 → 回调 catch → interceptor 随后按 success 记一次，指标仍为 `result="failure"`（method `github` / `gitee`）。
- `client-policy.service.spec.ts`：读表异常时 `walnut_auth_policy_cache_total` 恰好一条 `error` 样本，不同时出现 `miss`。
- 定向复跑：6 个 spec / 70 用例全绿（4 个目标 spec + 2 个 metrics spec）；`repo-global.drift.spec.ts` 6 用例全绿；改动文件 ESLint 与 oxfmt 绿。
- 类型：本批文件无类型错误；独立复验时全仓 `types:check` 仍受两个并行在途文件影响（临时 `vitest.config.broadprobe2.ts`、`device.service.spec.ts` 的 mock 类型），不归因本批。
- 文档门禁：`lint:docs-refs` / `lint:doc-ts` / `lint:doc-budget` 绿；`pnpm walnut build:docs` 的 VitePress 构建与 sitemap 成功（死链校验通过），末尾 `vite-plugin-pagefind` 调 `npx pagefind` 时因本机把 runner 解析到不存在的安装路径失败 —— 属工具链 / 环境问题，不是文档死链。**2026-12-14 已修**：`indexingCommand` 直接调 workspace 内 pagefind CLI，本地 `build:docs` exit 0（298 pages）。
- 集成 `auth.metrics.pg.int-spec.ts`：独立复验时 PG/Redis 可用，真实 HTTP + PG + Redis **5/5 通过**（401/405/200、文本、登录计数、真实 40120、无敏感标签）。

### 遗留登记

| ID         | 来源 | 级别 | ROI | 处理       | 说明                                                                             |
| ---------- | ---- | ---- | --- | ---------- | -------------------------------------------------------------------------------- |
| R3-B0-W-01 | B0   | P2   | 中  | 下轮（B2） | `walnut_auth_sessions_active` 的 60s 采集未接；Gauge 与接口已就绪                |
| R3-B0-W-02 | B0   | P2   | 中  | 下轮（B1） | 事件总线 / reconcile / 清理指标名未定义（B1/B2 的指标契约按 §3.2 续写）          |
| R3-B0-W-03 | B0   | P3   | 低  | 登记       | `METRICS_*` 尚未写入 `apps/server/env-encrypted/` 模板（密文由密钥所有者重加密） |

## R3-B2 实施记录

> 日期：2026-12-13。范围：§4 清理任务 + §3.2 的清理指标 + §5.5.5 runbook。
> 前置：R3-B0（指标命名 / Registry / `/internal/metrics`）。不实现 R3-B1 事件总线。

### 交付

- **RT 保留窗口**：`AuthRefreshTokenPgPurgeService` 判据改为
  `expired_at < now() - AUTH_RT_RETENTION_DAYS`（默认 7 天），批 5000、单 tick 最多 20 批，
  `SKIP LOCKED`；不再立即回收过期行，消除「物理删除抢在过期撤销 + 监控更新之前」的竞态。
- **过期撤销批处理**：`AuthRefreshRepositoryService.revokeExpiredTokensBatch`（单语句
  `UPDATE ... WHERE id IN (SELECT ... LIMIT 1000 FOR UPDATE SKIP LOCKED)`）；shared service
  循环到不足一批 / 20 批上限，只动 `revoked=false`，返回 `id/userId/deviceId/sessionId`。
- **新增任务**：`purgeOrphanAuthSessions`（04:10，无 RT 行且 `createdAt` >1 小时的
  `AUTH:SESSIONS:*`；先读后删）、`reportLegacyRtRows`（04:20，只读计数）、
  `purgeAuthLogs`（04:30，system 事务 + 批 5000）、`auditClientPolicyRows`（04:40，只读）。
- **运行器**：`AppTechCacheCleanupTaskRunnerService`（`libs/cache`）统一锁 / 计时 /
  连续失败计数 / `AUTH:CLEANUP:<job>` 记录（裸键，TTL 30 天）；`useLock=false` 供已有外层锁
  的任务复用。失败不抛出，`failed` + `consecutiveFailures` 暴露，下一 tick 重试。
- **指标**：新增 5 个 `walnut_auth_cleanup_*` Gauge（`cleanup_job` 标签，固定任务集；2026-12-17 复审修复由 `job` 改名以避免与抓取侧保留标签冲突）；另新增 `walnut_auth_worker_heartbeat_timestamp_seconds{worker_instance, role}`（worker 每实例写 Redis 心跳键，TTL 45s；api `/internal/metrics` scrape 前扫描导出，缺失 / 陈旧逐 series 告警）。worker 写 Redis、api `/internal/metrics` 的 `beforeRender` 读回并 set Gauge。
- **PG RETURNING 形状归一**：`extractPgReturningRows`（`libs/utils`）修正
  `DataSource.query` 返回 `[rows, rowCount]` 时 `.length` 恒为 2 的误报。
- **配置**：`AUTH_RT_RETENTION_DAYS` / `AUTH_LOG_RETENTION_DAYS` / `AUTH_CLEANUP_DRY_RUN`
  的纯函数解析在 `libs/const/src/app/cleanup.ts`（K6 在途期间不改 `libs/config`；后续可
  以本文件为默认值来源接入 `app.config.ts`）。`turbo.json` 已声明这三个 env。
- **runbook**：§5.5.5 已回写任务表、窗口、`AUTH:CLEANUP:*` 记录形状、dry-run 范围与
  RLS / 锁 / 恢复步骤。

### 决策

1. RT purge 与过期撤销沿用既有 `cronLock`（锁键名不变，滚动升级期间新旧实例互斥）；
   新增任务由 runner 直接抢锁。锁被占返回 `null`，不写指标、不伪装成 0 行。
2. dry-run 只对新增清理任务生效（孤儿 / 日志）；RT purge 与过期撤销沿用既有行为
   （§4.2 口径）。只读任务始终只报告。
3. 孤儿会话清扫先读完「年龄 + RT 存在性」再统一 UNLINK；`createdAt` 缺失 / 键形不符
   保守跳过。RT 存在性按 uuid 比较（sid 32-hex ↔ uuid 连字符）。
4. legacy 行不自动回填（刷新链已回填 + 绝对 TTL 自然淘汰）；策略脏行不自动修复
   （哪一行为权威需要业务决策）。
5. `sys_log_auth` 删除必须走 `runInWalnutSystemTransaction`；测试用真实 PG 证明池级
   DELETE 会被 RLS 过滤成 0 行。
6. 清理动作不写 `sys_log_auth`（登录审计），只写 `[CleanupTaskLog]` 与指标。

### 验证（2026-12-13）

- `pnpm -C apps/server test`：全量单测 290 文件 / 2571 通过（含本批新增/扩展 10 文件 54 用例）。
- `pnpm exec vitest run --config apps/api/vitest.config.integration.ts`（真实 PG + Redis）：
  `auth-cleanup.pg.int-spec.ts` 10/10、`pg.purge.int-spec.ts` 2/2、
  `auth.refresh-token.pg.int-spec.ts` 9/9。
  覆盖：保留窗口边界、两次执行幂等、锁互斥（并发一次执行一次 null）、失败计数 +1/成功归零、
  dry-run 0 写、RLS system 事务、策略脏行只读、指标读回；未执行 FLUSHDB/FLUSHALL。
- `pnpm -C apps/server types:check` 通过；本批改动文件 ESLint / oxfmt 通过
  （全仓 lint 的告警来自并行在途的 K6 文件，不归因本批）。
- 文档门禁：`lint:docs-refs` / `lint:doc-ts` / `lint:doc-budget` 通过；`pnpm walnut build:docs`
  的 VitePress 构建（含死链校验）成功，末尾 `vite-plugin-pagefind` 调 `npx pagefind` 时因本机
  runner 解析不到安装路径失败 —— 与 B0 记录的既有环境问题相同，不是文档死链。
  **2026-12-14 已修**：`indexingCommand` 直接调 workspace 内 pagefind CLI，本地 `build:docs` exit 0。

### 遗留

| ID         | 级别 | 处理                     | 说明                                                                                                                                                                                                                                            |
| ---------- | ---- | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R3-B2-W-01 | P3   | 登记                     | 三个 env 未写入 `env-encrypted` 模板（密文由密钥所有者重加密）                                                                                                                                                                                  |
| R3-B2-W-02 | P3   | 登记                     | `walnut_auth_sessions_active` 的 60s 采集仍未接（B0-W-01，非本批范围）                                                                                                                                                                          |
| R3-B2-W-03 | P3   | **已完成（2026-12-19）** | 新增日期型结构迁移 `20261219-RefreshTokenActiveExpiredIndex.ts` 建 `idx_rt_active_expired (expired_at) WHERE revoked=false`；历史 34 个迁移未改；隔离库迁移 / 回滚 / EXPLAIN 验证通过。见 [台账](./auth-module-audit-2026-12-15-ledger.md) §9.3 |
| R3-B2-W-04 | P3   | B4                       | `audit-metrics.md` / `token-session.md` 的操作页拆分与指标文档回写在 B4                                                                                                                                                                         |

## R3-B1 实施记录

> 日期：2026-12-13。范围：§2 跨实例事件总线 + §2.5 socket reconcile + §2.6 OAuth SSE 跨实例投递 +
> §3.2 的总线 / reconcile 指标。前置：R3-B0（Registry / 指标命名）。不实现 B3 的 CAP / appSettings / socket transports。

### 交付

- **事件总线**：`libs/observability/src/event-bus/`（types / config / service / module）+
  `AuthEventBusService` 进 `ObservabilityModule`（@Global）。单通道
  `${APP_CACHE_PREFIX}_AUTH_EVENTS_V1`（可被 `AUTH_EVENT_BUS_CHANNEL` 覆盖），信封
  `{ v: 1, id, type, at, instanceId, payload }`；publisher / subscriber 两条独立 Redis 连接
  （订阅连接不复用普通 client；也避免 cache ↔ observability 的模块环）。
- **发布 / 订阅接线**：`AuthSessionService`（revokeSession / revokeSessionByClientType）、
  `AppTechCacheAuthzService.bumpVersion`、`AuthClientPolicyService.invalidateAndPublish`
  （R2 管理面 update / updateStatus after-commit 调用）统一走 `bus.emit`：先本地
  `EventEmitter2`，再 fire-and-forget publish。未注入 bus 时回落原 `eventEmitter`（旧单测 /
  无观测组合语义不变）；`AUTH_EVENT_BUS_ENABLED=false` 退化为纯进程内事件。
- **订阅端**：解析失败（非法 JSON / 未知 v / 未知 type）只计数 + 按类型限频 warn；跳过自身
  `instanceId`；`Map<id, expiry>` 去重（60s / 10k 上限）；收到后转成既有本地事件名
  （`event.auth.session.revoked` 等），socket / policy 监听器零改动。
- **socket reconcile**：`apps/api/src/socket/socket-reconcile.service.ts`（api-only，`SocketModule` 装配）。
  默认 60s 扫描本进程 namespace，50 个一批并发；用握手写入的 `socket.data.av / realm / ct`
  与 `AUTH:SESSIONS:*` / `AUTH:USER:VERSION` 比较，缺失 / 落后先 `FORCE_QUIT` 再 `disconnect(true)`；
  读失败只记 `error` 不断开。总线重连成功后额外触发一次。
  `AuthSessionService.getAuthSessionState()` 区分 `present / missing / error`（不把 Redis 故障伪装成 missing）。
- **OAuth SSE 跨实例**：`OAuthSseBridgeService` + `AppTechSseService.sendToClientByHash` +
  `hashSseClientId`。回调（github / gitee，成功与失败分支）先本地投递，再写
  `AUTH:OAUTH:SSE:<sha256(clientId) 前 32 hex>`（TTL 30s）并广播 `{ channelHash }`；
  各实例 `GETDEL` 后按 hash 匹配本地频道。总线不携带 AT / sessionKey。
- **指标**：新增 `walnut_auth_event_bus_up` / `_publish_total{type,result}` /
  `_receive_total{type,result}` / `_lag_seconds{type}` / `_reconnects_total`、
  `walnut_auth_socket_reconcile_total{reason}` / `_last_success_timestamp_seconds`；
  `type` 与 `reason` 均走固定枚举（非法值归一 `unknown`），标签白名单同步扩展。

### 事件与载荷

| type                         | 载荷                                | 发布点                                                           | 订阅点                                                |
| ---------------------------- | ----------------------------------- | ---------------------------------------------------------------- | ----------------------------------------------------- |
| `auth.session.revoked`       | `{ userId, deviceId?, sessionId? }` | `AuthSessionService.revokeSession` / `revokeSessionByClientType` | `SocketService.kickUserSockets`                       |
| `auth.authz.version.bumped`  | `{ userId, version }`               | `AppTechCacheAuthzService.bumpVersion`（after-commit）           | `SocketService` 按 userId 断开                        |
| `auth.client_policy.changed` | `{ clientType? }`（缺省 = 全部端）  | `AuthClientPolicyService.invalidateAndPublish`                   | `AuthClientPolicyService` 清 60s Map                  |
| `auth.oauth.sse.ready`       | `{ channelHash }`                   | `OAuthSseBridgeService.publishResult`                            | `OAuthSseBridgeService` GETDEL + 本地投递             |
| `app.setting.changed`        | `{ keys }`                          | **未发布**（B3 接线）                                            | 预留（B3 调 `invalidateMemoForExternalCacheRemoval`） |

### 决策

1. **总线服务自建 Redis 连接**，不复用 `AppTechRedisService`：SUBSCRIBE 模式占用连接；且
   `cache` 已依赖 `observability`，反向 import cache 会形成模块环。
2. **不新增 `POST /auth/client-policy/reload`**：R2 批次 A 已有完整策略 CRUD（update /
   updateStatus）；跨实例失效直接接在 after-commit 的 `invalidateAndPublish`，过渡 reload
   端点的需求已被 CRUD 覆盖。
3. **`app.setting.changed` 只定义不发布**：属 B3 批次（依赖本批总线），避免把 appSettings
   写路径改动混进 B1。
4. **reconcile 只 api 装配**（`SocketModule`）；worker 走 `SocketCoreModule`，没有 namespace，
   不注册常驻定时器。读失败不踢人：Redis 故障时 HTTP 已 fail-closed，socket 全断会让故障
   面扩大。
5. **OAuth SSE 结果键 30s / GETDEL**：与计划 §2.6 一致，但补两条硬约束：控制器先本地
   投递、总线用 **`publishToPeers`（不本地 emit）**；订阅端**只有 `hasClientByHash()`
   为真才 GETDEL**（无本地频道的实例不消费一次性载荷，见下节 Review 修复）。
   github / gitee 是当前仅有的 SSE 提供方（Google 不走 SSE）。
6. **总线默认开启**：`AUTH_EVENT_BUS_ENABLED=false` 是回滚开关；关闭时本地事件仍生效，
   HTTP / socket 的单实例语义不变。

### Review 修复：OAuth SSE 非持有者不再消费结果键（2026-12-13）

- **现象**：双实例用例偶发 `busSeen=true, keyLeft=null, received=[]`（B 收到了广播，但
  B 的 SSE 频道没收到 payload）；其余 7 条通过。
- **根因**：`auth.oauth.sse.ready` 会广播给每个 api / worker / 发布实例，旧实现收到即
  `GETDEL`。没有本地 SSE 频道的实例（worker、额外 api、发布端若误用 `emit`、或测试里
  残留的订阅者）可能先取走一次性结果键，真正持有连接的实例随后拿到空值。总线与
  `instanceId` 本身正常（已断言两实例 id 不同）。
- **修法**：`OAuthSseBridgeService.handleSseReady` 先调
  `AppTechSseService.hasClientByHash(channelHash)`；false 直接返回，**不 GETDEL**；
  只有持有频道的实例消费并投递。发布端保持 `publishToPeers`（不本地 emit）。
- **回归**：bridge 单测钉「无频道不 `take`、结果键保留」；`sse.service.spec` 钉
  hash 匹配 / 投递；双实例用例新增「B 收到无频道事件后结果键仍在」与
  `busA.instanceId !== busB.instanceId` 断言。

### 验证（2026-12-13）

- 单测：`pnpm -C apps/server test` 全量 **293 文件 / 2604 通过（1 skipped）**；本批新增
  `event-bus.spec.ts`（18）、`socket-reconcile.service.spec.ts`（7）、
  `oauth-sse-bridge.service.spec.ts`（6）、`sse.service.spec.ts`（+1 hash 用例），
  扩展 `auth.metrics.spec.ts`（2 个 describe）。
- 双实例集成（真实 PG + 真实 Redis）：`multi-instance.auth.int-spec.ts` **8/8**
  （跨实例踢人 / av 变更 / 策略失效 / OAuth SSE 投递 / 重复与乱序与未知版本 /
  `CLIENT KILL TYPE pubsub` 重连 / reconcile 收敛 / 单实例本地撤销）。不执行 FLUSHDB / FLUSHALL；
  运行后本 run 键残留 0。
- `pnpm -C apps/server test:security`：固定清单已包含本 spec；全量 18 文件 / 139 用例
  通过（真实 HTTP + PG + Redis，含双实例 8/8）。
- `pnpm -C apps/server types:check` 通过；改动文件 ESLint / oxfmt 通过。
- `pnpm walnut boundaries`：13086 文件 / 25 包，无问题。
- 文档门禁：`lint:docs-refs` / `lint:doc-ts` / `lint:doc-budget` / `build:docs` 结果见本轮交付回复。

### 遗留

| ID         | 级别 | 处理 | 说明                                                                                                                                                          |
| ---------- | ---- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R3-B1-W-01 | P2   | B3   | `app.setting.changed` 未发布；`AppTechCacheAppSettingsService` 尚未接总线失效                                                                                 |
| R3-B1-W-02 | P2   | B3   | socket transports 固定 websocket / nginx 长连接超时未改；当前总线只解决撤销，不解决房间广播                                                                   |
| R3-B1-W-03 | P3   | 登记 | 新 env（`AUTH_EVENT_BUS_*` / `INSTANCE_ID` / `APP_INSTANCE_ROLE` / `AUTH_SOCKET_RECONCILE_INTERVAL_MS`）未写入 `env-encrypted` 模板（密文由密钥所有者重加密） |
| R3-B1-W-04 | P3   | 登记 | `CLIENT KILL TYPE pubsub` 只在集成演练使用；生产排障按 §5.5.2 的 `PUBSUB NUMSUB` 流程                                                                         |
| R3-B1-W-05 | P3   | B4   | `audit-metrics.md` / `token-session.md` 的总线 / reconcile 叙述回写在 B4                                                                                      |

## 2026-12-17 复审修复追记（多实例 / 监控 / 基础设施）

> 独立多轮复审（round1 五路并行 reviewer + 独立对抗探针、round2 复跑）发现的 P1/P2 均在本地修复波次
> 修复（未提交）。本节只记与多实例 / 观测 / 基础设施相关的加固；完整逐项清单见
> [最终收口计划 §7](./auth-permission-audit-final-closure-plan.md) 与
> [夜间任务留痕](./overnight-worklog.md)。

- **指标与告警**：cleanup 指标标签 `job` → **`cleanup_job`**（避开 Prometheus 抓取保留标签；告警 / 看板 /
  单测同步）；新增 worker 心跳指标 `walnut_auth_worker_heartbeat_timestamp_seconds{worker_instance, role}`，
  配套 `WalnutAuthWorkerHeartbeatMissing`（`absent`）/ `WalnutAuthWorkerHeartbeatStale`（逐 series，
  `time() - ts > 90s`，不聚合为 `max`）；仓库内基线配置在 `deploy/monitoring/prometheus.yml` /
  `deploy/monitoring/alerts.yml` / `deploy/monitoring/dashboard.json`；新增
  `monitoring-expressions.spec.ts` 校验告警表达式选择器 / 分组 / 标签，`worker-heartbeat.metrics.spec.ts`
  校验心跳桥。
- **Redis / 事件总线**：`AppTechRedisService` 初始化连接、`quit`、destroy 均有界超时（不再无限挂起）；
  事件总线 stop/start 竞态守卫与重连 handler 保留修复；运行期 tunable（event-bus / risk / observation /
  session / cleanup）支持热更新重新应用，无需重启；多实例测试关闭 scoped Redis 客户端并对非 DB0
  fail-fast。
- **CAP / OPAQUE / IP**：CAP `file` 存储只适用于单机；共享卷**不能**保证多副本互认（多副本必须
  `AUTH_CAP_TOKEN_STORE=redis`），补齐 TTL 校验与 Redis 超时语义；OPAQUE `takeStrict` 把 Redis 错误映射为
  **50002**（不再 50000 / 误放行）；IP 黑名单加锁 / 读改写 / 去重 / 缓存修复。
- **会话维护**：迁移 `179362` 加 `auth_refresh_token.legacy_session_cleanup_pending` 标记 +
  `(created_at, id)` 部分索引与游标收敛（>1000 行不漏、有限重试、普通 `forceQuitOnline` 行不再被重放）；
  测试 `session-maintenance-migration.int-spec.ts` / `session-maintenance-retry.pg.int-spec.ts`。
- **其他基础设施**：角色 memo bypass / 失效修正；after-commit 嵌套组合修正；nginx `/w/v1` SSE 配置；
  异常指标 `path` 归一；测试覆盖上述修复（包级 / 真实 PG+Redis 最终读数见收口计划 §7）。
