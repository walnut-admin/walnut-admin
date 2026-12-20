---
docType: plan
owner: lead
---

# Auth 多实例（多副本）部署就绪评估清单

> **状态：工程前置已实现；发布运维检查单待执行（2026-12-17）** · 日期：2026-12-16（2026-12-17 收口更新）· 分支：`feat/auth-module-audit`（本地已提交 26 个 commit `eb8ee611..b34d55f5`，未 push）
>
> **所有者决策与 2026-12-17 追记**：2026-12-16 所有者曾决定多实例延后实施；2026-12-17 收口波次按长期正确
> 方向把**多副本工程前置**一次补齐并关闭 `AU-18`（CAP 共享存储、跨实例失效 / 重连、OPAQUE 原子消费、实例身份 / 日志、
> worker 心跳、socket websocket、nginx upstream / SSE、观测与告警基线），见
> [ADR 0047](../adr/0047-auth-multi-instance-readiness-shared-state.md) 与决策 O-17 / O-21。
> **实际多副本部署**（拓扑与副本数、LB / nginx `real_ip`、Socket.IO Redis adapter 产品决策、staging 演练、30 天生产观察）
> 仍是**外部发布运维门禁**，未执行，不声称已上线；§1–§12 保留评估期的分析与验收设计作为检查依据，最新实施状态与
> 发布前检查单以 §13 为准。
>
> **口径**：§1–§12 是评估 / 设计记录（含核查时现状与建议方案），§13 是 2026-12-17 实施与发布运维状态。
> 核查基线为 HEAD `d8eba3f3` + 核查时工作区并行改动；后续 Round 2 / P0–P3 / 新波次 / 收口波次已在工作区或本地分支实现，
> 正文中的旧「未开始 / 阻塞 / 延后」表述仅代表当时口径。
>
> **范围**：`apps/server`（api / worker / cli）的认证、会话、缓存、实时通道（Socket.IO / SSE）、定时任务与清理任务、数据层迁移 / RLS、配置与可观测性，以及 `deploy/` 编排。不含 PostgreSQL / Redis 自身高可用拓扑、客户端多端改造、完整 OpenTelemetry tracing。
>
> **读者**：仓库所有者、Auth / 后端 / 运维 / 发布负责人、后续多实例批次排期者。
>
> **关联**：
>
> - [Auth R3：运维、观测与多实例批次计划](./auth-r3-multi-instance-observability-plan.md)（多副本前置 B3、演练 B4 的设计真源）
> - [Auth 权限模块审计遗留台账（2026-12-15）](./auth-module-audit-2026-12-15-ledger.md)（`AU-06` 限流共享存储、`AU-18` R3-B3/B4）
> - [Auth 权限模块审计决策记录（2026-12-15）](./auth-module-audit-2026-12-15-decisions.md)（`D-04` 生产禁止 observe）
> - [Auth 路线图](../roadmap/auth.md) ｜ [Token 与会话](../backend/permissions/token-session.md) ｜ [审计与指标](../backend/permissions/audit-metrics.md) ｜ [设备与请求安全](../backend/permissions/request-security.md)
> - [安全模块](../backend/modules/security.md) ｜ [数据域与 techniques](../backend/modules/system-data.md) ｜ [数据库与初始化数据](../backend/postgresql.md) ｜ [配置](../backend/configuration.md)
> - [ADR 0025：定时任务单实例锁与 bootstrap 归属](../adr/0025-cron-single-instance-lock-and-bootstrap-ownership.md) ｜ 部署手册 `deploy/README.md`

## 0. 结论摘要

**总体判定（2026-12-17）：工程侧多副本前置已补齐；实际多副本部署仍是发布运维门禁。** 已落地 R3-B0/B1/B2
与 2026-12-17 收口波次：CAP 共享 Redis 存储、`app.setting.changed` / `auth.policy.changed` /
`auth.client_policy.changed` 跨实例失效与重连清缓存、OPAQUE state GETDEL、实例身份 / 日志 / worker 心跳、
socket 固定 websocket、nginx API / socket upstream + SSE、活跃会话 scrape 聚合与告警 / 看板基线，以及双实例
真实 PG / Redis 集成测试。**未执行**：真实多进程 + LB / nginx 拓扑、LB 真实 IP / trust hops 配置、Socket.IO
Redis adapter 产品决策（是否需要跨实例房间广播）、staging 演练 D1–D14、滚动发布 / 回滚演练与 30 天生产观察。
**不要直接 `docker compose up --scale backend=2`**：多副本必须先按 §13 检查单配置并演练。

| 领域                                    | 2026-12-17 状态                                                                                                                                                                                 | 工程判定 / 外部门禁                             |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| 当前部署形态                            | 单 `backend` 容器 + 0/1 `worker`；固定 `container_name`；nginx upstream 已抽为 `deploy/nginx/conf.d/upstreams.conf`（默认仍单 server）                                                          | 单实例默认；多副本拓扑待运维执行                |
| CAP token 存储                          | `AUTH_CAP_TOKEN_STORE=file\|redis`；Redis 适配器前缀 / TTL 上限 / 2s 超时 / GETDEL 一次性 / fail-closed；默认 `file` 单实例，多副本显式 `redis`                                                 | 工程已解除；部署需显式切 `redis` + 共享 Redis   |
| 限流存储                                | `RedisThrottlerStorage` 原子 Lua（Round 2 `53fbd8c5`）；测试 `throttle.storage.int-spec.ts`                                                                                                     | 已解除                                          |
| appSettings 跨实例失效                  | `setAppSettings` / 外部删缓存广播 `app.setting.changed` + 重连清空 + 60s memo TTL；各实例监听清 memo                                                                                            | 已解除                                          |
| 会话 / RT 撤销与跨实例事件总线          | R3-B1 pub/sub 总线 + 去重 / 重连 / 指标 + reconcile + OAuth SSE 跨实例；PG advisory 用户锁串行化写链；`auth.policy.changed` 清 Policy Center 2s 缓存 / client-policy                            | 已解除；总线关闭时退化为 TTL / reconcile 窗口   |
| Socket.IO / nginx / 负载均衡            | admin socket 固定 `transports:['websocket']`；nginx API / socket 两组 upstream + OAuth SSE 不缓冲 / 长超时 / 安全头；compose 注释说明日志目录 / CAP 模式 / worker 单副本                        | 工程已解除；LB / `real_ip` / adapter 决策待运维 |
| 清理 / 定时任务协调                     | `@Cron` Redis try-lock + cleanup runner + dry-run + 指标；worker 仍按 ADR 0025 部署单副本；bootstrap 无锁需运维契约                                                                             | 部署约束                                        |
| cron / worker 分离与启动                | `WORKER_STANDALONE` 条件组合；`[Instance]` 摘要每个进程一次；worker Redis 心跳（15s / 45s TTL）                                                                                                 | 已解除                                          |
| OPAQUE / OAuth / QR / login-intent 状态 | 全在 Redis；OPAQUE server state 改 `GETDEL` 原子消费；OAuth SSE 跨实例已落地；QR 轮询 P0，Q4 SSE 正式 won't-do（决策 O-19）                                                                     | 已解除（Q4 不实施）                             |
| DB / RLS / 迁移 / 配置一致性            | 应用启动不跑迁移；deploy 工作流单次 `migration:run`；RLS 事务级 GUC；多副本 env 一致性需发布 preflight（§13 检查单）                                                                            | 发布前检查项                                    |
| 观测 / 审计 / 日志关联                  | `/internal/metrics`；日志 JSON 注入 `instanceId` / `role`；`walnut_auth_sessions_active` scrape 时 PG 聚合（`max by (job)`）；`deploy/monitoring/` 抓取 / 告警 / 看板 JSON；只读观察 CLI 已交付 | 工程已解除；生产抓取 / 30 天观察待运维          |
| 测试 / 演练                             | `multi-instance.auth.int-spec.ts` 双实例真实 PG/Redis 15 测试 + metrics 6；CAP / 设置 / Policy Center / OPAQUE / 重连 / reconcile 覆盖；真实多进程 LB 演练待 staging                            | 自动化通过；staging 演练待执行                  |

**已落地、可作为基础的能力**：

- **R3-B0 观测地基**：Prometheus `/internal/metrics`（opt-in、Bearer、公网 nginx 404）、`walnut_auth_*` 指标与标签白名单、清理指标 Redis 桥。
- **R3-B1 事件总线**：Redis pub/sub 单通道 `${APP_CACHE_PREFIX}_AUTH_EVENTS_V1`；会话撤销 / authzVersion / client_policy / policy / OAuth SSE 事件；订阅端跳过自身 + 去重 60s；60s socket reconcile 兜底；双实例集成测试。
- **R3-B2 清理任务**：RT 保留窗口、过期撤销批处理、孤儿会话、legacy 报告、`sys_log_auth` 保留期、策略脏行体检；统一 runner（锁 / dry-run / 失败计数 / 指标）；清理指标 `AUTH:CLEANUP:<job>`。
- **既有并发串行化**：PG `pg_advisory_xact_lock` 用户级会话锁（`refresh.repo.service.ts`），覆盖 refresh 轮换、按 sid 踢、全端登出、设备踢、改密 / security-policy 等写链；清理删除用 `FOR UPDATE SKIP LOCKED`。
- **状态已 Redis 化的登录流**：OPAQUE 登录状态 / session key（原子 GETDEL）、OAuth state、login-intent 票（QR / 设备一键登录）、OTP 验证码 / 锁定、风控、限流（login-intent 自带 Redis Lua）、CAP 校验结果缓存与 token 共享存储（`redis` 模式）均已走共享 Redis。

## 1. CAP 人机验证 token 存储

### 现状与证据

- cap.js 在**模块求值期**创建单例，token 落本地文件：`apps/server/libs/security/src/cap/cap.service.ts:21,32-36`（`WALNUT_ADMIN_CAP_TOKEN_STORE_PATH = '.data/tokensList.json'`）。
- 启动只打 warn 声明单实例前提，无阻断开关：`cap.service.ts:56-63`。
- 关闭时 `AppCapJS.cleanup()` 把内存 token 写回本地文件：`cap.service.ts:71-84`（`cap.shutdown.ts` 专门摘掉 cap.js 自己的进程钩子，避免滚动更新时腰斩 Nest 关闭序列）。
- 校验路径的**结果缓存**已在 Redis：`apps/server/libs/cache/src/service/cap.cache.ts`（键 `SECURITY:CAP_TOKEN:<deviceId>:<sha256(token) 前 16 hex>`，TTL = `min(ttl, 20min)`）；`cap.guard.ts:200-282` 用 Redis 分布式锁 `APP:MURLOCK:CAP:<deviceId>` + double-check 后调用 `AppCapJS.validateToken`。
- CAPJS 配置与限额来自 `app_setting`：`apps/server/libs/cache/src/service/appSettings.cache.ts:150-166`（默认 `count=10 / size=16 / difficulty=4 / ttl=3600s / throttleLimit=4 / throttleTtl=60s`）；`apps/server/libs/security/src/cap/cap.setting.service.ts` 给 CAP controller 提供动态限流；`ttl` 换算集中在 `apps/server/libs/const/src/app/cap.ts`（`ttl` 为秒、cookie maxAge 毫秒、缓存秒；token 本体寿命 cap.js 硬编码 20 分钟）。CAP 配置本身受 §3 appSettings memo 影响。
- 文档已明确该前提：[安全模块](../backend/modules/security.md)「CAP 只有单实例能力」；`deploy/docker-compose.yml:42-46` 挂载 `cap_data` 卷的注释也写明单实例与滚动丢 token 风险。
- cap.js 类型声明（`apps/server/node_modules/@cap.js/server/index.d.ts`）提供 `config.storage`：`challenges`（store/read/delete/deleteExpired）与 `tokens`（store/get/delete/deleteExpired）适配钩子，可替换底层存储。

### 多实例下会坏什么

- 副本 A `redeem` 签发 token 只写入 A 的本地文件 / 进程内存；副本 B `validateToken` 查自己的存储 → 必失败 → 前端大量 **40116 / 40117**（且缓存未命中后走 Redis 锁内真实校验，仍失败）。
- 共享同一持久卷也不是正确解法：cap.js 仍维护进程内 `tokensList` 快照，启动加载、定期清理、关闭写回会**互相覆盖 / 丢失**其他副本新签发的 token；滚动重启丢失未消费 token。
- CAP 校验结果缓存是 Redis 共享的，但**首次校验**仍依赖本地 token 存储；不能只靠缓存绕过。

### 建议方案与量级

- 新增环境开关 `AUTH_CAP_TOKEN_STORE=file | redis`（默认 `file` 保持单实例兼容；多副本必须显式 `redis`，部署预检强制）。
- 在 `SecurityCapService` 启动时按配置把 cap.js `storage` 替换为 Redis 适配器（建议新增适配器文件，计划 §7.4 已提议）：
  - token key 以 cap.js 给出的 key 为后缀，值 = 过期时间戳，Redis TTL 覆盖剩余寿命；challenge 同理；
  - `deleteExpired` 可空实现（由 Redis TTL 回收），redis 模式不再写 `.data/tokensList.json`、不调用本地文件 flush / 清理；
  - **token 消费要原子**（Lua 或 `GETDEL` 语义），避免同一 token 在两个副本并发校验时都读到「存在」；同时保留 guard 层现有的设备级 Redis 锁与结果缓存；
  - **失败语义 fail-closed**：Redis 不可用时 CAP 校验失败（40116 / 40117），**不静默回退 file**（否则副本间再次分裂）。
- 所有副本必须使用同一 `AUTH_CAP_TOKEN_STORE`、同一 Redis DB / 前缀；`CAPJS config` 变更通过 §3 跨实例失效传播；`cap_data` 卷在 redis 模式可移除。
- 量级：约 1–2 人日（适配器 + 单测 + 双实例集成 + 文档），包含在 R3-B3 估算（3–5 人日）内。
- 回滚：全副本切回 `AUTH_CAP_TOKEN_STORE=file` 并**同时**重启；Redis 中未消费 token 丢失，用户重新过一次 CAP；不可只切一个副本（混合模式必然互不识别）。

### 依赖与顺序

- 无前置依赖（不依赖事件总线），可与 §3 并行；必须在任何 CAP 启用的多副本上线前完成。
- 顺序上排在 Phase 1 与 §3 同批；切换前先在 staging 做「A 签 challenge、B 校验」双副本验证。

### 验收判据

- 单测覆盖适配器 `store/get/delete/TTL/deleteExpired`，file 模式行为不变；
- 双实例（或双进程 + 共享 Redis）A 创建 challenge / redeem 拿 token，B 校验成功；
- 同一 token 第二次校验失败（一次性），并发校验仅一个成功；
- Redis 断开时 CAP 校验 fail-closed（不是回退 file），恢复后自动可用；
- 代码/部署中不再依赖 `.data/tokensList.json` 共享卷；启动日志打印当前存储模式（不打印 token）。

## 2. 限流 / Throttler 共享存储

### 现状与证据

- **核查基线 HEAD `d8eba3f3` 仍是进程内存储**：`@nestjs/throttler` 未配置 `storage`，各实例独立计数（R3 计划 §0.2 基线、台账 `AU-06` 当时仍登记）。多副本放大阈值、重启清零、轮换实例可绕过。
- **后续 Round 2 本地提交 `53fbd8c5` 已实现共享 Redis 存储（未 push）**：
  - `apps/server/libs/throttle/src/redis-throttler.storage.ts`：`RedisThrottlerStorage` 实现 `ThrottlerStorage.increment`，Redis 单 EVAL 原子 Lua；ZSET 存命中（滑窗过期）、HASH 存窗口 / 封禁元数据；时间取 Redis `TIME`；键 `SHA-256(throttlerName + \0 + key)`；键前缀 `${getWalnutAdminCachePrefix()}:THROTTLE:`；TTL 覆盖窗口 / 命中 / 封禁最大值；**Redis 故障 fail-closed**（抛错不放行）；含 Redis Cluster hash tag / 批量清理修复。
  - `apps/server/libs/throttle/src/throttler.service.ts` 改为 `storage: new RedisThrottlerStorage(...)`；`throttler.module.ts` 显式 import `AppTechRedisModule`；`libs/cache/src/cache.service.ts` 导出 `getWalnutAdminCachePrefix()`。
  - 测试：`apps/server/libs/throttle/src/__tests__/redis-throttler.storage.spec.ts`（单测）与 `apps/server/apps/api/test/integration/auth/throttle.storage.int-spec.ts`（真实 Redis 两条连接并发 12 发 limit=5 只放行 5、封禁到期重置等）。
- 共享面：全局 `WalnutAdminGuardThrottler`（`apps/server/libs/guards/src/guards/throttler.guard.ts:18-70`）、OTP `OtpThrottleGuard`（`apps/server/libs/auth/src/modules/otp/guard/otp-throttle.guard.ts:51`）、OPAQUE 登录独立 throttle guard 都继承 `ThrottlerGuard` 并注入同一 `ThrottlerStorage` token；CAP controller 的动态限流配置走 `SecurityCapSettingService`。login-intent 的维度限流另用 `cacheService.incr`（Redis Lua，本身已跨实例）。
- **状态**：台账 `AU-06` 已随本地提交 `53fbd8c5` 关闭（未 push）；该提交合入 / push 前仍可按「待验收」对待。

### 多实例下会坏什么

- 未使用共享存储时：同一 IP / 账号的通过量约 `副本数 × limit`；重启清零；攻击者轮换命中不同副本即可绕过登录、OTP、OPAQUE、CAP 的动态限流，暴力破解成本降为单副本的 1/N。
- 共享 Redis 后新增风险点：
  - **边缘真实 IP**：限流 tracker 是 `req.realIp`（`throttler.guard.ts`），当前 nginx 用 `$remote_addr` 覆盖 `X-Forwarded-For`（`deploy/nginx/conf.d/frontend.conf` 与 `api.conf`）。若在 nginx 前再加一层 LB/CDN，`$remote_addr` 会变成 LB 地址，所有用户共享同一 tracker → 全站被同一桶误限。必须同时配置 nginx `set_real_ip_from` / `real_ip_header`（或调整覆写链）与 `APP_TRUST_PROXY_HOPS`。
  - 所有副本必须连同一 Redis DB 且 `APP_CACHE_PREFIX` 一致，否则计数再次分裂。
  - Redis 故障时 fail-closed 会让限流请求失败（不是放行）；与登录 / 会话依赖 Redis 的故障假设一致，但运维预案需覆盖（readiness 也会 503）。

### 建议方案与量级

- 实现已随 Round 2 本地提交 `53fbd8c5` 提交（未 push）；push / 合入前核对与 `@nestjs/throttler` 默认 `ThrottlerStorageService` 语义一致（`blockDuration`、`incrementWithoutBlock`、封禁到期重置、`totalHits` 返回值）；保持单测 + 真实 Redis 集成测试进 CI/prepush 固定清单。
- 部署侧补：LB 后真实 IP 配置（nginx realip + trust hops）、所有副本同前缀 / 同 DB、监控限流键 TTL 自清理；Redis 内存策略维持 `noeviction`（已有 compose 配置）。
- 量级：实现与测试已提交（未 push），剩余为 review / push / 验收 / 文档回写（约 0.5–1 人日）；若从零实现则约 2 人日（含 Lua 与测试）。若需按路由 / 账号维度区分不同限流后端（例如边缘 nginx `limit_req` 兜底）另计。

### 依赖与顺序

- 无业务前置；**排在 Phase 1 最前**（最小阻塞面）。需先确认本地提交 `53fbd8c5` 被 push 并验收绿，否则按阻塞项处理。

### 验收判据

- 双连接 / 双实例共享同一配额：并发请求放行数恰为 `limit`，跨连接可见封禁状态；
- 封禁窗口到期按缺省实现清空旧命中并重新计数；
- Redis 不可用时节流 fail-closed（请求被拒 / 5xx，不静默放行）；
- 重启实例不重置未过期配额；
- 键带 `APP_CACHE_PREFIX` 隔离、无永久键（TTL > 0）；日志 / 键名不含原始 IP / 账号（SHA-256 摘要）；
- 在 nginx 前加 LB 的 staging 拓扑下，不同客户端 IP 仍被正确独立限流。

## 3. appSettings 进程内 memo 与跨实例失效

### 现状与证据

- `AppTechCacheAppSettingsService` 有两层进程内缓存：整表 `appSettingsMemo` 与逐 key 解析 `settingMemo`（`apps/server/libs/cache/src/service/appSettings.cache.ts:38-50`）。
- `setAppSettings()` 只清**当前进程** memo（`appSettings.cache.ts:60-64`）；`invalidateMemoForExternalCacheRemoval()` 也只在本地调用（监控台删缓存 `apps/server/libs/app-domain/src/monitor/cache/cache.controller.ts:103`）。
- 所有写路径（setting create / update、`GET /setting/cache/refresh`、`updateAppSettingByKey` after-commit、启动 / cron 的 `extractAppSettingIntoCache`）最终都收口到 `setAppSettings`（`apps/server/libs/app-domain/src/setting/repo/setting.repo.service.ts:48-62,96`；`setting.service.ts:38-45`），但**没有任何跨实例通知**。
- `app.setting.changed` 事件类型、载荷 `{ keys }` 与本地事件映射**已经定义**（`apps/server/libs/const/src/app/event.ts:39`、`apps/server/libs/observability/src/event-bus/event-bus.types.ts:19,80`、`event-bus.service.ts:23`），但**全仓没有任何 publish 调用**；R3 计划 §5.2 / 实施记录 `R3-B1-W-01`（`auth-r3-multi-instance-observability-plan.md:1336`）明确留给 B3。
- 文档 [数据域与 techniques](../backend/modules/system-data.md) 也明确写了该边界（P2-27）。

### 多实例下会坏什么

- 副本 A 写 setting（或监控台刷新缓存、或 worker bootstrap / 02:00 cron 重写 `APP:SETTING`），副本 B 的 memo **不会失效**，且 memo 没有 TTL：
  - `app.functional.role`（effectiveRoleMode）影响授权计算，可能在不同副本得到不同权限结果；
  - `app.global.capjs.config`、各 `authEnable` / `newUserSignup`、`forceQuit` 策略、MFA / 门槛开关等安全与运营配置长期漂移；
  - `POST /setting/cache/refresh` 只会清**处理该请求的那个副本**的 memo，其他副本仍用旧值，运维会误以为刷新失败或配置不生效；
  - 启用 `WORKER_STANDALONE=true` 后预热 / 定时重写由 worker 完成，若 API 副本此前写入过 memo，将一直读不到新值直到自身下一次 `setAppSettings` 或重启。
- 即使 Redis 里 `APP:SETTING` 已是最新，memo 仍会屏蔽它；这比策略缓存（60s TTL 自愈）更严重，因为**无自愈窗口**。

### 建议方案与量级

- 在 `AppTechCacheAppSettingsService` 注入可选 `AuthEventBusService`（`cache` 已依赖 `observability`，`authz.cache.ts` 已是同向引用，无新环）：
  - `setAppSettings` 写 Redis 后 `bus.emit('app.setting.changed', { keys: [] })`（整表失效是最简且与当前整表写入一致；若要细粒度，可将调用方传入的变更 key 列表放进载荷，空数组仍表示整表）；
  - 监听 `APP_SETTING_CHANGED`（`@OnEvent`）调用 `invalidateMemoForExternalCacheRemoval()`；
  - 总线重连回调同时失效 settings memo 与 client policy 缓存（当前 `registerReconnectHandler` 只有 `SocketReconcileService` 注册，见 `socket-reconcile.service.ts:54`；计划 §2.4 要求重连后「socket reconcile + 本地缓存失效」）；
  - 监控台删 `APP:SETTING` 键也走同一失效通道（或至少发布事件），不再只清本地。
- 兜底（纵深防御）：考虑给 memo 加短 TTL（如 60s）或版本号，确保事件丢失 / 重连窗口最多短暂陈旧而非永久；在 runbook 记录总线关闭时的退化边界（本进程写后立即生效，其他实例等下一次写 / 重启）。
- 量级：约 1–2 人日（改动集中、单测 + 双实例集成 + 文档）。
- 依赖：R3-B1 事件总线已落地（无需新基础设施）。

### 依赖与顺序

- Phase 1 与 §2 / §1 同批；**P0**（涉及授权与安全配置一致性）。
- 若先做 §4 的重连回调统一封装，本项可直接复用。

### 验收判据

- 双实例 A 修改 / 刷新 setting → B 的 `getAppSettings` / `getCapJSConfig` / `getFunctionalRole` 在秒级（`bus_up=1`）读到新值；
- worker bootstrap / cron 写入 setting → API 副本读到新值；
- 监控台删除缓存键 → 所有副本失效；
- 总线断开期间写入后重连 → 重连回调触发失效，最迟一个固定窗口内恢复；`AUTH_EVENT_BUS_ENABLED=false` 时行为与回退口径写入 runbook；
- 单测 + 双实例集成通过；不引入 cache ↔ observability 的循环依赖。

## 4. 会话 / RT 撤销与 Auth 事件总线

### 现状与证据（已落地部分）

- **R3-B1 事件总线**：`apps/server/libs/observability/src/event-bus/event-bus.service.ts`（本地 `EventEmitter2` 优先 + Redis pub/sub；信封 `v/id/type/at/instanceId`；订阅跳过自身、60s 去重、未知消息只计数；独立 publisher/subscriber 连接；`AUTH_EVENT_BUS_ENABLED=false` 退化纯本地；`publishTimeout` 默认 500ms、4KB 上限；指标 `walnut_auth_event_bus_*`）。
- **发布点**：
  - 会话撤销 `apps/server/libs/auth/src/modules/session/session.service.ts:362-446`（`revokeSession` / `revokeSessionByClientType` / `revokeSessionExcluding` → `auth.session.revoked`）；
  - 授权版本 `apps/server/libs/cache/src/service/authz.cache.ts:196-215`（`bumpVersion` → after-commit `auth.authz.version.bumped`）；
  - 策略失效 `apps/server/libs/auth/src/modules/client/client-policy.service.ts:355-389`（`invalidateAndPublish` → `auth.client_policy.changed`，订阅端清 60s Map，无总线时 60s TTL 兜底）；
  - OAuth SSE `apps/server/apps/api/src/modules/auth/modules/oauth/shared/oauth-sse-bridge.service.ts:40-60`（`auth.oauth.sse.ready`，只带 `channelHash`，`publishToPeers` 不本地 emit）。
- **订阅 / 兜底**：`SocketService` 监听 `AUTH_SESSION_REVOKED` / `AUTH_AUTHZ_VERSION_BUMPED` 并按握手 `socket.data` 断开本实例连接（`apps/server/apps/api/src/socket/socket.service.ts:118-172`）；`SocketReconcileService` 默认 60s 扫描本进程 namespace，按 Redis 会话键 / `AUTH:USER:VERSION` 断开缺失或落后连接（`apps/server/apps/api/src/socket/socket-reconcile.service.ts`）；OAuth SSE bridge 只在本地持有频道时 `GETDEL` 并投递（`oauth-sse-bridge.service.ts:69-101`）。
- **HTTP 面权威状态在共享 Redis / PG**：会话键 `AUTH:SESSIONS:<user>:<device>:<sid>`、授权版本 `AUTH:USER:VERSION:<user>`、RT 行在 PG；任意实例的 HTTP 校验立即按 Redis 状态拒绝（40101 / 40120）。
- **会话写链串行化（已提交 `61f718be`）**：`AuthRefreshRepositoryService.lockUserSessionScope(userId, em)` 使用 `pg_advisory_xact_lock(hashtextextended('auth.session:'||userId,0))`（`apps/server/libs/auth/src/modules/refresh/repo/refresh.repo.service.ts:33-51`），在 refresh 轮换、登录并发策略、按 sid 踢、全端登出、登出、改密 / security-policy、设备踢（`kickDeviceOffline`）等路径使用（`session-management.service.ts:114,172`、`refresh.shared.service.ts:423,490,682,749,961` 等；旧 app-password 写路径已随 P2 硬切移除）。
- **设备封禁踢下线**：`SysDeviceKickService.kickDevice` → `AuthSignoutService.kickDeviceOffline` → `revokeRTForDevice` after-commit 删除各用户设备会话（会经事件总线广播 `auth.session.revoked`），再由本地 `kickDeviceSockets` 断开本实例连接（`apps/server/apps/api/src/modules/system/device/shared/device.kick.service.ts`）。远端实例依靠总线 + reconcile 收敛（建议把这条写入双实例用例）。

### 剩余问题 / 多实例下会坏什么

- **配置类失效缺口**：`app.setting.changed` 未发布（§3）；事件总线重连后只触发 socket reconcile，不触发 policy / settings 本地缓存失效（policy 最多等 60s TTL；settings memo 无 TTL）。
- **`INSTANCE_ID` 唯一性**：总线按 `instanceId === self` 跳过自身消息（`event-bus.service.ts:185-188`）。若多个副本被注入相同 `INSTANCE_ID`（或都回落到同一个 hostname），互相会把对方消息当 self 跳过 → 跨实例踢人失效，只能等 reconcile（≤60s）。需要部署注入唯一值（容器 / Pod 名）并在启动日志显式打印。
- **at-most-once 边界**：总线不持久化、不重放；publish 失败 / 超时只记指标不阻塞。会话撤销的 HTTP 面由 Redis 状态保证立即失效；socket 由 reconcile ≤60s 兜底；**但设置 memo 无此兜底**（§3）。
- **撤销写链失败面**：RT 行撤销与 Redis 会话键删除是跨存储（PG 事务 + after-commit Redis 操作）。若 after-commit 的 Redis 删除失败，HTTP 旧 AT 仍可能凭残留会话键有效直到 TTL；现有孤儿清理只删「无 RT 行」的键（有 revoked 行不算孤儿）。多实例 / Redis 抖动演练应覆盖并记录处置（不能使用 `FLUSHDB`）。
- **并发撤销的锁定覆盖**：`revokeRTForDevice`（按 device 更新多条 RT 行）没有逐用户取 `lockUserSessionScope`；与同设备并发登录的竞态主要由活跃 RT 唯一索引 / 登录策略兜底。建议在双实例并发用例中显式验证「设备封禁 / 踢出 vs 同设备并发登录」结果，不依赖假设。
- **worker 也订阅总线**：worker 无 socket，但需要收到 policy / settings 失效；保持 worker 与 api 使用同 Redis、同 channel。

### 建议方案与量级

- 事件总线 / reconcile / 撤销主链路已落地，无需重做；剩余为：
  1. 在事件总线重连回调中统一做本地缓存失效（§3 一起实现）；
  2. 启动日志增加 `[Instance]`（§7）；部署配置强约束 `INSTANCE_ID` 唯一；
  3. 复核并补测试：设备踢 / 封禁的双实例断连、并发登录 vs 撤销、after-commit Redis 失败后的收敛边界；
  4. runbook 写清 `AUTH_EVENT_BUS_ENABLED=false` 的退化语义（所有副本都关闭才一致；OAuth SSE 退回本实例投递，需 sticky 或单实例）。
- 量级：约 0.5–1 人日（不含 §3）。
- 依赖：§3 的 settings 失效复用同一重连钩子。

### 验收判据

- 已有双实例用例（`apps/server/apps/api/test/integration/auth/multi-instance.auth.int-spec.ts`）保持绿：A 踢人 B socket ≤1s 断开、旧 AT 下一请求 40101、av 变更、策略失效、OAuth SSE 跨实例、重复 / 乱序 / 未知版本、订阅断线重连、reconcile 收敛；
- 总线重连后 policy / settings 缓存失效（新增用例）；
- 两个实例 `instanceId` 不同（断言 + 启动日志）；同 `INSTANCE_ID` 的行为写入排障文档；
- 设备封禁 / 踢出双实例断连与并发撤销用例通过；`AUTH_EVENT_BUS_ENABLED=false` 回退路径演练通过。

## 5. Socket.IO 传输、nginx / 负载均衡与长连接

### 现状与证据

- **服务端无 Redis adapter**：`apps/server/apps/api/src/socket/socket.adapter.ts` 只覆盖 path / cors / port；Socket.IO 运行在独立端口 `SOCKET_SERVER_PORT`（env-local 三环境为 `5173`，生产密文注释同口径；path `SOCKET_SERVER_PATH` = `/walnut-path/`；`apps/server/libs/config/src/modules/socket.config.ts`），namespace `walnut-namespace`（`socket.const.ts`）。
- **房间只在本实例**：`SocketService.sendToUserRoom` / `sendToRoom` / `broadcast` 直接操作本进程 namespace（`socket.service.ts:40-95`）；跨实例房间投递无 Redis adapter。业务调用方例如 `apps/server/apps/api/src/modules/app/monitor/user/shared/user.shared.service.ts:33-75`（在线监控 force quit / lock / unlock 通知）只命中本实例连接；但撤销类事件（会话撤销 / authz bump / 设备踢）有 §4 的总线 + reconcile 兜底。
- **客户端传输未固定**：`apps/admin/src/socket/index.ts:35-44` 仅传 `path / withCredentials / extraHeaders`，Socket.IO 默认 `polling → websocket` 升级；`apps/desktop` 通过 loopback 承载 admin dist 并反代 `/socket`。未设置 `transports: ['websocket']`。
- **nginx 现状**：
  - `deploy/nginx/conf.d/frontend.conf:78-103`：`location /socket/` 反代 `http://backend:5173/walnut-path/`，已有 `Upgrade` / `Connection "upgrade"` 与 **`proxy_read_timeout 86400s` / `proxy_send_timeout 86400s`**（自提交 `599622d0` 起，**不是缺口**；R3 计划基线里「nginx 无长连接超时」的表述已过期）。
  - `deploy/nginx/conf.d/frontend.conf:58-76`：`/api/` 反代 `http://backend:3000/w/v1/`（OAuth SSE 也走这里，见 §8）。
  - `deploy/nginx/conf.d/api.conf:54`：`/api` 域名只反代 3000，无 `/socket/` 路由。
  - 两处 `proxy_pass` 都是静态服务名，**没有 `upstream` 块 / `resolver` / sticky 配置**；nginx 启动时解析 `backend` 为单个地址（且 compose 是固定 `container_name: walnut-backend`，`docker compose up --scale backend=2` 会直接冲突）。
- **部署编排**：`deploy/docker-compose.yml:28-46` 单个 backend，`:76-95` 单个 worker 并注释「不要扩容本服务」；只有 nginx 发布 80/443，backend 3000 / socket 5173 仅编排内网可达。

### 多实例下会坏什么

- **入口负载均衡缺失**：nginx 静态 `proxy_pass http://backend:...` 只指向一个解析结果；需要 `upstream` 列表 / DNS 服务发现 / Kubernetes Service；且 `/api/` 指向 3000、`/socket/` 指向 5173，多副本时两个 upstream 都要覆盖全部副本（或统一 LB 层按路径转发到同一组实例的两个端口）。compose 固定 `container_name` 阻断 scale。
- **polling 握手跨实例**：默认先 long-polling 再升级；无 sticky 时握手、后续 polling 请求、upgrade 可能落到不同副本 → 连接失败 / 400 / 反复重连。要么客户端固定 `transports: ['websocket']`（无 sticky 也可建连，连接生命周期固定在一个实例），要么 LB / ingress 提供会话粘性（且 `/socket/` 与 `/api/` 的路由策略要一致）。
- **LB 自身超时 / 缓冲**：nginx 已放宽到 86400s，但云 LB / ingress 默认 idle timeout（常见 60s）会掐断长连接；需同步配置 LB 的 WebSocket / idle timeout；升配 / 带宽 / 连接数上限也需核对。
- **跨实例房间广播缺失**：监控强退提示、`lock` / `unlock` 通知、业务房间事件只到处理请求的实例；Auth 撤销类事件虽可经总线断开连接，但依赖 `sendToUserRoom` 的实时提示不会跨实例。需要产品确认是否接受「仅同一实例连接收到业务通知」；若不接受，需 Redis adapter。
- **滚动发布 / 优雅下线**：api 收到 `SIGTERM` 后 `setDraining(true)` 让 `/health/ready` 变 503（`probes.composition.ts`、`main.ts`），LB 需据此摘流；实例关闭时已建立 socket 会断开，依赖客户端 Socket.IO 自动重连到其他副本；需要验证重连与 `FORCE_QUIT` 状态恢复。
- **OAuth SSE 走 `/api/`**：OAuth SSE 是长连接 HTTP 流，当前 `/api/` 没有 `proxy_buffering off` / `X-Accel-Buffering` / 长 read timeout（默认 60s）。多实例 LB 下不仅要保证 SSE 连接本身不被缓冲 / 切断，还要依赖 §4 的跨实例 bridge（回调与 SSE 可在不同实例）。

### 建议方案与量级

- 按 R3 计划 §5.3 推荐**方案 A + B**（最小侵入）：
  - admin / desktop 客户端 socket 固定 `transports: ['websocket']`（保留显式回退配置 / 灰度开关，避免老代理不兼容）；
  - nginx 为 `/api/` 与 `/socket/` 建 upstream 覆盖全部副本（3000 / 5173 分别建），保留现有 upgrade 与超时；LB / ingress 同步配置 WebSocket 升级与长 idle timeout；补齐 nginx realip 与 `APP_TRUST_PROXY_HOPS`（§2）；
  - 认证撤销继续走 §4 总线（各实例断开本地连接）+ reconcile 兜底；业务房间广播若需跨实例，再加 `@socket.io/redis-adapter`（新依赖走 catalog + `audit:check`，publisher/subscriber 独立连接，运维面 +1；计划 §5.3 方案 C）。
- 若必须保留 polling：LB 必须做 sticky（如 cookie / ip_hash），且 sticky 需覆盖 `/socket/` 路径；仍推荐最终收敛到 websocket-only。
- 量级：方案 A + LB / upstream / 超时 + 测试约 1–2 人日；加 Redis adapter 约 2–3 人日（含依赖安全、adapter 测试、运维文档）。
- 依赖：无业务前置；与 §9 部署拓扑、§2 真实 IP 配置一起改。

### 验收判据

- 2 个 api 副本 + LB / nginx upstream（3000 / 5173 都覆盖）：websocket-only 客户端可建连，空闲 10 分钟以上不掉线；
- A 副本踢人 / 封禁 → B 上连接通过总线 ≤1s 断开，总线故障时 ≤60s 由 reconcile 断开；客户端断线后自动重连到任一健康副本；
- 滚动重启某副本：readiness 先 503 摘流，已有连接断开并成功重连；无 5xx 雪崩；
- 若保留 polling：sticky 生效，握手 / polling / upgrade 不跨实例；不保留时文档明确客户端最低版本；
- 若加 Redis adapter：跨实例 `sendToUserRoom` 有集成测试；OAuth SSE 在 LB 下不被缓冲 / 60s 切断（与 §8 一起验）；
- nginx 配置 lint（`pnpm walnut lint:nginx-headers` / `lint:post-verify` 等现有门禁）保持绿。

## 6. 清理任务与定时任务的跨实例协调

### 现状与证据

- **cron 单实例锁已落地**：`AppTechCacheCronLockService.runExclusive` 用 Redis `SET NX EX` + 进程内 UUID token + Lua 比对删除；锁键 `WALNUT_CACHE_CRON_LOCK:<taskName>`；TTL 300–900s；Redis 命令异常 / 抢锁超时 **fail-open**（无锁执行，任务靠幂等谓词兜底），正常未抢到锁则跳过本 tick（`apps/server/libs/cache/src/service/cache.cron-lock.ts:25-160`）。
- **清理任务统一 runner**：`AppTechCacheCleanupTaskRunnerService`（`apps/server/libs/cache/src/service/cleanup-task.runner.ts`）负责锁（可 `useLock=false`）、dry-run 标记、计时、连续失败计数、`AUTH:CLEANUP:<job>` 记录（裸键、TTL 30 天）；失败不抛，`failed` + `consecutiveFailures` 暴露；只读任务（`reportLegacyRtRows`、`auditClientPolicyRows`）`useLock: false`。
- **任务与注册点**：
  - `apps/server/apps/api/src/modules/techniques/task/task.service.ts`：settings / locale 预热、过期 RT 标撤销 + 监控更新、app key 轮换、设备活跃、MFA 状态；每个 `@Cron` 带 `waitForCompletion: true` 并套 `runExclusive`；
  - `apps/server/libs/auth/src/modules/refresh/repo/refresh.pg.purge.service.ts`（每小时，保留窗口 `AUTH_RT_RETENTION_DAYS` 默认 7 天，批 5000 + `SKIP LOCKED`，外层锁 `purgeExpiredRefreshTokens`）；
  - `apps/server/libs/auth/src/modules/session/session-orphan.purge.service.ts`（每日 04:10）；
  - `apps/server/libs/auth/src/modules/refresh/repo/refresh.legacy.report.service.ts`（每日 04:20，只读）；
  - `apps/server/libs/system/src/logs/auth/log.auth.purge.service.ts`（每日 04:30，`runInWalnutSystemTransaction` + 批处理）；
  - `apps/server/libs/auth/src/modules/client/client-policy.audit.service.ts`（每日 04:40，只读）；
  - `apps/server/libs/system/src/device/repo/device.pg.purge.service.ts`（每日 03:00，90 天设备留存）。
  - 任务名 / 固定集合在 `apps/server/libs/const/src/app/cleanup.ts`。
- **指标**：worker 写 `AUTH:CLEANUP:<job>`；api `/internal/metrics` 每次 scrape 前 `collectAuthCleanupMetrics` 读回 set Gauge（`apps/server/libs/observability/src/metrics/cleanup.metrics.ts`）。
- 部署注释：`deploy/docker-compose.yml:74-76` 仍写「@Cron 无分布式锁、不要扩容 worker」；这是 W2-A 之前的旧注释（现在有 Redis 锁），但**单 worker 约束仍然成立**（见下）。

### 多实例下会坏什么

- **多 worker 并发**：正常有 Redis 时锁互斥；但 Redis 故障 / 抢锁超时是 fail-open，多 worker 可能同时执行。删除类任务大多幂等（`FOR UPDATE SKIP LOCKED`、条件 DELETE），但会放大 DB 压力；只读报告 / 体检任务无锁，重复执行（指标后写覆盖先写，值通常相同，可接受但浪费）。
- **bootstrap 无锁**：`AppBootstrapTaskModule.onModuleInit` 在每个 worker 启动时都跑（预热 / 撤销过期 RT / rotate key / 设备与 MFA 状态，`bootstrap-task.module.ts:34-50`）。多 worker 副本 → 每个都跑一遍；`rotateAppKey` 已有事务内 `FOR UPDATE` 重判兜底，其他多为幂等重写，但会造成启动期 DB / Redis / 外部调用压力与日志噪声。
- **API 误注册 cron**：若部分 api 副本漏配 `WORKER_STANDALONE=true`，它们也会注册 cron 和 bootstrap，与 worker 抢锁（bootstrap 双跑）；配了 true 而没 worker 时则完全无 cron / 无预热。
- **指标键共享**：`AUTH:CLEANUP:<job>` 是**裸键**（不带 `APP_CACHE_PREFIX`），同一 Redis 实例 / 逻辑库上的多部署（如 staging + prod 共用）会互相覆盖；同部署多副本读取相同值，每个 api scrape 都导出一份相同 Gauge（聚合侧需 `max` / `last`）。
- **清理任务依赖 RLS system 通道**：多实例不会改变这一点，但新增清理任务若忘记 `runInWalnutSystemTransaction` 会在任意副本都静默删 0 行。

### 建议方案与量级

- **保持 1 个 worker（或至少保证 bootstrap 单副本）**：把「扩容 api 副本」与「worker 单例」分开；部署文档 / compose 注释更新（替换旧「无分布式锁」说明，明确锁的 fail-open 语义）。
- 若未来确实要多 worker：
  - 用 `pg_try_advisory_lock`（会话级，连接保活）或租约 leader 选举保护 bootstrap / cleanup 入口；或把 bootstrap 拆成显式迁移 / 启动 job（一次性任务，不在每个 worker 自动跑）；
  - 清理 runner 的 Redis fail-open 改为可配置（多 worker 时更严格）或接受幂等 + 并发测试；
  - 只读任务的无锁重复明确为「可接受」，或给它们也加锁。
- 指标键：保留裸键兼容（历史数据 / 文档 / 告警已按此写），在部署预检强制不同环境不共享 Redis DB；若未来改前缀需同步改 `cleanup.ts`、`cleanup.metrics.ts`、runbook 与测试。
- 量级：部署约束 / 文档为主（0.5 人日）；若要多 worker 保护则 1–2 人日（advisory lock / leader lease + 集成测试）。
- 依赖：§7 启动 / 角色一致性；与 §9 配置预检一起。

### 验收判据

- 2 api（`WORKER_STANDALONE=true`）+ 1 worker：只有 worker 注册 cron；同时手动触发两次清理任务，一次执行一次跳过（或按锁语义记录 skip，不伪装 0 行）；
- worker 重启 / 短暂双 worker：bootstrap 幂等、无 key 连环轮换、无数据损坏；日志可区分实例；
- Redis 故障时清理任务行为符合 runbook（fail-open 仍幂等 / 或受控跳过），指标不丢且 `consecutive_failures` 可见；
- `AUTH:CLEANUP:<job>` 读回在 api scrape 可见；多环境 Redis DB 隔离有预检；
- 清理任务在 RLS 表上确实删除行（system 事务），双实例下结果一致。

## 7. Cron / worker 分离、bootstrap 预热与启动一致性

### 现状与证据

- `apps/server/apps/api/src/app/schedule.composition.ts`：`WORKER_STANDALONE === 'true'` 时 api 不注册 `ScheduleModule.forRoot()`；`warnIfWorkerStandalone` 在 `main.ts:78` 打让位 warn（说明 cron / bootstrap 由 worker 承接，worker 没起则零 tick、settings/locale 缓存不预热）。
- `AppModule` 条件加载 `AppBootstrapTaskModule`：`apps/server/apps/api/src/app/app.module.ts:66,87`（standalone 时 api 不加载）；`WorkerModule` 恒加载 `AppBootstrapTaskModule`，且仅在 standalone 时补 `ScheduleModule.forRoot()`（`apps/server/apps/worker/src/worker.module.ts:20-26`）。`bootstrap-task.module.ts:34-50` 启动期串行执行预热任务。
- `apps/worker/src/main.ts:15-30`：`createApplicationContext`（无 HTTP）、`enableShutdownHooks`、日志打印 `worker process started ... cron jobs: [...]`；无 `[Instance]` 日志、无 healthcheck（`deploy/docker-compose.yml` 注释明确 worker 无 HTTP 探针，唯一存活信号是日志 `cron jobs: N`）。
- `deploy/docker-compose.yml:35,88` 在 backend 与 worker 容器 env 显式设 `WORKER_STANDALONE=true`；`apps/server/package.json` 的 `dev:worker` / `start:worker` 注入该 env；api 入口不代注入（Dockerfile CMD 固定 `dist/apps/api/src/main.js`）。
- 实例标识：`AuthEventBusService` 读 `INSTANCE_ID` / `APP_INSTANCE_ROLE`（`event-bus.config.ts:66-95`），只有总线日志 / 信封使用；**api / worker 启动日志目前没有 `[Instance]` 行**，`main.ts` 只打印 `[AuthConfig]` / `[AuthKeys]` / metrics 挂载状态 / `APP is running`；`APP_INSTANCE_ROLE` 未进入指标标签或启动摘要。
- 预热顺序：settings / locale 缓存由 bootstrap（worker，或非 standalone 时的 api）写入共享 Redis；api 启动时若缓存未预热，`getSetting` 回退默认值并逐次打 error 日志（`bootstrap-task.module.ts:19-23`；台账 `AU-25` 记录首启告警）。`extractAppSetting` / `extractSysLocaleMessages` 也由 02:00 cron 重跑。
- 优雅关闭：api `enableShutdownHooks(..., { useProcessExit: true })`，SIGTERM/SIGINT 先 `setDraining(true)` 让 readiness 503（`main.ts:203-226`、`probes.composition.ts`）；worker 仅 `enableShutdownHooks()`。

### 多实例下会坏什么

- **配置漂移 / 双跑**：任何 api 副本漏设 `WORKER_STANDALONE=true` → 它注册整套 cron 与 bootstrap，与 worker 竞争 / 双跑；所有副本都设 true 但 worker 缺失 → 零 `@Cron`、无预热，系统「看起来能登录」但清理 / 轮换 / 缓存全停（只有 warn 与默认值 error 日志）。
- **多 worker**：每个 worker 启动都跑 bootstrap（无锁），造成重复预热 / 轮换（`rotateAppKey` 有行锁但多一次尝试）、额外日志；滚动发布时新旧 worker 短暂并存同样会双跑 bootstrap。
- **预热一致性**：worker 晚于 api 启动 / 重启期间，api 读不到 `APP:SETTING` 会退化默认 settings（且受 §3 memo 影响，可能一直不刷新）；目录 / 语言缓存缺失会让 i18n 返回异常或转 key；清理指标在首次任务写 Redis 前为 0（可接受，告警需覆盖「从未成功」）。
- **启动可见性**：没有 `[Instance]` 日志时，grep 多副本启动摘要 / 核对 `WORKER_STANDALONE`、`INSTANCE_ID`、`AUTH_EVENT_BUS_*`、`METRICS_ENABLED` 很困难；`APP_INSTANCE_ROLE` 仅内部日志出现一次，容易配错而不自知。
- **worker 存活不可观测**：无 HTTP 探针、无心跳；worker 挂掉后编排层只看到 container running / 退出，业务侧只表现为「定时任务停摆、配置不更新」。
- **清理指标写键共享**：见 §6。

### 建议方案与量级

- 启动日志：在 api `main.ts` 与 worker `main.ts` 统一打印 `[Instance] id=<INSTANCE_ID> role=<APP_INSTANCE_ROLE> workerStandalone=<bool> eventBus=<enabled/channel> metrics=<on/off>`；`APP_INSTANCE_ROLE` 默认按进程类型（api / worker），配置错误时 warn。
- 部署契约（模板 / preflight）：
  - 每个 api 副本：`WORKER_STANDALONE=true`、`APP_INSTANCE_ROLE=api`、唯一 `INSTANCE_ID`（容器主机名 / Pod 名）；worker：`WORKER_STANDALONE=true`、`APP_INSTANCE_ROLE=worker`、唯一 `INSTANCE_ID`；
  - worker 保持单副本，滚动策略使用 `Recreate` / `maxSurge=0`（避免新旧 worker 同时 bootstrap），或明确接受 bootstrap 双跑并验证幂等；
  - 启动顺序建议：迁移 + seed → worker 预热（可用 Redis 缓存存在性作 gate）→ api 开始导流；若无法保证，runbook 说明启动窗口的默认值退化（并依赖 §3 在 worker 写入后失效 api memo）。
- worker 存活与指标：增加 worker 心跳（如定期写 Redis key `WORKER:ALIVE` / 已有清理任务 `last_success` 可作间接信号）或进程级健康检查（无 HTTP 时可用简单 Redis PING / 心跳脚本）；在 `/internal/metrics` 暴露或由外部监控检测心跳；告警覆盖「worker 不在 / 清理任务停摆」。
- 量级：启动日志 + 配置模板 / preflight + 文档约 1 人日；worker 心跳 / 探针约 0.5–1 人日；不含 §6 多 worker 改造。

### 依赖与顺序

- 属于 Phase 0 / Phase 3 的部署基础工作；`[Instance]` 日志与配置预检是 §4 / §9 验收的前提。

### 验收判据

- 3 api + 1 worker 拓扑下：每个进程日志有唯一 `[Instance]` 行且 role / workerStandalone / channel / metrics 值符合预期；api 的 SchedulerRegistry 无 cron；worker 日志列出 cron jobs；
- 漏起 worker 时：api 启动 warn 可见，监控能通过心跳 / 清理指标告警发现；
- 重启 worker：缓存重新预热、清理任务恢复、无数据损坏；临时双 worker 时 bootstrap 幂等且 cron 无并发删除；
- 滚动 api 副本：draining → 503 → 摘流 → 连接重连正常；不与 worker 抢调度。

## 8. OPAQUE / OAuth / QR / login-intent 等登录状态

### 现状与证据

**已 Redis 化、跨实例天然共享的部分**

- **OPAQUE 登录状态**：`apps/server/libs/cache/src/service/opaque.cache.ts` — `AUTH:OPAQUE_STATE:<userName>:<deviceId>:SERVER_STATE[:UNLOCK|:REAUTH]` 与 `...:SESSION_KEY...`，TTL 30s，走 `AppTechCacheService`（共享 Redis）。开始 / 完成流程在 `apps/server/libs/auth/src/modules/opaque/core/opaque.core.service.ts:140-260,390-460` 与 `apps/server/libs/auth/src/modules/opaque/user/opaque.user.service.ts:58-135`；`validateOpaqueUser` 读取 state → `opaque.server.finishLogin` → 写 sessionKey → `finally` 删除 state。
  - **待加固**：读取 state（`getOpaqueServerStateCache`）与删除（`delOpaqueServerStateCache`）是两个独立命令，不是原子消费；并发 / 多副本下两个请求可能同时读到同一 state。`AppTechCacheService` 已有原子 `take`（OAuth SSE bridge 在用），可改为 GETDEL / Lua 单次消费。
- **OAuth state**：`apps/server/libs/auth/src/modules/oauth/shared/oauth-state.service.ts` — `base64url(JSON{lang,nonce}).HMAC-SHA256` 签名 + Redis nonce `AUTH:OAUTH_STATE:<nonce>`（TTL 10 分钟），绑定 `deviceId` + `clientType`；消费用 `delAndCount`（Redis DEL 返回 1 才有效，天然一次性，并发只有一个赢家）。签名密钥复用 `app.session.secret`（`APP_SESSION_SECRET`）→ **所有副本必须同值**，否则 A 签发的 state 在 B 验签失败。
- **OAuth SSE 跨实例**：`apps/server/apps/api/src/modules/auth/modules/oauth/shared/oauth-sse-bridge.service.ts` — 结果键 `AUTH:OAUTH:SSE:<sha256(clientId) 前 32 hex>` TTL 30s，`take`（GETDEL）一次性消费 + 总线只广播 `channelHash`；只有持有本地 SSE 频道的实例才 GETDEL 并投递（`hasClientByHash` 检查）；控制器先本地投递再 `publishResult`（`publishToPeers` 避免本地二次消费）。`apps/server/libs/sse/src/sse.service.ts` 的 `clients` Map 是**连接注册表**（进程内合理，不是业务状态）。
- **login-intent / QR / 设备一键登录**：`apps/server/libs/auth/src/modules/login-intent/login-intent.ticket.service.ts` — 所有读写通过单键 / 多键 Lua 完成，注释明确「进程内无状态」；键族走 `getWalnutAdminCacheKey`（`apps/server/libs/const/src/app/cache.ts:42-54`：`AUTH:INTENT:{idHash}:STATE|VERIFIER|ATTEMPTS|EXCHANGE`、`AUTH:INTENT:WEB` 等）；失败 / 租约 / 终态墓碑都在 Redis Lua 中处理；Redis 故障向上抛（fail-closed）。
  - 限流：`apps/server/libs/auth/src/modules/login-intent/login-intent.rate.service.ts:159-190` 用 `cacheService.incr`（Lua 原子设 TTL）；各维度计数共享 Redis。
  - QR 服务：`apps/server/libs/auth/src/modules/login-intent/login-intent.qr.service.ts:145-156` 的 `expireAuditAt` 是**进程内 Map**，只用于状态轮询时的审计去重（注释明确不参与业务判定、不落 Redis、多副本重复记审计可接受）；不是业务状态。
  - 设备一键登录：`apps/server/libs/auth/src/modules/login-intent/login-intent.device.service.ts` 复用同一 Redis 票状态机；设备公钥 / 密钥数据在 PG（`device-key.service.ts`、`auth_device_key` 表），多实例共享 PG 天然一致。
  - QR Q4 SSE 未开始（[Auth 路线图](../roadmap/auth.md) / QR 计划：Q4 暂缓），当前轮询模型对 LB 友好；若将来加 SSE，应复用 OAuth SSE 的「Redis 结果键 + 总线 hash」模式。
- 其他登录相关状态：OTP 验证码 / 失败计数 / 设备锁 / 风控挑战标记等经 `AppTechCache*` 系列走共享 Redis；`AuthClientPolicyService` 60s 进程内缓存已有总线失效（§4）；`AuthAuditService` 的 `byType/byOutcome` 仅是进程内统计（非业务状态）。

### 多实例下会坏什么

- 共享 Redis / 同前缀是前提；若副本配置不同 Redis DB / `APP_CACHE_PREFIX`，OPAQUE、OAuth state、login-intent、SSE 结果键全部互不可见。
- OPAQUE state 非原子消费：两个并发 finish（尤其是灰度的两个副本）可能都通过 `finishLogin` 并各自签发会话；应在多实例 / 并发验收中钉住「同一 state 只成功一次」。
- OAuth state 的 HMAC 依赖 `APP_SESSION_SECRET`（cookie 签名同理依赖 `APP_COOKIE_SECRET`）：副本密钥不一致会导致回调 / 设备 cookie 随机失败，且难排查；需要配置一致性校验。
- OAuth SSE 依赖事件总线：若总线故障或关闭，回调实例与 SSE 实例不同时结果无法跨实例投递（30s 后过期）；`AUTH_EVENT_BUS_ENABLED=false` 回退时 OAuth 需要 sticky 或单实例。SSE 长连接还受 LB / nginx `/api/` 缓冲与默认 60s read timeout 影响（见 §5）。
- QR 过期的审计去重在多副本间会重复一条（设计接受）；若要严格一次，需要 Redis 标记，但当前不是正确性问题。
- 无其他隐藏的进程内登录状态（`AuthEventBusService` 的 dedupe Map 是消息去重，进程内即可）。

### 建议方案与量级

- OPAQUE state 消费改为原子 `take` / Lua（并保留「失败也消费」语义）；补双实例并发用例：同一 `(userName, deviceId)` 同一 finish 并发，仅一个成功。
- 配置一致性预检覆盖 `APP_SESSION_SECRET` / `APP_COOKIE_SECRET` / `AUTH_OPAQUE_SECRET` / JWT key ring 等；启动摘要 `[AuthConfig]` / `[AuthKeys]` 在多副本核对一致。
- SSE：给 `@Sse` 端点（github / gitee）补 nginx / LB 长连接配置（`proxy_buffering off`、合适 `proxy_read_timeout` 或 `X-Accel-Buffering: no`，并确认 LB 空闲超时）；或者在 runbook 记录 OAuth SSE 需要 sticky / 单实例回退条件。
- Q4 SSE（若立项）直接按 OAuth SSE 方案设计，不引入新进程内状态。
- 量级：OPAQUE 原子化 + 测试约 0.5 人日；SSE 配置 / 验证约 0.5 人日；主要是配置与演练。

### 依赖与顺序

- 共享 Redis / 同前缀属于 Phase 0–1 基础设施一致性；OPAQUE 原子化可在 Phase 1 或 Phase 3；SSE 长连接配置与 §5 一并做。

### 验收判据

- 双实例：A 发起 OPAQUE start，B 完成 finish 成功；并发同一 finish 只成功一次；state 过期 / 已消费返回 40103；
- 双实例：A 签发 OAuth state，B 回调消费成功；重放失败；`APP_SESSION_SECRET` 不一致时明确失败并可由预检捕获；
- 双实例：OAuth 回调在 A、SSE 连接在 B → 结果送达 B；非持有实例不消费结果键；总线关闭时行为与回退文档一致；
- 双实例：QR ticket create / status / scan / confirm / exchange 跨 A/B 正常（轮询）；设备 intent 跨实例正常；过期审计重复可解释；
- OAuth SSE 经 LB 长时间等待不被 60s 切断 / 缓冲。

## 9. 数据库 / RLS / 迁移、Redis 键空间与配置一致性

### 现状与证据

- **应用启动不跑迁移**：`apps/server/libs/db/src/pg.service.ts:15-35`（`synchronize: false`）；`apps/server/apps/cli/src/data-source.cli.ts:42-58`（`migrationsRun: false`、显式 `migration:run`、迁移连接用 `DATABASE_PG_USER` 管理角色）；文档 [数据库与初始化数据](../backend/postgresql.md) 明确「应用启动不自动跑迁移」。
- **部署链单次跑迁移**：`.github/workflows/deploy.yml:421-470` 在部署步骤中用 `docker compose run --rm -T backend ... migration:run`（或编程式 `runMigrations({ transaction: 'each' })`）执行一次，再 seed（`deploy/README.md`「参考数据注入」）；`ci.yml` 也有 `Apply migrations (fresh PG service)`。部署顺序是先 `up -d` 重建 backend/worker，再迁移 + seed（健康等待容忍启动期缺表；新库首启会有 AU-25 的 settings-cache null 告警）。
- **RLS 双角色 + 事务级 GUC**：运行时连接用 `DATABASE_PG_APP_USER/PASS`（`apps/server/libs/config/src/modules/pg.config.ts`，缺失启动失败，禁止回落管理角色）；迁移 / seed / export 用 `DATABASE_PG_USER/PASS`；`apps/server/libs/db/src/data-scope-rls.ts` 用 `set_config(..., true)` **事务级**写入 `app.data_scope.*`，不在连接/会话级残留；cron 无请求用户时必须 `runInWalnutSystemTransaction`（清理任务已按此实现）；RLS 迁移为 `1793360000000-DataScopePhase3Rls`。
- **Redis 键空间**：
  - `APP_CACHE_PREFIX` 默认 `WALNUT_CACHE`（`apps/server/libs/config/src/modules/app.config.ts:36-46`）；`getWalnutAdminCacheKey` 拼缓存其前缀；`APP_REDIS_DB` 默认 0；cache / login-intent / OAuth state / OPAQUE / SSE 结果键 / cron 锁都走该前缀。
  - 事件总线通道：`${APP_CACHE_PREFIX}_AUTH_EVENTS_V1`，可被 `AUTH_EVENT_BUS_CHANNEL` 覆盖（`event-bus.config.ts:57-64`）；总线自建连接读 `app.redis.{host,port,pass,db}`（`event-bus.service.ts:336-348`）。
  - 限流（Round 2 本地提交 `53fbd8c5`，未 push）：`${getWalnutAdminCachePrefix()}:THROTTLE:<digest>` 与 `:hits`。
  - Bull：`${app.cache.prefix}_BULL`（`apps/server/libs/queue/src/queue.config.ts:22-23`）。
  - 清理指标记录：**裸键** `AUTH:CLEANUP:<job>`（`apps/server/libs/const/src/app/cleanup.ts:91-99`），不带 `APP_CACHE_PREFIX`。
- **Observe-in-prod**：`apps/server/libs/config/src/validation.ts:491-522` 启动校验调用 `assertAuthObserveAllowedInProd`；生产禁止 observe（未设置 / 显式 observe 都拒），唯一豁免 `AUTH_ALLOW_OBSERVE_IN_PROD=1`（临时窗口，`apps/server/libs/config/src/utils/auth-enforce.ts:112-135`；决策见审计决策 `D-04`）；启动 `[AuthConfig]` 打印模式与来源。
- **共享密钥 / 配置**：`APP_SESSION_SECRET`（OAuth state HMAC 等）、`APP_COOKIE_SECRET`（签名 device cookie）、`JWT_ACCESS_TOKEN_SECRET` / `JWT_REFRESH_TOKEN_SECRET` 及 `*_PREVIOUS_KEYS` key ring、`AUTH_OPAQUE_SECRET`、MFA / RT / DEVICE_ID / USER_ID 加密根（`libs/config/src/validation.ts`、`utils/jwt-key-ring.ts`）必须跨副本一致；compose 里 backend 与 worker 挂载同一份 `./env/.env.production`（`deploy/docker-compose.yml:37-41,90-93`）。
- **新 env 模板缺口**：`apps/server/env-encrypted/.env.production` 只有 `APP_REDIS_DB` / `APP_CACHE_PREFIX` 注释；`AUTH_EVENT_BUS_*`、`INSTANCE_ID`、`APP_INSTANCE_ROLE`、`AUTH_SOCKET_RECONCILE_INTERVAL_MS`、`AUTH_RT_RETENTION_DAYS`、`AUTH_LOG_RETENTION_DAYS`、`AUTH_CLEANUP_DRY_RUN`、`METRICS_*` 等尚未写入模板（R3-B1-W-03 / B2-W-01，密文由密钥所有者重加密）；`AUTH_CAP_TOKEN_STORE` 待新增。

### 多实例下会坏什么

- **并发迁移**：若每个副本启动 / init 都跑 `migration:run`，TypeORM 迁移表无分布式锁，可能出现重复建表 / 冲突 / 半迁移；当前靠「显式命令 + deploy 单次」保证，多实例必须保持单点执行（独立 job / initContainer / CI 步骤 + 互斥锁）。
- **滚动发布 schema 不兼容**：滚动 / 金丝雀期间新旧代码并存；同一发布里做「删列 / 改名 / 收紧 CHECK / NOT NULL / 改 RLS 策略」会让旧副本报错或写入被拒。需要 expand/contract：先加新结构（可空 / 默认兼容）→ 双写或回填 → 切读 → 下一版再删旧结构；RLS 策略变更也要让旧查询在过渡期可工作。
- **seed / bootstrap 与迁移竞态**：新库首次启动时 worker / api 在表创建 / seed 完成前就会启动并报「relation 不存在」/ settings null（AU-25）；多实例滚动时不要在新 schema 迁移 + seed 完成前把新副本加入流量。
- **重复启用迁移 / 同步**：任何副本误开 `migrationsRun` 或 `synchronize` 会在多实例下放大为并发 DDL 冲突；当前 `false` 要作为硬约束保持。
- **RLS 面**：运行时角色必须存在于每个副本连接的 PG（同一库）；事务级 GUC 本身对连接池 / 多实例安全；但新增系统任务 / 清理若漏走 `system` 事务会在所有实例静默 0 行；迁移 / seed 用管理角色天然绕 RLS，不要把这些路径接到运行时角色。
- **配置不一致**：
  - `APP_CACHE_PREFIX` / `APP_REDIS_DB` / `AUTH_EVENT_BUS_CHANNEL` 不一致 → 会话键 / 设置 / 策略 / 事件总线 / 限流计数各自分裂（表现为随机 40101、设置不生效、限流可绕过）；
  - `INSTANCE_ID` 相同 → 事件总线互相跳过（§4）；
  - `AUTH_ADMISSION_MODE` 或 `AUTH_ALLOW_OBSERVE_IN_PROD` 在副本间不一致 → 部分副本 enforce、部分 observe（rollout 期间权限结果随机 / 审计 `would_deny` 混杂）；
  - 密钥 / key ring 不一致 → 跨副本签发 / 验签 / cookie 解签随机失败；轮换期 `*_PREVIOUS_KEYS` 未同步到所有副本会提前淘汰旧 token；
  - 模板缺少新 env 文档 → 多副本运维漏配；
  - 清理裸键 `AUTH:CLEANUP:<job>` 在共享 Redis DB 的多环境间冲突（需环境隔离 DB）。
- **XFF / 真实 IP**：§2 已述；LB 加入后 nginx 覆盖 XFF 为 `$remote_addr` 会把所有人识别为 LB IP，既是限流问题也是审计 / 风控 IP 维度问题。

### 建议方案与量级

- 迁移：
  - 保持应用启动不迁移；多副本上线把 `migration:run` 固化为单独一次性 job（带 PG advisory lock 或编排层串行），先迁移 + seed 再滚动副本；
  - 写一页「多实例滚动发布 schema 兼容规则」（expand/contract、破坏性变更拆两版、RLS 迁移兼容旧查询、禁止在应用进程里跑 DDL）；
  - 在 CI / pre-commit 保持对迁移的审查与 `synchronize`/`migrationsRun` 的零容忍。
- 配置一致性：
  - 新增部署 preflight（脚本或 runbook 检查清单）：每个副本的 `APP_REDIS_HOST/PORT/DB`、`APP_CACHE_PREFIX`、`AUTH_EVENT_BUS_CHANNEL`、`INSTANCE_ID` 唯一、`APP_INSTANCE_ROLE`、`WORKER_STANDALONE`、`AUTH_CAP_TOKEN_STORE`（未来）、`AUTH_ADMISSION_MODE`、`AUTH_ALLOW_OBSERVE_IN_PROD`、`METRICS_*`、密钥指纹（不打印明文）；
  - 由所有者把新 env 写入 `env-encrypted/` 模板并重加密（含 R3-B1/B2 已引入项与未来 `AUTH_CAP_TOKEN_STORE`）；
  - 启动日志继续输出 `[AuthConfig]` / `[AuthKeys]` / `[Instance]`，部署后核对每个副本一致；
  - LB 后配置 nginx realip 与 `APP_TRUST_PROXY_HOPS`，并演练伪造 XFF 拦截。
  - Redis 键空间文档化：把 `AUTH:CLEANUP:*` 等裸键与缓存前缀键分列；强制不同环境使用独立 Redis DB / 实例；检查所有 Redis 连接入口（cache、event bus、Bull、throttler）同源配置。
- 量级：preflight 脚本 + runbook + env 模板（1–2 人日）；schema 流程主要是发布纪律与评审（每次变更按规则执行）；RLS 本身无需改造。

### 依赖与顺序

- Phase 0 的配置 / 发布契约；与 §2 的真实 IP、§5 的 LB 拓扑、§7 的实例日志一起落地。

### 验收判据

- 多副本下只有一处执行迁移 + seed；重复执行幂等（0 pending）；禁止应用启动迁移的检查保持通过；
- 模拟 expand → switch → contract 三版滚动发布：旧 + 新副本在过渡期均可读 / 写，无 5xx / 数据损坏；
- preflight 能机械拦住：`INSTANCE_ID` 重复、Redis DB / 前缀 / 总线通道不一致、`WORKER_STANDALONE` 缺失、混合 `AUTH_ALLOW_OBSERVE_IN_PROD`、`DATABASE_PG_APP_USER` 缺失；
- 所有副本 `[AuthConfig]` / `[AuthKeys]` / `[Instance]` 一致（除实例 id / role）；RLS 查询 / 系统任务在双副本结果一致；清理裸键串环境问题有明确隔离方案。

## 10. 可观测性：指标聚合、审计完整性与日志关联

### 现状与证据

- **指标**：`/internal/metrics`（opt-in `METRICS_ENABLED`、`METRICS_TOKEN` >= 32、Bearer、raw Express；`metrics.composition.ts`）；每进程独立 `Registry`（`metrics.service.ts:10-24` 注释「不做跨实例聚合，由 Prometheus 按 target 抓取并补 instance/pod 标签」）；指标定义与标签白名单在 `metrics.const.ts` / `auth.metrics.ts`；R3-B1/B2 指标覆盖事件总线 / reconcile / 清理；清理指标通过共享 Redis 键在 scrape 前读回（`cleanup.metrics.ts`）。
- **抓取样本仍是单目标**：[审计与指标](../backend/permissions/audit-metrics.md) 与 R3 计划的 scrape 示例均为 `targets: ['backend:3000']`；`deploy/docker-compose.yml` 内没有 Prometheus 服务（抓取侧在编排外 / 外部运维）。
- **指标缺口**：`walnut_auth_sessions_active` Gauge 与 `setActiveSessions()` 已定义（`auth.metrics.ts:403-411`），但生产代码无调用（只有测试调用；R3-B0-W-01 / B2-W-02 仍登记）。
- **日志**：winston JSON（文件按角色输出；`LoggerMiddleware` 用 `req.id` 写 `requestId`，ALS 注入；`IdMiddleware` 每个请求生成新的 `requestId` 并回写 header `RequestHeaders.ID`，不读取上游传入 id）。`deploy/docker-compose.yml` backend 挂 `./logs`，worker 因共享文件名轮转冲突单独挂 `./logs/worker`——**多 api 副本若同机共享 `./logs` 会重演同样的文件轮转互踩**。
- **实例标识**：日志文件 JSON 只有 `timestamp/level/message/context/requestId/...`（`apps/server/apps/api/src/modules/techniques/logger/index.ts:56-113`），无 `instanceId` / `role`；事件总线日志有 `instanceId`，信封带 `id/instanceId/at`。
- **审计**：`sys_log_auth` 由 `SysLogAuthSharedService.recordAuth` 落 PG（`apps/server/libs/system/src/logs/auth/shared/log.auth.shared.service.ts:170-320`）；实体列为 `ip/location/os/browser/user_id/user_name/identifier/success/msg/type/device_id/client_type/realm/authenticated_at`（`log-auth.entity.ts`），**无 `request_id` / `instance_id`**；`AuthAuditService` 是结构化日志 `[AuthAudit]` + 进程内计数 Map（`auth-audit.service.ts:115-165`），仅在当前进程累计，不是跨实例总数；`sys_log_auth` 写入是请求内 await；清理任务不写 `sys_log_auth`（只写 `[CleanupTaskLog]` + 指标）。审计表追加型、uuidv7 主键由 DB 生成，多实例写入无序列冲突。

### 多实例下会坏什么

- **指标漏抓 / 误聚合**：只抓 `backend:3000` 会漏副本；每实例 Counter 独立计数，若告警按单实例值或求和公式错误会漏报 / 误报；重启清零 Counter（Prometheus 能处理 counter reset，但基于绝对值的阈值告警会抖）。
- **Gauge 语义混合**：清理任务 Gauge 是所有实例从同一 Redis 键读出的同一值 → 每个 target 重复导出；应选 `max by (job)` / 任一实例。`sessions_active` 即使接入，也应由共享 PG 聚合计数（各实例算同一全局值）而非本实例计数。`event_bus_up` / `socket_reconcile_last_success` 是每实例语义，必须按实例告警（`walnut_auth_event_bus_up == 0` 等不能只看聚合值）。
- **日志无法区分副本**：同机多副本共享日志目录会互相覆盖 / 轮转冲突；文件 / 日志聚合中没有 `instanceId`，排障时无法判断某条 `[AuthAudit]` / `[CleanupTaskLog]` / 总线日志来自哪个副本；`requestId` 只在请求内经 ALS 注入，后台任务 / socket / 总线没有请求上下文（总线信封有 id，但日志行未打印信封 id / instanceId）。
- **审计关联困难**：`sys_log_auth` 没有 `requestId` / `instanceId`，与请求日志（`Request Start/End`、异常日志）、总线事件、清理日志之间只能靠时间 / userId / deviceId / IP 关联；`AuthAuditService` 的进程内计数在多副本下不能相加当作全局总量。
- **跨实例链路排障**：无 OTel tracing（R3 非目标），多实例下一次登录可能横跨 API A 的 OAuth 回调、SSE B、后续刷新 C，缺少统一的 trace / correlation id 串联。

### 建议方案与量级

- **Prometheus 抓取 / 聚合**：
  - 抓取配置改为覆盖全部 api 副本（服务发现 / 静态 target 列表按部署生成；`METRICS_TOKEN` 同源或按 target）；relabel 保留 `instance` / `pod` / `role`；
  - 告警与看板明确区分：Counter 用 `sum by (job)` 聚合速率；共享 Gauge（cleanup）用 `max by (job)`；实例级 Gauge / up（`walnut_auth_event_bus_up`、reconcile、`up`、内存）按实例告警；
  - 公网 / LB 入口继续确保 `/internal/` 404（现有 nginx 规则 + post-verify；LB 若绕过 nginx 需网络隔离）。
- **日志**：
  - 在 winston formatter / default meta 加 `instanceId` 与 `role`（来源 `INSTANCE_ID` / `APP_INSTANCE_ROLE`，与事件总线同源）；后台任务日志（`[CleanupTaskLog]`、`[AuthAudit]`、总线、reconcile）打印实例标识；
  - 多副本日志目录按实例隔离，或改为 stdout + 集中采集（推荐后者）；至少避免多个容器共写同一 host 目录；
  - 入口支持上游 / LB 传入的 `X-Request-Id`（校验形态后复用，没有才生成），响应与日志继续回显，方便 LB / 前端串链条（这是可选项，不是多实例硬阻塞）。
- **审计与关联**：
  - `sys_log_auth` 保持 PG 真源；如需精确关联请求日志，后续可加 `request_id` / `instance_id` 列（expand-only 迁移，可空，先写后回填/查询，不改现有列语义）；
  - 或在 runbook 记录「无 requestId 时的关联方法」：`authenticated_at` 时间窗 + 会话 / userId / deviceId / IP 匹配请求日志与审计；结构化日志的 `requestId` 回显沿用现有响应包装；
  - `AuthAuditService` 计数明确标注「仅本进程诊断用」，全局统计看 `[AuthAudit]` 日志采集或后续改用 Prometheus Counter（加标签需过白名单）；
  - 接上 `walnut_auth_sessions_active`（api 周期从 PG 统计或 scrape 时查一次；写清所有实例得到同一全局值，聚合取 max）。
- 量级：抓取 / 告警 / 日志字段与目录调整约 1–1.5 人日；审计加列若做（含迁移 + 测试 + 文档）约 1 人日，可延后至 P2；`sessions_active` 接入约 0.5 人日。

### 依赖与顺序

- 抓取 / 聚合、日志 instanceId、清理指标聚合属于 Phase 0/3；审计加列属可延后项（Phase 3/后续）。
- 与 §7 实例启动日志共用同一实例标识常量。

### 验收判据

- 2 副本时 Prometheus 能抓到两个 target；`sum by (job)` 计数器正确反映全量；`walnut_auth_event_bus_up` / reconcile 可按实例告警；cleanup Gauge 聚合不重复计数；
- 日志每行可按 `instanceId` 区分副本，`requestId` 在请求内可串联 `Request Start/End` 与业务日志；多副本不再共享同一日志目录；
- 提供审计关联 runbook 并演练一次（从 `sys_log_auth` 行定位到请求日志 / 总线事件）；`AuthAudit` 进程内计数不被误当成全局值；
- `sessions_active` 若接入，所有实例值一致且聚合后不翻倍（或明确不接入的理由）。

## 11. 测试与验证清单（多实例上线前）

### 现状与证据

- **已有**：`apps/server/apps/api/test/integration/auth/multi-instance.auth.int-spec.ts`（同进程创建两个 Nest app、不同 `INSTANCE_ID`、真实 PG + Redis；覆盖跨实例踢人 / av 变更 / 策略失效 / OAuth SSE / 重复乱序未知版本 / 订阅重连 / reconcile 收敛 / 单实例本地撤销；不执行 `FLUSHDB`/`FLUSHALL`）；`auth-cleanup.pg.int-spec.ts`（清理幂等 / 锁 / RLS）；`auth.metrics.pg.int-spec.ts`；`throttle.storage.int-spec.ts`（Round 2 本地提交 `53fbd8c5`，未 push）；`deploy/post-verify.sh` 与脚本测试；`pnpm walnut prepush` 门禁。
- **缺口**：没有真实多进程 + nginx/LB 拓扑；没有 CAP 双副本、appSettings 失效、throttler 经 HTTP 的双副本用例；没有滚动发布 / 金丝雀 / 迁移新旧并行；没有 Redis 抖动 / 重启、worker 挂掉 / 双 worker、LB 真实 IP / XFF、SSE 经 LB 的演练；没有多实例日志 / 指标聚合验收。

### 建议验证矩阵

**A. 自动化集成（进 `test:integration` / `test:security` 或独立 `test:multi-instance`，进 CI）**

| 场景                                               | 断言                                                                                                                    |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| 双实例会话撤销 / authz bump / 策略失效 / OAuth SSE | 复用并保持现有 `multi-instance.auth.int-spec.ts` 全绿；新增「重连后缓存失效」断言                                       |
| 双实例 appSettings                                 | A `setAppSettings` / 刷新 setting → B 读到新值；worker 写入 → API 读到；删除缓存 → 同步失效                             |
| 双实例 CAP（Redis 模式）                           | A 签 challenge / redeem，B 校验成功；token 二次校验失败；并发校验仅一个成功；Redis 不可用 fail-closed                   |
| 双实例 throttler                                   | 两点共用配额（现有 `throttle.storage.int-spec.ts` 语义）；HTTP 路由级（全局 / OTP / OPAQUE / CAP 动态桶）跨实例计数一致 |
| 双实例 OPAQUE                                      | start A / finish B 成功；同一 state 并发 finish 仅一个成功                                                              |
| 双实例 OAuth / QR / device                         | state 跨实例消费；QR 轮询 create/scan/confirm/exchange 跨实例；设备 intent 跨实例；重放拒绝                             |
| 双实例清理任务                                     | 并发触发一次执行一次跳过；只读任务重复不破坏指标；RLS system 事务生效                                                   |
| 单实例回退                                         | `AUTH_EVENT_BUS_ENABLED=false` 仍本地撤销 / socket 断开；`AUTH_CAP_TOKEN_STORE=file` 单实例正常                         |

**B. 真实多进程 + LB / staging 演练（记录「期望 / 实际 / 耗时 / 回滚」）**

| 编号 | 演练                   | 步骤                                                        | 期望                                                                                     |
| ---- | ---------------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| D1   | 双副本踢人             | 2 api + 1 worker + nginx upstream；用户在 B 建 WS；A 踢 sid | B ≤1s `FORCE_QUIT` + 断连；旧 AT 下一请求 40101；A/B 审计各一条                          |
| D2   | 总线故障降级           | `CLIENT KILL TYPE pubsub` 或阻断订阅；A 踢人；恢复          | A 本地立即断；B 不早于 reconcile 周期断开（≤60s）；恢复后 `bus_up=1`、reconnect 触发失效 |
| D3   | 策略重载               | A 改策略；B 登录 / 刷新                                     | B 下一次请求使用新策略；回滚恢复                                                         |
| D4   | 清理并发 / 失败        | 同时触发两次清理；mock 一次失败                             | 一次执行一次跳过；失败计数 +1 / 下次归零；dry-run 不删                                   |
| D5   | Redis 重启 / 抖动      | staging 重启 Redis；观察                                    | readiness 503 → 恢复；认证 fail-closed；总线重连；reconcile 收敛；无限流放行；无 PG 损坏 |
| D6   | CAP 跨副本             | A 签 challenge，B 校验；file 模式下预期失败                 | redis 模式互认；file 模式失败作为前置证据；回滚切 file 可恢复                            |
| D7   | setting 跨实例         | A 改 setting（或 worker 重写）；B 读配置                    | B 秒级生效；总线断时按退化窗口 / 重连恢复                                                |
| D8   | 限流跨副本             | 两副本并发打登录 / OTP 接口                                 | 总放行量符合单一配额；重启不重置                                                         |
| D9   | 滚动发布 / 金丝雀      | 先加 1 个新版本副本并导流；观察后滚动其余；必要时回滚       | 新旧副本并存无 5xx / 鉴权错；事件总线 / DB schema / 配置兼容；回滚步骤可用               |
| D10  | worker 故障 / 重启     | 停 worker 一段时间再起；或短暂双 worker                     | api 启动 / 运行告警可见；清理 / 预热停摆可观测；恢复后幂等、无双删 / 连环换 key          |
| D11  | 迁移新旧并行           | 用 expand→switch→contract 样例迁移做两版滚动                | 过渡期旧新副本均读写正常；仅单点执行迁移                                                 |
| D12  | LB 真实 IP / XFF       | 在 nginx 前放 LB，伪造 XFF 请求                             | 限流 / 风控 / 审计看到真实客户端 IP；伪造值无效                                          |
| D13  | 优雅下线 / 长连接      | 滚动重启某 api 副本；WS 空闲 >10min；SSE 等待               | readiness 先 503 摘流；WS 断开后自动重连；无 5xx 雪崩；长连接 / SSE 不被 LB 默认超时掐断 |
| D14  | 指标 / 日志 / 审计关联 | 抓取全部副本；触发一次登录 / 踢人                           | 指标按实例可见且聚合正确；日志带 instanceId / requestId；能从审计行定位请求日志          |

**C. 故障场景重点**

- **单副本挂掉**：LB 健康检查摘除；HTTP 请求不受影响（共享 Redis / PG 状态）；WS 客户端重连到其他副本；事件总线订阅数减少但不影响消息语义；清理 / worker 不受影响（若挂的是 worker 见 D10）。
- **Redis 抖动 / 重启**：`/health/ready` 503 → 摘流；认证 fail-closed（不放行）；总线 publish 失败只记指标、恢复重连触发 reconcile / 缓存失效；throttler fail-closed；CAP redis 模式 fail-closed；清理任务 fail-open 仅幂等执行；禁止 `FLUSHDB` / `FLUSHALL`。
- **滚动 / 金丝雀**：先确认数据库 schema 向后兼容、事件总线信封版本兼容（当前 `v: 1`；破坏性变更换 channel 后缀并双发）、共享配置一致；一次只变更一类角色（先 worker 契约 / 再 api 滚动）；金丝雀期观察 `walnut_auth_security_errors_total`、40120/40124、事件总线失败率、5xx、登录成功率、清理任务 `last_success`。
- **回滚矩阵**（多副本下必须**全副本一起切**，混合配置比不回滚更危险）：

| 开关          | 回滚动作                                        | 多副本注意事项                                                                                            |
| ------------- | ----------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| 事件总线      | `AUTH_EVENT_BUS_ENABLED=false`                  | 全副本关闭；本地撤销仍生效；socket 靠 reconcile；OAuth SSE 需 sticky / 单实例；settings memo 仍按 §3 退化 |
| 指标端点      | `METRICS_ENABLED=false`                         | 全副本；抓取端同步移除 target；公网 404 仍成立                                                            |
| CAP 存储      | `AUTH_CAP_TOKEN_STORE=file` + **全副本重启**    | 不可混合 file / redis；未消费 token 丢失，用户重过 CAP                                                    |
| 清理 dry-run  | `AUTH_CLEANUP_DRY_RUN=true`                     | 只影响新增清理任务；RT purge / 过期撤销不受影响（见 R3 计划）                                             |
| 入口 / socket | 回退旧镜像 tag + 恢复 nginx upstream            | 旧镜像仍需兼容当前 DB schema 与事件总线 v1；确认 WS 客户端兼容                                            |
| 发布回滚      | 重新部署上一 tag（`deploy/README.md` 回滚步骤） | 同 schema 兼容原则；先摘流再替换副本                                                                      |

### 验收判据

- 自动化：A 组全部场景进固定测试清单并在 CI / prepush 可重复通过（不依赖人工本机脚本）；
- 演练：B 组在 staging / 预发执行并记录结果、耗时、回滚；生产只做只读检查；
- Go/No-Go：所有 P0 阻塞项关闭、无未处理 P0/P1、回滚矩阵每项演练过、文档从「单实例」口径更新为「多副本 + 回滚」口径。

### 依赖与量级

- 自动化用例随各 Phase 同步新增（新双实例 spec 约 2–4 人日，含夹具）；staging D1–D14 演练与记录约 1–2 天，必须在 Phase 0–3 完成后执行；真实多进程 + LB 夹具如受同进程双实例限制，可复用 `multi-instance.auth.int-spec.ts` 的隔离租约（每轮独立 PG 库 + Redis 逻辑库 / `APP_CACHE_PREFIX`），必要时升级为两个 Node 子进程。

## 12. 如果要开始：建议顺序与阻塞项

### 阻塞项（Go / No-Go 判据）

**P0 —— 未关闭前不得把 api 副本数扩到 >1：**

1. **CAP token 共享存储**（§1 / R3-B3 §5.1）：不解决 = 登录 CAP 校验随机失败（40116 / 40117 风暴）。
2. **appSettings 跨实例失效**（§3 / R3-B1-W-01）：不解决 = 授权模式、CAP 配置、forceQuit、登录开关在不同副本永久漂移，且 worker 预热 / 刷新不会传到 API memo。
3. **限流共享存储**（§2 / `AU-06`）：Round 2 本地提交 `53fbd8c5` 已实现并附测试，但尚未 push / 复核；合入并验证前按进程内存储视为阻塞（阈值随副本放大 / 可绕过）。
4. **部署与配置契约**（§7 / §9）：所有 api `WORKER_STANDALONE=true`、唯一 worker、唯一 `INSTANCE_ID`、全副本同一 Redis 实例 / DB / 前缀 / 总线通道、同一 `AUTH_ADMISSION_MODE` / `AUTH_ALLOW_OBSERVE_IN_PROD` / 密钥与 key ring；`[Instance]` 启动日志与 preflight；迁移单次执行 + expand/contract 规则。
5. **入口负载均衡与 socket 策略**（§5）：nginx / LB upstream 覆盖 3000 与 5173 全部副本；客户端固定 `transports: ['websocket']` 或 LB sticky 二选一；LB 长连接超时与 SSE 缓冲配置；LB 后真实 IP / trust proxy 配置（§2）。
6. **Socket 房间广播决策**：若业务要求监控强退 / lock / unlock 等 `sendToUserRoom` 通知跨实例，必须加 Redis adapter；若仅要求认证撤销跨实例，现有总线 + reconcile 可接受（需产品书面确认）。

**P1 —— 应在放量前完成，可在小流量金丝雀期间并行补齐：**

7. 事件总线重连回调统一失效 policy / settings 缓存（§3 / §4）。
8. OPAQUE state 原子消费（§8）；OAuth SSE 长连接经 LB 的缓冲 / 超时（§5 / §8）。
9. 日志 `instanceId` / `role`、多副本日志目录隔离、审计关联方式（§10）；Prometheus 多 target 抓取与聚合告警、清理指标聚合规则、`sessions_active` 接入（§10）。
10. worker 心跳 / 存活告警与启动顺序（§7）；env 模板补齐新变量（密钥所有者重加密）。
11. 文档回写（R3-B4）：[安全模块](../backend/modules/security.md) CAP 段落、[数据域与 techniques](../backend/modules/system-data.md) appSettings / cron 段落、[Token 与会话](../backend/permissions/token-session.md)、[审计与指标](../backend/permissions/audit-metrics.md) 的抓取与聚合口径、[Auth 路线图](../roadmap/auth.md)、`deploy/README.md`。

### 建议实施顺序（量级估算，不是承诺）

| 阶段                           | 内容                                                                                                                                                                                      | 对应条目                            | 依赖                      | 量级                                 |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- | ------------------------- | ------------------------------------ |
| Phase 0 决策与预检             | 确认目标拓扑（LB / k8s / compose）；定 socket 传输与房间广播口径；补 `[Instance]` 日志、配置 preflight、env 模板、指标抓取目标清单；复核并合入已提交的限流实现（`53fbd8c5`）或明确顺延    | §2（合入）、§5（决策）、§7、§9、§10 | 所有者拍板                | 1–2 人日                             |
| Phase 1 状态一致性             | appSettings 跨实例失效 + 重连缓存失效（含测试）；限流共享存储收口；CAP Redis 存储开关 + 适配器 + 双副本测试 + 回滚说明                                                                    | §3、§2、§1、§4（重连）              | Phase 0；R3-B1 总线已就绪 | 3–5 人日                             |
| Phase 2 入口与实时通道         | nginx / LB upstream（3000 / 5173）、长连接与 SSE 配置；admin / desktop `transports: ['websocket']`；LB 真实 IP / XFF 与 trust hops；必要时 `@socket.io/redis-adapter`；优雅摘流与重连验证 | §5、§8（SSE）、§2（XFF）            | Phase 0 拓扑决策          | 2–4 人日（加 adapter 另计 2–3 人日） |
| Phase 3 任务 / 数据 / 观测收口 | worker 单副本契约与心跳 / 启动顺序；迁移单次执行与 expand/contract runbook；OPAQUE 原子消费；日志 instanceId / 指标聚合 / 审计关联；`sessions_active` 接入                                | §6、§7、§8、§9、§10                 | Phase 1/2 可并行          | 2–4 人日                             |
| Phase 4 验证与收口（R3-B4）    | staging 真实多进程 + LB 演练 D1–D14；金丝雀 / 回滚演练；文档回写；Go/No-Go 评审                                                                                                           | §11                                 | Phase 0–3                 | 2–3 人日                             |

> 与 R3 计划的对应：R3-B3（多副本前置）≈ Phase 0–2 的 CAP / appSettings / socket / 实例日志部分（计划估算 3–5 人日）；R3-B4（runbook 与演练）≈ Phase 3–4（2–3 人日）。本清单额外拆出了 throttler（AU-06）、OPAQUE 原子消费、LB 真实 IP、指标聚合与日志关联等 R3 原文未展开的面，量级会高于只做 B3/B4。

### 关联台账维护建议（本次不改台账）

- `AU-18`（R3-B3/B4）：建议所有者确认排期时在原因 / 触发条件一栏补本文链接，作为「多实例前置清单」入口；本次文档不修改台账状态。
- `AU-06`（限流共享存储）：已随 Round 2 本地提交 `53fbd8c5` 实现并关闭台账（本地分支，未 push）；若未 push / 合入，则本文 §2 继续按阻塞处理。
- R3 计划文末 `R3-B1-W-01` / `R3-B1-W-02`（appSettings 未发布、socket transports / nginx 超时）中，nginx 长连接超时在当前代码已存在（`frontend.conf:99-100`，早于 R3 计划基线），可在 R3-B4 文档回写时修正该条描述；其余状态本次不替 R3 计划改结论。

### 复核本文状态的快速检查（只读）

```bash
# CAP 存储仍为 file / 无切换开关
git grep -n "tokens_store_path\\|AUTH_CAP_TOKEN_STORE\\|WALNUT_ADMIN_CAP_TOKEN_STORE_PATH" -- apps/server

# app.setting.changed 是否已有发布点（目前应只有类型 / 映射 / 测试）
git grep -n "app.setting.changed" -- apps/server

# 限流存储是否已提交（Round 2 本地提交 53fbd8c5，未 push）
git grep -n "RedisThrottlerStorage\\|throttler.*storage" -- apps/server

# 启动实例日志 / 主机标识
git grep -n "\\[Instance\\]" -- apps/server

# 客户端 socket transports 与 nginx upstream
git grep -n "transports" -- apps/admin/src/socket apps/desktop/src
git grep -n "proxy_pass.*backend\\|upstream " -- deploy/nginx/conf.d

# 迁移自动执行开关（应保持 false）
git grep -n "synchronize\\|migrationsRun" -- apps/server/libs/db/src/pg.service.ts apps/server/apps/cli/src/data-source.cli.ts
```

> 2026-12-17 提醒：上面这段是**评估期的只读复核命令**；当前代码已实现 `AUTH_CAP_TOKEN_STORE`、`app.setting.changed`
> 发布、`[Instance]` 日志、socket `transports` 与 `upstreams.conf`，执行结果应与「评估期预期」相反；最新核对项见 §13.1。

## 13. 2026-12-17 实施状态与发布运维检查单

### 13.1 工程实现状态（已关闭 AU-18；ADR 0047）

| 能力                     | 实现落点                                                                                                                                                                                                                                   | 验证 / 证据                                                                                                                                   |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| CAP 共享存储             | `apps/server/libs/security/src/cap/cap.storage.ts`、`cap.service.ts`；`AUTH_CAP_TOKEN_STORE=file \| redis`（prefix / TTL 上限 / 2s 超时 / GETDEL / fail-closed，不回退 file）                                                              | `libs/security/src/cap/__tests__/cap.storage.spec.ts`、`cap.service.spec.ts`；`multi-instance.auth.int-spec.ts` CAP 跨实例 / 断线 fail-closed |
| 设置 / 策略跨实例失效    | `appSettings.cache.ts`（`app.setting.changed` + 重连清空 + 60s TTL）；`policy-center-runtime.cache.ts`（`auth.policy.changed` + 重连 + 2s TTL）；`client-policy.service.ts`（`auth.client_policy.changed` / `auth.policy.changed` + 重连） | `appSettings.cache.spec.ts`、`policy-center-runtime.cache.spec.ts`、`client-policy.readiness.spec.ts`、`multi-instance.auth.int-spec.ts`      |
| OPAQUE state 原子消费    | `apps/server/libs/cache/src/service/opaque.cache.ts` 的 `takeOpaqueServerStateCache`（GETDEL）                                                                                                                                             | `opaque-boundary.api-spec.ts` 并发 finish / 重放；`multi-instance.auth.int-spec.ts` 双实例并发 state                                          |
| 实例身份 / 日志          | `resolveAuthEventBusConfig()`：instanceId / role / channel 派生；`apps/server/apps/api/src/main.ts` / worker `formatInstanceSummary`；winston `instanceId` / `role`                                                                        | `libs/config/src/__tests__/auth-runtime-summary.spec.ts`、`event-bus` 单测、`fresh-startup-logs.server-e2e.spec.ts`                           |
| worker 心跳              | `apps/server/libs/cache/src/service/worker-heartbeat.service.ts`（`AUTH:WORKER:HEARTBEAT`，15s / 45s TTL；关闭删键）                                                                                                                       | `worker-heartbeat.service.spec.ts`                                                                                                            |
| socket / nginx / compose | `apps/admin/src/socket/index.ts` 固定 websocket；`deploy/nginx/conf.d/{upstreams,api,frontend}.conf`；`deploy/docker-compose.yml` 注释（CAP 模式、日志目录、worker 单副本）                                                                | 配置审查 + 三端 / 本地验证；真实 LB 拓扑待 staging                                                                                            |
| 活跃会话 / 监控基线      | `libs/observability/src/metrics/session.metrics.ts`（scrape 时 PG 聚合）；`libs/auth/src/modules/policy-center/policy-center.observation.ts` 与 CLI；`deploy/monitoring/{prometheus.yml,alerts.yml,dashboard.json}`                        | `session.metrics.spec.ts`、`policy-center.observation*.spec.ts`、`auth:observation:report`；Prometheus 生产抓取待运维                         |
| 优化 / 降级              | admin socket 固定 websocket；事件总线重连回调清缓存；`AUTH_EVENT_BUS_ENABLED=false` 退化进程内；单实例 `file` 默认保持兼容                                                                                                                 | 双实例 + 单实例回归（`multi-instance.auth.int-spec.ts` 末例）                                                                                 |

### 13.2 触发条件（仍有效）

1. 单实例 api 成为容量 / 连接数 / CPU 瓶颈，需要横向扩容而不是继续垂直升级；
2. 要求后端零停机滚动发布；
3. 迁移到 Kubernetes / 多节点 / 多可用区，或要求后端无单点故障（SLA / 合规）；
4. 需要将 api 与 worker 独立跨主机部署并分别扩容；
5. 压测证明单实例无法满足目标并发 / 可用性指标。

> 仅为提高吞吐时可先做的非多实例手段：垂直升配、独立 worker（1 api + 1 worker）、优化慢查询 / 连接池；这些不需要多副本。

### 13.3 发布前外部检查单（未执行，不声称通过）

- [ ] **拓扑**：确定 api 副本数、worker 单副本、共享 PG / Redis 拓扑与故障域；确认 LB 健康检查与摘流。
- [ ] **配置一致性**：所有 api 副本同一 `APP_CACHE_PREFIX` / Redis DB / `AUTH_CAP_TOKEN_STORE=redis`（或全 file 单实例）；
      同一事件总线开关、`AUTH_ADMISSION_MODE`、密钥 / key ring（新 key 先放全副本 previous → 重启 → 再切 current）、
      `APP_TRUST_PROXY_HOPS`；禁止副本间 CAP / 总线混合模式。
- [ ] **nginx / LB**：把全部 api 与 socket 副本加入 `upstreams.conf`（或服务发现）；SSE location 保持 `proxy_buffering off` /
      长超时 / 安全头；LB 前置时配置 nginx `set_real_ip_from` / `real_ip_header` 或与 `APP_TRUST_PROXY_HOPS` 对齐，
      验证伪造 XFF 不影响限流 / 风控 / 审计真实 IP。
- [ ] **Socket 产品决策**：确认是否只需要认证撤销跨实例（现有总线 + reconcile 足够）；若业务需要房间广播
      （监控强退 / lock / unlock 等 `sendToUserRoom` 跨实例），再立项引入 `@socket.io/redis-adapter` 并演练。
- [ ] **日志 / 心跳监控**：同机多 api 不能共用日志目录（按实例隔离或 stdout 集中采集）；监控检查
      `${APP_CACHE_PREFIX}_AUTH:WORKER:HEARTBEAT` 存在 / TTL；Prometheus 抓取全部 api target，告警规则按
      Counter `sum by (job)`、共享 Gauge `max by (job)`、实例 Gauge 保留 `instance`。
- [ ] **staging 演练**：按 §11 执行 D1–D14（跨副本踢人 / 总线故障 / 策略重载 / 清理并发 / Redis 抖动 / CAP 跨副本 /
      setting 跨实例 / 限流跨副本 / 滚动 & 金丝雀 / worker 故障 / 迁移并行 / LB 真实 IP / 优雅下线 / 指标日志审计关联），
      记录期望 / 实际 / 耗时 / 回滚。
- [ ] **滚动与回滚**：确认 schema expand→switch→contract 兼容；先 worker 契约再 api 滚动；回滚矩阵全副本一起切；
      准备上一 tag 回退与 nginx upstream 摘流步骤。
- [ ] **30 天生产观察**：按 Runbook §5.2/§5.5 接线生产 Prometheus / Grafana 告警与看板；观察期结束用只读
      `auth:observation:report` 评估，晋升 enforce 必须显式 mode 变更（reason + expectedVersion + 审计）；不接受自动晋升。
- [ ] **清理与保留期**：确认 `auth.cleanup.retention` 策略值（默认 RT 7 天 / 审计 180 天 / dry-run false）、首周 dry-run 与
      worker 清理锁；旧 `app_setting` 迁移键物理清理、`app-password-v1` 旧行宽限期清理按运维窗口执行。
- [ ] **结果回填**：把演练与环境结果写入本页 / [三端手册](../monorepo/three-end-closed-loop-verification.md) /
      [最终收口计划](./auth-permission-audit-final-closure-plan.md)；未执行项保持「待执行」。

### 13.4 已知单实例运维 caveat

- `AUTH_CAP_TOKEN_STORE` 默认 `file`：保留 `cap_data` 卷避免单实例重建丢未消费 token；切 `redis` 后该卷不需要。
- `AUTH_EVENT_BUS_ENABLED=false` 或总线断线时：本地撤销仍执行，跨实例靠 60s reconcile + 2s / 60s TTL；OAuth SSE
  跨实例投递需总线可用（不可用需 sticky 或单实例）。
- worker 仍建议单副本（ADR 0025）：cron 有 Redis try-lock，但 bootstrap 预热无锁，多 worker 会重复启动任务 / 放大压力；心跳可发现 worker 是否存活。
- 同机多 api 副本必须隔离日志目录或走集中采集；`deploy/docker-compose.yml` 默认 `./logs` 单实例假设。
