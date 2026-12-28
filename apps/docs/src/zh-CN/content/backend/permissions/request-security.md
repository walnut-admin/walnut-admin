---
docType: reference
owner: auth
stability: iterating
stabilityReason: 请求安全随 v3 签名与策略中心演进，页内含轮次与日期注记，待收口后转稳定
---

# 设备与请求安全

> **现行总览**：签名 / 加密 / 密钥体系、现行数据流与 SDK 设计以 [签名与加密体系](../../shared/sign.md) 为准；本页只讲后端 Guard / 错误码等实现细节。
>
> **当前事实（与 [签名与加密体系](../../shared/sign.md) 一致；下方 Round 段为过程记录，冲突时以本段为准）**：**请求签 v3-only** —— `X-Sign-Version` 只接受 `3`；已认证走 v3（`sk1-`），未登录 admin / desktop 走 v3-pre（`pk1-`），MFA-pending 已认证会话按服务端状态判定走 `pk1-` v3-pre；`/auth/mfa/*`、`/system/user/mfa/totp/*` 与 session-key 的 challenge / register / status 为 SignFree（后三者另 MFAFree）。**响应签 v3-only** —— 唯一 `resp-v3`；客户端发送 `X-Response-Sign-Version: 3`，缺失 `X-Nonce` 时补发；服务端按默认签名计划签所有有签名材料的成功信封响应（会话 `sk1-` → `kResp`；无会话上下文但设备 `aesKey` + nonce 可用 → `kRespDevice`）与安全 4xxxx 错误壳；`@FreeResponse`、raw / 非信封、无签名材料，以及签名材料引导端点（`@WalnutAdminDecoratorResponseSignBootstrap()`：`/system/device/initial`、`/security/sign/{challenge,initial,aes-key,reset}`、`/security/rsa/public-key`，材料正在下发 / 刚重置、客户端此刻无法验签）是协议客观例外。**没有** v2 / v1 请求验签、响应签路径白名单或 v2 回退；**40129 保留 reserved、不 emit**。`@walnut/sign-sdk` 只暴露 `/protocol` / `/response`。**客户端错误码表现**：`@walnut/error-presentation` 已三端接入（40117 CAP 回退、40118 锁屏 / AccountLockBanner、40102 原因 banner、40119 step-up、40114/15 落点、40606/40607 设备页）；逐码表现见 [错误码总览](/content/errors/)。验证边界见 [V3 / pre-auth 验证快照](../../reports/round12-v3-validation.md)、[ADR 0055](../../adr/0055-session-p256-v3-request-signing.md) 与 [ADR 0061](../../adr/0061-response-signing-default-coverage.md)。

> **定位**：一条请求在进入业务 handler 之前要穿过哪些闸，以及设备、风控、CAP、签名、敏感操作各自失败成什么码。
> **读者**：排查 401/406 系列错误、调整 Guard 顺序、接新端或改请求签名的人。
> **权威边界**：逐 Guard 的实现细节与已知缺陷以 [安全与 guard 链](../modules/security.md) 为准；本页负责全局顺序图、失败分支与接口清单。

## 1. 职责 {#responsibility}

请求安全层负责把「不可信的裸请求」变成「可归属到某个设备、某个账号、且本次请求未被篡改」的请求：

| 层               | 解决的问题                             | 主要组件                                                                               |
| ---------------- | -------------------------------------- | -------------------------------------------------------------------------------------- |
| 网络/客户端画像  | 这个 IP / UA / 路径是否该被拒？        | IP Guard、Security Guard、黑名单路径中间件                                             |
| 设备身份         | 请求来自哪台已登记设备？               | Device Guard、`DEVICE_ID` 签名 cookie（非浏览器端 `x-device-id` header）、`sys_device` |
| 风险与机器人防护 | 这次请求是否可疑、是否需要人机挑战？   | Risk Guard、CAP Guard、cap.js                                                          |
| 身份与在线性     | AT 是否有效、会话是否还在？            | JWT Guard（见 [Token 与会话](./token-session.md)）                                     |
| 第二因子         | 账号/设备是否已完成 MFA？              | MFA Guard（见 [MFA](./mfa.md)）                                                        |
| 请求完整性       | body/path/timestamp/nonce 是否被篡改？ | Sign Guard（ES256；v3 `sk1-` / v3-pre `pk1-`）                                         |
| 账号-设备锁定    | 这对账号-设备是否被锁定？              | Lock Guard                                                                             |
| 敏感操作二次验证 | 高风险动作是否已完成二次验证？         | Sensitive Guard（方法级）                                                              |

## 2. 关键表与缓存键 {#tables-and-cache}

| 类型 | 名称                                                      | 作用                                                                                                                                                                                                                                                                                           |
| ---- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 表   | `sys_device`                                              | 设备行：`device_id`（`d1_` + 32 hex）、设备名、IP/位置历史、`locked` / `banned`；`active=false` 是**活动 / 不活跃 + 留存标记**（monitor 心跳 / left / stale 写入，purge 用 `active=false AND updated_at < cutoff`），**不是拒绝 / 退役状态**（拒绝用 `banned` 或删行；2026-12-16 决策修订 C6） |
| 表   | `sys_user_device`                                         | 账号 × 设备绑定、`trusted`、活动时间                                                                                                                                                                                                                                                           |
| 缓存 | `SYSTEM:DEVICE:<deviceId>`                                | 设备行缓存；miss 时回源 DB，`locked/banned` 以 DB 为真值                                                                                                                                                                                                                                       |
| 缓存 | `SYSTEM:DEVICE:COOKIE_RENEW:<deviceId>`                   | 设备 cookie 滑动续期的时间闸，TTL = 有效期 80%                                                                                                                                                                                                                                                 |
| 缓存 | `SECURITY:RSA:PUB_KEY:<deviceId>`                         | 客户端登记的 RSA 公钥（签名握手第一步），TTL 30 天；`force` 覆盖成功会清 aesKey + sign ticket                                                                                                                                                                                                  |
| 缓存 | `SECURITY:SIGN:AES_KEY:<deviceId>`                        | 设备级 AES 会话密钥，TTL = RT 有效期（命中读取时续期）；客户端在 AT 过期 / 刷新后不重新握手，缓存必须覆盖会话而非仅 AT                                                                                                                                                                         |
| 缓存 | `SECURITY:SIGN:INITIAL_CHALLENGE:<challengeId>`           | Round6 R2 PoP 一次性挑战记录（绑定 deviceId / 公钥指纹 / force，120 秒、`GETDEL` 消费）                                                                                                                                                                                                        |
| 缓存 | `SECURITY:CAP_TOKEN:<deviceId>:<sha256(token) 前 16 hex>` | CAP 凭据校验结果，TTL = `min(ttl, 20min)` 秒                                                                                                                                                                                                                                                   |
| 缓存 | `risk:failed_login:<identifier>:<deviceId>`               | 失败登录计数（Hash，15 分钟），达阈值临时封 IP                                                                                                                                                                                                                                                 |
| 缓存 | `risk:ip_blacklist:<normalizedIp>`                        | 临时 IP 黑名单，TTL 1800 秒                                                                                                                                                                                                                                                                    |
| 缓存 | `risk:challenge:<scope>:<值...>:<factor>`                 | 已处理的 critical factor，TTL 24 小时                                                                                                                                                                                                                                                          |
| 缓存 | `SECURITY:SENSITIVE:CHALLENGE:<challengeId>`              | 40119 挑战（绑定 user/device/sid/action/resourceHash/bodyHash + level/operationType），TTL 120s；验证成功后 `GETDEL` 消费                                                                                                                                                                      |
| 缓存 | `SECURITY:SENSITIVE:TICKET:<sha256(ticket)>`              | 一次性 step-up ticket 记录（TTL **45s**；只存 hash 不存原文；Lua `GET+DEL` 原子消费 + 绑定核对）                                                                                                                                                                                               |
| 缓存 | `SECURITY:SENSITIVE:TICKET:USED:<sha256(ticket)>`         | 已消费墓碑（TTL 300s；仅用于区分重放 / 过期 / 未知，不是授权）；旧 `sensitive_op:*` 不再读写                                                                                                                                                                                                   |
| 缓存 | `SECURITY:SESSION_KEY:CHALLENGE:<challengeId>`            | 会话 P-256 登记 / 轮换的一次性 PoP challenge（120s，`GETDEL` 消费；绑定 purpose / sid / user / device / 挑战原文）；**Round12**                                                                                                                                                                |
| 缓存 | `SECURITY:SIGN:NONCE:V3:<kid>:<nonce>`                    | v3 已登录请求 nonce，TTL 240s，`SET NX EX`；**验签通过后**才写；与 v1 / v2 / v3-pre 命名空间隔离（Round12）                                                                                                                                                                                    |
| 缓存 | `SECURITY:SIGN:NONCE:V3P:<kid>:<nonce>`                   | v3-pre 未登录请求 nonce，TTL 240s，`SET NX EX`；验签通过后才写（Round12）                                                                                                                                                                                                                      |
| 缓存 | `SECURITY:SIGN:PREAUTH_KEY:<deviceId>`                    | 设备级 pre-auth P-256（`pk1-`）记录，TTL 30 天（不滑动）；随 RSA 换钥 / R2-B reset 清除；登出不清（Round12）                                                                                                                                                                                   |
| 记录 | `AuthSession.sessionKeys`（Redis 会话记录，不是新表）     | `state`（`none` / `active` / `revoked`）、`activeKid`、keys（`kid` / SPKI / 指纹 / 时间）、retiring（旧钥 120s 宽限）；**不新增 DB 迁移**（Round12）                                                                                                                                           |

## 3. 接口清单 {#endpoints}

| 方法 / 路径                                        | 守卫要点                                                                                                                                         | 说明                                                                                                                                                                                                                                                                                                                       |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST `/system/device/initial`                      | Sign/JWT/CAP/Device Free，Risk 仍运行 + Throttle                                                                                                 | 服务端签发 `device_id` 与签名 `DEVICE_ID` cookie；幂等键是已有合法 cookie / `x-device-id` header                                                                                                                                                                                                                           |
| PATCH `/system/device/:id/{lock,unlock,ban,unban}` | 全链 + `system:device:*`                                                                                                                         | 封禁 = 踢下线：撤该设备上所有用户的 RT；解禁不踢人                                                                                                                                                                                                                                                                         |
| POST `/security/sign/challenge`                    | `@Public({ auth: 'optional' })` + `@RequireClientType` 四端 + Sign/Cap/Device/MFA/Lock Free（JwtOptional 仍解析 AT；Risk fail-close；IP 仍生效） | **Round6 R2 PoP 第一步**：提交公钥 + `force` → RSA-OAEP 信封挑战 + `challengeId`（120 秒、一次性）；**Round12**：可选 `preAuthKey`（`pk1-` 的 `kid` / `alg` / `publicKey`，绑定进 challenge）+ 响应追加 `issuedAt`；admin/desktop 用签名 `DEVICE_ID` cookie；native 用**有效 AT + `x-device-id` 且与会话绑定**（匿名拒绝） |
| POST `/security/sign/initial`                      | 同上；`deviceId` 来源按 `resolveSignDeviceSource` 裁决                                                                                           | 登记客户端 RSA 公钥；**首次登记与 `force` 覆盖都要 PoP**（`challengeId` + 解出的 `nonce`）；**Round12**：可带 `preAuthKey`（含 P-256 PoP，`walnut-preauth-key-pop-v1`）同一次 challenge / 锁 / 先验后写登记 `pk1-`；失败仍 40099 且不写任何状态；`!force` 已登记回吐缓存；四端开放（`@RequireClientType` 四端）            |
| POST `/security/sign/aes-key`                      | 同上                                                                                                                                             | 生成/复用设备 AES 密钥；响应经客户端公钥加密（native 用 header deviceId 解密），并返回 `hkdfInfo`                                                                                                                                                                                                                          |
| ~~POST `/security/sign/miniapp/key`~~              | —                                                                                                                                                | **Round7 已删除**：`MiniAppSignService` / `NativeSignService` / `SIGN_MINIAPP*` 契约常量与路由一并移除；请求 404                                                                                                                                                                                                           |
| GET `/security/rsa/public-key`                     | Sign/Cap/MFA/JWT Free；**DeviceGuard 仍生效**（Risk fail-open）                                                                                  | 返回服务端当前 RSA 公钥（不是登记客户端公钥）                                                                                                                                                                                                                                                                              |
| POST `/security/cap/challenge`                     | CAP/JWT/Device/Lock Free + SignFree + Throttle                                                                                                   | cap.js 挑战；`@FreeResponse`，无统一响应壳                                                                                                                                                                                                                                                                                 |
| POST `/security/cap/redeem`                        | 同上                                                                                                                                             | 校验 PoW 解；成功写 `CAPJS_TOKEN` cookie 或返回 token；token 一次性；`CapGuard` 按 cookie 优先 + `X-Cap-Token` header 回落（仅具备 CAP 能力 / 声明端有效且设备可信的载体；浏览器路径与错误码不变）                                                                                                                         |
| GET `/security/sensitive/check`                    | 全链（JWT 生效）                                                                                                                                 | 能力探测：恒 `needsVerification=true` + 可用验证方式（ticket 一次一证，无设备级持久授权 / 剩余秒数）                                                                                                                                                                                                                       |
| POST `/security/sensitive/verify`                  | 全链 + `@WalnutTx()`                                                                                                                             | 带 40119 的 `challengeId` 校验凭据 → `GETDEL` 消费 challenge → 返回一次性 `{ ticket, expiresAt }`（TTL 45s，`X-Sign-Ticket` 重放目标请求；不再写 15 分钟设备级授权键）                                                                                                                                                     |
| POST `/app/monitor/user/state`                     | Sign/JWT/CAP/Device Free                                                                                                                         | 匿名心跳可用；只有携带验签通过 AT 时才采信客户端自报 `userId`                                                                                                                                                                                                                                                              |
| GET `/auth/sessions`                               | 全链（登录即可）                                                                                                                                 | 本人会话列表；风控敏感度归 `fail-open`（读操作不签发凭据）                                                                                                                                                                                                                                                                 |
| DELETE `/auth/sessions/:sid`                       | 全链 + `@WalnutTx()`                                                                                                                             | 按会话踢本人会话；风控 `fail-open`（撤销方向必须能自救下线）                                                                                                                                                                                                                                                               |
| POST `/auth/sessions/revoke-all`                   | 全链 + `@WalnutTx()`                                                                                                                             | 全端登出（可保留当前会话）；风控 `fail-open`                                                                                                                                                                                                                                                                               |
| POST `/auth/session-key/challenge`                 | `@AuthenticatedOnly` + 设备绑定；SignFree + MFAFree；每 handler 20 次 / 60s / IP；四端与任意已登录账号可用                                       | `{ purpose: 'register' \| 'rotate', previousKid? }` → `{ challengeId, challenge, expiresAt }`（120s 一次性；rotate 旧钥宽限中 → 40127 `rotation_in_progress`）                                                                                                                                                             |
| POST `/auth/session-key/register`                  | 同上（SignFree + MFAFree）                                                                                                                       | `{ challengeId, kid, alg: 'ES256', publicKey, signature }` → 20000；仅 fresh-login 5min、无旧 key；PoP 错误 40128；已登记 40127 等                                                                                                                                                                                         |
| POST `/auth/session-key/rotate`                    | 正常签名链 + 每 handler 20 次 / 60s / IP                                                                                                         | `{ challengeId, kid, alg, publicKey, signature, previousKid, previousSignature }` → 新 key active；旧 key 120s `retiring` 宽限                                                                                                                                                                                             |
| DELETE `/auth/session-key`                         | 正常签名链（幂等）                                                                                                                               | — → `true`；撤销当前 sid 的 key（`state=revoked`），**会话保留**但同 sid 不能重新登记 / 轮换；后续 v3 → 40127（只能重新登录）                                                                                                                                                                                              |
| GET `/auth/session-key/status`                     | `@AuthenticatedOnly` + 设备绑定；SignFree + MFAFree（只读）                                                                                      | — → 当前 key 状态 / 登记预检（reason 含 `mfa_pending`）/ 固定 `signVersions`：`{ accepted: [3], recommended: 3, required: true }`                                                                                                                                                                                          |

## 4. 流程图：全局 Guard 链 {#guard-chain}

装配顺序以 `apps/server/apps/api/src/app/app.module.ts` 的 `APP_GUARD` 为准；改动顺序前先看 `apps/server/apps/api/test/architecture/guard-order.drift.spec.ts`。

```mermaid
flowchart TD
  REQ["HTTP 请求"] --> IP{"IP Guard<br/>永久/临时黑名单？"}
  IP -->|命中| E40603["40603"]
  IP -->|通过| SEC{"Security Guard<br/>UA / 恶意路径 / bot / 白名单"}
  SEC -->|拒绝| E406XX["40601 / 40602 / 40604<br/>40608 / 40609 / 40610"]
  SEC -->|通过| DEV{"Device Guard<br/>DEVICE_ID cookie / x-device-id 与设备行"}
  DEV -->|缺失或形态非法| E40605["40605"]
  DEV -->|banned| E40607["40607"]
  DEV -->|locked| E40606["40606"]
  DEV -->|通过| R1["Risk 前：写 request.risk"]
  R1 --> C1{"CAP 前：需要挑战？"}
  C1 -->|凭据缺失/损坏/过期| E4011X["40111 / 40116 / 40117"]
  C1 -->|风控不可用且属凭据面| E40667["40667"]
  C1 -->|通过或无需| JWT{"JWT Guard<br/>验签 + 查 AUTH:SESSIONS"}
  JWT -->|无 / 过期 / 会话不存在| E40101["40101"]
  JWT -->|会话绝对上限到点| E40123["40123"]
  JWT -->|ct 与会话记录不一致且强制| E40121["40121"]
  JWT -->|AT.av 落后当前版本| E40120["40120"]
  JWT -->|通过| ADMISSION{"Admission Guard<br/>准入：非法声明 40099 / 入口与策略 40122"}
  ADMISSION -->|拒绝| E40122["40099 / 40122"]
  ADMISSION -->|通过| R2["Risk 后：合并 user / userDevice"]
  R2 --> C2{"CAP 后"}
  C2 -->|挑战失败| E4011X
  C2 -->|通过| MFA{"MFA Guard"}
  MFA -->|mfaSetup = false| E40114["40114"]
  MFA -->|本设备未证明| E40115["40115"]
  MFA -->|通过| SIGN{"Sign Guard<br/>版本门：只收 3<br/>已认证 v3 / 未登录与 pending v3-pre"}
  SIGN -->|签名过期| E40113["40113"]
  SIGN -->|版本头缺失或未知| E40112["40112"]
  SIGN -->|"v3 / v3-pre：需登记 / 验签失败 / 撤销 / challenge"| E40125["40125–40128"]
  SIGN -->|通过| LOCK{"Lock Guard"}
  LOCK -->|账号-设备锁定| E40118["40118"]
  LOCK -->|通过| THROTTLE{"Throttler<br/>全局限流"}
  THROTTLE -->|超限| E42900["42900"]
  THROTTLE -->|通过| AUTHZ{"Authorization<br/>Permission / Role"}
  AUTHZ -->|无权 / 角色不符| E4010X["40105 / 40106"]
  AUTHZ -->|通过| MG["方法级 Guard<br/>Sensitive / Functional / 动态授权等"]
  MG -->|敏感操作未验证| E40119["40119"]
  MG -->|通过| H["业务 Handler"]
```

顺序的硬约束：

- **CAP 依赖 Risk**：CAP 只在 `request.risk` 已写入时工作；把 CAP 提到 Risk 前面等于关掉 CAP。
- **Sign 依赖 JWT**：已登录请求的双因子密钥需要 `req.user.userId/sid`。
- **v3 / v3-pre 的主体分派**：`X-Sign-Version` 只接受 `3`；`req.user` 存在 → 普通请求只接受 `sk1-` / v3，仅 MFA-pending 的已认证会话（服务端状态判定，§5.4.2）可用 `pk1-` / v3-pre；`req.user` 为空 → 只接受 `pk1-` / v3-pre（native 未认证没有 `pk1-`，走 SignFree / `@NativePreAuth`，受保护端点由对应 guard 拒）。**没有** v2 / v1 验签与版本模式开关，40129 不 emit。
- **MFA 依赖 JWT**：`mfaSetup/mfaVerified` 来自 AT payload；JWT 之后才有 `req.user`。
- **Lock 依赖 JWT**：锁定判定按 `userId + deviceId`。
- **Admission 紧跟 JWT**：准入读 JWT 解析出的身份与端点 metadata，必须在 post-auth Risk / CAP 之前。
- **Authorization 严格在 Throttler 之后**（K5）：未授权请求同样消耗配额，40105 / 40106 不抢 429。
- **方法级 Guard 晚于全局链**：敏感操作、functional 与动态授权等仍由 `@UseGuards` / 装饰器挂在具体 handler 上，晚于 Sign / Lock；资源授权（Permission / Role）已收口到全局 Authorization。
- **Risk 与 CAP 各跑两次**：登录前按设备/IP 判，登录后叠加用户维度；两个实例共享 `request.risk`。

JWT 内部的实际判定顺序（`apps/server/libs/auth/src/modules/jwt/access-payload.validator.ts`）是：

0. **浏览器端设备通道**：AT 的 `ct` 为 `admin-web` / `admin-desktop` 时只接受签名 `DEVICE_ID` cookie；
   `x-device-id` header 仅对 `miniapp` / `mobile-app` 生效（浏览器 AT + 裸 header → 40101）；
1. 会话键存在（否则 40101）；
2. 会话绝对上限（否则撤销会话并 40123）；
3. AT 的 `ct` 与会话记录一致（K6 起无条件 enforce；不是 `share_token` 放行时 40121）；
4. 授权版本 `av`（否则 40120）；
5. 实时授权快照覆盖（快照缺失或 av 不一致时回退 AT payload）。

> `share_token=true` 的端允许「请求声明的 clientType 与会话记录不一致」，仍受端策略约束；K6 起 40121 始终 enforce，不再有 `[AuthClientObserve]` 观察分支。40123 优先于 40121 / 40120：绝对过期是终态，客户端应直接重新登录。

## 5. 关键机制 {#mechanisms}

### 5.1 设备登记与 Device Guard {#device-guard}

- `device_id` 由服务端随机签发：`d1_` + 32 位小写 hex；客户端指纹不参与身份派生。
- 幂等键是**已有的合法设备 id**：浏览器/桌面壳看 `DEVICE_ID` 签名 cookie，非浏览器端看 `x-device-id` header；形态合法就复用并整体覆盖，否则新签一个。
- 设备名由服务端生成且全局唯一，客户端不能传。
- Device Guard 先校验设备 id 形态（`d1_` + 32 hex），再查 `SYSTEM:DEVICE` 缓存，miss 回源 `sys_device`；`banned` 先于 `locked` 判定。
- **端档位解析是 fail-closed 的**：`resolveGuardRequestClientType` 对已登录请求只看 AT 的 `ct`（缺失按 `admin-web`）；未登录请求在该 helper 中默认 `admin-web`（忽略自报值选 guard 自身通道 / 兜底档位，否则匿名请求自报 `admin-desktop` 就能选到 `require_cap=false` 的档位）。**F-05（2026-12-19）细化**：pre-auth 的 Device / Sign 义务由 `AuthPolicyService` 按 `request.auth.declaration` 的合法声明端读 `(clientType)` 策略行（声明缺失 / 非法 → `(admin, admin-web)` 最严兜底）；`status=true` 的端强制 device + sign 开启，声明是自报、只用于选行，不能降档。CAP / Lock 等仍按 `admin-web` 最严档位。
- **已落地的读取通道**：Device Guard 按「cookie 优先，回落 `x-device-id` / `x-refresh-token` / `body.refreshToken`」读取；**认证层**（JWT strategy / WS 握手 / 匿名心跳的已验证身份）保留来源并按 AT `ct` 门控：浏览器端（`admin-web` / `admin-desktop`）只接受签名 `DEVICE_ID` cookie，`x-device-id` header 仅对 `miniapp` / `mobile-app` 生效 —— 知道受害者 deviceId 不能替代签名 cookie 重放 AT。`require_device/sign/cap/mfa` 由对应 Guard 按 `(client_type)` 策略消费。
- **设备解析统一（2026-12-16 Round 2 本地提交 `5bb3cba5`，未 push）**：CAP / Lock 也已改走 `resolveGuardDeviceId` / 统一 helper（浏览器只认签名 cookie、原生端按 AT `ct` 回落 `x-device-id`，未登录 / 非法声明回落 `admin-web` 最严档位）；`AU-05` 在台账中关闭。Risk / Lock 没有端级档位。
- **`active=false` 语义（2026-12-16 所有者修正 C6）**：`sys_device.active=false` 是活动 / 不活跃 + 留存标记（由 monitor 心跳 / left / stale 路径写入；purge 按 `active=false AND updated_at < cutoff` 筛选），**不是拒绝 / 退役状态**。请求拒绝只由 `banned` / `locked`（`device.guard`）或删行表达；不要给 `active=false` 增加拒绝条件，避免「假退役 / 活性锚点自毁」。见 [reports/decisions.md](../../reports/decisions.md) `C6`。
- 校验全通过后按 80% 窗口滑动续期 cookie，因此剩余寿命恒大于 20%。

### 5.2 端级安全档位 {#client-policy}

`auth_client_policy` 每个 `client_type` 一行，四端各一行且全局唯一，Guards 按端消费；`admin-mobile` 不是合法 `client_type`。历史迁移链已按最终结构重写，旧库按 [ADR 0060](../../adr/0060-unified-permission-model-migration-boundaries) 重建导入。

| 字段                     | 消费方                | 语义                                                                                                                                                     |
| ------------------------ | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `allowed_login_channels` | 登录链 / 能力探测     | `NULL` 继承静态 `LOGIN_CHANNEL_POLICY`；显式数组与静态默认取交集（只能收窄，空数组 = 禁用全部通道）                                                      |
| `require_device`         | Device Guard          | `false` 且未提供合法 deviceId 时跳过；**已提供**的 deviceId 仍走完整校验（封禁 / 锁定 / 形态）                                                           |
| `require_sign`           | Sign Guard            | `false` 时跳过签名；原生端仍受 cookie deviceId 限制                                                                                                      |
| `require_cap`            | CAP Guard（前后两次） | `false` 时跳过人机挑战；`NULL` 时按载体能力默认（`capSolver='cap-js'` 的 admin-web / desktop / mobile-app 与 `capSolver='cap-wx'` 的 miniapp 均为 true） |
| `require_mfa`            | MFA Guard             | `true` 时该端要求 MFA；与有效角色 `require_mfa` 取并集。**策略读失败 / 未装配时恒为 true**（不回落宽松默认）                                             |
| `require_mfa_setup`      | MFA Guard / 策略      | 端策略字段；与有效角色 `require_mfa` 合流：`requireMfaSetup = 端策略                                                                                     |     | 角色 require_mfa`；**读失败 / 未装配时恒为 true** |
| `status`                 | 登录链 / 刷新链       | `false` 时新登录与旧 RT 刷新都 40122                                                                                                                     |

- **策略读取顺序与读失败语义（2026-12-19 Round2）**：进程内缓存（60 秒）→ DB 行 → contract / Policy Center 默认；`resolve()` 仍返回内置默认用于可用性兜底，但 **`readFailed=true` 必须由调用方消费，不能当默认放行**：登录入口、CAP / Device / Sign 等义务面、AT 校验、refresh 轮换、`isShareTokenAllowed` 读失败 → 受控 **40122**（最严默认）；MFA 读失败 / 未装配 → 所有端要求 MFA + setup、只读角色不豁免；读失败不写 60s 缓存、恢复即回源。正常 `status=false` 仍 40122；正常可读的 `require_mfa=false` 仍按显式配置。`AUTH_CLIENT_*` / `AUTH_DEFAULT_ABSOLUTE_TTL_*` 与 `client-policy.env.ts` 的 env 兜底层已随 [ADR 0046](../../adr/0046-backend-env-config-governance.md) 移除，旧 env 按未知键忽略。
- **未配置端的默认兜底**：策略按 `clientType` 单维解析；`clientType` 由客户端自报，声明 / 非法值按最严兜底，未配置行使用内置默认，不按账号分类计算策略地板。四端各自的显式策略行与 Policy Center 默认共同决定端级义务；`replace_scope` 与 `share_token` 不作为跨端下限维度。
- **pre-auth 按声明端读策略（F-05，2026-12-19）**：未登录阶段的 Device / Sign 按 `request.auth.declaration` 的合法声明端读对应 `clientType` 策略行，缺失 / 非法 → `admin-web` 最严兜底；`status=true` 的端由 validation 强制 `requireDevice=true && requireSign=true`（admin UI 启用态锁定并说明；`requireSign=false` 字段点名修正）。声明是自报、不证明端身份；当前合法配置下启用端全部要求 device + sign，pre-auth 结果仍是「要求」，改变的是读哪一行与策略来源归因，并解除对 `admin-web` 行的单点耦合。
- **admin native / miniapp 不是免 CAP（2026-12-16 全量上线）**：四端均具备标准 CAP 求解能力——`admin-desktop` / `mobile-app` 为 `capSolver='cap-js'`（迁移 `1793590000000-EnableStandardCapForDesktopMobile` 将 desktop / mobile 四行 `require_cap` 归一 NULL 继承默认 true），`miniapp` 为 `capSolver='cap-wx'`（WXWebAssembly 适配层，迁移 `1793600000000-EnableMiniappWasmCapOpaque`）；miniapp CAP 等价例外、`WALNUT_ADMIN_MINIAPP_CAP_EQUIVALENCE_GATE_UNTIL='2027-12-31'` 硬门禁常量与相关 env / overrides 已删除，例外登记表为空；`CapGuard` cookie 优先 + `X-Cap-Token` 回落对四端统一消费。miniapp DevTools 闭环已通过（见 ADR 0044），iOS / Android 真机与低版本基础库仍待人工兼容性验收。
- **部分边界（最终模型）**：Risk / Lock 没有端级档位；策略表 CRUD API 与 admin 配置页 `/system/auth-policy` 均已落地（列表 / 详情 / 编辑 / 启停、`reason`、`expectedVersion` 乐观锁、只读角色写拒绝，并可编辑 `allowedLoginChannels` / `requireMfaSetup`；见 [权限与安全总览](./index.md) §6）。**Policy Center v1 后端 + Admin UI 已落地**（`sys_policy_value` / revision / mode / simulate / rollback、Admin API 与权限 / 菜单 / locale seed、`/system/policy-center` 五 tab / FamilyEditor / CodeMirrorMerge diff / 回滚 / 模式 / 例外 / simulate、16 个 `app_setting` 键迁移）；**运行期波次已补齐** observeStrategy / 运行期门面 / 消费接线（`auth.client-policy` 等安全族 enforce-only；运行期调参 preview 族 observe 仅预览、enforce 应用；observe 决策不会放宽任何安全拒绝路径）；多端 / 统一 OPAQUE / 中立 QR 已实现（ADR 0043 / 0059）。

### 5.3 Risk 与 CAP {#risk-cap}

- 风险分只用于**推荐是否挑战**，不直接阻塞（40666 当前没有受控抛出路径）；受控异常原样交给全局异常过滤器。风险等级 / 失败登录 / 限流 / 设备新鲜度阈值由 `SecurityRiskConfigService.resolveThresholds()` 从 Policy Center `auth.risk.thresholds`（preview 族，observe 不生效 / enforce 应用）解析，默认值仍为 `CRITICAL >= 0.8` / `HIGH >= 0.6` / `MEDIUM >= 0.3`、失败登录 5 次 / 15 分钟、IP 120/分钟 + 400/5 分钟、设备 / 用户 120/分钟、设备新 1 天 / 近期 7 天、用户设备不活跃 30 天；读取失败 / 越界回落代码默认。
- 风控不可用时按端点敏感度分级：`/auth/**` 与 `/security/**` 的每个路由都在 `apps/server/libs/guards/src/guards/risk.sensitivity.ts` 显式归类；凭据面 fail-close → 40667，其余 fail-open 并在响应壳 `meta.riskDegraded` 留痕。
- CAP 存储支持 `AUTH_CAP_TOKEN_STORE=file | redis`（默认 `file` 保留单实例 `.data/tokensList.json`；多副本显式 `redis` 共享适配器，前缀 / TTL 上限 / 2s 超时 / GETDEL 一次性消费 / fail-closed 不回退 file，见 [ADR 0047](../../adr/0047-auth-multi-instance-readiness-shared-state.md) 与 [多实例就绪清单](../../plans/auth-multi-instance-readiness.md) §13）。**2026-12-17 收口**：多实例工程前置已闭环，实际多副本拓扑 / LB `real_ip` / staging 演练 / 30 天生产观察仍属外部发布运维门禁（未执行，不声称上线）；禁止 file/redis 混跑。
- CAP token 传输（ADR 0044 已实现）：浏览器 / 桌面继续使用签名 cookie `CAPJS_TOKEN`；无 cookie jar 的 `mobile-app` / `miniapp` 保存 token 并在请求头 `X-Cap-Token` 携带，`CapGuard` 按 **cookie 优先 → `X-Cap-Token` 回落**读取，回落仅在载体具备 CAP 能力（`capSolver !== null`）/ 声明端有效且设备可解析时接受（预认证还需可信设备或 `@NativePreAuth` + verified device），不作为绕过签名 cookie 的通用通道；校验共用同一缓存 / 锁 / `deviceId` 绑定；畸形 token 40111、缺凭据 / 需交互 40116、需刷新 40117。`admin-desktop` 通过 loopback 使用 admin dist 的 cap.js 与 cookie；`mobile-app` 自托管 cap.js widget / WASM、内存 token、单飞求解与 40111 / 40116 / 40117 重试；**miniapp 已全量接入 `cap-wx`（WXWebAssembly 适配层 + 构建期 wasm/glue 抽取），原 CAP 等价门禁与 2027 到期常量已移除**；真机兼容性清单仍待人工（[spike](../../plans/miniapp-wxwebassembly-cap-opaque-spike.md)）。
- CAP 的三种出口都真实可达：40111（cookie 不是合法 cap.js token）、40116（需交互）、40117（需无感刷新）；`validateToken` 抛设施异常按 40116/40117 处理，不冤枉用户是机器人。

### 5.4 签名 {#signing}

> **请求签 v3-only**：已认证 v3（`sk1-`）/ 未登录与 MFA-pending 的 admin·desktop v3-pre（`pk1-`）；`X-Sign-Version` 只接受 `3`；没有 v2 / v1 请求验签、没有模式 / 回退开关；40129 reserved、不 emit。**响应签 v3-only**（`resp-v3`）。密钥关系、完整流程与 SDK 状态以 [签名与加密体系](../../shared/sign.md) 为准；本页只讲后端 Guard 与实现细节。时点读数 / 未验见 [验证快照](../../reports/round12-v3-validation.md)。

#### 5.4.1 请求签 v3（已登录，`sk1-`）

- **请求头**：`X-Sign-Version: 3`、`X-Sign: v3.<sk1-kid>.<86 字符 base64url ECDSA P-256 r||s>`、`X-Timestamp`（ms）、`X-Nonce`（32 hex）、可选 `X-Sign-Ticket`（原值进 canonical `ticketId`）。缺版本 / `2` / 非 `3` / 未知版本 → **40112**（不消费 nonce）。
- **canonical v3**（`@walnut/contract/sign-v3` 与 `@walnut/sign-sdk/protocol` 同源）：首行 `v3` + 11 个长度前缀字段 `method, path, query, contentType, bodySha256Hex, timestamp, nonce, kid, sid, ticketId, ua`（顺序固定）；`bodySha256Hex` = 实际 wire body 字节 SHA-256（server 用 `req.rawBody`，不重新 stringify）；`sid` 由服务端从 AT 重取；UA 绑定（admin / desktop 实际 UA；miniapp / mobile 固定 `walnut-miniapp`）。
- **验签（`SignV3Verifier`）**：ES256 / P-256；`kid` 为 `sk1-` + SPKI 指纹（12B）；时间窗 past 120s / future 60s → **40113**；nonce `SECURITY:SIGN:NONCE:V3:<kid>:<nonce>` 240s，**验签通过后**原子 `SET NX EX`；重放 / 并发后到者 40126 `nonce_replay`；失败 / 越窗 / 未知 kid 不写 nonce；SPKI / 指纹 / 验签消费 `@walnut/crypto-sdk/p256`。成功后上下文写入 `req.walnutSignV2`（`factor='session-key'`，字段名为既有约定）。
- **登记 / 轮换 / 撤销**：`POST /auth/session-key/{challenge,register,rotate}`、`DELETE /auth/session-key`、`GET /auth/session-key/status`（详见 [认证全链](../modules/auth.md) §3.7）。`challenge` / `register` / `status` 为 SignFree + MFAFree；`rotate` / `revoke` 走正常签名链。challenge 120s 一次性（`GETDEL`）；登记仅 fresh-login（`createdAt` ≤ 5 分钟，refresh 不续期）、已启用 MFA 时本会话 verified cache 命中、当前无旧 key + 新钥 PoP；`kid = sk1- + base64url(sha256(SPKI)[0..12])`；失败 40128（challenge / PoP / kid / alg）或 40127（已登记 / 非 fresh / 状态不允许）。`rotate` 需新钥 PoP + 旧钥 proof，旧 key 120s `retiring` 宽限；`revoke` 置 `state=revoked`，同 sid 不能再 register / rotate，后续 v3 → 40127（只能重新登录）；`DELETE` 幂等。不新增 DB 迁移：`AuthSession.sessionKeys` 存 `state` / `activeKid` / keys / retiring。
- **`signVersions` / status**：`GET /auth/session-key/status` 固定返回 `{ accepted: [3], recommended: 3, required: true }`，无 `mode`。`registration.reason` 受控值：`fresh_login_ok` / `already_registered` / `register_not_fresh` / `key_state_revoked` / `mfa_pending`（`mfa_pending` 时客户端不尝试登记 sk1，继续 pk1 v3-pre）。
- **同步请求策略**：管理端 refresh 等无需请求签的端点不再附带 `sk1-` 签名头；客户端只在需要请求签的同步请求上发送 sk1。该调整只影响同步请求的附加头，不改变会话认证、响应签或错误恢复路径。

#### 5.4.2 请求签 v3-pre（未登录 / MFA-pending 的 admin·desktop，`pk1-`）

- **范围**：仅 admin-web / admin-desktop 的未登录请求（原本需要签名的端点）与 MFA-pending 已认证请求；miniapp / mobile 没有 `pk1-`，未登录保持 `@NativePreAuth` / SignFree；refresh、Google / OAuth、CAP、设备引导、能力查询等 sign-free 端点不要求签名。
- **登记复用**：`/security/sign/challenge` + `/security/sign/initial` 可选 `preAuthKey`（`kid` / `alg` / `publicKey` / `signature`）；challenge 响应追加 `issuedAt`；P-256 PoP 域 `walnut-preauth-key-pop-v1`（绑定 deviceId / kid / alg / spkiSha256 / challengeId / nonce / issuedAt / expiresAt）；与 RSA PoP 同一次 challenge / 锁 / 先验后写；失败 40099 且不写状态。记录 `SECURITY:SIGN:PREAUTH_KEY:<deviceId>`（30d 不滑动）；换 RSA / R2-B reset 清旧 `pk1-`；同 RSA `force` 可补登记 / 替换。
- **验签（`SignV3PreAuthVerifier`）**：`X-Sign-Version: 3` + `X-Sign: v3.<pk1-kid>.<sig>`；canonical 首行 `v3-pre` + 11 字段（`deviceId` 代 `sid`）；`deviceId` 只取 `resolveSignDeviceSource`（浏览器只认签名 `DEVICE_ID` cookie）；时间窗 past 120s / future 60s → 40113；nonce `SECURITY:SIGN:NONCE:V3P:<kid>:<nonce>` 240s，验签通过后写；失败 → 40126（`meta.reason` 受控）。未认证用 `sk1-`、已认证（非 pending）用 `pk1-` → 40126。v3-pre 无会话上下文；响应签按设备 `aesKey` + nonce 可用性选择 `kRespDevice`，不使用会话密钥 `kResp`。
- **MFA-pending 的服务端状态判定**（`mfa-pending.ts`）：AT 已发、MFA 未完成且尚无 `sk1-` 时，仅当 `AuthSession.sessionKeys.state === 'none'` + `now - createdAt ≤ 5min`（refresh 不续期）+ 已启用 MFA 且本会话 verified cache 未命中 + **非 native 载体** → 允许已认证请求用 `pk1-` 的 v3-pre；active / revoked / 超窗 / 缺会话 / cache 命中 / cache 读失败 / 未注入 cache → **40126 `preauth_envelope_invalid`**（`meta.pending` 受控原因）。**不看 AT `mfaVerified`**（设备信任）；普通已认证请求只认 v3。`/auth/mfa/*` 与 `/system/user/mfa/totp/*` 类级 SignFree（仍强制 AT + MFA / Lock），native 无 `pk1-` 也可完成 MFA；admin 的 `/auth/opaque/reauth/*` 仍要求签名 → pending v3-pre；MFA 完成后客户端立即登记 sk1 → 后续 v3。
- **40129**：保留枚举位（reserved），服务端没有 emit 路径；客户端没有回退。

#### 5.4.3 R2-B：旧钥 proof 与丢钥安全重置

- **`POST /security/sign/challenge`**：`force=true` 且已登记**可解析旧公钥**且新公钥不同 → 额外返回 `previousChallenge`（旧公钥 RSA-OAEP 加密的 `previousNonce`）；首次 / 同钥 force 不出现；旧公钥损坏（非合法 SPKI PEM）→ 只要求新钥 PoP 并 warn 允许覆盖。
- **`POST /security/sign/initial`**：可选 `previousNonce`；已登记 + `force` + 不同公钥必须带旧 proof（缺 / 错 / 旧指纹与当前 cached 不符 → **40099**，公钥 / aesKey / sign ticket 不动）；设备级锁 `APP:MURLOCK:SIGN:INITIAL:<deviceId>` 内 `GETDEL` 消费 challenge 后写缓存；并发换钥只有先到者成功；同钥 force 幂等。
- **`POST /security/sign/reset`**：`@AuthenticatedOnly` + 设备绑定（admin 只认签名 `DEVICE_ID` cookie；native 只认 AT 绑定的 `x-device-id`，错配 40605）+ `@RequireAccess()` + `@WalnutAdminGuardMFAFree()`。**证明只有两种**：① fresh-login（完整登录、MFA 已验的会话 `createdAt` ≤ 5 分钟；refresh 不续期；MFA-pending 会话不算）；② 内联 `{ method, credential }` 单次验证（mfa / sms / email；错 → 40000 `verificationFailed`；不可用方式 → `verifyMethodNotAllowed`；无方式 → `noVerifyMethodAvailable`）。都不满足 → 40119。限流 `SECURITY:SIGN:RESET:ATTEMPTS:<userId>:<deviceId>` 8 次 / 60s → **42900**；成功清 RSA 公钥 + `aesKey` + 相关 ticket 缓存与 `pk1-`，审计 `sign_key_reset`（`stepUp` / `hadRsaKey`，不记凭据 / 公钥）；下一次 `initial` 走首次登记。
- **客户端**：admin / desktop `rotateDeviceRsaKeyPair()`（带旧 proof）与 `resetSignKey()`（reset → 首次登记 → 重取 aesKey），`sign-recovery.ts` 丢钥恢复区（TOTP 重置 / 换设备身份）；miniapp / mobile 识别 `previousChallenge`，解不开 = 旧钥丢失 → 尝试自动 reset **最多一次** → 重走首次登记。reset 端点 SignFree / 不进通用 step-up，40119 没有 `challengeId`，只认 fresh-login 或显式内联凭据；admin recovery 用 `resetSignKey({ method, credential })`；mobile `/sign-recovery` 页面与 miniapp `pages/sign-recovery` 承接「reset → 40119 内联 MFA → 成功」；两端按 `sessionKey` 的自动 reset 闸门，reset 被拒后同会话不再重复 reset。
- **未验**：miniapp 真机 / 真实微信客户端 / 冷启动、mobile 真机 Keystore、old-key 内联 MFA 分支。

#### 5.4.4 响应签 v3-only（`resp-v3`）

- **信封**：`X-Response-Sign: v3.<e-epoch>.<64hex>`；raw 绑定 METHOD + 归一化业务 path + request nonce + status + 响应体 SHA-256（不绑 query）；`kid` 恒 `e<epoch>`，不是 `sk1-`。v2 信封 / v2 raw 不存在；收到 v2 头 → `malformed` → 40099。
- **客户端发送**：`X-Response-Sign-Version: 3` 由客户端发送；`X-Nonce` 缺失时补发。不新增请求头、不保留旧客户端双轨；响应签由服务端按签名计划默认执行，不依赖路径白名单或客户端开关。
- **签发（默认端无关）**：除 `@FreeResponse`、raw / 非信封响应、无签名材料与签名材料引导端点（`@WalnutAdminDecoratorResponseSignBootstrap()`，材料正在下发 / 刚重置、客户端此刻无法验签）等协议客观例外外，有签名计划就签——已验证 v3 会话（`sk1-`）的成功信封响应**全路径恒签 `kResp`**（`HKDF(SHA256(sessionKey), aesKey, "walnut-reqsign-v2:resp:"+epoch)`）；安全 4xxxx 错误壳（`data===null`、无 `_devMsg` / stack / trace）默认签；无会话上下文但设备 `aesKey` 与 nonce 可用时，成功信封响应**全路径用 `kRespDevice`** 签（`walnut-reqsign-v2:anon:resp:<epoch>`）。签的是字段加密后的最终 wire body。`Cache-Control: no-store`；CORS `exposedHeaders` 含 `X-Response-Sign`。
- **默认覆盖、没有路径或通道特例**：响应签按上述默认规则执行，不按 `clientType`、path 或策略开关选择性签名；Policy Center 不再提供响应签运行期策略族。响应签不是加密、授权或身份证明，不能替代权限校验。
- **缺头 / 失败（客户端）**：成功信封缺签名头时，仅当「本次请求属于已签名 v3 会话请求」才 fail-closed，不再按 path 判定；错误壳带头必验，缺头走原恢复路径；raw 响应跳过；40099 不触发恢复。验签失败不 refresh / 不重签 / 不清态 / 不重试。
- **客户端缓存**：配置响应验签的请求同时禁用 HTTP 客户端缓存（`_cache=false`）与 GET 去重窗口（`_throttle=0`），避免命中旧响应 / 旧 nonce 而绕过本次验签。
- **诚实边界**：首次原生登录 / 冷启动尚无预置密钥、签名材料引导端点（材料正在下发 / 刚重置）、`@FreeResponse`、raw / 非信封响应属于无签名材料或协议客观例外，服务端不承诺凭空签名；这类响应应通过既有错误处理与登录流程处理。
- **指标**：`walnut_auth_sign_responses_total{result}`（`signed` / `skipped` / `error`）与 `walnut_auth_sign_requests_total{version,client_type,result,reason}`（无 path / body / 签名）；见 [审计与指标](./audit-metrics.md#prometheus-metrics)。

#### 5.4.5 40125–40129 的边界

| 码    | 语义                                                                                  | 触发 / 受控 reason                                                                     | 客户端动作                                    |
| ----- | ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | --------------------------------------------- |
| 40125 | `UNAUTHORIZED_SESSION_KEY_REQUIRED`：需要 / 升级会话签名 key                          | `no_session_key`（v3 已认证但无 key）；`preauth_key_required`（v3-pre 无 `pk1-` 记录） | `sessionKey`：ensure / 登记后重签一次；不降级 |
| 40126 | `UNAUTHORIZED_SESSION_KEY_INVALID`：v3 / v3-pre 信封 / 验签 / pending 判定无效        | 信封形态、kid、签名、nonce 重放、`preauth_envelope_invalid`（含 `meta.pending`）等     | `resign`：同 key 只重签一次                   |
| 40127 | `UNAUTHORIZED_SESSION_KEY_REVOKED`：key 状态不允许                                    | 已撤销 / 非 fresh / 已登记等；`rotation_in_progress` 归 `business`、不终态             | `terminal`：清 key + 清会话，重登             |
| 40128 | `UNAUTHORIZED_SESSION_KEY_CHALLENGE_INVALID`：登记 / 轮换的 challenge 或 PoP 材料无效 | challenge 过期 / 无效、PoP 错、kid / alg 不匹配                                        | `business`：换 challenge 重试一次             |
| 40129 | `UNAUTHORIZED_SIGN_VERSION_UNSUPPORTED`：**reserved**，服务端无 emit 路径             | 无（仅保留枚举与错误词表）                                                             | `business`：不重放、不清态；没有 v2 回退      |

- 版本头缺失 / 非 `3`、未知版本 → **40112**；时间窗越界 → **40113**；`meta.reason` 是受控诊断词，不新造 40130+。
- `@walnut/request` 的 `code-policy` 把 40125 → `sessionKey`、40126 → `resign`、40127 → `terminal`、40128 → `business`、40129 → `business`；没有版本回退动作或预算。
- 40125–40129 的 canonical 行为矩阵与四端表现以 [错误码总览](/content/errors/) 与 [错误码矩阵](./error-code-matrix.md) 为准。

### 5.5 敏感操作：一次性 step-up ticket {#sensitive}

> **Round7 P0（2026-12-20）落地**：15 分钟设备级授权（`sensitive_op:<userId>:<deviceId>:<level>`）已**下线** ——
> 不再写、不再读、遗留键也不放行；敏感操作改为**一次性、与目标请求绑定**的 step-up ticket。

- **40119 挑战**：目标高敏端点无票 / 票无效 / 过期 / 重放 / 绑定不符时，守卫抛 40119。`meta` 含
  `needsVerification / level / operationType / availableMethods / preferredMethod`，外加
  **`challengeId` / `challengeExpiresAt` / `reason`**。同时服务端把本次请求事实固化进
  `SECURITY:SENSITIVE:CHALLENGE:<challengeId>`（TTL 120s）：`userId / deviceId / sid /
  action`（`METHOD + route pattern`，route 不可用时回落 `Controller.handler`）/ `resourceHash`
  （路由参数 + query 的稳定序列化）/ `bodyHash`（请求体稳定 JSON 的 SHA-256）/ `level /
  operationType`。**客户端无法在 verify 时改写 action / resource / body**。
  `reason` 取值：`ticket_missing` / `ticket_invalid` / `ticket_expired` / `ticket_unknown` /
  `ticket_replayed` / `ticket_binding_mismatch`（用于区分提示；均复用 40119，不新增 contract 码）。
- **验证与签发**：`POST /security/sensitive/verify` 必须带 40119 下发的 `challengeId`（缺省 →
  40099 DTO 必填）。服务端先核对 challenge 与调用者的 `userId/deviceId/sid/level/
  operationType`（不符 → 40000 `sensitiveChallengeMismatch`，不消费 challenge），再按
  `SECURITY_LEVEL_STRATEGIES` 校验凭据（错码 → 40000 `verificationFailed`；不可用方式 →
  `verifyMethodNotAllowed`；无可用方式 → `noVerifyMethodAvailable`；错码 / 不可用方式**不消费**
  challenge，可原地重试）。成功后 `GETDEL` 原子消费 challenge（并发 verify 只有一个成功，其余
  40000 `sensitiveChallengeInvalid`），生成 `st_<expiresAtBase36>_<base64url(32B)>`（随机部分
  256 bit）并返回 `{ ticket, expiresAt }`（TTL **45s**）。Redis 只存
  `SECURITY:SENSITIVE:TICKET:<sha256(ticket)>` 记录，不存原文、不写日志。
- **目标请求消费**：客户端把 ticket 放进 **`X-Sign-Ticket`** 头重放同一目标请求**一次**。守卫用
  Lua 原子 `GET → DEL → SET USED 墓碑`（`SECURITY:SENSITIVE:TICKET:USED:<sha256>`，TTL 300s），
  再逐字段核对绑定（userId / deviceId / sid / action / resourceHash / bodyHash / level /
  operationType）；全部一致才放行。**消费即焚**：校验通过后在 handler 执行前已消费，业务失败也必须
  重新验证（换取「至多一次」+ 并发安全；避免业务重试 / 并发重放同一张票）。换 body / 换资源 /
  换端点 / 跨用户 / 跨设备（sid）/ 过期 / 重放都会失败（`meta.reason` 区分），且票已焚；
  已用墓碑用于把「重放」与「过期 / 未知」区分开。
- **客户端重试语义**：`@walnut/request` 的 `StepUpPort.verify` 可返回 `{ ticket, expiresAt }`；
  runtime 把 ticket 放进重放 `RequestState`，在 `prepare` 的 signer 调用**之前**写入
  `X-Sign-Ticket`（Sign v2 canonical 的 `ticketId` 与之同源；v1 不覆盖 header），重放一次；
  每请求 `stepUp` 预算只有 1 次 —— 重放后仍 40119（重放 / 过期 / 绑定不符）不再弹窗、不再循环。
  `POST /security/sensitive/verify` 自身在端点表里关闭 `stepUpRetry`（防递归弹窗）。admin 的
  VerifyAuth 弹窗用 `challengeId` 换 ticket；miniapp / mobile 的 step-up 页采集可用方式 +
  验证码（SMS / email 走 `send-code/security`）并返回 ticket。`X-Sign-Ticket` 已进
  `@walnut/contract` 的 `RequestHeaders`（CORS allowHeader 自动派生）。
- **旧 15 分钟设备级授权下线**：`GET /security/sensitive/check` 恒返回 `needsVerification: true`
  - 可用验证方式（仅能力探测；不存在「本设备已授权」的持久状态）；`sensitive_op:*` 不再读写，
    手工种入遗留键也不会放行（`sensitive-ticket.api-spec.ts` 有负向断言）。
- **覆盖清单（显式，不套全写接口）**：
  - `account_critical` + `identity_manage`：身份 unbind / update / status / OAuth unbind（既有）、
    锁屏偏好 `PATCH /system/user/lock/preference`、设备解绑
    `DELETE /system/user/device/force-quit/:deviceId`、MFA 凭证变更（TOTP unbind / status /
    backup-codes regenerate、WebAuthn unbind）。
  - `account_critical` + `password_change`：`POST /auth/opaque/user/change-password/finish`。
    **Round8（review 后收窄）**：该端点显式声明 `reauthOperation: 'change-password'` —— 但**只有账号无任何可用 step-up 方式**（`getUserAvailableMethods(...).length === 0`，如 OTP-only 无 security 身份）时，同一请求体里有效的一次性 reauth ticket（`assertReauthTicket`，只验不消费）才＝ `X-Sign-Ticket` 的等价 sensitive proof；`consumeReauthTicket` 仍由 controller 唯一消费。**有 email / phone / TOTP 等可用方式时仍要求 `X-Sign-Ticket`（40119 + challenge），即使带有效 reauth ticket**（先消费 `X-Sign-Ticket`，无票再探测可用方式）。无 / 无效 / 过期 / 跨设备 / 错操作 reauth ticket 仍走原 step-up（无可用方式 → 40000；有可用方式 → 40119）。**仅此端点声明**，其他高敏端点不默认放宽。
  - `admin_critical` + `user_admin_manage`：既有 `SensitiveForTarget`（高角色目标 user
    update/delete、opaque admin password update/clear、lock reset）、auth policy 写
    （`PATCH /system/auth/policy/:clientType`、`.../status`）、policy-center 写
    （`app-settings` / `modes` / `rollback`）、系统设备 lock/unlock/ban/unban、
    `DELETE /app/monitor/user/force-quit/:id`。
  - **不在本轮**：常规业务 CRUD（role/menu/dept/dict/...）、desktop device-key
    register/rotate/revoke（登录时自动 sync，无交互 step-up 可用，需单独设计）、读取；
    敏感数据导出当前仓内无导出端点；`SIGN_TICKET` 设备长期 cookie（v1 签名用）与
    `X-Sign-Ticket` 一次性 step-up ticket 是两回事。
  - **并存的独立再认证（Round8 修订）**：OPAQUE reauth ticket（旧口令 / OTP，300s，绑定
    user/device/sid/operation，一次性）与 `MFA_ENROLL` ticket 继续用于改密 start / 绑定 MFA；
    **仅 `change-password/finish` 在账号无任何可用 step-up 方式时，才把有效 reauth ticket 当作 `X-Sign-Ticket` 等价 proof**（同一请求、只验不消费、controller 唯一消费）；有可用方式（email / phone / TOTP）仍 40119，其他端点仍要求 `X-Sign-Ticket`，不默认放宽。**审计**沿用 `reauth_verify`（签发）+ `security_policy`（updatePass）+ 操作日志，未新增独立等价使用事件。
- **审计**：`AuthAuditService` 新事件 `sensitive_ticket`（`stage=challenge|issue|consume`；
  outcome success/failure；reason；action / hash 前缀 / challengeRef / ticketRef）。不记录 ticket
  原文、验证码、口令、请求体或 PII。`admin_sensitive`（目标保护）与既有审计保留。
- **身份绑定 `POST /system/user/identity/check/:type/:purpose` 会触发发码**（条件式）：2026-12-17 复审修复后与 `send-code` 一并复用 OTP 的 `sendEnable` 通道开关、防滥用 / 日预算、`VisitorDeny` 与同款动态限流（`OtpThrottleGuard` + `OtpSettingService` 的 `sendLimit` / `sendTtl`，tracker = `identifier:ip`）；path param 的 `emailAddress` / `phoneNumber` 映射到 email / sms 通道。`check` 对已绑定 / 已占用的标识**不发真码**（仍做同形 Redis 往返缓解计时侧信道），HTTP 层恒返回接受（`true`），不暴露目标是否存在；admin 自服务文案使用条件式中性提示（`app.selfService.identity.codeRequested` / `codeHint` 暂为本地 fallback-only locale key）。

### 5.6 CSRF：SameSite + Origin 校验 {#csrf}

- 生产 cookie 默认 `SameSite=Lax`（`secure` + `Domain=.<domain>` 保留）：OAuth 回调是顶层 GET 导航，Lax 仍会带上 `DEVICE_ID`；跨站 POST / iframe / XHR 不再携带认证 cookie。
- `POST /auth/refresh` 与 `POST /auth/signout` 另挂 `AuthRequestOriginGuard`：`Origin` 优先、缺失回落 `Referer`；两者都缺失（CLI / 原生）放行；命中同源或 `middleware.cors.allowOrigin`（`APP_CORS_ALLOW_ORIGINS` / 生产单源）才放行；`Origin: null` / 非法 URL → 40000。校验发生在 RT 轮换 / 撤销之前，跨站请求不产生副作用。**2026-12-16**：新增对原生载体的豁免——小程序请求的 `Referer` 固定为 `servicewechat.com`，按服务端声明的载体识别后放行，不开放浏览器跨站面（修复小程序 refresh / signout 被 Origin 字段误伤）。**2026-12-17 复审修复**：原生豁免不再信任 `x-client-type` 自报，改用 `isVerifiedNativeSessionRequest` 核实 RT 行（未撤销、设备匹配、`clientType` 为 `miniapp` / `mobile-app`）且 RT jti 必须来自非 cookie 通道（header / body）；伪造声明或浏览器 cookie 通道按普通浏览器校验。

**覆盖面核查（2026-12-12，3B）**：判定口径是「只凭浏览器自动携带的 cookie 就能产生副作用，且不要求请求方额外证明持有 AT」的端点。

| 端点                              | 凭据                                     | Origin 校验                                  | 结论                                                                         |
| --------------------------------- | ---------------------------------------- | -------------------------------------------- | ---------------------------------------------------------------------------- |
| `POST /auth/refresh`              | `RT_JTI` cookie（浏览器）/ header        | `AuthRequestOriginGuard` + `JwtRefreshGuard` | 已覆盖；跨站请求在轮换前 40000                                               |
| `POST /auth/signout`              | `RT_JTI` cookie（浏览器）/ header / body | `AuthRequestOriginGuard` + `JwtRefreshGuard` | 已覆盖；跨站请求在撤销前 40000；原生豁免需核实 RT 行 + 设备 + 非 cookie 通道 |
| 四个 MFA verify 入口              | AT（`Authorization` 头，非 cookie）      | 不需要                                       | 跨站页面无法让浏览器自动带 `Authorization` 头                                |
| `/system/device/*` / 会话管理端点 | AT + 设备 cookie                         | 不需要（有 AT 这一层）                       | 副作用需要显式持有 AT，不属于「仅 cookie」面                                 |
| `POST /system/device/initial`     | `DEVICE_ID` cookie 幂等                  | 不需要                                       | 只登记设备、不产生会话；已有设备行不会跨站撤销                               |

**结论：不引入 double-submit token（D-5）**。理由：

1. AT 当前只存内存（localStorage / sessionStorage 都不落），XSS 能偷到 AT 的窗口是页面生命周期内；CSRF 的威胁模型是「跨站自动带 cookie」，两者不重叠。
2. 会进浏览器的认证 cookie 全部 `SameSite=Lax`，唯一能产生副作用的两个 cookie-only 端点另有 Origin 闸，跨站请求在副作用前就失败（用例：`refresh-rotation.api-spec.ts` 的跨站 refresh / signout → 40000，RT 行保持现役）。
3. 引入 double-submit 需要新的 token 下发 / 轮换 / 失败语义与 admin / miniapp 客户端改造，ROI 低于「Lax + Origin + AT 内存化」的组合。

**重新评估的触发条件**：放宽 cookie 到 `SameSite=None`、出现跨站嵌入（iframe / 第三方回调）直接产生副作用的场景、或新增「只凭 cookie 就能写」的端点。触发时再按「双提交 token + 端点清单 + 失败码」立项，而不是先加一个没有消费方的 token。

> admin 的 AT / sessionKey 存储边界见 [Token 与会话](./token-session.md) 的「端侧凭据存储」；本页只负责请求侧闸门。

### 5.7 限流 / 锁定阈值速查 {#thresholds}

> 表里的「值」是**内置默认值**；OTP / 登录限流 / 风控和迁移到 Policy Center 的配置生效值以 `sys_policy_value`（经 `AppTechCacheAppSettingsService` 缓存投影读取）为准；仅 `app_setting` 保留的前端配置键仍走通用设置。改阈值改一处真源，不要在部署文档里抄第二份。

| 面                  | 默认值 / 键                                                                                                                      | 真源（实现位置）                                                                                                                                          |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OTP 发码            | `sendLimit` / `sendTtl`（每 `identifier:ip`）                                                                                    | Policy Center `app.auth.{email,phone}`（经缓存投影）→ `apps/server/libs/auth/src/modules/otp/otp.setting.service.ts`                                      |
| OTP 验码            | `verifyFigure` / `verifyTtl`                                                                                                     | 同上；`otp.service.ts` 消费                                                                                                                               |
| 登录入口动态限流    | `loginLimit` / `loginTtl`（每 IP）                                                                                               | Policy Center `app.auth.*` / `appSettings.cache.ts` 默认值；`ThrottlerGuard` 消费                                                                         |
| 失败登录临时封 IP   | `thresholds.failedLogin.threshold` / `ttl.failedLogin` / `ttl.ipTempBan`                                                         | Policy Center `auth.risk.thresholds`（经 `SecurityRiskConfigService.resolveThresholds()`；默认 5 次 / 15 分钟，observe 不生效）→ `failedLogin.service.ts` |
| RT 重用宽限         | Policy Center `auth.session.runtime.reuseGraceSeconds`（0..300，默认 10 秒；代码常量兜底）                                       | `PolicyCenterRuntimeService` → `AuthRefreshSharedService.resolveReuseGraceSeconds()`；observe 仅预览、enforce 才应用                                      |
| 会话绝对上限        | `auth_client_policy.absolute_ttl` > `旧账号策略声明` 默认（admin 7 天 / app 30 天）                                              | `apps/server/libs/config/src/modules/auth.config.ts` + contract `旧账号策略声明`；env 兜底已移除（ADR 0046）                                              |
| 设备信任期          | Policy Center `auth.session.runtime.deviceTrustDays`（1..365，默认 30 天；代码常量兜底）                                         | `PolicyCenterRuntimeService` → `SysUserDeviceRepositoryService.resolveTrustedExpiredDays()` / `resolveTrustedExpiredAt()`；observe 不生效                 |
| 敏感操作 ticket     | challenge 120s / ticket **45s** / 已用墓碑 300s（一次性、请求绑定）                                                              | `apps/server/libs/security/src/sensitive/sensitive-ticket.ts` + `sensitive.service.ts`；旧 15 分钟 `sensitive_op:*` 已下线                                |
| 签名时间窗 / nonce  | v2：past 120s / future 60s（越窗 40113）/ nonce 240s；v1（仅显式回滚 / dual）：±5 分钟 / 660s；默认 `required`；SEC-5 验签后写入 | `apps/server/libs/guards/src/guards/sign.guard.ts` + `apps/server/libs/security/src/sign`                                                                 |
| sign challenge 限流 | 20 次 / 60s / IP（→ 42900；`initial` / `aes-key` 不挂该桶）                                                                      | `SecuritySignSettingService` + `@WalnutAdminDecoratorThrottle`（共享 Redis 桶；`req.realIp`）                                                             |
| CAP 凭据缓存        | `min(ttl, 20min)`                                                                                                                | `apps/server/libs/guards/src/guards/cap.guard.ts`                                                                                                         |
| 全端 / 按 sid 撤销  | 无固定上限；受策略 `max_sessions` / `on_new_login` 约束                                                                          | `apps/server/libs/auth/src/modules/session/**` + `auth_client_policy`（env 兜底已移除）                                                                   |

## 6. 失败模式与错误码 {#errors}

| 码                    | 含义                                                                       | 归属                               |
| --------------------- | -------------------------------------------------------------------------- | ---------------------------------- |
| 40601 / 40602         | OS / 浏览器不支持                                                          | Security Guard                     |
| 40603                 | IP 被拒绝                                                                  | IP Guard                           |
| 40604                 | UA 不支持                                                                  | Security Guard                     |
| 40605                 | 设备不可接受（cookie/header 缺失、形态非法、设备行不存在）                 | Device Guard                       |
| 40606 / 40607         | 设备锁定 / 封禁                                                            | Device Guard                       |
| 40608 / 40609 / 40610 | bot / 可疑请求 / 黑名单路径                                                | Security Guard / 中间件            |
| 40666                 | 风险等级过高                                                               | 预留；当前 risk.guard 不主动抛     |
| 40667                 | 风控不可用（敏感端点 fail-close）                                          | Risk 降级分级                      |
| 40101                 | AT 过期 / 会话不存在                                                       | JWT Guard                          |
| 40111 / 40116 / 40117 | CAP 的三种出口                                                             | CAP Guard                          |
| 40112 / 40113         | 版本头缺失或非 `3` / 时间窗越界                                            | Sign Guard                         |
| 40118                 | 账号已被锁定                                                               | Lock Guard                         |
| 40119                 | 敏感操作需要二次验证                                                       | Sensitive Guard                    |
| 40120                 | 授权版本落后                                                               | JWT Guard / 刷新链                 |
| 40121                 | 端不匹配（`ct` 与会话记录不一致）                                          | JWT Guard / 刷新链                 |
| 40123                 | 会话绝对过期                                                               | JWT Guard / 刷新链                 |
| 40124                 | RT 重用（旧 jti 超过宽限期重放）                                           | JwtRefreshGuard / 刷新链           |
| 40125                 | 需要会话 / pre-auth P-256 key（v3 无 key / 缺 preauth key）                | Sign Guard / session-key / preauth |
| 40126                 | v3 / v3-pre 验签 / 信封 / kid / nonce / body / device 无效；pending 不满足 | Sign Guard（v3 / v3-pre verifier） |
| 40127                 | 会话 key 撤销 / 登记冲突 / 非 fresh / rotate 状态不允许                    | session-key / Sign Guard           |
| 40128                 | 登记 / 轮换的 challenge 或 PoP 无效                                        | session-key service                |
| 40129                 | **reserved**：保留枚举位，服务端不 emit；无 v2 回退                        | —                                  |
| 42900                 | 请求过于频繁（HTTP 200 + `body.code`）                                     | Throttle                           |

**40119 / verify 细分语义（不新增 contract 码）**：

- 40119 的 `meta.reason`：`ticket_missing`（无 `X-Sign-Ticket`）、`ticket_invalid`（格式非法 / Redis 异常 fail-closed）、`ticket_expired`（记录过期 / 内嵌过期已过且 key 消失）、`ticket_unknown`（未来有效期但 key 不存在 / 墓碑已过期）、`ticket_replayed`（墓碑命中：已消费后重放）、`ticket_binding_mismatch`（换 body / 换资源 / 换端点 / 跨用户 / 跨设备 / 跨 sid / level·operation 不符）。`meta` 同时给新的 `challengeId` / `challengeExpiresAt`，客户端可重新验证一次；`stepUp` 预算每请求 1 次，重放仍 40119 不再循环。
- `POST /security/sensitive/verify` 失败统一 40000：`business.auth.verificationFailed`（错码）、`verifyMethodNotAllowed`（方式不可用）、`noVerifyMethodAvailable`（无可用方式）、`sensitiveChallengeInvalid`（challenge 缺失 / 过期 / 已消费 / 被并发抢走）、`sensitiveChallengeMismatch`（challenge 与调用者或操作不符）。缺 `challengeId` → 40099（DTO 必填）。错码 / 不可用方式不消费 challenge（可原地重试）。
- **消费即焚**：ticket 在业务 handler 前已消费；业务失败（如 keep-one 40000）也需重新验证。目标是安全上「至多一次」，不是业务幂等键。

**40112 / 40113 / 40125–40129 码表（复用既有码）**：

- **40112**：`X-Sign-Version` 缺失 / 非 `3` / 未知版本；不消费 nonce、不回落任何版本。**40113**：v3 / v3-pre 时间戳越窗（past 120s / future 60s），`timeout + 一次性重放` 语义不变。
- **40099 `kind='response-signature'`**：响应验签失败（缺头 / 畸形 / v2 信封 / 错 nonce / 错 status / kid 不符 / body 被改 / 凭据不可用）；**不** refresh / 不清态 / 不重试；普通 40099 业务错误不受影响。
- **40099（R2-B）**：force 换钥缺 / 错 `previousNonce`、旧公钥指纹已变、challenge 过期 / 重放 / 错设备 / 错指纹；`/security/sign/initial` 的 RSA / pre-auth PoP 失败同码且不写状态。
- **40119（R2-B reset）**：既非 fresh-login 也未带可验证内联凭据；**40605** 设备绑定不符 / 缺 cookie；**42900** reset 超过 8 次 / 60s；**40000** 内联凭据错误 / 方式不可用 / 无可用方式。
- **42900**：`POST /security/sign/challenge` 20 次 / 60s / IP（`initial` / `aes-key` 不挂该桶）；`Retry-After`。
- **40125–40128**：见 §5.4.5；**40129 reserved、不 emit**（无 v2 回退）。
- **OTP-only 改密**：仅当账号无可用 step-up 方式时，有效 reauth ticket 才直接通过 finish 的 sensitive guard；有可用方式（email / phone / TOTP）仍 40119 + challenge；无 / 无效 reauth ticket 仍走原 step-up（无可用方式 → 40000），不新增 contract 码。

## 7. 测试覆盖 {#tests}

| 层         | 文件 / 覆盖                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API        | `sign-guard.api-spec.ts`、`session-key-v3.api-spec.ts`、`sign-v3-preauth.api-spec.ts`、`response-sign.api-spec.ts`、`guard-matrix.api-spec.ts`、`cap-guard.api-spec.ts`、`cap-throttle.api-spec.ts`、`throttle.api-spec.ts`、`security.api-spec.ts`、`sensitive-totp.api-spec.ts`、`sensitive-ticket.api-spec.ts`、`sign-initial-pop.api-spec.ts`、`device-guard.api-spec.ts`、`device.api-spec.ts`、`jwt-guard.api-spec.ts`、`refresh-rotation.api-spec.ts`                                                                                                                                                      |
| 集成（PG） | `device.purge.cache.int-spec.ts`、`device.purge.pg.int-spec.ts`、`device.user-device.monitor.pg.int-spec.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 纯单测     | `sign.guard.spec.ts`、`mfa-pending.spec.ts`、`sign-v3*.spec.ts`、`session-key.crypto.spec.ts`、`sensitive-step-up.spec.ts`、`sensitive.guard.spec.ts`、`lock.guard.spec.ts`、`throttler.guard.spec.ts`、`sensitive-target.guard.spec.ts`、`sensitive.config.spec.ts`、`sensitive.service.spec.ts`、`sensitive-ticket.spec.ts`、`jwt-access.strategy.spec.ts`、`auth-request-origin.guard.spec.ts`、`auth.metrics.spec.ts`、`response-sign.interceptor.spec.ts`、`response-sign.policy.spec.ts`、`policy-center.registry.spec.ts`、`packages/business/request/src/{runtime,sensitive-challenge,endpoints}.test.ts` |
| 架构漂移   | `guard-order.drift.spec.ts`、`device-id-form.drift.spec.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

## 8. 关联文档与边界 {#related}

- [签名与加密体系](../../shared/sign.md) —— **唯一现行总览**：密钥根、v3 / v3-pre 请求签、v3 响应签、step-up ticket、字段信封、SDK 状态。
- [Round12 交付与验证快照](../../reports/round12-v3-validation.md) —— 时点、测试读数、真机 E2E 基线、review 修复状态与未验边界。
- [安全与 guard 链](../modules/security.md) —— 逐 Guard 细节、CAP 单实例前提、IP 转发头部署约束。
- [Cap.js 简易人机验证](../../shared/capjs.md)、[设备追踪](../../shared/device.md)、[OPAQUE 认证](../../shared/opaque.md)。
- [ADR 索引](/content/adr/) —— 决策背景。ADR 只记录当时决定，现行实现以总览为准。

**验证边界**：

- 已覆盖：v3 / v3-pre 的 API spec、单测与 e2e protocol 客户端（pk1 登记 + v3-pre / lazy sk1 + v3）；真 Web `auth-setup` 记录 MFA-pending 走 pk1 v3-pre、MFA 后登记 sk1 走 v3。
- 仍需真端补证：响应签默认覆盖后的真浏览器 / Desktop 全链、miniapp 真 DevTools、mobile 真 AVD / 真机、无会话但具备设备 `aesKey` + nonce 的成功响应签名、安全 4xxxx 错误壳签名与首次原生登录 / 冷启动无密钥的客观例外。
- `@walnut/error-presentation` 已三端接入；影像覆盖与未采项见 [错误码影像归档](/content/errors/evidence#gaps)。
