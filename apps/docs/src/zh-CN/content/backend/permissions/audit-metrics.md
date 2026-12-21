---
docType: reference
owner: auth
stability: iterating
stabilityReason: 审计与指标随认证改造演进，页内含轮次与日期注记，待收口后转稳定
---

# 审计与指标

> **定位**：说明权限/安全相关事件留下哪些审计记录、现在有哪些可观测面，以及指标端点的启用方式与标签边界。
> **读者**：排查登录失败、追角色变更、做安全审计、或准备接 Prometheus/日志平台的人。
> **权威边界**：双日志体系的表形态与写入细节以 [数据域与 techniques](../modules/system-data.md) §2 为准；本页只组织安全视角的审计面与指标面。

## 1. 职责 {#responsibility}

审计与指标回答两个问题：

- **发生了什么**：谁在什么时间、从哪个 IP/设备、对哪个对象做了什么，成功还是失败。
- **现在是否健康**：登录失败率、授权版本失效率、实时快照命中率、风控降级次数。

当前实现分三层：

| 层       | 载体                                                                                                                          | 写入方式                                                         |
| -------- | ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| 认证审计 | `sys_log_auth`                                                                                                                | `@WalnutAdminDecoratorAuthLog` 拦截器 + 登录策略失败路径显式补记 |
| 操作审计 | `sys_log_operate`                                                                                                             | `@WalnutAdminDecoratorOperateLog` 拦截器 / CRUD 工厂默认挂载     |
| 领域事件 | 结构化日志 `[AuthAudit] {...}` + 进程内计数（`AuthAuditService`）                                                             | 登录/登出/踢人/顶号/封禁/step-up/RT 重用；不新增表               |
| 运行指标 | Prometheus 文本端点 `/internal/metrics`（opt-in，R3-B0）+ 结构化日志 `[AuthzMetrics]`、响应壳 `meta.riskDegraded`、在线监控表 | 进程内 Registry 暴露；日志型指标保留为补充                       |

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

**指标端点**：`GET /internal/metrics`（默认关闭；`METRICS_ENABLED=true` 且配置 `METRICS_TOKEN` 才挂载）。它是 raw Express 路由，不经过统一响应壳与 guard 链；公网由入口 nginx 对 `/internal/` 直接 404。详见 §4.3.2。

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
- **RT 重用指标**：refresh 链检测到旧 jti 超过宽限（默认 10 秒，由 Policy Center `auth.session.runtime.reuseGraceSeconds` 管理，observe 不生效 / enforce 应用，代码常量 `AUTH_RT_REUSE_GRACE_SECONDS_DEFAULT = 10` 兜底，原公开 env 已移除）被重放时打 `[AuthMetrics] rt_reuse_detected`（带 userId / deviceId / jti / 后继行创建时间）+ `[AuthAudit] rt_reuse_detected`，随后撤销该设备全部端会话并返回 40124。
- **风控降级**：非敏感端点风控不可用时放行，但响应壳带 `meta.riskDegraded`（`no-device-id` / `risk-evaluation-failed` / `risk-recommendation-missing`）；敏感端点直接 40667，不进入响应壳。
- **在线监控**：服务端权威会话列表走 `GET /auth/sessions`（`auth_refresh_token` 现役行）；`app_monitor_user` 仍由心跳维护，`auth` 字段是客户端自报，只影响监控页「已登录」标记，不参与数据关联。真正的用户关联只看验签 AT 的 `userId`。
- **Prometheus 指标**：R3-B0 起有 opt-in 的 `/internal/metrics`（独立 Registry + `walnut_auth_*` 业务指标 + `walnut_process_*` / `walnut_nodejs_*` 默认进程指标）。日志型指标（`[AuthzMetrics]` / `[AuthAudit]` / `[AuthMetrics]` / `[PolicyCenterRuntime]`）继续保留：抓取失败或未启用端点时仍可按日志检索，二者不是替代关系。
- **Policy Center 运行期决策**：`PolicyCenterRuntimeService` 每次解析 preview 族都写有界指标
  `walnut_auth_policy_runtime_decisions_total{policy_key,version,mode,decision,reason}`（标签白名单：策略键 /
  整数版本 / `enforce`·`observe` / `applied`·`would_apply`·`would_deny`·`default`·`fallback` / 受控 reason），
  并输出同元组去重的 `[PolicyCenterRuntime] key=… version=… mode=… decision=… reason=… source=…` 日志；不含策略值、
  PII、密钥或用户数据。observe 期间 `would_apply` / `would_deny` 仅用于观察，不改变生效值；升级 enforce 是显式
  审计变更（不是自动晋升）。

#### 4.3.1 Auth R1 指标家族 {#auth-r1-metrics}

以下事件都走结构化日志行，采集侧按前缀 + `event` 字段检索；**R3-B0 起新增 Prometheus 端点作为并行面**（`@prometheus-io/client` 独立 Registry），日志行继续保留给告警未覆盖的排障场景。

| 日志前缀 / event                                                         | 来源                                                                               | 用途 / 判据                                                                                                                |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `[AuthConfig]`                                                           | `apps/server/libs/config/src/utils/auth-runtime-summary.ts` + `main.ts`            | 启动时两个强制开关的生效值与来源（`env` / `default`）；不含 secret                                                         |
| `[AuthKeys]`                                                             | `apps/server/libs/config/src/utils/jwt-key-ring.ts` + `main.ts`                    | AT / RT 当前 kid、previous kid 与保留期提示；轮换 runbook 的核对信号                                                       |
| `[AuthMetrics] 40120` - `40124`                                          | `apps/server/libs/exceptions/src/auth-response-metrics.ts`（全局异常过滤器）       | 授权版本失配 / 端不匹配 / 端不允许 / 绝对过期 / RT 重用；按 `event` + code 聚合                                            |
| `[AuthMetrics] rt_reuse_detected`                                        | `refresh` 链                                                                       | RT 重用权威计数；与 `[AuthAudit] rt_reuse_detected` 成对出现                                                               |
| `[AuthMetrics] jwt_kid_unknown` / `jwt_kid_missing` / `jwt_old_kid_used` | `apps/server/libs/token/src/key-ring.service.ts`                                   | 未知 kid（拒绝）、无 kid（回落 current）、旧 kid 命中（previous key 仍在服务）                                             |
| `[AuthMetrics] active_sessions`                                          | 维护 CLI `--stats`（`session-maintenance.service.ts`）                             | 现役会话 = `auth_refresh_token` 的 `revoked=false AND expired_at > now()`，按端 / realm 分组                               |
| `[AuthMetrics] authz_version_stale` / `[AuthzMetrics] staleRate`         | `libs/cache` 的授权快照计数                                                        | AT `av` 落后；持续升高要查角色变更频率 / 客户端刷新                                                                        |
| `[AuthAudit] admin_sensitive`                                            | `apps/server/libs/auth/src/modules/audit/auth-audit.service.ts`                    | 高角色目标 step-up 的拒绝 / 通过 / 业务成功；字段 actor / target / reason / meta，不含 secret                              |
| `[PolicyCenterRuntime]`                                                  | `apps/server/libs/auth/src/modules/policy-center/policy-center-runtime.service.ts` | 运行期策略决策（key / version / mode / decision / reason / source，去重）；配 `walnut_auth_policy_runtime_decisions_total` |

**日志脱敏门禁**：`apps/server/apps/api/test/architecture/log-redaction.drift.spec.ts` 静态扫描 auth 相关源码，禁止裸插值 `jti` / token / sessionKey / password / secret / verifyCode 与 URL query；豁免必须登记 owner + reason + 遗留 ID。

#### 4.3.2 Prometheus 指标端点（R3-B0） {#prometheus-metrics}

**形态**：`@prometheus-io/client` 独立 `Registry`，由 `apps/server/libs/observability` 装配（`@Global` 模块，api 与 worker 都进图）。端点 `GET /internal/metrics` 由 `apps/server/apps/api/src/app/metrics.composition.ts` 在 `NestFactory.create()` 之后、`listen()` 之前挂成 raw Express 路由 —— 因此不经过全局响应包装 / 异常过滤器 / `APP_GUARD` 链。

| 配置              | 默认    | 说明                                                                  |
| ----------------- | ------- | --------------------------------------------------------------------- |
| `METRICS_ENABLED` | `false` | 是否挂载端点；`0/1/true/false`，脏值启动失败                          |
| `METRICS_TOKEN`   | 无      | 启用时必填，**>= 32 字符**；Bearer 抓取凭据，只放部署密钥 / CI Secret |

行为边界：

- `METRICS_ENABLED=false` 时路由不存在（Nest 兜底 404）；启用但 token 缺失 / 过短时启动失败（`libs/config` 的 `assertMetricsEnv`），运行期 `mountMetricsRoute` 再 fail-closed 一次（不挂载）。
- 鉴权：`Authorization: Bearer <token>`；两侧先 SHA-256 再 `timingSafeEqual`（长度差异不提前返回）。未授权 401 + `WWW-Authenticate: Bearer`；非 GET 405 + `Allow: GET`；渲染失败 500。所有响应 `Cache-Control: no-store`。
- 成功响应 `Content-Type: text/plain; version=0.0.4; charset=utf-8`；错误响应只有固定 `{ error }`，不含异常消息与 token。
- 公网隔离：`deploy/nginx/conf.d/api.conf` 对 `^~ /internal/` 与大小写兜底 `~* ^/internal(/|$)` 直接 404；`deploy/post-verify.sh` 把「公网 `/internal/metrics` 必须 404」当部署硬条件。
- 启动日志只打印 `[Metrics] /internal/metrics mounted ...`，**不打印 token**。

**指标清单（B0 接线部分）**：

| 指标                                         | 类型     | 标签                                                  | 触发点                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------------------------------- | -------- | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `walnut_auth_login_attempts_total`           | Counter  | `method`, `realm`, `client_type`, `result`            | `SysLogAuthSharedService.recordAuth`（成功 / 失败统一入口；同一请求只计一次）                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `walnut_auth_mfa_verify_total`               | Counter  | `realm`, `client_type`, `factor`, `result`            | MFA 第二因子验证结果（`factor`：`totp` / `webauthn` / `backup_code` / `unknown`；`result`：`success` / `failure`）；接线 `/auth/mfa/verify`、TOTP verify、WebAuthn authenticate verify 与 `/security/sensitive/verify` 的 MFA step-up；失败率 = `failure / (success + failure)`；无 PII 标签                                                                                                                                                                                                                                 |
| `walnut_auth_security_errors_total`          | Counter  | `code`, `scope`                                       | `validateAccessPayload`（40120/40121/40122/40123，HTTP / WS）与 refresh 链（40123/40124）                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `walnut_auth_rt_reuse_total`                 | Counter  | `client_type`                                         | refresh reuse detection（宽限期外）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `walnut_auth_authz_version_mismatch_total`   | Counter  | `source`                                              | `AppTechCacheAuthzService.isVersionCurrent`（`http` / `ws`）                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `walnut_auth_policy_cache_total`             | Counter  | `result`                                              | `AuthClientPolicyService.resolve`：命中 `hit`；未命中且读表成功 `miss`；读表异常只记 `error`                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `walnut_auth_policy_runtime_decisions_total` | Counter  | `policy_key`, `version`, `mode`, `decision`, `reason` | Policy Center 运行期决策（preview 五族）：`applied` / `would_apply` / `would_deny` / `default` / `fallback`；标签受控枚举，非法值归一 `unknown`；不含策略值 / PII / secret                                                                                                                                                                                                                                                                                                                                                   |
| `walnut_auth_sign_requests_total`            | Counter  | `version`, `client_type`, `result`, `reason`          | **Round8**：Sign 请求终局，由 `SignGuard` 的 `recordSignRequest` 在版本分派 / 验签结果处记录（policy 判定需签的请求才计；sign-free / Postman 跳过不计）。`version`：`1` / `2` / `unknown`；`result`：`success` / `rejected`；`reason` 受控枚举：`ok` / `unsupported_version` / `v2_disabled` / `v1_rejected_required_v2_endpoint` / `expired_or_time_window` / `missing_signing_material` / `invalid_signature` / `unknown`。用于 v1 sunset 与灰度观察；**不记** path / raw / 签名 / 密钥，非法值归一 `unknown` / `rejected` |
| `walnut_auth_sign_responses_total`           | Counter  | `result`                                              | **Round8**：高价值响应签名结果。`signed`（已签）/ `skipped`（不在白名单、非成功壳 / 非 2xx、缺 request nonce、`@FreeResponse` 等）/ `error`（派生失败、签名或写出失败、非法值）；由响应签拦截器在**写出成功后**记录（写出失败计 `error`，签名阶段 `error` 不重复计数），**不记** path / body / 签名                                                                                                                                                                                                                          |
| `walnut_auth_sessions_active`                | Gauge    | `realm`, `client_type`                                | 预留：api 侧周期采集现役 RT 行；B0 只定义与暴露接口                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `walnut_process_*` / `walnut_nodejs_*`       | 默认指标 | @prometheus-io/client 默认                            | `collectDefaultMetrics({ prefix: 'walnut_' })`                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

登录指标的两个旁路口径：

- **OAuth 回调的业务失败按 failure 计**：GitHub / Gitee 回调在 handler 内 catch 业务失败、响应仍是 200 静态结果页（真实结果走 SSE）。catch 会写请求级失败标记（`markAuthLogFailure`），interceptor 随后按「handler 正常返回」传的 `success=true` 会被翻成 failure —— 指标与审计同时纠正；失败风控已由 handler 采集，标记命中时不重复采集。
- **地理查询失败不丢样本**：`getLocationFromBaidu` 是审计的装饰字段（AK 缺失 / 百度异常会抛 50302）。指标在查询之前计，查询包 try/catch 后失败只落 `location=null`，审计与失败风控照常执行。

**Round8 sign 指标读数口径**：

- `walnut_auth_sign_requests_total{version="1"}`：默认 `SIGN_V2_MODE=required` 下应趋近 0；出现即说明有旧客户端 / 未迁移路径，或显式回滚（`dual` / `observe` / `off`）。`result="rejected"` 的 `reason` 用于区分「v1 被 required 拒绝」(`v1_rejected_required_v2_endpoint`)、时间窗 (`expired_or_time_window`；v1 越窗仍 40112 但指标归因越窗)、缺签名材料 (`missing_signing_material`，如缺 `aesKey` / 握手未完成)、签名 / nonce (`invalid_signature`) 与版本 / 开关 (`unsupported_version` / `v2_disabled`)；重新切 v2 后 `version="2", result="success"` 应恢复。
- `walnut_auth_sign_responses_total{result="error"}` 应接近 0；`signed` / `skipped` 用于确认白名单响应确实被签、排除项未被误签（对照响应签拦截器日志与真实 API `response-sign.api-spec.ts` / 四端 E2E）。
- `client_type` 只接受 contract 的端枚举 + `unknown`；`version` 只接受 `1` / `2` + `unknown`；`reason` 只接受固定集合（定义在 `apps/server/libs/observability/src/metrics/metrics.const.ts`，单测机械对账）。**不把 path / route / 用户输入 / 异常消息写进标签**。

**Round12 第二批 ①（响应签 v3 / 错误壳 / 设备绑定）**：`walnut_auth_sign_responses_total{result}` **契约不变**（仍只有 `signed` / `skipped` / `error`，不新增标签）：v3 成功响应、4xxxx 安全错误壳签成功、R4 匿名 / sign-free 设备绑定签成功都计 `signed`；不签（非目标路径 / 5xxxx / 不安全壳 / 缺 nonce / 缺设备材料 / `@FreeResponse` 等）计 `skipped`；派生 / 写头失败计 `error`，发送点失败不阻断业务。区分 v3 / 错误壳 / 匿名 / sign-free 目前只靠受控 debug 日志的 `version` / `kind`（`success` | `error-shell`）/ `rule`（`shared` 规则 id / `extra:` / `policy-extra:` / `device:anonymous` / `device:sign-free`），**不进指标标签**；如日后要按版本 / 形态分桶，另立新 counter 并同步 `metrics.const.ts` / 单测 / 监控表达式 / 文档。响应签日志仍不落 path 原值 / body / 密钥 / 签名（path 走 `digestLogIdentifier`）。

**标签 cardinality 硬规则**：

- 只允许枚举 / 受控值：`realm`（2）、`client_type`（4 + `unknown`）、`method`（contract 登录类型）、`factor`（`totp` / `webauthn` / `backup_code` / `unknown`）、`result` / `code` / `scope` / `source` / `version` / `reason`（固定集合；sign 指标的 `version` 仅 `1` / `2` / `unknown`，`result` 为受控枚举）。
- 非法 / 未知标签值统一落到 `unknown` 固定桶，不把用户输入写进标签。
- **禁止进标签**：`userId`、`jti`、`sessionId`、`deviceId`、IP、邮箱 / 手机号、原始 URL / 路由、异常消息。定义在 `apps/server/libs/observability/src/metrics/metrics.const.ts`，单测机械对账。

**Prometheus 抓取示例（编排内网）**：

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

告警从「症状」出发：`up{job="walnut-auth"} == 0`（抓取失败）、`walnut_auth_rt_reuse_total` 增长（凭据泄露信号）、`walnut_auth_security_errors_total{code="40124"}` 突增、`walnut_auth_policy_cache_total{result="error"}` > 0（策略表 / DB 异常）；30 天原生登录观察另看 `walnut_auth_mfa_verify_total` 失败率（`failure / (success + failure)`，阈值 > 5% 或 2× 基线，见 [Runbook](./runbook.md#native-observation)）。阈值按环境调，不写死绝对请求量；看板 / 告警规则的外部接线为部署侧待办。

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

| 层                    | 文件                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API                   | `apps/server/apps/api/test/api/system/logs/log-auth.api-spec.ts`、`log-operate.api-spec.ts`、`api/auth/auth-p1.api-spec.ts`（会话列表/全端登出）、`api/app/monitor/monitor.api-spec.ts`、`monitor-user.api-spec.ts`                                                                                                                                                                                                                                                                             |
| 集成（PG）            | `apps/server/apps/api/test/integration/device/device.user-device.monitor.pg.int-spec.ts`、`integration/data/deleted.recycle.pg.int-spec.ts`                                                                                                                                                                                                                                                                                                                                                     |
| 纯单测                | `apps/server/libs/cache/src/service/__tests__/authz.cache.spec.ts`、`apps/server/libs/observability/src/metrics/__tests__/auth.metrics.spec.ts`（含 Round8 sign 指标：受控标签 / 非法值归 `unknown`）、`apps/server/apps/api/src/app/__tests__/metrics.composition.spec.ts`、`apps/server/libs/security/src/risk/__tests__/risk.service.spec.ts`、`apps/server/libs/guards/src/interceptors/response/__tests__/response-sign.interceptor.spec.ts`（Round8 `signed` / `skipped` / `error` 记录） |
| 集成（HTTP+PG+Redis） | `apps/server/apps/api/test/integration/auth/auth.metrics.pg.int-spec.ts`（端点鉴权 / 405 / 文本格式 / 登录与 40120 计数）                                                                                                                                                                                                                                                                                                                                                                       |
| 接口测绘              | `apps/server/apps/api/test/api/ENDPOINTS.md` §5（logs）与 §1（monitor）                                                                                                                                                                                                                                                                                                                                                                                                                         |

## 7. 关联 ADR 与计划 {#related}

- [数据域与 techniques](../modules/system-data.md) §2 —— 双日志体系的表结构、软删快照与恢复。
- [后端多端认证与权限升级计划](../../plans/auth-multi-client-upgrade-plan.md) —— P1-6（重用检测指标）、P1-2（审计按 clientType 筛选）、可运维目标（在线会话列表/按会话踢人）。
- **R3-B0 已接线**：`/internal/metrics` 端点、`walnut_auth_*` 业务指标与标签白名单见 §4.3.2。`sys_log_auth` 已有 `client_type` / `realm`；`sys_log_operate` 还没有这两列（权限变更审计目前只能按操作人/设备归因）。多副本聚合仍由 Prometheus 抓取侧完成（每实例一个 Registry），本页不承诺集中式告警规则。
- **Round8 新增 sign 指标**：`walnut_auth_sign_requests_total` / `walnut_auth_sign_responses_total` 已加入同一 Registry（见 §4.3.2 表）；真实 API / 四端 E2E 读数与最终测试计数以 [Round7 实现摘要 §13](/content/shared/sign) 与 `verification-artifacts/2026-12-20-round8/reports/final-round8-summary.md` 为准。告警接线（v1 残留 / response-sign error）仍是部署侧待办，不外推到未落地的「已配置」。
- **2026-12-16 Policy Center 审计（运行期波次更新）**：策略值 / 模式 / rollback 写入在 `sys_policy_revision` 留 append-only 记录（policyKey / scope / before / after / actor / reason / mode / effectiveAt / expiresAt / version），并同步 `sys_log_operate`；运行期读取现在写 `walnut_auth_policy_runtime_decisions_total` 与去重 `[PolicyCenterRuntime]` 日志（仅元数据），用于观察 preview 族的 `would_apply` / `would_deny` / `fallback`。观察窗口评估（`PolicyCenterObservationService` / `evaluateObservationWindow`）是**只读评估、不自动晋升**；晋升 enforce 必须显式更新 mode 并留审计 / revision。
