---
docType: reference
owner: auth
---

# 权限与安全

> **定位**：把认证、授权、设备 / 请求安全、数据权限、审计按「请求从哪来 → 凭什么进来 → 能做什么 → 能看哪些行 → 出了事怎么查」串成一份手册。
> **读者**：改认证 / 授权 / 数据权限代码、排查 401 / 403 / 406 系列错误、评估多端接入的后端与前端开发者。
> **权威边界**：行为以当前代码为准；接口与缺陷的逐条测绘以 `apps/server/apps/api/test/api/` 下的清单为真源。深潜页 [认证全链](/content/backend/modules/auth)、[安全与 guard 链](/content/backend/modules/security) 仍保留接口细节；本簇负责跨端串联与流程图。

## 1. 为什么单独成章

认证与授权是一条横切请求链，拆在五篇模块文档里读容易断点：

- **进门前**：IP / UA / 设备 / 风控 / CAP / 签名 / 锁定。
- **进来时**：AT 验签、会话存在性、授权版本、MFA 可信、双因子签名。
- **进来之后**：方法级权限 / 角色、敏感操作二次验证、数据权限谓词、RLS 天花板。
- **出去之后**：认证日志、操作日志、在线监控、授权指标。

本簇按安全域重新切分，每页固定回答：职责 → 表与缓存 → 接口 → 流程图 → 失败模式 → 测试 → 关联决策。

## 2. 模块地图与阅读顺序

| 页面                                           | 回答的问题                                                                                |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------- |
| [登录与账号](./login-account)                  | OPAQUE / OTP / Google / Gitee / GitHub 怎么登录？账号、身份、OAuth 绑定落在哪？           |
| [Token 与会话](./token-session)                | AT / RT 里有什么？刷新为什么必须轮换？会话怎么列出、踢人、全端登出？                      |
| [数据库与接口变更](./database-and-api-changes) | 多端认证改造改了哪些表、接口与开关？迁移索引与真源矩阵在哪？                              |
| [MFA](./mfa)                                   | TOTP / WebAuthn 怎么绑定与验证？ticket 是什么？                                           |
| [设备与请求安全](./request-security)           | 全局 Guard 顺序？设备、风控、CAP、签名、敏感操作各自失败成什么码？                        |
| [公共接口与 Guard 边界](./public-endpoints)    | 哪些接口匿名可达？实际生效哪些 Guard / 拦截器？登录页 CAP 触发与新增公共接口判据是什么？  |
| [授权](./authorization)                        | 角色、菜单、权限串怎么变成一次放行？`effectiveRoleMode` 与 `authzVersion` 如何生效？      |
| [数据权限](./data-scope)                       | 六档数据权限如何解析？应用层谓词与 PG RLS 如何互为保险？                                  |
| [审计与指标](./audit-metrics)                  | 登录失败、权限变更、敏感操作留痕在哪？有哪些观测面？                                      |
| [认证与权限错误码目录](./error-codes)          | 40099 / 401xx / 429xx 的语义、`meta`、客户端动作；总入口见 [错误码总览](/content/errors/) |
| [四端错误码决策矩阵](./error-code-matrix)      | 每个码的类型、请求层自动动作、三套端表现与文案来源                                        |
| [测试与故障排查](./testing-troubleshooting)    | 某个 401 / 403 / 406 该看哪层？对应哪份 spec？                                            |

```mermaid
flowchart LR
  L["登录与账号<br/>谁在登录"] --> T["Token 与会话<br/>拿到什么凭据"]
  T --> R["设备与请求安全<br/>每个请求过哪些闸"]
  R --> M["MFA<br/>第二因子是否已证明"]
  R --> A["授权<br/>能不能调这个接口"]
  A --> D["数据权限<br/>能看/改哪些行"]
  A --> AU["审计与指标<br/>发生了什么"]
  D --> AU
  AU --> TS["测试与故障排查<br/>怎么定位"]
```

**推荐阅读路径**：

- **第一次接触**：本页 → [登录与账号](./login-account) → [Token 与会话](./token-session) → [设备与请求安全](./request-security)。
- **排查 401 / 403**：直接看 [测试与故障排查](./testing-troubleshooting) 的决策树；错误码语义见 [错误码总览](/content/errors/)。
- **改角色 / 菜单 / 权限**：[授权](./authorization) → [数据权限](./data-scope)。
- **接新端**：[登录与账号](./login-account) 的多端接入 → [Token 与会话](./token-session) 的 RT 通道 → [数据库与接口变更](./database-and-api-changes)。

## 3. 身份与端：账号权限、clientType 与 deviceId {#three-dimensions}

| 维度               | 是什么（不是什么）                                 | 取值                                                     | 权威来源                                                                                              |
| ------------------ | -------------------------------------------------- | -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| 账号 / 角色 / 权限 | 全局唯一的一套授权模型；不存在按账号分类的平行体系 | 账号绑定角色，角色绑定菜单与权限码                       | `sys_user` / `sys_role` / `sys_user_role` / `sys_role_menu` / `sys_menu`（显式角色属性见 `sys_role`） |
| `clientType`       | 客户端形态与载体能力；不是账号属性                 | `admin-web` / `admin-desktop` / `miniapp` / `mobile-app` | 登录声明只是自报；AT `ct`、RT 行、会话记录才是服务端权威                                              |
| `deviceId`         | 服务端签发的设备标识；不承担账号 / 令牌语义        | `d1_` + 32 位小写 hex                                    | `sys_device`；浏览器读签名 `DEVICE_ID` cookie，原生端读 `x-device-id`                                 |

三条容易踩错的规则：

- **登录没有账号分类入参**：登录标识全局唯一，登录请求只携带登录方式与 `clientType`；端允许的登录通道与安全义务由端策略、有效角色属性共同决定。渠道 / 端策略不允许时返回受控拒绝（40122）；会话列表只按 `clientType`、设备等过滤，不再有账号分类过滤参数。
- **`clientType` 是客户端自报，但闸门用服务端签发的值**：AT 的 `ct` 由服务端签发；未登录请求忽略客户端声明，按最严档位处理。
- **`deviceId` 不能由客户端指纹派生**：形态不合法（40605）走 `POST /system/device/initial` 自愈。

## 4. 真源矩阵：这件事以谁为准 {#truth-source}

会话有**两层**，权限只有**一层**。把缓存当授权依据是多端改造里最容易犯的错误。

| 事实                    | 唯一真源                                                                 | 一句话判据                                                                           |
| ----------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| AT 是否仍然「在线」     | Redis `AUTH:SESSIONS:<userId>:<deviceId>:<sid>`                          | 每个请求查一次会话键；缺失即 40101                                                   |
| 持久会话 / 刷新凭据     | PostgreSQL `auth_refresh_token` 现役行                                   | 会话列表、按 sid 踢、全端登出都读这张表                                              |
| AT / RT claims          | 签发时的快照，不是真源                                                   | 冲突时以会话记录与 RT 行为准                                                         |
| 角色 / 菜单 / 权限串    | `sys_user` / `sys_role` / `sys_user_role` / `sys_role_menu` / `sys_menu` | `AuthorizationProvider` 只读实时 membership；缓存 miss 回源 DB                       |
| 端策略                  | `auth_client_policy`（每个 `(clientType)` 一行）                         | 读失败 `readFailed=true` 不写缓存，由入口 / 义务面 / AT / refresh 消费为 fail-closed |
| 设备身份 / 用户设备关系 | `sys_device` + `sys_user_device`                                         | 解绑设备不撤 RT：两者生命周期不同                                                    |
| 登录审计                | `sys_log_auth` 行                                                        | 不参与运行时判定                                                                     |
| 只读角色的页面可见性    | DB 菜单 `status=true && show=true` 与有效角色的 `is_read_only` 属性      | 页面可见 ≠ 权限串；只读权限由显式角色属性表达，不按角色名派生                        |

## 5. 授权缓存分层 {#authz-cache-layers}

| 键                                   | 内容                                          | TTL                | 谁写 / 谁读                                           |
| ------------------------------------ | --------------------------------------------- | ------------------ | ----------------------------------------------------- |
| `AUTH:USER:AUTHZ:<userId>:<av>`      | 用户级快照：`av`、角色、roleMode、permissions | AT 有效期          | 登录 / 刷新写角色面；provider 首次派生权限面后回写    |
| `AUTH:ROLE:PERMISSIONS:<roleId>`     | 角色 → 权限串                                 | AT 有效期          | provider 按需回填；角色授权 / 停用 / 改名时删除       |
| `AUTH:USER:VERSION:<userId>`         | 授权版本号                                    | 无 TTL（缺失按 0） | 角色 / 成员 / 状态 / 改密 / 全端登出 INCR；逐请求比对 |
| `AUTH:DATA_SCOPE:EPOCH` / 用户描述符 | 数据权限世代与用户描述符                      | 描述符 TTL = AT    | 角色 / 部门变更精确失效                               |

- **`av` 内嵌在键里**：版本变化后旧键不可达，交给 TTL 回收；旧快照不会覆盖新 AT。
- **配置变更不重登**：只改 `effectiveRoleMode` 的配置变更失效用户快照、不 INCR 版本；旧 AT 仍有效，下一请求按新 roleMode 重算。
- 逐场景失效清单与流程图见 [授权 · 缓存失效](./authorization#cache-invalidation)。

## 6. 状态与边界

- **工程主线已收口**：统一 OPAQUE、全局账号—角色—权限与多端准入、CAP、Policy Center、多实例工程前置、TOTP 防重放、桌面 loopback 均已落地；审计项已关闭。结论与未验边界见 [Auth 审计收口报告](/content/reports/auth-audit-2026-12)。
- **外部发布门禁未执行**：真机、多副本实际部署、30 天观察等见 [Auth 多实例就绪评估](/content/plans/auth-multi-instance-readiness) 与 [移动端真机验收清单](/content/plans/mobile-app-real-device-acceptance-checklist)。
- **legacy 边界**：微信小程序登录是 legacy / 默认关闭（仅基础 openid 能力保留）；当前登录方式不含微信。旧协议兼容面按迁移计划清理，不作为新客户端依据。
- **签名 / 错误码**：请求签名、v3 / v3-pre、响应签与 step-up ticket 的现行结构看 [签名与加密体系](/content/shared/sign)；三套端错误码表现看 [错误码总览](/content/errors/)；跨端流程看 [流程总览](/content/flows/)。

## 7. 约定

1. **一个事实只有一个家**：本簇每页回答固定问题，别处写一句结论 + 链接。
2. **fail-closed**：读失败不得回落宽松默认；权限 / MFA / 签名失败按协议错误码显式拒绝。
3. **不把缓存当授权依据**：缓存是派生，真源是 DB / 会话键。
4. **三套端共享协议，不共享 UI**：Web+Desktop 共用一套、小程序一套、APP 一套。

## 相关

[认证全链](/content/backend/modules/auth) ｜ [安全与 guard 链](/content/backend/modules/security) ｜ [签名与加密体系](/content/shared/sign) ｜ [流程总览](/content/flows/) ｜ [错误码总览](/content/errors/) ｜ [ADR 索引](/content/adr/)
