---
docType: reference
owner: auth
stability: iterating
stabilityReason: 登录与账号域随多端认证演进，页内含轮次与日期注记，待收口后转稳定
---

# 登录与账号域

> **定位**：说明「一个主体如何证明自己是某个账号」的几条登录通道，以及账号、身份、OAuth 绑定在本地数据模型里的落点。
> **读者**：排查登录失败、接入新登录方式、或需要理解 OPAQUE/OTP/OAuth 差异的开发者。
> **权威边界**：端点的完整请求/响应形态与逐条守卫以 [认证全链](../modules/auth.md) §2/§5 为准；本页按安全域组织并补登录到签发令牌的流程图。
>
> **2026-12-16 最终实现状态**：统一 OPAQUE（admin + app；admin-web / admin-desktop / mobile-app / miniapp，
> 端点 `POST /auth/opaque/login/{start,finish,client-error}`，支持 userName / 已验证邮箱 / 已验证手机号
> 解析到 canonical userName；旧 `/auth/opaque/user/login/*` 保留为 admin-web / desktop 兼容别名；
> 新写入 `metadata={format:'opaque-v1',algo:'opaque',version:1}`，**仅 `opaque-v1` 可按 OPAQUE 读取**）、
> 旧 app Argon2id 与任何非 `opaque-v1` 格式**硬切**（不转换 / 不双写 / 不读，`GET /auth/opaque/user/status`
> 返回 `{set,usable,resetRequired}`，经 OTP 重置 / 注册覆盖为 `opaque-v1`；旧格式识别分支已删除，
> 历史迁移 / 审计保留；旧 `/auth/app/password/*` 模块 / 路由 / `app.auth.password` 设置 /
> `@node-rs/argon2` / `LoginChannel.APP_PASSWORD` 已移除（`sys_log_auth` 历史 `password` 值仅为存量
> 审计行保留）；偏好 PATCH 与 OPAQUE 改密均为无权限点的双域自助）、口令强度
> `POST /auth/password/strength/check`（k-anonymity SHA-1 前缀；本地语料 + 可选远端 range，1.8s 超时
> / TTL 缓存 / fail-open；客户端只发送前缀）、**miniapp 经 WXWebAssembly 全量接入 OPAQUE
> （`opaqueClient:true`）与标准 CAP（`capSolver:'cap-wx'`），密码登录 / 设置 / 修改 UI 与强度检查已
> 落地，2027 CAP 等价门禁移除**（legacy 微信默认关闭）、公共注册仅 app realm（admin 自助注册关闭，
> 管理端创建 / 邀请）、`admin-web` / `admin-desktop` 双域且保留按登录方式独立的表单、统一
> `GET /auth/capabilities` 能力探测、扫码中立票 + 严格同域确认、「记住我」保留既有加密保存口令行为
> （所有用户一致，O-10）均已落地并本地提交（2026-12-17 收口共 26 个 commit `eb8ee611..b34d55f5`，未 push；实现批次
> `55c65056..cef6ef77`，其后含清理、文档与 miniapp 波次，详见 git log）。miniapp iOS / Android 真机
> 兼容性、真机 mobile CAP / OPAQUE、旧行宽限期清理仍未完成（DevTools 闭环已通过）；2026-12-17 复审修复后最终自动化
> 门禁通过（`test:security` 92 specs / 805 tests；server unit/architecture 348 文件 / 3477 passed + 1 skipped；
> 详情见[最终收口计划](../../plans/auth-permission-audit-final-closure-plan.md) §7），但未声称全量 integration，
> 三端手工证据为修复波次前基线；详见 [ADR 0043](../../adr/0043-auth-realm-capability-unification-and-unified-opaque.md)、
> [ADR 0044](../../adr/0044-native-cap-strategy-and-miniapp-wxwebassembly-gate.md)、
> [ADR 0045](../../adr/0045-internal-typed-policy-center-evolution.md)、
> [ADR 0046](../../adr/0046-backend-env-config-governance.md)、
> [决策 O-11 / O-12](../../plans/auth-module-audit-2026-12-15-decisions.md) 与
> [realm 计划 §12](../../plans/auth-realm-capability-unification-plan.md)。

## 1. 职责 {#responsibility}

登录与账号域负责四件事：

1. **识别账号**：按用户名、邮箱/手机号、第三方 provider 的用户标识定位 `sys_user`。
2. **证明身份**：统一 OPAQUE 口令（admin + app）、OTP 验证码、Google FedCM、Gitee/GitHub 授权码；旧 app 账号密码已硬切移除。
3. **建立账号关联**：首次 OTP 登录可自动注册；OAuth 首次登录可自动建号并写 `sys_user_identity` / `sys_user_oauth`。
4. **交给令牌层**：所有通道最终调用同一个 `AuthSharedService.generateAuthTokens`，由 [Token 与会话](./token-session.md) 负责 AT/RT、会话与设备绑定。

账号域不负责：全局守卫（见 [设备与请求安全](./request-security.md)）、MFA 绑定（见 [MFA](./mfa.md)）、授权计算（见 [授权](./authorization.md)）。

## 2. 关键表与缓存键 {#tables-and-cache}

| 类型 | 名称                                                                                                   | 作用                                                                                                                                                                                                                             |
| ---- | ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 表   | `sys_user`                                                                                             | 账号主行：`realm`、`user_name`、`status`、`mfa_setup`、`role_mode`、`current_role_id`、`dept_id`                                                                                                                                 |
| 表   | `sys_user_identity`                                                                                    | 身份标识：`type`（`password` / `emailAddress` / `phoneNumber` 等）× `purpose`（`login` / `security` 等）；OPAQUE 的 registration record 在这里                                                                                   |
| 表   | `sys_user_oauth`                                                                                       | 第三方 provider 绑定（Gitee / GitHub 等）                                                                                                                                                                                        |
| 表   | `sys_user_device`                                                                                      | 账号 × 设备绑定与 `trusted` 标记（登录成功时写入）                                                                                                                                                                               |
| 表   | `auth_refresh_token`                                                                                   | 登录成功后写入的 RT 行，含 `client_type` / `realm` / `absolute_expires_at`（详见 [Token 与会话](./token-session.md)）                                                                                                            |
| 表   | `sys_log_auth`                                                                                         | 登录成功/失败审计，含 `client_type` / `realm` 端维度（详见 [审计与指标](./audit-metrics.md)）                                                                                                                                    |
| 缓存 | `AUTH:OPAQUE_STATE:<userName>:<deviceId>:SERVER_STATE`                                                 | OPAQUE `login/start` 的服务端状态，TTL 30 秒（`scope=unlock` / `reauth` 追加 `:UNLOCK` / `:REAUTH`）                                                                                                                             |
| 缓存 | `AUTH:OPAQUE_STATE:<userName>:<deviceId>:SESSION_KEY`                                                  | OPAQUE `login/finish` 派生的会话密钥，30 秒内交给令牌层                                                                                                                                                                          |
| 缓存 | `AUTH:OAUTH_STATE:<nonce>`                                                                             | OAuth `state` 一次性 nonce 与发起设备，TTL 10 分钟                                                                                                                                                                               |
| 缓存 | `AUTH:VERIFY_CODE:visitor:<purpose>:<identifier>` / `AUTH:VERIFY_CODE:<userId>:<purpose>:<identifier>` | OTP 验证码；匿名登录用 `visitor`，登录态自助用 `userId`；purpose 含 `login` / `reauth` / `password-reset` / `identity:<purpose>`；失败计数在 `AUTH:VERIFY_CODE:ATTEMPT:...`，阿里云 BizId 在 `AUTH:VERIFY_CODE:ALIYUN:BIZID:...` |
| 缓存 | `AUTH:REAUTH_TICKET:<userId>:<deviceId>:<sid>:<sha256>`                                                | P1-9 再认证票据（300s，只存 SHA-256；`sid` 绑定当前会话，start 验、change-password/register finish 原子消费）                                                                                                                    |
| 缓存 | `AUTH:PASSWORD_RESET:<sha256>`                                                                         | P1-9 忘记口令重置票据（600s，只存 SHA-256；值含 userId/userName/identifier/type，finish GETDEL 消费）；另用 `AUTH:PASSWORD_RESET:INDEX:<userId>` 保证每用户只留一枚有效票                                                        |
| 缓存 | `AUTH:SESSIONS:<userId>:<deviceId>:<sessionId>`                                                        | 登录会话键（只存 `SHA-256(sessionKey)`），由令牌层写入                                                                                                                                                                           |
| 缓存 | `AUTH:USER:VERSION:<userId>` / `AUTH:USER:AUTHZ:<userId>:<av>`                                         | 授权版本与用户级授权快照，登录时初始化                                                                                                                                                                                           |
| 缓存 | `SYSTEM:DEVICE:<deviceId>`                                                                             | 设备行缓存；登录前必须先完成设备登记                                                                                                                                                                                             |

> **登录没有 `realm` 入参**。服务端只接受 `clientType`（header `x-client-type` → body `clientType` → query → 默认 `admin-web`）。realm 由**账号**决定：身份校验通过后读 `sys_user.realm`（K7a 已落地），会话 / AT / RT 都写这个值，不再从 `clientType` 推导。登录入口只校验「载体 / 通道是否允许该账号域」：四端静态允许域上限均为 `[admin, app]`，`admin-web` / `admin-desktop` 双域已实现；统一 OPAQUE 服务四端（`admin-web` / `admin-desktop` / `mobile-app` / `miniapp`，四端均具备 `opaqueClient`），OTP 服务四端，OAuth admin-only，legacy 微信 app-only（默认关闭）。运行时 `(realm, client_type)` 策略行 `status` / `allowed_login_channels` 只能收窄，读失败 fail-closed（40122）。不一致在身份解析点（自动注册之前）抛 **40137**；token / 会话 / RT 行 / 端点声明之间的不一致才是 **40121**（K6 起无观察开关）。共享 OTP 自动注册只建 `app` 账号（`newUserSignup=1`，授予 `app-user`），已有账号始终保留 `user.realm`；identity 存在但 user 缺失 → 50001。**管理员账号在 `miniapp` / `mobile-app` 走 OTP 会先拿到 admin realm 会话，但必须先完成 MFA（TOTP / 备用码）才能进业务端点（否则 40115）**；miniapp 已支持统一 OPAQUE，旧 app-password 模块 / 路由已移除。`admin-mobile` 已随 K7c 完全移除，不是合法 `clientType`。**注册策略**：公共入口只自助注册 `app`（默认 `app-user`），`admin` 自助注册关闭（管理端创建 / 邀请）。

## 3. 接口清单 {#endpoints}

统一响应壳 HTTP 200 + `body.code`。「守卫要点」只写与默认全链不同的部分，未列出的全局守卫照常执行；完整请求/响应见 [认证全链](../modules/auth.md) §5。

### 3.1 口令、验证码与第三方登录 {#login-channels}

| 方法 / 路径                               | 守卫要点                                                                                                                                                   | 说明                                                                                                                                                                                                              |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST `/auth/opaque/login/start`           | JwtFree + Functional(`app.auth.opaque.authEnable`) + 签名 + 入口白名单（`admin-web` / `admin-desktop` / `mobile-app` / `miniapp`）                         | `{ identifier, identifierType?, start }` → `{ start, identifier }`；userName / 已验证邮箱 / 已验证手机号解析到账号并返回 canonical userName；未传 identifierType 自动识别；服务端状态 30 秒                       |
| POST `/auth/opaque/login/finish`          | JwtFree + Functional + `AuthOpaqueUserGuard` + 入口白名单（`admin-web` / `admin-desktop` / `mobile-app` / `miniapp`）                                      | `{ userName, finish }` → 校验 finish、入口策略（40137 / 40122）、签发 AT/RT；旧 `/auth/opaque/user/login/*` 为 admin-web / desktop 兼容别名                                                                       |
| POST `/auth/opaque/login/client-error`    | JwtFree + 入口白名单（`admin-web` / `admin-desktop` / `mobile-app` / `miniapp`）                                                                           | 记失败登录并恒抛 40103；旧 `/auth/opaque/user/login/client-error` 兼容别名                                                                                                                                        |
| POST `/auth/password/strength/check`      | 公开只读（SignFree / CapFree / DeviceFree）                                                                                                                | `{ prefix }`（5 位 SHA-1 hex）→ `{ prefix, entries: [{suffix,count}] }`；本地弱口令语料 + 可选远端 HIBP range（1.8s 超时 / TTL 缓存 / fail-open）；不落库 / 不记前缀                                              |
| GET `/auth/capabilities`                  | 公开只读（SignFree / CapFree / DeviceFree）                                                                                                                | 载体能力 + 通道可用性（otp / opaque / qr / oauth / wechat）+ 注册策略摘要；旧 `/auth/app/capabilities` 保留且 `password=false`                                                                                    |
| POST `/auth/otp/send`                     | JwtFree + 签名 + Functional(`authEnable`) + `OtpSendFunctionalGuard(setting.sendEnable)` + 动态限流                                                        | 发送邮箱/短信验证码；验证码不进日志                                                                                                                                                                               |
| POST `/auth/otp/verify`                   | JwtFree + 签名 + Functional(`authEnable`) + `OtpGuard` + 认证日志 + `@WalnutTx()` + 入口白名单（`admin-web` / `admin-desktop` / `miniapp` / `mobile-app`） | 解析 `clientType`；入口白名单外 40122；已有身份则登录，否则按 `newUserSignup` 自动注册（目标域仅 `app`）                                                                                                          |
| POST `/auth/google`                       | JwtFree + SignFree + Functional(`app.auth.google.authEnable`) + `AuthGoogleGuard` + 入口白名单（仅 `admin-web` / `admin-desktop`）+ `@WalnutTx()`          | FedCM `credential`；迁移安全键恒 fail-closed（缓存缺键 / 坏形状 / 部分对象 / `authEnable != 1` 均 50301，2026-12-17 复审修复）；解析 `clientType` 并传给 `generateAuthTokens`；同邮箱复用并写 identity/oauth 绑定 |
| GET `/auth/oauth/{gitee,github}/url`      | JwtFree + Functional + 签名 + 入口白名单（仅 `admin-web` / `admin-desktop`）                                                                               | 返回带签名 `state` 的授权 URL；`state` 绑定发起设备；非法声明 40099、其他端 40122                                                                                                                                 |
| GET `/auth/oauth/{gitee,github}/callback` | JwtFree + SignFree + Functional + `OAuth{Gitee,GitHub}Guard` + `@WalnutTx()` + 认证日志                                                                    | 端白名单先于 state 消费/换码；再验 `state`（签名/一次性/设备一致）换 `code`；成功后按入口 `clientType` 签发并 SSE 投递令牌                                                                                        |
| GET `/auth/oauth/{gitee,github}/sse/:fp`  | JwtFree + SignFree；其余全局守卫生效                                                                                                                       | SSE 长连接；频道键由服务端签名的 `DEVICE_ID` 推导，`:fp` 不参与                                                                                                                                                   |

> 上述登录入口（OPAQUE / OTP / Google / Gitee / GitHub）都解析 `clientType` 并声明允许集：OPAQUE 放行四端（`admin-web` / `admin-desktop` / `mobile-app` / `miniapp`），Google / Gitee / GitHub 只放行 `admin-web` / `admin-desktop`，**OTP 放行四端**；非法值 40099、其他端 40122，声明会随 `generateAuthTokens` 写入 AT `ct` / RT 行 / 会话记录。`miniapp` / `mobile-app` 的 OTP / OPAQUE 入口同时承载 admin / app 两个账号域：管理员账号 OTP 后仍需完成 MFA（否则业务端点 40115），app 账号直接进入 app realm。逐入口的声明方式、白名单与 RT 交付形态见 [数据库与接口变更 §3.1](./database-and-api-changes.md#login-entry-matrix)。
>
> **legacy 微信入口**：`/auth/wechat/{login,phone,bind,unbind,phone/change,status}` 由 `WechatController` 注册，只允许 `miniapp`，且 `app.auth.wechat.authEnable=0` 默认关闭（50301）。这是历史 Batch A（迁移 179349）的微信小程序登录/绑定；2026-12-12 方向变更后不再依赖微信外部登录，它不是当前支持的登录方式。app realm 现为手机/邮箱 OTP + 统一 OPAQUE（`miniapp` 已支持统一 OPAQUE 与标准 CAP，旧 app 密码已移除）。

### 3.2 账号维护与口令管理 {#account-password}

| 方法 / 路径                                      | 守卫要点                                                                              | 权限点/说明                                                                                                                                    |
| ------------------------------------------------ | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| GET `/auth/opaque/user/status`                   | JWT + 入口白名单（`admin-web` / `admin-desktop` / `mobile-app` / `miniapp`）+ MFAFree | 返回 `{ set, usable, resetRequired }`；非 `opaque-v1`（缺失 metadata / 旧 `app-password-v1` / 未知格式）/ 停用 / 未验证 → `resetRequired=true` |
| POST `/auth/opaque/user/register/start`          | JWT 生效（无 Free）+ reauth ticket（新增写入 `opaque-v1`）                            | 已登录用户补挂口令；P1-9 起必须带 `reauthToken`（旧口令或 OTP 证明）；双域自助                                                                 |
| POST `/auth/opaque/user/register/finish`         | JWT 生效 + `@WalnutTx()` + 票消费                                                     | 按 `userId` upsert password identity（`opaque-v1`）；成功后**全端下线** + 授权版本 INCR                                                        |
| POST `/auth/opaque/user/change-password/start`   | Functional(`app.auth.opaque`, `change`) + reauth ticket                               | 无权限点；双域自助（admin / app，仅当前 `userId`）                                                                                             |
| POST `/auth/opaque/user/change-password/finish`  | Functional + `@WalnutTx()` + 操作日志 + 票消费                                        | 无权限点；同上（改密后全设备撤 RT + 授权版本 INCR）                                                                                            |
| POST `/auth/opaque/user/reauth/start`            | JWT + `@WalnutTx()`                                                                   | 旧口令 OPAQUE 交换第一腿（`scope=reauth`，不签发 token）                                                                                       |
| POST `/auth/opaque/user/reauth/finish`           | JWT + `@WalnutTx()`                                                                   | 验证旧口令 → 一次性 `{ reauthToken, expiresIn }`（300s）                                                                                       |
| POST `/auth/opaque/user/reauth/otp/send`         | JWT + OTP `sendEnable` + 动态限流                                                     | 向本人已验证登录身份发码（purpose=`reauth`；含 legacy 行重置路径）                                                                             |
| POST `/auth/opaque/user/reauth/otp/verify`       | JWT + OTP 动态限流                                                                    | 验码 → `{ reauthToken, expiresIn }`                                                                                                            |
| POST `/auth/opaque/user/password/forget/send`    | JwtFree + Functional(`forget`) + OTP send 开关 + 限流                                 | 忘记口令发码；账号不存在/停用**静默 no-op**（不可枚举）；admin / app 双域                                                                      |
| POST `/auth/opaque/user/password/forget/start`   | JwtFree + Functional(`forget`)                                                        | 验码 → `{ start, resetToken, userName, expiresIn }`（resetToken 600s）                                                                         |
| POST `/auth/opaque/user/password/forget/finish`  | JwtFree + Functional(`forget`) + `@WalnutTx()`                                        | 写新口令（`opaque-v1`，覆盖 legacy 行）+ 全端下线 + authzVersion INCR（resetToken 一次性）                                                     |
| POST `/auth/opaque/admin/password/update/start`  | 全链                                                                                  | `system:user:pass:update`                                                                                                                      |
| POST `/auth/opaque/admin/password/update/finish` | `@WalnutTx()` + 操作日志                                                              | 同上；目标用户全设备下线 + 授权版本 INCR                                                                                                       |
| POST `/auth/opaque/admin/password/clear`         | `@WalnutTx()` + 操作日志                                                              | `system:user:pass:clear`；删 password identity 并触发 `security-policy` 全端下线                                                               |

> 当前默认开启的新用户注册匿名 HTTP 通道是 OTP（微信链默认关闭：`app.auth.wechat.authEnable=0`、`newUserSignup` 仍为 1，不算当前能力）；OPAQUE register 的语义是「已登录用户补挂口令」。这条边界在 [认证全链](../modules/auth.md) §6 的 P1-14 有完整说明。P1-9 起 register/change-password 的各端点都要求一次性再认证 ticket；忘记口令走匿名 `password/forget/{send,start,finish}`（OTP → OPAQUE 重置）。
>
> **2026-12-16 已实现（ADR 0043，P2 / P3 + miniapp 波次）**：统一 OPAQUE 登录 `POST /auth/opaque/login/{start,finish,client-error}`
> 支持 userName / 已验证邮箱 / 已验证手机号（服务端解析到账号后返回 canonical `userName`；登录不带
> realm；未传 `identifierType` 自动识别）；旧 `/auth/opaque/user/login/*` 保留 admin-web / desktop
> 兼容别名；新写入 / 注册记录格式为 `opaque-v1`，**仅 `opaque-v1` 可按 OPAQUE 读取**（缺失 metadata /
> 旧 `app-password-v1` / 未知格式一律不被读取，统一 40103 等时假计算，`GET /auth/opaque/user/status`
> 返回 `resetRequired=true`，经 OTP 登录后首设或「忘记口令」重置并覆盖为 `opaque-v1`）；
> 忘记口令 / 首设 / 改密双域开放；`/auth/app/password/*` 模块 / 路由 / `app.auth.password` 设置 /
> `@node-rs/argon2` 已移除，旧身份行保留为惰性残留（宽限期后清理为运营动作，尚未执行）；旧格式识别
> 分支已删除，历史迁移 / 审计保留；`app.auth.opaque` 为全局开关，`(realm, clientType)` 收窄走策略
> `allowed_login_channels`；**miniapp 经 WXWebAssembly 适配具备 `opaqueClient:true`，已接入统一
> OPAQUE / 密码登录 / 设置 / 修改 UI**（与原 CAP 等价门禁一并全量上线）；口令强度检查走
> `POST /auth/password/strength/check`（客户端只发 SHA-1 前缀，检查器故障 fail-open）。

## 4. 流程图：登录到 AT/RT 签发 {#login-flow}

下图把几条登录通道收敛到同一个令牌装配点，`realm` / `clientType` 走实线：端上下文从请求解析，进入策略与会话记录，再写进 AT/RT claims。

```mermaid
sequenceDiagram
  autonumber
  participant C as 客户端
  participant G as 全局 Guard 链
  participant CH as 登录通道
  participant CTX as resolveClientContext
  participant A as AuthSharedService
  participant CP as AuthClientPolicyService
  participant R as Redis
  participant P as PostgreSQL

  C->>G: 登录请求（DEVICE_ID + 签名 + x-client-type）
  G->>G: IP / Security / Device / Risk / CAP
  alt 风控不可用且命中凭据面
    G-->>C: 40667 NOT_ACCEPTABLE_RISK_UNAVAILABLE
  else 守卫通过
    G->>CH: 进入具体登录通道
    CH->>CTX: header → body → query，未声明默认 admin-web
    CTX-->>CH: { clientType, isBrowser }
    alt 入口不允许该端（OPAQUE / OTP 放行四端；OAuth 仅 admin-web / admin-desktop）
      CH-->>C: 40122 CLIENT_NOT_ALLOWED
    else 入口允许
      CH->>P: 校验 sys_user / sys_user_identity / sys_user_oauth
      Note over CH: OTP 新用户且 newUserSignup=0 → 40108（建号前拒绝）<br/>开关打开时 app realm 建号并授予 app-user
      alt 身份不匹配或未绑定
        CH-->>C: 40103（OPAQUE/OTP）或 40107（OAuth）
      else 身份有效
        CH->>A: generateAuthTokens(..., clientContext)
        A->>A: realm 取自账号 user.realm（K7a）
        alt 载体 / 通道不允许该账号域
          A-->>C: 40137 IDENTITY_REALM_CONFLICT（K7a）
        else 通过
          A->>CP: resolve(userRealm, clientType)（DB 优先，60s 缓存）
          CP-->>A: policy（TTL / 并发 / on_new_login / require_*）
          A->>A: applyNewLoginPolicy（reject/replace/allow）
          alt policy=reject 且同 (user, device, clientType) 已有现役 RT
            A-->>C: 40109 DUPLICATE_AUTH
          else 允许签发
            A->>R: AUTH:SESSIONS 写 realm / clientType / absoluteExpiresAt
            A->>R: 读 AUTH:USER:VERSION，写 AUTH:USER:AUTHZ:<userId>:<av>
            A->>P: INSERT auth_refresh_token（client_type / realm / absolute_expires_at）
            A->>P: bind sys_user_device
            A-->>C: AT（realm + ct + sid + av）
            alt 浏览器 / 桌面壳
              A-->>C: RT_JTI cookie（HttpOnly）
            else 小程序 / 原生 App
              A-->>C: 响应体 refreshToken（jti），端侧安全存储
            end
          end
        end
      end
    end
  end
```

关键点：

- **登录前必须先有设备**：`POST /system/device/initial` 下发服务端签发的设备 id；浏览器/桌面壳读签名 `DEVICE_ID` cookie，非浏览器端读 `x-device-id` header；缺失或形态非法时 Device Guard 直接 40605，登录端点也不例外（详见 [设备与请求安全](./request-security.md)）。
- **OPAQUE 的服务器状态只活 30 秒**：`login/start` 与 `login/finish` 之间必须完成浏览器端计算；失败即 40103，状态不可复用。
- **OPAQUE 双域、四端可用**：统一 `login/finish` 的入口白名单是 `admin-web` / `admin-desktop` / `mobile-app` / `miniapp`（四端均具备 `opaqueClient`）；admin / app 账号均可登录，realm 取账号 `user.realm`，策略行 `status` / `allowed_login_channels` 可收窄（40122）。
- **OTP 同时服务四端与两个 realm**：`/auth/otp/{send,verify}` 的入口 metadata 放行
  `admin-web` / `admin-desktop` / `miniapp` / `mobile-app`（realm 声明 `admin` + `app`）。
  `admin` 账号走 OTP 会先拿到 admin realm 的 AT/RT，但 `mfaSetup=true` 且本设备未证明时
  业务端点由 MFA Guard 拦 **40115**；必须先完成 TOTP / 备用码的 MFA verify（轮换 AT/RT，
  `mfaVerified=true`）才进入业务面。`miniapp` / `mobile-app` 的原生 pre-auth 由
  `@NativePreAuth` 表达。通道 / 载体静态允许域不允许账号 realm 时在身份解析点拒绝 **40137**，
  不签发任何 AT/RT；统一 OPAQUE 与 OTP 双域，不再存在 app 账号密码通道。验证码一次性
  （邮箱原子 get-and-delete + 失败计数；短信由阿里云一次性校验）。
- **app realm 自助注册不是「一律在建号前拒绝」**：OTP 首次登录且 `newUserSignup=1` 时会建号并授予 `app-user`（SELF、零菜单）；对应通道 `newUserSignup=0` 时新用户建号分支抛 40108，不会产生用户行；identity 存在但 user 缺失 → **50001**（数据完整性，不再复用 40108）。
- **OAuth 的 `state` 是签名 + 一次性 nonce + 设备绑定**：篡改、重放、跨设备都受控 40000，不进入外部 token 交换。OAuth/Google 入口同时解析 `clientType`（非法 40099、非 admin 端 40122），并把入口上下文传给 `generateAuthTokens`（AT `ct` / RT 行 / 会话同源）。
- **Google 不再依赖 `defaultClosed`（P1-10，2026-12-11；2026-12-17 复审收紧）**：`app.auth.*` 等迁移安全键整体 fail-closed —— 缓存缺键、坏 JSON、部分对象（如只有 `{"authEnable":1}`）、字段非法或 `authEnable != 1` 均 50301；通用前端 functional 键仍保持缺省放行。登录按「已绑定 sub → 同邮箱复用并补绑 → 按 `newUserSignup` 建号」解析；id_token 走远程 JWKS 且强制 `email_verified === true`。
- **忘记口令是「重置」不是「登录」**：匿名 OTP 通过后只换取一次性 resetToken（600s），不签发 AT/RT；finish 写新口令后 `security-policy` 全端下线。账号不存在/停用时 send 静默 no-op，避免匿名端点变成账号枚举器。

## 5. 失败模式与错误码 {#errors}

| 码    | 含义                          | 常见触发                                                                                                                                                                                                                |
| ----- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 40103 | 用户名或密码错误 / 登录链失败 | OPAQUE 用户不存在、未设置口令、非 `opaque-v1` 行（缺失 metadata / 旧 `app-password-v1` / 未知格式，不按 OPAQUE 读取，等时假计算）、`finish` 校验失败、`client-error` 上报（端点恒抛 40103）；状态查询为 `resetRequired` |
| 40107 | OAuth 认证失败                | Google id_token 签名/issuer/audience/`email_verified` 校验失败（当前生产抛出点只有 Google strategy）                                                                                                                    |
| 40108 | 系统已禁止注册                | 新用户建号分支对应通道 `newUserSignup` 关闭；OTP identity 存在但用户不存在；Google 同邮箱身份未验证/停用、绑定行或身份指向的用户不存在；不是「app realm 一律拒绝」                                                      |
| 40109 | 重复认证                      | 显式 `on_new_login=reject`（2026-12-19 起默认 `replace`：同端新设备登录替换旧设备）且同 `(userId, deviceId, clientType)` 已有未撤销 RT；先登出或换设备                                                                  |
| 50301 | 端点不可用                    | functional 开关显式关闭（`authEnable` / `sendEnable` / OPAQUE 子开关）；或迁移安全键缓存缺键 / 坏形状 / 部分对象（fail-closed，2026-12-17 复审修复）                                                                    |
| 40000 | 参数/业务错误                 | OAuth `state` 缺失、验签失败、重放、跨设备；OTP 错码（`business.auth.verifyCodeError`）、`type` 非法；`gender: null`（受控参数错误）                                                                                    |
| 50000 | 未预期错误                    | Gitee/GitHub 授权码换 token 失败：passport 原样抛错，当前未包装成 40000                                                                                                                                                 |
| 40605 | 设备不可接受                  | 登录前没有合法 `DEVICE_ID` cookie / `x-device-id` header                                                                                                                                                                |
| 40667 | 风控不可用                    | 凭据面 fail-close 清单中的登录/刷新/握手端点无法完成风险评估                                                                                                                                                            |
| 40120 | 授权版本落后                  | 登录签发 AT 期间角色/状态变更；`generateAuthTokens` 会删刚建会话并拒绝                                                                                                                                                  |
| 40121 | 端不匹配                      | token / 会话 / RT 行 / 端点声明不一致（K6 起无条件拒绝）；登录入口的账号域冲突先返回 40137                                                                                                                              |
| 40122 | 端不被允许                    | 登录入口白名单不允许该 `clientType`（Google / Gitee / GitHub 只放行 `admin-web` / `admin-desktop`；OPAQUE / OTP 放行四端）；或端策略 `status=false` / `allowed_login_channels` 收窄 / 读失败                            |
| 40137 | 跨 realm 身份冲突             | 账号 `realm` 不被当前载体 / 登录通道静态允许域允许（四端静态上限均为 `[admin, app]`，OPAQUE / OTP 双域后仅通道 / 载体不符时触发；策略行收窄走 40122）                                                                   |
| 40122 | 端 / 策略不允许               | 载体不在通道允许集、`(realm, clientType)` 策略 `status=false` 或通道白名单关闭（观察 / 回滚时通过 admin 策略 API 停用对应端）                                                                                           |

## 6. 测试覆盖 {#tests}

| 层         | 文件                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| API        | `apps/server/apps/api/test/api/auth/auth-p1.api-spec.ts`、`auth-session.api-spec.ts`、`authz-p0.api-spec.ts`、`jwt-guard.api-spec.ts`、`api/auth/opaque/opaque-admin.api-spec.ts`、`api/auth/opaque/password-forget.api-spec.ts`、`api/auth/opaque/unified-opaque.api-spec.ts`（统一登录 / legacy 硬切 / 口令强度 / 旧路由 404 / 能力端点）、`api/auth/otp/otp.api-spec.ts`、`api/auth/otp/otp.app-realm.api-spec.ts`、`api/auth/qr/qr-login.api-spec.ts`、`api/auth/qr/qr-q3.api-spec.ts`、`api/auth/oauth/external-oauth.api-spec.ts`                |
| 集成（PG） | `apps/server/apps/api/test/integration/auth/auth.login-chain.pg.int-spec.ts`（含 Google 同邮箱复用 / 重复登录 / 注册关闭）、`user.identity.oauth.pg.int-spec.ts`、统一 OPAQUE / 策略 / QR 相关 PG/Redis 定向规格                                                                                                                                                                                                                                                                                                                                       |
| 纯单测     | `apps/server/libs/auth/src/modules/client/__tests__/client-context.spec.ts`、`client-policy.service.spec.ts`、`modules/admission/__tests__/auth-policy.resolver.spec.ts`、`modules/password/__tests__/auth-password.service.spec.ts`、`modules/password-strength/__tests__/password-strength.service.spec.ts`、`modules/opaque/user/__tests__/opaque.login.service.spec.ts`、`modules/opaque/core/__tests__/opaque.core.service.spec.ts`、`modules/otp/shared/__tests__/otp.shared.service.spec.ts`、`modules/shared/__tests__/shared.service.spec.ts` |
| 守卫       | `apps/server/libs/guards/src/guards/__tests__/functional.guard.spec.ts`、`cap.guard.spec.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 接口测绘   | `apps/server/apps/api/test/api/ENDPOINTS.md` §2（auth）与 §4（external OAuth）                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

## 7. 关联 ADR 与计划 {#related}

- [ADR 0039：多端客户端选型](../../adr/0039-multi-end-client-selection.md) —— 桌面端 UA 白名单与端形态。
- [后端多端认证与权限升级计划](../../plans/auth-multi-client-upgrade-plan.md) —— P1-1（realm）、P1-2（clientType）、P1-3（client policy）、P1-4（RT 多通道）、P1-7（端级 guard 档位）、P1-9（OPAQUE/OTP 收口）、P1-10（Google 补全）已落地；realm 权威已由 K7a 收口到账号（不再是 `clientType` 推导）。app realm 的 OTP 与统一 OPAQUE 见 [realm 能力矩阵统一计划](../../plans/auth-realm-capability-unification-plan.md) §12 与 [决策 O-11](../../plans/auth-module-audit-2026-12-15-decisions.md)（旧 app-password 历史计划见 [App realm 登录计划](../../plans/auth-app-realm-otp-plan.md)，B4 已被硬切取代）；`miniapp` / `mobile-app` 的 admin 登录（OTP + MFA）与 `admin-mobile` 删除见 [账号定 realm（K7）计划](../../plans/auth-realm-from-account-plan.md)（K7c 已完成（自动化））。
- [认证全链](../modules/auth.md) —— 端点细节、已知缺陷编号与逐条守卫。
- [OPAQUE 认证](../../shared/opaque.md) —— 协议侧的两段握手。
- **登录方向（2026-12-12）**：不再依赖微信外部登录；`/auth/wechat/*` 与微信代码是 **legacy / 默认关闭**（`app.auth.wechat.authEnable=0`，历史 Batch A，迁移 179349），不是当前登录方式，也不是「未接线」。app 默认角色 `app-user` 已随 179349 落地；admin 浏览器 AT 内存化与小程序端侧存储欠账仍按 [Token 与会话](./token-session.md) 的口径处理。
