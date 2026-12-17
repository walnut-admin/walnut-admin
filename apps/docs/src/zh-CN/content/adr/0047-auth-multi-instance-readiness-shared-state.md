# ADR-0047: Auth 多实例就绪工程边界——共享 CAP 存储、跨实例失效与单副本运维契约

**Date:** 2026-12-17
**Status:** Accepted

## Context

部署基线仍是「单 api 容器 + 0/1 worker + nginx 单 upstream」（`deploy/docker-compose.yml`、
`deploy/nginx/conf.d/`），但 Auth 的跨实例能力在 R3-B0/B1/B2 之后仍有几处会让多副本直接失效的
本地状态：

- CAP 人机验证 token 落在本地文件 `.data/tokensList.json`，副本 B 不认副本 A 签发的 token；
- `app_setting` 的进程内 memo 没有跨实例失效，其他副本写完配置后本进程长期读旧值；
- Policy Center 运行期策略缓存（2s）与 `auth_client_policy` 的 60s 缓存只在本地失效；
- OPAQUE 登录 state 读取后删除不是原子操作，并发 finish 可能双读；
- worker 没有 HTTP 探针 / 存活心跳；日志还没有实例身份字段；admin socket 客户端使用默认
  polling 传输，跨实例 / 无 sticky LB 时握手可能落到别的副本；
- nginx 尚未按 upstream 收敛 API / socket 两组副本，OAuth SSE 在 API 域名没有不缓冲配置；
- 30 天原生登录观察缺少活跃会话的 scrape 时聚合与可抓取的告警 / 看板定义。

2026-12-16 所有者曾决定「多实例延后实施」（决策 O-07），独立评估清单见
[Auth 多实例就绪评估清单](../plans/auth-multi-instance-readiness.md)。随后本波按长期正确方向
把**工程前置**一次补齐，同时把真正的多副本部署（拓扑、LB 真实 IP、socket 房间广播产品决策、
staging 演练与 30 天生产观察）明确为**发布运维动作**，不在工程台账里挂空状态。

## Decision 1: CAP token 存储显式切换 file / redis，多副本必须共享 Redis

- 新增 `AUTH_CAP_TOKEN_STORE=file | redis`（默认 `file`，保持单实例兼容；多副本必须显式设
  `redis`，且不接受 file/redis 混跑）。
- `apps/server/libs/security/src/cap/cap.storage.ts` 提供 cap.js storage hooks 的 Redis 适配器：
  challenge / token 键统一走 `${APP_CACHE_PREFIX}` 前缀；TTL 按绝对过期时间裁剪并设 24h 上限；
  单次操作 2s 超时；**消费使用 `GETDEL`**，并发校验只有单胜者；`deleteExpired` 为空实现
  （Redis TTL 回收）；Redis 未连接 / 超时 / 命令失败一律 fail-closed，**不静默回退 file**。
- 启动日志打印当前存储模式（不打印 token）；`AUTH_CAP_TOKEN_STORE=redis` 未注入 Redis 服务时
  直接 fail-closed。`deploy/docker-compose.yml` 的 `cap_data` 卷仅 `file` 模式需要。

## Decision 2: 跨实例失效走事件总线 + 有界 TTL，状态真源仍在 Redis / PG

- `AppTechCacheAppSettingsService` 写 `APP:SETTING` 后清本地 memo 并广播 `app.setting.changed`；
  监控台外部删缓存走同一通道；所有实例监听事件清 memo，并在总线重连回调中清空；60s memo TTL
  作为事件丢失 / 总线关闭的兜底窗口。
- `PolicyCenterRuntimeCache` 监听 `auth.policy.changed` 按 key / 整表失效，重连清空，2s TTL
  兜底；`AuthClientPolicyService` 监听 `auth.client_policy.changed` 与 `auth.policy.changed`
  （`auth.client-policy` 或整表）并挂重连清空；`client_policy` 失效载荷与本地粒度一致
  （只传 realm 时远端也只清该 realm）。
- OPAQUE server state 改为 `GETDEL` 原子消费（`takeOpaqueServerStateCache`），同一
  `(userName, deviceId, scope)` 并发 finish 只有一路拿到 state，其余按受控 40103。
- 事件总线仍是 at-most-once 提示，**不是状态真源**；会话 / 授权版本 / 策略行仍以 Redis / PG
  为准，丢失由 60s socket reconcile、2s/60s TTL 与重连回调收敛。

## Decision 3: 实例身份、日志与可观测基线

- 实例标识由 `HOSTNAME` → `os.hostname()` → `randomUUID()` 派生；角色按进程入口（api / worker /
  cli）派生；总线通道由 `APP_CACHE_PREFIX` 派生（不再接受覆盖 env）。`[Instance]` 启动摘要每个
  进程只打一次，api / worker 共用同一格式化器；Winston 每条 JSON 日志注入 `instanceId` / `role`。
- worker 周期写 Redis 存活心跳 `${APP_CACHE_PREFIX}_AUTH:WORKER:HEARTBEAT`（15s 刷新、45s TTL，
  关闭时删键）；写入失败只 warn，不拖垮 cron。
- admin socket 客户端固定 `transports: ['websocket']`，避免 polling 握手跨实例；nginx 提供
  `deploy/nginx/conf.d/upstreams.conf` 的 API / socket 两组 upstream，API 与前端域名都补 OAuth
  SSE 的 `proxy_buffering off` / 长超时 / 安全头配置；多副本日志目录、worker 单副本与 CAP 模式
  写进 compose 注释和运维清单。
- 活跃会话指标 `walnut_auth_sessions_active` 在 scrape 前由 PG 现役行按 `(realm, client_type)`
  聚合（所有实例值一致，多副本聚合取 `max by (job)`）；仓库内提供
  `deploy/monitoring/` 的 Prometheus 抓取 / 告警规则与 Grafana 看板 JSON。观察评估 CLI 只读，
  不自动晋升 enforce（见 [ADR 0045](./0045-internal-typed-policy-center-evolution.md) 与决策 doc）。

## Decision 4: 多副本部署属发布运维动作，工程台账不挂空状态

- 工程侧前置（CAP 共享存储、跨实例失效 / 重连、OPAQUE 原子消费、实例身份与日志、worker 心跳、
  socket 固定 websocket、nginx upstream / SSE、指标与告警基线）**已完成并转入验证**；仓库内的
  两实例真实 PG / Redis 集成测试覆盖跨实例撤销 / 版本 / 策略 / 设置 / CAP / OPAQUE / 重连 /
  reconcile。
- 以下仍属**发布运维门禁**（未执行前不得声称多副本上线）：目标拓扑与副本数、LB / nginx
  `real_ip` 与 `APP_TRUST_PROXY_HOPS`、Socket.IO Redis adapter（仅当业务要求跨实例房间广播，
  属产品决策）、staging 演练（D1–D14）、滚动发布 / 回滚演练与 30 天生产观察。
- 单实例默认语义保持不变：`AUTH_CAP_TOKEN_STORE=file`、`AUTH_EVENT_BUS_ENABLED=false` 可退化
  进程内、worker 仍按 ADR 0025 单副本。**禁止**只切一台副本的 CAP 存储或事件总线配置。

## Alternatives considered

- **保留本地 CAP 文件并依赖 sticky session**：sticky 只能粘住同一客户端的轮询，CAP challenge /
  redeem / validate 之间或滚动重启仍会跨副本失败（40116/40117 风暴）；不采用。
- **立即引入 Socket.IO Redis adapter**：认证撤销已由事件总线 + reconcile 收敛，adapter 只解决
  房间广播；当前没有跨实例房间广播需求，先作为显式产品决策后置，避免无触发条件增加运行时依赖。
- **只靠定时轮询 DB / Redis 而不做事件失效**：跨实例配置 / 策略变更延迟长且放大查询；事件 +
  有界 TTL 的最终一致更符合「Redis 为状态真源、总线为提示」的既有架构。
- **宣称多副本部署已完成**：仓库没有真实多进程 LB / staging 演练与 30 天生产观察证据；这类
  日历 / 环境证据必须由发布流程执行并留证，不能由单元 / 双实例测试替代。

## Consequences

- 正面：所有多副本硬阻塞在代码与配置层闭合；失败方向明确（CAP / 策略读取 fail-closed、事件丢失
  有 TTL 兜底、OPAQUE state 单次消费）；日志 / 指标 / 心跳让多实例排障有实例维度；运维文档给出
  可执行的拓扑与演练清单。
- 负面：多副本仍需显式配置 `AUTH_CAP_TOKEN_STORE=redis`、共享 Redis 与前缀、每实例日志目录 /
  集中采集；事件总线关闭时跨实例失效退化为 TTL 窗口；socket 必须走 websocket，老代理若不支持
  upgrade 需要发布前核对。
- 约束：不把 CAP / 事件总线混合模式上线；不把「双实例集成测试通过」写成「生产多副本已验收」；
  30 天观察与 staging 演练结果需补充到发布记录后再关闭外部发布门禁。

## Implementation Progress

- 已完成（2026-12-16/17 收口波次；已随 2026-12-17 收口 26 个本地提交提交，未 push）：`apps/server/libs/security/src/cap/cap.storage.ts`、
  `apps/server/libs/security/src/cap/cap.service.ts`、`apps/server/libs/cache/src/service/appSettings.cache.ts`、
  `apps/server/libs/auth/src/modules/policy-center/policy-center-runtime.cache.ts`、
  `apps/server/libs/auth/src/modules/client/client-policy.service.ts`、
  `apps/server/libs/cache/src/service/opaque.cache.ts`、`apps/server/libs/cache/src/service/worker-heartbeat.service.ts`、
  `apps/server/apps/api/src/main.ts`、`apps/server/apps/worker/src/{main,worker.module}.ts`、
  `apps/server/libs/observability/src/metrics/session.metrics.ts`、`apps/admin/src/socket/index.ts`、
  `deploy/nginx/conf.d/{api,frontend,upstreams}.conf`、`deploy/docker-compose.yml`、`deploy/monitoring/**`。
- 测试证据：`apps/server/libs/security/src/cap/__tests__/cap.storage.spec.ts`、
  `apps/server/apps/api/test/integration/auth/multi-instance.auth.int-spec.ts`（双实例真实 PG / Redis；
  含 CAP、设置、策略、OPAQUE、重连、reconcile）、`apps/server/libs/observability/src/metrics/__tests__/session.metrics.spec.ts`、
  `apps/server/libs/cache/src/service/__tests__/worker-heartbeat.service.spec.ts`、
  `apps/server/libs/auth/src/modules/policy-center/__tests__/policy-center-runtime.cache.spec.ts`。
- 外部发布门禁与检查单：[Auth 多实例就绪评估清单](../plans/auth-multi-instance-readiness.md)、
  [最终收口计划](../plans/auth-permission-audit-final-closure-plan.md)。

## Related

- [Auth 多实例就绪评估清单（2026-12-16）](../plans/auth-multi-instance-readiness.md)
- [Auth R3：运维、观测与多实例批次计划](../plans/auth-r3-multi-instance-observability-plan.md)
- [AUTH 权限模块审计决策记录（2026-12-15）](../plans/auth-module-audit-2026-12-15-decisions.md)
- [ADR 0045 内部有类型策略 / 能力中心演进](./0045-internal-typed-policy-center-evolution.md)
- [ADR 0046 后端 env / config 治理](./0046-backend-env-config-governance.md)
- [ADR 0025 定时任务单实例锁与 bootstrap 归属](./0025-cron-single-instance-lock-and-bootstrap-ownership.md)
