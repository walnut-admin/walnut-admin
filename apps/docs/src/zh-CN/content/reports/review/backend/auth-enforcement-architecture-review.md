# 认证 / 权限 / 旧账号隔离体系 / 端 / 会话 / 数据权限：判定点架构测绘

> **状态**：只读架构测绘 · 2026-12-12 · 基线 `HEAD fcbf6e3b` + 工作区未提交改动（行号按工作区文件）。
> **方法**：只读源码，不启动服务、不连 PG/Redis、不跑集成测试；逐个 guard / strategy / controller / service 追判定点。
> **范围**：`apps/server/libs/guards`、`apps/server/apps/api/src/middleware`、`apps/server/apps/api/src/modules/auth`、`apps/server/libs/auth`、`libs/token`、`libs/cookie`、`libs/system/src/data-scope`、`libs/identity`、`packages/platform-any/contract`、`apps/api/test/architecture`。
> **不包含**：admin / miniapp / desktop 客户端实现（仅作为「真实端行为」的对照结论引用现有审计文档）、socket 网关细节、数据库迁移 DDL。
> **敏感信息**：本文不记录任何 secret / token / sessionKey / jti / openid / 手机号原文，只引用字段名与文件行号。
>
> **后续进展（2026-12-13）**：本文提出的判定点收口已由 **K0–K6 落地**（`AuthContext` /
> `AdmissionGuard` / `AuthPolicyService` / 声明式元数据 / `EnforceAll` / default-deny）；
> **K7a（账号定 旧账号隔离维度）已完成**，K7b（策略 / 守卫 / 义务）已完成，K7c（放开 admin 旧账号隔离维度 / 移除 admin-mobile）已完成（自动化；真机 / DevTools 证据待补）。文中「旧账号隔离维度 由 `clientType`
> 推导」「`旧准入强制开关` 观察模式」等描述是**测绘时基线**，已被 K6 / K7a 取代；
> 现状见 [Auth 路线图](../../../roadmap/auth.md)。本文保留原始判定点清单作为重构输入证据。
>
> **2026-12-16 追记**：自服务权限 `MePermissions.AUTH.OPAQUE.CHANGE_PASSWORD` 与 `USER.PREFERENCE.*`（偏好 PATCH 4 项）已在 auth 收口清理中移除；相应端点现为无权限点多端自助。下表中对应行已就地标注，原文保留为测绘时快照。

---

## 0. 一句话结论

**判定点不缺，缺的是「判定点归属的唯一性」。**

同一语义（旧账号隔离维度、clientType、session、device、root、visitor、permission、data scope）在 4–10 个位置各自实现，
每处的**输入来源、默认值、失败模式、开关**都不同；新增端点只要「不挂装饰器」就能合法地少走若干判定。
所以 review 每一轮都能找到「这一层与那一层没对齐」——不是某个人漏看，而是**没有一个地方能回答「这个请求的主体事实是什么」**。

---

## 1. 请求生命周期：判定发生在哪一层、什么顺序

### 1.1 端到端流程（含 Auth 判定层）

```mermaid
flowchart TD
  subgraph MW["Middleware 链 (middleware.module.ts:26-60)"]
    M1[Favicon / I18n / Id / Version / Timezone / Language]
    M2["IpMiddleware: realIp ← X-Forwarded-For/X-Real-IP"]
    M3["UserAgentMiddleware: isBot / isPostman / isSuspicious"]
    M4["BlacklistPathMiddleware: 永久黑名单路径"]
    M5[XSS / CSP]
    M6["SessionMiddleware: cookie-session (第二套 session 容器)"]
    M7["CookieParserMiddleware: 签名 cookie 解签"]
    M8[Fingerprint / Cors / Compression / Helmet / ResponseTime / Logger]
    M1 --> M2 --> M3 --> M4 --> M5 --> M6 --> M7 --> M8
  end

  subgraph G["全局 APP_GUARD 序列 (app.module.ts:100-156 + tech.module.ts:38-41)"]
    P1["1 IP"]
    P2["2 Security (UA / 路径 / bot)"]
    P3["3 Device"]
    P4["4 Risk (pre-auth)"]
    P5["5 CAP (pre-auth)"]
    P6["6 JWT (passport-jwt + validateAccessPayload)"]
    P7["7 Risk (post-auth, 同类第二实例)"]
    P8["8 CAP (post-auth, 同类第二实例)"]
    P9["9 MFA"]
    P10["10 Sign"]
    P11["11 Lock"]
    P12["12 Throttler"]
    P1 --> P2 --> P3 --> P4 --> P5 --> P6 --> P7 --> P8 --> P9 --> P10 --> P11 --> P12
  end

  subgraph RG["路由级 UseGuards（装饰器自下而上，晚于全局）"]
    R1["AuthRequestOriginGuard / JwtRefreshGuard (refresh, signout)"]
    R2["AuthRefreshEntryGuard (mfa / totp / webauthn verify)"]
    R3["AuthOpaqueLoginThrottleGuard / OtpGuard / OAuth*Guard / AuthOpaqueUserGuard"]
    R4["WalnutAdminGuardPermission / Role / VisitorDeny / Sensitive / SensitiveTarget"]
    R5["AppKeyCurrentGuard（条件权限：仅 RSA_PAIR）"]
  end

  subgraph IC["Interceptor"]
    I1["WalnutAdminInterceptorResponseSuccess"]
    I2["ALSRequestInterceptor: getDataScope → RLS settings → ALS"]
  end

  subgraph SIDE["Handler / Service 内的补丁式判定"]
    X1["resolveClientContext + assertEndpointClientAllowed"]
    X2["wechat-auth / opaque / otp 服务层 旧账号隔离维度 复核"]
    X3["MiniAppSignController: user.ct 白名单"]
    X4["DataScopeService.assertUserInScope / isUserInScope"]
    X5["assertTargetUserProtected / assertNoSafeRoleAssignment"]
  end

  C[Client] --> M1
  M8 --> P1
  P12 --> R1
  R5 --> I1
  I2 --> PP["Pipe: ValidationPipe / 参数 pipe"]
  PP --> H[Handler]
  H --> S[Service]
  S --> DB[("PostgreSQL + RLS")]

  H -.-> X1
  S -.-> X2
  S -.-> X3
  S -.-> X4
  S -.-> X5
```

### 1.2 时序上的三个关键事实

1. **判定发生在 Controller 之前的部分只覆盖「全局 × 路由级」**。
   `Device / Risk(pre) / CAP(pre) / JWT / Risk(post) / CAP(post) / MFA / Sign / Lock` 都在 handler 之前
   （`app.module.ts:100-156`）。但 **`resolveClientContext` + `assertEndpointClientAllowed` 在 handler 里**，
   `wechat-auth` 的 旧账号隔离维度 复核在 service 里（`wechat-auth.service.ts:742-754`），
   `DataScopeService.assertUserInScope` 在 service 里（`opaque.admin.service.ts:46/63/95`、`user_lock.controller.ts:275`），
   `assertNoSafeRoleAssignment` 在身份写路径里（`user.repo.service.ts:182`、`user.shared.service.ts:64`）。
   ⇒ **「Controller 之前」不是完整的判定边界**。

2. **全局 guard 分两段，但两个「同类」实例没有 phase 参数**。
   `app.module.ts:113-138` 把 `WalnutAdminGuardRisk` 与 `WalnutAdminGuardCap` 各注册两次；
   `guard-order.drift.spec.ts:20-33` 只校验类名序列，不校验「第 4 位一定是 pre-auth、第 7 位一定是 post-auth」。
   两个实例靠 `request.user` 是否存在自行分叉（`risk.guard.ts:83`、`cap.guard.ts:280`），
   一旦顺序被调整（例如把 CAP 提前到 JWT 之前），**语义会静默反转**。

3. **同一层的判定输入并不一致**。
   `Device` 读 `resolveGuardRequestClientType(request)`（`device.guard.ts:118`）——已登录读 AT 的 `ct`，未登录强制 `admin-web`；
   `JWT` 读 passport 解出的 payload 再与 Redis 会话记录比对（`access-payload.validator.ts:131-212`）；
   `Sign` 读 `req.body` / `req.url` / cookie / AT `sid`（`sign.guard.ts:145-203`）；
   `MFA` 读 AT 的 `mfaSetup` / `mfaVerified` 与 Mongo 时代遗留的 device+sid 缓存（`mfa.guard.ts:134-172`）。
   **没有任何一层把「本次请求的主体事实」写成一个不可变对象**。

---

## 2. 判定点清单

> 列说明：「层」= middleware / guard / interceptor / handler / service / DB；
> 「失败模式」= `fail-closed`（拒绝）/ `fail-open`（放行）/ `observe-only`（只告警）/ `degrade`（降级但留痕）。
> 所有行号按工作区文件。

### 2.1 Middleware 层

| #   | 文件:line                                     | 判定内容                                                     | 元数据来源                                           | 失败模式                         | Controller 之前        |
| --- | --------------------------------------------- | ------------------------------------------------------------ | ---------------------------------------------------- | -------------------------------- | ---------------------- |
| M1  | `middleware.module.ts:26-60`                  | 全部中间件的装配顺序（logging 最后、cookie 在 CORS 前）      | 硬编码数组                                           | —                                | 是                     |
| M2  | `session.middleware.ts:21-25`                 | `cookie-session` 容器（与 AuthSession 并存的第二套 session） | `app.session.secret` / RT TTL                        | 缺失即新建空 session             | 是                     |
| M3  | `cookieParser.middleware.ts:10-12`            | 签名 cookie 解签（DEVICE_ID / RT_JTI / SIGN_TICKET / CAPJS） | `app.cookie.secret`                                  | 解签失败 → `false`（下游需归一） | 是                     |
| M4  | `ip.middleware.ts:23-26`                      | `realIp`：header 优先、不校验跳数                            | `X-Forwarded-For` / `X-Real-IP`（部署由 nginx 覆写） | 直连暴露时攻击者可控             | 是                     |
| M5  | `user-agent.middleware.ts:30/34/37`、`:61-63` | `isBot` / `isPostman` / `isSuspicious`                       | UA 字符串；isPostman 受 `isDev` 门                   | 生产恒 false                     | 是                     |
| M6  | `blacklist-path.middleware.ts:41-44`          | 永久黑名单路径 → `addToPermanentBlackList` + 40610           | `isWalnutAdminBlacklistedPath` + 配置前缀            | fail-closed                      | 是（未命中路由也覆盖） |
| M7  | `cors.middleware.ts`（同目录）                | CORS 白名单                                                  | `middleware.cors.allowOrigin`                        | 由配置决定                       | 是                     |

### 2.2 Guard 层（全局，按执行顺序）

| #   | 文件:line                             | 判定内容                                                                          | 元数据来源                                                                 | 失败模式                                         | Controller 之前 |
| --- | ------------------------------------- | --------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------ | --------------- |
| G1  | `ip.guard.ts:21-38`                   | IP 黑名单（含扫描路径自动拉黑）                                                   | `SharedIpService.isIpBlacklisted`                                          | fail-closed（40600）                             | 是              |
| G2  | `security.guard.ts:77-136`            | UA 存在 / 黑名单路径 / bot / 桌面壳 token / suspicious / OS 白名单 / 浏览器白名单 | UA + settings 缓存 + `@walnut/desktop/<semver>`                            | fail-closed（40601-40605）                       | 是              |
| G3  | `device.guard.ts:105-113`             | `@DeviceFree` 豁免                                                                | 反射元数据                                                                 | fail-open（显式豁免）                            | 是              |
| G4  | `device.guard.ts:118-128`             | 端策略 `require_device=false` 且无合法 deviceId → 跳过                            | `AuthClientPolicyService.resolveByClientType`（clientType 来自 G5 的解析） | fail-open（策略关闭时）                          | 是              |
| G5  | `client-profile.ts:21-32`             | guard 链内 clientType：已登录读 AT `ct`；未登录**恒** `admin-web`                 | `request.user.ct`                                                          | fail-closed（默认最严档）                        | 是              |
| G6  | `device.guard.ts:133-138`             | deviceId 形态（`d1_` + 32 hex）                                                   | 签名 cookie 优先、`x-device-id` 回落                                       | fail-closed（40605）                             | 是              |
| G7  | `device.guard.ts:141-144`             | Postman 豁免（噪声过滤，非安全边界）                                              | `req.isPostman`（isDev 门）                                                | fail-open（仅 dev）                              | 是              |
| G8  | `device.guard.ts:146-169`             | 设备缓存 miss 回源 DB；不存在即拒                                                 | `sys_device` + 缓存                                                        | fail-closed                                      | 是              |
| G9  | `device.guard.ts:171-181`             | 设备 IP 变化 → 更新（不拒绝）                                                     | `request.realIp` + 缓存 currentIp                                          | observe-only（改写）                             | 是              |
| G10 | `device.guard.ts:183-191`             | banned / locked                                                                   | 设备缓存 / DB                                                              | fail-closed（40603/40604）                       | 是              |
| G11 | `risk.guard.ts:41-61`                 | 风控不可用时按端点敏感度：敏感端点 40667 / 其余 `riskDegraded`                    | `risk.sensitivity.ts` 路由表                                               | 混合（fail-closed / fail-open）                  | 是              |
| G12 | `risk.guard.ts:83-129`                | pre-auth 评估（IP / device / location / rate / failedLogin）                      | `evaluateComprehensivePreAuth`                                             | **不阻塞**（只产出 recommendation）              | 是              |
| G13 | `risk.guard.ts:99-104`                | 无 deviceId：敏感端点 40667，其余放行                                             | 同上                                                                       | 混合                                             | 是              |
| G14 | `risk.guard.ts:137-184`               | post-auth 评估（user / userDevice 合并）                                          | `evaluateComprehensivePostAuth`                                            | **不阻塞**                                       | 是              |
| G15 | `cap.guard.ts:75-78`                  | Postman 豁免                                                                      | `req.isPostman`                                                            | fail-open（仅 dev）                              | 是              |
| G16 | `cap.guard.ts:80-88`                  | `@CapFree` 豁免                                                                   | 反射元数据                                                                 | fail-open（显式豁免）                            | 是              |
| G17 | `cap.guard.ts:93-98`                  | 端策略 `require_cap=false` → 跳过                                                 | clientType（同 G5）                                                        | fail-open（策略关闭时）                          | 是              |
| G18 | `cap.guard.ts:104-121`                | 无 Risk 决策：敏感端点 40667，其余放行 + `riskDegraded`                           | `request.risk` + 路由表                                                    | 混合                                             | 是              |
| G19 | `cap.guard.ts:130-162`                | CAP token 缺失/非法 → 40116 / 40117                                               | CAP cookie（`getWalnutAdminCookieString`）                                 | fail-closed                                      | 是              |
| G20 | `cap.guard.ts:231-261`                | cap.js 远程校验 + 结果缓存（键 = deviceId + token 指纹）                          | `AppCapJS.validateToken`                                                   | fail-closed（false → 40117）                     | 是              |
| G21 | `jwt-access.guard.ts:285-301`         | `@JwtFree` → 完全跳过认证                                                         | 反射元数据                                                                 | fail-open（显式 Public）                         | 是              |
| G22 | `jwt-access.guard.ts:303-339`         | `@JwtOptional` → 无 token 返回 null；错误码透传                                   | 反射元数据                                                                 | 混合（可选认证）                                 | 是              |
| G23 | `access-payload.validator.ts:131-137` | 浏览器 AT 只接受签名 DEVICE_ID cookie，拒绝 `x-device-id`                         | AT `ct` + 设备来源                                                         | fail-closed（40101）                             | 是              |
| G24 | `access-payload.validator.ts:141-148` | Redis 会话记录必须存在（`sid` 归一）                                              | `AUTH:SESSIONS:<userId>:<deviceId>:<sid>`                                  | fail-closed（40101）                             | 是              |
| G25 | `access-payload.validator.ts:151-155` | 会话绝对上限                                                                      | `session.absoluteExpiresAt`                                                | fail-closed（40123，并撤销）                     | 是              |
| G26 | `access-payload.validator.ts:157-182` | AT `ct` × 会话记录一致；不一致按 `share_token` / `AUTH_CLIENT_ENFORCE`            | AT claims + session record + policy                                        | **observe-only（默认）/ fail-closed（enforce）** | 是              |
| G27 | `access-payload.validator.ts:184-200` | `clientType → 旧账号隔离维度` 推导必须等于会话 旧账号隔离维度（`旧准入强制开关`） | `按端反推旧隔离维度的函数` + 旧会话隔离字段                                | **observe-only（默认）/ fail-closed**            | 是              |
| G28 | `access-payload.validator.ts:202-212` | 端被停用（`policy.status=false`）作用于已签发 AT                                  | policy（session 的 clientType）                                            | fail-closed（40122）                             | 是              |
| G29 | `access-payload.validator.ts:214-219` | `av`（授权版本）与会话版本一致                                                    | `AUTH:USER:VERSION:<userId>`                                               | fail-closed（40120）                             | 是              |
| G30 | `access-payload.validator.ts:221-230` | 实时授权快照覆盖 AT 快照（角色/MFA 标志）                                         | `AUTH:USER:AUTHZ:<userId>:<av>`                                            | 快照缺失 → 回退 payload（fail-open 到旧快照）    | 是              |
| G31 | `mfa.guard.ts:108-115`                | `@MFAFree` 豁免                                                                   | 反射元数据                                                                 | fail-open（显式）                                | 是              |
| G32 | `mfa.guard.ts:118-121`                | 无 user → 跳过（JwtFree 登录端点必经）                                            | `request.user`                                                             | fail-open                                        | 是              |
| G33 | `mfa.guard.ts:127-131`                | visitor（effective 集合仅 visitor）且端不要求 MFA → 跳过                          | AuthorizationProvider + policy                                             | fail-open                                        | 是              |
| G34 | `mfa.guard.ts:134-150`                | `mfaSetup=false`：原生端 + 端不要求 → 跳过；否则 40114                            | AT `mfaSetup` + policy + clientType                                        | 混合                                             | 是              |
| G35 | `mfa.guard.ts:153-156`                | AT `mfaVerified=true` → 通过                                                      | AT claim（实际语义是「设备受信」，见 §3）                                  | fail-open（已证明）                              | 是              |
| G36 | `mfa.guard.ts:161-172`                | device+sid 的 verified 缓存                                                       | `AUTH:MFA:VERIFIED:<userId>:<deviceId>:<sid>`                              | 未命中 → 40115                                   | 是              |
| G37 | `sign.guard.ts:107-115`               | `@SignFree` 豁免                                                                  | 反射元数据                                                                 | fail-open（显式）                                | 是              |
| G38 | `sign.guard.ts:122-125`               | Postman 豁免                                                                      | `req.isPostman`                                                            | fail-open（仅 dev）                              | 是              |
| G39 | `sign.guard.ts:130-135`               | 端策略 `require_sign=false` → 跳过                                                | clientType + policy                                                        | fail-open（策略关闭时）                          | 是              |
| G40 | `sign.guard.ts:140-142`               | 非浏览器端走 per-session signKey 分支（不回退浏览器分支）                         | `isBrowserClientType(clientType)`                                          | fail-closed                                      | 是              |
| G41 | `sign.guard.ts:145-157`               | sign/ua/nonce/timestamp/device/signTicket 必须齐备；RSA key 必须已握手            | header + cookie + 缓存                                                     | fail-closed（40112/40113）                       | 是              |
| G42 | `sign.guard.ts:185-203`               | 未登录单因子 HMAC(aesKey)；已登录双因子 HKDF(sessionKeyHash)                      | AT `sid` + 会话 hash                                                       | 双因子派生失败 → 40112（不再降级）               | 是              |
| G43 | `sign.guard.ts:230-328`               | 原生端：`X-Sign-Mode: miniapp` + keyId/nonce/timestamp + signKey 归属             | `MiniAppSignService.verify`                                                | fail-closed                                      | 是              |
| G44 | `lock.guard.ts:42-49`                 | `@LockFree` 豁免                                                                  | 反射元数据                                                                 | fail-open（显式）                                | 是              |
| G45 | `lock.guard.ts:52-56`                 | 无 user → 跳过                                                                    | `request.user`                                                             | fail-open                                        | 是              |
| G46 | `lock.guard.ts:61-65`                 | 无 deviceId（cookie 字符串）→ 跳过                                                | 签名 cookie                                                                | fail-open（header 设备不参与锁屏）               | 是              |
| G47 | `lock.guard.ts:68-124`                | 用户锁定状态（cache → DB）                                                        | lock cache + `sys_user_lock`                                               | fail-closed（40606）                             | 是              |
| G48 | `throttler.guard.ts:31-33`            | 限流 tracker = `realIp`                                                           | `request.realIp`                                                           | fail-closed（42901）                             | 是              |
| G49 | `throttler.guard.ts:35-77`            | 端点动态限流（`@WalnutDecoratorThrottle`）                                        | 目标 service 的 limit/ttl                                                  | fail-closed                                      | 是              |

### 2.3 路由级 Guard

| #   | 文件:line                                                       | 判定内容                                                                     | 元数据来源                               | 失败模式                               | Controller 之前 |
| --- | --------------------------------------------------------------- | ---------------------------------------------------------------------------- | ---------------------------------------- | -------------------------------------- | --------------- |
| R1  | `refresh.guard.ts:21-37`                                        | RT 三通道（cookie/header/body）+ 浏览器行只认 cookie，然后交给 passport 验签 | jti 来源 / device 来源 + RT 行           | fail-closed（40102）                   | 是              |
| R2  | `refresh-entry.guard.ts:21-40`                                  | 只有 AT 的轮换端点：jti 必须属于当前 AT 的 (userId, deviceId)                | AT + jti                                 | fail-closed（40101/40102）             | 是              |
| R3  | `auth-request-origin.guard.ts:135-163`                          | Origin/Referer 同源或白名单；无 Origin 视为非浏览器放行                      | header + `middleware.cors.allowOrigin`   | 混合（缺失放行）                       | 是              |
| R4  | `permission.guard.ts:48-67`                                     | 无 `PERMISSION` 元数据 → **fail-closed**（旧实现放行）                       | 反射元数据                               | fail-closed（40105）                   | 是              |
| R5  | `permission.guard.ts:78-90`                                     | root 短路（effectiveRoleMode + effective 集合）                              | AuthorizationProvider（实时 membership） | fail-open（root）                      | 是              |
| R6  | `permission.guard.ts:92-106`                                    | visitor：需求权限必须**全部**命中只读后缀白名单                              | `isWalnutAdminVisitorReadOnlyPermission` | fail-closed                            | 是              |
| R7  | `permission.guard.ts:109-123`                                   | 权限串匹配（精确 + 授予侧前缀通配；数组缺省 and）                            | provider 权限串 + contract 纯函数        | fail-closed                            | 是              |
| R8  | `roles.guard.ts:47-62`                                          | 无角色元数据 / 空数组 → 40106                                                | 反射元数据                               | fail-closed                            | 是              |
| R9  | `roles.guard.ts:75-84`                                          | 角色快照：provider 优先，缺失回落 AT（`@Optional`）                          | provider 或 AT                           | **fail-open 到 AT 快照**（端口缺失时） | 是              |
| R10 | `roles.guard.ts:88-107`                                         | root 短路；visitor 恒拒                                                      | effectiveRoleMode + effective 集合       | 混合                                   | 是              |
| R11 | `roles.guard.ts:114-152`                                        | AND/OR × COMBINE/SWITCH；数组 + SWITCH + AND → 40106                         | 反射元数据 + effective 集合              | fail-closed（误配受控）                | 是              |
| R12 | `visitor.guard.ts:34-65`                                        | 仅菜单树 / auth-policy 使用：effective 集合恰为 visitor → 拒                 | provider                                 | fail-closed（端口异常也拒）            | 是              |
| R13 | `sensitive.guard.ts:56-89`                                      | step-up 等级证明（`hasPermission`）；否则 40119 + 挑战元数据                 | `sensitiveService` + 设备                | fail-closed                            | 是              |
| R14 | `sensitive-target.guard.ts:64-132`                              | 目标是否 root/developer/safe user；仅 root 操作者需要 step-up                | DataScopeService + request body/params   | fail-closed（40119）                   | 是              |
| R15 | `key.current.guard.ts:28-36`                                    | 只有 `type=RSA_PAIR` 才进入 `app:key:read` 判定；其余直接 `true`             | `request.params.type`                    | fail-open（条件权限）                  | 是              |
| R16 | `env.guard.ts`（`WalnutAdminDecoratorDevOnly`）                 | 仅 dev 可访问                                                                | `isDev`                                  | fail-closed（生产）                    | 是              |
| R17 | `auth.guard.ts:24-62`                                           | passport mixin 失败路径：记录失败审计 + 失败登录风控；成功路径不记录         | strategy 结果                            | fail-closed（抛原错误）                | 是              |
| R18 | `refresh.strategy.ts:29-38`                                     | RT JWT 只取 `sid/jti`，显式丢弃 payload 里的 ct                              | JWT payload                              | 以行为权威                             | 是              |
| R19 | `otp-throttle.guard.ts` / `opaque.user.login-throttle.guard.ts` | 账号维度动态限流                                                             | 目标 service                             | fail-closed（42901）                   | 是              |

### 2.4 Interceptor

| #   | 文件:line                               | 判定内容                                                         | 元数据来源                                          | 失败模式                             | Controller 之前        |
| --- | --------------------------------------- | ---------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------ | ---------------------- |
| I1  | `als.interceptor.ts:32-61`              | 有 user 才解析 data scope；provider 抛错 → `undefined`           | provider `getDataScope(userId, 旧账号隔离维度, ct)` | fail-closed（undefined → anonymous） | 是                     |
| I2  | `als.interceptor.ts:65-77`              | `@DataScopeSystemChannel` 只对**匿名**请求生效；已登录仍按描述符 | 反射元数据 + `hasUser`                              | fail-closed（已登录不降级）          | 是                     |
| I3  | `als.interceptor.ts:83-98`              | 描述符 + userId 种入 ALS；RLS settings 挂 `request.dataScopeRls` | 描述符 + `resolveUserDeptId`                        | 混合                                 | 是                     |
| I4  | `libs/db/src/tx.interceptor.ts:50` 附近 | 事务开始后写 RLS 会话变量（`all/scoped/system/anonymous`）       | `request.dataScopeRls` / ALS                        | DB 层 fail-closed                    | 是（handler 前后之间） |
| I5  | `response` 成功拦截器                   | 透出 `meta.riskDegraded`                                         | `request.riskDegraded`                              | observe-only                         | 否（响应期）           |

### 2.5 Handler / Service（补丁式判定）

| #   | 文件:line                                                          | 判定内容                                                                 | 元数据来源                              | 失败模式                           | Controller 之前             |
| --- | ------------------------------------------------------------------ | ------------------------------------------------------------------------ | --------------------------------------- | ---------------------------------- | --------------------------- |
| H1  | `otp.controller.ts:61-62` / `:84-88`                               | OTP 入口只允许 admin-web / admin-desktop                                 | `resolveClientContext(req)`（自报）     | fail-closed（40122）               | **否**（handler 内）        |
| H2  | `otp.strategy.ts:35-36`                                            | 同上，在验码/自动注册**之前**                                            | 同上                                    | fail-closed                        | 是（strategy 属 guard 期）  |
| H3  | `opaque.user.strategy.ts:103-106`                                  | OPAQUE 登录入口白名单                                                    | 同上                                    | fail-closed                        | 是（strategy）              |
| H4  | `opaque.user.controller.ts:195-196`                                | finishLogin 再次白名单                                                   | 同上                                    | fail-closed                        | 否（handler）               |
| H5  | `google.controller.ts:67-68`                                       | Google 登录入口白名单                                                    | 同上                                    | fail-closed                        | 否（handler）               |
| H6  | `github.controller.ts:133-136` / `:170-180`                        | OAuth url/callback 白名单 + state 绑定 clientType 一致性                 | 自报 + `req.oauthState`                 | fail-closed                        | 部分（callback 在 handler） |
| H7  | `gitee.controller.ts:133-136` / `:170-180`                         | 同上                                                                     | 同上                                    | fail-closed                        | 同上                        |
| H8  | `wechat.controller.ts:71-72` / `:98-99` / `:133` / `:162` / `:186` | 微信入口只允许 miniapp                                                   | 自报                                    | fail-closed                        | 部分                        |
| H9  | `wechat-auth.service.ts:139/222/281/753-754`                       | 服务层再验「用户必须 app 旧账号隔离维度」                                | `旧账号隔离列`                          | fail-closed                        | 否（service）               |
| H10 | `refresh.controller.ts:77` / `:85-87`                              | 解析自报端并**传入轮换**（`options.clientType`）                         | 自报                                    | 轮换内只 observe（默认）           | 否（handler）               |
| H11 | `shared.service.ts:62-72`                                          | 登录签发：入口 旧账号隔离维度 × 用户 旧账号隔离维度                      | `旧上下文隔离字段` + `旧令牌隔离字段`   | **observe-only（默认）**           | 否（service）               |
| H12 | `shared.service.ts:104-119`                                        | 签 AT 前后复读 `av`（防角色/版本竞态）                                   | `AUTH:USER:VERSION`                     | fail-closed（40120）               | 否（service）               |
| H13 | `refresh.shared.service.ts:944-966`                                | 刷新：请求端 × RT 行 `client_type`                                       | `options.clientType` + 行               | **observe-only（默认）**           | 否（service）               |
| H14 | `refresh.shared.service.ts:968-990`                                | 刷新：行 旧账号隔离维度 × clientType 推导 旧账号隔离维度；端停用         | 行 + `按端反推旧隔离维度的函数`         | observe / fail-closed              | 否（service）               |
| H15 | `client-policy.service.ts:115-153`                                 | 读策略：旧账号隔离维度 由 clientType 推导，传入 旧账号隔离维度 只 debug  | 行 > env > 默认                         | **读表失败回落默认（不阻断登录）** | 否（service）               |
| H16 | `mfa.service.ts:48-52`                                             | MFA verify 必须消费一次性 ticket（120s，GETDEL）                         | `AUTH:MFA:TICKET:<user>:<device>:<sid>` | fail-closed（40115）               | 否（service）               |
| H17 | `mfa.post.service.ts:35-49`                                        | 通过后写设备信任 + verified 缓存 + 轮换 RT                               | `trusted` 入参                          | 写失败 → 事务回滚                  | 否（service）               |
| H18 | `user.shared.service.ts:52-83`                                     | 自动注册的默认角色（admin=defaultRole；app=app-user）                    | `app.functional.role`                   | fail-closed（safe role 拦截）      | 否（service）               |
| H19 | `user.shared.service.ts:193-221`                                   | 登录 payload：旧账号隔离维度 取用户行、ct 取入口、`mfaVerified=设备受信` | user 行 + 入口 clientType               | 无 旧账号隔离维度 校验             | 否（service）               |
| H20 | `miniapp-sign.controller.ts:56-58`                                 | 只有 miniapp AT 能领 signKey                                             | `user.ct`                               | fail-closed（40122）               | 否（handler）               |
| H21 | `session.controller.ts:56-114`                                     | 自助会话操作只按 `user.userId` 过滤                                      | AT userId                               | fail-closed（服务层所有权）        | 否（handler/service）       |
| H22 | `data-scope.service.ts:280-345`                                    | 管理面「按 id 操作用户」的部门天花板 + 高角色目标保护                    | 实时角色 + 部门树                       | fail-closed（40105）               | 否（service）               |
| H23 | `data-scope.service.ts:352-439`                                    | `isUserInScope` / `isRootActor` / `isRootOrDeveloperActor`               | 实时角色 + 旧账号隔离维度               | 布尔返回（调用方决定）             | 否（service）               |
| H24 | `rbac-authorization.provider.ts:297-325`                           | data scope 的 clientType 一致性门（不一致 → CUSTOM 空集）                | 用户行 + 入参                           | fail-closed                        | 是（interceptor 调用）      |
| H25 | `rbac-authorization.provider.ts:51-118` / `:231-290`               | 角色/权限实时快照，含 effectiveRoleMode 收窄                             | `sys_user_role` / `sys_role_menu`       | 无角色 → 空（拒绝）                | 是（guard 调用）            |
| H26 | `key.controller.ts:40-52`                                          | `AppKeyCurrentGuard` + 直写 `PERMISSION` 元数据                          | 反射 + 条件                             | 见 R15                             | 是                          |
| H27 | `deleted.service.ts:145`                                           | 回收站恢复仅 root/developer                                              | `isRootOrDeveloperActor`                | fail-closed                        | 否（service）               |

---

## 3. 重复 / 冲突矩阵

> 这一节回答「同一语义到底有几份实现」。**同一行就是一组必须收敛的重复**。

### 3.1 旧账号隔离维度（账号）

| 位置                                                         | 输入                                                                  | 默认值 / 兼容分支                                                       | 行为                             |
| ------------------------------------------------------------ | --------------------------------------------------------------------- | ----------------------------------------------------------------------- | -------------------------------- |
| `client-context.ts:63-85`                                    | header/body/query 自报 clientType                                     | 未声明 → `admin-web` → 旧账号隔离维度 `admin`                           | 非法值 40099                     |
| `assertEndpointClientAllowed`（`client-context.ts:102-109`） | 上面的 context                                                        | 各入口白名单不同（OTP/OPAQUE/Google/OAuth 只 admin；WeChat 只 miniapp） | 40122                            |
| `shared.service.ts:62-72`                                    | `旧上下文隔离字段` × `旧令牌隔离字段`                                 | 不一致：`旧准入强制开关` 关闭 → **只 warn**                             | 默认放行                         |
| `access-payload.validator.ts:157-200`                        | AT `旧账号隔离维度` × 旧会话隔离字段 × clientType 推导 旧账号隔离维度 | 旧会话缺字段 → `admin` / `admin-web`；enforce 关闭 → 只 warn            | 默认放行                         |
| `refresh.shared.service.ts:968-990`                          | RT 行 `旧账号隔离维度` × clientType 推导 旧账号隔离维度               | 同上                                                                    | 默认放行                         |
| `client-policy.service.ts:115-126`                           | 传入 旧账号隔离维度 vs clientType 推导                                | **传入 旧账号隔离维度 被忽略**（只 debug）                              | 策略永远按推导 旧账号隔离维度 读 |
| `rbac-authorization.provider.ts:373-378`                     | 请求 旧账号隔离维度 × 用户行 旧账号隔离维度                           | 不一致 → 空快照（不写缓存）                                             | fail-closed                      |
| `rbac-authorization.provider.ts:308-322`                     | 请求 clientType × 用户行 旧账号隔离维度                               | 不一致 → `WALNUT_DATA_SCOPE_DENY`                                       | fail-closed                      |
| `wechat-auth.service.ts:139/222/281/753`                     | 用户行 旧账号隔离维度                                                 | 非 app → 拒                                                             | fail-closed                      |
| `user.shared.service.ts:228-236`                             | 自动注册 旧账号隔离维度 = clientType 推导（或 旧令牌隔离字段）        | 无 clientType → `admin`                                                 | 建号域                           |
| `menu.shared.service.ts:128-131`                             | `用户旧隔离列 ?? 'admin'`                                             | 旧 AT 无 旧账号隔离维度 → admin                                         | 菜单/权限串域                    |

**冲突点**：

- 登录入口（`assertEndpointClientAllowed`）用**自报** clientType 决定 旧账号隔离维度；签发（`generateAuthTokens`）用**用户行** 旧账号隔离维度 决定会话 旧账号隔离维度；校验（validator）用**会话 clientType 推导**的 旧账号隔离维度 再比一次。三处默认值相同（admin），所以「admin 用户走 admin 入口」永远看不出问题；一旦出现 app 用户走 admin 入口（OTP/Google 同邮箱复用、历史绑定），三处会给出三种结论，而默认开关让它们全部只 warn（`auth-enforce.ts:19-43` 的未设置 = observe）。
- `ClientPolicyService.resolve` 明确忽略 旧账号隔离维度 入参（`:121-126`），意味着**策略读取不受 旧账号隔离维度 约束**——这与「旧账号隔离维度 是权限域」的契约（`contract/client.ts:7-12`）相反。

### 3.2 clientType（端）

| 位置                                                                                                                                         | 输入                         | 默认 / 兼容                         | 行为                                 |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | ----------------------------------- | ------------------------------------ |
| `client-context.ts:63-85`                                                                                                                    | 自报 header/body/query       | `admin-web`                         | 登录入口                             |
| `client-profile.ts:21-32`                                                                                                                    | 已登录 AT `ct`；未登录恒默认 | `admin-web`                         | 所有 guard 的端策略                  |
| `access-payload.validator.ts:131-137`                                                                                                        | AT `ct ?? 'admin-web'`       | 缺省按 browser                      | 设备通道判定                         |
| `access-payload.validator.ts:157-167`                                                                                                        | AT `ct` × session.clientType | 缺省 `admin-web`                    | 默认 observe                         |
| `refresh.shared.service.ts:944-966`                                                                                                          | 请求自报端 × RT 行           | 缺省 `admin-web`                    | 默认 observe                         |
| `client-context.ts:93-95` + `otp.controller.ts:113` / `refresh.controller.ts:95` / `mfa.controller.ts:105` / `opaque.user.controller.ts:216` | RT 行 clientType             | —                                   | 决定 body 是否回 jti（这处是权威的） |
| `sign.guard.ts:140` / `access-payload.validator.ts:132` / `refresh.shared.service.ts:235` / `mfa.guard.ts:143`                               | `isBrowserClientType`        | 两值集合（admin-web/admin-desktop） | 通道/豁免分叉                        |
| `miniapp-sign.controller.ts:56`                                                                                                              | `user.ct`                    | —                                   | 只 miniapp                           |
| `client-policy.service.ts:540-627`                                                                                                           | 同 旧账号隔离维度 地板       | 未配置端才应用                      | 收紧档位                             |

**冲突点**：

- 「端」在**五个不同输入**上流动：自报 header、AT claim、Redis session、RT 行、策略行。只有 RT 行的 `client_type` 被明确声明为权威（`refresh.shared.service.ts:946`），但 `generateAuthTokens` 写会话用的是 `context.clientType`（自报），写 AT claim 也用它（`shared.service.ts:109-115`）——即**自报值在签发瞬间被固化，之后才成为权威**。中间任何一步（登录入口白名单、state 绑定、handler 校验）漏掉，固化就发生在错误的值上。
- `resolveGuardRequestClientType` 在未登录时**故意丢弃自报值**（`client-profile.ts:30-31`），而 `resolveClientContext` 在未登录时**采用自报值**（`client-context.ts:64-77`）。两个函数名字接近、语义相反，只靠注释区分。

### 3.3 session（会话）

存在**至少四份会话表示**：

| 表示                                               | 写入点                                                     | 读取点                                                                       | 失效点                                                   |
| -------------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------- | -------------------------------------------------------- |
| Redis 会话键 `AUTH:SESSIONS:<user>:<device>:<sid>` | `session.service.ts:122-173`                               | JWT `access-payload.validator.ts:141-148`；sign `session.service.ts:224-256` | `revokeSession` / `revokeSessionByClientType` / TTL 触顶 |
| RT 行 `auth_refresh_token.session_id`              | `refresh.shared.service.ts:544-595` / `:602-661`           | `refresh-entry.guard.ts:34-37`；轮换 `:924-932`                              | revoke-and-insert + `updateRevokedAndReason`             |
| AT `sid` claim                                     | `session.service.ts:122-173` → `shared.service.ts:109-115` | 全部 guard（MFA 缓存键、sign 双因子）                                        | 旧 AT 直到过期（`av`/会话键兜底）                        |
| `cookie-session`（`session.middleware.ts`）        | 中间件                                                     | 中间件                                                                       | maxAge                                                   |

外加 **MFA 的第五份**：`AUTH:MFA:VERIFIED:<user>:<device>:<sid>`（`mfa.cache.ts:27-30`）。
以及 socket 的独立校验路径（`token.service.ts:128-149` 只验签，会话键在 socket middleware 补）。

**冲突点**：

- RT 行的 `session_id` 是 PG uuid（带连字符），AT/RT 的 `sid` 是 32 hex——两处都在做归一（`session.service.ts:77-82`、`refresh.shared.service.ts:64-69`、`access-payload.validator.ts:141-144`）。任何一处漏归一，就会「按行删会话静默 miss」。
- 旧行 `session_id=NULL` 有一套独立的降级通道（`revokeSessionByClientType`、`refresh.shared.service.ts:209-220`、`:937-942`）；这条通道与主通道的撤销语义不同（按 clientType 清 vs 按 sid 清）。
- `mfaVerified`（AT claim）与 `AUTH:MFA:VERIFIED` 缓存是两份 MFA 状态，前者取自**设备信任**（`token.service.ts:119`），后者是**本次会话证明**（TTL=AT）。两者语义不同但都叫「MFA verified」。

### 3.4 device（设备）

| 位置                                                                               | 判定                                                                                  | 来源                      |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------- |
| `device.guard.ts:133-138`                                                          | 形态合法 + 存在                                                                       | cookie 优先 / header 回落 |
| `device.guard.ts:146-191`                                                          | banned / locked / IP 漂移                                                             | 缓存 + DB                 |
| `access-payload.validator.ts:131-137`                                              | 浏览器必须 cookie 来源                                                                | 带来源解析                |
| `refresh.shared.service.ts:228-253`                                                | 浏览器 RT 行只认 cookie 通道                                                          | jti/device 来源           |
| `refresh.shared.service.ts:505-536`                                                | 续 AT 出口再查设备可用                                                                | 服务层纵深                |
| `sign.guard.ts:145` / `cap.guard.ts:149` / `mfa.guard.ts:161` / `lock.guard.ts:61` | 各自读 deviceId（读法不完全一致：`getWalnutAdminCookie` vs `getWalnutAdminDeviceId`） | cookie/header             |
| `refresh.shared.service.ts:160-170`（经 `shared.service.ts`）                      | 登录时绑定 `sys_user_device`                                                          | DB                        |

**冲突点**：

- `cap.guard.ts:149` 用 `getWalnutAdminCookie`（可能返回 `false`，注释自己登记为 `/ CAP-9` 待办），而 `device.guard` / `mfa.guard` / `lock.guard` 用带归一的 helper。同一凭据的「缺失」语义不一致。
- Lock 只认 cookie（`:61`），因此**原生端（header 设备）永远绕过锁屏**；MFA 同时接受 cookie/header（`:161`）；Sign 的浏览器分支只认 cookie（`:351`）。三个「设备相关」判定对「设备」的定义不同。

### 3.5 root / visitor / effectiveRoleMode

**root 至少 4 类判据、7 个落点**：

| 位置                                                                 | 判据                                                                  |
| -------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `permission.guard.ts:83-89` + `contract/permission-match.ts:158-168` | `effectiveRoleMode`：COMBINE 看集合含 root；SWITCH 看 currentRoleName |
| `roles.guard.ts:93-97`                                               | 同上，但自己写了一遍（未复用纯函数）                                  |
| `rbac-authorization.provider.ts:432-435`                             | `roleNames.includes(Role.ROOT)`                                       |
| `data-scope.service.ts:229` / `:433-438`                             | 角色行 `status && roleName===ROOT`（且 旧账号隔离维度 匹配）          |
| `menu.shared.service.ts:128`                                         | `roleNames.includes(Role.ROOT)`                                       |
| `data-scope.service.ts:389-404`                                      | root **或** developer                                                 |
| `data-scope.service.ts:411-418`                                      | 目标保护：root/developer/safe user                                    |

**visitor 有 7 处判定 / 派生（含唯一白名单源）**：

| 位置                                                  | 语义                                                          |
| ----------------------------------------------------- | ------------------------------------------------------------- |
| `permission.guard.ts:94-106`                          | 需求权限必须全部是只读后缀                                    |
| `roles.guard.ts:103-107`                              | visitor 访问 `@HasRole` 端点恒拒                              |
| `mfa.guard.ts:57-80`                                  | effective 集合恰为 visitor → 跳过 MFA                         |
| `visitor.guard.ts:42-62`                              | effective 集合恰为 visitor → 拒菜单树                         |
| `rbac-authorization.provider.ts:441-453` / `:456-464` | visitor 权限 = 可见菜单只读后缀 + ALI STS；角色行写权限被过滤 |
| `menu.shared.service.ts:137-165`                      | `/auth/permissions` 的 visitor 派生（第三份实现）             |
| `const/app/permission.ts:23-54`                       | 后缀白名单唯一真源                                            |

**effectiveRoleMode** 在 `RbacAuthorizationProvider.getRoles` 里补算并回写快照（`:65-84`），而 `menu.shared` 走 `roleSharedService.getCoreMenus(user)` 另一条链路（`:124`）——两条链路的「effective 集合」是否恒等，没有机械门禁。

### 3.6 permission（权限串）与 data scope

| 面         | 真源                                                                  | 缓存                                         | 失效                |
| ---------- | --------------------------------------------------------------------- | -------------------------------------------- | ------------------- |
| permission | `sys_role_menu → sys_menu.permission`                                 | `AUTH:USER:AUTHZ:<user>:<av>` + 角色维度缓存 | `av` INCR + 世代    |
| data scope | `sys_role.data_scope` + `sys_role_dept` + `sys_user.dept_id` + 部门树 | `AUTH:DATA_SCOPE:<epoch>:<user>` + 部门键    | epoch INCR + 精确删 |

**冲突点**：

- 同一请求里 `permission.guard` 读 provider（快照/角色），`ALSRequestInterceptor` 读 `provider.getDataScope`，但管理面 service 又**直接**调 `DataScopeService.resolveForUser`（`data-scope.service.ts:291`、`:361`、`user_lock.controller.ts:275`），**绕过了 provider 的 clientType 门**（`:297-325`）。也就是说：请求级 RLS 走「带 旧账号隔离维度 门」的路径，service 内「按 id 操作」走「不带 旧账号隔离维度 门」的路径。
- `permission` 的可见性由菜单决定；`data scope` 的可见性由角色 `data_scope` 决定。两者没有一致性校验：一个角色可以「有 `system:user:list` 权限」但 `data_scope=SELF`，也可以「有 ALL 数据权限」但没有任何权限点——review 里的「ALL 放行」类问题就来自后者。

### 3.7 登录入口的「同一白名单」重复清单

| 入口                                       | 位置                                        | 允许端                                |
| ------------------------------------------ | ------------------------------------------- | ------------------------------------- |
| OPAQUE 登录                                | `opaque.user.strategy.ts:103-106`           | admin-web / admin-desktop             |
| OPAQUE finish                              | `opaque.user.controller.ts:195-196`         | 同上（重复）                          |
| OTP send                                   | `otp.controller.ts:61-62`                   | 同上                                  |
| OTP verify（strategy）                     | `otp.strategy.ts:35-36`                     | 同上                                  |
| OTP verify（handler）                      | `otp.controller.ts:84-88`                   | 同上（重复）                          |
| Google                                     | `google.controller.ts:67-68`                | 同上                                  |
| GitHub url / callback                      | `github.controller.ts:133-136` / `:170-180` | 同上                                  |
| Gitee url / callback                       | `gitee.controller.ts:133-136` / `:170-180`  | 同上                                  |
| WeChat login/phone/bind/unbind/changePhone | `wechat.controller.ts:71/98/133/162/186`    | miniapp                               |
| 小程序 signKey                             | `miniapp-sign.controller.ts:56-58`          | miniapp（按 AT `ct`，唯一按权威值的） |

**这张表本身就是根因证据**：白名单是「每个入口自己写一遍」的常量，没有策略表、没有 OpenAPI/矩阵门禁覆盖「哪些 handler 必须调用它」。

---

## 4. Handler 元数据覆盖

> 列：`JWT` = `@JwtFree` / `@JwtOptional` / （空 = 强制认证）；`Authz` = `@HasPermission` / `@HasRole`；
> `Visitor` = `@VisitorDeny`；`其他` = MFA/Lock/Sign/Device/CAP/DataScope/Functional/Sensitive/Throttle。
> 「豁免」指出现在 `permission-coverage.registry.ts`（以该数组长度为准，不在此写死条数）。

### 4.1 Auth 域

| Controller.handler                                       | JWT                          | Authz                                                                                    | Visitor | 其他                                                                                                                   | 豁免 / 备注                                           |
| -------------------------------------------------------- | ---------------------------- | ---------------------------------------------------------------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `AuthController.getPermission`                           | —                            | —                                                                                        | —       | —                                                                                                                      | 豁免（self-scoped）                                   |
| `AuthController.signout`                                 | JwtFree                      | —                                                                                        | —       | SignFree + DeviceFree + Tx + `UseGuards(Origin, Refresh)`                                                              | 凭 RT 认人                                            |
| `AuthController.getSecretKeys`                           | —                            | `@HasRole(root, developer, OR)`                                                          | —       | EncryptResponse                                                                                                        | —                                                     |
| `AuthSessionController.list`                             | —                            | —                                                                                        | —       | —                                                                                                                      | 豁免（self-scoped）                                   |
| `AuthSessionController.revoke`                           | —                            | —                                                                                        | —       | Tx                                                                                                                     | 豁免                                                  |
| `AuthSessionController.revokeAll`                        | —                            | —                                                                                        | —       | Tx                                                                                                                     | 豁免                                                  |
| `AuthMfaController.getAvailableMethods`                  | —                            | —                                                                                        | —       | 类级 MFAFree + LockFree                                                                                                | 豁免                                                  |
| `AuthMfaController.verify`                               | —                            | —                                                                                        | —       | `AuthRefreshEntryGuard` + Tx                                                                                           | 豁免                                                  |
| `AuthRefreshController.refreshAccessTokenByRefreshToken` | JwtFree                      | —                                                                                        | —       | LockFree + SignFree + MFAFree + Tx + `UseGuards(Origin, Refresh)` + 类级 DataScopeSystemChannel                        | —                                                     |
| `OtpController.sendOtp`                                  | 类级 JwtFree                 | —                                                                                        | —       | Functional + SendFunctional + Throttle + 类级 DataScopeSystemChannel                                                   | handler 内白名单                                      |
| `OtpController.authWithOtp`                              | 类级 JwtFree                 | —                                                                                        | —       | `OtpGuard` + Tx + AuthLog                                                                                              | handler 内白名单（重复）                              |
| `AuthOpaqueUserController.startLogin`                    | JwtFree                      | —                                                                                        | —       | Functional + Throttle + `AuthOpaqueLoginThrottleGuard` + Tx + DataScopeSystemChannel                                   | —                                                     |
| `AuthOpaqueUserController.reportClientError`             | JwtFree                      | —                                                                                        | —       | —                                                                                                                      | 恒抛 40103                                            |
| `AuthOpaqueUserController.finishLogin`                   | JwtFree                      | —                                                                                        | —       | Functional + Throttle + `AuthOpaqueLoginThrottleGuard` + `AuthOpaqueUserGuard` + Tx + AuthLog + DataScopeSystemChannel | handler 内白名单                                      |
| `AuthOpaqueUserController.startRegister`                 | —                            | —                                                                                        | —       | Functional                                                                                                             | 豁免（reauth ticket 在 handler）                      |
| `AuthOpaqueUserController.finishRegister`                | —                            | —                                                                                        | —       | Functional + Tx                                                                                                        | 豁免                                                  |
| `AuthOpaqueUserController.changePasswordStart`           | —                            | ~~`MePermissions.AUTH.OPAQUE.CHANGE_PASSWORD`~~（2026-12-16 已移除，现无权限点多端自助） | —       | Functional                                                                                                             | —                                                     |
| `AuthOpaqueUserController.changePasswordFinish`          | —                            | 同上                                                                                     | —       | Functional + Tx + OperateLog                                                                                           | —                                                     |
| `AuthOpaqueUserController.reauthStart`                   | —                            | —                                                                                        | —       | Functional + Tx + Throttle                                                                                             | 豁免                                                  |
| `AuthOpaqueUserController.reauthFinish`                  | —                            | —                                                                                        | —       | Functional + Tx + Throttle                                                                                             | 豁免                                                  |
| `AuthOpaqueUserController.reauthOtpSend`                 | —                            | —                                                                                        | —       | Functional + SendFunctional + Throttle                                                                                 | 豁免                                                  |
| `AuthOpaqueUserController.reauthOtpVerify`               | —                            | —                                                                                        | —       | Functional + Throttle                                                                                                  | 豁免                                                  |
| `AuthOpaqueUserController.passwordForgetSend`            | JwtFree                      | —                                                                                        | —       | Functional + SendFunctional + Throttle + DataScopeSystemChannel                                                        | 匿名重置链                                            |
| `AuthOpaqueUserController.passwordForgetStart`           | JwtFree                      | —                                                                                        | —       | Functional + DataScopeSystemChannel                                                                                    | 同上                                                  |
| `AuthOpaqueUserController.passwordForgetFinish`          | JwtFree                      | —                                                                                        | —       | Functional + Tx + DataScopeSystemChannel                                                                               | 同上                                                  |
| `AuthOpaqueAdminController.changePasswordStart`          | —                            | `USER.PASS.UPDATE`                                                                       | —       | SensitiveForTarget                                                                                                     | —                                                     |
| `AuthOpaqueAdminController.changePasswordFinish`         | —                            | `USER.PASS.UPDATE`                                                                       | —       | SensitiveForTarget + Tx + OperateLog                                                                                   | —                                                     |
| `AuthOpaqueAdminController.clearPasswordFinish`          | —                            | `USER.PASS.CLEAR`                                                                        | —       | SensitiveForTarget + Tx + OperateLog                                                                                   | —                                                     |
| `AuthGoogleController.login`                             | 类级 JwtFree + SignFree      | —                                                                                        | —       | Functional + `AuthGoogleGuard` + Tx + AuthLog + 类级 DataScopeSystemChannel                                            | handler 内白名单                                      |
| `OAuthGithubController.OAuth`                            | 类级 JwtFree                 | —                                                                                        | —       | Functional + DataScopeSystemChannel                                                                                    | handler 内白名单                                      |
| `OAuthGithubController.callback`                         | 类级 JwtFree                 | —                                                                                        | —       | SignFree + `OAuthGitHubGuard` + Tx + FreeResponse + AuthLog                                                            | handler 内 state 绑定校验                             |
| `OAuthGithubController.sse`                              | 类级 JwtFree                 | —                                                                                        | —       | SignFree                                                                                                               | 无额外校验（频道由 device cookie 派生）               |
| `OAuthGiteeController.*`                                 | 同 GitHub                    | —                                                                                        | —       | 同 GitHub                                                                                                              | 同 GitHub                                             |
| `WechatController.login` / `phone`                       | JwtFree + SignFree + CapFree | —                                                                                        | —       | Throttle + AuthLog + Tx + 类级 DataScopeSystemChannel                                                                  | handler 内白名单                                      |
| `WechatController.bind` / `unbind` / `changePhone`       | —                            | —                                                                                        | —       | Throttle + AuthLog + Tx + 类级 DataScopeSystemChannel                                                                  | 豁免 + handler 内白名单 + service 旧账号隔离维度 复核 |
| `WechatController.status`                                | —                            | —                                                                                        | —       | Throttle + 类级 DataScopeSystemChannel                                                                                 | 豁免                                                  |

### 4.2 security / system 域

| Controller.handler                                                                              | JWT                               | Authz                                                            | Visitor                 | 其他                                                                | 豁免 / 备注                     |
| ----------------------------------------------------------------------------------------------- | --------------------------------- | ---------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------- | ------------------------------- |
| `SecuritySignController.initial` / `getAesKey`                                                  | 类级 JwtFree                      | —                                                                | —                       | 类级 SignFree + CapFree + LockFree + DeviceFree                     | 引导端点                        |
| `SecuritySignMiniAppController.issueKey`                                                        | —                                 | —                                                                | —                       | 类级 SignFree + CapFree + Throttle                                  | 豁免 + `user.ct` 校验           |
| `SecurityCapController.getChallenge` / `getRedeem`                                              | 类级 JwtFree                      | —                                                                | —                       | 类级 CapFree + DeviceFree + LockFree + Throttle + SignFree          | 引导端点                        |
| `SecurityRsaController.getPublicKey`                                                            | JwtFree                           | —                                                                | —                       | SignFree + CapFree                                                  | 引导端点                        |
| `SecuritySensitiveController.checkVerificationStatus` / `verify`                                | —                                 | —                                                                | —                       | Tx                                                                  | 豁免（self-scoped step-up）     |
| `AuthClientPolicyController.list` / `read` / `update` / `updateStatus`                          | —                                 | `AUTH.POLICY.*`                                                  | 全部 VisitorDeny        | Tx + OperateLog（写）                                               | —                               |
| `SysDeviceController.initial`                                                                   | JwtFree                           | —                                                                | —                       | SignFree + CapFree + DeviceFree + Throttle + Tx                     | 引导端点                        |
| `SysDeviceController.getCurrentUser` / `getHistoryUsers`                                        | —                                 | `DEVICE.READ/LIST` + `@HasRole(root, developer, admin, OR)`      | 全部                    | —                                                                   | —                               |
| `SysDeviceController.lock` / `unlock` / `ban` / `unban` / `read` / `list`                       | —                                 | `DEVICE.*` + `@HasRole(...)`                                     | 全部                    | Tx + OperateLog                                                     | —                               |
| `SysUserController.create/read/update/delete/list`                                              | —                                 | `USER.*`                                                         | list 有 VisitorDeny     | SensitiveForTarget（update 条件 / delete）+ Tx                      | —                               |
| `SysUserMeController.updateProfile`                                                             | —                                 | `USER.UPDATE_PROFILE`                                            | —                       | —                                                                   | —                               |
| `SysUserMeController.getMfaStatus` / `getProfile` / `switchRole` / `switchRoleMode`             | —                                 | —                                                                | —                       | —                                                                   | 豁免（self-scoped）             |
| `SysUserIdentityController.*`                                                                   | —                                 | —（全部）                                                        | —                       | Sensitive（unbind/update/updateStatus）+ Throttle                   | 全部豁免（self-scoped）         |
| `SysUserLockController.get/updatePreference/lock/unlock/verifyStart/verifyFinish`               | —                                 | —                                                                | —                       | LockFree（多数）                                                    | 全部豁免                        |
| `SysUserLockController.resetUserLock`                                                           | —                                 | `USER.LOCK.RESET`                                                | —                       | SensitiveForTarget + Tx + OperateLog                                | —                               |
| `SysUserPreferenceController.get`                                                               | JwtOptional                       | —                                                                | —                       | LockFree + SignFree + MFAFree + DeviceFree                          | 匿名可读默认偏好                |
| `SysUserPreferenceController.basic/accessibility/theme/layout`                                  | —                                 | ~~`USER.PREFERENCE.*`~~（2026-12-16 已移除，现无权限点多端自助） | —                       | —                                                                   | —                               |
| `SysUserMfaTotpController.generate/bind/unbind/verifyTotp`                                      | —                                 | —                                                                | —                       | 类级 MFAFree + LockFree + Tx +（verify 加 `AuthRefreshEntryGuard`） | 全部豁免                        |
| `SysUserMfaTotpController.updateStatus`                                                         | —                                 | `USER.MFA_TOTP.UPDATE_STATUS`                                    | —                       | Tx                                                                  | —                               |
| `SysUserMfaWebauthnController.*`                                                                | —                                 | —                                                                | —                       | 类级 MFAFree + LockFree +（verify 加 `AuthRefreshEntryGuard`）      | 全部豁免                        |
| `SysRoleController.create/read/update/list`                                                     | —                                 | `ROLE.*`                                                         | —                       | Tx（写）                                                            | —                               |
| `SysMenuController.getTree`                                                                     | —                                 | —                                                                | VisitorDeny             | —                                                                   | 豁免（菜单树 + visitor 显式拒） |
| `SysMenuController.create/read/update/delete/list`                                              | —                                 | `MENU.*`                                                         | —                       | —                                                                   | —                               |
| `SysDeptController.*`                                                                           | —                                 | `DEPT.*`                                                         | —                       | —                                                                   | —                               |
| `SysPostController.*`                                                                           | —                                 | `POST.*`                                                         | —                       | —                                                                   | —                               |
| `SysDictDataController.*`                                                                       | —                                 | `DICT.DATA.*`                                                    | —                       | —                                                                   | —                               |
| `SysDictTypeController.getDictByType`                                                           | —                                 | —                                                                | —                       | —                                                                   | 豁免（登录用户参考数据）        |
| `SysDictTypeController.create/read/update/delete/list`                                          | —                                 | `DICT.TYPE.*`                                                    | —                       | —                                                                   | —                               |
| `SysEmployeeController.*`                                                                       | —                                 | `EMPLOYEE.*`                                                     | —                       | Tx（绑定）                                                          | —                               |
| `SysDeletedController.recoverMine/recover`                                                      | —                                 | `DELETED.RECOVER*` +（recover 加 `@HasRole`）                    | —                       | Tx + OperateLog                                                     | —                               |
| `SysLogAuthController.*`                                                                        | —                                 | `LOG.AUTH.*`                                                     | list 有 VisitorDeny     | —                                                                   | —                               |
| `SysLogOperateController.getDevice/getSnapshot/read/list`                                       | —                                 | `LOG.OPERATE.*`                                                  | —                       | —                                                                   | —                               |
| `SysLocaleController.getMessage`                                                                | JwtFree                           | —                                                                | —                       | LockFree + SignFree + CapFree + DeviceFree                          | 公开                            |
| `SysLocaleController.create/read/update/delete/deleteMany/list`                                 | —                                 | `LOCALE.*`                                                       | —                       | —                                                                   | —                               |
| `SysLangController.listPublic`                                                                  | JwtFree                           | —                                                                | —                       | LockFree + SignFree + CapFree + DeviceFree + Cache                  | 公开                            |
| `AuthPolicyController.*`                                                                        | —                                 | `AUTH.POLICY.*`                                                  | 全部                    | Tx + OperateLog                                                     | —                               |
| `AppTechHealthController.*`                                                                     | —                                 | `HEALTH.*` + 类级 `@HasRole(root, developer, OR)`                | —                       | —                                                                   | 矩阵延后登记                    |
| `AppKeyController.getCurrent`                                                                   | —                                 | 直写 `PERMISSION=app:key:read`（仅 RSA_PAIR 生效）               | —                       | `AppKeyCurrentGuard`                                                | 条件权限                        |
| `AppKeyController.init` / `rotate`                                                              | —                                 | `@HasRole(root)`                                                 | —                       | Tx                                                                  | —                               |
| `AppSettingController.getPublicSettings` / `getPrivateSettings`                                 | 公开版 JwtFree；私有版仅 LockFree | —                                                                | —                       | —                                                                   | 私有版豁免                      |
| `AppSettingController.refreshCache`                                                             | —                                 | `app:setting:update`（const）                                    | —                       | —                                                                   | —                               |
| `AppErrorController.error40000`                                                                 | —                                 | 类级 `@HasPermission` + `@HasRole`                               | —                       | DevOnly                                                             | —                               |
| `AppLoggerController.readFile` / `AppMonitorCacheController.*` / `AppMonitorServerController.*` | —                                 | 类级 `@HasRole` + `@HasPermission`                               | Server 类级 VisitorDeny | —                                                                   | —                               |
| `SharedAliController.getSTSToken` / `SharedAreaController.*`                                    | —                                 | `@HasPermission`                                                 | —                       | —                                                                   | —                               |
| `AppMonitorUserController.list` / `read` / `forceQuit`                                          | —                                 | `MONITOR.USER.LIST/READ/FORCE_QUIT`                              | —                       | —                                                                   | —                               |
| `AppMonitorUserController.monitor`                                                              | JwtFree                           | —                                                                | —                       | SignFree + CapFree + DeviceFree + Tx + DataScopeSystemChannel       | 心跳                            |
| `AppController.getHello`                                                                        | JwtFree                           | —                                                                | —                       | 类级 DeviceFree                                                     | 公开                            |
| `AppController.getHelloWithAuth` / `getPkgDeps`                                                 | —                                 | —                                                                | —                       | —                                                                   | 豁免                            |

### 4.3 覆盖结论

1. **「有元数据」≠「有正确的判定」**：`@HasPermission` 只证明权限串存在，不证明 clientType 被约束；`@HasRole(root, developer, OR)` 在 COMBINE 下等价于「集合含其一」，不证明当前角色生效。
2. **靠豁免表的端点集中在三类**：self-scoped（会话、身份、MFA、锁屏、微信绑定、sessions、permission 菜单）、登录链前置（OTP/OPAQUE/refresh/OAuth）、引导端点（sign/rsa/cap/device initial）。这三类都没有**显式的 clientType 声明**，只能靠 handler 内 `assertEndpointClientAllowed` 或服务层复查。
3. **豁免表的 `reason` 是自然语言**，`permission-coverage.drift.spec.ts` 只校验非空 + 未过期 + handler 存在（`:118-` 之后的收集逻辑 + registry 字段校验），不校验「该端点是否真的 self-scoped」。例如 `SysUserIdentityController.*` 全部登记为 self-scoped，但它的 `list` 接受 `purpose` 参数（`:55`）——作用域正确性由 service 保证，没有机械证据。
4. **`@JwtFree` 是唯一的「公开」标记**（`permission-coverage.drift.spec.ts:22`），它同时被用于「完全匿名」「登录链前置」「引导端点」三种语义；`@JwtOptional` 只用于 `user_preference.get` 和 monitor 心跳，但 OpenAPI 声明与运行时语义靠人工同步（`jwt-access.guard.ts:260-270` 的注释就是为此写的）。

---

## 5. 根因聚类

### 5.1 判定点分层与重复热点

```mermaid
flowchart LR
  subgraph L1["L1 Middleware"]
    A1["realIp (1)"]
    A2["isPostman / isBot / isSuspicious (1)"]
    A3["cookie-session 容器 (1)"]
  end

  subgraph L2["L2 Pre-auth Guards"]
    B1["Device (1)"]
    B2["Risk pre (1)"]
    B3["CAP pre (1)"]
    B4["clientType 解析 (1)"]
  end

  subgraph L3["L3 Auth Guard"]
    C1["JWT 验签 (1)"]
    C2["session 记录 (1)"]
    C3["旧账号隔离维度 × ct (2-3 处)"]
    C4["av / live snapshot (1)"]
    C5["policy.status (1)"]
  end

  subgraph L4["L4 Post-auth Guards"]
    D1["Risk post (1)"]
    D2["CAP post (1)"]
    D3["MFA (3 处豁免)"]
    D4["Sign (2 分支)"]
    D5["Lock (1)"]
  end

  subgraph L5["L5 Authorization"]
    E1["root (4 类判据 / 7 落点)"]
    E2["visitor (7 处判定/派生)"]
    E3["permission 串 (2 份派生)"]
    E4["data scope (2 条入口)"]
  end

  subgraph L6["L6 Handler / Service"]
    F1["endpoint client 白名单 (10+ 处)"]
    F2["旧账号隔离维度 复核 (wechat 4 处)"]
    F3["ct 白名单 (miniapp 1 处)"]
    F4["部门天花板 / 目标保护 (2 套)"]
  end

  subgraph L7["L7 DB"]
    G1["RLS all / scoped / system / anonymous"]
  end

  L1 --> L2 --> L3 --> L4 --> L5 --> L6 --> L7
  C3 -.->|"默认 observe"| E1
  E4 -.->|"旧账号隔离维度 门只在 provider"| G1
  F1 -.->|"重复 C3 的结论"| C3
```

### 5.2 根因 → 现象

```mermaid
flowchart TD
  RC1["RC1 无单一 AuthContext<br/>主体事实在 6 条链上各自解析"]
  RC2["RC2 默认值与兼容分支<br/>observe / 默认 admin-web / 缺省放行"]
  RC3["RC3 元数据靠豁免表<br/>扫描器只看装饰器存在"]
  RC4["RC4 多份 session 表示<br/>Redis / RT 行 / AT sid / MFA 缓存"]
  RC5["RC5 双源授权<br/>permission 串 vs data scope"]
  RC6["RC6 判定散落 handler / service<br/>补丁式 assert"]
  RC7["RC7 Guard 顺序固定但语义分叉<br/>同类双实例 + 装饰器反序"]
  RC8["RC8 测试客户端与真实端不一致<br/>矩阵只执行部分 scope"]

  RC1 --> S1["同一请求不同层得出不同 旧账号隔离维度 / ct / device"]
  RC1 --> S2["跨端登录只在日志里出现"]
  RC2 --> S2
  RC2 --> S3["生产靠启动闸兜底；dev/stage 默认不安全"]
  RC3 --> S4["新增端点可合法地少走判定"]
  RC3 --> S5["review 反复发现漏挂 / 错挂"]
  RC4 --> S6["撤销不彻底 / 按行删会话静默 miss"]
  RC4 --> S7["MFA 状态两处语义混用"]
  RC5 --> S8["有权限无数据 / 有数据无权限"]
  RC5 --> S9["ALL 放行与目标保护分叉"]
  RC6 --> S4
  RC7 --> S10["顺序调整会静默反转 pre/post 语义"]
  RC8 --> S11["矩阵绿但真实端 40102 / 40121"]
```

### 5.3 八个根因（按严重度）

#### RC1 — 没有单一 AuthContext：主体事实在 6 条链上各自解析

**证据**：

- `client-profile.ts:21-32`（guard 视角）vs `client-context.ts:63-85`（登录入口视角）：同名语义、相反默认。
- `access-payload.validator.ts:157-167` 用 AT claim + session record；`rbac-authorization.provider.ts:308-322` 用用户行；`wechat-auth.service.ts:753` 用用户行再比一次。
- `sign.guard.ts:163` 直接 `req.user`；`mfa.guard.ts:118-121` 直接 `req.user`；`lock.guard.ts:52-56` 直接 `req.user`——三种「user 缺失」处理不同（前两者放行，JWT 层已经拒绝）。
- `data-scope.service.ts:291` 与 `als.interceptor.ts:49-50` 是两条 data scope 入口。

**后果**：任何「A 层认为已登录/已绑定端、B 层认为没有」的组合都会产生不一致；review 每次只能逐个 case 对齐，无法证明「全对齐」。

#### RC2 — 默认值与兼容分支：observe-only、默认 admin-web、缺省放行

**证据**：

- `access-payload.validator.ts:169-182` / `:184-200`：enforce 关闭 → warn。
- `refresh.shared.service.ts:947-966` / `:976-985`：同上。
- `shared.service.ts:63-72`：登录 旧账号隔离维度 不一致 → warn。
- `client-policy.service.ts:99-106`：两个开关默认 `false`（`auth-enforce.ts:19-27` 未设置 = observe；`:56-79` 只在 `NODE_ENV=production` 强制显式）。
- `risk.guard.ts:119-121` / `:178`：风险只观察，不阻塞。
- `cap.guard.ts:109-121`：无决策时非敏感端点放行。
- `mfa.guard.ts:118-121` / `:128-131` / `:143-146`：三种跳过。
- `device.guard.ts:120-128`：端策略关闭时跳过。
- `roles.guard.ts:28-30`（`@Optional` provider）与 `:75-84`：端口缺失回落 AT 快照。
- `client-policy.service.ts:281-303`：读表失败按「无行」处理（默认策略）。

**后果**：这些分支单独看都有合理理由（滚动升级、零回归、可用性），合起来构成「默认不安全」的开关面；只有生产启动闸（`auth-enforce.ts:56-79`）兜底两个 clientType 开关，其余（risk/CAP/MFA/device/optional provider）没有等价闸。

#### RC3 — 元数据覆盖靠豁免表，扫描器只检查「装饰器存在」

**证据**：

- `permission-coverage.drift.spec.ts:22-28`：只认 `HasPermission` / `HasRole`；`:36-52` 只认 HTTP 装饰器名。
- `permission-coverage.registry.ts:21-347`：豁免是自然语言 + 过期日，没有「作用域正确性」的可执行断言。
- `authorization-matrix.expectations.ts:13-16`：只执行 `auth-system` / `app-domain`；`:29-62` 其余逐 handler 延后；`:72` `PREEMPTION_CODES` 为空。
- `guard-order.drift.spec.ts:20-33`：只比类名序列，不比「phase 参数」。
- `data-scope-system-channel.registry.ts:21-146`：按**文件**登记，文件内新 handler 自动获得豁免（decorator 是 controller 级时更明显，例如 `WechatController` 整个 controller、`AuthRefreshController` 整个 controller）。

**后果**：门禁保证「每个 handler 有某个装饰器或登记」，不保证「该 handler 真的 require 正确的 clientType/permission」。新增端点最容易在这里合法逃逸。

#### RC4 — 多份 session 表示，撤销路径不唯一

**证据**：见 §3.3；关键行：

- `session.service.ts:77-82`（key 归一）、`:300-334`（按 clientType 撤销）、`:340-376`（按 user/device/sid 撤销）。
- `refresh.shared.service.ts:209-220`（按行撤销会话）、`:791-830`（旧行按 clientType 清）。
- `access-payload.validator.ts:141-148`（会话键缺失即 40101）。
- `mfa.cache.ts:27-30`（sid 维度缓存）。

**后果**：任何「撤销」语义变更必须同时改 4–5 处；漏一处就是「登出后旧 AT 仍可用」或「同设备另一端被误踢」。

#### RC5 — 权限与数据权限双源

**证据**：

- `rbac-authorization.provider.ts:231-290`（权限串）vs `:297-325`（data scope）。
- `data-scope.service.ts:160-192`（缓存 epoch）vs `cacheAuthzService` 的 `av` 键。
- `als.interceptor.ts:65-77`（系统通道只对匿名生效）vs `data-scope.service.ts:280-345`（service 内直接断言）。
- `permission.guard.ts:78-90` 的 root 短路与 `data-scope.service.ts:229` 的 `hasRoot` 是两套。

**后果**：review 里的「ALL 数据权限 + 无权限点」或「有权限点 + SELF」类问题，本质是两条链没有一致性约束；两套缓存失效时机也不同（av vs epoch）。

#### RC6 — 判定散落 handler / service（补丁式）

**证据**：§3.7 的白名单表；`wechat-auth.service.ts:742-754`；`miniapp-sign.controller.ts:56-58`；`key.current.guard.ts:28-36`；`user.shared.service.ts:64` / `user.repo.service.ts:182`（safe role 两处）；`user.crud.service.ts:58/69`（safe role 第三处）。

**后果**：新入口没有可复制的「判定模板」；review 需要逐 handler 追，无法靠一个清单证明覆盖。

#### RC7 — Guard 顺序固定，但同类双实例与装饰器反序

**证据**：

- `app.module.ts:113-138` 两次注册 Risk / CAP；`guard-order.drift.spec.ts:14-18` 明确「不许去重」，但没有 phase 断言。
- `hasPermission.decorator.ts:9-11` 与 `hasRole.decorator.ts:38-41` 的注释：controller 级装饰器必须放在 JWT 之前，**顺序是反的**。
- `app.module.ts:98` 注释同样提醒。
- `sign.guard.ts:154`（nonce 先消费）→ `:206`（签名后比对）：失败请求已经消耗 nonce；`cap.guard.ts:165`（成功后才标记 critical factors）。
- `device.guard.ts:194` / `sign.guard.ts:439-441` / `:478-486` 在 guard 内写 cookie（副作用）。

**后果**：顺序是安全语义的一部分，但只有「类名序列」被机械守护；调整顺序的 PR 可以过门禁，只在运行时才暴露（例如 CAP 跑到 JWT 前会让 `request.user` 为空）。

#### RC8 — 测试客户端与真实端不一致，门禁覆盖不全

**证据**：

- `authorization-matrix.expectations.ts:13-16`：只执行两个 scope；`DEFERRED_HANDLERS` 逐条延后。
- `authorization-matrix.api-spec.ts:26-35`：用固定账号矩阵 + 真实 HTTP，但 `loginAs` 会主动 `seedMfaVerifiedCache`（`:139`）——测试里 MFA 永远已证明。
- `permission-coverage.drift.spec.ts:71-90` 只做源码扫描，不启动应用。
- `client-token-storage.drift.spec.ts:6-13` 自述「行为测试看不到 AT 落在哪个 storage」，说明端侧只能做结构门禁。
- 现有审计文档 `review/backend/auth-audit-2026-12-11.md` 的结论：多端只在 server 与测试夹具成立。

**后果**：矩阵绿 ≠ 真实客户端绿；review 反复发现「测试没覆盖到的入口」（例如 `@JwtOptional`、SSE、`@DataScopeSystemChannel` 的已登录路径）。

---

## 6. 目标抽象建议（只给方向）

> 不写实施计划、不排期；只划边界与「谁拥有什么」。

### 6.1 目标形态

```mermaid
flowchart TD
  REQ[Request] --> RESOLVE["PrincipalResolver (唯一入口)"]
  RESOLVE --> CTX["AuthContext (immutable, request-scoped)"]

  CTX --> G1["PreAuthGuard: IP / Security / Device / Risk / CAP"]
  CTX --> G2["AuthnGuard: AT/RT 验签 + session + av"]
  CTX --> G3["AuthzGuard: 旧账号隔离体系 / Client / Permission / Role / Visitor / MFA / Sign / Lock"]
  CTX --> G4["DataScopeResolver + RLS"]

  G3 --> DEC["AuthorizationDecisionService (唯一 root/visitor/permission 判定)"]
  G4 --> DS["DataScopeService (唯一 data scope 解析)"]

  DEC --> H[Handler]
  DS --> H
  H --> S[Service]
  S --> DB[(PG + RLS)]

  META["声明式 @Authz(...) 元数据"] -.-> G1
  META -.-> G2
  META -.-> G3
  META -.-> G4
```

### 6.2 七个抽象

1. **`AuthContext`（唯一的请求主体事实）**
   内容：`principal { userId, 旧账号隔离维度, clientType, sid, deviceId, deviceSource, av, roles, effectiveRoleMode, mfa }`、
   `transport { jtiSource, deviceSource, isBrowser }`、`policy { requireDevice, requireSign, requireCap, requireMfa, shareToken, status }`、
   `dataScope`、`decisionTrace`。
   由 `PrincipalResolver` 在 **JWT 之后、所有 post-auth guard 之前**一次性构造并冻结（`Object.freeze`），
   下游**禁止**再读 `req.headers` / `req.cookies` 推导身份。
   复用：`access-payload.validator.ts` 已经是 80% 的内核（session/av/policy/snapshot 都在里面），把它从「返回 payload」改成「返回 AuthContext」即可。
   废弃：`resolveGuardRequestClientType` 的「未登录默认 admin-web」语义（改为 `AuthContext` 不存在 → 需要端的 guard 直接拒绝或读显式 Public 策略）。

2. **`AdmissionGuard` / `ClientBindingGuard`（显式 旧账号隔离维度×client 绑定）**
   端点声明 `@Authz({ 旧账号隔离维度: 'admin', clients: ['admin-web','admin-desktop'] })`；
   guard 在 JWT 之后比较 `AuthContext.clientType` 与声明；
   不声明 = 拒绝（默认拒绝），不再有「未声明就 admin」。
   复用：`client-context.ts` 的 `assertEndpointClientAllowed` 改成策略表查询（`auth_client_policy.allowed_entry` 或 contract 常量表）。
   废弃：10+ 处 handler 内 `assertEndpointClientAllowed`（§3.7）与 `wechat-auth.service` 的 4 处 旧账号隔离维度 复核。

3. **`AuthPolicyService`（每请求一份策略快照）**
   现在 `Device / CAP / Sign / MFA` 每个 guard 各调一次 `resolveByClientType`，JWT validator 还会再读一次 policy（有 60s 进程内缓存，但仍是 5 次解析 + 5 份默认值分支）。
   改为：`PrincipalResolver` 解析一次 `AuthClientPolicy` 放进 `AuthContext`，guard 只读字段；
   同时把「端被停用」「allowed entry」「require_*」统一到一份策略对象。
   复用：`client-policy.service.ts` 的解析/地板逻辑不变，只改调用面。

4. **`AuthorizationDecisionService`（唯一授权判定）**
   输入：`AuthContext` + `required { permission[], role[], visitorPolicy }`；
   输出：allow / deny + reason。
   内部只保留**一套** root/visitor/effectiveRoleMode 判据（现在是 4 类 root 判据 / 7 个落点、7 处 visitor 判定/派生）。
   复用：`permission-match.ts`（纯函数，已跨端共享）、`RbacAuthorizationProvider`（实时 membership）。
   废弃：`roles.guard.ts` 里重复的 root 短路、`menu.shared.service.ts` 的第三份 visitor 派生（改为调用同一 service）、`WalnutAdminGuardVisitorDeny`（折叠为 `@Authz({ visitor: 'deny' })`）。

5. **声明式元数据（一个 `@Authz` 取代散装装饰器）**
   `@Authz({ public?: boolean, 旧账号隔离维度?, clients?, permission?, role?, visitor?, mfa?, sign?, device?, cap?, dataScope?, lock? })`
   由一个 `AuthzGuard` 编排，或保留多个 guard 但**全部读同一个 metadata**。
   门禁侧：扫描器要求每个 handler 必须有一个 `@Authz`（或显式 `@Public(reason)`），
   并校验 `旧账号隔离维度`/`clients` 与 permission 前缀的一致性（例如 `system:*` 只能 admin 旧账号隔离维度）。
   复用：现有 `@HasPermission` / `@HasRole` 的语义可以直接映射；`permission-coverage.registry.ts` 降级为「历史豁免账本」，新端点不再允许登记。

6. **Guard 顺序：显式 phase，而不是「同类注册两次」**
   在 `APP_GUARD` 里引入 `AUTH_PHASE`（`pre-auth` / `authn` / `post-auth` / `authorize`）元数据，
   `guard-order.drift.spec.ts` 校验 `(phase, class)` 序列而不是仅 class 名；
   `Risk` / `CAP` 各只注册一次，内部按 `AuthContext` 是否存在分叉（或拆成 `RiskPreAuthGuard` / `RiskPostAuthGuard` 两个类）。
   复用：现有黄金序列的思想；把「顺序真源」从数组位置提升为显式 phase。

7. **默认拒绝 + 可观测的「为什么拒绝」**
   所有安全 guard 的 `@Optional` 依赖改为**构造期必填**（缺绑定 → 启动失败，而不是运行时回落 AT 快照）；
   `resolveClientContext` / `resolveGuardRequestClientType` 的默认值改为「必须显式声明」；
   `AuthContext.decisionTrace` 记录每个 guard 的结论与依据，统一进审计（现在只有 `riskDegraded` 与 auth log）。

### 6.3 复用 / 废弃清单

| 复用                                                              | 理由                                                                          |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `access-payload.validator.ts`                                     | 已经是 session/av/policy/snapshot/device 的单一内核，只差「输出 AuthContext」 |
| `client-context.ts` + `client-policy.service.ts`                  | 解析与策略逻辑正确，缺的是「一次解析、全链共享」                              |
| `authorization.port.ts` + `RbacAuthorizationProvider`             | 端口抽象正确，guard 已只依赖端口；保留                                        |
| `permission-match.ts`                                             | 跨端唯一实现，已有测试与快照；保留                                            |
| `data-scope.service.ts` + `data-scope.rls.ts`                     | 解析/谓词/RLS 形状正确；需要收口调用面                                        |
| `guard-order.drift.spec.ts` / `permission-coverage.drift.spec.ts` | 门禁形态正确；需要升级判据（phase、Authz 元数据、语义一致性）                 |

| 废弃 / 合并                                              | 理由                                                                             |
| -------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `resolveGuardRequestClientType` 的默认值                 | 与 `resolveClientContext` 语义相反，是 RC1 的直接来源                            |
| handler 内 `assertEndpointClientAllowed`（10+ 处）       | 重复、易漏；移入 `AdmissionGuard`                                                |
| `wechat-auth.service` 的 4 处 旧账号隔离维度 复核        | 同上（保留 1 处作为纵深即可）                                                    |
| `WalnutAdminGuardVisitorDeny`                            | 折叠为 `@Authz({ visitor: 'deny' })`                                             |
| `AuthRefreshEntryGuard`                                  | 合并进 RT 入口策略（`getTokenByJti` 的 caller 绑定已经是同一语义）               |
| `roles.guard.ts` 内重复的 root 短路                      | 调用 `AuthorizationDecisionService`                                              |
| `menu.shared.service.ts` 的 visitor 派生                 | 调用 `RbacAuthorizationProvider` / 同一纯函数                                    |
| 同名 guard 的两次 `APP_GUARD` 注册                       | 改为显式 phase 或拆类                                                            |
| 安全 guard 的 `@Optional` provider                       | 改为必填（启动期失败）                                                           |
| `旧准入强制开关` / `AUTH_CLIENT_ENFORCE` 的 observe 分支 | 迁移完成后删除开关，保留「显式允许的跨端共享」策略字段                           |
| `req.isPostman` 在多个 guard 各自判断                    | 收敛到 middleware 的单一 `request.isDevNoise` 标记（仍是噪声过滤，不是安全边界） |

### 6.4 建议的抽象边界（一句话版）

- `libs/auth`：**拥有** AT/RT 的验签、session、token 签发与 `AuthContext` 构造；**不**知道 permission / role。
- `libs/guards`：**只做执行**（读 `AuthContext` + 声明式 metadata），**不**读 DB、不解析 header、不推导 旧账号隔离维度。
- `libs/identity`：**拥有** membership（user/role/dept）与写路径的 safe-role / 目标保护。
- `libs/system/data-scope`：**拥有** data scope 解析与 RLS 设置；其他层只能经 provider 或该 service 的单一入口访问。
- `apps/api`：**拥有**组合根与声明式元数据；controller 里不再出现 `resolveClientContext` / `assertEndpointClientAllowed` / 旧账号隔离维度 判断。

---

## 7. 为什么 review 会反复发现问题（门禁视角）

| 门禁                                      | 实际判据                                               | 拦不住什么                                                                          |
| ----------------------------------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| `guard-order.drift.spec.ts`               | 类名序列（`GOLDEN_APP_GUARD_SEQUENCE`）                | 同类双实例的 phase；顺序调整后的语义反转；装饰器反序                                |
| `permission-coverage.drift.spec.ts`       | 每个 handler 有 `HasPermission` / `HasRole` 或登记豁免 | 权限点是否与 clientType 匹配；豁免理由是否成立；`@JwtFree` 是否被滥用               |
| `authorization-matrix.scan.drift.spec.ts` | 扫描面 + DEFERRED 登记                                 | 只执行的 scope 之外的运行时行为                                                     |
| `authorization-matrix.api-spec.ts`        | auth-system + app-domain 的真实 HTTP                   | 其他 scope；测试里 MFA 恒已证明；测试客户端与真实端差异                             |
| `data-scope-system-channel.drift.spec.ts` | 文件级登记                                             | 文件内新增 handler 自动获得豁免；已登录路径是否真的降级                             |
| `openapi-auth-contract.drift.spec.ts`     | OpenAPI 的 security 声明                               | 运行时是否真的按声明执行（`@JwtOptional` 的「可选」语义）                           |
| `client-token-storage.drift.spec.ts`      | 端侧源码结构                                           | 端侧真实请求是否带 `x-client-type` / `x-device-id` / RT 通道                        |
| `auth-enforce` 启动闸                     | 生产必须显式设置两个开关                               | dev / stage 默认 observe；其他默认放行分支（risk/CAP/MFA/device/optional provider） |

**结论**：现有门禁擅长拦「形态缺失」（没装饰器、序列变了、文件没登记），
**不擅长拦「语义不一致」**（同一语义两处实现、默认值不同、豁免理由不成立）。
所以每一轮 review 都能在「形态齐全但语义分叉」的区域找到问题——这不是 review 方法的问题，是**判定点没有唯一归属**的必然结果。

---

## 8. 附：最严重的 3 个根因 / 最该先收口的 3 个判定点（摘要）

### 最严重的 3 个架构根因

1. **RC1 无单一 AuthContext**：旧账号隔离维度 / clientType / session / device 在 middleware、pre-auth guard、JWT validator、post-auth guard、handler、service 六层各自解析，默认值与失败模式不同。
2. **RC2 默认值与兼容分支构成「默认不安全」开关面**：`旧准入强制开关` / `AUTH_CLIENT_ENFORCE` 默认 observe（仅生产启动闸兜底）、risk 只观察、CAP 无决策放行、MFA 三种跳过、device 策略跳过、`@Optional` provider 回落 AT 快照。
3. **RC3 元数据覆盖靠豁免表 + 形态扫描**：`permission-coverage.registry.ts` 与 `data-scope-system-channel.registry.ts` 用自然语言理由换机械放行；扫描器只验证「有装饰器」，不验证「判定语义正确」。

### 最该先收口的 3 个判定点

1. **`apps/server/libs/auth/src/modules/jwt/access-payload.validator.ts`**（`:120-243`）
   —— 把它从「校验并返回 payload」升级为「构造唯一 `AuthContext`」；同时把 `AUTH_CLIENT_ENFORCE` / `旧准入强制开关` 的默认值改为拒绝（保留显式 `shareToken` 作为唯一放宽通道）。
   这是所有 post-auth guard 的共同输入，收口收益最大。

2. **`apps/server/libs/auth/src/modules/shared/shared.service.ts:46-119` + `apps/server/libs/auth/src/modules/client/client-context.ts:63-109`**（登录签发的 旧账号隔离维度×client 绑定）
   —— 把「入口白名单」从 10+ 处 `assertEndpointClientAllowed` 移入策略表，在 `generateAuthTokens` 一次判定；
   删除 `observe` 分支与「未声明 → admin-web」的默认；`clientType` 一旦签发即权威，后续不得再用自报值覆盖。
   这是「跨端登录只在日志里出现」的唯一修复点。

3. **`apps/server/libs/guards/src/guards/permission.guard.ts` + `roles.guard.ts` + `visitor.guard.ts` + `libs/system/src/menu/shared/menu.shared.service.ts`**（授权语义）
   —— 四类 root 判据（7 个落点）/ 七处 visitor / 两份 permission 派生合并为一个 `AuthorizationDecisionService`；
   guard 只负责把 `AuthContext` 与 `@Authz` 元数据交给它。
   紧随其后应把 `data-scope.service.ts:280-345` 的 service 内断言也改为经同一 decision（或在 provider 门后统一），消除「权限与数据权限双源」。

### 建议的抽象边界（一句话）

**`libs/auth` 产事实（AuthContext），`libs/guards` 只执行（声明式 metadata），`libs/identity` 产 membership，`libs/system/data-scope` 产数据权限，`apps/api` 只做组合与声明。**
Controller 里不再出现任何 旧账号隔离维度 / client / permission 判断；guard 里不再出现任何 DB 读与 header 解析。
