# Token 与会话

> **定位**：解释 AT/RT 的职责边界、登录会话键、刷新轮换与登出/踢人时到底撤销了什么。
> **读者**：排查 40101/40102/40109/40120/40123/40124、改刷新链、或接非浏览器端登录的开发者。
> **权威边界**：刷新链的逐行行为与历史缺陷以 [认证全链](../modules/auth.md) §3 为准；本页补轮换与重放的流程图和撤销矩阵。

## 1. 职责

令牌层负责「登录之后，如何持续证明这个请求仍属于同一个会话」：

- **AT（Access Token）**：短时 JWT，走 `Authorization: Bearer`，携带 `sid`、授权版本 `av`、账号域 `realm` 与端类型 `ct`。
- **RT（Refresh Token）**：长时 JWT，payload 只含 `{ jti, sid }`（179346 起不再带 realm/ct；端与域以 RT 行为权威）；浏览器/桌面壳用 HttpOnly `RT_JTI` cookie，小程序/原生 App 用 `x-refresh-token` header 或 `body.refreshToken`。服务端 `auth_refresh_token` 行保存密文、撤销位、`client_type` / `realm` / `absolute_expires_at`。
- **会话**：Redis `AUTH:SESSIONS:<userId>:<deviceId>:<sessionId>`，只存 `SHA-256(sessionKey)`，是 AT 每次请求的在线性证明。
- **轮换**：每次刷新撤销旧 RT 行并插入新行（revoke-and-insert），旧 jti 永久失效；宽限期外重放触发 reuse detection。
- **会话管理**：`GET /auth/sessions`、`DELETE /auth/sessions/:sid`、`POST /auth/sessions/revoke-all` 提供本人会话列表、按 sid 踢与全端登出。
- **撤销**：登出、踢设备、改密/清密、全端登出分别撤 RT 并清会话/权限/MFA 缓存。

## 2. 关键表与缓存键

| 类型 | 名称                                                                | 作用                                                                                                                                                                                                                                                                                              |
| ---- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 表   | `auth_refresh_token`                                                | `jti`、`user_id`、`device_id`、`session_id`、`client_type`、`realm`、`absolute_expires_at`、`encrypted_token`、`expired_at`、`revoked`、`revoke_reason`；同 `(user, device, client_type)` 恰一行未撤销现役行（partial unique；`179345` 迁移把旧 `(user, device)` 索引改为三列，同设备可并存多端） |
| 表   | `sys_user_device`                                                   | 设备绑定与 `trusted`；刷新时作为新 AT `mfaVerified` 的来源                                                                                                                                                                                                                                        |
| 缓存 | `AUTH:SESSIONS:<userId>:<deviceId>:<sessionId>`                     | `{ authSessionKeyHash, realm?, clientType?, absoluteExpiresAt?, createdAt, lastAccessAt }`；TTL 与 RT 同寿命，且不能越过绝对上限                                                                                                                                                                  |
| 缓存 | `AUTH:MFA:VERIFIED:<userId>:<deviceId>`                             | 设备级第二因子可信缓存；TTL = AT 有效期，刷新不延长                                                                                                                                                                                                                                               |
| 缓存 | `AUTH:USER:AUTHZ:<userId>:<av>`                                     | 唯一用户级授权快照（角色面 + 派生权限面）；JWT strategy 与 `AuthorizationProvider` 共读；TTL = AT，版本变化后旧 av 键不可达                                                                                                                                                                       |
| 缓存 | `AUTH:ROLE:PERMISSIONS:<roleId>` / `AUTH:REALM:PERMISSIONS:<realm>` | 角色维度 / realm 维度的派生权限串；角色与菜单变更按维度失效                                                                                                                                                                                                                                       |
| 缓存 | `AUTH:USER:VERSION:<userId>` / `AUTH:USER:VERSION:GLOBAL`           | 用户授权版本 / 全局授权世代；改密、全端登出、角色变更 INCR，旧 AT 40120                                                                                                                                                                                                                           |
| 缓存 | `AUTH:DATA_SCOPE:<epoch>:<userId>`                                  | 数据权限描述符；用户角色/部门变化时按 epoch 失效                                                                                                                                                                                                                                                  |

> P2-3 收口后，旧的设备维度 `AUTH:PERMISSIONS:<userId>:<deviceId>` 已无读写方（Guard 改读
> `AuthorizationProvider`），`AUTH:USER:LIVE` / 设计中的 `AUTH:USER:ROLES` 也已合并进
> `AUTH:USER:AUTHZ:<userId>:<av>`；不要再把旧键当现役缓存描述。

AT payload 的关键字段（`apps/server/libs/token/src/token.service.ts` 的 `getJwtAccessTokenPayload`）：

| 字段                                                                     | 含义                                                                                                      |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| `userId` / `userName`                                                    | 账号标识                                                                                                  |
| `roleIds` / `roleNames` / `currentRole` / `currentRoleName` / `roleMode` | 登录时角色快照；JWT strategy 会用实时快照覆盖                                                             |
| `mfaSetup` / `mfaVerified`                                               | 账号是否已配置 MFA、当前设备是否已被信任                                                                  |
| `sid`                                                                    | 登录会话 id，对应 `AUTH:SESSIONS` 的第三段                                                                |
| `av`                                                                     | 授权版本号，对应 `AUTH:USER:VERSION`                                                                      |
| `realm` / `ct`                                                           | 账号域 / 端类型；旧 AT 缺省按 `admin` / `admin-web` 兼容，与会话记录不一致时受 `AUTH_CLIENT_ENFORCE` 约束 |

## 3. 接口清单

| 方法 / 路径                                          | 守卫要点                                                                       | 说明                                                                                                                                                               |
| ---------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| POST `/auth/refresh`                                 | Lock/Sign/MFA/JWT Free + `JwtRefreshGuard` + `@WalnutTx()`；**Device 不 Free** | 用 RT jti 换新 AT；RT 支持 cookie → `x-refresh-token` → `body.refreshToken` 三通道；浏览器端回种 cookie，非浏览器端响应体回 `refreshToken`；封禁/锁定设备不得续 AT |
| POST `/auth/signout`                                 | SignFree + JwtFree + DeviceFree + `JwtRefreshGuard` + `@WalnutTx()`            | 身份由 RT 行给出，AT 过期也能登出；只撤本 `(user, device, client_type)` 的 RT 与当前 sid 会话，另清本设备权限/MFA 缓存                                             |
| GET `/auth/sessions`                                 | 全链（登录即可）；`realm` / `clientType` / `deviceId` 可选过滤                 | 列本人现役会话：`sid`、`deviceId`、`clientType`、`realm`、`current`、`expiresAt`、`absoluteExpiresAt`                                                              |
| DELETE `/auth/sessions/:sid`                         | 全链 + `@WalnutTx()`                                                           | 按会话踢下线：只撤该 sid 所属 `(user, device, client_type)` 的 RT 行，同设备其他端保留；after-commit 删该 sid 会话键；下一次请求 40101                             |
| POST `/auth/sessions/revoke-all`                     | 全链 + `@WalnutTx()`                                                           | 全端登出；`keepCurrent=true` 保留当前会话（“退出其他设备”），返回 `{ revoked }`                                                                                    |
| POST `/auth/mfa/verify`                              | MFAFree + LockFree + `@WalnutTx()`                                             | 首次绑定 MFA 的收尾；成功后同样轮换 RT（见 [MFA](./mfa.md)）                                                                                                       |
| POST `/system/user/mfa/totp/verify`                  | MFAFree + LockFree + `@WalnutTx()`                                             | 真 TOTP 码校验成功后轮换 RT                                                                                                                                        |
| POST `/system/user/mfa/webauthn/authenticate/verify` | MFAFree + LockFree + `@WalnutTx()`                                             | WebAuthn 断言成功后轮换 RT                                                                                                                                         |
| DELETE `/system/user/device/force-quit/:deviceId` 等 | 全链                                                                           | 自助踢其他设备：撤目标 `(user, device)` 全部端 RT + 清三键                                                                                                         |
| PATCH `/system/device/:id/{lock,unlock,ban,unban}`   | 全链 + `system:device:*`                                                       | 封禁 = 踢下线：撤该设备上所有用户的 RT 并断 WS                                                                                                                     |

> 四个会轮换 RT 的入口：`/auth/refresh`、`/auth/mfa/verify`、`/system/user/mfa/totp/verify`、
> `/system/user/mfa/webauthn/authenticate/verify`。它们**统一**回种新 `RT_JTI` cookie，并
> 对非浏览器端在响应体回传 `refreshToken`（新 jti）+ `clientType`（与 OTP / 登录同形）；
> 漏回种 / 漏回 body 会让客户端下次刷新拿旧 jti，必然 40102。
>
> 三个 MFA verify 端点另挂 `AuthRefreshEntryGuard`（guards 先于 `@WalnutTx` 拦截器执行）：
> 旧 jti 在该入口就按 refresh 同口径处理 —— 宽限期外重放触发 reuse 撤销（40124）、绝对过期
> 40123、非 rotate 撤销 40102；这些写腿必须在事务外完成，事务内抛错回滚会把撤销一起吞掉。

## 4. 流程图：刷新轮换与旧 RT 重放

```mermaid
sequenceDiagram
  autonumber
  participant C as 客户端
  participant RG as JwtRefreshGuard
  participant TX as 轮换事务
  participant PG as auth_refresh_token
  participant R as Redis

  C->>RG: POST /auth/refresh（cookie / x-refresh-token / body）
  RG->>PG: getTokenByJti（非事务、不锁）
  alt 行不存在
    RG-->>C: 40102 REFRESH_TOKEN_EXPIRED
  else 行已撤销
    alt reason=rotate 且后继现役行仍在宽限期内
      RG-->>C: 40102（并发刷新/多标签竞争）
    else reason=rotate 且超过宽限期
      RG->>PG: 撤该设备全部 RT（reason=userKickOther）
      RG->>R: 删 AUTH:SESSIONS + [AuthMetrics] rt_reuse_detected
      RG-->>C: 40124 RT_REUSE_DETECTED
    else 其他撤销原因（登出/踢人/改密）
      RG-->>C: 40102
    end
  else 现役行
    RG->>TX: 验签 RT JWT（jti + sid）
    alt 声明 clientType 与 RT 行不一致且 AUTH_CLIENT_ENFORCE
      TX-->>C: 40121 CLIENT_MISMATCH
    else absolute_expires_at 已过
      RG->>PG: 撤该设备该端全部 RT（reason=versionUpgrade）
      RG->>R: 删该 sid 会话键
      RG-->>C: 40123 SESSION_ABSOLUTE_EXPIRED
    else 验签 + 行锁
      TX->>PG: findByJti(lock=true) 行锁
      TX->>PG: 旧行 revoked=true, reason=rotate
      TX->>PG: INSERT 新行（新 jti，同 user/device/sid/client_type）
      TX->>R: touchAuthSessionTTL，且不越过绝对上限
      TX->>TX: 签发新 AT（av + realm + ct）并重建 AUTH:USER:AUTHZ:<userId>:<av>
      TX-->>C: 新 AT + 新 RT jti
    end
  end
```

为什么能防重放：

- 旧行在轮换事务提交后永久 `revoked=true`。同一 `(user, device, clientType)` 的并发/多标签竞争在宽限期内（`AUTH_RT_REUSE_GRACE_SECONDS`，默认 10 秒）仍按 40102 处理；超过宽限期仍拿旧 jti 来换，视为 reuse detection：当前实现会撤销**该设备全部端**的会话、打印 `[AuthMetrics] rt_reuse_detected`、返回 40124。
- 行锁把「读校验 + 撤销 + 插入」串行化，保证同 `(user, device, client_type)` 不会出现两条未撤销行；**恰一路成功由行级撤销保证**，不依赖两个请求同时到达的时序假设。`179345` 迁移把现役行唯一索引从 `(user_id, device_id)` 改为三列，同设备可并存 web / 桌面 / 小程序 / App 会话。
- 绝对上限（`auth_refresh_token.absolute_expires_at`）在轮换中**不重置**：滑动 TTL 可以续，绝对上限到点后 refresh 返回 40123、JWT 层也会撤销会话并拒绝。默认 admin realm 7 天、app realm 30 天，按 `auth_client_policy` 可配。
- 跨端混用：请求声明的 `clientType` 与 RT 行不一致时，只有 `auth_client_policy.share_token=true` 且 realm 一致才放行；否则 `AUTH_CLIENT_ENFORCE` 开启返回 40121，默认观察模式只打 `[AuthClientObserve]`。

### 4.1 会话管理：列表、按 sid 踢、全端登出

```mermaid
sequenceDiagram
  autonumber
  participant C as 客户端
  participant SC as AuthSessionController
  participant SM as AuthSessionManagementService
  participant PG as auth_refresh_token
  participant R as Redis

  C->>SC: GET /auth/sessions?realm&clientType&deviceId
  SC->>SM: listSessions(userId, filters, currentSid)
  SM->>PG: findActiveByUserId（revoked=false）
  SM-->>C: items[{sid, deviceId, clientType, realm, current, expiresAt, absoluteExpiresAt}]

  C->>SC: DELETE /auth/sessions/:sid
  SC->>SM: revokeSessionBySid(userId, sid)
  SM->>PG: 校验 sid 属于本人 → 只撤该端 (user, device, client_type) 的 RT
  SM->>R: after-commit 删 AUTH:SESSIONS（按 sid / 设备）
  SM-->>C: true

  C->>SC: POST /auth/sessions/revoke-all { keepCurrent }
  SC->>SM: revokeAllSessions(userId, keepCurrent, currentSid)
  SM->>PG: 按 (device, client_type) 逐组撤 RT（keepCurrent=true 时跳过当前 sid）
  SM->>R: after-commit 删对应会话键
  SM-->>C: { revoked: number }

  Note over C,R: 被撤会话的下一次请求：JWT 查 AUTH:SESSIONS 无记录 → 40101（不等 AT 过期）
```

注意：会话撤销会同时触发 socket 主动断开 —— `AuthSessionService.revokeSession` 发 `AUTH_SESSION_REVOKED`（userId / deviceId / sid 范围），`AuthzCache.bumpVersion` 发 `AUTH_AUTHZ_VERSION_BUMPED`（按 userId），`socket.service` 监听后调用 `disconnect(true)`。事件是进程内 EventEmitter（当前单实例部署），跨实例广播不在本期。列表的 `sid` 是 PG uuid 形态，`current` 由本次 AT 的 `sid` 归一化比较得出。

## 5. 失败模式与错误码

| 码            | 含义               | 触发与处置                                                                                                                         |
| ------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| 40101         | AT 过期/会话不存在 | JWT 验签失败、AT 过期、`AUTH:SESSIONS` 查无（登出/踢人/按 sid 撤会话后也走这里）；客户端走刷新。注意绝对上限不是 40101，而是 40123 |
| 40102         | RT 过期/已撤销     | 行不存在、行已过期、设备不匹配、行 `session_id` 与 RT `sid` 不一致；旧 jti 在 reuse 宽限期内也按此处理                             |
| 40104         | 账号被禁止登录     | 用户禁用、当前角色停用、COMBINE 全角色停用                                                                                         |
| 40109         | 重复认证           | `on_new_login=reject` 且同 `(userId, deviceId, clientType)` 已有现役 RT；先登出或换设备                                            |
| 40120         | 授权版本落后       | 角色/状态/改密/全端登出变更后旧 AT 的 `av` 落后；强制刷新后重拉权限                                                                |
| 40121         | 端不匹配           | AT/RT 的 `realm` / `ct` 与会话/RT 行不一致；`AUTH_CLIENT_ENFORCE` 开启时拒绝，默认观察模式只告警                                   |
| 40122         | 端不被允许         | 登录入口白名单不允许该 `clientType`（如 OPAQUE 收到 `miniapp`）                                                                    |
| 40123         | 会话绝对过期       | `absolute_expires_at` 到点；滑动 TTL 仍有效也不能续，撤销该设备该端 RT + 当前 sid 会话                                             |
| 40124         | RT 重用            | 旧 jti 超过 `AUTH_RT_REUSE_GRACE_SECONDS`（默认 10 秒）被重放；撤销该设备全部会话并打 `[AuthMetrics] rt_reuse_detected`            |
| 40606 / 40607 | 设备锁定/封禁      | 刷新链不再 DeviceFree；封禁设备不能续 AT                                                                                           |

登出与踢人的撤销范围：

| 触发                                         | RT 范围                                                              | 会话/权限/MFA 缓存                                |
| -------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------- |
| `user-logout`（`POST /auth/signout`）        | 本 `(user, device, client_type)` 现役 RT                             | 当前 sid 会话键 + 本设备权限/MFA 缓存 + 风险结果  |
| `DELETE /auth/sessions/:sid`（本人会话）     | 该 sid 所属 `(user, device, client_type)` 现役 RT                    | 该 sid 会话键（after-commit；权限/MFA 不动）      |
| `POST /auth/sessions/revoke-all`（全端登出） | 按 `(device, client_type)` 分组撤销；`keepCurrent=true` 跳过当前 sid | 对应会话键（after-commit；权限/MFA 不动）         |
| `user-kick-other` / `admin-kick`             | 目标 `(user, device)` 全部端 RT                                      | 目标设备三键（after-commit）                      |
| `security-policy`（改密/清密/重置）          | 该用户全部设备 RT                                                    | 全设备会话/权限/MFA + 授权版本 INCR + socket 通知 |

## 6. 测试覆盖

| 层         | 文件                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API        | `apps/server/apps/api/test/api/auth/auth-p1.api-spec.ts`（会话 list / revoke-all）、`auth-session.api-spec.ts`、`authz-p0.api-spec.ts`、`jwt-guard.api-spec.ts`、`api/platform/guard-matrix.api-spec.ts`                                                                                                                                                                                              |
| 集成（PG） | `apps/server/apps/api/test/integration/auth/auth.refresh-token.pg.int-spec.ts`、`auth.login-chain.pg.int-spec.ts`                                                                                                                                                                                                                                                                                     |
| 纯单测     | `apps/server/libs/auth/src/modules/refresh/shared/__tests__/refresh.reuse.spec.ts`、`refresh.shared.service.spec.ts`、`apps/server/libs/auth/src/modules/session/__tests__/session-management.service.spec.ts`、`session.service.spec.ts`、`apps/server/libs/auth/src/modules/jwt/__tests__/jwt-access.strategy.spec.ts`、`apps/server/libs/auth/src/modules/shared/__tests__/shared.service.spec.ts` |
| 架构漂移   | `apps/server/apps/api/test/architecture/guard-order.drift.spec.ts`（全局 Guard 顺序）                                                                                                                                                                                                                                                                                                                 |

## 7. 关联 ADR 与计划

- [认证全链](../modules/auth.md) §3 —— revoke-and-insert、会话一致性、signout 三清。
- [后端多端认证与权限升级计划](../../plans/auth-multi-client-upgrade-plan.md) —— P1-4（RT 多通道）、P1-5（会话管理 API）、P1-6（绝对上限与重用检测）已落地；P1-7 的 admin-web/desktop 档位已接 Guard，原生端随 P1-8。
- **未接线**：P1-7 原生端安全档位 —— Sign / CAP / MFA / Risk / Lock 读取 deviceId 仍只认 `DEVICE_ID` cookie，`x-device-id` 的签名/设备闸随 P1-8；P1-8 的微信/手机号登录与 app realm 默认角色未接。P1-9/P1-10 与 P2 授权抽象已落地；`AUTH:PERMISSIONS` / `AUTH:USER:LIVE` 不再是现役键。
