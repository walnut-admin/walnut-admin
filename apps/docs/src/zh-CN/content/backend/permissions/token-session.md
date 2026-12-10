# Token 与会话

> **定位**：解释 AT/RT 的职责边界、登录会话键、刷新轮换与登出/踢人时到底撤销了什么。
> **读者**：排查 40101/40102/40109/40120/40123/40124、改刷新链、或接非浏览器端登录的开发者。
> **权威边界**：刷新链的逐行行为与历史缺陷以 [认证全链](../modules/auth.md) §3 为准；本页补轮换与重放的流程图和撤销矩阵。

## 1. 职责

令牌层负责「登录之后，如何持续证明这个请求仍属于同一个会话」：

- **AT（Access Token）**：短时 JWT，走 `Authorization: Bearer`，携带 `sid` 与授权版本 `av`。
- **RT（Refresh Token）**：长时 JWT，只在 `RT_JTI` 签名 cookie 里暴露 `jti`；服务端 `auth_refresh_token` 行保存密文与撤销位。
- **会话**：Redis `AUTH:SESSIONS:<userId>:<deviceId>:<sessionId>`，只存 `SHA-256(sessionKey)`，是 AT 每次请求的在线性证明。
- **轮换**：每次刷新撤销旧 RT 行并插入新行（revoke-and-insert），旧 jti 永久失效。
- **撤销**：登出、踢设备、改密/清密、全端登出分别撤 RT 并清会话/权限/MFA 缓存。

## 2. 关键表与缓存键

| 类型 | 名称                                                     | 作用                                                                                                                                                                                                     |
| ---- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 表   | `auth_refresh_token`                                     | `jti`、`user_id`、`device_id`、`session_id`、`client_type`、`absolute_expires_at`、`encrypted_token`、`expired_at`、`revoked`、`revoke_reason`；同 `(user, device)` 恰一行未撤销现役行（partial unique） |
| 表   | `sys_user_device`                                        | 设备绑定与 `trusted`；刷新时作为新 AT `mfaVerified` 的来源                                                                                                                                               |
| 缓存 | `AUTH:SESSIONS:<userId>:<deviceId>:<sessionId>`          | `{ authSessionKeyHash, realm?, clientType?, absoluteExpiresAt?, createdAt, lastAccessAt }`；TTL 与 RT 同寿命，且不能越过绝对上限                                                                         |
| 缓存 | `AUTH:MFA:VERIFIED:<userId>:<deviceId>`                  | 设备级第二因子可信缓存；TTL = AT 有效期，刷新不延长                                                                                                                                                      |
| 缓存 | `AUTH:PERMISSIONS:<userId>:<deviceId>`                   | 权限缓存；登出/踢人/角色变更时删除                                                                                                                                                                       |
| 缓存 | `AUTH:USER:VERSION:<userId>` / `AUTH:USER:LIVE:<userId>` | 授权版本与实时快照；改密/全端登出会 INCR/DEL                                                                                                                                                             |
| 缓存 | `AUTH:DATA_SCOPE:<epoch>:<userId>`                       | 数据权限描述符；用户角色/部门变化时按 epoch 失效                                                                                                                                                         |

AT payload 的关键字段（`apps/server/libs/token/src/token.service.ts` 的 `getJwtAccessTokenPayload`）：

| 字段                                                                     | 含义                                                                |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------- |
| `userId` / `userName`                                                    | 账号标识                                                            |
| `roleIds` / `roleNames` / `currentRole` / `currentRoleName` / `roleMode` | 登录时角色快照；JWT strategy 会用实时快照覆盖                       |
| `mfaSetup` / `mfaVerified`                                               | 账号是否已配置 MFA、当前设备是否已被信任                            |
| `sid`                                                                    | 登录会话 id，对应 `AUTH:SESSIONS` 的第三段                          |
| `av`                                                                     | 授权版本号，对应 `AUTH:USER:VERSION`                                |
| `realm` / `ct`                                                           | 账号域 / 端类型（P1 在途）；旧 AT 缺省按 `admin` / `admin-web` 兼容 |

## 3. 接口清单

| 方法 / 路径                                          | 守卫要点                                                                       | 说明                                                                                                                            |
| ---------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| POST `/auth/refresh`                                 | Lock/Sign/MFA/JWT Free + `JwtRefreshGuard` + `@WalnutTx()`；**Device 不 Free** | 用 RT jti 换新 AT；RT 支持 cookie → `x-refresh-token` → `body.refreshToken` 三通道；浏览器端回种 cookie；封禁/锁定设备不得续 AT |
| POST `/auth/signout`                                 | SignFree + JwtFree + DeviceFree + `JwtRefreshGuard` + `@WalnutTx()`            | 身份由 RT 行给出，AT 过期也能登出；撤本设备 RT 并清三类缓存                                                                     |
| POST `/auth/mfa/verify`                              | MFAFree + LockFree + `@WalnutTx()`                                             | 首次绑定 MFA 的收尾；成功后同样轮换 RT（见 [MFA](./mfa.md)）                                                                    |
| POST `/system/user/mfa/totp/verify`                  | MFAFree + LockFree + `@WalnutTx()`                                             | 真 TOTP 码校验成功后轮换 RT                                                                                                     |
| POST `/system/user/mfa/webauthn/authenticate/verify` | MFAFree + LockFree + `@WalnutTx()`                                             | WebAuthn 断言成功后轮换 RT                                                                                                      |
| DELETE `/system/user/device/force-quit/:deviceId` 等 | 全链                                                                           | 自助踢其他设备：撤目标 `(user, device)` RT + 清三键                                                                             |
| PATCH `/system/device/:id/{lock,unlock,ban,unban}`   | 全链 + `system:device:*`                                                       | 封禁 = 踢下线：撤该设备上所有用户的 RT 并断 WS                                                                                  |

> 四个会轮换 RT 的入口必须都回种新 `RT_JTI` cookie：`/auth/refresh`、`/auth/mfa/verify`、`/system/user/mfa/totp/verify`、`/system/user/mfa/webauthn/authenticate/verify`。漏回种会让客户端下次刷新拿旧 jti，必然 40102。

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
      RG->>PG: 撤销该设备全部会话
      RG->>R: [AuthMetrics] rt_reuse_detected
      RG-->>C: 40124 RT_REUSE_DETECTED
    else 其他撤销原因（登出/踢人/改密）
      RG-->>C: 40102
    end
  else 现役行
    RG->>TX: 验签 RT JWT（jti + sid）
    alt absolute_expires_at 已过
      RG->>PG: 撤销该设备全部 RT
      RG-->>C: 40123 SESSION_ABSOLUTE_EXPIRED
    else 验签 + 行锁
      TX->>PG: findByJti(lock=true) 行锁
      TX->>PG: 旧行 revoked=true, reason=rotate
      TX->>PG: INSERT 新行（新 jti，同 user/device/sid/client_type）
      TX->>R: touchAuthSessionTTL，且不越过绝对上限
      TX->>TX: 签发新 AT（av + realm + ct）并重建 LIVE 快照
      TX-->>C: 新 AT + 新 RT jti
    end
  end
```

为什么能防重放：

- 旧行在轮换事务提交后永久 `revoked=true`。同设备并发/多标签竞争在宽限期内（`AUTH_RT_REUSE_GRACE_SECONDS`，默认 10 秒）仍按 40102 处理；超过宽限期仍拿旧 jti 来换，视为 reuse detection：撤销该设备全部会话、打印 `[AuthMetrics] rt_reuse_detected`、返回 40124。
- 行锁把「读校验 + 撤销 + 插入」串行化，保证同 `(user, device)` 不会出现两条未撤销行；**恰一路成功由行级撤销保证**，不依赖两个请求同时到达的时序假设。
- 绝对上限（`auth_refresh_token.absolute_expires_at`）在轮换中**不重置**：滑动 TTL 可以续，绝对上限到点后 refresh 返回 40123、JWT 层也会撤销会话并拒绝。默认 admin realm 7 天、app realm 30 天，按 `auth_client_policy` 可配。

## 5. 失败模式与错误码

| 码            | 含义                    | 触发与处置                                                                                      |
| ------------- | ----------------------- | ----------------------------------------------------------------------------------------------- |
| 40101         | AT 过期/会话不存在      | JWT 验签失败、过期、`AUTH:SESSIONS` 查无；客户端走刷新                                          |
| 40102         | RT 过期/已撤销          | 行不存在、行已过期、设备不匹配、行 `session_id` 与 RT `sid` 不一致；旧 jti 在宽限期内也按此处理 |
| 40104         | 账号被禁止登录          | 用户禁用、当前角色停用、COMBINE 全角色停用                                                      |
| 40109         | 重复认证                | 同 `(userId, deviceId)` 已有现役 RT；先登出或换设备                                             |
| 40120         | 授权版本落后            | 角色/状态/改密/全端登出变更后旧 AT 的 `av` 落后；强制刷新后重拉权限                             |
| 40121         | 端不匹配（P1 在途）     | AT/RT 的 `realm` / `ct` 与会话/RT 行不一致；强制开关开启后拒绝                                  |
| 40123         | 会话绝对过期（P1 在途） | `absolute_expires_at` 到点；滑动 TTL 仍有效也不能续，撤销该设备会话                             |
| 40124         | RT 重用（P1 在途）      | 旧 jti 超过宽限期被重放；撤销该设备全部会话并上报指标                                           |
| 40606 / 40607 | 设备锁定/封禁           | 刷新链不再 DeviceFree；封禁设备不能续 AT                                                        |

登出与踢人的撤销范围：

| 触发                                  | RT 范围                       | 会话/权限/MFA 缓存                                |
| ------------------------------------- | ----------------------------- | ------------------------------------------------- |
| `user-logout`（`POST /auth/signout`） | 本 `(user, device)` 全部 RT   | 本设备三键 + 认证后风险结果                       |
| `user-kick-other` / `admin-kick`      | 目标 `(user, device)` 全部 RT | 目标设备三键（after-commit）                      |
| `security-policy`（改密/清密/重置）   | 该用户全部设备 RT             | 全设备会话/权限/MFA + 授权版本 INCR + socket 通知 |

## 6. 测试覆盖

| 层         | 文件                                                                                                                                                                                                                                                    |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API        | `apps/server/apps/api/test/api/auth/auth-session.api-spec.ts`、`authz-p0.api-spec.ts`、`jwt-guard.api-spec.ts`、`api/platform/guard-matrix.api-spec.ts`                                                                                                 |
| 集成（PG） | `apps/server/apps/api/test/integration/auth/auth.refresh-token.pg.int-spec.ts`、`auth.login-chain.pg.int-spec.ts`                                                                                                                                       |
| 纯单测     | `apps/server/libs/auth/src/modules/refresh/shared/__tests__/refresh.shared.service.spec.ts`、`apps/server/libs/auth/src/modules/jwt/__tests__/jwt-access.strategy.spec.ts`、`apps/server/libs/auth/src/modules/shared/__tests__/shared.service.spec.ts` |
| 架构漂移   | `apps/server/apps/api/test/architecture/guard-order.drift.spec.ts`（全局 Guard 顺序）                                                                                                                                                                   |

## 7. 关联 ADR 与计划

- [认证全链](../modules/auth.md) §3 —— revoke-and-insert、会话一致性、signout 三清。
- [后端多端认证与权限升级计划](../../plans/auth-multi-client-upgrade-plan.md) —— P1-4（RT 多通道）、P1-5（会话管理 API）、P1-6（绝对上限与重用检测）、P1-7（端级安全档位）。
- **待更新（P1 在途）**：绝对上限与 reuse detection 已在刷新链落地（40123/40124），但会话管理 API（`GET /auth/sessions`、按 sid 踢、全端登出）仍只有 contract 路由常量，controller 与端侧未完成；非浏览器端 RT 的读取通道已落地，但「响应体回传 jti / 端侧安全存储」与部分仍按 cookie 读取的守卫仍在推进。落地后 §3 的 cookie 描述与 §5 的撤销矩阵要补「按会话粒度」一行。
