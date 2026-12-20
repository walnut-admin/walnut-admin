---
docType: error-code
owner: auth
sizeException: 'true'
sizeReason: '三套端影像归档：139 项 / 70 码 + 未采集清单'
---

# 错误码影像归档

> **定位**：三套端（Web+Desktop / miniapp / mobile）的**认证流程 + 错误码效果**真实影像入口：哪张图对应哪个码 / 流程、行为是什么、哪些没采到及原因。
> **读者**：前端 / 后端 / 测试 / 评审。
> **权威边界**：行为以 [90 码 × 三套端矩阵](/content/errors/matrix) 为准；本页只放证据与说明。**未采集 ≠ 已通过**——缺的列在 [未采集清单](#gaps)，不伪造 UI。
> **机器索引**：`/media/round13/index.json`（schema `round13-evidence-v1`：`code / surface / behavior / files / sha256 / status / sourceRun`）；用 `apps/e2e/scripts/round13-media/build-media-index.ts` 生成与校验。

## 覆盖速览 {#coverage}

| 端          | 已采证据                                                                                                                                                                                                                                                                                                        | 已采到的错误码                                                                         | 说明                           |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------ |
| Web+Desktop | 登录 / 首页 / 数据页 / 重登；设备封禁 4 步 + 设备锁定 3 步；32 toast 注入 + 5 not-allowed 触发链；`40114` `40115` 路由页；登录入口 3 张；**QR 登录 / 设备一键登录入口与 15 码 inline**；**会话终态 5 码 banner**；**`40605` 自愈失败**；**后续⑤：WebAuthn 注册/验证、QR 跨端成功、邮箱 OTP 登录、忘记密码重置** | 70 码（详见 [扩覆盖](#web-expansion)、[后续③](#web-final)、[后续⑤](#web-auth) 与下表） | 真实 stage 栈；`source` 见索引 |
| miniapp     | 登录 / MFA / 首页 / 签名恢复；设备封禁 4 步 + 设备锁定 3 步；`40102` banner；`40118` / `40115` / `40119`                                                                                                                                                                                                        | `40102` `40115` `40118` `40119` `40606` `40607`                                        | 真 DevTools 9421 + 真后端      |
| mobile      | 登录 / MFA / 首页 / 资料 / 签名恢复；设备封禁 4 步 + 设备锁定 3 步；`40102` banner；`40118` / `40115`                                                                                                                                                                                                           | `40102` `40115` `40118` `40606` `40607`                                                | 真 AVD + 真 APK + 真后端       |

> 影像合计 **139 项 / 70 个码**（Web+Desktop 107 / miniapp 16 / mobile 16）。68 个「有 UI」的生产码按矩阵**默认 context** 的 `ui` 列统计：**68 个全部已采**（`coverage.uiRequiredNotCaptured` 为空；其中 21 个由后续③补采，见 [后续③](#web-final)）。**仅变体有 UI** 的码（`40117` `stage=cap-refresh-failed`、`40119` 带 `challengeId`）不在该 68 码内，两者均已采。`drill-only` 10 码见下，不伪造 UI。**来源**（`index.json.coverage.sources`，按 item 计）：`real` 73 / `injected-response` 62 / `page-render` 4。后续⑤新增 14 项为 `real`（WebAuthn / QR 跨端成功 / 邮箱 OTP），无新增码。

来源 run（`index.json.sourceRun`）：`round13-media-web`（`apps/e2e/tests/media/round13-media.spec.ts`，default profile 3001/4173）、`round13-media-expansion-web`（首采）、**`round13-media-recapture-web`（后续⑤ P3 seed 生效后重跑 `round13-media-expansion.spec.ts`：32 toast 表头=角色数量 + 同批 not-allowed / 40114 / 40115 / 登录入口）**、`round13-media-final-web`（`round13-media-final.spec.ts`：真实开启 QR / deviceLogin + canonical 注入 + 40605 自愈失败 + 会话终态 banner）、`round13-media-miniapp` / `round13-media-mobile`（及 `-expansion-*` / **`-recapture-miniapp`、`-recapture-mobile`**）、**`round13-media-auth-web`（`round13-media-auth.spec.ts`：WebAuthn / QR 跨端成功 / 邮箱 OTP / 忘记密码重置）**、`round12-v3-full`（既有真栈登录 / MFA / 首页 / 签名恢复）。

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

### 设备封禁 40607 → `/device-blocked`

| 步骤                     | 影像                                                                                                      | 行为                                                                                         |
| ------------------------ | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| 封禁后重新加载 → 40607   | ![Web 设备封禁页](/media/round13/web-desktop/flows/device-banned/01-device-blocked-page.png)              | 真实 DeviceGuard 拦截 → `/device-blocked`：退出登录 / 联系管理员；**无重新检测**；脱敏设备号 |
| 退出 → 登录页原因 banner | ![Web 封禁退出后登录页 banner](/media/round13/web-desktop/flows/device-banned/02-login-notice-banner.png) | `Signout(false)` 只清本地 → 登录页 `login-notice` 一次性 banner                              |
| 重登 → 回设备页          | ![Web 重登仍被挡](/media/round13/web-desktop/flows/device-banned/03-relogin-back-to-blocked.png)          | 登录请求 40607 → 回 `/device-blocked`（防循环）                                              |
| 解禁 → 重登              | ![Web 解禁后重登首页](/media/round13/web-desktop/flows/device-banned/04-unbanned-relogin-home.png)        | 解禁后真实登录成功回首页                                                                     |

### 设备锁定 40606 → `/device-locked`

| 步骤                   | 影像                                                                                              | 行为                                               |
| ---------------------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| 锁定后重新加载 → 40606 | ![Web 设备锁定页](/media/round13/web-desktop/flows/device-locked/01-device-locked-page.png)       | `/device-locked`：重新检测 / 退出登录 / 联系管理员 |
| 仍锁时「重新检测」     | ![Web 重新检测仍锁](/media/round13/web-desktop/flows/device-locked/02-retry-still-locked.png)     | 再次 40606 → 留在 `/device-locked`；无自动重试     |
| 解锁 → 重新检测        | ![Web 解锁后恢复](/media/round13/web-desktop/flows/device-locked/03-unlocked-retry-recovered.png) | 回被拦路由 `/system/user`                          |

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
- **覆盖（32）**：`40000 40001 40002 40003 40099 40104 40105 40106 40107 40108 40122 40128 40131 40132 40133 40134 40135 40136 40137 40300 40400 40401 40609 40610 40667 42901 50000 50001 50002 50300 50301 50302`。每码一张 `web-desktop/errors/toast-<code>.png`（`index.json`：`flow: toast-injected`），`capture-log` 记录每码的实际 toast 文案（= canonical `msg`）。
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

> 来源 run：`round13-media-final-web`（`apps/e2e/tests/media/round13-media-final.spec.ts`；default 栈 3001/4173 + 当前 admin 构建）。28 个新 item：`real` 3（真实开启能力后的入口 / 等待态）+ `injected-response` 25（只替换真实请求的响应壳，msg 取服务端 `zh_CN/response.json`；request → error-presentation → 页面状态机 / 路由全是应用自身）。原始记录：`media/artifacts/capture-log-web-final-*.json` 与 `media/logs-final/web-final-*.log`。

#### A. 扫码登录：真实开启 `app.auth.qrcode=1`

- **开启**：root 协议客户端真实 `PATCH /system/policy-center/app-settings`（ADMIN_CRITICAL + TOTP step-up）把 `app.auth.qrcode` 从默认 0 临时改 1 → `/auth/capabilities` 的 `channels.qr.enabled=true` → 登录页出现「扫码登录」tab；采后恢复原值。
- **真实票**：切 tab 后应用真实 `POST /auth/qr/ticket` 并渲染二维码（一次性 ticket，不入日志 / 文档）。首访该请求的 v3 签名先被 `40129 v3_disabled` 拒绝 → 客户端自动回退 v2 成功；`capture-log` 的 envelope 记的是首个响应 40129，**不是**失败（页面已渲染二维码可证）。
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

- **入口 / 等待态（`real`）**：同一 Policy Center PATCH 临时开启 `app.auth.deviceLogin=1` → `/auth` 出现「使用本机桌面端登录」按钮；点击后真实 `POST /auth/device/intent` 成功（同样首访 40129 → v2 回退）→ 页面进入等待确认（matchCode / 倒计时 / 深链 `walnut-admin://` 由浏览器尝试唤起）。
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

> **采集注记（实测）**：`40109` / `40121` 会 revoke 服务端会话；socket 在线时服务端 reconcile 发现会话键缺失 → 推 `force:quit` → 原因 banner 被覆盖为 `forceQuitOnline`（`已被强制下线`）。该用例阻断同源 `/socket/**`（模拟无实时通道的端；`40123/40124/40127` revoke=false 不受影响）后采到下方 code-specific banner。`40127 rotation_in_progress` 非终态、不展示 banner（仅单测）。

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

> 后续⑤ 已补采：WebAuthn（虚拟认证器）、QR 跨端成功、邮箱 OTP 登录、忘记密码 → 重置 → 新口令登录 —— 见 [后续⑤](#web-auth)。仍未采：OAuth 成功回调、OTP 自动注册（app realm 新用户）、Desktop loopback 真握手 / Electron 原生确认框（见 [未采集清单](#gaps)）。

### 后续⑤：剩余认证流程（WebAuthn / QR 跨端成功 / 邮箱 OTP / 忘记密码重置）{#web-auth}

> 来源 run：`round13-media-auth-web`（`round13-media-auth.spec.ts`；真实 2ad0d636 admin 构建，全链路无注入）。**14 个新 item，全部 `source: real`**：WebAuthn 5 张、QR 跨端成功 6 张（含 exchange 后新设备 MFA）、邮箱 OTP 3 张（真实验证码只从测试库 Redis 读入内存，截图/日志不含码）。**忘记密码 → OPAQUE 重置未采**（采集脚本在 OTP 登录后登出步骤受阻，见 [未采集清单](#gaps)）。流程与逐图见 [登录认证全流程 · 后续⑤](/content/flows/auth-login#web-auth-flows)；原始记录 `media/artifacts/capture-log-web-auth-*.json`。未采与脱敏见 [未采集清单](#gaps) / [脱敏](#脱敏与校验)。

## miniapp

| 步骤                           | 影像                                                                                              | 行为                                                                                                                                                   |
| ------------------------------ | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 登录页                         | ![miniapp 登录页](/media/round13/miniapp/flows/login/01-login.png)                                | `pages/login/index`（验证码 / 密码）                                                                                                                   |
| MFA 步骤                       | ![miniapp MFA](/media/round13/miniapp/flows/login/02-mfa-step.png)                                | 真实 TOTP 后进首页                                                                                                                                     |
| 首页                           | ![miniapp 首页](/media/round13/miniapp/flows/login/03-home.png)                                   | 登录成功                                                                                                                                               |
| 签名恢复页                     | ![miniapp 恢复页](/media/round13/miniapp/flows/login/04-sign-recovery-mfa.png)                    | 旧钥丢失 → `pages/sign-recovery` 内联 MFA（`v3-e2e-full` R2-B）                                                                                        |
| 恢复完成                       | ![miniapp 恢复完成](/media/round13/miniapp/flows/login/05-sign-recovery-done.png)                 | 重置后重新握手                                                                                                                                         |
| `40102` + `userKickOther`      | ![miniapp 40102 banner](/media/round13/miniapp/errors/40102-revoked-userKickOther-banner.png)     | 服务端修复后真 DevTools 复采：登录页一次性原因 banner（「已在其他设备登录」）                                                                          |
| 40607 → `pages/device-blocked` | ![miniapp 设备封禁页](/media/round13/miniapp/flows/device-banned/01-device-blocked-page.png)      | 独立页：退出登录 / 联系管理员 / 脱敏编号                                                                                                               |
| 退出 → 登录页 banner           | ![miniapp 封禁退出 banner](/media/round13/miniapp/flows/device-banned/02-login-notice-banner.png) | `deviceLoginNotice='blocked'` 一次性 banner                                                                                                            |
| 重登 → 回设备页                | ![miniapp 重登仍被挡](/media/round13/miniapp/flows/device-banned/03-relogin-back-to-blocked.png)  | 登录被 40607 挡 → 回设备页                                                                                                                             |
| 解禁 → 重登                    | ![miniapp 解禁后首页](/media/round13/miniapp/flows/device-banned/04-unbanned-relogin-home.png)    | 回首页                                                                                                                                                 |
| 40606 → `pages/device-locked`  | ![miniapp 设备锁定页](/media/round13/miniapp/flows/device-locked/01-device-locked-page.png)       | 独立页：重新检测 / 退出 / 联系管理员                                                                                                                   |
| 仍锁时重新检测                 | ![miniapp 重新检测仍锁](/media/round13/miniapp/flows/device-locked/02-retry-still-locked.png)     | 仍留在锁定页                                                                                                                                           |
| 解锁 → 重新检测                | ![miniapp 解锁后恢复](/media/round13/miniapp/flows/device-locked/03-unlocked-retry-recovered.png) | 回首页                                                                                                                                                 |
| `40118` 账号锁定页             | ![miniapp 40118 锁定页](/media/round13/miniapp/errors/40118-account-locked-page.png)              | DB `sys_user_device.locked=true` + 清锁屏缓存 → 真实 LockGuard 40118 → `pages/account-locked`（仅「返回登录」；不自动重试）                            |
| `40115` MFA 再验证落点         | ![miniapp 40115 再验证](/media/round13/miniapp/errors/40115-mfa-reverify-page.png)                | 清 `AUTH:MFA:VERIFIED` 缓存 → 非登录页请求真实 40115 → `reLaunch pages/mfa`（TOTP / 备用码）                                                           |
| `40119` step-up 页             | ![miniapp 40119 step-up](/media/round13/miniapp/errors/40119-step-up-page.png)                    | `pages/password` 提交改密 → `change-password/finish` 被 sensitive 守卫 40119 → `navigateTo pages/step-up`（操作类型=修改密码；截图后取消，未完成改密） |

> miniapp 设备页首采时整页空白（wevu 页面数据代理 + 冻结 resolution 的 P0 渲染 bug）；修复（`readPlainView` 浅拷贝）并重建/复采后为上方有效 UI。`40102` 原因 banner 在服务端 origin guard 修复后已真 DevTools 复采（见上表与 F2）。详见 [发现并修复的问题](#findings)。

## mobile

| 步骤                      | 影像                                                                                            | 行为                                                                                        |
| ------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| 登录页                    | ![mobile 登录页](/media/round13/mobile/flows/login/01-login-page.png)                           | `/login`（手机 / 邮箱验证码、密码）；测试占位号码已遮盖（banner 图除外，见脱敏说明）        |
| MFA 步骤                  | ![mobile MFA](/media/round13/mobile/flows/login/02-mfa-step.png)                                | 真实 TOTP 后 `#/home`                                                                       |
| 首页                      | ![mobile 首页](/media/round13/mobile/flows/login/03-home-after-login.png)                       | 登录成功                                                                                    |
| 资料页                    | ![mobile 资料页](/media/round13/mobile/flows/login/04-profile-loaded.png)                       | 登录态读 `/system/user/me/profile`                                                          |
| 签名恢复                  | ![mobile 恢复页](/media/round13/mobile/flows/login/05-sign-recovery-attempt.png)                | `/sign-recovery` 重置入口                                                                   |
| 恢复完成                  | ![mobile 恢复完成](/media/round13/mobile/flows/login/06-sign-recovery-done.png)                 | 重置并重新登记                                                                              |
| 40607 → `/device-blocked` | ![mobile 设备封禁页](/media/round13/mobile/flows/device-banned/01-device-blocked-page.png)      | 独立页：退出登录 / 联系管理员 / 脱敏编号                                                    |
| 退出 → 登录页 banner      | ![mobile 封禁退出 banner](/media/round13/mobile/flows/device-banned/02-login-notice-banner.png) | `login-notice` 一次性 banner                                                                |
| 重登 → 回设备页           | ![mobile 重登仍被挡](/media/round13/mobile/flows/device-banned/03-relogin-back-to-blocked.png)  | 登录被 40607 挡 → 回设备页                                                                  |
| 解禁 → 重登               | ![mobile 解禁后首页](/media/round13/mobile/flows/device-banned/04-unbanned-relogin-home.png)    | 回 `#/home`                                                                                 |
| 40606 → `/device-locked`  | ![mobile 设备锁定页](/media/round13/mobile/flows/device-locked/01-device-locked-page.png)       | 独立页：重新检测 / 退出 / 联系管理员                                                        |
| 仍锁时重新检测            | ![mobile 重新检测仍锁](/media/round13/mobile/flows/device-locked/02-retry-still-locked.png)     | 仍留在 `/device-locked`                                                                     |
| 解锁 → 重新检测           | ![mobile 解锁后恢复](/media/round13/mobile/flows/device-locked/03-unlocked-retry-recovered.png) | 回 `#/home`                                                                                 |
| `40102` + `userKickOther` | ![mobile 40102 banner](/media/round13/mobile/errors/40102-revoked-userKickOther-banner.png)     | 登录页一次性原因 banner（测试占位号码已脱敏）                                               |
| `40118` 账号锁定页        | ![mobile 40118 锁定页](/media/round13/mobile/errors/40118-account-locked-page.png)              | DB `locked=true` + 清锁屏缓存 → 真实 LockGuard 40118 → `#/account-locked`（仅「返回登录」） |
| `40115` MFA 再验证落点    | ![mobile 40115 再验证](/media/round13/mobile/errors/40115-mfa-reverify-step.png)                | 清 `AUTH:MFA:VERIFIED` 缓存 → profile 请求真实 40115 → `login?step=mfa`（TOTP / 备用码）    |

> mobile `40119` 未采：当前 views 没有会调用 sensitive 守卫的真实 UI 入口（无改密 / 安全身份操作）；不伪造。miniapp `40114` 未采：无 MFA 会话由 post-login 守卫拦在登录页（提示去绑定），无「非登录页 40114」落点。

## 发现并修复的问题 {#findings}

### F1（P0，已修）：miniapp 设备页整页空白

- **现象**：真 DevTools 下 `pages/device-blocked` / `pages/device-locked` 只剩导航标题，正文空白；appservice console 报 `TypeError: 'get' on proxy: property 'copy' is a read-only and non-configurable data property on the proxy target …`。40607 链路本身通（登录页原因 banner 正常）；mobile 同流程正常。
- **根因**：设备页把 resolver 的**深度冻结** `resolution`（`copy` 只读不可配置）放进 `ref(read…View())`，wevu 的页面数据代理读取冻结属性触发 proxy invariant；换 `shallowRef` 仍不够（页面数据仍会被代理）。
- **修复**：页面改为 `readPlainView()` **浅拷贝原始字段 + 文案**（`copy: { ...raw.resolution.copy }`）进页面状态，不再持有冻结对象 —— `apps/miniapp/src/pages/device-blocked/index.vue`、`device-locked/index.vue`；mobile 两个 views 同步改 `shallowRef`。`types:check` 通过，重建 miniapp（`mangle:false`，1940.2 KB）并重启 DevTools 复采。
- **复验**：设备页由空白（约 10 KB）变为完整页面（67 KB / 72 KB）；`device-blocked` / `device-locked` 与两次「重新检测」全部真实通过（见上方 miniapp 表与 `miniapp-capture-*.log`）。

### F2（已修 + 已真端复采）：miniapp `40102 + userKickOther` 未显示原因 banner

- **现象**：撤 RT 墓碑 + 清 `AUTH:SESSIONS` 后下一次请求 → 落登录页但 `sessionEndNotice=null`、`loginNotice=null`；**mobile 同注入**可正常显示 banner。
- **根因**：不是 miniapp 映射 / 状态问题。DevTools 抓包显示 miniapp 的 refresh 请求被服务端 `AuthRequestOriginGuard` 以 **40000 cross-site** 拒绝（`servicewechat` Referer 不在 allowlist；原生豁免要求 RT 行未撤销，而 `userKickOther` 注入恰是 revoked）→ 到不了 `JwtRefreshGuard` 的 40102 + `meta`，客户端按刷新失败清态回登录。
- **修复**：`AuthRequestOriginGuard` 仅对原生 refresh 通道（header / body RT + 合法 `x-device-id` + RT 行 `clientType ∈ {miniapp, mobile-app}`，**含 revoked**）放行 origin；不签发 token，随后仍由 `JwtRefreshGuard` 返回 40102 + `meta`；web / cookie 跨站、无 / 错 deviceId、非 native clientType 仍 40000。origin guard 单测 25 passed（+7 正反）；miniapp 回归 77 files / 781 tests（含 `40101 → refresh 40102 + userKickOther` 完整拦截器链）。
- **复验**：重建 `dist-stage` 后真 WeChat DevTools 复采通过 —— `miniapp/errors/40102-revoked-userKickOther-banner.png`（登录页一次性原因 banner「已在其他设备登录」），后端不再对该 refresh 返回 40000 origin-guard；影像索引 50 items / miniapp 13。Web `40102 updatePass` 与 mobile `40102 userKickOther` 已有真实 banner。

### F3（P3，已修 + 已重采）：`/system/user` 表头显示原始 i18n key `table.user.roles_count`

- **现象**：toast 截图中 `/system/user` 表头列显示原始 key `table.user.roles_count`（列 `key: 'roles_count'`；旧 seed 只有 `table.user.populated_roles_count`）；不影响错误码链路。
- **修复**：`c1ca9415` 在 `sys_locale.json` 补 `table.user.roles_count` 双语（task-143）。
- **重采（`round13-media-recapture-web`）**：重新 `--rebuild-baseline`（迁移 + 新 seed）+ 04:23 重建的 admin 构建 → 重跑 `round13-media-expansion.spec.ts`（6/6 通过）→ **32 张 `errors/toast-*.png` 表头显示「角色数量」**（人工看 `toast-40000.png` 确认）；同批 not-allowed / 40114 / 40115 / 登录入口 3 张一并刷新。spec 增加 `waitBootSignSettled`（「应用启动失败」→ reload ≤2 次，与后续③ 同口径）。

### F4（P3，已修 + 已重采）：native 40118 锁定页服务端 `msg` 为英文 `Account Locked`

- **现象**：miniapp / mobile 锁定页标题正文中文，服务端 `msg` 显示 `Account Locked`（请求语言协商落英文）。
- **修复**：`c1ca9415`（native `account-locked` 仅服务端 msg 含中文才展示，否则回落 resolver 中文兜底，task-144）。
- **重采**：miniapp（`round13-media-recapture-miniapp`）重建 dist（`VITE_MINIAPP_API_BASE_URL=http://127.0.0.1:3001/w/v1`，`mangle:false`，主包 1940.4 KB）→ **`cli cache --clean compile` + close + auto 重开 DevTools**（不清缓存会命中旧 `WeappCompileCache`，仍显示英文）→ 3 页重采；mobile（`round13-media-recapture-mobile`）用已含修复的 3002 APK 重采 2 页。两端口径均显示中文兜底「账号已被锁定，请先解锁账号后再继续操作。」。

### F5 / F6（P3，已修 `57c853cb`；未重采对应图）

- **F5**：`40109`/`40121` 终态 revoke 后 socket `force:quit` 覆盖登录页原因 banner。**已修** `57c853cb`（revoke 前预记原因 + `forceQuitOnline` 不覆盖具体 notice，含真实 socket / 竞态测试）。`errors/40109-duplicate-auth-login-notice.png` / `40121-client-mismatch-login-notice.png` 仍是修复前在 2ad0d636 上 stub WebSocket 采的图，未在 57c853cb 上重采；`40123/40124/40127` 不受影响。
- **F6**：首访 `/auth` 偶发 40012 `Rsa Pub Key Not Found` → 启动 `sign` 超时 20s。**已修** `57c853cb`（`/aes-key` 40012 队列外重登记一次 + `heal.crypto:false` + Accept-Language resolver 归一）。重采仍用 2ad0d636 构建，spec 保留「`应用启动失败` → reload」兜底并实测触发 1 次；修复后未在 57c853cb 上复跑本 spec。

## 未采集清单（如实） {#gaps}

| 范围             | 未采集                                                                                                                            | 原因                                                                                                                                                              | 替代证据                                                                                                   |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Web+Desktop      | `40111`、`42900` 的**触发链**；`40099 + response-signature`、`40125–40129` 自愈序列                                               | 需构造 CAP 凭据形态 / 限流桶 / v3 环境；后续③只做 canonical 注入与页面渲染                                                                                        | `risk/cap.spec.ts`、`guard-matrix`、v3 单测 / `v3-e2e-full` 报告                                           |
| Web+Desktop      | OAuth 成功回调、OTP 自动注册（app realm）、**忘记密码 → OPAQUE 重置**、Desktop loopback / Electron 确认框、MFA 首次绑定（native） | 需真实外部 OAuth 账号 / 可达回调 / 真 Electron 壳；OTP 自动注册需 `newUserSignup=1` 的 native 入口；忘记密码重置的采集脚本在 OTP 登录后登出步骤受阻未跑通；不伪造 | 后续⑤ `round13-media-auth-web`（WebAuthn / QR 成功 / 邮箱 OTP）；`journey` E2E；既有真 Electron 壳登录证据 |
| Web+Desktop      | socket `force:quit` 的登录页 banner（`40102 forceQuitOnline` 同源）                                                               | 40109 / 40121 / 40123 / 40124 / 40127 原因 banner 已由后续③ canonical 注入采齐；socket 强踢由既有 journey E2E 覆盖，未单独截图                                    | `session-end` 单测 + `journey/force-quit.spec.ts`                                                          |
| miniapp + mobile | `40114` native 落点；`40102` 其它 `revokeReason`（`updatePass`/`userKickOther` 已采）                                             | 无 MFA 会话被 native post-login 守卫拦在登录页（提示去绑定），未形成非登录页 40114 落点                                                                           | Web 已真采 40114 / 40115；`40115` native 落点已真采；端单测                                                |
| mobile           | `40119` step-up 页                                                                                                                | mobile 当前无会调用 sensitive 守卫的真实 UI 入口（无改密 / 安全身份操作）；不伪造                                                                                 | Web VerifyAuth + miniapp `pages/step-up` 已真采；mobile 单测 / error-presentation                          |
| miniapp + mobile | `40116` / `40117` CAP 交互**网络序列**                                                                                            | native 为静默自动求解（WASM PoW / 隐藏 widget），无可见弹层；此次未录网络序列                                                                                     | 单测 / API spec；Web 有 40116 / 40117 真实弹窗截图                                                         |
| 三端             | 视频（mp4/webm）/ GIF                                                                                                             | 可选项目；该批优先认证流程截图、P3 旧图重采与索引 / evidence 收口，未录视频（Playwright recordVideo 未启用；不伪造动图）                                          | 逐步骤截图 + `capture-log` / envelope 序列                                                                 |

**68 个「有 UI」的生产码已全部有截屏**（`index.json.coverage.uiRequiredNotCaptured` 为空）：前 47 个见 [后续①](#web-expansion) 与上表，后 21 个（`40050–40066` 15 码、`40109` `40121` `40123` `40124` `40127` 5 码、`40605`）由 [后续③](#web-final) 补齐。其中 40064–40066 的 Web 图为 create 注入（自然产生方在桌面端），已在该节标明；不把它写成自然触发。

**`drill-only` 10 码**：`40100 40110 40402 40600 40666 40800 50003 50303 50400 50500` 无生产 throw（`40666` 风险过高只升级 CAP），只能 ErrorMap 演练；**不建 UI 影像**，矩阵里标 `drill-only`。`40666` 在 Web/native 都是仅 console。

## 脱敏与校验

- **脱敏**：无 token / 密码 / 验证码 / 真实邮箱手机 / 完整 deviceId / 密钥 / 内网 IP；mobile 登录页主截图的测试占位号码已遮盖；`40102` banner 图中该测试占位号可见（公开测试号 `13800138000`，非真实 PII）；后续③ 新增的 QR / 设备一键登录登录页截图右上角「演示凭据」弹层已用 `media/redact-web.py` 同位置遮盖；QR 确认页无演示弹层，ticket 是 `/qr/confirm#t=<占位票>` 的占位串（未进服务端）。
- **脱敏（后续⑤）**：OTP 验证码**只从测试库 Redis 读入内存**参与真实 verify（不打印、不进 `capture-log`、截图不显示）；验证码框在截图时留空；邮箱用 `example.test` 保留域 + `EMAIL_HOST=127.0.0.1:1`（不发真实邮件）；QR 成功流程的真实一次性 ticket 不落日志/截图；测试账号（`e2e-media-*`）finally 硬删。`capture-log*.json` 只记 envelope `code` / `msg`、白名单 `meta` 与界面文案（元数据在 `verification-artifacts/.../media/raw/**`，不入文档站）；不记 token / cookie / 请求体 / ticket / intent / verifier。
- **人工复核**：逐张看过 login / MFA / device 页 / 错误页截图；`/media/round13/index.json` 记录每个文件的 `sha256` / `bytes`；引用的文件都存在（`build-media-index.ts` 校验）。
- **可复跑**：见 `/media/round13/README.md` 与 `apps/e2e/scripts/round13-media/`；`media` project 只在 `--project=media` 显式注册，常规 E2E / CI 不带采集。
- **真实机制**：40606 / 40607 为 DB 真值 + 清缓存后由真实 DeviceGuard 拦截（非 mock）；40102 为管理员改密真实 revoke（Web） / RT 墓碑 + 清会话（mobile `userKickOther`）；40118 为 DB 锁定 + 清缓存后真实 LockGuard；40119 为真实 sensitive 守卫；40116 / 40117 为真实 CAP 守卫（40117：清 CAP 凭据但保留已处理风险标记 → 真实 40117；阻断 `/security/cap/**` 让无感刷新失败 → 回退交互 cap-widget → 求解重放）。
- **真实机制（后续⑤）**：WebAuthn 真实 `navigator.credentials` + CDP 虚拟认证器 + 服务端 options/verify + PG 落库（counter / last_used_at）；QR 成功全链路真实 ticket/scan/confirm/status/exchange；OTP 与忘记密码真实 send/verify + OPAQUE forget/start/finish（码来自测试库 Redis，不发真实邮件）；`app.auth.qrcode` 真实 PATCH 开启并 finally 恢复原值。

## 相关

[错误码总览](/content/errors/) ｜ [90 码 × 三套端矩阵](/content/errors/matrix) ｜ [流程总览](/content/flows/) ｜ [登录认证全流程](/content/flows/auth-login) ｜ [设备禁用 / 锁定流程](/content/flows/device-banned) ｜ [40102 / 40117 / 40119 关键交互](/content/flows/auth-interactions) ｜ [测试总览](/content/testing/)
