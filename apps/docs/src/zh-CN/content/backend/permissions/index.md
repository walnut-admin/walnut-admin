# 权限与安全

> **定位**：把认证、安全、系统核心、系统账户、数据域里的权限与安全机制，按「请求从哪来、凭什么进来、能做什么、能看到哪些行、出了事怎么查」重新组织成一份完整的 auth 手册。
> **读者**：需要改认证/授权/数据权限代码、排查 401/403/406 系列错误、或评估多端接入的后端与前端开发者。
> **权威边界**：行为以当前代码为准；接口与缺陷的逐条测绘仍以 `apps/server/apps/api/test/api/ENDPOINTS.md` 与 `DESIGN-ISSUES.md` 为真源。旧的 [认证全链](../modules/auth.md)、[安全与 guard 链](../modules/security.md) 仍是深潜页，本簇负责跨域串联与流程图，不复制它们的全部细节。

本簇是**现状文档**：随代码改而改。状态用两种标记区分——「已落地」表示代码与接口都在；「未接线」表示字段/表/路由已存在但还没有消费方（当前只剩 P1-7 原生端、P1-8 端侧登录与 OAuth clientType 等少数项，完整清单见 §6）。

## 1. 为什么单独成章 {#why-chapter}

认证与授权不是某一个 Nest 模块的内部实现，而是一条横切请求链：

- **进来之前**：IP / UA / 设备 / 风控 / CAP / 签名 / 锁定。
- **进来时**：AT 验签、会话存在性、授权版本、MFA 可信、双因子签名。
- **进来之后**：方法级权限/角色、敏感操作二次验证、数据权限谓词、RLS 天花板。
- **出去之后**：认证日志、操作日志、在线监控、授权指标。

把这条链拆在五篇模块文档里读，容易出现「知道 guard 顺序，但不知道 40120 从哪来」的断点。本簇按安全域重新切分，每页固定回答：职责、表与缓存、接口、流程图、失败模式、测试、关联决策。

## 2. 模块地图与阅读顺序 {#module-map}

| 页面                                              | 回答的问题                                                                                   | 深潜/关联文档                                                                                                                                                                                                                                |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [登录与账号域](./login-account.md)                | OPAQUE / OTP / Google / Gitee / GitHub 各自怎么登录？账号、身份、OAuth 绑定落在哪？          | [认证全链](../modules/auth.md)、[OPAQUE](../../shared/opaque.md)                                                                                                                                                                             |
| [Token 与会话](./token-session.md)                | AT/RT 里有什么？刷新为什么必须轮换？旧 RT 重放为什么一定失败？会话怎么列出、踢人、全端登出？ | [认证全链](../modules/auth.md)、[设备追踪](../../shared/device.md)                                                                                                                                                                           |
| [数据库与接口变更](./database-and-api-changes.md) | 这次多端改造到底改了哪些表、列、索引、接口与开关？每条迁移怎么回滚？风险在哪？               | [认证全链](../modules/auth.md) §3.6、[Token 与会话](./token-session.md)、[升级计划](../../plans/auth-multi-client-upgrade-plan.md)                                                                                                           |
| [MFA](./mfa.md)                                   | TOTP / WebAuthn 怎么绑定与验证？首次开启和换绑为什么不是同一条路？ticket 是什么？            | [系统账户外围域](../modules/system-account.md)                                                                                                                                                                                               |
| [设备与请求安全](./request-security.md)           | 全局 Guard 的准确顺序是什么？设备、风控、CAP、签名、敏感操作各自失败成什么码？               | [安全与 guard 链](../modules/security.md)、[接口签名](../../shared/sign.md)、[Cap.js](../../shared/capjs.md)                                                                                                                                 |
| [授权](./authorization.md)                        | 角色、菜单、权限串怎么变成一次放行？effectiveRoleMode 与 authzVersion 如何生效？             | [系统核心域](../modules/system-core.md)、[认证与权限专项评审](../../review/backend/auth-permission-audit.md)                                                                                                                                 |
| [数据权限](./data-scope.md)                       | 六档数据权限如何解析？应用层谓词和 PG RLS 如何互为保险？                                     | [ADR 0027](../../adr/0027-data-scope-row-level-six-tier-and-rls.md)、[数据权限设计](../../plans/data-scope-design.md)                                                                                                                        |
| [审计与指标](./audit-metrics.md)                  | 登录失败、权限变更、敏感操作留痕在哪？现在有哪些可观测面、缺什么？                           | [数据域与 techniques](../modules/system-data.md)                                                                                                                                                                                             |
| [测试与故障排查](./testing-troubleshooting.md)    | 某个 401/403/406 该看哪层？对应哪份 spec？测试怎么跑？                                       | [ENDPOINTS.md](https://github.com/walnut-admin/walnut-admin/blob/main/apps/server/apps/api/test/api/ENDPOINTS.md)、[DESIGN-ISSUES.md](https://github.com/walnut-admin/walnut-admin/blob/main/apps/server/apps/api/test/api/DESIGN-ISSUES.md) |

下图只表达**阅读顺序**，不是运行时调用链；运行时 Guard 顺序见 [设备与请求安全](./request-security.md) 的[全局守卫链](./request-security.md#guard-chain)。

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

**推荐阅读路径**：

- **第一次接触**：本页 → [登录与账号域](./login-account.md) → [Token 与会话](./token-session.md) → [设备与请求安全](./request-security.md)。
- **排查 401**：直接看 [测试与故障排查](./testing-troubleshooting.md) 的错误码决策树。
- **改角色/菜单/权限**：[授权](./authorization.md) → [数据权限](./data-scope.md) → 旧模块页的接口表。
- **接新端**：[登录与账号域](./login-account.md) 的多端接入段 → [Token 与会话](./token-session.md) 的 RT 通道与会话管理段 → [数据库与接口变更](./database-and-api-changes.md) → 升级计划。
- **评审升级 / 准备回滚**：[数据库与接口变更](./database-and-api-changes.md) 的逐迁移清单与速查表 → 升级计划 §3.2.1 的落地进度与已知偏差。

## 3. 三维身份：realm / clientType / deviceId {#three-dimensions}

多端认证只引入三个正交维度。把它们分开，才不会把「哪个账号体系」与「哪个客户端」混成一套枚举。

| 维度         | 是什么（不是什么）                                                  | 取值                                                                                                        | 真源与权威值                                                                                                                      | 进入哪里                                                                                      |
| ------------ | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `realm`      | 账号域 / 权限域；**不是**端类型，**不是**租户，也不参与数据权限 RLS | `admin` / `app`（contract `Realm`、`IWalnutAdminRealm`）                                                    | `sys_user.realm` / `sys_role.realm` / `sys_menu.realm` 三处；RT 行与 `sys_log_auth` 上的 realm 是快照                             | 登录入口绑定、AT claim、RT 行、Redis 会话记录、角色/菜单过滤、审计                            |
| `clientType` | 客户端形态；一个 realm 可以挂多个端                                 | `admin-web` / `admin-desktop` / `miniapp` / `mobile-app`（contract `ClientType`、`IWalnutAdminClientType`） | `auth_client_policy` 每个 `client_type` 一行；登录声明只是自报值，AT 的 `ct`、RT 行的 `client_type`、Redis 会话记录才是服务端权威 | 登录入口白名单、端级策略、AT claim `ct`、RT 行、Guard 的 `require_*` 档位、审计、会话列表过滤 |
| `deviceId`   | 服务端签发的设备标识；只用于设备维度，不承担账号或令牌语义          | `d1_` + 32 位小写 hex                                                                                       | `sys_device` 设备行；浏览器/桌面壳读签名 `DEVICE_ID` cookie，非浏览器端读 `x-device-id` header                                    | `sys_user_device` 绑定/信任、RT 行、`AUTH:SESSIONS` 键、风控与锁定                            |

三条容易踩错的规则：

- **没有 `realm` 登录入参**。realm 由 `clientType` 映射推导（`admin-web` / `admin-desktop` → `admin`，`miniapp` / `mobile-app` → `app`），登录链只接受 `clientType`。唯一的 realm 入参是 `GET /auth/sessions?realm=` 的过滤条件。用户实体上的 realm 是签发时的权威值，入口 realm 不一致时由 `AUTH_REALM_ENFORCE` 决定拒绝（40121）还是只告警。
- **`clientType` 是客户端自报，但闸门用服务端签发的值**。登录入参非法值受控 40099；AT 的 `ct` 由服务端签发，Guard 在未登录请求上**忽略**客户端声明并按 `admin-web`（最严档位）处理，防止匿名请求自报 `admin-desktop` 选到更宽松的 CAP/签名档位。
- **`deviceId` 不能由客户端指纹派生**。形态不合法 (`d1_` + 32 hex) 一律 40605，客户端走 `POST /system/device/initial` 自愈。

更细的 Sa-Token 对照、表关系与逐条证据见 [数据库与接口变更](./database-and-api-changes.md#sa-token-mapping) 与 [真源矩阵](./database-and-api-changes.md#truth-source-matrix)。

## 4. 真源矩阵：这件事以谁为准 {#truth-source}

会话有**两层**，权限只有**一层**。把缓存当授权依据是多端改造里最容易犯的错误。

| 事实                    | 唯一真源                                                                   | 派生 / 缓存                                                                                                           | 一句话判据                                                            |
| ----------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| AT 是否仍然「在线」     | Redis `AUTH:SESSIONS:<userId>:<deviceId>:<sid>`                            | AT 本身只是签名快照；会话键缺失即 40101                                                                               | 每个请求由 JWT strategy 查一次会话键，不看 RT 行                      |
| 持久会话 / 刷新凭据     | PostgreSQL `auth_refresh_token` 现役行（`revoked=false`）                  | RT JWT 是行上密文的签发物；轮换/撤销以行为准                                                                          | 会话列表、按 sid 踢、全端登出都读这张表                               |
| AT / RT claims          | 签发时的快照，不是真源                                                     | 服务端用会话记录 / RT 行反查；旧令牌缺字段按默认兼容                                                                  | `realm` / `ct` 冲突时以会话记录与 RT 行为准                           |
| 角色 / 菜单 / 权限串    | DB 的 `sys_user`、`sys_role`、`sys_user_role`、`sys_role_menu`、`sys_menu` | `AUTH:USER:AUTHZ:<userId>:<av>`（唯一用户级快照）、`AUTH:ROLE:PERMISSIONS:<roleId>`、`AUTH:REALM:PERMISSIONS:<realm>` | `AuthorizationProvider` 只读实时 membership；缓存 miss 时回源 DB 重建 |
| 端策略                  | `auth_client_policy` 行（每个已配置端）                                    | 进程内 60 秒缓存；无行 / 读失败回落内置默认 + env                                                                     | `client_type` 单列唯一，realm 由映射推导（179346 起不落库）           |
| 设备身份 / 用户设备关系 | `sys_device`（设备身份）+ `sys_user_device`（绑定/信任）                   | RT 行只记 `device_id`；封禁/锁定判定回源 `sys_device`                                                                 | 解绑设备**不会**撤 RT：两者是不同生命周期                             |
| 登录审计                | `sys_log_auth` 行                                                          | `client_type` / `realm` 是快照                                                                                        | 不参与运行时判定；删除用户/设备也不级联                               |
| visitor 的页面可见性    | DB 菜单的 `status=true && show=true`（按 realm）                           | `/auth/permissions` 每次派生；不靠 `sys_role_menu` 给 visitor 塞行                                                    | 页面可见 ≠ 权限串；visitor 的权限串只含只读后缀                       |

每条真源的字段、迁移证据与「哪些关系只是同值约定」见 [数据库与接口变更 §2.5.2](./database-and-api-changes.md#truth-source-matrix)。

## 5. 授权缓存分层 {#authz-cache-layers}

P2-3 收口后只有三份**授权派生缓存**（外加版本号与数据权限世代）：

| 键                                                           | 内容                                                                                                                         | TTL                | 谁写 / 谁读                                                                                        |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- | ------------------ | -------------------------------------------------------------------------------------------------- |
| `AUTH:USER:AUTHZ:<userId>:<av>`                              | 用户级快照：`av`、roleIds/roleNames、roleMode/effectiveRoleMode、currentRole(Name)、realm、`permissions`（缺省表示尚未派生） | AT 有效期          | 登录/刷新写角色面；`RbacAuthorizationProvider` 首次派生权限面后回写；JWT strategy 与 provider 共读 |
| `AUTH:ROLE:PERMISSIONS:<roleId>`                             | 角色 → 权限串（跨用户共享）                                                                                                  | AT 有效期          | Provider 按需回填；角色授权/停用/改名时删除                                                        |
| `AUTH:REALM:PERMISSIONS:<realm>`                             | 本 realm 全量菜单权限串（root 短路）                                                                                         | AT 有效期          | Provider 按需回填；角色变更与菜单内容变更时删除                                                    |
| `AUTH:USER:VERSION:<userId>`                                 | 授权版本号（纯整数）                                                                                                         | 无 TTL（缺失按 0） | 角色/成员/状态/改密/全端登出 INCR；JWT strategy 逐请求比对                                         |
| `AUTH:DATA_SCOPE:EPOCH` / `AUTH:DATA_SCOPE:<epoch>:<userId>` | 数据权限世代与用户描述符                                                                                                     | 描述符 TTL = AT    | 角色/部门变更精确失效；`app.functional.role` 变更 `bumpEpoch` 让旧世代孤儿化                       |

关键口径：

- **`av` 内嵌在键里**。`bumpVersion` 只 INCR，不再按 pattern 删 `AUTH:USER:AUTHZ:<userId>:*`；版本变化后旧键不可达，交给 TTL 回收。并发下旧快照不会覆盖新 AT。
- **配置变更不重登（AUTHZ-02）**。`app.functional.role` 这类只改 effectiveRoleMode、不改 membership 的配置变更，写路径调用 `invalidateAllAuthzSnapshots`（SCAN + UNLINK 用户快照），**不** INCR 版本；旧 AT 仍有效，下一请求按新 roleMode 重算。
- **历史键不再现役**：`AUTH:PERMISSIONS:<userId>:<deviceId>` 与 `AUTH:USER:LIVE:<userId>` 已无读写方；`AUTH_PERMISSIONS` 常量只留给历史 API 用例迁移，生产代码不得再写入。

逐场景失效清单与流程图见 [授权 §缓存失效](./authorization.md#cache-invalidation)。

## 6. 状态与未接线 {#status}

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
| visitor 只读语义（全页面可见 + 只读权限）                                  | 已落地          | `/auth/permissions` 按 realm 派生 `status=true && show=true` 全量菜单；权限串只含只读后缀 + ALI STS；写权限只能来自其他角色（AUTHZ-06 不回归）                                     |
| AUTHZ-01 / AUTHZ-02                                                        | 已落地          | 守卫统一用 effectiveRoleMode 与 effective 角色集合；`app.functional.role` 变更清用户授权快照、不强制重登（见 [授权](./authorization.md#effective-role-mode)）                      |
| 179346 去重                                                                | 已落地          | 策略表单列 `client_type` 唯一（realm 派生化）、7 个 CHECK、删除 3 个无使用点索引；RT JWT 只签 `sid` / `jti`                                                                        |
| socket 主动断开已撤销会话                                                  | 已落地          | `AUTH_SESSION_REVOKED` / `AUTH_AUTHZ_VERSION_BUMPED` 事件驱动 socket 主动断开；进程内事件，跨实例广播不在单实例部署口径内                                                          |
| P1-7 原生端安全档位                                                        | **未接线**      | Sign / CAP / MFA / Risk / Lock 读取 deviceId 仍只认 `DEVICE_ID` cookie；`x-device-id` 的签名/设备闸随 P1-8                                                                         |
| P1-8 微信/手机号登录、app realm 默认角色                                   | **未接线**      | app realm 自助注册已在建号前受控拒绝（40108）；小程序原生登录与 app 角色轴未接                                                                                                     |
| OAuth / Google 的 `clientType`                                             | **未接线**      | Google / Gitee / GitHub 的 controller 没有接 `resolveClientContext`，签出的 AT/RT 按默认 `admin-web` / `admin` 处理                                                                |
| 策略表管理端点 / UI                                                        | **未接线**      | `auth_client_policy` 只有读取服务与 repo；改策略靠 SQL / 迁移，没有 CRUD API 与前端配置页                                                                                          |
| P1-9 OPAQUE/OTP 收口、P1-10 Google 补全                                    | 已落地          | register/change-password 要求一次性再认证 ticket；忘记口令走匿名 OTP → OPAQUE 重置并全端下线；Google 同邮箱复用 + identity/oauth 绑定、远程 JWKS、`defaultClosed` 已移除           |
| `AuthorizationProvider` 端口与 `PermissionMatcher` 通配符                  | 已落地          | `RbacAuthorizationProvider` 只读实时 membership；精确 + 授予侧通配符 + AND/OR + `orRole`，`*` 仅 root；Guard 不再直接读缓存；admin 前端 `hasPermission` 仍是精确匹配（已知缺口）   |
| Prometheus / 指标端点                                                      | 尚未建设        | 授权/重用指标是 `[AuthzMetrics]` / `[AuthMetrics]` / `[AuthAudit]` 结构化日志，不是抓取端点                                                                                        |

> 本章是 **2026-12-11 的状态快照**。引用前先看代码，冲突时以代码为准。剩余未接线项集中在 P1-7 原生端、P1-8 端侧登录、OAuth 的 clientType 与策略表 CRUD。

## 7. 约定 {#conventions}

- 错误码写成 `HTTP 语义三位 + 两位细分`，如 `40120`；响应仍是 HTTP 200 + `body.code`（CAP 的 `FreeResponse` 与 OAuth SSE 例外）。
- 「未接线」表示字段/表/路由已经存在，但消费方（guard、socket、端侧）还没接上。
- 本簇页面引用旧模块页时只链接、不复制；旧模块页仍是接口细节与历史注记的深潜入口。
- 文档里的代码锚点优先用小节标题的稳定 id（如 `#guard-chain`），代码侧可用 `// LINK: <页面>#<anchor>` 引用；标题文字可改，id 不改。
