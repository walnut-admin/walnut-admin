# 权限与安全

> **定位**：把散落在认证、安全、系统核心、系统账户、数据域里的权限与安全机制，按「请求从哪来、凭什么进来、能做什么、能看到哪些行、出了事怎么查」重新组织成一组子模块页。
> **读者**：需要改认证/授权/数据权限代码、排查 401/403/406 系列错误、或评估多端接入的后端与前端开发者。
> **权威边界**：行为以当前代码为准；接口与缺陷的逐条测绘仍以 `apps/server/apps/api/test/api/ENDPOINTS.md` 与 `DESIGN-ISSUES.md` 为真源。旧的 [认证全链](../modules/auth.md)、[安全与 guard 链](../modules/security.md) 仍是深潜页，本簇负责跨域串联与流程图，不复制它们的全部细节。

本簇是**现状文档**：随代码改而改。计划中的能力用两种标记区分——「P1 在途」表示正在并行落地、可能已有部分实现；「P2 目标」表示尚无实现。两者都不冒充端到端现状。

## 1. 为什么单独成章

认证与授权不是某一个 Nest 模块的内部实现，而是一条横切请求链：

- **进来之前**：IP / UA / 设备 / 风控 / CAP / 签名 / 锁定。
- **进来时**：AT 验签、会话存在性、授权版本、MFA 可信、双因子签名。
- **进来之后**：方法级权限/角色、敏感操作二次验证、数据权限谓词、RLS 天花板。
- **出去之后**：认证日志、操作日志、在线监控、授权指标。

把这条链拆在五篇模块文档里读，容易出现「知道 guard 顺序，但不知道 40120 从哪来」的断点。本簇按安全域重新切分，每页固定回答七个问题：职责、表与缓存、接口、流程图、失败模式、测试、关联决策。

## 2. 子模块地图

| 页面                                           | 回答的问题                                                                          | 深潜/关联文档                                                                                                                                                                                                                                |
| ---------------------------------------------- | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [登录与账号域](./login-account.md)             | OPAQUE / OTP / Google / Gitee / GitHub 各自怎么登录？账号、身份、OAuth 绑定落在哪？ | [认证全链](../modules/auth.md)、[OPAQUE](../../shared/opaque.md)                                                                                                                                                                             |
| [Token 与会话](./token-session.md)             | AT/RT 里有什么？刷新为什么必须轮换？旧 RT 重放为什么一定失败？登出撤了什么？        | [认证全链](../modules/auth.md)、[设备追踪](../../shared/device.md)                                                                                                                                                                           |
| [MFA](./mfa.md)                                | TOTP / WebAuthn 怎么绑定与验证？首次开启和换绑为什么不是同一条路？ticket 是什么？   | [系统账户外围域](../modules/system-account.md)                                                                                                                                                                                               |
| [设备与请求安全](./request-security.md)        | 全局 Guard 的准确顺序是什么？设备、风控、CAP、签名、敏感操作各自失败成什么码？      | [安全与 guard 链](../modules/security.md)、[接口签名](../../shared/sign.md)、[Cap.js](../../shared/capjs.md)                                                                                                                                 |
| [授权](./authorization.md)                     | 角色、菜单、权限串怎么变成一次放行？authzVersion 如何让旧 AT 立刻失效？             | [系统核心域](../modules/system-core.md)、[认证与权限专项评审](../../review/backend/auth-permission-audit.md)                                                                                                                                 |
| [数据权限](./data-scope.md)                    | 六档数据权限如何解析？应用层谓词和 PG RLS 如何互为保险？                            | [ADR 0027](../../adr/0027-data-scope-row-level-six-tier-and-rls.md)、[数据权限设计](../../plans/data-scope-design.md)                                                                                                                        |
| [审计与指标](./audit-metrics.md)               | 登录失败、权限变更、敏感操作留痕在哪？现在有哪些可观测面、缺什么？                  | [数据域与 techniques](../modules/system-data.md)                                                                                                                                                                                             |
| [测试与故障排查](./testing-troubleshooting.md) | 某个 401/403/406 该看哪层？对应哪份 spec？测试怎么跑？                              | [ENDPOINTS.md](https://github.com/walnut-admin/walnut-admin/blob/main/apps/server/apps/api/test/api/ENDPOINTS.md)、[DESIGN-ISSUES.md](https://github.com/walnut-admin/walnut-admin/blob/main/apps/server/apps/api/test/api/DESIGN-ISSUES.md) |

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

## 4. 现状与在途标记

多端认证与权限升级是**进行中**的计划，下面是本章使用的状态口径。计划真源见 [后端多端认证与权限升级计划](../../plans/auth-multi-client-upgrade-plan.md)。

| 能力                                                      | 当前状态    | 说明                                                                                                                                                                                                                                              |
| --------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 设备绑定、请求签名、CAP、RT 轮换、六档数据权限、PG RLS    | 已落地      | 本章按现状描述                                                                                                                                                                                                                                    |
| `realm`（账号/角色/菜单域）与 `clientType`（端类型）      | **P1 在途** | 契约枚举、迁移列、AT/RT claims、会话/RT 行字段、`auth_client_policy`、绝对上限与 reuse detection 已进入实现；`AUTH_REALM_ENFORCE` / `AUTH_CLIENT_ENFORCE` 默认关闭（观察模式），登录入口接线与端侧接入仍在推进。流程图中的相关字段标为「P1 在途」 |
| 非浏览器端 RT 通道（body/header + 端侧安全存储）          | **P1 在途** | `x-device-id` / `x-refresh-token` / `body.refreshToken` 的读取已落地；CAP/Sign/MFA 等仍按 cookie 读取的守卫、端侧安全存储与全链路接入仍是 P1 目标                                                                                                 |
| 在线会话列表 / 按会话踢人 / 绝对 TTL / RT 重用扩散撤销    | **P1 在途** | 绝对上限（40123）与 reuse detection（40124，超过宽限期撤销该设备全部会话）已落地；`GET /auth/sessions` 等路由常量已进 contract，controller 与端侧仍为 P1 目标                                                                                     |
| `AuthorizationProvider` 端口与 `PermissionMatcher` 通配符 | **P2 目标** | 当前 Guard 直接读缓存，权限串是精确全串匹配，无通配语义                                                                                                                                                                                           |
| Prometheus / 指标端点                                     | 尚未建设    | 授权指标目前是 `[AuthzMetrics]` / `[AuthMetrics]` 结构化日志，不是抓取端点                                                                                                                                                                        |

> 本章是 **2026-12-11 的状态快照**。P1 多端内核正在并行落地：表格里标「P1 在途」的能力可能已在工作区出现部分实现，但不等于端到端完成；引用前先看代码，冲突时以代码为准。

## 5. 阅读路径

- **第一次接触**：本页 → [登录与账号域](./login-account.md) → [Token 与会话](./token-session.md) → [设备与请求安全](./request-security.md)。
- **排查 401**：直接看 [测试与故障排查](./testing-troubleshooting.md) 的错误码决策树。
- **改角色/菜单/权限**：[授权](./authorization.md) → [数据权限](./data-scope.md) → 旧模块页的接口表。
- **接新端**：[登录与账号域](./login-account.md) 的 P1 在途段 → [Token 与会话](./token-session.md) 的 RT 通道段 → 升级计划。

## 6. 约定

- 错误码写成 `HTTP 语义三位 + 两位细分`，如 `40120`；响应仍是 HTTP 200 + `body.code`（CAP 的 `FreeResponse` 与 OAuth SSE 例外）。
- 「P1 在途」对应计划里的 **P1 目标**：正在并行落地、工作区可能已有部分实现，但**不代表端到端完成**；「P2 目标」表示计划中的能力，当前代码里没有。引用前先看代码，冲突时以代码为准。
- 本簇页面引用旧模块页时只链接、不复制；旧模块页仍是接口细节与历史注记的深潜入口。
