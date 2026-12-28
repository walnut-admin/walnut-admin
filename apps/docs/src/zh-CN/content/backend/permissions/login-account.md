---
docType: reference
owner: auth
stability: iterating
stabilityReason: 登录与账号随多端认证演进，页内含轮次与日期注记，待收口后转稳定
---

# 登录与账号

> **定位**：说明「一个主体如何证明自己是某个账号」的几条登录通道，以及账号、身份、OAuth 绑定在本地数据模型里的落点。
> **读者**：排查登录失败、接入新登录方式、或需要理解 OPAQUE/OTP/OAuth 差异的开发者。
> **权威边界**：端点的完整请求/响应形态与逐条守卫以 [认证全链](../modules/auth.md) §2/§5 为准；本页按安全域组织并补登录到签发令牌的流程图。
>
> **当前事实（2026-12-27 最终模型）**：统一 OPAQUE 覆盖四端（`admin-web` / `admin-desktop` / `mobile-app` /
> `miniapp`），登录标识全局唯一；旧应用端 Argon2id 与任何非 `opaque-v1` 格式已硬切（不转换 / 不双写 / 不读取），
> `GET /auth/opaque/user/status` 返回 `{set,usable,resetRequired}`，经 OTP 重置 / 注册覆盖为 `opaque-v1`。
> 公共自助注册（OTP / OAuth / 微信自动建号）只授予最低权限角色 `app-user`，管理端创建用户按
> `app.functional.role.defaultRole`；登录入口不再有按账号分类的静态允许域。MFA 义务由有效角色
> `require_mfa` 与端策略 `requireMfa` 取并集决定；登录标识全局唯一，40136 / 40137 已退役。
> 证据与决策见 [ADR 0043](../../adr/0043-auth-capability-matrix-and-unified-opaque.md)、
> [ADR 0059](../../adr/0059-unified-account-role-permission-and-multiclient-access.md) 与
> [ADR 0060](../../adr/0060-unified-permission-model-migration-boundaries.md)；实现细节以代码与迁移为准。

## 1. 职责 {#responsibility}

登录与账号负责四件事：

1. **识别账号**：按用户名、邮箱/手机号、第三方 provider 的用户标识定位 `sys_user`。
2. **证明身份**：统一 OPAQUE 口令、OTP 验证码、Google FedCM、Gitee/GitHub 授权码；旧 app 账号密码已硬切移除。
3. **建立账号关联**：首次 OTP 登录可自动注册；OAuth 首次登录可自动建号并写 `sys_user_identity` / `sys_user_oauth`。
4. **交给令牌层**：所有通道最终调用同一个 `AuthSharedService.generateAuthTokens`，由 [Token 与会话](./token-session.md) 负责 AT/RT、会话与设备绑定。

账号不负责：全局守卫（见 [设备与请求安全](./request-security.md)）、MFA 绑定（见 [MFA](./mfa.md)）、授权计算（见 [授权](./authorization.md)）。

## 2. 关键表与缓存键 {#tables-and-cache}

| 类型 | 名称                                                                                                   | 作用                                                                                                                                                                                                                             |
| ---- | ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 表   | `sys_user`                                                                                             | 账号主行：`user_name`、`status`、`mfa_setup`、`role_mode`、`current_role_id`、`dept_id`                                                                                                                                          |
| 表   | `sys_user_identity`                                                                                    | 身份标识：`type`（`password` / `emailAddress` / `phoneNumber` 等）× `purpose`（`login` / `security` 等）；OPAQUE 的 registration record 在这里                                                                                   |
| 表   | `sys_user_oauth`                                                                                       | 第三方 provider 绑定（Gitee / GitHub 等）                                                                                                                                                                                        |
| 表   | `sys_user_device`                                                                                      | 账号 × 设备绑定与 `trusted` 标记（登录成功时写入）                                                                                                                                                                               |
| 表   | `auth_refresh_token`                                                                                   | 登录成功后写入的 RT 行，含 `client_type` / `absolute_expires_at`（详见 [Token 与会话](./token-session.md)）                                                                                                                      |
| 表   | `sys_log_auth`                                                                                         | 登录成功/失败审计，含 `client_type` 端维度（详见 [审计与指标](./audit-metrics.md)）                                                                                                                                              |
| 缓存 | `AUTH:OPAQUE_STATE:<userName>:<deviceId>:SERVER_STATE`                                                 | OPAQUE `login/start` 的服务端状态，TTL 30 秒（`scope=unlock` / `reauth` 追加 `:UNLOCK` / `:REAUTH`）                                                                                                                             |
| 缓存 | `AUTH:OPAQUE_STATE:<userName>:<deviceId>:SESSION_KEY`                                                  | OPAQUE `login/finish` 派生的会话密钥，30 秒内交给令牌层                                                                                                                                                                          |
| 缓存 | `AUTH:OAUTH_STATE:<nonce>`                                                                             | OAuth `state` 一次性 nonce 与发起设备，TTL 10 分钟                                                                                                                                                                               |
| 缓存 | `AUTH:VERIFY_CODE:visitor:<purpose>:<identifier>` / `AUTH:VERIFY_CODE:<userId>:<purpose>:<identifier>` | OTP 验证码；匿名登录用 `visitor`，登录态自助用 `userId`；purpose 含 `login` / `reauth` / `password-reset` / `identity:<purpose>`；失败计数在 `AUTH:VERIFY_CODE:ATTEMPT:...`，阿里云 BizId 在 `AUTH:VERIFY_CODE:ALIYUN:BIZID:...` |
| 缓存 | `AUTH:REAUTH_TICKET:<userId>:<deviceId>:<sid>:<sha256>`                                                | P1-9 再认证票据（300s，只存 SHA-256；`sid` 绑定当前会话，start 验、change-password/register finish 原子消费）                                                                                                                    |
| 缓存 | `AUTH:PASSWORD_RESET:<sha256>`                                                                         | P1-9 忘记口令重置票据（600s，只存 SHA-256；值含 userId/userName/identifier/type，finish GETDEL 消费）；另用 `AUTH:PASSWORD_RESET:INDEX:<userId>` 保证每用户只留一枚有效票                                                        |
| 缓存 | `AUTH:SESSIONS:<userId>:<deviceId>:<sessionId>`                                                        | 登录会话键（只存 `SHA-256(sessionKey)`），由令牌层写入                                                                                                                                                                           |
| 缓存 | `AUTH:USER:VERSION:<userId>` / `AUTH:USER:AUTHZ:<userId>:<av>`                                         | 授权版本与用户级授权快照，登录时初始化                                                                                                                                                                                           |
| 缓存 | `SYSTEM:DEVICE:<deviceId>`                                                                             | 设备行缓存；登录前必须先完成设备登记                                                                                                                                                                                             |

> **登录没有账号分类入参，也没有对应的 token / 会话字段**。服务端只接受 `clientType`（header `x-client-type` → body `clientType` → query → 默认 `admin-web`）；账号与登录标识全局唯一，登录成功后由角色权限、端能力与端策略决定可用功能。登录入口只校验端与通道：四端均可用 OPAQUE 与 OTP；OAuth 仅 Web / 桌面；微信仅小程序（legacy，默认关闭）。运行时按 `clientType` 单维读取策略行，`status` / `allowedLoginChannels` 只能收窄，读失败 fail-closed（40122）；token / 会话 / RT 行 / 端点声明之间的不一致是 **40121**。公共自助注册（OTP / OAuth / 微信自动建号）默认授予最低权限角色 `app-user`（`newUserSignup=1`），公共入口不创建管理账号；identity 存在但 user 缺失 → 50001。需要 MFA 的账号在完成 TOTP / WebAuthn 验证前，业务端点返回 **40115**（有效角色任一 `require_mfa=true` 或端策略 `requireMfa=true`）；MFA 完成后轮换 AT/RT。`admin-mobile` 不是合法 `clientType`。

## 3. 接口清单 {#endpoints}

统一响应壳 HTTP 200 + `body.code`。「守卫要点」只写与默认全链不同的部分，未列出的全局守卫照常执行；完整请求/响应见 [认证全链](../modules/auth.md) §5。

### 3.1 口令、验证码与第三方登录 {#login-channels}

| 方法 / 路径                               | 守卫要点                                                                                                                                                   | 说明                                                                                                                                                                                                              |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST `/auth/opaque/login/start`           | JwtFree + Functional(`app.auth.opaque.authEnable`) + 签名 + 入口白名单（`admin-web` / `admin-desktop` / `mobile-app` / `miniapp`）                         | `{ identifier, identifierType?, start }` → `{ start, identifier }`；userName / 已验证邮箱 / 已验证手机号解析到账号并返回 canonical userName；未传 identifierType 自动识别；服务端状态 30 秒                       |
| POST `/auth/opaque/login/finish`          | JwtFree + Functional + `AuthOpaqueUserGuard` + 入口白名单（`admin-web` / `admin-desktop` / `mobile-app` / `miniapp`）                                      | `{ userName, finish }` → 校验 finish、入口策略（40122）、签发 AT/RT；旧 `/auth/opaque/user/login/*` 为 admin-web / desktop 兼容别名                                                                               |
| POST `/auth/opaque/login/client-error`    | JwtFree + 入口白名单（`admin-web` / `admin-desktop` / `mobile-app` / `miniapp`）                                                                           | 记失败登录并恒抛 40103；旧 `/auth/opaque/user/login/client-error` 兼容别名                                                                                                                                        |
| POST `/auth/password/strength/check`      | 公开只读（SignFree / CapFree / DeviceFree）                                                                                                                | `{ prefix }`（5 位 SHA-1 hex）→ `{ prefix, entries: [{suffix,count}] }`；本地弱口令语料 + 可选远端 HIBP range（1.8s 超时 / TTL 缓存 / fail-open）；不落库 / 不记前缀                                              |
| GET `/auth/capabilities`                  | 公开只读（SignFree / CapFree / DeviceFree）                                                                                                                | 载体能力 + 通道可用性（otp / opaque / qr / oauth / wechat）+ 注册策略摘要；旧 `/auth/app/capabilities` 保留且 `password=false`                                                                                    |
| POST `/auth/otp/send`                     | JwtFree + 签名 + Functional(`authEnable`) + `OtpSendFunctionalGuard(setting.sendEnable)` + 动态限流                                                        | 发送邮箱/短信验证码；验证码不进日志                                                                                                                                                                               |
| POST `/auth/otp/verify`                   | JwtFree + 签名 + Functional(`authEnable`) + `OtpGuard` + 认证日志 + `@WalnutTx()` + 入口白名单（`admin-web` / `admin-desktop` / `miniapp` / `mobile-app`） | 解析 `clientType`；入口白名单外 40122；已有身份则登录，否则按 `newUserSignup` 自动注册（公共自助默认授予 `app-user`）                                                                                             |
| POST `/auth/google`                       | JwtFree + SignFree + Functional(`app.auth.google.authEnable`) + `AuthGoogleGuard` + 入口白名单（仅 `admin-web` / `admin-desktop`）+ `@WalnutTx()`          | FedCM `credential`；迁移安全键恒 fail-closed（缓存缺键 / 坏形状 / 部分对象 / `authEnable != 1` 均 50301，2026-12-17 复审修复）；解析 `clientType` 并传给 `generateAuthTokens`；同邮箱复用并写 identity/oauth 绑定 |
| GET `/auth/oauth/{gitee,github}/url`      | JwtFree + Functional + 签名 + 入口白名单（仅 `admin-web` / `admin-desktop`）                                                                               | 返回带签名 `state` 的授权 URL；`state` 绑定发起设备；非法声明 40099、其他端 40122                                                                                                                                 |
| GET `/auth/oauth/{gitee,github}/callback` | JwtFree + SignFree + Functional + `OAuth{Gitee,GitHub}Guard` + `@WalnutTx()` + 认证日志                                                                    | 端白名单先于 state 消费/换码；再验 `state`（签名/一次性/设备一致）换 `code`；成功后按入口 `clientType` 签发并 SSE 投递令牌                                                                                        |
| GET `/auth/oauth/{gitee,github}/sse/:fp`  | JwtFree + SignFree；其余全局守卫生效                                                                                                                       | SSE 长连接；频道键由服务端签名的 `DEVICE_ID` 推导，`:fp` 不参与                                                                                                                                                   |

> 上述登录入口（OPAQUE / OTP / Google / Gitee / GitHub）都解析 `clientType`：OPAQUE 与 OTP 对四端开放；Google / Gitee / GitHub 只允许 `admin-web` / `admin-desktop`；非法值 40099，不在允许端时 40122。声明会随 `generateAuthTokens` 写入 AT `ct` / RT 行 / 会话记录。任何账号均可在任一端登录，是否需要 MFA 由有效角色与端策略决定；`miniapp` / `mobile-app` 不按账号分类限制入口。逐入口的声明方式、白名单与 RT 交付形态见 [数据库与接口变更 §3.1](./database-and-api-changes.md#login-entry-matrix)。
>
> **legacy 微信入口**：`/auth/wechat/{login,phone,bind,unbind,phone/change,status}` 由 `WechatController` 注册，只允许 `miniapp`，且 `app.auth.wechat.authEnable=0` 默认关闭（50301）。这是历史 Batch A（迁移 179349）的微信小程序登录/绑定；2026-12-12 方向变更后不再依赖微信外部登录，它不是当前支持的登录方式。普通账号当前以手机/邮箱 OTP + 统一 OPAQUE 登录（`miniapp` 已支持统一 OPAQUE 与标准 CAP，旧应用端密码已移除）。

### 3.2 账号维护与口令管理 {#account-password}

| 方法 / 路径                                      | 守卫要点                                                                              | 权限点/说明                                                                                                                                    |
| ------------------------------------------------ | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| GET `/auth/opaque/user/status`                   | JWT + 入口白名单（`admin-web` / `admin-desktop` / `mobile-app` / `miniapp`）+ MFAFree | 返回 `{ set, usable, resetRequired }`；非 `opaque-v1`（缺失 metadata / 旧 `app-password-v1` / 未知格式）/ 停用 / 未验证 → `resetRequired=true` |
| POST `/auth/opaque/user/register/start`          | JWT 生效（无 Free）+ reauth ticket（新增写入 `opaque-v1`）                            | 已登录用户补挂口令；P1-9 起必须带 `reauthToken`（旧口令或 OTP 证明）；多端自助                                                                 |
| POST `/auth/opaque/user/register/finish`         | JWT 生效 + `@WalnutTx()` + 票消费                                                     | 按 `userId` upsert password identity（`opaque-v1`）；成功后**全端下线** + 授权版本 INCR                                                        |
| POST `/auth/opaque/user/change-password/start`   | Functional(`app.auth.opaque`, `change`) + reauth ticket                               | 无权限点；多端自助（任意账号，仅当前 `userId`）                                                                                                |
| POST `/auth/opaque/user/change-password/finish`  | Functional + `@WalnutTx()` + 操作日志 + 票消费                                        | 无权限点；同上（改密后全设备撤 RT + 授权版本 INCR）                                                                                            |
| POST `/auth/opaque/user/reauth/start`            | JWT + `@WalnutTx()`                                                                   | 旧口令 OPAQUE 交换第一腿（`scope=reauth`，不签发 token）                                                                                       |
| POST `/auth/opaque/user/reauth/finish`           | JWT + `@WalnutTx()`                                                                   | 验证旧口令 → 一次性 `{ reauthToken, expiresIn }`（300s）                                                                                       |
| POST `/auth/opaque/user/reauth/otp/send`         | JWT + OTP `sendEnable` + 动态限流                                                     | 向本人已验证登录身份发码（purpose=`reauth`；含 legacy 行重置路径）                                                                             |
| POST `/auth/opaque/user/reauth/otp/verify`       | JWT + OTP 动态限流                                                                    | 验码 → `{ reauthToken, expiresIn }`                                                                                                            |
| POST `/auth/opaque/user/password/forget/send`    | JwtFree + Functional(`forget`) + OTP send 开关 + 限流                                 | 忘记口令发码；账号不存在/停用**静默 no-op**（不可枚举）；四端可用                                                                              |
| POST `/auth/opaque/user/password/forget/start`   | JwtFree + Functional(`forget`)                                                        | 验码 → `{ start, resetToken, userName, expiresIn }`（resetToken 600s）                                                                         |
| POST `/auth/opaque/user/password/forget/finish`  | JwtFree + Functional(`forget`) + `@WalnutTx()`                                        | 写新口令（`opaque-v1`，覆盖 legacy 行）+ 全端下线 + authzVersion INCR（resetToken 一次性）                                                     |
| POST `/auth/opaque/admin/password/update/start`  | 全链                                                                                  | `system:user:pass:update`                                                                                                                      |
| POST `/auth/opaque/admin/password/update/finish` | `@WalnutTx()` + 操作日志                                                              | 同上；目标用户全设备下线 + 授权版本 INCR                                                                                                       |
| POST `/auth/opaque/admin/password/clear`         | `@WalnutTx()` + 操作日志                                                              | `system:user:pass:clear`；删 password identity 并触发 `security-policy` 全端下线                                                               |

> 当前默认开启的新用户注册匿名 HTTP 通道是 OTP（微信链默认关闭：`app.auth.wechat.authEnable=0`、`newUserSignup` 仍为 1，不算当前能力）；OPAQUE register 的语义是「已登录用户补挂口令」。这条边界在 [认证全链](../modules/auth.md) §6 的 P1-14 有完整说明。P1-9 起 register/change-password 的各端点都要求一次性再认证 ticket；忘记口令走匿名 `password/forget/{send,start,finish}`（OTP → OPAQUE 重置）。
>
> **2026-12-16 已实现（ADR 0043，P2 / P3 + miniapp 波次）**：统一 OPAQUE 登录 `POST /auth/opaque/login/{start,finish,client-error}`
> 支持 userName / 已验证邮箱 / 已验证手机号（服务端解析到账号后返回 canonical `userName`；登录标识全局唯一；
> 未传 `identifierType` 自动识别）；旧 `/auth/opaque/user/login/*` 保留 admin-web / desktop
> 兼容别名；新写入 / 注册记录格式为 `opaque-v1`，**仅 `opaque-v1` 可按 OPAQUE 读取**（缺失 metadata /
> 旧 `app-password-v1` / 未知格式一律不被读取，统一 40103 等时假计算，`GET /auth/opaque/user/status`
> 返回 `resetRequired=true`，经 OTP 登录后首设或「忘记口令」重置并覆盖为 `opaque-v1`）；
> 忘记口令 / 首设 / 改密多端开放；`/auth/app/password/*` 模块 / 路由 / `app.auth.password` 设置 /
> `@node-rs/argon2` 已移除，旧身份行保留为惰性残留（宽限期后清理为运营动作，尚未执行）；旧格式识别
> 分支已删除，历史迁移 / 审计保留；`app.auth.opaque` 为全局开关，`(clientType)` 收窄走策略
> `allowed_login_channels`；**miniapp 经 WXWebAssembly 适配具备 `opaqueClient:true`，已接入统一
> OPAQUE / 密码登录 / 设置 / 修改 UI**（与原 CAP 等价门禁一并全量上线）；口令强度检查走
> `POST /auth/password/strength/check`（客户端只发 SHA-1 前缀，检查器故障 fail-open）。

## 4. 流程图：登录到 AT/RT 签发 {#login-flow}

下图表达各登录通道汇聚到统一令牌装配点的共同路径；端上下文由 `clientType` 表达，账号与权限模型全局统一，不再携带或比较账号分类。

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
      Note over CH: OTP 新用户且 newUserSignup=0 → 40108<br/>开关打开时公共自助建号并授予 app-user
      alt 身份不匹配或未绑定
        CH-->>C: 40103（OPAQUE/OTP）或 40107（OAuth）
      else 身份有效
        CH->>A: generateAuthTokens(..., clientContext)
        A->>CP: resolve(clientType)（DB 优先，60s 缓存）
        CP-->>A: policy（TTL / 并发 / on_new_login / require_* / require_mfa）
        A->>A: applyNewLoginPolicy（reject/replace/allow）
        alt policy=reject 且同 (user, device, clientType) 已有现役 RT
          A-->>C: 40109 DUPLICATE_AUTH
        else 允许签发
          A->>R: AUTH:SESSIONS 写 clientType / absoluteExpiresAt
          A->>R: 读 AUTH:USER:VERSION，写 AUTH:USER:AUTHZ:<userId>:<av>
          A->>P: INSERT auth_refresh_token（client_type / absolute_expires_at）
          A->>P: bind sys_user_device
          A-->>C: AT（ct + sid + av）
          alt 浏览器 / 桌面壳
            A-->>C: RT_JTI cookie（HttpOnly）
          else 小程序 / 原生 App
            A-->>C: 响应体 refreshToken（jti），端侧安全存储
          end
        end
      end
    end
  end
```

关键点：

- **登录前必须先有设备**：`POST /system/device/initial` 下发服务端签发的设备 id；浏览器/桌面壳读签名 `DEVICE_ID` cookie，非浏览器端读 `x-device-id` header；缺失或形态非法时 Device Guard 直接 40605，登录端点也不例外（详见 [设备与请求安全](./request-security.md)）。
- **OPAQUE 的服务器状态只活 30 秒**：`login/start` 与 `login/finish` 之间必须完成端侧计算；失败即 40103，状态不可复用。
- **OPAQUE 与 OTP 四端可用**：四端均具备 `opaqueClient`；任何账号均可在任一端登录，端策略 `status` / `allowedLoginChannels` 只能收窄（40122）。登录标识全局唯一，统一 OPAQUE 与 OTP 不再按账号分类拒绝入口。
- **MFA 由角色与端策略决定**：有效角色集合中任一启用角色 `require_mfa=true`，或端策略 `requireMfa=true`，未完成 TOTP / 备用码 / WebAuthn 证明前业务端点返回 **40115**；完成 MFA 后轮换 AT/RT。`@NativePreAuth` 表达原生未登录预认证。验证码一次性（邮箱原子 get-and-delete + 失败计数；短信由阿里云一次性校验）。
- **公共自助注册**：OTP 首次登录且 `newUserSignup=1` 时建号并授予最低权限角色 `app-user`（SELF、零菜单）；`newUserSignup=0` 时新用户建号分支抛 40108，不产生用户行；identity 存在但 user 缺失 → **50001**（数据完整性）。OAuth / 微信自动建号同样授予 `app-user`；公共入口不创建管理账号，管理端创建按 `app.functional.role.defaultRole`，保护校验使用 `is_protected` / `is_super`。
- **OAuth 的 `state` 是签名 + 一次性 nonce + 设备绑定**：篡改、重放、跨设备都受控 40000，不进入外部 token 交换。OAuth / Google 入口同时解析 `clientType`（非法 40099、不在允许端 40122），并把入口上下文传给 `generateAuthTokens`（AT `ct` / RT 行 / 会话同源）。
- **Google 不再依赖 `defaultClosed`（P1-10；2026-12-17 复审收紧）**：`app.auth.*` 等迁移安全键整体 fail-closed —— 缓存缺键、坏 JSON、部分对象（如只有 `{"authEnable":1}`）、字段非法或 `authEnable != 1` 均 50301；通用前端 functional 键仍保持缺省放行。登录按「已绑定 sub → 同邮箱复用并补绑 → 按 `newUserSignup` 建号」解析；id_token 走远程 JWKS 且强制 `email_verified === true`。
- **忘记口令是「重置」不是「登录」**：匿名 OTP 通过后只换取一次性 resetToken（600s），不签发 AT/RT；finish 写新口令后 `security-policy` 全端下线。账号不存在/停用时 send 静默 no-op，避免匿名端点变成账号枚举器。

## 5. 失败模式与错误码 {#errors}

| 码            | 含义                          | 常见触发                                                                                                                                                                                                                     |
| ------------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 40103         | 用户名或密码错误 / 登录链失败 | OPAQUE 用户不存在、未设置口令、非 `opaque-v1` 行（缺失 metadata / 旧 `app-password-v1` / 未知格式，不按 OPAQUE 读取，等时假计算）、`finish` 校验失败、`client-error` 上报（端点恒抛 40103）；状态查询为 `resetRequired`      |
| 40107         | OAuth 认证失败                | Google id_token 签名/issuer/audience/`email_verified` 校验失败（当前生产抛出点只有 Google strategy）                                                                                                                         |
| 40108         | 系统已禁止注册                | 新用户建号分支对应通道 `newUserSignup` 关闭；OTP identity 存在但用户不存在；Google 同邮箱身份未验证/停用、绑定行或身份指向的用户不存在；公共自助入口并非一律拒绝注册                                                         |
| 40109         | 重复认证                      | 显式 `on_new_login=reject`（2026-12-19 起默认 `replace`：同端新设备登录替换旧设备）且同 `(userId, deviceId, clientType)` 已有未撤销 RT；先登出或换设备                                                                       |
| 50301         | 端点不可用                    | functional 开关显式关闭（`authEnable` / `sendEnable` / OPAQUE 子开关）；或迁移安全键缓存缺键 / 坏形状 / 部分对象（fail-closed，2026-12-17 复审修复）                                                                         |
| 40000         | 参数/业务错误                 | OAuth `state` 缺失、验签失败、重放、跨设备；OTP 错码（`business.auth.verifyCodeError`）、`type` 非法；受控参数错误                                                                                                           |
| 50000         | 未预期错误                    | Gitee/GitHub 授权码换 token 失败：passport 原样抛错，当前未包装成 40000                                                                                                                                                      |
| 40605         | 设备不可接受                  | 登录前没有合法 `DEVICE_ID` cookie / `x-device-id` header                                                                                                                                                                     |
| 40667         | 风控不可用                    | 凭据面 fail-close 清单中的登录/刷新/握手端点无法完成风险评估                                                                                                                                                                 |
| 40120         | 授权版本落后                  | 登录签发 AT 期间角色/状态变更；`generateAuthTokens` 会删刚建会话并拒绝                                                                                                                                                       |
| 40121         | 端不匹配                      | token 的 `ct` / 会话 / RT 行 / 端点声明不一致（K6 起无条件拒绝）；不再比较账号维度                                                                                                                                           |
| 40122         | 端 / 访问声明或策略不允许     | 登录入口白名单不允许该 `clientType`（Google / Gitee / GitHub 仅 `admin-web` / `admin-desktop`；OPAQUE / OTP 放行四端）；访问声明 / `@RequireClientType` 不满足；端策略 `status=false` / `allowedLoginChannels` 收窄 / 读失败 |
| 40114 / 40115 | MFA 需要配置 / 需要证明       | 有效角色 `require_mfa=true` 或端策略 `requireMfa=true` 时未绑定 / 未完成证明；读取失败按 fail-closed 处理                                                                                                                    |
| 40136 / 40137 | 已退役                        | 不再有按账号分类的身份冲突码；统一账号模型下登录标识全局唯一，相关枚举、映射与表现已移除                                                                                                                                     |

## 6. 测试覆盖 {#tests}

| 层         | 文件                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| API        | `apps/server/apps/api/test/api/auth/auth-p1.api-spec.ts`、`auth-session.api-spec.ts`、`authz-p0.api-spec.ts`、`jwt-guard.api-spec.ts`、`api/auth/opaque/opaque-admin.api-spec.ts`、`api/auth/opaque/password-forget.api-spec.ts`、`api/auth/opaque/unified-opaque.api-spec.ts`（统一登录 / legacy 硬切 / 口令强度 / 旧路由 404 / 能力端点）、`api/auth/otp/otp.api-spec.ts`、`api/auth/qr/qr-login.api-spec.ts`、`api/auth/qr/qr-q3.api-spec.ts`、`api/auth/oauth/external-oauth.api-spec.ts`                                                          |
| 集成（PG） | `apps/server/apps/api/test/integration/auth/auth.login-chain.pg.int-spec.ts`（含 Google 同邮箱复用 / 重复登录 / 注册关闭）、`user.identity.oauth.pg.int-spec.ts`、统一 OPAQUE / 策略 / QR 相关 PG/Redis 定向规格                                                                                                                                                                                                                                                                                                                                       |
| 纯单测     | `apps/server/libs/auth/src/modules/client/__tests__/client-context.spec.ts`、`client-policy.service.spec.ts`、`modules/admission/__tests__/auth-policy.resolver.spec.ts`、`modules/password/__tests__/auth-password.service.spec.ts`、`modules/password-strength/__tests__/password-strength.service.spec.ts`、`modules/opaque/user/__tests__/opaque.login.service.spec.ts`、`modules/opaque/core/__tests__/opaque.core.service.spec.ts`、`modules/otp/shared/__tests__/otp.shared.service.spec.ts`、`modules/shared/__tests__/shared.service.spec.ts` |
| 守卫       | `apps/server/libs/guards/src/guards/__tests__/functional.guard.spec.ts`、`cap.guard.spec.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 接口测绘   | `apps/server/apps/api/test/api/ENDPOINTS.md` §2（auth）与 §4（external OAuth）                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

## 7. 关联 ADR 与计划 {#related}

- [ADR 0039：多端客户端选型](../../adr/0039-multi-end-client-selection.md) —— 桌面端 UA 白名单与端形态。
- [后端多端认证与权限升级计划](../../plans/auth-multi-client-upgrade-plan.md) —— P1-2（clientType）、P1-3（client policy）、P1-4（RT 多通道）、P1-7（端级 guard 档位）、P1-9（OPAQUE/OTP 收口）、P1-10（Google 补全）已落地；最终全局账号—角色—权限与多端准入见 [ADR 0059](../../adr/0059-unified-account-role-permission-and-multiclient-access.md) 与 [ADR 0060](../../adr/0060-unified-permission-model-migration-boundaries.md)。历史计划：[Auth 能力矩阵统一计划](../../plans/auth-capability-unification-plan.md) §12、[App 登录计划](../../plans/auth-app-otp-login-plan.md)（B4 已被硬切取代）、[账号定权限模型（K7）计划](../../plans/auth-account-authority-plan.md)。
- [认证全链](../modules/auth.md) —— 端点细节、已知缺陷编号与逐条守卫。
- [OPAQUE 认证](../../shared/opaque.md) —— 协议侧的两段握手。
- **登录方向（2026-12-12）**：不再依赖微信外部登录；`/auth/wechat/*` 与微信代码是 **legacy / 默认关闭**（`app.auth.wechat.authEnable=0`，历史 Batch A，迁移 179349），不是当前登录方式，也不是「未接线」。app 默认角色 `app-user` 已随 179349 落地；admin 浏览器 AT 内存化与小程序端侧存储欠账仍按 [Token 与会话](./token-session.md) 的口径处理。
