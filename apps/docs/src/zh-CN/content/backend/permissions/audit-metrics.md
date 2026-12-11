# 审计与指标

> **定位**：说明权限/安全相关事件留下哪些审计记录、现在有哪些可观测面，以及「没有指标端点」这件事的现状。
> **读者**：排查登录失败、追角色变更、做安全审计、或准备接 Prometheus/日志平台的人。
> **权威边界**：双日志体系的表形态与写入细节以 [数据域与 techniques](../modules/system-data.md) §2 为准；本页只组织安全视角的审计面与指标面。

## 1. 职责 {#responsibility}

审计与指标回答两个问题：

- **发生了什么**：谁在什么时间、从哪个 IP/设备、对哪个对象做了什么，成功还是失败。
- **现在是否健康**：登录失败率、授权版本失效率、实时快照命中率、风控降级次数。

当前实现分三层：

| 层       | 载体                                                                | 写入方式                                                         |
| -------- | ------------------------------------------------------------------- | ---------------------------------------------------------------- |
| 认证审计 | `sys_log_auth`                                                      | `@WalnutAdminDecoratorAuthLog` 拦截器 + 登录策略失败路径显式补记 |
| 操作审计 | `sys_log_operate`                                                   | `@WalnutAdminDecoratorOperateLog` 拦截器 / CRUD 工厂默认挂载     |
| 领域事件 | 结构化日志 `[AuthAudit] {...}` + 进程内计数（`AuthAuditService`）   | 登录/登出/踢人/顶号/封禁/step-up/RT 重用；不新增表               |
| 运行指标 | 结构化日志 `[AuthzMetrics]`、响应壳 `meta.riskDegraded`、在线监控表 | 进程内计数 + 日志；**没有 Prometheus 端点**                      |

## 2. 关键表与缓存键 {#tables-and-cache}

| 类型 | 名称                                        | 作用                                                                                                                                                                                                                      |
| ---- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 表   | `sys_log_auth`                              | 登录审计：`ip`、`location`、`os`、`browser`、`user_id`（松引用）、`user_name` 快照、`identifier`、`success`、`msg`、`type`、`device_id`、`client_type`、`realm`、`authenticated_at`；无 `updated_at`                      |
| 表   | `sys_log_operate`                           | 操作审计：`title`、`action_type`、`operation`、`method`、`url`、`status_code`、`request_data`/`response_data`（jsonb）、`snapshot_before`/`snapshot_after`、`duration_ms`、`user_id`/`device_id`（松引用）、`operated_at` |
| 表   | `sys_deleted`                               | 软删快照；`deleted_by`、`log_operate_id` 松引用，恢复时按 `model_name` 路由（见 [数据域](../modules/system-data.md)）                                                                                                     |
| 表   | `app_monitor_user`                          | 在线监控：`visitor_id`、`user_id`、`device_id`、`auth`、`left`、focus/路由等心跳字段                                                                                                                                      |
| 缓存 | `risk:failed_login:<identifier>:<deviceId>` | 失败登录计数（Hash，15 分钟）；达到阈值触发临时 IP 黑名单                                                                                                                                                                 |
| 缓存 | `risk:ip_blacklist:<normalizedIp>`          | 临时 IP 黑名单，TTL 1800 秒                                                                                                                                                                                               |
| 缓存 | `AUTH:USER:VERSION` / `AUTH:USER:AUTHZ`     | 授权版本与按 av 分键的用户快照；指标读取版本检查与快照命中/落后情况                                                                                                                                                       |

> `sys_log_auth` / `sys_log_operate` 都是追加型大表，PK 默认 `uuidv7()`；`user_id` / `device_id` **不建 FK**，审计必须比被引用对象活得久。

## 3. 接口清单 {#endpoints}

| 方法 / 路径                                                     | 守卫/权限点                                                                | 说明                                                                        |
| --------------------------------------------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| POST `/system/log/auth/list`                                    | 全链 + `system:log:auth:list`                                              | 认证日志分页/过滤                                                           |
| DELETE `/system/log/auth/:id`                                   | 全链 + `system:log:auth:delete` + `@WalnutTx()`                            | 软删一条认证日志                                                            |
| DELETE `/system/log/auth/deleteMany/:ids`                       | 全链 + `system:log:auth:deleteMany` + `@WalnutTx()`                        | 批量软删                                                                    |
| POST `/system/log/operate/list`                                 | 全链 + `system:log:operate:list`                                           | 操作日志分页/过滤                                                           |
| GET `/system/log/operate/:id`                                   | 全链 + `system:log:operate:read`                                           | 读一条操作日志                                                              |
| GET `/system/log/operate/:id/snapshot`                          | 全链 + `system:log:operate:read` + `system:log:operate:getSnapshot`（and） | 读变更前后快照                                                              |
| GET `/system/log/operate/:id/device`                            | 全链 + `system:log:operate:read` + `system:log:operate:getDevice`（and）   | 读日志关联设备                                                              |
| POST `/app/monitor/user/list` / `GET /app/monitor/user/:id`     | 全链 + `app:monitor:user:list` / `app:monitor:user:read`                   | 在线用户列表/详情                                                           |
| DELETE `/app/monitor/user/force-quit/:id`                       | 全链 + `app:monitor:user:forceQuit` + `@WalnutTx()`                        | 管理端踢人：撤设备 RT + socket 通知                                         |
| POST `/app/monitor/user/state`                                  | Sign/JWT/CAP/Device Free                                                   | 匿名心跳；只有携带验签通过 AT 时才采信客户端自报 `userId`                   |
| GET `/auth/sessions`                                            | 全链（登录即可）                                                           | 服务端权威的本人现役会话列表（按 `realm` / `clientType` / `deviceId` 过滤） |
| DELETE `/auth/sessions/:sid` / POST `/auth/sessions/revoke-all` | 全链 + `@WalnutTx()`                                                       | 按会话踢人 / 全端登出；撤销后旧 AT 下一次请求 40101                         |

**没有** `GET /metrics` 或 Prometheus 抓取端点；指标目前只在进程日志与响应壳里。

## 4. 流程图：审计与观测面 {#observability-flow}

```mermaid
flowchart LR
  R["受保护请求 / 登录请求"] --> A["AuthLog 拦截器"]
  A -->|成功或失败| LA[("sys_log_auth")]
  A -->|失败登录| RK["risk:failed_login 计数"]
  RK -->|达阈值| BL["risk:ip_blacklist"]

  R --> O["OperateLog 拦截器<br/>CRUD / 敏感操作"]
  O -->|请求/响应/快照/耗时| LO[("sys_log_operate")]
  O -->|软删| SD[("sys_deleted 快照")]

  R --> AZ["AppTechCacheAuthzService<br/>版本/快照命中计数"]
  AZ -->|每批检查后| LOG["[AuthzMetrics] 结构化日志"]
  R --> AD["AuthAuditService<br/>会话/二级认证领域事件"]
  AD -->|每次事件| AULOG["[AuthAudit] 结构化日志 + 进程内计数"]
  R --> RD["响应壳 meta.riskDegraded<br/>风控降级留痕"]
  R --> MON[("app_monitor_user 心跳")]
  R --> SESS["GET /auth/sessions<br/>服务端现役会话列表"]
```

### 4.1 认证审计 {#auth-log}

- 由 `@WalnutAdminDecoratorAuthLog(type)` 挂拦截器；`tap({ next, error })` 在请求成功/失败时各记一条，写入是 `fireAndForget`，不阻塞响应。
- OTP 的日志类型按 `request.body.type` 动态映射为 `otp_email` / `otp_phone`。
- 失败原因取 i18n 文案：OPAQUE 优先用 `clientError` 映射，其余回退 `response.40103`。
- 失败登录同时进 `risk:failed_login` 计数；达 5 次调 `SharedIpService.addToTemporaryBlacklist`，临时封 IP 30 分钟。
- 登录策略内部失败（如 passport 抛错）会在抛出前显式 `recordAuth({ success: false })` 并 `.catch`，避免「失败没有审计」。

### 4.2 操作审计 {#operate-log}

- CRUD 工厂默认挂 `@WalnutAdminDecoratorOperateLog`；也可手工挂到敏感 handler。
- 拦截器在响应/异常时异步写一条 `sys_log_operate`：请求方法、URL、状态码、耗时、用户/设备、请求/响应体、变更前后快照。
- 请求/响应体经过 `maskSensitiveFields` 脱敏；快照由仓库基类在软删/更新时写入，避免把密文列带进日志。
- 操作日志**没有删除端点**，是只追加数据；认证日志有软删端点，删除也走回收站快照语义。

### 4.3 指标与可观测面 {#metrics}

- **授权指标**：`AppTechCacheAuthzService` 在进程内累计 `versionChecks`、`versionCurrent`、`versionStale`、`liveSnapshotHits`、`liveSnapshotMisses`；每 500 次版本检查打一行 `[AuthzMetrics]`，含 `staleRate`。单测/诊断可调 `getMetricsSnapshot()`。
- **认证领域事件**：`AuthAuditService` 发 `[AuthAudit] { type, outcome, userId, actorId, targetUserId, realm, clientType, deviceId, sessionId, reason, meta }` 结构化日志，并在进程内按 `type` / `outcome` 计数（`getMetricsSnapshot()` / `resetMetrics()`）。事件覆盖登录、登出、用户自助踢人、管理员踢人、全端登出/安全策略、设备踢/封禁、顶号替换、按 sid 踢、step-up、RT 重用；不写 token、验证码、口令或 PII，也不新增表。
- **RT 重用指标**：refresh 链检测到旧 jti 超过 `AUTH_RT_REUSE_GRACE_SECONDS`（默认 10 秒）被重放时打 `[AuthMetrics] rt_reuse_detected`（带 userId / deviceId / jti / 后继行创建时间）+ `[AuthAudit] rt_reuse_detected`，随后撤销该设备全部端会话并返回 40124。
- **风控降级**：非敏感端点风控不可用时放行，但响应壳带 `meta.riskDegraded`（`no-device-id` / `risk-evaluation-failed` / `risk-recommendation-missing`）；敏感端点直接 40667，不进入响应壳。
- **在线监控**：服务端权威会话列表走 `GET /auth/sessions`（`auth_refresh_token` 现役行）；`app_monitor_user` 仍由心跳维护，`auth` 字段是客户端自报，只影响监控页「已登录」标记，不参与数据关联。真正的用户关联只看验签 AT 的 `userId`。
- **缺什么**：没有 Prometheus / OpenTelemetry 指标端点，也没有集中式告警规则；`[AuthzMetrics]` / `[AuthMetrics]` / `[AuthAudit]` 都是日志型指标，跨副本的聚合与告警需要部署侧解决。

## 5. 失败模式与错误码 {#errors}

| 现象                              | 含义                                                 | 处置                                                                               |
| --------------------------------- | ---------------------------------------------------- | ---------------------------------------------------------------------------------- |
| 业务成功但审计缺失                | 审计写入是 fire-and-forget，DB 故障/超时会丢行       | 查应用日志的 `record auth log` / `insertToLogOperate` 失败告警；关键操作需另配补偿 |
| `sys_log_auth` 被软删             | 认证日志有删除端点（权限点保护）                     | 删除也留 `sys_deleted` 快照；审计追溯需同时看回收站                                |
| `meta.riskDegraded` 出现          | 该 200 响应是在风控不可用时放行的                    | 非凭据面可接受；凭据面应 40667，不应出现该标记                                     |
| `[AuthzMetrics]` staleRate 升高   | 大量旧 AT 被 40120 拒绝                              | 正常撤销或客户端未刷新；持续升高要查角色变更频率/客户端重试                        |
| `[AuthMetrics] rt_reuse_detected` | 旧 RT jti 超过宽限期被重放，该设备会话已全部撤销     | 视为凭据泄露信号：查同一 userId/deviceId 的登录记录与异常 IP                       |
| 在线列表显示已登录但实际已踢      | `app_monitor_user.auth` 是客户端自报，TTL 内可能滞后 | 以 `AUTH:SESSIONS` / RT 行真值为准；cron 会按 RT 过期更新 auth 状态                |

## 6. 测试覆盖 {#tests}

| 层         | 文件                                                                                                                                                                                                                |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API        | `apps/server/apps/api/test/api/system/logs/log-auth.api-spec.ts`、`log-operate.api-spec.ts`、`api/auth/auth-p1.api-spec.ts`（会话列表/全端登出）、`api/app/monitor/monitor.api-spec.ts`、`monitor-user.api-spec.ts` |
| 集成（PG） | `apps/server/apps/api/test/integration/device/device.user-device.monitor.pg.int-spec.ts`、`integration/data/deleted.recycle.pg.int-spec.ts`                                                                         |
| 纯单测     | `apps/server/libs/cache/src/service/__tests__/authz.cache.spec.ts`、`apps/server/libs/security/src/risk/__tests__/risk.service.spec.ts`、`apps/server/libs/guards/src/interceptors/...` 相关拦截器 spec             |
| 接口测绘   | `apps/server/apps/api/test/api/ENDPOINTS.md` §5（logs）与 §1（monitor）                                                                                                                                             |

## 7. 关联 ADR 与计划 {#related}

- [数据域与 techniques](../modules/system-data.md) §2 —— 双日志体系的表结构、软删快照与恢复。
- [后端多端认证与权限升级计划](../../plans/auth-multi-client-upgrade-plan.md) —— P1-6（重用检测指标）、P1-2（审计按 clientType 筛选）、可运维目标（在线会话列表/按会话踢人）。
- **未接线**：`sys_log_auth` 已有 `client_type` / `realm`；`sys_log_operate` 还没有这两列（权限变更审计目前只能按操作人/设备归因）。`app_monitor_user` 仍是心跳自报，服务端会话列表（`GET /auth/sessions`）是权威补充，不是替换。若引入 Prometheus，§4.3 的「没有指标端点」整段需要重写。
