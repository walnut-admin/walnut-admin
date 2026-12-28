# Walnut Admin 认证与权限实现复审（临时快照）

> **归档说明**：本文是 `c5763841` 基线的历史快照（2026-12-11，原为仓库根临时审计文件），
> 正文结论与证据按该基线保留、未追改；后续修复进展以 [夜间任务留痕（Overnight Worklog）](../../../plans/overnight-worklog.md) 与 [Auth 路线图](../../../roadmap/auth.md) 为准（K0–K6 已完成、K7a / K7b / K7c 已完成（自动化））。
> **2026-12-14 后续**：K7a/b/c 已完成（自动化），K7c 复审修复见 [账号定权限模型（K7）计划](../../../plans/auth-account-authority-plan.md)。
> **状态**：临时审计文档 · 2026-12-11 · 基线 `HEAD c5763841`
> **触发**：另一对话完成 Sa-Token 概念集成与 auth 模块修复后，四路并行复审。
> **方法**：4 路只读白盒审计——Sa-Token 概念集成 / auth 安全修复 / 会话与 RT 多端 / 授权与 PDP；辅以无 DB 单测与架构 drift spec。
> **范围**：`36913b81..HEAD` 内的 auth/guards/identity/system/contract/admin/miniapp/desktop 改动。
> **边界**：未起服务、未连 PG/Redis、未跑 integration/e2e、未做真实漏洞利用；行号为 2026-12-11 快照，后续提交会漂移。
> **一句话结论**：服务端实现是真实的，之前多数 P0 确实闭合；但仍有 **2 条确认 P0 + 1 条条件 P0**，且「多端」目前只在 server 与测试夹具成立，真实客户端基本没接。

## 目录

1. [总评](#_1-总评)
2. [P0（立即处置）](#_2-p0-立即处置)
3. [P1（架构/安全，升级会反噬）](#_3-p1-架构-安全-升级会反噬)
4. [P2（一致性/DX/边缘）](#_4-p2-一致性-dx-边缘)
5. [Sa-Token 概念集成偏差](#_5-sa-token-概念集成偏差)
6. [已确认闭合的修复](#_6-已确认闭合的修复)
7. [AUTHZ-01~32 闭环矩阵](#_7-authz-01-32-闭环矩阵)
8. [多端能力矩阵](#_8-多端能力矩阵)
9. [测试有效性评估](#_9-测试有效性评估)
10. [建议修复顺序](#_10-建议修复顺序)
11. [需运行时验证的清单](#_11-需运行时验证的清单)
12. [审计边界](#_12-审计边界)

---

## 1. 总评

### 1.1 做对了什么

- **认证链的单端实现扎实**：OPAQUE 口令交换、设备签发/绑定/滑动续期、RSA 握手 + 双因子 HMAC、RT 行级 revoke-and-insert 轮换、Redis 会话键校验、风控降级、管理端敏感操作二次认证都有近期加固痕迹。
- **调研/审查点名的多数 P0 已闭合**：MFA 证明 ticket、OTP 原子消费/限次/purpose/日志清理、authzVersion + live membership、AUTHZ-07 的 create/update safe-role、`/auth/keys` 权限、覆盖门禁、RT 三通道、`session_id`、绝对过期、reuse detection、会话管理 API、OPAQUE 再认证/忘记口令、Google 邮箱复用 + 绑定。
- **授权抽象不是只加接口**：Guard 已只依赖 `AuthorizationProvider`；默认 RBAC Provider 读实时 junction；授予侧通配符、`*` 仅 root、AND 默认 fail-closed、visitor 只读过滤都有实现与单测。
- **style/comment 提交没有偷逻辑**：对 `dc6b4dd4`、`4f365187`、`c5763841` 做去注释 token 流比对，修改文件零逻辑差异。

### 1.2 仍然阻断的问题

1. **默认配置下的匿名数据暴露（P0）**：seed 默认开 OTP 注册，新号进 admin 旧账号隔离维度 的 visitor；visitor 只读后缀白名单 + 设备表 RLS 豁免，匿名者注册后可读设备 IP/定位/硬件、设备→用户映射、角色/菜单/组织。
2. **默认角色提权到 root（P0）**：`app.functional.role.defaultRole` 设置值没有 safe-role 校验；seed 的 developer 有 `app:setting:update`，可把默认角色改成 root，再靠 OTP/Google 自动注册产出 root。
3. **浏览器可自报端类型拿到 RT jti（条件 P0）**：响应体是否回 `refreshToken` 取客户端自报的 `isBrowser`，而不是 RT 行的 `client_type`；默认 enforce 关闭，XSS 一次请求可把 15 分钟 AT 失窃升级为 7 天持久接管。
4. **RT jti 进 info 日志（P1）**：jti 就是刷新凭据，日志保留 14 天，同链路还有 deviceId。
5. **多端只在服务端就绪（P1）**：admin/desktop/miniapp 生产代码都不发 `x-client-type`/`x-refresh-token`/`x-device-id`；desktop 永远按 admin-web 落库；miniapp 无 RT 存储，刷新必 40102；OAuth 三入口不解析 `clientContext`。
6. **高角色目标不受保护（P1）**：`assertUserInScope` 对 `ALL` 直接放行；持 `system:user:pass:update` + ALL 数据权限的非 root 管理员可直接重置 root 口令。
7. **撤销不是绝对语义（P1）**：权限缓存失效存在事务提交前 bump 的并发窗口；登出/踢人后同设备重登会 revive 同一 jti。

### 1.3 一句话判断

这轮实现把「代码层」做到了 70-80%，但「默认配置层」和「真实端接入层」还没到可宣称完成的程度。**先把 P0 的默认配置堵住，再谈多端验收。**

---

## 2. P0（立即处置）

### P0-A `defaultRole` 可写成 root，OTP/Google 自动注册直接产出 root

**证据**

- `apps/server/libs/app-domain/src/setting/setting.service.ts:63`：`AppSettingService.update` 接受任意 `settingValue`，不校验 key 语义，不校验 `defaultRole` 是否是安全角色。
- `apps/server/libs/cache/src/service/appSettings.cache.ts:282`：`app.functional.role` 的解析没有值域约束。
- `apps/server/libs/identity/src/user/shared/user.shared.service.ts:55`：`createForAuthUser` 对 admin 旧账号隔离维度 新用户直接使用 `functionalRole.defaultRole` 作为唯一角色。
- `apps/server/libs/identity/src/user/services/user.crud.service.ts:51`：`SysUserCrudService.create` 在 `roles` 未提供时回落到 `defaultRole`，而 safe-role 检查发生在回落之前（`hasSafeRole(dto.roles)`，`dto.roles === undefined` 时直接通过）。
- `apps/server/db/seed/sys_role_menu.json:44`：seed 的 `developer` 角色拥有 `app:setting:update`。
- `apps/server/db/seed/app_setting.json:71`：邮件 OTP `authEnable=1`、`newUserSignup=1`；`defaultRole` 指向 visitor。
- root 角色 UUID 在公开 seed 中可直接读到。

**攻击链**

1. 持有 `app:setting:update` 的账号（seed 中即 developer）把 `app.functional.role.defaultRole` 改成 root UUID；
2. 用新邮箱走公开 OTP 注册，或调 `system:user:create` 不传 `roles`；
3. `createForAuthUser` / `create` 回落 `defaultRole`，生成 root junction；
4. 刷新 AT 后 `permission.guard` 的 root 短路放行全部权限。

**影响**：完整的 root 提权链，绕过 AUTHZ-07 针对 create/update 的所有 safe-role 校验。

**修复方向**

- 设置写入层解析 `app.functional.role`，拒绝 `defaultRole` 命中 `WalnutAdminConstSafeRoleId` 或角色名为 root/developer 的值。
- 在 `createForAuthUser` 与 `SysUserRepositoryService.createUser` 的**赋值点**再做一次 safe-role 拒绝，不能只依赖 DTO/Service 的显式 `roles` 检查。
- 默认角色只允许 active、同 旧账号隔离维度 的非安全角色；补「defaultRole=root → OTP 注册必须拒绝」的回归。

---

### P0-B AUTHZ-04 未闭合：默认 OTP 注册 + visitor 只读通配，匿名可读设备/角色/菜单/组织

**证据**

- `apps/server/db/seed/app_setting.json:72`：邮箱 `authEnable="1"`、`newUserSignup="1"`；`:83` `defaultRole` 指向 visitor；`:226` 短信同样默认开启。
- `apps/server/libs/auth/src/modules/otp/otp.service.ts:91`：未知 identifier 允许自动建号。
- `apps/server/libs/identity/src/user/shared/user.shared.service.ts:61`：只对 `app` 旧账号隔离维度 拒绝，admin 旧账号隔离维度 自动挂 visitor。
- `apps/server/libs/guards/src/guards/permission.guard.ts:92`：visitor 只校验权限串后缀。
- `apps/server/libs/const/src/app/permission.ts:23`：白名单包含 `list/read/tree/getCurrentUser/getHistoryUsers`。
- `apps/server/apps/api/src/modules/system/device/device.controller.ts:108`：current-user / history-users 只要求 `DEVICE.READ + GET_*`。
- `apps/server/libs/identity/src/user_device/shared/user_device.shared.service.ts:45`：无任何 scope 过滤。
- `apps/server/libs/system/src/device/entity/device.entity.ts:62`：含 IP/历史定位/硬件信息。
- `apps/server/apps/api/src/common/repository/data-scope.ts:157`：`sys_device`、`sys_user_device` 在数据权限豁免清单；`:115` 角色/菜单同样豁免。

**攻击链**

1. 匿名 `POST /auth/otp/send` → `POST /auth/otp/verify`，得到 admin 旧账号隔离维度 visitor 的 AT/RT；
2. `GET /system/device/list`；
3. `GET /system/device/:id/current-active-user` / `history-users`；
4. 还可 `GET /system/role/list`、`/system/menu/list`、`/system/dept/list` 等只读端点。

**影响**：角色/菜单/组织、设备 IP/定位/硬件、设备-用户映射泄露；与 AUTHZ-17 的设备反查叠加可跨部门枚举。默认 seed 下等同 P0。

**修复方向**

- 默认 `newUserSignup=0`（并修布尔解析）；admin 旧账号隔离维度 注册改邀请/审批。
- visitor 只读改为 `role_menu` 显式授予的只读项，去掉后缀通配。
- 设备列表/反查加 `assertUserInScope` 或 root/developer 限制。
- 从 visitor 后缀白名单移除 `getCurrentUser`/`getHistoryUsers`，或给设备控制器加 `@HasRole`/visitor deny。

---

### P0-C 浏览器可自报 `x-client-type: miniapp` 从响应体拿到 RT jti（条件 XSS）

> 会话/RT 审计原分类 P1；按「jti 即刷新凭据 + 默认配置可绕过 HttpOnly」的暴露面，建议按 P0 处理。

**证据**

- `apps/server/apps/api/src/modules/auth/modules/refresh/refresh.controller.ts:72,88`：`...(clientContext.isBrowser ? {} : { refreshToken: newJti })` 是唯一的「浏览器不回 RT」闸。
- `apps/server/libs/auth/src/modules/client/client-context.ts:63`：`isBrowser` 由客户端声明的 header/body/query 推导，默认 admin-web。
- 同型端点：`apps/server/apps/api/src/modules/auth/modules/mfa/mfa.controller.ts:72,101`、`apps/server/apps/api/src/modules/system/identity/mfa/totp.controller.ts:139`、`apps/server/apps/api/src/modules/system/identity/mfa/webauthn.controller.ts:133`。
- `apps/server/libs/auth/src/modules/refresh/shared/refresh.shared.service.ts:870`：默认观察模式，声明端与 RT 行不一致只 warn，轮换照常进行。
- `apps/server/libs/auth/src/modules/refresh/refresh.guard.ts:24`：`JwtRefreshGuard` 拿到 jti 后从行里取服务端密文解密验签；客户端从未提交签名过的 RT JWT ⇒ **jti 就是完整凭据**。

**攻击链**

任意 XSS/同源脚本：

```text
fetch('/api/auth/refresh', {
  method: 'POST',
  headers: { 'x-client-type': 'miniapp' }
})
```

响应体带 `refreshToken`（jti），外带后即可持续刷新。默认 `AUTH_CLIENT_ENFORCE=false` 不拒绝。

**影响**：HttpOnly RT 的抗 XSS 设计目标失效；攻击者持有同一 jti 后，谁先刷新谁生效，后刷新者触发 reuse detection（10s 宽限外）→ 设备级全端下线。

**修复方向**

- 响应体是否回 jti 改为按 **RT 行的 `client_type`** 判定（`getNewAccessToken` 返回 `record.clientType`，用 `isBrowserClientType(rowClientType)`）。
- 自报端只能「更严格」：声明 browser 而行为非 browser 时拒绝/只回 cookie。
- 5 个回 jti 的端点统一走同一个 helper。
- 在 `env-encrypted/` 显式开 `AUTH_CLIENT_ENFORCE=1`；补「浏览器 + 声明 miniapp → 响应无 `refreshToken`」回归。

---

## 3. P1（架构/安全，升级会反噬）

### P1-1 RT jti + deviceId 同时进 info 日志，等价刷新凭据泄露

- `apps/server/libs/auth/src/modules/shared/shared.service.ts:150` 打印 `refreshTokenJti`；`:160` 打印 `deviceId`。
- `apps/server/apps/api/src/modules/auth/modules/refresh/refresh.guard.ts:24` 仅凭 jti 查行并解密 RT。
- `apps/server/apps/api/src/modules/auth/modules/refresh/refresh.controller.ts:46` 接受 `x-refresh-token`/`x-device-id` header。
- 日志落盘：`apps/server/apps/api/src/modules/techniques/logger/index.ts:112`（info/warn 各一条 DailyRotateFile，保留 14 天）。
- 异常路径 `refresh.shared.service.ts:151,209,233,774,853,880` 也打 jti。

**影响**：任何能读日志（运维、采集、备份、误配 ELK）的人可接管会话；只重放旧 jti 可反复触发 40124 做设备级 DoS。

**修复**：日志只留摘要（复用 `digestLogIdentifier(jti)`）或直接删除；warn 路径同样改摘要；补「logger 输出不含 jti 原文」单测。

### P1-2 高角色/safe 用户目标不受保护：非 root 管理员可重置 root 口令

- `apps/server/libs/system/src/data-scope/data-scope.service.ts:272`：`assertUserInScope` 对 `descriptor.mode === ALL` 直接 `return`，对 `actor === target` 直接放行；不检查目标角色是否含 root/developer，也没有「操作者角色 ≥ 目标角色」的层级校验。
- `apps/server/libs/auth/src/modules/opaque/admin/opaque.admin.service.ts:39`：改密/清密只调用 `assertUserInScope`，随后直接对目标 upsert/删除口令 identity；管理员改密不需要目标旧口令。
- `apps/server/apps/api/src/modules/system/identity/user_lock.controller.ts:236`：锁屏重置同样只做数据范围校验。
- `apps/server/libs/identity/src/user/services/user.crud.service.ts:93`：`SysUserCrudService.update` 的 safe-role 检查只针对 `dto.roles`；不提供 roles 时 `status`/`userName`/`deptId` 均可改。

**影响**：持 `system:user:pass:update` 且数据权限为 ALL 的非 root 管理员可重置 root 口令，随后以 root 登录；`pass:clear`、锁屏重置、禁用 root 账号则构成 root DoS。

**修复**：`assertUserInScope` 或 admin 服务层增加目标角色检查；目标含 root/developer 时仅 root 操作者或显式二次认证/审批可通过；`pass:update`/`pass:clear`/`lock:reset`/`user:update(status/userName)` 统一走同一策略。

### P1-3 权限缓存失效存在并发窗口，撤销可能滞后一个 AT TTL

- `apps/server/libs/system/src/role/role.service.ts:127`：角色更新在事务内写库后、提交前 `bumpVersion`；after-commit 只清 `AUTH:ROLE:PERMISSIONS` / `旧账号隔离权限缓存键`，**不清成员的 `AUTH:USER:AUTHZ` 快照**。
- `apps/server/libs/identity/src/user/services/user.crud.service.ts:103`：用户更新同样在提交前 bump；after-commit 只有 `dto.roles !== undefined` 时才清用户快照，仅改 `status` 的路径只失效 data scope。
- `apps/server/libs/guards/src/authorization/rbac-authorization.provider.ts:57`：快照命中分支只校验 旧账号隔离维度，不复查用户 `status`、当前 junction 或角色状态；命中权限时也不再回源。
- `apps/server/libs/system/src/menu/menu.service.ts:36`：菜单更新/删除全清，但缓存没有 generation/epoch；并发计算可在清理后回写旧值。
- `apps/server/libs/cache/src/service/authz.cache.ts:141`：Redis bump 发生在 PG commit 之前，存在「新 av + 未提交旧数据」窗口。

**影响**：角色移除、角色菜单撤销、用户禁用后，若恰有请求/刷新落在 bump→commit 窗口，旧权限可被写进新 av 快照并保持到 AT TTL。与「下一次请求即失效」的宣称不一致。

**修复**：authorizationChanged 路径在 after-commit 清理成员/本人用户快照；给权限派生缓存引入全局 generation；写快照时校验 DB 的 `authzVersion`/`updated_at`；补并发测试。

### P1-4 `旧准入强制开关` 只在登录入口生效；观察期跨端会话开强制后仍可刷新

- `apps/server/libs/auth/src/modules/shared/shared.service.ts:61`：`旧隔离强制开关()` 的唯一消费点。
- `apps/server/libs/auth/src/modules/jwt/access-payload.validator.ts:49`：只比较 AT claims × 会话记录，不校验 `按端反推旧隔离维度的函数(ct) === 旧账号隔离维度`。
- `apps/server/libs/auth/src/modules/refresh/shared/refresh.shared.service.ts:870`：刷新只校验「请求声明 × RT 行」并取行 旧账号隔离维度 的策略，不做用户 旧账号隔离维度 校验。
- `shared.service.spec.ts:170` 明确断言观察模式下 `旧账号隔离维度=admin + ct=miniapp` 会落会话/RT/AT。

**影响**：观察期产生的跨端会话在 `旧准入强制开关=true` 后依旧能 refresh 到 7 天绝对上限；强制开关无法追溯清理。

**修复**：在 `validateAccessPayload` 与 `getNewAccessToken` 增加「ct 推导 旧账号隔离维度 必须等于会话/用户 旧账号隔离维度」判据（受 `旧隔离强制开关()` 控制）；或开开关时提供一次性失效（bump av / 清会话）的运维步骤。

### P1-5 登出/踢人后重新登录会「复活」同一 jti，撤销可逆

- `apps/server/libs/auth/src/modules/refresh/shared/refresh.shared.service.ts:536`：无现役行时取「最新历史行」（含已撤销），把 `revoked` 改回 `false`，返回**旧 jti**。
- `apps/server/libs/auth/src/modules/refresh/repo/refresh.repo.service.ts:71`：查询没有 `revoked` 过滤。
- 测试 `refresh.shared.service.spec.ts:239` 把它固定为「复用分支：返回旧 jti」。

**影响**：`signout`/`kick`/改密撤销的 RT 行，在用户同 `(device, clientType)` 重登后旧 jti 重新成为现役句柄；持有旧 `RT_JTI` cookie 的一方在受害者「登出再登录」后重新获得刷新能力；`replace` 也无法真正让旧客户端失效。

**修复**：登录一律生成新 jti/新行；revive 仅允许「未撤销但已过期」的行，或直接删除 revive 分支。

### P1-6 真实客户端与 OAuth 入口没有接三维模型

- **客户端**：`旧 admin 请求拦截器（Round7 已删除）:16` 没有 `x-client-type`；`apps/miniapp/src/http/axios-client.ts:39` 只取 Bearer；`apps/desktop/src/main/loopback.ts:147` 只注入 XFF/Proto。全仓 `apps/admin/src`、`apps/desktop/src`、`apps/miniapp/src` 内没有 `ClientType`/`x-client-type` 生产代码命中。
- **OAuth**：`apps/server/libs/auth/src/modules/google/google.service.ts:211`、`apps/server/apps/api/src/modules/auth/modules/oauth/github/github.controller.ts:157`、`.../gitee/gitee.controller.ts:157` 都调用 `generateAuthTokens(user, deviceId, ctx.em)`，不传 `clientContext`；三个 controller 也没有 `assertEndpointClientAllowed`。

**影响**：`admin-desktop` 的独立 clientType/`require_cap=false` 档位从未在真实桌面壳生效；「四端矩阵」「端可识别」「端级审计」在部署侧不成立；OAuth 是唯一能自助建号的三条链，却完全不受端白名单约束。miniapp 无 RT 存储、无 cookie jar，刷新必 40102。

**修复**：把 `clientType` 写进共享 HTTP 客户端（admin/desktop 固定 `admin-web`/`admin-desktop`，miniapp 固定 `miniapp`），刷新/登出统一带 `x-refresh-token` + `x-device-id`；OAuth 三入口至少「声明非法 → 40099、声明非 admin 旧账号隔离维度 → 40122」。

### P1-7 `x-device-id` header 无持有证明，且未按 clientType 限制

- `apps/server/libs/cookie/src/helpers.ts:64`：`getWalnutAdminDeviceId` 对所有请求接受 `x-device-id`。
- `apps/server/libs/auth/src/modules/jwt/jwt-access.strategy.ts:52`：把该值传给 `validateAccessPayload`，后者用 `AUTH:SESSIONS:<userId>:<deviceId>:<sid>` 判定 AT 在线性。
- `apps/server/libs/guards/src/guards/device.guard.ts:130`：只校验 `d1_` 形态与库内状态，不证明「请求方拥有该设备」。

**影响**：原浏览器模型里 AT 至少还要配一枚签名 `DEVICE_ID` cookie；现在只要知道受害者 deviceId（会话列表、日志、监控数据都可能泄露），AT 即可从任意机器重放并通过 JWT 层。

**修复**：按 AT `ct` 门控 header 设备通道（浏览器端只认签名 cookie）；原生端接入设备证明/密钥绑定；文档标为「未完成的安全档位」。

### P1-8 CSRF 与存储仍未修

- `apps/server/libs/cookie/src/cookie.service.ts:41`：prod `sameSite:'none'` + `secure` + Domain。
- `apps/server/apps/api/src/modules/auth/auth.controller.ts:50`：signout 只凭 RT cookie；`refresh.controller.ts:35` 同样。
- 全仓无 Origin/Referer 校验或 CSRF token。
- `apps/admin/src/store/modules/user/access-token.ts:29`：AT 走持久化 localStorage；`apps/admin/src/store/modules/app/app-security.ts:57`：`AUTH_SESSION_KEY` 持久化。
- `apps/miniapp/src/api/auth-token.ts:36`：`wx.setStorageSync` 明文。

**影响**：跨站登出、强制 RT 轮换/竞争；XSS 一次同时拿到令牌与签名根密钥；小程序明文存储可被端侧工具读取。

**修复**：Web 改 `SameSite=Lax`；OAuth 回调单独 state + 短时 ticket；refresh/signout 校验 Origin/Referer 或加 double-submit CSRF；AT 只放内存、sessionKey 放内存/WebCrypto 不可导出密钥；小程序接端侧安全存储。

### P1-9 OTP 配置与限流残留

- `apps/server/libs/auth/src/modules/otp/otp.setting.service.ts:57,67,77`：仍是 `!!config.newUserSignup/authEnable/sendEnable`，字符串 `"0"` 仍为真。
- seed 值为字符串：`apps/server/db/seed/app_setting.json:72,226`。
- `apps/server/libs/auth/src/modules/google/google.service.ts:140`、`github.service.ts:90`、`gitee.service.ts:90`：用 `=== 0`；Google seed 甚至没有 `newUserSignup` 字段（`app_setting.json:170`），`undefined === 0` 为 false，默认配置 0 从未生效。
- `apps/server/apps/api/src/modules/system/identity/user_identity.controller.ts:91`：身份绑定 `check` 没有 `@OtpDecoratorThrottle`，却会触发发码。

**影响**：写入字符串 `"0"` 时 OTP 认证/发送/注册仍开启；OAuth/Google 的 `newUserSignup` 关闭无效；登录态用户可对任意未绑定邮箱/手机号触发验证码，跨 IP 放大为短信/邮件轰炸。

**修复**：统一 `toSettingBoolean`（仅 `1/"1"/true` 为真）；设置读取合并默认对象；给 `check`/`sendCode` 挂同一 throttle；Google seed 补 `newUserSignup`。

### P1-10 JWT 单密钥/无 kid，refresh 未钉算法

- `apps/server/libs/token/src/token.service.ts:31`：单 secret。
- `apps/server/libs/auth/src/modules/refresh/refresh.strategy.ts:12`：只有 `secretOrKey`，无 `algorithms:['HS256']`；AT 侧已有（`jwt-access.strategy.ts:42`）。

**影响**：密钥轮换只能全量换 secret + 全量下线；RT 验签算法由 token header 决定（实际仍需 secret，属纵深不一致）。

**修复**：key ring + kid；refresh 策略补算法白名单；写轮换运维文档。

### P1-11 在线心跳接受「未过期但已撤销」的 AT

- `apps/server/apps/api/src/modules/app/monitor/user/user.controller.ts:64`：只 `tokenService.verifyAccessToken`（验签+过期），`:123,147` 心跳使用该 userId；不校验 Redis 会话键。
- 同一 AT 在 HTTP 其它端点会被 `validateAccessPayload` 拦下；心跳是例外。

**影响**：已登出/被踢用户的旧 AT 仍可把受害者 userId 写进攻击者 monitor 行，污染在线列表。

**修复**：心跳复用 `validateAccessPayload`（会话存在性 + 绝对上限 + av），或只信任短时 monitor ticket。

---

## 4. P2（一致性/DX/边缘）

### 4.1 Sa-Token 概念语义

- **`require_device` 实际永远按 admin-web**：DeviceGuard 在 JWT 之前（`apps/server/apps/api/src/app/app.module.ts:108`），`apps/server/libs/guards/src/guards/client-profile.ts:21` 未登录一律默认 admin-web，而 `device.guard.ts:116` 是唯一读点。给 miniapp/mobile 配 `require_device=false` 无效；把 admin-web 改 false 会变成所有端一起跳过。
- **`share_token` 只放宽不一致校验**：`apps/server/libs/auth/src/modules/jwt/access-payload.validator.ts:61`、`refresh.shared.service.ts:871` 的唯一作用是不报 40121；会话仍按 `user+device+sid` 查找，另一端起同一 AT 仍 40101。字段名/注释容易让运营误以为真共享。
- **没有墓碑语义**：`packages/platform-any/contract/src/response-code.ts:35` 没有 kick/replaced 专用码；`jwt-access.guard.ts:90` 把其余错误统一成 40101；`revoke_reason` 只写库，不出现在错误 meta/会话列表。客户端无法区分过期/被顶/被踢。
- **`AUTH:MFA:VERIFIED` 仍按设备而非 sid**：`apps/server/libs/cache/src/service/mfa.cache.ts:22`、`mfa.guard.ts:153`；同设备两个 clientType 会话共享一次 MFA 验证。
- **reauth ticket 不绑操作/sid**：`apps/server/libs/auth/src/modules/password/auth-password.service.ts:36,78`，同设备两个会话共享 ticket；MFA ticket 键含 sid，但不绑定具体操作。
- **策略 env 兜底在已迁移库中失效**：`apps/server/libs/auth/src/modules/client/client-policy.service.ts:268` 只在无 DB 行时读 env；迁移 `179344` 种子四行字段全非空，生产改 `AUTH_*` 不变；`AUTH_DEFAULT_ABSOLUTE_TTL_*` 只有删行/置 NULL 才生效。
- **`admin-desktop` 默认策略与迁移种子不一致**：`packages/platform-any/contract/src/client.ts:135` 的 `createDefaultClientPolicy` 给 `requireCap=true`，迁移 `179344:87` 写 `false`，注释却称同源。
- **legacy `session_id=NULL` 清理按设备删**：`refresh.shared.service.ts:730` 的 `legacyDeviceIds` 只按 deviceId 聚合，`revokeSession` 会删该设备所有 clientType 会话；滚动升级窗口内可能误删另一端的 Redis 会话。
- **MFA/TOTP/WebAuthn 轮换解析了 clientContext 但没下传**：`mfa.controller.ts:72`、`totp.controller.ts:121`、`webauthn.controller.ts:115` 只用它决定响应体；`mfa.post.service.ts:53` 调 `getNewAccessToken` 只传 `{ userId }`，刷新链的端校验被跳过。
- **审计的 clientType 取声明而非 AT `ct`**：`log.auth.shared.service.ts:60,172`；OAuth/OPAQUE 成功登录时声明头与 AT ct 不同会不一致。

### 4.2 授权/PDP

- **运行期默认拒绝不成立**：`permission.guard.ts:59` 在 `payloadPermission` 为 nil 时 warn 后 `return true`；未挂权限的 handler 根本不会进入 guard。覆盖门禁只扫 `@Controller`，不扫 `@WebSocketGateway`/动态 handler。
- **`roles.guard` 空数组/缺省 mode fail-open**：`roles.guard.ts:100`，`@HasRole([])` 在 COMBINE 用户上等同「任意已登录用户可过」；数组 + 未设置 mode 时 `canNext` 保持 true。
- **`orRole` 未接线**：`permission-matcher.ts:28` 实现了 `orRole`，但 `permission.guard` 只调用 `matchesWalnutAdminPermissionList`；`@HasPermission` 没有 `orRole` 参数，全仓无生产调用方。
- **`/auth/permissions` 与 Guard 两套计算**：`menu.shared.service.ts:120` + `role.shared.service.ts:37` vs `rbac-authorization.provider.ts:280`；root 路径下 `旧按账号隔离查询菜单的函数` 不筛 status，Provider 筛 status=true，两边权限串可能不同。
- **visitor 权限串可能含写项**：`menu.shared.service.ts:154` 的 visitor 分支仍 `...getStrings(旧隔离菜单)`，未按只读后缀过滤；服务端 guard 会拒绝，但前端会显示写按钮。
- **权限矩阵不是全端点矩阵**：`a3becf76` 实际 48 个 `it`（提交信息写 49），静态 `apiPath` 约 22 个，而扫描到 134 个 HTTP handler；缺少 defaultRole 提权、root 目标改密/清密/锁屏、visitor 设备历史用户、缓存并发、heartbeat 撤销、`@HasRole([])` 等用例。
- **OpenAPI 不表达权限/角色/Device/Sign/CAP**：`swagger.document.ts:28` 只读 `JwtFree`/`JwtOptional` 注入 bearer；没有 `x-walnut-permission` / `x-walnut-role` / `x-walnut-guards`。
- **豁免登记漂移**：`permission-coverage.registry.ts:151` 的 reason 仍写「cache key is userId+device」，P2 后用户级快照是 `AUTH:USER:AUTHZ:<userId>:<av>`；数据权限系统通道登记只有 owner/reason，没有 expiresAt。
- **`user_oauth` 空壳**：`apps/server/apps/api/src/modules/system/identity/user_oauth.controller.ts:1` 无任何方法；`routes.ts:82` 仍导出 `USER_OAUTH` 死前缀。

### 4.3 会话/RT 一致性

- **reuse detection 撤销整设备（跨端）**：`refresh.shared.service.ts:220` 的 `updateRevokedAndReason` 不传 clientType + `revokeSession(userId, deviceId)`；同设备 admin-web + miniapp 并存时，一个旧 miniapp jti 重放会把 admin-web 一起踢掉；`getTokenRevokedByDeviceIdAndUserId` 也不带 clientType。
- **会话列表包含已过期行**：`session-management.service.ts:39` 只筛 `revoked=false`，不筛 `expired_at`；cron 每 2h 才撤过期行。
- **legacy 行不可按 sid 踢**：`sid=null` 无法被 `DELETE /auth/sessions/:sid` 定位。
- **管理员踢人无数据权限**：`apps/server/apps/api/src/modules/app/monitor/user/user.controller.ts:99` 只有 `MONITOR.USER.FORCE_QUIT`；`app-domain/src/monitor/user/user.service.ts:105` 直接 `admin-kick`；`AuthAuditService` 的 `actorId` 全仓无写入点。
- **登录链非 40109 失败留下孤儿 session**：`shared.service.ts:83` 先建 Redis 会话，`:121` 补偿只包住 `generateRefreshToken`；`bindDeviceForUser`/`unlockOnLoginSuccess` 失败无补偿。
- **Redis 会话键丢失后 refresh 仍签发不可用 AT**：`refresh.shared.service.ts:966` + `session.service.ts:94` 的 `touchAuthSessionTTL` 读到 null 时直接 `expire`，不抛错；结果 refresh 200 + 新 AT，但下一次请求 40101。
- **legacy Redis 会话没有 `absoluteExpiresAt`**：`session.service.ts:88` touch 只 `expire`，不回填；JWT 层绝对上限对存量会话恒不触发（RT 行仍兜住，AT 可能多活 ≤15min）。
- **`clientType` 回显自报端**：`refresh.controller.ts:87`、`mfa.controller.ts:100`、`totp.controller.ts:138`、`webauthn.controller.ts:132` 用 `clientContext.clientType`，而 AT 用 RT 行值；观察模式下两者可不一致。
- **`AUTH_RT_REUSE_GRACE_SECONDS=0` 不可配**：`auth.config.ts:8,42` 的 `readNumber` 拒绝 0，回落 10。
- **迁移幂等声明失效**：`1793440000000-MultiClientKernel.ts:81` 的 `INSERT ... ON CONFLICT (client_type)` 在 `179346` 删除 `旧账号隔离维度` 列后若重跑会报错。
- **admin 登出无 try/finally**：`apps/admin/src/store/modules/user/user-auth.ts:552`，`signoutAPI()` 抛网络错误时后续本地清理全部跳过。
- **关键 RT 行为断言不在 prepush/CI**：`apps/server/apps/api/vitest.config.ts:20` 只收 `apps/api/src/**`、`libs/*/src/**`、`architecture/**`；`test/api/**` 与 `test/integration/**` 只在 `test:integration`；prepush 只跑 `turbo run test`。

### 4.4 契约/迁移/工具链

- **`sid` 契约可选、运行时必需**：`packages/platform-any/contract/src/token.ts:8` `sid?: string`；`access-payload.validator.ts:34`、`mfa.controller.ts:77` 均按必需处理。
- **`currentRole` 非空与运行时不一致**：contract `currentRole: string`，但 `sys_user.current_role_id` 可空，签发处用 `as string` 收窄。
- **export/seed 丢 旧账号隔离维度**：`tooling/scripts/src/db/export-pg.ts:102` 的 `sys_user`/`sys_role`/`sys_menu` 反向映射没有 `旧账号隔离维度`；`seed-pg`/`check-seed` 不校验；混合 旧账号隔离维度 库导出再播种会把 app 旧账号隔离维度 塌回 admin。
- **`uq_menu_name` 仍全局唯一**：`menu.entity.ts:16`；未来 app 旧账号隔离维度 同名菜单会撞索引。
- **`user_oauth` 空壳**：见 4.2。
- **`security-tab2`/`linkType`/trust 30 天/TOTP unbind**：`user.me.controller.ts:41` TODO 移除；`user-device.entity.ts:31` `link_type` 无写入/消费；`user_device.repo.service.ts:42` 30 天硬编码；`totp.service.ts:344` unbind TODO。
- **`AUTHZ-14` AT 仍带角色快照**：`token.ts:4` 仍含 `roleIds/roleNames/currentRole/mfaSetup`；av/live 已兜底，但快照膨胀与双源未消。
- **`AUTHZ-21` 语义需澄清**：`mfa.cache.ts:30` TTL=AT、刷新不 touch；`mfa.post.service.ts:46` `trusted=false` 仍写短 TTL verified 缓存。按计划「trusted=false 不写设备信任、verified 缓存绑会话/AT」这其实是闭合的；但与旧审查「false 不写缓存」的表述有歧义，建议文档统一口径。

---

## 5. Sa-Token 概念集成偏差

| Sa-Token 概念                                | 当前实现                                                                                                              | 偏差                                                                                                                                                                          |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `loginType`（账号/权限域）                   | `旧账号隔离维度` 列 + AT claim + 会话值 + RT 行/审计；登录入参没有 旧账号隔离维度，由 `clientType` 映射推导           | 旧账号隔离维度 被客户端形态反向决定；`auth_client_policy` 无 旧账号隔离维度 列，`resolve(旧账号隔离维度, ct)` 实际忽略 旧账号隔离维度；无法表达「同一账号多个入口」之外的组合 |
| `deviceType`（端）                           | `clientType` 进 AT/RT/会话/审计；`admin-web`/`admin-desktop`/`miniapp`/`mobile-app`                                   | 真实客户端不发 `x-client-type`；`admin-desktop` 只在测试中使用；策略按 ct 键唯一                                                                                              |
| `deviceId`                                   | 服务端签发 `d1_...`，cookie（签名）+ header 双通道                                                                    | header 通道无持有证明，且未按 ct 限制                                                                                                                                         |
| `StpLogic` / `StpUtil`                       | 无按账号体系的 StpLogic；单一 `JwtAccessTokenStrategy` + `AuthSharedService`；Nest DI                                 | 与 Sa-Token 静态门面相反，符合 ADR 0020；旧账号隔离维度 隔离只靠 claims/过滤，不是独立逻辑实例                                                                                |
| `SaSession` Account/Token 双层               | 只有 Token-Session 等价物 `AUTH:SESSIONS:<user>:<device>:<sid>`；终端列表从 PG RT 现役行读                            | 没有 Account-Session 聚合；跨端共享的只有账号/角色/权限，不是会话。好处是避免热 key/整包读写                                                                                  |
| `SaTokenDao`                                 | Redis 缓存 + PG RT 仓库两套                                                                                           | 无统一端口，但职责边界清晰（会话在线性 vs RT 生命周期）                                                                                                                       |
| `StpInterface`                               | `AuthorizationProvider`（getRoles/getPermissions/getDataScope）                                                       | `clientType` 参数未使用；`getDataScope` 忽略 旧账号隔离维度（仅 admin 有意义）                                                                                                |
| `SaTokenConfig`                              | `auth_client_policy`（每 ct 一行）+ env 兜底                                                                          | 无 旧账号隔离维度 维度；env 兜底在种子行存在时全失效；`require_device` 实际不按端                                                                                             |
| `kickout` / `replaced` / `disable`           | reject=40109；replace=撤销旧会话+审计 `SESSION_REPLACE`；kick=40101/40102；device ban=40607；user disable=40104/40120 | 无墓碑：客户端无法区分过期/被顶/被踢；replace 的旧 jti 可被 revive 复活                                                                                                       |
| `isConcurrent` / `isShare` / `maxLoginCount` | `allow_concurrent` / `share_token` / `max_sessions` / `on_new_login` / `replace_scope`                                | `share_token` 只放宽校验，不实现共享；`max_sessions` 仅登录时判定                                                                                                             |
| 二级认证 / step-up                           | 旧 `@RequireSensitive`（40119）+ 新 reauth ticket（300s、GETDEL）+ MFA ticket（120s、sid 绑定）                       | ticket 不绑操作/sid（reauth）；MFA ticket 不绑操作                                                                                                                            |
| 多账号 `loginType`                           | `旧账号隔离体系` + 用户/角色/菜单 旧账号隔离维度 过滤                                                                 | app 旧账号隔离维度 无默认角色、无自助注册、无 CRUD；实际仍是单账号                                                                                                            |
| 授予侧通配符 / `*` 仅 root                   | `permission-matcher.ts` 实现并单测                                                                                    | 已对齐；前端 `hasPermission` 仍是精确匹配（文档已登记）                                                                                                                       |
| 默认拒绝 + 覆盖门禁                          | `permission-coverage.drift.spec` + 豁免登记（owner/reason/expiresAt）                                                 | 已对齐；运行期无元数据仍放行，socket 未覆盖                                                                                                                                   |
| 权限缓存分层                                 | 用户快照 `AUTH:USER:AUTHZ:<user>:<av>` + 角色 派生                                                                    | 已对齐；`clientType` 未进入权限面；并发回写窗口                                                                                                                               |
| 审计事件                                     | `[AuthAudit]` 结构化日志 + 进程内计数 + `sys_log_auth`                                                                | 进程内、不跨实例；部分事件缺 ct                                                                                                                                               |

---

## 6. 已确认闭合的修复

| 能力                        | 证据                                                                                                                                                                                                                                                     |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MFA 证明 ticket             | `apps/server/libs/auth/src/modules/mfa/mfa.service.ts:48` 先 `consumeVerificationTicket`；`apps/server/libs/cache/src/service/mfa.cache.ts:68` 键含 userId/deviceId/sessionId、120s、GETDEL；签发点仅 TOTP/WebAuthn 真实成功路径                         |
| MFA 缓存语义                | `mfa.cache.ts:30` TTL 取 AT；`mfa.post.service.ts:35` 只在 `trusted=true` 写设备信任；刷新链不再 touch verified                                                                                                                                          |
| OTP 安全闭环                | `otp.strategy.ts:37` 不打印验证码；`verifyCode.cache.ts:98` Lua 原子比对+失败计数+命中即删；`otp.shared.service.ts:109` 邮件/短信双 channel purpose + 5 次锁定；`otp.service.ts:134` 发送前校验注册开关；`:174` 清 visitor+user 两类码；欢迎短信显式下线 |
| OPAQUE 再认证/忘记口令      | `opaque.user.controller.ts:219,244,278,309,413` register/change-password/forgot 三步；`auth-password.service.ts:86,237` ticket/resetToken 一次性、只存 SHA-256；`opaque.core.service.ts:451,542` 按 userId upsert 并 bump av                             |
| Google FedCM                | `google.service.ts:71` 已绑定→同邮箱复用→按开关建号，写 `user_identity`+`user_oauth`；`google.strategy.ts:34,72,89,113` 远程 JWKS、钉 RS256、校验 `email_verified`、日志只留 sub 摘要；controller 移除 `defaultClosed`                                   |
| `/auth/keys`                | `auth.controller.ts:80` 挂 `@HasRole([ROOT, DEVELOPER], OR)`                                                                                                                                                                                             |
| authzVersion                | `access-payload.validator.ts:75` 比对 av 并覆盖 live 快照；`authz.cache.ts:141` bump；bump 点：user create/update、role service、signout、opaque 改密/清密                                                                                               |
| 角色顺序/visitor            | `role.repo.service.ts:64` 按入参顺序排序；`menu.shared.service.ts:128` 删除 visitor 全菜单；`rbac-authorization.provider.ts:369` visitor 写权限过滤                                                                                                      |
| 数据权限收口（部分）        | `opaque.admin.service.ts:42,59,80` 改密/清密 `assertUserInScope`；`user_lock.controller.ts:247` 锁屏重置同样                                                                                                                                             |
| RT/session 一致性           | `refresh-token.entity.ts:36` 含 sessionId/clientType/absoluteExpiresAt；`shared.service.ts:124` 40109 孤儿 session 补偿                                                                                                                                  |
| RT 三通道                   | `cookie/helpers.ts:78` cookie→header→body；`refresh.controller.ts:46`；浏览器体不回 jti（不自报端时）                                                                                                                                                    |
| 绝对上限                    | 登录写入、行继承、事务内拒绝、会话 TTL 封顶、JWT 兜底；轮换不重置；N2 按端撤销                                                                                                                                                                           |
| reuse detection             | `refresh.shared.service.ts:189` 40124 + 指标 + 审计 + 10s 宽限；RT-01 调用者绑定                                                                                                                                                                         |
| 会话管理 API                | `session.controller.ts` list/revoke/revoke-all 以 userId 为唯一作用域；socket 按 user/device/sid 精确断                                                                                                                                                  |
| Provider/Matcher            | Guard 只依赖 `WALNUT_ADMIN_AUTHORIZATION_PROVIDER`；精确 + 授予侧 `:`/`.` 通配、反向不匹配、`*` 仅 root、AND fail-closed、visitor 只读过滤                                                                                                               |
| 覆盖门禁                    | 扫描 48 controller/134 handler；47 条豁免均有 owner/reason/expiresAt；无权限装饰器即红                                                                                                                                                                   |
| AUTHZ-07 create/update      | `user.crud.service.ts:31,100` 均校验 safe role（UUID 归一）；role create/update 同时拦 root/developer                                                                                                                                                    |
| AUTHZ-30 roles.guard SWITCH | `roles.guard.ts:131` 单角色 SWITCH 看 `currentRoleName`；数组 AND + SWITCH fail-closed                                                                                                                                                                   |

---

## 7. AUTHZ-01~32 闭环矩阵

> 状态口径：闭合 = 代码与测试都能证明目标行为；部分 = 主路径修了但边界/入口仍有缺口；未闭合 = 仍可利用或仍不符合目标。

| 编号     | 状态             | 说明                                                                                        |
| -------- | ---------------- | ------------------------------------------------------------------------------------------- |
| AUTHZ-01 | 闭合             | MFA ticket 消费、120s、GETDEL、sid 绑定；只拿第一因子调 `/auth/mfa/verify` 返回 40115       |
| AUTHZ-02 | 闭合（默认观察） | AT/RT/session 带 ct/av；但 `AUTH_CLIENT_ENFORCE`/`旧准入强制开关` 默认 false                |
| AUTHZ-03 | 闭合             | RT cookie→header→body 三通道；非浏览器回 body                                               |
| AUTHZ-04 | **未闭合**       | 默认 OTP 注册 + visitor 只读通配；见 P0-B                                                   |
| AUTHZ-05 | 闭合             | av 签发/校验；bump 点覆盖角色/状态/改密/全端登出；root/visitor live                         |
| AUTHZ-06 | 闭合             | visitor 全菜单特例删除；Provider 写权限过滤；COMBINE 不再合并全菜单                         |
| AUTHZ-07 | 闭合             | create/update 均 safe-role；但 defaultRole 回落旁路见 P0-A                                  |
| AUTHZ-08 | 部分             | 日志/原子/限次/purpose/remove/发送前校验/欢迎短信已闭合；身份绑定 `check` 无发送限流        |
| AUTHZ-09 | 闭合             | OPAQUE 再认证 + 全端下线；ticket/resetToken 一次性；contract 常量；管理员重置有 scope       |
| AUTHZ-10 | 闭合             | Google 复用/绑定/开关；RS256/JWKS/email_verified；`defaultClosed` 移除；注册开关类型见 P1-9 |
| AUTHZ-11 | 闭合             | `/auth/keys` root/developer；覆盖门禁                                                       |
| AUTHZ-12 | 部分             | 覆盖门禁落地；权限码仍由 `sys_menu.permission` 承载，独立权限表未做                         |
| AUTHZ-13 | 未闭合           | 单 secret 无 kid；refresh 未钉算法                                                          |
| AUTHZ-14 | 部分             | av/live 落地；AT 仍带 roleIds/roleNames/currentRole/mfaSetup                                |
| AUTHZ-15 | 闭合             | client policy + reject/replace/allow + maxSessions；40109 补偿删 session；非浏览器 RT 通道  |
| AUTHZ-16 | 闭合             | RT 行 sessionId；迁移 179343；轮换写/回填                                                   |
| AUTHZ-17 | 部分             | 改密/清密/锁屏重置有 scope；设备→用户反查仍 system 通道无 scope；root 目标无保护            |
| AUTHZ-18 | 部分             | Device/Sign/CAP/MFA 按 policy 消费；原生端 deviceId/Sign 仍只认 cookie                      |
| AUTHZ-19 | **未闭合**       | prod SameSite=None；refresh/signout 无 Origin/CSRF                                          |
| AUTHZ-20 | **未闭合**       | admin localStorage AT/sessionKey；miniapp 明文 storage                                      |
| AUTHZ-21 | 部分             | verified TTL=AT、刷新不 touch；`trusted=false` 仍写短 TTL verified（需统一口径）            |
| AUTHZ-22 | 闭合             | absolute_expires_at；reuse detection 宽限/40124                                             |
| AUTHZ-23 | 未闭合           | security-tab2 / trust 30 天硬编码 / linkType 死列 / TOTP unbind TODO                        |
| AUTHZ-24 | 未闭合           | contract `sid?`；运行时必需                                                                 |
| AUTHZ-25 | 闭合             | 角色变更先 bump 再写、清权限/数据权限                                                       |
| AUTHZ-26 | 部分             | 审计加 client_type；OpenAPI 仍不表达 Device/Sign/CAP                                        |
| AUTHZ-27 | 闭合             | 40109 补偿删除 session                                                                      |
| AUTHZ-28 | 闭合             | 会话 list/revoke/revoke-all；按 sid/全端撤销                                                |
| AUTHZ-29 | **未闭合**       | OTP `!!` + OAuth `===0` + Google seed 缺字段                                                |
| AUTHZ-30 | 闭合             | roles.guard SWITCH 看 currentRoleName；数组 AND + SWITCH fail-closed                        |
| AUTHZ-31 | 未闭合           | 心跳只验签+过期，不查会话键                                                                 |
| AUTHZ-32 | 未闭合           | `user_oauth` 空壳 controller + 死路由前缀                                                   |

---

## 8. 多端能力矩阵

| 端                | 登录                                                    | 刷新                                                                          | 登出           | 踢人                                                    | 绝对过期                             | 跨端隔离                                                |
| ----------------- | ------------------------------------------------------- | ----------------------------------------------------------------------------- | -------------- | ------------------------------------------------------- | ------------------------------------ | ------------------------------------------------------- |
| **admin-web**     | ✅ OPAQUE/OTP                                           | ✅ cookie 通道 + revoke-and-insert；浏览器体不回 jti（不自报端时）            | ✅ 凭 RT 认人  | ✅ 自助 `/auth/sessions*` + revoke-all；设备 force-quit | ✅ 7d，40123，只撤该端               | ⚠ 依赖 `AUTH_CLIENT_ENFORCE`；自报 `miniapp` 可取回 jti |
| **admin-desktop** | ⚠ 后端接受 `admin-desktop`，壳未声明 → 实际按 admin-web | ⚠ loopback 反代 + Domain 剥离；cookie `Secure` 在 `http://127.0.0.1` 需 smoke | ⚠ 同 admin-web | ⚠ 同 admin-web                                          | ✅（按 admin-web 行）                | ❌ 未声明 ct                                            |
| **miniapp**       | ❌ OPAQUE 入口仅 browser；不声明端 → 按 admin-web       | ❌ 服务端通道就绪，端侧无 RT 存储/cookie jar ⇒ 必 40102                       | ❌ 依赖 cookie | —                                                       | ⚠ 服务端就绪，端侧未识别 40123/40124 | ❌ 不声明 ct；无 40121                                  |
| **mobile-app**    | ❌ 无端实现                                             | ❌                                                                            | ❌             | ❌                                                      | ⚠ 服务端就绪                         | ❌                                                      |

> 图例：✅ 闭环；⚠ 部分；❌ 不可用。登录只评端侧闭环；服务端对非浏览器端的 RT 头/body 通道本身已就绪。

---

## 9. 测试有效性评估

### 9.1 做得好的

- 权限矩阵使用真实 `AppModule` + HTTP + PG/Redis，未 mock PermissionGuard/Provider；断言业务错误码（40105/40106/40120/40122/40108）而非只看 HTTP status。
- 覆盖 root 短路、受限委派管理员、普通管理员、visitor-only、visitor+业务角色、多角色 COMBINE、`system:user:*` 冒号通配、`*` 仅 root、精确授权不外扩。
- 撤销即时性、RT 通道、绝对过期、reuse detection、会话列表/按 sid 踢、clientType、Google 复用、reauth 都有真实链路用例。

### 9.2 不足

- `a3becf76` 实际 48 个 `it`（提交信息写 49），静态 `apiPath` 约 22 个，而当前扫描到 134 个 HTTP handler；不是「全端点矩阵」。
- 没有「每个 `@HasPermission` handler 在 least-privilege actor 下必须 40105」的生成式测试；`permission-coverage` 只验证元数据存在，不验证执行。
- 缺少本轮 P0/P1 场景：`defaultRole=root`、root 目标改密/清密/锁屏、visitor 设备历史用户、缓存并发窗口、heartbeat 撤销、`@HasRole([])`。
- 关键 RT 断言（跨端、绝对过期、reuse、40121/40122）都在 `test/api/**` / `test/integration/**`，prepush 只跑 `turbo run test`，默认门禁不执行。
- 四路审计本轮跑的无 DB 单测/drift 全绿（约 300 用例），但这只能说明被覆盖的纯逻辑/静态结构没问题，不能替代 integration/e2e。

---

## 10. 建议修复顺序

### 第 1 批（当天/次日，堵匿名与提权）

1. 默认 `newUserSignup=0`；修 `toSettingBoolean`，统一 `1/"1"/true`。
2. visitor 后缀白名单收口：移除 `getCurrentUser`/`getHistoryUsers`，只保留显式只读授予；设备列表/反查加 scope/角色限制。
3. `defaultRole` 写入层 + `createForAuthUser`/`createUser` 赋值点双重 safe-role 拒绝。
4. 补三条回归：匿名 OTP 注册→设备数据必须拒绝；defaultRole=root→注册必须拒绝；visitor→history-users 必须拒绝/过滤。

### 第 2 批（凭据与会话）

5. RT 响应体是否回 jti 按 RT 行 `client_type` 判定；5 个端点统一 helper。
6. jti 日志摘要化；补「logger 不含 jti」测试。
7. 在 `env-encrypted/` 显式开 `AUTH_CLIENT_ENFORCE=1`；评估 `旧准入强制开关`。
8. 删除/收紧 revive 分支：登录一律新 jti。
9. 心跳复用 `validateAccessPayload`。

### 第 3 批（高角色与缓存）

10. `assertUserInScope` 增加目标角色检查；root/developer 目标仅 root 或 step-up 可通过。
11. 权限缓存 bump 改 after-commit；角色变更清成员快照；加 generation。
12. CSRF：Web 改 `SameSite=Lax` 或 refresh/signout 校验 Origin；评估 AT 内存化。

### 第 4 批（真实端接入）

13. admin/desktop/miniapp 共享 HTTP 客户端注入 `x-client-type`；desktop 固定 `admin-desktop`；miniapp 固定 `miniapp`。
14. miniapp 落 RT 到安全存储，刷新带 `x-refresh-token` + `x-device-id` + `x-client-type`；补 40121-40124 终态处理。
15. OAuth 三入口接 `clientContext`，非法端 40099/40122。

### 第 5 批（P2 清理）

16. OpenAPI 权限/角色/Device/Sign/CAP 扩展；`sid`/`currentRole` 契约收紧；`user_oauth` 实现或删除；security-tab2/linkType/trust TTL/TOTP unbind 清理；policy env 兜底与种子一致性；export/seed 旧账号隔离维度 回填；关键 RT 测试进 CI。

---

## 11. 需运行时验证的清单

| 项                                                            | 为什么需要运行时                         | 建议验证                                                     |
| ------------------------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------ |
| 浏览器 `SameSite=None` 实际效果                               | 静态只能看到配置；浏览器行为决定 CSRF 面 | 跨站 POST refresh/signout，观察 cookie 是否携带              |
| `__Secure-RT_JTI` over `http://127.0.0.1`（desktop loopback） | Chromium 对 loopback 的 trustworthy 判定 | Electron 真机 smoke：登录→刷新→重启                          |
| `x-device-id` 重放可利用性                                    | 需要真实 AT + 受害者 deviceId            | 用他人 deviceId + 自己的 AT 请求受保护端点                   |
| jti revive 的实际影响                                         | 需要 cookie 窃取 + 登出再登录时序        | 旧 cookie 在受害者重登后刷新                                 |
| RLS 运行时                                                    | 迁移存在不等于策略生效                   | 应用角色连库，分别 anonymous/scoped/system 查询注册表/豁免表 |
| 缓存并发窗口                                                  | 需要事务延迟提交 + 并发 refresh/guard    | 延迟 commit 模拟 bump→commit 窗口                            |
| 多实例策略缓存/撤销事件                                       | 60s 进程缓存、无跨实例事件总线           | 两实例，一实例改 policy/踢人，观察另一实例                   |
| 微信真机                                                      | WASM/WebCrypto/cookie 能力               | 真机跑 OPAQUE 能力探测、storage 隔离                         |
| 邮件/SMS 实际投递                                             | 队列/供应商配置                          | 真实邮箱/手机号收码；失败 job 在 failed 集合                 |

---

## 12. 审计边界

- **只读**：四路均未修改任何文件、未 commit/push；本轮最终只由主会话生成这份临时 md。
- **未运行**：服务、PG、Redis、浏览器、微信/Electron、邮件/SMS；未跑 `test:integration` / `test:e2e`；未做真实漏洞利用。
- **已运行**：四路各自的无 DB 单测与架构 drift spec（合计约 300 用例，全绿）；`pnpm walnut contract:permissions` 通过（116 权限码 / 138 实参双向对齐）；对三个 style commit 做过去注释 token 比对，零逻辑差异。
- **行号**：以 `HEAD c5763841` 为准；后续提交会漂移，路径相对稳定。
- **未覆盖**：socket/SSE 的完整鉴权链、RLS 运行时、多实例缓存一致性、真实端侧协议；这些不等于已确认安全。

---

> **最终建议**：先把「默认 OTP 注册 + visitor 只读通配」和「defaultRole=root」两条 P0 堵住，再处理 RT jti 响应/日志与真实端接入。当前不建议对外宣称「多端权限升级已完成」；准确口径是「服务端内核基本落地，真实端与默认配置尚未验收」。
