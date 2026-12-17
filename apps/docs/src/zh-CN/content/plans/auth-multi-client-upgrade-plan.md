# 后端多端认证与权限系统升级计划（2026-12）

> **状态：P0 / P1 / P2 已完成（历史口径「工作区」；现已本地提交 26 个 commit `eb8ee611..b34d55f5`，未 push）；P3 端接入与 2026-12-17 收口波次已交付（工程收口；复审修复波次已在本地工作区完成、未提交，修复后自动化最终门禁通过；外部发布门禁见最终收口计划）；P5 触发式未启动**（2026-12-14 更新；2026-12-17 追记；2026-12-10 立项）。
> 后续演进：K0–K6 已完成、K7a / K7b / K7c 均已完成（K7c 为自动化完成，真机 / DevTools 证据待补；见
> [Auth 路由图](../roadmap/auth.md) 与 [账号定 realm（K7）计划](./auth-realm-from-account-plan.md)）；
> app realm 登录 B2–B4 已落地（自动化）；**2026-12-16 最终新波次（已本地提交）**：miniapp WXWebAssembly
> 全量上线（`cap-wx` + `opaqueClient:true`）、严格 `opaque-v1`、Policy Center v1 后端 + `app_setting`
> 迁移 16 键、env / config 治理（`AUTH_CLIENT_*` / 默认 TTL / reuse grace / device trust 与旧开关 env
> 已移除，见 ADR 0046）；**2026-12-17 收口**：AU-01..04 架构收敛、TOTP / app 账号互联 / app MFA / 资料扩展、
> 多实例工程前置、桌面 D4b 与文档收口（见 [最终收口计划](./auth-permission-audit-final-closure-plan.md)）。
> 本文旧 env 名与历史开关仅作设计记录，现状以代码 / ADR 0043—0049 为准。
>
> **定位**：把 [Sa-Token 与多端认证权限体系调研](../industry-research/sa-token-auth-system-research.md)
> 的结论落成批次、判据与迁移路径。本篇只写「做什么、怎么验、怎么退」，不重复调研篇的对比论证。
>
> **权威边界**：批次拆分、验收口径与已拍板决策以本篇为真源；现状判断以代码为准，与代码冲突时回改本篇。
>
> **前置阅读**：[认证模块文档](../backend/modules/auth.md)、[数据权限设计](./data-scope-design.md)、
> [小程序登录方案调研](../industry-research/miniapp-login-research.md)、[小程序路线图](./miniapp-roadmap.md)。
>
> **一句话目标**：在不推翻 OPAQUE、设备绑定、请求签名、RT 轮换与 PG RLS 的前提下，补齐
> 「realm × clientType × deviceId」多端模型、权限决策抽象与撤销一致性，让 admin Web、桌面、
> 小程序、手机 App 四端共用一套可解释、可撤销、可审计的认证权限内核。

## 0. 目标、非目标与总验收

### 0.1 目标

1. **四端可用**：admin Web、Electron 桌面、微信小程序、手机 App 都能完成「登录 → 刷新 → 权限判定 →
   数据权限 → 登出/踢人」闭环，端侧差异只在传输与登录方式，不在权限语义。
2. **安全止血**：修掉已复核的 MFA 绕过；角色/封禁撤销在一个请求内生效；所有非公开端点有权限元数据。
3. **端可识别**：每个 AT/RT/会话都能回答「属于哪个 realm、哪个 clientType、哪个 deviceId」。
4. **权限可抽象**：Guard 只依赖 `AuthorizationProvider` 端口；未来接 ABAC/OpenFGA/Casbin 不改 Guard。
5. **可运维**：在线会话列表、按会话/设备/端踢人、绝对会话上限、RT 重用检测、端级审计。

### 0.2 非目标（本计划不做）

- 不引入 Sa-Token 框架本身，不照搬 Spring AOP / 静态 `StpUtil` / ThreadLocal 上下文。
- 不重写 OPAQUE、设备签发/信任/封禁、RSA+AES+HMAC 签名、CAP/风控、六档数据权限与 PG RLS。
- 不在 P0/P1 引入 OAuth2 Provider、SSO Server、API Key、策略引擎或外部 IdP；这些走 §3.6 的触发式批次。
- 不把 JWT 换成无状态/Mixin 模式；现有「短 AT + 会话存在性 + RT 轮换」保留。
- 不在 P0/P1 拆独立 `sys_permission` 表；先用 `AuthorizationProvider` 端口隔离，表解耦放 P2 可选批。

### 0.3 总验收（Definition of Done）

| 判据         | 验收方式                                                                                                           |
| ------------ | ------------------------------------------------------------------------------------------------------------------ |
| MFA 不可绕过 | 只拿第一因子 AT 调 `/auth/mfa/verify` 必须失败；TOTP/WebAuthn 成功后才能写 verified 缓存                           |
| 撤销即时     | 角色移除/用户禁用/踢人后，旧 AT 下一次请求即 401/403；不等待 AT 过期                                               |
| 四端矩阵     | admin-web / admin-desktop / miniapp / mobile-app 各跑通登录、刷新、权限、踢人                                      |
| 覆盖门禁     | 扫描所有非公开 handler，未挂权限元数据且未登记豁免即红                                                             |
| 端可识别     | AT/RT/会话/审计日志均带 realm + clientType；跨端混用 token 被拒                                                    |
| 回归         | `pnpm lint` / `types:check` / `test` / `prepush` 全绿；guard-order / data-scope / repo-global 三类 drift spec 不红 |
| 半成品       | 调研篇 §3.7 的 P0/P1 项清零；P2 项有登记与批次                                                                     |
| 文档         | 调研篇与实施篇互链；`lint:docs-refs` / `lint:doc-ts` / docs build 通过                                             |

## 1. 待拍板决策

> 以下决策会改变表结构或端侧协议，必须由所有者拍板后才能进入对应批次。每项给推荐默认值，
> 未拍板前按默认值做 PoC、不合并生产迁移。

| 编号 | 决策                | 推荐默认                                                                                               | 备选                                           | 影响                          |
| ---- | ------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------- | ----------------------------- |
| D1   | 账号域模型          | **单 `sys_user` + `realm` 列**（`admin` / `app`），角色/菜单加 `realm`；现有行回填 `admin`             | 独立 `app_user` 表 + 独立角色表                | P1 表结构、登录入口、权限缓存 |
| D2   | 非浏览器端登录/刷新 | **RT 走 body/header + 端侧安全存储**；小程序用微信一键 + 手机号 + OTP；App 用 OPAQUE（原生模块）或 OTP | 小程序继续 OPAQUE-on-WXWebAssembly；App 仅 OTP | P1/P3 端侧工作量              |
| D3   | clientType 枚举     | `admin-web` / `admin-desktop` / `miniapp` / `mobile-app`；桌面独立 clientType、共享 admin realm        | 桌面并入 `admin-web`                           | 会话策略、审计、踢人          |
| D4   | 授权抽象节奏        | P0 先做覆盖门禁 + live membership；P2 再抽 `AuthorizationProvider` + 通配符；独立权限表放 P2 可选      | P0 直接建 `sys_permission`                     | P2 范围与迁移风险             |
| D5   | 绝对会话上限        | admin 7 天、app 30 天；按 client policy 可配                                                           | 不设上限，仅 idle TTL                          | 被盗 RT 的有效期              |
| D6   | 策略引擎/IdP        | 暂不引入；按 §3.6 触发条件再评估                                                                       | 现在就上 Casbin/OpenFGA/Keycloak               | 架构复杂度与运维成本          |

> **2026-12-12 方向变更**：D2 的「小程序用微信一键 + 手机号」与「App 用 OPAQUE（原生模块）」已取消 /
> 不采用——小程序改为账号密码 + 手机/邮箱 OTP（B2–B4 已落地），App 与小程序的管理员账号在 K7c 后
> 经 OTP + MFA 获得 admin realm（细则见 §9 第 2 条与 K7 计划）。

## 2. 目标架构

### 2.1 请求链路

```text
Client (admin-web / admin-desktop / miniapp / mobile-app)
  → 现有 Guard Chain（顺序不变）
      IP → Security → Device → Risk(pre) → CAP(pre) → JWT → Risk(post) → CAP(post)
      → MFA → Sign → Lock → Throttler
  → JwtAccessGuard
      ├─ 验签（HS256 + kid 双密钥窗口）
      ├─ 校验会话存在性（Redis）
      ├─ 校验 realm / clientType 与会话记录一致
      └─ 校验 authzVersion（Redis，O(1)）
  → PermissionGuard → AuthorizationService (PDP)
      ├─ AuthorizationProvider（默认 RBAC：roles → permissions）
      ├─ PermissionMatcher（精确 + 授予侧通配符 + and/or + orRole）
      └─ 覆盖门禁（无元数据 = 默认拒绝；豁免需登记）
  → DataScope（仅 admin realm）→ PG RLS
  → Handler
```

**关键约束**：不新增全局 `APP_GUARD`。realm/clientType/authzVersion 的校验放进现有
`JwtAccessGuard` / `JwtAccessStrategy`，避免改动黄金守卫序列与
`apps/server/apps/api/test/architecture/guard-order.drift.spec.ts`。若确需新增全局 guard，
必须同批更新 drift spec 并说明理由。

### 2.2 模块落点

| 模块                  | 职责                                                | 落点建议                                                |
| --------------------- | --------------------------------------------------- | ------------------------------------------------------- |
| RealmRegistry         | realm 枚举、允许的 clientType、登录入口绑定         | `libs/auth/src/modules/`（新 shared service）           |
| ClientPolicy          | 每 realm × clientType 的并发/共享/绝对 TTL/安全档位 | `libs/auth` + PG 表 `auth_client_policy`                |
| TokenService          | AT/RT claims、`kid` 轮换                            | 现有 `libs/token/src/token.service.ts`                  |
| SessionStore          | 会话读写、终端索引、按 sid 踢                       | 现有 `libs/auth/src/modules/session/session.service.ts` |
| RefreshTokenStore     | RT 行、`session_id`、重用检测                       | 现有 `libs/auth/src/modules/refresh/`                   |
| KickoutService        | reject / replace / kick / disable                   | 现有 `libs/auth/src/modules/signout/` + 新 service      |
| StepUpService         | 敏感操作一次性授权                                  | 现有 `libs/guards/src/guards/sensitive.guard.ts` 抽象   |
| AuthorizationProvider | roles / permissions / dataScope 端口                | `libs/guards` 或新 `libs/authz`（按依赖方向定）         |
| PermissionMatcher     | 通配符 + AND/OR + orRole                            | 与 Provider 同模块，纯函数 + 单测                       |
| RouteCoverage         | 非公开 handler 权限元数据扫描                       | `apps/api/test/architecture/` drift spec                |

> 模块落点最终按 `apps/server/AGENTS.md` 的六层依赖方向与 ADR 0022 决定；`libs/authz` 是否新建，
> 以「消费方 ≥ 2 且不引入反向依赖」为判据，不为「看起来整齐」建库。

### 2.3 三维身份模型

| 维度         | 取值                                                     | 进入哪里                                               | 作用                         |
| ------------ | -------------------------------------------------------- | ------------------------------------------------------ | ---------------------------- |
| `realm`      | `admin` / `app`                                          | 登录入参、AT/RT claims、用户/角色/菜单、权限缓存、审计 | 账号域与权限域隔离           |
| `clientType` | `admin-web` / `admin-desktop` / `miniapp` / `mobile-app` | 登录入参、AT/RT claims、RT 行、client policy、审计     | 端级策略、传输方式、踢人范围 |
| `deviceId`   | 服务端签发 `d1_...`                                      | Cookie/header、会话、`sys_device`/`sys_user_device`    | 物理设备/安装实例            |

**规则**：

1. 先按「账号表/权限模型」定 `realm`，再按「客户端形态」定 `clientType`；不要用 clientType 代替 realm。
2. 同一账号跨端共享的是「账号/角色/权限」，不是「会话」；会话按 clientType + deviceId 隔离。
3. `deviceId` 只用于设备维度，不作为用户 id 或 token。
4. 跨端混用 token（AT 的 `ct` 与会话记录/端点声明不符）一律拒绝，错误码单独定义。

## 3. 批次

### 3.1 P0 · 安全止血（1-2 周，可立即开始）

| ID   | 工作项               | 做法                                                                                                                                                                                                   | 验收                                                                            |
| ---- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| P0-1 | 修 MFA 绕过          | `/auth/mfa/verify` 改为必须携带「第二因子证明」或「TOTP/WebAuthn 成功后签发的短时一次性 ticket」；只校验已启用类型不再放行；`trusted=false` 不写设备信任；verified 缓存 TTL 绑会话/AT，不再等于 RT TTL | 只拿第一因子 AT 调用必须失败；TOTP/WebAuthn 成功后可换新 AT/RT；回归用例覆盖    |
| P0-2 | 撤销版本             | AT 增加 `av`（authzVersion）；Redis `AUTH:USER:VERSION:<userId>`；角色变更、用户禁用/软删、改密、全端登出时 INCR；JWT 校验时比对；root/visitor 判定改为 live membership                                | 角色移除/禁用后旧 AT 下一次请求即失败；root 短路不再读快照                      |
| P0-3 | 授权覆盖门禁         | 新增 drift spec：扫描所有 controller handler，非 `@Public`/豁免项必须有权限元数据；建立豁免登记表（owner + reason + 到期日）；修 `/auth/keys` 等已发现缺口                                             | 新增漏挂权限的 controller 直接红；现有缺口清零或有登记                          |
| P0-4 | RT/session 一致性    | `auth_refresh_token` 增加 `session_id`（新行必填，旧行可空）；撤销 RT 时同步删会话；同设备 40109 不留孤儿 session；refresh 时从 RT JWT 的 `sid` 回填 `session_id`                                      | 清 session 与清 RT 不再出现「一边有一边无」；孤儿 session 单测覆盖              |
| P0-5 | 角色顺序与 live 判定 | `findByIds` 显式按 junction 顺序排序；`roleNames[0]` 不再依赖 DB 返回顺序；root/visitor 用实时角色集合                                                                                                 | 多角色顺序稳定；root 移除后立即失去短路                                         |
| P0-6 | 回归与监控           | MFA 绕过、撤销窗口、覆盖门禁三类用例进 CI；加 `authzVersion` 命中率/失败率指标                                                                                                                         | CI 红即阻断；指标可观测                                                         |
| P0-7 | OTP 验证码安全闭环   | 移除验证码日志；验码加尝试次数/锁定；改为原子 get-and-delete；`removeVerifyCode` 覆盖 user 维度；验证码绑定 purpose/scene；欢迎短信实现或显式下线                                                      | 日志中不再出现验证码；暴力尝试被限；同一码只能成功一次；绑定/敏感操作码用后即删 |

**P0 不做**：不改表结构（除 P0-4 的 `session_id` 可空列）、不改端侧协议、不引入新组件。

#### 3.1.1 P0 落地进度（2026-12-10 实测）

| ID       | 状态 | 落地要点（以代码为准）                                                                                                                                                                                                                                                                                                                                                                                    |
| -------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P0-1     | 完成 | `/auth/mfa/verify` 先原子消费 `AUTH:MFA:TICKET:<userId>:<deviceId>:<sessionId>`（120s，`GETDEL`）；无 ticket → 40115。**ticket 只由首次开启 MFA 的 bind/register 签发**；已配置账号的 generate/bind/unbind/register 必须先有既有因子证明（`AUTH:MFA:VERIFIED` 或 trusted 设备），否则 40115（P0-A 复审修复）。`trusted=false` 不写设备信任；verified 缓存 TTL=AT，刷新不 touch。                          |
| P0-2     | 完成 | AT 增加 `av`；Redis `AUTH:USER:VERSION` + 实时快照（P2-3 后合并为 `AUTH:USER:AUTHZ:<userId>:<av>`）；JWT/WS 比对版本并用快照覆盖 `request.user`，**快照 av 必须等于 AT av**（防旧快照覆盖新 AT）；refresh/登录都「读版本→读角色→复读版本」，不一致 40120。失效点：用户 roles/status/roleMode、软删、角色 menus/status/roleName、改密/清密/register、全端登出；INCR 在提交前（失败即回滚，不 fail-open）。 |
| P0-3     | 完成 | 覆盖门禁扩到 `apps/api/src` + `libs/*/src` 全部 controller（含 `@Sse`/`@All`）；豁免表 owner/reason/expiresAt，悬空/过期/重复/「已授权或公开却仍登记」都红；新增「@Controller 未被解析」自检；`/auth/keys` 改 root/developer 角色限制。                                                                                                                                                                   |
| P0-4     | 完成 | 迁移 `1793430000000-RefreshTokenSessionId.ts`（可空 `session_id` + `idx_rt_session`，本地 up/down/重复 up 已验证）；新行/轮换写 `session_id`，refresh 校验并回填（uuid 归一化）；撤 RT 在 after-commit 同步删会话；40109 补偿删除 session 且不掩盖原错误。                                                                                                                                                |
| P0-5     | 完成 | `findByIds` 按入参顺序；`populatedRolesList` 显式 `ORDER BY user_role.role_id`；COMBINE root 短路改 `includes`；roles guard 单角色 SWITCH 只看 `currentRoleName`；停用角色不进 AT 快照。                                                                                                                                                                                                                  |
| P0-6     | 完成 | CI 单测：MFA 绕过/撤销窗口/覆盖门禁/update-safe-role（含大小写归一）；真实 Redis/PG 集成用例：`take` 一次性、5 次锁定、ticket 换 sid/device 失败、`findByIds` 顺序。指标：`getMetricsSnapshot()` + `[AuthzMetrics]` 日志。                                                                                                                                                                                |
| P0-7     | 完成 | 验证码不进日志；邮件原子消费 + 5 次锁定；短信一次性 BizId + 同计数（锁定同时清 visitor/user bizId）；purpose 绑定；`removeVerifyCode` 覆盖 visitor+user；欢迎短信显式下线。                                                                                                                                                                                                                               |
| AUTHZ-07 | 完成 | create/update 的 safe role 判据下沉 service，UUID 去连字符 + 小写归一（P0-B：大写 UUID 不能绕过）；update 同时拒绝 safe role 名称；单测覆盖大小写。                                                                                                                                                                                                                                                       |

**实测（2026-12-11）**：`pnpm -C apps/server test` 156 files / 1225 tests 全绿；
`pnpm -C apps/server test:integration` 77 files / 762 passed / 1 skipped 全绿
（含 `authz-p0.api-spec` 的 P0-A 首次开启闭环、已有 MFA 旁路拒绝、真实 Redis/PG 用例）。

**与审查建议的偏差（已核实，不阻塞验收）**：

1. `AUTH:MFA:VERIFIED` 仍按 `<userId>:<deviceId>` 分键（未把 sid 放进键）：P0-1 的验收口径是
   「TTL 绑 AT、不再等于 RT」，设备维度 + 短 TTL 已满足；sid 维度留到 P1 会话管理一起做。
2. `/auth/keys` 采用 root/developer 角色限制而不是新增权限点：权限码必须被真实装饰器锚定，
   新增 `auth:keys:read` 会让 developer 在无菜单行时反而不可用；角色限制已覆盖 AUTHZ-11。
3. `GET /system/dict/type/s` 登记为设计豁免而非挂 `DICT.TYPE.READ`：它是登录态前端的公共
   参考数据通道，原测试明确要求非 root 可用（P2-20）。
4. 40120 是新增码：admin 拦截器已按 40101 同路径刷新；小程序端目前只识别 40101
   （其登录/刷新链在 AUTHZ-03 未开通前不会走到该码），P1-4 一并接。
5. MFA 凭据变更策略以「启用中的因子行数 > 0」判定已配置，**不把裸 `mfa_setup=true`
   当已配置**：该列是派生标志，脏数据（true 但零因子）若也要求证明会把用户锁死在
   「无因子可证明」的死胡同；真实攻击面是已存在可被替换的因子。
6. 覆盖门禁的 `libs` 扫描命中了 `AppSettingController.getPrivateSettings`（登录态前端
   功能开关）—— 登记为设计豁免，而不是新造一个无法被菜单授予的权限码。
7. visitor 的「全菜单」特例已删除（`menu.shared.getCorePermissions` 只有 root 读全量
   菜单）；visitor 走 role_menu 显式授予项。AUTHZ-06 攻击链 A 在应用层关闭。
8. 角色更新同时保护 root/developer（id 归一比较 + 名称），create 早已拦两者；
   developer 改名/改菜单/停用路径关闭。
9. JWT/WS 撤销后的**已建立**连接不会被主动断开（只拦新握手）；列入已知限制，P1-5
   会话管理/socket 踢人一起做。
10. `getUserDeviceTrusted` 在 refresh 路径仍未透传 `em`（既有实现）；不影响 P0 判据，
    P2 顺手收口。
11. `AUTH:MFA:VERIFIED` 键仍不含 sid（见偏差 1）；`take`/attempts 已有真实 Redis 用例，
    但门禁仍在 integration 套件而非 CI 单测（CI 无 Redis）。
12. 覆盖门禁的 glob 自检只校验「@Controller 文件能被解析」，不校验 Nest 运行时注册
    清单（后者需要启动应用；drift spec 保持零装载）。

### 3.2 P1 · 多端内核（2-3 周，依赖 D1/D2/D3/D5）

| ID    | 工作项                  | 做法                                                                                                                                                           | 验收                                                      |
| ----- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| P1-1  | realm 落地              | `sys_user.realm`、`sys_role.realm`、`sys_menu.realm`（或 app 权限码载体）；现有行回填 `admin`；角色唯一约束改 `(realm, role_name)`；登录入口绑定 realm         | admin 现有行为零回归；app realm 用户不会进入 admin 角色轴 |
| P1-2  | clientType 落地         | `clientType` 进登录入参、AT/RT claims、RT 行、client policy、审计；JWT 校验与会话记录一致；端点可声明允许的 clientType                                         | 四端 token 不可混用；审计可按端筛选                       |
| P1-3  | client policy           | 新表 `auth_client_policy`：并发/共享/最大会话/新登录策略/替换范围/绝对 TTL/安全档位；按 realm × clientType 读取                                                | 改配置即可切换「拒绝/替换/共享」；无需发版                |
| P1-4  | RT 交付通道             | Web/桌面保留 HttpOnly `RT_JTI` cookie；App/小程序走 body 或 `X-Refresh-Token`；端侧安全存储；刷新/登出同一套轮换                                               | 非浏览器端可刷新、可登出；cookie 丢失不再锁死             |
| P1-5  | 会话管理                | `GET /auth/sessions`、`DELETE /auth/sessions/:sid`、`POST /auth/sessions/revoke-all`；按 realm/clientType/device 过滤；socket 通知                             | 用户/管理员可列出并踢掉指定会话                           |
| P1-6  | 绝对上限与重用检测      | RT 行加 `absolute_expires_at`；旧 jti 重放 → 撤销该设备全部会话并发事件；指标                                                                                  | 被盗 RT 不能无限续期；重用有告警                          |
| P1-7  | 安全档位                | 按 clientType 声明是否需要 Device/Sign/CAP/MFA；首方原生端用设备证明 + 简化签名，不降级为无签名。**admin-web/desktop 已完成；原生端 deviceId 统一读取随 P1-8** | 小程序/App 可接入，但不绕过既有安全语义                   |
| P1-8  | 端侧登录                | 小程序：微信一键 + 手机号 + OTP（按 D2）；App：OPAQUE 原生模块或 OTP；桌面：复用 admin 流程 + `admin-desktop`                                                  | 每端登录 → 刷新 → 权限闭环通过                            |
| P1-9  | OPAQUE / OTP 收口       | 明确匿名注册与忘记密码路线；补 OTP 发送前的注册校验；register 端点补 contract 常量；忘记密码走 OTP/邮件重置 + 强制下线                                         | 未登录可注册；忘记口令可自助恢复；旧会话被撤销            |
| P1-10 | Google FedCM 补全或下线 | 补同邮箱复用 + `user_identity` / `user_oauth` 绑定，移除 `defaultClosed`；若不做则删除端点/配置，避免半成品                                                    | 同一 Google 账号重复登录复用同一用户；或功能彻底下线      |

#### 3.2.1 P1 落地进度（2026-12-11 实测）

| ID    | 状态                       | 落地要点（以代码为准）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| P1-1  | 完成                       | 迁移 `1793440000000-MultiClientKernel`：`sys_user` / `sys_role` / `sys_menu` 加 `realm`（NOT NULL DEFAULT `admin`，存量行回填）；`uq_role_name` → `uq_sys_role_realm_name (realm, role_name)`。用户角色轴按 `user.realm` 过滤（`populatedRolesList`），权限菜单按 realm 过滤（含 root 全量短路）。登录入口由 `clientType` 推导 realm：admin-web/admin-desktop → admin，miniapp/mobile-app → app。                                                                                                                                                                                                                                                                                                                                                                                    |
| P1-2  | 完成                       | `clientType` 进登录入参（header `x-client-type` / body.clientType / query，默认 admin-web）、AT claims（`realm`/`ct`）、RT 行（`client_type`/`realm`）、Redis 会话记录、登录审计（`sys_log_auth.client_type/realm`）。RT JWT 自 179346 起只含 `jti`/`sid`（端/域以行为权威）；JWT strategy 比对 AT claims × 会话记录，refresh 链比对请求声明 × RT 行。新增 40121 `AUTH_CLIENT_MISMATCH` / 40122 `AUTH_CLIENT_NOT_ALLOWED`。                                                                                                                                                                                                                                                                                                                                                          |
| P1-3  | 完成                       | 表 `auth_client_policy`（P1 时每 `client_type` 一行，179346 后 `client_type` 单列唯一、realm 由映射推导；**K7b / 179355 已恢复为 `(realm, client_type)` 组合键**；含 `allow_concurrent` / `share_token` / `max_sessions` / `on_new_login` / `replace_scope` / `absolute_ttl_seconds` / require_device·sign·cap·mfa）。`AuthClientPolicyService` 读取顺序：进程内缓存（60s）→ DB 行 → 内置默认 + env（`AUTH_CLIENT_MAX_SESSIONS` / `AUTH_CLIENT_ON_NEW_LOGIN` / `AUTH_CLIENT_REPLACE_SCOPE`）；表缺失或查询失败不阻断登录。                                                                                                                                                                                                                                                           |
| P1-4  | 完成                       | RT 通道：cookie `RT_JTI`（Web/桌面壳）→ `x-refresh-token` header → body.refreshToken，三者共用同一套轮换/撤销。非浏览器端登录/刷新响应体额外返回 `refreshToken`（jti）与 `clientType`；deviceId 同样支持 cookie → `x-device-id` header（DeviceGuard / JWT strategy / 设备装饰器同口径）。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| P1-5  | 完成                       | `GET /auth/sessions`（按 realm/clientType/deviceId 过滤，`current` 标记本次 AT 会话）、`DELETE /auth/sessions/:sid`（按 uuid/hex 两态归一命中，撤 RT 行 + 删会话键）、`POST /auth/sessions/revoke-all`（`keepCurrent` 保留当前会话）。踢人后旧 AT 下一次请求即 40101；socket 主动断开已由 `AUTH_SESSION_REVOKED` / `AUTH_AUTHZ_VERSION_BUMPED` 事件驱动（进程内，单实例部署）。                                                                                                                                                                                                                                                                                                                                                                                                      |
| P1-6  | 完成                       | RT 行 `absolute_expires_at`：登录按策略/D5 写入（admin 7 天、app 30 天），轮换只续滑动 TTL、不重置绝对上限；到点 → 40123 + 撤销该设备 RT/会话。旧 jti（`revoked` 且 reason=`rotate`）在宽限期（`AUTH_RT_REUSE_GRACE_SECONDS`，默认 10s）外重放 → 撤销该设备全部会话 + `[AuthMetrics] rt_reuse_detected` + 40124；宽限期内仍按并发竞争 40102。                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| P1-7  | admin 完成                 | 策略表四个档位（`require_device` / `require_sign` / `require_cap` / `require_mfa`）在**现有 Guard 链内**消费：Device / Sign / CAP / MFA 守卫按 `AuthClientPolicyService` 的端级行决定是否执行，admin-web / admin-desktop 完成。已登录请求的 clientType 取 AT `ct`（服务端签发，权威），未登录一律默认 admin-web（忽略自报，fail-closed）；策略读失败按默认档位执行。**未新增全局 APP_GUARD、未改黄金顺序**。单测见 `client-security-profile.spec.ts`。**认证层设备来源已门控**：JWT/WS/心跳按 AT `ct` 只允许浏览器端用签名 `DEVICE_ID` cookie，`x-device-id` 仅非浏览器端（见 §3.2.8）。**原生端部分完成**：Device / Sign / MFA / Risk 已走统一 helper；CAP / Lock 仍只认 `DEVICE_ID` cookie；不得用 `SignFree` 降级。                                                               |
| P1-8  | 后端就绪 → 已被 B2–B4 接续 | 非浏览器端 RT 通道（body / `X-Refresh-Token` / `x-device-id`）已可用；app realm 登录已由后续批次落地：B2 OTP、B3 小程序 UI、B4 账号密码（自动化；真机 / runtime 证据待补）。**OTP 入口已放行 `miniapp` / `mobile-app`**；OPAQUE 仍只服务 admin 浏览器 / 桌面壳。app realm 自助注册的默认角色 `app-user` 与 40137 账号域边界见 B2–B4 计划。                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| P1-9  | 完成                       | **再认证前置**：`/auth/opaque/user/reauth/{start,finish}`（旧口令 OPAQUE 交换，`scope=reauth`，不签发 token）+ `/reauth/otp/{send,verify}`（发往本人已验证登录身份）签发一次性 300s ticket；`register/{start,finish}`、`change-password/{start,finish}` 四个端点全部要求 ticket（start 只验、finish GETDEL 原子消费）。**忘记口令**：`/auth/opaque/user/password/forget/{send,start,finish}` 匿名三步（发送前校验账号存在/状态，未知/停用静默 no-op；验码 → OPAQUE registrationResponse + 一次性 600s resetToken → 写口令 + 全端下线 + authzVersion INCR）。**OTP 发送前注册校验**：未知 identifier 且 `newUserSignup=false` → 静默不发码。**contract**：补 `OPAQUE_USER_REGISTER_*` / `REAUTH_*` / `PASSWORD_FORGET_*` 九条常量。欢迎短信维持 P0-7 的**显式下线**（无阿里云模板）。 |
| P1-10 | 完成                       | **选择「补全」而非下线**（前端入口/设置/env 已存在，补全收益大于删除面）。`AuthGoogleService` 对齐 gitee/github 的三段式（已绑定 → 同邮箱复用 → 按 `newUserSignup` 建号），并写 `user_identity(emailAddress/login, verified=true)` + `sys_user_oauth(provider=google-one-tap, provider_id=sub)`；移除 `defaultClosed`；strategy 改用 jose `createRemoteJWKSet`（动态 JWKS，删除编译期快照 `google-jwk.ts` / public JSON），强校验 `email_verified === true`，日志只留 sub 摘要。                                                                                                                                                                                                                                                                                                     |

**开关默认值（历史口径）**：计划写作时 `AUTH_REALM_ENFORCE=false`、`AUTH_CLIENT_ENFORCE=false`
（观察模式）；**K6 已删除这两个开关**，身份一致性始终 enforce，现由 `AUTH_ADMISSION_MODE` 统一
控制准入。端点白名单（如 OPAQUE 口令登录只允许 admin-web/admin-desktop）不受观察开关影响，
声明外一律 40122。

**与计划的偏差（已核实）**：

1. RT reuse detection 使用**宽限期**区分并发竞争与真实重放：宽限期内（默认 10s）保持 40102，
   避免多标签页/并发刷新把用户自己踢下线；宽限外才 40124 + 撤销该设备会话。计划原文未规定
   宽限，这里取可用性与安全的折中，env 可调。
2. `on_new_login=allow` 的语义是「跨设备并存」：同设备仍只有一条现役 RT 行（DB 部分唯一索引
   `uq_rt_active_device_user`），新登录会替换本设备旧会话。`replace` 的 `same_client` /
   `all_clients` 范围按 RT 行 `client_type` 判定。
3. 绝对过期与 reuse 的撤销原因复用既有 `versionUpgrade` / `userKickOther`（RT 行
   `revoke_reason` 的 CHECK 是 InitSchema 静态值集，新增枚举值会撞
   `dto-entity.drift.spec` 的三方守卫）；语义由 `[AuthMetrics]` 日志与错误码区分。
4. 会话管理的「主动 socket 断开」已落地：`AuthSessionService.revokeSession` 发
   `AUTH_SESSION_REVOKED`、`AuthzCache.bumpVersion` 发 `AUTH_AUTHZ_VERSION_BUMPED`，
   `socket.service` 按 userId/deviceId/sid 断开已建立连接。事件是进程内 EventEmitter，
   跨实例广播不在当前单实例部署口径内。
5. app realm 的默认角色/权限码载体未定义：`createForAuthUser` 只给 admin realm 挂 visitor
   兜底角色；app realm 自助注册在建号前受控拒绝（40108），不留半成品会话。P1-8 定义
   app 角色轴时一并补。
6. `sys_log_auth` 的 `client_type` / `realm` 为迁移新增列；`recordAuth` 旁路写对非法
   clientType 归一为 admin-web（审计不反向影响登录语义）。

#### 3.2.2 第二轮安全 / 架构复审修复（2026-12-11）

| 级别 | 项                                  | 状态   | 落地要点                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ---- | ----------------------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P0   | TOTP 停用绕过                       | 已修   | `PUT /system/user/mfa/totp/status` 走 `SysUserMfaPolicyService.assertCanManageFactors`：已配置账号（含 root）无 verified/trusted 时 `status=false` → 40115，因子保持启用。API 用例 `P0-A rejects-disable-with-first-factor-only`。                                                                                                                                                                                                                                                  |
| P0   | 登录 av 竞态                        | 已修   | `getAccessTokenPayloadWhenUserExisted` / 自动注册 payload 在**角色组装之前**读 `av` 并随 payload 返回；`generateAuthTokens` 签 AT 前复读比较（不一致 40120 + 删会话），签后再复读一次。用例：`p0 av race`（payload.av=1 / 当前=2 → 40120）、`av 读取顺序`（version → roles → trusted → token）。                                                                                                                                                                                    |
| P1   | 非浏览器 MFA 轮换                   | 已修   | `/auth/mfa/verify`、`/system/user/mfa/totp/verify`、`/webauthn/authenticate/verify` 轮换后按 OTP/refresh 同形返回 `refreshToken`（jti）+ `clientType`；`authz-p0` 的 `P1-2 native-mfa-rotation` 覆盖 miniapp 声明 + `X-Refresh-Token` + body 双通道刷新。                                                                                                                                                                                                                           |
| P1   | clientType 自报规避 policy          | 已修   | `AuthClientPolicyService` 增加同 realm 地板（**只作用于未配置端**）：已配置行的 `max_sessions`/`absolute_ttl_seconds` 取最小、`on_new_login` 取最严、`require_*` 取或；已配置端保留自身档位（`require_cap=false` / 自有 maxSessions / `absolute_ttl_seconds=null` 的 env 兜底均不被改写），`replace_scope`/`share_token` 不参与地板。OTP 入口收窄为 admin-web/admin-desktop，白名单前移到 OTP/OPAQUE strategy（验码/启动校验之前）。用例：`自报未配置端不能绕过同 realm 最严策略`。 |
| P1   | admin 未接 40121-40124              | 已修   | 拦截器统一 `Signout(false)` + 登录页；判定抽到 `@walnut/client` 的 `isTerminalAuthErrorCode`（40123 专项回归 + 40124 独立提示）。                                                                                                                                                                                                                                                                                                                                                   |
| P1   | RT 唯一索引                         | 已修   | 迁移 `1793450000000-MultiClientRtUnique`：`uq_rt_active_device_user (user_id, device_id, client_type)`；`isCurrentUserInThisDeviceHasSignIn` 加 clientType；signout / 按 sid 踢只撤该端 RT + 只删该 sid 会话键。用例：`同设备跨端`（HTTP 全链）、`revokeSessionBySid`/`revokeAll` 单测。                                                                                                                                                                                            |
| P1   | switchRole/switchRoleMode fail-open | 已修   | 先 `bumpVersion` 再写库；bump 失败即 5xx 且不写。用例：`bump 成功后才写`、`bump 失败不写库`（两方法）。                                                                                                                                                                                                                                                                                                                                                                             |
| P1   | refresh 不复查 policy.status        | 已修   | `getNewAccessToken` 读 `(realm, rowClientType)` 策略，`status=false` → 40122；legacy `absolute_expires_at=NULL` 轮换时按策略回填。                                                                                                                                                                                                                                                                                                                                                  |
| P1   | applyNewLoginPolicy 无行为测试      | 已修   | 新增 `refresh.policy.spec.ts`：reject 同/异设备、replace same/all_clients、allow 同设备让位、maxSessions 溢出四类。                                                                                                                                                                                                                                                                                                                                                                 |
| P1   | 审计 realm 取错源                   | 已修   | 成功登录优先 `request.user.realm`（AT 权威），匿名/失败才按声明 clientType 推导。                                                                                                                                                                                                                                                                                                                                                                                                   |
| P1   | WS 握手                             | 已修   | 抽出 `validateAccessPayload`（会话/绝对上限/realm·ct/av/实时快照），HTTP strategy 与 WS middleware 共用；WS 设备 id 支持 `x-device-id`。用例：WS 绝对过期拒绝、header device 通过、双缺失拒绝。                                                                                                                                                                                                                                                                                     |
| P2   | `idx_sys_role_realm` 缺失           | 已修   | 并入 1793450000000 建索引。                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| P2   | `idx_rt_client_session` 无使用点    | 已修   | 实体注释移除 + 迁移 drop（减少写放大）。                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| P2   | `ClientTypeHeader` 双真源           | 已修   | `client.ts` 直接引用 `WalnutAdminConstAuthHeaderKeys.CLIENT_TYPE`。                                                                                                                                                                                                                                                                                                                                                                                                                 |
| P2   | `touchAuthSessionTTL` 绝对过期      | 已修   | 删键并抛 40123（不再静默返回）；单测覆盖。                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| P2   | `trusted` 读不带 em                 | 已修   | refresh 链 `getUserDeviceTrusted(..., em)`。                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| P2   | `getCoreMenus` 看 roleNames[0]      | 已修   | root 短路改 `roleNames.includes(ROOT)`；单测 root 不在首位仍全量。                                                                                                                                                                                                                                                                                                                                                                                                                  |
| P2   | `updateRevokedAndReason` 覆盖历史行 | 已修   | 只更新 `revoked=false` 现役行，保留 rotate 行的 reuse 判据。                                                                                                                                                                                                                                                                                                                                                                                                                        |
| P2   | 绝对过期事务内撤销被回滚            | 已修   | `getNewAccessToken` 在事务外预检并撤销，事务内只抛 40123。                                                                                                                                                                                                                                                                                                                                                                                                                          |
| P2   | `keepCurrent` legacy 行             | 已修   | `session_id=NULL` 的 legacy 行在设备一致时保守保留。                                                                                                                                                                                                                                                                                                                                                                                                                                |
| P2   | 注释 / 文档                         | 已修   | JWT 注释 40101→40120；`AppTechCacheCompareAndDelete` 改为实际实现名；`authorization.md` 标注数组 `and` 为 fail-closed。                                                                                                                                                                                                                                                                                                                                                             |
| P2   | safe-role 合法编辑策略              | 已登记 | 现状：`user.crud` 的 create/update 只要 `roles` 入参含 root/developer 即 40000（含「保留原 safe role」），safe 角色只能 seed/DB 维护；不改语义，仅文档写明。                                                                                                                                                                                                                                                                                                                        |
| P2   | DTO `?` / AGENTS 预算               | 已登记 | 不在本轮展开，留下夜。                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

#### 3.2.3 第三轮安全核验回归修复（2026-12-11）

| 级别  | 项                           | 状态                        | 落地要点                                                                                                                                                                                                                                                                                 |
| ----- | ---------------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1-N1 | 同设备 revive 跨端劫持       | 已修（第五轮改为不 revive） | `findByDeviceIdAndUserId` 支持 clientType；第三轮先修成「只 revive 本端历史行」，第五轮（§3.2.5）因「撤销不可逆」删除 revive 分支：登录一律 INSERT 新行，不再复用任何历史 jti。用例：`N1 同设备重登只影响本端`（web 登出→重登后 miniapp 行 jti/client_type/session_id 不变且仍可刷新）。 |
| P1-N2 | 绝对过期撤销范围过大         | 已修                        | `getTokenByJti` 按 `target.clientType` 撤 RT、按 `target.sessionId` 删会话（null 才退化为按设备）。用例：`N2 绝对过期只撤该端`（miniapp 40123、admin-web 仍可刷新）＋ `绝对上限到点 → ...` 单测断言。                                                                                    |
| P1-N3 | OTP 白名单在验码之后         | 已修                        | 白名单前移到 `OtpStrategy.validate` / `AuthOpaqueUserStrategy.validate`（verifyCode / OPAQUE 启动校验之前）。用例：`P1-3 otp-client-gate-before-consume`（miniapp OTP → 40122，无新 sys_user / sys_user_identity）。                                                                     |
| P1-A  | 地板覆盖已配置端             | 已修                        | 地板只作用于 `row === null`；`replace_scope` 不参与地板；已配置端 `absolute_ttl_seconds=null` 保留 null（env 兜底生效）。用例：`已配置端保留自身档位`、`findByRealm 抛错回落到默认`。                                                                                                    |
| P1-B  | admin 40121/40122 只本地登出 | 已修                        | 40121/40122 → `Signout(true)`（服务端撤 RT，避免同设备重登 40109）；40123/40124 保持本地登出。用例：`40121/40122 必须调服务端 signout；40123/40124 只做本地登出`（@walnut/client）。                                                                                                     |

**第二轮验证**：迁移 1793450000000 在独立库 `up → 重复 up → down → up` 通过；
`pnpm -C apps/server test` 163 files / 1285 tests 全绿；`pnpm test:integration` 79 files /
776 passed / 1 skipped 全绿（含同设备跨端、miniapp MFA 轮换全链）；`platform-web/client` 59 tests；
auth API + integration 子集 13 files / 146 tests 全绿。

**迁移与验证（第一轮）**：本地 PG 上独立库验证 `up → 重复 up（幂等）→ down → up` 全部通过；
`pnpm -C apps/server test` 161 files / 1261 tests 全绿；`pnpm test:integration`
79 files / 770 passed / 1 skipped 全绿（含新增 `auth-p1.api-spec` 的会话列表 / 全端登出
HTTP 闭环）；`contract:i18n` / `contract:routes` / `contract:coverage` /
`contract:permissions` / `contract:lint` 全绿。

#### 3.2.4 P1-9 / P1-10 收口（2026-12-11）

| 级别  | 项                                        | 状态         | 落地要点                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----- | ----------------------------------------- | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1-9  | OPAQUE register/change-password 再认证    | 已修         | 新增 `AuthPasswordService`（`libs/auth/src/modules/password/`）：`reauth/{start,finish}` 走 OPAQUE 旧口令交换（`opaque.cache` 新增 `reauth` 命名空间；`verifyLoginProof` 不签发 token），`reauth/otp/{send,verify}` 发往本人**已验证**的登录身份（purpose=`reauth`）。两者签发一次性 ticket（32B 随机，Redis 只存 SHA-256，TTL 300s，start 只验 / finish `take` 原子消费）。四个 register/change-password 端点均要求 `reauthToken`；`register/finish` 与 change-password 一样全端下线（`security-policy` + `updatePass`）。 |
| P1-9  | 忘记口令（匿名 OTP → OPAQUE 重置）        | 已修         | `password/forget/{send,start,finish}`：send 前校验 login identity `verified/status` + `sys_user.status`，未知/停用**静默 no-op**（不可枚举）；start 验码（purpose=`password-reset`）→ `registrationResponse` + 一次性 600s resetToken（只存 SHA-256）+ 回传 `userName`（OPAQUE 客户端 identifiers）；finish 消费票据 → `finishChangePassword` + `security-policy` 全端下线（含 authzVersion INCR）。管理端 UI 登录页「忘记密码」已接真实流程。                                                                              |
| P1-9  | OTP 发送前注册校验 / 欢迎短信 / app realm | 已修         | 登录 OTP `send` 在身份不存在且 `newUserSignup=false` 时静默不发码（保留 throttle 计数）；欢迎短信维持**显式下线**；`getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser` 在 **建号之前**拒绝 app realm（40108），不再生成零角色半可用会话（P1-8 定义 app 角色轴后替换为授予）。                                                                                                                                                                                                                                        |
| P1-10 | Google FedCM                              | 已修（补全） | 设备上下文取 `x-device-id`；`validateGoogle(sub, email, ...)`：已绑定 → 同 sub 复用；未绑定但邮箱身份存在 → **复用该用户并补绑**（Google 已校验收紧 `email_verified===true`）；都无 → 按 `app.auth.google.newUserSignup` 建号并写 verified 邮箱 identity + `sys_user_oauth`；移除 `defaultClosed`；jose `createRemoteJWKSet` 取代编译期 JWKS 快照（删除 `google-jwk.ts` / public JSON / 双源漂移 spec）；strategy 只记录 `sub` 的 SHA-256 前 12 位（email/name/picture 不再进日志）。                                       |

**P1-9 / P1-10 偏差与登记（已核实）**：

1. **没有开放 OPAQUE 匿名注册**：`register/*` 仍是「已登录用户补挂/替换口令」，
   匿名注册通道保持 OTP（D2）。P1-9 的「未登录可注册」由 OTP 链兑现，而不是新增
   匿名 OPAQUE 建号端点。
2. **ticket 与设备绑定**：reauth ticket 键含 `userId + deviceId`，TTL 300s；同票
   并发只有一方能消费（GETDEL）。**没有**做「票据绑定 sid」——改密后全端下线，
   sid 维度不再有额外收益。
3. **忘记口令的 `start` 不在发送限流器里**：`send` 走 OTP 动态 throttle；`start`
   的猜码由验证码缓存自带的 5 次失败锁定兜底（P0-7 的原子消费），不再叠加第二套
   限流。
4. **Google 的同邮箱复用是刻意差异**：gitee/github 在邮箱已被占用时拒绝
   （`emailAlreadyBound`）；Google 在 `email_verified` 成立时复用既有用户并补绑，
   避免「同一邮箱两个本地账号」。若产品改为邀请制，只需把该分支改回拒绝。
5. **旧绑定数据无需迁移**：`sys_user_oauth.provider` 的 CHECK 早已包含
   `google-one-tap`；本次只补写入点，不新增列/表。回退（若将来决定下线）只需删除
   端点与前端入口，已写入的绑定行可保留（不参与其他登录通道）。
6. **`AUTH:USER:VERSION` 双 INCR**：改密/重置路径的 `finishChangePassword` 与
   `signout(security-policy)` 各 bump 一次，幂等递增无副作用（只多拒一次旧 AT）。

**第四轮验证**：`auth-password.service.spec.ts`（11）、`otp.service.send.spec.ts`（3）、
`user.shared.authz.spec.ts`（6，含 app realm 闸）、`risk.sensitivity.spec.ts`（13）全绿；
API：`password-forget.api-spec.ts`（4，真实 HTTP + OPAQUE）、`opaque-admin.api-spec.ts`
（8，含无票/伪票拒绝与 register 全端下线）、`otp.api-spec.ts`（6）全绿；集成：
`auth.login-chain.pg.int-spec.ts` 39 tests 全绿（含 Google 新账号 / 重复登录 / 同邮箱
复用 / 注册关闭四条）。`contract:routes` 208 路由 / 150 常量全量对齐；`openapi:export`
240 schemas 重导出，`@walnut/api-types` 同步生成；admin `vue-tsc` 通过。

#### 3.2.5 第五轮：RT / 令牌复审修复（2026-12-11）

> 触发：多路只读审计确认的 RT 交付、日志、撤销与 realm 强制问题。**不动 179346 迁移 /
> `auth_client_policy` schema，不新增表**；真实端客户端接入仍属 P1-8。

| 级别 | 项                                | 状态 | 落地要点                                                                                                                                                                                                                                                                         |
| ---- | --------------------------------- | ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P0   | 浏览器自报端类型取 RT jti         | 已修 | `getNewAccessToken` 返回 RT 行 `client_type`；refresh / mfa / totp / webauthn / OTP 登录统一走 `shouldExposeRefreshTokenInBody(rtRowClientType)`，浏览器 / 桌面壳一律不回 body（声明 miniapp 也不回）。用例：`P0-C：浏览器自报 miniapp`、`shouldExposeRefreshTokenInBody` 单测。 |
| P1   | jti / deviceId 进 info 日志       | 已修 | 登录 `Refresh Token JTI created`、设备绑定与 refresh 异常 / reuse 日志全部改 `digestLogIdentifier` 摘要；补「logger 输出不含 jti 原文」单测（shared / refresh 两处）。                                                                                                           |
| P1   | 登录 revive 已撤销旧 jti          | 已修 | `generateRefreshToken` 删除 revive 分支：无现役行时一律生成新 jti / INSERT 新行；signout / kick / 改密后同设备重登旧 jti 不复活。用例：`已撤销历史行不复活` 单测 + `signout 后同设备重登` API。                                                                                  |
| P1   | heartbeat 接受已撤销 AT           | 已修 | `POST /app/monitor/user/state` 的已登录声明复用 `validateAccessPayload`（会话存在 / 绝对上限 / av / realm·ct），撤销后的 AT 返回 401 而非降级匿名。用例：controller 单测 + API `撤销后的 AT 心跳 → 40101`。                                                                      |
| P1   | `AUTH_REALM_ENFORCE` 只在登录入口 | 已修 | `validateAccessPayload`（HTTP / WS）与 `getNewAccessToken` 增加 `getRealmByClientType(ct) === 会话/RT 行 realm` 判据（受开关控制）；强制模式下观察期跨域旧会话不能继续用旧 AT / 续 RT。用例：strategy 与 refresh 各覆盖观察 / 强制两态。                                         |

**边界与未做**：

- 未改 179346 迁移与 `auth_client_policy` 表结构；未新增表 / 列。
- 未改真实端客户端（admin / desktop / miniapp 的 `x-client-type` 接线）—— 仍属 P1-8。
- `AUTH_REALM_ENFORCE` / `AUTH_CLIENT_ENFORCE` 默认值未改（仍为观察模式）；需要追溯清理时
  打开 `AUTH_REALM_ENFORCE` 即可让跨域旧会话 40121（无需额外 bump / 删会话脚本）。

#### 3.2.6 默认配置收口：P0-A / P0-B（2026-12-11 审计后）

> 触发：独立审计确认的两条默认配置 P0 —— `defaultRole` 可提权到 root；匿名 OTP 注册 +
> visitor 只读暴露设备隐私。**不改数据表结构、不改 visitor「全页面可见 + 只读」语义本身**。

| 项                 | 落地                                                                                                                                                                                               | 计划偏差 / 边界                                                                           |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| defaultRole 写通道 | `AppSettingService.create/update` 与 `updateAppSettingByKey` 写 `app.functional.role` 前解析 `setting_value`：safe role id（UUID 归一）、root/developer 名、停用、跨 realm 一律拒绝（40000/40099） | 这是一条**新增的设置值域校验**，计划只写了「safe role 写路径校验」；不改 `app_setting` 表 |
| 用户赋值点         | `SysUserCrudService.create` 在 roles 缺省回落 defaultRole **之后**再校验；`createForAuthUser` / `SysUserRepositoryService.createUser` 再拦一次                                                     | 回归：脏 defaultRole=root 的 OTP / Google 注册拒绝，且不产出 user/identity/junction       |
| 默认注册           | seed 五个通道（email/phone/github/gitee/google）`newUserSignup` 统一 `"0"`；`authEnable` 不变；Google 补字段                                                                                       | 与「P1-9 只补发送前校验」的偏差：默认从「开」改为「关」，建号需显式开启或管理端创建       |
| 布尔解析           | OTP 三开关与 OAuth/Google 的 `newUserSignup` 走 `toSettingBoolean`（仅 `1`/`"1"`/`true` 真）                                                                                                       | 修正字符串 `"0"` 在 `!!value` / `=== 0` 两条链路上的相反语义                              |
| visitor 设备读     | 只读后缀移除 `getCurrentUser` / `getHistoryUsers`；设备 list / current-active-user / history-users 挂 root/developer/admin 角色策略 + `VisitorDeny`                                                | 只收窄敏感读端点，页面可见性不变；visitor-only 40105                                      |

#### 3.2.7 高角色目标保护与缓存失效时序：P1-2 / P1-3（2026-12-11 审计后）

> 触发：独立审计 P1-2（非 root ALL 管理员可重置 root 口令/锁屏）与 P1-3（权限缓存
> 提交前 bump 的并发窗口）。**不改表结构、不改 Provider 真源、不改 visitor 语义。**

| 项                     | 落地                                                                                                                                                                                                                                                                 | 计划偏差 / 边界                                                                                                         |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| 目标保护判据           | `DataScopeService.assertTargetUserProtected(actor, target)`：目标绑定 root/developer（不筛 status）或 id 命中 safe user id → 仅**当前 realm 内启用 root 角色**的操作者可通过；非 root 一律 40105。`assertUserInScope` 先做目标保护再做部门天花板，ALL 不再是万能放行 | 这是对 P2-4「受限管理员不能越出部门天花板」的补充：部门天花板内也不得操作高角色目标；`actor === target` 自操作保留      |
| 接线                   | `AuthOpaqueAdminService`（改密 start/finish、清密）与 `user_lock.controller`（锁屏重置）经 `assertUserInScope`；`SysUserCrudService.update`（roles/status/roleMode/userName/deptId）经 `WALNUT_ADMIN_IDENTITY_TARGET_USER_GUARD` 端口调用同一实现                    | 不在各 controller 复制目标角色查询；identity 不反向 import system（端口绑定在 DataScopeModule）                         |
| 版本失效时序           | `SysRoleService.update` 与 `SysUserCrudService.update/delete` 的 `bumpVersionAfterCommit` 改为 **after-commit**：DB 已提交后再 INCR；失败重试 3 次并记录 error（不静默吞掉）                                                                                         | 回滚不再误失效；Redis 故障时旧 AT 可能继续有效，必须靠 error 日志/监控发现（无跨实例补偿）                              |
| 成员/本人快照清理      | 角色 update 对全部受影响成员显式清 `AUTH:USER:AUTHZ:<userId>:*` 并保留 role/realm 维度清理；用户 `authorizationChanged`（status/roles/roleMode/userName）after-commit 清本人快照                                                                                     | 显式清理是卫生回收；正确性由 av 键不可达兜底，清理失败只记录 error 不阻断已提交写                                       |
| 全局世代（generation） | 新增 `AUTH:USER:AUTHZ_GEN`：菜单/权限内容变更时先 INCR 世代再全清快照；Provider 计算前捕获世代、回写时携带，`getLiveSnapshot` 读侧比对不匹配即 miss                                                                                                                  | 世代读失败降级为旧行为（版本 + key 内嵌 av 仍保证撤销）；世代只解决「全清后并发回写」，不替代 av                        |
| 角色删除               | 当前**没有** role delete 端点；未来新增删除通道时必须复用同一 after-commit 清理（先按 roleId 反查成员，再 bump + 清成员快照 + 清 role/realm）                                                                                                                        | 本轮不新增表/端点；只把 update 路径与共用判据钉住                                                                       |
| 测试                   | 单测：目标保护（root/developer/safe id/自操作/普通目标）、after-commit 顺序（`DBTransactionHooksStore`）、世代读写、版本落后/用户禁用旧快照不命中；HTTP：非 root ALL 改/清 root 口令、锁屏重置、user update → 40105，root 操作 root → 20000，普通目标不受影响        | 新增 `admin-target-protection.api-spec.ts`；受影响 API（role/user/opaque-admin/user-lock/authorization-matrix）回归全绿 |

#### 3.2.8 真实端接线、OAuth 入口与 CSRF 低风险部分（2026-12-11 审计后）

> 触发：独立审计的 P1-6（真实客户端 / OAuth 未接三维模型）、P1-7（`x-device-id`
> 无持有证明）、P1-8（CSRF / 存储）中**不动 miniapp、不动 policy schema**的低风险部分。

| 项                | 落地                                                                                                                                                                                                                                 | 边界 / 登记                                                                            |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| 真实端 clientType | admin 请求拦截器固定 `x-client-type: admin-web`（header 名取 contract `WalnutAdminConstAuthHeaderKeys.CLIENT_TYPE`）；桌面壳 loopback 反代在头**缺失时**注入 `admin-desktop`（已有声明不覆盖，含 WS upgrade）                        | miniapp 未改；桌面壳内 admin 产物自身已声明 admin-web 时以声明为准                     |
| OAuth 三入口      | Google strategy/controller 与 Gitee/GitHub `/url` + callback 都 `resolveClientContext` + `assertEndpointClientAllowed([admin-web, admin-desktop])`；`clientContext` 传给 `generateAuthTokens`。guard 内校验先于 state 消费与外部换码 | 非法声明 40099、miniapp/mobile-app 40122；真实 IdP 换码不进回归                        |
| 设备来源门控      | `getWalnutAdminDeviceIdWithSource` 返回 `{ deviceId, source }`；JWT strategy / WS 握手 / 匿名心跳的已验证身份按 AT `ct` 拒绝「浏览器 + 裸 header」（40101）；`x-device-id` 仅 miniapp/mobile-app 生效                                | 浏览器 AT 必须配签名 `DEVICE_ID` cookie；DeviceGuard 仍兼容 header（登录前的设备登记） |
| CSRF              | 生产 cookie `SameSite=None → Lax`（OAuth 顶层 GET 回调仍带 cookie）；`/auth/refresh`、`/auth/signout` 挂 `AuthRequestOriginGuard`（Origin → Referer → 无头放行；同源或 CORS 白名单；校验先于轮换/撤销）                              | 跨站请求 40000 且无副作用；AT localStorage / 小程序明文 storage 大改不在本批           |
| 顺手收口          | admin `Signout` 网络失败仍清本地态（try/catch/finally）；refresh strategy 补 `algorithms: ['HS256']`；身份绑定 `POST /system/user/identity/check/:type/:purpose` 挂 OTP 同款动态限流（path param type 映射 email/sms）               | JWT kid 轮换、refresh/signout 的 CSRF token（double-submit）仍登记                     |

**验证**：单测（jwt strategy / cookie helpers / origin guard / otp throttle / OAuth controller / socket / monitor）+ 受影响 API（jwt-guard / refresh-rotation / external-oauth）+ server/desktop/admin 类型检查；未跑全量 integration。

### 3.3 P2 · 授权抽象（2-3 周，依赖 D4）

| ID   | 工作项                | 做法                                                                                                                           | 验收                                                               |
| ---- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| P2-1 | AuthorizationProvider | `getRoles(userId, realm, clientType)`、`getPermissions(...)`、`getDataScope(...)`；Guard 只依赖端口；默认实现读现有菜单/角色表 | Guard 不再直接依赖 `SysMenuSharedService` / `SysRoleSharedService` |
| P2-2 | PermissionMatcher     | 精确 + 授予侧通配符（`art.*` 匹配 `art.add`，反向不匹配）+ AND/OR + `orRole`；`*` 仅 root；纯函数单测                          | 通配符方向错误、`*` 滥用有用例拦截                                 |
| P2-3 | 权限缓存分层          | `role:<roleId>:permissions` + `user:<userId>:roles` + `authzVersion`；角色变更只清角色维度，用户维度版本号失效                 | 改一个角色不再按用户全量清缓存                                     |
| P2-4 | 数据权限收口          | 管理端按 id 操作用户的端点加 `requireUserInScope(actor, targetUserId)`；`system` 通道只用于明确豁免的登录前置/系统任务         | 受限管理员不能越出部门天花板                                       |
| P2-5 | 独立权限表（可选）    | `sys_permission` + `sys_role_permission`；双读/回填；菜单保留 UI 元数据 + 权限码引用                                           | 不建表也能完成 P2-1~P2-4；建表则需迁移与回滚脚本                   |
| P2-6 | 审计事件              | 登录/注销/踢/顶/封禁/二级认证/API Key 发领域事件；接审计日志、WebSocket、指标                                                  | 事件可查、可回放；不只记录登录                                     |
| P2-7 | 半成品清理            | `/auth/keys` 权限点；`security-tab2` 移除；device trust TTL 进配置；TOTP unbind 语义拍板；`linkType` 使用或删除；OTP 欢迎短信  | 无 TODO 残留；死端点清零；配置可调                                 |

#### 3.3.1 P2 落地进度（2026-12-11 实测）

| ID   | 状态 | 落地要点（以代码为准）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ---- | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P2-1 | 完成 | `AuthorizationProvider` 端口（`libs/guards/src/authorization/authorization.port.ts`）：`getRoles` / `getPermissions` / `getDataScope`。默认实现 `RbacAuthorizationProvider` **只读** `sys_user_role` / `sys_role` / `sys_role_menu` / `sys_menu.permission` 实时 membership（D4：**不建 `sys_permission` 表**）。`permission.guard` 与 `AppKeyCurrentGuard` 只依赖端口；`@Global` 绑定模块在 `AppModule` 装配。                                                                                                                                                                                                   |
| P2-2 | 完成 | `permission-matcher.ts` 纯函数：精确 + **授予侧**通配符（`art.*` 匹配 `art.add`，反向不匹配）、`AND/OR`、`orRole`、`*` 仅 root；数组未显式 mode 时 **fail-closed（and）**（旧实现该分支静默放行）。单测 `permission-matcher.spec.ts`。                                                                                                                                                                                                                                                                                                                                                                            |
| P2-3 | 完成 | 缓存收口为**一个用户级快照** `AUTH:USER:AUTHZ:<userId>:<av>`（角色面 + 派生权限面，JWT strategy 与 Provider 共读；旧 `AUTH:USER:LIVE` 已合并，设计中的 `AUTH:USER:ROLES` 不落地）+ 角色维度 `AUTH:ROLE:PERMISSIONS:<roleId>` + realm 维度 `AUTH:REALM:PERMISSIONS:<realm>`（均为派生缓存）。角色变更只清角色/realm 维度 + 成员 `bumpVersion`；菜单内容变更全清三类派生键。**`AUTH:PERMISSIONS:<userId>:<deviceId>` 删除写路径**（无读方）。单测 `permissions.layers.spec.ts` / `authz.cache.spec.ts`。P1-3（2026-12-11）把 bump + 成员快照清理移到 after-commit，并新增 `AUTH:USER:AUTHZ_GEN` 世代，详见 §3.2.7。 |
| P2-4 | 完成 | `DataScopeService.assertUserInScope(actor, target)`：ALL 放行、SELF 仅本人、部门系按描述符部门集、`DEPT_OR_SELF` 本人或部门集中；目标不存在/无部门/空集 → 40105。接入 `AuthOpaqueAdminService`（改密 start/finish、清密）与锁屏重置端点。系统通道豁免登记 `data-scope-system-channel.registry.ts` + drift spec（未登记/悬空/重复即红）。单测 `opaque.admin.scope.spec.ts`、`data-scope.service.spec.ts`。P1-2（2026-12-11）补目标保护：root/developer/safe user 目标仅 root 可操作，详见 §3.2.7。                                                                                                                 |
| P2-5 | 不做 | D4 默认：不建 `sys_permission` / `sys_role_permission`；权限码继续由 `sys_menu.permission` 承载。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| P2-6 | 完成 | `AuthAuditService`（`libs/auth/modules/audit`）：结构化 `[AuthAudit]` 日志 + 进程内计数，不新增基础设施/表。事件覆盖登录、登出、用户/管理员踢人、设备踢/封禁、新登录替换（顶号）、会话按 sid/全端撤销、MFA/step-up 验证通过、RT 重用检测。单测 `auth-audit.service.spec.ts` / `mfa.post.service.spec.ts`。                                                                                                                                                                                                                                                                                                        |
| P2-7 | 部分 | `/auth/keys` 已在 P0-3 收口到 root/developer；`security-tab2` 已收敛为 `me/mfa-status`（drift spec 守卫）；device trust TTL / TOTP unbind / `linkType` / 欢迎短信仍登记遗留。                                                                                                                                                                                                                                                                                                                                                                                                                                     |

**P2 与计划的偏差（已核实）**：

1. **缓存不做第四份拷贝**：用户级快照合并了原 `AUTH:USER:LIVE` 与设计中的
   `AUTH:USER:ROLES`，权限面由 Provider 首次派生后回写同一键；设备维度
   `AUTH:PERMISSIONS:<userId>:<deviceId>` 的读写路径均已删除（常量仅保留给历史用例迁移）。
2. **`require_mfa` 的语义**：只取消 visitor 豁免，不改变账号级 MFA 基线（非 visitor 仍按
   `mfa_setup` 判定）；否则 admin-web 的默认行 `require_mfa=false` 会变成安全回归。
3. **策略读失败 fail-closed**：Device / Sign / CAP 读不到策略时按 admin-web 默认档位执行；
   MFA 读失败保持账号级基线（不因策略服务抖动拒绝全部请求）。
4. **数据权限判定在写路径之前**：`assertUserInScope` 只读描述符（带缓存），不写库；
   管理端改密/清密/锁屏重置在进入 RLS 豁免表写路径前调用。

#### 3.3.2 179346 去重批与审计建议的差异（2026-12-11）

- `auth_client_policy.realm` **直接删列**，不保留「可读配置副本」：这是 P1 当时的决定。
  **K7a 起 realm 权威改为账号 `sys_user.realm`**，不再由 contract 的 `client_type → realm`
  映射推导；**K7b（179355）已把策略维度改为 `(realm, client_type)`**，realm 重新成为策略行显式维度。
- RT JWT 的 `realm` / `ct` 按审计「若未来要删，先确认没有外部消费方」执行：全仓确认
  无消费点后删除签发；旧 RT 多 claim 仍可验签，不因删 claim 失效。
- `idx_sys_menu_realm` **未删**：菜单树按 realm 过滤是真实查询（审计清单也只列三项）。
- `auth_refresh_token.realm` / `sys_log_auth.realm` / `client_type` 保留为快照列
  （审计建议明确保留）。
- 迁移 DOWN 不清 Redis 会话键：RT JWT claims 的收掉是代码级变更，旧/新 RT 双向可
  验签，无需重新登录。

### 3.7 半成品收口（对应调研篇 §3.7）

调研篇列出的历史缺口按以下批次认领，不单独开「重构批」：

| 批次  | 收口项                                                                                  |
| ----- | --------------------------------------------------------------------------------------- |
| P0-7  | OTP 验证码安全闭环（明文日志、验码限次、原子消费、user 维度删除、purpose 绑定）         |
| P1-9  | OPAQUE 匿名注册/忘记密码；OTP 发送前的注册校验；contract 常量                           |
| P1-10 | Google FedCM 补全或下线                                                                 |
| P2-7  | `/auth/keys` 权限、`security-tab2`、device trust TTL、TOTP unbind、`linkType`、欢迎短信 |

### 3.4 P3 · 端接入与迁移（2-4 周，可与 P1/P2 并行）

| ID   | 工作项        | 验收                                                                                   |
| ---- | ------------- | -------------------------------------------------------------------------------------- |
| P3-1 | admin Web     | 传 clientType、处理新错误码、会话管理 UI；现有登录/刷新/签名零回归                     |
| P3-2 | Electron 桌面 | `admin-desktop` clientType；loopback cookie/header 通道；独立会话可见                  |
| P3-3 | 微信小程序    | 微信一键 + 手机号 + OTP；RT header + 安全存储；设备证明/签名档位；移除 OPAQUE 依赖假设 |
| P3-4 | 手机 App      | Capacitor 安全存储；OPAQUE 原生模块或 OTP；RT header；设备证明                         |
| P3-5 | E2E 矩阵      | 四端 × 登录/刷新/权限/踢人/绝对过期；e2e 沙盒跑通                                      |

> **2026-12-12 方向变更**：P3-3 的「微信一键 + 手机号」已取消，改为账号密码 + 手机/邮箱 OTP
> （B3/B4 已落地）；P3-4 的原生 OPAQUE 已放弃，管理员走 OTP + MFA（K7c 已放开），
> app 密码登录在客户端的启用另立决策。

### 3.5 P4 · 收尾与观测

- 权限矩阵快照测试（contract 权限码为真源，不写死数量）。
- 决策审计日志（who / what / why）：权限变更、踢人、封禁、step-up。
- 会话/权限指标：活跃会话、踢人次数、authzVersion 失配、RT reuse 告警。
- 文档回写：认证文档、数据权限文档、端接入说明。

### 3.6 P5 · 触发式（不在本期承诺）

| 触发条件                                                             | 引入                                                                                    |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| 资源分享/组织层级/多产品统一授权，且 `ListObjects` 能显著简化查询    | OpenFGA（ReBAC）                                                                        |
| 权限规则频繁变更、业务方自助配置、合规要求策略即代码 + 审计          | Casbin 或 Cerbos；行级过滤优先 Cerbos `PlanResources`                                   |
| 对外 OIDC/SAML/SCIM、企业客户 SSO、AD/LDAP、多租户 SaaS 独立用户体系 | Casdoor（国内/小程序优先）→ Keycloak → Logto → Zitadel（AGPL 评估）                     |
| 开放平台/第三方接入                                                  | OAuth2 Provider + `sys_api_key` + 应用级签名；按调研篇 §2.8 自建表，Sa-Token 无官方 DDL |
| 多子系统统一登录                                                     | SSO Server/Client；先评估共享 Redis + Cookie 的边界，小程序/桌面需单独验证              |

## 4. 数据模型与迁移

### 4.1 表变更（P1）

```sql
-- 账号域：现有行回填 admin；新 app 用户写 app
ALTER TABLE sys_user ADD COLUMN realm varchar(16) NOT NULL DEFAULT 'admin';
CREATE INDEX idx_sys_user_realm ON sys_user (realm);

-- 角色域：角色名在 realm 内唯一；现有唯一约束按实际名称调整
ALTER TABLE sys_role ADD COLUMN realm varchar(16) NOT NULL DEFAULT 'admin';
ALTER TABLE sys_role DROP CONSTRAINT <现有 role_name 唯一约束>;
CREATE UNIQUE INDEX uq_sys_role_realm_name ON sys_role (realm, role_name);

-- 菜单/权限码载体：现有行回填 admin；app 权限码可先以 element 行承载
ALTER TABLE sys_menu ADD COLUMN realm varchar(16) NOT NULL DEFAULT 'admin';
CREATE INDEX idx_sys_menu_realm ON sys_menu (realm);
```

```sql
-- RT 行：新行必填 client_type/session_id；旧行允许 null，按 legacy 处理
ALTER TABLE auth_refresh_token
  ADD COLUMN client_type varchar(24) NOT NULL DEFAULT 'admin-web',
  ADD COLUMN session_id uuid,
  ADD COLUMN absolute_expires_at timestamptz;

CREATE INDEX idx_rt_client_session ON auth_refresh_token (client_type, session_id);
```

```sql
-- 端级登录/会话/安全策略；也可先用 env/config，表是 P1 的推荐落点
CREATE TABLE auth_client_policy (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- 179346 去重：realm 由 client_type 映射推导，不落库
  client_type varchar(24) NOT NULL UNIQUE,
  allow_concurrent boolean NOT NULL DEFAULT true,
  share_token boolean NOT NULL DEFAULT false,
  max_sessions integer NOT NULL DEFAULT 5,
  on_new_login varchar(16) NOT NULL DEFAULT 'reject'
    CHECK (on_new_login IN ('reject', 'replace', 'allow')),
  replace_scope varchar(16) NOT NULL DEFAULT 'same_client'
    CHECK (replace_scope IN ('same_client', 'all_clients')),
  absolute_ttl_seconds integer,
  require_device boolean NOT NULL DEFAULT true,
  require_sign boolean NOT NULL DEFAULT true,
  require_cap boolean NOT NULL DEFAULT true,
  require_mfa boolean NOT NULL DEFAULT false,
  status boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
```

> DDL 是设计稿，落地时按现有迁移规范（`apps/server/apps/api/migrations/`）与命名习惯调整；
> `sys_role` 的唯一约束名以实际库为准，不要照抄占位符。179346 去重批已删除
> `sys_user.idx_sys_user_realm` / `sys_role.idx_sys_role_realm` / `auth_refresh_token.idx_rt_session`，
> 并把 `auth_client_policy` 的唯一键收敛为 `client_type` 单列；以迁移为准。

### 4.2 可选表（P2-5）

```sql
-- 仅当决定把权限码从菜单解耦时创建；否则继续用 sys_menu.permission
CREATE TABLE sys_permission (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  realm varchar(16) NOT NULL DEFAULT 'admin',
  code varchar(128) NOT NULL,
  name text NOT NULL,
  type varchar(16) NOT NULL DEFAULT 'api',
  group_code varchar(64),
  status boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (realm, code)
);

CREATE TABLE sys_role_permission (
  role_id uuid NOT NULL REFERENCES sys_role(id) ON DELETE CASCADE,
  permission_id uuid NOT NULL REFERENCES sys_permission(id) ON DELETE CASCADE,
  effect varchar(8) NOT NULL DEFAULT 'allow' CHECK (effect IN ('allow', 'deny')),
  PRIMARY KEY (role_id, permission_id)
);
```

### 4.3 兼容与迁移顺序

1. **P0 无破坏迁移**：只加可空 `session_id`，旧行照常工作；新行写入 `session_id`。
2. **P1 回填**：`sys_user` / `sys_role` / `sys_menu` 全部 `realm='admin'`；`auth_refresh_token`
   旧行 `client_type='admin-web'`、`session_id=NULL`、`absolute_expires_at=expired_at`。
3. **会话 key 不换格式**：继续用 `AUTH:SESSIONS:<userId>:<deviceId>:<sid>`，在会话值里加
   `realm` / `clientType` 并校验；用户 id 是 UUID，跨 realm 不冲突。确实需要前缀时再做双读。
4. **新老并行**：`AUTH_REALM_ENFORCE` / `AUTH_CLIENT_ENFORCE` / `AUTH_COVERAGE_GATE` 三个
   feature flag 控制强制程度；先记录不拦截，观察一周再切强制。
5. **回退**：关 flag 即回到旧行为；P0 的 MFA 修复不可回退（安全修复），其余按批回退迁移。

## 5. 契约、错误码与 OpenAPI

### 5.1 Token 契约

`IWalnutAdminAccessTokenPayload`（`packages/platform-any/contract/src/token.ts`）增加：

```ts
export interface IWalnutAdminAccessTokenPayload {
  userId: string
  sid?: string
  realm: 'admin' | 'app'
  ct: 'admin-web' | 'admin-desktop' | 'miniapp' | 'mobile-app'
  av: number
  // 现有角色快照字段逐步收缩；P2 起权限以服务端实时解析为准
}
```

> 具体字段名以 contract 现有命名为准；新增字段先可选、双读一版，再收紧为必填。

### 5.2 错误码

| 场景                                      | 建议错误码语义                                             |
| ----------------------------------------- | ---------------------------------------------------------- |
| token 的 realm/clientType 与会话/端点不符 | `AUTH_CLIENT_MISMATCH`                                     |
| 会话超过绝对期限                          | `AUTH_SESSION_ABSOLUTE_EXPIRED`                            |
| authzVersion 落后                         | `AUTHZ_VERSION_STALE`（与 40101 区分，便于客户端强制刷新） |
| RT 重用检测                               | `AUTH_RT_REUSE_DETECTED`                                   |
| 端点不允许该 clientType                   | `AUTH_CLIENT_NOT_ALLOWED`                                  |

错误码落在现有业务异常体系内，不新造一套 HTTP 语义；具体编号以 `libs/exceptions` 为准。

### 5.3 OpenAPI

- 公开/半公开端点补 `security` 元数据与 clientType 说明，客户端不再靠文档猜。
- 覆盖门禁扫描时同时校验 OpenAPI 声明与 handler 元数据一致。

## 6. 测试与门禁

| 层级       | 用例                                                                                                                                  |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| 单测       | `PermissionMatcher`（通配符方向、`*` 仅 root、AND/OR/orRole）、client policy、realm 解析、绝对 TTL、reuse detection                   |
| 集成       | MFA 绕过回归；角色移除/禁用后旧 AT 立即失败；RT 轮换 + session 一致性；同设备 40109 无孤儿 session                                    |
| API        | 四端登录/刷新/权限/踢人矩阵；跨端 token 混用拒绝；会话列表/按 sid 踢                                                                  |
| 架构 drift | `guard-order.drift.spec.ts`（守卫顺序不变）；新增 `permission-coverage.drift.spec.ts`；`repo-global.drift.spec.ts`；data-scope 注册表 |
| E2E        | admin Web、桌面、小程序、App 各一条最小闭环；e2e 沙盒不破既有不变量                                                                   |
| 门禁       | `pnpm lint` / `types:check` / `test` / `prepush`；docs 的 `lint:docs-refs` / `lint:doc-ts` / build                                    |

## 7. 风险与回退

| 风险                              | 影响 | 缓解                                                                          |
| --------------------------------- | ---- | ----------------------------------------------------------------------------- |
| realm 迁移影响现有 admin 登录     | 高   | 默认 `admin` + flag 观察 + 双读；先灰度再强制                                 |
| 小程序登录路线产品决策反复        | 中   | D2 拍板前只做 PoC；端侧 feature flag；不合并半成品                            |
| RT header 通道被 XSS/恶意应用读取 | 高   | 端侧安全存储、短 RT、轮换、reuse detection、设备绑定；不把 RT 放 localStorage |
| 覆盖门禁误报拖慢开发              | 中   | 豁免登记表（owner/reason/到期日）；先 warn 后 error                           |
| 数据权限收口引入回归              | 高   | 复用现有 data-scope 单测与 RLS 集成测；按实体注册表逐个放开                   |
| 新增 Redis 校验增加延迟           | 低   | `authzVersion` 与 session 查询 pipeline 合并；指标观测 P99                    |
| 策略引擎/IdP 被「顺手」引入       | 中   | 触发条件写进 §3.6；未触发不做 PoC 合并                                        |

## 8. 任务清单

| 批次 | ID     | 任务                           | 交付物                            | 估算      |
| ---- | ------ | ------------------------------ | --------------------------------- | --------- |
| P0   | P0-1   | MFA 绕过修复 + 回归            | 端点改造、ticket/证明校验、测试   | 2-3 人日  |
| P0   | P0-2   | authzVersion + live membership | claim、Redis 版本、失效点、测试   | 2-3 人日  |
| P0   | P0-3   | 授权覆盖 drift spec + 豁免登记 | spec、豁免表、缺口修复            | 2-3 人日  |
| P0   | P0-4   | RT/session 一致性              | `session_id` 迁移、撤销联动、测试 | 2 人日    |
| P0   | P0-5   | 角色顺序与 root 判定           | 排序修复、live 判定、测试         | 1 人日    |
| P0   | P0-6   | 指标与 CI                      | 指标、CI 用例                     | 1 人日    |
| P0   | P0-7   | OTP 验证码安全闭环             | 日志/限次/原子消费/purpose 绑定   | 3-4 人日  |
| P1   | P1-1   | realm 落地                     | 迁移、实体、登录绑定              | 3-4 人日  |
| P1   | P1-2   | clientType 落地                | claims、RT 行、审计、校验         | 2-3 人日  |
| P1   | P1-3   | client policy                  | 表、service、配置读取             | 2-3 人日  |
| P1   | P1-4   | RT 多通道                      | cookie/header 双通道、端侧约定    | 3-4 人日  |
| P1   | P1-5   | 会话管理 API                   | 列表/踢/全端登出 + socket         | 3 人日    |
| P1   | P1-6   | 绝对上限 + reuse detection     | 迁移、检测、事件                  | 2-3 人日  |
| P1   | P1-7   | 安全档位                       | per-client profile、guard 适配    | 2-3 人日  |
| P1   | P1-8   | 小程序/App 登录                | 端侧 + 后端端点                   | 5-8 人日  |
| P1   | P1-9   | OPAQUE / OTP 收口              | 注册/忘记密码/契约/发送前校验     | 4-6 人日  |
| P1   | P1-10  | Google FedCM 补全或下线        | 邮箱复用 + 绑定，或删除           | 3-5 人日  |
| P2   | P2-1/2 | Provider + Matcher             | 端口、默认实现、通配符            | 3-4 人日  |
| P2   | P2-3   | 权限缓存分层                   | role/user 两层缓存 + 版本         | 2-3 人日  |
| P2   | P2-4   | 数据权限收口                   | `requireUserInScope` + 端点修复   | 2-3 人日  |
| P2   | P2-5   | 独立权限表（可选）             | 迁移、双读、回填                  | 3-5 人日  |
| P2   | P2-6   | 审计事件                       | 事件总线、日志、指标              | 2-3 人日  |
| P2   | P2-7   | 半成品清理                     | 权限点/死端点/配置/TTL/欢迎短信   | 3-4 人日  |
| P3   | P3-1~5 | 四端接入 + E2E                 | 端侧改造、矩阵用例                | 8-12 人日 |

> 估算是量级，不是承诺；P1-8 与 P3 的端侧工作量取决于 D2 的登录路线。

## 9. 未决问题

1. **D1**：单表 + `realm` 还是独立 `app_user`？单表迁移小，但 C 端域继续膨胀时可能二次拆分。
2. **D2**：小程序是否接受「微信一键 + 手机号 + OTP」而不追求 OPAQUE？App 是否愿意做原生 OPAQUE 模块？
   **已定（2026-12-12 方向变更）**：不再依赖微信外部登录；小程序改为账号密码 + 手机/邮箱 OTP
   （B2–B4 已落地），不做小程序 OPAQUE；App 端同样不走原生 OPAQUE，管理员账号在 K7c 后经 OTP +
   MFA 获得 admin realm。
3. **D3**：桌面端是否独立 clientType？独立后会话/踢人更清晰，但端侧要改登录参数。
4. **D4**：P2 是否现在就建独立权限表？不建也能完成抽象，但菜单与权限码继续耦合。
5. **D5**：admin 7 天 / app 30 天的绝对上限是否符合业务预期？
6. **P0-1 的修复形态**：是给 `/auth/mfa/verify` 加 proof/ticket，还是直接下线该端点、让客户端只走
   TOTP/WebAuthn verify？前者兼容现有客户端，后者更干净；建议前者 + 逐步迁移。
7. **OTP 验证码是否需要 purpose/scene**：登录、身份绑定、敏感操作是否共用一套码？是否保留
   欢迎短信？发送前是否校验「identifier 已注册或允许注册」？
   **已定（P0-7 / P1-9，2026-12-11）**：按 purpose 隔离（`login` / `identity:*` / `reauth` /
   `password-reset`）；欢迎短信显式下线（无模板）；登录 send 在「未注册且不允许注册」时静默不发码。
8. **OPAQUE 匿名注册与忘记密码**：开放注册还是邀请制？忘记密码走 OTP/邮件重置，还是只保留
   管理员重置？是否需要「重置后强制全端下线」？
   **已定（P1-9，2026-12-11）**：不开放匿名 OPAQUE 建号（新用户仍走 OTP / OAuth）；忘记口令走
   匿名 OTP → OPAQUE 重置，重置后全端下线 + authzVersion INCR；register/change-password 均要求
   一次性再认证 ticket。
9. **Google FedCM**：补全（同邮箱复用 + 绑定）还是直接下线？若补全，Google 邮箱是否可作为
   登录身份（`user_identity`）？
   **已定（P1-10，2026-12-11）**：补全。Google 已验证邮箱可作为登录身份；同邮箱复用既有用户
   并补 `sys_user_oauth` 绑定，账号解析优先级为 sub 绑定 → 邮箱复用 → 按开关建号。
10. **TOTP unbind**：保留解绑，还是只允许「禁用 + 重新绑定」？现有注释认为解绑是伪需求。
