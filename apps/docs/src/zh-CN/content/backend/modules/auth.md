---
docType: reference
owner: auth
stability: iterating
stabilityReason: auth 模块随 v3 会话签名与策略中心演进，页内含轮次与日期注记，待收口后转稳定
---

# 认证全链（auth 模块）

认证模块覆盖「从裸设备到可用会话」的整条链路：匿名设备登记、CAP 人机验证、RSA/AES 签名握手、
统一 OPAQUE 口令登录（admin + app）、OTP 注册/登录、AT/RT 双令牌、登录后的轮换与登出，以及外部 OAuth。

本文写**当前实现**。全局守卫的职责与顺序见 [安全与 guard 链](./security.md)；
已知缺陷的登记与裁决见
`apps/server/apps/api/test/api/DESIGN-ISSUES.md`（下文以 `P?-?` 引用条目号）。

> **最终收尾（当前事实；下方 Round 段为过程记录，冲突时以本行与 [签名与加密体系](/content/shared/sign) 为准）**：
> server legacy 已删——v1 验签、`SIGN_V2_MODE` 双读 / 回滚档位、旧 `SIGN_TICKET` cookie、旧头 `X-Sign-Mode` / `X-Sign-Key-Id`、`deriveApiSignKey`；`X-Sign-Version` 缺失 / 未知 → 40112；**v2 是唯一回退**。
> 会话 P-256 v3（`sk1-`）/ pre-auth（`pk1-` / `v3-pre`）已落盘，`SIGN_V3_MODE` 默认 `off`；响应签 v3 / 错误壳 / 设备绑定已落盘（默认 `off`）；`@walnut/sign-sdk` 拆 `/protocol` `/request` `/response`、原语与 `exportKey` 归 `@walnut/crypto-sdk`；`@walnut/device-identity-sdk` 已三端收编（旧 PoP / v1 解包副本已删）。
> **客户端错误码表现**：`@walnut/error-presentation` 已三端接入（40117 CAP 回退、40118 锁屏 / AccountLockBanner、40102 原因 banner、40119 step-up、40114/40115 落点、40606/40607 设备页）；用户侧行为以 [错误码总览](/content/errors/) 与 [流程总览](/content/flows/) 为准；影像覆盖与未采项见 [影像归档](/content/errors/evidence#gaps)。
> **语言协商**：`WalnutAcceptLanguageResolver` 已实现——`Accept-Language` 的 BCP47 / 下划线归一到 `zh_CN` / `en_US`，保 q 偏好；`X-Language` / `?xl=` 仍优先。`LanguageMiddleware`（OTP / 欢迎邮件 `req.language`）仍读原始头，`zh-CN` 邮件仍会回退 en_US，属残余。
>
> **2026-12-16 注**：2026-12-15 夜间全量审计的变更已同步到本页对应小节（生产准入
> fail-closed、OAuth / Google 服务自管事务、OTP `adminSignup` 与失败补偿、seed 最小权限矩阵、
> MFA verified 按 sid）；历史修复注记保留。剩余项见 [评审快照](../../reports/review/backend/auth-module-audit-2026-12-15.md) 与 [遗留台账](../../plans/auth-module-audit-2026-12-15-ledger.md)。
>
> **2026-12-16 最终实现新波次**：miniapp 经 WXWebAssembly 全量接入标准 CAP（`capSolver:'cap-wx'`）与
> 统一 OPAQUE（`opaqueClient:true`，密码登录 / 设置 / 修改 UI + 强度检查），移除 CAP 等价例外与
> 2027 门禁；严格 `opaque-v1`（仅 `opaque-v1` 可按 OPAQUE 读取，旧格式识别分支删除，历史迁移 /
> 审计保留）；Policy Center v1 后端 + Admin UI（`/system/policy-center` 五 tab / FamilyEditor / diff /
> 回滚 / 模式 / 例外 / simulate / 菜单 + locale seed）与 `app_setting` 迁移（`sys_policy_value` / revision / mode /
> simulate / rollback，16 个安全策略键迁移，`app.crypto.hkdfInfo` 改代码常量）；env 治理（单一
> env registry、移除 `AUTH_CLIENT_*` / TTL / reuse grace / device trust 公开 env 与旧开关）。详见
> [ADR 0043](../../adr/0043-auth-realm-capability-unification-and-unified-opaque.md) /
> [ADR 0044](../../adr/0044-native-cap-strategy-and-miniapp-wxwebassembly-gate.md) /
> [ADR 0045](../../adr/0045-internal-typed-policy-center-evolution.md) /
> [ADR 0046](../../adr/0046-backend-env-config-governance.md) 与
> [app_setting ↔ Policy Center 迁移计划](../../plans/auth-config-policy-center-migration-plan.md) /
> [env 治理计划](../../plans/backend-env-config-governance-plan.md)。
>
> **2026-12-16 运行期 / 配置波次（已本地提交，26 commits，未 push）**：Policy Center 显式 `observeStrategy`（安全族 / 不变量 /
> 例外 / bootstrap 恒 `enforce-only`；仅 `auth.cleanup.retention` / `auth.observation.thresholds` /
> `auth.risk.thresholds` / `auth.session.runtime` / `auth.event-bus.tunables` 为 `preview`）、运行期门面
> `PolicyCenterRuntimeService` / `decidePolicyRuntimeValue`（observe 仅预览 `would_apply` / `would_deny`、
> 过期 observe 回落 enforce、失败回落基准、2s 缓存本地写失效）、五个 preview 族的消费方接线、
> cleanup / event-bus / 身份相关过渡 env 退役与实例身份派生、legacy `app_setting` 回读移除与
> `OtpSettingService.getAdminSignupEnabled` 删除；真实后端集成测试第一批发现并修复 3 个缺陷（defaultRole DI、
> 179349 重放作用域、Policy Center revisions 分页 / UUID 校验 50000）。详见 [ADR 0045](../../adr/0045-internal-typed-policy-center-evolution.md) /
> [ADR 0046](../../adr/0046-backend-env-config-governance.md)。

> **2026-12-20 Round7 已落地（收口 main `b6c56772`）**：auth 侧的变更 ——
> ① **一次性 step-up ticket** 覆盖改密 finish（`POST /auth/opaque/user/change-password/finish`，与 OPAQUE reauth ticket 叠加；`PASSWORD_CHANGE` 策略补 `email` 通道）、MFA 凭证变更（TOTP unbind / status / backup-codes regenerate、WebAuthn unbind）、`auth-policy` 写、policy-center 写等；
> ② `POST /security/sign/reset` 的 **fresh-login** 证明读 `AuthSessionService.getAuthSessionRecord(...).createdAt`（≤5 分钟；**refresh 不更新 createdAt**）且要求**完整登录（MFA 已验）**：`mfaVerified===false && mfaSetup!==false` 的 MFA-pending 会话不算（SEC-4），不读旧敏感授权；
> ③ 响应签名白名单覆盖 `/auth/keys`、`/auth/sessions*`、`/auth/device/key*`、`/auth/opaque/*` 改密 / 注册 / reauth 等（共享 `RESPONSE_SIGN_WHITELIST`）；
> ④ **BUG-2 修复**：`getAuthSessionKeyHash` 对 Redis JSON 的 `{type:'Buffer',data}` 统一回水 Buffer（响应签名依赖 `req.walnutSignV2.sessionKeyHash`）；
> ⑤ 登录 / refresh 等签名请求发 **v2 匿名单因子**（`anon:req`）；`/security/sign/*` 与 `/security/rsa/*` 加 `@WalnutAdminGuardMFAFree()`（MFA-pending 会话可完成握手，业务端点 MFA 门不变）。
> 旧 native `signKey` 字段 / 旧拦截器已删。详见 [Round7 实现摘要](/content/shared/sign)。

> **2026-12-20 Round8 收尾（改密 reauth proof，review 后收窄）**：`POST /auth/opaque/user/change-password/finish` 显式声明 `reauthOperation: 'change-password'` —— **仅当账号无任何可用 step-up 方式**（`getUserAvailableMethods(...).length === 0`）时，同一请求体内有效的一次性 reauth ticket（`assertReauthTicket`，只验不消费）才视为 `X-Sign-Ticket` 的等价 sensitive proof；`consumeReauthTicket` 仍由该 handler 唯一消费。**OTP-only app 用户**（无 security email / phone / TOTP 等）完成 OTP reauth 后可直接改密，不再 `40000 noVerifyMethodAvailable`。**有 email / phone / TOTP 等可用方式时仍要求 `X-Sign-Ticket`（40119 + challenge），即使带有效 reauth ticket**；**仅此端点声明**，其他高敏端点不默认放宽；无 / 无效 / 过期 / 跨设备 / 错操作 reauth ticket 仍走原 step-up（无可用方式 → 40000 `noVerifyMethodAvailable`；有可用方式 → 40119 + challenge）。**审计**未新增独立「reauth-equivalent」事件，沿用 `reauth_verify`（签发 ticket）+ `security_policy`（updatePass）+ 操作日志。上方 Round7 的「与 reauth ticket 叠加」口径以此为准。

> **2026-12-20 Round12 最终收尾（已提交本分支；`SIGN_V3_MODE` 默认 `off`）**：auth 侧新增**会话 P-256 key（Sign v3）生命周期** —— `POST /auth/session-key/{challenge,register,rotate}`、`DELETE /auth/session-key`、`GET /auth/session-key/status`；`AuthSession` 记录增 `sessionKeys`（`state` / `activeKid` / keys / retiring，**不新增 DB 迁移**）；`AuthSessionKeyService` / `AuthSessionKeyController`（auth 模块）与 `SignV3Verifier` / `SignV3PreAuthVerifier`（guards）负责 v3 / v3-pre；新增 **40125–40129** + `meta.reason`。`off` 下 v3 / v3-pre → 40129；`required` 下已认证 v2 / 匿名 v2 → 40125（**MFA-pending 有界宽限**）；`observe` / `prefer` 接受 v3 / v3-pre，匿名 v2 仍可用。pre-auth 的 `pk1-` 复用 `/security/sign/{challenge,initial}` 可选 `preAuthKey`，不新增端点。**MFA-pending 宽限的最终目标语义是服务端状态（`state=none` + fresh 5min + 本会话 MFA 未完成 + fail-closed），不看 AT `mfaVerified`（设备信任）**；独立 review 的 V3R-01…07：**7 项均已修并验证（跨层）**。**收尾删除 server legacy（v1 / `SIGN_V2_MODE` / 旧 `SIGN_TICKET` cookie / 旧头），v2 是唯一回退；`SIGN_V3_MODE` 只读 `app.signV3`。** 详见 [ADR 0055](../../adr/0055-session-p256-v3-request-signing.md)、[签名与加密体系](../../shared/sign.md)、[V3 / pre-auth 验证快照](../../reports/round12-v3-validation.md)。

源码入口：数据面在 `apps/server/libs/auth/src/`（service / strategy / module），HTTP 面在
`apps/server/apps/api/src/modules/auth/`（controller + passport mixin guard；controller 清单以
`auth-http.module.ts` 的 `controllers` 数组为准，该文件是组合根）。接口矩阵的原始测绘在
`apps/server/apps/api/test/api/ENDPOINTS.md` §2。

## 1. 模块职责总览

`AuthController`（`auth.controller.ts`）只有三个方法：`GET /auth/permissions`、`POST /auth/signout`、
`GET /auth/keys`；其余端点由子模块 controller 声明。完整 controller 清单以
`auth-http.module.ts` 的 `controllers` 数组为准（该文件是组合根，其中包含 legacy 的
`WechatController`）：

| 子模块                 | 目录                                                                                     | 职责                                                                                                                                                                    |
| ---------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| jwt                    | `libs/auth/src/modules/jwt/`                                                             | AT 的 passport-jwt 策略与 `JwtAccessGuard`；`validate` 补查登录会话键（P0-4）                                                                                           |
| refresh                | `libs/auth/src/modules/refresh/`                                                         | RT 行存储、`JwtRefreshGuard`、轮换（revoke-and-insert）、过期清理任务                                                                                                   |
| session                | `libs/auth/src/modules/session/`                                                         | Redis 中的登录会话（sessionKey 哈希、realm/clientType/绝对上限）与 API 签名子密钥派生                                                                                   |
| session management     | `libs/auth/src/modules/session/`                                                         | `auth/sessions` 会话列表 / 按 sid 踢 / 全端登出（P1-5）                                                                                                                 |
| session-key（Round12） | `libs/auth/src/modules/session-key/` + `apps/api/src/modules/auth/modules/session-key/`  | 会话 P-256（`sk1-`）生命周期：challenge / register / rotate / revoke / status；`AuthSession.sessionKeys`；40125–40129；`SIGN_V3_MODE` 默认 `off`（见 §3.7）             |
| client                 | `libs/auth/src/modules/client/`                                                          | 端上下文解析（clientType / 载体画像）与 `auth_client_policy` 策略读取（P1-2/P1-3；K7b：按 `(realm, clientType)`；含 `allowed_login_channels` / `require_mfa_setup`）    |
| admission / resolver   | `libs/auth/src/modules/admission/`                                                       | `AuthPolicyService` 委托纯 resolver：登录入口 / 注册 / QR 确认 / 访问与义务决策；策略读取失败 fail-closed                                                               |
| app capabilities       | `libs/auth/src/modules/app/` + `apps/api/src/modules/auth/modules/app/`                  | 统一 `GET /auth/capabilities`（旧 `/auth/app/capabilities` 兼容，`password=false`）                                                                                     |
| password-strength      | `libs/auth/src/modules/password-strength/`                                               | 公开 k-anonymity SHA-1 前缀口令强度 / 泄露检查（本地语料 + 可选远端 range、1.8s 超时 / TTL 缓存 / fail-open）                                                           |
| signout                | `libs/auth/src/modules/signout/`                                                         | 登出触发：主动退出、踢其他设备、管理员踢人、安全策略全撤                                                                                                                |
| opaque/core            | `libs/auth/src/modules/opaque/core/`                                                     | OPAQUE 协议服务端：统一登录 start/finish、注册、改密、`opaque-v1` 格式门禁；口令永不落库为明文                                                                          |
| opaque/login           | `apps/api/src/modules/auth/modules/opaque/login/` + `libs/auth/src/modules/opaque/user/` | 统一 OPAQUE 登录端点（`login/{start,finish,client-error}`，canonical userName / 邮箱 / 手机号解析）与旧兼容别名、口令状态 / 自助 / 忘记口令；旧 app-password 模块已移除 |
| opaque/admin           | `libs/auth/src/modules/opaque/admin/`                                                    | 管理员改密/清密（按 `sys_user.id` 定位）                                                                                                                                |
| otp                    | `libs/auth/src/modules/otp/`                                                             | 邮箱/短信验证码：发送、校验、自动注册、一次性换发令牌                                                                                                                   |
| mfa                    | `libs/auth/src/modules/mfa/`                                                             | `auth/mfa/status` / `auth/mfa/verify`：设备级 MFA 可信状态与 RT 轮换                                                                                                    |
| google                 | `libs/auth/src/modules/google/`                                                          | Google FedCM id_token 校验（远程 JWKS）与登录                                                                                                                           |
| oauth/gitee · github   | `libs/auth/src/modules/oauth/`                                                           | 授权码跳转、回调、SSE 投递令牌                                                                                                                                          |
| cookie                 | `libs/auth/src/modules/cookie/`                                                          | `RT_JTI` 签名 cookie 的写入/清除                                                                                                                                        |
| policy-center          | `libs/auth/src/modules/policy-center/`                                                   | Policy Center 目录 / effective / revision / mode / simulate / rollback + 运行期消费门面（preview 族 observe / enforce；安全族恒 enforce）                               |
| shared                 | `libs/auth/src/modules/shared/`                                                          | `generateAuthTokens`：会话 + AT + RT + 设备绑定的一次性装配                                                                                                             |
| wechat（legacy）       | `libs/auth/src/modules/wechat/` + `apps/api/src/modules/auth/modules/wechat/`            | 历史 Batch A 的微信小程序登录/绑定（`/auth/wechat/*`）；`app.auth.wechat.authEnable=0` 默认关闭，当前不作为登录方式                                                     |

> **legacy 口径（2026-12-16 最终）**：`WechatController` 注册了
> `/auth/wechat/{login,phone,bind,unbind,phone/change,status}`，迁移 `179349` 建了
> `sys_user_wechat` / `app-user` / `app.auth.wechat`。这些代码与端点**保留但默认关闭**
> （`authEnable=0`，关闭时 50301），当前支持的登录方式不含微信；app realm 的登录方式为
> 手机/邮箱 OTP 与统一 OPAQUE（`admin-web` / `admin-desktop` / `mobile-app` / `miniapp`，
> miniapp 经 WXWebAssembly 适配具备 `opaqueClient:true`）；旧 app 账号密码 `/auth/app/password/*`、
> 模块与 `app.auth.password` 已移除，仅 `opaque-v1` 可按 OPAQUE 读取（旧 `app-password-v1` / 未知
> 格式行仅惰性残留，`resetRequired`；旧格式识别分支已删除，历史 migration / audit 保留）。不要把
> 这组微信端点展开成当前登录能力，也不要用 `40131-40136` 写新的客户端主流程分支。

## 2. 未登录链

未登录链的顺序是**设备登记 → CAP → 签名握手 → 登录**。每一步只依赖前一步落下的
cookie / 缓存，后一步缺前置一律受控失败，不会「自动补做前一步」。

### 2.1 前置：设备登记

`POST /system/device/initial`（系统模块，不属于 auth，但整条链的起点）：

- 守卫：Sign / JWT / CAP / Device 全 Free（风险守卫仍运行），另挂 Throttle（默认 4 次 / 60 秒）。
- `device_id` 由**服务端随机签发**（`generateDeviceId`：`d1_` + 32 位小写 hex，
  `randomBytes(16)`），指纹**不参与身份派生**。**幂等键是已有的合法 `DEVICE_ID` cookie**
  —— 形态合法就复用该 id，否则新签一个；按业务键查到即整体覆盖、否则插入。`device_name`
  由服务端生成且全局唯一（冲突受控 40000，P3-2），客户端不能传。
- 写库前调 `SharedIpService.getLocationInfoFromFreeAPI` 取地理位置（外网 API；本地 IP 直接回 `LOCAL`）。
- 事务提交后回填 `SYSTEM:DEVICE:<deviceId>` 缓存；响应是拍平形态
  `{ deviceId, latitude?, longitude?, countryCode? }`，并下发签名 `DEVICE_ID` cookie
  （30 天 maxAge，Device guard 校验命中后按 80% 窗口滑动续期）。后续所有受保护端点都靠这枚
  cookie 定位设备；cookie 缺失或形态非法一律 **40605**，由前端自愈重建身份。

### 2.2 CAP：PoW 挑战与兑换

| 步骤 | 端点                           | 形态                                                                                |
| ---- | ------------------------------ | ----------------------------------------------------------------------------------- |
| 挑战 | `POST /security/cap/challenge` | `@FreeResponse`，body 直接是 cap.js 的 `{ challenge: { c, s, d }, token, expires }` |
| 兑换 | `POST /security/cap/redeem`    | `@FreeResponse`，body `{ token, solutions }`，返回 `{ success, token?, expires? }`  |

- 两个端点都挂 SignFree / CapFree / JwtFree / DeviceFree / LockFree，并共用
  `SecurityCapSettingService` 的动态限流（默认 4 次 / 60 秒）。
- 挑战参数来自 `APP:SETTING` 的 `app.global.capjs.config`（2026-12-16 起权威值是 Policy Center
  `sys_policy_value`，经缓存投影供既有 getter 读取）；缺省
  `{ count: 10, size: 16, difficulty: 4, ttl: 3600, throttleLimit: 4, throttleTtl: 60 }`。
- `ttl` 的单位是**秒**（与 descriptor 默认一致）；换算只走
  `libs/const/src/app/cap.ts` 的 `resolve*`，不要在消费方自己乘除。
- `redeem` 成功时 `SecurityCapService.redeem` 用配置里的 `ttl`（秒）设置
  `CAPJS_TOKEN` cookie（`maxAge = ttl * 1000`，Express 的 maxAge 是毫秒），body 同时回 `success: true` 与可选 token。
- cap.js 的 token 是**一次性**的：服务端 `validateToken` 成功即从 store 删除。客户端重复兑换
  会得到 `success: false`，而不是统一响应壳里的业务码。
- **token 传输（ADR 0044 已实现）**：`CapGuard` 按 cookie `CAPJS_TOKEN` 优先，缺失 / 签名错 / 空串时
  回落 `X-Cap-Token` header；回落仅在载体具备 CAP 能力（`capSolver !== null`）/ 声明端有效且设备可解析时
  接受（预认证还需可信设备或 `@NativePreAuth` + verified device），共用同一缓存 / 锁 / `deviceId`
  绑定。`admin-desktop` 经 loopback 使用 admin dist 的 cap.js 与 cookie；`mobile-app` 自托管 cap.js
  widget / WASM、内存 token、单飞求解与 40111/40116/40117 重试；**2026-12-16 新波次**：`miniapp`
  经 WXWebAssembly 适配层接入标准 CAP（`capSolver='cap-wx'`，cap_wasm + 路径加载 glue）与统一
  OPAQUE（`opaqueClient:true`），CAP 等价例外与 2027-12-31 门禁常量已移除（例外登记表为空）。

CAP 的**强制时点**不在这里，而在全局 `cap.guard`：风险守卫给出评估结果后，请求必须带
可校验的 CAP token，否则 40111（非合法 token）/ 40116（要求交互）/ 40117（要求刷新），详见
[安全与 guard 链](./security.md) 的 CAP 一节。

### 2.3 签名握手：RSA 信封 + AES 会话密钥

| 步骤   | 端点                          | 关键行为                                                                                                                                                                                                                                                                                |
| ------ | ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 第一步 | `POST /security/sign/initial` | body `{ rsaPubKey, force? }`；把**客户端** RSA 公钥按设备缓存（`SECURITY:RSA:PUB_KEY:<deviceId>`）。缓存已存在且 `force !== true` 时原样返回缓存值，否则覆盖                                                                                                                            |
| 第二步 | `POST /security/sign/aes-key` | 生成/复用设备级 AES 密钥（`SECURITY:SIGN:AES_KEY:<deviceId>`，TTL = AT 有效期），响应里的 `aesKey` 经 `@EncryptResponse` 用第一步登记的客户端公钥加密；同时返回 `hkdfInfo`（代码 / 契约不变量 `WalnutAdminConstCryptoHKDFInfo`，默认 `walnut-admin-api-sign-v1`，不再读 `app_setting`） |

- 两个端点 SignFree / CapFree / JwtFree / DeviceFree / LockFree，但**仍读 `DEVICE_ID`
  cookie** 取设备键；没有设备 cookie 时缓存键退化成 `undefined`，不是受控失败（实践上必须先做
  设备登记）。批次 8 / B3 起这两个端点**不再 IpFree**（IP 黑名单对所有端点生效），且
  批次 8 / B2 起属于**风控 fail-close** 清单：风控不可用 / 无 deviceId 时直接 40667，
  不再「放行但机器人防护缺席」。
- 第二步的加密信封是「一次性 AES-256-GCM 密钥（32B）+ IV（12B）+ tag（16B）拼成 60B blob，
  RSA-OAEP-SHA256 加密该 blob」，与 `GET /auth/keys`、`GET /shared/ali/sts` 的响应加密同格式。
- 第二步之前没有第一步登记的公钥时，`SecuritySignService.getAesKey` 的读缓存会抛受控异常；
  已持有 AES 密钥、但缓存过期后继续签名的请求在 sign guard 里得到 **40113**（签名过期语义），
  其余签名问题一律 **40112**。
- `GET /security/rsa/public-key` 返回**服务端**当前 RSA 公钥（`app_key` 表 `RSA_PAIR` 的
  version 最大 ACTIVE 行），与「登记客户端公钥」是两件事。

握手完成后客户端持有：设备 `deviceId`（cookie 值）、明文 AES 密钥、`hkdfInfo`。此后每个
请求按 [安全与 guard 链](./security.md) 的签名原文规则现算 HMAC。

### 2.4 OPAQUE 登录

端点与守卫（`2026-12-16` 统一 OPAQUE；旧 `/auth/opaque/user/login/*` 保留为 admin-web / admin-desktop
兼容别名）：

| 端点                                   | 守卫                                                                                                                               | 说明                                                                                                                                                                                                   |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POST /auth/opaque/login/start`        | JwtFree + Functional(`app.auth.opaque.authEnable`) + 签名 + 入口白名单（`admin-web` / `admin-desktop` / `mobile-app` / `miniapp`） | body `{ identifier, identifierType?, start }` → `{ start, identifier }`；identifier 可为 userName / 已验证邮箱 / 已验证手机号，服务端解析到账号并返回 canonical userName；省略 identifierType 自动识别 |
| `POST /auth/opaque/login/finish`       | JwtFree + Functional + `AuthOpaqueUserGuard`（字段 `userName` / `finish`）+ 入口白名单                                             | 校验 finish、入口策略（40137 / 40122）、签发 AT/RT；mobile-app / miniapp 非浏览器行回 `refreshToken`                                                                                                   |
| `POST /auth/opaque/login/client-error` | JwtFree + 入口白名单                                                                                                               | body `{ userName, clientError }`；落一条失败 `log_auth` 并抛 **40103**（旧别名同语义）                                                                                                                 |
| `GET /auth/opaque/user/status`         | JWT + 入口白名单 + MFAFree                                                                                                         | 返回 `{ set, usable, resetRequired }`；非 `opaque-v1`（缺失 / legacy / 未知）/ 停用 / 未验证 → `resetRequired=true`                                                                                    |

`login/start`（`AuthOpaqueLoginService.startLogin` → `AuthOpaqueCoreService`）：

1. 按 identifierType / 自动识别解析账号：userName 查 `sys_user`；邮箱 / 手机号走已验证登录身份；
   任一缺失、停用、无 `opaque-v1` 口令行（缺失 metadata / legacy `app-password-v1` / 未知格式均不可读）→ 等时假计算后 **40103**
   （不区分「用户不存在」与「未设置口令」）。
2. `opaque.server.startLogin` 生成 `loginResponse` 与 `serverLoginState`；后者写入
   `AUTH:OPAQUE_STATE:<canonical userName>:<deviceId>:SERVER_STATE`，TTL **30 秒**。
3. 失败统一 40103，并在 controller 里补记失败登录日志（摘要标识，不含原文）。

`login/finish`（strategy → `AuthOpaqueLoginService.finishLogin` → controller）：

1. 从 cookie / 可信设备事实取 `deviceId`，读回 30 秒窗口内的 `serverLoginState`；缺失/过期 → 40103；
   纵深再做一次口令行格式 / 可用性门禁（非 `opaque-v1` / 停用 / 未验证 → 40103，不按 OPAQUE 读取）。
2. `opaque.server.finishLogin` 校验客户端 finish 并派生 `sessionKey`；失败 → 40103。
   `finally` 里删除 server state（无论成败，状态不可复用）。
3. 口令证明后才做登录入口判定（`AuthPolicyService.assertLoginEntryAllowed`：静态载体 / 通道 → 40137；
   策略行 `status` / `allowed_login_channels` / 读取失败 → 40122 fail-closed）。
4. `sessionKey` 暂存 `AUTH:OPAQUE_STATE:<userName>:<deviceId>:SESSION_KEY`（TTL 30 秒），
   由 `AuthOpaqueCoreService.finishLogin` 取出后交给 `AuthSharedService.generateAuthTokens`。
5. `generateAuthTokens`（同一 PostgreSQL 事务）：
   - `AuthSessionService.createAuthSession(userId, deviceId, sessionKey)`：生成 32 hex 的
     `sessionId`，把 `SHA-256(sessionKey)` 写入 `AUTH:SESSIONS:<userId>:<deviceId>:<sessionId>`
     （TTL = RT 有效期），**明文 sessionKey 只在此刻返回一次**；
   - 签发 AT（payload 带 `sid = sessionId`、账号 `realm`、`ct`）；
   - `generateRefreshToken`：同 `(userId, deviceId, clientType)` 已有未撤销 RT 行 → **40109 Duplicate Auth**；
     否则**一律插入新 jti 行**（不 revive 历史行 —— signout / kick / 改密撤销的旧 jti 永久失效，
     同设备重登不会让它复活）；
   - `bindDeviceForUser` 写入 `sys_user_device`；
   - 返回 `{ accessToken, refreshTokenJti, authSessionKey }`。
6. controller 用 `refreshTokenJti` 写 `RT_JTI` 签名 cookie，响应体回
   `{ accessToken, sessionKey, clientType }`（`sessionKey` 为 base64；`clientType` 取 RT 行的
   `client_type`）；客户端必须自行保存 `sessionKey`：登录后的双因子签名靠它派生，服务端不存明文。
   新写入 / 注册 / 改密 / 重置的口令身份 metadata 为 `{format:'opaque-v1',algo:'opaque',version:1}`；
   仅 `metadata.format === 'opaque-v1'` 可按 OPAQUE 读取（缺失 / 空 metadata / 旧格式 / 未知格式均
   不再兼容，`resetRequired` 并经 OTP 重置覆盖）。

### 2.5 OTP 注册 / 登录链

OTP 既是登录通道，也是受控的**新用户注册 HTTP 通道**（OPAQUE register 不是，见 §6 的 P1-14；
微信链默认关闭：`app.auth.wechat.authEnable=0`、`newUserSignup` 仍为 1，见 §1）。**2026-12-16 注**：这些 `app.auth.*` 键权威存储在 Policy Center `sys_policy_value`（seed 仅保留 5 个前端键）；descriptor 中 email / phone `newUserSignup` 默认 0；共享登录入口只自助注册 `app` realm（`adminSignup` 字段已废弃并被 schema 丢弃），app realm 自动建号仍看 `newUserSignup`。

| 端点                    | 守卫                                                                                           | 请求                                     |
| ----------------------- | ---------------------------------------------------------------------------------------------- | ---------------------------------------- |
| `POST /auth/otp/send`   | JwtFree + 签名 + Functional(`authEnable`) + `OtpSendFunctionalGuard`（`sendEnable`）+ 动态限流 | `{ type: 'email' 或 'sms', identifier }` |
| `POST /auth/otp/verify` | JwtFree + 签名 + `OtpFunctionalGuard`（`authEnable`）+ `OtpGuard` + AuthLog                    | `{ type, identifier, verifyCode }`       |

规则：

- **入口白名单（K4 起由 `@RequireRealm` / `@RequireClientType` metadata 表达）**：
  `/auth/otp/{send,verify}` 放行 `admin-web` / `admin-desktop` / `miniapp` / `mobile-app`
  （realm 声明 `admin` + `app`）；声明外 40122。原生端 pre-auth 免签由 `@NativePreAuth` 表达。
- 两个端点挂类级 `@WalnutAdminGuardJwtFree()`，签名仍生效（未登录态按单因子验）。
  类级 `OtpFunctionalGuard` 对两者都生效（读 `app.auth.email` / `app.auth.phone` 的
  `authEnable`，经 Policy Center → `APP:SETTING` 缓存投影）；`send` 另加
  `OtpSendFunctionalGuard`（同组的 `sendEnable`）。
  配置缺失时 `functional.guard` 的「缓存无此键」分支放行，显式 `sendEnable/authEnable != 1`
  时才 **50301 EndPointUnavailable**。
- 发送：`OtpService.sendVerifyCode`（P1-9 起先查登录身份）→ `OtpSharedService.sendVerifyCode`
  生成 `verifyFigure` 位数字码，邮件/短信走 Bull 队列（不阻塞响应），码写缓存
  TTL = `verifyTtl`。**验证码不进任何日志级别**（P0-7）。
  - **P1-9 发送前注册校验**：登录身份不存在且 `newUserSignup != 1` → **静默返回 true、不发码**
    （响应形状不区分「已发」与「按策略不发送」，避免匿名 OTP send 变成账号枚举器；频率
    限制仍由 handler 之前的 throttle 执行）。身份存在时不判账号状态 —— 状态留给 verify 的
    `checkUserAndRoleStatus`，不在发送阶段泄露「账号已停用」。
  - **P0-B 默认关闭自助注册（2026-12-11；2026-12-16 迁移）**：email / phone / github / gitee / google
    各通道的 `newUserSignup` 默认 `"0"`、`authEnable` 保持 `"1"`；这些键已迁入 Policy Center
    `sys_policy_value`（descriptor 默认保持该口径，seed 只留 5 个前端键，`lint:seed` 禁止迁移键回流）。
    默认部署下匿名 OTP / OAuth 只能登录已有账号；建号走管理端或显式开启该开关。
  - **admin realm 自助注册关闭（ADR 0043；2026-12-16 最终）**：公共登录入口只自助注册 `app` realm；
    admin 新账号由管理端创建 / 邀请。`adminSignup` 已成为历史配置字段（Policy Center schema 丢弃旧字段；
    `OtpSettingService.getAdminSignupEnabled` 已移除），不再参与建号决策；发送端与验证端共用同一注册判据
    （`evaluateRealmEntry`，读失败 fail-closed），被禁用的 identity 不发码 / 登录拒 40104。
  - **布尔解析统一（P0-B）**：设置值可能是 `1` / `"1"` / `true`，历史实现 `!!value`
    （字符串 `"0"` 为真）与 `value === 0`（字符串 `"0"` 为假）语义相反。现在 OTP 的
    `newUserSignup` / `authEnable` / `sendEnable` 与 GitHub/Gitee/Google 的
    `newUserSignup` 全部走 `toSettingBoolean`（`apps/server/libs/const/src/app/setting.ts`）：
    **仅 `1` / `"1"` / `true` 为真**。
  - 缓存键带 **purpose**：登录默认 `login`；身份绑定/敏感操作传 `identity:<purpose>`；
    再认证 `reauth`；忘记口令 `password-reset`；
  - 匿名发送写 `AUTH:VERIFY_CODE:visitor:<purpose>:<identifier>`；
  - 已登录的 `system/user/identity/.../send-code` 走带 `userId` 的写法，键为
    `AUTH:VERIFY_CODE:<userId>:<purpose>:<identifier>`；
  - 短信通道由阿里云生成码，本地只落 `AUTH:VERIFY_CODE:ALIYUN:BIZID:<scope>:<purpose>:<identifier>`。
- 校验（`OtpStrategy.validate`）：`email` 走**原子 get-and-delete + 失败计数**
  （`AppTechCacheVerifyCodeService.consumeVerifyCode` → `takeIfValueWithAttempts`：单 Lua 脚本内比对、计数、命中即删；同一码只能成功一次，
  失败达到 5 次即删码锁定）；`sms` 固定走阿里云 `checkSmsVerifyCode`（BizId 一次性），
  失败另计入同一套本地计数并在上限时锁定。错码 → 40000 `business.auth.verifyCodeError`；
  `type` 非法 → 40000 `business.auth.invalidOtpType`。
- 通过后 `OtpService.validateIdentity` 自管 PG 事务：
  - `user_identity` 已有该标识 → identity 存在但 user 缺失 → **50001**（数据完整性）；
    用户行 realm 与入口 realm 不一致 → **40137**（身份解析点主判定，先于自动注册；
    `generateAuthTokens` 的 40121 只是纵深）；一致则取 AT payload；
  - 无标识且允许注册（共享入口恒落 `app` realm，看 `newUserSignup` 与端策略允许；admin realm 不走
    自助建号，管理员由管理端创建 / 邀请）→ 自动建用户 + 建 `user_identity`，发欢迎消息；否则 → **40108 Signup Banned**。
    app realm 的自动建号授予 `app-user`（SELF、零菜单）；app 用户身份行写
    `metadata={source:'app-otp',channel}`；并发首登用 advisory lock + `ON CONFLICT DO NOTHING`
    串行化（不产生 23505）。
  - **P0-A 脏 defaultRole 闸（2026-12-11）**：自动建号在 `createForAuthUser` /
    `SysUserRepositoryService.createUser` 的赋值点再次拒绝 safe role（root / developer，
    UUID 归一比较）。设置写通道已先拦（`app.functional.role.defaultRole` 必须是 active、
    admin realm、非 safe 角色），但历史脏数据即使仍在缓存里，也无法产出 root junction。
  - 欢迎**短信**当前**显式下线**（无阿里云欢迎模板）：`SharedWelcomeService` 只写一条
    warn，不发消息；欢迎邮件维持原实现。重新上线需同时补模板 code / 发送实现 / 文案。
- 回到 controller 的 `authWithOtp`：`generateAuthTokens`（sessionKey 缺省随机 32 字节，
  因为 OTP 没有 OPAQUE 的共享密钥）、把 identity 标记 `verified`、下发 `RT_JTI`，
  最后 `removeVerifyCode(identifier, userId)` 清 visitor + user 两种作用域、全部 purpose
  （P0-7；旧实现只删 visitor 键，auth-user 键没有删除调用方）。
  **BE-18 补偿（2026-12-16）**：若 `verifyIdentity` 等事务内后续写腿失败导致 PG 回滚，
  controller 会补偿删除本次新建的 Redis 会话（`compensateIssuedSession`），避免孤儿会话键。

## 3. 登录后链

### 3.1 AT / RT 双令牌模型

| 令牌 | 载体                                                                    | 服务端状态                                                                                | 关键约束                                                                                                                                                |
| ---- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AT   | `Authorization: Bearer <jwt>`                                           | 无行存储；`validate` 时查会话键                                                           | 含 `sid` + `realm`/`ct` + `av`；过期由 JWT 自身；每请求查 `AUTH:SESSIONS:<userId>:<deviceId>:<sid>`，查无 → 40101                                       |
| RT   | cookie `RT_JTI` / `x-refresh-token` / body.refreshToken（只存 **jti**） | `auth_refresh_token` 行（加密后的 RT JWT + 过期时间 + 绝对上限 + 撤销位 + `client_type`） | cookie 或 header 与设备绑定；RT JWT 只含 `{ jti, sid }`（179346 起不再带 realm/ct，旧 RT 多 claim 仍可验签），`ignoreExpiration: true` 由行过期时间兜底 |

- AT payload（`AppTokenService.getJwtAccessTokenPayload`）：`userId`、`userName`、
  `roleIds`、`roleNames`、`currentRole`（`string | null`）、`currentRoleName`、`roleMode`、`mfaSetup`、
  `mfaVerified`（= 设备 `trusted`）、`sid`（新签发必填，`IWalnutAdminIssuedAccessTokenPayload`）、
  `av`（P0-2 授权版本号）、`realm`（账号域）、`ct`（clientType）。`realm` 取用户实体（权威值），
  `ct` 取登录入口声明。
- **P0-2 授权版本（authzVersion）**：Redis `AUTH:USER:VERSION:<userId>`（纯整数，
  `INCR` 失效）。角色整组替换 / 角色授权或停用 / 用户禁用或软删 / 改密（含清密、OPAQUE
  register）/ 全端登出 / 改名时 INCR；P2-3 后用户级快照是 `AUTH:USER:AUTHZ:<userId>:<av>`，
  版本变化后旧 av 键不可达，不再按用户删除第二份快照。`app.functional.role`（effective
  roleMode）属于**配置**变更：写路径 after-commit 清 `AUTH:USER:AUTHZ:*` 快照（一次
  SCAN/UNLINK；低频），**不** INCR 版本、不强制重登 —— 下一请求快照 miss 后按新 roleMode
  重算。
  `JwtAccessTokenStrategy.validate` 每次比对 AT 的 `av` 与当前版本：不一致 → **40120
  `AUTHZ_VERSION_STALE`**（与 40101「AT 过期」区分；客户端按强制刷新处理）。
  JWT 策略同时用实时快照覆盖 `request.user`（root/visitor 判定与角色集合因此是 live
  membership，不再依赖登录时快照；快照缺失的滚动发布窗口回退 payload）。
- 会话记录只存 `SHA-256(sessionKey)`；`sessionKey` 用于双因子签名派生（HKDF），
  客户端丢失后只能重新登录。
- 服务端不存 AT 黑名单：AT 的失效靠「会话键被删（signout/踢人/改密）→ JWT 层 40101」
  「授权版本落后 → 40120」与「会话键在但撤销事件未覆盖时 sign guard 40112」三道闸。

### 3.2 refresh 轮换：revoke-and-insert

这是本模块最核心的流程（P0-1 终态，2026-10-27 起）：

1. 客户端 `POST /auth/refresh`，凭据三选一：`RT_JTI` cookie（Web/桌面壳）、
   `x-refresh-token` header、body `refreshToken`（非浏览器端）。该端点 Lock / Sign / MFA /
   JWT Free，另挂 `@WalnutTx()` 与 `JwtRefreshGuard`；deviceId 同样支持 cookie 或
   `x-device-id` header。
2. **第一道闸**：`JwtRefreshGuard.canActivate` 用三通道解析出的 jti 调
   `AuthRefreshSharedService.getTokenByJti`（非事务、不锁）：查无行 → **40102**；
   `revoked=true` 且 reason=`rotate` 时按宽限期判定（见 §3.6.6）：宽限内 **40102**，
   宽限外 **40124** 并撤销该用户该设备该端该会话（`clientType` + `sessionId`）范围，
   同设备另一端不误踢；`absolute_expires_at` 到点 → **40123**。
3. 解出该行的 `encrypted_token`（AES-GCM，key 为 `crypto.rtKey`），交给 passport-jwt 验签
   （`jwt.refresh.secret`，`ignoreExpiration: true`，过期由行时间判）。payload 归入
   `req.RT = { sid, jti }`。
4. controller 在 `@WalnutTx()` 事务里调
   `getNewAccessToken(jti, deviceId, req.RT.sid, ctx.em)`：
   - **第二道闸**：`findByJti(jti, em, { lock: true })` 在事务内加 `pessimistic_write` 行锁
     （锁只在活跃事务里生效）。读不到 / 已撤销 / `deviceId` 不匹配 → **40102**；
   - **P0-4 会话一致性**：行上的 `session_id` 非空且与 RT JWT 的 `sid` 不一致 → **40102**；
     旧行为空时在轮换里回填（`uuid` 列会归一成带连字符形态，比较前统一去连字符）；
   - 行已过期：按该行 `(userId, deviceId, clientType)` 撤销后仍抛 **40102**；
   - 查用户与角色、`checkUserAndRoleStatus`（禁用/角色停用 → 40104 族）、
     取设备 `trusted` 作为新 AT 的 `mfaVerified`；
   - **轮换**（`updateRefreshToken`）：旧行置 `revoked=true, revoke_reason='rotate'`，
     生成新 jti（nanoid 24）、新 RT JWT（同 `sid`）、新密文、新过期时间，**INSERT 新行**
     （同 user / device / `session_id`）；不原地复用旧行；
   - `touchAuthSessionTTL`（会话键续到 RT 有效期；绝对上限到点直接抛 **40123**）；**不再 touch MFA verified 缓存**
     （P0-1：该缓存 TTL 固定为 AT 有效期，刷新不延长）；
   - 用同一 `sid` 签发新 AT（`av` = 当前授权版本），并重建 `AUTH:USER:AUTHZ:<userId>:<av>` 快照；
     返回 `{ accessToken, jti: newJti, clientType: rowClientType }`（端类型取 **RT 行**）。
5. controller 用**新 jti** 重种 `RT_JTI` cookie（`maxAge` = RT 有效期）；响应体是否回
   `refreshToken` 只看 **RT 行的 `client_type`**（浏览器 / 桌面壳一律不回，即使请求自报
   `miniapp`；原生端回）。

为什么这样能防重放：旧 jti 的行在轮换事务提交后永久 `revoked`。并发或错峰到达的重放请求，
要么在 guard 的第一道闸读到撤销行，要么在轮换锁内读到撤销行，两者都映射 **40102**。
锁的作用只是把「读校验 + 撤销 + 插入」串行化，保证同维度不会出现两条未撤销行；
**恰 1 路成功由行级撤销保证，不依赖请求同时到达的时序假设**。

同一套轮换被 refresh 与 MFA verify 系列端点共用，下列入口都必须回种新 jti cookie：

- `POST /auth/refresh`
- `POST /auth/mfa/verify`
- `POST /system/user/mfa/totp/verify`
- `POST /system/user/mfa/webauthn/authenticate/verify`

上述端点 + OTP 登录共用 `shouldExposeRefreshTokenInBody(rtRowClientType)`：是否在响应体
回 jti 由 **RT 行的 `client_type`** 决定（浏览器 / 桌面壳一律不回）。客户端按请求自报的
`x-client-type` 不再影响交付通道 —— 自报只能更严格，不能把 HttpOnly RT 变成 body 明文。

### 3.3 signout：撤 RT、清 cookie、清缓存

`POST /auth/signout`（SignFree + DeviceFree + **JwtFree**；身份由 `JwtRefreshGuard` 验过的
RT 行给出 —— 浏览器为 `RT_JTI` cookie，原生端为 `x-refresh-token` / body；AT 不再参与 ——
登出的本质是撤销 RT，AT 过期也必须能撤；MFA / Lock 两个 guard 对「无 user」自跳过）：

1. **撤 RT**：`AuthRefreshSharedService.revokeRTForUserDevice` 只按本行
   `(userId, deviceId, clientType)` 撤现役行（`updateRevokedAndReason`），并在事务提交后
   **只删当前 `sid` 的会话键**；同设备另一端会话保留（P1-5）。
2. **清 cookie**：`AppTechCookieService.clearCookie` 把 `RT_JTI` 置为过期。
3. **事务提交后清缓存**（`AuthSignoutService.clearDeviceCache`）：
   - `AUTH:SESSIONS:<userId>:<deviceId>:<sid>`（当前会话）
   - `AUTH:MFA:VERIFIED:<userId>:<deviceId>:*`（设备级清，含该设备全部会话的 verified 键）
   - 认证后的风险结果（`risk:user`、`risk:user_device` 与 challenge 标记）
   - P2-3 后不再清 `AUTH:PERMISSIONS`（无读写方）；`AUTH:USER:AUTHZ:<userId>:<av>` 由
     TTL 回收，旧 AT 的 `sid` 会话键已删，下一次请求直接 40101

清除完成后再发请求：JWT 层查不到会话键 → **40101**（P0-4 修复后的口径；修复前由 MFA
guard 的 40115 首拦）。会话键删除会发 `AUTH_SESSION_REVOKED`，socket 层按 sid 主动断开
该连接。

**原生端 CAP / Origin 豁免边界（2026-12-17 复审修复）**：`@CapFree('native')` 与
`AuthRequestOriginGuard` 的原生豁免不再信任可伪造的 `x-client-type` 自报；唯一依据是
`isVerifiedNativeSessionRequest` —— 请求必须携带 RT jti 且来自非 cookie 通道（header / body）、
设备 id 合法并与 RT 行的 `deviceId` 匹配、RT 行未撤销且 `clientType` 为 `miniapp` / `mobile-app`。
缺失 / 非活跃 RT / 设备不匹配 / 浏览器 cookie 通道 / 伪造声明一律按普通浏览器校验（CAP 照常要求、
跨站 Origin 40000）。

### 3.4 MFA verify 双通道

| 端点                    | 守卫                               | 行为                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /auth/mfa/status`  | MFAFree + LockFree                 | 返回 `[{ enabled, type }]`：当前用户/设备可用的 MFA 方法状态                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `POST /auth/mfa/verify` | MFAFree + LockFree + `@WalnutTx()` | body `{ trusted }`。**P0-1（2026-12-10）起必须先消费一次性 ticket**：只有**首次开启 MFA** 的 TOTP 绑定 / WebAuthn 注册成功后写 `AUTH:MFA:TICKET:<userId>:<deviceId>:<sessionId>`（120s，`GETDEL` 原子消费）；没有 ticket → **40115**（客户端转 MFA Verified 页输入码）。ticket 通过后再比较用户维度已启用类型数与 `methodsRequiredCount`（不足 → 40000）；随后置 `sys_user.mfa_setup=true`；`trusted=true` 才写设备信任（`trusted=false` 不写、也不清既有信任）；事务后写会话级 `AUTH:MFA:VERIFIED:<userId>:<deviceId>:<sid>`（TTL=AT），并轮换 RT |

真正的第二因子校验发生在系统模块的两个通道，它们同样挂 MFAFree + LockFree，并在成功后
调用同一轮换（TOTP/WebAuthn 验证成功后不需要 ticket —— 证明就是本次请求本身）：

- TOTP：`POST /system/user/mfa/totp/verify`
- WebAuthn：`POST /system/user/mfa/webauthn/authenticate/verify`

**P0-A（安全复审，2026-12-10）**：generate / bind / unbind / webauthn register 都是
MFAFree 的自助端点 —— 对**已存在启用因子**的账号，必须先有既有因子证明（本会话
`AUTH:MFA:VERIFIED:<userId>:<deviceId>:<sid>` 或 trusted 设备；因子管理策略兼容读仍可看
设备级 `AUTH:MFA:VERIFIED:<userId>:<deviceId>:*`），否则 **40115**；这类换绑/新增**不再签发
ticket**。只有首次开启（启用因子数 = 0）允许无证明注册，并在成功后签发一次 ticket
用于 `/auth/mfa/verify` 收尾。`sys_user.mfa_setup` 是派生标志，不作为「已配置」的唯一
判据（避免 true 但零因子的脏数据把用户锁死）。**2026-12-16 注**：admin 端 `/me/tabs/security/tab2`
已接 TOTP 首绑 / 启停 / 换绑 / 解绑、**备用码重新生成**（`POST /system/user/mfa/totp/backup-codes/regenerate`：
`MFA_ENROLL` 再认证 + 现有因子证明 + 4/60s 限流 + 整组原子替换 + no-store + 审计）与 WebAuthn 绑定 /
多凭据列表（`GET /system/user/mfa/webauthn/list`）/ 解绑（`DELETE /system/user/mfa/webauthn/unbind/:id`）。
**旧 TOTP secret / 二维码永不重显**（secret hygiene，`AU-09` 定案）；TOTP 时间步防重放走 Redis 原子单调
CAS（±30s、TTL 180s、并发单胜者、Redis 故障 50302）；TOTP / WebAuthn 控制器已放宽为 admin / app 双域
自助，app MFA 由 `(realm, clientType)` 策略的 `require_mfa` / `require_mfa_setup` 驱动（见
[ADR 0048](../../adr/0048-totp-recovery-replay-and-app-realm-linking-mfa.md) 与 [MFA 手册](../permissions/mfa.md)）。

全局 `mfa.guard` 的判定顺序是：未登录放行 → **effective 角色集合恰好只有 visitor**
（访客只读身份）放行 → `mfaSetup=false` 时：原生端（`miniapp` / `mobile-app`）在
`require_mfa=false`（默认）放行，浏览器端或 `require_mfa=true` 才拒 **40114** → AT 的
`mfaVerified=true` 放行 → 本会话 `AUTH:MFA:VERIFIED:<userId>:<deviceId>:<sid>` 缓存命中放行 → 否则 **40115**。
visitor + 业务角色 COMBINE / SWITCH 当前业务角色都**不**豁免 MFA（effective 集合含非 visitor 角色）。`POST /auth/mfa/verify`
不再是「登录后的设备可信声明」——它是绑定流程的收尾动作，且证明来自 ticket（由真实因子
校验签发）。

### 3.5 踢下线与 force-quit

`AuthSignoutService.doSignout` 按触发类型区分：

| trigger           | 调用方                                                       | 撤销范围                                                                                                                                                               | 在线设备                   |
| ----------------- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| `user-logout`     | `POST /auth/signout`                                         | 本 `(user, device, clientType, session)` 的 RT + 当前 `sid` 会话键；设备级 `AUTH:MFA:VERIFIED` / 风控缓存照旧清                                                        | 无                         |
| `user-kick-other` | `DELETE /system/user/device/force-quit/:deviceId` 等自助踢人 | 目标 `(user, device)` 全部 RT（reason=`userKickOther`）                                                                                                                | socket 通知                |
| `admin-kick`      | 管理端 `force-quit`                                          | 同上，reason 由调用方给                                                                                                                                                | socket 通知                |
| `security-policy` | 改密/清密、密码重置链                                        | 该用户**所有设备**的 RT（`revokeRTForUser`）+ 全设备清 `AUTH:SESSIONS` / `AUTH:USER:AUTHZ:<user>:*` / `AUTH:MFA:VERIFIED:<user>:*`（P2-32）+ **授权版本 INCR**（P0-2） | 事务提交后批量 socket 通知 |

P2-12 修复后（2026-10-28）：`user-kick-other` / `admin-kick` 在撤 RT + socket 通知之外，
事务提交后按设备清 `AUTH:SESSIONS` / `AUTH:MFA:VERIFIED` 两键（设备维度权限缓存已随
P2 授权抽象删除读写路径）。
配合 JWT validate 的会话键校验，被踢设备的旧 AT 立即 40101（不再有「AT 到期前仍可用」的
窗口）。

P2-32 修复后（2026-10-29）：`security-policy`（改密/敏感操作）在 after-commit 同样清三键，
但作用域是**该用户全部设备**（`revokeSession(userId)` 不带 deviceId + 两个 `<user>:*`
前缀清）。双设备用例实测：改密后两台设备的旧 AT 均立即 40101，三键逐个核对已清。

### 3.6 多端内核：realm / clientType / 端级策略（P1，2026-12-11）

三维身份模型（计划 §2.3）：`realm`（账号/权限域）→ `clientType`（客户端形态）→
`deviceId`（服务端签发的安装实例）。三者都进入会话与审计；会话按 clientType + deviceId 隔离，
账号/角色/权限跨端共享。

#### 3.6.1 realm

- 表列：`sys_user.realm` / `sys_role.realm` / `sys_menu.realm`（NOT NULL DEFAULT `admin`，
  存量行回填）。角色唯一约束是 `(realm, role_name)`（`uq_sys_role_realm_name`）。
  179346 起这三列与 `auth_refresh_token.realm` / `sys_log_auth.realm` 均有
  `CHECK (realm IN ('admin', 'app'))`，新增域必须同时改迁移。
- 登录入口不再推导 realm：身份校验通过后取 `sys_user.realm` 作为会话 / AT / RT 的权威域
  （K7a 已落地）。登录前只做载体与登录通道的**允许域**校验：四端静态上限均为 `[admin, app]`
  （K7c 起 miniapp / mobile-app，2026-12-16 起 admin-web / admin-desktop 双域）；统一 OPAQUE
  双域且四端均具备 `opaqueClient`（miniapp 经 WXWebAssembly 适配）；OAuth admin-only，OTP 双域，legacy 微信 app-only；
  策略行 `status` / `allowed_login_channels` 只可收窄（读失败 fail-closed 40122）。不一致在身份解析点返回
  **40137**；token / 会话 / RT 行 / 端点声明之间的不一致仍是 **40121**（K6 起没有观察模式开关）。
- **身份一致性覆盖存量会话**：`validateAccessPayload`（HTTP / WS 共用）与 `getNewAccessToken`
  校验 AT × 会话记录，以及 RT 行 `(realm, client_type)` 是否被载体画像允许；K7a 起不再用
  `getRealmByClientType(行 client_type)` 反推 realm。观察期留下的跨域旧会话无法继续用旧 AT /
  继续 refresh，只能重新登录。
- 权限计算按 realm 隔离：`populatedRolesList` 只返回用户 realm 的角色；`getCorePermissions`
  的 root 全量短路与非 root 根节点都只读当前 realm 的菜单。app 用户因此不会进入 admin
  角色轴（即使 junction 里有残留跨域绑定）。
- app realm 自助注册**已有默认角色**：`createForAuthUser` 在 app realm 授予 `app-user`
  （SELF、零菜单；迁移 179349），admin realm 才用 `app.functional.role.defaultRole`。
  **2026-12-16 起共享公共入口自助注册只落 app realm**（`REGISTRATION_POLICY`：`allowedRealms=[app]`、
  `defaultRealm=app`、`adminSelfSignup=false`）；已有账号始终保留 `user.realm`。OTP / Google / Gitee /
  GitHub / 微信（legacy）的新用户自动建号只在对应通道 `newUserSignup=0` 时受控拒绝 **40108**；开关打开时
  正常建号（Google/OAuth 仍 admin-only）。OTP 入口同时放行 `admin-web` / `admin-desktop` / `miniapp` /
  `mobile-app`；统一 OPAQUE 服务四端（`admin-web` / `admin-desktop` / `mobile-app` / `miniapp`）；
  管理面 app 自助页 `AppSelfService` 与菜单已落地（admin-web 双域承载）。

#### 3.6.2 clientType 与请求声明

解析优先级（`resolveGuardRequestClientType`）：已登录请求以 AT `ct` 为权威；未登录一律
`admin-web`（header / body / query 的自报值不能降档）。非法 `clientType` 由 RealmGuard 统一
**40099**（不静默降级）。登录入口的端允许集由 `@RequireClientType` metadata 声明，RealmGuard
在 `@AuthFlow` 入口执行 **40122**；这些入口都会把 `clientContext` 传给
`generateAuthTokens`（AT `ct` / RT 行 / 会话记录同源）。legacy 的 `/auth/wechat/*` 只允许
`miniapp`，且 `app.auth.wechat.authEnable=0` 默认关闭，不属于当前支持的登录方式。

一致性校验（三方）：

- AT claims（`realm`/`ct`）× Redis 会话记录（`realm`/`clientType`）在
  `JwtAccessTokenStrategy.validate` 比对；不一致时**无条件 40121**（K6 删除观察开关；
  旧会话无字段按 admin/admin-web 兼容）。
- 账号域一致性：RT 行的 `(realm, client_type)` 必须被载体画像允许（`assertCarrierAllowsRealm`）；
  不一致时**无条件 40121**。K7a 起 realm 权威是账号，不再由 `client_type` 反推。
- 刷新请求声明的 clientType × RT 行 `client_type`：shareToken 未放行即 40121；
  RT 行的 `client_type` 与行 `realm` 不被载体允许同样 40121。
- RT JWT 只签 `{ jti, sid }`（179346）：端与域**不**进 RT payload，以 RT 行的
  `client_type` / `realm` 为权威；轮换继承旧行的端与绝对上限，不因刷新漂移。
  历史 RT（带 `realm` / `ct`）仍可验签，strategy 只取 `sid` / `jti`。

登录审计（`sys_log_auth`）新增 `client_type` / `realm`，失败登录同样落盘；非法声明归一为
admin-web（审计是旁路写，不反向影响登录响应）。

#### 3.6.3 端级策略 `auth_client_policy`

当前持久化是每 `(realm, client_type)` 一行（K7b / 迁移 179355 恢复 `realm` 列与组合唯一键）；
同一载体在 admin / app 两个域下可分别配置。`(admin, miniapp)` / `(admin, mobile-app)` 在 K7c
（179356）启用为 `status=true`（其余配置列仍 NULL），`(admin, admin-mobile)` 行已删除；
`(app, admin-web)` / `(app, admin-desktop)` 由 179357 种入、179358 启用；179359 将 desktop / mobile
四行 `require_cap` 归一 NULL（继承 `capSolver='cap-js'` 默认 true）。
字段：`allow_concurrent`、`share_token`、`max_sessions`、`on_new_login`（`reject` / `replace` /
`allow`）、`replace_scope`（`same_client` / `all_clients`）、`absolute_ttl_seconds`、
`allowed_login_channels`、`require_device/sign/cap/mfa`、`require_mfa_setup`、`status`。
迁移内置各端初始行（`admin-web` / `admin-desktop` / `miniapp` / `mobile-app`，
以 contract `ClientType` 为准；四端），**有效默认 `on_new_login=replace` + `replace_scope=same_client`**
（2026-12-19 裁决：同账号同 `clientType` 的新设备登录直接替换旧设备，只保留最新会话；不同 `clientType`
不受影响）。179350 起行内配置列可为 `NULL`，表示继承 contract / Policy Center 默认；旧策略选项
`reject` / `allow` 不删除，可在 Policy Center 按端改回。`allow_concurrent` / `max_sessions` 保持旧默认
`true` / `5`：`replace` 分支不消费它们；显式改回 `reject` / `allow` 时沿用原有语义。

读取顺序：进程内缓存（60s）→ DB 行 → 内置契约 / Policy Center 默认（**`AUTH_CLIENT_*` /
`AUTH_DEFAULT_ABSOLUTE_TTL_*` 与 `client-policy.env.ts` 的 env 兜底层已随 ADR 0046 移除**；旧 env 按
未知键忽略）。`resolve()` 仍以内置默认作为「行缺失 / 读失败」的可用性兜底，但 **`readFailed=true` 不代表可以按默认放行（2026-12-19 Round2：F-04 / F-08 / AUTH-SEC-03）**：登录入口、CAP / Device / Sign 等义务面、AT 校验、refresh 轮换与 `isShareTokenAllowed` 全部消费 `resolveWithMeta.readFailed` —— 读失败按受控 **40122** 拒绝（CAP / Device / Sign 取最严默认）；MFA 读失败时所有 realm 要求 MFA + setup、visitor 不豁免（未装配 `AuthPolicyService` 同样），不再回落 `require_mfa=false` 的账号级基线；读失败不写 60s 缓存，恢复即回源。正常 `status=false` 仍 40122；正常可读的 `require_mfa=false` 仍按显式配置。`auth.client-policy` 族在 Policy Center 中为
`enforce-only`（安全策略行不接受 observe）。**地板（第二轮复审）**：clientType 由客户端自报，未配置端会落到内置默认；因此同 realm 只要有任一策略行，未配置端也会被拉到已配置行的最严值（`max_sessions` / `absolute_ttl_seconds` 取最小，`on_new_login` 取最严，`require_*` 取或；`replace_scope` / `share_token` 不参与地板）。**地板只作用于未配置端**：已配置端保留自己的档位，`absolute_ttl_seconds=null` 继续按 `REALM_POLICY` 默认（admin 7 天 / app 30 天）解析。语义：

- `replace`（**默认**）：按 `replace_scope` 撤销旧会话（提交后精确删旧 sid 的会话键）再签发新会话；
  `same_client` 撤该用户同端全部设备（含当前设备旧会话）——只保留最新一台设备；
  `all_clients` 才撤该用户全部端（默认不得配成 `all_clients`）。
- `reject`（显式选项，40109 旧流程保留）：同设备已有现役 RT → 40109；超过 `max_sessions` 或 `allow_concurrent=false`
  且其他设备有会话 → 40109。
- `allow`：跨设备可并存（受 `max_sessions`），**同设备同端仍替换**（DB 不变量
  `uq_rt_active_device_user (user_id, device_id, client_type)` 只允许一条现役行）。
- 刷新时再读一次 RT 行 `(realm, client_type)` 的策略：`status=false` → **40122**（端停用后旧 RT
  不能继续换发到绝对上限）。

##### 3.6.3.1 安全档位在 Guard 链内的消费（P1-7，2026-12-11）

P1-7 的初始完成范围是 **admin-web / admin-desktop**；K7c 起四端都走现役策略行
（`(admin, miniapp)` / `(admin, mobile-app)` 由 179356 启用；`(app, admin-web)` / `(app, admin-desktop)`
由 179358 启用）。`require_device` / `require_sign` / `require_cap` / `require_mfa` /
`allowed_login_channels` / `require_mfa_setup` 由**现有全局守卫与入口策略**读取
`AuthClientPolicyService` 的端级行决定，**没有新增全局 APP_GUARD、黄金顺序未改**：

| 档位                     | 消费点                 | 语义                                                                                                                                                                                            |
| ------------------------ | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `allowed_login_channels` | 入口策略 / 能力探测    | `NULL` 继承静态通道策略；显式数组与默认取交集（只能收窄，空数组禁用全部通道）                                                                                                                   |
| `require_device`         | `DeviceGuard`          | `false` 且请求**未提供**合法 deviceId 时跳过；已提供的 deviceId 仍走封禁/锁定/IP 漂移校验                                                                                                       |
| `require_sign`           | `SignGuard`            | `false` 直接跳过签名校验（端点级 `SignFree` 语义不变）                                                                                                                                          |
| `require_cap`            | `CapGuard`（前后两次） | `false` 不执行人机验证（Risk 仍评估，只是不消费 challenge）；`NULL` 时四端均具备 CAP 求解能力（`cap-js` / miniapp `cap-wx`）默认 true                                                           |
| `require_mfa`            | `MFA Guard`            | `true` 取消 visitor 豁免；`false`（默认）保持账号级基线：非 visitor 仍按 `mfa_setup` 判定，但原生端（`miniapp` / `mobile-app`）对 `mfaSetup=false` 放行，浏览器端或 `require_mfa=true` 才 40114 |
| `require_mfa_setup`      | MFA Guard / 策略       | `NULL` 继承 `REALM_POLICY.mfaSetupRequired`（admin true / app false）；显式覆盖，`require_mfa=true` 时强制                                                                                      |

clientType 解析（`libs/guards/src/guards/client-profile.ts`）：已登录请求只取 AT `ct`
（服务端签发，权威）；未登录时该 helper 默认 `admin-web`（忽略自报值选通道 / 兜底档位，避免匿名请求自报
`admin-desktop` 选到 `require_cap=false`）。**F-05（2026-12-19）起 pre-auth 的 Device / Sign 义务改由
`AuthPolicyService` 按 `request.auth.declaration` 的合法声明端选择 `(realm, clientType)` 策略行**：声明缺失 /
非法 → `(admin, admin-web)` 最严兜底；声明是自报、只用于选行不证明身份，且 `status=true` 的端由 validation 强制
`requireDevice=true && requireSign=true`（admin UI 启用态锁定并说明），因此伪造声明不能降档。**策略读取失败
（2026-12-19）**：Device / Sign / CAP 按最严默认执行；MFA 对全 realm 要求 MFA + setup、visitor 不豁免（未装配
`AuthPolicyService` 同样），不再回落 `require_mfa=false` 的账号级基线。

**认证层的设备来源门控**：JWT strategy / WS 握手 / 匿名心跳的已验证身份用
`getWalnutAdminDeviceIdWithSource` 保留来源 —— AT `ct` 为 `admin-web` / `admin-desktop`
时只接受签名 `DEVICE_ID` cookie，`x-device-id` header 仅对 miniapp / mobile-app 生效；
浏览器 AT 只带 header 直接 40101。

**原生端 deviceId / 标准 CAP（已实现）**：`require_*` / `allowed_login_channels` / `require_mfa_setup`
已能被四端的 Guard / 入口策略消费（含 K7c 的 admin 原生会话与 2026-12-16 双域 Web / Desktop 行）；
`DeviceGuard` / `SignGuard` / `MFA Guard` / `RiskGuard` 与 `CapGuard` / `LockGuard` 的 deviceId 均走统一
helper（签名 cookie 优先、`x-device-id` 仅可信通道回落）。`admin-web` / `admin-desktop` / `mobile-app`
的 `capSolver='cap-js'`、`miniapp` 的 `capSolver='cap-wx'` 均默认要求 CAP（`require_cap=NULL` 继承 true）；
2026-12-16 全量上线后 miniapp 的 CAP 等价例外与 2027-12-31 门禁已删除（例外登记表为空），
`CapGuard` 支持 cookie 优先 + `X-Cap-Token` 回落。
接入时**不得**用 `SignFree` 或放宽 `require_sign` 来降级。

#### 3.6.4 RT 交付通道

| 端                | 登录/刷新响应                            | 刷新/登出凭据                                 | deviceId             |
| ----------------- | ---------------------------------------- | --------------------------------------------- | -------------------- |
| Web / 桌面壳      | `RT_JTI` HttpOnly cookie                 | cookie                                        | `DEVICE_ID` cookie   |
| 小程序 / 原生 App | body `refreshToken`（jti）+ `clientType` | `x-refresh-token` header 或 body.refreshToken | `x-device-id` header |

三通道共用同一套轮换/撤销：`JwtRefreshGuard` 统一解析 jti，`refresh` 与 `signout` 语义不变。
cookie 侧另有 CSRF 两道闸：生产默认 `SameSite=Lax`（OAuth 回调是顶层 GET，仍带 cookie；
跨站 POST/iframe/XHR 不带），`/auth/refresh` 与 `/auth/signout` 再挂 `AuthRequestOriginGuard`
（Origin 优先、Referer 回落；都缺失的 CLI/原生放行；同源或 CORS 白名单才放行）。
**MFA 轮换端点**（`/auth/mfa/verify`、`/system/user/mfa/totp/verify`、
`/system/user/mfa/webauthn/authenticate/verify`）与 refresh / OTP 登录共用
`shouldExposeRefreshTokenInBody`：判据是 **RT 行的 `client_type`**，不是请求自报的
`x-client-type`。Web / 桌面壳一律只回 cookie（即使声明成 miniapp 也不能从 body 拿到 jti）；
原生端在 body 额外拿到新的 `refreshToken` + `clientType`（否则保存的是已撤销旧 jti）。
端侧必须把 jti 放安全存储（不要 localStorage 明文），且不得跨端复制 token。
响应体与 info 日志都不落 jti 原文：日志里只出现 `digestLogIdentifier(jti)` / 设备键摘要。

#### 3.6.5 会话管理

| 端点                             | 行为                                                                                                                                                                                                                                                                                  |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /auth/sessions`             | 当前用户现役会话（`sid`/`deviceId`/`clientType`/`realm`/`createdAt`/`expiresAt`/`absoluteExpiresAt`/`revokeReason`/`current`）；可按 realm / clientType / deviceId 过滤；admin 端 `/me/tabs/security/tab3` 已有会话管理 UI（列表 / 按 sid 撤销 / revoke-all 保留当前 / visitor 只读） |
| `DELETE /auth/sessions/:sid`     | 撤销该 sid 所属**设备+端**的 RT 行 + 精确删该 sid 会话键（同设备另一端不受影响）；旧 AT 下一次请求 40101；sid 支持 32 hex 与带连字符 uuid                                                                                                                                             |
| `POST /auth/sessions/revoke-all` | 全端登出；`{ keepCurrent: true }` 保留当前 AT 的会话                                                                                                                                                                                                                                  |

下列端点都是**自助作用域**（只操作 `@WalnutAdminDecoratorUser()` 自己的会话），权限门禁走
P0-3 豁免登记表。`keepCurrent=true` 对没有 `session_id` 的 legacy 行按设备一致性保守保留。
socket 主动断开已落地：`AuthSessionService.revokeSession` 发 `AUTH_SESSION_REVOKED`
（userId / deviceId / sid 范围），`AppTechCacheAuthzService.bumpVersion` 发
`AUTH_AUTHZ_VERSION_BUMPED`（userId），`socket.service` 监听后按范围 `disconnect(true)`。
**2026-12-16 更新（R3-B1）**：事件已接入跨实例 Redis pub/sub 总线（`AUTH_EVENT_BUS_ENABLED=false` 可退化为进程内），并补 60s `socket-reconcile` 兜底与 OAuth SSE 跨实例投递；「单实例部署」旧口径仅适用于 B1 之前或关闭总线时。

#### 3.6.6 绝对上限与 RT 重用检测

- `auth_refresh_token.absolute_expires_at`：登录按策略 / D5 写入（admin 7 天、app 30 天），
  轮换只重置滑动 `expired_at`，**不重置**绝对上限；会话 TTL 续期取剩余绝对时间与 RT TTL
  的较小值。到点 → **只撤该设备该端 RT + 该 sid 会话键** + **40123**（`getTokenByJti`
  与 `getNewAccessToken` 双闸；同设备其他端不受影响）。
- reuse detection：旧 jti（`revoked` 且 `revoke_reason='rotate'`）被再次使用时，比较后继
  现役行年龄与宽限期（默认 10 秒）：`AuthRefreshSharedService.resolveReuseGraceSeconds()` 读 Policy Center
  `auth.session.runtime.reuseGraceSeconds`（0..300，代码默认 `AUTH_RT_REUSE_GRACE_SECONDS_DEFAULT = 10` 兜底）；
  observe 候选不生效，enforce 才应用，读取失败 / 越界回落默认：
  - 宽限内 = 并发刷新/多标签竞争 → **40102**（既有语义，不撤销其他会话）；
  - 宽限外 = 疑似盗用 → 只撤销该用户该设备该端该会话（`clientType` + `sessionId`）范围 +
    `[AuthMetrics] rt_reuse_detected` 日志 + **40124**。撤销由事务外的入口闸门执行
    （事务内抛错会回滚，不做半截写）。

#### 3.6.7 新增错误码与开关

| 码    | 常量                                    | 语义                                                                        |
| ----- | --------------------------------------- | --------------------------------------------------------------------------- |
| 40121 | `UNAUTHORIZED_CLIENT_MISMATCH`          | token 的 realm/clientType 与会话/RT 行/端点不符                             |
| 40122 | `UNAUTHORIZED_CLIENT_NOT_ALLOWED`       | 当前入口/策略不允许该 clientType（**capability-denied**，保留会话、不终态） |
| 40123 | `UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED` | 会话达到绝对期限                                                            |
| 40124 | `UNAUTHORIZED_RT_REUSE_DETECTED`        | 轮换旧 jti 在宽限外重放                                                     |

前端（admin）新管线：40121 终态 + `Signout(true)` 撤 RT；40123 / 40124 终态本地登出（40124 额外提示
「RT 重用」）；**40122 是能力拒绝（canonical capability-denied）** —— 只拒绝本次请求、保留登录态
（不清态 / 不 revoke / 不跳登录页，与服务端文案一起抛错 + 端上提示），与 miniapp / mobile-app 一致。
旧回滚拦截器与 `USE_LEGACY_INTERCEPTORS` 开关已在 Round7 删除（`LEGACY_TERMINAL_AUTH_ERROR_CODES` 一并移除）；
唯一管线是 `@walnut/request`，40122 在 admin 也走 canonical capability。40123 不再出现「toast 但永不登出」。

K6 起准入只有一个开关 `AUTH_ADMISSION_MODE`（`observe/entry/all/default-deny`）。
**`NODE_ENV=production` 只接受 `all` / `default-deny`；未设置、显式 `observe` 或 `entry`
都会启动失败**（fail-closed；`AUTH_ALLOW_OBSERVE_IN_PROD=1` 是唯一临时豁免，必须限时并在发布
检查清单登记到期日；dev / test / stage 保持默认 `observe` 不变）。`entry` 只收紧匿名登录/刷新入口，
已认证请求的 `@RequireRealm` / `@RequireClientType` 仍不 enforce，生产只能作为带豁免的过渡态。
生产 `all` / `default-deny` 还必须设置 `AUTH_ADMISSION_COVERAGE_MANIFEST`，指向
`pnpm walnut auth:manifest` 生成、且 `sourceDigest` 匹配当前代码的零缺失清单，否则启动失败。
切换顺序、判据与回滚见 [认证运维 Runbook](../permissions/runbook.md)。
身份一致性（登录入口 / AT 校验 / refresh 轮换）与 CAP / Sign / MFA / Device / Risk 义务
已无第二套开关：前者始终 enforce，后者只由 `AuthPolicyService` 裁决。
`AUTH_RT_REUSE_GRACE_SECONDS`、`AUTH_DEVICE_TRUST_DAYS`、`AUTH_DEFAULT_ABSOLUTE_TTL_*` 与 `AUTH_CLIENT_*`
的公开 env 兜底层已随 [ADR 0046](../../adr/0046-backend-env-config-governance.md) 移除：reuse grace / device trust
运行期由 Policy Center `auth.session.runtime` 管理（代码常量 `AUTH_RT_REUSE_GRACE_SECONDS_DEFAULT = 10` /
`AUTH_DEVICE_TRUST_DAYS_DEFAULT = 30` 是 fail-closed 基准；observe 仅预览，enforce 才生效），绝对 TTL 默认由
contract `REALM_POLICY` 派生（admin 7 天 / app 30 天），client policy 走「策略行 > contract / Policy Center 默认」；
旧 env 按未知键忽略。事件总线调参由 `auth.event-bus.tunables` 管理；通道 / 实例身份改为派生 / 自动生成并在启动摘要
打印；`AUTH_EVENT_BUS_ENABLED=false` 仍是唯一事件总线应急回滚 env。
JWT key ring 的 `JWT_*_KID` / `JWT_*_PREVIOUS_KEYS` 默认零配置（kid=`default`），轮换前先显式设置阶段一 kid。

#### 3.6.8 认证领域事件（P2-6）

`AuthAuditService`（`libs/auth/src/modules/audit/`）发结构化 `[AuthAudit] {type, outcome, userId,
targetUserId, actorId, realm, clientType, deviceId, sessionId, reason, at}` 日志，并提供进程内
计数（`getMetricsSnapshot()`）。**不新增表 / 消息队列 / 指标后端**；登录失败明细仍在
`sys_log_auth`。事件类型：

| 事件                                                       | 触发点                                                        |
| ---------------------------------------------------------- | ------------------------------------------------------------- |
| `login`                                                    | `generateAuthTokens` 成功（会话 / AT / RT / 设备绑定完成后）  |
| `signout` / `user_kick` / `admin_kick` / `security_policy` | `AuthSignoutService` 四种触发                                 |
| `device_kick` / `device_ban`                               | `kickDeviceOffline`（按 revokeReason 区分封禁）               |
| `session_replace`                                          | `applyNewLoginPolicy` 的 replace / allow 同设备让位（顶号）   |
| `session_kick` / `session_revoke_all`                      | 会话管理 API 按 sid 踢 / 全端登出                             |
| `mfa_verify`                                               | 第二因子验证通过（TOTP / WebAuthn / MFA verify 共用 post 腿） |
| `rt_reuse_detected`                                        | RT 重用检测（宽限外 / 事务内两处）                            |

隐私边界：只记录 id 与枚举原因，不记录 token / 验证码 / 口令 / PII；审计写失败不得影响
认证主流程。

#### 3.6.9 WebSocket 握手

WS 握手复用与 HTTP 相同的 `validateAccessPayload`（`libs/auth/src/modules/jwt/access-payload.validator.ts`）：
验签/过期（token service）+ 会话记录存在 + 绝对上限 + realm/ct（含 share_token）+ authzVersion +
实时快照覆盖。设备 id 同样 cookie → `x-device-id` header；随后仍执行设备封禁/锁定闸门。
旧实现只查「会话键 + 版本」，绝对 TTL / realm / ct 与 HTTP 不一致 —— 已在第二轮复审修复，
单测覆盖绝对过期拒绝、header device 通过、双缺失拒绝。

#### 3.6.10 账号定 realm（K7）进度

- **K7a 已完成**：`realm` 权威从「`clientType` 推导」收口到账号 `sys_user.realm`；`resolveClientContext`
  只返回 `{ clientType, isBrowser, declared }`；契约新增载体画像 / 登录通道允许域与
  `assertCarrierAllowsRealm` / `assertChannelAllowsRealm`；`getRealmByClientType` 标 deprecated，
  只允许注册默认 / 历史解释 / 测试。零用户可见变化、无 DB 迁移。
- **K7b 已完成**：策略 / 守卫 / 义务按 `(realm, clientType)` 与 realm
  安全下限收口；迁移 `1793550000000-AuthClientPolicyRealm` 已恢复 `auth_client_policy.realm` 列与
  组合唯一键，并追加 `(admin, miniapp)` / `(admin, mobile-app)` 占位行。
- **K7c 已完成（自动化；真机 / DevTools 证据待补）**：`miniapp` / `mobile-app` 放开 admin realm（管理员账号
  OTP + MFA），MFA / QR 允许集补齐；迁移 `1793560000000-DropAdminMobileClient` 启用
  `(admin, miniapp)` / `(admin, mobile-app)` 为 `status=true`、删除 `admin-mobile` 策略行与 RT 行，
  RT / 策略 CHECK 收窄为四端。`admin-mobile` 已完全移除，无兼容层；统一 `mobile-app`。
  `admin-mobile` 只作为 **历史值** 保留在审计历史与迁移 DOWN 说明里，不再签发。

#### 3.6.11 Policy Center 运行期消费（observe / enforce）

- **descriptor `observeStrategy`**：`preview` 仅允许五个非安全运行期调参族（`auth.cleanup.retention`、
  `auth.observation.thresholds`、`auth.risk.thresholds`、`auth.session.runtime`、`auth.event-bus.tunables`）；
  其余（`auth.client-policy`、`app.auth.*`、`app.global.*`、`app.functional.role`、静态矩阵 / 不变量 /
  限时例外 / bootstrap 开关）为 `enforce-only`。对 enforce-only 族 `PATCH /system/policy-center/modes`
  设 `observe` 被拒（40099）；库中遗留的 observe 行被忽略并在 effective / 运行期按 enforce 投影。
- **唯一运行期读取门面**：`PolicyCenterRuntimeService` 实现 `IPolicyRuntimeResolver`（token
  `WALNUT_ADMIN_POLICY_RUNTIME`，`AuthPolicyRuntimeModule` 以 `@Global` 暴露），内部通过
  `decidePolicyRuntimeValue` 纯函数产出决策：
  - enforce（含过期 observe 自动回落 enforce）：应用存储候选值（`reason=enforce_applied` /
    `enforce_after_expired_observe`）；
  - observe：**绝不应用候选值**，返回调用方传入的代码 / 契约 fail-closed 基准，按可选 `wouldDeny`
    谓词记录 `would_apply` 或 `would_deny`；
  - 读取失败 / 非法值 / 缺失 / 非 preview 键：返回基准并记 `fallback` / `default`（fail-closed）。
- **观测面**：每次决策写有界指标
  `walnut_auth_policy_runtime_decisions_total{policy_key,version,mode,decision,reason}`（标签白名单，非法值归一
  `unknown`）与去重结构化日志 `[PolicyCenterRuntime] key=… version=… mode=… decision=… reason=… source=…`
  （同元组只打一次；不含策略值、PII、密钥）。
- **缓存**：进程内 2 秒短 TTL 避免风险判定每请求放大全量 `getEffective`；本地 value / mode / rollback 写入后
  立即失效；跨实例变更最多延迟 2s，跨进程缓存失效已随 AU-18 / ADR 0047 实现（事件总线失效 + 重连清缓存 + 有界 TTL 兜底）。
- **观察评估与 simulate**：`PolicyCenterObservationService` 读 `auth.observation.thresholds`，纯函数
  `evaluateObservationWindow` 按窗口到期 / 到期前提醒 / 最小样本 / 拒绝率给出 `promotionEligible` 与原因；
  **只读评估、不写库、不自动晋升 enforce**（晋升是显式、带审计的 mode 变更）。`POST /system/policy-center/simulate`
  接受 `observation` 事实样本，对比 before / after（不写库、不产生 revision）。
- **消费接线**：cleanup（refresh purge / legacy 报告 / 孤儿会话 / `sys_log_auth` purge / client policy audit）、
  risk（`SecurityRiskConfigService.resolveThresholds()` + 各 risk 服务）、session runtime（复用宽限 /
  设备信任期）、event-bus tunables（`AuthEventBusService` / `SocketReconcileService`）全部经该门面；
  legacy `app_setting` 迁移键回读与 `OtpSettingService.getAdminSignupEnabled` 已移除。

### 3.7 会话 P-256 key（Sign v3）生命周期（Round12，默认 `off`）

> 已提交本分支（PR #49 待合并；未发布）；`SIGN_V3_MODE` 默认 `off`，v2 仍是生产默认、唯一回退。server legacy 已删（全局收尾事实见本页顶部）。详细错误码见 [认证与权限错误码目录](../permissions/error-codes.md) 与 [设备与请求安全](../permissions/request-security.md#signing)。

- **存储**：不新增 DB 迁移；`AuthSession`（Redis 会话记录）增加 `sessionKeys`：`state`（`none` / `active` / `revoked`）、`activeKid`、keys（`kid` / SPKI / 指纹 / 注册时间）、retiring（旧钥 `retireAt`）。会话记录保留原 TTL / 绝对上限口径；服务端只见公钥。
- **接口（auth 模块，非 security controller）**：`POST /auth/session-key/challenge`（`purpose: register|rotate`，120s 一次性 `GETDEL` + 120s challenge）、`POST /auth/session-key/register`、`POST /auth/session-key/rotate`、`DELETE /auth/session-key`、`GET /auth/session-key/status`。全部 `@AuthenticatedOnly` + 设备绑定（`resolveSignDeviceSource`；失败 40605），realm 接受 admin / app、四端可用；`challenge` / `register` / `status` 为 SignFree（仍要求 AT），`rotate` / `revoke` 走正常签名链。`challenge` / `register` / `rotate` 每 handler 20 次 / 60s / IP。
- **登记**：仅 fresh-login（`session.createdAt` ≤ 5 分钟，refresh 不续期）且当前无旧 key；客户端用新会话 P-256 私钥签 challenge（PoP）；`kid = 'sk1-' + base64url(sha256(SPKI)[0..12])`；失败 40128（challenge / PoP / kid / alg）或 40127（已登记 / 非 fresh / 状态不允许）。`state=active` 后已登录请求可走 v3。
- **轮换 / 撤销**：`rotate` 需新钥 PoP + 旧钥 proof；旧 key 120s `retiring` 宽限，新 key active；`revoke` 置 `state=revoked`、后续 v3 40127；`DELETE` 幂等；**v2 会话仍可用**（撤销的是 v3 key，不清会话）。**review 修复**：V3R-03（歧义 rotate 保留候选、`rotate-ambiguous` retryable）与 V3R-04（pending + active 自动对齐）已修（dist 14/14）；V3R-02 跨层已修：SDK（task-108）+ request/admin（task-110）+ mobile/miniapp（task-111/112），`rotation_in_progress` → business 不终态。
- **鉴权 / 生命周期联动**：`sid` 取 AT，设备取服务器解析（不信任 body / 头）；refresh 同 sid 不换 key；登出 / 撤销 / 踢出清 `sessionKeys` 与客户端本地私钥；客户端登出 best-effort `DELETE /auth/session-key`。**MFA-pending 宽限**的最终目标看服务端状态（`state=none` + fresh ≤5min + 本会话 MFA 未完成 + fail-closed），**不看 AT `mfaVerified`**；**V3R-01 服务端已修（task-107）**：读 `AuthSession` + 本会话 MFA verified cache；40125 `meta` 增 `graceReason`；单测 + 真实 HTTP 8/8 覆盖 post-MFA untrusted / active+untrusted / fresh pending / seed cache 后 40125；未加显式 `mfaPending` claim。**客户端 helper 已修（task-110：admin 删除 `mfaVerified` 预判；post-MFA untrusted 可登记）**。
- **pre-auth（未登录）不在本模块**：`pk1-` 由 `/security/sign/{challenge,initial}` 可选 `preAuthKey` 登记，`SignV3PreAuthVerifier` 验签；仅 admin-web / admin-desktop 未登录，native 保持 sign-free（见 security 模块 §2.6）。
- **模式**：`SIGN_V3_MODE=off|observe|prefer|required`，**默认 `off`**；`off` → v3 / v3-pre 40129；`observe` / `prefer` 接受 v3 / v3-pre；`required` → 已认证 v2（非宽限）/ 匿名 v2 → 40125。`SIGN_V2_MODE` 已删除、不再与 v3 联动；v2 是唯一回退。**未开启非 off 模式，未发布。**

## 4. 外部 OAuth

### 4.1 functional 开关

各 OAuth provider 的开关都读 `APP:SETTING` 的 `app.auth.{google,gitee,github}.authEnable`
（2026-12-16 起权威值是 Policy Center `sys_policy_value`，经缓存投影供既有 getter 读取），
经 `@WalnutAdminDecoratorFunctionalGuard` 在业务前拦截：

- 迁移安全键（`app.auth.*` 等）**恒 fail-closed**：缓存缺键、坏 JSON、部分对象（如只有
  `{"authEnable":1}` 缺 `newUserSignup`）、字段类型 / 范围非法、detailKey 缺失或未声明 →
  **50301 EndPointUnavailable**（2026-12-17 复审修复；`defaultClosed` 不再是前提）；
- 开关值不为 `1` → **50301 EndPointUnavailable**，且发生在 passport guard 之前；
- 校验按 registry schema 完整形状执行，历史 `app.auth.email` / `app.auth.phone` 的
  `dailyLimit` 允许缺省。通用前端 functional 键仍保持「缺省放行」口径（见
  [安全域守卫](./security.md) §1.2）。

### 4.2 Google（FedCM）

- `POST /auth/google`，body `{ credential }`（Google id_token）。
- 入口端白名单：`AuthGoogleStrategy.validate` 在**外部 id_token 校验之前**执行
  `resolveClientContext` + `assertEndpointClientAllowed([admin-web, admin-desktop])`
  （非法声明 40099、其他端 40122）；controller 把同一 `clientContext` 传给
  `authWithGoogleFedCM` → `generateAuthTokens`。
- `AuthGoogleStrategy.verify`：`jose.createRemoteJWKSet` 走
  `https://www.googleapis.com/oauth2/v3/certs`（动态 JWKS，带缓存与 kid 未命中的
  刷新重试 —— **不再是编译期快照**；旧 `google-jwk.ts` / public JSON 已删除），
  `jose.jwtVerify` 校验 `issuer`（`https://accounts.google.com` /
  `accounts.google.com`）与 `audience`（`auth.google.clientId`），并**强制**
  `email_verified === true`、`sub` / `email` 非空；失败一律 **40107 OAuth Failed**。
- **P1-10（2026-12-11，已补全）**：`AuthGoogleService.validateGoogle(sub, email)` 的
  解析顺序是
  1. `sys_user_oauth(provider='google-one-tap', provider_id=sub)` 已绑定 → 复用该用户；
  2. 未绑定但邮箱登录身份已存在 → **复用该用户并补绑**（Google 的 `email_verified`
     已证明邮箱所有权；这与 gitee/github 的 `emailAlreadyBound` 拒绝是刻意差异）；
  3. 都没有 → 按 `app.auth.google.newUserSignup` 建号，写
     `sys_user_identity(emailAddress/login, verified=true)` + `sys_user_oauth` 绑定，
     并发欢迎邮件；
  4. 建号分支与 gitee/github 一样走自管 RLS `system` 事务。
  5. **40108 分支**：同邮箱 identity 存在但 `verified !== true` 或 `status !== true`、
     identity 存在但用户不存在、绑定行存在但用户不存在，以及 `newUserSignup=0` 时，
     统一 **40108 Signup Banned**（不复用、不建第二行 identity）。
  - **2026-12-16 事务边界修正**：controller 不再挂 `@WalnutTx()`；`loginWithGoogle` 在 service
    自有事务里原子完成「账号解析 / 建号 / 绑定 + 令牌签发」（失败整体回滚并补偿会话），
    事务提交后才回种 cookie / 写 `req.user` 供 AuthLog 审计。
- 日志只留 `sub` 的 SHA-256 前 12 位；id_token 校验通过后，登录审计 `sys_log_auth.identifier`
  记录 email（审计标识），应用日志不写 id_token 原文 / name / picture。
- 若将来决定**下线**：删除 `/auth/google` 端点、contract `AuthRoutes.GOOGLE`、
  `app.auth.google` 设置与 admin 的 `vue3-google-signin` 入口即可；已写入的
  `sys_user_oauth(provider='google-one-tap')` 行可保留（不再参与登录），
  不建议批量删除绑定行。

### 4.3 gitee / github（授权码 + SSE）

| 端点                                      | 守卫                                                                                                      | 行为                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /auth/oauth/{gitee,github}/url`      | JwtFree + Functional；签名生效                                                                            | 返回 IdP 授权 URL：`state = base64url(JSON{lang,nonce}) + "." + HMAC-SHA256`（P2-13，签名密钥复用 `app.session.secret`；nonce + **发起 deviceId（只落 Redis，不外发给 IdP）** 存 `AUTH:OAUTH_STATE:<nonce>`，10 分钟 TTL）                                                                                                                                                                                                                |
| `GET /auth/oauth/{gitee,github}/callback` | JwtFree + SignFree + Functional + `OAuth{Gitee,GitHub}Guard` + AuthLog + `@Render('template/oauth/done')` | guard 在换 code 前验 state：缺 `code` / 验签失败 / 重放 / 跨设备 → **40000**（受控壳，不进入外部 token 交换）；`consumeState` 返回 Redis 里签发时落下的 deviceId（已是「验签 + 一次性 + 与请求设备相等」三合一），handler 只从 `req.oauthState` 取；**账号解析 / 建号 / 绑定 + 邮箱校验 + 令牌签发在 service 自有事务内原子完成（控制器不挂 `@WalnutTx()`）**，事务提交后才回种 cookie / 向 `oauth/{provider}/device/<deviceId>` 投递 SSE |
| `GET /auth/oauth/{gitee,github}/sse/:fp`  | JwtFree + SignFree；Device 等其余全局守卫仍生效                                                           | `@Sse` + `@Res()` 直写流，不属于统一响应壳（P3-8 豁免）；`:fp` 段**仅为前端兼容、不参与频道键**，频道键 = 服务端签名 device cookie 推导的 deviceId（F-04）                                                                                                                                                                                                                                                                                |

- **换码失败不映射 40000**：`state` 缺失/验签失败/重放/跨设备在 guard 层受控 **40000**；
  授权码换 token 的上游/网络失败由 passport 原样抛出，当前落在 **50000**，不要写进 40000 分支。
- 端白名单：`/url`、callback 的 guard 与 handler 都调用 `resolveClientContext` +
  `assertEndpointClientAllowed([admin-web, admin-desktop])`；guard 内的校验先于 state 消费与
  code 交换（非法声明 40099、miniapp/mobile-app 40122）。callback 的 `clientContext` 继续
  传给 `generateAuthTokens`，AT `ct` / RT 行 / 会话记录与入口声明一致。
- **2026-12-16 事务边界修正（OAuth 事务收口）**：回调不再在 controller 上挂 `@WalnutTx()`。
  `OAuthGiteeService.loginWithOAuth` / `OAuthGitHubService.loginWithOAuth` 在服务自有事务里
  原子完成「账号解析 / gitee-或-github 绑定或自动注册 → `emailAddress` 身份标记 `verified` →
  `generateAuthTokens`（同 §2.4 的装配） + 会话」；失败时 PG 整体回滚并补偿删除已创建的
  Redis 会话，handler 在**事务外**返回同一个 HTML 结果页并通过跨实例 `OAuthSseBridgeService`
  / `AppTechSseService.sendToClient` 向 `oauth/{provider}/device/<deviceId>` 频道发
  `{ success, message, data }`：`event` 为 `token:gitee` 或 `token:github`，`data` 携带
  `accessToken` 与 `sessionKey`。旧实现「controller `@WalnutTx()` 内先签发再标记」在异常时
  可能提交部分写入；现在以 service 事务为准。
- 失败同样走 SSE：`{ success: false, message: <i18n 文案>, data: {} }`，并异步记失败登录风险。
- P2-13（2026-10-28）+ F-04（2026-11）：`state` 由服务端签发（HMAC 签名 + 一次性 nonce + deviceId 绑定），callback guard 先验签再换 code；deviceId 只落在 Redis（state 明文段只有 lang/nonce，避免把稳定设备标识经 302 外发给 IdP 并落进对方日志/Referer）；SSE 频道键 = 服务端签名 device cookie 推导的 deviceId（URL 的 :fp 不再参与），跨设备/重放/篡改的登录 CSRF 形态全部被拒。
- 外部边界：真实 IdP 的 `code` 交换与回调需要外部网络与有效应用配置，API 回归覆盖
  「functional 关闭 50301 / 缺 code 40000 / state 篡改·重放·跨设备 40000 / `/url` 拼装形态 /
  本地校验失败」这些纯本地路径。

## 5. 接口表

响应形态统一为 HTTP 200 + `body.code`（成功 20000）；标 `FreeResponse` 的两处例外见 §2.2。
「守卫链」列只写与默认全链不同的 Free/附加 guard；未列出的全局守卫照常执行。

| 方法 / 路径                                      | 守卫链                                                                                                                                                                                                                          | 权限点                    | 请求 → 响应                                                                                                                                                                                                    |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET `/auth/permissions`                          | 全链                                                                                                                                                                                                                            | 无                        | — → `AuthCorePermissionsDTO`（菜单树/路由树/权限串/keepAlive/indexMenuName/affixedTabs/internalIframeList；顶层是首个根节点的 children，P3-4）                                                                 |
| POST `/auth/signout`                             | SignFree + DeviceFree + JwtFree + `AuthRequestOriginGuard` + `JwtRefreshGuard`（RT cookie / header / body）                                                                                                                     | 无                        | — → `true`（清 RT 行 + `RT_JTI` cookie）；跨站 Origin 在 guard 层 40000；原生豁免需核实 RT 行 + 设备 + 非 cookie 通道（2026-12-17 复审修复）                                                                   |
| GET `/auth/keys`                                 | 全链 + `@RequireRealm(admin, app)` + `app:shared:vendor:keys`（独立权限点，不按端复制）                                                                                                                                         | `app:shared:vendor:keys`  | — → `{ B: <EncryptResponse 信封> }`（vendor.baidu）；app realm 默认无权限 40105；admin realm 的 root / developer 保持 20000（root 全量菜单、developer 显式授权），admin / visitor 40105；native 有权限仍 40012 |
| POST `/auth/opaque/login/start`                  | JwtFree + Functional(`authEnable`) + 入口白名单（`admin-web` / `admin-desktop` / `mobile-app` / `miniapp`）                                                                                                                     | 无                        | `{ identifier, identifierType?, start }` → `{ start, identifier }`（canonical userName）；旧 `/auth/opaque/user/login/start` 兼容别名                                                                          |
| POST `/auth/opaque/login/finish`                 | JwtFree + Functional + `AuthOpaqueUserGuard` + 入口白名单                                                                                                                                                                       | 无                        | `{ userName, finish }` → `{ accessToken, sessionKey, clientType }` + RT cookie（mobile-app / miniapp 回 `refreshToken`）                                                                                       |
| POST `/auth/opaque/login/client-error`           | JwtFree + 入口白名单                                                                                                                                                                                                            | 无                        | `{ userName, clientError }` → 恒 40103；旧 `/auth/opaque/user/login/client-error` 兼容别名                                                                                                                     |
| GET `/auth/opaque/user/status`                   | JWT + 入口白名单 + MFAFree                                                                                                                                                                                                      | 无                        | — → `{ set, usable, resetRequired }`                                                                                                                                                                           |
| POST `/auth/password/strength/check`             | 公开只读（SignFree / CapFree / DeviceFree）                                                                                                                                                                                     | 无                        | `{ prefix }` → `{ prefix, entries: [{suffix,count}] }`；k-anonymity SHA-1 前缀；本地语料 + 可选远端 range；fail-open                                                                                           |
| GET `/auth/capabilities`                         | 公开只读（SignFree / CapFree / DeviceFree）                                                                                                                                                                                     | 无                        | 载体能力 + 通道可用性 + 注册策略摘要；旧 `/auth/app/capabilities` 保留且 `password=false`                                                                                                                      |
| POST `/auth/opaque/user/register/start`          | JWT 生效（无 Free）+ **reauth ticket**（P1-9）                                                                                                                                                                                  | 无                        | `{ start, reauthToken }` → string；已登录补挂口令（P1-14：不再按 userName 查重）                                                                                                                               |
| POST `/auth/opaque/user/register/finish`         | JWT 生效 + `@WalnutTx()` + **reauth ticket 消费**（P1-9）                                                                                                                                                                       | 无                        | `{ finish, reauthToken }` → boolean；按 `userId` upsert password identity；成功后**全端下线**（security-policy/updatePass）+ 授权版本 INCR                                                                     |
| POST `/auth/opaque/user/change-password/start`   | Functional(`change`) + **reauth ticket**（P1-9）                                                                                                                                                                                | 无（双域自助，仅本人）    | `{ start, reauthToken }` → string                                                                                                                                                                              |
| POST `/auth/opaque/user/change-password/finish`  | Functional(`change`) + `@WalnutTx()` + 操作日志 + **reauth ticket 消费**（P1-9）+ sensitive step-up（**Round8：仅此端点、且仅账号无可用 step-up 方式时，同一请求有效 reauth ticket 等价 `X-Sign-Ticket`；有可用方式仍 40119**） | 无（双域自助，仅本人）    | `{ finish, reauthToken }` → boolean；password identity 按 `userId` **upsert**；全设备撤 RT（reason=`updatePass`）+ 授权版本 INCR                                                                               |
| POST `/auth/opaque/user/reauth/start`            | JWT + `@WalnutTx()`                                                                                                                                                                                                             | 无（自助豁免）            | `{ start }` → base64 `loginResponse`；旧口令 OPAQUE 交换第一腿（scope=`reauth`，不签发 token）                                                                                                                 |
| POST `/auth/opaque/user/reauth/finish`           | JWT + `@WalnutTx()`                                                                                                                                                                                                             | 无（自助豁免）            | `{ finish }` → `{ reauthToken, expiresIn }`（300s，Redis 只存 SHA-256）                                                                                                                                        |
| POST `/auth/opaque/user/reauth/otp/send`         | JWT + OTP `sendEnable` + 动态限流                                                                                                                                                                                               | 无（自助豁免）            | `{ type }` → boolean；发往本人已验证登录身份（purpose=`reauth`，userId 作用域）                                                                                                                                |
| POST `/auth/opaque/user/reauth/otp/verify`       | JWT + OTP 动态限流                                                                                                                                                                                                              | 无（自助豁免）            | `{ type, verifyCode }` → `{ reauthToken, expiresIn }`                                                                                                                                                          |
| POST `/auth/opaque/user/password/forget/send`    | JwtFree + Functional(`app.auth.opaque.forget`) + OTP `sendEnable` + 动态限流                                                                                                                                                    | 无                        | `{ type, identifier }` → boolean；账号不存在/停用**静默 no-op**（不可枚举）                                                                                                                                    |
| POST `/auth/opaque/user/password/forget/start`   | JwtFree + Functional(`forget`)                                                                                                                                                                                                  | 无                        | `{ type, identifier, verifyCode, start }` → `{ start, resetToken, userName, expiresIn }`（resetToken 600s）                                                                                                    |
| POST `/auth/opaque/user/password/forget/finish`  | JwtFree + Functional(`forget`) + `@WalnutTx()`                                                                                                                                                                                  | 无                        | `{ resetToken, finish }` → boolean；写新口令 + 全端下线 + authzVersion INCR（resetToken 一次性）                                                                                                               |
| POST `/auth/opaque/admin/password/update/start`  | 全链                                                                                                                                                                                                                            | `system:user:pass:update` | `{ id, start }` → string；写前 `assertUserInScope`（数据权限天花板 + 目标 root/developer/safe user 仅 root 可操作，P1-2）                                                                                      |
| POST `/auth/opaque/admin/password/update/finish` | `@WalnutTx()` + 操作日志                                                                                                                                                                                                        | `system:user:pass:update` | `{ id, finish }` → boolean；目标用户 password identity **upsert**（无口令用户建行 ⇒ 管理端设初始口令）；目标用户全设备撤 RT/会话 + 版本 INCR；同一目标保护判据                                                 |
| POST `/auth/opaque/admin/password/clear`         | `@WalnutTx()` + 操作日志                                                                                                                                                                                                        | `system:user:pass:clear`  | `{ id }` → boolean（幂等；删 password identity + **security-policy 全端下线**，P0-2）；同一目标保护判据                                                                                                        |
| POST `/auth/otp/send`                            | JwtFree + Sign + Functional(`authEnable`) + Functional(`sendEnable`) + OTP 限流（P1-16 起动态 `sendLimit`/`sendTtl` 生效且同步 blockDuration）                                                                                  | 无                        | `{ type, identifier }` → boolean；关闭 50301；未知 identifier 且 `newUserSignup=0` 时**静默不发码**（P1-9）                                                                                                    |
| POST `/auth/otp/verify`                          | JwtFree + Sign + Functional(`authEnable`) + `OtpGuard` + AuthLog + `@WalnutTx()`                                                                                                                                                | 无                        | `{ type, identifier, verifyCode }` → `{ accessToken, sessionKey, clientType }` + RT cookie；码原子消费（一次性 + 5 次失败锁定，P0-7）；事务内后续写腿失败时补偿删除本次新建 Redis 会话（BE-18）                |
| POST `/auth/refresh`                             | Lock/Sign/MFA/JWT Free + `AuthRequestOriginGuard` + `JwtRefreshGuard` + `@WalnutTx()`                                                                                                                                           | 无                        | RT（cookie/header/body）→ `{ accessToken, refreshToken?, clientType }` + 新 RT cookie；行 `session_id` 与 RT JWT `sid` 一致；绝对上限 40123 / reuse 40124；跨站 Origin 40000                                   |
| GET `/auth/sessions`                             | 全链（自助作用域）                                                                                                                                                                                                              | 无（P0-3 豁免登记）       | query `realm?/clientType?/deviceId?` → `{ items: [...] }`（当前用户现役会话）                                                                                                                                  |
| DELETE `/auth/sessions/:sid`                     | 全链 + `@WalnutTx()`（自助作用域）                                                                                                                                                                                              | 无（P0-3 豁免登记）       | — → `true`；撤该设备 RT + 删会话键，旧 AT 下一次 40101                                                                                                                                                         |
| POST `/auth/sessions/revoke-all`                 | 全链 + `@WalnutTx()`（自助作用域）                                                                                                                                                                                              | 无（P0-3 豁免登记）       | `{ keepCurrent? }` → `{ revoked: number }`                                                                                                                                                                     |
| POST `/auth/session-key/challenge`               | `@AuthenticatedOnly` + 设备绑定；SignFree；每 handler 20/60s/IP（**Round12**）                                                                                                                                                  | 无                        | `{ purpose: 'register' \| 'rotate', previousKid? }` → `{ challengeId, challenge, expiresAt }`（120s 一次性）                                                                                                   |
| POST `/auth/session-key/register`                | 同上（SignFree）                                                                                                                                                                                                                | 无                        | `{ challengeId, kid, alg, publicKey, signature }` → `sk1-` 登记成功；仅 fresh-login 5min、无旧 key；错 PoP 40128 / 已登记 40127 等                                                                             |
| POST `/auth/session-key/rotate`                  | 正常签名链 + 20/60s/IP                                                                                                                                                                                                          | 无                        | 新钥 PoP + 旧钥 proof → 新 key active；旧 key 120s `retiring` 宽限                                                                                                                                             |
| DELETE `/auth/session-key`                       | 正常签名链（幂等）                                                                                                                                                                                                              | 无                        | — → `true`；撤销当前 sid 的 key（`state=revoked`），会话保留；后续 v3 40127                                                                                                                                    |
| GET `/auth/session-key/status`                   | `@AuthenticatedOnly` + 设备绑定；SignFree + **MFAFree**（只读、不登记；MFA-pending 可安全读取，`registration.allowed=false`）                                                                                                   | 无                        | — → key 状态 / 登记预检（fresh-login、可登记等）/ 服务端版本能力（`accepted` / `recommended` / `required`）；challenge / register 仍受 MFA guard（MFA-pending 不能登记）                                       |
| GET `/auth/mfa/status`                           | MFAFree + LockFree + `@WalnutTx()`                                                                                                                                                                                              | 无                        | — → `[{ enabled, type }]`                                                                                                                                                                                      |
| POST `/auth/mfa/verify`                          | MFAFree + LockFree + `@WalnutTx()`                                                                                                                                                                                              | 无                        | `{ trusted }`（+ 服务端 ticket）→ `{ accessToken }` + 新 RT cookie；无 ticket → 40115（P0-1）                                                                                                                  |
| POST `/auth/google`                              | JwtFree + SignFree + Functional + `AuthGoogleGuard` + 端白名单                                                                                                                                                                  | 无                        | `{ credential }` → `{ accessToken, sessionKey }` + RT cookie；非法声明 40099 / 非 admin 端 40122；账号解析 / 建号 / 绑定 + 签发在 `loginWithGoogle` 自有事务内原子完成（无 controller `@WalnutTx()`）          |
| GET `/auth/oauth/gitee/url`                      | JwtFree + Functional + 端白名单                                                                                                                                                                                                 | 无                        | — → 授权 URL 字符串；非法声明 40099 / 非 admin 端 40122                                                                                                                                                        |
| GET `/auth/oauth/gitee/callback`                 | JwtFree + SignFree + Functional + `OAuthGiteeGuard`（端白名单先于 state/换码）                                                                                                                                                  | 无                        | `?code&state` → `@Render` 页面 + SSE 投递；账号解析 / 绑定 / 令牌签发在 `loginWithOAuth` 自有事务内原子完成，失败回滚 PG + 补偿会话                                                                            |
| GET `/auth/oauth/gitee/sse/:fp`                  | JwtFree + SignFree + Functional；Device 等其余全局守卫生效                                                                                                                                                                      | 无                        | — → text/event-stream                                                                                                                                                                                          |
| GET `/auth/oauth/github/url`                     | 同 gitee（`/auth/oauth/github/*`）                                                                                                                                                                                              | 无                        | 同 gitee                                                                                                                                                                                                       |
| GET `/auth/oauth/github/callback`                | 同 gitee                                                                                                                                                                                                                        | 无                        | 同 gitee（`event: 'token:github'`）                                                                                                                                                                            |
| GET `/auth/oauth/github/sse/:fp`                 | 同 gitee                                                                                                                                                                                                                        | 无                        | 同 gitee                                                                                                                                                                                                       |

登录成功后所有端点返回的 AT 都带 `sid`；AT 与 RT 的有效期来自 `jwt.access.expire` /
`jwt.refresh.expire`（秒）。统一能力端点由 `AuthCapabilitiesController` 注册，控制器前缀精确为
`/auth/capabilities`（不会误匹配旧 `/auth/app/capabilities`；后者由独立 controller 保留且 `password=false`）。

> `/auth/wechat/*` 不在上表展开：它是 legacy / 默认关闭的微信小程序登录（见 §1 的 legacy 口径），
> 当前支持的登录方式不含微信；app realm 为手机/邮箱 OTP + 统一 OPAQUE；旧 `/auth/app/password/*`
> 已移除。

## 6. 已知行为注记

以下均已在 `apps/server/apps/api/test/api/DESIGN-ISSUES.md` 登记，这里只写现状与指向：

- **P0-1（已修复）**：RT 轮换为 revoke-and-insert；旧 jti 行级一次性，重放确定性 40102。
  同维度多行是常态（历轮 `rotate` 撤销行 + 恰一行现役行），判「已登录」必须筛
  `revoked=false`（`findActiveByDeviceIdAndUserId`）。
- **P0-2 / P0-4（已修复）**：双因子派生失败不再降级单因子（40112）；JWT `validate` 每请求
  查 `AUTH:SESSIONS`，查无 40101。会话吊销的拦截层级因此是「JWT 先于 sign」。
- **P0-3（已修复）**：CAP 校验缓存键掺 token 指纹，TTL 按毫秒转秒。
- **P1-1 / P1-9（已修复，当时口径）**：key rotate 读腿加锁；当时的 RT 撤销按
  `(userId, deviceId)` 全量。P1-5 起 signout 已收窄为 `(user, device, clientType, session)`；
  踢人/改密仍按设备/用户全量。
- **P1-3 / P1-14（已修复，2026-10-28）**：opaque register 端点摘掉 JwtFree（匿名 40101）；
  服务层改为按 `req.user.userId` **upsert** password identity（存在即替换 value/valueHash，
  不存在则建），不再按 userName 查重抛 40001、不建用户 —— 语义明确为「已登录用户补挂
  口令」；新用户注册走 OTP 链。
- **P2-1（设计立场）**：已登录且 **effective 集合含非 visitor 角色**的用户强制 `mfaSetup=true`，
  无灰度开关；effective 集合恰好只有 visitor 的只读访客按 visitor 豁免。原生端
  （`miniapp` / `mobile-app`）在 `require_mfa=false` 时对 `mfaSetup=false` 放行；浏览器端或
  `require_mfa=true` 才 40114。settings 的 `app.auth.mfa` 不控制该 guard。
- **P2-9（已修复）**：`app.functional.role` 缺省为 GLOBAL/combinable，零配置下 COMBINE
  用户的全部角色参与权限合并；P2-3 后权限串由 `AuthorizationProvider` 从实时 membership
  派生，`GET /auth/permissions` 只回菜单树/路由树/权限串，不再写设备维度缓存。
- **P3-4（裁决接受）**：`/auth/permissions` 的 `permissionMenuTree` 顶层是「首个根节点的
  children」，单根无子级时为空数组；前端菜单装配按此形状消费。
- **visitor 语义（2026-12-11）**：effective 集合含 visitor 时，`/auth/permissions` 下发本
  realm 的 `status=true && show=true` 全量菜单（不靠 `sys_role_menu`），权限串只含只读后缀
  （`list` / `read` / `tree` / `detail` / `export` / `download` / `getDevice` / `getSnapshot` /
  监控只读指标）+ `app:shared:ali:sts`；`create` / `update` / `delete` / `recover:mine` 等写
  动作永不并入。`visitor + 业务角色 COMBINE` 为并集（业务角色写权限保留）；SWITCH 当前业务
  角色不因 junction 含 visitor 获得额外只读/页面。AUTHZ-06 不回归。
- **P0-B 设备隐私（2026-12-11）**：`getCurrentUser` / `getHistoryUsers` 已从 visitor 只读
  后缀白名单移除；`/system/device/list`、`/system/device/:id/current-active-user`、
  `/system/device/:id/history-users` 另挂 root/developer/admin 角色策略 + `VisitorDeny`
  （visitor-only 40105）。匿名 OTP 注册即使被显式开启，游客也不能读取设备 IP/定位/硬件
  或「设备 → 用户」映射。
- **P3-5（已修复）**：webauthn verify 的 simplewebauthn 异常已包装为受控 40000。
- **P1-15（历史修复，2026-10-28）**：`AUTH:PERMISSIONS` 缓存 TTL 与 AT 有效期同秒数
  （修复前写成 `AT 秒数 * 1000`，30 分钟 AT 实际驻留 ~20.8 天）；P2-3 后该设备维度键已
  无读写方，现役快照是 `AUTH:USER:AUTHZ:<userId>:<av>`，本条只作历史口径。
- **P1-10（已补全，2026-12-11）**：Google 登录不再依赖 `defaultClosed`；`validateGoogle` 按
  「已绑定 → 同邮箱复用并补绑 → 按 `newUserSignup` 建号」解析，写
  `sys_user_identity(emailAddress/login, verified=true)` + `sys_user_oauth`；id_token 校验
  改为远程 JWKS + `email_verified === true`，日志只留 sub 摘要。**2026-12-17 复审修复**：
  `app.auth.*` 等迁移安全键整体改为 fail-closed（缓存缺键 / 坏形状 / 部分对象一律 50301），
  不再区分是否声明 `defaultClosed`。
- **P2-12（已修复，2026-10-28）**：`user-kick-other` / `admin-kick` 撤 RT 之外，事务提交后
  按设备清会话/权限/MFA verified 三键；配合 P0-4 的 JWT 会话校验，旧 AT 立即 40101。
- **P2-13（已修复，2026-10-28）**：OAuth `state` 改为签名 + 一次性 nonce + deviceId 绑定，
  callback guard 在换 code 前校验；篡改 / 重放 / 跨设备一律受控 40000。
- **P2-14（已收口，179345）**：并发 `login/finish` 的「读后写」由部分唯一索引
  `uq_rt_active_device_user (user_id, device_id, client_type)` 兜底（179345 由两列扩为三列），
  23505 翻译为 **40109**；判据读腿另持锁，不再出现「两个并发登录都成功、后写者覆盖 RT 行」。
- **P2-32（已修复，2026-10-29）**：`security-policy`（改密/清密）在 all-device 撤 RT 之外，
  after-commit 清全设备会话/权限/MFA verified 三键；双设备用例断言旧 AT 均立即 40101。
- **P1（2026-12-11，多端内核）**：realm / clientType / `auth_client_policy` / RT 三通道 /
  会话管理 / 绝对上限与 reuse detection / socket 主动断开 / P1-9 OPAQUE-OTP 收口 /
  P1-10 Google 补全均已落地，P2 授权抽象（`AuthorizationProvider` + `PermissionMatcher`）
  也已落地，细节见 §3.6 与计划 §3.2/§3.3。Device / Sign / MFA / Risk 与 CAP / Lock 的 deviceId
  均走统一 helper / `resolveGuardDeviceId`（`5bb3cba5`，未 push，`AU-05` 关闭）。
  **2026-12-16 已实现（本地已提交；2026-12-17 收口共 26 个 commit `eb8ee611..b34d55f5`，未 push；实现批次 `55c65056..cef6ef77`，其后含清理、文档与
  新波次改动，详见 git log）**：双域 admin-web / admin-desktop、
  统一 OPAQUE（`/auth/opaque/login/*`，旧 `/auth/opaque/user/login/*` 兼容别名，**仅 `opaque-v1`
  可读**，非 `opaque-v1` 不读 / `resetRequired`，旧格式识别分支删除、历史迁移 / 审计保留）、
  中立 QR + 同域确认、标准 CAP + `X-Cap-Token` 回落（**miniapp 已全量接入 `cap-wx` + OPAQUE，
  等价例外 / 2027 门禁移除**）、Policy Center v1 后端 + Admin UI（`/system/policy-center` 五 tab /
  FamilyEditor / CodeMirrorMerge diff / 回滚 / 模式 / 例外 / simulate / 菜单 + 权限 + locale seed；目录 /
  effective / revision / diff /
  simulate / mode / rollback；**2026-12-16 运行期波次已补齐 observeStrategy / 运行期门面 / 五个 preview 族消费接线 /
  观察评估只读 / simulate observation / legacy 回读移除**）+ `app_setting` 迁移（16 键迁入
  `sys_policy_value`、HKDF 代码不变量、seed 仅 5 前端键）、env 治理（单一 `env-registry`、移除
  `AUTH_CLIENT_*` / TTL / reuse grace / device trust 公开 env 与旧开关、Phase 1–2 过渡 env 退役与实例身份派生）、
  统一能力探测；详见
  ADR 0043 / 0044 / 0045 / 0046、
  [realm 计划 §12](../../plans/auth-realm-capability-unification-plan.md)、
  [app_setting 迁移计划](../../plans/auth-config-policy-center-migration-plan.md) 与
  [env 治理计划](../../plans/backend-env-config-governance-plan.md)。
  app 默认角色 `app-user` 已在 179349 落地；旧 app-password 模块 / 路由 / 设置 / `@node-rs/argon2`
  已移除（旧行仅惰性残留）；微信入口是 legacy / 默认关闭，不是当前登录方式。
  `AUTH_REALM_ENFORCE` / `AUTH_CLIENT_ENFORCE` / `AUTH_ADMISSION_OBLIGATIONS` 已删除（K6 及 env 治理）；
  身份一致性始终 enforce。
- **2026-12-11 安全复审修复**：
  - **P0-C（已修复）**：响应体是否回 RT jti 改按 **RT 行 `client_type`**（`shouldExposeRefreshTokenInBody`）；
    浏览器自报 `x-client-type: miniapp` 只触发观察日志，body 里不会出现 jti。
  - **P1（已修复）**：`Refresh Token JTI created` 与 refresh 异常路径的 jti / deviceId
    全部改 `digestLogIdentifier` 摘要，日志不再出现原文。
  - **P1（已修复）**：登录 `generateRefreshToken` 删除 revive 分支 —— signout / kick / 改密
    后同设备重登一律新 jti / 新行，旧 jti 不会复活。
  - **P1（已修复）**：`POST /app/monitor/user/state` 的已登录声明复用
    `validateAccessPayload`（会话存在 / 绝对上限 / av），撤销后的 AT 心跳返回 401 而非降级匿名。
  - **P1-4（已修复）**：`AUTH_REALM_ENFORCE` 同时进入 AT 校验与 refresh 轮换（历史开关，K6 已删除并改为始终 enforce）。
  - **P1-2（已修复）**：高角色/安全用户目标保护收口到 `DataScopeService.assertTargetUserProtected`。
    目标角色含 root/developer 或目标 id 命中 safe user id 时，**仅 root 操作者可通过**；
    非 root（即使数据权限 ALL）改密/清密/锁屏重置/`system/user` update 一律 40105。
    自操作（actor === target）保留；safe role 授予仍由 user/role 写路径 40000 拦截。
    管理端改密/清密/锁屏重置经 `assertUserInScope`、`SysUserCrudService.update` 经
    `WALNUT_ADMIN_IDENTITY_TARGET_USER_GUARD` 端口调用同一实现，不在 controller 复制判据。
  - **P1-3（已修复）**：授权版本 INCR 与快照清理移到 **after-commit**（DB 提交后再失效）。
    角色 update 对全部成员清 `AUTH:USER:AUTHZ:<userId>:*` 并保留 role/realm 维度清理；
    用户 status/roles/roleMode/userName 变化都清本人快照（不再只在 roles 变化时清）。
    失败重试 3 次并记录 error，不静默吞掉；菜单/权限内容变更额外 INCR
    `AUTH:USER:AUTHZ_GEN`，快照读写比对世代，堵住「全清后并发回写旧派生值」。
- **Round12 最终状态（已提交本分支，PR #49 待合并；未发布）**：会话 P-256（`sk1-`）生命周期、40125–40129、`SIGN_V3_MODE` 默认 `off`、pre-auth 复用 `/security/sign/{challenge,initial}` 见 §3.7 与 [ADR 0055](../../adr/0055-session-p256-v3-request-signing.md)。**review 7 项均已修并验证；V3R-02 / V3R-06 / V3R-01 客户端侧与 mobile / miniapp 已修**；admin preauth 客户端已交报告（真实 WebCrypto + 真实 HTTP 3/3）。Round12 最终真运行端 E2E 已跑（Web 三模式 / Desktop 真壳 / miniapp 真 DevTools / mobile 真 AVD；见 `round12-final-report.md`）；**未验**：`required` 灰度、`resp-v3` 端到端、真机；单测与 API spec 不替代真机证据。
