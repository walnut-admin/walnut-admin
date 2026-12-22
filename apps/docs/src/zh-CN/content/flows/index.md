---
docType: flow
owner: auth
---

# 流程总览

> **定位**：跨端认证与设备流程的入口——一次流程怎么走、失败分支落到哪个错误码、**三套端分别看到什么**、证据在哪。
> **读者**：前端 / 后端 / 测试 / 评审。
> **权威边界**：协议与签名约束看 [签名与加密体系](/content/shared/sign)；码语义看 [错误码总览](/content/errors/)；流程正文以代码为准。三套端 = **Web+Desktop 共用一套** / **miniapp** / **mobile**。

## 三套端怎么读

| 端          | 页面 / 路由 / 弹层                                                                                | 证据载体                                        |
| ----------- | ------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Web+Desktop | admin 同一构建；Desktop 只是 Electron 壳（loopback 代理、`admin-desktop` 端类型），UI 与 Web 共用 | Playwright 真实栈（Web 三模式）+ 真 Electron 壳 |
| miniapp     | 微信开发者工具真实构建；`pages/*`；`reLaunch` 返回栈                                              | DevTools automator 截图 + appservice CDP 网络   |
| mobile      | Capacitor Android（AVD）；`views/*` + hash 路由；`router.replace`                                 | AVD `adb` 截图 + WebView CDP 网络               |

三套端**共享策略与错误码，不共享 UI**：入口、弹层、路由、返回栈各自实现，但行为语义必须一致（[错误码 × 三套端矩阵](/content/errors/matrix)）。

## 流程导航

| 流程                  | 回答什么                                                                                                      | 页面 / 证据                                                                                                                                                                                                                                                                                                                |
| --------------------- | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **登录认证全流程**    | 登录页 → CAP → OPAQUE / OTP / OAuth / QR / loopback → MFA → 首页；登出 / 重登；三套端真实步骤                 | [登录认证全流程](/content/flows/auth-login)                                                                                                                                                                                                                                                                                |
| **设备被禁用 / 锁定** | 管理员 ban / lock 后，三套端如何落 `device-blocked` / `device-locked`、退出 / 重新检测 / 防循环 / 脱敏        | [设备禁用 / 锁定流程](/content/flows/device-banned)                                                                                                                                                                                                                                                                        |
| **关键交互**          | `40117` CAP 无感刷新失败重弹、`40119` step-up、`40102` 会话终止原因、`40118` 账号锁定、`40114/40115` MFA 落点 | [40102 / 40117 / 40119 关键交互](/content/flows/auth-interactions)                                                                                                                                                                                                                                                         |
| 其余认证流程          | 签名自愈 / sign recovery、QR 跨端、桌面 loopback、OAuth、WebAuthn、OTP、忘记密码完整重置等                    | [认证流程 · 后续⑤](/content/flows/auth-login#web-auth-flows)（WebAuthn / QR 成功 / OTP）与 [后续⑦](/content/flows/auth-login#web-auth2-flows)（忘记密码完整重置 + F5 真实 socket 重采）；本文末「覆盖与未采集」；机制见 [签名与加密体系](/content/shared/sign)、[登录与账号域](/content/backend/permissions/login-account) |

## 登录认证全流程（摘要）

```mermaid
flowchart TD
  OPEN["打开应用"] --> BOOT["设备 bootstrap<br/>device/initial + 签名握手"]
  BOOT --> LOGIN["登录：OPAQUE / OTP / OAuth / QR / loopback"]
  LOGIN -->|"风控要求"| CAP["CAP：Web 交互弹窗<br/>native 自动求解"]
  CAP --> MFA
  LOGIN --> MFA["MFA：TOTP / 备用码 / WebAuthn"]
  MFA --> HOME["会话建立：AT / RT + 设备信任 → 首页"]
  HOME --> REQ["业务请求"]
  REQ -->|"40101 / 40120"| REFRESH["silent refresh → 重放"]
  REQ -->|"40102"| NOTICE["登录页原因 banner / 设备页"]
  REQ -->|"40117 / 40119"| ACT["CAP 重弹 / step-up → 重放"]
  REQ -->|"40606 / 40607"| DEVICE["设备锁定 / 封禁页"]
  NOTICE --> LOGIN
```

三套端共用这条骨架；差异只在页面、弹层与返回栈。逐端步骤与分支见 [登录认证全流程](/content/flows/auth-login)，错误码落点见本文的「分支 → 错误码对照」。

| 步骤         | Web+Desktop                                                                     | miniapp                                                        | mobile                                                   |
| ------------ | ------------------------------------------------------------------------------- | -------------------------------------------------------------- | -------------------------------------------------------- |
| 登录页       | `/auth`：账号 + 密码 / OTP / 第三方登录；登录页一次性原因 banner                | `pages/login/index`：验证码 / 密码 / 微信 legacy               | `/login`                                                 |
| CAP          | `40116` 交互 `cap-widget` 弹窗；`40111` → `/not-allowed?type=capjsTokenInvalid` | 自动求解（WASM PoW），无可见弹层；`40111` inline               | 自动求解（隐藏 widget），无可见弹层                      |
| MFA          | `/mfa-verified` 选方式 + 输入；40114 → `/mfa-required`                          | `pages/mfa/index`（或登录页内联步骤）                          | 登录页 MFA 步骤 / `/login?step=mfa`                      |
| 2FA 首次绑定 | 登录后引导绑定 TOTP（journey J5–J10 有真机 E2E）                                | MFA 页按服务端状态                                             | 登录页 MFA 步骤                                          |
| 首页         | 侧边栏菜单 + 首页卡片（真实 `/auth/permissions` 驱动）                          | `pages/home/index`                                             | `#/home`                                                 |
| 登出 / 重登  | 页头登出 → 清态 → `/auth`；重登回首页                                           | 我的 / 退出 → `reLaunch` 登录页                                | 我的 / 退出 → `replace` 登录页                           |
| 证据         | [登录全流程](/content/flows/auth-login#web-desktop)（新采 + 真栈）              | [登录全流程](/content/flows/auth-login#miniapp)（真 DevTools） | [登录全流程](/content/flows/auth-login#mobile)（真 AVD） |

完整步骤、真实截图与「未采集」见 [登录认证全流程](/content/flows/auth-login)。

## 设备禁用 / 锁定流程（摘要） {#device-banned}

> 三套端共用语义：**封禁 40607 → `/device-blocked`（退出 + 联系管理员，无重新检测）**；**锁定 40606 → `/device-locked`（重新检测 + 退出 + 联系管理员）**。设备号页面只显示脱敏值。

```text
管理员 ban / lock（服务端落 sys_device.banned / locked）
  → 受害设备下一次 device-guarded 请求或 refresh 收到 40607 / 40606
  → request: forbidden → 端 effects.onForbidden
  → Web: router.replace('/device-blocked' | '/device-locked')
    miniapp: wx.reLaunch('/pages/device-blocked/index' | '/pages/device-locked/index')
    mobile: router.replace('/device-blocked' | '/device-locked')
  → 退出登录：清本地会话 → 登录页一次性原因 banner（不再盲登）
  → 锁定态「重新检测」：仅用户点击 → 清设备页状态 → 回被拦路径（仍锁 → 再次 40606 → 留在设备页）
  → 40102 + revokeReason=deviceBanned 同样落 device-blocked（不落登录页 banner）
```

| 端          | 页面                                                                          | 关键动作                                                                              |
| ----------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Web+Desktop | `/device-blocked`、`/device-locked`（静态公开路由；防循环守卫）               | 退出：blocked 只清本地 / locked 走 signout；重新检测仅 locked；联系管理员展示脱敏编号 |
| miniapp     | `pages/device-blocked`、`pages/device-locked`（hidden、`requiresAuth:false`） | `reLaunch` + 1.5s 去抖；退出只清本地；重新检测发一次受保护请求                        |
| mobile      | `/device-blocked`、`/device-locked`（守卫白名单）                             | `replace`；退出 `clearSession`；重新检测仅用户触发                                    |

真实影像与步骤见 [设备禁用 / 锁定流程](/content/flows/device-banned)。

## 关键交互（摘要） {#interactions}

| 交互                  | 一句话结论                                                                                                                                                                                              | 详情                                                              |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `40117` CAP 刷新失败  | Web：无感刷新空 token / 抛错 → 回退**交互 CAP**（与 40116 同一单飞），成功重放 1 次；native 仍静默自动求解                                                                                              | [关键交互 · 40117](/content/flows/auth-interactions#cap-40117)    |
| `40119` step-up       | 有 `challengeId` → Web VerifyAuth 弹窗 / native step-up 页 → `/security/sensitive/verify` 换一次性 ticket → 带 `X-Sign-Ticket` 重放 1 次；无 → sign-recovery                                            | [关键交互 · 40119](/content/flows/auth-interactions#step-up)      |
| `40102` 会话终止原因  | 13 个 `revokeReason` + 6 个终态码 → `describeSessionEndNotice` → 登录页一次性 banner；`40109/40121/40123/40124/40127` 已逐个注入采集；`deviceBanned` → 设备页；`rotate` / `rotation_in_progress` 不展示 | [关键交互 · 40102](/content/flows/auth-interactions#session-end)  |
| `40118` 账号锁定      | Web 复用 `/lock` + `AccountLockBanner`；native 专用锁定页；不自动重试                                                                                                                                   | [关键交互 · 40118](/content/flows/auth-interactions#account-lock) |
| `40114` / `40115` MFA | 登录页内联；非登录页 Web 走 `/mfa-required` `/mfa-verified`；miniapp `pages/mfa`；mobile `/login?step=mfa`                                                                                              | [关键交互 · MFA](/content/flows/auth-interactions#mfa)            |

## 证据覆盖与未采集（如实口径）

- **已采影像**：共 **169 项 / 76 个码**（Web+Desktop 137 / miniapp 16 / mobile 16；`source`: `real` 100 / `injected-response` 62 / `page-render` 4 / `real-tampered` 3，含后续⑧ network capture）。**Web 68/68 个 UI 生产码 docs 内嵌**；P3 修后的 32 张 toast 与 native `40118` 已重采；F5 会话终态 5 码已去 WebSocket stub 在真实 socket 下重采；后续⑧ 在 v3-only 下重采登录 / MFA / 首页 + 40099 / 40127 / 40128 真实失败图（含 F-V3-1 修复后 40125 自愈真图），并为 40112 / 40113 / 40125 / 40126 / 40101 / 40120 补真实网络证据。
- **四端口径（as-of `2026-12-22` / `eaf043240`）**：Web 68/68 个 UI 生产码 docs 内嵌（32 张 toast 见 [Web toast 证据](/content/errors/evidence-web-toasts)，v3 见 [v3 证据](/content/errors/evidence-v3)）；Desktop 逐码直采 0；miniapp 真采 6 码、mobile 5 码（UI 各缺 61），见 [四端证据缺口](/content/errors/evidence-native)。
- **覆盖明细**：三套端登录 / MFA / 首页与设备页；Web 32 个 toast 注入码、5 条 not-allowed 触发链、`40114` / `40115` / `40116` / `40117` / `40118` / `40119` / `40605`；QR 登录 + 设备一键登录 15 码；会话终态 5 码 banner（真实 socket 重采）；WebAuthn、QR 跨端成功、邮箱 OTP、忘记密码完整重置 7 张；后续⑧ v3 真端（40112 / 40113 / 40125 / 40126 / 40127 / 40128 / 40099 / 40101 / 40120 / 40111 / 42900，40129 reserved 不产生；F-V3-1 已修 `ee441cac1` 并真验）。逐图 / 来源 / 未采项见 [影像归档](/content/errors/evidence#coverage)。
- **未采集 + 原因**：`40011` / `40012` 换钥重签、`40101` / `40120` 浏览器 UI 路径（仅 probe + refresh 自愈）、OAuth 成功回调 / OTP 自动注册（app realm）/ Desktop loopback 真握手 / Electron 原生确认框、native `40114`、mobile `40119`、miniapp/mobile v3 真端回归（DevTools / AVD 未启动）、视频。详见 [影像归档 · 未采集清单](/content/errors/evidence#gaps)，均标注原因与可替代证据，**不用 mock 截图冒充真实 UI**。

## 相关

[登录认证全流程](/content/flows/auth-login) ｜ [设备禁用 / 锁定流程](/content/flows/device-banned) ｜ [40102 / 40117 / 40119 关键交互](/content/flows/auth-interactions) ｜ [错误码总览](/content/errors/) ｜ [错误码影像归档](/content/errors/evidence) ｜ [签名与加密体系](/content/shared/sign) ｜ [测试总览](/content/testing/)
