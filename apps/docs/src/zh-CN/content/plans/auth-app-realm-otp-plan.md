# App realm 登录：账号密码 + 手机/邮箱验证码（2026-12）

> **状态：B2 / B3 / B4 已完成（自动化；真机 / runtime 证据待补）· B5 未开始**（2026-12-13 更新；
> 原计划 2026-12-12）。本文只写现状、决策、接口、数据流、错误码、测试矩阵、批次与风险；
> 不改业务代码、不 commit、不 push。**实施记录**：B2 后端 OTP app realm、B3 小程序登录 UI、
> B4 app 账号密码均已落地并通过自动化验收；真机 / runtime 人工证据仍待补。下文 §0.3 与 §1
> 是**立项时基线**（当时 OTP 白名单尚未含 `miniapp`），现状以代码、
> [登录与账号域](../backend/permissions/login-account.md) 与 [Auth 路线图](../roadmap/auth.md) 为准。
>
> **2026-12-12 评审修订（已随批次落地）**：补齐原生端预认证通道（Risk / CAP / Sign）、
> 40137 的五层同步成本、`dailyLimit` 的类型/默认值/读取面、admin 与 app 标识规范化的 hash 分叉、
> password identity 的 `select:false` / 非唯一约束、reauth ticket 的现有 operation/错误码/purpose、
> OTP send 审计、风险分级与 OpenAPI/i18n 的落地文件面。
>
> **2026-12-12 复验补充（已随批次落地）**：
> **P0** CAP 预认证 native 策略（§4.7.1）——`CapFreeNative` 只加在登录端点不够，登录后的
> miniapp 请求仍会 40117；推荐全局 `CapGuard` 对「声明 native + `authDeviceVerified`」跳过，
> 并明确匿名自报的残余风险。**P1** B4 自助端点的 `permission-coverage.registry` 豁免、
> reauth OTP 的 functional guard/throttle、`APP_CAPABILITIES` 常量提前到 B2。**P2** `dailyLimit`
> 的 const/cache 文件、`otp-abuse` provider 注册、normalize 40099 表达、password `valueHash`
> 冲突与 OPAQUE 行覆盖保护、`RealmGuard` 覆盖 JwtFree 登录入口、测试 #7/#11 断言、B4 契约
> 快照、data-scope 登记、password login 无 cookie 用例。
>
> **2026-12-12 口径修正（优先于下方「方向变更」）**：微信**基础 openid 登录 / 绑定保留**，
> `sys_user_wechat` 表与微信模块不删，默认由 `app.auth.wechat.authEnable=0` 控制；**高级生态不做**：
> 微信开放平台网站应用、Web 微信 OAuth、手机号快速验证（`getPhoneNumber`）、微信扫码登录。
> 因此 D4 的准确表述是「openid 基础登录 / 绑定保留，高级生态不做」；B3 只删手机号快速验证与
> OPAQUE 必败表单，不删微信模块 / 表。其余接口、DTO、错误码与测试矩阵不变。
>
> **2026-12-12 方向变更（优先于本文之前的所有草案）**：不再新增任何微信高级生态登录。
> 微信开放平台网站应用、Web 微信 OAuth、小程序「手机号快速验证」组件、微信扫码登录全部取消；
> `getPhoneNumber` 不再作为主路径。现有微信后端代码（`/auth/wechat/*`、`sys_user_wechat`、
> `app.auth.wechat`）**基础 openid 登录 / 绑定保留、默认关闭**，高级生态不再扩展。小程序登录以三条主路径为准：
>
> 1. **账号密码登录**（无 WASM 依赖，见 §9）；
> 2. **手机验证码（短信 OTP）**；
> 3. **邮箱验证码（邮件 OTP）**。
>
> openid 不进入 OTP / 密码登录链；基础 openid 登录与绑定保留（开关控制），是三条主路径之外的
> 可选入口。旧计划里的 bindTicket / `wechatLoginCode` / 手机号组件 step-up 方案仍全部作废。
> 自建扫码登录是后续独立批次，本文只预留「登录后签发正常 app realm AT/RT/sessionKey」的接缝
> （§5.6），不写扫码状态机。
>
> **前置阅读**：[登录与账号域](../backend/permissions/login-account.md)、
> [Token 与会话](../backend/permissions/token-session.md)、
> [错误码目录](../backend/permissions/error-codes.md)、
> [后端多端认证与权限升级计划](./auth-multi-client-upgrade-plan.md)、
> [小程序微信 Auth 子模块实施计划（历史）](./auth-miniapp-wechat-plan.md)、
> [微信生态接入路线图（历史方向）](./wechat-ecosystem-roadmap.md)、
> [小程序路线图](./miniapp-roadmap.md)。
>
> **一句话目标**：让 `app` realm 在没有微信主体资质、没有 WASM 的小程序运行期里，用
> 「账号密码 / 手机 OTP / 邮箱 OTP」完成登录、自动注册、刷新、签名与审计闭环，同时不改变
> admin realm 现有 OTP 行为。

## 0. 结论速查

### 0.1 关键问题的直接回答

| #   | 问题                                       | 决策                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | 详见       |
| --- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| 1   | 扩展现有 OTP 端点还是新增 miniapp 专用端点 | **扩展现有** `/auth/otp/send` `/auth/otp/verify`，白名单加 `miniapp`；**不新增** OTP 端点。DTO 不加 `jsCode` / `deviceId`；`deviceId` 走既有 `x-device-id`，微信 code 不再参与。                                                                                                                                                                                                                                                                                                                                                          | §3.1、§4.2 |
| 2   | realm 隔离与跨 realm 错误码                | 在 **身份解析点**显式比较账号 `user.realm` 与「载体 / 登录通道允许域」，早于任何 token 签发；计划写作时为 `getRealmByClientType(clientType)`，K7a 起改为账号定 realm + 载体 / 通道矩阵，语义不变。跨 realm 用**新增 40137**（`UNAUTHORIZED_IDENTITY_REALM_CONFLICT`）；40136 保留给 legacy 微信，40121 保持 token/会话语义，40108 只表示禁止注册。发送端不泄露（恒 `200 true`），只在**验证码/口令已验证**后返回 40137。                                                                                                                  | §3.2、§6   |
| 3   | app 用户自动注册                           | 走现有 `getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser`，`clientType=miniapp` → `realm=app` + `app-user` 默认角色。注册开关复用 `app.auth.phone.newUserSignup` / `app.auth.email.newUserSignup`；协议勾选 B2 只做 UI（服务端版本表后置）；默认昵称用现有 `user_<随机>`，不收集微信昵称。                                                                                                                                                                                                                                        | §3.3、§4.2 |
| 4   | openid 处置                                | **基础登录 / 绑定保留（开关控制）**。openid 不进入 OTP / 密码登录链；`/auth/wechat/bind`、`/auth/wechat/unbind`、`/auth/wechat/phone/change` 属高级生态、保持 legacy、默认不可用；OTP / 密码登录成功不写 `sys_user_wechat`。                                                                                                                                                                                                                                                                                                              | §3.4、§4.6 |
| 5   | 防滥用                                     | 发送端做「标识 + IP + 设备 + 全标识 + 通道日预算」多层限流 + 60s 冷却；验证码 5 次失败锁码；app realm 额外做每标识小时级失败锁；密码登录做每标识/IP/设备失败限流与常数时间假校验。**B2 不引入图形验证码**（小程序无 WASM，cap.js 不可用），`wx.login` 也不作为必需来源证明（避免把 OTP 重新绑到微信可用性上）。成本上限用 `dailyLimit` + 告警日志。                                                                                                                                                                                       | §7         |
| 6   | 开关与降级                                 | OTP 通道的单一真源继续是 `app.auth.phone` / `app.auth.email`（`authEnable` / `sendEnable` / `newUserSignup` / 码参数 / 限流）；新增 `app.auth.password.authEnable`（B4，代码缺省 0）；基础 openid 的单一关闭开关是 `app.auth.wechat.authEnable=0`，不再新增 `phoneComponent` 开关。**注意 seed 现状**：`app.auth.phone` / `app.auth.email` 的 `authEnable`/`sendEnable` 已是 1、`newUserSignup=0`，B2 发布前必须确认是否先关。新增 `GET /auth/app/capabilities` 暴露「哪些方式可用、通道是否已配置」，小程序据此隐藏/禁用入口并显示诊断。 | §3.6、§8   |
| 7   | 测试                                       | 单测 + 真实 PG/Redis API/integration，覆盖 admin/app 双 realm、已有/新用户、跨 realm、错误码、限流、过期/重放、并发同标识注册、密码哈希格式、审计不含原文；小程序单测 + runtime。矩阵见 §10。                                                                                                                                                                                                                                                                                                                                             | §10        |
| 8   | 分批                                       | **B2**：后端 OTP app realm（手机 + 邮箱）+ realm 隔离 + 契约 + 测试；**B3**：小程序 UI（OTP 双 tab、移除手机号快速验证 / OPAQUE 必败表单、保留基础 openid 可选入口）+ 文档；**B4**：app 账号密码后端 + 小程序密码 tab；**B5**：账号互联/扫码（独立计划）。                                                                                                                                                                                                                                                                                | §11        |
| 9   | 兼容与迁移                                 | admin OTP 行为零回归（同端点、同 DTO、同错误码；浏览器/桌面壳仍要求签名）；新增 40137 / `password` 审计类型 / `app.auth.password` 设置；同步 contract 快照、i18n（`response.json` + `i18n.generated.d.ts`）、`ErrorMap` + `error.api-spec.ts` 手抄码表、`error-codes.md` 基线、OpenAPI、`schema.d.ts`、`sys_auth_type` 字典与 `sys_log_auth` CHECK；基础 openid 默认关闭。                                                                                                                                                                | §12        |

> **架构衔接（2026-12-12 所有者补充）**：`SignFreeNative` / `CapFreeNative` / Risk header /
> 入口白名单是**原生预认证通道的过渡接线**；目标形态是统一 `@Auth({ realm, clients, sign,
> cap, risk })` 元数据 + `AuthContext` + `RealmGuard` + `AuthPolicyService`。本文的 40137 也
> 是过渡错误码，重构后由 `RealmGuard` 统一产生。B2–B4 保留，但若重构先落地，guard 接线需
> rebase。详见 §3.13。
>
> **P0 补充（CAP 预认证）**：只给 OTP/password login 加 `CapFreeNative` 不够 —— 登录后的
> miniapp 请求在 CAP 预认证阶段仍按匿名 admin-web 判定，会在 40117 被拦。B2 必须实现
> §4.7.1 的 **CAP 预认证 native 策略（推荐 A：全局 CapGuard 对声明 native + 已校验设备跳过
> CAP）**，并接受「匿名可自报 native 跳过 CAP」的残余风险；测试见 §10.2 #31–#35。

### 0.2 范围

**本文覆盖**：`app` realm 的手机 OTP、邮箱 OTP、账号密码登录；realm 隔离；自动注册；
防滥用；开关与能力探测；审计与日志脱敏；测试与批次。

**不在本文**：微信高级生态登录（开放平台网站应用 / Web 微信 OAuth / 手机号快速验证 / 微信扫码
登录）、微信手机号组件、自建扫码状态机、app realm 的 TOTP/WebAuthn、账号互联（同一人手机号与
邮箱合并）、用户资料/昵称、admin 端设置 UI、`mobile-app` 客户端、admin-web 扫码所需的
`admin-mobile` 确认端、真实短信/邮件供应商开户与资质。基础 openid 登录 / 绑定不在本文范围，
按既有 legacy 能力保留、默认关闭。

### 0.3 基线（立项时；B2–B4 已闭合，保留作历史判据）

| 项           | 值（2026-12-12 代码事实）                                                                                                                                                                                                                                                                                                                                                                       |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 认证内核     | `realm` / `clientType` / `auth_client_policy` / AT·RT·sessionKey / 绝对 TTL / RT reuse 检测均已落地                                                                                                                                                                                                                                                                                             |
| OTP 通道     | `libs/auth/src/modules/otp/**`：email / sms 两通道、`OtpFunctionalGuard`、`OtpSendFunctionalGuard`、`OtpThrottleGuard`、邮件本地码 + 阿里云短信一次性码                                                                                                                                                                                                                                         |
| OTP 白名单   | `otp.controller.ts` 与 `otp.strategy.ts` 都是 `assertEndpointClientAllowed([ADMIN_WEB, ADMIN_DESKTOP])`，`miniapp` 会被 40122                                                                                                                                                                                                                                                                   |
| 签名前置     | OTP 端点只挂 `JwtFree`，**没有** `SignFree`；miniapp 无 AT 时不会带 signKey，原生签名分支会 40112                                                                                                                                                                                                                                                                                               |
| 原生预认证链 | 匿名请求在 Guard 层一律按 `admin-web`（`client-profile.ts` 的 `resolveGuardRequestClientType` **不读**客户端声明）；`risk.guard.ts` 只从 `DEVICE_ID` cookie 取设备；`/auth/otp/verify` 与 `/security/sign/miniapp/key` 在 `risk.sensitivity.ts` 是 **fail-close**。因此「只带 `x-device-id`、无 cookie」的真实 miniapp 会在 Risk 层 40667，CAP 还会按匿名 admin-web 要求 token（40116/40117）。 |
| 建号         | `getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser` 已按 `clientType` 推导 realm；app realm 授予 server-only `app-user`（SELF、零菜单）                                                                                                                                                                                                                                                  |
| 身份唯一性   | `sys_user_identity` 的 `(type, purpose, value_hash)` 对 `purpose='login'` 的手机/邮箱有部分唯一索引 `uq_identity_login_hash`（迁移 179349）；`password` 行**不**在该索引内，只有 `(user_id, type, purpose)` 的 `uq_identity` 唯一，`(type, value_hash)` 非唯一                                                                                                                                  |
| 小程序       | 登录页同时有「微信一键登录 / 手机号快速验证」和「OPAQUE 用户名密码」两块；OPAQUE 运行期缺标准 `WebAssembly` / `crypto.subtle`，且后端白名单不含 `miniapp`                                                                                                                                                                                                                                       |
| 微信 legacy  | `/auth/wechat/*`、`sys_user_wechat`、`app.auth.wechat` 已在工作区；`authEnable` 默认 0；`principal_type=0`（个人主体）已实测，手机号组件不可用                                                                                                                                                                                                                                                  |
| 登录页提示   | OPAQUE 错误文案仍写「服务端端白名单仅允许 admin-web / admin-desktop」；这段文案在 OTP/密码落地后必须删除或改写                                                                                                                                                                                                                                                                                  |

## 1. 现状与缺口

### 1.1 已有、可直接复用的能力

1. **端上下文解析**：`resolveClientContext(req)` 按 `x-client-type` → body `clientType` → query → 默认 `admin-web` 解析，非法值 40099；`getRealmByClientType` 在 contract。
2. **登录签发**：`AuthSharedService.generateAuthTokens(payload, deviceId, em, sessionKey?, clientContext?)` 统一写会话、AT `ct`、RT 行 `client_type`、realm，并在 `AUTH_REALM_ENFORCE` 开启时对 realm 不一致抛 40121。
3. **RT 交付**：`shouldExposeRefreshTokenInBody(rtRowClientType)` 对 miniapp 返回 true，响应体带 `refreshToken`；浏览器/桌面壳只走 HttpOnly cookie。
4. **OTP 通道抽象**：`OtpSharedService` 已把 email 本地码、sms 阿里云一次性码、失败计数、`removeVerifyCode` 收口；`OtpSettingService` 按 type 读 `app.auth.email` / `app.auth.phone`。
5. **app 默认角色**：`WalnutAdminConstAppRealmDefaultRole`（`app-user`）与 seed/migration 同源；`createForAuthUser` 按 realm 选默认角色。
6. **签名通道**：miniapp 登录后通过 `POST /security/sign/miniapp/key` 拿 per-session signKey；`ensureSignKey` 单飞、40112 重签一次。
7. **审计维度**：`sys_log_auth` 已有 `client_type` / `realm` 列；`AuthAuditService` 结构化日志只记 id / 枚举。

### 1.2 缺口清单（立项时；B2–B4 已闭合）

| #   | 缺口                                                           | 影响                                                                                                                                                                             | 归属批次               |
| --- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| G1  | OTP 白名单不含 `miniapp`                                       | app realm 无法用 OTP 登录                                                                                                                                                        | B2                     |
| G2  | OTP/密码端点没有「原生预认证通道」                             | 只带 `x-device-id`、无 cookie 的 miniapp 在 Risk 层 40667（verify / sign key fail-close），CAP 按匿名 admin-web 要求 token（40116/40117），Sign 仍 40112                         | B2                     |
| G3  | `OtpService.validateIdentity` 不校验 `user.realm`              | 跨 realm 同手机号/邮箱可能在 `AUTH_REALM_ENFORCE=0` 时签出错误 realm 的 AT；observe 模式只告警                                                                                   | B2                     |
| G4  | OTP 首登没有并发串行化                                         | 同手机号/邮箱并发首登可能双建 user，identity 唯一索引抛 23505                                                                                                                    | B2                     |
| G5  | 手机号/邮箱没有 app 侧规范化                                   | `+86` / 空格 / 大小写会产生不同 identity，绕过频率限制与唯一性                                                                                                                   | B2                     |
| G6  | `OtpSendDTO` 无 `clientType`                                   | 发送端只能靠 header 声明，需要写清契约                                                                                                                                           | B2（文档 + 客户端）    |
| G7  | 审计会写手机号/邮箱原文，短信供应商日志也写原文                | 与「审计不含 PII」冲突                                                                                                                                                           | B2                     |
| G8  | 小程序登录页有两块必败入口（手机号快速验证组件 + OPAQUE 表单） | 用户点了必然失败，体验与安全叙事都错                                                                                                                                             | B3                     |
| G9  | 无 app realm 账号密码方案                                      | 产品要求三种登录方式，目前只有 admin OPAQUE 且小程序不可运行                                                                                                                     | B4                     |
| G10 | 无能力探测端点                                                 | 无法按服务端开关隐藏入口 / 提示「短信未配置」                                                                                                                                    | B2（后端）/ B3（消费） |
| G11 | 40137 没有进 ErrorMap / 手抄码表 / 文档基线 / i18n 生成物      | 演练 `GET /app/error/40137` 会 `new undefined()` → 50000；`error-map.drift`、`contract:i18n` 直接红；客户端无文案                                                                | B2                     |
| G12 | app 侧规范化与 admin 原文并存                                  | 同一手机号/邮箱在 admin 是原文 hash、在 app 是规范化 hash → app 查不到 admin 身份，自动注册第二个账号，40137 被绕过                                                              | B2                     |
| G13 | `createIdentity` 硬编码 `metadata: {}` 且没有参数              | 计划里的 `{ source: 'app-otp', channel }` 写不进去；只能改 shared service 或走 repo + `prepareIdentityValue`                                                                     | B2                     |
| G14 | reauth 现状与计划的用途/操作/错误码不一致                      | `IAuthReauthOperation` 只有 `register` / `change-password`；`consumeReauthTicket` 失败是 **40103**；`sendReauthOtp` purpose 固定 `reauth`；`verifyOtpCode` 会拼 `identity:` 前缀 | B4                     |
| G15 | password identity 的读取细节未落文件面                         | `(type, value_hash)` 非唯一、`value` 是 `select: false`、`valueHash` 只需非空；按手机/邮箱找 user 后必须用 `getValueByUserIdTypeAndPurpose` 的 addSelect                         | B4                     |
| G16 | OTP send 没有 AuthLog；审计类型是 `emailAddress`/`phoneNumber` | 计划测试写 `sys_log_auth.type=otp` 是假绿；若给 send 加审计，`request.identifier` 必须在拦截器取快照之前就位                                                                     | B2                     |

## 2. 账号模型

### 2.1 realm 与 clientType

- `realm` 是账号域/权限域；`clientType` 是客户端形态。映射继续由 contract 的
  `CLIENT_TYPE_REALM_MAP` 决定：`admin-web` / `admin-desktop` → `admin`；
  `miniapp` / `mobile-app` → `app`。
- 客户端**不传 realm**，只传 `clientType`；realm 由服务端推导。用户实体上的 `realm` 是
  签发时的权威值。
- `miniapp` 的端策略沿用 `auth_client_policy`：`require_device=true`、`require_sign=true`、
  `require_cap=false`、`on_new_login=replace`、绝对 TTL 30 天（可按端覆盖）。

### 2.2 身份表规则

```text
sys_user (realm='app')
  ├─ sys_user_identity (type='phoneNumber', purpose='login')  ← 手机 OTP 主凭证
  ├─ sys_user_identity (type='emailAddress', purpose='login') ← 邮箱 OTP 主凭证
  ├─ sys_user_identity (type='password', purpose='login')     ← app 账号密码（B4）
  └─ sys_user_role (role='app-user')                          ← 默认角色，不能零角色
```

1. 手机号/邮箱的 `value` 是 AES-GCM 密文，`valueHash` 是 HMAC 查找键，`maskedValue` 只用于展示。
   `value` 列是 `select: false`，默认查询不出；需要密文时必须走 repo 的
   `getValueByUserIdTypeAndPurpose`（内部 `addSelect('identity.value')`）。
2. `uq_identity_login_hash` 对 `purpose='login'` 的手机/邮箱全局唯一：同一手机号或邮箱
   **不能**同时挂在 admin 与 app 两个用户上。跨 realm 冲突按 §3.2 处理。
   该索引**不覆盖** `type='password'`；password 行只有 `uq_identity (user_id, type, purpose)`，
   `(type, value_hash)` 上没有唯一性，也不是按口令查找的键。
3. `password` 身份仍是一用户一行（`uq_identity (user_id, type, purpose)`）；B4 的 app 密码
   与 admin OPAQUE 共用 `type='password'` 行，但用 `metadata.format` 区分格式，
   **不允许同一用户同时存在两种格式**。
   - 读取路径：先按手机/邮箱 identity 的 `valueHash` 找到 user，再按
     `(userId, 'password', 'login')` 读 password 行；不要用 `(type, value_hash)` 反查 password。
   - `valueHash` 只要求非空（`NOT NULL`），不参与口令查找；用
     `generateValueHash('app-password:' + userId)` 或随机值，**不得**是 `generateValueHash(password)`。
   - 口令 JSON 存在 `value` 密文里，必须经 `getValueByUserIdTypeAndPurpose` 的 addSelect 读取；
     `findByUserIdTypeAndPurpose` 返回的实体没有 `value`。
4. openid / unionid 不属于本文的 OTP / 密码账号模型；`sys_user_wechat` 是基础 openid 绑定表
   （默认关闭），不参与本文的 OTP / 密码登录链。
5. 手机号/邮箱的规范化必须在**所有写/查路径**统一（app 与 admin 共用同一个纯函数），
   否则同一标识会因大小写/`+86` 产生不同 `valueHash`，见 §3.9。

### 2.3 三种登录方式

| 方式       | 标识               | 凭证                       | 建号                                | 适用                   |
| ---------- | ------------------ | -------------------------- | ----------------------------------- | ---------------------- |
| 手机验证码 | 规范化手机号       | 短信一次性码               | `newUserSignup=1` 时自动建 app 用户 | 个人主体主路径         |
| 邮箱验证码 | 规范化邮箱         | 邮件一次性码               | 同上                                | 无手机号/海外用户/备用 |
| 账号密码   | 规范化手机号或邮箱 | 口令（Argon2id 或 scrypt） | 先 OTP 建号，再设置密码             | 已有账号的快速登录     |

三者都签发同一种 app realm 会话：AT（`realm=app`、`ct=miniapp`）+ RT（行
`client_type=miniapp`）+ `sessionKey`。三者都不写 `sys_user_wechat`。

### 2.4 账号生命周期

| 场景                           | 行为                                                                                      |
| ------------------------------ | ----------------------------------------------------------------------------------------- |
| 标识不存在 + `newUserSignup=1` | 建 `sys_user(realm='app')` + identity + `app-user`，签发 AT/RT/sessionKey                 |
| 标识不存在 + `newUserSignup=0` | 发送端静默 `200 true` 不发码；验证端 40108（正常不会走到）                                |
| 标识存在且 `realm='app'`       | 直接登录；身份标记 `verified=true`                                                        |
| 标识存在且 `realm='admin'`     | 40137；不建号、不签发、不写 identity                                                      |
| 标识存在但 `sys_user` 缺失     | **50001**（数据完整性错误 + error 日志，不带 PII）；不再用 40108 伪装成「禁止注册」       |
| 标识存在但用户被禁用/角色全停  | 40104                                                                                     |
| 同一人先用手机号、后用邮箱     | **两个 app 账号**；B2 不做自动合并（§13 开放问题）                                        |
| admin 原文与 app 规范化同标识  | 规范化 + alias / cross-format 检查命中 → 40137；**不得**在 app realm 建第二个账号（§3.9） |

### 2.5 openid 的处置

- 本文的 OTP / 密码登录、建号、找回、密码设置都不读取 `wx.login` code；openid 不进入 B2/B4 主链。
- 基础 openid 登录 / 绑定保留：`app.auth.wechat.authEnable` 默认 0，打开后按既有行为工作；
  小程序 UI 可把它作为可选入口，默认不展示。
- 小程序端删除手机号快速验证（`getPhoneNumber`）与 OPAQUE 表单；`api/wechat.ts` 中手机号组件 /
  高级生态函数删除或标 legacy，基础 openid 登录函数保留（`wechat-sign.ts` 是**请求签名**，不是
  微信登录，必须保留）。
- 后端 `/auth/wechat/*` 保留：`app.auth.wechat.authEnable=0` 时统一 50301；测试可覆盖打开后的
  历史行为，但产品不再把高级生态作为入口。

## 3. 决策记录

### 3.1 D1：扩展现有 OTP 端点，不新增 miniapp 专用端点

**决策**：`POST /auth/otp/send` 与 `POST /auth/otp/verify` 的入口白名单加
`ClientType.MINIAPP`；不新增 `/auth/miniapp/otp/*`。

理由：

1. **实现只有一份**：发送端的「注册校验 → 静默 no-op」、验证码缓存、失败计数、阿里云
   bizId、欢迎消息、审计装饰器、动态限流都在 `OtpService` / `OtpSharedService`；复制一份
   miniapp 端点会立刻产生两套限流与两套错误码。
2. **契约最小**：`OtpVerifyDTO` 已有可选 `clientType`，`OtpSendDTO` 的 `type` 已区分
   `email` / `sms`；只需放宽白名单与补 realm 校验。
3. **admin 零回归**：同一端点默认仍是 `admin-web`；浏览器/桌面壳继续走签名通道，下面用
   「原生端免签」而不是把整个 controller 标成 SignFree。
4. **未来 `mobile-app` 只需加一个枚举值**，不需要再建一套端点。

**否决的方案**：`/auth/miniapp/otp/*` 专用端点。它需要复制 controller/guard/DTO/测试，
且与现有 `AuthRoutes.OTP_SEND` 形成两个真源；`mobile-app` 以后还要再复制一份。

**DTO 变更**：

- `OtpSendDTO` **不加** `clientType`。小程序端 `apps/miniapp/src/http/axios-client.ts` 已在
  每笔请求写 `x-client-type: miniapp`；发送端以 header 为唯一声明通道（`resolveClientContext`
  仍支持 body/query，但 DTO 不声明 `clientType` 时会被 ValidationPipe 的 whitelist 剥掉）。
- `OtpVerifyDTO` **保留**现有可选 `clientType`（老客户端 body 声明兼容），header 优先。
- **不加** `jsCode` / `wechatLoginCode` / `phoneCode` / `deviceId`；`deviceId` 继续由
  `x-device-id` + `DeviceGuard` 提供。

### 3.2 D2：realm 隔离放在身份解析点，新增 40137

**决策**：

1. `OtpService.validateIdentity` 在查到 identity 后、组装 AT payload 前，比较
   `user.realm !== getRealmByClientType(clientType)` → 抛
   `WalnutAdminExceptionIdentityRealmConflict`（**40137**）。
2. 该检查**无条件执行**，不看 `AUTH_REALM_ENFORCE`。`generateAuthTokens` 里的 40121 继续
   作为第二道防线（token/会话/端三方一致性），但不是身份解析的主判据。
3. B4 的 app 密码登录在**口令验证通过之后**做同一检查：口令不对统一 40103；口令对但
   realm 不匹配才 40137。
4. 发送端不检查 realm、不泄露：无论标识属于哪个 realm，都走同一套「是否发码」逻辑并返回
   `true`。只有持有验证码/口令的人才能在验证端看到 40137。
5. **过渡定位（见 §3.13）**：`OtpService.validateIdentity` / 密码 strategy 里的 realm 比较
   是**过渡实现**。Auth 内核重构（`AuthContext` + `RealmGuard`）落地后，realm 判定与 40137
   应由 `RealmGuard` 统一产生，本文的服务层只消费解析好的 context，不再各自比较。
6. **40137 必须五层同步**（任何一层漏掉都会表现为演练 50000 / 客户端无文案 / 门禁红）：
   - **contract**：`packages/platform-any/contract/src/response-code.ts` 加
     `UNAUTHORIZED_IDENTITY_REALM_CONFLICT: 40137`，并更新
     `packages/platform-any/contract/src/__snapshots__/index.test.ts.snap`；
   - **异常类**：`apps/server/libs/exceptions/src/business/auth.ts` 新增
     `WalnutAdminExceptionIdentityRealmConflict`；
   - **i18n**：`apps/server/apps/api/src/i18n/zh_CN/response.json` 与 `en_US/response.json` 各加
     `"40137"`，然后重新生成 `apps/server/libs/types/src/i18n.generated.d.ts`
     （`pnpm walnut contract:i18n` 会双向对账）；
   - **ErrorMap + 手抄码表**：`apps/server/libs/app-domain/src/error/error.controller.ts` 的
     `ErrorMap` 映射 40137；`apps/server/apps/api/test/api/app/error/error.api-spec.ts` 的
     `ERROR_MAP_CODES` 手抄清单加 40137。`error-map.drift.spec.ts` 的判据是
     「contract enum（除 20000）== ErrorMap 键集」，两边必须一起改；
   - **文档基线**：`apps/docs/src/zh-CN/content/backend/permissions/error-codes.md` 把基线改成
     「覆盖 40099、40100-40124、40131-40137」，新增 40137 小节（触发、`meta`、客户端动作、日志红线），
     并删掉现在「计划中」的注记。

**为什么新增 40137，而不是复用 40136 / 40121 / 40108**：

| 候选                                       | 为什么不直接用                                                                                                                                                                                             |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 40136 `UNAUTHORIZED_WECHAT_REALM_CONFLICT` | 名字与文案绑定微信；本文不再把微信作为主路径后，OTP/密码用它会让错误码目录与客户端映射长期背着「wechat」前缀。保留给 legacy 微信端点，避免改历史语义。                                                     |
| 40121 `UNAUTHORIZED_CLIENT_MISMATCH`       | 语义是「token 的 realm/clientType 与会话/RT/端点不一致」，客户端动作是「换正确的端重新登录」；它不能表达「这个手机号/邮箱属于另一个账号域」。且 40121 在 `AUTH_REALM_ENFORCE=0` 时不抛，不能作为唯一闸门。 |
| 40108 `UNAUTHORIZED_SIGNUP_BANNED`         | 只表示「禁止注册」，不表示「标识已属于另一 realm」；用它会让用户以为关掉注册即可解决。                                                                                                                     |

**40137 的文案**（zh / en 各一条）：

- zh：`该手机号或邮箱属于另一账号域，请在对应客户端登录，或联系管理员。`
- en：`This phone number or email belongs to another account realm. Sign in from the matching client or contact an administrator.`

**不泄露账号存在性的边界**：

- 发送端恒 `200 true`；未知标识 + 关闭注册时静默不发码，响应形状不变。
- 验证端只有「验证码正确」才会走到 40137；攻击者不控制手机号/邮箱就过不了验证码。
- 密码端未知标识、无密码凭据、密码错误、admin OPAQUE 格式统一 40103；只有正确口令才
  可能看到 40137。
- 40137 的审计只记 userId（若已解析）与 reason 枚举，不记手机号/邮箱原文。

### 3.3 D3：app 用户自动注册

**决策**：

- 新标识走 `getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser({}, deviceId, manager, ClientType.MINIAPP)`。
  该方法按 `clientType` 推导 `realm='app'`，`createForAuthUser` 授予
  `WalnutAdminConstAppRealmDefaultRole`（`app-user`，SELF、零菜单）。
- 注册开关复用通道设置：`app.auth.phone.newUserSignup` / `app.auth.email.newUserSignup`。
  **代码缺省是 0，但 seed 当前不是 0**：`apps/server/db/seed/app_setting.json` 里两条通道都是
  `authEnable=1`、`sendEnable=1`、`newUserSignup=0`。所以不能写「默认关闭、等运营打开」——
  B2 发布前必须确认现网/seed 是否先关 `authEnable/sendEnable`，或按 §8.1 的灰度口径放行；
  否则新端点一上线就具备发送能力。**不新增** app 专用注册开关；如果产品要求
  「admin 关、app 开」的独立开关，另立设置命名空间（§13 开放问题）。
- 身份写入：`type=phoneNumber|emailAddress`、`purpose='login'`、`verified=false` 建行，
  controller 在验码成功后 `verifyIdentity` 置 `verified=true` / `verifiedAt`。
  `metadata` 计划写 `{ source: 'app-otp', channel: 'sms'|'email' }`（不含明文）；但现有
  `SysUserIdentitySharedService.createIdentity(userId, type, purpose, value, em?)` **硬编码**
  `metadata: {}`，没有 metadata 参数。B2 必须二选一并写进文件面：
  1. 给 `createIdentity` 加可选 `options?: { metadata?: Record<string, unknown> }`（推荐，
     保留加密/掩码/HMAC 的唯一实现）；或
  2. OTP service 用 `prepareIdentityValue` + `SysUserIdentityRepositoryService.createIdentity({...})`
     自行组装（会复制一部分写面，必须同步 `verified`/`status` 默认值）。
- **跨格式冲突**：自动注册前先做 §3.9 的 alias / cross-format 检查；命中其它用户（尤其
  admin realm）时走 40137，不得因为规范化后的 hash 与原文 hash 不同而建第二个账号。
- **协议勾选**：B2 只做小程序 UI 的必选 checkbox + 用户协议/隐私政策链接；服务端不存
  `agreementVersion`。若法务要求可举证，另加 `agreementVersion` / `agreedAt` 表或
  `sys_user.metadata` 字段（§13 开放问题）。
- **默认昵称**：沿用 `createForAuthUser` 的 `user_<随机>`；不读取微信昵称/头像，不要求填昵称。
  资料页后续再做。
- **并发**：在 `withWalnutRlsTransaction` 内、查 identity 之前执行
  `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`（键 = canonical `valueHash`）。同一
  标识的首登串行化；`uq_identity_login_hash` 仍是 DB 层兜底。
  **23505 会把当前 PG 事务置为 aborted，不能在原事务里继续 `SELECT` 回读**。正确收口：
  1. identity 插入用 `INSERT ... ON CONFLICT DO NOTHING`。不指定 target 时也能吞掉部分唯一
     索引冲突；若指定 target，必须带同样谓词（`ON CONFLICT (type, purpose, value_hash)
     WHERE purpose='login' AND type IN ('phoneNumber','emailAddress') DO NOTHING`）。
     TypeORM 的 `.orIgnore()` 在 `save` 路径不一定生成可用的 `ON CONFLICT`，必要时 raw query；
  2. **已有 identity 分支**（不建 user）：0 行时在**同一事务**内 `SELECT` 已存在行并按已有
     用户登录（`ON CONFLICT` 不会 abort）；
  3. **自动注册分支**：若 identity 插入 0 行，说明并发/外部写入抢先。此时刚建的 user 还在
     同一事务里，**不能**直接 SELECT 继续（会留下孤儿 user）——回滚整个事务，在新事务重试
     `validateIdentity` 一次；重试时 identity 已存在，走已有用户登录；
  4. 若驱动/版本差异仍抛 23505，同样回滚后在新事务重试一次；禁止捕获 23505 后继续用同一个
     `em` 查询。

### 3.4 D4：openid 基础登录 / 绑定保留，高级生态不做

**决策**：本文的 OTP / 密码登录不接收、不解析、不写入任何 openid。原草案的
「`OtpVerifyDTO` 加 `wechatLoginCode` + 同事务 bind」和「OTP reauth ticket → bind」两条路
**全部否决**——OTP / 密码主路径不依赖微信可用性。基础 openid 登录与绑定**保留**为开关控制的
可选能力，不进入 OTP / 密码登录链。

**legacy 边界**：

- `/auth/wechat/*` 保留代码与测试，`app.auth.wechat.authEnable=0` 时统一 50301；开关打开后基础
  openid 登录 / 绑定按既有行为工作。
- `/auth/wechat/bind`、`/unbind`、`/phone/change` 依赖 `phoneCode`（微信手机号组件），
  个人主体下本来不可用；属高级生态，本文不修、不扩、不在小程序 UI 暴露。
- `sys_user_wechat` 不删表、不迁移；基础 openid 绑定保留。未来若恢复手机号组件等高级能力，
  另立计划。

### 3.5 D5：无 WASM 的密码登录

见 §9。结论：**传统口令 + 服务端 Argon2id（首选）/ scrypt（无新依赖回退）**；
不采用纯 JS OPAQUE、不在 B4 引入 SRP。

### 3.6 D6：开关的单一真源与能力探测

| 能力        | 单一真源                                                                                | 代码缺省（**不是 seed 现状**）                    | 说明                                                               |
| ----------- | --------------------------------------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------ |
| 短信 OTP    | `app.auth.phone`                                                                        | `authEnable=0`、`sendEnable=0`、`newUserSignup=0` | 与 admin OTP 共用；seed 当前 `authEnable=1`/`sendEnable=1`（见下） |
| 邮件 OTP    | `app.auth.email`                                                                        | 同上                                              | 与 admin OTP 共用；seed 当前同短信                                 |
| app 密码    | `app.auth.password`（B4 新增）                                                          | `authEnable=0`                                    | 只有 app realm 消费                                                |
| 微信 legacy | `app.auth.wechat`                                                                       | `authEnable=0`                                    | 不再新增 `phoneComponent` 开关；手机号组件随高级生态一起 legacy    |
| 通道日预算  | `app.auth.phone.dailyLimit` / `app.auth.email.dailyLimit`（新增字段，`number`，0=不限） | 代码缺省 0；seed 行补 `"dailyLimit":0`            | 软上限；达到后 42901 + warn/error 日志                             |

> **Key 名称核对（易错）**：短信通道的实际 setting key 是 **`app.auth.phone`**
> （`WalnutAdminConstAppSettingKeys.APP_AUTH_PHONE`，`apps/server/libs/const/src/app/cache.ts`）；
> `OtpSettingService.getConfig` 的 `sms` 分支读 `getAuthSmsConfig()` → `APP_AUTH_PHONE`。
> **不存在 `app.auth.sms`**。代码里的类型名仍叫 `IWalnutAdminConstAppSettingAuthSmsKeys`，
> 不要被类型名误导。`app.auth.email` 是既有键（`APP_AUTH_EMAIL`），可直接复用。
>
> **新增键**：app 密码用 **`app.auth.password`**（B4 新增）。现有 `app.auth.*` 都是两段式
> （`app.auth.email` / `app.auth.phone` / `app.auth.opaque` / `app.auth.wechat`），因此不采用
> 三段式 `app.auth.app.password`；若 owner 要求分组，再统一改 cache / seed / migration。
> B4 必须同时加：`apps/server/libs/const/src/app/cache.ts` 的
> `WalnutAdminConstAppSettingKeys.APP_AUTH_PASSWORD`、`apps/server/libs/const/src/app/setting.ts`
> 的 `IWalnutAdminConstAppSettingAuthPasswordKeys`（至少 `authEnable`）、
> `apps/server/libs/cache/src/service/appSettings.cache.ts` 的 `defaultPasswordConfig` +
> `getAuthPasswordConfig()`、`apps/server/db/seed/app_setting.json` 的 `app.auth.password` 行、
> 以及迁移里的 `ON CONFLICT (setting_key) DO NOTHING` 插入。**不要假设它已存在**。
>
> **`dailyLimit` 的落地细节（易错）**：它是给既有 `app.auth.phone` / `app.auth.email` 追加的
> `number` 字段（0=不限，负数视为 0）。要改三处：
> `apps/server/libs/const/src/app/setting.ts` 的两个接口各加 `dailyLimit: number`；
> `apps/server/libs/cache/src/service/appSettings.cache.ts` 的 `defaultEmailConfig` /
> `defaultSmsConfig` 各加 `dailyLimit: 0`；
> `apps/server/libs/auth/src/modules/otp/otp.setting.service.ts` 加
> `getDailyLimit(type): Promise<number>`。**`getSetting` 不合并默认对象**——它只 `JSON.parse`
> 整个缓存值，旧 JSON 行没有该字段时 `config.dailyLimit` 是 `undefined`，`+undefined` 是
> `NaN`。getter 必须写成 `const value = +config.dailyLimit; return Number.isFinite(value) &&
> value > 0 ? value : 0`，不能依赖默认对象兜底。seed 行同时补 `"dailyLimit":0`（新库）。
> 这是**读侧兼容**，不需要回填/迁移已有 JSON 行。

**能力探测**：新增 `GET /auth/app/capabilities`（JwtFree + SignFree + CapFree + DeviceFree），
返回布尔值，不返回任何标识/密钥：

```jsonc
{
  "password": { "enabled": false },
  "otp": {
    "sms": { "enabled": false, "sendEnabled": false, "configured": false },
    "email": { "enabled": false, "sendEnabled": false, "configured": false },
  },
  "wechat": { "enabled": false, "legacy": true },
}
```

`configured` 表示「供应商凭据是否就绪」：短信看 `vendor.ali.OSS.id/secret` 是否存在，
邮件看 `EMAIL_HOST` / `EMAIL_AUTH_USER` / `EMAIL_FROM_ADDRESS` 是否存在。只回布尔，不回值。
小程序登录页 `onLoad` 拉一次；失败时**不隐藏 OTP**（fail-open UI），只显示「服务状态未知」，
真正的拒绝由服务端 50301/42901 兜底。

### 3.7 D7：signKey 的时序与失败补偿

- OTP/密码登录响应是 `AuthSuccessDTO`：`accessToken` + `sessionKey` + `refreshToken`
  （miniapp 非浏览器端）+ `clientType=miniapp`，**没有 `signKey`**。
- 小程序 `applyAuthTokenPayload` 只落 AT/RT/sessionKey；**第一笔受保护请求**由
  `axios-client` 的 `ensureSignKey` 单飞调用 `POST /security/sign/miniapp/key`
  （JWT + Device + SignFree + CapFree）拿 per-session signKey，然后补 `X-Sign-*` 头。
- **该端点的真实阻塞在 Risk**：`/security/sign/miniapp/key` 在 `risk.sensitivity.ts` 是
  fail-close，而 `risk.guard.ts` 只读 `DEVICE_ID` cookie；只带 `x-device-id` 的 miniapp
  在 pre/post 两次 Risk 都会 40667。B2 的 Risk 设备解析修复必须覆盖它（无需新增 Sign/CAP
  装饰器，已有 `SignFree` + `CapFree`），并用**无 cookie** 客户端做回归。
- 可选优化：登录成功后主动 `prewarm` 一次 signKey，避免首页首屏多一次 RTT；失败不阻断
  登录，退回懒加载。
- 失败补偿：signKey 签发失败（40101/40122/50302/网络）时，现有拦截器会
  `endAuthSession()` 清 AT/RT 并回登录页；登录页提示「会话初始化失败，请重试」。
  42901 按可重试处理（沿用 P2 登记项，不在本批扩大改动）。

### 3.8 D8：审计与日志脱敏

- `sys_log_auth.identifier` 对 app realm 写摘要，不写原文：
  - OTP：`app-otp:sms:<sha256前12位>` / `app-otp:email:<sha256前12位>`；
  - 密码：`app-password:<sha256前12位>`。
- 实现点：`OtpStrategy.validate` 在解析 clientContext 后设置 `request.identifier`（审计
  拦截器在 handler 之前读取）；密码策略同样在抛错前设置。admin realm 保持原文（不回归）。
- **审计类型不是 `otp`**：OTP verify 的装饰器写 `@AuthLog(OTP)`，但
  `SysLogAuthSharedService.getPayloadAuthType` 会按 `body.type` 映射成
  `emailAddress`（email）或 `phoneNumber`（sms）；`sys_log_auth.type` 里**没有** `otp` 行。
  测试 #14 必须断言这两个值之一。
- **OTP send 当前没有 AuthLog**（`otp.controller.ts` 的 `sendOtp` 只挂 functional/throttle）。
  若 B2 决定给 send 也加审计，注意 `WalnutAdminInterceptorRequestAuthLog.intercept()` 在
  **handler 执行前**就取了 `const identifier = request.identifier` 快照：在 handler 里再设置
  已经太晚。正确做法是二选一：
  1. 把拦截器改成在 `tap` 回调里**惰性读取** `request.identifier`；或
  2. 在 auth log 拦截器之前加一个 guard/小拦截器，先按 app realm 写入摘要。
     只改 handler 不会让 send 审计拿到标识（甚至拿到 `undefined`）。
- `AliyunSmsService` 的日志改用 `digestLogIdentifier`；`OtpSharedService` / 缓存服务已经
  只打摘要。**`mailer.processor.ts` 现在会 `logger.log(\`send ... email to ${toEmail}\`)`**，
  welcome / verify code 两条都要改成摘要（`apps/server/libs/mailer/src/mailer.processor.ts`）。
- `failedLoginRiskService` 收到的也是摘要，Redis key 与日志都不含原文；风控计数仍可按
  摘要区分标识。
- 验证码永不进日志；Bull 的失败 job 会保留 payload（含手机号/验证码）用于排障——这是
  既有的 F-29 取舍，本文登记为风险（§13），要求 Redis 访问受控并配置 failed 集合清理。

### 3.9 D9：标识规范化与 admin 存量（P1）

**问题**：admin 侧 `SysUserIdentityService.check/bind` 与历史 OTP/微信手机号写入的
`value` / `valueHash` 都是**原文**（大小写、`+86`、空格原样）。如果只给 app 侧加规范化，
同一邮箱 `A@X.com`（admin 原文）与 `a@x.com`（app 规范化）会得到两个不同 `valueHash`：
app 按 canonical hash 查不到 admin 身份 → 走自动注册 → 建出第二个 app 账号；40137 只在
「同一 hash 命中 admin」时才可能触发，等于被绕过。

**决策：共用一个纯函数 + 存量审计/迁移 + 过渡期 alias**。

新增纯函数（建议放 `packages/platform-any/utils-core/src/**`，server 与 tooling 共用；
不要放进 `@walnut/contract` 的 wire 面）：

```ts
export type IWalnutLoginIdentifierChannel = 'sms' | 'email'

export declare function normalizeLoginIdentifier(
  channel: IWalnutLoginIdentifierChannel,
  raw: string,
): string
```

- `email`：`trim()` + 全小写；长度 > 254 或缺少 `@` → 40099。
- `sms`：
  - 去掉空格、`-`、`(`、`)`；
  - `+86` / `86` 前缀 + 11 位 → 11 位本地号（与历史微信手机号 `loginValue` 口径一致）；
  - 其他国际号 → `+{countryCode}{number}`；
  - 长度 6–20 位数字（不含 `+`）→ 否则 40099。
- **40099 的表达要固定**：`utils-core` 的纯函数不依赖 server 异常，返回
  `{ ok: true, value } | { ok: false, code: 'INVALID_IDENTIFIER' }`（或抛带 `code` 的
  `Error`）；server 侧唯一 adapter 转成 `WalnutAdminExceptionRequestDataError`（40099）。
  **禁止返回空串 / 原串 / `undefined`** 让调用方继续发码/查库/建号；OTP send/verify 与
  password login 必须共用同一个 adapter，测试钉死非法输入不落缓存、不建号。
- **所有登录身份的写/查都必须经过它**：app OTP send/verify、app 密码登录、admin
  `SysUserIdentityService.check/bind`、admin OTP、微信手机号路径、迁移脚本。只改 app 侧
  是最危险的半成品。
- **存量审计（B2 前置，只读）**：用与 `SysUserIdentitySharedService.decryptValue` +
  `generateValueHash` 同口径的解密 / 规范化 / 哈希（tooling 侧镜像，parity 测试对拍），遍历
  `phoneNumber`/`emailAddress` + `purpose='login'` 行：解密 → normalize → 重新 hash → 按
  canonical hash 分组。输出重复组（同一 canonical hash 挂多个 user / 跨 realm）与待改行数；
  **只打印摘要，不打印明文**。重复组不自动合并，交 owner 按 §13 Q11 决定。
- **存量迁移（审计通过后）**：一次性命令/迁移把上述行的 `value`（重新 AES-GCM 加密）、
  `valueHash`、`maskedValue` 改成 canonical；`password` 行不动。遇到重复组或写失败立即
  abort，不静默挑一行；迁移前备份受影响行（或整表快照）。
- **审计 / 迁移命令（tooling，B2 上线前置）**：实现在
  `tooling/scripts/src/db/login-identifier-migration.ts`，命令表 id 为
  `db:audit:login-identifiers` / `db:migrate:login-identifiers`。两者都**必须**用
  `--pg-db <target>` 显式指定目标库（不默认连 env 里的 dev 库）；`--env-file` 只用来取
  `USER_ID_ENCRYPTION_KEY` / `USER_ID_HASH_SALT`（与 `db:credential-check` 同口径）：

  ```bash
  pnpm walnut db:audit:login-identifiers --pg-db <target>
  pnpm walnut db:migrate:login-identifiers --pg-db <target>                 # dry-run
  pnpm walnut db:migrate:login-identifiers --pg-db <target> --apply --yes   # 真写
  ```

  - audit 按 `type + canonicalHash` 分组：输出总行数 / 待改 / 无变化 / 无法处理、待改行的
    `userId + currentHash → canonicalHash`、重复组（user id / realm / hash 前 12 位）与冲突
    摘要；**不打印明文、密文或 maskedValue**。
  - **先 audit，重复组人工处理后再 apply**：同一 canonical hash 挂多行（跨 user / 跨 realm）
    时 audit 非 0 退出；migrate 在进事务前就 abort，不静默挑一行。无法解密 / 无法规范化的
    行同样 abort，交 owner 按 §13 Q11 处理。
  - apply 在单事务内 `LOCK TABLE sys_user_identity IN SHARE ROW EXCLUSIVE` 重读重算；与审计
    快照不一致、重复组、脏行、写失败（含 23505）都回滚。只改 `value`（重新 AES-GCM）/
    `value_hash` / `masked_value` / `updated_at`，`password` 行不在 SELECT / UPDATE 范围。
  - 命令**不自动备份**：apply 前按上一条做受影响行 / 整表快照（事务只保证本次不半写）。
  - 迁移后重跑 audit，待改应为 0；`login-identifier.ts` 的 legacy 兼容索引 / alias 只保留
    回滚窗口，验收以 canonical 唯一为准。

- **过渡期 alias（迁移完成前 / 回滚窗口）**：
  - repo 增加 `findByValueHashes(type, purpose, hashes)`（`IN` 查询，走
    `idx_identity_type_hash`）；alias 集合 = canonical + 旧格式变体（email：原串、trim、
    lower、trim+lower；sms：原串去分隔符、`+86...`、`86...`、本地 11 位）。
  - 自动注册前做 **cross-format 冲突检查**：任一 alias 命中 admin 用户 → 40137；命中 app
    用户 → 按该用户登录并（可选）把该行规范化；全部不命中才建号。
  - 变体无法穷举任意分隔符组合，所以 alias 只是过渡，**不能替代迁移**；验收以「迁移后
    canonical 唯一」为准，alias 测试只保证回滚窗口不产生第二账号。
- 发送与验证必须使用同一个规范化值（否则验证码缓存键不一致）；`OtpThrottleGuard` 的
  tracker 也要用规范化值，防止换格式绕过每标识限流。
- admin 侧行为变化：迁移后 admin 登录/绑定也接受 canonical 形式（大小写/`+86` 等价）；
  旧客户端输入原文仍会被 normalize，不需要改前端。迁移前查找走 alias 兼容旧 hash。
- **测试**：见 §10.1 的规范化单测与 §10.2 的 #25–#28（admin 原文 vs app canonical 必须
  40137、不得建第二账号；重复组审计必须 abort）。

### 3.10 D10：能力探测与 UI 降级

- 小程序登录页按 capabilities 渲染：
  - `otp.sms` / `otp.email` 的 `enabled && sendEnabled` 决定 tab 是否可点；
  - 都不可用时显示「登录通道未开通，请联系管理员」，不显示必败表单；
  - `password.enabled` 决定密码 tab；
  - `wechat.enabled=false` 时不渲染基础 openid 卡片；手机号快速验证入口始终不渲染。
- 服务端 50301 的文案要区分「通道关闭」与「供应商未配置」；后者由 capabilities 的
  `configured=false` 提前提示。
- 不把 `getPhoneNumber` 按钮作为任何降级路径。

### 3.11 D11：扫码登录的预留接缝

- 本文不新增扫码路由、不建 ticket/状态机。
- 未来扫码确认端必须复用 `AuthSharedService.generateAuthTokens(payload, deviceId, em, undefined, clientContext)`
  签发 app realm 会话，`clientContext.clientType` 由确认端声明（例如 `miniapp` / `mobile-app`）；
  **禁止**在扫码模块里手写 JWT 或直接写 RT 行。
- 现有 `AuthRoutes` / `SecurityRoutes` 不需要为扫码预留字段；等独立计划再定。
- **后续依赖（不在本文实施）**：admin-web 扫码需要一个已登录的确认端，所有者已拍板新增
  `clientType=admin-mobile`。独立扫码计划必须先补 contract `ClientType` + `CLIENT_TYPE_REALM_MAP`
  - `auth_client_policy` 行 + 端侧壳（realm 归属、`require_*` 档位、RT 通道都要定），再谈
    二维码/轮询状态机；本计划只保留 `generateAuthTokens` 接缝，不提前加枚举。

### 3.12 D12：小程序登录页的最小改动

- B3 把登录页改成「验证码」主卡片 + 「账号密码」tab（B4 才可用）：
  - 顶部说明「使用手机号或邮箱验证码登录」；
  - tab：手机号 / 邮箱；
  - 输入标识 → 发送验证码（60s 倒计时）→ 输入验证码 → 登录；
  - 协议 checkbox + 链接；
  - 删除手机号快速验证卡片与 OPAQUE 用户名/密码卡片；基础 openid 登录卡片仅在
    `wechat.enabled=true` 时显示；不再显示「OPAQUE 不支持」提示；
  - 管理端账号提示：「管理端账号请使用 admin 端登录」。
- B4 增加密码 tab 时复用同一卡片，不新增页面。
- i18n 新增 `miniapp.auth.otp.*` / `miniapp.auth.password.*` / `miniapp.auth.capabilities.*`。
  **语言包真源是后端 `sys_locale`**：小程序启动时 `GET /system/locale/message/{locale}`
  拉取，`apps/miniapp/src/i18n/messages.ts` 只是 `@walnut/utils/i18n-messages` 的 re-export
  （查表/形状判定），**没有**文案。所以 B3 必须同时给
  `apps/server/db/seed/sys_locale.json` 的 zh_CN 与 en_US 两套 `lang_id` 各加 key；只改
  `messages.ts` 运行期会回 key 原文。删除只服务手机号组件 / OPAQUE 的 key 前先确认 `sys_locale`
  没有其它页面引用。
- **协议链接**：用户协议/隐私政策 URL 由小程序静态配置（登录页同目录的常量或 env），
  B3 必须先确认两个 URL 可达；不把 404 链接放进必选 checkbox。服务端仍不存版本（§13 Q8）。

### 3.13 D13：与 Auth 内核重构的衔接

> **背景**：所有者已判定权限模块的根因是 Realm/端/会话判定点分散，另派架构调研
> （`AuthContext` + `RealmGuard` + `AuthPolicyService` + 声明式元数据）。本文不依赖该调研
> 的结论，也不推翻 B2–B4；但本文新增的 guard 接线必须按「过渡形态」设计，避免在旧接缝上
> 再长出一套与统一内核并行的判定。

**过渡 → 目标**：

| 维度       | 本文的过渡形态                                                                                                                                    | 目标形态（架构重构落地后）                                                             |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| 入口声明   | `assertEndpointClientAllowed([...])` + `x-client-type` 散落在 OTP/密码 controller/strategy                                                        | 统一 `@Auth({ realm, clients, sign, cap, risk })` 声明式元数据；`AuthContext` 解析一次 |
| 原生免签   | 新增 `SignFreeNative` 元数据 + SignGuard 分支                                                                                                     | `@Auth({ sign: 'native' })`；SignGuard 只读统一 metadata                               |
| 原生 CAP   | **全局 CapGuard native 策略**（`authDeviceVerified` + 声明 native，覆盖所有 miniapp 受保护端点；`CapFreeNative` 只作 `/auth/signout` 等显式例外） | `@Auth({ cap: 'native-free' })`；CAP 策略统一判定                                      |
| Risk       | 现有 RiskGuard + 设备解析；本文只补风险条目                                                                                                       | `@Auth({ risk: 'native' })`；`AuthPolicyService` 统一档位                              |
| realm 隔离 | OTP `validateIdentity` / 密码 strategy 各自比较 `user.realm`                                                                                      | `RealmGuard` 在 handler 前统一判定；40137 由它产生                                     |
| 错误码     | 40137 由 OTP/密码服务抛出                                                                                                                         | 40137 由 `RealmGuard` 统一抛出；服务层不再重复                                         |

**硬约束**：

1. 本文不新增第二套 `@Auth` 元数据实现，也不把 `SignFreeNative` / `CapFreeNative` 写进
   contract；它们只是 guard 层的过渡键，重构时应被 `@Auth` 吸收并删除。
2. 若架构重构先落地，B2–B4 的 guard 接线（metadata 键、入口白名单、Risk/CAP 条目、
   guard 测试夹具）必须先 rebase 到 `@Auth` / `RealmGuard`；DTO、路由、错误码、服务逻辑
   与测试矩阵可复用，不需要重写。
3. 40137 在重构后仍是对外 wire 码；只是产生点从 OTP/密码服务上移到 `RealmGuard`。
   `generateAuthTokens` 的 40121 继续作为第二道防线，不替代 `RealmGuard`。
4. 不因为「以后会重构」而跳过 B2 的过渡实现；过渡期必须可测、可回滚，并且**不得新增
   第三处 realm 比较**——统一调用 §3.2 的同一个 helper，重构时只删调用点。
5. 架构重构批次必须把本文 §10.2 的跨 realm 用例（#5/#6/#18）纳入 `RealmGuard` 的回归集；
   若错误码/文案变化，先走 §3.2 的五层同步，再改 guard。
6. `RealmGuard` / `AuthContext` 必须覆盖 **JwtFree 登录入口**（OTP send/verify、password
   login），不能只挂在 JWT 之后；登录链的 realm 由 `clientType` 推导，`RealmGuard` 要在
   handler 前产生 40137。否则重构后 OTP/password 登录仍绕过统一判定，本文的过渡检查
   永远删不掉。
7. CAP 预认证的 native 策略（§4.7.1）在重构后由 `AuthPolicyService` 裁决；`CapGuard`
   里不得保留第二套「声明 native 就跳过」的分支。

## 4. 接口契约

### 4.1 路由

| 方法 | 路径                                   | 状态        | 说明                                                                                   |
| ---- | -------------------------------------- | ----------- | -------------------------------------------------------------------------------------- |
| POST | `/auth/otp/send`                       | 改          | 白名单加 `miniapp`；body `{ type, identifier }`；header `x-client-type: miniapp`       |
| POST | `/auth/otp/verify`                     | 改          | 白名单加 `miniapp`；body `{ type, identifier, verifyCode, clientType? }`               |
| GET  | `/auth/app/capabilities`               | 新增        | 公开只读能力探测                                                                       |
| POST | `/auth/app/password/login`             | 新增（B4）  | `{ type, identifier, password }`                                                       |
| POST | `/auth/app/password/set`               | 新增（B4）  | `{ password, reauthToken }`，JWT + Device + Sign                                       |
| POST | `/auth/app/password/change`            | 新增（B4）  | `{ currentPassword, newPassword }`，JWT + Device + Sign                                |
| POST | `/auth/app/password/reauth/otp/send`   | 新增（B4）  | `{ type }`，向本人已验证身份发码，purpose 固定 `reauth`（与现有 `sendReauthOtp` 一致） |
| POST | `/auth/app/password/reauth/otp/verify` | 新增（B4）  | `{ type, verifyCode }` → `{ reauthToken, expiresIn }`                                  |
| POST | `/auth/wechat/*`                       | 保留 legacy | `app.auth.wechat.authEnable=0` → 50301；不扩                                           |

新增 contract 常量：**B2 先加 `APP` + `APP_CAPABILITIES`**（B3 的 capabilities 消费要用）；
B4 再加 `APP_PASSWORD_*`。不要把 capabilities 常量拖到 B4。

```ts
export const AuthRoutes = {
  // ...
  APP: '/auth/app',
  APP_CAPABILITIES: '/auth/app/capabilities',
  APP_PASSWORD_LOGIN: '/auth/app/password/login',
  APP_PASSWORD_SET: '/auth/app/password/set',
  APP_PASSWORD_CHANGE: '/auth/app/password/change',
  APP_PASSWORD_REAUTH_OTP_SEND: '/auth/app/password/reauth/otp/send',
  APP_PASSWORD_REAUTH_OTP_VERIFY: '/auth/app/password/reauth/otp/verify',
} as const
```

新增 `/auth/app/**` 路由必须同时改三张登记表，否则门禁会红或静默 fail-open：

1. `apps/server/libs/guards/src/guards/risk.sensitivity.ts`（`/auth/**` 全量扫描对账；
   fail-close 集合还被 `risk.sensitivity.spec.ts` 逐条钉死）；
2. `apps/server/apps/api/test/architecture/data-scope-system-channel.registry.ts`
   （controller 使用 `@WalnutAdminDecoratorDataScopeSystemChannel()` 时）；
3. `apps/server/openapi.json` + `packages/generated/api-types/src/schema.d.ts`（导出/重生成）。

### 4.2 OTP send / verify

**send**：

- 守卫：`JwtFree`（class）+ **`SignFreeNative`（新）**；CAP 走 §4.7.1 A 的全局策略
  （`CapFreeNative` 可保留作显式标记）；`OtpSendFunctionalGuard`；动态限流；`AuthLog(OTP)`
  （如加，见 §3.8 的拦截器时序）；`DataScopeSystemChannel`。
- 允许端：`admin-web` / `admin-desktop` / `miniapp`。
- 处理：
  1. `resolveClientContext(req)`；
  2. `assertEndpointClientAllowed(context, [ADMIN_WEB, ADMIN_DESKTOP, MINIAPP])`；
  3. `normalizeLoginIdentifier`（app 与 admin 都走同一个函数，见 §3.9）；
  4. `OtpService.sendVerifyCode(type, normalized, language, context)`：
     - 查 identity（含 alias 变体）；不存在且 `newUserSignup=0` → 记 warn + 返回 `true`（不发码）；
     - 否则走 `OtpSharedService.sendVerifyCode`；
  5. 返回 `true`（不区分已发/静默）。
- 错误：40099（非法 type/标识）、42900/42901（限流）、50301（通道关闭）、50302（供应商不可用，若可判定）。
- **原生客户端验收**：只用 `x-client-type: miniapp` + `x-device-id: d1_...`，**不带任何
  cookie**；RiskGuard 必须从 header 解析 deviceId，CAP 走 §4.7.1 A 的全局策略（或显式
  `CapFreeNative`），Sign 走 `SignFreeNative`。现有 `WalnutApiClient` 会做设备/CAP/签名三步
  握手并回传 cookie jar，**不能**作为这条链路的验收。

**verify**：

- 守卫：`JwtFree` + `SignFreeNative`；CAP 走 §4.7.1 A 的全局策略（`CapFreeNative` 可保留）；
  `OtpFunctionalGuard`；`OtpGuard`（passport-local）；`AuthLog(OTP)`；`WalnutTx`；
  `DataScopeSystemChannel`。
- 允许端：同上。
- 处理：
  1. strategy 解析 clientContext → 白名单；
  2. 规范化标识；
  3. 设置审计标识（app realm 摘要）；
  4. `verifyCode(type, normalized, code)`（失败 40000，达到上限锁码）；
  5. `validateIdentity(type, normalized, language, deviceId, clientType)`：
     - `withWalnutRlsTransaction(SYSTEM_SETTINGS)`；
     - advisory lock（canonical `valueHash`）；
     - 查 identity（canonical + §3.9 alias 变体）：
       - 存在 → 查 user；user 缺失 → **50001**（数据完整性，记 error）；`user.realm !== entryRealm` → 40137；
       - 不存在 → `newUserSignup` 判定；先做 cross-format 冲突检查（admin 命中 → 40137）；
         `getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser`；
     - 建 identity（app realm 带 metadata；`ON CONFLICT DO NOTHING`；自动注册分支 0 行时
       按 §3.3 回滚后新事务重试，不能留下孤儿 user）；
  6. controller 传给 `authWithOtp` 的 identifier 也必须是**规范化后**的值（或在
     `OtpService` 内再 normalize 一次）→ `generateAuthTokens`（clientContext；RT 行
     miniapp）；`authWithOtp` 的 `removeVerifyCode` 按 identifier 清 visitor 码缓存，
     用原文会留下未删的码；
  7. `verifyIdentity`；
  8. 返回 `AuthSuccessDTO`（`accessToken` / `sessionKey` / `refreshToken?` / `clientType`）。
- 错误：40000（码错）、40108（禁止注册）、40137（跨 realm）、40104（封禁）、50001（identity 存在但 user 缺失）、40101/40120/40121/40122/40123/40124（签发链）、42901、50301。

**admin 兼容**：不传 `x-client-type` 的旧客户端仍按 `admin-web`；浏览器/桌面壳仍走签名；
`OtpSendDTO` / `OtpVerifyDTO` 字段不变；admin 用户的正常 OTP 登录路径不变。唯一的行为变化是
「admin 入口 + app 用户的标识」从 40121/observe 变成 40137——这是安全修复，§12 会写。

### 4.3 capabilities

```ts
// 响应（示例，布尔值）
interface IWalnutAppAuthCapabilities {
  password: { enabled: boolean }
  otp: {
    sms: { enabled: boolean; sendEnabled: boolean; configured: boolean }
    email: { enabled: boolean; sendEnabled: boolean; configured: boolean }
  }
  wechat: { enabled: boolean; legacy: true }
}
```

- 守卫：`JwtFree` + `SignFree` + `CapFree` + `DeviceFree`；轻量限流（每 IP）。
- 数据来源：`OtpSettingService`（email/sms）、`AppTechCacheAppSettingsService`（password/wechat）、
  `ConfigService`（供应商凭据是否存在）。
- 不读任何用户标识；不返回密钥/模板/供应商账号。
- 缓存：设置本身已有缓存；端点不做额外缓存，避免开关切换后长时间不一致。
- 登记：`risk.sensitivity.ts` 必须显式登记 `GET /auth/app/capabilities` 为 **fail-open**
  （只读开关、不校验凭据）；`/auth/**` 扫描对账会强制这条。

### 4.4 账号密码（B4）

**login**：

- 守卫：`JwtFree` + `SignFreeNative`；Device 必须；CAP 走 §4.7.1 A 的全局策略
  （`CapFreeNative` 可保留）；动态限流；`FunctionalGuard(app.auth.password, 'authEnable')`；
  `AuthLog(APP_PASSWORD)`；`DataScopeSystemChannel`。
- Body：`{ type: 'sms' | 'email', identifier: string, password: string }`。
- Strategy：
  1. 解析 clientContext，允许 `miniapp`；
  2. `normalizeLoginIdentifier`（与 admin 同一函数）；
  3. 设置审计摘要（app realm）；
  4. **短事务**读 identity（手机/邮箱，含 alias 变体）+ user；再按
     `getValueByUserIdTypeAndPurpose(userId, 'password', 'login', em)` 读 password 密文
     （`select:false` 的 addSelect 通道；`findByUserIdTypeAndPurpose` 不带 `value`）。
     **不在 KDF 期间持有连接**；
  5. 不存在/无密码/格式不是 `app-password-v1` → 跑一次假校验（常数时间）→ 40103；
  6. 校验口令（Argon2id/scrypt）→ 失败 40103；
  7. `user.realm !== 'app'` → 40137；状态/角色 → 40104；
  8. 返回 `{ userId }`。
- Controller：`@WalnutTx()` → 重新读 user / 组装 payload（`getAccessTokenPayloadWhenUserExisted`）
  → `generateAuthTokens`（clientContext=miniapp）→ `AuthSuccessDTO`。
- 错误：40099、40103、40104、40137、42901、50301。

**set**：

- 守卫：JWT + Device + Sign(miniapp) + `FunctionalGuard(app.auth.password, 'authEnable')`；
  app realm only；`@WalnutTx()`。
- Body：`{ password, reauthToken }`。
- 处理：消费 reauth ticket（operation=`app-password-set`，绑定 userId/deviceId/sid，TTL
  300s）→ **先读现有 password 行**；若 `metadata.format !== 'app-password-v1'`（OPAQUE 行）
  → 40103，不覆盖 → 否则 `upsertIdentity(type='password', purpose='login',
  metadata.format='app-password-v1')` → bump 授权版本 → 用 `AuthSignoutService` 的
  `user-kick-other` 撤销其它会话（保留当前 sid）→ 返回 `true`。
- **ticket 失败码是 40103，不是 40119**：现有 `AuthPasswordService.consumeReauthTicket` 的
  `invalidReauthTicket()` 返回 `WalnutAdminExceptionInvalidCredential`（40103），不区分
  「不存在 / 已消费 / 过期 / 错 operation」。B4 二选一（§13 Q12）：
  1. **推荐**：扩展 `AuthPasswordService`，加 `APP_PASSWORD_SET='app-password-set'` 到
     `AUTH_REAUTH_OPERATION`，app controller 直接复用它，文档/测试统一按 40103；
  2. 提取独立 `AuthReauthTicketService`，由它定义 app 侧错误码（若坚持 40119，必须在该
     service 里显式抛，并给 OPAQUE 路径保留 40103 的兼容映射）。
     不要在两个服务里各写一套 ticket 键/TTL。
- 错误：40000（口令不合规）、40103（缺/过期/错操作的 reauth ticket）、40122（非 miniapp）、42901、50301。

**change**：

- 守卫同上；Body `{ currentPassword, newPassword }`。
- 校验当前口令（与登录同一 KDF）→ upsert → bump → 撤销其它会话。
- 错误：40103（当前口令错）、40000（新口令不合规）、42901、50301。change 不要求 reauth
  ticket（已有当前口令证明）；若产品要求双证明，再按 set 的 ticket 路径加。

**reauth/otp/send|verify**：

- 守卫：JWT + Device + Sign(miniapp) + `FunctionalGuard(app.auth.password, 'authEnable')`；
  app realm only。**必须与 `opaque.user.controller.ts:414-459` 对齐 OTP 开关/限流**：
  - send 挂 `@OtpDecoratorSendFunctionalGuard()` + `@OtpDecoratorThrottle(OtpSettingService)`；
  - verify 挂 `@OtpDecoratorFunctionalGuard()` + `@OtpDecoratorThrottle(OtpSettingService)`
    （verify 用 `OtpFunctionalGuard` 读 `authEnable`，不是 send 的 `sendEnable`）；
  - 两个 guard 都读 body `type`；DTO 的 `type` 必填，非法值由 ValidationPipe 40099；
  - 缺任一个都会让 app 密码 reauth 绕过 `app.auth.phone`/`app.auth.email` 的开关与限流，
    与 admin OPAQUE reauth 行为分叉。
- send：按 `type` 取本人 `login` 身份的明文标识（`getValueByUserIdTypeAndPurpose` +
  `decryptValue`；现有 `AuthPasswordService.resolveVerifiedLoginIdentity` 已做，且要求
  `verified=true` / `status=true`）→ `OtpSharedService.sendVerifyCode(type, identifier, lang,
  userId, AUTH_OTP_PURPOSE.REAUTH)`。**purpose 固定字符串 `'reauth'`**，不是
  `'app-password-reauth'`；`sendReauthOtp` 已经是这个口径。失败/不存在 → 40000
  `business.auth.noVerifyMethodAvailable`（不泄露）。
- verify：用 `OtpSharedService.verifyCode(type, identifier, code, userId, 'reauth')` 或现有
  `AuthPasswordService.verifyReauthOtp`；**不要**用
  `SysUserIdentitySharedService.verifyOtpCode`——它会拼 `identity:${purpose}` 前缀，与 send 的
  `reauth` 不一致，码永远验不过。成功后 `issueReauthTicket(..., 'app-password-set')`。
- TTL：复用 `AUTH_REAUTH_TICKET_TTL_SECONDS = 300`；ticket 绑定 userId + deviceId + sid，
  消费即删（GETDEL）。现有「未绑定 operation 的票」是由 `assertReauthTicket`（start 腿）首次
  绑定的；app 端点没有 start 腿，所以 **issue 时必须直接写 `app-password-set`**，不要依赖
  消费时绑定。
- 返回 `{ reauthToken, expiresIn: 300 }`。

### 4.5 DTO 草案

```ts
// OTP：不新增字段；verify 沿用现有 clientType?
export class OtpSendDTO {
  type: IOtpType // 'email' | 'sms'
  identifier: string
}

export class OtpVerifyDTO extends IntersectionType(OtpSendDTO, IdentityVerifyDTO) {
  clientType: IWalnutAdminClientType // optional
}

// B4
export class AppPasswordLoginDTO {
  type: IOtpType
  identifier: string
  password: string
}

export class AppPasswordSetDTO {
  password: string
  reauthToken: string
}

export class AppPasswordChangeDTO {
  currentPassword: string
  newPassword: string
}
```

所有密码字段只在请求体出现，永不进日志/审计/错误消息；DTO 不提供回显。

### 4.6 legacy 微信端点

| 端点                        | 状态   | 行为                                       |
| --------------------------- | ------ | ------------------------------------------ |
| `/auth/wechat/login`        | legacy | `authEnable=0` → 50301；打开后历史行为不变 |
| `/auth/wechat/phone`        | legacy | 同上；个人主体下微信手机号 code 不可得     |
| `/auth/wechat/bind`         | legacy | 依赖 `phoneCode` step-up；OTP 用户不可用   |
| `/auth/wechat/unbind`       | legacy | 同上                                       |
| `/auth/wechat/phone/change` | legacy | 同上                                       |
| `/auth/wechat/status`       | legacy | 只读绑定状态；小程序 UI 不展示             |

本文不删除这些端点/表/测试；只在注释、文档、路线图里标 legacy，并把默认开关保持 0。

### 4.7 守卫与签名矩阵（含原生预认证通道）

| 端点                                   | JWT  | Device                          | Risk                     | Sign                              | CAP                                                              | 说明                                              |
| -------------------------------------- | ---- | ------------------------------- | ------------------------ | --------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------- |
| `/auth/otp/send`                       | Free | 必须（cookie 或 `x-device-id`） | fail-open                | 浏览器必须；原生 `SignFreeNative` | admin-web 必须；原生 §4.7.1 A 全局策略（可显式 `CapFreeNative`） | 发送端不签发                                      |
| `/auth/otp/verify`                     | Free | 必须（同上）                    | **fail-close**           | 同上                              | 同上                                                             | 登录                                              |
| `/auth/app/capabilities`               | Free | Free                            | fail-open                | Free                              | Free                                                             | 公开只读                                          |
| `/auth/app/password/login`             | Free | 必须                            | **fail-close**           | 原生 `SignFreeNative`             | 原生 §4.7.1 A 全局策略（可显式 `CapFreeNative`）                 | B4                                                |
| `/auth/app/password/set / change`      | 必须 | 必须                            | **fail-close**           | miniapp signKey                   | 原生：CAP 预认证 native 策略（推荐 A，§4.7.1）                   | B4                                                |
| `/auth/app/password/reauth/otp/send`   | 必须 | 必须                            | fail-open                | miniapp signKey                   | 原生：同上（推荐 A）                                             | B4                                                |
| `/auth/app/password/reauth/otp/verify` | 必须 | 必须                            | **fail-close**           | miniapp signKey                   | 原生：同上（推荐 A）                                             | B4                                                |
| `POST /auth/signout`                   | Free | **DeviceFree**                  | 现有（未改）             | `SignFree`（已有）                | **显式例外：加 `CapFreeNative`（§4.7.1 边界）**                  | 已有端点；P1；无 cookie 原生登出不能被 CAP 拦     |
| `/security/sign/miniapp/key`           | 必须 | 必须                            | **fail-close**（已登记） | `SignFree`（已有）                | `CapFree`（已有）                                                | 已有端点；B2 只修 Risk 设备解析并加无 cookie 回归 |

**`SignFreeNative` 的实现**：在 `sign.guard.ts` 增加元数据键与
`WalnutAdminGuardSignFreeNative()`；`canActivate` 在现有 `signFree` 判断之后，解析
**声明端**（`resolveClientContext(req).clientType`），若 `signFreeNative &&
!isBrowserClientType(clientType)` 直接放行；浏览器/桌面壳不受影响。不要改
`resolveGuardRequestClientType` 的「匿名默认 admin-web」——那是 CAP/Sign/Device 的安全档位。
单测覆盖：admin-web + 元数据仍验签；miniapp + 元数据跳过；miniapp 无元数据仍 40112。

**`CapFreeNative` 的实现**：在 `cap.decorator.ts` 增加独立元数据键与
`WalnutAdminGuardCapFreeNative()`；`cap.guard.ts` 在现有 `capFree` 判断之后：
解析声明端（`resolveClientContext`），仅 `!isBrowserClientType(declaredClientType)` 放行；
admin-web/admin-desktop **继续**走 requireCap + token 硬校验。声明端在认证前不可验证，但它
只用于兑现「原生端 `require_cap=false`」这条服务端策略；OTP/密码端点仍需 realm 白名单、
设备校验与限流，不能把 `x-client-type: miniapp` 当成身份。
`SignFreeNative` / `CapFreeNative` 解析声明端时用**不抛错**的只读 helper（非法值回落
admin-web，继续走验签/CAP），不要把 guard 变成新的 40099 抛出点 —— 入口白名单负责 40099。

**RiskGuard 的设备解析（P0）**：`risk.guard.ts` 现在用
`getWalnutAdminCookie(request, DEVICE_ID)`，只带 `x-device-id` 的原生请求拿不到设备 →
在 fail-close 端点（`/auth/otp/verify`、`/auth/app/password/login|set|change`、
`reauth/otp/verify`、`/security/sign/miniapp/key`）直接 40667。B2 改成统一 helper：
`const deviceId = getWalnutAdminDeviceId(request)`（cookie 优先、header 回落；
DeviceGuard 已经校验过 `d1_` 形态与库行，Risk 只消费）。不要在每个 guard 里各写一套
cookie/header 读取。

**CAP 的设备读取**：`cap.guard.ts` 的 token 缓存仍用 cookie deviceId；原生请求在 §4.7.1
的 native 策略分支提前放行（`CapFreeNative` 或全局策略），不会走到 token 校验。
admin-web 行为不变。

**登记面**：新增 `/auth/app/**` 必须同步
`apps/server/libs/guards/src/guards/risk.sensitivity.ts`：
`GET /auth/app/capabilities` → fail-open；`POST /auth/app/password/login|set|change` →
fail-close；`reauth/otp/send` → fail-open；`reauth/otp/verify` → fail-close。
`risk.sensitivity.spec.ts` 会扫描 `/auth/**` 全量路由并把 fail-close 集合逐条钉死——
新增路由漏登记直接红，改分级必须同时改 spec。

#### 4.7.1 CAP 预认证 native 策略（P0，2026-12-12 评审）

**问题**：全局顺序是 Device → Risk(pre) → Cap(pre) → JWT；`client-profile.ts` 的
`resolveGuardRequestClientType` 在未登录时**恒定 admin-web**，而 `admin-web` 的
`require_cap=true`。`CapFreeNative` 只加在 OTP / password login 不够：登录后所有 miniapp
受保护请求（`/auth/permissions`、`/system/user/me`、B4 set/change/reauth、legacy
`/auth/wechat/bind|unbind|phone/change|status`）在 CAP 预认证阶段仍是「匿名 admin-web」，
会在 40117 被拦。§4.7 原「已登录走端策略（miniapp 不要求）」在**预认证阶段不成立**。

**二选一**：

- **A（推荐）全局 CapGuard native 策略**：`DeviceGuard` 校验通过后在 request 上写
  `request.authDeviceVerified = true`（或等价标记）。**只在 DeviceGuard 完成 `d1_` 形态 +
  缓存/库 + 封禁/锁定/IP 校验后写入；`DeviceFree` / `requireDevice=false` 的提前返回不写**，
  CapGuard 因此对这些请求 fail-closed 继续 CAP。`CapGuard` 在 `capFree` 之后、token 校验之前：
  1. 用**只读、不抛错**的声明端 helper 读 `x-client-type`（非法值回落 admin-web）；
  2. 若 `!isBrowserClientType(declared)` 且 `request.authDeviceVerified === true`，跳过 CAP；
  3. `admin-web` / `admin-desktop`（含未声明 → 默认 admin-web）继续走 CAP token 硬校验。
     这样所有 miniapp 受保护端点一次覆盖，不用逐端点加 `CapFreeNative`；登录端点上的
     `CapFreeNative` 可保留为显式意图，也可删除，行为由全局策略兜底。
- **B（不推荐）逐端点 `CapFreeNative`**：给所有 miniapp 受保护端点加装饰器。清单包括
  `/auth/permissions`、`/system/user/me`、`/auth/refresh`（若 CAP 预认证命中）、B4
  set/change/reauth、legacy WeChat bind/unbind/phone/change/status，以及未来所有 app 业务
  端点。成本高且容易漏；新增端点漏加就回到 40117。

**残余风险（不要假装 CAP 仍生效）**：匿名请求可以 `GET /system/device/initial` 拿一个合法
`d1_` 设备，再自报 `x-client-type: miniapp`，从而跳过 CAP。CAP 对「声明 native 的请求」
不再是有效防线；补偿控制是 DeviceGuard 的设备存在/封禁/锁定/IP 漂移校验、Risk 分级、
OTP 发送/验证限流与日预算、密码失败限流、realm 白名单、审计。若要恢复 CAP 保护，必须
走「客户端证明」（signKey / attestation），不在 B2 范围。该残余风险同样适用于 B 方案：
逐端点豁免仍基于自报 header，不会更强。

**边界：`@DeviceFree` 不在方案 A 覆盖范围（P1）**：方案 A 依赖 `DeviceGuard` 真正执行并写
`authDeviceVerified`；`@DeviceFree` 在 `canActivate` 开头直接 `return true`，**不会**写
marker，因此 CAP 仍会拦。具体 P1：`POST /auth/signout` 是 `SignFree + JwtFree + DeviceFree`
且**不是** `CapFree`；miniapp 无 cookie 只带 AT/RT + `x-device-id` 时，CAP 预认证按匿名
admin-web → 40117，客户端本地清态但服务端 `auth_refresh_token` 行**未 revoked**。

修复二选一：

1. **推荐（最小）**：给 `/auth/signout` 加 `CapFreeNative`（显式例外：登出是终端清理，
   不应被 CAP 拦住 RT 撤销）；审计/限流仍由 Risk/Throttler 兜底。
2. **通用**：让 `DeviceFree` 在「提供了合法 `d1_` device」时 **best-effort** 校验并置
   `authDeviceVerified`，不改变 `DeviceFree` 的「不要求设备」语义：缺失/非法/校验失败仍
   放行但**不置 marker**（不能抛设备异常，否则会把 `/system/device/initial` 等引导端点
   打死）。选这条后，DeviceFree + 合法 device 的请求才被方案 A 覆盖；无 device 的
   DeviceFree 请求仍 40117。

无论选哪条，**都要补 #35**：miniapp signout 成功且 `auth_refresh_token.revoked=true`
（或行已删除）。K 落地后，signout 例外由 `@Auth`/`AuthPolicyService` 表达，不要保留
第二套 `CapFreeNative` 语义。

**与 Auth 内核重构（K）的衔接**：若 K 先落地，CAP 预认证策略由 `AuthPolicyService` 统一
裁决（`@Auth({ cap: 'native-free' })` / 原生策略），B2 的 `CapGuard` 分支必须 rebase 到 K，
**不要**在 `CapGuard` 里再写第二套策略。本节只描述过渡实现，见 §3.13 / §12.5。

**测试**：见 §10.2 #31–#35。

## 5. 数据流

### 5.1 手机 OTP 首登（新 app 用户）

```mermaid
sequenceDiagram
  participant MP as 小程序
  participant API as API
  participant R as Redis
  participant DB as PostgreSQL
  participant SMS as 短信供应商
  MP->>MP: ensureDeviceRegistered()
  MP->>API: POST /auth/otp/send {type:sms, identifier}
  Note over MP,API: 仅 x-client-type: miniapp + x-device-id，无 cookie；<br/>Risk 从 header 取设备，CAP/Sign 走 native 免检
  API->>API: 规范化标识 + 限流/冷却
  API->>DB: 查 identity(login)
  API->>R: 写验证码 / 失败计数
  API->>SMS: 发送短信（异步队列）
  API-->>MP: 200 true
  MP->>API: POST /auth/otp/verify {type:sms, identifier, verifyCode}
  API->>R: 原子消费验证码
  API->>DB: advisory lock + 查/建 user + identity
  API->>DB: 写会话/RT 行（realm=app, ct=miniapp）
  API-->>MP: AT + sessionKey + refreshToken
  MP->>MP: 落 AT/RT/sessionKey
  MP->>API: 首个受保护请求前 ensureSignKey()
  API-->>MP: signKey/signKeyId/expiresAt
```

### 5.2 邮箱 OTP 与已有用户

只有通道（email/sms）和 identity type（emailAddress/phoneNumber）不同；流程同 §5.1。
已有 app 用户：不建 user/identity，只把 identity 标记 `verified` 并签发。admin 用户：
在 `validateIdentity` 的 realm 比较处 40137，事务回滚，不签发。

### 5.3 跨 realm 拒绝

```text
send:  200 true（是否真发码不暴露）
verify: 验证码正确 → 查 identity → user.realm=admin → 40137
        → 回滚（若新用户分支尚未提交）→ 无 AT/RT/sessionKey
```

发送端不为跨 realm 标识单独返回错误；否则匿名端点会变成「这个手机号是否属于 admin」的
探测器。

### 5.4 账号密码登录（B4）

```mermaid
sequenceDiagram
  participant MP as 小程序
  participant API as API
  participant DB as PostgreSQL
  MP->>API: POST /auth/app/password/login {type, identifier, password}
  Note over MP,API: 仅 x-client-type + x-device-id，无 cookie
  API->>API: 规范化 + 限流（KDF 之前）+ 审计摘要
  API->>DB: 短事务读 identity/user；password 走 getValueBy... 的 addSelect
  API->>API: Argon2id/scrypt 校验（假校验兜底）
  alt 口令正确且 realm=app
    API->>DB: 写会话/RT（realm=app）
    API-->>MP: AT + sessionKey + refreshToken
  else 任一步失败
    API-->>MP: 40103（统一）
  end
```

### 5.5 设置/修改密码（B4）

```text
OTP 登录 → POST /auth/app/password/reauth/otp/send {type}
        → POST /auth/app/password/reauth/otp/verify {type, code}
        → { reauthToken, expiresIn }
        → POST /auth/app/password/set {password, reauthToken}
        → upsert password identity + bump av + 撤销其它会话
```

### 5.6 扫码登录预留

未来扫码确认端只调用 `AuthSharedService.generateAuthTokens`，并传入确认端的
`clientContext`（`clientType=miniapp|mobile-app`）。本文不新增 ticket、不新增路由、
不写轮询/SSE 状态机。

## 6. 错误码

### 6.1 新增与复用

| 码          | 名称                                           | 触发                                                                                        | 客户端动作                 | 是否泄露账号存在            |
| ----------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------- | -------------------------- | --------------------------- |
| 40137       | `UNAUTHORIZED_IDENTITY_REALM_CONFLICT`（新）   | 标识已属于另一 realm，且验证码/口令已验证                                                   | 换对应端登录或联系管理员   | 仅对持有验证码/口令的人可见 |
| 40103       | `UNAUTHORIZED_INVALID_CREDENTIALS`             | 密码登录未知标识/无密码/口令错/OPAQUE 格式；**reauth ticket 缺失/过期/已消费/错 operation** | 重新输入 / 重新 OTP 再认证 | 否（统一）                  |
| 40104       | `UNAUTHORIZED_ACCOUNT_BANNED`                  | 用户/角色停用                                                                               | 联系管理员                 | 仅在凭证正确后              |
| 40108       | `UNAUTHORIZED_SIGNUP_BANNED`                   | 未知标识 + `newUserSignup=0`                                                                | 联系管理员                 | 发送端静默，验证端才可能    |
| 40119       | `UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED` | 通用敏感操作 step-up（`/security/sensitive/*`）；**不用于 app 密码 set/change**             | 弹 step-up                 | 是登录态操作，不涉及枚举    |
| 40122       | `UNAUTHORIZED_CLIENT_NOT_ALLOWED`              | 端点不允许该 clientType                                                                     | 换端                       | 否                          |
| 40121       | `UNAUTHORIZED_CLIENT_MISMATCH`                 | token/会话/端三方不一致                                                                     | 重新登录                   | 否                          |
| 40000       | `BAD_REQUEST`                                  | 验证码错/参数错                                                                             | 重试                       | 否                          |
| 40099       | `BAD_REQUEST_DATA_ERROR`                       | clientType/标识格式非法                                                                     | 修正请求                   | 否                          |
| 42900/42901 | 限流                                           | 发送/验证/密码失败超限                                                                      | 按 Retry-After 重试        | 否                          |
| 50301       | 端点关闭                                       | 通道 `authEnable/sendEnable=0`                                                              | 提示未开通                 | 否                          |
| 50302       | 依赖不可用                                     | 供应商不可用                                                                                | 稍后重试                   | 否                          |
| 50001       | 数据库错误                                     | identity 存在但 user 缺失 / 唯一冲突未收敛 / 规范化迁移发现重复组                           | 告警排查                   | 不暴露细节                  |

> 40137 的「五层同步」清单见 §3.2；只改 contract 不改 ErrorMap/i18n/文档会让演练与门禁先红。
> 40137 是**过渡错误码**：Auth 内核重构落地后由 `RealmGuard` 统一产生（见 §3.13），
> 产生点变化不改 wire 码与客户端映射。
> 40119 不再承担 app 密码 ticket 语义：`consumeReauthTicket` 现在抛 40103，计划沿用，
> 不为了让旧文案成立去改 OPAQUE 端点行为。

### 6.2 40136 与 legacy

- 40136 只保留给 `/auth/wechat/*` 的「手机号属于 admin 用户」历史语义；本文新端点不用。
- 基础 openid 关闭时返回 50301（端点不可用），不是 40136。
- 40125–40130 仍无定义；不虚构。

## 7. 防滥用与成本

### 7.1 发送端

| 维度       | 限制                                     | 作用域                  | 备注                                   |
| ---------- | ---------------------------------------- | ----------------------- | -------------------------------------- |
| 标识冷却   | 60s                                      | app realm               | `SET NX EX 60`，键含摘要；admin 不强制 |
| 标识 + IP  | `sendLimit` / `sendTtl`（默认 5 / 600s） | 现有 `OtpThrottleGuard` | tracker 用规范化标识                   |
| IP 全局    | 例如 20 / 10min                          | app realm               | 防单 IP 轰炸多标识                     |
| 设备       | 例如 10 / 10min                          | app realm               | `deviceId` 服务端签发                  |
| 标识全局   | 例如 5 / 小时、10 / 天                   | app realm               | 与 IP 解耦，防换 IP                    |
| 通道日预算 | `dailyLimit`（0=不限）                   | 全站                    | 达到后 42901 + warn 80%                |

发送端始终返回 `true`；静默 no-op（未知标识 + 关闭注册）也计入限流。**不**因跨 realm
返回不同错误。

**多维限流的落点（B2 必须写进实现，不能只写「例如」）**：

- 冷却：`AUTH:OTP:COOLDOWN:<channel>:<digest>`，`SET key 1 NX EX 60`；返回 null 即命中，
  抛 42901。不要先 GET 再 SET（并发下会双发）。
- 标识 + IP：现有 `OtpThrottleGuard` 的 tracker 改成 `${canonicalIdentifier}:${ip}`；
  计数窗口由 `sendLimit/sendTtl` 决定，blockDuration 与 ttl 同步（现有 guard 已这么做）。
- IP 全局 / 设备 / 全标识：`AUTH:OTP:SEND:<dimension>:<channel>:<value>`；
  `INCR` + 首次计数时 `PEXPIRE`，用 Lua 脚本或 cache 层的原子 `incrementWithTtl` 收口；
  **禁止** `GET → +1 → SET`。
- 日预算：`AUTH:OTP:BUDGET:<channel>:<UTC day>`，`INCR` + `EXPIRE 172800`；80% warn，
  100% 42901 + error（不含标识原文，只含摘要/通道/计数）。
- **42900 vs 42901**：42900 留给全局 `ThrottlerGuard`（按 IP 的请求频率）；OTP 自定义维度
  （冷却/标识/IP/设备/全标识/预算）统一 42901。客户端按 `Retry-After` 或响应 `meta`
  里的 `retryAfterSec` 退避；不要把 42901 当终态清会话。
- **存储边界**：现有 `OtpThrottleGuard` 继承 `@nestjs/throttler`，默认是**进程内存储**
  （`ThrottlerConfigService` 明确单实例前提）；本文新增的冷却/全局/设备/预算维度必须走
  Redis 原子计数。不要把「进程内 count」当成跨实例配额；扩副本前先按
  `ThrottlerConfigService` 头注释先统一存储，否则实际限额会按副本数放大。

### 7.2 验证端

- 验证码：`OTP_MAX_VERIFY_ATTEMPTS=5`；达到后删码/锁；重放由 `takeIfValueWithAttempts`
  的 GETDEL 语义保证一次性。
- app realm 每标识失败锁：例如 10 次/小时 → 42901；防止「重发 → 再猜」绕过单码 5 次。
- 密码：每标识 + IP + 设备失败计数；例如 10 次/15min 锁 15min；指数退避；统一 40103。
- 密码 KDF 前先做限流，避免 CPU DoS；未知标识也跑一次假校验，降低时序差异。

### 7.3 验证码 / 来源证明

- **B2 不引入图形验证码**：小程序运行期没有标准 WebAssembly，cap.js 不可用；引入图片
  captcha 需要新组件、存储与可访问性设计，收益不抵成本。
- **不要求 `wx.login` code**：那会把「不依赖微信资质」的 OTP 重新绑到微信 API 可用性上；
  且 `wx.login` 对 SMS 轰炸不是强证明。若未来出现大规模滥用，再评估「可选 code 作为
  风控信号 + 每 openid 配额」，不进入 B2。
- 当前防线是「标识/IP/设备/全标识/日预算 + 冷却 + 失败锁」；对分布式换 IP 攻击，全标识
  与日预算是主闸。

### 7.4 成本与告警

- `dailyLimit` 按通道（sms/email）计数；键 `AUTH:OTP:BUDGET:<channel>:<UTC day>`，TTL 2 天。
- 80% 打 warn（含通道/计数/阈值，不含标识）；100% 拒绝并打 error。
- `[AuthAudit]` 结构化日志已有计数快照；不新增 Prometheus 依赖。运维按日志行告警。
- Bull 失败 job 保留 payload 的 PII 风险见 §13。

## 8. 开关、降级与诊断

### 8.1 上线顺序

0. **标识规范化**：先跑 `pnpm walnut db:audit:login-identifiers --pg-db <target>`；重复组交 owner
   人工处理后再跑 `pnpm walnut db:migrate:login-identifiers --pg-db <target> --apply --yes`
   （默认 dry-run；口径见 §3.9）。这一步在 app OTP 开放前完成；命令不默认连 dev 库。
1. 迁移/seed：`app.auth.password`（B4）、`app.auth.phone` / `app.auth.email` 的
   `dailyLimit: 0`；`sys_log_auth` CHECK 加 `password`（B4）；`sys_auth_type` 加 `password`
   （`sys_dict_data` + `sys_locale` 的 `dict.sys_auth_type.password` 两种语言）。
2. **先核对现网/seed 的通道开关**：代码缺省是 0，但 `apps/server/db/seed/app_setting.json`
   当前是 `authEnable=1`、`sendEnable=1`、`newUserSignup=0`。B2 发布前二选一：
   - 先关 `authEnable/sendEnable` 发布，再按灰度打开；或
   - 明确接受「发布即可发送」，仅靠 `newUserSignup=0` 限制建号。
     不能写「默认 0 等运营打开」——那与 seed 不符。
3. 灰度口径（在 2 的决定之后）：
   - `authEnable=1`、`sendEnable=1`、`newUserSignup=0`，只允许已有用户登录；
   - 验证码/限流参数按运营口径；
   - 观察 1–2 天，再开 `newUserSignup=1`。
4. 配置供应商凭据：短信 `vendor.ali.OSS.id/secret`；邮件 `EMAIL_*`。
5. 小程序发布：先只显示已配置的通道；关闭的通道显示提示；协议 URL 必须可达。
6. B4：`app.auth.password.authEnable=1`，先灰度给已有账号设置密码。

### 8.2 降级

| 场景             | 表现                                                          | 处理                                   |
| ---------------- | ------------------------------------------------------------- | -------------------------------------- |
| 短信通道关闭     | capabilities `sms.enabled=false`；send 50301                  | UI 隐藏手机 tab / 提示                 |
| 短信供应商未配置 | capabilities `sms.configured=false`；send 可能 200 但异步失败 | UI 提示「短信未配置」；服务端启动 warn |
| 邮件通道关闭     | 同上（email）                                                 | 同上                                   |
| 短信/邮件都关闭  | 只剩密码（若开启）                                            | UI 只显示密码；否则显示未开通          |
| 基础 openid 关闭 | 50301                                                         | UI 不显示 openid 入口（开关控制）      |
| Redis 不可用     | 限流/验证码失败 → 5xx/503                                     | 现有告警；不降级为无验证码             |
| 密码 KDF 过载    | 42901/503                                                     | 限流；必要时临时关闭 password          |

### 8.3 诊断

- 启动时检查：`authEnable/sendEnable=1` 但供应商凭据缺失 → `logger.warn`（不含密钥）。
- capabilities 的 `configured` 让客户端提前提示，而不是等用户点发送。
- `sys_log_auth.msg` 只放 i18n 文案，不放请求体。
- 失败登录风控日志用摘要；排障靠 `userId` / `deviceId` / `errorCode`。

## 9. 无 WASM 的密码登录方案（B4 专节）

### 9.1 候选对比

| 方案                             | 小程序可运行                                                   | 服务端改动                                            | 客户端改动               | 主要风险                                                                            | 结论         |
| -------------------------------- | -------------------------------------------------------------- | ----------------------------------------------------- | ------------------------ | ----------------------------------------------------------------------------------- | ------------ |
| 纯 JS OPAQUE                     | 需要纯 JS OPRF/P-256/HKDF；现有 `@serenity-kit/opaque` 是 WASM | 需要与现有 registration record 兼容或迁移             | 需要引入/自研纯 JS 实现  | 自研密码学、互操作性、审计成本高；小程序无 `crypto.subtle`，随机数/大整数性能不确定 | **不采用**   |
| SRP-6a（纯 JS）                  | 可行（BigInt + SHA-256）                                       | 需新增 verifier 存储/迁移；与 OPAQUE 并存两套口令格式 | 需要纯 JS SRP 客户端     | 无成熟维护库；群参数/实现细节易错；审计面大；与现有 OPAQUE 不互操作                 | **暂不采用** |
| 传统口令 + TLS + Argon2id/scrypt | 直接可用（HTTPS POST）                                         | 新增 KDF/校验/限流/存储格式                           | 普通输入框；不做本地哈希 | 口令到服务端（TLS 终止点）、撞库、KDF CPU DoS                                       | **推荐**     |

### 9.2 推荐

**首选 Argon2id**：

- 依赖：`@node-rs/argon2`（napi-rs 预编译，Linux/Windows 均有包），走 `catalog:`。
  B4 必须同时改：`pnpm-workspace.yaml` 的 `catalog` 条目、`apps/server/package.json` 的
  `catalog:` 引用、`pnpm-lock.yaml`（platform 子包会进锁文件），并验证
  `apps/server/Dockerfile`（`node:24-bookworm-slim`，glibc）在 linux/amd64 构建；
  `audit:check` 快照只允许登记判据，不允许新增欠账。若原生包在 CI/Docker 失败，按 §13 Q1
  回退 scrypt，不在同一批里硬扛。
- 参数：`m=64 MiB`、`t=3`、`p=1`、`hashLength=32`、`saltLength=16`。
- 理由：OWASP 当前首选；内存硬，抗 GPU/ASIC；参数可版本化。

**回退 scrypt**（如果 owner 不接受新原生依赖）：

- `node:crypto.scrypt`（async，promisify；不要用 sync 版本阻塞事件循环），
  `N=2^15`（32768）、`r=8`、`p=1`、`keylen=64`、`maxmem=134217728`（128 MiB；
  Node 要求 `maxmem` 足够容纳 `128*N*r`，否则直接抛错）。
- 参数写入哈希串（`v/algo/params/salt/hash`），校验前先按存储参数重建；比较前检查
  `Buffer` 长度，长度不等直接 false，再 `timingSafeEqual`。
- 理由：零新依赖、Node 内置、内存硬；参数写入哈希串，后续可升级。

**不采用**：bcryptjs（非内存硬、72 字节限制）；MD5/SHA 系列；客户端本地哈希后当密码
（等价于把哈希当口令，仍可重放）。

### 9.3 存储格式

`sys_user_identity` 的 `value` 仍是 AES-GCM 密文，解密后是 JSON 字符串：

```jsonc
{
  "v": 1,
  "algo": "argon2id",
  "params": { "m": 65536, "t": 3, "p": 1 },
  "salt": "<base64>",
  "hash": "<base64>",
}
```

- `type='password'`、`purpose='login'`、`verified=true`、`maskedValue='********'`。
- `metadata = { format: 'app-password-v1' }`；admin OPAQUE 行没有这个 format。
- `valueHash` **不得**是 `generateValueHash(password)`（快哈希会削弱口令）；用
  `generateValueHash('app-password:' + userId)` 或随机值。它只用于满足 `NOT NULL`，
  不参与查找；`(type, value_hash)` 对 password **没有**唯一索引（`uq_identity_login_hash`
  的谓词只含 phoneNumber/emailAddress）。
- **读取路径（P1）**：先按手机/邮箱 canonical `valueHash`（+ §3.9 alias）找到 user；再按
  `(userId, 'password', 'login')` 读 password 行。`value` 是 `select: false`，必须调用
  `SysUserIdentityRepositoryService.getValueByUserIdTypeAndPurpose(userId, 'password', 'login',
  em)`（内部 `addSelect('identity.value')`）；`findByUserIdTypeAndPurpose` 拿不到密文。
  `valueHash` 不影响这条读取。
- 写入**不要**直接用 `prepareIdentityValue('password', password)`：它会把口令写进
  `valueHash`（快哈希）且 `maskedValue` 语义不符。用独立 `preparePasswordIdentity(userId,
  hashPayload)`：`value = encryptValue(JSON.stringify(hashPayload))`、
  `valueHash = generateValueHash('app-password:' + userId)`（或随机 32B hex）、
  `maskedValue = '********'`、`metadata.format = 'app-password-v1'`，再
  `upsertIdentity({ userId, type:'password', purpose:'login', ... })`；
  `uq_identity (user_id,type,purpose)` 保证一用户一行。
- **覆盖保护（P1）**：set 前先按 `(userId, 'password', 'login')` 读现有行；若存在且
  `metadata.format !== 'app-password-v1'`（例如 admin OPAQUE 的 registration record），
  **禁止 upsert 覆盖**，返回 40103（不泄露格式）并记录 reason；只有格式匹配或空行才写。
  这条同时防「app set 把 admin OPAQUE 口令静默替换」。

### 9.4 校验与防滥用

- 常数时间比较（`timingSafeEqual`）；未知标识/无凭据/格式不符都跑一次固定参数的假校验。
- 口令策略：8–128 字符；NFKC 归一；不得等于标识；可选常见弱口令拒绝（后续）。
- **功能开关**：login / set / change / reauth 全部挂
  `WalnutAdminDecoratorFunctionalGuard(WalnutAdminConstAppSettingKeys.APP_AUTH_PASSWORD,
  'authEnable')`；关闭时 50301。不要只在小程序 UI 隐藏密码 tab。
- 失败限流：标识 + IP + 设备；10 次/15min 锁 15min；统一 40103；**限流必须在 KDF 之前**，
  否则 64 MiB / 3 轮的 KDF 本身就是 CPU DoS 入口。
- 设备绑定：`deviceId` 必须；新设备不额外阻断，但记录审计；后续可加「新设备 OTP 二次确认」。
- 敏感操作：设置密码要求 OTP reauth ticket（`app-password-set`，TTL 300s）；修改密码用
  当前口令证明；不引入 TOTP/WebAuthn。
- 传输：小程序强制 HTTPS；服务端不记录请求体；反向代理关闭请求体日志；TLS 1.2+。

### 9.5 风险

| 风险               | 缓解                                                               |
| ------------------ | ------------------------------------------------------------------ |
| TLS 终止点可见口令 | 受控部署、HSTS、限制日志、密钥管理；与 admin OPAQUE 的差异写进文档 |
| 撞库/口令复用      | 限流、设备绑定、OTP reauth、后续弱口令库                           |
| KDF CPU DoS        | 限流在 KDF 前；并发上限；监控耗时                                  |
| 原生依赖构建失败   | 先验证 Docker/CI；不接受则回退 scrypt                              |
| 与 OPAQUE 格式混用 | `metadata.format` 严格匹配；不匹配统一 40103；不自动迁移           |

## 10. 测试矩阵

### 10.1 单测

| 模块                       | 用例                                                                                                                    |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `normalizeLoginIdentifier` | 手机号空格/短横线/`+86`/`86`/11 位；邮箱大小写/空白；非法长度 → 40099；canonical 幂等                                   |
| 标识 alias / 迁移          | alias 变体命中旧 hash；重复组审计必须 abort；迁移后 value/valueHash/maskedValue 同步                                    |
| realm 解析                 | `miniapp → app`、`admin-web → admin`；非法 clientType 40099                                                             |
| `OtpService`               | 跨 realm 抛 40137；未知 + signup off 静默；advisory lock 调用；metadata 写入；23505 后不在 aborted tx 回读              |
| `OtpThrottleGuard`         | tracker 使用规范化标识；动态 sendLimit/sendTtl；多维度限流；冷却 `SET NX` 原子                                          |
| `safe device helper`       | `risk.guard` 只带 `x-device-id` 也能拿到设备；cookie 优先、header 回落；无两者时 fail-open/fail-close 按端点分级        |
| `cap.guard`                | `CapFreeNative` 对 miniapp 放行；admin-web 仍要求 token（40116/40117）                                                  |
| `sign.guard`               | `SignFreeNative` 对 miniapp 放行、对 admin-web 仍验签；无元数据仍 40112                                                 |
| `AppPasswordService`       | Argon2id/scrypt 生成/校验；格式版本；假校验；错误格式 40103；password 行必须走 `getValue...` addSelect                  |
| reauth ticket              | `APP_PASSWORD_SET` operation；TTL 300；send/verify 同 purpose `reauth`；并发同票只成功一次                              |
| capabilities               | 设置组合 → 布尔；凭据缺失 → configured=false；不包含敏感值                                                              |
| 审计                       | app realm 标识摘要；admin 原文；无验证码；OTP 类型映射为 emailAddress/phoneNumber；send 审计的 identifier 在 tap 时可读 |

### 10.2 API / integration（真实 PG + Redis）

| #   | 场景                                      | 期望                                                                                                                                                                                                                                       |
| --- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | 手机 OTP 新用户（miniapp）                | 20000；AT `realm=app`、`ct=miniapp`；RT 行 `client_type=miniapp`；body 有 refreshToken；sessionKey；user.realm=app；app-user 角色；identity verified                                                                                       |
| 2   | 邮箱 OTP 新用户                           | 同上，identity=emailAddress                                                                                                                                                                                                                |
| 3   | 已有 app 用户再次登录                     | 不新增 user/identity；签发成功                                                                                                                                                                                                             |
| 4   | admin 用户走 admin OTP（回归）            | 行为不变；admin AT；cookie RT；无 40137                                                                                                                                                                                                    |
| 5   | app 用户标识走 admin OTP                  | 40137；无 admin AT；无新 identity                                                                                                                                                                                                          |
| 6   | admin 用户标识走 app OTP                  | 40137；无 app AT；无新 user                                                                                                                                                                                                                |
| 7   | `newUserSignup=0` 未知标识                | send 200 true 且**码缓存为 null**；verify 40000/40108；**sys_user / sys_user_identity 计数不变、无 token 行**；不产生第二个账号                                                                                                            |
| 8   | 跨 realm 发送                             | 200 true；响应与未知标识一致；不泄露                                                                                                                                                                                                       |
| 9   | 验证码过期/重放                           | 40000；码不可二次使用                                                                                                                                                                                                                      |
| 10  | 错码 5 次                                 | 锁码；第 6 次 40000/42901；重发后恢复                                                                                                                                                                                                      |
| 11  | 发送限流                                  | **逐维断言**：标识+IP、IP 全局、设备、标识全局、通道日预算各自触发 42900/42901；`Retry-After` 为 >0 的数字；被拒请求**不写码缓存、不入 SMS queue**                                                                                         |
| 12  | 并发同手机号首登                          | 只建 1 user + 1 identity；无 500；advisory lock 生效                                                                                                                                                                                       |
| 13  | 并发同邮箱首登                            | 同上                                                                                                                                                                                                                                       |
| 14  | 审计                                      | `sys_log_auth.type=emailAddress`（邮箱）或 `phoneNumber`（短信），**不是 `otp`**；`realm=app`、`client_type=miniapp`、identifier 摘要、msg 无验证码；结构化日志无 PII                                                                      |
| 15  | 密码登录成功                              | AT `realm=app`、`ct=miniapp`；RT 行；sessionKey                                                                                                                                                                                            |
| 16  | 密码登录未知/错口令/无凭据/OPAQUE 格式    | 统一 40103；响应形状一致                                                                                                                                                                                                                   |
| 17  | 密码登录封禁用户                          | 口令正确后 40104                                                                                                                                                                                                                           |
| 18  | 密码登录跨 realm（app 格式）              | 口令正确后 40137                                                                                                                                                                                                                           |
| 19  | 密码失败限流                              | 42901；锁定期内即使口令正确也拒绝                                                                                                                                                                                                          |
| 20  | 设置密码                                  | 有效 reauth ticket 成功；无/过期/错 operation/并发同票 → **40103**（不是 40119）；upsert 不新增行；bump av；其它会话撤销                                                                                                                   |
| 21  | 修改密码                                  | 当前口令错 40103；新口令不合规 40000；成功后旧会话 40120                                                                                                                                                                                   |
| 22  | capabilities                              | 各开关组合；凭据缺失；无敏感值                                                                                                                                                                                                             |
| 23  | legacy 微信                               | `authEnable=0` → 50301；打开后历史用例仍过                                                                                                                                                                                                 |
| 24  | OpenAPI/契约                              | `openapi:check` 零 diff；contract snapshot 已更新并 review；`contract:i18n` 绿；`schema.d.ts` 已重生成                                                                                                                                     |
| 25  | **无 cookie 原生客户端**：OTP send/verify | 只带 `x-client-type` + `x-device-id`；Risk/CAP/Sign 全过；不返回 40667/40116/40117/40112                                                                                                                                                   |
| 26  | **无 cookie 原生客户端**：signKey         | 登录后 `POST /security/sign/miniapp/key` 只带 AT + `x-device-id` 成功；Risk fail-close 不再误伤                                                                                                                                            |
| 27  | admin 原文 vs app canonical               | admin 绑定 `A@X.com` / `+86 138...`，app 用 `a@x.com` / `138...` 登录 → 40137；**不建第二个 app user/identity**；迁移后同样结果                                                                                                            |
| 28  | ErrorMap / error.api-spec                 | `GET /app/error/40137` 返回 40137（不是 50000）；手抄码表含 40137；`error-map.drift` 绿                                                                                                                                                    |
| 29  | i18n seed                                 | `sys_locale` zh_CN/en_US 都有新增 key；小程序 `resolveMessage` 能取到；`contract:i18n` 绿                                                                                                                                                  |
| 30  | password identity 读取                    | 默认 `findByUserIdTypeAndPurpose` 无 `value`；登录/设置走 `getValueByUserIdTypeAndPurpose` 能解密；`(type,value_hash)` 非唯一不参与查找                                                                                                    |
| 31  | **CAP 预认证 P0**：OTP 登录后无 cookie    | **无 `DEVICE_ID`/`CAPJS_TOKEN`/`SIGN_TICKET` cookie**；带 AT + `x-client-type: miniapp` + `x-device-id` + **有效 signKey 的 `X-Sign-*` 头**（`/auth/permissions` 不是 SignFree）调 `GET /auth/permissions` → 20000，不是 40116/40117/40112 |
| 32  | **CAP 预认证 P0**：业务端点               | 同上调 `GET /system/user/me/profile`（**不是** `/system/user/me`，无根 GET）→ 20000；legacy `/auth/wechat/status`（若打开）同样带 signKey，不被 CAP 预认证 40117                                                                           |
| 33  | **CAP 预认证 P0**：B4 自助端点            | 密码登录（无 cookie）成功；set/change/reauth otp send/verify 只带 AT + `x-device-id` + signKey 均成功，不被 CAP 预认证拦                                                                                                                   |
| 34  | **CAP 负向对照**：admin-web               | **先删 `CAPJS_TOKEN`（及 `DEVICE_ID`）cookie**，匿名 `admin-web` 调 `/auth/otp/send` 仍 40116/40117；admin-web 登录后业务端点仍按 `require_cap=true` 走 CAP，不因 native 策略误放行                                                        |
| 35  | **CAP 预认证 P1**：miniapp signout        | 无 cookie；带 AT + `X-Refresh-Token` + `x-device-id` 调 `POST /auth/signout` → 20000；`auth_refresh_token.revoked=true`（或行已删除）；本地 RT 清空；不是 40117                                                                            |

### 10.3 小程序

| 层          | 用例                                                                                                                          |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------- |
| 单测        | OTP send/verify API 参数与错误映射；倒计时；协议 checkbox；capabilities 渲染；token 落盘；无手机号组件调用；openid 仅开关路径 |
| runtime     | 登录页无 `getPhoneNumber`、无 OPAQUE 表单；基础 openid 入口仅开关开启时出现；手机/邮箱 tab 切换；错误文案；协议链接可达       |
| 构建        | `pnpm -C apps/miniapp build` 主包不超预算；移除 `@serenity-kit/opaque` 后包体变化记录                                         |
| 真机/模拟器 | 真实短信/邮件到达；登录 → 首页 → 受保护接口签名；杀进程重启会话保持；退出登录清态                                             |
| 管理端回归  | admin-web OTP 登录、刷新、登出不变                                                                                            |

### 10.4 验收命令

```bash
pnpm -C apps/server test
pnpm -C apps/server test:integration
pnpm -C apps/server lint
pnpm -C apps/server types:check
pnpm -C apps/miniapp test
pnpm -C apps/miniapp types:check
pnpm -C apps/miniapp build
pnpm walnut openapi:check
pnpm walnut contract:lint
pnpm walnut contract:i18n
pnpm walnut boundaries
pnpm walnut lint:docs-refs
pnpm walnut lint:doc-ts
pnpm walnut build:docs
pnpm walnut format:check
pnpm prepush
```

> `openapi:check` / integration 需要 `pnpm setup-env` 解密后的 env-local 与 PG/Redis；
> 环境不在时按仓库口径修环境，不摘闸。

### 10.5 防假绿清单（评审补充）

这些用例专门防「测试看起来绿、真实链路没通」：

1. **无 cookie 原生客户端**：断言请求头里没有 `Cookie`（或至少没有 `DEVICE_ID` /
   `CAPJS_TOKEN` / `SIGN_TICKET`），只带 `x-client-type` + `x-device-id`。现有
   `WalnutApiClient` 会自动完成设备/CAP/签名三步握手，**不能**作为原生通道的验收。
2. **CAP 仍保护 admin-web**：匿名 `admin-web` 调 `/auth/otp/send` 必须仍被 CAP 拦
   （40116/40117），不能因为新增 `CapFreeNative` 误放行浏览器。
3. **ErrorMap**：`GET /app/error/40137` 必须回 40137；`error.api-spec.ts` 的手抄数组与
   `error-map.drift.spec.ts` 都要覆盖，不能只改 contract。
4. **i18n**：断言 `sys_locale` 的 zh_CN 与 en_US 都能取到新 key；只改
   `apps/miniapp/src/i18n/messages.ts`（它只是 re-export）不算。
5. **`select:false`**：默认 `findByUserIdTypeAndPurpose` 的实体 `value` 必须是
   `undefined`；password 登录/设置必须证明走的是 `getValueByUserIdTypeAndPurpose`。
6. **并发 ticket**：同一 `reauthToken` 两个并发 `set`，只能一个成功，另一个 40103
   （GETDEL 语义）；不能两个都成功。
7. **23505 不在 aborted 事务里回读**：模拟唯一冲突后，断言没有
   `current transaction is aborted` 的 500；已有 identity 分支可 `ON CONFLICT DO NOTHING`
   后同事务 `SELECT`；自动注册分支必须回滚（不留下刚建的 user）后新事务重试。
8. **审计**：OTP verify 的 `sys_log_auth.type` 是 `emailAddress`/`phoneNumber`；app realm
   identifier 是摘要；`mailer.processor` 日志不含 `toEmail` 原文；send 若加审计，identifier
   在 tap 时可读（不是 `undefined`）。
9. **数据完整性**：identity 存在但 user 缺失必须 50001（不是 40108）；测试造一条孤儿
   identity 验证。
10. **跨格式**：admin 原文（大小写/`+86`）与 app canonical 必须命中同一用户或 40137；
    测试断言 `sys_user` 数量不增加。

## 11. 分批实施

> **与 Auth 内核重构的关系**：B2–B4 保留，但本文的 guard 接线是**过渡形态**（见 §3.13）。
> 若 `AuthContext` + `RealmGuard` + `AuthPolicyService` + `@Auth` 元数据先落地，本计划的
> `SignFreeNative` / `CapFreeNative` / Risk 条目 / 入口白名单必须先 rebase 到统一 metadata；
> DTO、路由、错误码（含 40137）、服务逻辑与测试矩阵可保留，不需要重写。

### Batch B2：后端 OTP app realm（手机 + 邮箱）

**目标**：在不改小程序 UI 的前提下，让 `miniapp` 能通过 `/auth/otp/*` 登录/注册，
并完成原生预认证通道（Risk/CAP/Sign）、realm 隔离、标识规范化、并发、限流、审计脱敏、
能力探测、40137 五层同步。

**改动面**：

- `apps/server/apps/api/src/modules/auth/modules/otp/otp.controller.ts`：白名单加 `MINIAPP`；
  挂 `SignFreeNative` + `CapFreeNative`；传 clientContext；审计标识。
- `apps/server/libs/auth/src/modules/otp/otp.strategy.ts`：白名单、规范化、审计摘要、clientType。
- `apps/server/libs/auth/src/modules/otp/otp.service.ts`：规范化、alias/cross-format、realm
  检查、advisory lock、`ON CONFLICT DO NOTHING`、app metadata、50001、`sendVerifyCode`
  接收 clientContext。
- `apps/server/libs/auth/src/modules/otp/guard/otp-throttle.guard.ts`：规范化 tracker；
  新增多维度限流/冷却（新建 `otp-abuse.service.ts`，并在 `otp.module.ts` /
  `otp.shared.module.ts` 注册 provider + export，否则 guard 注入不到）。
- `apps/server/libs/auth/src/modules/otp/otp.setting.service.ts`：`dailyLimit` getter
  （`Number.isFinite` + `?? 0`）。
- `apps/server/libs/const/src/app/setting.ts`：`IWalnutAdminConstAppSettingAuthEmailKeys` /
  `IWalnutAdminConstAppSettingAuthSmsKeys` 各加 `dailyLimit: number`。
- `apps/server/libs/cache/src/service/appSettings.cache.ts`：`defaultEmailConfig` /
  `defaultSmsConfig` 各加 `dailyLimit: 0`。
- `apps/server/libs/guards/src/guards/risk.guard.ts`：设备解析改用
  `getWalnutAdminDeviceId`（cookie 优先、header 回落）。
- `apps/server/libs/guards/src/guards/device.guard.ts`：校验通过后写
  `request.authDeviceVerified = true`（§4.7.1 方案 A 的输入）。**`@DeviceFree` 分支**：
  提供了合法 `d1_` device 时 best-effort 校验并置 marker（不抛设备异常、不改变
  「不要求设备」语义）；缺失/非法/校验失败直接放行但**不置 marker**。
- `apps/server/apps/api/src/modules/auth/auth.controller.ts`：`POST /auth/signout` 加
  `CapFreeNative`（§4.7.1 边界；登出必须能撤 RT）。
- `apps/server/libs/types/src/walnut-admin/express.d.ts`：`IWalnutAdminExpressRequest`
  增加可选 `authDeviceVerified?: boolean`（guard 间契约，避免 `any`/`as`）。
- `apps/server/libs/guards/src/guards/__tests__/device.guard.spec.ts`：覆盖「正常校验置
  marker」「DeviceFree + 合法 device 置 marker」「DeviceFree + 缺失/非法 device 不抛、不置
  marker」「DeviceFree 引导端点不被设备异常打死」。
- `apps/server/libs/guards/src/guards/cap.guard.ts` + `cap.decorator.ts`：
  **§4.7.1 方案 A（推荐）**：声明 native + `authDeviceVerified` 跳过 CAP，覆盖所有
  miniapp 受保护端点；`CapFreeNative` 仅作登录端点与 `/auth/signout` 的显式标记（可保留/
  可删）。admin-web / admin-desktop 仍 CAP。
- `apps/server/libs/guards/src/guards/sign.guard.ts` + `__tests__/sign.guard.spec.ts`：
  `SignFreeNative`。
- 以上 guard 接线（`SignFreeNative` / `CapFreeNative` / Risk 条目 / 入口白名单）均为 §3.13
  的**过渡形态**；若统一 `@Auth` 重构先落地，必须 rebase，不得在旧接缝上继续加分支。
- `apps/server/libs/guards/src/guards/risk.sensitivity.ts` + `__tests__/risk.sensitivity.spec.ts`：
  新增 `/auth/app/capabilities`、`/auth/app/password/*`（B4 前先可加）与 OTP 条目；
  fail-close 集合同步。
- `apps/server/libs/guards/src/decorators/log.auth.decorator.ts`：若给 OTP send 加审计，
  把 identifier 改为 `tap` 时惰性读取。
- `apps/server/libs/guards/src/guards/__tests__/risk.guard.spec.ts` /
  `cap.guard.spec.ts`：新增无 cookie、header device、CapFreeNative 用例。
- `apps/server/apps/api/test/architecture/data-scope-system-channel.registry.ts`：
  B2 新增/改动的 controller（OTP / capabilities）若用
  `@WalnutAdminDecoratorDataScopeSystemChannel()` 则登记；`data-scope-system-channel.drift` 绿。
- `apps/server/libs/identity/src/user_identity/shared/user_identity.shared.service.ts`：
  `createIdentity` 加可选 metadata（或 OTP service 走 repo + `prepareIdentityValue`）。
- `apps/server/libs/identity/src/user_identity/repo/user_identity.repo.service.ts`：
  `findByValueHashes`（alias）、必要时 `insertIdentityOnConflictDoNothing`。
- `packages/platform-any/utils-core/src/**`：`normalizeLoginIdentifier` 纯函数 + 测试。
- 存量规范化：`tooling/scripts/src/db/login-identifier-migration.ts` 的
  `db:audit:login-identifiers` / `db:migrate:login-identifiers`（审计/迁移见 §3.9；
  不是表结构变更，但要在 B2 发布前跑完）。
- `apps/server/libs/exceptions/src/business/auth.ts`：40137 异常 + 50001 复用。
- `apps/server/libs/app-domain/src/error/error.controller.ts`：ErrorMap 40137。
- `apps/server/apps/api/test/api/app/error/error.api-spec.ts`：手抄码表 40137。
- `packages/platform-any/contract/src/response-code.ts`：40137。
- `packages/platform-any/contract/src/routes.ts`：`APP` + `APP_CAPABILITIES`（B3 就要用；
  `APP_PASSWORD_*` 留 B4）。
- `packages/platform-any/contract/src/__snapshots__/index.test.ts.snap`：同步 40137 +
  `APP_CAPABILITIES`。
- `apps/server/apps/api/src/i18n/zh_CN/response.json` / `en_US/response.json`：40137。
- `apps/server/libs/types/src/i18n.generated.d.ts`：重新生成（不手改）。
- `apps/server/libs/sms/src/aliyun/aliyun.sms.service.ts`：日志摘要化。
- `apps/server/libs/mailer/src/mailer.processor.ts`：`toEmail` 日志改摘要。
- `apps/server/db/seed/app_setting.json`：两条 OTP 行的 `dailyLimit:0`（不改现有
  `authEnable/sendEnable`，是否先关由 §8.1 决定）。
- `apps/server/apps/api/src/modules/auth/modules/app/app-capabilities.controller.ts`（或
  `auth` 下小 controller）：capabilities。
- `apps/server/apps/api/test/api/helpers/**`：无 cookie 原生客户端 fixture。
- 测试：扩展 `test/api/auth/otp/otp.api-spec.ts`；新增
  `test/api/auth/otp/otp.app-realm.api-spec.ts`；新增
  `test/integration/auth/otp.app-realm.pg.int-spec.ts`；guard/unit/规范化测试。
- 文档：`error-codes.md` 加 40137 与基线；`login-account.md` 改 app OTP 状态；
  `auth.md` 改 OTP 守卫与 40137。

**验收**：§10.2 的 1–14、22、24–28、31–32、34–35 通过；admin 回归通过；无 cookie 原生
客户端全链通过（含登录后 `/auth/permissions`、`/system/user/me/profile` 不被 CAP 预认证拦；
miniapp signout 能撤 RT）；`openapi:check` / `contract:i18n` / `error-map.drift` /
`data-scope-system-channel.drift` 零 diff；存量规范化审计报告已 review。

### Batch B3：小程序 OTP UI + 基础 openid 可选入口

**目标**：把登录页从「微信 + OPAQUE 两块必败入口」改成「手机/邮箱验证码」主卡片，保留开关控制的
基础 openid 登录；删除手机号快速验证与 OPAQUE 入口。**不删微信模块 / `sys_user_wechat` 表。**

**改动面**：

- `apps/miniapp/src/pages/login/index.vue`：删手机号快速验证卡片与 OPAQUE 卡片；新增 OTP 卡片
  （手机/邮箱 tab、发送/倒计时/验证码/协议/错误）；基础 openid 登录入口仅在
  `app.auth.wechat.authEnable` 打开时渲染；密码 tab 占位（B4 启用）。
- `apps/miniapp/src/api/otp.ts`（新）：send/verify + 错误映射。
- `apps/miniapp/src/api/app-capabilities.ts`（新）。
- `apps/miniapp/src/api/auth.ts`：移除 OPAQUE 登录函数；保留/迁移 `applyAuthTokenPayload`
  到 `app-session.ts`；移除 `@serenity-kit/opaque` 依赖（确认无其它引用）。
- `apps/miniapp/src/api/wechat.ts` / `wechat.test.ts` / `pages/login/wechat-error.ts`：
  保留基础 openid 登录 / 绑定函数；手机号组件与高级生态函数删除或标 legacy
  （`wechat-sign.ts` 保留，它是签名通道）。
- `apps/miniapp/src/http/axios-client.ts`：清理 `SIGN_FREE_URLS` 中已删除的手机号组件 / OPAQUE
  路由；保留基础 openid 登录路由；
  **加入** `AuthRoutes.OTP_SEND`、`OTP_VERIFY`、`APP_CAPABILITIES`（B4 再加
  `APP_PASSWORD_LOGIN`），否则登录前 `ensureSignKey` 会先撞 40112；每笔请求补
  `Accept-Language`（当前 locale），否则服务端 `LanguageMiddleware` 回落
  `app.i18n.fallback`，欢迎邮件/OTP 邮件语言会错；`ensureDeviceRegistered()` 必须在 OTP
  send/verify 与密码登录前完成（DeviceGuard 要求 `d1_` 形态的设备）；可选导出
  `prewarmMiniAppSignKey()`。
- `apps/miniapp/src/i18n/messages.ts`：只是 `@walnut/utils/i18n-messages` 的 re-export，
  **不要在这里写文案**；真正的 key 加到 `apps/server/db/seed/sys_locale.json` 的 zh_CN 与
  en_US 两套 `lang_id`（`miniapp.auth.otp.*` / `capabilities.*` / `password.*`）。
- 协议 URL：登录页同目录常量或 env 配置用户协议/隐私政策 URL；B3 先确认可达。
- 测试：新增 OTP/capabilities 单测；更新 runtime 登录页测试；更新微信 UI 测试（openid 开关
  渲染、无 `getPhoneNumber`）；断言 `SIGN_FREE_URLS` 覆盖 OTP 端点、请求带 `Accept-Language`、
  设备先登记。
- 后端：`app.auth.wechat` 保持默认 0；微信模块 / 表保留；在高级生态端点 / 服务文件头加
  legacy 注释，基础 openid 模块不删。
- 文档：`auth-miniapp-wechat-plan.md` 已有方向变更注释；更新
  `wechat-ecosystem-roadmap.md` 的状态表；`miniapp-roadmap.md` 登录方式。

**验收**：§10.3 单测/runtime/build 与 §10.2 #29（sys_locale 双语言 key）；登录页无
`open-type="getPhoneNumber"`、无 OPAQUE 表单；基础 openid 入口仅开关开启时出现；微信模块 / 表
保留；真实/模拟器 OTP 闭环；admin 端不受影响。

### Batch B4：app 账号密码（无 WASM）

**目标**：在 OTP 已可用的基础上，增加手机/邮箱 + 密码登录，以及设置/修改密码。

**改动面**：

- `apps/server/libs/auth/src/modules/app-password/**`（新）：service、strategy、setting、
  hash、DTO、constants。identity 读取必须按 §9.3：手机/邮箱找 user →
  `getValueByUserIdTypeAndPurpose(userId,'password','login')`。
- `apps/server/libs/auth/src/modules/password/auth-password.service.ts`：二选一（§13 Q12）：
  加 `APP_PASSWORD_SET` operation + app 包装方法；或提取 `AuthReauthTicketService`。
  send/verify purpose 固定 `'reauth'`，TTL 300s；**不要**走
  `SysUserIdentitySharedService.verifyOtpCode`（会拼 `identity:` 前缀）。
- `apps/server/apps/api/src/modules/auth/modules/app/**`（新）：password controller、
  reauth controller、guards；`auth-http.module.ts` 注册；controller 挂
  `FunctionalGuard(APP_AUTH_PASSWORD,'authEnable')`、`SignFreeNative`/`CapFreeNative`
  （login，若未走 §4.7.1 全局策略）或 miniapp sign（set/change/reauth）。
  **reauth OTP 两个端点必须按 §4.4 挂 `OtpDecoratorSendFunctionalGuard` + `OtpDecoratorThrottle`
  （send）/ `OtpDecoratorFunctionalGuard` + `OtpDecoratorThrottle`（verify）**，与
  `opaque.user.controller.ts:414-459` 对齐；否则 app 密码 reauth 绕过 OTP 开关/限流。
- `apps/server/libs/guards/src/guards/risk.sensitivity.ts` +
  `__tests__/risk.sensitivity.spec.ts`：`/auth/app/password/*` 条目
  （login/set/change/reauth verify fail-close，reauth send fail-open）；spec 的 fail-close
  集合逐条钉死，漏登记即红。
- `apps/server/apps/api/test/architecture/data-scope-system-channel.registry.ts`：
  password controller 若用 `@WalnutAdminDecoratorDataScopeSystemChannel()` 则登记。
- `apps/server/apps/api/test/architecture/permission-coverage.registry.ts`：
  app 自助端点（password set/change、reauth otp send/verify）没有 `@WalnutAdminDecoratorHasPermission`，
  按 `IRouteCoverageExemption` 登记 `owner` / `reason` / `expiresAt`（或改走 self-scope 机制）；
  参照 `AuthOpaqueUserController.reauth*` 的 self-scoped 登记写法。`permission-coverage.drift`
  必须绿，不能靠删测试。
- `packages/platform-any/contract/src/routes.ts`：`APP_PASSWORD_*` 路由
  （`APP` / `APP_CAPABILITIES` 已在 B2）。
- `packages/platform-any/contract/src/audit.ts`：`APP_PASSWORD: 'password'`。
- `packages/platform-any/contract/src/__snapshots__/index.test.ts.snap`：B4 的
  `APP_PASSWORD_*` 路由与 `APP_PASSWORD` 枚举会改快照，需 `vitest -u` + review；
  40137 已由 B2 覆盖。
- `apps/server/libs/const/src/app/cache.ts`：`APP_AUTH_PASSWORD: 'app.auth.password'`。
- `apps/server/libs/const/src/app/setting.ts`：`IWalnutAdminConstAppSettingAuthPasswordKeys`。
- `apps/server/libs/cache/src/service/appSettings.cache.ts`：默认值 + `getAuthPasswordConfig()`。
- `apps/server/db/seed/app_setting.json`：`app.auth.password` 行（`authEnable=0`）。
- `apps/server/db/seed/sys_dict_data.json`：`sys_auth_type.password`。
- `apps/server/db/seed/sys_locale.json`：`dict.sys_auth_type.password` 的 zh_CN/en_US。
- 迁移：`ck_log_auth_type` 加 `password`；`app.auth.password` 设置行
  （`ON CONFLICT (setting_key) DO NOTHING`）。
- `apps/server/package.json` + `pnpm-workspace.yaml` + `pnpm-lock.yaml`：
  `@node-rs/argon2`（若选 Argon2id）；`audit:check`、Docker（`node:24-bookworm-slim`）
  构建验证；失败则 scrypt。
- `apps/miniapp/src/api/app-password.ts`（新）；登录页密码 tab；i18n（`sys_locale`）；测试。
- `apps/server/openapi.json` + `packages/generated/api-types/src/schema.d.ts`：重导出/重生成。
- 文档：`login-account.md`、`auth.md`、`error-codes.md`、密码方案。

**验收**：§10.2 的 15–21、24、30、33；密码登录/设置/修改闭环；reauth ticket 并发/过期/错
operation；reauth OTP 的 send/verify functional guard + throttle 生效；`permission-coverage.drift`
与 `data-scope-system-channel.drift` 绿；性能（KDF 耗时）与限流；包体/构建；admin OPAQUE
不受影响；`openapi:check` 零 diff。

### Batch B5：后续独立计划

- 账号互联（手机号 ↔ 邮箱同一人合并/绑定）。
- 自建扫码登录（Web 二维码 + 已登录的 admin realm 客户端确认；见
  [自建扫码 + 本机桌面端一键登录计划](./self-built-qr-device-login-plan.md)；K7c 后小程序
  app 账号仍不能确认 admin-web，admin 会话可以）。
- app realm MFA（TOTP/WebAuthn）与新设备二次确认。
- 用户资料/昵称/头像。
- admin 端设置 UI（新开关的可视化编辑）。

**依赖**：B3 依赖 B2 的 contract/OpenAPI 与 un-cookied 原生通道；B4 依赖 B2 的 app realm
OTP 登录（身份已验证）与 B3 的 UI 壳；**reauth OTP 端点由 B4 自己扩
`AuthPasswordService`（不是 B2 的交付物）**；B5 不阻塞 B2–B4。扫码所需的 `admin-mobile`
是 B5/独立计划的前置，不在 B4。

## 12. 兼容、迁移与契约同步

### 12.1 admin OTP 零回归

- 端点、DTO、错误码（除新增 40137 的跨 realm 场景）、限流参数、签名要求都不变。
- 旧客户端不带 `x-client-type` → `admin-web`；`AUTH_REALM_ENFORCE` 行为不变。
- admin 用户正常登录不会命中 40137；只有「admin 入口 + app 用户标识」才会。
- RiskGuard 设备读取从「仅 `DEVICE_ID` cookie」改为「cookie 优先、`x-device-id` 回落」；
  browser 不主动发该 header，行为不变；DeviceGuard 已先校验 header 形态与库行，Risk 只
  复用同一解析，不新增信任面。admin-web 带合法 header 但无 cookie 时不再 40667，这是修复。
- 现有 `otp.api-spec.ts` 用例必须全绿；新增 app 用例单独文件，避免夹具互相污染。

### 12.2 行为变化（有意）

| 变化                      | 旧行为                                                   | 新行为               | 理由                        |
| ------------------------- | -------------------------------------------------------- | -------------------- | --------------------------- |
| admin 入口 + app 用户标识 | `AUTH_REALM_ENFORCE=0` 时可能签发 admin AT；开启时 40121 | 恒 40137             | 安全修复；避免跨 realm 串号 |
| miniapp + OTP             | 40122                                                    | 允许                 | 本文目标                    |
| app 标识在发送端          | 无 app 入口                                              | 200 true（可能静默） | 防枚举                      |
| 审计 identifier           | 原文                                                     | app realm 摘要       | PII 脱敏                    |

### 12.3 契约/生成物

| 文件                                                                           | 变更                                                     |
| ------------------------------------------------------------------------------ | -------------------------------------------------------- |
| `packages/platform-any/contract/src/response-code.ts`                          | 加 40137                                                 |
| `packages/platform-any/contract/src/routes.ts`                                 | B2 加 `APP` + `APP_CAPABILITIES`；B4 加 `APP_PASSWORD_*` |
| `packages/platform-any/contract/src/audit.ts`                                  | 加 APP_PASSWORD（B4）                                    |
| `packages/platform-any/contract/src/__snapshots__/index.test.ts.snap`          | 跑 `vitest -u` 并 review diff                            |
| `apps/server/openapi.json`                                                     | `pnpm walnut openapi:check:export` 重导                  |
| `packages/generated/api-types/src/schema.d.ts`                                 | `pnpm walnut openapi:check:schema` 重生成；不手改        |
| `apps/server/apps/api/src/i18n/{zh_CN,en_US}/response.json`                    | 40137 / 密码文案                                         |
| `apps/server/libs/types/src/i18n.generated.d.ts`                               | 重新生成；`pnpm walnut contract:i18n` 门禁               |
| `apps/server/libs/app-domain/src/error/error.controller.ts`                    | `ErrorMap` 加 40137（drift: enum == ErrorMap）           |
| `apps/server/apps/api/test/api/app/error/error.api-spec.ts`                    | 手抄 `ERROR_MAP_CODES` 加 40137                          |
| `apps/docs/src/zh-CN/content/backend/permissions/error-codes.md`               | 基线覆盖 40137 + 新小节                                  |
| `apps/docs/src/zh-CN/content/backend/modules/auth.md`                          | OTP 守卫/40137 口径                                      |
| `apps/server/libs/guards/src/guards/risk.sensitivity.ts`                       | 新 `/auth/app/**` 分级 + spec 钉死集合                   |
| `apps/server/apps/api/test/architecture/data-scope-system-channel.registry.ts` | app 密码 controller 用系统通道时登记                     |
| `apps/server/db/seed/sys_dict_data.json` 与翻译                                | `sys_auth_type.password`；`sys_locale` 两种语言          |
| `apps/server/db/seed/sys_locale.json`                                          | B3 小程序 key + B4 dict label（zh_CN/en_US）             |
| `apps/server/db/seed/app_setting.json`                                         | `dailyLimit:0`；`app.auth.password`（B4）                |
| `sys_log_auth` CHECK                                                           | 迁移加 `password`（B4）                                  |
| `apps/server/db/seed/sys_role.json`                                            | 已含 `app-user`，无需改                                  |

### 12.4 迁移

- B2 **无 DDL/表结构变更**（identity/OTP 表已存在）；但有**数据迁移**：admin/app 手机号/邮箱
  登录身份的规范化审计 + 重写 `value`/`valueHash`/`maskedValue`（§3.9）。这不是 schema
  变更，但必须在打开 app OTP 前跑完；重复组不合并、直接 abort 交 owner。
- B4 迁移：
  1. `ALTER TABLE sys_log_auth DROP CONSTRAINT ck_log_auth_type; ADD CONSTRAINT ... IN (...,'password')`；
  2. `app_setting` 插入 `app.auth.password`（`authEnable=0`），`ON CONFLICT (setting_key) DO NOTHING`；
  3. `sys_dict_data` 插入 `password`（若 seed 不走迁移，则 seed 文件 + `pnpm walnut db:seed:pg`）。
- 不回填/不迁移 OPAQUE 口令；app 密码是新格式，admin OPAQUE 行保持原样。
- 23505 处理见 §3.3：`ON CONFLICT DO NOTHING` 或回滚后新事务重试，**不要**在 aborted
  事务里回读。

### 12.5 与 Auth 内核重构的 rebase

- 本文的 `SignFreeNative` / `CapFreeNative` / Risk 条目 / 入口白名单不是长期契约；
  `@Auth({ realm, clients, sign, cap, risk })` + `AuthContext` + `RealmGuard` +
  `AuthPolicyService` 落地时，按 §3.13 把这些接线 rebase 到统一 metadata。
- contract / OpenAPI 不暴露这些 guard 元数据；rebuild 时只影响 server guard 层与测试夹具，
  不影响 wire 契约。
- 40137 的 wire 码、i18n、ErrorMap、文档基线保持不变；只把产生点从 OTP/密码服务上移到
  `RealmGuard`。
- CAP 预认证 native 策略（§4.7.1）同样由 `AuthPolicyService` 统一裁决；`CapGuard` 里的
  过渡分支在 rebase 时删除，不允许保留第二套「声明 native 就跳过」的实现。
- 若重构与 B2/B3/B4 并行，先合重构的 `@Auth` 基础件，再按「先 rebase guard、后跑本计划
  测试」的顺序接入；不允许两套 metadata 长期并存。

## 13. 风险与开放问题

### 13.1 风险

| #   | 风险                                               | 等级 | 缓解                                                                                                                                                                      |
| --- | -------------------------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1  | 跨 realm 同标识被错误签发                          | 高   | 身份解析点 40137 + `generateAuthTokens` 40121 双闸；测试 5/6                                                                                                              |
| R2  | 短信轰炸/成本失控                                  | 高   | 多层限流 + 冷却 + 日预算 + 告警；不引入 captcha                                                                                                                           |
| R3  | 密码 KDF CPU DoS / 原生依赖                        | 中   | 限流前置；Argon2id 预编译验证；scrypt 回退                                                                                                                                |
| R4  | 口令在 TLS 终止点可见                              | 中   | 受控部署、日志脱敏、HSTS、后续 MFA                                                                                                                                        |
| R5  | 手机号/邮箱双账号                                  | 中   | UI 提示；B5 账号互联；不自动合并                                                                                                                                          |
| R6  | 审计/日志 PII                                      | 中   | 摘要化；Bull 失败 job 保留 payload 登记                                                                                                                                   |
| R7  | `SignFreeNative` / native CAP 策略误放行浏览器     | 高   | 单测钉死：只在 `!isBrowserClientType(declared)` 放行；`resolveGuardRequestClientType` 仍匿名 admin-web；admin-web/admin-desktop 仍验签/仍 CAP                             |
| R8  | 契约/OpenAPI/ErrorMap/i18n 漂移                    | 中   | `openapi:check` / `contract:lint` / `contract:i18n` / `error-map.drift` / snapshot diff                                                                                   |
| R9  | `sys_log_auth` CHECK 迁移锁表                      | 低   | 按现有迁移模式；低峰执行；必要时 `NOT VALID` + `VALIDATE`                                                                                                                 |
| R10 | 微信 legacy 代码腐烂                               | 低   | 默认 0；文档标 legacy；不删除测试                                                                                                                                         |
| R11 | 小程序包体/兼容                                    | 低   | 移除 OPAQUE 依赖后复测包体；真机验证                                                                                                                                      |
| R12 | 通知/欢迎邮件泄露                                  | 低   | 只发模板，不带验证码；`mailer.processor` 日志摘要                                                                                                                         |
| R13 | admin/app 规范化迁移漏项/误合并                    | 高   | 先只读审计（重复组 abort）；canonical 重写 value/valueHash/maskedValue；过渡期 alias + cross-format 检查；测试 #27                                                        |
| R14 | 只带 `x-device-id` 的原生请求被 Risk 误杀          | 高   | `risk.guard` 改用统一 device helper；fail-close 端点用无 cookie 客户端回归（#25/#26）                                                                                     |
| R15 | reauth ticket 语义混用（purpose/operation/错误码） | 中   | send/verify 同用 `reauth`；`APP_PASSWORD_SET`；ticket 失败统一 40103；并发 GETDEL 测试                                                                                    |
| R16 | CAP 预认证 native 策略被匿名自报绕过               | 高   | **明确 CAP 对声明 native 的请求不再生效**；设备存在/封禁/锁定校验 + Risk + 限流/日预算 + 审计补偿；测试 #31–#35；要恢复 CAP 需客户端证明（B5+），不假装 header 声明可验证 |

### 13.2 需要所有者拍板

| #   | 决策点                                                                                   | 建议                                                                                     | 备选                                                       |
| --- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Q1  | 密码 KDF：Argon2id（新增 `@node-rs/argon2`）还是 scrypt（零新依赖）                      | **Argon2id**；依赖审计/构建不过则 scrypt                                                 | scrypt 先行，后续升级                                      |
| Q2  | 密码登录标识：手机号/邮箱 + 密码，还是 userName + 密码                                   | **手机号/邮箱**（app 用户 userName 是自动生成的，不适合用户输入）                        | userName（需额外的用户名分配/修改流程）                    |
| Q3  | 密码设置：OTP 登录后 + reauth OTP ticket，还是仅管理端预置                               | **OTP + reauth ticket**                                                                  | 仅预置（不满足自助）                                       |
| Q4  | 注册开关：复用 `app.auth.phone` / `app.auth.email` 的 `newUserSignup`，还是新增 app 专用 | **复用**（少一套配置）                                                                   | app 专用命名空间（可独立关 admin/app）                     |
| Q5  | 手机号/邮箱双账号：B2 接受两个账号，还是 B2 就做互联                                     | **B2 接受，B5 做互联**                                                                   | B2 做「登录态绑定另一标识」                                |
| Q6  | 跨 realm 错误码：新增 40137，还是复用 40136/40121                                        | **40137**                                                                                | 复用 40136（耦合微信）                                     |
| Q7  | capabilities：新增公开端点，还是构建期开关                                               | **新增端点**（运行期可切）                                                               | 构建期 env（改配置要重新发版）                             |
| Q8  | 协议勾选：UI-only，还是服务端存版本                                                      | **B2 UI-only**                                                                           | 服务端 `agreementVersion`（法务要求时）                    |
| Q9  | 微信 legacy：保留后端默认关闭，还是删除                                                  | **保留默认关闭**                                                                         | 删除（减少腐烂，但丢历史能力）                             |
| Q10 | 短信日预算初始值                                                                         | 试点 500/天，观察后调                                                                    | 不限（不推荐）                                             |
| Q11 | 标识规范化：admin 存量迁移，还是只做运行时 alias？                                       | **审计 + 迁移 + 过渡期 alias**（只 alias 无法覆盖任意分隔符/大小写，40137 仍可能被绕过） | 只 alias（快，但留洞；不推荐长期）                         |
| Q12 | reauth ticket：扩展 `AuthPasswordService`，还是提取 `AuthReauthTicketService`？          | **扩展**（加 `APP_PASSWORD_SET`，复用 TTL/GETDEL/键形态；ticket 失败沿用 40103）         | 提取独立 service（app 侧可用 40119，但要给 OPAQUE 保兼容） |

## 14. 验收命令与门禁

见 §10.4。补充：

- `pnpm walnut openapi:check` 需要真实 env；失败先修环境，不跳闸。
- `pnpm walnut contract:lint` 检查 operationId/响应 schema 形态。
- `pnpm walnut contract:i18n` 校验 response.json ↔ `i18n.generated.d.ts` ↔ contract 响应码；
  40137 漏生成会在这里红。
- `error-map.drift`（`apps/server/apps/api/test/architecture/error-map.drift.spec.ts`）
  校验 contract enum ↔ ErrorMap；40137 漏映射会红。
- `pnpm walnut lint:docs-refs` 会校验本文里的仓库路径与包名；新增/改名文件时同步。
- `pnpm walnut lint:doc-ts` 会解析标成 `ts` 的代码块；本文 JSON 示例标 `jsonc`。
- `pnpm walnut build:docs` 死链门禁；本文只链接存在的页面。
- 最终 `pnpm prepush`。

## 15. 文件清单（按批次）

### B2

```text
apps/server/apps/api/src/modules/auth/modules/otp/otp.controller.ts        改
apps/server/libs/auth/src/modules/otp/otp.strategy.ts                     改
apps/server/libs/auth/src/modules/otp/otp.service.ts                      改
apps/server/libs/auth/src/modules/otp/otp.setting.service.ts              改
apps/server/libs/auth/src/modules/otp/guard/otp-throttle.guard.ts         改
apps/server/libs/auth/src/modules/otp/guard/otp-abuse.service.ts          新（限流/预算）
apps/server/libs/auth/src/modules/otp/otp.module.ts                       改（注册/导出 otp-abuse）
apps/server/libs/auth/src/modules/otp/shared/otp.shared.module.ts          改（如 provider 落 shared）
apps/server/libs/guards/src/guards/risk.guard.ts                          改（统一 device helper）
apps/server/libs/guards/src/guards/device.guard.ts                        改（authDeviceVerified；DeviceFree 语义）
apps/server/libs/guards/src/guards/__tests__/device.guard.spec.ts         新/改（marker + DeviceFree）
apps/server/libs/types/src/walnut-admin/express.d.ts                      改（authDeviceVerified?）
apps/server/libs/guards/src/guards/cap.guard.ts                           改（全局 native 策略 + CapFreeNative 例外）
apps/server/libs/guards/src/guards/cap.decorator.ts                       改（CapFreeNative 元数据）
apps/server/apps/api/src/modules/auth/auth.controller.ts                  改（signout CapFreeNative）
apps/server/libs/guards/src/guards/sign.guard.ts                          改（SignFreeNative）
apps/server/libs/guards/src/guards/risk.sensitivity.ts                    改（新 /auth/app 条目）
apps/server/libs/guards/src/guards/__tests__/sign.guard.spec.ts           改
apps/server/libs/guards/src/guards/__tests__/cap.guard.spec.ts            改
apps/server/libs/guards/src/guards/__tests__/risk.guard.spec.ts           改
apps/server/libs/guards/src/guards/__tests__/risk.sensitivity.spec.ts     改（钉死集合）
apps/server/libs/guards/src/decorators/log.auth.decorator.ts              改（send 审计惰性 identifier）
apps/server/libs/identity/src/user_identity/shared/user_identity.shared.service.ts 改（metadata 参数）
apps/server/libs/identity/src/user_identity/repo/user_identity.repo.service.ts 改（findByValueHashes）
packages/platform-any/utils-core/src/**                                   新（normalizeLoginIdentifier）
apps/server/libs/exceptions/src/business/auth.ts                          改（40137；50001 复用 DatabaseError）
apps/server/libs/app-domain/src/error/error.controller.ts                 改（ErrorMap 40137）
apps/server/apps/api/test/api/app/error/error.api-spec.ts                 改（手抄码表 40137）
apps/server/libs/sms/src/aliyun/aliyun.sms.service.ts                     改（日志摘要）
apps/server/libs/mailer/src/mailer.processor.ts                           改（toEmail 摘要）
apps/server/apps/api/src/modules/auth/modules/app/app-capabilities.controller.ts 新
apps/server/apps/api/src/modules/auth/auth-http.module.ts                 改
apps/server/apps/api/test/api/helpers/**                                  新（无 cookie 原生客户端）
apps/server/libs/const/src/app/setting.ts                                 改（dailyLimit）
apps/server/libs/cache/src/service/appSettings.cache.ts                   改（dailyLimit 默认值）
packages/platform-any/contract/src/routes.ts                              改（APP/APP_CAPABILITIES）
apps/server/apps/api/test/architecture/data-scope-system-channel.registry.ts 改（如适用）
apps/server/apps/api/test/api/auth/auth.signout-native.api-spec.ts        新（#35：无 cookie signout 撤 RT）
apps/server/db/seed/app_setting.json                                      改（dailyLimit:0）
apps/server/apps/api/migrations/**                                        新（规范化审计/迁移）
apps/server/libs/types/src/i18n.generated.d.ts                            改（重新生成）
packages/platform-any/contract/src/response-code.ts                       改
packages/platform-any/contract/src/__snapshots__/index.test.ts.snap      改
apps/server/apps/api/src/i18n/zh_CN/response.json                         改
apps/server/apps/api/src/i18n/en_US/response.json                         改
apps/server/openapi.json                                                  改（重导）
packages/generated/api-types/src/schema.d.ts                              改（重生成）
apps/server/apps/api/test/api/auth/otp/otp.api-spec.ts                    改
apps/server/apps/api/test/api/auth/otp/otp.app-realm.api-spec.ts         新
apps/server/apps/api/test/integration/auth/otp.app-realm.pg.int-spec.ts   新
apps/docs/src/zh-CN/content/backend/permissions/error-codes.md            改
apps/docs/src/zh-CN/content/backend/permissions/login-account.md          改
apps/docs/src/zh-CN/content/backend/modules/auth.md                       改
```

### B3

```text
apps/miniapp/src/pages/login/index.vue                                    改
apps/miniapp/src/pages/login/wechat-error.ts                              删/legacy
apps/miniapp/src/pages/login/wechat-error.test.ts                         删/legacy
apps/miniapp/src/api/otp.ts                                               新
apps/miniapp/src/api/app-capabilities.ts                                  新
apps/miniapp/src/api/app-session.ts                                       新（从 auth.ts 迁 applyAuthTokenPayload）
apps/miniapp/src/api/auth.ts                                              改（移除 OPAQUE 登录）
apps/miniapp/src/api/wechat.ts                                            删/legacy
apps/miniapp/src/api/wechat.test.ts                                       删/legacy
apps/miniapp/src/http/axios-client.ts                                     改（SIGN_FREE_URLS / Accept-Language / device）
apps/miniapp/src/i18n/messages.ts                                         改（仅类型/re-export，不写文案）
apps/miniapp/package.json                                                 改（移除 @serenity-kit/opaque）
apps/miniapp/src/api/otp.test.ts                                          新
apps/miniapp/src/api/app-capabilities.test.ts                             新
apps/miniapp/test/runtime/login.spec.ts                                   改
apps/server/db/seed/sys_locale.json                                       改（zh_CN/en_US 新 key）
apps/server/libs/auth/src/modules/wechat/wechat-auth.service.ts           注释 legacy
apps/server/apps/api/src/modules/auth/modules/wechat/wechat.controller.ts  注释 legacy
apps/docs/src/zh-CN/content/plans/wechat-ecosystem-roadmap.md             改（状态表）
apps/docs/src/zh-CN/content/plans/miniapp-roadmap.md                      改（登录方式）
```

### B4

```text
apps/server/libs/auth/src/modules/app-password/**                         新
apps/server/libs/auth/src/modules/password/auth-password.service.ts       改（APP_PASSWORD_SET / 包装）
apps/server/libs/auth/src/modules/password/__tests__/auth-password.service.spec.ts 改
apps/server/libs/identity/src/user_identity/repo/user_identity.repo.service.ts 复用（getValueBy...）
apps/server/apps/api/src/modules/auth/modules/app/**                      新
apps/server/apps/api/src/modules/auth/auth-http.module.ts                 改
apps/server/libs/guards/src/guards/risk.sensitivity.ts                    改（password 条目）
apps/server/libs/guards/src/guards/__tests__/risk.sensitivity.spec.ts     改（fail-close 集合）
apps/server/apps/api/test/architecture/permission-coverage.registry.ts    改（self-scope 豁免）
apps/server/apps/api/test/architecture/data-scope-system-channel.registry.ts 改（如适用）
apps/server/libs/const/src/app/cache.ts                                   改（APP_AUTH_PASSWORD）
apps/server/libs/const/src/app/setting.ts                                 改（password keys）
apps/server/libs/cache/src/service/appSettings.cache.ts                   改（默认值 + getter）
apps/server/db/seed/app_setting.json                                      改（app.auth.password）
apps/server/db/seed/sys_dict_data.json                                    改（sys_auth_type.password）
apps/server/db/seed/sys_locale.json                                       改（dict label）
packages/platform-any/contract/src/routes.ts                              改（APP_PASSWORD_*）
packages/platform-any/contract/src/audit.ts                               改
packages/platform-any/contract/src/__snapshots__/index.test.ts.snap      改（routes + audit）
apps/server/apps/api/migrations/**                                        新（CHECK + setting）
apps/server/package.json                                                  改（@node-rs/argon2）
pnpm-workspace.yaml                                                       改（catalog）
pnpm-lock.yaml                                                            改（锁文件）
apps/server/openapi.json                                                  改（重导）
packages/generated/api-types/src/schema.d.ts                              改（重生成）
apps/miniapp/src/api/app-password.ts                                      新
apps/miniapp/src/pages/login/index.vue                                    改（密码 tab）
apps/miniapp/src/i18n/messages.ts                                         改（仅类型/re-export）
apps/miniapp/src/http/axios-client.ts                                     改（password login sign-free / device）
apps/server/apps/api/test/api/auth/app/password.api-spec.ts               新
apps/server/apps/api/test/integration/auth/app.password.pg.int-spec.ts    新
apps/docs/src/zh-CN/content/backend/permissions/login-account.md          改
apps/docs/src/zh-CN/content/backend/permissions/error-codes.md            改
apps/docs/src/zh-CN/content/backend/modules/auth.md                       改
```

## 16. 参考

- [登录与账号域](../backend/permissions/login-account.md)
- [Token 与会话](../backend/permissions/token-session.md)
- [错误码目录](../backend/permissions/error-codes.md)
- [认证全链](../backend/modules/auth.md)
- [PostgreSQL](../backend/postgresql.md)
- [后端多端认证与权限升级计划](./auth-multi-client-upgrade-plan.md)
- [小程序微信 Auth 子模块实施计划（历史）](./auth-miniapp-wechat-plan.md)
- [微信生态接入路线图（历史方向）](./wechat-ecosystem-roadmap.md)
- [小程序路线图](./miniapp-roadmap.md)
- [小程序快捷登录调研（历史）](../industry-research/wechat-miniapp-login-latest-research.md)
- [Web/PC 微信二维码调研（历史）](../industry-research/wechat-web-pc-qr-login-research.md)
