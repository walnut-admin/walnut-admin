# 权限与安全

> **定位**：把散落在认证、安全、系统核心、系统账户、数据域里的权限与安全机制，按「请求从哪来、凭什么进来、能做什么、能看到哪些行、出了事怎么查」重新组织成一组子模块页。
> **读者**：需要改认证/授权/数据权限代码、排查 401/403/406 系列错误、或评估多端接入的后端与前端开发者。
> **权威边界**：行为以当前代码为准；接口与缺陷的逐条测绘仍以 `apps/server/apps/api/test/api/ENDPOINTS.md` 与 `DESIGN-ISSUES.md` 为真源。旧的 [认证全链](../modules/auth.md)、[安全与 guard 链](../modules/security.md) 仍是深潜页，本簇负责跨域串联与流程图，不复制它们的全部细节。

本簇是**现状文档**：随代码改而改。状态用两种标记区分——「已落地」表示代码与接口都在；「未接线」表示字段/表已存在但还没有消费方（当前只剩 P1-7 原生端与 P1-8）。

## 1. 为什么单独成章

认证与授权不是某一个 Nest 模块的内部实现，而是一条横切请求链：

- **进来之前**：IP / UA / 设备 / 风控 / CAP / 签名 / 锁定。
- **进来时**：AT 验签、会话存在性、授权版本、MFA 可信、双因子签名。
- **进来之后**：方法级权限/角色、敏感操作二次验证、数据权限谓词、RLS 天花板。
- **出去之后**：认证日志、操作日志、在线监控、授权指标。

把这条链拆在五篇模块文档里读，容易出现「知道 guard 顺序，但不知道 40120 从哪来」的断点。本簇按安全域重新切分，每页固定回答七个问题：职责、表与缓存、接口、流程图、失败模式、测试、关联决策。

## 2. 子模块地图

| 页面                                              | 回答的问题                                                                                   | 深潜/关联文档                                                                                                                                                                                                                                |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [登录与账号域](./login-account.md)                | OPAQUE / OTP / Google / Gitee / GitHub 各自怎么登录？账号、身份、OAuth 绑定落在哪？          | [认证全链](../modules/auth.md)、[OPAQUE](../../shared/opaque.md)                                                                                                                                                                             |
| [Token 与会话](./token-session.md)                | AT/RT 里有什么？刷新为什么必须轮换？旧 RT 重放为什么一定失败？会话怎么列出、踢人、全端登出？ | [认证全链](../modules/auth.md)、[设备追踪](../../shared/device.md)                                                                                                                                                                           |
| [数据库与接口变更](./database-and-api-changes.md) | 这次多端改造到底改了哪些表、列、索引、接口与开关？每条迁移怎么回滚？风险在哪？               | [认证全链](../modules/auth.md) §3.6、[Token 与会话](./token-session.md)、[升级计划](../../plans/auth-multi-client-upgrade-plan.md)                                                                                                           |
| [MFA](./mfa.md)                                   | TOTP / WebAuthn 怎么绑定与验证？首次开启和换绑为什么不是同一条路？ticket 是什么？            | [系统账户外围域](../modules/system-account.md)                                                                                                                                                                                               |
| [设备与请求安全](./request-security.md)           | 全局 Guard 的准确顺序是什么？设备、风控、CAP、签名、敏感操作各自失败成什么码？               | [安全与 guard 链](../modules/security.md)、[接口签名](../../shared/sign.md)、[Cap.js](../../shared/capjs.md)                                                                                                                                 |
| [授权](./authorization.md)                        | 角色、菜单、权限串怎么变成一次放行？authzVersion 如何让旧 AT 立刻失效？                      | [系统核心域](../modules/system-core.md)、[认证与权限专项评审](../../review/backend/auth-permission-audit.md)                                                                                                                                 |
| [数据权限](./data-scope.md)                       | 六档数据权限如何解析？应用层谓词和 PG RLS 如何互为保险？                                     | [ADR 0027](../../adr/0027-data-scope-row-level-six-tier-and-rls.md)、[数据权限设计](../../plans/data-scope-design.md)                                                                                                                        |
| [审计与指标](./audit-metrics.md)                  | 登录失败、权限变更、敏感操作留痕在哪？现在有哪些可观测面、缺什么？                           | [数据域与 techniques](../modules/system-data.md)                                                                                                                                                                                             |
| [测试与故障排查](./testing-troubleshooting.md)    | 某个 401/403/406 该看哪层？对应哪份 spec？测试怎么跑？                                       | [ENDPOINTS.md](https://github.com/walnut-admin/walnut-admin/blob/main/apps/server/apps/api/test/api/ENDPOINTS.md)、[DESIGN-ISSUES.md](https://github.com/walnut-admin/walnut-admin/blob/main/apps/server/apps/api/test/api/DESIGN-ISSUES.md) |

## 3. 章节关系

下图只表达**阅读顺序**，不是运行时调用链；运行时 Guard 顺序见 [设备与请求安全](./request-security.md) 的全局守卫链。

```mermaid
flowchart LR
  L["登录与账号域<br/>谁在登录"] --> T["Token 与会话<br/>拿到什么凭据"]
  T --> R["设备与请求安全<br/>每个请求过哪些闸"]
  R --> M["MFA<br/>第二因子是否已证明"]
  R --> A["授权<br/>能不能调这个接口"]
  A --> D["数据权限<br/>能看/改哪些行"]
  A --> AU["审计与指标<br/>发生了什么"]
  D --> AU
  AU --> TS["测试与故障排查<br/>怎么定位"]
```

## 4. 现状与未接线标记

P1 多端认证内核已落地（2026-12-11）；下面是本章使用的状态口径。计划真源见 [后端多端认证与权限升级计划](../../plans/auth-multi-client-upgrade-plan.md)。

| 能力                                                                       | 当前状态        | 说明                                                                                                                                                                               |
| -------------------------------------------------------------------------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 设备绑定、请求签名、CAP、RT 轮换、六档数据权限、PG RLS                     | 已落地          | 本章按现状描述                                                                                                                                                                     |
| `realm` 三表（user/role/menu）与回填、`(realm, role_name)` 唯一约束        | 已落地          | 迁移把现有行回填 `admin`；权限计算按 `user.realm` 过滤角色与菜单                                                                                                                   |
| `clientType` 登录取参、AT 的 `realm` + `ct`                                | 已落地          | OPAQUE / OTP / refresh / 会话管理都解析端上下文；未声明时按 `admin-web` 兼容；OPAQUE/OTP 入口在 P1-8 前只放行 `admin-web` / `admin-desktop`；RT JWT 自 179346 起只含 `sid` / `jti` |
| `auth_client_policy` 表、DB 优先读取、env/内置默认兜底                     | 已落地          | 每 `client_type` 一行（realm 由映射推导，179346 删 realm 列）；`on_new_login` / `max_sessions` / `absolute_ttl_seconds` / `require_*` 都有表字段                                   |
| RT 的 cookie / `x-refresh-token` / `body.refreshToken` 三通道（登录/刷新） | 已落地          | 读取在 `getWalnutAdminRefreshTokenJti`；非浏览器端登录/刷新响应体回传 `refreshToken`；MFA 三个轮换入口同样按端回传 body jti                                                        |
| `GET/DELETE /auth/sessions`、`POST /auth/sessions/revoke-all`              | 已落地          | 列本人现役会话、按 sid 踢、全端登出（`keepCurrent` 可选）                                                                                                                          |
| 四条迁移的库表/索引变更、接口与开关清单                                    | 已落地          | 逐迁移字段、存量回填、DOWN 行为与风险见 [数据库与接口变更](./database-and-api-changes.md)                                                                                          |
| 40121 / 40122 / 40123 / 40124 与绝对 TTL、RT reuse 10 秒宽限               | 已落地          | `AUTH_RT_REUSE_GRACE_SECONDS` 默认 10；宽限内 40102，宽限外撤销该设备全部会话并 40124                                                                                              |
| 登录审计的 `client_type` / `realm`                                         | 已落地          | `sys_log_auth` 两列由迁移回填；认证日志写入按 header/body 推导                                                                                                                     |
| 全局 Guard 按 clientType 读取 Device/Sign/CAP/MFA 档位                     | 已落地（admin） | `auth_client_policy.require_*` 已由 Device/Sign/CAP/MFA Guard 消费；原生端 Sign/CAP/MFA/Risk/Lock 仍只读 cookie deviceId，随 P1-8                                                  |
| socket 主动断开已撤销会话                                                  | 已落地          | `AUTH_SESSION_REVOKED` / `AUTH_AUTHZ_VERSION_BUMPED` 事件驱动 socket 主动断开；进程内事件，跨实例广播不在单实例部署口径内                                                          |
| P1-8 微信/手机号登录、app realm 默认角色                                   | **未接线**      | app realm 自助注册已在建号前受控拒绝（40108）；小程序原生登录与 app 角色轴未接                                                                                                     |
| P1-9 OPAQUE/OTP 收口、P1-10 Google 补全                                    | 已落地          | register/change-password 要求一次性再认证 ticket；忘记口令走匿名 OTP → OPAQUE 重置并全端下线；Google 同邮箱复用 + identity/oauth 绑定、远程 JWKS、`defaultClosed` 已移除           |
| `AuthorizationProvider` 端口与 `PermissionMatcher` 通配符                  | 已落地          | `RbacAuthorizationProvider` 只读实时 membership；精确 + 授予侧通配符 + AND/OR + `orRole`，`*` 仅 root；Guard 不再直接读缓存                                                        |
| Prometheus / 指标端点                                                      | 尚未建设        | 授权/重用指标是 `[AuthzMetrics]` / `[AuthMetrics]` 结构化日志，不是抓取端点                                                                                                        |

> 本章是 **2026-12-11 的状态快照**。P1 内核、P1-9/P1-10、P2 授权抽象与 socket 主动断开均已落地；剩余未接线项集中在上表的 P1-7 原生端与 P1-8。引用前先看代码，冲突时以代码为准。

## 5. 阅读路径

- **第一次接触**：本页 → [登录与账号域](./login-account.md) → [Token 与会话](./token-session.md) → [设备与请求安全](./request-security.md)。
- **排查 401**：直接看 [测试与故障排查](./testing-troubleshooting.md) 的错误码决策树。
- **改角色/菜单/权限**：[授权](./authorization.md) → [数据权限](./data-scope.md) → 旧模块页的接口表。
- **接新端**：[登录与账号域](./login-account.md) 的多端接入段 → [Token 与会话](./token-session.md) 的 RT 通道与会话管理段 → [数据库与接口变更](./database-and-api-changes.md) → 升级计划。
- **评审升级 / 准备回滚**：[数据库与接口变更](./database-and-api-changes.md) 的逐迁移清单与速查表 → 升级计划 §3.2.1 的落地进度与已知偏差。

## 6. 约定

- 错误码写成 `HTTP 语义三位 + 两位细分`，如 `40120`；响应仍是 HTTP 200 + `body.code`（CAP 的 `FreeResponse` 与 OAuth SSE 例外）。
- 「未接线」表示字段/表/路由已经存在，但消费方（guard、socket、端侧）还没接上。当前只剩 P1-7 原生端安全档位与 P1-8 端侧登录；P2 授权抽象已落地。
- 本簇页面引用旧模块页时只链接、不复制；旧模块页仍是接口细节与历史注记的深潜入口。
