---
docType: reference
owner: auth
stability: iterating
stabilityReason: Token 与会话随 v3 会话密钥演进，页内含轮次与日期注记，待收口后转稳定
---

# Token 与会话

> **定位**：解释 AT/RT 的职责边界、登录会话键、刷新轮换与登出/踢人时到底撤销了什么。
> **读者**：排查 40101/40102/40109/40120/40123/40124、改刷新链、或接非浏览器端登录的开发者。
> **权威边界**：刷新链的逐行行为与历史缺陷以 [认证全链](../modules/auth.md) §3 为准；本页补轮换与重放的流程图、令牌字段类型与撤销矩阵。

## 1. 职责 {#responsibility}

令牌层负责「登录之后，如何持续证明这个请求仍属于同一个会话」：

- **AT（Access Token）**：短时 JWT，走 `Authorization: Bearer`，携带 `sid`、授权版本 `av`、账号域 `realm` 与端类型 `ct`。
- **RT（Refresh Token）**：长时 JWT，payload 只含 `{ jti, sid }`（179346 起不再带 realm/ct；端与域以 RT 行为权威）。浏览器/桌面壳用 HttpOnly `RT_JTI` cookie；小程序/原生 App 用 `x-refresh-token` header 或 `body.refreshToken`。服务端 `auth_refresh_token` 行保存密文、撤销位、`client_type` / `realm` / `absolute_expires_at`。
- **会话**：Redis `AUTH:SESSIONS:<userId>:<deviceId>:<sessionId>`，只存 `SHA-256(sessionKey)`，是 AT 每次请求的在线性证明。
- **轮换**：每次刷新撤销旧 RT 行并插入新行（revoke-and-insert），旧 jti 永久失效；宽限期外重放触发 reuse detection。
- **会话管理**：`GET /auth/sessions`、`DELETE /auth/sessions/:sid`、`POST /auth/sessions/revoke-all` 提供本人会话列表、按 sid 踢与全端登出。
- **撤销**：登出、踢设备、改密/清密、全端登出分别撤 RT 并清会话 / MFA / 授权快照（范围见 §5.2）。

## 2. 关键表与缓存键 {#tables-and-cache}

| 类型 | 名称                                                                | 作用                                                                                                                                                                                                                                                                                              |
| ---- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 表   | `auth_refresh_token`                                                | `jti`、`user_id`、`device_id`、`session_id`、`client_type`、`realm`、`absolute_expires_at`、`encrypted_token`、`expired_at`、`revoked`、`revoke_reason`；同 `(user, device, client_type)` 恰一行未撤销现役行（partial unique；`179345` 迁移把旧 `(user, device)` 索引改为三列，同设备可并存多端） |
| 表   | `sys_user_device`                                                   | 设备绑定与 `trusted`；刷新时作为新 AT `mfaVerified` 的来源                                                                                                                                                                                                                                        |
| 缓存 | `AUTH:SESSIONS:<userId>:<deviceId>:<sessionId>`                     | `{ authSessionKeyHash, realm?, clientType?, absoluteExpiresAt?, createdAt, lastAccessAt }`；TTL 与 RT 同寿命，且不能越过绝对上限                                                                                                                                                                  |
| 缓存 | `AUTH:MFA:VERIFIED:<userId>:<deviceId>:<sid>`                       | 会话级第二因子可信缓存；TTL = AT 有效期，刷新不延长。Guard 只认带 sid 的精确键；省略 sid 的 `AUTH:MFA:VERIFIED:<userId>:<deviceId>` 仅作设备级兼容读（因子管理策略），不是鉴权判据                                                                                                                |
| 缓存 | `AUTH:USER:AUTHZ:<userId>:<av>`                                     | 唯一用户级授权快照（角色面 + 派生权限面）；JWT strategy 与 `AuthorizationProvider` 共读；TTL = AT，版本变化后旧 av 键不可达                                                                                                                                                                       |
| 缓存 | `AUTH:ROLE:PERMISSIONS:<roleId>` / `AUTH:REALM:PERMISSIONS:<realm>` | 角色维度 / realm 维度的派生权限串；角色与菜单变更按维度失效                                                                                                                                                                                                                                       |
| 缓存 | `AUTH:USER:VERSION:<userId>`                                        | 用户授权版本；改密、全端登出、角色/启停/改名变更 INCR，旧 AT 40120。**不**含全局世代：`app.functional.role` 变更只清 `AUTH:USER:AUTHZ:*` 快照（下一请求按新 roleMode 重算，不强制重登）                                                                                                           |
| 缓存 | `AUTH:DATA_SCOPE:<epoch>:<userId>`                                  | 数据权限描述符；用户角色/部门变化时按 epoch 失效                                                                                                                                                                                                                                                  |

> P2-3 收口后，旧的设备维度 `AUTH:PERMISSIONS:<userId>:<deviceId>` 已无读写方（Guard 改读 `AuthorizationProvider`），`AUTH:USER:LIVE` / 设计中的 `AUTH:USER:ROLES` 也已合并进 `AUTH:USER:AUTHZ:<userId>:<av>`；不要再把旧键当现役缓存描述。

### 2.1 AT payload {#at-payload}

`apps/server/libs/token/src/token.service.ts` 的 `getJwtAccessTokenPayload`：

| 字段                                                                     | 类型 / 含义                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `userId` / `userName`                                                    | 账号标识                                                                                                                                                                                                                                               |
| `roleIds` / `roleNames` / `currentRole` / `currentRoleName` / `roleMode` | 登录时角色快照；JWT strategy 会用实时快照覆盖。`currentRole` 是 `string \| null`（可空：无有效角色 / SWITCH 当前角色失效）；`roleNames` / `currentRoleName` 是 `string`（自定义角色允许）；`roleMode` 是 `RoleModeType`（`switchable` / `combinable`） |
| `mfaSetup` / `mfaVerified`                                               | 账号是否已配置 MFA、当前设备是否已被信任                                                                                                                                                                                                               |
| `sid`                                                                    | 登录会话 id，对应 `AUTH:SESSIONS` 的第三段。`@walnut/contract` 的 `IWalnutAdminAccessTokenPayload.sid` 仍标可选**只用于滚动升级窗口的旧 AT**；新签发必须用 `IWalnutAdminIssuedAccessTokenPayload`（`sid: string` 必填），无 `sid` 的新 AT 是编译期错误 |
| `av`                                                                     | 授权版本号，对应 `AUTH:USER:VERSION`                                                                                                                                                                                                                   |
| `realm` / `ct`                                                           | 账号域 `IWalnutAdminRealm` / 端类型 `IWalnutAdminClientType`；旧 AT 缺省按 `admin` / `admin-web` 兼容，与会话记录不一致时始终 40121（K6 起无 kill switch）                                                                                             |

### 2.2 RT payload 与 jti / sid {#rt-payload}

```ts
// packages/platform-any/contract/src/token.ts（形状）
interface IWalnutAdminRefreshTokenPayload {
  sid: string
  jti: string
}
```

- **`jti` 定位 RT 行**：轮换/撤销/重用检测都按 `jti` 查 `auth_refresh_token`；旧 jti 在轮换提交后永久失效。
- **`sid` 定位会话**：RT 行的 `session_id` 与 RT JWT 的 `sid` 双写校验；不一致 40102。旧行（`session_id = NULL`）在下一次 refresh 轮换时回填。
- **端与域以行为权威**：RT JWT 不再携带 `realm` / `ct`；旧 RT 的多 claim 仍可验签，`refresh.strategy` 只取 `sid` / `jti`，其余字段丢弃。
- **RT JWT 的 `exp` 被忽略**（`ignoreExpiration: true`）：真正的过期判定用行上的 `expired_at` 与 `absolute_expires_at`。

### 2.3 端侧凭据存储与小程序存储边界 {#client-credential-storage}

四端的 RT 交付通道按**载体画像**固定，与账号 realm 无关：`admin-web` / `admin-desktop` 以
HttpOnly `RT_JTI` cookie 为准；`miniapp` / `mobile-app` 以 `x-refresh-token` header 或
`body.refreshToken` 为准（K7c 起同一通道同时服务 admin 与 app 会话；服务端仍会无条件回种
cookie，原生端没有 cookie jar，不能依赖它）。判断依据永远是 RT 行的 `client_type`
（`shouldExposeRefreshTokenInBody`），不是请求自报的 `x-client-type`。

**admin（浏览器 / 桌面壳）**

| 凭据            | 存储位置                                                   | 生命周期                           |
| --------------- | ---------------------------------------------------------- | ---------------------------------- |
| AT              | 模块级内存 `ref`（`store/modules/user/access-token.ts`）   | 页面生命周期；刷新即重新获取       |
| RT jti          | HttpOnly `RT_JTI` cookie（不变）                           | 服务端规定的滑动 / 绝对 TTL        |
| sessionKey      | `sessionStorage`（24h 滑动；`asyncSessionStorage` 适配器） | 同标签页刷新可恢复；关标签页消失   |
| `HAS_SESSION`   | `localStorage` 的布尔标记（非凭据）                        | 仅告诉新标签页「可能有会话可恢复」 |
| RSA 私钥 / 公钥 | 加密 `localStorage`（30 天，不变）                         | 设备签名握手材料，不是会话凭据     |

- **刷新恢复**：同标签页 F5 → sessionStorage 的 sessionKey + cookie RT → `POST /auth/refresh` 换新 AT。
- **新标签页**：先通过同源 `BroadcastChannel`（只传 sessionKey）向已打开标签页请求；300ms 内无响应或没有 key → 清 `HAS_SESSION` 回登录页。**不会**在缺 sessionKey 时单独刷新 AT —— 那会得到「有 AT、所有签名请求 40112」的半可用态。
- **升级迁移**：旧版本留在 localStorage 的 AT 在启动时删除；旧 sessionKey 一次性搬进 sessionStorage（sessionStorage 不可用时删除旧值，宁可要求重登）。发现遗留 AT / sessionKey 时写 `HAS_SESSION`，让本次刷新能走恢复流程。
- **多标签同步**：登录 / 刷新广播 sessionKey（其它标签页更新本地签名材料）；登出广播让其它标签页清本地态。广播**不传 AT**。
- **降级**：隐私模式下 sessionStorage 不可用时退化为进程内内存（当前标签页可用，刷新需重登），不阻塞登录。
- **「记住我」（所有者 2026-12-16 决定 O-10）**：现有行为继续把 `{ userName, password }` 保存到加密 `localStorage`（`WA__REMEMBER`，AES-256-GCM，无 TTL；登录页挂载时自动回填）；**所有用户一致**（admin realm 与后续在 admin-web / admin-desktop 登录的 app realm 普通用户），所有者明确**接受残余风险**（同源 XSS / 本地解锁用户 / 共享设备可解密或读取回填口令，OPAQUE 不阻止重放）。不改为仅记用户名；可选后续加固（TTL、登出 / 改密清理、non-extractable key）未实现，不声称已做。

**mobile-app（Android）**

- AT / sessionKey / RT jti / signKey 经 `WalnutSecureStorage` Capacitor 插件写 **Android Keystore**
  （AES-256-GCM）；不可用或解密 / 写失败时 fail-closed 退化为内存态 + `degraded`，**不回退
  localStorage 明文**；旧版本遗留的 localStorage 值在首次启动时一次性迁移并删除。
- 状态：插件与迁移逻辑已落地（自动化；真机 Keystore 验证待补）。

**小程序（Round 2 本地提交 `4770ca32` 已实现加密存储，未 push）**

| 凭据       | 存储键 / 位置                                         | 说明                                                                                                                                          |
| ---------- | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| AT         | `wx` storage 的 `WalnutAdminConstAppTokenKey.ACCESS`  | 经 `storage-crypto` 透明 AES-256-GCM 加密（前缀 `WALNUT_MINI_ENC_V1:`）；JSON 包（`accessToken` / `userName`，`sessionKey` 不落盘）           |
| sessionKey | 仅内存                                                | 登录时一次性下发；冷启动后为空；不写 storage（旧版本落盘值读取时迁移抹掉）                                                                    |
| RT jti     | `wx` storage 的 `WalnutAdminConstAppTokenKey.REFRESH` | 与 AT 分键；非浏览器端没有 cookie jar；经 `storage-crypto` 加密存储                                                                           |
| signKey    | `WALNUT_MINI_SIGN_KEY`（`SIGN_KEY_STORAGE_KEY`）      | per-session 签名密钥（keyId + 过期时间），与 AT / RT 分键；经 `storage-crypto` 加密存储                                                       |
| deviceId   | 独立键（`d1_...`）                                    | 设备身份，跨会话复用；保持明文（非会话凭据）                                                                                                  |
| 记住我     | 小程序只存用户名                                      | 不存密码；admin-web / admin-desktop 的「记住我」仍加密保存 `userName + password`（所有用户一致，所有者 2026-12-16 接受残余风险，见决策 O-10） |

**边界口径**：微信小程序**没有 OS 级安全存储 / keychain**，`wx` storage 本身仍是同小程序上下文可读的持久化设施；**2026-12-16 Round 2 本地提交 `4770ca32`** 新增 `storage-crypto`（AES-256-GCM，主密钥落 `USER_DATA_PATH` 独立文件，IV 由 HMAC + 每次启动随机 salt 派生，`wx.getRandomValues` 取随机数，失败 fail-closed 不写明文；`AU-12` 在台账中已关闭，本地分支未 push）。它是**防「只拿到 storage 快照」的纵深防御**，**不是 OS Keystore 级隔离**——文件与 storage 同属小程序沙箱，root / 运行时 hook / 脚本注入仍可同时拿到密钥与密文，残余风险保持登记。会话安全仍不依赖「存储不可读」，而依赖服务端控制：

- AT 短时有效；RT 每次刷新 revoke-and-insert，旧 jti 永久失效；
- reuse detection（宽限期外重放 → 40124 + 撤销该设备全部端会话；宽限由 `auth.session.runtime` 管理，默认 10s）；
- RT 行绑定 `client_type` / `realm` / `device_id` / 绝对上限；
- 会话终态（40102 / 40123 / 40124、主动退出）**必须同时清 AT + RT + signKey**，否则会拿已撤销的 jti 反复刷新。

**后续触发条件**：如果要把「同沙箱可读」从威胁模型里移除，仍需微信侧安全能力（设备证明 / 服务端下发密钥 / 安全键盘等），或依赖 `WXWebAssembly` 真机验证后的能力演进（ADR 0044）；当前端侧加密定位与残余风险见 `apps/miniapp/src/utils/storage-crypto.ts` 注释。

## 3. 接口清单 {#endpoints}

| 方法 / 路径                                          | 守卫要点                                                                       | 说明                                                                                                                                                                                                                                                                                                                          |
| ---------------------------------------------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST `/auth/refresh`                                 | Lock/Sign/MFA/JWT Free + `JwtRefreshGuard` + `@WalnutTx()`；**Device 不 Free** | 用 RT jti 换新 AT；RT 支持 cookie → `x-refresh-token` → `body.refreshToken` 三通道；浏览器端回种 cookie，body 是否回 `refreshToken` 按 **RT 行 `client_type`** 判定；封禁/锁定设备不得续 AT                                                                                                                                   |
| POST `/auth/signout`                                 | SignFree + JwtFree + DeviceFree + `JwtRefreshGuard` + `@WalnutTx()`            | 身份由 RT 行给出，AT 过期也能登出；只撤本 `(user, device, client_type)` 的 RT 与当前 sid 会话，另清本设备 MFA verified 与风险结果                                                                                                                                                                                             |
| GET `/auth/sessions`                                 | 全链（登录即可）；`realm` / `clientType` / `deviceId` 可选过滤                 | 列本人现役会话：`sid`、`deviceId`、`deviceName`、`clientType`、`realm`、`createdAt`、`lastActiveAt`、`expiresAt`、`absoluteExpiresAt`、`revokeReason`（现役行 null）、`current`。`deviceName` / `lastActiveAt` 来自 `sys_user_device` 批量读（Round 2 提交 `3a3af38e`，`AU-07` 关闭，本地分支未 push）；从未上报活跃时为 null |
| DELETE `/auth/sessions/:sid`                         | 全链 + `@WalnutTx()`                                                           | 按会话踢下线：只撤该 sid 所属 `(user, device, client_type)` 的 RT 行，同设备其他端保留；after-commit 删该 sid 会话键；下一次请求 40101                                                                                                                                                                                        |
| POST `/auth/sessions/revoke-all`                     | 全链 + `@WalnutTx()`                                                           | 全端登出；`keepCurrent=true` 保留当前会话（“退出其他设备”），返回 `{ revoked }`                                                                                                                                                                                                                                               |
| POST `/auth/mfa/verify`                              | MFAFree + LockFree + `@WalnutTx()`                                             | 首次绑定 MFA 的收尾；成功后同样轮换 RT（见 [MFA](./mfa.md)）                                                                                                                                                                                                                                                                  |
| POST `/system/user/mfa/totp/verify`                  | MFAFree + LockFree + `@WalnutTx()`                                             | 真 TOTP 码校验成功后轮换 RT                                                                                                                                                                                                                                                                                                   |
| POST `/system/user/mfa/webauthn/authenticate/verify` | MFAFree + LockFree + `@WalnutTx()`                                             | WebAuthn 断言成功后轮换 RT                                                                                                                                                                                                                                                                                                    |
| DELETE `/system/user/device/force-quit/:deviceId` 等 | 全链                                                                           | 自助踢其他设备：撤目标 `(user, device)` 全部端 RT + 清设备会话/MFA 缓存                                                                                                                                                                                                                                                       |
| PATCH `/system/device/:id/{lock,unlock,ban,unban}`   | 全链 + `system:device:*`                                                       | 封禁 = 踢下线：撤该设备上所有用户的 RT 并断 WS                                                                                                                                                                                                                                                                                |

**admin 会话管理 UI（2026-12-16 现状，CL-02；Round 2 提交补齐设备信息）**：`/me/tabs/security/tab3` 的会话弹窗已接 `GET /auth/sessions` / `DELETE /auth/sessions/:sid` / `POST /auth/sessions/revoke-all` —— 列表（当前标记、域 / 客户端、设备名 / 最后活跃时间、过期 / 绝对过期时间）、按 sid 撤销、全端撤销并支持 `keepCurrent`（保留当前会话）；legacy 行（`sid = null`）不可按 sid 撤销；visitor-only 显示只读提示并隐藏写操作；撤销当前会话或 `keepCurrent=false` 时清本地态回登录页。`deviceName` / `lastActiveAt` 已在 Round 2 本地提交（`3a3af38e` + `f465f005`）补进 DTO / OpenAPI / api-types 与 UI（未 push，`AU-07` 关闭）。

> 四个会轮换 RT 的入口：`/auth/refresh`、`/auth/mfa/verify`、`/system/user/mfa/totp/verify`、
> `/system/user/mfa/webauthn/authenticate/verify`。它们**统一**回种新 `RT_JTI` cookie，并
> 对**原生端**在响应体回传 `refreshToken`（新 jti）+ `clientType`。响应体是否回 jti 只看
> **RT 行的 `client_type`**（`shouldExposeRefreshTokenInBody`，OTP 登录同一条 helper）：
> 浏览器 / 桌面壳一律只走 cookie，即使请求自报 `x-client-type: miniapp`；自报不能再把
> HttpOnly RT 变成 body 明文（P0-C）。漏回种 / 漏回 body 会让客户端下次刷新拿旧 jti，必然 40102。

### 3.1 `AuthRefreshEntryGuard` 与 RT-01 调用者绑定 {#rt-01}

三个 MFA verify 端点另挂 `AuthRefreshEntryGuard`（guards 先于 `@WalnutTx` 拦截器执行）：

- 旧 jti 在该入口就按 refresh 同口径处理：宽限期外重放触发 reuse 撤销（40124）、绝对过期 40123、非 rotate 撤销 40102；这些写腿必须在事务外完成，事务内抛错回滚会把撤销一起吞掉。
- **RT-01（2026-12-11 安全复审）**：入口守卫不做 RT 验签（RT 不是 MFA verify 的认证因子，AT 已由全局 JWT 守卫验过），因此**必须把调用者 AT 身份一并交给入口闸**：RT 行必须归属当前 AT 的 `(userId, deviceId)`，否则 40102 且**不触发任何撤销副作用**。否则 A 的 AT + B 的旧 jti 就能撤销 B 的 RT / 会话（DoS）。
- `/auth/refresh` 自身仍走 `JwtRefreshGuard` 的 bearer 语义（RT JWT 验签），不经过这里的调用者绑定。

## 4. 流程图：刷新轮换与旧 RT 重放 {#refresh-rotation}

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
      RG->>PG: 撤该设备全部端 RT（reason=userKickOther）
      RG->>R: 删 AUTH:SESSIONS + [AuthMetrics] rt_reuse_detected
      RG-->>C: 40124 RT_REUSE_DETECTED
    else 其他撤销原因（登出/踢人/改密）
      RG-->>C: 40102
    end
  else 现役行
    RG->>TX: 验签 RT JWT（jti + sid）
    alt 请求声明 clientType 与 RT 行不一致（share_token 未放行）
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

- 旧行在轮换事务提交后永久 `revoked=true`。同一 `(user, device, clientType)` 的并发/多标签竞争在宽限期内仍按 40102 处理；宽限默认 10 秒，由 Policy Center `auth.session.runtime.reuseGraceSeconds`（0..300，preview 族：observe 仅预览不生效、enforce 应用，读失败 / 越界回落代码常量 `AUTH_RT_REUSE_GRACE_SECONDS_DEFAULT = 10` 秒；原公开 env 已移除，见 ADR 0046）通过 `AuthRefreshSharedService.resolveReuseGraceSeconds()` 消费。超过宽限期仍拿旧 jti 来换，视为 reuse detection：当前实现会撤销该设备全部端的会话、打印 `[AuthMetrics] rt_reuse_detected`、返回 40124。
- 行锁把「读校验 + 撤销 + 插入」串行化，保证同 `(user, device, client_type)` 不会出现两条未撤销行；**恰一路成功由行级撤销保证**，不依赖两个请求同时到达的时序假设。`179345` 迁移把现役行唯一索引从 `(user_id, device_id)` 改为三列，同设备可并存 web / 桌面 / 小程序 / App 会话。
- 绝对上限（`auth_refresh_token.absolute_expires_at`）在轮换中**不重置**：滑动 TTL 可以续，绝对上限到点后 refresh 返回 40123、JWT 层也会撤销会话并拒绝。默认 admin realm 7 天、app realm 30 天，按 `auth_client_policy` 可配。
- 跨端混用：请求声明的 `clientType` 与 RT 行不一致时，只有 `auth_client_policy.share_token=true` 且 realm 一致才放行；否则**无条件** 40121（K6 起不再有观察模式开关）。
- **账号域强一致**：refresh 轮换还会校验 RT 行 `(realm, client_type)` 是否被载体画像允许
  （`assertCarrierAllowsRealm`），不一致**无条件** 40121。同一判据也在
  `validateAccessPayload`（HTTP / WS 每次带 AT 的请求）执行 —— K7a 后 realm 权威是
  `sys_user.realm`，不再用 `getRealmByClientType(行 client_type)` 反推；跨域旧会话仍不能继续用旧 AT / 续 RT。
- **登录不 revive**：`generateRefreshToken` 在「无现役行」时**一律新 jti / 新行**，不再把
  历史 `revoked` 行翻回 `revoked=false`。signout / kick / 改密撤销的旧 jti 因此不可逆；
  同设备重登后，旧 `RT_JTI` cookie 再提交只会 40102。
- **日志隐私**：登录 / 轮换 / 异常路径的 info / warn 日志只出现 `digestLogIdentifier(jti)` 与
  设备键摘要；jti 是完整刷新凭据，原文不落日志（日志留存 14 天）。
- **legacy 行（`session_id = NULL`）**：refresh 轮换时回填；在回填前按 sid 精确踢人只能退化为按设备撤。legacy 行也不接受 MFA 轮换（40101，先走一次 refresh 回填）。
- **匿名心跳的已登录声明**：`POST /app/monitor/user/state` 对携带的 AT 复用
  `validateAccessPayload`（会话存在 / 绝对上限 / av），撤销后的 AT 返回 401，不再降级为匿名
  心跳继续把 `user_id` 写进监控行。

### 4.1 会话管理：列表、按 sid 踢、全端登出 {#session-management}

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
  SM->>R: after-commit 删 AUTH:SESSIONS（按 sid；legacy 行按设备）
  SM-->>C: true

  C->>SC: POST /auth/sessions/revoke-all { keepCurrent }
  SC->>SM: revokeAllSessions(userId, keepCurrent, currentSid, currentDeviceId)
  SM->>PG: 按 (device, client_type) 逐组撤 RT（keepCurrent=true 时跳过当前 sid）
  SM->>R: after-commit 删对应会话键
  SM-->>C: { revoked: number }

  Note over C,R: 被撤会话的下一次请求：JWT 查 AUTH:SESSIONS 无记录 → 40101（不等 AT 过期）
```

注意：

- 会话撤销会同时触发 socket 主动断开 —— `AuthSessionService.revokeSession` 发 `AUTH_SESSION_REVOKED`（userId / deviceId / sid 范围），`AuthzCache.bumpVersion` 发 `AUTH_AUTHZ_VERSION_BUMPED`（按 userId），`socket.service` 监听后调用 `disconnect(true)`。
  **2026-12-16 更新（R3-B1 已落地）**：事件经 Redis pub/sub 跨实例事件总线广播（`AUTH_EVENT_BUS_ENABLED=false` 可退化为纯进程内；订阅端按 `instanceId` 跳过自身并去重），socket 另有 60s `socket-reconcile` 兜底（对缺失 / 落后会话先 `FORCE_QUIT` 再断开），OAuth SSE 结果也走跨实例投递。旧的「进程内 EventEmitter / 单实例部署」表述仅适用于 B1 之前或关闭总线的退化模式。
- 列表的 `sid` 是 PG uuid 形态，`current` 由本次 AT 的 `sid` 归一化（去连字符 + 小写）比较得出。
- `keepCurrent=true` 对 legacy 行（`session_id = NULL`）只能按设备一致性保守保留：设备与本次请求一致则保留，否则撤销；当前设备残留的同设备 legacy 行也会被一起保留，直到下一次 refresh 回填。
- 按 sid 踢人时，只撤目标 sid 所属端的现役行；同设备另一端的 RT 与会话键保留。

## 5. 失败模式与撤销范围 {#errors}

| 码            | 含义               | 触发与处置                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 40101         | AT 过期/会话不存在 | JWT 验签失败、AT 过期、`AUTH:SESSIONS` 查无（登出/踢人/按 sid 撤会话后也走这里）；客户端走刷新。注意绝对上限不是 40101，而是 40123                                                                                                                                                                                                                                                                                                                                                          |
| 40102         | RT 过期/已撤销     | 行不存在、行已过期、设备不匹配、行 `session_id` 与 RT `sid` 不一致；旧 jti 在 reuse 宽限期内也按此处理                                                                                                                                                                                                                                                                                                                                                                                      |
| 40104         | 账号被禁止登录     | 用户禁用、当前角色停用、COMBINE 全角色停用                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 40109         | 重复认证           | 显式 `on_new_login=reject`（2026-12-19 起默认是 `replace`）且同 `(userId, deviceId, clientType)` 已有**未过期**现役 RT；`expired_at <= now` 的未 purge 行不再阻断登录（登录写腿会先撤销它们）。客户端 admin/miniapp/mobile-app 收到 40109 会先 best-effort signout 撤当前设备 RT，再清本地回登录并提示「已结束本设备旧会话，请重新登录」                                                                                                                                                    |
| 40120         | 授权版本落后       | 角色/状态/改密/全端登出变更后旧 AT 的 `av` 落后；强制刷新后重拉权限                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 40121         | 端/域不匹配        | AT/RT 的 `realm` / `ct` 与会话/RT 行不一致；或 RT 行 `(realm, client_type)` 不被载体画像允许（`assertCarrierAllowsRealm`；登录 / AT 校验 / refresh 三处都拦，**始终 enforce**；owner = JWT 内核 / admission policy / refresh policy）                                                                                                                                                                                                                                                       |
| 40122         | 端不被允许         | 登录入口白名单 / 载体能力不允许该 `clientType`（OPAQUE / OTP 放行四端；OAuth 仅 Web / 桌面）；或策略 `status=false` / `allowed_login_channels` 不允许 / 读失败 fail-closed（**2026-12-19 起 AT 校验 / refresh 轮换时端策略读失败也返回 40122**：先于 shareToken / 身份一致性，不写旧 RT、不建新行、不写 60s 缓存）；或 `default-deny` 下缺准入元数据（owner = RealmGuard / admission policy / JWT & refresh）。**capability-denied：只拒本次请求，保留会话，不 revoke / 不清态 / 不跳登录** |
| 40137         | 跨 realm 身份冲突  | 登录通道 / 载体静态允许域不允许账号 realm（OPAQUE / OTP 双域后仅未匹配通道 / 载体时触发；owner = `AuthPolicyService` 入口策略；不是 40121）                                                                                                                                                                                                                                                                                                                                                 |
| 40123         | 会话绝对过期       | `absolute_expires_at` 到点；滑动 TTL 仍有效也不能续，撤销该设备该端 RT + 当前 sid 会话                                                                                                                                                                                                                                                                                                                                                                                                      |
| 40124         | RT 重用            | 旧 jti 超过宽限被重放；宽限默认 10 秒（Policy Center `auth.session.runtime.reuseGraceSeconds`，observe 不生效 / enforce 应用，代码常量兜底）；撤销该设备全部端会话并打 `[AuthMetrics] rt_reuse_detected`                                                                                                                                                                                                                                                                                    |
| 40606 / 40607 | 设备锁定/封禁      | 刷新链不再 DeviceFree；封禁设备不能续 AT                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

### 5.1 登出与踢人的撤销范围 {#revocation-matrix}

| 触发                                         | RT 范围                                                              | 会话 / MFA / 授权快照                                                                                        |
| -------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `user-logout`（`POST /auth/signout`）        | 本 `(user, device, client_type)` 现役 RT                             | 当前 sid 会话键 + 本设备 MFA verified（含该设备全部 sid 的 verified 键）+ 风险结果；授权快照不清（角色未变） |
| `DELETE /auth/sessions/:sid`（本人会话）     | 该 sid 所属 `(user, device, client_type)` 现役 RT                    | 该 sid 会话键（after-commit；权限/MFA 不动）                                                                 |
| `POST /auth/sessions/revoke-all`（全端登出） | 按 `(device, client_type)` 分组撤销；`keepCurrent=true` 跳过当前 sid | 对应会话键（after-commit；权限/MFA 不动）                                                                    |
| `user-kick-other` / `admin-kick`             | 目标 `(user, device)` 全部端 RT                                      | 目标设备会话键 + MFA verified（after-commit）                                                                |
| `security-policy`（改密/清密/重置）          | 该用户全部设备 RT                                                    | 全设备会话 + 用户授权快照 + 全设备 MFA verified + 授权版本 INCR + socket 通知                                |

## 6. 测试覆盖 {#tests}

| 层         | 文件                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API        | `apps/server/apps/api/test/api/auth/auth-p1.api-spec.ts`（会话 list / revoke-all）、`auth-session.api-spec.ts`、`authz-p0.api-spec.ts`、`jwt-guard.api-spec.ts`、`refresh-rotation.api-spec.ts`（浏览器自报 miniapp 不回 body jti / signout 后重登新 jti）、`api/app/monitor/user/monitor-user.api-spec.ts`（撤销后心跳 401）、`api/platform/guard-matrix.api-spec.ts`                                                                                                                                                                                                                                     |
| 集成（PG） | `apps/server/apps/api/test/integration/auth/auth.refresh-token.pg.int-spec.ts`、`auth.login-chain.pg.int-spec.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 纯单测     | `apps/server/libs/auth/src/modules/refresh/shared/__tests__/refresh.reuse.spec.ts`（跨端 / 跨域一律 40121）、`refresh.shared.service.spec.ts`（登录不 revive + 日志摘要）、`apps/server/libs/auth/src/modules/session/__tests__/session-management.service.spec.ts`、`session.service.spec.ts`、`apps/server/libs/auth/src/modules/jwt/__tests__/jwt-access.strategy.spec.ts`（身份一致性始终 40121）、`apps/server/libs/auth/src/modules/shared/__tests__/shared.service.spec.ts`（跨 realm 登录 40121 + 日志不含 jti 原文）、`apps/server/libs/auth/src/modules/client/__tests__/client-context.spec.ts` |
| 架构漂移   | `apps/server/apps/api/test/architecture/guard-order.drift.spec.ts`（全局 Guard 顺序）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 新增回归   | `apps/server/apps/api/test/api/auth/auth.expiry-and-races.api-spec.ts`（并发 refresh / revoke-all / 按 sid 踢竞态）、`apps/admin/src/views/me/tabs/security/tab3/__tests__/session-model.test.ts`（会话 UI 只读 / keepCurrent / legacy 行）                                                                                                                                                                                                                                                                                                                                                                |

## 7. 关联 ADR 与计划 {#related}

- [认证全链](../modules/auth.md) §3 —— revoke-and-insert、会话一致性、signout 三清。
- [后端多端认证与权限升级计划](../../plans/auth-multi-client-upgrade-plan.md) —— P1-4（RT 多通道）、P1-5（会话管理 API）、P1-6（绝对上限与重用检测）已落地；P1-7 的端级档位已覆盖四端（K7c 起 `(admin, miniapp)` / `(admin, mobile-app)` 策略行启用）。
- **扫码确认的会话边界（2026-12-16 已实现）**：`/auth/qr/scan` / `confirm` 接受双域会话，`admin-web` /
  `admin-desktop` / `miniapp` / `mobile-app` 都可作为确认端；按票快照 `targetRealm` / `allowedRealms`
  与 `QR_CONFIRM_MATRIX` 严格同域（admin 会话确认 admin 票、app 会话确认 app 票、中立票按账号 realm；
  跨域 `40054`，旧 v1 票 fail-safe admin-only）。确认端用自己的 AT，永远不持有 Web 发起端的 AT / RT；
  `ticket` / `status` / `cancel` / `exchange` 仍只允许 Web 载体；exchange 预检 `40109` 双域，审计
  `sys_log_auth(type='qrcode')` 写实际账号 realm。
- **原生端档位现状（2026-12-16 最终 + 新波次）**：Sign / MFA / Device / Risk 已走统一 `getWalnutAdminDeviceId`
  helper（cookie 优先、非浏览器支持 `x-device-id`）；CAP / Lock 已由 Round 2 本地提交 `5bb3cba5`
  改走 `resolveGuardDeviceId`；标准 CAP 覆盖四端（`admin-desktop` / `mobile-app` `capSolver='cap-js'`，
  `miniapp` `capSolver='cap-wx'` 经 WXWebAssembly 适配），`CapGuard` cookie 优先 + `X-Cap-Token`
  header 回落已实现；miniapp CAP 等价例外与 2027-12-31 门禁移除（例外登记表为空）。统一 OPAQUE 双域
  覆盖四端（admin-web / desktop / mobile-app / miniapp；**仅 `opaque-v1` 可读**，旧
  `/auth/app/password/*` 与非 `opaque-v1` 登录已移除 / `resetRequired`）；miniapp 密码登录 / 设置 /
  修改 UI 已落地，不再 OTP-only。管理员在 `miniapp` / `mobile-app` 走 OTP + MFA 获得 admin realm
  会话（K7c）；`admin-mobile` 已完全移除，不再签发。微信 `/auth/wechat/*` 代码存在但
  `app.auth.wechat.authEnable=0` 默认关闭，属 legacy；当前登录方式不含微信。`AUTH:PERMISSIONS` /
  `AUTH:USER:LIVE` 不再是现役键。Policy Center v1 后端 + Admin UI 与 `app_setting` 迁移已落地，
  2026-12-16 运行期波次补齐 observe / enforce 语义（`auth.client-policy` 等安全族 enforce-only；
  `auth.session.runtime` 等五个 preview 族 observe 仅预览、enforce 应用；运行期门面 / 有界指标 /
  去重日志见 [认证全链](../modules/auth.md) §3.6.11）；`/system/policy-center` 五 tab / FamilyEditor /
  diff / 回滚 / 模式 / 例外 / simulate 已可用；env 治理移除 `AUTH_RT_REUSE_GRACE_SECONDS` /
  `AUTH_DEVICE_TRUST_DAYS` / `AUTH_CLIENT_*` / 默认 TTL / event-bus 调参 / 通道 / 实例身份等公开 env
  （改为 Policy Center preview 族 / 代码常量 / 派生值，见 ADR 0046）。miniapp iOS / Android 真机
  （DevTools 闭环已过）、真机 mobile CAP / OPAQUE 与旧行宽限期清理仍未验证 / 未执行。
