---
docType: error-code
owner: auth
sizeException: 'true'
sizeReason: '三套端影像归档：167 项 / 76 码 + 未采集清单'
---

# 错误码影像归档

> **定位**：三套端（Web+Desktop / miniapp / mobile）的**认证流程 + 错误码效果**真实影像入口：哪张图对应哪个码 / 流程、行为是什么、哪些没采到及原因。
> **读者**：前端 / 后端 / 测试 / 评审。
> **权威边界**：行为以 [90 码 × 三套端矩阵](/content/errors/matrix) 为准；本页只放证据与说明。**未采集 ≠ 已通过**——缺的列在 [未采集清单](#gaps)，不伪造 UI。
> **机器索引**：`/media/round13/index.json`（schema `round13-evidence-v1`：`code / surface / behavior / files / sha256 / status / sourceRun`）；用 `apps/e2e/scripts/round13-media/build-media-index.ts` 生成与校验。

## 覆盖速览 {#coverage}

| 端          | 已采证据（要点）                                                                                                                                                                                                                                                                                                                                                            | 已采错误码                                                                                                             |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Web+Desktop | 登录 / 首页 / 数据页 / 重登；设备封禁 4 步 + 锁定 3 步；32 toast 注入 + 5 not-allowed 触发链；`40114` `40115`；登录入口 3 张；QR / 设备一键登录 15 码 inline；会话终态 5 码 banner（真实 socket 重采）；`40605` 自愈失败；WebAuthn / QR 跨端成功 / 邮箱 OTP；忘记密码完整重置 7 张；后续⑧ v3 登录 / MFA 重采 + 40112–40128 / 40099 / 40101 / 40120 / 40111 / 42900 真实证据 | 76 码（详见 [扩覆盖](#web-expansion)、[后续③](#web-final)、[后续⑤](#web-auth)、[后续⑦](#web-auth2)、[后续⑧](#web-v3)） |
| miniapp     | 登录 / MFA / 首页 / 签名恢复；设备封禁 / 锁定；`40102` banner；`40118` / `40115` / `40119`                                                                                                                                                                                                                                                                                  | `40102` `40115` `40118` `40119` `40606` `40607`                                                                        |
| mobile      | 登录 / MFA / 首页 / 资料 / 签名恢复；设备封禁 / 锁定；`40102` banner；`40118` / `40115`                                                                                                                                                                                                                                                                                     | `40102` `40115` `40118` `40606` `40607`                                                                                |

> 影像合计 **167 项 / 76 个码**（Web+Desktop 135 / miniapp 16 / mobile 16）；`source`（按 item）：`real` 98 / `injected-response` 62 / `page-render` 4 / `real-tampered` 3。68 个有 UI 生产码**全部已采**（`uiRequiredNotCaptured` 为空；其中 21 个由后续③补采）；仅变体有 UI 的 `40117` / `40119` 已采；`drill-only` 10 码不伪造 UI。后续⑤新增 14 项、后续⑦新增 7 项均为 `real`；后续⑧新增 21 项（18 `real` / 3 `real-tampered`），新覆盖 40112 / 40113 / 40125 / 40126 / 40101 / 40120（→ 76 码）。

设备封禁 / 锁定的三套端逐图见 [设备禁用 / 锁定流程](/content/flows/device-banned)；本页其余章节只列错误码与认证流程影像。

**来源 run**（`index.json.sourceRun`，逐项见索引）：`round13-media-web`、`recapture-web`、`final-web`、`auth-web` / `auth2-web`、`final2-web`、`round14-v3-web`（后续⑧）、`round13-media-miniapp` / `round13-media-mobile`（及 `-recapture-*`）、`round12-v3-full`。

## Web+Desktop

### 登录认证流程 {#web}

| 步骤             | 影像                                                                               | 行为 / 来源                                                         |
| ---------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| 登录页           | ![Web 登录页](/media/round13/web-desktop/flows/login/01-login-page.png)            | `/auth`：账号 + 密码表单；真实 OPAQUE 登录                          |
| 登录成功 → 首页  | ![Web 首页](/media/round13/web-desktop/flows/login/02-home-after-login.png)        | CAP + TOTP 通过 → 默认布局；侧边栏来自 `/auth/permissions`          |
| 数据页           | ![Web 数据页](/media/round13/web-desktop/flows/login/03-data-page.png)             | 登录后受保护页面（`v3-e2e-full` 真栈，`web/off`）                   |
| 登出后重登       | ![Web 重登后首页](/media/round13/web-desktop/flows/login/04-after-relogin.png)     | 登出 → 登录页 → 重登回首页（`v3-e2e-full`，`web/off`）              |
| Desktop 壳首页   | ![Desktop 壳首页](/media/round13/web-desktop/flows/login/desktop-shell-home.png)   | 真 Electron 内 UI 登录（`AT ct=admin-desktop`，`v3-e2e-full`）      |
| Desktop 壳数据页 | ![Desktop 壳数据页](/media/round13/web-desktop/flows/login/desktop-shell-data.png) | 壳内 `/system/user`；loopback 改写 `x-client-type`（`v3-e2e-full`） |

### 设备封禁 40607 / 设备锁定 40606

三套端设备页的逐步影像与行为（封禁 4 步：封禁页 / 退出后登录页 banner / 重登仍被挡 / 解禁恢复；锁定 3 步：锁定页 / 重新检测仍锁 / 解锁恢复）统一在 [设备禁用 / 锁定流程](/content/flows/device-banned)，本页不重复列图；`40605` 自愈失败见 [后续③](#web-final)，`40102 + deviceBanned` 落设备页与其它原因见 [关键交互](/content/flows/auth-interactions#session-end)。

### 错误码 / 交互

| 码 / 场景                                       | 影像                                                                                                  | 行为（真实采集）                                                                                                     |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `40103` 口令错                                  | ![Web 40103](/media/round13/web-desktop/errors/40103-wrong-password.png)                              | 登录页 toast（服务端 `msg`）；随后正确口令可继续登录                                                                 |
| `40102` + `revokeReason=updatePass`             | ![Web 40102 updatePass banner](/media/round13/web-desktop/errors/40102-revoked-updatePass-banner.png) | 无 socket 端：改密后下一次请求 → 40101 → refresh 40102 + meta → 登录页一次性 banner                                  |
| `40118` 账号锁定                                | ![Web 40118 /lock](/media/round13/web-desktop/errors/40118-account-locked-lock-page.png)              | 本机 `sys_user_device.locked=true` + 清锁屏缓存 → 真实 LockGuard 40118 → 复用 `/lock` + `AccountLockBanner`          |
| `40119` step-up                                 | ![Web 40119 VerifyAuth](/media/round13/web-desktop/errors/40119-step-up-verify-dialog.png)            | 设备管理页锁定设备 → 40119 → `VerifyAuth` 弹窗（TOTP）→ 带 ticket 重放 20000                                         |
| `40116` CAP 交互弹窗                            | ![Web 40116 CAP 弹窗](/media/round13/web-desktop/errors/40116-cap-interaction-modal.png)              | 清风险 / CAP 缓存后导航 → 40116 → `cap-widget` 弹窗 → 求解 → 同一请求重放 20000                                      |
| `40117` CAP 刷新失败回退                        | ![Web 40117 回退 CAP 弹窗](/media/round13/web-desktop/errors/40117-cap-refresh-fallback.png)          | 低风险设备清 CAP 凭据 → 真实 40117 → 阻断 `/security/cap/**` 使无感刷新失败 → 回退交互 `cap-widget` → 求解重放 20000 |
| `42900` → `/not-allowed?type=tooManyRequests`   | ![not-allowed tooManyRequests](/media/round13/web-desktop/errors/not-allowed-tooManyRequests.png)     | **页面渲染**（合法 `?type=` 直达）；文案 key 已补齐                                                                  |
| `40111` → `/not-allowed?type=capjsTokenInvalid` | ![not-allowed capjsTokenInvalid](/media/round13/web-desktop/errors/not-allowed-capjsTokenInvalid.png) | **页面渲染**（同上）；触发链见单测 / API spec                                                                        |
| `/not-allowed?type=riskTooHigh`                 | ![not-allowed riskTooHigh](/media/round13/web-desktop/errors/not-allowed-riskTooHigh.png)             | **页面渲染**（补齐文案 key）；集中表暂无默认码映射到此 type（`40666` 是 log-only reserved），仅采页面                |
| `40604` → `/not-allowed?type=userAgent`         | ![not-allowed userAgent](/media/round13/web-desktop/errors/not-allowed-userAgent.png)                 | **页面渲染**（同上）                                                                                                 |

> `/not-allowed` 4 张图是页面渲染证据（合法受控 type 直达），**不冒充**「服务端 forbidden → notAllowedType」触发链；其中 `riskTooHigh` 集中表暂无默认码映射，仅采补齐后的页面渲染。映射由 `@walnut/error-presentation` 单测 + 既有 `guard-matrix` E2E 覆盖。触发链未单独录像。

### 后续① 扩覆盖：toast 注入 / not-allowed 触发链 / MFA 路由 / 登录入口 {#web-expansion}

> 来源 run：`round13-media-expansion-web`（`apps/e2e/tests/media/round13-media-expansion.spec.ts`；default 栈 3001/4173 + 当前 admin 构建）。`index.json` 每项新增 `source`：`real`（真实触发）/ `injected-response`（仅注入响应壳，链路真实）/ `page-render`（页面直达）。

#### A. 32 个 Web toast 类码（`source: injected-response`）

- **机制**：`page.route` 只把真实 `POST /api/system/user/list` 的响应替换为 canonical 错误壳 `{data:null,code,msg,requestId}`（`msg` 取服务端 `zh_CN/response.json`）；随后完全走应用自己的 `request → @walnut/error-presentation → 全局 WMessage toast`。**不是 mock 页面 / 不是测试替身**。
- **覆盖（32）**：`40000–40003`、`40099`、`40104–40108`、`40122`、`40128`、`40131–40137`、`40300`、`40400`、`40401`、`40609`、`40610`、`40667`、`42901`、`50000–50002`、`50300–50302`。每码一张 `web-desktop/errors/toast-<code>.png`，`capture-log` 记录每码的实际 toast 文案（= canonical `msg`）。
- 代表（其余 29 张按同法采集，见索引）：

  | `40000` 请求参数错误                                              | `40105` 无访问权限                                                | `50000` 服务器内部错误                                            |
  | ----------------------------------------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------- |
  | ![toast 40000](/media/round13/web-desktop/errors/toast-40000.png) | ![toast 40105](/media/round13/web-desktop/errors/toast-40105.png) | ![toast 50000](/media/round13/web-desktop/errors/toast-50000.png) |

#### B. not-allowed 触发链（`source: injected-response`，5 个）

同一真实列表请求注入对应错误码 → 应用自己的 `onForbidden → notAllowedType` → `/not-allowed?type=`（截图 URL 已在 `capture-log` 记录）；与上方 4 张「页面渲染直达」互补：

| 码      | `/not-allowed?type=` | 影像                                                                                                 |
| ------- | -------------------- | ---------------------------------------------------------------------------------------------------- |
| `40601` | `os`                 | ![not-allowed os 触发链](/media/round13/web-desktop/errors/not-allowed-chain-os.png)                 |
| `40602` | `browser`            | ![not-allowed browser 触发链](/media/round13/web-desktop/errors/not-allowed-chain-browser.png)       |
| `40603` | `ip`                 | ![not-allowed ip 触发链](/media/round13/web-desktop/errors/not-allowed-chain-ip.png)                 |
| `40604` | `userAgent`          | ![not-allowed userAgent 触发链](/media/round13/web-desktop/errors/not-allowed-chain-userAgent.png)   |
| `40608` | `notAllowed`         | ![not-allowed notAllowed 触发链](/media/round13/web-desktop/errors/not-allowed-chain-notAllowed.png) |

#### C. MFA 路由页（`source: real`，2 个）

| 码      | 真实触发                                                                                                                         | 影像                                                                                       |
| ------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `40114` | 无 MFA 绑定用户 OPAQUE 登录 → `GET /system/user/me/profile` 真实 `40114` → `onMfaRequired` → `/mfa-required`（启用双因素认证页） | ![Web 40114 /mfa-required](/media/round13/web-desktop/errors/mfa-required-setup-page.png)  |
| `40115` | root 登录后清除 `AUTH:MFA:VERIFIED` 缓存 → 下一次受保护请求真实 `40115` → `/mfa-verified`                                        | ![Web 40115 /mfa-verified](/media/round13/web-desktop/errors/40115-mfa-verified-route.png) |

#### D. 登录入口（`source: real`，3 张；未提交验证码）

| 入口                    | 影像                                                                                   | 说明                                                          |
| ----------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| 短信 OTP（登录 / 注册） | ![Web 短信登录 tab](/media/round13/web-desktop/flows/login/otp-sms-tab.png)            | 真实 `/auth` 切 tab；手机号 + 验证码 + 协议勾选；未发送验证码 |
| 邮箱 OTP                | ![Web 邮箱登录 tab](/media/round13/web-desktop/flows/login/otp-email-tab.png)          | 真实 `/auth` 切 tab；未发送验证码                             |
| 忘记密码弹窗            | ![Web 忘记密码弹窗](/media/round13/web-desktop/flows/login/forgot-password-dialog.png) | `/auth`「忘记密码？」→ 匿名 OTP → OPAQUE 重置入口；未发起重置 |

> 后续① 采集时 default 栈 `/auth/capabilities` 未启用 QR 能力（登录页只有 账号登录 / 短信登录 / 邮箱登录 3 tab，`capture-log` 记录 `qr-tab-absent`）；后续③ 已通过真实 Policy Center 开关临时启用并补齐 QR / 设备一键登录错误态（见 [后续③](#web-final)）。

### 后续③：剩余 21 个 UI 码（QR / 设备一键登录 · 会话终态 · 40605）{#web-final}

> 来源 run：`round13-media-final-web`（`apps/e2e/tests/media/round13-media-final.spec.ts`；default 栈 3001/4173 + 当前 admin 构建）。28 个新 item：`real` 3（真实开启能力后的入口 / 等待态）+ `injected-response` 25（只替换真实请求的响应壳，msg 取服务端 `zh_CN/response.json`；request → error-presentation → 页面状态机 / 路由全是应用自身）。原始记录：`media/artifacts/capture-log-web-final-*.json`。

#### A. 扫码登录：真实开启 `app.auth.qrcode=1`

- **开启**：root 协议客户端真实 `PATCH /system/policy-center/app-settings`（ADMIN_CRITICAL + TOTP step-up）把 `app.auth.qrcode` 从默认 0 临时改 1 → `/auth/capabilities` 的 `channels.qr.enabled=true` → 登录页出现「扫码登录」tab；采后恢复原值。
- **真实票**：切 tab 后应用真实 `POST /auth/qr/ticket` 并渲染二维码（一次性 ticket，不入日志 / 文档）。该图采集于 v2/v3 双模式期：首访该请求先被 `40129 v3_disabled` 拒绝、客户端回退 v2 成功（`capture-log` 记首个响应 40129）；现行 v3-only 已无 `40129` / v2 回退，`/auth/qr/ticket` 走 v3 签名直达（见 [后续⑧](#web-v3)）。
- **发起端错误态**：只对真实 `POST /auth/qr/status` 注入 canonical 错误壳；控制器把 40050 / 40051 / 40052 映射为终端态 + inline 文案。40053–40057 在发起端只是退避重试、**无可见错误态**，Web UI 在确认页。

| 场景                      | 影像                                                                                      | 说明                                         |
| ------------------------- | ----------------------------------------------------------------------------------------- | -------------------------------------------- |
| QR 登录 tab（真票）       | ![Web QR 登录 tab](/media/round13/web-desktop/flows/qr-login/01-qr-tab-ready.png)         | `real`：二维码 + 匹配码 + 倒计时             |
| `40050` → inline 无效     | ![Web 40050 QR 登录](/media/round13/web-desktop/errors/40050-qr-login-invalid.png)        | 终端态「二维码已过期」+ `二维码无效，请刷新` |
| `40051` → 终端态          | ![Web 40051 QR 登录](/media/round13/web-desktop/errors/40051-qr-login-expired.png)        | `二维码已过期`（该码不额外展示 errorKey）    |
| `40052` → inline 状态冲突 | ![Web 40052 QR 登录](/media/round13/web-desktop/errors/40052-qr-login-state-conflict.png) | 终端态 + `二维码状态已变化，请刷新`          |

#### B. QR 确认页（Web 已登录）：`40050–40057` 共 8 码 error alert

已登录会话直达 `/qr/confirm#t=<占位票>` → 真实 `POST /auth/qr/scan` 注入 canonical 40050–40057 → 确认页 `n-alert type=error`（`qr.confirm.*` i18n）；ticket 只在 fragment，截图中无真实票据。全部 `source: injected-response`，8/8 成功（`capture-log-final-qr-confirm.json`）。

| 码      | 确认页 alert 文案                    | 影像                                                                                      |
| ------- | ------------------------------------ | ----------------------------------------------------------------------------------------- |
| `40050` | 票据无效或已过期，请重新扫码         | ![QR 确认 40050](/media/round13/web-desktop/errors/40050-qr-confirm-invalid.png)          |
| `40051` | 票据已过期，请重新扫码               | ![QR 确认 40051](/media/round13/web-desktop/errors/40051-qr-confirm-expired.png)          |
| `40052` | 票据状态已变化，请重新扫码           | ![QR 确认 40052](/media/round13/web-desktop/errors/40052-qr-confirm-state-conflict.png)   |
| `40053` | 票据状态已变化，请重新扫码           | ![QR 确认 40053](/media/round13/web-desktop/errors/40053-qr-confirm-already-scanned.png)  |
| `40054` | 当前账号与扫码账号不一致，请重新扫码 | ![QR 确认 40054](/media/round13/web-desktop/errors/40054-qr-confirm-scanner-mismatch.png) |
| `40055` | 票据无效或已过期，请重新扫码         | ![QR 确认 40055](/media/round13/web-desktop/errors/40055-qr-confirm-exchange-invalid.png) |
| `40056` | 票据无效或已过期，请重新扫码         | ![QR 确认 40056](/media/round13/web-desktop/errors/40056-qr-confirm-device-mismatch.png)  |
| `40057` | 操作过于频繁，请稍后再试             | ![QR 确认 40057](/media/round13/web-desktop/errors/40057-qr-confirm-rate-limited.png)     |

#### C. 本机桌面端一键登录：真实开启 `app.auth.deviceLogin=1`

- **入口 / 等待态（`real`）**：同一 Policy Center PATCH 临时开启 `app.auth.deviceLogin=1` → `/auth` 出现「使用本机桌面端登录」按钮；点击后真实 `POST /auth/device/intent` 成功（该图采集于 v2/v3 双模式期，首访 40129 → v2 回退；现行 v3-only 无此回退，见 [后续⑧](#web-v3)）→ 页面进入等待确认（matchCode / 倒计时 / 深链 `walnut-admin://` 由浏览器尝试唤起）。
- **`40060–40063` + `40109`（claim 终态）**：真实 create 成功后的真实 `POST /auth/device/intent/claim` 注入 canonical 错误壳 → 页面内联 alert；`40109` 另有「退出当前会话并重试」出口。
- **`40064–40066`**：自然产生方是**桌面端**密钥登记 / 确认签名（Electron 主进程）；Web 发起端 `create` 错误分支走同一 `getDeviceLoginErrorMessageKey` → 对真实 `POST /auth/device/intent` 注入 canonical 错误壳采其页内 alert。**不声称自然触发**。

| 场景                        | 影像                                                                                                                                                                                                                                                    | 说明                                                    |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| 入口（`real`）              | ![Web 桌面端登录入口](/media/round13/web-desktop/flows/desktop-login/01-entry.png)                                                                                                                                                                      | 开启后按钮可见                                          |
| 等待确认（`real`）          | ![Web 桌面端登录等待态](/media/round13/web-desktop/flows/desktop-login/02-waiting.png)                                                                                                                                                                  | 真实 intent + 深链唤起 + 轮询                           |
| `40060` / `40061`           | ![40060](/media/round13/web-desktop/errors/40060-device-login-invalid.png) · ![40061](/media/round13/web-desktop/errors/40061-device-login-expired.png)                                                                                                 | 无效 / 已过期                                           |
| `40062` / `40063`           | ![40062](/media/round13/web-desktop/errors/40062-device-login-state-conflict.png) · ![40063](/media/round13/web-desktop/errors/40063-device-login-already-attached.png)                                                                                 | 状态冲突 / 已被其它桌面端处理                           |
| `40064` / `40065` / `40066` | ![40064](/media/round13/web-desktop/errors/40064-device-login-signature-invalid.png) · ![40065](/media/round13/web-desktop/errors/40065-device-login-key-invalid.png) · ![40066](/media/round13/web-desktop/errors/40066-device-login-key-conflict.png) | 确认签名无效 / 密钥无效 / 密钥需重新登记（create 注入） |
| `40109`                     | ![40109 设备登录](/media/round13/web-desktop/errors/40109-device-login-duplicate-auth.png)                                                                                                                                                              | inline + 「退出当前会话并重试 / 改用其它账号」          |

#### D. 会话终态原因 5 码 → 登录页一次性原因 banner

已登录会话导航 `/system/user`，真实 `POST /system/user/list` 注入 canonical `40109 / 40121 / 40123 / 40124 / 40127`（`40127` 带 `meta.reason=key_state_revoked`）→ 应用自己的终态清态 → `onSessionExpired` → `/auth` 的 `login-notice` 一次性 banner。

> **采集注记（后续⑦去 stub 重采）**：F5 已在 `57c853cb` 修复（revoke 前预记原因 + `forceQuitOnline` 不覆盖具体 notice）。后续⑦去掉 WebSocket stub 与 `/socket/**` 阻断重采 5 码：真实 socket.io 下 `40109` / `40121` 收到 `force:quit`（`FORCE_IMMEDIATE_SIGNOUT`）但 banner 仍 code-specific；`40123/40124/40127`（revoke=false）不受影响；`40127 rotation_in_progress` 非终态仅单测。下方影像为刷新后文件（`source: injected-response` 不变，socket 通道真实；`capture-log-web-final-session-end.json`）。

| 码      | banner 标题 / 正文                                            | 影像                                                                                       |
| ------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `40109` | 会话已结束 / 已结束本设备旧会话，请重新登录。                 | ![40109 banner](/media/round13/web-desktop/errors/40109-duplicate-auth-login-notice.png)   |
| `40121` | 会话已结束 / 登录端与会话不匹配，请使用正确的客户端重新登录。 | ![40121 banner](/media/round13/web-desktop/errors/40121-client-mismatch-login-notice.png)  |
| `40123` | 会话已结束 / 会话已达到最长有效期，请重新登录。               | ![40123 banner](/media/round13/web-desktop/errors/40123-absolute-expired-login-notice.png) |
| `40124` | 会话已结束 / 检测到旧令牌重放，本会话已失效，请重新登录。     | ![40124 banner](/media/round13/web-desktop/errors/40124-rt-reuse-login-notice.png)         |
| `40127` | 会话已结束 / 会话签名密钥已失效，请重新登录。                 | ![40127 banner](/media/round13/web-desktop/errors/40127-sign-key-revoked-login-notice.png) |

#### E. `40605` 自愈失败回落 → `/not-allowed?type=device`

真实 `POST /system/user/list` 注入 `40605` → 应用自己的 `deviceReset` 自愈重打 `POST /system/device/initial`（同注入 `50301` 使其失败）→ 自愈失败回落 `onForbidden → /not-allowed?type=device`（实测 URL 记入 `capture-log-final-40605.json`）。页面顶部同时出现 `接口不可用` 与 v2 签名 handshake 失败 toast，是失败链的真实噪声、未 P 图。

![40605 自愈失败回落](/media/round13/web-desktop/errors/40605-not-allowed-device-self-heal-failed.png)

> 后续⑤ / ⑦ 已补采 WebAuthn、QR 跨端成功、邮箱 OTP、忘记密码重置；仍未采 OAuth 成功回调、OTP 自动注册、Desktop loopback 真握手 / Electron 原生确认框（见 [未采集清单](#gaps)）。

### 后续⑤：剩余认证流程（WebAuthn / QR 跨端成功 / 邮箱 OTP）{#web-auth}

> 来源 run：`round13-media-auth-web`（真实 admin 构建，无注入）与 `round13-media-auth2-web`（重建 admin 重跑）。**14 个新 item，全部 `source: real`**：WebAuthn 5、QR 跨端成功 6、邮箱 OTP 3（验证码只从测试库 Redis 读入内存）。流程见 [登录认证全流程 · 后续⑤](/content/flows/auth-login#web-auth-flows)；原始记录 `media/artifacts/capture-log-web-auth-*.json`；脱敏见 [脱敏](#脱敏与校验)。

### 后续⑦：忘记密码完整重置 + F5 去 stub 真实 socket 重采（`round13-media-auth2-web` / `round13-media-final2-web`）{#web-auth2}

> 构建：`pnpm walnut build:stage` 于 05:39 重建 admin dist-staging（HEAD `415ec00a`，含 `57c853cb` F5/F6/Accept-Language）；default 栈 3001/4173，`EMAIL_HOST=127.0.0.1` / `EMAIL_PORT=1`（不发真实邮件）。**后续⑦新增 7 个 item，全部 `source: real`**；会话终态 5 码为去 stub 重采（仍 `source: injected-response`，socket 通道真实）。

**A. 忘记密码完整重置（匿名 → 邮箱 OTP → OPAQUE 新口令 → 新口令登录到首页）**

独立匿名上下文（OTP 登录与忘记密码拆为两条用例）；协议层真实 API 建号 + 绑 TOTP + 绑定邮箱 identity（`@example.test`）→ `/auth`「忘记密码？」→ 填邮箱 → **等满 60s 冷却**（未绕过限流）→ `forget/send` 20000 → 从测试库 Redis 读 6 位码（不入日志/截图）→ 新口令 + 验证码 → `forget/start` 20000（OPAQUE registration start）→ `forget/finish` 20000 → 回登录页 → 新口令登录 → `/mfa-verified` → TOTP → 首页。测试账号 finally 硬删（级联 identity / device / session / TOTP）；未单独断言旧口令失败。

| 步骤                                             | 影像                                                                                                |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| 匿名入口：忘记密码弹窗                           | ![忘记密码入口](/media/round13/web-desktop/flows/forgot-password/01-entry-dialog.png)               |
| 填邮箱 → 真实发码成功 + 倒计时                   | ![忘记密码已发码](/media/round13/web-desktop/flows/forgot-password/02-code-sent.png)                |
| 新口令两框（验证码框留空，截图不含码）           | ![忘记密码新口令](/media/round13/web-desktop/flows/forgot-password/03-new-password-filled.png)      |
| OPAQUE `forget/start` + `finish` 成功 → 回登录页 | ![忘记密码重置成功](/media/round13/web-desktop/flows/forgot-password/04-reset-success.png)          |
| 新口令登录（password 类型遮罩）                  | ![新口令登录](/media/round13/web-desktop/flows/forgot-password/05-login-new-password.png)           |
| `/mfa-verified`（真实 TOTP）                     | ![新口令登录 MFA](/media/round13/web-desktop/flows/forgot-password/06-mfa-verified-after-reset.png) |
| TOTP 通过 → 首页                                 | ![新口令登录首页](/media/round13/web-desktop/flows/forgot-password/07-home-after-new-password.png)  |

**B. 会话终态 5 码去 stub 重采（真实 socket.io）**

`round13-media-final.spec.ts` 去掉 `addInitScript` WebSocket 覆盖与 `/socket/**` 阻断：登录后等真实 socket.io 连接，注入 canonical `40109 / 40121 / 40123 / 40124 / 40127`。`40109/40121` 真实收到 `force:quit`（`FORCE_IMMEDIATE_SIGNOUT`）后 banner 仍为 `duplicateAuth` / `clientMismatch`（未被覆盖）；`40123/40124/40127` 无 `force:quit`。`capture-log-web-final-session-end.json` 记录 URL / banner / `socket.connected=true` / 帧与 strategy（不落 token / 认证载荷）。5 张影像已刷新（路径不变）。

> 口径：`401xx` 仍为 `page.route` canonical 注入（`source: injected-response`）；「去 stub」指 socket 通道真实。F5 报告 §1.6 的 `revoke=false` 40102 竞态残余不属本用例。

### 后续⑧：v3-only 真端验证 + v3 错误码证据（`round14-v3-web`）{#web-v3}

> **v3-only 现状**：请求签只认 `X-Sign-Version: 3`（`sk1-` 会话 / `pk1-` v3-pre）；响应签只认 `X-Response-Sign: v3.…`；`SIGN_V3_MODE` 与 v2 回退已删；`40129` 仅保留枚举、不产生（`X-Sign-Version: 2` 实测回 `40112`）。真端复验：`stack-setup` → `auth-setup`（真实 CAP + MFA UI）→ `smoke/home`；auth-setup trace 41 个 `/api/*`：17 个 v3 签名（12 `pk1-` + 5 `sk1-`）、0 非 3 / v2 信封，`/system/user/lock/read` 响应 `X-Response-Sign: v3.…`；risk 精选（40116 重武装 / 40119 S1–S2 / auth-matrix M1–M4·M6）通过。`round14-v3-web` 真采登录 / MFA / 首页 3 张（`source: real`）与逐请求头（[`v3-login-network.json`](/media/round13/web-desktop/captures/v3-login-network.json)）；真实错误码证据单列 network / 截图：

| 码                | 真实触发（probe + 浏览器）                                                                                                                                          | 落点 / 证据                                                                                                                                            |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `40112`           | `X-Sign-Version` 缺失 / `2` / `4` → 40112；`v3` 签名请求被改版本头 → 40112 → 失效材料重签重放 20000                                                                 | 静默；[`v3-probe-errors.json`](/media/round13/web-desktop/captures/v3-probe-errors.json)                                                               |
| `40113`           | `X-Timestamp` 改到 20 分钟前 → 40113 → 重签重放 20000                                                                                                               | 静默；`v3-heal-network.json`                                                                                                                           |
| `40125`           | 删会话 `sessionKeys` → `no_session_key`（无 UI；未自愈 F-V3-1）；删 pk1 后登录 → `preauth_key_required` → 重登记 pk1 → 登录重放 20000 → 首页                        | 静默；`v3-heal-network.json`、`v3-preauth-heal-network.json`                                                                                           |
| `40126`           | 篡改 `X-Sign` → `signature_invalid` → 重签 20000；另 `envelope_invalid` / `unknown_kid` / `nonce_invalid` / `timestamp_invalid` / `nonce_replay` / `preauth_*` 4 项 | 静默；`v3-heal-network.json` + probe                                                                                                                   |
| `40127`           | `sessionKeys.state=revoked` → 真实 `key_state_revoked` → 终态 → `/auth` login-notice；另 `already_registered`（probe）                                              | 登录页 banner 真图 [`40127-key-state-revoked-real.png`](/media/round13/web-desktop/errors/40127-key-state-revoked-real.png)；`v3-failure-network.json` |
| `40128`           | `pop_invalid` / `challenge_invalid`（probe）；浏览器侧未触发（F-V3-1 使 40125 不发起 register）                                                                     | 既有 toast 图仍为 injected-response；probe                                                                                                             |
| `40099`           | 真实 `/system/user/lock/read` v3 响应被改 body / 去 `X-Response-Sign` → 客户端 40099 `stage=response-signature` → toast「响应完整性校验失败，请重试」               | 2 张真图（`source: real-tampered`）；`v3-failure-network.json`                                                                                         |
| `40111` / `42900` | 伪造签名 CAP cookie → 40111 → 换真 CAP 20000；同 IP 第 5 次 `device/initial` → 42900                                                                                | 无 UI；probe                                                                                                                                           |
| `40101` / `40120` | 无效 AT → 40101 → refresh → 20000；INCR authzVersion → 40120 → refresh（新 AT av=1）→ 20000（均 probe `v3-probe-errors.json`）                                      | 静默                                                                                                                                                   |
| `40129`           | **reserved / 不产生**：contract 枚举 + 异常类保留、server 无 emit 路径；`X-Sign-Version: 2` 实测 40112                                                              | 非缺采                                                                                                                                                 |

> **F-V3-1（真实发现，未改产品）**：40125 `no_session_key` 时客户端 `sessionKeyHeal.ensure()` 的 `manager.ensureRegistered(sid)` 命中本地 active 记录即返回（不查 status、不重新登记）→ 重放仍 40125 → 耗尽报错；服务端会话 key 丢失而客户端仍有本地 key 时**无法自愈**。证据 `capture-log-v3-heal.json`；`preauth_key_required` 可自愈。已建 task-161。

## miniapp

| 步骤                      | 影像                                                                                          | 行为                                                                                                                                                   |
| ------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 登录页                    | ![miniapp 登录页](/media/round13/miniapp/flows/login/01-login.png)                            | `pages/login/index`（验证码 / 密码）                                                                                                                   |
| MFA 步骤                  | ![miniapp MFA](/media/round13/miniapp/flows/login/02-mfa-step.png)                            | 真实 TOTP 后进首页                                                                                                                                     |
| 首页                      | ![miniapp 首页](/media/round13/miniapp/flows/login/03-home.png)                               | 登录成功                                                                                                                                               |
| 签名恢复页                | ![miniapp 恢复页](/media/round13/miniapp/flows/login/04-sign-recovery-mfa.png)                | 旧钥丢失 → `pages/sign-recovery` 内联 MFA（`v3-e2e-full` R2-B）                                                                                        |
| 恢复完成                  | ![miniapp 恢复完成](/media/round13/miniapp/flows/login/05-sign-recovery-done.png)             | 重置后重新握手                                                                                                                                         |
| `40102` + `userKickOther` | ![miniapp 40102 banner](/media/round13/miniapp/errors/40102-revoked-userKickOther-banner.png) | 服务端修复后真 DevTools 复采：登录页一次性原因 banner（「已在其他设备登录」）                                                                          |
| `40118` 账号锁定页        | ![miniapp 40118 锁定页](/media/round13/miniapp/errors/40118-account-locked-page.png)          | DB `sys_user_device.locked=true` + 清锁屏缓存 → 真实 LockGuard 40118 → `pages/account-locked`（仅「返回登录」；不自动重试）                            |
| `40115` MFA 再验证落点    | ![miniapp 40115 再验证](/media/round13/miniapp/errors/40115-mfa-reverify-page.png)            | 清 `AUTH:MFA:VERIFIED` 缓存 → 非登录页请求真实 40115 → `reLaunch pages/mfa`（TOTP / 备用码）                                                           |
| `40119` step-up 页        | ![miniapp 40119 step-up](/media/round13/miniapp/errors/40119-step-up-page.png)                | `pages/password` 提交改密 → `change-password/finish` 被 sensitive 守卫 40119 → `navigateTo pages/step-up`（操作类型=修改密码；截图后取消，未完成改密） |

> 设备封禁 40607 / 锁定 40606 的 4 + 3 步影像见 [设备禁用 / 锁定流程 · miniapp](/content/flows/device-banned#miniapp)（本页不重复列图）。
> miniapp 设备页首采时整页空白（wevu 页面数据代理 + 冻结 resolution 的 P0 渲染 bug）；修复（`readPlainView` 浅拷贝）并重建/复采后为上方有效 UI。`40102` 原因 banner 在服务端 origin guard 修复后已真 DevTools 复采（见上表与 F2）。详见 [发现并修复的问题](#findings)。

## mobile

| 步骤                      | 影像                                                                                        | 行为                                                                                        |
| ------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| 登录页                    | ![mobile 登录页](/media/round13/mobile/flows/login/01-login-page.png)                       | `/login`（手机 / 邮箱验证码、密码）；测试占位号码已遮盖（banner 图除外，见脱敏说明）        |
| MFA 步骤                  | ![mobile MFA](/media/round13/mobile/flows/login/02-mfa-step.png)                            | 真实 TOTP 后 `#/home`                                                                       |
| 首页                      | ![mobile 首页](/media/round13/mobile/flows/login/03-home-after-login.png)                   | 登录成功                                                                                    |
| 资料页                    | ![mobile 资料页](/media/round13/mobile/flows/login/04-profile-loaded.png)                   | 登录态读 `/system/user/me/profile`                                                          |
| 签名恢复                  | ![mobile 恢复页](/media/round13/mobile/flows/login/05-sign-recovery-attempt.png)            | `/sign-recovery` 重置入口                                                                   |
| 恢复完成                  | ![mobile 恢复完成](/media/round13/mobile/flows/login/06-sign-recovery-done.png)             | 重置并重新登记                                                                              |
| `40102` + `userKickOther` | ![mobile 40102 banner](/media/round13/mobile/errors/40102-revoked-userKickOther-banner.png) | 登录页一次性原因 banner（测试占位号码已脱敏）                                               |
| `40118` 账号锁定页        | ![mobile 40118 锁定页](/media/round13/mobile/errors/40118-account-locked-page.png)          | DB `locked=true` + 清锁屏缓存 → 真实 LockGuard 40118 → `#/account-locked`（仅「返回登录」） |
| `40115` MFA 再验证落点    | ![mobile 40115 再验证](/media/round13/mobile/errors/40115-mfa-reverify-step.png)            | 清 `AUTH:MFA:VERIFIED` 缓存 → profile 请求真实 40115 → `login?step=mfa`（TOTP / 备用码）    |

> 设备封禁 40607 / 锁定 40606 的 4 + 3 步影像见 [设备禁用 / 锁定流程 · mobile](/content/flows/device-banned#mobile)（本页不重复列图）。
> mobile `40119` 未采：当前 views 没有会调用 sensitive 守卫的真实 UI 入口（无改密 / 安全身份操作）；不伪造。miniapp `40114` 未采：无 MFA 会话由 post-login 守卫拦在登录页（提示去绑定），无「非登录页 40114」落点。

## 发现并修复的问题 {#findings}

| 编号 | 级别 / 状态                 | 现象 → 根因 → 修复 → 复验                                                                                                                                                                                                                                                              |
| ---- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1   | P0，已修                    | miniapp 设备页整页空白：resolver 的深度冻结 `resolution` 经 wevu 页面数据代理触发 proxy invariant。修 `readPlainView()` 浅拷贝原始字段 + mobile `shallowRef`；重采 4 页（空页约 10 KB → 完整页 67/72 KB）。                                                                            |
| F2   | 已修 + 真端复采             | miniapp `40102 + userKickOther` 无原因 banner：`AuthRequestOriginGuard` 对 `servicewechat` + revoked RT 返回 40000，到不了 40102 + `meta`。修：原生 refresh 通道（header/body RT + `x-device-id` + native clientType，含 revoked）放行 origin、不签发 token；真 DevTools 复采 banner。 |
| F3   | P3，已修 + 已重采           | `/system/user` 表头显示原始 i18n key `table.user.roles_count`：seed 缺该双语 key。修 `c1ca9415` 补 `sys_locale`；重采 32 张 toast 表头=「角色数量」+ 同批 not-allowed / `40114` / `40115` / 登录入口。                                                                                 |
| F4   | P3，已修 + 已重采           | native `40118` 锁定页服务端 `msg` 为英文：`c1ca9415` 仅中文 msg 才展示，否则回落 resolver 中文兜底；重采 miniapp 3 页 / mobile 2 页（清 DevTools compile cache 后中文兜底生效）。                                                                                                      |
| F5   | P3，已修 + 真实 socket 重采 | `40109` / `40121` 终态 revoke 后 `force:quit` 覆盖原因 banner。修 `57c853cb`（revoke 前预记原因 + `forceQuitOnline` 不覆盖具体 notice）。后续⑦去 stub：真实 socket.io 收到 `force:quit`（`FORCE_IMMEDIATE_SIGNOUT`）后 banner 仍 code-specific；5 张 `*-login-notice.png` 刷新。       |
| F6   | P3，已修                    | 首访 `/auth` 偶发 40012 → boot `sign` 超时 20s。修 `57c853cb`（`/aes-key` 40012 队列外重登记一次 + `heal.crypto:false` + Accept-Language resolver）。后续⑦ 7 次新设备登录未再触发「应用启动失败」；spec 仍留 reload 兜底。                                                             |

> **F-V3-1（未修，已建 task）**：40125 `no_session_key` 时客户端 `sessionKeyHeal.ensure()` 的 `manager.ensureRegistered(sid)` 命中本地 active 记录即返回（不查 status、不重新登记）→ 重放仍 40125 → 耗尽后报错，**无法自愈**。详见 [后续⑧](#web-v3)。

## 未采集清单（如实） {#gaps}

| 范围             | 未采集                                                                                                | 原因                                                                                                                                                                                            | 替代证据                                                                                                                                            |
| ---------------- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web+Desktop      | `40125 no_session_key` 分歧自愈（F-V3-1）；`40128` 真实 UI；`40011` / `40012` 换钥重签                | `40125` ensure 复用本地 active key、不重新登记（F-V3-1 未修）→ 40128 浏览器路径无 register 可篡改；换钥需 RSA 信封；40129 reserved                                                              | 后续⑧：`40128` 由 probe（pop_invalid / challenge_invalid）真触发；`40125 preauth_key_required` 自愈已真采；既有 40128 toast 图（injected-response） |
| miniapp + mobile | v3-only 真端回归（WeChat DevTools / Android AVD）                                                     | DevTools 9421、AVD emulator-5554 未启动，未跑 miniapp v3 smoke / `test:e2e:android:flow`；Web 真端 + 真实协议已验                                                                               | `round14-v3-web` + `probe-v3-errors.ts` + `risk/*`；native 沿用既有影像与单测                                                                       |
| Web+Desktop      | OAuth 成功回调、OTP 自动注册（app realm）、Desktop loopback / Electron 确认框、MFA 首次绑定（native） | 需真实外部 OAuth 账号 / 可达回调 / 真 Electron 壳；OTP 自动注册需 `newUserSignup=1` 的 native 入口；不伪造。**忘记密码 → OPAQUE 重置** 已由后续⑦真采（[后续⑦](#web-auth2)）                     | `round13-media-auth-web`（WebAuthn / QR / 邮箱 OTP）+ `auth2-web`（忘记密码 7 张）；`journey` E2E；既有真 Electron 壳证据                           |
| Web+Desktop      | socket `force:quit` 的登录页 banner（服务端**主动**发起的 `40102 forceQuitOnline` 同源）              | 40109 / 40121 / 40123 / 40124 / 40127 已采并**去 stub 真实 socket 重采** 5 码（40109/40121 收到 `force:quit` 未覆盖）；服务端主动发起的 40102 force:quit banner 未单独截图，由 journey E2E 覆盖 | `session-end` 单测 + `journey/force-quit.spec.ts` + `round13-media-final2-web` capture-log                                                          |
| miniapp + mobile | `40114` native 落点；`40102` 其它 `revokeReason`（`updatePass`/`userKickOther` 已采）                 | 无 MFA 会话被 native post-login 守卫拦在登录页（提示去绑定），未形成非登录页 40114 落点                                                                                                         | Web 已真采 40114 / 40115；`40115` native 落点已真采；端单测                                                                                         |
| mobile           | `40119` step-up 页                                                                                    | mobile 当前无会调用 sensitive 守卫的真实 UI 入口（无改密 / 安全身份操作）；不伪造                                                                                                               | Web VerifyAuth + miniapp `pages/step-up` 已真采；mobile 单测 / error-presentation                                                                   |
| miniapp + mobile | `40116` / `40117` CAP 交互**网络序列**                                                                | native 为静默自动求解（WASM PoW / 隐藏 widget），无可见弹层；此次未录网络序列                                                                                                                   | 单测 / API spec；Web 有 40116 / 40117 真实弹窗截图                                                                                                  |
| 三端             | 视频（mp4/webm）/ GIF                                                                                 | 可选；后续⑦优先忘记密码 / F5 重采 / 收口，未录视频（Playwright recordVideo 未启用；不伪造动图）                                                                                                 | 逐步骤截图 + `capture-log` / envelope 序列                                                                                                          |

**68 个「有 UI」的生产码已全部有截屏**（`index.json.coverage.uiRequiredNotCaptured` 为空）：前 47 个见 [后续①](#web-expansion) 与上表，后 21 个（`40050–40066` 15 码、`40109` `40121` `40123` `40124` `40127` 5 码、`40605`）由 [后续③](#web-final) 补齐。其中 40064–40066 的 Web 图为 create 注入（自然产生方在桌面端），已在该节标明；不把它写成自然触发。

**`drill-only` 10 码**：`40100 40110 40402 40600 40666 40800 50003 50303 50400 50500` 无生产 throw（`40666` 风险过高只升级 CAP），只能 ErrorMap 演练；**不建 UI 影像**，矩阵里标 `drill-only`。`40666` 在 Web/native 都是仅 console。

## 脱敏与校验

- **脱敏**：无 token / 密码 / 验证码 / 真实邮箱手机 / 完整 deviceId / 密钥 / 内网 IP；mobile 登录页主截图的测试占位号码已遮盖；`40102` banner 图中该测试占位号可见（公开测试号 `13800138000`，非真实 PII）；后续③ 新增的 QR / 设备一键登录登录页截图右上角「演示凭据」弹层已用 `media/redact-web.py` 同位置遮盖；QR 确认页无演示弹层，ticket 是 `/qr/confirm#t=<占位票>` 的占位串（未进服务端）。
- **脱敏（后续⑤）**：OTP 验证码只从测试库 Redis 读入内存参与真实 verify（不打印、截图时验证码框留空）；邮箱 `example.test` + `EMAIL_HOST=127.0.0.1:1`（不发真实邮件）；QR 一次性 ticket 不落日志/截图；测试账号 finally 硬删。`capture-log*.json` 只记 `code` / `msg` / 白名单 `meta` 与界面文案（raw 元数据不入文档站）；不记 token / cookie / 请求体 / ticket / intent / verifier。
- **脱敏（后续⑦）**：忘记密码 5 张 `/auth` 截图与真实 socket 重采的 5 张 banner，右上角「演示凭据」弹层由 `media/redact-web.py` 同位置遮盖；验证码只入内存、截图时为空；邮箱 `example.test` + 本地不可达邮件端口；测试账号 finally 删除；capture-log 不记 socket 认证载荷 / token。
- **脱敏（后续⑧）**：v3 网络证据（`web-desktop/captures/v3-*.json`）只记请求头子集（X-Sign-Version / X-Sign / X-Nonce / X-Timestamp）与响应 `code` / `msg` / `meta.reason` / `X-Response-Sign`；不记 token / cookie / 完整 deviceId；`probe-v3-errors.json` 的 `CAPJS_TOKEN` 为伪造签名 cookie（无真实凭据）；40099 图仅 toast + 空白。
- **人工复核**：逐张看过 login / MFA / device 页 / 错误页截图；`/media/round13/index.json` 记录每个文件的 `sha256` / `bytes`；引用的文件都存在（`build-media-index.ts` 校验）。
- **可复跑**：见 `/media/round13/README.md` 与 `apps/e2e/scripts/round13-media/`；`media` project 只在 `--project=media` 显式注册，常规 E2E / CI 不带采集。
- **真实机制**：40606 / 40607 为 DB 真值 + 清缓存后真实 DeviceGuard；40102 为真实 revoke / RT 墓碑；40118 为 DB 锁定 + 清缓存后真实 LockGuard；40119 真实 sensitive 守卫；40116 / 40117 真实 CAP 守卫（40117：清 CAP 凭据保留已处理风险标记 → 真实 40117；阻断 `/security/cap/**` 让无感刷新失败 → 回退交互 cap-widget → 求解重放）。
- **真实机制（后续⑤ / ⑦）**：WebAuthn 真实 `navigator.credentials` + CDP 虚拟认证器 + 服务端 verify + PG 落库；QR 全链路真实 ticket/scan/confirm/status/exchange；OTP / 忘记密码真实 send/verify + OPAQUE forget/start/finish；`app.auth.qrcode` 真实 PATCH 开启并恢复；会话终态 5 码真实 socket.io 下验证 `FORCE_QUIT` 不覆盖 banner。

## 相关

[错误码总览](/content/errors/) ｜ [90 码 × 三套端矩阵](/content/errors/matrix) ｜ [流程总览](/content/flows/) ｜ [登录认证全流程](/content/flows/auth-login) ｜ [设备禁用 / 锁定流程](/content/flows/device-banned) ｜ [40102 / 40117 / 40119 关键交互](/content/flows/auth-interactions) ｜ [测试总览](/content/testing/)
