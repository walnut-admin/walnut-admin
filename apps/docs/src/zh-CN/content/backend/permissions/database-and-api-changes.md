# 数据库与接口变更：多端认证改造到底改了什么

> **定位**：把 2026-12-11 落地的「参考 Sa-Token 的多端认证内核」按**变更面**重述一遍：改了哪些表、列、索引，哪些接口与错误码，哪些开关，以及每个改动的回滚代价。它回答的是「相对改造前改了什么」，不是运行手册。
> **读者**：评审这次改造、准备上线/回滚、或准备接小程序/App 的仓库所有者与开发者。
> **权威边界**：以迁移文件与代码为准；守卫顺序、刷新链与 MFA 的逐行行为仍归 [认证全链](../modules/auth.md) §3.6 与 [Token 与会话](./token-session.md)。本页只做变更清单与证据索引。
> **状态口径**：与[章节总览](./index.md)一致——「已落地」表示表/字段/接口都在；「部分」表示主路径已接但仍有守卫/端未接；「未接线」表示字段或路由已存在但消费方还没接上。P1 内核、P1-9/P1-10、P2 授权抽象、P1-7 的 admin-web/desktop 安全档位与策略表 CRUD API 均已落地；CAP / Lock 的原生端 deviceId 读取、标准 CAP 与 `X-Cap-Token`、双域 / 统一 OPAQUE / 中立 QR / P2 客户端已实现（2026-12-16，本地分支已分多批提交，未 push；实现批次 `55c65056..cef6ef77`，其后含清理与文档提交，详见 git log）。微信小程序登录是 **legacy / 默认关闭**（历史 Batch A，`app.auth.wechat.authEnable=0`），当前登录方式不含微信；旧 app 账号密码已移除，app realm 为手机/邮箱 OTP + 统一 OPAQUE（`miniapp` 保持 OTP-only）；K7a / K7b / K7c 已完成（K7c 自动化）。
> **2026-12-16 状态刷新（优先于下文历史段落）**：本文 §2–§8 按 2026-12-11/12 的基线保留变更面与测试快照；此后已落地：生产准入拒绝未设置 / 显式 `observe`（仅限时 `AUTH_ALLOW_OBSERVE_IN_PROD=1` 豁免；dev/test/stage 不变）、OpenAPI 安全元数据（`x-walnut-guards` / `x-walnut-permission` / `x-walnut-role` / `x-walnut-role-mode`）与 `currentRole: string | null` / 新签 AT `sid` 必填、策略表 admin UI `/system/auth-policy`（含 `allowed_login_channels` / `require_mfa_setup`）、admin 通配匹配 / 会话 UI / MFA UI / visitor 页面只读门禁、seed 最小权限矩阵与 `adminSignup: 0`、跨实例事件总线（R3-B1）、迁移 `179357`（策略通道 / MFA setup 列）/`179358`（双域 Web / Desktop 行）/`179359`（desktop / mobile 标准 CAP）；v1 `app-password` 模块 / 路由 / 设置与 `@node-rs/argon2` 已移除；`LoginChannel.APP_PASSWORD` 已移除（`sys_log_auth` 历史 `password` 值仅为存量行保留）；自服务权限 `MePermissions` / 偏好与 OPAQUE 改密权限点已移除并清理 seed 菜单 / 角色授权；CI app-password e2e step 已移除；`AuthCapabilitiesController` 使用精确 `/auth/capabilities` 前缀。当前口径以 [权限与安全总览](./index.md) §6 与 [评审快照](../../review/backend/auth-module-audit-2026-12-15.md) / [实施报告](../../reports/auth-module-audit-2026-12-15-implementation.md) / [realm 计划 §12](../../plans/auth-realm-capability-unification-plan.md) 为准；下文标注「未接线」「单实例」「待实施」的旧表述已被这些更新覆盖。
> **基线**：变更面的逐项证据以 2026-12-11 的 HEAD `8324a6bd`（P2 授权抽象 / P1-7 / P1-9 / P1-10 收口后）为记录基线；本页 §2.1–§2.4 逐条展开多端内核迁移（179343–179346），179347 之后的 auth 迁移见 §2.4.1 与 `apps/server/apps/api/migrations/` 目录。行号按该基线，**符号名优先于行号**。此后 visitor 只读语义、AUTHZ-01/02 与 MFA effective 口径的改动已在 2026-12-11 的 `b79dbe09` 复核；2026-12-12 的登录方向变更（微信 legacy/default-off、app realm OTP 计划）已同步到相关段落；代码与迁移冲突时以迁移/代码为准。

## 1. 与 Sa-Token 的对应关系 {#sa-token-mapping}

### 1.1 三维身份：loginType / deviceType / deviceId 到 realm / clientType / deviceId {#three-dimension-mapping}

Sa-Token 的多端模型是三个正交维度：`loginType`（账号体系）、`deviceType`（终端类型，自由字符串）、`deviceId`（设备标识）；本仓沿用这个拆分，但把前两者收窄成封闭枚举。

| Sa-Token     | 本仓         | 取值                                                     | 进入哪里                                                                                             | 证据                                                                                                                     |
| ------------ | ------------ | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `loginType`  | `realm`      | `admin` / `app`                                          | 登录入口绑定、AT claims、RT 行、Redis 会话记录、`sys_user` / `sys_role` / `sys_menu`、审计、权限计算 | `packages/platform-any/contract/src/client.ts:14-22`；迁移 `1793440000000-MultiClientKernel.ts` 的 realm 段              |
| `deviceType` | `clientType` | `admin-web` / `admin-desktop` / `miniapp` / `mobile-app` | 登录声明、AT 的 `ct`、RT 行 `client_type`、`auth_client_policy`、审计、会话列表过滤                  | `packages/platform-any/contract/src/client.ts:24-39`；`apps/server/libs/auth/src/modules/client/client-context.ts:14-33` |
| `deviceId`   | `deviceId`   | 服务端签发的 `d1_` + 32 hex                              | `DEVICE_ID` cookie 或 `x-device-id` header、`sys_device` / `sys_user_device`、RT 行、会话缓存键      | `apps/server/libs/cookie/src/helpers.ts:63-74`；`apps/server/libs/guards/src/guards/device.guard.ts:92-104`              |

规则与 Sa-Token 调研篇一致：`realm` 是账号域/权限域，不是端类型；一个 realm 可以挂多个 clientType；`deviceId` 只用于设备维度，不承担账号或令牌语义（计划 §2.3；`packages/platform-any/contract/src/client.ts:8-12`）。

### 1.2 借了哪些概念 {#borrowed-concepts}

| 概念        | Sa-Token 的做法                                                     | 本仓的落点                                                                                                                                                                                                                                                    | 差异与取舍                                                                                                                                                                                                                                             |
| ----------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 状态化会话  | `token → loginId` 映射 + Account/Token Session，注销/踢人直接改映射 | 短 AT + Redis `AUTH:SESSIONS:<userId>:<deviceId>:<sid>` + PG `auth_refresh_token` 行；每个请求校验会话键存在性                                                                                                                                                | 没有把整包 Session JSON 塞进一个 key；AT 仍是 JWT，但撤销靠会话键与版本号，不靠缩短 TTL（`apps/server/libs/auth/src/modules/session/session.service.ts:18-43`）                                                                                        |
| 踢人        | 把映射写成墓碑 `-5`，保留「被踢」语义                               | `auth_refresh_token.revoked=true` + `revoke_reason`，删除会话键；下一次请求 40101；`DELETE /auth/sessions/:sid` 可按会话踢                                                                                                                                    | 墓碑不是数字，而是 `revoke_reason` 字符串 + 错误码；原因供审计/语义判定，不直接回给客户端（`apps/server/libs/auth/src/modules/session/session-management.service.ts:62-99`）                                                                           |
| 顶人 / 替换 | 新登录把同 `deviceType` 的旧终端标记 `-4`                           | `auth_client_policy.on_new_login=replace` + `replace_scope`（`same_client` / `all_clients`）；默认仍是 `reject`（同设备重复登录 40109）                                                                                                                       | 默认行为与 P1 之前一致（零回归）；「替换」是显式配置项，不是登录默认（`packages/platform-any/contract/src/client.ts:84-102`；`apps/server/libs/auth/src/modules/refresh/shared/refresh.shared.service.ts:630-725`）                                    |
| 撤销原因    | 数字墓碑 `-4` / `-5`，原因由值本身表达                              | `revoke_reason` 取值集：`rotate`、`userKickOther`、`versionUpgrade`、`deviceBanned`、`updatePass` 等；绝对过期复用 `versionUpgrade`，重用检测复用 `userKickOther`                                                                                             | 新增枚举值会撞 `revoke_reason` 的 CHECK 与 DTO/实体三方 drift；因此没有给 40123/40124 各造一个新 reason（计划 §3.2.1 偏差 3）                                                                                                                          |
| 绝对 TTL    | `timeout`（令牌总时限）与 `active-timeout`（活跃续期）两层          | `auth_refresh_token.absolute_expires_at` 是总时限；`expired_at` 仍是滑动续期；轮换只续滑动 TTL，不重置绝对上限；到点 40123                                                                                                                                    | RT JWT 的 `exp` 被策略忽略（`ignoreExpiration: true`），行上的 `expired_at` 与 `absolute_expires_at` 才是权威（`apps/server/libs/auth/src/modules/refresh/refresh.strategy.ts:17-20`）                                                                 |
| 端级策略    | `isConcurrent` / `isShare` / `maxLoginCount` / `deviceType` 组合    | `auth_client_policy` 每个 `(realm, client_type)` 一行（K7b）：并发、共享、最大会话、新登录策略、替换范围、绝对 TTL、安全档位                                                                                                                                  | 多了「未配置端的同 realm 地板」与「表缺失回落默认」，防止客户端靠自报端类型选到更宽松策略（`apps/server/libs/auth/src/modules/client/client-policy.service.ts`）                                                                                       |
| 终端列表    | Account-Session 里的 `terminalList`（`SaTerminalInfo`）             | `GET /auth/sessions` 直接列 `auth_refresh_token` 现役行，带 `sid` / `deviceId` / `clientType` / `realm` / `current`                                                                                                                                           | 没有单独的终端表；会话列表的权威来源就是 RT 行（`apps/server/libs/auth/src/modules/session/session-management.service.ts:29-54`）                                                                                                                      |
| 二级认证    | `safe` 标记 + `safeTime`                                            | 既有 MFA ticket / `AUTH:MFA:VERIFIED`；`auth_client_policy.require_mfa=true` 时 MFA Guard 取消 visitor 豁免，`false` 保持账号级基线（原生端 `miniapp` / `mobile-app` 在 `mfaSetup=false` 时放行；浏览器端或 `require_mfa=true` 才 40114/按 `mfa_setup` 判定） | `require_mfa` 已被 MFA Guard 消费；visitor 豁免以 **effective 集合恰好只有 visitor** 为判据（COMBINE 含业务角色不豁免）；MFA Guard 的 deviceId 已走统一 helper（cookie 优先、`x-device-id` 回落）（`apps/server/libs/guards/src/guards/mfa.guard.ts`） |

> **visitor 产品语义（2026-12-11）**：visitor = 所有页面可见（`/auth/permissions` 按 realm +
> `status=true && show=true` 派生全量菜单）+ 只读权限（仅 `list` / `read` / `tree` /
> `detail` / `export` / `download` / `getDevice` / `getSnapshot` / 监控只读指标 +
> `app:shared:ali:sts` 的权限串；写权限只能来自其他角色）。`visitor + 业务角色 COMBINE`
> 是并集；`SWITCH` 当前业务角色不因 junction 含 visitor 获得额外只读/页面。AUTHZ-06 不回退。
>
> **设备隐私反查（P0-B）**：`getCurrentUser` / `getHistoryUsers` 不在 visitor 只读后缀里；
> `/system/device/list`、`/system/device/:id/current-active-user`、
> `/system/device/:id/history-users` 另挂 root/developer/admin 角色策略 + `VisitorDeny`
> （visitor-only 40105）。设备表的数据权限豁免不能替代该端点级判据。

### 1.3 明确没有引入什么 {#not-introduced}

- **没有引入 Sa-Token 依赖、框架、AOP、静态门面或表。** 没有 `StpLogic` / `StpUtil` / `SaTokenDao` / `SaSession`，也没有 `sa-token` 前缀的数据库表；状态仍落在既有的 Redis 会话键与 PG `auth_refresh_token`。计划的非目标原文见 `apps/docs/src/zh-CN/content/plans/auth-multi-client-upgrade-plan.md:28-34`，工作留痕的表述见 `apps/docs/src/zh-CN/content/plans/overnight-worklog.md:77`。
- **没有把 JWT 换成无状态/Mixin 模式。** 保留「短 AT + 会话存在性 + RT 轮换」；新增的是端维度与绝对上限，不是新的令牌形态。
- **没有新增全局 `APP_GUARD`。** realm / clientType / authzVersion 的校验放进现有 `JwtAccessTokenStrategy` 与共用的 `validateAccessPayload`，避免改动黄金守卫序列（计划 §2.1；`apps/server/libs/auth/src/modules/jwt/access-payload.validator.ts:13-31`）。
- **没有建独立 `sys_permission` 表、没有接 Casbin/OpenFGA/Keycloak。** 授权抽象已按 P2-1/P2-2 落在 `AuthorizationProvider` 端口 + `PermissionMatcher` 纯函数上，默认实现仍读现有角色/菜单表；D4 明确不建独立权限表（见 §5.4）。

## 2. 数据库变更总表 {#migrations}

本页逐条覆盖多端内核迁移，按执行顺序：

1. `apps/server/apps/api/migrations/1793430000000-RefreshTokenSessionId.ts`
2. `apps/server/apps/api/migrations/1793440000000-MultiClientKernel.ts`
3. `apps/server/apps/api/migrations/1793450000000-MultiClientRtUnique.ts`
4. `apps/server/apps/api/migrations/1793460000000-AuthSchemaDedup.ts`

这些迁移的 UP 都使用 `IF NOT EXISTS` / `IF EXISTS` / 幂等 DO 块，可重复执行；DOWN 只回滚本迁移新增对象。幂等与回滚口径写在各自文件头。迁移清单一律以 `apps/server/apps/api/migrations/` 目录为准；179347 之后的 auth 迁移见 §2.4.1。

### 2.1 `1793430000000-RefreshTokenSessionId` {#migration-179343}

**表：`auth_refresh_token`**

| 变更   | 类型 / 默认            | 索引 / 约束                   | 存量回填                                                              | DOWN                                                     |
| ------ | ---------------------- | ----------------------------- | --------------------------------------------------------------------- | -------------------------------------------------------- |
| 新增列 | `session_id uuid NULL` | `idx_rt_session (session_id)` | 迁移**不做 SQL UPDATE**：旧行保持 `NULL`，由下一次 refresh 轮换时回填 | `DROP INDEX idx_rt_session`，再 `DROP COLUMN session_id` |

关键行为：

- 旧行 `session_id = NULL` 照常工作（滚动升级窗口）；新行与每轮轮换写入 RT JWT 的 `sid`。refresh 时若旧行为空则回填；行值非空且与 JWT `sid` 不一致 → 40102。证据：迁移头注释 `1793430000000-RefreshTokenSessionId.ts:5-17`；轮换回填在 `apps/server/libs/auth/src/modules/refresh/shared/refresh.shared.service.ts:462-510`；不一致判定在 `refresh.shared.service.ts:824-834`。
- 会话管理按 `sid` 精确踢人的前置就是这一列；没有它只能按 `(user, device)` 整组撤。`idx_rt_session` 服务「按会话定位 RT」。
- **回填不在迁移里**：任务口径里的「回填/兼容」实际分两段——旧行可空兼容是迁移列定义的直接结果，值回填发生在应用层轮换时。若不做任何 refresh，旧行会一直是 `NULL`。
- DOWN 会丢掉已经写入的 `session_id`，但不影响 RT 行继续使用；回滚后会话列表里的 `sid` 仍来自 RT JWT 载荷，只是不能按行上的会话列定位。

### 2.2 `1793440000000-MultiClientKernel` {#migration-179344}

本迁移触及 `sys_user`、`sys_role`、`sys_menu`、`sys_log_auth`、`auth_refresh_token`，并新建 `auth_client_policy`。

#### `sys_user`

| 变更   | 类型 / 默认                                  | 索引 / 约束                                                                | 存量回填                                   | DOWN                                    |
| ------ | -------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------ | --------------------------------------- |
| 新增列 | `realm varchar(16) NOT NULL DEFAULT 'admin'` | `idx_sys_user_realm (realm)`（179346 删除）；179346 补 `ck_sys_user_realm` | 由 `ADD COLUMN ... DEFAULT` 直接填 `admin` | `DROP INDEX idx_sys_user_realm`，再删列 |

- 登录签发时，用户实体上的 `realm` 是权威值；2026-12-16 起新账号共享自助注册默认且唯一目标域由 `REGISTRATION_POLICY` 给出为 `app`（`admin` 自助注册关闭，管理端创建 / 邀请）；已有账号始终以账号 `realm` 为准。四端静态允许域上限均为 `[admin, app]`（K7c 起 miniapp / mobile-app，2026-12-16 起 admin-web / admin-desktop 双域）。`admin-mobile` 是历史值（迁移 179352 引入、179356 移除），已不再签发，只保留在审计历史与迁移 DOWN 兼容说明里（`apps/server/libs/identity/src/user/shared/user.shared.service.ts`）。
- 角色轴按 `user.realm` 过滤：`populatedRolesList(user.id, em, user.realm)` 只返回同 realm 的角色（`apps/server/libs/identity/src/user/repo/user.repo.service.ts:211-246`）。
- 值域：179346 已补 `CHECK (realm IN ('admin', 'app'))`（`ck_sys_user_realm`）；索引因无查询使用点删除。

#### `sys_role`

| 变更       | 类型 / 默认                                  | 索引 / 约束                                                                             | 存量回填                                   | DOWN                                                                                                                          |
| ---------- | -------------------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| 新增列     | `realm varchar(16) NOT NULL DEFAULT 'admin'` | `idx_sys_role_realm (realm)` 由 179345 补建、179346 删除；179346 补 `ck_sys_role_realm` | 由 `ADD COLUMN ... DEFAULT` 直接填 `admin` | 先删 `uq_sys_role_realm_name`，重建 `uq_role_name (role_name)`，再删 realm 列与索引                                           |
| 替换唯一性 | —                                            | 删 `uq_role_name`，建 `uq_sys_role_realm_name (realm, role_name)`                       | 旧唯一索引被替换                           | **若库里已有跨 realm 同名角色，重建 `uq_role_name` 会失败**；迁移注释明确这是有意为之，要求运维先清理跨域同名行，不静默丢数据 |

- 同一角色名现在可以在不同账号域并存；代码里的角色查询按 realm 过滤，root 全量短路也只覆盖本 realm（`apps/server/libs/system/src/menu/shared/menu.shared.service.ts:143-152`）。
- 测试夹具与 seed 的 `ON CONFLICT` 目标已同步为 `(realm, role_name)`（例如 `apps/server/apps/api/test/api/helpers/auth-login.ts:86-96`）。

#### `sys_menu`

| 变更   | 类型 / 默认                                  | 索引 / 约束                  | 存量回填                                   | DOWN           |
| ------ | -------------------------------------------- | ---------------------------- | ------------------------------------------ | -------------- |
| 新增列 | `realm varchar(16) NOT NULL DEFAULT 'admin'` | `idx_sys_menu_realm (realm)` | 由 `ADD COLUMN ... DEFAULT` 直接填 `admin` | 删索引，再删列 |

- 权限计算按 realm 隔离：root 的「全量菜单」只读本 realm；非 root 的根节点与角色菜单也按 realm 过滤，避免 app 用户因残留跨域绑定看到后台菜单（`menu.shared.service.ts:143-152`；`apps/server/libs/system/src/menu/repo/menu.repo.service.ts:35-38`、`:63-67`）。

#### `sys_log_auth`

| 变更   | 类型 / 默认                                            | 索引 / 约束 | 存量回填                                 | DOWN |
| ------ | ------------------------------------------------------ | ----------- | ---------------------------------------- | ---- |
| 新增列 | `client_type varchar(24) NOT NULL DEFAULT 'admin-web'` | 无          | 由 `ADD COLUMN ... DEFAULT` 直接填默认值 | 删列 |
| 新增列 | `realm varchar(16) NOT NULL DEFAULT 'admin'`           | 无          | 由 `ADD COLUMN ... DEFAULT` 直接填默认值 | 删列 |

- 认证日志写入：`clientType` 按 header → body → 默认 `admin-web` 解析；`realm` 优先取已签出的 `request.user.realm`（AT 权威值），匿名/失败请求才按声明的 clientType 推导（`apps/server/libs/system/src/logs/auth/shared/log.auth.shared.service.ts:55-67`、`:151-175`）。
- 审计是旁路写：非法 clientType 在该路径归一为 `admin-web`，不反向影响登录响应；登录链自身仍由 `resolveClientContext` 做 40099 校验。
- 这两列没有索引；按端/域筛审计目前是顺序过滤。需要高频筛选时再单独评估索引，不要在本批顺手加。

#### `auth_refresh_token`

| 变更     | 类型 / 默认                                            | 索引 / 约束                                       | 存量回填                                                                 | DOWN                                       |
| -------- | ------------------------------------------------------ | ------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------ |
| 新增列   | `client_type varchar(24) NOT NULL DEFAULT 'admin-web'` | 与 `session_id` 建过复合索引（后删）              | 由 `ADD COLUMN ... DEFAULT` 直接填 `admin-web`                           | 删列                                       |
| 新增列   | `realm varchar(16) NOT NULL DEFAULT 'admin'`           | 无                                                | 由 `ADD COLUMN ... DEFAULT` 直接填 `admin`                               | 删列                                       |
| 新增列   | `absolute_expires_at timestamptz NULL`                 | 无                                                | 显式 `UPDATE ... SET absolute_expires_at = expired_at WHERE ... IS NULL` | 删列                                       |
| 新增索引 | —                                                      | `idx_rt_client_session (client_type, session_id)` | 无                                                                       | 删索引（179345 的 UP 已先删；DOWN 会重建） |

- 绝对上限的回填口径是「存量会话不因新列被迫提前过期」：旧行直接取当前滑动过期时间 `expired_at`，既提前杀会话也不凭空延长（迁移 `1793440000000-MultiClientKernel.ts:51-57`）。
- 新行由应用层按 client policy / D5 默认写入（admin 7 天、app 30 天）；轮换不重置绝对上限（`refresh.shared.service.ts:462-510`、`:527-615`）。
- `idx_rt_client_session` 在本迁移创建、179345 删除。它没有查询使用点，属于写放大；保留迁移历史是为了让「只回滚到 179344」的场景仍能恢复当时的索引形态。

#### `auth_client_policy`（新表）

**K7b 后最终形态（迁移 179355）+ K7c 策略行启用（179356）**：每 `(realm, client_type)` 一行，`realm` 显式落库，唯一键是组合 `(realm, client_type)`（`1793440000000-MultiClientKernel.ts` 创建；`1793460000000-AuthSchemaDedup` 曾改为单列；`1793550000000-AuthClientPolicyRealm` 恢复 `realm` 列与组合唯一键；`1793560000000-DropAdminMobileClient` 删除 `(admin, admin-mobile)` 行并启用 `(admin, miniapp)` / `(admin, mobile-app)`）：

| 字段                     | 类型          | 默认                | 约束 / 说明                                                                                                                                                                      |
| ------------------------ | ------------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                     | `uuid`        | `gen_random_uuid()` | 主键                                                                                                                                                                             |
| `realm`                  | `varchar(16)` | 无                  | `NOT NULL`；`CHECK` 限定 `admin` / `app`（`ck_client_policy_realm`）；与 `client_type` 组成唯一键                                                                                |
| `client_type`            | `varchar(24)` | 无                  | `NOT NULL`；`CHECK` 限定 contract `ClientType` 的合法值；与 `realm` 组成唯一键（`uq_client_policy_realm_client_type`）                                                           |
| `allow_concurrent`       | `boolean`     | `true`              | 是否允许同端多设备并发                                                                                                                                                           |
| `share_token`            | `boolean`     | `false`             | 是否允许 token 跨端共享；默认关闭                                                                                                                                                |
| `max_sessions`           | `integer`     | `5`                 | `CHECK (max_sessions > 0)`                                                                                                                                                       |
| `on_new_login`           | `varchar(16)` | `'reject'`          | `CHECK` 限定 `reject` / `replace` / `allow`                                                                                                                                      |
| `replace_scope`          | `varchar(16)` | `'same_client'`     | `CHECK` 限定 `same_client` / `all_clients`                                                                                                                                       |
| `absolute_ttl_seconds`   | `integer`     | `NULL`              | 为空表示按账号 `realm` 的 D5 默认或 env 兜底                                                                                                                                     |
| `require_device`         | `boolean`     | `true`              | DeviceGuard 按端消费；`false` 且未提供 deviceId 时跳过                                                                                                                           |
| `require_sign`           | `boolean`     | `true`              | SignGuard 按端消费；`false` 跳过签名（原生端仍受 cookie deviceId 限制）                                                                                                          |
| `require_cap`            | `boolean`     | `NULL`→按能力继承   | CapGuard 前后两次按端消费；`NULL` 时 `capSolver='cap-js'` 为 true（admin-web / desktop / mobile-app），miniapp false；179359 归一 desktop/mobile 四行 `NULL`                     |
| `require_mfa`            | `boolean`     | `false`             | MFA Guard：`true` 取消 visitor 豁免；`false` 保持账号级基线（visitor 豁免仅限 effective 集合只有 visitor；原生端 `mfaSetup=false` 放行，浏览器端或 `require_mfa=true` 才 40114） |
| `allowed_login_channels` | `jsonb`       | `NULL`              | 179357 新增；`NULL` 继承静态 `LOGIN_CHANNEL_POLICY`，显式数组与默认取交集（只能收窄，空数组 = 禁用全部通道）；CHECK 为数组或 NULL                                                |
| `require_mfa_setup`      | `boolean`     | `NULL`              | 179357 新增；`NULL` 继承 `REALM_POLICY.mfaSetupRequired`（admin true / app false）；端级显式覆盖                                                                                 |
| `status`                 | `boolean`     | `true`              | 端停用后新登录与旧 RT 刷新都拒绝（40122）                                                                                                                                        |
| `created_at`             | `timestamptz` | `now()`             | —                                                                                                                                                                                |
| `updated_at`             | `timestamptz` | `now()`             | —                                                                                                                                                                                |

约束汇总：唯一键 `(realm, client_type)`（`uq_client_policy_realm_client_type`）；`ck_client_policy_client_type`（K7c 起只接受四端）、`ck_client_policy_on_new_login`、`ck_client_policy_replace_scope`、`ck_client_policy_max_sessions` 等 CHECK（`ck_client_policy_realm` 随 `realm` 列在 179346 删除、179355 恢复；179350 又补 `ck_client_policy_max_sessions_positive` / `ck_client_policy_absolute_ttl_positive` / `ck_client_policy_version_positive`）。实体侧与迁移同名（`apps/server/libs/auth/src/modules/client/entity/client-policy.entity.ts:13-78`）。

内置初始行（`179344` 建表 + `179347` 按 `client_type` 幂等补齐；`require_cap` 与 contract `createDefaultClientPolicy` 同源；`179356` 启用 admin native 两行；`179357` 种 `(app, admin-web)` / `(app, admin-desktop)` 占位行，`179358` 启用；`179359` 将 desktop / mobile 四行 `require_cap` 归一 NULL）：

| client_type   | 载体可承载 realm（静态上限） | absolute_ttl_seconds | require_cap（有效默认） | on_new_login | replace_scope | 其余                                            |
| ------------- | ---------------------------- | -------------------- | ----------------------- | ------------ | ------------- | ----------------------------------------------- |
| admin-web     | admin / app                  | NULL                 | true                    | reject       | same_client   | 并发允许、不共享、最多 5 会话、device/sign 必需 |
| admin-desktop | admin / app                  | NULL                 | true（cap-js）          | reject       | same_client   | 并发允许、不共享、最多 5 会话、device/sign 必需 |
| miniapp       | admin / app                  | NULL                 | false                   | reject       | same_client   | 并发允许、不共享、最多 5 会话、device/sign 必需 |
| mobile-app    | admin / app                  | NULL                 | true（cap-js）          | reject       | same_client   | 并发允许、不共享、最多 5 会话、device/sign 必需 |

`(admin, miniapp)` / `(admin, mobile-app)` 两行由 179356 从 `status=false` 启用为 `status=true`，其余配置列保持 NULL（靠 realm floor / 默认）；`(app, admin-web)` / `(app, admin-desktop)` 由 179357 创建、179358 启用；`(admin, admin-mobile)` 行已删除，迁移 DOWN 才恢复。`admin-mobile` 是历史值，不再签发。`admin-web` / `admin-desktop` 静态上限扩为 `[admin, app]`。

`absolute_ttl_seconds = NULL` 表示按账号 `realm` 的 D5 默认（admin 7 天 / app 30 天）并让 `AUTH_DEFAULT_ABSOLUTE_TTL_*` 生效；行内显式值优先。`179344` 的内置行播种用「realm 列存在才执行」包裹，重复迁移不会因 179346 已删列而报错；`179347` 用 `INSERT ... ON CONFLICT (client_type) DO NOTHING` 补缺行，并把旧种子留下的常量 TTL 只对「创建后未编辑」的行归一为 NULL。**179350 起配置列改可空（`NULL` = 继承 env/默认）**：上表是有效默认值，不要求行内每列都有非空值。表不是登录的硬依赖：读取失败或无行时按内置默认 + env 兜底（`apps/server/libs/auth/src/modules/client/client-policy.service.ts:96-150`）；删行不会导致登录不可用，只会回到默认策略。DOWN 直接 `DROP TABLE`，所有运维改过的策略配置会丢失。

> **安全档位消费现状**：Device / Sign / CAP / MFA 四个 Guard 已按 `(realm, client_type)` 读取
> `require_*` / `allowed_login_channels` / `require_mfa_setup`，四端（含 K7c 启用的 `(admin, miniapp)` /
> `(admin, mobile-app)` 与双域 Web / Desktop 行）都走现役策略行；Risk / Lock 没有端级档位、仍按全局逻辑执行。
> deviceId 读取方面，Device / Sign / MFA / Risk 已走统一 helper；CAP / Lock 已由 Round 2 本地提交
> `5bb3cba5` 改走 `resolveGuardDeviceId`；标准 CAP（`capSolver='cap-js'`）与 `CapGuard` cookie 优先 +
> `X-Cap-Token` 回落已实现（`c6dc774f` / 179359），仅 `miniapp` 保留带 owner / expiresAt 2027-12-31 的
> 等价门禁（ADR 0044）。不要把 `require_sign=true` 理解成「原生端已经能过签名」。
> 详见 [认证全链](../modules/auth.md) §3.6.3.1。

#### 本迁移的 DOWN 行为

| 顺序 | 操作                                                                      | 数据影响                                                |
| ---- | ------------------------------------------------------------------------- | ------------------------------------------------------- |
| 1    | `DROP TABLE auth_client_policy`                                           | 策略配置全部丢失                                        |
| 2    | 删 `idx_rt_client_session`、`absolute_expires_at`、`client_type`、`realm` | 绝对上限与端维度数据丢失                                |
| 3    | 删 `sys_menu.realm` 与其索引                                              | 菜单账号域丢失                                          |
| 4    | 删 `sys_log_auth.realm` / `client_type`                                   | 审计的端/域维度丢失                                     |
| 5    | 删 `uq_sys_role_realm_name`，重建 `uq_role_name`，删 `sys_role.realm`     | 若有跨 realm 同名角色，重建唯一索引失败；要求先人工清理 |
| 6    | 删 `sys_user.realm` 与其索引                                              | 用户账号域丢失                                          |

证据：`1793440000000-MultiClientKernel.ts:104-127`。

### 2.3 `1793450000000-MultiClientRtUnique` {#migration-179345}

| 变更             | 内容                                                                                                                    | 原因                                                              | DOWN                                                                                                                                          |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 重建 RT 唯一索引 | `uq_rt_active_device_user` 从 `(user_id, device_id)` 改为 `(user_id, device_id, client_type)`，仍只收 `revoked = false` | 同设备可并存 web / 桌面壳 / 小程序 / App 多端会话，不再互相 40109 | 先收敛数据：同 `(user_id, device_id)` 只保留最新 `created_at` 一行，其余置 `revoked=true, revoke_reason='versionUpgrade'`；再重建两列唯一索引 |
| 补角色索引       | `idx_sys_role_realm (realm)`                                                                                            | 实体早已声明，179344 漏建                                         | 删索引                                                                                                                                        |
| 删复合索引       | `DROP INDEX idx_rt_client_session`                                                                                      | 无查询使用点（会话列表按 `user_id`，刷新按 `jti`/设备），纯写放大 | 重建 `(client_type, session_id)` 索引                                                                                                         |

- 索引名保持 `uq_rt_active_device_user` 不变：应用层把 23505 翻译成 40109 时只认这个约束名，改名会让「重复登录」变成裸露的驱动错误（`apps/server/libs/auth/src/modules/refresh/shared/refresh.shared.service.ts:44-77`；迁移头注释 `1793450000000-MultiClientRtUnique.ts:13-15`）。
- UP 是普通 `CREATE UNIQUE INDEX`，不是 `CONCURRENTLY`；生产大表上会阻塞写入，应在维护窗口执行。项目当前规模下可接受，但不要把「迁移文件里没写 CONCURRENTLY」当成线上无需窗口的判据。
- **DOWN 是有损的**：为了让两列唯一索引能重建，迁移会把同设备多端的现役行按「每设备最近一行」保留，其余撤销为 `versionUpgrade`。即使之后再 UP，这些行也不会自动恢复；多端并存会话需要用户重新登录。

### 2.4 `1793460000000-AuthSchemaDedup` {#migration-179346}

2026-12-11 数据库审计（§2.5.4）的**低风险去重**落地批次：不动登录/Guard 语义，不新增表，
只删冗余列/索引、补值域约束，并同步收掉没有消费点的 RT JWT claims。

| 变更                       | 内容                                                                                                                                                                                                                                                    | 原因                                                                                                                             | DOWN                                                                                                                                                                                       |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 策略 realm 派生化          | `auth_client_policy`：删 `uq_client_policy_realm_client`、删 `realm` 列，建 `uq_client_policy_client_type (client_type)` 唯一索引；四条内置行按 `client_type` 保留（建单列唯一前去重：每端只留与 contract 映射一致的 canonical 行，其余按 id 稳定删除） | realm 由 contract 的 `client_type → realm` 映射唯一推导，落库只会多一套可漂移的真源                                              | 重建 `realm varchar(16)`，按 `client_type` 回填（`admin-web` / `admin-desktop` → `admin`，其余 → `app`）后 `SET NOT NULL`，重建 `(realm, client_type)` 唯一约束与 `ck_client_policy_realm` |
| 删无使用点索引             | `idx_sys_user_realm` / `idx_sys_role_realm` / `idx_rt_session`                                                                                                                                                                                          | 用户查询按 id / userName；角色按 realm 的过滤被 `uq_sys_role_realm_name` 前缀覆盖；会话列表按 `user_id` 取行后在应用层匹配 `sid` | 重建这些索引（与 179343 / 179344 / 179345 的 DDL 同形）                                                                                                                                    |
| 补 CHECK（按表/值域）      | `sys_user` / `sys_role` / `sys_menu` / `auth_refresh_token` / `sys_log_auth` 的 `realm IN ('admin','app')`；`auth_refresh_token` / `sys_log_auth` 的 `client_type` 限定 contract `ClientType`                                                           | 审计 §2.5.6 的结构风险 1：值域不再只靠应用层                                                                                     | `DROP CONSTRAINT IF EXISTS` 全部对应 CHECK                                                                                                                                                 |
| RT JWT claims 收敛（代码） | `generateJwtRefreshToken` 只签 `{ jti, sid }`；`refresh.strategy` 只返回 `sid` / `jti`；契约 `IWalnutAdminRefreshTokenPayload` 同步删 `realm` / `ct`                                                                                                    | 服务端没有消费点（刷新/登出只读 sid/jti），端与域以 RT 行为权威；旧 RT 的多 claim 仍可验签                                       | 无 DB 回滚；回滚代码后新签发 RT 重新带多 claim（校验方只取 sid/jti，双向兼容）                                                                                                             |

要点：

- **CHECK 前的脏值清理**：UP 先把五张表里不在值域内的 `realm` / `client_type` 归一为
  `admin` / `admin-web`，再以 `DO` 块幂等建约束（`ADD CONSTRAINT` 不支持 `IF NOT EXISTS`）。
  当前设计下应无脏值；这条 UPDATE 只防历史手工写库。
- **策略行去重**：179346 建 `client_type` 单列唯一前，旧库若存在 `(realm, client_type)`
  重复行，按「与 contract 映射一致的 canonical realm 行优先、同组按 id 稳定」每端保留一行，
  其余删除；也就是说保留的是「按 `client_type` 的初始行」，不是把旧行原样整组搬迁。
- **保留列不变**：`auth_refresh_token.realm`（会话快照）与 `sys_log_auth.realm` /
  `client_type`（审计快照）继续保留；三处 realm 真源（`sys_user` / `sys_role` / `sys_menu`）
  不动。`auth_client_policy` 在 179346 后不再是 realm 的第四处落点；**179355（K7b）又恢复为显式 `(realm, client_type)` 策略行**。
- **DOWN 的唯一性不丢**：恢复 `realm` 列后重建 `(realm, client_type)` 唯一约束；由于
  `client_type` 在 179346 UP 后是单列唯一，回填映射天然满足组合唯一，不会因已有数据失败。
  （最终形态以 179355 为准：单列唯一被删除，`(realm, client_type)` 成为现役唯一键。）
- UP 幂等（`IF EXISTS` / `IF NOT EXISTS` / `DO` 块），可在本地库重复执行；`up → 重复 up →
  down → up` 已在独立库验证。

#### 2.4.1 179347 起：后续 auth 迁移（本页只记边界） {#migrations-after-179346}

本页的逐字段/DOWN 表只覆盖内核批次 179343–179346。目录里在它之后的 auth 迁移与本页口径相关的如下；完整清单以 `apps/server/apps/api/migrations/` 为准，逐字段、回滚与幂等口径以文件头为准：

| 迁移                                              | 落点                                                                                                                                                                                                                                                                                                                                                        | 与当前文档的关系                                                                               |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `1793470000000-AuthDataCanon`                     | 内置策略按 `client_type` 幂等补齐（`ON CONFLICT DO NOTHING`）；旧常量 TTL 只对未编辑行归一为 `NULL`；`app_setting` 的 auth 数值 string → number、`newUserSignup` 归零；`sys_menu` 唯一键 `(name)` → `(realm, name)`                                                                                                                                         | §2.2 的初始策略行与 §4.1 的默认注册收口已引用本迁移                                            |
| `1793480000000-UserDeviceDropLinkType`            | 删除 `sys_user_device.link_type` 死列与 `ck_user_device_link_type`；DOWN 重建列与 CHECK                                                                                                                                                                                                                                                                     | 不影响本文的真源矩阵；设备绑定仍由 `(user_id, device_id)` 唯一行表达                           |
| `1793490000000-AuthWechatMiniapp`                 | 新建 `sys_user_wechat`；`sys_log_auth.type` 增加 `wechat`；app 默认角色 `app-user`；设置 `app.auth.wechat`（`authEnable=0`、`newUserSignup=1`）；miniapp 策略 `on_new_login=replace`；登录身份唯一性兜底                                                                                                                                                    | 这是 **legacy 微信 Batch A**：代码与表保留、默认关闭，当前不作为登录方式；不要把它写成当前能力 |
| `1793500000000-AuthClientPolicyManagement`        | `auth_client_policy` 加 `version`；配置列改可空（`NULL` = 继承 env/默认）；逐字段把仍等于内置默认的值归一为 `NULL`；补 `max_sessions` / `absolute_ttl_seconds` / `version` 的 CHECK                                                                                                                                                                         | 支撑策略表 CRUD API 的乐观锁与「NULL=继承」语义；策略表前端配置页 2026-12-16 已接线（§6）      |
| `1793550000000-AuthClientPolicyRealm`             | 恢复 `auth_client_policy.realm` 列并按 legacy 映射回填；唯一键从 `client_type` 单列切回 `(realm, client_type)`；补 `ck_client_policy_realm`；追加 `(admin, miniapp)` / `(admin, mobile-app)` 全 NULL + `status=false` 占位行；DOWN 删除占位行并恢复单列唯一，占位行被改配置 / 启用时响亮失败                                                                | K7b 的 schema 落地；占位行由 K7c（179356）启用                                                 |
| `1793560000000-DropAdminMobileClient`             | 删除 `(admin, admin-mobile)` 策略行与 `admin-mobile` RT 行（无兼容层 / 无 token 转换）；把 `(admin, miniapp)` / `(admin, mobile-app)` 置 `status=true`（其余配置列仍 NULL）；RT / 策略的 `client_type` CHECK 收窄为四端；`sys_log_auth` CHECK 保留 `admin-mobile` 历史值；DOWN 恢复 CHECK / 策略种子行并把 admin native 退回 `status=false`，不恢复业务数据 | K7c：`admin-mobile` 为**历史值，不再签发**，只留在审计历史与 DOWN 兼容说明                     |
| `1793570000000-AuthClientPolicyChannels`          | `auth_client_policy` 新增 `allowed_login_channels jsonb NULL` / `require_mfa_setup boolean NULL` 与数组 CHECK；种 `(app, admin-web)` / `(app, admin-desktop)` 全 NULL + `status=false` 占位行；DOWN 在占位行被改配置 / 启用时响亮失败                                                                                                                       | P0：策略通道白名单 / MFA 绑定门槛字段与双域占位行；策略页已可编辑两字段                        |
| `1793580000000-EnableAppWebDesktopClients`        | 启用 `(app, admin-web)` / `(app, admin-desktop)` 为 `status=true`（保留显式配置；已有显式配置时 DOWN 响亮失败）；UP 幂等                                                                                                                                                                                                                                    | P1：admin-web / admin-desktop 双域承载 app 账号                                                |
| `1793590000000-EnableStandardCapForDesktopMobile` | 将 `(admin, admin-desktop)` / `(app, admin-desktop)` / `(admin, mobile-app)` / `(app, mobile-app)` 四行 `require_cap` 归一 `NULL`（继承 `capSolver='cap-js'` 默认 true）；缺行补全 NULL + `status=true`；DOWN 在显式非 NULL 时响亮失败                                                                                                                      | ADR 0044：desktop / mobile 接入标准 cap.js；admin-web / miniapp 不动                           |

### 2.5 表关系与真源审计 {#truth-source-audit}

这一节回答两个容易混在一起的问题：**表之间哪些关系是数据库强制的，哪些只是同值约定**；以及**同一件事的真源到底在哪一层**。结论以 HEAD `8324a6bd`（2026-12-11，含 179346 去重）的代码与迁移为准。

#### 2.5.1 ER 图：FK 实线，松引用虚线 {#er-diagram}

```mermaid
erDiagram
  sys_user ||--o{ sys_user_role : "user_id"
  sys_role ||--o{ sys_user_role : "role_id"
  sys_role ||--o{ sys_role_menu : "role_id"
  sys_menu ||--o{ sys_role_menu : "menu_id"
  sys_user ||--o{ sys_user_device : "user_id"
  sys_device ||--o{ sys_user_device : "device_id"
  sys_user ||--o{ auth_refresh_token : "user_id"
  sys_device ||--o{ auth_refresh_token : "device_id"

  sys_user |o..o{ sys_log_auth : "user_id 松引用"
  sys_device |o..o{ sys_log_auth : "device_id 松引用"
```

实线是真实 FK：`sys_user_role` / `sys_role_menu` 的两端、`sys_user_device` 的 `user_id` / `device_id`、`auth_refresh_token` 的 `user_id` / `device_id`。虚线不是 FK：`sys_log_auth` 的 `user_id` / `device_id` 是审计松引用（必须比被引用对象活得久）。`auth_client_policy` 在 179346–179354 期间**没有 realm 列**；**K7b（179355）恢复 `realm` 并改为 `(realm, client_type)`**，当前策略行按账号域 + 载体双键。证据：`apps/server/apps/api/migrations/1792922206018-InitSchema.ts:322-340`（junction）、`:385-406`（user_device）、`:528-547`（log_auth）、`:612-631`（refresh token）；`1793550000000-AuthClientPolicyRealm.ts`。

特别注意：`auth_refresh_token` 只 FK `sys_user` 与 `sys_device`，**没有 FK 到 `sys_user_device`**。`sys_user_device` 是「用户 × 设备」的绑定/信任关系，`auth_refresh_token` 是「用户 × 设备 × 端」的会话行；两者都用 `device_id`，但数据库不保证绑定行存在。删除一条 `sys_user_device`（解绑/清信任）不会连带撤销 RT；只有删除 `sys_user` 或 `sys_device` 才会按 FK CASCADE 清 RT。

#### 2.5.2 真源矩阵 {#truth-source-matrix}

| 事实                    | 唯一真源                                                                   | 形态 / 位置                                                                                                | 派生或缓存                                                                                                                                                               | 证据                                                                                                                                                                                                        |
| ----------------------- | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AT 是否仍然「在线」     | Redis `AUTH:SESSIONS:<userId>:<deviceId>:<sid>`                            | 缓存态；每个请求由 JWT strategy 查一次                                                                     | AT 本身只是签名快照；会话键缺失即 40101，不看 RT 行                                                                                                                      | `apps/server/libs/auth/src/modules/session/session.service.ts:18-43`；`apps/server/libs/auth/src/modules/jwt/access-payload.validator.ts:38-45`                                                             |
| 持久会话 / 刷新凭据     | PostgreSQL `auth_refresh_token` 行                                         | 追加型表；`jti`、密文、`device_id`、`client_type`、`realm`、`expired_at`、`absolute_expires_at`、`revoked` | RT JWT 是行上密文的签发物；轮换/撤销以行为准                                                                                                                             | `apps/server/libs/auth/src/modules/refresh/entity/refresh-token.entity.ts:21-83`；`apps/server/libs/auth/src/modules/refresh/repo/refresh.repo.service.ts:44-46`                                            |
| AT / RT claims          | 签发时的快照，不是真源                                                     | JWT payload                                                                                                | 服务端用会话记录 / RT 行反查；旧令牌缺字段按默认兼容                                                                                                                     | `packages/platform-any/contract/src/token.ts:7-50`；`access-payload.validator.ts:53-77`                                                                                                                     |
| 角色 / 菜单 / 权限串    | DB 的 `sys_user`、`sys_role`、`sys_user_role`、`sys_role_menu`、`sys_menu` | 关系型数据；权限串是 `sys_menu.permission`                                                                 | 派生缓存只有 `AUTH:USER:AUTHZ:<userId>:<av>`（唯一用户级快照）、`AUTH:ROLE:PERMISSIONS:<roleId>`、`AUTH:REALM:PERMISSIONS:<realm>`；`authzVersion` 负责失效（见 §2.5.4） | `apps/server/libs/guards/src/authorization/rbac-authorization.provider.ts:196-240`；`apps/server/libs/cache/src/service/permissions.cache.ts:25-40`；`apps/server/libs/cache/src/service/authz.cache.ts:31` |
| 端策略                  | `auth_client_policy` 行（每个 `(realm, clientType)`）                      | 配置表；`realm` + `client_type` 组合唯一（179355/K7b）                                                     | 进程内 60 秒缓存；无行/读失败时用内置默认 + env 兜底                                                                                                                     | `apps/server/libs/auth/src/modules/client/client-policy.service.ts`                                                                                                                                         |
| 设备身份 / 用户设备关系 | `sys_device`（设备身份）+ `sys_user_device`（绑定/信任）                   | 设备表与绑定表                                                                                             | RT 行只记 `device_id`；设备封禁/锁定的判定还会回源 `sys_device`                                                                                                          | `apps/server/apps/api/migrations/1792922206018-InitSchema.ts:385-406`；`refresh.shared.service.ts:440-470`                                                                                                  |
| 登录审计                | `sys_log_auth` 行                                                          | 追加型审计表；`client_type` / `realm` 是快照                                                               | 不参与运行时判定；删除用户/设备也不级联                                                                                                                                  | `apps/server/apps/api/migrations/1792922206018-InitSchema.ts:528-547`；`log.auth.shared.service.ts:151-175`                                                                                                 |

一句话：**会话有两层，权限只有一层**。会话的「持久真源」是 RT 行、「在线真源」是 Redis 会话键；权限的唯一真源是 DB 的角色/菜单关系，Redis 里的权限与角色快照都只是派生缓存，不能反过来当授权依据。

#### 2.5.3 `realm` 专节：不是外键、不是租户、不参与 RLS {#realm-section}

- `realm` 不是外键。`sys_user` / `sys_role` / `sys_menu` 三张表各有一列，但彼此之间没有 `realm` 外键；跨表一致性靠登录入口、权限计算与读路径过滤，不靠 DB 约束。
- `realm` 不是租户（tenant）。它没有进入 DataScope 谓词，也不是 PG RLS 的策略维度；数据权限仍按部门/owner 等既有维度解析（worklog W-15 明确记「DataScope 未按 realm 分支」，`apps/docs/src/zh-CN/content/plans/overnight-worklog.md:101`）。`auth_client_policy` 在 DataScope 里只是「全局共享配置」的系统通道例外（`apps/server/apps/api/src/common/repository/data-scope.ts:170-172`）。
- **最小真源是 3 处**：`sys_user.realm`（用户属于哪个账号域）、`sys_role.realm`（角色属于哪个域）、`sys_menu.realm`（菜单/权限码属于哪个域）。角色轴按 `user.realm` 过滤（`user.repo.service.ts:211-246`），菜单/权限按 `realm` 过滤（`menu.shared.service.ts:143-152`）。
- `auth_refresh_token.realm`、`sys_log_auth.realm` 是**快照**：前者让 RT 行在用户被删/改域后仍能解释会话归属，后者让审计比被引用对象活得久；它们不是第二套账号域定义。`auth_client_policy.realm` 曾被 179346 删除、**179355（K7b）已恢复**为显式 `(realm, client_type)` 策略行（见 §2.4 / §2.4.1）。
- `sys_user_role` / `sys_role_menu` **没有 `realm` 列**（DDL 见 `1792922206018-InitSchema.ts:322-340`）。这意味着写入侧可以在 junction 里制造「admin 用户绑 app 角色」或「app 角色绑 admin 菜单」的跨域行；读路径会按 `user.realm` / 菜单 realm 过滤，所以这些行不会真正授予跨域权限，但 DB 里会留下脏绑定。这是**已知完整性缺口**：当前靠读路径过滤 + 测试/运维清理，不是 DB 约束。

#### 2.5.4 重复与可派生清单 {#dedup-list}

| 对象                                | 审计结论                                                         | 依据 / 说明                                                                                                                                                                                       | 处置（2026-12-11 已落地）                                                                     |
| ----------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `auth_client_policy.realm`          | 179346 时曾被当作可从 `client_type` 派生                         | `client.ts:51-56` 的映射是唯一规则；策略行曾用它做 `(realm, client_type)` 唯一键与可读配置                                                                                                        | 179346 删除列、**179355（K7b）恢复为显式 `realm` 列与组合唯一键**（见 §2.4.1）                |
| RT JWT 的 `realm` / `ct`            | 当前**没有业务消费点**                                           | 签发时写入（旧 `token.service.ts`），`refresh.strategy` 只透传到 `req.RT`；刷新链比对的是请求声明 × RT 行的 `client_type`，signout 用行上的 `clientType`，没有业务逻辑读 RT JWT 的 `realm` / `ct` | **已停止签发**（179346）：只签 `{ jti, sid }`；旧 RT 多 claim 仍可验签，strategy 丢弃多余字段 |
| `idx_sys_user_realm`                | 无直接查询使用点                                                 | 用户查询按 id / userName；角色轴过滤走 `sys_user_role` join，不按 `sys_user.realm` 单列过滤                                                                                                       | **已删除**（179346）                                                                          |
| `idx_sys_role_realm`                | 使用点弱/与 junction 路径重叠                                    | 角色查询按 `user_role.userId` join 后过滤 `role.realm`；按 realm 的过滤被 `uq_sys_role_realm_name` 前缀覆盖                                                                                       | **已删除**（179346）                                                                          |
| `idx_rt_session`                    | 无查询使用点                                                     | 会话列表按 `user_id` 取现役行后在应用层过滤（`session-management.service.ts:39`）；刷新按 `jti`（`refresh.shared.service.ts:139`）                                                                | **已删除**（179346）                                                                          |
| 用户授权快照                        | 只保留 `AUTH:USER:AUTHZ:<userId>:<av>` 一把键                    | P2-3 把旧 `AUTH:USER:LIVE` 与设计中的 `AUTH:USER:ROLES` 合并为按 `av` 分键的单快照；JWT strategy 读角色面，Provider 读角色 + 权限面                                                               | **已落地**：LIVE/ROLES 不再是现役键；版本 INCR 后旧 av 键不可达，TTL 自然回收                 |
| `AUTH:PERMISSIONS` 设备维度权限缓存 | P2-3 已删除读写路径；当前权限派生只有角色 / realm / 用户快照三层 | `permissions.cache.ts` 头注释明确写「旧设备维度权限缓存已随 Guard 改读端口删除写路径」；`AUTH_PERMISSIONS` 常量仅保留给历史 API 用例迁移（`apps/server/libs/const/src/app/cache.ts:19-24`）       | **已删除写路径**；PermissionGuard 不再读它，生产代码不得再写入                                |

> 前五行已由 179346 落地（迁移 / 实体 / 契约同步）。`idx_rt_client_session` 已在 179345 删除，不在此表。缓存两行已由 P2-3 收口：`AUTH:USER:AUTHZ` 是唯一用户级快照，`AUTH:PERMISSIONS` 仅剩废弃常量；不要再把 `permission-chain` 里旧的 `AUTH:PERMISSIONS` 断言当作文档依据。

#### 2.5.5 结论 {#truth-source-conclusion}

- **没有第二套会话表**，也没有 1:1 复刻 Sa-Token。P0/P1 的做法是扩展 `auth_refresh_token` 并复用既有 Redis `AUTH:SESSIONS`：RT 行负责持久会话与撤销，Redis 键负责 AT 在线性。
- **唯一新增表是 `auth_client_policy`**，它是端级策略配置，不是会话表、不是权限表，也不参与登录身份判定。
- `realm` 的权威定义只在 `sys_user` / `sys_role` / `sys_menu` 三处；RT / 审计上的 `realm` 是快照；策略表的 `realm` 在 179346 曾被删除，**179355（K7b）已恢复为显式列**（`(realm, client_type)` 组合唯一），见 §2.4.1。

#### 2.5.6 两条结构风险 {#structural-risks}

1. **`realm` / `client_type` 的值域扩展要同步迁移**：179346 已给 `sys_user` / `sys_role` / `sys_menu` / `auth_refresh_token` / `sys_log_auth` 补上 CHECK（`ck_*_realm` / `ck_rt_client_type` / `ck_log_auth_client_type`），`auth_client_policy` 也早有 `client_type` CHECK。新增端或新域时，**必须同时改这些迁移里的 CHECK**（以及 contract 映射），否则合法业务值会被 DB 拒绝。当前 `auth_client_policy` 已有 `realm` 列与 `ck_client_policy_realm`（179355），唯一键是 `(realm, client_type)`。
2. **`auth_refresh_token` 只 FK `sys_user` / `sys_device`，不 FK `sys_user_device`**：会话行与「用户设备绑定/信任」是两套生命周期。解绑设备或清信任不会撤 RT；反过来，`sys_user_device` 的 `trusted` 只影响新 AT 的 `mfaVerified` 快照，不是会话存在性。排查「解绑后还能刷新」时先看这一点，不要误以为是索引或缓存问题。

## 3. 接口变更 {#api-changes}

### 3.1 端上下文：只有 clientType 入参，没有 realm 入参 {#login-entry-matrix}

服务端统一用 `resolveClientContext` 解析端上下文，来源优先级：

1. header `x-client-type`
2. body `clientType`
3. query `clientType`
4. 默认 `admin-web`

非法值受控 **40099**，不会静默降级成 admin-web。解析结果包含 `{ clientType, isBrowser, declared }`；**不再携带 `realm`** —— 账号域由 `sys_user.realm` 决定（K7a），载体只负责传输能力与允许域校验（`apps/server/libs/auth/src/modules/client/client-context.ts`；`packages/platform-any/contract/src/client.ts`）。

> **本仓没有 `realm` 登录入参。** `realm` 取自账号 `sys_user.realm`，不接受客户端直接声明；唯一把 `realm` 当入参的是 `GET /auth/sessions?realm=` 过滤。登录入口只校验「载体 / 通道是否允许该账号域」，不一致抛 **40137**（K7a；`apps/server/libs/auth/src/modules/admission/auth-policy.resolver.ts` / `AuthPolicyService.assertLoginEntryAllowed`）；策略行 `status` / `allowed_login_channels` / 读失败 fail-closed 抛 **40122**；token / 会话 / RT 行 / 端点声明之间的不一致仍是 **40121**。

**各登录入口的声明方式并不相同**：

| 入口                          | 方法 / 路径                                                                                                          | `clientType` 来源                                                                                                                                                            | 白名单                                                                               | 守卫要点                                                                      | RT 交付                                                                                                                                                   |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 统一 OPAQUE 登录              | `POST /auth/opaque/login/{start,finish,client-error}`（旧 `/auth/opaque/user/login/*` admin-web / desktop 兼容别名） | header `x-client-type`（body 无 `clientType` 字段，带该键 40099）；identifier 支持 userName / 已验证邮箱 / 已验证手机号                                                      | `admin-web` / `admin-desktop` / `mobile-app`（`miniapp` `opaqueClient:false` 40122） | `AuthOpaqueClientTypeGuard` + `AuthOpaqueUserGuard` + JwtFree + `@WalnutTx()` | `RT_JTI` cookie；响应体 `accessToken` / `sessionKey` / `clientType`；mobile-app 非浏览器行回 `refreshToken`（jti）                                        |
| OTP 验码登录                  | `POST /auth/otp/verify`                                                                                              | `OtpVerifyDTO.clientType`（body）或 header；K4 起入口白名单由 `@RequireRealm` / `@RequireClientType` metadata 表达（body 仍兼容）                                            | `admin-web` / `admin-desktop` / `miniapp` / `mobile-app`（B2 / K7c）                 | `OtpGuard` + `@WalnutTx()`                                                    | 浏览器/桌面壳回种 `RT_JTI` cookie；miniapp / mobile-app 的 jti 回 body（B2）；admin 账号登录后仍需 MFA verify 才能进业务端点（40115）；共享自助注册仅 app |
| Google / GitHub / Gitee OAuth | 各回调端点                                                                                                           | 已接：controller 调 `resolveClientContext` + 入口白名单（仅 `admin-web` / `admin-desktop`）；回调以 `state` 绑定的 `clientType` 签发，显式声明不一致 40099、非白名单端 40122 | 仅 `admin-web` / `admin-desktop`                                                     | 各 OAuth 守卫 + `@WalnutTx()`                                                 | 浏览器/桌面壳回种 `RT_JTI` cookie；不签发 `miniapp` / `mobile-app` 会话                                                                                   |

证据：`apps/server/apps/api/src/modules/auth/modules/opaque/user/opaque.user.controller.ts:159-179`；`apps/server/apps/api/src/modules/auth/modules/opaque/dto/opaque.dto.ts:47-51`；`apps/server/apps/api/src/main.ts:133-141`；`apps/server/libs/auth/src/modules/otp/dto/otp.dto.ts:22-36`；`apps/server/apps/api/src/modules/auth/modules/otp/otp.controller.ts:64-108`；`apps/server/libs/auth/src/modules/opaque/user/opaque.user.strategy.ts:30-43`；`apps/server/apps/api/src/modules/auth/modules/oauth/github/github.controller.ts`；`apps/server/apps/api/src/modules/auth/modules/oauth/gitee/gitee.controller.ts`；`apps/server/apps/api/src/modules/auth/modules/google/google.controller.ts`；`apps/server/libs/auth/src/modules/google/google.strategy.ts`；`apps/server/libs/auth/src/modules/client/client-context.ts`。

> **legacy 微信入口**：`WechatController` 注册 `/auth/wechat/{login,phone,bind,unbind,phone/change,status}`，
> `assertEndpointClientAllowed` 只允许 `miniapp`，并且 `app.auth.wechat.authEnable=0` 默认关闭（50301）。
> 这是历史 Batch A（迁移 179349）的微信小程序登录/绑定，**不是当前支持的登录方式**；2026-12-12 方向
> 变更后 app realm 的手机/邮箱 OTP 已由 B2 落地，2026-12-16 统一 OPAQUE 已双域落地、旧 app 账号密码
> （B4）与 `/auth/app/password/*` 已移除。上表的入口白名单只描述 OPAQUE / OTP / Google / Gitee / GitHub；
> 微信 legacy 入口不构成「app realm 已可登录」的额外证据。

### 3.2 刷新与登出的凭据通道 {#rt-channels}

| 凭据       | 通道优先级                                                             | 读取点                                                                   | 说明                                                                               |
| ---------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| RT jti     | cookie `RT_JTI` → header `x-refresh-token` → body `refreshToken`       | `apps/server/libs/cookie/src/helpers.ts:76-97`；`refresh.guard.ts:18-31` | 三通道共用同一套轮换/撤销语义；查无或已撤销 → 40102，在 guard 层就死，不进轮换事务 |
| deviceId   | cookie `DEVICE_ID` → header `x-device-id`                              | `apps/server/libs/cookie/src/helpers.ts:63-74`；`device.guard.ts:92-104` | header 通道不降低可信度，`DeviceGuard` 仍校验 `d1_` + 32 hex 形态与库内状态        |
| clientType | header `x-client-type` → body `clientType` → query `clientType` → 默认 | `client-context.ts:66-88`；`refresh.controller.ts:73-90`                 | 刷新链只用它做「请求声明 × RT 行」一致性校验，不重新做入口 realm 绑定              |

**刷新端点** `POST /auth/refresh`：Lock / Sign / MFA / JWT 均 Free + `JwtRefreshGuard` + `@WalnutTx()`；**Device 不 Free**。返回 `AuthTokenRotationDTO`：`accessToken`、`clientType`，非浏览器端额外 `refreshToken`（新 jti），**不含 `sessionKey`**；服务端仍会无条件回种 `RT_JTI` cookie，原生端应以 body/header 为准（`apps/server/apps/api/src/modules/auth/modules/refresh/refresh.controller.ts:35-92`）。

**登出端点** `POST /auth/signout`：SignFree + JwtFree + DeviceFree + `JwtRefreshGuard` + `@WalnutTx()`；身份从 RT 行认，AT 过期也能登出。只撤当前 `(user, device, client_type)` 的 RT 行与当前 `sid` 的会话键，同设备另一端保留；随后清 `RT_JTI` cookie（`apps/server/apps/api/src/modules/auth/auth.controller.ts:50-81`；`apps/server/libs/auth/src/modules/signout/signout.service.ts:77-98`、`:152-163`）。

### 3.3 登录/刷新响应体 {#auth-response}

登录（OPAQUE / OTP / Google）返回 `AuthSuccessDTO`；refresh / MFA / TOTP / WebAuthn 轮换返回 `AuthTokenRotationDTO`。两者共用 `accessToken` / 条件出现的 `refreshToken`；`clientType` 在 OPAQUE / OTP 登录与 refresh / MFA 轮换返回，Google 不返回；**只有 `AuthSuccessDTO` 带 `sessionKey`**（会话签名根密钥只在登录时回传一次；轮换不会重新下发）。字段定义在 `apps/server/libs/auth/src/dto/auth.dto.ts`（`AuthTokenRotationDTO` 起，`AuthSuccessDTO extends`）。

| 字段           | 出现条件                             | 用途                                                                    |
| -------------- | ------------------------------------ | ----------------------------------------------------------------------- |
| `accessToken`  | 总是                                 | AT                                                                      |
| `sessionKey`   | **仅登录**（OPAQUE / OTP / Google）  | 会话签名派生根密钥，仅回传一次；轮换 DTO 没有该字段                     |
| `refreshToken` | 非浏览器端登录/刷新/MFA 轮换         | RT jti，端侧安全存储；刷新时放 `X-Refresh-Token` 或 `body.refreshToken` |
| `clientType`   | OPAQUE / OTP 登录、refresh、MFA 轮换 | 便于端侧断言拿到的是正确的端令牌；Google 登录不返回                     |

> 上表只描述 `AuthSuccessDTO` / `AuthTokenRotationDTO`。legacy 微信 `/auth/wechat/login` 用自己的 `AuthWechatLoginResponseDTO`：除 `accessToken` / `refreshToken` / `clientType` 外还带 `sessionKey` 与 `signKey`（per-session HMAC key），不属于本表契约，也不代表微信是当前登录方式。

三处容易误读的边界：OPAQUE / OTP 登录都返回 `clientType`（取 RT 行的 `client_type`，
`opaque.login.controller.ts` / `opaque.user.controller.ts` 与 `otp.controller.ts` 的 `AuthSuccessDTO` 构造处可见）；Google 登录的
`AuthSuccessDTO` 不返回 `clientType`；`refreshToken` 的响应体分支按 **RT 行 `client_type`** 决定
（`shouldExposeRefreshTokenInBody`），OTP 已放行 `miniapp` / `mobile-app`，统一 OPAQUE 已放行
`mobile-app`，因此非浏览器端分支可达；`miniapp` 的 OPAQUE 分支由能力闸拒绝。

### 3.4 会话管理端点 {#session-endpoints}

| 方法 / 路径                      | 入参                                              | 守卫要求                                                       | 行为 / 返回                                                                                                                                 |
| -------------------------------- | ------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /auth/sessions`             | query `realm`、`clientType`、`deviceId`（均可选） | 全局守卫链（登录态即可）；无额外权限元数据，走 P0-3 豁免登记   | 列本人现役 RT 行：`sid` / `deviceId` / `clientType` / `realm` / `createdAt` / `expiresAt` / `absoluteExpiresAt` / `current`                 |
| `DELETE /auth/sessions/:sid`     | path `sid`（32 hex 或带连字符 uuid 都归一命中）   | 全局守卫链 + `@WalnutTx()`                                     | 只撤该 sid 所属 `(user, device, client_type)` 的 RT 行，after-commit 精确删该 sid 会话键；旧 AT 下一次请求 40101；不存在/不属于自己 → 40401 |
| `POST /auth/sessions/revoke-all` | body `{ keepCurrent?: boolean }`（默认 false）    | 全局守卫链 + `@WalnutTx()` + `@WalnutAdminDecoratorDeviceId()` | `keepCurrent=true` 保留当前 AT 的会话（「退出其他设备」），返回 `{ revoked }`；`keepCurrent=false` 为全端登出                               |

证据：`apps/server/apps/api/src/modules/auth/modules/session/session.controller.ts:40-116`；`apps/server/libs/auth/src/modules/session/session-management.service.ts:29-171`。

这些端点都是**自助作用域**：service 始终按 `@WalnutAdminDecoratorUser()` 的 `userId` 过滤，只能操作自己的会话；豁免理由登记在 `apps/server/apps/api/test/architecture/permission-coverage.registry.ts`（每个 handler 一条 owner/reason/expiresAt；**条数以该数组长度为准**，不要在任何文档里写死数字）。`sid` 归一规则是去掉连字符再小写（PG `uuid` 与 32 hex 两态），`keepCurrent=true` 对没有 `session_id` 的 legacy 行按设备一致性保守保留（`session-management.service.ts:126-128`、`:189-192`）。

### 3.5 MFA 轮换返回 body jti {#mfa-rotation}

会轮换 RT 的 MFA 端点都按端返回：Web / 桌面壳回种 cookie，非浏览器端在响应体额外返回新的 `refreshToken` + `clientType`。

| 端点                                                 | 返回体                                                                            | 证据                                                                                  |
| ---------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `POST /auth/mfa/verify`                              | `AuthTokenRotationDTO`：`accessToken`，非浏览器端加 `refreshToken` / `clientType` | `apps/server/apps/api/src/modules/auth/modules/mfa/mfa.controller.ts:86-98`           |
| `POST /system/user/mfa/totp/verify`                  | 同上                                                                              | `apps/server/apps/api/src/modules/system/identity/mfa/totp.controller.ts:117-121`     |
| `POST /system/user/mfa/webauthn/authenticate/verify` | 同上                                                                              | `apps/server/apps/api/src/modules/system/identity/mfa/webauthn.controller.ts:121-125` |

这是端侧安全存储的前提：非浏览器端没有 cookie jar，如果 MFA 轮换只回种 cookie，端侧保存的会是已经撤销的旧 jti。当前代码已按端返回，`token-session.md` 与章节总览已同步为「MFA 轮换入口同样回 body jti」。

> **RT-01（2026-12-11 安全复审）**：MFA verify 端点共享 `AuthRefreshEntryGuard`。该守卫不做 RT 验签（RT 不是 MFA verify 的认证因子），因此必须把调用者 AT 的 `(userId, deviceId)` 交给入口闸，RT 行归属不一致直接 40102 且不触发 reuse/绝对过期的撤销副作用；否则 A 的 AT + B 的旧 jti 可以撤销 B 的会话（DoS）。legacy 行（`session_id = NULL`）不接受 MFA 轮换（40101，先 refresh 回填）。`/auth/refresh` 仍走 RT JWT bearer 语义。

### 3.6 新增错误码 {#new-error-codes}

| 码    | 常量                                         | 语义                                                                                                                                   | 客户端处置                       |
| ----- | -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| 40099 | `BAD_REQUEST_DATA_ERROR`（既有）             | `clientType` 非法（不在 contract `ClientType` 枚举内）                                                                                 | 修正请求参数                     |
| 40102 | `UNAUTHORIZED_REFRESH_TOKEN_EXPIRED`（既有） | RT 行不存在/已撤销/设备不匹配；轮换旧 jti 在宽限期内也走这里                                                                           | 重新登录                         |
| 40109 | `UNAUTHORIZED_DUPLICATE_AUTH`（既有）        | 默认 `on_new_login=reject`，同 `(user, device, clientType)` 已有现役 RT；或超过 `max_sessions` / 不允许并发                            | 先登出或换设备/端                |
| 40120 | `UNAUTHORIZED_AUTHZ_VERSION_STALE`（P0-2）   | 授权版本落后：角色变更/禁用/软删/改密/全端登出后旧 AT 的 `av` 不再匹配                                                                 | 强制刷新或重新登录               |
| 40121 | `UNAUTHORIZED_CLIENT_MISMATCH`               | token 的 `realm` / `ct` 与会话记录、RT 行或登录入口声明不一致；K6 起无条件拒绝（owner = JWT 内核 / admission policy / refresh policy） | 换正确的端重新登录，不要刷新     |
| 40122 | `UNAUTHORIZED_CLIENT_NOT_ALLOWED`            | 当前登录入口/端点不允许该 `clientType`；或策略 `status=false`（端被停用）                                                              | 换允许的端或联系管理员           |
| 40123 | `UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED`      | 会话达到绝对期限；滑动 TTL 仍有效也不能续                                                                                              | 重新登录                         |
| 40124 | `UNAUTHORIZED_RT_REUSE_DETECTED`             | 轮换旧 jti 在宽限期外被重放；只撤销该用户该设备该端该会话（`clientType` + `sessionId`）并告警                                          | 重新登录；疑似令牌泄露时提示用户 |

> 完整目录（含 `meta`、可重试性与日志注意）见 [认证与权限错误码目录](./error-codes.md#catalog)；本表只列多端改造新增或受影响的码。

证据：`packages/platform-any/contract/src/response-code.ts`；异常映射见 `apps/server/libs/exceptions/src/business/auth.ts`。admin 侧对 40121 / 40122 / 40123 / 40124 统一走终态登出（`packages/platform-web/client/src/auth-error.ts`；`apps/admin/src/utils/http/interceptors/response/interceptor.ts`）。

### 3.7 AT / RT claims 字段 {#token-claims}

| 令牌 | 字段                            | 类型 / 取值                                                  | 兼容口径                                                                                          | 证据                                                                                     |
| ---- | ------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| AT   | `realm`                         | `IWalnutAdminRealm`（`admin` / `app`），可选                 | 旧 AT 没有该字段，按 `admin` 处理；与会话记录不一致时**无条件 40121**（K6）                       | `packages/platform-any/contract/src/token.ts:16-26`；`access-payload.validator.ts:53-77` |
| AT   | `ct`                            | `IWalnutAdminClientType`（contract `ClientType` 联合），可选 | 旧 AT 按 `admin-web`；不一致同上                                                                  | 同上                                                                                     |
| AT   | `roleMode`                      | `RoleModeType`（`switchable` / `combinable`）                | 用户行值快照；守卫判定改用 effectiveRoleMode（见 [授权](./authorization.md#effective-role-mode)） | `packages/platform-any/contract/src/role.ts`                                             |
| AT   | `roleNames` / `currentRoleName` | `string[]` / `string`                                        | 允许自定义角色；内置角色用 `Role` 常量比较，不要收窄成 `RoleType`                                 | `packages/platform-any/contract/src/token.ts:7-50`                                       |
| RT   | 仅 `sid` / `jti`                | —                                                            | 179346 起不再签发 `realm` / `ct`；旧 RT 的多 claim 仍可验签，strategy 忽略多余字段                | `packages/platform-any/contract/src/token.ts:44-56`；`refresh.strategy.ts:24-33`         |

AT 里原本就有的 `sid`（会话 id）、`av`（授权版本）仍是撤销链的关键字段；RT 里的 `sid` / `jti` 与行上的 `session_id` / `jti` 双写校验。RT JWT 的 `exp` 被 `ignoreExpiration: true` 忽略，真正的过期判定用 RT 行的 `expired_at` 与 `absolute_expires_at`（`refresh.strategy.ts:14-20`；`refresh.shared.service.ts:139-171`）。RT 的端与域以行为权威（`client_type` / `realm` 列）。

## 4. 开关与默认值 {#switches}

配置读取在 `apps/server/libs/config/src/modules/auth.config.ts`，策略消费在 `client-policy.service.ts`。
K6 后准入只有一个开关 `AUTH_ADMISSION_MODE`；旧 `AUTH_REALM_ENFORCE` / `AUTH_CLIENT_ENFORCE` /
`AUTH_ADMISSION_OBLIGATIONS` 已删除（出现即忽略 + 启动 warn）。

| 环境变量                                    | 配置键                             | 默认值                 | 作用与边界                                                                                                                                                                                |
| ------------------------------------------- | ---------------------------------- | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AUTH_ADMISSION_MODE`                       | `auth.admission.mode`              | `observe`              | 路由准入唯一开关：`observe` / `entry` / `all` / `default-deny`；dev/test/stage 默认 `observe`，生产只接受 `entry` / `all` / `default-deny`（未设置或显式 `observe` 启动失败）             |
| `AUTH_ALLOW_OBSERVE_IN_PROD`                | —                                  | 未设置                 | 仅限时观察 / 回滚窗口：生产未设置 `AUTH_ADMISSION_MODE` 或显式 `observe` 时，`1` / `true` 是唯一启动豁免（其他布尔值启动失败）；窗口结束移除，不得长期使用                                |
| `AUTH_ADMISSION_COVERAGE_MANIFEST`          | —                                  | 未设置                 | 生产 `all` / `default-deny` 时必须指向 `pnpm walnut auth:manifest` 生成、`sourceDigest` 匹配当前代码的零缺失清单，否则启动失败                                                            |
| `AUTH_ADMISSION_MANIFEST_ALLOW_STALE`       | —                                  | 未设置                 | 只跳过「清单 `sourceDigest` == 当前代码」校验（启动 warn）；必须同时设置未过期的 `AUTH_ADMISSION_MANIFEST_ALLOW_STALE_UNTIL`，否则启动失败；缺失计数 / 零值扫描面 / 非法形态仍拒绝启动    |
| `AUTH_ADMISSION_MANIFEST_ALLOW_STALE_UNTIL` | —                                  | 未设置                 | allow-stale 到期日，严格 `YYYY-MM-DD`（UTC 日终）；过期即启动失败，未启用时出现只 warn                                                                                                    |
| `AUTH_RT_REUSE_GRACE_SECONDS`               | `auth.client.reuseGraceSeconds`    | `10`                   | 旧 jti 重放的宽限期：窗口内按并发竞争 40102，窗口外判 40124。`0` 合法 = **无宽限**（宽限外立即 40124）；空串 / 负数 / 非数字按配置解析回落 10（负数 / 非数字同时会被启动期 env 校验拒绝） |
| `AUTH_DEFAULT_ABSOLUTE_TTL_ADMIN`           | `auth.client.absoluteTtlAdmin`     | `604800`（7 天）       | 策略行 `absolute_ttl_seconds` 为空时的 admin realm 兜底                                                                                                                                   |
| `AUTH_DEFAULT_ABSOLUTE_TTL_APP`             | `auth.client.absoluteTtlApp`       | `2592000`（30 天）     | 策略行 `absolute_ttl_seconds` 为空时的 app realm 兜底                                                                                                                                     |
| `AUTH_CLIENT_MAX_SESSIONS`                  | `auth.client.fallbackMaxSessions`  | `5`                    | **仅 DB 无策略行时**的兜底；有行时以行内 `max_sessions` 为准                                                                                                                              |
| `AUTH_CLIENT_ON_NEW_LOGIN`                  | `auth.client.fallbackOnNewLogin`   | 未设置 → `reject`      | **仅 DB 无策略行时**的兜底；合法值 `reject` / `replace` / `allow`，非法值回落到 `reject`                                                                                                  |
| `AUTH_CLIENT_REPLACE_SCOPE`                 | `auth.client.fallbackReplaceScope` | 未设置 → `same_client` | **仅 DB 无策略行时**的兜底；合法值 `same_client` / `all_clients`                                                                                                                          |

策略读取顺序是「进程内缓存（60 秒）→ DB 行 → 内置默认 + env 兜底」；`auth_client_policy` 改一行最多 60 秒生效，无需发版（`client-policy.service.ts:21-22`、`:59-94`）。DB 行存在时，env 的 `AUTH_CLIENT_MAX_SESSIONS` / `ON_NEW_LOGIN` / `REPLACE_SCOPE` 不参与；只有 `absolute_ttl_seconds` 为空时才继续看 `AUTH_DEFAULT_ABSOLUTE_TTL_*`。

**K6 后的身份一致性语义**：

- realm / clientType 不一致**始终拒绝**（40121）；不再有「观察窗口内跨端/跨域令牌仍可用」的形态。
- 端点白名单、策略 `status=false` 与 `default-deny` 缺元数据仍产 40122，与准入模式无关。
- 绝对 TTL（40123）与 RT 重用检测（40124）始终生效。
- CAP / Sign / MFA / Device / Risk 义务只由 `AuthPolicyService` 裁决；`AUTH_ADMISSION_OBLIGATIONS` 已删除。

### 4.1 默认注册与 defaultRole 收口（P0-A / P0-B，2026-12-11） {#p0-defaults}

以下不是新增开关，而是**默认值/写通道判据**的变化（无表结构变更）：

| 面                         | 变更                                                                                                                                           | 判据与边界                                                                                                               |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `app_setting` seed         | email / phone / github / gitee / google 各登录通道的 `newUserSignup` 统一为 `"0"`；`authEnable` 保持 `"1"`                                     | 默认部署不开放匿名自助注册；建号走管理端或显式开启。Google 条目此前缺该字段，`undefined === 0` 永假，现补齐              |
| 设置布尔解析               | OTP 的 `newUserSignup/authEnable/sendEnable` 与 GitHub/Gitee/Google 的 `newUserSignup` 统一走 `toSettingBoolean`                               | **仅 `1` / `"1"` / `true` 为真**；字符串 `"0"` 不再被 `!!value` 解释成开启                                               |
| `app.functional.role` 写入 | `create/update` 与 `updateAppSettingByKey` 在落库前解析 `setting_value`，校验 `defaultRole`                                                    | 拒绝 safe role id（UUID 归一）、root/developer 角色名、停用角色、跨 realm 角色；非法 JSON / 缺字段 40099，语义非法 40000 |
| 用户赋值点                 | `SysUserCrudService.create` 在 roles 缺省**回落 defaultRole 之后**再校验；`createForAuthUser` / `SysUserRepositoryService.createUser` 再拦一次 | 历史脏 `defaultRole=root` 也无法通过 OTP / Google 自动注册或管理端 create 产出 root junction                             |
| visitor 设备读             | `getCurrentUser` / `getHistoryUsers` 移出只读后缀白名单；设备敏感读端点挂 root/developer/admin 角色策略 + `VisitorDeny`                        | visitor-only 40105，其他非三角色 40106；页面可见性语义不变                                                               |

### 4.2 2026-12-16 追加：seed 最小权限矩阵、AuthPolicy 菜单与 OpenAPI 元数据 {#seed-and-openapi}

以下内容是 2026-12-15 夜间审计落地、2026-12-16 复核的状态补充（不是新的 schema 变更）：

| 面                    | 当前事实                                                                                                                                                                                                                                                                                                                                                   | 判据 / 证据                                                                                                                                                                       |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| seed 内置角色授权矩阵 | `admin`：admin realm 读写权限 + 自助权限，策略面只读（`system:auth:policy:list` / `read`）；`developer`：app / ops 权限（`app:setting:*`、健康 / 监控 / 日志 / 缓存等）+ 策略 `list` / `read` / `update`；`app-user`：app realm `system:user:updateProfile`；`visitor` / `root` 不写显式 `sys_role_menu` 行（visitor 只读由可见菜单派生，root 由权限短路） | `apps/server/db/seed/sys_role_menu.json`、`sys_menu.json`；`apps/server/apps/api/test/architecture/seed-permission-parity.drift.spec.ts`、`auth-client-policy.seed.drift.spec.ts` |
| AuthPolicy 可见菜单   | `sys_menu` 在 System catalog 下新增可见菜单 `AuthPolicy`（path `auth-policy`，component `system/auth-policy/index`），其下三个 element 权限点 `system:auth:policy:{list,read,update}`；菜单与角色授权由 `lint:seed` 与 drift spec 对账                                                                                                                     | `sys_menu.json` / `sys_role_menu.json`；`apps/admin/src/views/system/auth-policy/`                                                                                                |
| `adminSignup: 0` 默认 | `app_setting` 的 `app.auth.email` / `app.auth.phone` 显式写 `adminSignup: 0`（admin realm 自助注册默认关闭，`newUserSignup: 0` 仍关闭匿名建号）；`pnpm walnut lint:seed` 强制两者必须是显式 0，缺失或非 0 判红；app realm 注册域不受 adminSignup 影响                                                                                                      | `tooling/scripts/src/ci/check-seed.ts` 的 `REQUIRED_APP_SETTING_KEYS`；`check-seed.test.ts`                                                                                       |
| OpenAPI 安全元数据    | `swagger.document.ts` 自动注入 `x-walnut-guards`（jwt/device/sign/cap/mfa/lock）、`x-walnut-permission`、`x-walnut-role`、`x-walnut-role-mode`；contract 中 `currentRole` 为 `string \| null`，新签 AT 使用 `IWalnutAdminIssuedAccessTokenPayload`（`sid` 必填）                                                                                           | `apps/server/apps/api/src/common/swagger/swagger.document.ts`；`packages/platform-any/contract/src/token.ts`；`openapi-response-schema.spec.ts`                                   |

## 5. 测试覆盖矩阵 {#tests}

### 5.1 单元测试

| 文件                                                                                                           | 覆盖                                                                                                                                                                        | 仍未覆盖                                            |
| -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| `apps/server/libs/auth/src/modules/client/__tests__/client-context.spec.ts`                                    | 未声明默认 admin-web、header > body > query、`clientType` 解析（不含 realm）、非法值 40099、入口白名单 40122                                                                | —                                                   |
| `apps/server/libs/auth/src/modules/client/__tests__/client-policy.service.spec.ts`                             | DB 行优先、env 兜底、D5 默认、`share_token`、同 realm 地板、脏数据回落、缓存失效                                                                                            | CAP / Lock 的原生端 deviceId header 路径（未打通）  |
| `apps/server/libs/guards/src/guards/__tests__/client-security-profile.spec.ts`                                 | P1-7：Device / Sign / CAP / MFA 按 `(realm, clientType)` 消费 `require_*`；未登录自报被忽略；策略读失败按默认档位                                                           | 原生端 CAP / Lock 的 deviceId header 路径（未打通） |
| `apps/server/libs/guards/src/authorization/__tests__/{permission-matcher,rbac-authorization.provider}.spec.ts` | P2：精确/通配/AND/OR/orRole/`*` 仅 root；SWITCH effective 收窄（AUTHZ-01）；跨 realm 菜单过滤（AUTHZ-03）；快照缓存                                                         | 外部策略引擎（P2-5 不做）                           |
| `apps/server/libs/auth/src/modules/refresh/shared/__tests__/refresh.reuse.spec.ts`                             | 宽限期外 40124 + 撤销该 `(clientType, sessionId)` 会话（同设备另一端不误踢）、宽限期内 40102、非 rotate 撤销 40102、绝对过期 40123、跨端 40121、`policy.status=false` 40122 | 真实 HTTP 层的 40124（当前只有单测）                |
| `apps/server/libs/auth/src/modules/refresh/shared/__tests__/refresh.policy.spec.ts`                            | `reject` 同/异设备、`replace` same/all_clients、`allow` 同设备让位、`maxSessions` 溢出                                                                                      | 与真实 PG/Redis 的组合（单测是 mock）               |
| `apps/server/libs/auth/src/modules/refresh/shared/__tests__/refresh.shared.service.spec.ts`                    | 同设备重复登录持锁、23505 → 40109、uq_jti 冲突不被误翻译、轮换 em 透传                                                                                                      | 三列唯一索引下的多端并存（由 API spec 覆盖）        |
| `apps/server/libs/auth/src/modules/shared/__tests__/shared.service.spec.ts`                                    | 跨 realm 登录 40121（K6 起无条件）、同 realm 落库、策略 TTL、`av` 竞态 40120                                                                                                | —                                                   |
| `apps/server/libs/auth/src/modules/session/__tests__/session-management.service.spec.ts`                       | 列表按 realm/clientType/deviceId 过滤、`current` 标记、hex sid 命中 uuid、非本人 40401、`keepCurrent` 与 legacy 行                                                          | —                                                   |
| `apps/server/libs/auth/src/modules/session/__tests__/session.service.spec.ts`                                  | sid 归一、绝对过期删键并抛 40123                                                                                                                                            | —                                                   |
| `apps/server/libs/auth/src/modules/jwt/__tests__/jwt-access.strategy.spec.ts`                                  | 会话存在性 40101、`av` 40120、实时快照覆盖、快照 av 不一致回退、身份不一致 40121                                                                                            | —                                                   |
| `apps/server/libs/auth/src/modules/refresh/__tests__/refresh.strategy.spec.ts`                                 | 旧 RT（带 realm/ct）仍可验签；validate 只返回 `sid` / `jti`（179346）                                                                                                       | 真实 passport 请求管线（单测直接驱动 validate）     |

> `refresh.reuse.spec.ts` 的测试**标题**仍保留旧措辞「撤设备」；断言已按
> `(clientType, sessionId)` 收窄，同设备另一端不误踢。测试标题不在本批改动面（代码/测试文件另派），
> 后续批次可只改标题不改断言。

### 5.2 API / 集成测试

| 文件                                                                           | 覆盖                                                                                                                                                                                                                     | 仍未覆盖                                                        |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------- |
| `apps/server/apps/api/test/api/auth/auth-p1.api-spec.ts`                       | 会话列表 `current=true` / clientType 过滤、同设备 miniapp + admin-web 并存、按 sid 踢 miniapp 不影响 web、N1 重登不碰另一端行（登录不 revive）、N2 绝对过期只撤该端、`revoke-all` 的 `keepCurrent` 两种取值              | 真实 miniapp 登录（测试直接落 RT 行，见该文件 `:101-104` 注释） |
| `apps/server/apps/api/test/api/auth/authz-p0.api-spec.ts`                      | native MFA 轮换 body 回 jti、header/body 双通道刷新、RT 行 `session_id` 一致性、真实 miniapp admin 会话的 MFA 轮换、`av` 撤销窗口、真实 Redis/PG 用例                                                                    | 40121 的 AT claims 与会话记录不一致（API 层未单独造）           |
| `apps/server/apps/api/test/api/auth/auth-session.api-spec.ts`                  | 基线刷新轮换、顺序重放 40102、signout 清会话/MFA/风控缓存、AT 过期仍可登出                                                                                                                                               | 端维度、40123/40124（本文件仍是单端基线）                       |
| `apps/server/apps/api/test/api/auth/jwt-guard.api-spec.ts`                     | JWT 守卫基线与 40102                                                                                                                                                                                                     | 40121 / 40122                                                   |
| `apps/server/apps/api/test/api/platform/concurrency.api-spec.ts`               | 并发刷新轮换只允许一路成功                                                                                                                                                                                               | 多端并发                                                        |
| `apps/server/apps/api/test/api/app/error/error.api-spec.ts`（错误码清单）      | 40120–40124 在错误码枚举/映射中存在                                                                                                                                                                                      | 运行时语义（由上面的用例覆盖）                                  |
| `apps/server/apps/api/test/integration/auth/auth.login-chain.pg.int-spec.ts`   | 登录链 PG 落库                                                                                                                                                                                                           | 多端矩阵                                                        |
| `apps/server/apps/api/test/integration/auth/auth.refresh-token.pg.int-spec.ts` | RT 轮换事务、23505、FK CASCADE                                                                                                                                                                                           | 三列唯一索引下的同设备多端并存                                  |
| `apps/server/apps/api/test/integration/auth/auth.policy-schema.pg.int-spec.ts` | 179346 的 `client_type` 值域 CHECK；179355 的 `realm` 回填与组合唯一；179356 的 admin-mobile 策略行删除、`(admin, miniapp)` / `(admin, mobile-app)` 启用、RT / 策略 CHECK 收窄与审计 CHECK 保留历史值、DOWN 拒绝丢失配置 | —                                                               |

### 5.3 E2E

Playwright 套件（`apps/e2e/tests/**`）目前**没有**多端认证用例：没有 `/auth/sessions`、`x-refresh-token`、`x-client-type`、40121–40124 的浏览器全链。现有的 `apps/e2e/tests/journey/force-quit.spec.ts` 覆盖的是旧的「设备踢下线」旅程，不是 P1 的按会话踢/多端并存。真实 server 进程层的四端矩阵由 `apps/server/apps/api/test/server-e2e/**` 的 `admin-native` 专用 suite 补：它覆盖 `miniapp` / `mobile-app` 的 admin OTP → MFA → 会话，以及 app 账号被拒。

### 5.4 明确的测试缺口

- **真实 miniapp 登录**：微信小程序登录（legacy Batch A）已有真实 PG/Redis + 微信 HTTP stub 的 API 用例（`api/auth/wechat/wechat-login.api-spec.ts`），但 `app.auth.wechat.authEnable=0` 默认关闭，当前不作为登录方式；app realm 的手机/邮箱 OTP 有 B2 的 API / integration 用例，统一 OPAQUE 有 `unified-opaque.api-spec.ts` 等定向规格；旧 app 密码接口已移除。`auth-p1.api-spec.ts` 里的部分 miniapp 会话仍通过直接插入 RT 行模拟，不能当作真实端到端证据。
- **全端真机**：admin-web / admin-desktop / miniapp / mobile-app 的登录 → 刷新 → 权限 → 踢人闭环没有一套真实端矩阵；桌面壳与小程序只有代码路径与模拟行。K7c 的 `admin-native` server-e2e 只补了真实进程 + HTTP 的 admin 登录 / MFA 链，不等于真机验收；2026-12-16 P0–P3 实现同样只有自动化 / 定向规格，真机 mobile CAP / OPAQUE 与 WXWebAssembly 真机待补。
- **原生端 deviceId / 标准 CAP**：`require_device` / `require_sign` / `require_cap` / `require_mfa` 已有 `client-security-profile.spec.ts` 覆盖 admin-web/desktop 的 Guard 行为；Device / Sign / MFA / Risk 已走统一 helper；CAP / Lock 已由 Round 2 本地提交 `5bb3cba5` 统一；`CapGuard` cookie 优先 + `X-Cap-Token` 回落与 desktop / mobile 标准 CAP 已实现并有 `cap-guard-header.api-spec.ts` / 单测（未 push），真机 / WXWebAssembly 证据仍待补。
- **40124 的 HTTP 层**：只有 `refresh.reuse.spec.ts` 单测；没有 API 集成用例从真实 `/auth/refresh` 触发 40124。
- **AT claims 40121**：`jwt-access.strategy.spec.ts` 只造 admin/admin-web 会话，没有「AT `ct` 与会话记录不一致」的 40121 用例；刷新侧的 40121 有单测。
- **迁移 up/down**：integration run 的 globalSetup 会对**全部迁移**做一轮 `run → undo 全部 → 重跑`（每次跑集成测试都在独立库上验证可逆性）；179346 的列/索引/约束另有 `auth.policy-schema.pg.int-spec.ts` 的库级断言。`179345` 的 DOWN 会改写数据（撤销多端行），仍靠人工评审与本地库演练。

## 6. 已知缺口与后续批次 {#gaps}

> 基线 HEAD `8324a6bd`（P2 / P1-7 / P1-9 / P1-10 收口后），并在 `b79dbe09`（2026-12-11）复核 visitor / AUTHZ-01/02 / MFA effective 口径。P2-1/2/3/4/6、P1-9、P1-10 与
> **socket 主动断开**均已落地；下表只列仍未接线、部分落地或 legacy 的项。
> **2026-12-16 追加**：策略表前端配置页、admin 前端通配匹配已收口；跨实例事件总线（R3-B1）已落地；OpenAPI 安全元数据与 `currentRole` / `sid` 契约已收紧；seed 最小权限矩阵与 `adminSignup: 0` 已落库并受 `lint:seed` / parity drift spec 守护。

已收口：`AuthorizationProvider` + `PermissionMatcher`（P2-1/2）、授权缓存三层（P2-3）、
`assertUserInScope`（P2-4）、`[AuthAudit]` 领域事件（P2-6）、OPAQUE/OTP 再认证与忘记口令（P1-9）、
Google FedCM 补全（P1-10）。socket 侧由 `AuthSessionService.revokeSession` 发
`AUTH_SESSION_REVOKED`、`AuthzCache.bumpVersion` 发 `AUTH_AUTHZ_VERSION_BUMPED`，
`socket.service` 监听后按 userId/deviceId/sid 主动 `disconnect`；**2026-12-16 更新**：R3-B1 已将其接入跨实例 Redis pub/sub 总线并补 60s socket reconcile / OAuth SSE 跨实例投递（`AUTH_EVENT_BUS_ENABLED=false` 退化为进程内）；「单实例部署口径」的旧表述不再适用。

| 缺口                                               | 当前事实                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | 证据 / 计划指针                                                                                                                                                                                  |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 原生端 deviceId / 标准 CAP（Round 2 + 2026-12-16） | `require_device` / `require_sign` / `require_cap` / `require_mfa` / `allowed_login_channels` / `require_mfa_setup` 已由 Guard / 入口策略按 `(realm, client_type)` 消费，四端都接线；Risk / Lock 没有端级档位。Device / Sign / MFA / Risk 走统一 helper；CAP / Lock 已由 `5bb3cba5` 改走 `resolveGuardDeviceId`；标准 CAP（`capSolver='cap-js'`）与 `CapGuard` cookie 优先 + `X-Cap-Token` 回落已实现，仅 `miniapp` 保留带到期日等价门禁；真机 mobile CAP 与 WXWebAssembly 真机仍待验证 | 计划 §3.2.1；`libs/guards/src/guards/device-id.ts`、`client-profile.ts`、`cap.guard.ts`、`risk.guard.ts`、`lock.guard.ts`、`sign.guard.ts`、`mfa.guard.ts`                                       |
| app realm 端侧登录（已落地）                       | OTP 入口放行四端；app realm 使用手机/邮箱 OTP + 统一 OPAQUE（`admin-web` / `admin-desktop` / `mobile-app`；`miniapp` OTP-only）；共享自助注册仅 app，`newUserSignup=1` 建号并授予 `app-user`（SELF、零菜单）；已有账号保持 `user.realm`；旧 `app-password-v1` 不按 OPAQUE 读取（`resetRequired`），旧模块 / 路由已移除。真机 / runtime 人工证据仍待补。K7c 已放开 `miniapp` / `mobile-app` 的 admin realm（管理员 OTP + MFA）。                                                        | 计划 `auth-realm-capability-unification-plan.md` §12；`apps/server/libs/auth/src/modules/opaque/**`；`otp.controller.ts`；`apps/server/libs/identity/src/user/shared/user.shared.service.ts`     |
| 微信小程序登录（legacy Batch A）                   | `/auth/wechat/*` 端点与 `sys_user_wechat` / `app-user` / `app.auth.wechat` 均在，但 `app.auth.wechat.authEnable=0` 默认关闭（50301），当前登录方式不含微信；2026-12-12 方向变更后不再扩展                                                                                                                                                                                                                                                                                              | 迁移 `1793490000000-AuthWechatMiniapp.ts`；`apps/server/apps/api/src/modules/auth/modules/wechat/wechat.controller.ts`；`wechat.setting.service.ts`                                              |
| legacy RT 行无法按 sid 精确踢                      | `session_id = NULL` 的旧行只能按设备整组撤；`revoke-all keepCurrent` 对 legacy 行只能按设备一致性保守保留                                                                                                                                                                                                                                                                                                                                                                              | `session-management.service.ts:86-90`、`:126-128`；worklog W-19                                                                                                                                  |
| 角色/用户 DTO 与操作审计未回显端维度               | 菜单 DTO 与角色 DTO（`SysRoleDTOBase.realm`）已回显 realm；**用户 DTO 尚未回显**；`sys_log_operate` 没有 `clientType` / `realm`。DataScope 已在 AUTHZ-03 按用户 realm 过滤角色，不再是缺口                                                                                                                                                                                                                                                                                             | worklog W-15；`data-scope.service.ts:242-247`                                                                                                                                                    |
| 前端 hasPermission 通配（2026-12-16 已收口）       | 服务端 `PermissionMatcher` 支持授予侧前缀通配（`system:user:*` / `art.*`）；admin `hasPermission` 已改为复用 `@walnut/contract` 的 `matchesWalnutAdminPermission`，与后端同一实现（`user-permission.test.ts` 守护）；服务端语义仍保持反向不通配                                                                                                                                                                                                                                        | `apps/admin/src/store/modules/user/user-permission.ts`；`packages/platform-any/contract/src/permission-match.ts`                                                                                 |
| 策略表前端配置页（2026-12-16 已收口）              | CRUD API 与 admin 页面 `/system/auth-policy`（System 菜单下可见 `AuthPolicy`）均已落地：列表 / 详情 / 编辑 / 启停、`reason`、`expectedVersion`（冲突 40003）、每字段显式 / 继承切换、visitor 只读门禁；变更审计与跨实例策略失效（R3-B1 总线）已接通                                                                                                                                                                                                                                    | `apps/admin/src/views/system/auth-policy/`；`apps/server/apps/api/src/modules/system/auth-policy/auth-policy.controller.ts`；`libs/auth/src/modules/client/admin/client-policy.admin.service.ts` |
| 迁移回滚不是无损的                                 | 179343 丢 `session_id`；179344 丢策略/端维度列，角色唯一索引回滚可能因跨域同名失败；179345 的 DOWN 会撤销同设备多端现役行（reason=`versionUpgrade`）；179346 的 DOWN 恢复 policy.realm 与对应索引                                                                                                                                                                                                                                                                                      | 本文 §2；`1793440000000-MultiClientKernel.ts:118-123`；`1793450000000-MultiClientRtUnique.ts:26-41`；`1793460000000-AuthSchemaDedup.ts`                                                          |

计划与过程留痕：`apps/docs/src/zh-CN/content/plans/auth-multi-client-upgrade-plan.md` 的 §3.2.1（P1 落地进度）、§3.2.2（第二轮复审）、§3.3（P2 批次）、§3.4（P3 端接入）；逐轮修复与遗留表在 `apps/docs/src/zh-CN/content/plans/overnight-worklog.md` 的 2026-12-10/11 段。

## 7. 一页速查表 {#cheatsheet}

| 表 / 对象               | 新增 / 变更字段                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | 用途                                                                                                                                                                | 风险 / 注意事项                                                                                                                                                                                                                                                                                      |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auth_refresh_token`    | `session_id uuid NULL`；`client_type varchar(24) DEFAULT 'admin-web'`；`realm varchar(16) DEFAULT 'admin'`；`absolute_expires_at timestamptz NULL`；`uq_rt_active_device_user` 扩为三列；`idx_rt_session`（179346 删除）                                                                                                                                                                                                                                                                                                                   | RT 行 ↔ 会话强关联、端级策略、跨端混用拒绝、绝对会话上限、按 sid 踢人                                                                                               | 旧行 `session_id` 为 NULL，只能按设备踢；只 FK `sys_user` / `sys_device`，不 FK `sys_user_device`（解绑设备不撤 RT）；179345 的 DOWN 会撤销同设备多端现役行；普通 `CREATE INDEX` 会阻塞写入                                                                                                          |
| `sys_user`              | `realm varchar(16) NOT NULL DEFAULT 'admin'`；`idx_sys_user_realm`（179346 删除）；`ck_sys_user_realm`                                                                                                                                                                                                                                                                                                                                                                                                                                     | 账号/权限域；角色轴按用户 realm 过滤                                                                                                                                | `realm` 封闭为 `admin` / `app`（179346 CHECK）；存量行全部是 admin                                                                                                                                                                                                                                   |
| `sys_role`              | `realm varchar(16) NOT NULL DEFAULT 'admin'`；`uq_role_name` → `uq_sys_role_realm_name (realm, role_name)`；`idx_sys_role_realm`（179346 删除）；`ck_sys_role_realm`                                                                                                                                                                                                                                                                                                                                                                       | 角色名在 realm 内唯一；同一角色名可跨域并存                                                                                                                         | 回滚重建 `uq_role_name` 遇到跨域同名会失败；角色名不再是全局唯一                                                                                                                                                                                                                                     |
| `sys_menu`              | `realm varchar(16) NOT NULL DEFAULT 'admin'`；`idx_sys_menu_realm`；`ck_sys_menu_realm`                                                                                                                                                                                                                                                                                                                                                                                                                                                    | 菜单与权限码按 realm 隔离；root 全量短路只覆盖本域                                                                                                                  | 跨域残留的 role_menu 绑定不会让 app 用户看到后台菜单，但也不会报错，排查时容易误判为「权限丢了」                                                                                                                                                                                                     |
| `auth_client_policy`    | 新表：`realm`、`client_type`、`allow_concurrent`、`share_token`、`max_sessions`、`on_new_login`、`replace_scope`、`absolute_ttl_seconds`、`require_device` / `sign` / `cap` / `mfa`、`allowed_login_channels`、`require_mfa_setup`、`status`、`version`；`realm` 曾被 179346 删除，**179355（K7b）已恢复**，唯一键 `(realm, client_type)`；**179356（K7c）删除 `(admin, admin-mobile)`、启用 `(admin, miniapp)` / `(admin, mobile-app)`；179357–179359 新增双域 Web / Desktop 行、通道 / MFA setup 字段与 desktop / mobile 标准 CAP 归一** | 每个 `(realm, clientType)` 的登录/会话/安全档位；改配置即可切换「拒绝/替换/共享/上限/通道」                                                                         | `client_type` 是 DB CHECK 的封闭集（四端），加端必须写迁移；`require_*` / `allowed_login_channels` / `require_mfa_setup` 已由 Guard / 入口策略消费；标准 CAP 已实现，仅 miniapp 等价门禁带到期日；**API 与前端配置页（含新字段）均已落地（2026-12-16）**；表缺失会回落默认，容易「以为配了其实没配」 |
| `sys_log_auth`          | `client_type varchar(24) DEFAULT 'admin-web'`；`realm varchar(16) DEFAULT 'admin'`；`ck_log_auth_realm` / `ck_log_auth_client_type`（K7c 起仍接受 `admin-mobile`，只为保留历史审计值）                                                                                                                                                                                                                                                                                                                                                     | 登录审计按端/域筛选；成功登录的 realm 取 AT 权威值                                                                                                                  | 两列无索引，高频筛选会全表扫；非法 clientType 在审计侧归一为 admin-web，不能拿审计反推登录入参一定合法；`admin-mobile` 是**历史值，不再签发**                                                                                                                                                        |
| Redis 会话键            | 值新增 `realm`、`clientType`、`absoluteExpiresAt`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | AT 每次请求的在线性证明；`sid` 归一是 hex/uuid 两态                                                                                                                 | 旧会话没有这些字段，按 admin/admin-web 兼容；TTL 不能越过绝对上限，越过后删键并 40123                                                                                                                                                                                                                |
| Redis 授权缓存          | `AUTH:USER:AUTHZ:<userId>:<av>`（唯一用户快照）+ `AUTH:ROLE:PERMISSIONS:<roleId>` + `AUTH:REALM:PERMISSIONS:<realm>`（派生）；`AUTH:USER:VERSION:<userId>` 管版本（无全局世代）                                                                                                                                                                                                                                                                                                                                                            | JWT strategy 与 `AuthorizationProvider` 共用用户快照；角色/realm 派生缓存按维度失效；`app.functional.role` 变更只清 `AUTH:USER:AUTHZ:*`（不 INCR 版本、不强制重登） | 旧 `AUTH:PERMISSIONS` / `AUTH:USER:LIVE` 已无读写方（常量仅历史用）；菜单内容变更全清三类派生键，角色变更只清角色/realm 维度 + bumpVersion                                                                                                                                                           |
| `@walnut/contract` 契约 | `Realm` / `ClientType` / `ClientTypeList` / `DefaultClientType` / `DefaultRealm` / `getRealmByClientType`（deprecated）/ `CLIENT_CAPABILITIES` / `CARRIER_REALM_CEILING` / `REALM_POLICY` / `LOGIN_CHANNEL_POLICY` / `REGISTRATION_POLICY` / `QR_CONFIRM_MATRIX`（`auth-policy.ts`）/ `CLIENT_PROFILES` 兼容视图 / `assertCarrierAllowsRealm` / `assertChannelAllowsRealm` / `ClientPolicyOnNewLogin` / `ClientPolicyReplaceScope` / `IWalnutAdminClientPolicy` 等                                                                         | 前后端共享的枚举、载体能力、静态允许域上限、登录通道策略、注册 / QR 确认矩阵、策略形状与默认值；快照测试守护                                                        | 改动会触发 contract 快照 diff；RT payload（`IWalnutAdminRefreshTokenPayload`）179346 起只有 `sid` / `jti`；新增端要同时改枚举、DB CHECK、初始策略行与端侧通道，漏一处就会出现 40099 或 40122                                                                                                         |

**上线与回滚顺序（评估用）**：

1. 迁移执行顺序以 `apps/server/apps/api/migrations/` 的文件名前缀为准：本页详表覆盖内核批次 179343 → 179346（179343 纯新增可空列 + 索引，179344 加列/新表，旧代码插入靠 DEFAULT 兼容，179345 重建唯一索引（大表留维护窗口），179346 去重 + CHECK（会锁表校验约束，同样留窗口））；179347 之后见 §2.4.1 与目录。
2. dev / test / stage 应用上线后可先以 `AUTH_ADMISSION_MODE=observe` 观察 `auth_admission_would_deny_total`，清零后再切 `entry` / `all` / `default-deny`。**生产（`NODE_ENV=production`）不允许默认 observe**：必须显式 `entry` / `all` / `default-deny`；临时观察 / 回滚窗口必须同时设置限时的 `AUTH_ALLOW_OBSERVE_IN_PROD=1` 并登记到期日（见 [认证运维 Runbook](./runbook.md) §1）。身份一致性（40121）自 K6 起始终 enforce，不能再用旧开关回滚。
3. 回滚按**实际已执行迁移的逆序**（内核批次是 179346 → 179345 → 179344 → 179343；179347 之后同理逆序）；179346 的 DOWN 会恢复 `auth_client_policy.realm`（按 client_type 回填）与对应索引，并删除它补的 CHECK；RT JWT claims 的收掉是纯代码变更，旧/新 RT 双向可验签，无需数据回滚。再往前确认没有跨 realm 同名角色（否则 179344 的 DOWN 会失败），并接受 179345 撤销多端现役行、179343 丢 `session_id` 的数据损失。

## 8. 本次巡检发现的文档与代码不一致 {#audit-findings}

> **历史快照说明（2026-12-16）**：本节是 2026-12-11/12 横向巡检的记录，按当时基线保留；其中「前端 hasPermission 精确匹配」「策略表 UI 未接线」「OAuth 事务 / OpenAPI 元数据」等旧状态已被 2026-12-15 夜间审计与 2026-12-16 状态刷新覆盖，以本文页首注、§6 与 [权限与安全总览](./index.md) §6 为准。

本轮横向巡检按 `b79dbe09` 的代码复核了 `permissions/**`：统一了 visitor 只读语义（全页面可见 + 只读后缀白名单）、`AUTH:USER:AUTHZ:<userId>:<av>` 单一用户快照与角色/realm 派生缓存、AUTHZ-01 effectiveRoleMode、AUTHZ-02 配置变更清快照不重登、granted-side 通配符口径、RT 的 jti/sid 与 RT-01 调用者绑定，以及 179346 的 policy 单列 `client_type`、值域 CHECK 与无用索引清理。`backend/modules/auth.md` 的旧口径不在本次改动面内。

仍保留的已知滞后项：

1. `apps/docs/src/zh-CN/content/plans/overnight-worklog.md:101` 的 W-15 仍写「MFA 轮换入口未接 header RT」，属于第二轮复审之前的旧口径；后续计划 §3.2.2 已记「非浏览器 MFA 轮换已修」。该页是过程留痕，不在本轮追改范围。
2. **已由 K7a 解决（2026-12-13）**：此前「登录入参 clientType/realm」与代码不一致——代码只有 `clientType` 入参，`realm` 由 `clientType` 推导。K7a 起 realm 权威改为账号 `sys_user.realm`，`resolveClientContext` 不再返回 realm，登录链只做载体 / 通道允许域校验；`realm` 仍只作为 `GET /auth/sessions` 的过滤参数出现。
3. 任务口径里的「179343 回填」与迁移实现不完全一致：迁移本身只加可空列与索引，不执行 `UPDATE`；旧行回填发生在下一次 refresh 轮换（`refresh.shared.service.ts:462-510`）。旧行在回填前仍是 `NULL`，按 sid 精确踢人会退化为按设备踢。
4. admin 前端 `hasPermission` 仍是精确匹配，服务端已支持授予侧前缀通配；这是前端缺口，见 §6。
