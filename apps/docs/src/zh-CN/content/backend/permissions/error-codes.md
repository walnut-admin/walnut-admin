---
docType: reference
owner: auth
stability: iterating
stabilityReason: 认证与权限错误码目录随改造演进，页内含轮次与日期注记，待收口后转稳定
---

# 认证与权限错误码目录

> **定位**：把认证、会话、授权与小程序登录链上的响应码收成一张可对账的目录：每个码的语义、主要触发点、`meta`、客户端动作、可重试性与日志红线。**逐码的「类型 → 自动动作 → Web / Desktop / 小程序 / 手机 APP 用户侧表现」决策见 [四端错误码决策矩阵](./error-code-matrix.md)**（覆盖 contract 全部码；本页只展开认证 / 权限专项码）。
> **读者**：排查 40099 / 401xx 的前后端开发者、接入新登录通道的端侧开发者、以及新增或调整错误码的实施者。
> **权威边界**：数值与常量名以 `packages/platform-any/contract/src/response-code.ts` 为准；异常类以 `apps/server/libs/exceptions/src/business/auth.ts` 与 `business/login-intent.ts` 为准；i18n 以 `apps/server/apps/api/src/i18n/zh_CN/response.json` 与 `en_US/response.json` 为准；演练映射以 `apps/server/libs/app-domain/src/error/error.controller.ts` 的 `ErrorMap` 为准。本页只做目录与客户端动作，各专题页的失败模式仍是深潜真源。
> **基线**：2026-12-12（2026-12-16 同步登录 / QR / CAP 语义；2026-12-19 Round5 补齐四端决策矩阵；**Round6（最终 main `fa6d86a3`）**：native 40118 / 40119 接线、40100 三端对齐、notify 短窗口去重；R1b `/auth/keys` 权限门 `app:shared:vendor:keys` → 40105、共享端点 `RequireRealm` 拒绝 → 40122 `realm_not_allowed`；**Round12（已提交本分支；PR #49 待合并；未发布）**：Sign v3 / pre-auth B2 新增 **40125–40129**，`SIGN_V3_MODE` 默认 `off`）。本页目录覆盖 `40050-40066`（扫码登录 / 本机桌面端一键登录；`40058` / `40059` 预留不用）、`40099`、`40100-40129`、`40131-40137` 与微信上游限流 `42901`；`40130` 仍未定义，不虚构；预留段（`40091-40099`、`40191-40199` 等）不展开。**其余通用码**（`40000-40003`、`40011` / `40012`、`40300`、`404xx`、`406xx`、`40800`、`42900`、`5xx`）的类型、自动动作与四端表现见 [决策矩阵](./error-code-matrix.md#matrix)。`40131-40136` 属于 legacy 微信小程序登录（历史 Batch A），不是当前登录方式，见 §3.8；`40137` 是登录身份跨 realm 冲突码，见 §3.11。
>
> **方向（2026-12-16 最终，含 miniapp 全量上线）**：不再依赖微信外部登录。微信登录代码与 `/auth/wechat/*` 端点保留，但标记 legacy、默认关闭（`app.auth.wechat.authEnable=0`），当前支持的登录方式不含微信；app realm 为手机/邮箱 OTP + 统一 OPAQUE（四端：`admin-web` / `admin-desktop` / `mobile-app` / `miniapp`；miniapp 经 WXWebAssembly 具备 `opaqueClient:true`，密码登录 / 设置 / 修改 UI 已落地），旧 app 账号密码与 `/auth/app/password/*` 已移除，**仅 `opaque-v1` 可按 OPAQUE 读取**（缺失 metadata / 旧 `app-password-v1` / 未知格式行不再按 OPAQUE 读取，`resetRequired`；旧格式识别分支已删除，历史迁移 / 审计保留）。

> **最终收尾（当前事实）**：server legacy 已删——v1 验签、`SIGN_V2_MODE` 双读 / 回滚档位、旧 `SIGN_TICKET` cookie、旧头 `X-Sign-Mode` / `X-Sign-Key-Id`、`deriveApiSignKey`；`X-Sign-Version` 只接受 `2` / `3`，缺失 / 未知 → **40112**；**v2 是唯一回退**，40125–40129 的语义不变（`SIGN_V3_MODE` 默认 `off`）。
> **错误码 UI 已三端接入**：`@walnut/error-presentation`（90 码 BASE + 三端 override + 变体 + 会话终态 + 纯函数 resolver；只依赖 contract，包内 `test` 全绿）由 Web+Desktop / miniapp / mobile adapter 消费；40117 CAP 回退、40118 锁屏 / AccountLockBanner、40102 原因 banner、40119 step-up、40114/40115 落点、40606/40607 设备页已落盘。**逐码用户侧表现以 [错误码总览](/content/errors/) 与 [90 码 × 三套端矩阵](/content/errors/matrix) 为准**；本页的「客户端动作」是 request 层事实；影像覆盖与未采项见 [影像归档](/content/errors/evidence)。

## 1. 读法与口径 {#conventions}

先记住三条，否则目录会被误读：

1. **响应仍是 HTTP 200 + `body.code`**。业务码写在响应体里，只有 CAP 的 `FreeResponse` 与 OAuth 回调的 HTML/SSE 投递是例外；不要按 HTTP 状态码分支。
2. **码值 = HTTP 语义三位 + 两位细分**，如 `40120`。连续区段是稳定协议，不代表数量；新增码只能落在预留段或段尾，已发布的码不重编号、不删除。
3. **`meta` 只放服务端可验证的枚举、计数或派生态**。禁止写 jti、token、验证码、口令、openid、手机号或其他 PII —— 响应会进客户端日志、截图和工单。

客户端动作词表（后文表格按这套词）：

| 动作       | 含义                                                                         |
| ---------- | ---------------------------------------------------------------------------- |
| 刷新       | 调 `POST /auth/refresh` 换新 AT/RT 后重放原请求；同一次请求只重放一次        |
| 重新登录   | 清本地 AT/RT 与路由，回登录页；必要时先调 `POST /auth/signout` 撤服务端 RT   |
| step-up    | 走 `POST /security/sensitive/verify` 完成二次验证，成功后由拦截器重放原请求  |
| MFA        | 走 MFA 配置/验证页（ticket 语义），不是普通 step-up                          |
| 重新握手   | 重取签名会话（`/security/sign/initial` + aes-key）或小程序 `signKey`，再重放 |
| 修正参数   | 改请求后重发；不刷新、不重登                                                 |
| 联系管理员 | 需要人工解除（封禁、锁定、策略停用、绑定冲突）                               |
| 等待       | 受退避/时间窗限制，到点再试                                                  |

## 2. 错误码目录 {#catalog}

> 「常量 / 异常类」用于在 contract、`ErrorMap` 与测试里定位；同一码可能被多个守卫与服务复用，不在表里穷举全部调用点。

| 码    | 常量 / 异常类                                                                    | 语义与触发场景                                                                                                                                                                                         | `meta`                                            | 客户端动作                                                                                                        | 可重试             | 日志 / 审计注意                                                                             |
| ----- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------ | ------------------------------------------------------------------------------------------- |
| 40099 | `BAD_REQUEST_DATA_ERROR` / `WalnutAdminExceptionRequestDataError`                | 通用请求参数错误；`clientType` 非法（不是 contract 的合法枚举值）、DTO 校验失败、参数 pipe 拒绝                                                                                                        | 无                                                | 修正参数                                                                                                          | 修正后             | 不产生权限/业务审计；登录端点仍可能有失败 auth log；`GET /app/error/:code` 仅用于演练错误壳 |
| 40100 | `UNAUTHORIZED` / `WalnutAdminExceptionUnauthorized`                              | 未认证通用基类；**当前无独立生产抛出点**，只在异常继承、演练与测试里出现                                                                                                                               | 无                                                | 按未认证处理；真实链路通常已被更具体的 401xx 覆盖                                                                 | 否                 | 无独立审计事件；不要用本码统计登录失败                                                      |
| 40101 | `UNAUTHORIZED_ACCESS_TOKEN_EXPIRED` / `WalnutAdminExceptionAccessTokenExpired`   | AT 过期，或 Redis 会话键不存在（登出、踢人、按 sid 撤会话之后的旧 AT）；WS 握手同口径                                                                                                                  | 无                                                | 刷新；刷新失败再重新登录                                                                                          | 刷新后             | 撤销侧由 `[AuthAudit]` 的 signout / kick 事件记录；40101 本身不单独审计                     |
| 40102 | `UNAUTHORIZED_REFRESH_TOKEN_EXPIRED` / `WalnutAdminExceptionRefreshTokenExpired` | RT 不存在 / 已撤销 / 设备 / sid 不匹配；旧 jti reuse 宽限期重放；MFA 归属不符                                                                                                                          | `{ revokeReason? }`（三端已消费）                 | 重新登录；`revokeReason` → 登录 banner（`deviceBanned` → 设备页；rotate 不展示）                                  | 否                 | 原因只取服务端列值；不写 jti / 指纹 / 用户输入                                              |
| 40103 | `UNAUTHORIZED_INVALID_CREDENTIALS` / `WalnutAdminExceptionInvalidCredential`     | 用户名或口令错误；OPAQUE 用户不存在/未设口令/非 `opaque-v1` 行（缺失 metadata / 旧 `app-password-v1` / 未知格式，不按 OPAQUE 读取，等时假计算）/finish 校验失败；`client-error` 上报；锁屏兜底验证失败 | `{ failCount, retryAfterSec? }`（仅锁屏兜底失败） | 提示凭据错误；按倒计时等待；不要自动重试；若 `GET /auth/opaque/user/status` 为 `resetRequired=true` 引导 OTP 重置 | 修正后；退避期内否 | 失败登录写 `sys_log_auth`（OPAQUE 原因走 `clientError` 映射）；口令/验证码不入日志          |
| 40104 | `UNAUTHORIZED_ACCOUNT_BANNED` / `WalnutAdminExceptionUserBannedToSignin`         | 用户 `status=false`；用户无任何角色；COMBINE 全角色停用；SWITCH 当前角色停用；微信绑定的手机身份停用（legacy 微信链）                                                                                  | 无                                                | 联系管理员；不自动重试                                                                                            | 否                 | 登录失败进 `sys_log_auth`；解禁后需重新登录                                                 |

| 40105 | `UNAUTHORIZED_NO_PERMISSION` / `WalnutAdminExceptionNoAccessPermission` | 权限串不匹配（含 `/auth/keys` 缺 `app:shared:vendor:keys`）、visitor 写动作 / `VisitorDeny`、数据权限天花板、目标高角色保护、无角色/权限的受控拒绝 | 无 | 不刷新 / 不重试；提示无权限或联系管理员 | 否 | 不产生额外审计；`VisitorDeny` / 数据权限 / 目标保护的日志各有独立来源 |
| 40106 | `UNAUTHORIZED_NO_ROLE_PERMISSION` / `WalnutAdminExceptionNoAccessRolePermission` | `@HasRole` 角色集合不满足（含 SWITCH 下数组 + AND 的误配组合）；`/auth/keys` 已不再走此门 | 无 | 不刷新 / 不重试；提示角色不足，切换角色或申请授权 | 否 | 与权限面 40105 分开观测 |
| 40107 | `UNAUTHORIZED_OAUTH_FAILED` / `WalnutAdminExceptionOAuthFailed` | Google id_token 校验失败（签名、issuer、audience、`email_verified`）；当前生产抛出点只有 Google strategy。Google 是 `POST /auth/google` 的 FedCM credential，没有 callback/state | 无 | 重新发起 OAuth；不要刷新 AT | 重新发起后可 | 应用日志只记 `sub` 摘要；id_token 校验通过后 `sys_log_auth.identifier` 记录 email（登录审计标识）；不记 id_token/name/picture |
| 40108 | `UNAUTHORIZED_SIGNUP_BANNED` / `WalnutAdminExceptionSignupBanned` | 注册关闭的**新用户建号分支**：对应通道 `newUserSignup=0`（OTP / Google / Gitee / GitHub / 微信 legacy）。另有非开关分支：身份/绑定行存在但用户不存在（OTP identity-user-missing、Google 绑定行或同邮箱身份指向用户不存在）、Google 同邮箱身份未验证/停用。**不要写成「只有 `newUserSignup=0` 才 40108」**；app realm 在开关打开时正常建号并授予 `app-user` | 无 | 提示未开放注册或联系管理员；不重试 | 否 | 拒绝发生在写库前；不产生用户行；miniapp 映射为 `WECHAT_SIGNUP_BANNED`（legacy） |
| 40109 | `UNAUTHORIZED_DUPLICATE_AUTH` / `WalnutAdminExceptionDuplicateSignIn` | 显式 `on_new_login=reject` 时：同 `(user, device, clientType)` 已有现役 RT；`allowConcurrent=false` 且其他设备有会话；达到 `max_sessions`。**2026-12-19 起默认 `on_new_login=replace`（同端新设备替换旧会话）** | 无 | 先登出或换设备/端；按端策略提示 | 否（先撤旧会话） | 替换/顶号侧由 `[AuthAudit]` 的 `session_replace` / `user_kick` 记录；本码本身可能无事件 |
| 40110 | `UNAUTHORIZED_SIGNOUT_FAILED` / `WalnutAdminExceptionSignoutFailed` | 登出失败；**当前无生产抛出点**，仅保留码与演练映射 | 无 | 可重试登出；仍失败则清本地会话并联系管理员 | 是 | 正常登出由 `[AuthAudit]` 的 `signout` 记录；本码无独立事件 |
| 40111 | `UNAUTHORIZED_BOT_VERIFY_FAILED` / `WalnutAdminExceptionYouAreBot` | CAP 判定机器人：token 无效或评分不通过 | 无 | 重新完成人机验证；不要原样重放 | 完成 CAP 后 | `cap.guard` 只记录判定结果；不记录 CAP token 原文 |
| 40112 | `UNAUTHORIZED_INVALID_SIGNATURE` / `WalnutAdminExceptionInvalidSignature` | 请求签名无效：浏览器双因子 HMAC/AES 不匹配；小程序 keyId/sign/nonce 缺失或不匹配；native 缺 signKey 时 fail-closed | 无 | 重新握手后重放 | 重新握手后 | guard 只记服务端/客户端摘要与长度；不记录密钥、nonce 或签名明文 |
| 40113 | `UNAUTHORIZED_EXPIRED_SIGNATURE` / `WalnutAdminExceptionExpiredSignature` | 签名时间窗越界（浏览器时间戳超容差、native 时间戳超容差） | 无 | 校正时间或重新握手后重放 | 是 | 同 40112 |
| 40114 | `UNAUTHORIZED_MFA_REQUIRED` / `WalnutAdminExceptionMfaRequired` | 已登录非 visitor 用户 `mfaSetup=false`（浏览器端，或 `require_mfa=true`）；**原生端 miniapp / mobile-app 在 `require_mfa=false`（默认）时对 `mfaSetup=false` 放行，不抛 40114**；`require_mfa=true` 的端连 visitor 也要求先配置 MFA | 无 | 进入 MFA 配置页；非登录页 Web `/mfa-required`、miniapp `pages/mfa`、mobile `/login?step=mfa`；不是错误弹窗 | 配置完成后 | 无独立失败事件；验证通过由 `[AuthAudit]` 的 `mfa_verify` 记录 |
| 40115 | `UNAUTHORIZED_MFA_VERIFY_FAILED` / `WalnutAdminExceptionMfaVerifyFailed` | 无 ticket 调 `/auth/mfa/verify`；账号已有启用因子但换绑/停用未证明既有因子；本设备未验证且无 verified 缓存 | 无 | 重新走第二因子并取新 ticket；不要重复提交同一 ticket；非登录页同 40114 落点（40115 页内可重试） | 重新取 ticket 后 | ticket 只存 `AUTH:MFA:TICKET`（120s、`GETDEL`）；不记录 ticket 或验证码明文 |
| 40116 | `UNAUTHORIZED_CAPTCHA_INTERACTION_REQUIRED` / `WalnutAdminExceptionCapInteractionRequired` | CAP 需要人机交互：挑战未完成 | 无 | 拉起 CAP 挑战并完成；不要重放原请求 | 完成挑战后 | `cap.guard` 记录路由与判定；不记录 CAP 内部状态 |
| 40117 | `UNAUTHORIZED_CAPTCHA_REFRESH_REQUIRED` / `WalnutAdminExceptionCapRefreshRequired` | CAP 需要刷新：挑战已过期 | 无 | 刷新 CAP 后重试；Web 无感刷新失败 → 回退交互 CAP 弹窗（成功重放 1 次，失败预算 1 次只 notify）；native 静默自动求解 | 刷新后 | 同 40116 |
| 40118 | `UNAUTHORIZED_ACCOUNT_LOCKED` / `WalnutAdminExceptionUserLocked` | 账号或设备被锁：`LockGuard` 命中缓存或 DB 锁定记录 | 无 | 提示锁定与解锁方式；Web 复用 `/lock` + `AccountLockBanner`，miniapp / mobile 独立锁定页（仅返回登录，不自动重试） | 解锁后 | `lock.guard` 记录 userId/deviceId/crossDevice；不记录锁定凭据 |
| 40119 | `UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED` / `WalnutAdminExceptionSensitiveVerificationFailed` | 敏感操作未通过二次验证：`WalnutAdminGuardRequireSensitive` 或高角色目标保护 `sensitive-target.guard` | `{ needsVerification, level, operationType, availableMethods, preferredMethod?, remainingSeconds? }`（挑战分支 `needsVerification=true`） | 弹 step-up；成功重放原请求 1 次（Web VerifyAuth 弹窗；miniapp / mobile `StepUpPort` 页采集 method + code 调 `/security/sensitive/verify` 换 ticket 重放；无 challengeId → silent + sign-recovery；取消不重放） | 完成 step-up 后 | `[AuthAudit]` 的 `admin_sensitive` 记录通过/拒绝；不记录验证码、口令或目标敏感字段 |
| 40120 | `UNAUTHORIZED_AUTHZ_VERSION_STALE` / `WalnutAdminExceptionAuthzVersionStale` | AT 的 `av` 落后于 Redis 当前授权版本：角色变更、禁用、软删、改密、全端登出之后 | 无 | 强制刷新（与 40101 同路径）；刷新失败再重新登录 | 刷新后 | 保留独立语义便于按码观测；授权变更侧另有快照/缓存失效日志；不写 token |
| 40121 | `UNAUTHORIZED_CLIENT_MISMATCH` / `WalnutAdminExceptionClientMismatch` | token 的 `realm`/`ct`（刷新侧为请求声明）与会话记录、RT 行、入口声明不一致；K6 起**无条件拒绝**（owner = JWT 内核 / admission policy / refresh policy） | 无 | 换正确的端重新登录；不要刷新；前端先调 signout 撤服务端 RT | 否（换端重登） | 拒绝并记 warn；不再有 `[AuthClientObserve]` / `[AuthRealmObserve]` 观察分支 |

| 40122 | `UNAUTHORIZED_CLIENT_NOT_ALLOWED` / `WalnutAdminExceptionClientNotAllowed` | 已认证端点 `@RequireRealm` 不含当前账号域（`realm_not_allowed`）；登录入口 / 端白名单不允许该 `clientType`；端策略 `status=false` / `allowed_login_channels` 收窄；策略读失败 fail-closed | 无固定 `meta`（日志 / 指标 reason：`realm_not_allowed` / `policy_disabled` 等） | **capability-denied**：保留会话、只拒本次请求；不 refresh / 不重试 / 不 revoke / 不清态 / 不跳登录 | 否 | 与 40121 的 token / 会话不一致区分；不要记成 40106 |
| 40123 | `UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED` / `WalnutAdminExceptionSessionAbsoluteExpired` | 会话达到绝对期限；滑动 TTL 仍有效也不能续 | 无 | 重新登录；不要刷新 | 否 | 无独立事件；排障看会话键 `absoluteExpiresAt` 与撤销日志 |
| 40124 | `UNAUTHORIZED_RT_REUSE_DETECTED` / `WalnutAdminExceptionRefreshTokenReuseDetected` | 旧 RT jti 在轮换宽限期外被重放；服务端只撤销该用户该设备该端该会话（`clientType` + `sessionId`）范围，同设备另一端不误踢；宽限期默认 10 秒，由 Policy Center `auth.session.runtime.reuseGraceSeconds`（observe 仅预览、enforce 应用，代码常量兜底）控制 | 无（审计 `meta` 里只有 jti 摘要） | 重新登录；提示疑似令牌泄露 | 否 | `[AuthMetrics] rt_reuse_detected` + `[AuthAudit] rt_reuse_detected`；jti 只写摘要 |
| 40125 | `UNAUTHORIZED_SESSION_KEY_REQUIRED` / `WalnutAdminExceptionSessionKeyRequired` | **Sign v3**：`SIGN_V3_MODE=required` 下已认证 v2（非宽限）→ `v3_required`；v3 请求但会话 `sessionKeys` 缺省 / `none` → `no_session_key`；**pre-auth**：`required` 下匿名 v2 → `preauth_key_required`；未登录 v3-pre 但无 `pk1-` 记录 → `preauth_key_required`；缺已认证 `sid` | 受控 `{ reason, graceReason? }`（`v3_required` / `no_session_key` / `preauth_key_required` 等） | ensure 会话 key（或 pre-auth key）→ 重签一次；不降级 v2；`required` 下无法登记 / 仍失败则清会话重登 | 登记 / 重签后一次 | guard 只记 reason / kid 摘要；不记私钥、SPKI 原文、签名或 cookie |
| 40126 | `UNAUTHORIZED_SESSION_KEY_INVALID` / `WalnutAdminExceptionSessionKeyInvalid` | **v3 / v3-pre 验签失败**：信封 / 版本头 / 旧头混用、kid 未知或过期、ECDSA 签名、body、deviceId、`sid`（由服务端重建）、nonce 格式 / 重放等无效；已认证用 `pk1-` 或未认证用 `sk1-` → `envelope_invalid` | 受控 `{ reason }`（`signature_invalid` / `envelope_invalid` / `unknown_kid` / `kid_expired` / `nonce_replay` / `preauth_*` 等） | 同一 key、新 timestamp + 新 nonce **只重签一次**；不换 key、不重取设备材料、不降级 v2、不清会话 | 重签后 | 与 40112 的 v2 语义分开；不记签名 / SPKI / cookie 原文 |
| 40127 | `UNAUTHORIZED_SESSION_KEY_REVOKED` / `WalnutAdminExceptionSessionKeyRevoked` | 会话 key `state=revoked`、登记冲突（已有不同 active key）、非 fresh-login、rotate 状态不允许（`rotation_in_progress`）等；canonical 为终态 | 受控 `{ reason }`（`key_state_revoked` / `already_registered` / `register_not_fresh` / `rotation_in_progress` 等） | 清 key + 清会话 → 重新登录；**review V3R-02/03：SDK 侧已修（V3R-03 歧义保留候选；V3R-02 分类 `rotation-in-progress` retryable）；请求层 / admin 的 40127 分流已修（task-110）** | 否（终态） | 不自动重试、不降级；`[AuthAudit] session_key` 指标 / 日志只记受控 reason |
| 40128 | `UNAUTHORIZED_SESSION_KEY_CHALLENGE_INVALID` / `WalnutAdminExceptionSessionKeyChallengeInvalid` | 登记 / 轮换的 challenge 或 PoP 材料无效：challenge 不存在 / 过期 / 已用 / 绑定不符；kid 与 SPKI 不一致；alg 非 ES256；SPKI 非法；PoP 签名错；rotate 旧钥 proof 缺失 / 错误 | 受控 `{ reason }`（`challenge_invalid` / `challenge_expired` / `pop_invalid` / `kid_mismatch` / `alg_unsupported` / `previous_proof_invalid` 等） | 重新 challenge + 重签 PoP 重试一次；仍失败展示错误（不直接清会话） | 重试一次 | 与 pre-auth 登记失败区分：`/security/sign/initial` 的 PoP 失败仍是 40099 |
| 40129 | `UNAUTHORIZED_SIGN_VERSION_UNSUPPORTED` / `WalnutAdminExceptionSignVersionUnsupported` | 客户端发 v3 / v3-pre 但服务端 `SIGN_V3_MODE=off`（含回滚后）；`meta.reason=v3_disabled` | `{ reason: 'v3_disabled' }` | 仅 `auto`：查 status → 切 v2 重放一次并粘性；`force=3` / `required` 下报错；不循环 | 回退一次 | 是唯一允许 v3→v2 自动回退的信号；与 40112 未知版本分开 |
| 40131 | `UNAUTHORIZED_WECHAT_CODE_INVALID` / `WalnutAdminExceptionWechatCodeInvalid` | 微信 `code` / 手机号 quick-verify `code` 无效、过期或已使用（含 errcode 40029 / 40163） | 无 | 重新 `wx.login` 或重新点手机号按钮；不要重试同一 code | 重取 code 后 | 只记录 errcode 与摘要；code 不落日志 |
| 40132 | `UNAUTHORIZED_WECHAT_UPSTREAM_REJECTED` / `WalnutAdminExceptionWechatUpstreamRejected` | 微信拒绝（高风险 40226 / 风控拦截）；手机号 `watermark.appid` 不符；响应缺 `phone_info` | 无 | 提示稍后重试或联系客服；不自动循环重试 | 人工重试 | 上游 errcode + appid 摘要；不记录 openid、手机号或 session_key 原文 |
| 40133 | `UNAUTHORIZED_WECHAT_BINDING_CONFLICT` / `WalnutAdminExceptionWechatBindingConflict` | openid / 手机号绑定冲突，不自动合并或换绑 | `{ reason }`（枚举：`openid-bound-to-other-user`、`openid-bound-phone-new`、`unionid-ambiguous`、`unionid-user-has-phone`、`login-code-not-bound-to-user`、`phone-bound-to-other-user`、`ticket-login-code-openid-mismatch`） | 按提示换绑或联系客服；不要重复登录 | 否 | 只记录 `reason` 枚举；不记录 openid / 手机号原文 |
| 40134 | `UNAUTHORIZED_WECHAT_PHONE_REQUIRED` / `WalnutAdminExceptionWechatPhoneRequired` | 手机号换绑/绑定缺少 step-up：既没有 `loginCode` 也没有 `oldPhoneCode`；或旧手机号 code 不属于当前用户 | 无 | 先完成当前手机号 step-up 或提供 loginCode；不要直接换绑 | 完成验证后 | 绑定成功由 `[AuthAudit]` 的 `wechat_bind` / `wechat_phone_change` 记录 |
| 40135 | `UNAUTHORIZED_WECHAT_BIND_TICKET_INVALID` / `WalnutAdminExceptionWechatBindTicketInvalid` | `bindTicket` 过期、已用或设备/端不符（legacy 微信链） | 无 | 重新走 `/auth/wechat/login` 取新票据 | 重取票据后 | Redis 键是 `SHA-256(bindTicket)`，值内含 openid/unionid/deviceId，但不落日志；票据原文只在响应回一次 |
| 40136 | `UNAUTHORIZED_WECHAT_REALM_CONFLICT` / `WalnutAdminExceptionWechatRealmConflict` | 手机号或 openid 属于 admin realm 用户；不做跨 realm 自动桥接（legacy 微信链） | 无 | 使用管理端或联系管理员 | 否 | 只记 userId；不记录手机号 / openid |
| 40137 | `UNAUTHORIZED_IDENTITY_REALM_CONFLICT` / `WalnutAdminExceptionIdentityRealmConflict` | 账号 `realm` 不被当前载体 / 登录通道的静态允许域允许：登录在身份解析点（自动注册之前）比较「账号 `realm` × 载体 / 通道允许域」；四端静态上限均为 `[admin, app]` 且 OPAQUE / OTP 双域后主要用于通道 / 载体不匹配，策略行收窄走 40122 | 无（不携带标识原文） | 按错误提示检查入口 / 账号域或联系管理员；策略停用走 40122 | 否 | 发送端恒 200 true（不泄露）；只有验证码 / 口令正确才会看到本码；审计只记 userId 与受控 reason，不记手机号 / 邮箱原文 |
| 42901 | `TOO_MANY_REQUESTS_RATE_LIMITED` / `WalnutAdminExceptionTooManyRequestsRateLimited` | 请求频率超限（接口限流，与 `42900` 的配额/限流策略命中分开）：OPAQUE 登录账号维度动态限流（`AuthOpaqueLoginThrottleGuard`）、OPAQUE 前置失败计数闸（`failedLogin.assertIdentifierNotLocked`）、OTP 冷却 / 标识 / IP / 设备 / 日预算与验证失败锁、微信上游 errcode 45011（legacy 微信链） | `{ retryAfterSec, dimension? }`（OTP；dimension 是受控枚举 `cooldown` / `identifier-hour` / `identifier-day` / `ip` / `device` / `daily-budget` / `verify-fail-lock`）；`{ retryAfterSec? }`（OPAQUE）；`{ retryAfter? }`（微信链） | 等待后重试；不要立即循环 | 退避后 | OTP 维度只记通道 / 维度 / 计数，不记标识 / IP / 设备原文 |

> **40124 i18n 文案（P2/P3，本批未改代码目录）**：`apps/server/apps/api/src/i18n/zh_CN/response.json`
> 与 `en_US/response.json` 的 40124 历史文案是「该设备全部会话」，与代码收窄后的
> `(clientType, sessionId)` 撤销范围不一致；服务端语义以本目录与代码为准，文案应为「该端该会话」。
> 若目标基线仍是旧文案，按代码修正另派（`apps/server/**` 不在本批改动面）。
>
> **legacy 口径**：`40131-40136` 与 `40108` 的微信分支来自历史 Batch A 的小程序微信登录（迁移 179349），
> 端点仍在但 `app.auth.wechat.authEnable=0` 默认关闭。当前登录方式不含微信；不要按「微信登录是当前能力」写客户端分支。
>
> **app realm 口径（2026-12-16 最终）**：`40137` 已进入 contract / ErrorMap / i18n / 文档，
> 由统一 OTP / OPAQUE 入口在**身份解析点**按静态允许域抛出；策略行 `status` / `allowed_login_channels` /
> 读失败 fail-closed 走 40122（2026-12-19 起 AT 校验 / refresh 轮换读失败同）；`40121` 仍是 token / 会话 / 端点一致性码，
> 两者不要互换（见 §3.11）。

## 2.1 Round7 新增语义（不新增 contract 码；2026-12-20，已实施）

> 依据：[设备与请求安全](./request-security.md) §5.4 / §5.5 / §6、[Round7 实现摘要](/content/shared/sign)。
> **不新增错误码**；下列为既有码的新触发面 / 新 `meta` / 新客户端语义。

| 场景                                                                                                                                         | 码 / 位置                                                   | 说明                                                                                                                                                                                                                             |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sign v2 时间戳越窗（past 120s / future 60s）                                                                                                 | **40113**                                                   | 仅时间窗；客户端重同步时间后重放一次。**v1 已删除**（缺版本 / 未知版本 → 40112；不再有 v1 时间窗）                                                                                                                               |
| v2 版本 / 信封 / kid / nonce 重放 / canonical / HMAC 不符；缺签名材料；缺 `X-Sign-Version` 或值未知（含 `1` / `4` / `02`）；旧头不再参与判定 | **40112**                                                   | 不静默降级；不回落 v1（已删）；v2 是唯一回退                                                                                                                                                                                     |
| 响应验签失败（缺失 / 畸形 / 错 nonce / 错 status / kid 不符 / 篡改 body / 凭据不可用）                                                       | **40099**，`BusinessRequestError.kind='response-signature'` | 客户端 fail-closed；**不** refresh / 不清态 / 不自动重试；普通 40099 业务错误 `kind` 不同                                                                                                                                        |
| R2-B：`force` 换钥缺 / 错 `previousNonce`、旧公钥指纹已变、challenge 过期 / 重放 / 错设备                                                    | **40099**                                                   | 公钥 / aesKey / sign ticket 原样；重新 challenge 后重试                                                                                                                                                                          |
| R2-B reset：无 fresh-login 且未带可验证内联凭据（`POST /security/sign/reset`）                                                               | **40119**                                                   | `meta` 带 `level` / `operationType` / `availableMethods`；与 `sensitive-step-up` 的 `meta.reason` 区分（reset 不发 ticket，只做清零）；**fresh-login 要求完整登录 + MFA 已验（≤5min，refresh 不续期；MFA-pending 不算，SEC-4）** |
| R2-B reset：缺设备 cookie / native 错配；超 8 次 / 60s；内联凭据错 / 不可用 / 无方式                                                         | **40605 / 42900 / 40000**                                   | 40000 细分：`verificationFailed` / `verifyMethodNotAllowed` / `noVerifyMethodAvailable`                                                                                                                                          |
| 一次性 step-up：40119 `meta.reason`                                                                                                          | 40119                                                       | `ticket_missing` / `ticket_invalid` / `ticket_expired` / `ticket_unknown` / `ticket_replayed` / `ticket_binding_mismatch`；`meta` 增 `challengeId`（`sc_…`）/ `challengeExpiresAt`                                               |
| `POST /security/sensitive/verify`                                                                                                            | **40000** 细分（或 **40099** 缺 `challengeId`）             | `sensitiveChallengeInvalid` / `sensitiveChallengeMismatch` / `verificationFailed` / `verifyMethodNotAllowed` / `noVerifyMethodAvailable`；错码 / 不可用方式不消费 challenge                                                      |
| 旧 15 分钟 `sensitive_op:*` 遗留键                                                                                                           | 无影响                                                      | 不读不放行；仍 40119 `ticket_missing`                                                                                                                                                                                            |
| 旧 `/security/sign/miniapp/key`                                                                                                              | **40400 NOT_FOUND**                                         | 全局异常壳：HTTP 200 + `code: NOT_FOUND`（不再是 40122）                                                                                                                                                                         |

> **SEC-1（不新增码，影响 required-v2 判定）**：`DEFAULT_SIGN_V2_REQUIRED_PATHS` 4 条为真实参数路由；`isSignV2RequiredPath` 大小写 / 尾斜杠 / query 归一（Express 同口径）；`normalizeResponseSignPath` 同步小写 + 尾斜杠。**Round7 时点默认 `dual` + 高敏清单强制 v2；其余 v1/v2 短双读；响应签仅 v2 dual；v1 扁平 canonical 碰撞仍为已知残余（仅 v2 修）**（Round8 起默认 `required`，见 Round8 追记）。**响应签白名单收紧**：`admin-user-write` / `admin-role-write` 排除 `list|export|import|template`（POST `/system/user/list`、`/system/role/list`、`/system/user/export` 不签）。

> **Round8 追记（2026-12-20，不新增码）**：**默认 `SIGN_V2_MODE=required`** —— v1 已签名请求 → **40112**（不消费 nonce、不回落 v2）；`dual` / `observe` / `off` 仅显式回滚 / 兼容测试开关（上一段 `dual` 清单口径为 Round7 时点；Round8 默认 `required` 下全量要求 v2，`SIGN_V2_REQUIRED_PATHS` 仅 `dual` 生效）；v1 解析保留用于回滚。**SEC-5**：`POST /security/sign/challenge` 超限 → **42900** + `Retry-After`（20 次 / 60s / IP）；nonce 验签后才记录（无效签名不写 nonce），重放 / 并发仍 40112。**OTP-only 改密**：仅 `change-password/finish` 声明 `reauthOperation`，且**仅当账号无可用 step-up 方式（`getUserAvailableMethods(...).length === 0`）时**同一请求有效一次性 reauth ticket 才等价 `X-Sign-Ticket`；有 email / phone / TOTP 等可用方式仍 40119；无 / 无效 / 过期 / 跨设备 / 错操作仍 40119 / 40000。详见 [request-security §6](./request-security.md#errors) 与 [Round7 实现摘要 §13](/content/shared/sign)。

## 2.2 Round12 新增：Sign v3 / pre-auth / MFA-pending（新增 40125–40129）

> 依据：[ADR 0055](../../adr/0055-session-p256-v3-request-signing.md)、[签名与加密体系](../../shared/sign.md) §7.7、[Round12 交付与验证快照](../../reports/round12-v3-validation.md)。**时点：2026-12-20 20:42（已提交本分支；PR #49 待合并；未发布）；`SIGN_V3_MODE` 默认 `off`，v2 仍是生产默认。** 独立 review 7 项均已修并验证（跨层）；**V3R-02 请求层 / admin 40127 分流、V3R-06 40112-on-v3 回退、V3R-01 客户端 helper 已由 task-110 修复（mobile / miniapp 已同步 task-111/112）**。admin/desktop pre-auth 客户端（task-106）已交报告（真实 WebCrypto + 真实 HTTP 3/3；Round12 最终真运行端 E2E 已跑）；miniapp E2E 修复（task-105）已修并真 DevTools 复验 7/7。

- **新增 5 个码，不与 v2 的 40112 / 40113 合并**：40125（升级 / 登记后重试）、40126（只重签）、40127（终态重登）、40128（换 challenge 重试）、40129（回退 v2）。`40130–40132` 仍**未定义**，不要为 v3 新造码；pre-auth 复用同一组码 + `meta.reason`。
- **接口**：会话 key 生命周期在 `POST /auth/session-key/{challenge,register,rotate}`、`DELETE /auth/session-key`、`GET /auth/session-key/status`；`challenge` / `register` / `status` 为 SignFree（仍要求 AT + 设备绑定），`rotate` / `revoke` 正常签名。pre-auth 复用 `POST /security/sign/{challenge,initial}` 的可选 `preAuthKey`，不新增端点。
- **模式矩阵**：`off` 下 v3 / v3-pre 请求 → 40129、匿名 v2 / 已认证 v2 照旧；`observe` / `prefer` 接受 v3 / v3-pre（匿名 v2 仍可用）；`required` 下匿名 v2 → 40125 `preauth_key_required`，已认证 v2 → 40125 `v3_required`（唯一例外是 MFA-pending 有界宽限），v3 / v3-pre 通过；`required` 下 v1 一律 40112（**V3R-05 已修**；`SIGN_V2_MODE=' OFF '` 归一为 off，强制 v3 off 而非绕过）。
- **pre-auth（B2）**：仅 admin-web / admin-desktop 未登录用 `pk1-` / `v3-pre`；miniapp / mobile 未登录保持 `@NativePreAuth` sign-free；native 未认证请求无 AT → 40126 `preauth_device_missing`（不放宽）。pre-auth 登记失败沿用 `/security/sign/*` 既有 **40099**（不是 40128）；已认证请求用 `pk1-` 或未认证用 `sk1-` → 40126 `envelope_invalid`。
- **MFA-pending 宽限（最终目标语义）**：`required` 下已认证 v2 仅在服务端判断「`AuthSession.sessionKeys.state='none'` + `now - createdAt ≤ 5min`（refresh 不续期）+ 本会话 MFA 尚未完成（verified cache 未命中；`mfaSetup=false` 仅保留 fresh 登记窗口）+ 读取成功」时才放行；读失败 fail-closed。**不得用 AT 的 `mfaVerified`（设备信任 `isTrusted`）判断**。**V3R-01 服务端已修（task-107）**：读 `AuthSession` + 本会话 verified cache；40125 `meta` 增 `graceReason`；单测 + 真实 HTTP 8/8 覆盖 post-MFA untrusted / active+untrusted / fresh pending / seed cache 后 40125；未加显式 `mfaPending` claim。**客户端 helper 已修（task-110：admin 删除 `mfaVerified` 预判；post-MFA untrusted 可登记）**（admin 登录 / MFA 后不再用 `mfaVerified` 跳过登记），`required` 前必须完成。
- **40127 的 review 例外**：V3R-02 / V3R-03 发现 `/auth/session-key/*` 的 `40127` 全按 terminal（清会话）会误伤 `rotation_in_progress`，且 rotate 的歧义错误会丢新私钥。**V3R-03 已修**（歧义保留候选、`rotate-ambiguous` retryable；reconcile / status 对齐；dist 14/14）；**V3R-02 全端已修**：SDK 侧 `rotation-in-progress` retryable vs 终态 `rotate-rejected`；request canonical 把 `rotation_in_progress` 定型为 business（不清会话）；admin / mobile / miniapp 按 reason 分流（task-110/111/112）；admin / mobile / miniapp 的 rotate / revoke 预签解死锁。**无真实浏览器 rotate E2E**。
- **其余 review 项**：V3R-04（pending + server active 同 kid 死锁）**已修**（dist 14/14）；V3R-05 **已修**（单测 + 真实 HTTP）；V3R-07 **已修**（throttle 仅 challenge / register / rotate）；V3R-06（v3 收到 40112 回退）**已修（task-110）**。不要按「全部已修」排期。

## 3. 易混码辨析 {#disambiguation}

以下分组是最容易在排障时被混用或改错的边界；每条的判据都来自代码分支，不要只按文案猜。

### 3.1 40105 与 40106 {#no-permission-vs-no-role}

- **40105 = 权限面**：`PermissionGuard` 的权限串不匹配、visitor 写动作或 `VisitorDeny`、数据权限天花板、目标高角色保护。**Round6 R1b**：`/auth/keys` 去掉 `@HasRole(root, developer)` 角色门，改权限 `app:shared:vendor:keys` → 无权限现在报 **40105**（不再是 40106）；`/shared/ali/sts`、`/shared/area/*` 同 controller 跨 realm + 既有权限点，app realm 默认无授权 → 40105。**Round7 仅文档复核**：上述 40105 / 40122 归因不变；app realm 是否显式授予 `app:shared:ali:sts` / `app:shared:vendor:keys`（F-12、旧库 `db:seed:pg`、native 加密响应消费）**待用户拍板，本轮未改权限 / seed / DB**，建议继续默认拒绝 → [长期路线 §5](/content/shared/sign)。
- **40106 = 角色面**：`@HasRole` 的角色集合不满足，含 SWITCH 下「数组 + AND」的误配组合；`/auth/keys` 已不再走此门。
- 两者都是 401 HTTP 语义；**不要改成 403**。40105 先看菜单/装饰器需求串与 effective 角色集合，40106 只看角色集合。已认证端点的 `@RequireRealm` 不含当前账号域是 **40122**（`realm_not_allowed`，capability 保留会话），不要记成 40106。

### 3.2 40108 与 40104 {#signup-banned-vs-account-banned}

- **40108 = 还没建号**：新用户建号分支被关闭（对应通道 `newUserSignup=0`），或身份/绑定数据异常（OTP identity 存在但用户不存在、Google 绑定行存在但用户不存在、同邮箱身份未验证/停用、身份存在但用户不存在）。请求不会产生 `sys_user` 行。
- **app realm 不是「一律禁止」**：开关打开时，OTP 共享自助注册的新用户会正常建号并授予 `app-user`（SELF、零菜单）；开关关闭只影响**新用户建号分支**，身份/绑定行指向的用户不存在等异常另有 40108 分支。OTP 入口放行四端（`admin-web` / `admin-desktop` / `miniapp` / `mobile-app`）；统一 OPAQUE 双域覆盖四端（`admin-web` / `admin-desktop` / `mobile-app` / `miniapp`）；旧 app 密码（B4）已移除。
- **40104 = 已有账号被停用**：用户停用、无角色、全角色停用、当前角色停用，或微信绑定的手机身份停用（legacy 微信链）。
- 排查时先确认用户行是否存在，再区分「不能注册」与「不能登录」。

### 3.3 40114 与 40115 {#mfa-required-vs-verify-failed}

- **40114 = 还没配置 MFA**：`mfaSetup=false`，客户端应进入配置页。
- **原生端例外**：`miniapp` / `mobile-app` 在 `require_mfa=false`（默认）时，`mfaSetup=false` 直接放行；只有浏览器端或 `require_mfa=true` 的端才抛 40114。已配置 MFA 的账号仍走账号级基线（40115 或设备验证券）。
- **40115 = 配置过但没有证明**：无 ticket 调 `/auth/mfa/verify`、换绑/停用未证明既有因子、本设备未验证且无 `AUTH:MFA:VERIFIED` 缓存。
- 不要把 40115 当成「验证码输错」：验证码输错应走具体 MFA 端点自己的失败分支；40115 的核心是 ticket/既有因子证明缺失。

### 3.4 40119 与 MFA（40114 / 40115）{#step-up-vs-mfa}

- **40119 = 敏感操作 step-up**：由 `WalnutAdminGuardRequireSensitive` 触发，`meta` 带 `needsVerification` / `level` / `operationType` / `availableMethods`，用于 `POST /security/sensitive/verify`；成功后拦截器重放原请求。
- **MFA = 设备/账号的第二因子状态**：40114 要求先配置，40115 要求先证明；它走 MFA ticket，不是 sensitive verify 的 `availableMethods`。
- 客户端不能共用同一弹窗：step-up 的可用方法来自响应 `meta`，MFA 的可用方法来自 `/auth/mfa/status`。
- **native（Round6）**：miniapp / mobile 已接 `StepUpPort` → 独立指引页（`pages/step-up` / `views/step-up`），展示 `meta` 的挑战信息；用户确认后由 request runtime 用每请求 1 次的 `stepUp` 预算重放原请求一次，取消 / 返回 / 卸载不重放；`meta` 缺关键键不弹页、直接落回错误。该页**不采集验证码**（不混用 40115 的 MFA 页 / `/auth/mfa/*`），`/security/sensitive/verify` 的凭据采集仍归 Web 的 VerifyAuth 流程。

### 3.5 40120 与 40101 {#authz-stale-vs-at-expired}

- **40101 = AT 到期或会话键不存在**：刷新能自愈。
- **40120 = AT 仍验签有效，但 `av` 落后**：角色/状态/软删/改密/全端登出已经改变授权输入。客户端同样先刷新，但服务端保留独立码用于观测。
- 不要把 40120 并入 40101：合并后无法区分「令牌自然过期」与「授权输入变更」。

### 3.6 40121 与 40122 {#client-mismatch-vs-not-allowed}

- **40121 = 令牌与会话/入口不一致**：AT 的 `realm`/`ct`、刷新请求的端声明、RT 行、Redis 会话记录四方不一致；K6 起**始终 enforce**（owner = JWT 内核 / admission policy / refresh policy）。
- **40122 = 这个端 / 域根本不被允许**：登录入口/端点白名单不含该 `clientType`；已认证端点的 `@RequireRealm` 不含该账号域（`realm_not_allowed`，先于 clientType 判定）；端策略 `status=false` / `allowed_login_channels` 收窄，或 `default-deny` 下缺准入元数据（owner = RealmGuard / admission policy）；**2026-12-19 起还包括 AT 校验与 refresh 轮换时端策略读失败（F-04）**——`readFailed=true` 不再回落默认放行，先于 shareToken / 身份一致性判断，且发生在任何轮换写腿之前（不撤销旧 RT、不建新行）。
- **40121 是终态**（换端重登）：服务端 RT 可能仍现役，客户端应先调 signout 撤 RT，避免同设备重登撞 40109。
- **40122 不是终态**（2026-12-19 裁决）：canonical 为 **capability-denied** —— 只拒绝本次请求、保留会话（不 refresh / 不重试 / 不 revoke / 不清态 / 不跳登录页），与 miniapp / mobile-app 一致；错误提示保留服务端文案。admin 已删除 legacy override；仅 `USE_LEGACY_INTERCEPTORS=true` 的旧回滚拦截器仍保留 40122 终态 + 撤 RT（回滚窗口，不是默认行为）。

### 3.7 40123、40124 与 40102 {#absolute-expired-reuse-vs-rt-expired}

- **40102 = RT 不可用**：行不存在、已撤销、设备或 sid 不匹配；轮换旧 jti 在宽限期内也回 40102（`meta.revokeReason=rotate`）。
- **40123 = 会话到绝对上限**：滑动 TTL 仍有效也不能续。
- **40124 = 宽限期外重放旧 jti**：属于 reuse detection，服务端会撤销该用户该设备该端该会话（`clientType` + `sessionId`）范围的会话，同设备另一端不误踢。
- 40102 与 40124 都可能出现在刷新链，但 40124 带撤销副作用与更高告警级别；排障时先看是否超过宽限（Policy Center `auth.session.runtime.reuseGraceSeconds`，默认 10 秒；observe 期间仍用代码基准 10 秒，enforce 才应用候选值）。

### 3.8 40131–40136：小程序微信登录（legacy） {#wechat-codes}

> 这一组码属于历史 Batch A 的微信小程序登录 / 绑定（迁移 179349），端点仍在但 `app.auth.wechat.authEnable=0` 默认关闭；
> 2026-12-12 方向变更后，微信不是当前支持的登录方式。app realm 为手机/邮箱 OTP + 统一 OPAQUE（2026-12-16 落地；旧 app 账号密码与 `/auth/app/password/*` 已移除）。

| 码    | 一句话判据                                                      | 客户端下一步                                |
| ----- | --------------------------------------------------------------- | ------------------------------------------- |
| 40131 | 微信 code 无效/过期/已用                                        | 重新 `wx.login` 或重新点手机号按钮          |
| 40132 | 微信上游拒绝或返回不可信（风控、watermark 不符）                | 提示稍后重试或联系客服；不要自动循环        |
| 40133 | openid / 手机号绑定冲突                                         | 按 `meta.reason` 换绑或联系客服；不自动合并 |
| 40134 | 换绑/绑定缺 step-up（无 loginCode/oldPhoneCode 或旧号不属本人） | 完成当前手机号验证或提供 loginCode          |
| 40135 | bindTicket 过期/已用/设备不符                                   | 重新走 `/auth/wechat/login`                 |
| 40136 | 手机号属于 admin realm 用户                                     | 使用管理端或联系管理员；不做跨 realm 桥接   |

补充：40108 与 40104 也会出现在微信链，但语义仍是「注册关闭」与「账号停用」；miniapp 分别映射为 `WECHAT_SIGNUP_BANNED` 与 `WECHAT_ACCOUNT_BANNED`。

### 3.9 40107 与 40000（OAuth）{#oauth-failed-vs-bad-request}

- **40107 = Google id_token 校验失败**（签名、issuer、audience、`email_verified`）。
- **Google 没有 callback/state**：它是 `POST /auth/google` 的 FedCM credential；`state`、回调换码只属于 Gitee/GitHub，不要把 40000 的 state 分支套到 Google 上。
- **40000 = OAuth state 校验失败**：Gitee/GitHub 的 state 缺失、验签失败、重放、跨设备走 40000；注册关闭走 40108。
- **授权码换 token 失败不是 40000**：passport 原样抛出，当前落在 **50000**（未包装成受控业务码）。不要把它写进 40000 分支。
- 若未来产品要求「所有 OAuth 失败一个码」，需要单独评估；当前不要为了统一文案改服务端语义。

### 3.10 40050–40066：扫码 / 本机桌面端一键登录（login intent）{#login-intent-codes}

> 这一组码属于自建扫码登录与本机桌面端一键登录（计划 `self-built-qr-device-login-plan.md` §2.10），
> QR ticket 与 device intent **共用一套 Redis 状态机**，因此共用一组错误码。
> `40058` / `40059` 预留不用（step-up 复用 40119，避免同一语义两个码）；
> 异常类在 `apps/server/libs/exceptions/src/business/login-intent.ts`，全部继承
> `WalnutAdminExceptionBadRequest`。

| 码    | 常量 / 异常类                                                                        | 触发                                                                                                                                                 | 客户端动作               |
| ----- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| 40050 | `QR_TICKET_INVALID` / `WalnutAdminExceptionQrTicketInvalid`                          | 票据不存在 / 格式错 / 未知（不区分原因）                                                                                                             | 刷新二维码               |
| 40051 | `QR_TICKET_EXPIRED` / `WalnutAdminExceptionQrTicketExpired`                          | 明确过期（仅绑定设备可见）                                                                                                                           | 刷新二维码               |
| 40052 | `QR_TICKET_STATE_CONFLICT` / `WalnutAdminExceptionQrTicketStateConflict`             | 状态不允许（已消费 / 已拒绝 / 已取消 / 并发兑换输家）                                                                                                | 重新发起                 |
| 40053 | `QR_TICKET_ALREADY_SCANNED` / `WalnutAdminExceptionQrTicketAlreadyScanned`           | 已被其它确认端绑定                                                                                                                                   | 取消后重来               |
| 40054 | `QR_TICKET_SCANNER_MISMATCH` / `WalnutAdminExceptionQrTicketScannerMismatch`         | 确认端用户 / 设备 / 会话与绑定不一致，或确认端 realm 与票快照 / `QR_CONFIRM_MATRIX` 不同域（含跨 realm、旧 v1 票非 admin、票目标不在 allowedRealms） | 重新扫码                 |
| 40055 | `QR_EXCHANGE_INVALID` / `WalnutAdminExceptionQrExchangeInvalid`                      | 兑换凭据无效 / 已用（独立 exchange code 场景）                                                                                                       | 重新扫码                 |
| 40056 | `QR_EXCHANGE_DEVICE_MISMATCH` / `WalnutAdminExceptionQrExchangeDeviceMismatch`       | 兑换设备不是创建票据的 Web                                                                                                                           | 回到发起登录的设备完成   |
| 40057 | `QR_TICKET_LIMIT` / `WalnutAdminExceptionQrTicketLimit`                              | 活跃票或尝试次数超限                                                                                                                                 | 稍后重试 / 取消旧票      |
| 40060 | `DEVICE_INTENT_INVALID` / `WalnutAdminExceptionDeviceIntentInvalid`                  | intent 不存在 / verifier 不匹配（统一，不区分原因）                                                                                                  | 重新发起                 |
| 40061 | `DEVICE_INTENT_EXPIRED` / `WalnutAdminExceptionDeviceIntentExpired`                  | 明确过期（仅持有 verifier 的发起端可见）                                                                                                             | 重新发起                 |
| 40062 | `DEVICE_INTENT_STATE_CONFLICT` / `WalnutAdminExceptionDeviceIntentStateConflict`     | 状态不允许 / 已被领取（重复 claim）                                                                                                                  | 重新发起                 |
| 40063 | `DEVICE_INTENT_ALREADY_ATTACHED` / `WalnutAdminExceptionDeviceIntentAlreadyAttached` | 已被其它桌面端绑定                                                                                                                                   | 换一台设备或在原设备完成 |
| 40064 | `DEVICE_SIGNATURE_INVALID` / `WalnutAdminExceptionDeviceSignatureInvalid`            | 签名缺失 / 不匹配 / `issuedAt` 越窗                                                                                                                  | 重新确认                 |
| 40065 | `DEVICE_KEY_INVALID` / `WalnutAdminExceptionDeviceKeyInvalid`                        | 公钥未注册 / 已吊销 / 算法不支持                                                                                                                     | 重新注册设备密钥         |
| 40066 | `DEVICE_KEY_CONFLICT` / `WalnutAdminExceptionDeviceKeyConflict`                      | 同设备已有 active key                                                                                                                                | 走轮换                   |

**不泄露原则（枚举防护）**：

- 未知票据一律收敛到 **40050 / 40060**；只有持有匹配 `DEVICE_ID` cookie（QR）或 verifier（device）的发起端，
  才看得到 **40051 / 40052 / 40061** 的细分状态。不要为了文案更细把「未知」和「过期」拆开。
- `scan` / `confirm` / `attach` / `approve` 的响应只有状态字段，**永不返回** AT / RT / sessionKey / 设备私钥；
  exchange / claim 是唯一签发点。
- 票据、verifier、challenge、matchCode 与 token 不写日志 / 埋点 / URL；审计只记 `intentRef`（idHash 前 12 位）
  与枚举。`matchCode` 只是人眼比对，不是密码学因子。
- 复用码：40109（已有现役会话）、40119（step-up）、40121 / 40122（realm / 端不一致）、42901（限流）、
  50301（开关关闭）。40137 归身份解析点，本链路不抛，也不拿它当确认端错误的兜底码。

### 3.11 40137：跨 realm 身份冲突（OTP / OPAQUE）{#identity-realm-conflict}

- **40137 = 账号域与入口静态允许域冲突**：统一 OTP / OPAQUE 登录在**身份解析点**
  （自动注册之前）比较「账号 `user.realm`」与「当前载体 / 登录通道允许的账号域」，不一致即拒绝
  （K7a：realm 由账号决定，不再由入口 `clientType` 推导）。四端静态上限均为 `[admin, app]` 且
  OPAQUE / OTP 已双域四端可用（miniapp 经 WXWebAssembly 具备 `opaqueClient:true`），常见触发是
  通道 / 载体能力不匹配；策略行 `status` / `allowed_login_channels` 收窄或读失败返回 40122（2026-12-19 起 AT 校验 / refresh 轮换时策略读失败同）。
- **不是 40121**：40121 的语义是「token / 会话 / RT 行 / 端点声明不一致」，客户端动作是换正确的端
  重新登录或刷新；40137 是「身份归属另一个账号域」，换端也解决不了，只能去对应客户端或联系管理员。
- **不是 40122**：40122 是「入口白名单不允许该 clientType」；同一 `miniapp` 端可以合法访问 OTP，
  只是这个标识归属 admin，两者不要混用。
- **不泄露账号存在性**：发送端恒 `200 true`（跨 realm 标识与未知标识响应形状一致，是否真发码不暴露）；
  验证端只有**验证码正确**（口令端只有**口令正确**）才会看到 40137 —— 攻击者不控制手机号 / 邮箱就过不了验证。
- **`meta`**：无（不携带标识原文、userId 或 realm 的比较细节 —— 响应会进客户端日志与截图）。
- **客户端动作**：提示「该手机号或邮箱属于另一账号域，请在对应客户端登录，或联系管理员」；
  不要自动刷新、不要换端重试、不要引导重新注册。
- **日志红线**：审计只记 `userId`（若已解析）与受控 reason；`sys_log_auth.identifier` 对 app realm
  只写 `app-otp:<channel>:<sha256 前 12 位>` 等摘要（统一 OPAQUE 使用摘要标识），不写手机号 / 邮箱原文；
  限流 / 失败锁的 Redis 键同样只用摘要。

### 3.12 Policy Center 管理面错误码（2026-12-16 运行期 / 集成测试收口） {#policy-center-codes}

- **40099**：策略 schema / 范围 / 枚举校验失败、observe 模式缺少未来 `expiresAt`、对 enforce-only 族设置
  observe、`simulate` 草稿非法、revisions 列表 `page` / `pageSize` 非整数或越界、rollback `revisionId` 非 UUID
  （DTO UUID 校验）。均为受控 40099，不再退化为 50000。
- **40002**：UUID 语法非法——`GET /system/policy-center/revisions/:id` 非 UUID、revisions 列表 `actorId` 非 UUID
  （`WalnutAdminExceptionInvalidID`）；避免把非法文本送进 PG uuid 比较触发 50000。
- **40003**：CAS 乐观锁冲突（`expectedVersion` 过期）；策略页刷新后重试。
- **40000**：`app.functional.role.defaultRole` 语义校验失败（safe / 不存在 / 停用 / 跨 realm，update / rollback /
  setting 委托共享同一 `assertDefaultRoleAssignable` 判据）；通用 `/app/setting` 写迁移 / 退役键；migration 179349
  重放不再触碰 `admin:miniapp`。
- **40401**：revision 不存在（合法 UUID 查无此条）。

### 3.13 Sign v3 / pre-auth 的 40125–40129 边界 {#sign-v3-codes}

- **40125 ≠ 40126 ≠ 40127 ≠ 40128 ≠ 40129**：40125 是「需要 key / 需登记」→ ensure 后重签；40126 是「本次 v3 / v3-pre 签名材料无效」→ 同 key 只重签一次；40127 是「key 状态不允许」→ 默认终态重登；40128 是「登记 / 轮换的 challenge 或 PoP 材料无效」→ 重新 challenge 重试一次；40129 是「服务端关闭了 v3」→ 仅 auto 可回退 v2 一次。**不要合并、不要用 40112 代替 v3 的 40126，也不要用 40125 代替 40127**。
- **40125 vs v2 的 40112**：v2 的 HMAC 错误仍是 40112（40113 仅时间窗）；v3 的 ECDSA / 信封错误是 40126，时间窗仍 **40113**；未知版本（不是 3）走既有 40112。`required` 下已认证 v2 / 匿名 v2 的拒绝发生在验签前 → 40125，不是 40112。
- **40127 的例外（review V3R-02/03）**：`rotation_in_progress` 表示旧 key 仍在 120s 宽限、可等待或回滚，目标不是登出。**V3R-03 已修**（歧义 rotate 不丢新私钥）；**V3R-02 全端已修**：request canonical 在 override 之后把 `40127 + rotation_in_progress` 定型为 business（不清会话），其余 40127 仍 terminal；admin / mobile / miniapp 已按 reason 分流（task-110/111/112）。
- **40128 vs pre-auth 登记失败**：`/auth/session-key/*` 的 challenge / PoP 错误是 **40128**；`/security/sign/initial` 的 RSA / pre-auth PoP 失败沿用既有 **40099**（先验后写，不写任何状态）。
- **40129 不是验签失败**：它只表示服务端 `SIGN_V3_MODE=off`；与 40126 区分。`auto` 回退只允许一次并记「v3 不可用」，之后不再发 v3；`required` / `force=3` 下不得回退。
- **MFA-pending 宽限是 40125 的反面**：它是 `required` 下唯一允许已认证 v2 的路径；只按服务端状态判断（见 §2.2），**不是**客户端可自报的 claim，也不能用 `mfaVerified` 推断。

## 4. 四端用户侧表现与端侧映射 {#client-mapping}

**逐码决策在独立页 [四端错误码决策矩阵](./error-code-matrix.md)**：一行一个码，列为「类型 / canonical 自动动作 / Web / Desktop（= 同 Web）/ 小程序 / 手机 APP / notify / 文案来源 / 备注」。本节只留「实现在哪」与「为什么端 override 不同」。

### 4.1 canonical 与端 override 的分工 {#canonical-vs-override}

| 层                     | 位置                                                                                                     | 拥有什么                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------------- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| canonical              | `packages/business/request/src/code-policy.ts` 的 `DEFAULT_CODE_POLICY`                                  | 类型（`class`）、自动动作（`action`）、`notify`、`endReason` / `revoke` / `reason`；**contract 每个码都显式登记**（`code-policy.test.ts` 的 exhaustive 测试；未知码才落默认 `business`）；notify 短窗口去重（`notify-dedupe.ts`，默认 3000ms；单 runtime 内存级；文案变化 / 过期 / 40122 等强制类不抑制）                                                                                                                                                                     |
| Web / Desktop override | `apps/admin/src/utils/http/business/overrides.ts`、`runtime.ts`                                          | 40100 business；40111 / 42900 → not-allowed；40113 re-key；固定 error.message 信号；QR / device 端点 `silent:true`；`signRetryExhausted:business`；40102-rotate 由 `@walnut/request/refresh-policy` 60ms 重试一次（`refreshAdminAuth`）                                                                                                                                                                                                                                       |
| 小程序 override        | `apps/miniapp/src/http/business/overrides.ts`、`layer.ts`、`effects.ts`、`account-lock.ts`、`step-up.ts` | **40100 business（Round6 三端对齐）**；40102-rotate → terminal；signout 40109 自愈；sign-free 端点；refresh 端点自身 40101 / 40120 清态；`SIGN_FREE_URLS` 的 `sign:none`；`onAccountLocked` → 锁定页；`StepUpPort` → step-up 指引页                                                                                                                                                                                                                                           |
| 手机 APP override      | `apps/mobile-app/src/http/business/{policy,flows}.ts`、`fetch-client.ts`                                 | 40100 business；unsigned / CAP / RT-header 端点白名单；`signRetryExhausted:business`；`onAccountLocked` → 锁定页；`StepUpPort` → step-up 指引页（导航由 `main.ts` 晚绑定 router）                                                                                                                                                                                                                                                                                             |
| auth-sdk（只机制）     | `packages/platform-any/sdk/auth` + 三端 auth-client 组合根                                               | **不含错误码 / 重试 / 失败清态**（`5d16f00f` P1-5）：`isRotateRaceError` 在 `@walnut/request/code-policy`；重试 / 分类清态 / cookie 空 RT 迁 `@walnut/request/refresh-policy`（`refreshWithPolicy`），三端组合根包装 `refreshAdminAuth` / `refreshMiniAppAuth` / `refreshMobileAuth`；auth-sdk 只做一次 issue + merge + version/stale/单飞/清理/事件/signMaterial；`restore()` 留作机制。`allowedClientTypes` / `clearSignMaterialOn*` / skew / `canRestore` 等为注入机制配置 |

**端差异要点**（完整表见矩阵 §3）：

- **40100（Round6 三端已对齐）**：admin / miniapp / mobile 均 override 为 `business`（只提示 + 抛错，不清态）；有效 `kind=business`、`notify=auto`（Web toast；native inline）。canonical 仍 `terminal` / `never`；该码当前无生产抛出点。
- **40118 / 40119（Round6 native 已接端口）**：miniapp / mobile 分别接 `onAccountLocked` → 独立锁定页、`StepUpPort` → 指引页（确认后重放 1 次）；与 Web 的 `/lock` / VerifyAuth 当前表现不同（native 不采集 step-up 验证码），是端能力差异而非未实现。
- **notify 去重（Round6）**：三端 request runtime 统一短窗口（默认 3000ms）去重；`METHOD+path+code+文案` 相同才抑制，文案变化 / 窗口过期 / 40122 等强制类放行；单 runtime 内存级、不跨标签。Web toast / mobile `onNotify` 都生效，miniapp `notify` 仍 no-op。
- **40102 + `meta.revokeReason=rotate`**：Web `refreshRace`（request `refreshWithPolicy` 60ms 重试一次，仍失败只抛不终态）；miniapp override → `terminal`；mobile 保持 `refreshRace`；auth-sdk 只做一次 issue，不含重试 / 清态（`5d16f00f`）。
- **40111 / 42900**：admin 保留旧 not-allowed 页（override 为 forbidden），miniapp / mobile 走 canonical（CAP 求解 / 限流提示）。
- **40112 / 40113 重放耗尽**：Web / mobile `signRetryExhausted:business`（只抛不清态）；miniapp 走 canonical `terminal`。
- **40122**：三端一致 capability-denied（保留会话、只拒本次请求）；admin 的旧回滚拦截器才保留 legacy 终态窗口。
- **40011 / 40012 / 40605**：只有 Web 有 `recoverCrypto` / `deviceReset` 端口；miniapp / mobile 抛给页面。
- **40125–40129（Round12，默认 `off` 下不触发）**：canonical 分别为 `sessionKey` / `resign` / `terminal` / `business` / `signVersionFallback`；Web / miniapp / mobile 已接 `sessionKeyHeal` / `signVersionFallback` 端口，40126 只重签、40127 终态清态、40128 由 ensure 内部重试。pre-auth（admin/desktop）的 `40125 preauth_key_required` 复用 `sessionKey` 动作，由 admin 组合根按请求 scope 转 `ensurePreAuthKey`（task-106 报告已交：真实 WebCrypto + 真实 HTTP 3/3；Round12 最终真运行端 E2E 已跑）。**review V3R-02/03：V3R-03 已修；V3R-02 SDK 侧已修，请求层 / admin 40127 分流已修（task-110）。**

### 4.2 实现在哪（2026-12-19 新管线默认启用） {#implementation}

| 位置                                                                                                                                         | 覆盖的码                                                                                                           | 行为                                                                                                                                                                                                                           |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `packages/business/request/src/{code-policy,runtime,endpoints,request-state,notify-dedupe,sensitive-challenge}.ts`                           | contract 全部码 + 未知码默认（含 40125–40129）                                                                     | canonical 表 / 重试预算 1·类·总 5 / 陈旧守卫 / 单飞 endSession / 端点策略 / notify 决策 + 短窗口去重 / 类型 + kind / 40119 挑战描述符校验 / v3 自愈动作（`sessionKey` / `resign` / `signVersionFallback`）                     |
| `apps/admin/src/utils/http/business/`（默认）                                                                                                | 全部码（canonical + `ADMIN_CODE_OVERRIDES`）                                                                       | toast（服务端 msg）/ not-allowed / MFA / lock / step-up / CAP / deviceReset / crypto / 终态 / QR·device 页面内联；旧拦截器仅在 `USE_LEGACY_INTERCEPTORS=true` 回滚时使用                                                       |
| `apps/admin/src/views/auth/src/common/qr-login.ts`、`apps/admin/src/utils/desktop/device-login*.ts`、`apps/admin/src/views/qr/qr-confirm.ts` | 40050–40066、40109、42901、50301                                                                                   | 二维码 / 扫码确认 / 本机一键登录页按 code 映射为页面态或内联文案；端点 `silent` 防重复 toast                                                                                                                                   |
| `apps/miniapp/src/http/business/` + `apps/miniapp/src/pages/{account-locked,step-up}/index.vue`                                              | 全部码（canonical + 40100 / rotate override）                                                                      | 无全局 toast；`notify` no-op；`MiniAppHttpError` 抛给页面；40102-rotate terminal；refresh 端点自身 40101 / 40120 清态；`session:cleared` → reLaunch 登录；40118 → 锁定页（`reLaunch`）；40119 → step-up 指引页（`navigateTo`） |
| `apps/miniapp/src/api/{otp,opaque,wechat,mfa,qr}.ts`                                                                                         | 40137 / 42901 / 50301 / 40099 / 40000 / 40103 / 40104 / 40108 / 40109 / 40121–40124 / 40131–40136 / 40050–40057 等 | 映射为 `MiniAppOtpError` / `MiniAppQrError` / `WechatAuthError` 的页面错误码；登录 / 扫码 / MFA 页按 code 呈现                                                                                                                 |
| `apps/mobile-app/src/http/` + `apps/mobile-app/src/session/auth-client.ts` + `apps/mobile-app/src/views/{account-locked,step-up}/index.vue`  | 全部码（canonical + 40100 override）                                                                               | fetch 适配器；`FetchHttpError` 保留 `code/kind/meta`；无全局 toast（`onNotify` 可选）；`onSessionCleared` → 登录页；OTP / OPAQUE / QR 页按 code 映射；40118 → 锁定页（`replace`）；40119 → step-up 指引页（`push`）            |
| `packages/business/error-presentation/src/terminal-copy.ts`                                                                                  | 终态固定文案：40124 / 40127 专用，其余 Session Ended（原 `@walnut/client/auth-error.ts` 已删）                     | 只提供 `ADMIN_CODE_OVERRIDES.message` 的文案；终态判定 / revoke 仍在 `@walnut/request`（回滚管线已删除）                                                                                                                       |
| `apps/miniapp/src/api/wechat.ts`                                                                                                             | 40131–40136、40108、40104、42901（legacy 微信链）                                                                  | 映射为 `WECHAT_*` 业务错误码；微信默认关闭（`app.auth.wechat.authEnable=0`）                                                                                                                                                   |

> 端侧新增映射时，先确认「客户端动作是否真的不同」。如果只是文案不同，复用现有码 + i18n；不要新增只改提示的错误码。新增码必须在 `DEFAULT_CODE_POLICY` 显式登记、在 [决策矩阵](./error-code-matrix.md) 加行，并补 exhaustive / 端测试。

## 5. 新增或调整错误码的流程 {#add-new-code}

判据：只有「客户端动作不同」（刷新 / 重登 / 换端 / step-up / 重新握手 / 联系管理员）或「服务端撤销范围不同」时才新增码；否则复用既有码 + `meta`。

1. **contract**：在 `packages/platform-any/contract/src/response-code.ts` 增加值与注释（语义 + 客户端动作），落在预留段或段尾；更新 contract 快照，快照 diff 属预期并在 PR 说明。
2. **异常类**：在 `apps/server/libs/exceptions/src/business/auth.ts` 加类（或复用基类）；`meta` 只允许枚举/计数/派生态。
3. **i18n**：同步 `apps/server/apps/api/src/i18n/zh_CN/response.json` 与 `en_US/response.json`；跑 `pnpm walnut contract:i18n`（JSON ↔ 生成物 ↔ contract 码全覆盖）。
4. **ErrorMap**：在 `apps/server/libs/app-domain/src/error/error.controller.ts` 登记映射；跑 `pnpm -C apps/server exec vitest run --config ./apps/api/vitest.config.ts apps/api/test/architecture/error-map.drift.spec.ts`，它会机械实例化每个类并核对 `errCode`。
5. **OpenAPI / 前端类型**：跑 `pnpm walnut openapi:check`（导出 openapi.json → 生成类型 → git diff 校验）；把 `apps/server/openapi.json` 与 `packages/generated/api-types/src/schema.d.ts` 一起提交。不要手改生成物；DTO / 路由变化没重导出时，前端类型会静默说谎。
6. **前端映射**：在 `packages/business/request/src/code-policy.ts` 的 `DEFAULT_CODE_POLICY` 显式登记 canonical；只有端差异才进 `apps/admin/.../business/overrides.ts`、`apps/miniapp/.../business/overrides.ts`、`apps/mobile-app/.../business/policy.ts`，并补/改对应页面的内联或状态机映射。不要改 `@walnut/auth-sdk` 加码表（它只保留注入点；`isRotateRaceError` 在 request）。
7. **文档**：在本页（认证 / 权限专项）与 [四端错误码决策矩阵](./error-code-matrix.md) 加行；若引入新流程，同步对应专题页的「失败模式」段。改完跑 `pnpm walnut lint:docs-refs`、`pnpm walnut lint:doc-ts`、`pnpm walnut lint:doc-budget`；涉及链接时用 `pnpm walnut build:docs` 校验死链，再跑 `pnpm walnut format:check`。
8. **测试**：至少一条 API 用例断言 `body.code`；改了前端判定时补一条客户端动作单测；改了 `meta` 时补序列化/脱敏断言。
9. **兼容**：不重编号、不删除已发布的码；废弃码保留在 contract 与 `ErrorMap`，在目录里标注「无生产抛出点」或「计划中，未入 contract」。

## 6. 相关文档 {#related}

- [权限与安全总览](./index.md) —— 阅读顺序与模块地图。
- [四端错误码决策矩阵](./error-code-matrix.md) —— 每个码的类型 / 自动动作 / 四端 UI / notify / 文案来源。
- [登录与账号域](./login-account.md#errors) —— OPAQUE / OTP / Google / Gitee / GitHub 的失败模式。
- [Token 与会话](./token-session.md#refresh-rotation) —— 刷新轮换、reuse 宽限与撤销矩阵。
- [MFA](./mfa.md#first-setup-vs-rebind) —— ticket 生命周期与 40114/40115 的完整判定。
- [设备与请求安全](./request-security.md#guard-chain) —— 40111/40112/40113/40116/40117/40118 在 Guard 链中的位置。
- [授权](./authorization.md#cache-invalidation) —— 40105/40106/40120 的授权输入与缓存失效。
- [测试与故障排查](./testing-troubleshooting.md#troubleshooting-tree) —— 按码排查树。
- [认证全链](../modules/auth.md) —— 接口细节与历史注记。
