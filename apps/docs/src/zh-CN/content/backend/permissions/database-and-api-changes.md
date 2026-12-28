---
docType: reference
owner: backend
---

# 数据库与接口变更：多端认证改造索引

> **定位**：多端认证内核改造的**变更索引**：改了哪些表 / 列 / 索引、接口与错误码、开关，以及真源矩阵。不是运行手册。
> **读者**：评审、准备上线 / 回滚、或接小程序 / APP 的开发者。
> **权威边界**：以迁移文件与代码为准；守卫顺序、刷新链与 MFA 逐行行为归 [认证全链](/content/backend/modules/auth) 与 [Token 与会话](./token-session)。迁移清单一律以 `apps/server/apps/api/migrations/` 目录为准。

> **范围说明**：逐迁移的列级变更、回填 SQL、逐条测试矩阵与巡检记录已从文档站退役（Git 历史可查）；本页只保留**仍在用的变更面与索引**。现行 schema 与表关系见 [数据模型与表设计](/content/backend/schema)；决策见 ADR 0043–0049 / 0057–0060，其中最终账号权限模型与破坏性迁移边界见 [ADR 0059](/content/adr/0059-unified-account-role-permission-and-multiclient-access) / [ADR 0060](/content/adr/0060-unified-permission-model-migration-boundaries)。

## 1. 与 Sa-Token 的对应关系 {#sa-token-mapping}

### 1.1 身份与端 {#three-dimension-mapping}

| Sa-Token     | 本仓               | 取值                                                                                                        | 进入哪里                                                                                                                 |
| ------------ | ------------------ | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| —            | 账号 / 角色 / 权限 | 全局唯一账号、角色、菜单与权限码；角色显式属性 `is_super` / `is_read_only` / `require_mfa` / `is_protected` | `sys_user` / `sys_role` / `sys_user_role` / `sys_role_menu` / `sys_menu`、RBAC、权限缓存、数据权限、审计与 Policy Center |
| `deviceType` | `clientType`       | `admin-web` / `admin-desktop` / `miniapp` / `mobile-app`                                                    | 登录声明、AT `ct`、RT `client_type`、`auth_client_policy`、审计、会话过滤                                                |
| `deviceId`   | `deviceId`         | 服务端签发 `d1_` + 32 hex                                                                                   | `DEVICE_ID` cookie / `x-device-id`、`sys_device`、`sys_user_device`、RT 行、会话缓存键                                   |

- 账号、角色与权限全局唯一；不存在按账号分类的平行体系。一个账号可在任意 `clientType` 登录，受角色权限、登录通道能力与端策略约束；Sa-Token 的 `loginType` 不映射本仓任何现存维度。
- `deviceId` 只用于设备维度，不承担账号或令牌语义。

### 1.2 借了什么、明确不引入什么

- **借**：状态化会话（Redis `AUTH:SESSIONS:<userId>:<deviceId>:<sid>` + PG `auth_refresh_token` 行）、按会话踢人、端级策略（`auth_client_policy` 每个 `(client_type)` 一行）、绝对 TTL、并发 / 替换 / 最大会话。
- **不引入**：Sa-Token 依赖 / 框架 / AOP / 表；无 `StpLogic` / `SaTokenDao`；没有把 JWT 换成无状态模式；没有新增全局 `APP_GUARD`；没有建独立 `sys_permission` 表，不接 Casbin / OpenFGA / Keycloak。
- **`clientType` 是自报值，但闸门用服务端签发值**：AT 的 `ct` 由服务端签发；未登录请求忽略客户端声明，按最严档位处理。

## 2. 数据库变更索引 {#migrations}

核心迁移（多端内核，按执行顺序）：

| 迁移                                  | 主题                                                                                            |
| ------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `1793430000000-RefreshTokenSessionId` | `auth_refresh_token` 增加 `session_id`，会话与 RT 行关联                                        |
| `1793440000000-MultiClientKernel`     | 多端内核：`client_type` / `auth_client_policy` / 绝对过期等列与表（历史迁移链已按最终结构重写） |
| `1793450000000-MultiClientRtUnique`   | RT 唯一约束收口                                                                                 |
| `1793460000000-AuthSchemaDedup`       | 认证 schema 去重与收口                                                                          |

后续迁移（按主题，不逐条展开）：

| 主题                                                                                                                | 落点                                                                                   |
| ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| 策略通道 / MFA setup、多端 Web / Desktop、标准 CAP、miniapp `cap-wx` / `opaqueClient`                               | `auth_client_policy` 等策略列；迁移目录                                                |
| Policy Center 三表（`sys_policy_value` / `sys_policy_revision` / `sys_policy_mode`）与 `app_setting` 安全策略键迁移 | Policy Center；见 [ADR 0045](/content/adr/0045-internal-typed-policy-center-evolution) |
| 会话维护 pending 标记、legacy policy 回填、TOTP 绑定唯一索引、刷新令牌活跃 / 过期索引                               | 迁移目录                                                                               |
| 设备 / 用户设备 / 登录审计                                                                                          | `sys_device` / `sys_user_device` / `sys_log_auth`                                      |

关键表与职责：

| 表                                                             | 职责                                                                                                               |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `auth_refresh_token`                                           | RT 行级轮换、`session_id`、`client_type`、`absolute_expires_at`、`revoked` / `revoke_reason`；会话列表与踢人的权威 |
| `auth_client_policy`                                           | 每 `(client_type)` 一行：并发、共享、最大会话、新登录策略、替换范围、绝对 TTL、安全档位、允许登录通道              |
| `sys_policy_value` / `sys_policy_revision` / `sys_policy_mode` | Policy Center 的生效值、版本、模式（observe / enforce）；安全族 enforce-only                                       |
| `sys_device` / `sys_user_device`                               | 设备身份与用户设备绑定 / 信任；封禁 / 锁定判定回源设备表                                                           |
| `sys_log_auth`                                                 | 登录审计；`client_type` 只是快照，不参与运行时判定                                                                 |

> 列定义、回填 SQL、幂等 / DOWN 口径看迁移文件头；旧库不再提供原地升级（旧结构相关迁移链已按最终结构重写），必须按 [ADR 0060](/content/adr/0060-unified-permission-model-migration-boundaries) 备份后重建导入。

## 3. 接口变化 {#api-changes}

### 3.1 端上下文与登录入口矩阵 {#login-entry-matrix}

- **没有账号分类登录入参**：登录标识全局唯一，登录请求只携带登录方式与 `clientType`；端允许的登录通道与安全义务由 `auth_client_policy` 与有效角色属性共同决定，不满足时返回受控 40122。
- 四端均可用 OPAQUE 与 OTP；OAuth 仅 Web / 桌面，微信仅小程序；`clientType` 决定端级策略、载体能力、CAP / 签名档位与 RT 通道。
- 扫码确认只要求已认证、端具备 `qrConfirmUi` 且满足权限与安全策略；确认后以确认者账号签发会话，保留一次性消费、租约、绑定、防跨账号接管与审计，不再存在按账号分类设定的目标 / 允许矩阵。
- 非法 `clientType` 受控 40099；`deviceId` 形态不合法 40605（客户端走 `/system/device/initial` 自愈）。

### 3.2 凭据通道、响应体与会话管理

| 面              | 现行口径                                                                                                                       |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| RT 通道         | 浏览器 / 桌面走 cookie；原生端（miniapp / mobile）走 body / header；登录、刷新、登出统一由服务端校验                           |
| 登录 / 刷新响应 | AT / RT + `sessionKey`（仅响应签 `kResp` 的 HKDF ikm；不参与请求签）；`exportKey` 只在客户端产生，服务端不返回                 |
| 会话管理        | `GET /auth/sessions`（可按 `clientType` / `deviceId` 过滤）、`DELETE /auth/sessions/:sid`、全端登出；权威是 RT 现役行 + 会话键 |
| 刷新与轮换      | RT 行级轮换；旧 RT 重放按 reuse detection 处理；绝对 TTL 到点 40123                                                            |
| MFA / step-up   | 40119 → 敏感验证 → 一次性 `X-Sign-Ticket`（约 45s）→ 重放原请求；详见 [MFA](./mfa) 与 [签名与加密体系](/content/shared/sign)   |
| 错误码          | 认证 / 权限错误码目录与三套端行为矩阵见 [错误码总览](/content/errors/)                                                         |
| Token claims    | `sid` 必填；`ct` 由服务端签发；`mfaVerified` 是**设备信任**，不是本会话 MFA 状态                                               |
| 签名头          | `X-Sign-Version` / `X-Sign` / `X-Sign-Ticket` 等现行结构见 [签名与加密体系](/content/shared/sign)                              |

## 4. 开关与默认值 {#switches}

- 安全策略默认值、模式（observe / enforce）与例外统一在 **Policy Center**（`/system/policy-center`）；env 只保留启动级 kill switch 与基础设施配置。
- 环境变量清单与分类以 `apps/server/libs/config` 的 env 注册表为准；治理决策见 [ADR 0046](/content/adr/0046-backend-env-config-governance)。
- 签名协议 v3-only（请求 v3 / v3-pre，响应 `resp-v3`）；响应签默认全覆盖（ADR 0061），无路径白名单、无响应签运行期策略族、无版本 / 模式开关；详见 [签名与加密体系](/content/shared/sign)。

## 5. 真源矩阵 {#truth-source-matrix}

| 事实                 | 唯一真源                                                                                                                                                                                                 |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 表结构 / 列 / 索引   | `apps/server/apps/api/migrations/` + [数据模型与表设计](/content/backend/schema)                                                                                                                         |
| 在线会话             | Redis `AUTH:SESSIONS:<userId>:<deviceId>:<sid>`                                                                                                                                                          |
| 持久会话 / 刷新凭据  | PG `auth_refresh_token` 现役行                                                                                                                                                                           |
| 端策略               | `auth_client_policy` 行（读失败 fail-closed） + Policy Center                                                                                                                                            |
| 角色 / 菜单 / 权限串 | `sys_user` / `sys_role` / `sys_user_role` / `sys_role_menu` / `sys_menu`                                                                                                                                 |
| 设备身份 / 绑定      | `sys_device` + `sys_user_device`                                                                                                                                                                         |
| 错误码语义           | [错误码总览](/content/errors/) 与 `@walnut/contract`                                                                                                                                                     |
| 请求 / 响应签名      | [签名与加密体系](/content/shared/sign) 与代码                                                                                                                                                            |
| 决策理由             | [ADR 0043](/content/adr/0043-auth-capability-matrix-and-unified-opaque)–[0049](/content/adr/0049-desktop-loopback-progressive-enhancement-diagnostics)、[0057](/content/adr/0057-permission-convergence) |

## 相关

[权限与安全总览](./index) ｜ [Token 与会话](./token-session) ｜ [设备与请求安全](./request-security) ｜ [认证全链](/content/backend/modules/auth) ｜ [Auth 审计收口报告](/content/reports/auth-audit-2026-12)
