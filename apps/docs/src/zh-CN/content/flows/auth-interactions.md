---
docType: flow
owner: auth
---

# 40102 / 40117 / 40119 关键交互

> **定位**：四类「不是普通 toast」的错误码交互：CAP 无感刷新失败重弹（40117）、敏感操作二次验证（40119）、会话终止原因（40102）、账号锁定（40118）；附 MFA 落点（40114/40115）。
> **读者**：前端 / 测试 / 评审。
> **权威边界**：动作 / 预算 / 终态判定归 `@walnut/request`；用户侧表现归 `@walnut/error-presentation`；本页给流程与真实影像。码语义见 [错误码总览](/content/errors/)。

## 40117 CAP 无感刷新失败 → 回退交互弹窗 {#cap-40117}

**触发**：服务端判定 CAP token 缺失 / 过期（`40117 CAPTCHA_REFRESH_REQUIRED`）→ 客户端先「无感刷新」CAP（`cap.solve()` 重新求解）；若刷新失败（返回空 token / 抛错）→ B2 起 Web 以 `stage:'cap-refresh-failed'` 查表得 `dialog + reopen-cap` → 回退到与 `40116` 同一交互单飞弹窗。

```mermaid
flowchart TD
  REQ["业务请求"] --> CODE["40117 CAP token 缺失 / 过期"]
  CODE --> SILENT["无感刷新 CAP：cap.solve()"]
  SILENT -->|"拿到 token"| REPLAY["带新 token 重放原请求（用户无感）"]
  SILENT -->|"空 token / 抛错"| DIALOG["Web：回退交互 cap-widget 弹窗<br/>与 40116 同一单飞"]
  DIALOG --> SOLVE["用户求解 → 重放 1 次"]
  REPLAY -->|"20000"| OK["成功"]
  SOLVE -->|"20000"| OK
  SOLVE -->|"仍失败"| STOP["预算耗尽：只 notify 一次，不循环"]
```

**结论**：Web 在无感刷新失败时回退交互 CAP，成功后同一请求重放 1 次；miniapp / mobile 仍静默自动求解，无交互弹层。

| 端          | 行为                                                                        | 证据                                                                                                                                                                                                                                           |
| ----------- | --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web+Desktop | 40116 交互弹窗；40117 无感刷新失败 → 回退交互弹窗；成功后同一请求重放 20000 | 真实采集：`web-desktop/errors/40117-cap-refresh-fallback.png`（清 CAP 凭据、保留已处理的 critical 风险标记 → 真实 40117；阻断 `/security/cap/**` 使无感刷新失败 → 回退 `cap-widget` → 求解重放）；单测 `error-effects.test.ts`（40117 各分支） |
| miniapp     | 40117 静默（WASM PoW 自动重解）；失败由页面 inline                          | 无独立弹层 —— 未采集（见下）                                                                                                                                                                                                                   |
| mobile      | 40117 静默（隐藏 widget 自动重解）                                          | 无独立弹层 —— 未采集（见下）                                                                                                                                                                                                                   |

**40116（交互 CAP）真实采集**：清风险状态 + CAP 缓存后导航 → 40116 → `cap-widget` → 求解 → 同一请求重放 20000；截图 `web-desktop/errors/40116-cap-interaction-modal.png`。

**未采集说明**：`40111`（签名合法但 CAP 凭据形态非法 → `/not-allowed?type=capjsTokenInvalid`）的触发链仅单测/API spec 覆盖，文档站只收录 `/not-allowed` 补齐 key 的页面渲染图（[影像归档](/content/errors/evidence#web)）；`40117` 的**真实**触发需要「CAP 义务仍要求 + 已处理的风险因子（`shouldChallenge=false`）+ CAP 凭据缺失」：清 CAP token 缓存/cookie 但**保留**登录时写入的已处理标记 → 真实 40117；再用网络阻断 `/security/cap/**` 让无感刷新失败，回退交互 cap-widget（真实 40117 信封 + 真实 cap-widget，非 mock 页面）。

## 40119 敏感操作二次验证（step-up） {#step-up}

**触发**：高敏接口（`account_critical` 级）首次请求被服务端 sensitive 守卫拦下 → `40119` + `meta.challengeId / availableMethods / level / operationType`。

```mermaid
flowchart TD
  SENS["高敏请求（account_critical）"] --> CODE["40119 + challengeId / availableMethods"]
  CODE --> HAS{"有 challengeId?"}
  HAS -->|"有"| UI["Web VerifyAuth 弹窗<br/>miniapp pages/step-up<br/>mobile /step-up"]
  UI --> VERIFY["POST /security/sensitive/verify<br/>→ 一次性 X-Sign-Ticket"]
  VERIFY --> REPLAY["带 X-Sign-Ticket 重放原请求 1 次"]
  REPLAY -->|"20000"| OK["成功"]
  HAS -->|"无"| RECOVER["silent + sign-recovery（不进通用 step-up）"]
```

**结论**：有 `challengeId` 才进 step-up 弹窗/页面，换票后重放 1 次；无 `challengeId` 走签名恢复。

| 端          | 落点                                                                                                                  | 证据                                                                                                                                                                                                                    |
| ----------- | --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web+Desktop | 全局 `VerifyAuth` 弹窗（选方式 → 验证码 → 提交）；成功后自动带 ticket 重放原请求                                      | ![40119 VerifyAuth 弹窗](/media/round13/web-desktop/errors/40119-step-up-verify-dialog.png) —— 设备管理页点「锁定」→ 40119 → VerifyAuth（TOTP）→ 重放 20000                                                             |
| miniapp     | `pages/step-up`：按 `challengeId + availableMethods` 采集 → `/security/sensitive/verify` → 重放 1 次；取消/失败不重放 | ![miniapp 40119 step-up](/media/round13/miniapp/errors/40119-step-up-page.png) —— 真实改密（`pages/password` → `change-password/finish`）被 sensitive 守卫 40119 → `navigateTo pages/step-up`（截图后取消，未完成改密） |
| mobile      | `/step-up`（`views/step-up`）                                                                                         | 未采集：mobile 当前没有会调用 sensitive 守卫的真实 UI 入口（无改密 / 安全身份操作），不伪造；`views/step-up` 由单测覆盖                                                                                                 |

**真实采集步骤（Web）**：root UI 登录 → `/system/device` 设备管理 → 选中设备（协议侧只登记、不登录）→ 详情抽屉 → 锁定 → 确认 → 首次 `PATCH .../lock` 得 `40119` → VerifyAuth 弹窗（截图）→ 选 TOTP → 输入新时间步验证码 → 弹窗关闭 → 带 `X-Sign-Ticket` 重放 → `20000`。证据同时记录在 `capture-log.json`（envelope code 序列 `40119 → 20000`）。

**miniapp 真实采集（后续①）**：root UI 登录 → `pages/password` 填旧口令 + 新口令 → 提交改密 → OPAQUE reauth → `change-password/finish` 被 sensitive 守卫 40119 → `pages/step-up`（`challengeId + availableMethods` 已下发）；截图后取消，root 口令未变。**mobile 未采**（无真实 UI 触发入口），原因见 [影像归档 · 未采集](/content/errors/evidence#gaps)。

## 40102 会话终止原因（`meta.revokeReason`） {#session-end}

**触发**：refresh 失败返回 `40102` + `meta.revokeReason`（RT 墓碑），或 `40109 / 40121 / 40123 / 40124 / 40127` 终态码。`@walnut/request` 把 `meta` 原样透传到 `onSessionExpired`；端调用 `describeSessionEndNotice(meta, code)` 取唯一映射，登录页展示**一次性** banner。

```mermaid
flowchart TD
  REQ["受保护请求"] --> REFRESH["silent refresh"]
  REFRESH -->|"40102 + meta.revokeReason"| MAP["describeSessionEndNotice(meta, code)"]
  REFRESH -->|"40109 / 40121 / 40123 / 40124 / 40127"| MAP
  MAP -->|"present: true"| BANNER["三端登录页一次性原因 banner"]
  MAP -->|"revokeReason = deviceBanned"| DEVICE["设备页（不落登录 banner）"]
  MAP -->|"present: false（rotate / rotation_in_progress）"| SILENT["只清态，不展示 banner"]
```

**结论**：`40102` 的用户落点由 `describeSessionEndNotice` 单一映射决定——登录页 banner、设备页或不展示；不要在各端另写一套 reason 判断。

| reason / code                                                                                                                      | 登录页 banner 文案（fallback）                     | 端落点                                        |
| ---------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | --------------------------------------------- |
| `updatePass` / `resetPass` / `updateEmail` / `updatePhoneNumber`                                                                   | 账号凭据已变更，请重新登录（credentialChanged）    | 三端登录页 banner                             |
| `forceQuitOnline` / `forceQuitOffline`                                                                                             | 账号已被强制下线（socket `force:quit` 也落此文案） | 三端登录页 banner                             |
| `userKickOther`                                                                                                                    | 账号已在其他设备被管理员下线                       | 三端登录页 banner                             |
| `currentUserBanned` / `currentRoleBanned`                                                                                          | 账号 / 当前角色已被停用                            | 三端登录页 banner                             |
| `deviceBanned`                                                                                                                     | ——（不落登录 banner）                              | **设备页** `/device-blocked`（native 设备页） |
| `deviceHighRisk` / `versionUpgrade`                                                                                                | 设备风险 / 版本升级提示                            | 三端登录页 banner                             |
| `duplicateAuth`（40109） / `clientMismatch`（40121） / `absoluteExpired`（40123） / `rtReuse`（40124） / `signKeyRevoked`（40127） | 对应原因文案（once）                               | 三端登录页 banner                             |
| `rotate`（40102） / `rotation_in_progress`（40127）                                                                                | **不展示**（`present:false`）                      | 无 banner；40127 rotation 不清会话            |
| 未知 reason                                                                                                                        | 通用「会话已结束，请重新登录」                     | 登录页 banner                                 |

**Web 真实采集**：root 登录 → 阻断 socket（模拟无实时通道的端）→ 管理员重置口令（`security-policy`，`revokeReason=updatePass`）→ 已挂载应用内导航触发受保护请求 → `40101` → silent refresh 拿 `40102 + meta.revokeReason=updatePass` → 清态 → 登录页一次性原因 banner：

![40102 updatePass 登录页原因 banner](/media/round13/web-desktop/errors/40102-revoked-updatePass-banner.png)

**mobile 真实采集**：撤 RT 墓碑（`revoke_reason=userKickOther`）+ 清 `AUTH:SESSIONS` 后，下一次请求 `40101` → refresh 拿 `40102 + meta.revokeReason=userKickOther` → 清态 → 登录页一次性原因 banner：

![40102 userKickOther 登录页原因 banner（mobile）](/media/round13/mobile/errors/40102-revoked-userKickOther-banner.png)

**miniapp 真实采集**：服务端 origin guard 修复后，同一注入（撤 RT + 清 `AUTH:SESSIONS`）→ 下一次请求 `40101` → refresh 拿 `40102 + meta.revokeReason=userKickOther` → 清态 → 登录页一次性原因 banner（真 DevTools）：

![40102 userKickOther 登录页原因 banner（miniapp）](/media/round13/miniapp/errors/40102-revoked-userKickOther-banner.png)

根因与修复：miniapp 的 refresh 被服务端 `AuthRequestOriginGuard` 以 **40000 cross-site** 拒绝（`servicewechat` Referer 不在 allowlist；原生豁免要求 RT 行未撤销，而 `userKickOther` 注入恰是 revoked）→ 到不了 `JwtRefreshGuard` 的 40102 + `meta`。修复后仅原生 refresh 通道（header / body RT + 合法 `x-device-id` + native `clientType`，含 revoked）放行 origin；仍由 `JwtRefreshGuard` 给 40102 + `meta`。详见 [影像归档 · F2](/content/errors/evidence#findings)。

- `capture-log.json` 记录此次的 envelope / banner 文案；`login-notice` 为一次性（消费即清、不写 URL / 不落盘）。
- **socket 强踢**（`force:quit`）由既有 `journey/force-quit.spec.ts` 真 E2E 覆盖；其登录页 banner 与 40102 同源（`forceQuitOnline` 文案），未单独截图。
- **`40109 / 40121 / 40123 / 40124 / 40127`（后续③首采；后续⑦去 stub 真实 socket 重采）**：已登录会话导航 `/system/user`，真实 `POST /system/user/list` 注入 canonical 终态码（`40127` 带 `meta.reason=key_state_revoked`）→ 应用自己的终态清态 → 登录页 `login-notice` 一次性 banner（`source: injected-response`，不是真实服务端抛码）：

  | 码 / 原因               | banner（实测）                                                | 影像                                                                                |
  | ----------------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
  | `40109 duplicateAuth`   | 会话已结束 / 已结束本设备旧会话，请重新登录。                 | ![40109](/media/round13/web-desktop/errors/40109-duplicate-auth-login-notice.png)   |
  | `40121 clientMismatch`  | 会话已结束 / 登录端与会话不匹配，请使用正确的客户端重新登录。 | ![40121](/media/round13/web-desktop/errors/40121-client-mismatch-login-notice.png)  |
  | `40123 absoluteExpired` | 会话已结束 / 会话已达到最长有效期，请重新登录。               | ![40123](/media/round13/web-desktop/errors/40123-absolute-expired-login-notice.png) |
  | `40124 rtReuse`         | 会话已结束 / 检测到旧令牌重放，本会话已失效，请重新登录。     | ![40124](/media/round13/web-desktop/errors/40124-rt-reuse-login-notice.png)         |
  | `40127 signKeyRevoked`  | 会话已结束 / 会话签名密钥已失效，请重新登录。                 | ![40127](/media/round13/web-desktop/errors/40127-sign-key-revoked-login-notice.png) |

  > **真实 socket 重采（后续⑦）**：`57c853cb` 修复 F5（revoke 前预记原因 + `forceQuitOnline` 不覆盖具体 notice）后，在重建的 admin 上去掉 WebSocket stub 与 `/socket/**` 阻断重采 5 码：真实 socket.io 连接下 `40109` / `40121` 均收到 `force:quit`（`FORCE_IMMEDIATE_SIGNOUT`），banner 仍为 code-specific 文案；`40123/40124/40127`（revoke=false）无 `force:quit`。`source` 仍是 `injected-response`（错误壳由 `page.route` 注入），不是真实服务端抛码。详见 [影像归档 · 后续⑦](/content/errors/evidence#web-auth2)。

- 仍未单独截图的：服务端主动发起的 `40102 forceQuitOnline` 登录页 banner（既有 journey E2E）；`40102` 其它 `revokeReason`（`updatePass` / `userKickOther` 已采）。`rotate` / `rotation_in_progress` 不展示由单测钉住。

## 40118 账号锁定 {#account-lock}

**触发**：用户 / 设备被锁定（`sys_user_device.locked` 或 `sys_user_lock` 跨设备），`LockGuard` 在 JWT 之后拦截 → `40118`。**不是**登录失败次数锁定，也不是屏保锁本身。

| 端          | 落点                                                                              | 证据                                                                                                                                                                               |
| ----------- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web+Desktop | 复用 `/lock` 锁屏页 + 顶部 `AccountLockBanner`（账号已锁定 / 退出登录）；不另建页 | ![40118 账号锁定 /lock](/media/round13/web-desktop/errors/40118-account-locked-lock-page.png) —— 本机 `sys_user_device.locked=true` + 清锁屏缓存 → 真实 LockGuard 40118 → `/lock`  |
| miniapp     | `pages/account-locked`（仅「返回登录」）                                          | ![miniapp 40118 账号锁定页](/media/round13/miniapp/errors/40118-account-locked-page.png) —— DB `locked=true` + 清锁屏缓存 → 真实 LockGuard 40118 → `reLaunch pages/account-locked` |
| mobile      | `/account-locked`（仅「返回登录」）                                               | ![mobile 40118 账号锁定页](/media/round13/mobile/errors/40118-account-locked-page.png) —— 同一 DB/缓存触发 → `#/account-locked`；点「返回登录」清本机会话后重新登录                |

**文案 / 动作**来自 resolver：`copy` 用 `errors.accountLocked.web.*`（web 专属）；native 的 `actions` 只有 `logout`。`meta.retryAfterSec` 初始 40118 未做首屏倒计时（解锁接口错误响应才有），属已知 P2。

## 40114 / 40115 MFA 落点 {#mfa}

| 端          | 登录页 / MFA 页                                                         | 非登录页                                                                 |
| ----------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Web+Desktop | `/mfa-verified`（40115 验证失败留页内可重试）、`/mfa-required`（40114） | 路由守卫 → `/mfa-required` / `/mfa-verified`                             |
| miniapp     | 登录页 / MFA 页内联；40115 可重试                                       | `wx.reLaunch('/pages/mfa/index?redirect=…')`（白名单 redirect；1s 去抖） |
| mobile      | 登录页 `step=mfa` 步骤；40115 可重试                                    | `router.replace({name:'login', query:{step:'mfa'}})`                     |

证据（后续① 真采）：

- Web `40115`：登录后清除 `AUTH:MFA:VERIFIED` 缓存 → 下一次受保护请求被真实 MFA 守卫 40115 → `/mfa-verified`：![Web 40115 /mfa-verified](/media/round13/web-desktop/errors/40115-mfa-verified-route.png)
- Web `40114`：无 MFA 绑定用户真实登录 → 受保护请求（`/system/user/me/profile`）真实 40114 → `/mfa-required`（启用双因素认证页）：![Web 40114 /mfa-required](/media/round13/web-desktop/errors/mfa-required-setup-page.png)
- miniapp / mobile `40115`：清 MFA 已验证缓存 → 非登录页请求真实 40115 → 分别落 `pages/mfa`（![miniapp 40115](/media/round13/miniapp/errors/40115-mfa-reverify-page.png)）与 `login?step=mfa`（![mobile 40115](/media/round13/mobile/errors/40115-mfa-reverify-step.png)）。
- native `40114` 未单独采集：miniapp / mobile 对无 MFA 会话有 post-login 拦截（留登录页提示去绑定），未形成非登录页 40114 落点；原因见 [影像归档 · 未采集](/content/errors/evidence#gaps)。

## v3 真实错误码补充（后续⑧） {#v3-errors}

- **40127 真实撤销**：把本会话 `sessionKeys.state` 置 `revoked`（保留会话记录）→ 下一次请求由真实 SignGuard 返回 `40127 meta.reason=key_state_revoked` → 客户端终态清态 → `/auth` login-notice banner「会话已结束 / 会话签名密钥已失效，请重新登录。」；真图 `errors/40127-key-state-revoked-real.png`（`source: real`，区别于原有 canonical 注入图）。`already_registered` 由 probe 真触发。
- **40099 response-signature**：真实 `/system/user/lock/read` v3 响应（带 `X-Response-Sign: v3.…`）被测试代理改 body（保留原签名）或去掉响应签头 → 客户端验签失败 → `40099 stage=response-signature` → Web toast「响应完整性校验失败，请重试」；2 张真图 `errors/40099-response-signature-{tampered,missing}.png`（`source: real-tampered`；`capture-log-v3-failures.json` 记录真实 20000 + 篡改方式 + toast 文案）。
- **40125 / 40126 自愈**：40126 篡改签名 → 重签一次 20000；40113 越窗 → 重签 20000；40101 无效 AT / 40120 授权版本落后 → refresh → 重放 20000；40125 `preauth_key_required` → 重新登记 pk1 → 登录重放 20000 → 首页；**40125 `no_session_key`（F-V3-1，已修 `ee441cac1`）**：heal 先 `reconcile`（status）→ 本地旧记录丢弃 → 重新 challenge+register → 重放 20000（无 toast / 无登出；修复前停在 40125 toast）。真图 `flows/login-v3/06-40125-self-healed.png`。
- **40128 真实 challenge_invalid**：F-V3-1 修复后 40125 heal 真实发起 challenge/register；把 register 的 `challengeId` 改为不存在的 `sc_0…0`（2 次）→ 服务端 40128 `challenge_invalid` → Web toast「签名登记校验失败，请重新获取挑战后重试」；真图 `errors/40128-challenge-invalid-real.png`（`source: real`；旧 injected toast 图保留）。逐条见 [影像归档 · 后续⑧](/content/errors/evidence#web-v3)。

## 相关

[流程总览](/content/flows/) ｜ [登录认证全流程](/content/flows/auth-login) ｜ [设备禁用 / 锁定流程](/content/flows/device-banned) ｜ [错误码总览](/content/errors/) ｜ [错误码影像归档](/content/errors/evidence) ｜ [90 码 × 三套端矩阵](/content/errors/matrix)
