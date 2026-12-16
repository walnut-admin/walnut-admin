# 权限与安全

> **定位**：把认证、安全、系统核心、系统账户、数据域里的权限与安全机制，按「请求从哪来、凭什么进来、能做什么、能看到哪些行、出了事怎么查」重新组织成一份完整的 auth 手册。
> **读者**：需要改认证/授权/数据权限代码、排查 401/403/406 系列错误、或评估多端接入的后端与前端开发者。
> **权威边界**：行为以当前代码为准；接口与缺陷的逐条测绘仍以 `apps/server/apps/api/test/api/ENDPOINTS.md` 与 `DESIGN-ISSUES.md` 为真源。旧的 [认证全链](../modules/auth.md)、[安全与 guard 链](../modules/security.md) 仍是深潜页，本簇负责跨域串联与流程图，不复制它们的全部细节。

本簇是**现状文档**：随代码改而改。状态用一组标记区分——「已落地」表示代码与接口都在；「部分」表示主路径已接、仍有明确的端或守卫未接；「未接线」表示字段/表/路由已存在但还没有消费方。**legacy / 默认关闭**单独标注：代码与端点保留，但当前不作为支持的能力（微信小程序登录即属此类）。哪些项属于「未接线/尚未建设」**以 §6 状态表逐行的状态列为准**，不要按正文里的文字推断。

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
| [认证与权限错误码目录](./error-codes.md)          | 40099 / 401xx / 42901 各自的语义、`meta`、客户端动作与日志红线是什么？                       | [测试与故障排查](./testing-troubleshooting.md#troubleshooting-tree)                                                                                                                                                                          |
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

| 维度         | 是什么（不是什么）                                                  | 取值                                                                                                                                               | 真源与权威值                                                                                                                                             | 进入哪里                                                                                      |
| ------------ | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `realm`      | 账号域 / 权限域；**不是**端类型，**不是**租户，也不参与数据权限 RLS | `admin` / `app`（contract `Realm`、`IWalnutAdminRealm`）                                                                                           | `sys_user.realm` / `sys_role.realm` / `sys_menu.realm` 三处；RT 行与 `sys_log_auth` 上的 realm 是快照（K7a 起账号是唯一权威）                            | 登录身份解析（载体 / 通道允许域校验）、AT claim、RT 行、Redis 会话记录、角色/菜单过滤、审计   |
| `clientType` | 客户端形态；一个 realm 可以挂多个端                                 | `admin-web` / `admin-desktop` / `miniapp` / `mobile-app`（contract `ClientType`、`IWalnutAdminClientType`；K7c 起四端，`admin-mobile` 已完全移除） | `auth_client_policy` 每个 `(realm, client_type)` 一行（K7b 已落地）；登录声明只是自报值，AT 的 `ct`、RT 行的 `client_type`、Redis 会话记录才是服务端权威 | 登录入口白名单、端级策略、AT claim `ct`、RT 行、Guard 的 `require_*` 档位、审计、会话列表过滤 |
| `deviceId`   | 服务端签发的设备标识；只用于设备维度，不承担账号或令牌语义          | `d1_` + 32 位小写 hex                                                                                                                              | `sys_device` 设备行；浏览器/桌面壳读签名 `DEVICE_ID` cookie，非浏览器端读 `x-device-id` header                                                           | `sys_user_device` 绑定/信任、RT 行、`AUTH:SESSIONS` 键、风控与锁定                            |

四端矩阵（K7c 后的现役载体；`admin-mobile` 不再出现于这个矩阵）：

| 载体       | clientType      | 可承载 realm    | 管理员登录方式                         | RT 通道       | 扫码确认 |
| ---------- | --------------- | --------------- | -------------------------------------- | ------------- | -------- |
| 浏览器     | `admin-web`     | `admin`         | OPAQUE / OTP / Google / Gitee / GitHub | cookie        | 可       |
| 桌面壳     | `admin-desktop` | `admin`         | OPAQUE / OTP / Google / Gitee / GitHub | cookie        | 可       |
| 微信小程序 | `miniapp`       | `admin` / `app` | OTP → MFA（TOTP / 备用码）             | body / header | 可       |
| 手机 APP   | `mobile-app`    | `admin` / `app` | OTP → MFA（TOTP / 备用码）             | body / header | 可       |

`miniapp` / `mobile-app` 的 admin 会话只来自**管理员账号**的 OTP + MFA；app 账号仍走 OTP /
账号密码进入 app realm。扫码确认要求 admin 会话（`@RequireRealm(admin)`），app 会话被拒绝。

三条容易踩错的规则：

- **没有 `realm` 登录入参**。realm 由**账号**决定：登录身份校验通过后读 `sys_user.realm`，会话 / AT / RT 的 realm 都写这个值（K7a 已落地）。登录前只做载体与登录通道的**允许域**校验（`admin-web` / `admin-desktop` 只承载 `admin`；`miniapp` / `mobile-app` 同时承载 `admin` / `app`，但管理员必须 OTP + MFA；OPAQUE 只服务 `admin`），不一致在身份解析点抛 **40137**；它不再从 `clientType` 推导 realm。唯一的 realm 入参是 `GET /auth/sessions?realm=` 的过滤条件。AT / RT 行 / 会话记录 / 端点声明之间的 token 级不一致仍是 **40121**（K6 起无观察开关）。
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
| 端策略                  | `auth_client_policy` 行（每个 `(realm, clientType)`）                      | 进程内 60 秒缓存；无行 / 读失败回落内置默认 + env                                                                     | K7b 起唯一键是 `(realm, client_type)`，`realm` 与载体都显式落库       |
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

## 6. 状态、legacy 与未接线 {#status}

P1 多端认证内核已落地（2026-12-11）；K0–K6 已完成，K7a（账号定 realm）、K7b（策略 / 守卫 / 义务）已完成，K7c（放开 admin realm、移除 admin-mobile）已完成（自动化；真机 / DevTools 证据待补）。`admin-mobile` 已完全移除，无兼容层；统一 `mobile-app` / `admin-native`。下面是本章使用的状态口径。计划真源见 [后端多端认证与权限升级计划](../../plans/auth-multi-client-upgrade-plan.md) 与 [账号定 realm（K7）计划](../../plans/auth-realm-from-account-plan.md)。

> **登录方向变更（2026-12-12）**：不再依赖微信外部登录。微信登录代码与 `/auth/wechat/*` 端点保留，但标记 **legacy / 默认关闭**（`app.auth.wechat.authEnable=0`，历史 Batch A，迁移 179349），当前登录方式不含微信；app realm 的登录方式为账号密码 + 手机/邮箱 OTP，B2 / B3 / B4 已落地（自动化；真机 / runtime 证据待补）。不要把微信写成当前能力，也不要写成「未接线」——它是保留但默认关闭的 legacy 通道。
>
> **2026-12-16 所有者决策（已批准，除标注外尚未实现）**：保留 realm 隔离 + 能力矩阵统一（强类型声明 / 纯函数 resolver，Policy Center-lite；不引入外部策略引擎）；`admin-web` / `admin-desktop` 双域、中立 QR + 同域确认、公共注册仅 app realm（admin 走管理端创建 / 邀请）、保留独立登录表单；统一 OPAQUE 与旧 app Argon2id 硬切（OTP 重置）、口令强度后端模块 + k-anonymity SHA-1 前缀 API、「记住我」保留既有加密保存口令（所有用户一致，接受残余风险，O-10）；`mobile-app` / `admin-desktop` 标准 cap.js + `X-Cap-Token` 回落、`miniapp` OTP-only + CAP 等价门禁至 2027-12-31（owner = auth 后端 owner 复核）；admin native 30 天观察与回滚；`active=false` = 活动 / 留存标记（非拒绝 / 退役）；清理保留期 RT 7 天 / `sys_log_auth` 180 天 + 首周 dry-run；多实例延后实施；移动端本轮不做商店发布（debug APK 侧载 + 真机验收清单）。详见 [ADR 0043](../../adr/0043-auth-realm-capability-unification-and-unified-opaque.md)、[ADR 0044](../../adr/0044-native-cap-strategy-and-miniapp-wxwebassembly-gate.md)、[ADR 0045](../../adr/0045-internal-typed-policy-center-evolution.md) 与 [决策记录](../../plans/auth-module-audit-2026-12-15-decisions.md)（O-01..O-10）。下方状态表按「已提交历史批次 + Round 2 本地提交（未 push）」标注。

| 能力                                                                       | 当前状态                                                  | 说明                                                                                                                                                                                                                                                                                                                                                          |
| -------------------------------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 设备绑定、请求签名、CAP、RT 轮换、六档数据权限、PG RLS                     | 已落地                                                    | 本章按现状描述                                                                                                                                                                                                                                                                                                                                                |
| `realm` 三表（user/role/menu）与回填、`(realm, role_name)` 唯一约束        | 已落地                                                    | 迁移把现有行回填 `admin`；权限计算按 `user.realm` 过滤角色与菜单                                                                                                                                                                                                                                                                                              |
| `clientType` 登录取参、AT 的 `realm` + `ct`                                | 已落地（当前代码口径）                                    | OPAQUE / OTP / refresh / 会话管理都解析端上下文；未声明时按 `admin-web` 兼容；OPAQUE 入口当前只放行 `admin-web` / `admin-desktop`（2026-12-16 已批准双域统一 OPAQUE，待 P2 实施），OTP 入口放行四端（`admin-web` / `admin-desktop` / `miniapp` / `mobile-app`，K7c 后两域均可）；RT JWT 自 179346 起只含 `sid` / `jti`                                        |
| `auth_client_policy` 表、DB 优先读取、env/内置默认兜底                     | 已落地                                                    | K7b 起每 `(realm, client_type)` 一行（迁移 179355 恢复 `realm` 列与组合唯一键）；`(admin, miniapp)` / `(admin, mobile-app)` 由 K7c（179356）启用为 `status=true`、其余配置列 NULL（按 realm floor / 默认）；`on_new_login` / `max_sessions` / `absolute_ttl_seconds` / `require_*` 都有表字段                                                                 |
| RT 的 cookie / `x-refresh-token` / `body.refreshToken` 三通道（登录/刷新） | 已落地                                                    | 读取在 `getWalnutAdminRefreshTokenJti`；非浏览器端登录/刷新响应体回传 `refreshToken`；MFA 各轮换入口同样按端回传 body jti                                                                                                                                                                                                                                     |
| `GET/DELETE /auth/sessions`、`POST /auth/sessions/revoke-all`              | 已落地                                                    | 列本人现役会话、按 sid 踢、全端登出（`keepCurrent` 可选）；admin 端 `/me/tabs/security/tab3` 已有会话管理 UI（列表 / 按 sid 撤销 / 全端撤销保留当前、visitor 只读提示、legacy `sid=null` 不可按 sid 撤销）；**Round 2 本地提交（`3a3af38e` + `f465f005`，未 push）**补 `deviceName` / `lastActiveAt`（来自 `sys_user_device` 批量读）与 UI 展示，`AU-07` 关闭 |
| 多端内核与后续 auth 迁移的库表/索引变更、接口与开关清单                    | 已落地                                                    | 逐迁移字段、存量回填、DOWN 行为与风险见 [数据库与接口变更](./database-and-api-changes.md)；迁移清单以 `apps/server/apps/api/migrations/` 目录为准（该页详表覆盖内核批次，后续 179347 起见 §2.4.1）                                                                                                                                                            |
| 40121 / 40122 / 40123 / 40124 与绝对 TTL、RT reuse 10 秒宽限               | 已落地                                                    | `AUTH_RT_REUSE_GRACE_SECONDS` 默认 10；宽限内 40102，宽限外撤销该用户该设备该端该会话（`clientType` + `sessionId`）并 40124，同设备另一端不误踢                                                                                                                                                                                                               |
| admin AT 内存化 + sessionKey 恢复（3A）                                    | 已落地                                                    | AT 只存内存；sessionKey 在 sessionStorage（24h 滑动）；新标签页经 BroadcastChannel 请求，拿不到回登录页（见 [Token 与会话](./token-session.md#client-credential-storage)）                                                                                                                                                                                    |
| CSRF 结论（3B）                                                            | 已落地                                                    | `SameSite=Lax` + `AuthRequestOriginGuard` 覆盖 refresh / signout；不引入 double-submit，触发条件见 [设备与请求安全](./request-security.md#csrf)                                                                                                                                                                                                               |
| 日志脱敏门禁 / `test:security` / 运维 runbook（3C）                        | 已落地                                                    | `log-redaction.drift.spec.ts` + `pnpm -C apps/server test:security`；runbook 清单见 [认证运维 Runbook](./runbook.md)                                                                                                                                                                                                                                          |
| 登录审计的 `client_type` / `realm`                                         | 已落地                                                    | `sys_log_auth` 两列由迁移回填；认证日志写入按 header/body 推导                                                                                                                                                                                                                                                                                                |
| 全局 Guard 按 clientType 读取 Device/Sign/CAP/MFA 档位                     | 已落地（四端）                                            | `auth_client_policy.require_*` 已由 Device/Sign/CAP/MFA Guard 消费；K7c 起 `(admin, miniapp)` / `(admin, mobile-app)` 也是现役策略行。Device/Sign/MFA/Risk 的 deviceId 已走统一 helper（签名 cookie 优先、`x-device-id` 回落）；**CAP / Lock 的 deviceId 已由 Round 2 本地提交 `5bb3cba5` 统一走 `resolveGuardDeviceId`（未 push，`AU-05` 关闭）**            |
| visitor 只读语义（全页面可见 + 只读权限）                                  | 已落地                                                    | `/auth/permissions` 按 realm 派生 `status=true && show=true` 全量菜单；权限串只含只读后缀 + ALI STS；写权限只能来自其他角色（AUTHZ-06 不回归）                                                                                                                                                                                                                |
| AUTHZ-01 / AUTHZ-02                                                        | 已落地                                                    | 守卫统一用 effectiveRoleMode 与 effective 角色集合；`app.functional.role` 变更清用户授权快照、不强制重登（见 [授权](./authorization.md#effective-role-mode)）                                                                                                                                                                                                 |
| 179346 去重                                                                | 已落地                                                    | 策略表单列 `client_type` 唯一（realm 派生化）、按表补值域 CHECK、删除无使用点索引；RT JWT 只签 `sid` / `jti`                                                                                                                                                                                                                                                  |
| socket 主动断开已撤销会话                                                  | 已落地                                                    | `AUTH_SESSION_REVOKED` / `AUTH_AUTHZ_VERSION_BUMPED` 事件驱动 socket 主动断开；**R3-B1 已落地跨实例 Redis pub/sub 事件总线 + 60s socket reconcile + OAuth SSE 跨实例投递**（`AUTH_EVENT_BUS_ENABLED=false` 可退化为进程内）                                                                                                                                   |
| 端级安全档位的原生端 deviceId 读取                                         | **已提交（本地分支，未 push）**                           | Device / Sign / MFA / Risk 已走统一 helper；CAP / Lock 已由 Round 2 本地提交 `5bb3cba5` 改走 `resolveGuardDeviceId`（浏览器只认签名 cookie、原生端按 AT `ct` 回落 `x-device-id`，未登录 / 非法声明回落 `admin-web` 最严档位；复审修复 CAP / Lock 只按可信通道读 deviceId、CAP 缓存按无 deviceId 分区已并入）；`AU-05` 关闭。                                  |
| 微信小程序登录（历史 Batch A）                                             | **legacy / 默认关闭**                                     | `WechatController` 与 `/auth/wechat/*` 端点保留（迁移 179349），`app.auth.wechat.authEnable=0`；当前登录方式不含微信，详见 [登录与账号域](./login-account.md) 的 legacy 说明                                                                                                                                                                                  |
| app realm 账号密码 + 手机/邮箱 OTP                                         | 已落地（自动化；2026-12-16 已批准 OPAQUE 统一待实施）     | B2 后端 OTP、B3 小程序登录 UI、B4 app 账号密码均已落地；真机 / runtime 证据待补。OTP 入口放行四端，账号密码当前只服务 app realm；管理员在 `miniapp` / `mobile-app` 走 OTP + MFA 获得 admin realm（K7c），app 账号仍进 app realm。**2026-12-16 决策（ADR 0043）**：统一 OPAQUE、旧 app Argon2id 硬切（OTP 重置）、小程序验证前隐藏密码入口，待 P2–P3 实施      |
| app realm 默认角色 `app-user`                                              | 已落地                                                    | 179349 建角色（SELF、零菜单）；自动注册在 `newUserSignup=1` 时授予 `app-user`；开关关闭只影响新用户建号分支（40108），身份/绑定行指向的用户不存在等异常另有 40108 分支                                                                                                                                                                                        |
| OAuth / Google 的 `clientType`                                             | 已落地                                                    | Google / Gitee / GitHub 入口都调 `resolveClientContext` 与入口白名单（仅 `admin-web` / `admin-desktop`）：非法值 40099、非白名单端 40122；OAuth 回调以 `state` 绑定的 `clientType` 签发，显式声明不一致 40099，未声明也不降级成 `admin-web`。这些 OAuth 入口仍不签发 `miniapp` / `mobile-app` 会话                                                            |
| `auth_client_policy` CRUD API                                              | 已落地                                                    | `GET /system/auth/policy`（全量）、`GET/PATCH /system/auth/policy/:realm/:clientType`、`PATCH .../status`，带 `system:auth:policy:*` 权限、乐观锁 `expectedVersion` 与操作日志；改行最多 60 秒生效（跨实例经 R3-B1 总线失效）                                                                                                                                 |
| 策略表前端配置页                                                           | 已落地                                                    | admin 页面 `/system/auth-policy`（System 菜单下可见 `AuthPolicy`，组件 `system/auth-policy/index`）：列表 / 详情 / 编辑 / 启停，`reason`、`expectedVersion`（冲突 40003）、每字段显式 / 继承切换；visitor-only 页面只读门禁 + 服务端 `VisitorDeny`                                                                                                            |
| P1-9 OPAQUE/OTP 收口、P1-10 Google 补全                                    | 已落地                                                    | register/change-password 要求一次性再认证 ticket；忘记口令走匿名 OTP → OPAQUE 重置并全端下线；Google 同邮箱复用 + identity/oauth 绑定、远程 JWKS、`defaultClosed` 已移除                                                                                                                                                                                      |
| `AuthorizationProvider` 端口与 `PermissionMatcher` 通配符                  | 已落地                                                    | `RbacAuthorizationProvider` 只读实时 membership；精确 + 授予侧通配符 + AND/OR + `orRole`，`*` 仅 root；Guard 不再直接读缓存；**admin 前端 `hasPermission` 已与后端共用 `@walnut/contract` 同一 matcher**（2026-12-16 收口）                                                                                                                                   |
| admin MFA 管理 UI                                                          | 已落地（有边界；WebAuthn 列表 / 解绑为 Round 2 本地提交） | `/me/tabs/security/tab2`：TOTP 首绑 / 启停 / 换绑 / 解绑 + WebAuthn 绑定 / 多凭据列表 / 解绑（Round 2 本地提交 `3a3af38e` + `f465f005`，未 push，`AU-08` 关闭）；visitor 只读。限制：已绑定 TOTP 无法重显二维码 / 备用码（`AU-09` 仍登记）                                                                                                                    |
| Prometheus / 指标端点                                                      | 已落地（opt-in）                                          | `/internal/metrics` 已实现：`METRICS_ENABLED=true` 且 `METRICS_TOKEN`（>=32 字符）才挂载，Bearer token 鉴权；默认关闭。授权/重用指标同时保留 `[AuthzMetrics]` / `[AuthMetrics]` / `[AuthAudit]` 结构化日志                                                                                                                                                    |

> 本章是 **2026-12-16 的状态快照**（2026-12-15 夜间全量审计与修复后 + Round 2 本地提交改动）。引用前先看代码，冲突时以代码为准。剩余未接线 / 边界项以 §6 状态表的状态列为准：TOTP 重显二维码 / 备用码仍待补（`AU-09`）；用户 DTO 尚未回显 `realm`；**Round 2 已实现并已提交本地分支（未 push）**：CAP / Lock 原生 deviceId（`AU-05`，`5bb3cba5`）、Redis 限流共享存储（`AU-06`，`53fbd8c5`）、会话 DTO `deviceName` / `lastActiveAt`（`AU-07`，`3a3af38e` + `f465f005`）、WebAuthn 列表 / 解绑（`AU-08`，`3a3af38e` + `f465f005`）、小程序端侧存储加密（`AU-12`，`4770ca32`）、桌面 QR 深链（`AU-14`，`6d9525b7` + `65936b1d`）；**2026-12-16 已批准待实施（P0–P3 尚未实现）**：realm 能力矩阵统一 / 双域 / 中立 QR、统一 OPAQUE 与旧 app 口令硬切（`AU-26` / `AU-27`）、标准 CAP / `X-Cap-Token`（`AU-28`）、内部策略中心（`AU-29`）、admin native 观察回滚（`AU-30`）；多实例延后实施（`AU-18`）。策略表前端配置页、会话管理 UI、MFA 管理 UI、admin 通配匹配、OpenAPI 安全元数据与跨实例事件总线均已落地。app realm 的账号密码 / 手机 OTP / 邮箱 OTP 已落地（自动化），不再是「计划中」；K7a / K7b / K7c 已完成（K7c 自动化），`miniapp` / `mobile-app` 的 admin realm 已放开，`admin-mobile` 已完全移除（无兼容层）。微信是 legacy / 默认关闭，不算「未接线」。`active=false` 语义见 [设备与请求安全](./request-security.md)（活动 / 留存标记，非拒绝 / 退役）。审计与遗留见 [评审快照](../../review/backend/auth-module-audit-2026-12-15.md) / [遗留台账](../../plans/auth-module-audit-2026-12-15-ledger.md) / [决策记录](../../plans/auth-module-audit-2026-12-15-decisions.md)。

## 7. 约定 {#conventions}

- 错误码写成 `HTTP 语义三位 + 两位细分`，如 `40120`；响应仍是 HTTP 200 + `body.code`（CAP 的 `FreeResponse` 与 OAuth SSE 例外）。
- 「未接线」表示字段/表/路由已经存在，但消费方（guard、socket、端侧）还没接上。
- 「legacy / 默认关闭」表示代码与端点保留、但当前不作为支持能力；微信小程序登录是唯一此类，关闭开关是 `app.auth.wechat.authEnable=0`。
- 本簇页面引用旧模块页时只链接、不复制；旧模块页仍是接口细节与历史注记的深潜入口。
- 文档里的代码锚点优先用小节标题的稳定 id（如 `#guard-chain`），代码侧可用 `// LINK: <页面>#<anchor>` 引用；标题文字可改，id 不改。
