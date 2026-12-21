---
docType: reference
owner: auth
stability: iterating
stabilityReason: 请求安全随 v3 签名与策略中心演进，页内含轮次与日期注记，待收口后转稳定
---

# 设备与请求安全

> **现行总览**：签名 / 加密 / 密钥体系、现行数据流与 SDK 设计以 [签名与加密体系](../../shared/sign.md) 为准；本页只讲后端 Guard / 错误码等实现细节。
>
> **最终收尾（当前事实；下方 Round 段为过程记录）**：现行生产默认仍是 **Sign v2**（唯一回退版本）；**v3（已登录 `sk1-`）与 pre-auth B2（admin/desktop 未登录 `pk1-` / `v3-pre`）已落盘，`SIGN_V3_MODE` 默认 `off`**；新增 40125–40129、5 个 session-key 端点、challenge/initial 可选 `preAuthKey`。**server legacy 已删**：v1 验签、`SIGN_V2_MODE` 双读 / 回滚档位、旧 `SIGN_TICKET` cookie、旧头 `X-Sign-Mode` / `X-Sign-Key-Id`、`deriveApiSignKey`；`X-Sign-Version` 只接受 `2` / `3`，缺失 / 未知 → 40112。响应签 v3 / 错误壳 / 设备绑定 / `auth.response-sign.runtime` 已落盘（默认 `off`）；SignGuard 已拆分。**客户端错误码表现**：`@walnut/error-presentation` 已三端接入（40117 CAP 回退、40118 锁屏 / AccountLockBanner、40102 原因 banner、40119 step-up、40114/15 落点、40606/40607 设备页）；逐码表现见 [错误码总览](/content/errors/)。细节、测试读数与未验边界见 [V3 / pre-auth 验证快照](../../reports/round12-v3-validation.md) 与 [ADR 0055](../../adr/0055-session-p256-v3-request-signing.md)。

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
| 请求完整性       | body/path/timestamp/nonce 是否被篡改？ | Sign Guard（HMAC-SHA256）                                                              |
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
| 缓存 | `SECURITY:SIGN:AES_KEY:<deviceId>`                        | 设备级 AES 会话密钥，TTL = AT 有效期                                                                                                                                                                                                                                                           |
| 缓存 | `SECURITY:SIGN:INITIAL_CHALLENGE:<challengeId>`           | Round6 R2 PoP 一次性挑战记录（绑定 deviceId / 公钥指纹 / force，120 秒、`GETDEL` 消费）                                                                                                                                                                                                        |
| 缓存 | `SECURITY:SIGN:NONCE:<nonce>`                             | 已消费 nonce，TTL **660 秒**（P2-6：覆盖「未来时间戳 + nonce 窗口」，非 300 秒）；`SET NX EX` 原子写入                                                                                                                                                                                         |
| 缓存 | ~~`SECURITY:SIGN:TICKET:<deviceId>`~~                     | **已删除**（最终收尾）：旧 `SIGN_TICKET` cookie 机制随 server legacy 删除；一次性 `X-Sign-Ticket` 见下方 `SECURITY:SENSITIVE:TICKET:*`。                                                                                                                                                       |
| 缓存 | `SECURITY:CAP_TOKEN:<deviceId>:<sha256(token) 前 16 hex>` | CAP 凭据校验结果，TTL = `min(ttl, 20min)` 秒                                                                                                                                                                                                                                                   |
| 缓存 | `risk:failed_login:<identifier>:<deviceId>`               | 失败登录计数（Hash，15 分钟），达阈值临时封 IP                                                                                                                                                                                                                                                 |
| 缓存 | `risk:ip_blacklist:<normalizedIp>`                        | 临时 IP 黑名单，TTL 1800 秒                                                                                                                                                                                                                                                                    |
| 缓存 | `risk:challenge:<scope>:<值...>:<factor>`                 | 已处理的 critical factor，TTL 24 小时                                                                                                                                                                                                                                                          |
| 缓存 | `SECURITY:SENSITIVE:CHALLENGE:<challengeId>`              | 40119 挑战（绑定 user/device/sid/realm/action/resourceHash/bodyHash + level/operationType），TTL 120s；验证成功后 `GETDEL` 消费                                                                                                                                                                |
| 缓存 | `SECURITY:SENSITIVE:TICKET:<sha256(ticket)>`              | 一次性 step-up ticket 记录（TTL **45s**；只存 hash 不存原文；Lua `GET+DEL` 原子消费 + 绑定核对）                                                                                                                                                                                               |
| 缓存 | `SECURITY:SENSITIVE:TICKET:USED:<sha256(ticket)>`         | 已消费墓碑（TTL 300s；仅用于区分重放 / 过期 / 未知，不是授权）；旧 `sensitive_op:*` 不再读写                                                                                                                                                                                                   |
| 缓存 | `SECURITY:SESSION_KEY:CHALLENGE:<challengeId>`            | 会话 P-256 登记 / 轮换的一次性 PoP challenge（120s，`GETDEL` 消费；绑定 purpose / sid / user / device / 挑战原文）；**Round12**                                                                                                                                                                |
| 缓存 | `SECURITY:SIGN:NONCE:V3:<kid>:<nonce>`                    | v3 已登录请求 nonce，TTL 240s，`SET NX EX`；**验签通过后**才写；与 v1 / v2 / v3-pre 命名空间隔离（Round12）                                                                                                                                                                                    |
| 缓存 | `SECURITY:SIGN:NONCE:V3P:<kid>:<nonce>`                   | v3-pre 未登录请求 nonce，TTL 240s，`SET NX EX`；验签通过后才写（Round12）                                                                                                                                                                                                                      |
| 缓存 | `SECURITY:SIGN:PREAUTH_KEY:<deviceId>`                    | 设备级 pre-auth P-256（`pk1-`）记录，TTL 30 天（不滑动）；随 RSA 换钥 / R2-B reset 清除；登出不清（Round12）                                                                                                                                                                                   |
| 记录 | `AuthSession.sessionKeys`（Redis 会话记录，不是新表）     | `state`（`none` / `active` / `revoked`）、`activeKid`、keys（`kid` / SPKI / 指纹 / 时间）、retiring（旧钥 120s 宽限）；**不新增 DB 迁移**（Round12）                                                                                                                                           |

## 3. 接口清单 {#endpoints}

| 方法 / 路径                                        | 守卫要点                                                                                                                | 说明                                                                                                                                                                                                                                                                                                                       |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST `/system/device/initial`                      | Sign/JWT/CAP/Device Free，Risk 仍运行 + Throttle                                                                        | 服务端签发 `device_id` 与签名 `DEVICE_ID` cookie；幂等键是已有合法 cookie / `x-device-id` header                                                                                                                                                                                                                           |
| PATCH `/system/device/:id/{lock,unlock,ban,unban}` | 全链 + `system:device:*`                                                                                                | 封禁 = 踢下线：撤该设备上所有用户的 RT；解禁不踢人                                                                                                                                                                                                                                                                         |
| POST `/security/sign/challenge`                    | `@Public({ auth: 'optional' })` + `@RequireClientType` 四端 + Sign/CAP/JWT/Device/Lock/IP Free（Risk fail-close）       | **Round6 R2 PoP 第一步**：提交公钥 + `force` → RSA-OAEP 信封挑战 + `challengeId`（120 秒、一次性）；**Round12**：可选 `preAuthKey`（`pk1-` 的 `kid` / `alg` / `publicKey`，绑定进 challenge）+ 响应追加 `issuedAt`；admin/desktop 用签名 `DEVICE_ID` cookie；native 用**有效 AT + `x-device-id` 且与会话绑定**（匿名拒绝） |
| POST `/security/sign/initial`                      | 同上；`deviceId` 来源按 `resolveSignDeviceSource` 裁决                                                                  | 登记客户端 RSA 公钥；**首次登记与 `force` 覆盖都要 PoP**（`challengeId` + 解出的 `nonce`）；**Round12**：可带 `preAuthKey`（含 P-256 PoP，`walnut-preauth-key-pop-v1`）同一次 challenge / 锁 / 先验后写登记 `pk1-`；失败仍 40099 且不写任何状态；`!force` 已登记回吐缓存；四端开放（`@RequireClientType` 四端）            |
| POST `/security/sign/aes-key`                      | 同上                                                                                                                    | 生成/复用设备 AES 密钥；响应经客户端公钥加密（native 用 header deviceId 解密），并返回 `hkdfInfo`                                                                                                                                                                                                                          |
| ~~POST `/security/sign/miniapp/key`~~              | —                                                                                                                       | **Round7 已删除**：`MiniAppSignService` / `NativeSignService` / `SIGN_MINIAPP*` 契约常量与路由一并移除；请求 404                                                                                                                                                                                                           |
| GET `/security/rsa/public-key`                     | Sign/JWT/CAP Free                                                                                                       | 返回服务端当前 RSA 公钥（不是登记客户端公钥）                                                                                                                                                                                                                                                                              |
| POST `/security/cap/challenge`                     | CAP/JWT/Device/Lock Free + SignFree + Throttle                                                                          | cap.js 挑战；`@FreeResponse`，无统一响应壳                                                                                                                                                                                                                                                                                 |
| POST `/security/cap/redeem`                        | 同上                                                                                                                    | 校验 PoW 解；成功写 `CAPJS_TOKEN` cookie 或返回 token；token 一次性；`CapGuard` 按 cookie 优先 + `X-Cap-Token` header 回落（仅具备 CAP 能力 / 声明端有效且设备可信的载体；浏览器路径与错误码不变）                                                                                                                         |
| GET `/security/sensitive/check`                    | 全链（JWT 生效）                                                                                                        | 能力探测：恒 `needsVerification=true` + 可用验证方式（ticket 一次一证，无设备级持久授权 / 剩余秒数）                                                                                                                                                                                                                       |
| POST `/security/sensitive/verify`                  | 全链 + `@WalnutTx()`                                                                                                    | 带 40119 的 `challengeId` 校验凭据 → `GETDEL` 消费 challenge → 返回一次性 `{ ticket, expiresAt }`（TTL 45s，`X-Sign-Ticket` 重放目标请求；不再写 15 分钟设备级授权键）                                                                                                                                                     |
| POST `/app/monitor/user/state`                     | Sign/JWT/CAP/Device Free                                                                                                | 匿名心跳可用；只有携带验签通过 AT 时才采信客户端自报 `userId`                                                                                                                                                                                                                                                              |
| GET `/auth/sessions`                               | 全链（登录即可）                                                                                                        | 本人会话列表；风控敏感度归 `fail-open`（读操作不签发凭据）                                                                                                                                                                                                                                                                 |
| DELETE `/auth/sessions/:sid`                       | 全链 + `@WalnutTx()`                                                                                                    | 按会话踢本人会话；风控 `fail-open`（撤销方向必须能自救下线）                                                                                                                                                                                                                                                               |
| POST `/auth/sessions/revoke-all`                   | 全链 + `@WalnutTx()`                                                                                                    | 全端登出（可保留当前会话）；风控 `fail-open`                                                                                                                                                                                                                                                                               |
| POST `/auth/session-key/challenge`                 | `@AuthenticatedOnly` + 设备绑定；SignFree；每 handler 20 次 / 60s / IP；realm 接受 admin / app、四端可用（**Round12**） | 无                                                                                                                                                                                                                                                                                                                         | `{ purpose: 'register' \| 'rotate', previousKid? }` → `{ challengeId, challenge, expiresAt }`（120s 一次性；rotate 旧钥宽限中 → 40127 `rotation_in_progress`） |
| POST `/auth/session-key/register`                  | 同上（SignFree）                                                                                                        | 无                                                                                                                                                                                                                                                                                                                         | `{ challengeId, kid, alg: 'ES256', publicKey, signature }` → 20000；仅 fresh-login 5min、无旧 key；PoP 错误 40128；已登记 40127 等                             |
| POST `/auth/session-key/rotate`                    | 正常签名链 + 每 handler 20 次 / 60s / IP                                                                                | 无                                                                                                                                                                                                                                                                                                                         | `{ challengeId, kid, alg, publicKey, signature, previousKid, previousSignature }` → 新 key active；旧 key 120s `retiring` 宽限                                 |
| DELETE `/auth/session-key`                         | 正常签名链（幂等）                                                                                                      | 无                                                                                                                                                                                                                                                                                                                         | — → `true`；撤销当前 sid 的 key（`state=revoked`），**会话保留**；后续 v3 → 40127；v2 仍可用                                                                   |
| GET `/auth/session-key/status`                     | `@AuthenticatedOnly` + 设备绑定；SignFree（只读）                                                                       | 无                                                                                                                                                                                                                                                                                                                         | — → 当前 key 状态 / 登记预检（是否 fresh-login、是否可登记）/ 服务端版本能力（`accepted` / `recommended` / `required` 等）                                     |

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
  JWT -->|realm / ct 与会话记录不一致且强制| E40121["40121"]
  JWT -->|AT.av 落后当前版本| E40120["40120"]
  JWT -->|通过| REALM{"Realm Guard<br/>准入：非法声明 40099 / 入口与策略 40122"}
  REALM -->|拒绝| E40122["40099 / 40122"]
  REALM -->|通过| R2["Risk 后：合并 user / userDevice"]
  R2 --> C2{"CAP 后"}
  C2 -->|挑战失败| E4011X
  C2 -->|通过| MFA{"MFA Guard"}
  MFA -->|mfaSetup = false| E40114["40114"]
  MFA -->|本设备未证明| E40115["40115"]
  MFA -->|通过| SIGN{"Sign Guard<br/>v2 / v3 / v3-pre 版本分派"}
  SIGN -->|签名过期| E40113["40113"]
  SIGN -->|签名无效或 nonce 重复| E40112["40112"]
  SIGN -->|"v3 / v3-pre：需登记 / 验签失败 / 撤销 / challenge / 版本关闭"| E40125["40125–40129"]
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
- **v3 / v3-pre 的主体分派**：`req.user` 存在 → 只接受 `sk1-` / v3；`req.user` 为空 → 只接受 `pk1-` / v3-pre（native 未认证无 AT → 40126 `preauth_device_missing`，不放宽）。`SIGN_V3_MODE=off` 时 v3 / v3-pre 一律 40129（早于主体分派）；`required` 下已认证 v2 / 匿名 v2 的 40125 早拒在 v2 验签前，MFA-pending 宽限只按服务端状态判定（§5.4.5）。
- **MFA 依赖 JWT**：`mfaSetup/mfaVerified` 来自 AT payload；JWT 之后才有 `req.user`。
- **Lock 依赖 JWT**：锁定判定按 `userId + deviceId`。
- **Realm 紧跟 JWT**：准入读 JWT 解析出的身份与端点 metadata，必须在 post-auth Risk / CAP 之前。
- **Authorization 严格在 Throttler 之后**（K5）：未授权请求同样消耗配额，40105 / 40106 不抢 429。
- **方法级 Guard 晚于全局链**：敏感操作、functional 与动态授权等仍由 `@UseGuards` / 装饰器挂在具体 handler 上，晚于 Sign / Lock；资源授权（Permission / Role）已收口到全局 Authorization。
- **Risk 与 CAP 各跑两次**：登录前按设备/IP 判，登录后叠加用户维度；两个实例共享 `request.risk`。

JWT 内部的实际判定顺序（`apps/server/libs/auth/src/modules/jwt/access-payload.validator.ts`）是：

0. **浏览器端设备通道**：AT 的 `ct` 为 `admin-web` / `admin-desktop` 时只接受签名 `DEVICE_ID` cookie；
   `x-device-id` header 仅对 `miniapp` / `mobile-app` 生效（浏览器 AT + 裸 header → 40101）；
1. 会话键存在（否则 40101）；
2. 会话绝对上限（否则撤销会话并 40123）；
3. AT 的 `realm` / `ct` 与会话记录一致（K6 起无条件 enforce；不是 `share_token` 放行时 40121）；
4. 授权版本 `av`（否则 40120）；
5. 实时授权快照覆盖（快照缺失或 av 不一致时回退 AT payload）。

> `share_token=true` 的端允许「请求声明的 clientType 与会话记录不一致」，但**不允许跨 realm**；K6 起 40121 始终 enforce，不再有 `[AuthClientObserve]` 观察分支。40123 优先于 40121 / 40120：绝对过期是终态，客户端应直接重新登录。

## 5. 关键机制 {#mechanisms}

### 5.1 设备登记与 Device Guard {#device-guard}

- `device_id` 由服务端随机签发：`d1_` + 32 位小写 hex；客户端指纹不参与身份派生。
- 幂等键是**已有的合法设备 id**：浏览器/桌面壳看 `DEVICE_ID` 签名 cookie，非浏览器端看 `x-device-id` header；形态合法就复用并整体覆盖，否则新签一个。
- 设备名由服务端生成且全局唯一，客户端不能传。
- Device Guard 先校验设备 id 形态（`d1_` + 32 hex），再查 `SYSTEM:DEVICE` 缓存，miss 回源 `sys_device`；`banned` 先于 `locked` 判定。
- **端档位解析是 fail-closed 的**：`resolveGuardRequestClientType` 对已登录请求只看 AT 的 `ct`（缺失按 `admin-web`）；未登录请求在该 helper 中默认 `admin-web`（忽略自报值选 guard 自身通道 / 兜底档位，否则匿名请求自报 `admin-desktop` 就能选到 `require_cap=false` 的档位）。**F-05（2026-12-19）细化**：pre-auth 的 Device / Sign 义务由 `AuthPolicyService` 按 `request.auth.declaration` 的合法声明端读 `(realm, clientType)` 策略行（声明缺失 / 非法 → `(admin, admin-web)` 最严兜底）；`status=true` 的端强制 device + sign 开启，声明是自报、只用于选行，不能降档。CAP / Lock 等仍按 `admin-web` 最严档位。
- **已落地的读取通道**：Device Guard 按「cookie 优先，回落 `x-device-id` / `x-refresh-token` / `body.refreshToken`」读取；**认证层**（JWT strategy / WS 握手 / 匿名心跳的已验证身份）保留来源并按 AT `ct` 门控：浏览器端（`admin-web` / `admin-desktop`）只接受签名 `DEVICE_ID` cookie，`x-device-id` header 仅对 `miniapp` / `mobile-app` 生效 —— 知道受害者 deviceId 不能替代签名 cookie 重放 AT。`require_device/sign/cap/mfa` 由对应 Guard 按 `(realm, client_type)` 策略消费。
- **设备解析统一（2026-12-16 Round 2 本地提交 `5bb3cba5`，未 push）**：CAP / Lock 也已改走 `resolveGuardDeviceId` / 统一 helper（浏览器只认签名 cookie、原生端按 AT `ct` 回落 `x-device-id`，未登录 / 非法声明回落 `admin-web` 最严档位）；`AU-05` 在台账中关闭。Risk / Lock 没有端级档位。
- **`active=false` 语义（2026-12-16 所有者修正 C6）**：`sys_device.active=false` 是活动 / 不活跃 + 留存标记（由 monitor 心跳 / left / stale 路径写入；purge 按 `active=false AND updated_at < cutoff` 筛选），**不是拒绝 / 退役状态**。请求拒绝只由 `banned` / `locked`（`device.guard`）或删行表达；不要给 `active=false` 增加拒绝条件，避免「假退役 / 活性锚点自毁」。见 [reports/decisions.md](../../reports/decisions.md) `C6`。
- 校验全通过后按 80% 窗口滑动续期 cookie，因此剩余寿命恒大于 20%。

### 5.2 端级安全档位 {#client-policy}

`auth_client_policy` 每个 `(realm, client_type)` 一行（K7b 已落地；迁移 179355），Guards 按端消费。K7c（迁移 179356）把 `(admin, miniapp)` / `(admin, mobile-app)` 两行从 `status=false` 占位启用为 `status=true`（其余配置列仍为 NULL，按 realm floor / 默认），并删除 `(admin, admin-mobile)` 行；`admin-mobile` 不再是合法 `client_type`。

| 字段                     | 消费方                | 语义                                                                                                                                                                    |
| ------------------------ | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `allowed_login_channels` | 登录链 / 能力探测     | `NULL` 继承静态 `LOGIN_CHANNEL_POLICY`；显式数组与静态默认取交集（只能收窄，空数组 = 禁用全部通道）                                                                     |
| `require_device`         | Device Guard          | `false` 且未提供合法 deviceId 时跳过；**已提供**的 deviceId 仍走完整校验（封禁 / 锁定 / 形态）                                                                          |
| `require_sign`           | Sign Guard            | `false` 时跳过签名；原生端仍受 cookie deviceId 限制                                                                                                                     |
| `require_cap`            | CAP Guard（前后两次） | `false` 时跳过人机挑战；`NULL` 时按载体能力默认（`capSolver='cap-js'` 的 admin-web / desktop / mobile-app 与 `capSolver='cap-wx'` 的 miniapp 均为 true）                |
| `require_mfa`            | MFA Guard             | `true` 取消 visitor 豁免；`false` 保持账号级基线（visitor 豁免仍以 effective 集合恰好只有 visitor 为判据）。**策略读失败 / 未装配时全 realm 恒为 true**（不回落此基线） |
| `require_mfa_setup`      | MFA Guard / 策略      | `NULL` 继承 `REALM_POLICY.mfaSetupRequired`（admin 默认 true，app 默认 false）；显式值覆盖，`require_mfa=true` 时强制；**读失败 / 未装配时恒为 true**                   |
| `status`                 | 登录链 / 刷新链       | `false` 时新登录与旧 RT 刷新都 40122                                                                                                                                    |

- **策略读取顺序与读失败语义（2026-12-19 Round2）**：进程内缓存（60 秒）→ DB 行 → contract / Policy Center 默认；`resolve()` 仍返回内置默认用于可用性兜底，但 **`readFailed=true` 必须由调用方消费，不能当默认放行**：登录入口、CAP / Device / Sign 等义务面、AT 校验、refresh 轮换、`isShareTokenAllowed` 读失败 → 受控 **40122**（最严默认）；MFA 读失败 / 未装配 → 全 realm 要求 MFA + setup、visitor 不豁免；读失败不写 60s 缓存、恢复即回源。正常 `status=false` 仍 40122；正常可读的 `require_mfa=false` 仍按显式配置。`AUTH_CLIENT_*` / `AUTH_DEFAULT_ABSOLUTE_TTL_*` 与 `client-policy.env.ts` 的 env 兜底层已随 [ADR 0046](../../adr/0046-backend-env-config-governance.md) 移除，旧 env 按未知键忽略。
- **未配置端的地板**：`clientType` 是客户端自报的，声明一个没有配置行的端会落到内置默认（可能更宽松）。只要同 realm 已有策略行，未配置端会被拉到同 realm 最严值（`allowConcurrent` / `maxSessions` / `onNewLogin` / `absoluteTtl` / 四个 `require_*`）；已配置端保留自己的档位（含 `admin-desktop` 的 `require_cap` 继承默认，以及 K7c 启用的 `(admin, miniapp)` / `(admin, mobile-app)` 全 NULL 行）。`replace_scope` 与 `share_token` 不作为地板维度。
- **pre-auth 按声明端读策略（F-05，2026-12-19）**：未登录阶段的 Device / Sign 按 `request.auth.declaration` 的合法声明端读 `(realm, clientType)` 策略行，缺失 / 非法 → `(admin, admin-web)` 最严兜底；`status=true` 的端由 validation 强制 `requireDevice=true && requireSign=true`（admin UI 启用态锁定并说明；`requireSign=false` 字段点名修正）。声明是自报、不证明端身份；当前合法配置下启用端全部要求 device + sign，pre-auth 结果仍是「要求」，改变的是读哪一行与策略来源归因，并解除对 `admin-web` 行的单点耦合。
- **admin native / miniapp 不是免 CAP（2026-12-16 全量上线）**：四端均具备标准 CAP 求解能力——`admin-desktop` / `mobile-app` 为 `capSolver='cap-js'`（迁移 `1793590000000-EnableStandardCapForDesktopMobile` 将 desktop / mobile 四行 `require_cap` 归一 NULL 继承默认 true），`miniapp` 为 `capSolver='cap-wx'`（WXWebAssembly 适配层，迁移 `1793600000000-EnableMiniappWasmCapOpaque`）；miniapp CAP 等价例外、`WALNUT_ADMIN_MINIAPP_CAP_EQUIVALENCE_GATE_UNTIL='2027-12-31'` 硬门禁常量与相关 env / overrides 已删除，例外登记表为空；`CapGuard` cookie 优先 + `X-Cap-Token` 回落对四端统一消费。miniapp DevTools 闭环已通过（见 ADR 0044），iOS / Android 真机与低版本基础库仍待人工兼容性验收。
- **部分边界（2026-12-16 实现）**：Risk / Lock 没有端级档位；策略表 CRUD API 与 admin 配置页 `/system/auth-policy` 均已落地（列表 / 详情 / 编辑 / 启停、`reason`、`expectedVersion` 乐观锁、visitor 只读门禁，并可编辑 `allowed_login_channels` / `require_mfa_setup`；见 [权限与安全总览](./index.md) §6）。**Policy Center v1 后端 + Admin UI 已落地**（`sys_policy_value` / revision / mode / simulate / rollback、Admin API 与权限 / 菜单 / locale seed、`/system/policy-center` 五 tab / FamilyEditor / CodeMirrorMerge diff / 回滚 / 模式 / 例外 / simulate、16 个 `app_setting` 键迁移）；**运行期波次已补齐** observeStrategy / 运行期门面 / 消费接线（`auth.client-policy` 等安全族 enforce-only；五个运行期调参 preview 族 observe 仅预览、enforce 应用；observe 决策不会放宽任何安全拒绝路径）；双域 / 统一 OPAQUE / 中立 QR 已实现（ADR 0043）。

### 5.3 Risk 与 CAP {#risk-cap}

- 风险分只用于**推荐是否挑战**，不直接阻塞（40666 当前没有受控抛出路径）；受控异常原样交给全局异常过滤器。风险等级 / 失败登录 / 限流 / 设备新鲜度阈值由 `SecurityRiskConfigService.resolveThresholds()` 从 Policy Center `auth.risk.thresholds`（preview 族，observe 不生效 / enforce 应用）解析，默认值仍为 `CRITICAL >= 0.8` / `HIGH >= 0.6` / `MEDIUM >= 0.3`、失败登录 5 次 / 15 分钟、IP 120/分钟 + 400/5 分钟、设备 / 用户 120/分钟、设备新 1 天 / 近期 7 天、用户设备不活跃 30 天；读取失败 / 越界回落代码默认。
- 风控不可用时按端点敏感度分级：`/auth/**` 与 `/security/**` 的每个路由都在 `apps/server/libs/guards/src/guards/risk.sensitivity.ts` 显式归类；凭据面 fail-close → 40667，其余 fail-open 并在响应壳 `meta.riskDegraded` 留痕。
- CAP 存储支持 `AUTH_CAP_TOKEN_STORE=file | redis`（默认 `file` 保留单实例 `.data/tokensList.json`；多副本显式 `redis` 共享适配器，前缀 / TTL 上限 / 2s 超时 / GETDEL 一次性消费 / fail-closed 不回退 file，见 [ADR 0047](../../adr/0047-auth-multi-instance-readiness-shared-state.md) 与 [多实例就绪清单](../../plans/auth-multi-instance-readiness.md) §13）。**2026-12-17 收口**：多实例工程前置已闭环，实际多副本拓扑 / LB `real_ip` / staging 演练 / 30 天生产观察仍属外部发布运维门禁（未执行，不声称上线）；禁止 file/redis 混跑。
- CAP token 传输（ADR 0044 已实现）：浏览器 / 桌面继续使用签名 cookie `CAPJS_TOKEN`；无 cookie jar 的 `mobile-app` / `miniapp` 保存 token 并在请求头 `X-Cap-Token` 携带，`CapGuard` 按 **cookie 优先 → `X-Cap-Token` 回落**读取，回落仅在载体具备 CAP 能力（`capSolver !== null`）/ 声明端有效且设备可解析时接受（预认证还需可信设备或 `@NativePreAuth` + verified device），不作为绕过签名 cookie 的通用通道；校验共用同一缓存 / 锁 / `deviceId` 绑定；畸形 token 40111、缺凭据 / 需交互 40116、需刷新 40117。`admin-desktop` 通过 loopback 使用 admin dist 的 cap.js 与 cookie；`mobile-app` 自托管 cap.js widget / WASM、内存 token、单飞求解与 40111 / 40116 / 40117 重试；**miniapp 已全量接入 `cap-wx`（WXWebAssembly 适配层 + 构建期 wasm/glue 抽取），原 CAP 等价门禁与 2027 到期常量已移除**；真机兼容性清单仍待人工（[spike](../../plans/miniapp-wxwebassembly-cap-opaque-spike.md)）。
- CAP 的三种出口都真实可达：40111（cookie 不是合法 cap.js token）、40116（需交互）、40117（需无感刷新）；`validateToken` 抛设施异常按 40116/40117 处理，不冤枉用户是机器人。

### 5.4 签名 {#signing}

> **现行生产默认协议是 Sign v2**（`X-Sign-Version: 2` + `X-Sign: v2.<kid>.<hmac>`），也是**唯一回退版本**。**Sign v3（已登录 `sk1-`）与 pre-auth `v3-pre`（admin/desktop 未登录 `pk1-`）已落盘**，`SIGN_V3_MODE` 默认 `off`；`required` 下已认证 v2（非宽限）/ 匿名 v2 → 40125。**v1 / native `signKey` / 旧 `SIGN_TICKET` cookie / 旧头已删除**；`X-Sign-Version` 缺失 / 未知 → 40112，没有任何 env 能恢复 v1。响应签 v3 / 错误壳 / 设备绑定（`resp-v3`）已落盘，默认 `off`。见 [签名与加密体系](../../shared/sign.md)。
> 密钥关系、请求 / 响应 / ticket 完整流程与 SDK 状态见 [签名与加密体系](../../shared/sign.md)；本页继续只讲后端 Guard 与实现细节。Round12 时点 / 读数 / 未验见 [验证快照](../../reports/round12-v3-validation.md)。

#### 5.4.1 Sign v2（现行默认生产）

- **请求头**：`X-Sign-Version: 2`、`X-Sign: v2.<kid>.<hmac64hex>`、`X-Timestamp`（ms）、`X-Nonce`（32 hex）、可选 `X-Sign-Ticket`（原值进 canonical `ticketId`）。
  `kid = e<floor(timestamp / 12h)>`。`X-Sign-Key-Id` / `X-Sign-Mode` 与 v2 混用、版本头与信封不一致、未知版本 → **40112**（不静默降级）。
- **canonical v2**（`@walnut/utils/sign-raw#buildSignV2Raw`，SDK 与 server 同源）：首行 `v2`，随后 10 个 UTF-8 长度前缀字段
  `METHOD, path, query, content-type, bodySha256Hex, timestamp, nonce, kid, ticketId, ua`（顺序不可改）。
  `bodySha256Hex` = **实际 wire body 字节**的 SHA-256（无 body 为空串 hash）；server 用 Nest `rawBody: true` 捕获的 `req.rawBody`，不重新 `JSON.stringify`；
  **保留 UA 绑定**（admin / desktop 实际 UA；miniapp / mobile 固定 `walnut-miniapp`）；只支持 JSON / 空 body，multipart 在请求层明确拒绝。
- **密钥派生**（HKDF-SHA256, 32B；salt = `UTF8(aesKey)`）：双因子 `ikm = SHA256(base64decode(sessionKey))`，`info = walnut-reqsign-v2:req:<epoch>`；
  匿名单因子 `ikm = SHA256(UTF8(aesKey))`，`info = walnut-reqsign-v2:anon:req:<epoch>`；响应 `resp:<epoch>`；ticket 域 `ticket:<epoch>`（预留给 ticket 任务，当前 ticket 绑定不经此 key）。
- **时间 / nonce**：v2 时间窗 **past 120s / future 60s**，越窗 → **40113**（v1 仍 ±5 分钟 → 40112）；`SECURITY:SIGN:NONCE:V2:<kid>:<nonce>`，**TTL 240s**，`SET NX EX`；与 v1 `SECURITY:SIGN:NONCE:<nonce>` 隔离。
  **Round8 SEC-5**：v1 / v2 的 nonce 都只在**验签（v1 双 / 单因子 OR v2 HKDF-HMAC 比对）通过后**才 `SET NX EX` 记录；无效签名 / 越窗 / 错 kid / 错票 / 缺 `aesKey` 等失败请求不写 nonce。并发同 nonce + 有效签名仍由 `SET NX` 只放行一路（后到 40112），重放仍 40112；v1 TTL 660s / v2 TTL 240s 不变。
  成功后挂 `req.walnutSignV2 = { version: 2, kid, epoch, factor, ticketId, aesKey, sessionKeyHash, nonce }`（不写日志）。
- **配置**：`SIGN_V2_MODE=off|observe|dual|required`（**Round8 起默认 `required`**：全量已签名端点只收 v2，v1 → 40112；`dual` = 高敏清单强制 v2、其余 v1/v2 双读；`observe` 双读不强制；`off` 仅 v1 回滚；非默认值必须显式设置；非法值 fail-closed 为 `required`）；
  `SIGN_V2_REQUIRED_PATHS`（逗号分隔业务路径，`*` 通配；默认高敏清单：`/auth/keys`、`/shared/ali/sts`、`/security/sensitive/*`、`/auth/sessions/revoke-all`、`/auth/device/key/rotate`、`/auth/device/key/revoke`、`/system/user/device/force-quit/*`、`/system/user/device/lock/*`、`/system/user/mfa/totp/unbind`（精确）、`/system/user/mfa/webauthn/unbind/*`、`/system/user/lock/reset/*`）；**SEC-1 路径归一**：`isSignV2RequiredPath` 与 Express 同口径 —— 大小写不敏感 / 忽略尾斜杠 / 去 query 后再匹配（`/AUTH/KEYS`、`/auth/keys/` 也命中 required-v2）；`normalizeResponseSignPath` 同步小写 + 尾斜杠；单测覆盖。**默认 `dual` + 高敏清单强制 v2；其余端点 v1 / v2 短双读；响应签仅 v2 dual-factor；v1 扁平 canonical 碰撞仍为已知残余（仅 v2 修 `P2-5`）**；
  `SIGN_V2_REQUIRED_PATHS` **仅 `dual` 生效**（Round8 默认 `required` 下全量要求 v2）；`SIGN_V2_SHADOW_SAMPLE_RATE`（0..1，默认 0；v1 成功后的就绪度影子采样，不拦截）。
  **SEC-5 challenge 限流**：`POST /security/sign/challenge` 挂 `@WalnutAdminDecoratorThrottle(SecuritySignSettingService)` —— 每 IP 20 次 / 60s、共享 Redis 桶（`req.realIp`），超限 **42900** + `Retry-After`；在 RSA-OAEP 加密 / Redis 写之前生效。`initial`（设备锁 + 一次性 challenge + PoP）与 `aes-key` 不挂该桶。
- **四端**：默认 `SIGN_V3_MODE=off` 下，admin / desktop、miniapp、mobile 的**所有签名请求发 v2**（含 pre-auth 匿名单因子）；`@walnut/request` 在签名前把 `draft.data` 归一为 `wireBody` 并发送同一文本；40112 / 40113 自愈沿用 sign 预算（一次重放）。`sign-free` 端点仍不签。Round12 起 `observe/prefer/required` 下已登录可切 v3（§5.4.4），admin/desktop 未登录可切 `v3-pre`（§5.4.5）。

#### 5.4.2 响应签名（`X-Response-Sign`）

- **协议**：`X-Response-Sign: v2.<kid>.<hmacHex>`；raw = `resp-v2\n<len>:<requestNonce>\n<len>:<http status>\n<len>:<bodySha256Hex>\n`；
  `kResp = HKDF-SHA256(SHA256(base64decode(sessionKey)), UTF8(aesKey), "walnut-reqsign-v2:resp:" + epoch, 32)`；`kid` 与请求信封 kid 一致。
- **只签**：v2 **dual-factor** 请求、命中共享 `RESPONSE_SIGN_WHITELIST` 的**成功 JSON**（`code === 20000`）、2xx；对**发送点最终写出文本**取 hash（字段加密之后），同时 `Cache-Control: no-store`。
  白名单：`/security/sensitive/*`、`/auth/keys`、`/shared/ali/sts`、`/auth/opaque/admin/password/(update|clear)`、`/auth/opaque/user/(register|change-password|reauth)`、`/auth/device/key*`、`/auth/sessions*`、`/system/user/mfa*`、`/system/user/identity*`、`/system/user/device*`、`/system/user/lock*`、`/system/device/:id/(lock|unlock|ban|unban)`、`/system/user/me/(role|roleMode)/switch*`、`/system/policy-center*`、`/system/auth/policy*`、`/system/user` / `/system/user/:id` 写、`/system/role` / `/system/role/:id` 写（`@walnut/contract/response-sign` 两端共用；**review 后收紧**：`/system/user`、`/system/role` 的 `list` / `export` / `import` / `template` 即使方法为 POST 也不纳入白名单）。
  **不签**（v2 现状 / 旧端）：sign-free 握手（`/security/sign/*`、`/security/cap/*`、`/security/rsa/public-key`）、匿名单因子、v1、错误壳、非 2xx、`@FreeResponse`、SSE / 文件 / 二进制、普通读；`RESPONSE_SIGN_EXTRA_PATHS` 可追加签发路径（v2 / 旧端行为不变）。
- **v3 请求的响应（Round12）**：仍走同一 HMAC `kResp`（协议仍 `v2.<kid>.<hmac>`）；`req.walnutSignV2` 以 `factor='session-key'` 进入拦截器，`kid` 使用请求 `X-Timestamp` 推导的 `e<epoch>`（**不是 `sk1-`**）；客户端 `readSentResponseSignContext` 对 `sk1-` 请求同样推导 `e<epoch>`，缺头仍 fail-closed；pre-auth 不进入响应签上下文。
- **客户端**：`@walnut/request` 成功壳解出后、字段解密前验签（raw 响应文本），白名单 v2 请求缺头也 fail-closed → `BusinessRequestError(code=40099, kind='response-signature')`，**不** refresh / 清态 / 自动重试。
  开关：`RESPONSE_SIGN_ENABLED`（默认开，`0/false/off/no` 关）、`ADMIN_RESPONSE_SIGN_MODE` / `MINIAPP_RESPONSE_SIGN_MODE`、mobile 注入 `responseSign: null`；CORS `exposedHeaders` 已含 `X-Response-Sign`。
- **真实证据**：`response-sign.api-spec.ts` **5/5**（白名单独立验签、字段加密后文本、跨请求 nonce 重放失败、非白名单无头、白名单错误壳无头）；`sign-guard.api-spec.ts` Round7 时点 18/18 共存、**Round8 扩至 23 tests**（含默认 required / SEC-5 / 限流）。
  **Round8 指标**：`walnut_auth_sign_responses_total{result}`（`signed` / `skipped` / `error`）由响应签拦截器记录（无 path / body / 签名）；`walnut_auth_sign_requests_total{version,client_type,result,reason}` 见 [审计与指标 §4.3.2](./audit-metrics.md#prometheus-metrics)。
  **真实回归 BUG-2**：Redis JSON 的 `authSessionKeyHash` 是 `{ type:'Buffer', data:[…] }` 不是 `Uint8Array` → 读取侧 `instanceof` 失败会静默跳过签名；`4d2eee99` 在 `getAuthSessionKeyHash` 统一回水 Buffer + `normalizeSessionKeyHash`。
- **Round12 第二批 ① 响应签增强（`resp-v3`；已实现，默认关闭）**：新请求头 `X-Response-Sign-Version: 3` + Policy Center `auth.response-sign.runtime`（`v3:'off'|'prefer'`、`errorShell`、`anonymous`、`signFree`、`extraPaths`；恒 enforce、只追加不删白名单、15s TTL 快照、读失败回落 baseline）；`accept-v3 && v3='prefer'` 时发 `X-Response-Sign: v3.<e-epoch>.<hmac>`，raw = `resp-v3` + **METHOD + 归一化业务 path** + nonce + status + bodyHash（仍不绑 query；`kResp` 不变）；`v2` 完全不动。只对 accept-v3 + 已验证上下文 + 安全 4xxxx 壳（整数 4xxxx / `data===null` / `msg` string / 无 `_devMsg`·stack·trace）+ `policy.errorShell` 签错误壳（5xxxx / 不安全壳 / 无上下文 / 匿名 / sign-free 错误壳不签）；客户端错误壳 **verify-if-present**，带头验不过 → 40099 且先于 `resolveCodePolicy` / replay，缺头走原流程。**R4 设备绑定**：`kRespDevice`（`walnut-reqsign-v2:anon:resp:<epoch>`）+ 匿名白名单（OPAQUE 登录 / OTP verify / QR exchange / forget）与 sign-free 白名单（refresh / signout），仅成功响应；`prefer` 有头才验、`required` 缺头 fail-closed。四端 `*_RESPONSE_SIGN_V3_MODE` 默认 `off`；`RESPONSE_SIGN_EXTRA_PATHS` 保留一个版本。完整协议 / 残余风险（不绑 query、错误壳 best-effort、设备级非用户级）见 [签名与加密体系 §10](../../shared/sign.md)。

#### 5.4.3 R2-B：旧钥 proof 与丢钥安全重置

- **`POST /security/sign/challenge`**：`force=true` 且已登记**可解析旧公钥**且新公钥不同 → 额外返回 `previousChallenge`（旧公钥 RSA-OAEP 加密的 `previousNonce`）；首次 / 同钥 force 不出现；旧公钥损坏（非合法 SPKI PEM）→ 只要求新钥 PoP 并 warn 允许覆盖。
- **`POST /security/sign/initial`**：新增可选 `previousNonce`；已登记 + `force` + 不同公钥必须带旧 proof（缺 / 错 / 旧指纹与当前 cached 不符 → **40099**，公钥 / aesKey / sign ticket 不动）；
  设备级锁 `APP:MURLOCK:SIGN:INITIAL:<deviceId>` 内 `GETDEL` 消费 challenge 后写缓存；并发换钥只有先到者成功；同钥 force 幂等。
- **`POST /security/sign/reset`**：`@AuthenticatedOnly` + 设备绑定（admin 只认签名 `DEVICE_ID` cookie；native 只认 AT 绑定的 `x-device-id`，错配 40605）+ `@RequireRealm(admin, app)` + `@WalnutAdminGuardMFAFree()`。
  **证明只有两种**：① **fresh-login**（**完整登录、MFA 已验**的会话 `createdAt` ≤ 5 分钟；**refresh 不续期**；**`mfaVerified === false && mfaSetup !== false` 的 MFA-pending 会话不算** —— reset 在 MFAFree 控制器，不能只看 `createdAt`，SEC-4）；② **内联 `{ method, credential }`** 单次验证（mfa / sms / email；错 → 40000 `verificationFailed`；不可用方式 → `verifyMethodNotAllowed`；无方式 → `noVerifyMethodAvailable`）。都不满足 → 40119。
  **不再读取旧 15 分钟 `sensitive_op:*` 授权**（`sensitive-grant` 已移除；旧键仅负向测试）。限流 `SECURITY:SIGN:RESET:ATTEMPTS:<userId>:<deviceId>` 8 次 / 60s → **42900**；
  成功清 RSA 公钥 + `aesKey` + sign ticket，审计 `sign_key_reset`（`stepUp` / `hadRsaKey`，不记凭据 / 公钥）；下一次 `initial` 走首次登记。
- **客户端**：admin / desktop `rotateDeviceRsaKeyPair()`（带旧 proof）与 `resetSignKey()`（reset → 首次登记 → 重取 aesKey），`sign-recovery.ts` 旧钥丢失恢复区（TOTP 重置 / 换设备身份）；miniapp / mobile 识别 `previousChallenge`，解不开 = 旧钥丢失 → 尝试自动 reset **最多一次** → 重走首次登记。**reset 端点免签 / 不进通用 step-up**（F2：`SIGN_RESET` 进 miniapp `SIGN_FREE_URLS`；miniapp / mobile 端点策略 `{sign:'none', signRetry:'none', stepUpRetry:'none'}`，mobile 另 `notify:'none'`；reset 的 40119 没有 `challengeId`）。**reset 40119 只认 fresh-login 或显式内联凭据**：admin recovery 的 `resetSignKey({ method, credential })`；**Round11 补**：mobile `/sign-recovery` 页面（reset → 40119 内联 MFA → 成功；无 MFA / 限流仅退出重登）；miniapp hidden `pages/sign-recovery` + layer 自动导航；两端按 `sessionKey` 的自动 reset 闸门，reset 被拒后同会话不再重复 reset。旧 `sensitive_op` 不读。**Round12 真机基线（v3 前，HEAD `8fb49160`）**：miniapp 真实微信 DevTools 走通 R2-B 全链（旧钥丢失 → 40113 → 40119 → 内联 MFA → reset → 首次登记 → done；**暖会话 40113 后未自动跳恢复页**，资料页显式入口可完成；task-105 已修并真 DevTools 复验 7/7）；mobile 真 AVD + 真 APK 6/6（entry → reset → done，fresh-login 直接放行）。**未验**：miniapp 真机 / 真实微信客户端 / 冷启动、mobile old-key 内联 MFA 分支 / 真机 Keystore、miniapp 压缩产物在真实 DevTools 的 boot（当前失败，task-105 已修并真 DevTools 复验 7/7）。

#### 5.4.4 Sign v3（每会话 P-256 / ES256，`sk1-`；Round12，默认 off）

- **范围 / 入口**：`POST /auth/session-key/{challenge,register,rotate}`、`DELETE /auth/session-key`、`GET /auth/session-key/status`（见 §3）。`challenge` / `register` / `status` 为 SignFree（仍要求 AT + 设备绑定）；`rotate` / `revoke` 走正常签名。身份取 AT 的 `userId` / `sid`；设备取 `resolveSignDeviceSource`；不信任 body / 头里的 userId / sid / deviceId。**不新增 DB 迁移**，会话记录增加 `sessionKeys`。
- **登记**：challenge 120s 一次性（`GETDEL`）；仅 fresh-login（`session.createdAt` ≤ 5min，refresh 不续期）且当前无旧 key；PoP 用新会话私钥签 challenge 原文；`kid` 必须为 `sk1-` + 12B 指纹（SPKI 91B canonical / 指纹 64hex）；失败 40128（challenge_invalid / expired / pop_invalid / kid_mismatch / alg_unsupported 等）或 40127（已登记 / 非 fresh / 冲突）；register 成功 `state=active`。
- **请求验签（`SignV3Verifier`）**：`X-Sign-Version: 3` + `X-Sign: v3.<sk1-kid>.<64B raw r||s base64url>`；canonical 首行 `v3` + 11 字段（v2 的 10 字段 + `sid`，`sid` 由服务端从 AT 重取）；时间窗 past 120s / future 60s → 40113；nonce 32hex，`SECURITY:SIGN:NONCE:V3:<kid>:<nonce>` 240s，**ECDSA 验签通过后**才 `SET NX EX`（重放 / 并发后到者 40126 `nonce_replay`）；失败 / 越窗 / 未知 kid 不写 nonce。SPKI / 指纹 / 验签消费 `@walnut/crypto-sdk/p256`（不再用 Node crypto 兜底）。
- **轮换 / 撤销**：`rotate` 需新钥 PoP + 旧钥 proof；旧 key 120s `retiring`（`retireAt`），新 key 随后 active；`revoke` 后 `state=revoked`、后续 v3 40127、`DELETE` 幂等；v2 会话仍可用。**review 修复**：V3R-03（歧义 rotate 保留候选、`rotate-ambiguous` retryable）与 V3R-04（pending + active 自动对齐）已修（dist 14/14）；V3R-02 跨层已修：SDK（task-108）+ request/admin（task-110）+ mobile/miniapp（task-111/112）；`rotation_in_progress` → business 不终态；admin/mobile/miniapp 预签解 rotate 死锁。
- **配置**：`SIGN_V3_MODE=off|observe|prefer|required`，**默认 `off`**；`SIGN_V2_MODE=off` 强制 `off`；非法 / 未知归 `off`。`off` 下 v3 / v3-pre → 40129；`required` 下已认证 v2（非宽限）→ 40125；v1 在 `required` 下一律 40112（**V3R-05 已修**；`SIGN_V2_MODE=' OFF '` 归一为 off，强制 v3 off）。`GET /auth/session-key/status` 返回版本能力（`accepted` / `recommended` / `required`）。

#### 5.4.5 Pre-auth B2（`pk1-` / `v3-pre`；Round12，默认 off）

- **范围**：仅 **admin-web / admin-desktop 未登录**、原本需要签名的请求；miniapp / mobile 未登录保持 `@NativePreAuth` sign-free（不签、不要求 `pk1-`）；`refresh` / Google / OAuth / SSE / 微信 / CAP / 设备引导 / 能力查询等 sign-free 端点不新增签名。**admin preauth 客户端（task-106）已交报告**：独立 IDB `pk1-` 槽、复用 RSA challenge/initial + `preAuthKey`、40125 重登记 / 40126 重签 / 40129 粘性回退、登出保留 `pk1-`；真实 WebCrypto + 真实 HTTP 3/3；最终真运行端 E2E 已跑（Web 三模式 / Desktop 真壳 / miniapp 真 DevTools / mobile 真 AVD，见 `round12-final-report.md`）；`40112-on-v3` 回退已修（task-110/111/112）；组合根登记为两步（RSA 后独立 force 登记 `pk1-`，多 2 RTT）。
- **登记复用**：`/security/sign/challenge` + `/security/sign/initial` 可选 `preAuthKey`（`kid` / `alg` / `publicKey` / `signature`）；challenge 响应追加 `issuedAt`；P-256 PoP 原文域 `walnut-preauth-key-pop-v1`（绑定 deviceId / kid / alg / spkiSha256 / challengeId / nonce / issuedAt / expiresAt），与 RSA PoP 同一次 challenge / 锁 / 先验后写；失败 40099 且不写状态；`force=false` 且已有 RSA 时带 `preAuthKey` → 40099；换 RSA 清旧 `pk1-`；R2-B reset 清 `pk1-`；同 RSA `force` 可补登记 / 替换。记录 `SECURITY:SIGN:PREAUTH_KEY:<deviceId>`（30d，不滑动）。
- **请求验签（`SignV3PreAuthVerifier`）**：`req.user == null` 分派；`X-Sign-Version: 3` + `X-Sign: v3.<pk1-kid>.<sig>`；`parseSignV3PreEnvelope` 只认 `pk1-`；canonical 首行 `v3-pre` + 11 字段（`deviceId` 代 `sid`）；`deviceId` 只取 `resolveSignDeviceSource`（浏览器只认签名 `DEVICE_ID` cookie；native 未认证无 AT → 40126 `preauth_device_missing`）；时间窗 / nonce：`SECURITY:SIGN:NONCE:V3P:<kid>:<nonce>` 240s，验签通过后写；`preauth_s*` 受控 reason 进日志 / 指标。**已认证用 `pk1-` → 40126 `envelope_invalid`；未认证用 `sk1-` → 40126 `preauth_envelope_invalid`**。
- **模式语义**：`off` → 40129 `v3_disabled`；`observe` / `prefer` → 接受 `v3-pre`，匿名 v2 仍可用；`required` → 匿名 v2 **40125 `preauth_key_required`**，`v3-pre` 通过（无记录 → 40125 `preauth_key_required`；kid 不匹配 / 签名错 → 40126）。pre-auth 请求成功响应**不签** `X-Response-Sign`。不新增 40130–40132。
- **已知边界**：`rsaFingerprint` 只写未校；记录 `expiresAt` 只靠 Redis TTL；设备删除 / 封禁路径未逐一清 `pk1-`（30d TTL 兜底，R2-B reset / RSA 换钥已覆盖）；无独立 `pk1-` rotate / retiring grace。

#### 5.4.6 MFA-pending 宽限（`required` 下唯一允许已认证 v2 的例外；Round12，服务端 + admin 客户端已修）

- **目标语义**：`required` 下已认证 v2 仅当服务端判断同时满足才放行：`AuthSession.sessionKeys.state='none'`（尚未登记 `sk1`；active / revoked 拒）、`now - session.createdAt ≤ 5min`（`SIGN_V3_REGISTER_FRESH_MS`，refresh 不续期）、本会话 MFA 尚未完成（验证缓存未命中；`mfaSetup=false` 仅保留 fresh 登记窗口），且读会话 / 缓存不失败（fail-closed）。不满足 → 40125 `v3_required`。**不能用 AT `mfaVerified`（设备信任 `isTrusted`）判定** —— MFA 通过但 `trusted=false` / 备用码会话仍是 `mfaVerified=false`。
- **review 发现（V3R-01，P1）**：review 时点实现只看 `mfaVerified===false && mfaSetup===true`，未读 session 状态 / fresh，且客户端同类 helper 直接跳过登记 → 已通过 MFA 的不可信设备 / 备用码会话可长期走 v2，`required` 防降级失效。**服务端已修（task-107 报告）**：SignGuard 读 `AuthSession` + 本会话 MFA verified cache（`AppTechCacheMfaService.getVerifiedCache`）；`mfaVerified` 不再作为宽限依据；40125 `meta` 增 `graceReason`（`session_missing` / `session_key_active` / `session_key_revoked` / `session_key_unknown` / `not_fresh` / `mfa_already_verified` / `mfa_state_unknown` / `grace_allowed`）；未加显式 `mfaPending` claim。单测 `mfa-pending.spec.ts` 6 + `sign.guard.spec.ts` 57 + 真实 HTTP 8/8 覆盖 post-MFA untrusted / active + untrusted → 40125、fresh pending → 20000、seed verified cache 后 → 40125。**客户端 helper 已修（task-110）**：admin 删除 `mfaVerified` 预判，status → ensure；MFA guard 拒绝（40114/40115）才 skipped；post-MFA untrusted 可登记；miniapp / mobile 已有 ensure 路径；`mfaPending` 显式 claim 未加。

### 5.5 敏感操作：一次性 step-up ticket {#sensitive}

> **Round7 P0（2026-12-20）落地**：15 分钟设备级授权（`sensitive_op:<userId>:<deviceId>:<level>`）已**下线** ——
> 不再写、不再读、遗留键也不放行；敏感操作改为**一次性、与目标请求绑定**的 step-up ticket。

- **40119 挑战**：目标高敏端点无票 / 票无效 / 过期 / 重放 / 绑定不符时，守卫抛 40119。`meta` 含
  `needsVerification / level / operationType / availableMethods / preferredMethod`，外加
  **`challengeId` / `challengeExpiresAt` / `reason`**。同时服务端把本次请求事实固化进
  `SECURITY:SENSITIVE:CHALLENGE:<challengeId>`（TTL 120s）：`userId / deviceId / sid / realm /
  action`（`METHOD + route pattern`，route 不可用时回落 `Controller.handler`）/ `resourceHash`
  （路由参数 + query 的稳定序列化）/ `bodyHash`（请求体稳定 JSON 的 SHA-256）/ `level /
  operationType`。**客户端无法在 verify 时改写 action / resource / body**。
  `reason` 取值：`ticket_missing` / `ticket_invalid` / `ticket_expired` / `ticket_unknown` /
  `ticket_replayed` / `ticket_binding_mismatch`（用于区分提示；均复用 40119，不新增 contract 码）。
- **验证与签发**：`POST /security/sensitive/verify` 必须带 40119 下发的 `challengeId`（缺省 →
  40099 DTO 必填）。服务端先核对 challenge 与调用者的 `userId/deviceId/sid/realm/level/
  operationType`（不符 → 40000 `sensitiveChallengeMismatch`，不消费 challenge），再按
  `SECURITY_LEVEL_STRATEGIES` 校验凭据（错码 → 40000 `verificationFailed`；不可用方式 →
  `verifyMethodNotAllowed`；无可用方式 → `noVerifyMethodAvailable`；错码 / 不可用方式**不消费**
  challenge，可原地重试）。成功后 `GETDEL` 原子消费 challenge（并发 verify 只有一个成功，其余
  40000 `sensitiveChallengeInvalid`），生成 `st_<expiresAtBase36>_<base64url(32B)>`（随机部分
  256 bit）并返回 `{ ticket, expiresAt }`（TTL **45s**）。Redis 只存
  `SECURITY:SENSITIVE:TICKET:<sha256(ticket)>` 记录，不存原文、不写日志。
- **目标请求消费**：客户端把 ticket 放进 **`X-Sign-Ticket`** 头重放同一目标请求**一次**。守卫用
  Lua 原子 `GET → DEL → SET USED 墓碑`（`SECURITY:SENSITIVE:TICKET:USED:<sha256>`，TTL 300s），
  再逐字段核对绑定（userId / deviceId / sid / realm / action / resourceHash / bodyHash / level /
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
    （`PATCH /system/auth-policy/:realm/:clientType`、`.../status`）、policy-center 写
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
| 会话绝对上限        | `auth_client_policy.absolute_ttl` > `REALM_POLICY` 默认（admin 7 天 / app 30 天）                                                | `apps/server/libs/config/src/modules/auth.config.ts` + contract `REALM_POLICY`；env 兜底已移除（ADR 0046）                                                |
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
| 40112 / 40113         | 签名无效 / 签名过期                                                        | Sign Guard                         |
| 40118                 | 账号已被锁定                                                               | Lock Guard                         |
| 40119                 | 敏感操作需要二次验证                                                       | Sensitive Guard                    |
| 40120                 | 授权版本落后                                                               | JWT Guard / 刷新链                 |
| 40121                 | 端不匹配（`realm` / `ct` 与会话记录不一致）                                | JWT Guard / 刷新链                 |
| 40123                 | 会话绝对过期                                                               | JWT Guard / 刷新链                 |
| 40124                 | RT 重用（旧 jti 超过宽限期重放）                                           | JwtRefreshGuard / 刷新链           |
| 40125                 | 需要会话 / pre-auth P-256 key（`required` 下 v2 / v3 无 key / 缺 preauth） | Sign Guard / session-key / preauth |
| 40126                 | v3 / v3-pre 验签 / 信封 / kid / nonce / body / device 无效                 | Sign Guard（v3 / v3-pre verifier） |
| 40127                 | 会话 key 撤销 / 登记冲突 / 非 fresh / rotate 状态不允许                    | session-key / Sign Guard           |
| 40128                 | 登记 / 轮换的 challenge 或 PoP 无效                                        | session-key service                |
| 40129                 | 服务端 `SIGN_V3_MODE=off`，v3 / v3-pre 不可用                              | Sign Guard（版本分派）             |
| 42900                 | 请求过于频繁（HTTP 200 + `body.code`）                                     | Throttle                           |

**40119 / verify 细分语义（不新增 contract 码）**：

- 40119 的 `meta.reason`：`ticket_missing`（无 `X-Sign-Ticket`）、`ticket_invalid`（格式非法 / Redis 异常 fail-closed）、`ticket_expired`（记录过期 / 内嵌过期已过且 key 消失）、`ticket_unknown`（未来有效期但 key 不存在 / 墓碑已过期）、`ticket_replayed`（墓碑命中：已消费后重放）、`ticket_binding_mismatch`（换 body / 换资源 / 换端点 / 跨用户 / 跨设备 / 跨 sid / level·operation 不符）。`meta` 同时给新的 `challengeId` / `challengeExpiresAt`，客户端可重新验证一次；`stepUp` 预算每请求 1 次，重放仍 40119 不再循环。
- `POST /security/sensitive/verify` 失败统一 40000：`business.auth.verificationFailed`（错码）、`verifyMethodNotAllowed`（方式不可用）、`noVerifyMethodAvailable`（无可用方式）、`sensitiveChallengeInvalid`（challenge 缺失 / 过期 / 已消费 / 被并发抢走）、`sensitiveChallengeMismatch`（challenge 与调用者或操作不符）。缺 `challengeId` → 40099（DTO 必填）。错码 / 不可用方式不消费 challenge（可原地重试）。
- **消费即焚**：ticket 在业务 handler 前已消费；业务失败（如 keep-one 40000）也需重新验证。目标是安全上「至多一次」，不是业务幂等键。

**Round7 v2 / 响应签名 / R2-B 码表（全部复用既有码）**：

- **40113**：v2 时间戳越窗（past 120s / future 60s）；`timeout + 一次性重放` 语义不变。**40112**：v2 版本 / 信封 / kid / nonce 重放 / canonical / HMAC 不符、缺签名材料；v1 越窗仍 40112。
- **40099 `kind='response-signature'`**：客户端响应验签失败（缺失 / 畸形 / 错 nonce / 错 status / kid 不符 / body 被改 / 凭据不可用）；**不** refresh / 不清态 / 不重试。客户端 `BusinessRequestError` 携带该 kind，普通 40099 业务错误不受影响。
- **40099（R2-B）**：force 换钥缺 / 错 `previousNonce`、旧公钥指纹已变、challenge 过期 / 重放 / 错设备 / 错指纹。
- **40119（R2-B reset）**：`POST /security/sign/reset` 既非 fresh-login 也未带可验证内联凭据（`meta` 带 `level` / `operationType` / `availableMethods`）；**40605** 设备绑定不符 / 缺 cookie；**42900** reset 超过 8 次 / 60s；**40000** 内联凭据错误 / 方式不可用 / 无可用方式。

**Round8 v1 sunset / SEC-5 / reauth 等价码表（复用既有码）**：

- **默认 `required` 下 v1 已签名请求 → 40112**（不消费 nonce、不回落 v2）；`dual` / `observe` / `off` 仅显式开关；其他签名错误码不变。
- **`POST /security/sign/challenge` 超限 → 42900** + `Retry-After`（20 次 / 60s / IP）；`initial` / `aes-key` 不挂该桶。
- **OTP-only 改密**：仅当账号无可用 step-up 方式时，有效 reauth ticket 才直接通过 finish 的 sensitive guard；有可用方式（email / phone / TOTP）仍 40119 + challenge（即使带有效 reauth ticket）；无 / 无效 reauth ticket 仍走原 step-up（无可用方式 → 40000），不新增 contract 码。

**Round12 v3 / pre-auth / MFA-pending 码表（新增 40125–40129；默认 `off` 下不触发）**：

- **40125 `session_key_required`**：`required` 下已认证 v2（`v3_required`）/ 匿名 v2 或未登记 pre-auth（`preauth_key_required`）/ v3 无 key（`no_session_key`）。ensure 后重签一次；不降级。
- **40126 `session_key_invalid`**：v3 / v3-pre 信封、版本头、kid、nonce、签名、body、device 无效（`signature_invalid` / `envelope_invalid` / `unknown_kid` / `kid_expired` / `nonce_replay` / `preauth_*` 等）。只重签一次；不失效材料、不清态。
- **40127 `session_key_revoked`**：`state=revoked` / 登记冲突 / 非 fresh / rotate 状态不允许；canonical terminal。**review V3R-02/03 已修**：V3R-03（歧义 rotate 保留候选）；V3R-02（SDK + request/admin + mobile/miniapp；`rotation_in_progress` → business 不终态；admin rotate 预签解死锁；task-108/110/111/112）。**无真实浏览器 rotate E2E**。
- **40128 `session_key_challenge_invalid`**：challenge / PoP / kid / alg / 旧 proof 无效；重新 challenge 重试一次。pre-auth 登记失败仍是 `/security/sign/*` 的 **40099**。
- **40129 `sign_version_unsupported`**：服务端 `off`；仅 auto 查 status 切 v2 重放一次。**40113** 继续用于 v3 / v3-pre 时间窗越界；**40112** 继续用于 v2 与未知版本。
- **MFA-pending 宽限（最终目标）**：`required` 下唯一允许已认证 v2 的例外；服务端 `state=none` + fresh ≤5min + 本会话 MFA 未完成 + fail-closed；不看 `mfaVerified`（设备信任）。**V3R-01 服务端已修并回归（task-107：mfa-pending 6 + sign.guard 57 + 真实 HTTP 8/8）；客户端 helper 已修（task-110）；无真实 TOTP / 备用码前端全链路 E2E**。
- **pre-auth**：`required` 下匿名 v2 → 40125 `preauth_key_required`；`v3-pre` 无记录 → 40125；kid / 签名 / device 错 → 40126；`off` → 40129；`observe` / `prefer` 匿名 v2 照旧。`/security/sign/initial` 的 RSA / pre-auth PoP 失败 → 40099（不写状态）。

## 7. 测试覆盖 {#tests}

| 层         | 文件                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API        | `apps/server/apps/api/test/api/platform/guard-matrix.api-spec.ts`、`cap-guard.api-spec.ts`、`cap-throttle.api-spec.ts`、`throttle.api-spec.ts`、`api/security/security.api-spec.ts`、`sign-guard.api-spec.ts`（**23**，含 Round8 默认 required / SEC-5 / 限流用例）、**`sign-v2-required.api-spec.ts`（Round8 默认 required 真实 HTTP：v1→40112、v2→20000）**、**`sign-challenge-throttle.api-spec.ts`（challenge 20 次 / 60s → 42900）**、`sensitive-totp.api-spec.ts`（TOTP/备用码 → ticket 全链）、**`sensitive-ticket.api-spec.ts`（换 body/resource/action、跨用户/设备、过期/未知/重放、并发抢票、challenge 跨用户、旧 grant 拒绝、审计）**、**`response-sign.api-spec.ts`（5/5：白名单独立验签、字段加密后文本、跨请求 nonce 重放失败、非白名单无头、错误壳无头）**、`sign-initial-pop.api-spec.ts`（R2-B 旧钥 proof / reset）、**Round12：`session-key-v3.api-spec.ts`（8/8：登记 / v3 验签 / rotate / revoke / 模式 / 响应签仍 v2）、`sign-v3-preauth.api-spec.ts`（6/6：preAuthKey 登记、v3-pre 负向、reset / 换钥清 pk1、required 语义）**、`api/system/device/device-guard.api-spec.ts`、`device.api-spec.ts`、`api/auth/jwt-guard.api-spec.ts`（浏览器 AT + 裸 header → 40101）、`api/auth/refresh-rotation.api-spec.ts`（跨站 Origin → 40000）                                                     |
| 集成（PG） | `apps/server/apps/api/test/integration/device/device.purge.cache.int-spec.ts`、`device.purge.pg.int-spec.ts`、`device.user-device.monitor.pg.int-spec.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 纯单测     | `apps/server/libs/guards/src/guards/__tests__/ip.guard.spec.ts`、`security.guard.spec.ts`、`device.guard.spec.ts`、`cap.guard.spec.ts`、`risk.guard.spec.ts`、`risk.sensitivity.spec.ts`、`sign.guard.spec.ts`、**`mfa-pending.spec.ts`（Round12 宽限判定）**、`apps/server/libs/auth/src/modules/session-key/__tests__/session-key.crypto.spec.ts`、`apps/server/libs/const/src/app/__tests__/sign-v3.spec.ts`（Round12）、**`sensitive-step-up.spec.ts` / `sensitive.guard.spec.ts`（Round8：reauth ticket 等价 / 无效回退 / 其他端点不放宽）**、`lock.guard.spec.ts`、`throttler.guard.spec.ts`、`sensitive-target.guard.spec.ts`、`apps/server/libs/security/src/sensitive/__tests__/sensitive.config.spec.ts`、`sensitive.service.spec.ts`、**`sensitive-ticket.spec.ts`（稳定序列化/hash/随机性/过期格式）**、`apps/server/libs/auth/src/modules/jwt/__tests__/jwt-access.strategy.spec.ts`、`apps/server/apps/api/src/modules/auth/__tests__/auth-request-origin.guard.spec.ts`、`apps/server/libs/observability/src/metrics/__tests__/auth.metrics.spec.ts`（sign 指标）、`apps/server/libs/guards/src/interceptors/response/__tests__/response-sign.interceptor.spec.ts`、`packages/business/request/src/{runtime,sensitive-challenge,endpoints}.test.ts`（ticket → `X-Sign-Ticket` 重放一次 / 不循环） |
| 架构漂移   | `apps/server/apps/api/test/architecture/guard-order.drift.spec.ts`、`device-id-form.drift.spec.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

## 8. 关联文档与边界 {#related}

- [签名与加密体系](../../shared/sign.md) —— **唯一现行总览**：密钥根、v2 / v3 / v3-pre 请求签、响应签、step-up ticket、字段信封、SDK 状态与剩余目标。
- [Round12 交付与验证快照](../../reports/round12-v3-validation.md) —— 时点、测试读数、真机 E2E 基线、review 修复状态与未验边界。
- [安全与 guard 链](../modules/security.md) —— 逐 Guard 细节、CAP 单实例前提、IP 转发头部署约束。
- [Cap.js 简易人机验证](../../shared/capjs.md)、[设备追踪](../../shared/device.md)、[OPAQUE 认证](../../shared/opaque.md)。
- [ADR 索引](/content/adr/) —— 决策背景。ADR 只记录当时决定，现行实现与未来设计以总览为准。

**当前与目标的边界**：生产默认 v2；v3 / pre-auth 已实现但 `SIGN_V3_MODE` 默认 `off`，**PR #49 待合并、未发布、未切 `required`**。review 7 项已修并验证；preauth 有真实 WebCrypto + 真实 HTTP 3/3；最终真运行端 E2E 已跑（Web 三模式 / Desktop 真壳 / miniapp 真 DevTools / mobile 真 AVD，见 `round12-final-report.md`）。server legacy 已删，v2 是唯一回退；`resp-v3` 端到端、`required` 灰度与真机未验。`@walnut/error-presentation` 已三端接入（40117 CAP 回退、40118 锁屏 / AccountLockBanner、40102 原因 banner、40119 step-up、40114/15 落点、40606/40607 设备页）；影像覆盖与未采项见 [错误码影像归档](/content/errors/evidence#gaps)。F5（`40109` / `40121` 终态原因被 `force:quit` 覆盖）与 F6（首访 `/aes-key` 40012 → 启动超时）已修；`Accept-Language` 归一由 `WalnutAcceptLanguageResolver` 承担（`X-Language` / `?xl=` 优先），`LanguageMiddleware`（OTP / 邮件）仍读原始头。SDK 拆分、响应签增强、设备身份 SDK 见 [签名与加密体系](../../shared/sign.md)。
