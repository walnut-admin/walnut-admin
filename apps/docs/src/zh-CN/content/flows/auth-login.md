---
docType: flow
owner: auth
---

# 登录认证全流程（三套端）

> **定位**：一次完整登录从打开应用到首页的真实步骤、三套端各自的页面与分支、以及每一步的真实影像。
> **读者**：前端 / 测试 / 评审。
> **权威边界**：本页是流程与证据索引；协议细节看 [签名与加密体系](/content/shared/sign)、[OPAQUE 认证](/content/shared/opaque)、[登录与账号域](/content/backend/permissions/login-account)。影像来自真实栈（Playwright / Electron / WeChat DevTools / Android AVD），来源与时间见每张图下的说明。

## 主流程一图

三套端共用同一条登录认证骨架：CAP 与 MFA 是服务端策略触发的可选闸门，会话建立后按错误码进入不同的自愈分支；CAP、MFA 各自的三套端页面见下表与下文。

```mermaid
flowchart TD
  A["打开应用<br/>设备 bootstrap + 签名握手"] --> B["登录页<br/>一次性原因 banner"]
  B --> C{"登录方式"}
  C -->|"密码"| D["OPAQUE"]
  C -->|"邮箱 / 手机"| E["OTP"]
  C -->|"OAuth / QR / loopback"| F["第三方 / 扫码 / 桌面一键"]
  D --> G{"风控要求 CAP?"}
  E --> G
  F --> G
  G -->|"是（Web 弹窗 / native 自动求解）"| H["CAP 求解 → 重放"]
  G -->|"否"| I{"需要 MFA?"}
  H --> I
  I -->|"是"| J["MFA：TOTP / 备用码 / WebAuthn"]
  I -->|"否"| K["MFA 首次绑定引导"]
  J --> L["会话建立：AT / RT + 设备信任<br/>（v3 可选：登记会话 P-256 key）"]
  K --> L
  L --> M["首页；后续请求按错误码走 silent refresh / CAP 重弹 / step-up"]
```

图下结论：登录成功的关键是「CAP → MFA → 会话建立」三段落点；任一段失败都落到下表的错误码分支，不另起流程。

## 端到端步骤（共用语义）

| #   | 步骤                                                       | 成功态                                                                 | 关键失败分支                                                                                             |
| --- | ---------------------------------------------------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| 1   | 设备 bootstrap：`device/initial` + 签名握手 + capabilities | 设备 ID 落 cookie / storage，能力探测完成                              | `40667` 风控 fail-close；`40011/40012` 换钥重签；`42900` 限流                                            |
| 2   | 打开登录页                                                 | 登录表单可见；若带一次性原因（40102 等）显示 banner                    | `40102` → banner（见 [关键交互](/content/flows/auth-interactions#session-end)）                          |
| 3   | 选择登录方式                                               | OPAQUE 密码 / 邮箱·手机 OTP / OAuth / QR 跨端 / Desktop loopback       | `40103` 口令错、`40104` 账号禁用、`40107` OAuth 失败、`40108` 注册关闭、`40137` realm 冲突、`42901` 频控 |
| 4   | CAP（风控要求时）                                          | Web：交互 `cap-widget`；native：静默自动求解后重放                     | `40116` 弹窗；`40111` → `/not-allowed?type=capjsTokenInvalid`；`40117` 刷新失败（Web 回退交互 CAP）      |
| 5   | MFA                                                        | Web `/mfa-verified` 选方式并验证；native MFA 页 / 步骤；通过后进入应用 | `40114` 未完成 → MFA 页；`40115` 验证失败页内可重试；`40118` 账号锁定 → `/lock` / 锁定页                 |
| 6   | 会话建立 + 首页                                            | AT / RT + 设备信任；首页 + 侧边栏（菜单来自真实 `/auth/permissions`）  | `40109`（重复认证）→ 登录页原因；`40102 + deviceBanned` → 设备页                                         |
| 7   | 后续请求 / 续期                                            | `40101` / `40120` → **silent refresh** → 重放原请求，用户无感          | `40102 + revokeReason` → 登录页原因 banner / 设备页；`40122` 保留会话 inline                             |
| 8   | 登出 / 重登                                                | 清态 → 登录页；重登成功回首页                                          | `40110` 无生产 throw；signout 失败静默                                                                   |

> **MFA 首次绑定**：登录后引导绑定 TOTP（`journey/mfa-totp-bind.spec.ts` J5–J10 有真 Web E2E）；登录影像使用已绑 TOTP 的测试账号，登录时走真实 `/mfa-verified` 步骤。
> **v3-only 真端**：请求签只认 v3（`sk1-` 会话）/ v3-pre（`pk1-` 未登录与 MFA-pending），响应签只认 `X-Response-Sign: v3.…`；无 `SIGN_V3_MODE`、无 v2 回退，`40129` 仅保留枚举、不产生。登录 + MFA 的 v3 真端复验与 `40125` / `40126` / `40113` / `40112` 自愈网络证据见 [影像归档 · 后续⑧](/content/errors/evidence#web-v3)。

## Web+Desktop {#web-desktop}

同一套 admin 构建；Desktop 只是 Electron 壳。**新采集**（`apps/e2e/tests/media/round13-media.spec.ts`，真实 stage 栈 3001/4173，default profile）：

| 步骤               | 影像                                                                                   | 说明                                                                            |
| ------------------ | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| 登录页             | ![Web 登录页](/media/round13/web-desktop/flows/login/01-login-page.png)                | `/auth`；账号 + 密码表单（B2 之后的一次性 `login-notice` 在有原因时显示在顶部） |
| 登录成功 → 首页    | ![Web 首页](/media/round13/web-desktop/flows/login/02-home-after-login.png)            | 真实 OPAQUE + CAP + TOTP 通过后进入默认布局；侧边栏来自 `/auth/permissions`     |
| 数据页             | ![Web 数据页](/media/round13/web-desktop/flows/login/03-data-page.png)                 | 登录后的受保护页面（`v3-e2e-full` 真栈，`web/off`）                             |
| 登出后重登         | ![Web 重登后首页](/media/round13/web-desktop/flows/login/04-after-relogin.png)         | 登出 → 登录页 → 重登回首页（`v3-e2e-full` 真栈，`web/off`）                     |
| 短信 OTP 登录入口  | ![Web 短信登录 tab](/media/round13/web-desktop/flows/login/otp-sms-tab.png)            | 真实 `/auth` 切到「短信登录」tab（未提交验证码）；后续① 扩拍                    |
| 邮箱 OTP 登录入口  | ![Web 邮箱登录 tab](/media/round13/web-desktop/flows/login/otp-email-tab.png)          | 真实 `/auth` 切到「邮箱登录」tab（未提交验证码）；后续① 扩拍                    |
| 忘记密码弹窗       | ![Web 忘记密码弹窗](/media/round13/web-desktop/flows/login/forgot-password-dialog.png) | `/auth`「忘记密码？」→ 匿名 OTP → OPAQUE 重置入口（未发送验证码 / 未重置）      |
| 扫码登录 tab       | ![Web 扫码登录 tab](/media/round13/web-desktop/flows/qr-login/01-qr-tab-ready.png)     | 后续③：真实开启 `app.auth.qrcode=1` → tab + 真实二维码（ticket 不入日志）       |
| 本机桌面端登录入口 | ![Web 桌面端登录入口](/media/round13/web-desktop/flows/desktop-login/01-entry.png)     | 后续③：真实开启 `app.auth.deviceLogin=1` → 「使用本机桌面端登录」按钮           |
| 本机桌面端等待确认 | ![Web 桌面端登录等待态](/media/round13/web-desktop/flows/desktop-login/02-waiting.png) | 后续③：真实 create intent → 深链唤起 + matchCode / 倒计时等待                   |

> **登录入口说明**：前 3 张是后续① 的真实 `/auth` 入口截图（`source: real`，`round13-media-expansion-web`；QR 能力未启用，只有 账号 / 短信 / 邮箱 3 tab，`capture-log` 记 `qr-tab-absent`）。后续③ 用真实 Policy Center 开关临时启用 `app.auth.qrcode` / `app.auth.deviceLogin`，补齐扫码 tab、二维码、桌面端一键登录入口与等待态（`round13-media-final-web`，采后恢复原值），并采齐 `40050–40066` inline 错误态（见 [影像归档 · 后续③](/content/errors/evidence#web-final)）。OAuth 第三方登录按钮仅见入口，未采成功回调。`40104/40105/40106/40107/40108/40122/40128/40131–40137/40300/40400/40401/40609/40610/40667/42901/50000–50302/40000–40003/40099` 共 32 个 Web toast 码的**注入响应**代表截图见 [影像归档 · Web 扩覆盖](/content/errors/evidence#web-expansion)。

**QR / 设备一键登录错误态（后续③）**：

- **QR 登录发起端**：真实 `POST /auth/qr/status` 注入 40050 / 40051 / 40052 → 终端态「二维码已过期」+ 对应 inline 文案；40053–40057 在发起端只是退避重试（无可见错误态），Web UI 在确认页。
- **QR 确认页**：`/qr/confirm#t=<占位票>` 的 scan 注入 40050–40057 → 页内 error alert（8 码全部采）。
- **桌面端一键登录**：真实 create 后的 claim 注入 40060–40063 / 40109 → 页内 alert（40109 带退出会话出口）；40064–40066 自然产生于桌面端密钥登记 / 确认签名，Web 图为对真实 create 请求注入（已标 `injected-response`，不声称自然触发）。
- 逐码截图与采集注记见 [影像归档 · 后续③](/content/errors/evidence#web-final)。

**Desktop 壳**（真 Electron 45.8.2 + `apps/desktop/dist` + loopback 代理；`admin-desktop` 端类型）：

| 步骤            | 影像                                                                                              | 说明                                                                  |
| --------------- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| 壳内登录后首页  | ![Desktop 首页](/media/round13/web-desktop/flows/login/desktop-shell-home.png)                    | 壳内真实 UI 登录（CAP→OPAQUE→MFA→home）；`AT ct=admin-desktop`        |
| 壳内数据页      | ![Desktop 数据页](/media/round13/web-desktop/flows/login/desktop-shell-data.png)                  | `/system/user` 列表；loopback 改写 `x-client-type` 为 `admin-desktop` |
| 壳内登出 / 重登 | 见 `verification-artifacts/2026-12-21-round12/e2e/final/desktop/screenshots/05-after-relogin.png` | 既有真栈证据（含 demo 登录提示，未收进文档站）                        |

> Desktop 的 **Web 发起端**一键登录入口 / 等待态已由后续③采（见上）；Electron 壳内原生确认框、真 loopback 握手、深链实际唤起、托盘**未在真实影像中验证**（既有 `journey/device-login.spec.ts` 真 E2E 覆盖）；本页不声称其已通过。

### 后续⑤ 认证流程影像（WebAuthn / QR 跨端成功 / 邮箱 OTP）{#web-auth-flows}

来源：`round13-media-auth-web` / **`round13-media-auth2-web`**（`apps/e2e/tests/media/round13-media-auth.spec.ts`；default 栈 3001/4173；后续⑦在 `57c853cb` 重建 admin 上重跑）；**全链路无响应注入，`source: real`**。逐图、脱敏与未采见 [影像归档 · 后续⑤](/content/errors/evidence#web-auth)。

#### WebAuthn（CDP 虚拟认证器，非硬件密钥）

无 MFA 新用户登录落 `/mfa-required` → 选 WebAuthn → 真实 reauth → 绑定弹窗 → `register/options` → 虚拟认证器 `create` → `register/verify` 20000（PG `sys_user_mfa` 启用凭据，`credentialId` 与认证器一致）→ 登出重登 `/mfa-verified` → `authenticate/options`（`allowCredentials` 只含已注册凭据）→ 虚拟认证器 `get` → `authenticate/verify` 20000 → 首页。DB `counter` / `last_used_at` / 认证器 `signCount` 均实测递增；测试用户 finally 删除。

| 步骤                   | 影像                                                                                                       |
| ---------------------- | ---------------------------------------------------------------------------------------------------------- |
| `/mfa-required` 选型   | [01-mfa-required-method](/media/round13/web-desktop/flows/webauthn/01-mfa-required-method.png)             |
| 首次绑定弹窗           | [02-enroll-dialog](/media/round13/web-desktop/flows/webauthn/02-enroll-dialog.png)                         |
| 注册成功               | [03-enroll-success](/media/round13/web-desktop/flows/webauthn/03-enroll-success.png)                       |
| `/mfa-verified` 验证页 | [04-mfa-verified-webauthn](/media/round13/web-desktop/flows/webauthn/04-mfa-verified-webauthn.png)         |
| 验证成功 → 首页        | [05-home-after-webauthn-login](/media/round13/web-desktop/flows/webauthn/05-home-after-webauthn-login.png) |

#### QR 跨端成功登录（发起端 Web + 第二设备上下文的已登录 Web 确认端；非 miniapp 扫码）

真实开 `app.auth.qrcode=1`（ADMIN_CRITICAL + TOTP step-up，finally 恢复原值）→ 发起端 Web 真实 `POST /auth/qr/ticket` 拿一次性票（**票原文不入日志/截图**）→ 第二设备上下文的已登录 root Web 会话打开 `/qr/confirm#t=<真实票>` → 真实 `scan` → 点「确认登录」→ 真实 `confirm` 20000 → 发起端真实轮询 `APPROVED`（展示「已确认：{account}」+「进入管理后台」；**控制器不自动登录**）→ 显式点「进入管理后台」→ 真实 `exchange` 20000 → 新设备仍要求 MFA（真实 40115 → `/mfa-verified` → TOTP）→ 首页。确认端是**第二个浏览器上下文**（设备身份独立），不是 miniapp 扫码。

| 步骤                       | 影像                                                                                                 |
| -------------------------- | ---------------------------------------------------------------------------------------------------- |
| 发起端等待确认             | [02-initiator-qr-pending](/media/round13/web-desktop/flows/qr-login/02-initiator-qr-pending.png)     |
| 确认页（真实票 scan）      | [03-confirm-page](/media/round13/web-desktop/flows/qr-login/03-confirm-page.png)                     |
| 确认成功                   | [04-confirm-approved](/media/round13/web-desktop/flows/qr-login/04-confirm-approved.png)             |
| 发起端已确认（不自动登录） | [05-initiator-approved](/media/round13/web-desktop/flows/qr-login/05-initiator-approved.png)         |
| 发起端 MFA                 | [06-initiator-mfa-verified](/media/round13/web-desktop/flows/qr-login/06-initiator-mfa-verified.png) |
| 发起端登录后首页           | [07-initiator-home](/media/round13/web-desktop/flows/qr-login/07-initiator-home.png)                 |

#### 邮箱 OTP 登录（真实测试账号 + 测试库 Redis 读码；不发真实邮件）

新建 admin 测试账号 → 真实协议登录并绑 TOTP → 真实身份绑定 API（`POST /system/user/identity/check|bind/emailAddress/login`）绑定邮箱登录 identity → `/auth` 邮箱 tab → 真实 `POST /auth/otp/send` 20000 → 从测试库 Redis 读 6 位真实验证码 → 真实 `POST /auth/otp/verify` 20000 → `/mfa-verified`（真实 TOTP）→ 首页。邮箱为 `@example.test` 保留域，后端 `EMAIL_HOST=127.0.0.1` / `EMAIL_PORT=1`（本地不可达端口，不外发）；验证码不入日志 / 截图；测试账号 finally 删除。

| 步骤                        | 影像                                                                                              |
| --------------------------- | ------------------------------------------------------------------------------------------------- |
| 邮箱 OTP 已发送（码框为空） | [01-email-code-sent](/media/round13/web-desktop/flows/otp-login/01-email-code-sent.png)           |
| `/mfa-verified`             | [02-mfa-verified](/media/round13/web-desktop/flows/otp-login/02-mfa-verified.png)                 |
| 登录后首页                  | [03-home-after-otp-login](/media/round13/web-desktop/flows/otp-login/03-home-after-otp-login.png) |

- 采集口径：WebAuthn 的 options/verify 与 PG 落库真实，认证器为 Chrome CDP 虚拟认证器；OTP 验证码从测试库 Redis 读入内存，截图与 capture-log 不含码；`app.auth.qrcode` 真实 PATCH 开启并在 finally 恢复（确认端登录可能使根协议客户端会话失效，实测用新 root 会话兜底恢复成功）。
- 未采（如实）：OAuth 成功回调（需真实外部 provider 账号与可达回调）、OTP 自动注册（app realm 新用户，需 `newUserSignup=1` 的 miniapp/mobile 入口）、Desktop loopback 真握手 / Electron 原生确认框 —— 见 [未采集清单](/content/errors/evidence#gaps)。**忘记密码 → OPAQUE 重置**已由后续⑦补齐（见下）。

### 后续⑦ 忘记密码完整重置 + F5 去 stub 真实 socket 重采 {#web-auth2-flows}

来源：`round13-media-auth2-web`（`round13-media-auth.spec.ts` 的独立匿名「忘记密码完整重置」用例 + 邮箱 OTP 登录回归）、`round13-media-final2-web`（`round13-media-final.spec.ts` 会话终态 5 码去 stub 重采），default 栈 3001/4173、admin 于 05:39 用 HEAD `415ec00a`（含 `57c853cb` F5/F6）重建。逐图见 [影像归档 · 后续⑦](/content/errors/evidence#web-auth2)。

#### 忘记密码完整重置（匿名 → 邮箱 OTP → OPAQUE 新口令 → 新口令登录）

不再走「OTP 登录后 hover 页头登出」：忘记密码本来就是匿名入口，用例在独立匿名上下文直接打开 `/auth` → 「忘记密码？」（旧脚本受阻的 OTP 登录与忘记密码已拆成两条用例；`logoutViaUI` 另加 hover 重试与清本地会话兜底）。测试账号在协议层用真实 API 建号、绑 TOTP、绑定邮箱登录 identity（`@example.test` 保留域）→ 填邮箱 → **等满 60s OTP 冷却**（`OtpAbuseService` 按 type+identifier 计、不分 purpose；未绕过限流）→ 真实 `POST /auth/opaque/user/password/forget/send` 20000 → 从测试库 Redis 读 6 位码（不入日志 / 截图）→ 填新口令两框（截图时验证码框为空、口令框圆点遮罩）→ 填真码提交 → 真实 `forget/start` 20000（OTP 验码 + OPAQUE registration start）→ `forget/finish` 20000（新 OPAQUE 凭据落库）→ 弹窗关闭回登录页 → 用**新口令**登录 → 真实 `/mfa-verified` → 真实 TOTP → 首页。后端 `EMAIL_HOST=127.0.0.1` / `EMAIL_PORT=1`（本地不可达端口，不发真实邮件）；测试账号 finally 硬删；未单独断言旧口令失败。

| 步骤                                  | 影像                                                                                                            |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| 匿名入口：忘记密码弹窗                | [01-entry-dialog](/media/round13/web-desktop/flows/forgot-password/01-entry-dialog.png)                         |
| 填邮箱 → 真实发码成功 + 60s 倒计时    | [02-code-sent](/media/round13/web-desktop/flows/forgot-password/02-code-sent.png)                               |
| 新口令两框（验证码框留空）            | [03-new-password-filled](/media/round13/web-desktop/flows/forgot-password/03-new-password-filled.png)           |
| OPAQUE `forget/start` + `finish` 成功 | [04-reset-success](/media/round13/web-desktop/flows/forgot-password/04-reset-success.png)                       |
| 新口令登录（password 类型遮罩）       | [05-login-new-password](/media/round13/web-desktop/flows/forgot-password/05-login-new-password.png)             |
| `/mfa-verified`（真实 TOTP）          | [06-mfa-verified-after-reset](/media/round13/web-desktop/flows/forgot-password/06-mfa-verified-after-reset.png) |
| TOTP 通过 → 首页                      | [07-home-after-new-password](/media/round13/web-desktop/flows/forgot-password/07-home-after-new-password.png)   |

#### F5 去 stub 重采：真实 socket.io 下 `FORCE_QUIT` 不覆盖 40109 / 40121 原因 banner

`round13-media-final.spec.ts` 会话终态用例去掉 `addInitScript` 覆盖 `WebSocket` 与 `/socket/**` 阻断；登录后等真实 socket.io 连接（`[Socket] Connected`）→ 已登录会话导航 `/system/user` → `POST /system/user/list` 注入 canonical `40109 / 40121 / 40123 / 40124 / 40127`。`40109` / `40121` 的 **真实 socket 收到 `force:quit` 帧（`strategy: FORCE_IMMEDIATE_SIGNOUT`）**后，登录页 banner 仍是「已结束本设备旧会话，请重新登录。」/「登录端与会话不匹配，请使用正确的客户端重新登录。」（未被「已被强制下线」覆盖）；`40123/40124/40127`（revoke=false）无 `force:quit`，文案不变。`capture-log-web-final-session-end.json` 记录 URL / banner 文案 / `socket.connected=true` / `force:quit` 帧与 strategy。5 张 `errors/*-login-notice.png` 已刷新（`source` 仍为 `injected-response`：错误码是 canonical 注入，socket 通道真实）。

### 后续⑧ v3-only 真端复验 + 缺失错误码证据 {#web-v3-flows}

**真端复验**（HEAD `452f51b5a`，admin/server stage 重建）：`stack-setup` → `auth-setup`（真实 CAP + MFA UI）→ `smoke/home` 通过；auth-setup trace 41 个 `/api/*`：17 个 `X-Sign-Version: 3`（12 个 `v3.pk1-…` v3-pre + 5 个 `v3.sk1-…` 会话）、0 个非 3 / v2 信封，`/system/user/lock/read` 响应 `X-Response-Sign: v3.…`。`round14-v3-web` 重新采集 v3 登录 / MFA / 首页 3 张（`source: real`；`capture-log-v3-login.json` 逐请求记录）：登录 / MFA-pending 用 `pk1-` v3-pre，MFA 后 sk1 登记并切 `sk1-` v3，`X-Response-Sign-Version: 3` 随请求发送。`risk/cap` 40116 重武装、`risk/sensitive-verify` 40119（S1/S2）、`risk/auth-matrix` M1–M4/M6 同步通过。**F-V3-1 复验**（`ee441cac1`）：删 Redis `sessionKeys` → 40125 `no_session_key` → `reconcile`（status）→ 重新 challenge+register → 重放 20000（无 toast / 无登出）。

| 步骤                              | 影像                                                                                   |
| --------------------------------- | -------------------------------------------------------------------------------------- |
| v3 登录页                         | ![v3 登录页](/media/round13/web-desktop/flows/login-v3/01-login-page.png)              |
| v3 `/mfa-verified`（MFA-pending） | ![v3 MFA](/media/round13/web-desktop/flows/login-v3/02-mfa-verified.png)               |
| v3 TOTP 后首页（sk1 已登记）      | ![v3 首页](/media/round13/web-desktop/flows/login-v3/03-home-after-login.png)          |
| v3 40125 自愈后（F-V3-1 已修）    | ![v3 40125 自愈后](/media/round13/web-desktop/flows/login-v3/06-40125-self-healed.png) |
| 40128 真实 challenge_invalid      | ![40128 真实](/media/round13/web-desktop/errors/40128-challenge-invalid-real.png)      |

**真实错误码**（API 级 `probe-v3-errors.ts` 35 场景全匹配 + 浏览器真实触发；逐条见 [影像归档 · 后续⑧](/content/errors/evidence#web-v3)）：`40112`（缺 / 2 / 未知版本头）、`40113`（越窗）、`40126`（签名 / 信封 / kid / nonce / 重放 / preauth）、`40127`（真实 `key_state_revoked` → `/auth` banner 真图）、`40128`（真实 `challenge_invalid` → toast 真图；probe 另有 `pop_invalid`）、`40099`（真实 v3 响应篡改 / 缺头 → toast 真图）、`40111`（伪造 CAP cookie）、`42900`（第 5 次 device/initial）、`40101` / `40120`（refresh 自愈）、`40125`（`preauth_key_required` 重登记 pk1 自愈；`no_session_key` 经 F-V3-1 修复（ee441cac1）reconcile → 重新登记 → 重放 20000，无 toast）；`40129` reserved 不产生（`X-Sign-Version: 2` → 40112）。

## miniapp {#miniapp}

`v3-e2e-full` 真栈的 **WeChat DevTools + 真后端**（`miniapp-v3-e2e.mjs`，OPAQUE 密码 → CAP 自动求解 → MFA → home）：

| 步骤                   | 影像                                                                              | 说明                                                                              |
| ---------------------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| 登录页                 | ![miniapp 登录页](/media/round13/miniapp/flows/login/01-login.png)                | `pages/login/index`：验证码登录 / 密码登录切换；能力探测 ready 后显示             |
| MFA 步骤               | ![miniapp MFA](/media/round13/miniapp/flows/login/02-mfa-step.png)                | `pages/mfa/index`：TOTP / 备用码；真实输入 TOTP 后进入首页                        |
| 首页                   | ![miniapp 首页](/media/round13/miniapp/flows/login/03-home.png)                   | 登录成功，侧栏 / 首页就绪                                                         |
| 签名恢复页（内联 MFA） | ![miniapp 恢复页](/media/round13/miniapp/flows/login/04-sign-recovery-mfa.png)    | 旧钥丢失 → `pages/sign-recovery/index` → 内联 MFA 重置（`v3-e2e-full` R2-B：3/3） |
| 恢复完成               | ![miniapp 恢复完成](/media/round13/miniapp/flows/login/05-sign-recovery-done.png) | 重置后重新握手（challenge→initial→aes-key）                                       |

- 证据来源：`verification-artifacts/2026-12-21-round12/e2e/final/miniapp/`（`miniapp-v3-e2e.mjs` / `miniapp-v3-resume.mjs`，真 DevTools + appservice CDP 网络）。
- **B2 之后的设备封禁 / 锁定 / 登录页原因 banner**：见 [设备禁用 / 锁定流程 · miniapp](/content/flows/device-banned#miniapp) 与 [40102 原因](/content/flows/auth-interactions#session-end)。
- 未验：微信 legacy 登录、OAuth、QR 确认、WebAuthn（miniapp 不适用）等不在本页影像范围。
- 后续① 真实采集：`40118` 账号锁定页、`40119` step-up 页、`40115` MFA 再验证落点（见 [关键交互](/content/flows/auth-interactions)）。

## mobile {#mobile}

`v3-e2e-full` 真栈的 **Android AVD（Pixel 7 / API 35）+ 真 APK + 真后端**（`mobile-v3-e2e.mjs`，adb 触摸 + WebView CDP）：

| 步骤     | 影像                                                                             | 说明                                                                           |
| -------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| 登录页   | ![mobile 登录页](/media/round13/mobile/flows/login/01-login-page.png)            | `/login`：手机验证码 / 邮箱验证码 / 密码；用户输入已脱敏（测试占位号码已遮盖） |
| MFA 步骤 | ![mobile MFA](/media/round13/mobile/flows/login/02-mfa-step.png)                 | 登录页 MFA 步骤：TOTP / 备用码；真实 TOTP 后 `#/home`                          |
| 首页     | ![mobile 首页](/media/round13/mobile/flows/login/03-home-after-login.png)        | 登录成功（`#/home`）                                                           |
| 个人资料 | ![mobile 资料页](/media/round13/mobile/flows/login/04-profile-loaded.png)        | 登录态读取 `/system/user/me/profile`（v3 sk1）                                 |
| 签名恢复 | ![mobile 恢复页](/media/round13/mobile/flows/login/05-sign-recovery-attempt.png) | `/sign-recovery`：旧钥丢失 → 重置 → 重新握手                                   |
| 恢复完成 | ![mobile 恢复完成](/media/round13/mobile/flows/login/06-sign-recovery-done.png)  | 重置成功并回首页 / 资料页                                                      |

- 证据来源：`verification-artifacts/2026-12-21-round12/e2e/final/mobile/`（`mobile-v3-e2e.mjs`，6/6 steps）。
- **B2 之后的设备封禁 / 锁定 / 登录页原因 banner**：见 [设备禁用 / 锁定流程 · mobile](/content/flows/device-banned#mobile) 与 [40102 原因](/content/flows/auth-interactions#session-end)。
- 后续① 真实采集：`40118` 账号锁定页、`40115` MFA 再验证落点（`login?step=mfa`）；`40119` 无真实 UI 入口，未采（见 [关键交互](/content/flows/auth-interactions)）。

## 分支 → 错误码对照

| 分支                             | 错误码                                                    | 三套端表现（默认）                                                               |
| -------------------------------- | --------------------------------------------------------- | -------------------------------------------------------------------------------- |
| 口令错误                         | `40103`                                                   | Web toast（[截图](/content/errors/evidence#web)）；native 登录页 inline          |
| 账号禁用 / 注册关闭 / realm 冲突 | `40104` / `40108` / `40137`                               | Web toast；native inline                                                         |
| OAuth 失败                       | `40107`                                                   | 仅 Web 登录页提示                                                                |
| CAP 触发 / 失效                  | `40116` / `40111` / `40117`                               | Web 弹窗 / `/not-allowed?type=capjsTokenInvalid` / 回退 CAP；native 静默自动求解 |
| MFA                              | `40114` / `40115` / `40118`                               | MFA 页 / 页内重试 / 锁定页                                                       |
| 登录意图（QR / 设备）            | `40050–40066`                                             | QR 发起端 / 确认页、设备一键登录页内 inline；`40109` 另有退出会话出口            |
| 会话终态                         | `40102` + `revokeReason`；`40109/40121/40123/40124/40127` | 登录页 banner；`deviceBanned` → 设备页；`rotate` / `rotation_in_progress` 不展示 |
| 设备封禁 / 锁定                  | `40607` / `40606`                                         | 设备页（见 [设备禁用流程](/content/flows/device-banned)）                        |
| 请求参数 / 服务端                | `40000–40003` / `5xx`                                     | Web toast；native inline                                                         |

完整 90 码见 [错误码 × 三套端矩阵](/content/errors/matrix)；证据与未采集见 [错误码影像归档](/content/errors/evidence)。

## 相关

[流程总览](/content/flows/) ｜ [设备禁用 / 锁定流程](/content/flows/device-banned) ｜ [40102 / 40117 / 40119 关键交互](/content/flows/auth-interactions) ｜ [错误码总览](/content/errors/) ｜ [错误码影像归档](/content/errors/evidence) ｜ [OPAQUE 认证](/content/shared/opaque)
