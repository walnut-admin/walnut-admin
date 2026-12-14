# 微信生态接入现状评估（Web / 桌面 / 小程序）

> **2026-12-12 方向变更（优先于全文）**：所有者已拍板不再依赖微信外部登录；微信开放平台网站应用、
> Web 微信 OAuth、手机号快速验证、微信扫码登录全部取消。本篇保留为 **2026-12-11 评估快照**，
> 文内「可接入 / 建议接入」不再代表当前方案；现状见 [权限与认证路线图](../roadmap/auth.md)
> 与 [自建扫码登录调研](../industry-research/self-built-qr-login-research.md)。基础 openid 能力保留，
> 默认关闭，只维护不扩展。

> **状态：评估快照 · 2026-12-11**。本篇只做只读盘点：回答「现有登录与二维码实现是什么、
> 微信生态接入的落点在哪、差距有多大」。**不改代码、不改侧边栏、不 commit/push**。
>
> **口径**：
>
> - 「已提交基线」= `HEAD fcbf6e3b`；「工作区」= 当前 `git status` 可见的并行 Agent 改动。
>   两者结论不同时，本篇会分别标注，**不要把工作区半成品当成已上线能力**。
> - 「可用」只表示代码路径存在、有测试或文档证据；真实微信网络、真机 LNA、桌面 OAuth
>   回调等未在本评估中运行的部分，一律标注「需真机/联调验证」。
> - 路径尽量精确到文件与行号；行号以当前工作区文件为准，后续改动可能漂移。

## 0. 状态与基线

### 0.1 两个基线

| 维度               | 已提交基线（`fcbf6e3b`）                                   | 当前工作区（并行 Agent）                                                                                                          |
| ------------------ | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| 微信后端           | **零实现**：无表、无配置、无模块、无 `openid/unionid` 字段 | 已有 Batch A 半成品：`sys_user_wechat` 表/实体/仓库、`app-user` 角色、`app.auth.wechat` 设置、`WECHAT_*` 契约、`WechatApiService` |
| 微信 HTTP 面       | 无                                                         | **仍无**：没有 `wechat.controller.ts`，没有 `WechatAuthService`/`WechatTicketService`，没有模块接线                               |
| Web/PC 微信登录    | 无                                                         | **仍无**：没有网站应用配置、没有 `/auth/wechat/web/*`、没有 SSE 事件、没有前端入口                                                |
| 二维码登录         | 只有占位组件（指向百度）                                   | 同左，未改动                                                                                                                      |
| 小程序登录入口     | OPAQUE 客户端实现存在，但运行期与端白名单双重阻断          | 同左，另补了设备登记、RT body/header、40121-40124 终态处理                                                                        |
| app realm 默认角色 | 无；app realm 自助注册在建号前 40108                       | 已有 `app-user` 常量/seed/迁移，`createForAuthUser` 按 realm 授予；40108 闸已替换                                                 |

> **工作区未提交的微信相关新增**（均不是已提交能力）：
>
> - `apps/server/libs/identity/src/user_wechat/`（实体、仓库、模块）
> - `apps/server/apps/api/migrations/1793490000000-AuthWechatMiniapp.ts`
> - `apps/server/libs/auth/src/modules/wechat/wechat-api.service.ts` 与其单测
> - `apps/server/libs/config/src/validation.ts` / `auth.config.ts` 的 `WECHAT_MINIAPP_*`
> - contract 的 `AuthRoutes.WECHAT*`、40131-40136、`WECHAT` 登录类型、`SIGN_MINIAPP*`
> - `apps/server/libs/const/src/app/{cache,setting}.ts` 的微信缓存键/设置键
> - `apps/server/libs/exceptions/src/business/auth.ts` 的 40131-40136 异常类
> - seed 的 `app-user`、`app.auth.wechat`
>
> 这些文件在工作区里可以单独跑单测，但**没有进入 `SysAuthModule` / `AuthHttpModule` 的
> imports**，也没有 controller，因此运行时不可达。

### 0.2 本评估的结论边界

- 未启动 Nest 应用、未连真实 PG/Redis 执行业务用例；只运行了文档门禁（见文末）。
- 未访问微信官方接口；微信接口事实以仓库内两份调研文档与官方链接为准。
- 桌面端「OAuth 弹窗在系统浏览器打开后 state 设备绑定失败」是**按代码推断**，需真机验证。
- 工作区仍在被并行 Agent 修改；涉及「工作区已有」的条目，合并前需以最终提交复核。

## 1. 现有登录矩阵

### 1.1 统一模型

三维身份契约在 `packages/platform-any/contract/src/client.ts`：

- `realm`：`admin` / `app`（第 15-19 行）。
- `clientType`：`admin-web` / `admin-desktop` / `miniapp` / `mobile-app`（第 24-28 行）。
- 映射：`admin-* → admin`，`miniapp` / `mobile-app → app`（`getRealmByClientType`）。
- 浏览器 / 桌面壳走 HttpOnly cookie；原生端走 header/body（`packages/platform-any/contract/src/cookie.ts:27-34`）。

服务端解析在 `apps/server/libs/auth/src/modules/client/client-context.ts`：

- `resolveClientContext`：header `x-client-type` → body `clientType` → query → 默认 `admin-web`（第 63-85 行）。
- 登录入口白名单：`assertEndpointClientAllowed`（第 102-109 行）。
- RT 是否回 body：只看 **RT 行的 `client_type`**（第 93-95 行）。

### 1.2 登录方式清单

| 方式                    | 前端入口                                                                                                                         | 后端端点                                                                                                                                                         | Token 交付                                                                                                                            | clientType / realm                                                                                                           | 现状                                                                                        |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| OPAQUE 账号口令         | `apps/admin/src/views/auth/src/common/opaque.vue`，tab `account`（`apps/admin/src/views/auth/src/index.vue:52-59`）              | `POST /auth/opaque/user/login/start`、`/finish`、`/client-error`（`apps/server/apps/api/src/modules/auth/modules/opaque/user/opaque.user.controller.ts:93-211`） | AT + `sessionKey` 在 body；RT jti 写 HttpOnly 签名 cookie `RT_JTI`（`apps/server/libs/auth/src/modules/cookie/cookie.service.ts:16`） | 入口只允许 `admin-web` / `admin-desktop`（同文件第 189 行）；realm `admin`                                                   | 可用                                                                                        |
| 邮箱 OTP                | `apps/admin/src/views/auth/src/common/email.vue`                                                                                 | `POST /auth/otp/send`、`/auth/otp/verify`                                                                                                                        | 同上                                                                                                                                  | 只允许 `admin-web` / `admin-desktop`（`otp.controller.ts:62,88`）；realm `admin`                                             | 可用                                                                                        |
| 短信 OTP                | `apps/admin/src/views/auth/src/common/SMS.vue:42-58`                                                                             | 同上                                                                                                                                                             | 同上                                                                                                                                  | 同上                                                                                                                         | 可用                                                                                        |
| Google FedCM            | `apps/admin/src/views/auth/src/hooks/useGoogleOneTap.ts:6-29`；`shared/other.vue` 的 google 图标                                 | `POST /auth/google`                                                                                                                                              | 同上                                                                                                                                  | 只允许 `admin-web` / `admin-desktop`（`apps/server/libs/auth/src/modules/google/google.strategy.ts:109-110`）；realm `admin` | 可用（需 Google 配置）                                                                      |
| GitHub OAuth            | `shared/other.vue` 的 github 图标 + 弹窗 + SSE（第 69-121 行）                                                                   | `GET /auth/oauth/github/url`、`/callback`、`/sse/:fp`（`apps/server/apps/api/src/modules/auth/modules/oauth/github/github.controller.ts:119-320`）               | callback 内签发 AT/RT；AT + `sessionKey` 经 SSE 投递；RT 写 cookie                                                                    | 只允许 `admin-web` / `admin-desktop`（`github.guard.ts:35-36`）；realm `admin`                                               | 代码可用；真实 IdP 未进回归                                                                 |
| Gitee OAuth             | 同上（`shared/other.vue` gitee 图标）                                                                                            | `GET /auth/oauth/gitee/{url,callback,sse/:fp}`                                                                                                                   | 同上                                                                                                                                  | 同上                                                                                                                         | 代码可用；真实 IdP 未进回归                                                                 |
| MFA（TOTP / WebAuthn）  | `/mfa-required`、`/mfa-verified`（`apps/admin/src/router/routes/mainout.ts:145-163`；`apps/admin/src/views/error/MfaRequired/`） | `GET /auth/mfa/status`、`POST /auth/mfa/verify`、`POST /system/user/mfa/totp/verify`、`POST /system/user/mfa/webauthn/authenticate/verify`                       | AT body + 轮换后的 RT cookie                                                                                                          | 继承当前会话 `ct`                                                                                                            | 可用（登录后二次验证，不是独立登录方式）                                                    |
| 扫码登录                | `apps/admin/src/views/auth/src/common/QR.vue`，tab `QR`（`src/index.vue:79-86`）                                                 | **无**                                                                                                                                                           | **无**                                                                                                                                | **无**                                                                                                                       | 占位：二维码指向 `https://www.baidu.com/`（`QR.vue:10`）                                    |
| 小程序微信一键 / 手机号 | **无**                                                                                                                           | 契约有 `AuthRoutes.WECHAT_*`（`packages/platform-any/contract/src/routes.ts:61-67`），但**无 controller**                                                        | 设计为 body `refreshToken`（非浏览器 RT 行）                                                                                          | `miniapp` / `app`                                                                                                            | 未实现                                                                                      |
| 小程序 OPAQUE           | `apps/miniapp/src/pages/login/index.vue:120-143`                                                                                 | 同 OPAQUE 端点                                                                                                                                                   | body `refreshToken`（设计）                                                                                                           | `miniapp` / `app`                                                                                                            | 客户端 4 步实现存在，但运行期无标准 WebAssembly、服务端 `login/finish` 入口 40122，双重阻断 |
| 桌面端                  | 与 Web 同一套 admin UI，经 loopback 承载                                                                                         | 同 Web（`/api` 反代）                                                                                                                                            | cookie（Set-Cookie 去 Domain）                                                                                                        | loopback 反代把 `admin-web` 纠正为 `admin-desktop`；realm `admin`                                                            | OPAQUE 登录 smoke 通过；OAuth 回调存在设备绑定风险（见 §2.4）                               |

### 1.3 关键结论

1. **已提交基线只有 admin realm 的浏览器/桌面壳登录**：OPAQUE、OTP、Google、GitHub、
   Gitee、MFA。所有登录入口都用 `assertEndpointClientAllowed([admin-web, admin-desktop])`
   把自己锁在 admin realm。
2. **没有微信登录、没有 Web 扫码登录、没有小程序可用登录**。
3. **小程序内核（device / RT / 刷新 / 踢人 / 绝对过期）已就绪**，缺的是「入口 + 微信凭证 +
   签名通道 + app realm 账号轴」。
4. **二维码登录是产品级零基础**，只留下一个功能开关、一个占位 tab、一个指向百度的二维码组件，
   以及历史登录日志类型 `qrcode`（见 §4）。

## 2. Web / 桌面登录 UI 结构与可扩展点

### 2.1 页面结构

| 层          | 文件                                                     | 职责                                                                                     |
| ----------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| 页面壳      | `apps/admin/src/views/auth/index.vue`                    | 左右分栏、背景、标题、把 `AuthFormTab` 放进卡片；无认证逻辑                              |
| tab 容器    | `apps/admin/src/views/auth/src/index.vue`                | `n-tabs`，按后端公开设置显隐 `account` / `SMS` / `email` / `QR` 四个 pane（第 52-86 行） |
| 账号口令    | `apps/admin/src/views/auth/src/common/opaque.vue`        | 表单 → `userStoreAuth.AuthWithOpaque`；忘记口令入口                                      |
| 短信        | `apps/admin/src/views/auth/src/common/SMS.vue`           | 国家码 + 手机号 + 验证码 → `AuthWithPhoneNumber`                                         |
| 邮箱        | `apps/admin/src/views/auth/src/common/email.vue`         | 邮箱 + 验证码 → `AuthWithEmailAddress`                                                   |
| 扫码        | `apps/admin/src/views/auth/src/common/QR.vue`            | **占位**：`WQRCode` 展示百度 URL                                                         |
| 第三方      | `apps/admin/src/views/auth/src/shared/other.vue`         | GitHub / Gitee / Google 图标；OAuth 弹窗 + SSE；Google One Tap                           |
| Google hook | `apps/admin/src/views/auth/src/hooks/useGoogleOneTap.ts` | `vue3-google-signin` 的 `useOneTap`，成功后调 `AuthWithGoogleFedCM`                      |

### 2.2 第三方登录 / OAuth 弹窗 / SSE

`shared/other.vue` 是 Web 端第三方登录的唯一接缝：

- 图标表 `iconArr` 只有 `github` / `gitee` / `google`（第 46-67 行）。
- `onOAuth(type)`：先调 `/url` 拿授权地址，`openOAuthWindow` 开弹窗，再对
  `/auth/oauth/<provider>/sse/<fingerprint>` 建 `EventSource`（第 69-121 行）。
- SSE 成功帧带 `accessToken` + `sessionKey`，前端调
  `userStoreAuth.ExecuteCoreFnAfterAuth`（`apps/admin/src/store/modules/user/user-auth.ts:206-246`）。
- `onClick` 里已有 `['wechat', 'alipay', 'qq']` 的 **WIP 分支**（第 124-127 行），
  但 `iconArr` 没有 wechat，所以该分支当前不可达。
- SSE 事件契约只有 `token:gitee` / `token:github`（`packages/platform-any/contract/src/sse.ts`），
  没有 `token:wechat`。

服务端 OAuth 样板（GitHub）：

- `/url`：解析 `clientContext`，只允许 `admin-web` / `admin-desktop`，用
  `OAuthStateService.issueState(lang, deviceId, clientType)` 签发 state
  （`github.controller.ts:119-135`）。
- `/callback`：`@WalnutAdminGuardSignFree()` + `@WalnutAdminGuardJwtFree()`，guard 验 state
  （签名、一次性 nonce、deviceId 绑定）后换 code；`generateAuthTokens` 签发会话；
  RT jti 写 cookie；AT + sessionKey 投递到 `oauth/github/device/<deviceId>` 频道
  （第 137-269 行）。
- `/sse/:fp`：`@Sse`，频道键由签名 device cookie 推导，URL 的 `:fp` 仅为兼容
  （第 305-320 行）。
- 结果页 `OAUTH_DONE_HTML` 是静态 HTML，只负责关窗（`apps/server/apps/api/src/modules/auth/modules/oauth/oauth-done.page.ts`）。

**可复用性**：`OAuthStateService` 与 provider 无关；`generateAuthTokens`、`AuthCookieService`、
`AppTechSseService`、`OAUTH_DONE_HTML` 都可以直接给微信网站应用复用。**不需要新造会话体系**。

### 2.3 错误码处理

`apps/admin/src/utils/http/interceptors/response/interceptor.ts` 是统一分流点：

- 40101 / 40120 → 刷新并重放（第 98-107 行）。
- 40102 → 本地登出（第 116-120 行）。
- 40121-40124 → 终态登出（第 123-133 行）。
- 40114 → 切 `/mfa-required`（第 203-209 行）。
- 40115 → 切 `/mfa-verified`（第 211-217 行）。
- 40118 → 切锁屏（第 219-225 行）。
- 40119 → 敏感操作二次验证（第 227-243 行）。

小程序侧只处理了 40101 / 40120 / 40121-40124 / 40102（`apps/miniapp/src/http/axios-client.ts:51-74`），
**没有** 40114 / 40118 / 40119 分支；微信登录若沿用 app realm 且账号有 MFA / 锁屏，
需要补客户端语义。

### 2.4 桌面端 loopback / preload / 登录链路

| 组件                 | 文件                                      | 行为                                                                                       |
| -------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------ |
| loopback 服务        | `apps/desktop/src/main/loopback.ts:19-28` | `127.0.0.1:<随机端口>` 静态承载 admin dist；`/api` → 后端；`/socket` → socket 上游         |
| 端声明纠正           | 同文件第 213-218 行                       | `/api` 缺失或 `admin-web` → `admin-desktop`                                                |
| 同源信任信号         | 同文件第 194-206 行                       | 仅当浏览器 Origin 恰为 loopback 页面时注入 `x-walnut-loopback-origin`                      |
| Set-Cookie 去 Domain | 同文件第 400-404 行                       | 保留 Secure/HttpOnly/SameSite/Path/Max-Age                                                 |
| 窗口安全             | `apps/desktop/src/main/security.ts:72-98` | `will-navigate` 只允许 loopback；`setWindowOpenHandler` 默认拒绝，https 外链交给系统浏览器 |
| 持久化分区           | `apps/desktop/src/main/window.ts:8-11`    | `persist:desktop`，重启保留 cookie/localStorage                                            |
| preload              | `apps/desktop/src/preload/index.ts:15-30` | 只暴露 `getVersion` / `getEnvironment` / `notify`，无认证能力                              |
| deep link            | `apps/desktop/src/main/deeplink.ts:13-38` | 注册 `walnut-admin://`，当前只聚焦主窗 + 日志，无业务路由                                  |

**桌面端的关键风险（按代码推断）**：

1. `shared/other.vue` 的 OAuth 弹窗在桌面壳里会被 `setWindowOpenHandler` 拦下并交给
   **系统浏览器**；系统浏览器没有 loopback 页面的签名 device cookie。
2. OAuth `state` 在 `/url` 时绑定的是桌面 loopback 页面的 deviceId；callback 在系统浏览器里
   到达后端时，`OAuthStateService.consumeState` 要求「本请求 deviceId === 签发时 deviceId」，
   两者不一致会 40000。
3. 因此现有 GitHub/Gitee 的「弹窗 + SSE」在桌面上**很可能不可用**，微信网站应用若照搬同样
   形态也会失败。桌面端应改为「系统浏览器授权 + 一次性 ticket + 自定义协议/loopback 兑换」，
   或直接在 loopback 页面内渲染二维码并走「扫码 → 轮询/SSE → 兑换」的 ticket 流程。
4. Electron 的 `setPermissionRequestHandler` 只放行 `notifications`（`apps/desktop/src/main/security.ts:47-64`）；
   若内置 Chromium 把微信快速登录的 Local Network Access 走权限回调，需要为目标 Electron
   版本单独放行并真机验证。

### 2.5 前端可扩展点汇总

| 目标             | 现有接缝                                                        | 需要做的事                                                                  |
| ---------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Web 扫码入口     | `QR` tab + `getQrcodeEnabled`（`app-setting-backend.ts:23-25`） | 替换 `QR.vue` 的百度占位；新增 API / SSE / 状态机；默认开关保持 0           |
| Web 第三方图标   | `shared/other.vue` 的 `iconArr` 与 `onClick`                    | 增加 wechat 图标与 handler；现有 WIP 分支可复用文案但不可达                 |
| OAuth 弹窗 / SSE | `onOAuth` + `openOAuthWindow` + `EventSource`                   | 复用给网站应用微信登录；新增 `token:wechat` 事件；注意桌面系统浏览器差异    |
| 桌面回调         | loopback + deep link + `persist:desktop`                        | 新增 ticket 兑换端点与协议路由；不要依赖公网 callback 给 loopback 种 cookie |
| 错误码           | `response/interceptor.ts`                                       | Web 增加 40131-40136 分支；小程序增加 MFA/锁屏语义                          |
| i18n             | `sys_locale` seed（DB 语言包）                                  | 新增「微信登录 / 请扫码 / 已扫描待确认 / 二维码过期 / 未绑定」              |
| 功能开关         | `app.auth.qrcode`（已有）、`app.auth.wechat`（工作区，小程序）  | 二选一作为 Web 总开关，不要同时维护两个含义重叠的开关                       |

## 3. 小程序落点

### 3.1 已有管道

| 能力        | 文件                                                                                  | 状态                                                                                   |
| ----------- | ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| 设备登记    | `apps/miniapp/src/api/device.ts:54-68`                                                | 有 deviceId 复用；无则 `POST /system/device/initial`，落 storage；后续带 `x-device-id` |
| 请求头      | `apps/miniapp/src/http/axios-client.ts:138-164`                                       | 固定 `x-client-type: miniapp`；带 AT / deviceId；刷新/登出才带 `x-refresh-token`       |
| 刷新        | 同文件第 116-136 行                                                                   | `/auth/refresh` 单飞；非浏览器响应体轮换 RT；失败清会话回登录                          |
| 终态错误    | 同文件第 51-74、172-229 行                                                            | 40101/40120 刷新；40102/40121-40124 清态回登录                                         |
| 本地凭据    | `apps/miniapp/src/api/auth-token.ts:156-177`                                          | AT/RT/deviceId 分键；`clearAuthSession` 清 AT + RT（第 224-228 行）                    |
| 路由守卫    | `apps/miniapp/src/pages/login/guard.ts:32-40`；`apps/miniapp/src/app.vue` 的 `onShow` | 冷启动 / 回前台 / 页面 onShow 三层                                                     |
| OPAQUE 4 步 | `apps/miniapp/src/api/auth.ts:217-291`                                                | 客户端实现完整；但 `isOpaqueRuntimeSupported`（第 90-103 行）在微信运行期恒 false      |
| 登录页      | `apps/miniapp/src/pages/login/index.vue:120-143`                                      | 表单 → `loginWithOpaque`；错误分支见第 85-118 行                                       |

### 3.2 当前阻断

1. **运行期**：微信小程序没有标准 `WebAssembly`（只有 `WXWebAssembly`），OPAQUE 的
   `@serenity-kit/opaque` 内联 WASM 无法加载；`isOpaqueRuntimeSupported()` 恒 false。
2. **服务端入口**：OPAQUE `login/finish` 只允许 `admin-web` / `admin-desktop`
   （`opaque.user.controller.ts:189`），声明 `miniapp` 直接 40122。
3. **OTP 入口**：发送和校验都只允许 `admin-web` / `admin-desktop`
   （`otp.controller.ts:62,88`），小程序无法用 OTP 兜底。
4. **签名通道**：`app/miniapp` 策略是 `require_device=true`、`require_sign=true`
   （`1793440000000-MultiClientKernel.ts:96`）；但 `SignGuard` 只从 `DEVICE_ID` cookie 读
   deviceId（`apps/server/libs/guards/src/guards/sign.guard.ts:214`），没有原生端
   `x-device-id` + signKey 分支；小程序 `axios-client.ts` 也没有任何签名头。
   即使登录成功，后续业务请求也会 40112。
5. **账号轴**（已提交基线）：app realm 自助注册在建号前 40108；工作区已替换为
   `app-user` 默认角色，但尚未提交/未做 HTTP 集成测试。

### 3.3 工作区微信半成品（Batch A）

| 层              | 内容                                                                                                                                                                                | 是否接线                                                                  |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| 数据            | `sys_user_wechat` 实体/仓库/模块（`apps/server/libs/identity/src/user_wechat/`）；迁移 `1793490000000-AuthWechatMiniapp.ts`                                                         | `SysUserWechatModule` 已进 `identity.module.ts`；无 HTTP 消费方           |
| 账号            | `app-user` 常量（`apps/server/libs/const/src/role/index.ts:30-40`）、seed、迁移；`createForAuthUser` 按 realm 授予（`user.shared.service.ts:48-80`）；40108 闸替换（第 233-260 行） | 已有单测 `user.shared.authz.spec.ts`；无 HTTP 集成测试                    |
| 配置            | `WECHAT_MINIAPP_APPID/SECRET/API_BASE_URL/TIMEOUT_MS`（`apps/server/libs/config/src/validation.ts:216-232`、`auth.config.ts:59-65,122-128`）                                        | 已进 `auth` 配置命名空间                                                  |
| 微信 API 客户端 | `apps/server/libs/auth/src/modules/wechat/wechat-api.service.ts`：`code2Session`（199）、`getAccessToken`（234）、`getPhoneNumber`（282）；单测覆盖错误映射/缓存/watermark/脱敏     | **未进 `SysAuthModule` / `libs/auth/src/index.ts`**；无 module/controller |
| 契约            | `AuthRoutes.WECHAT*`、40131-40136、`WECHAT` 日志类型、`SIGN_MINIAPP*`                                                                                                               | 快照已更新；无对应 OpenAPI operation                                      |
| 设置/缓存       | `app.auth.wechat`（`setting.ts:119-130`、`cache.ts:92`）；`AUTH:WECHAT:BIND_TICKET` / `AUTH:WECHAT:ACCESS_TOKEN`（`cache.ts:36-38`）                                                | 配置读取已就绪；无 ticket 服务                                            |
| 异常            | 40131-40136 异常类（`apps/server/libs/exceptions/src/business/auth.ts:230-290`）                                                                                                    | 已导出；无 controller 使用                                                |

**结论**：小程序微信登录目前是「数据与 API 客户端就绪、业务流程与 HTTP 面缺失」。
`POST /auth/wechat/login` 在运行时仍是 404，不是 401 或 503。

## 4. 二维码现状

### 4.1 判定：产品级零基础

| 线索          | 位置                                                                                                                                                 | 性质                                                      |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| 功能开关      | `app.auth.qrcode`（`apps/server/db/seed/app_setting.json:49`；`apps/server/libs/const/src/app/cache.ts` 的 `APP_AUTH_QR`；`setting.service.ts:115`） | 只控制表单显隐；默认 `0`                                  |
| 公开设置      | `GET /app/setting/public` 的 `auth.qrcode`（`apps/server/libs/app-domain/src/setting/setting.service.ts:115`）                                       | 前端 `getQrcodeEnabled`（`app-setting-backend.ts:23-25`） |
| 登录 tab      | `apps/admin/src/views/auth/src/index.vue:79-86`                                                                                                      | `getQrcodeEnabled` 为真才显示                             |
| 二维码组件    | `apps/admin/src/views/auth/src/common/QR.vue:10`                                                                                                     | `getUrl()` 返回 `https://www.baidu.com/?t=...`            |
| 渲染组件      | `apps/admin/src/views/auth/src/common/QR.vue:23-30`；`packages/platform-web/ui/composite/src/components/QRCode/index.vue`                            | naive-ui `NQrCode` 封装，支持过期/刷新/成功态             |
| 日志类型      | `packages/platform-any/contract/src/audit.ts:22` 的 `QR: 'qrcode'`；`InitSchema.ts:529` 的 CHECK 含 `qrcode`                                         | 历史值；**无生产写入方**                                  |
| `qrcode` 依赖 | `apps/server/package.json:118`；只被 `apps/server/libs/identity/src/user_mfa/totp/totp.service.ts:14` 用于 TOTP otpauth QR                           | 与登录二维码无关                                          |

**没有**：

- 没有二维码登录 route / controller / service / DTO。
- 没有 ticket / state 表或 Redis key（`apps/server/libs/const/src/app/cache.ts` 里没有 QR 键）。
- 没有轮询接口、没有 SSE 事件、没有状态机（`PENDING/SCANNED/CONFIRMED/CONSUMED/EXPIRED`）。
- 没有小程序扫码端、没有确认页、没有 Web 兑换端点。
- 没有二维码相关的 API/集成/E2E 测试。

**可复用但不足以称为基础**：`WQRCode` 组件、`app.auth.qrcode` 开关、`app.auth.qrcode` 的
公开设置字段。把开关打开只会让用户看到一个指向百度的二维码，属于不可上线状态。

## 5. 微信账号模型现状

### 5.1 `sys_user_oauth`：不适合承载微信

- 实体：`apps/server/libs/identity/src/user_oauth/entity/user-oauth.entity.ts`。
  - `provider varchar(16)`（第 22 行）、`provider_id text`（第 25-26 行）。
  - 唯一索引 `(provider, provider_id)`（第 11 行）。
  - **没有** `app_id` / `unionid` / `last_login_at`。
- CHECK：`InitSchema.ts:479` 仅允许 `google-one-tap`、`gitee`、`github`。
- contract：`packages/platform-any/contract/src/identity.ts:76-86` 同样只有三值。
- 结论：不要为了微信去扩这个 CHECK；`provider_id` 放 openid 会丢 unionid，放 unionid 会丢
  appid 维度，多小程序场景无法表达。

### 5.2 `sys_user_wechat`：工作区已建，未提交

- 实体：`apps/server/libs/identity/src/user_wechat/entity/user-wechat.entity.ts`。
  - `user_id`、`app_id`、`openid`、`unionid`、`status`、`last_login_at`、时间戳。
  - 唯一 `(app_id, openid)`（第 15 行）；`user_id`、`unionid` 普通索引。
  - **刻意没有 `session_key` 列**。
- 仓库：`apps/server/libs/identity/src/user_wechat/repo/user_wechat.repo.service.ts`。
  - `findByAppIdAndOpenId`、`findByUserId`、`findByUnionId`、`bind`、`unbind`、
    `touchLastLogin`、`existsByUserIdType`。
- 迁移：`apps/server/apps/api/migrations/1793490000000-AuthWechatMiniapp.ts:35-50`。
- 局限：
  - 表没有 `realm` 列；要区分 admin 用户与 app 用户，必须 join `sys_user.realm` 并按
    `app_id` 过滤。
  - `unionid` 不是全局唯一（多小程序场景同一 unionid 多行），跨应用归并只能靠服务层规则。
  - 没有 `nickname/avatar`；若产品要展示微信资料，需要另加列或另表（本评估不建议现在做）。
  - 无 PG 集成测试、无绑定/解绑测试。

### 5.3 `sys_user_identity`：手机号可复用，但有并发唯一性缺口

- 实体：`apps/server/libs/identity/src/user_identity/entity/user-identity.entity.ts`。
  - `type`：`phoneNumber` / `emailAddress` / `idCard` / `password`。
  - `value` AES-256-GCM 密文；`value_hash` HMAC 查找键；`masked_value` 展示掩码。
  - `verified` / `verified_at` / `is_primary` / `status` / `metadata`。
- 索引：`InitSchema.ts:415-416`：
  - 唯一 `(user_id, type, purpose)`；
  - **非唯一** `(type, value_hash)`。
- 服务层 `assertValueNotExists` 是「先查再插」（`user_identity.shared.service.ts:252`），
  并发下两个用户可能同时通过检查，写出同一手机号。
- 结论：微信手机号落 `phoneNumber` + `purpose='login'` + `verified=true` 是正确的复用；
  但上线前应加部分唯一索引或 `pg_advisory_xact_lock`，并先清理潜在重复。

### 5.4 app realm 用户与默认角色

- `sys_user.realm`：`apps/server/libs/identity/src/user/entity/user.entity.ts:68-75`；
  `sys_role.realm`、`sys_menu.realm` 同批迁移。
- 角色轴按 `user.realm` 过滤；app 用户不会进入 admin 角色轴。
- 已提交基线：`createForAuthUser` 只给 admin realm 挂 `app.functional.role.defaultRole`；
  app realm 自助注册在 `getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser` 建号前
  40108（`user.shared.service.ts:233-260` 的旧实现）。
- 工作区：新增 `WalnutAdminConstAppRealmDefaultRole`（`apps/server/libs/const/src/role/index.ts:30-40`），
  `app-user`（`data_scope=5`、零菜单）；`createForAuthUser` 按 realm 授予；40108 闸替换为
  「授予默认角色」；seed 与迁移同 UUID `929c8e52-b0f6-5971-ad1b-39b3ff548d50`。
- 影响：app realm 新用户从「建号前受控拒绝」变成「可建号 + 有角色」，这是小程序首登的必要
  前置；但工作区改动尚未提交，且缺少 HTTP 集成测试。

### 5.5 `clientType: miniapp` 能力

| 层       | 现状                                                                                                                                                                                                                                                                       |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| contract | `ClientType.MINIAPP = 'miniapp'`，映射 `app`（`client.ts:24-46`）                                                                                                                                                                                                          |
| 端策略   | `auth_client_policy` 种子行：`require_device=true`、`require_sign=true`、`require_cap=false`、`max_sessions=5`、`on_new_login='reject'`（`1793440000000-MultiClientKernel.ts:96`）；工作区迁移改为 `replace` / `same_client`（`1793490000000-AuthWechatMiniapp.ts:76-81`） |
| AT       | `realm` + `ct` claims（`packages/platform-any/contract/src/token.ts:36-52`）                                                                                                                                                                                               |
| RT 行    | `client_type` / `realm` / `absolute_expires_at`；`shouldExposeRefreshTokenInBody` 只看行                                                                                                                                                                                   |
| 审计     | `sys_log_auth.client_type` / `realm`                                                                                                                                                                                                                                       |
| 入口     | OPAQUE / OTP / Google / OAuth 全部只允许 admin 端；小程序登录入口尚未存在                                                                                                                                                                                                  |

### 5.6 设备初始与 RT 通道

- 设备签发：`apps/server/libs/system/src/device/device-id.ts:47-59` 的
  `resolveDeviceInitialIdentity`；`generateDeviceId()` 是 `d1_` + 32 位小写 hex（第 67-70 行）。
- 非浏览器端：没有 cookie 时接受 `x-device-id`，但只复用**库内已存在**的合法 id，
  且不覆盖行（同文件第 47-59 行）。
- 端点：`POST /system/device/initial`（`apps/server/apps/api/src/modules/system/device/device.controller.ts:70-90`）。
- 小程序：`apps/miniapp/src/api/device.ts:54-68` 已实现「有则复用、无则登记」。
- RT：非浏览器端登录/刷新响应体带 `refreshToken`（jti）；刷新/登出可走
  `x-refresh-token` header 或 body（`apps/server/apps/api/src/modules/auth/modules/refresh/refresh.controller.ts:52-95`）。
- 小程序：`auth-token.ts` 分键存储；`axios-client.ts` 只在 refresh/signout 带 RT。
- **已验证**：`apps/server/apps/api/test/integration/device/device.miniapp-contract.int-spec.ts`
  覆盖 device header 通道、OPAQUE 浏览器 RT 不回 body、miniapp 入口 40122、OTP 40122。

## 6. 差距清单（P0 / P1 / P2）

> **2026-12-13 状态说明**：本节是微信方案立项时的差距快照。微信高级生态已取消，下表不再作为
> 当前计划；其中 P0-2「小程序签名通道缺失」已由 B2–B4 落地（`SignGuard` native 通道 +
> miniapp per-session signKey），其余微信专属条目随方向变更作废。

> 优先级按「不做什么就无法完成微信生态登录闭环」判定。工作区已有但未提交的条目单列，
> 避免把半成品当完成。

### 6.1 P0 · 阻断闭环

| ID   | 差距                        | 现状证据                                                                                                                | 影响                                                                         |
| ---- | --------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| P0-1 | 小程序微信登录 HTTP 面缺失  | contract 有 `WECHAT_LOGIN` / `WECHAT_PHONE`，但无 controller / service / DTO；`WechatApiService` 未进 module/barrel     | `/auth/wechat/*` 运行时 404；无法 code2Session、无法手机号绑定、无法签发会话 |
| P0-2 | 小程序签名通道缺失          | `sign.guard.ts:214` 只读 `DEVICE_ID` cookie；`apps/miniapp/src/http/axios-client.ts` 无签名头；策略 `require_sign=true` | 即使登录成功，后续业务请求 40112；登录等于不可用                             |
| P0-3 | 小程序客户端微信入口缺失    | `pages/login/index.vue` 只有 OPAQUE 表单；无 `wx.login` / `getPhoneNumber` / 绑定状态                                   | 用户没有可点击的微信登录路径                                                 |
| P0-4 | Web/PC 网站应用微信登录缺失 | 无 `/auth/wechat/web/*`、无 `token:wechat` SSE、无网站应用配置、无前端入口；`QR.vue` 指向百度                           | Web/桌面无法用微信扫码/快速登录                                              |
| P0-5 | 账号绑定载体未提交/未测试   | `sys_user_wechat` 在工作区；无 PG 集成测试；`sys_user_oauth` 不能承载微信                                               | 合并前不能依赖；绑定冲突/跨 realm 规则无机械验证                             |
| P0-6 | 微信后台凭证与主体资质      | `env-local` 只有 `WECHAT_MINIAPP_APPID/SECRET`，`env-encrypted` 无这两项；网站应用 AppID/Secret/回调域不存在            | 没有网站应用就无法做 Web 扫码；Secret 未验证则一切真实调用失败               |
| P0-7 | app realm 默认角色未提交    | 工作区 `app-user` + 授予逻辑；已提交基线仍 40108                                                                        | 小程序首登建号仍可能被旧逻辑拒绝；合并前需以最终代码复核                     |

### 6.2 P1 · 可用性与安全

| ID   | 差距                          | 说明                                                                                                                            |
| ---- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| P1-1 | 绑定 / 解绑 / 换绑 + step-up  | 需要 `bind/unbind/phone/change` 服务与个人中心 UI；解绑应撤销会话；换绑应全端下线                                               |
| P1-2 | 桌面端 ticket / deep-link     | 系统浏览器 + 一次性 ticket + 自定义协议或 loopback 兑换；不要复用「弹窗 + 公网 callback」                                       |
| P1-3 | 桌面 OAuth state 设备绑定修复 | 现有 GitHub/Gitee 在桌面很可能因 callback 设备不一致 40000；微信网站应用同理                                                    |
| P1-4 | 40131-40136 客户端语义        | Web / 小程序都要把「code 无效 / 上游拒绝 / 绑定冲突 / 需要手机号 / ticket 无效 / 跨 realm」翻成可操作文案                       |
| P1-5 | 绑定冲突与跨 realm 规则       | openid 已绑他人、手机号属于 admin 用户、unionid 歧义都要拒绝并留痕；不自动合并                                                  |
| P1-6 | 手机号身份唯一性加固          | `(type, value_hash)` 非唯一 + check-then-insert 竞态；需部分唯一索引或 advisory lock                                            |
| P1-7 | 限流 / 风控 / 审计            | 微信登录端点要按 IP + deviceId 限流；失败登录进 risk；`sys_log_auth.type='wechat'` 已备好                                       |
| P1-8 | 功能开关单一真源              | `app.auth.qrcode`（Web 显隐）与 `app.auth.wechat.authEnable`（小程序）不要互相冒充；Web 建议 `qrcode` 或新增 `webEnable` 二选一 |
| P1-9 | i18n / 配置文档               | 需要「微信登录 / 扫码 / 已扫描待确认 / 过期 / 未绑定」等 key；当前 DB seed 无这些 key                                           |

### 6.3 P2 · 体验与运营

| ID   | 差距                    | 说明                                                                                                          |
| ---- | ----------------------- | ------------------------------------------------------------------------------------------------------------- |
| P2-1 | 小程序扫码登录（自建）  | `getUnlimitedQRCode(scene=ticket)` + 小程序确认页 + Web 轮询/SSE；官方 API 的自建组合，不是官方 Web 登录产品  |
| P2-2 | unionid 跨应用归并      | 只做无歧义提示；不单独建号、不单独登录；多 AppID 运营规则未定                                                 |
| P2-3 | Web 快速登录 / LNA 体验 | `qrconnect` 的快速登录依赖 Windows 微信 3.9.11+ / Mac 4.0.0+、Chrome 142+ LNA、本机客户端；需要真机与版本矩阵 |
| P2-4 | 多小程序 / 多网站应用   | 当前表按 `app_id` 可扩展，但运营/配置/Secret 管理未产品化                                                     |
| P2-5 | 指标与可观测            | 登录成功/失败、绑定冲突、code 失败率、ticket 消费失败、LNA 拒绝率                                             |
| P2-6 | 账号合并审批流          | 冲突时人工处理；本评估不建议自动合并                                                                          |

## 7. 复用 vs 新增

### 7.1 可直接复用

| 能力            | 位置                                                                                                               | 用途                                                       |
| --------------- | ------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| 会话签发        | `apps/server/libs/auth/src/modules/shared/shared.service.ts:46` 的 `generateAuthTokens`                            | 微信登录成功后统一建会话 / AT / RT / 设备绑定 / 审计       |
| OAuth state     | `apps/server/libs/auth/src/modules/oauth/shared/oauth-state.service.ts:98-220`                                     | 网站应用微信登录的 state 签发/一次性消费/设备绑定          |
| RT cookie       | `apps/server/libs/auth/src/modules/cookie/cookie.service.ts:16`                                                    | Web/桌面微信登录写 `RT_JTI`                                |
| SSE 投递        | `apps/server/libs/sse/src/sse.service.ts:40,68`                                                                    | Web 微信登录 token 投递                                    |
| OAuth 结果页    | `apps/server/apps/api/src/modules/auth/modules/oauth/oauth-done.page.ts`                                           | 微信 callback 静态结果页                                   |
| 端上下文/白名单 | `apps/server/libs/auth/src/modules/client/client-context.ts:63-109`                                                | 解析 `admin-web` / `admin-desktop` / `miniapp`，拒绝非法端 |
| 设备登记        | `apps/server/libs/system/src/device/device-id.ts:47-70`；`apps/miniapp/src/api/device.ts:54-68`                    | 小程序 deviceId                                            |
| RT header/body  | `packages/platform-any/contract/src/cookie.ts:27-34`；`refresh.controller.ts:52-95`                                | 小程序刷新/登出                                            |
| 手机号身份      | `apps/server/libs/identity/src/user_identity/shared/user_identity.shared.service.ts:290` 的 `prepareIdentityValue` | 微信手机号写 `sys_user_identity`                           |
| 微信绑定表      | `apps/server/libs/identity/src/user_wechat/`（工作区）                                                             | openid/unionid 绑定                                        |
| 微信 API 客户端 | `apps/server/libs/auth/src/modules/wechat/wechat-api.service.ts`（工作区）                                         | code2Session / stable_token / getPhoneNumber               |
| 二维码渲染      | `packages/platform-web/ui/composite/src/components/QRCode/index.vue`                                               | Web 二维码展示                                             |
| 登录页壳/tab    | `apps/admin/src/views/auth/src/index.vue`、`shared/other.vue`                                                      | Web 入口挂载                                               |

### 7.2 需要新增

| 层            | 新增项                                                                                                                                                                                                                       |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 契约          | Web/PC 专用路由（建议 `/auth/wechat/web/*`，不要复用小程序 `/auth/wechat/*`）；`WalnutAdminSseEvents.WECHAT = 'token:wechat'`；小程序扫码 ticket 路由；Web 开关字段（或复用 `app.auth.qrcode`）                              |
| 后端 · 小程序 | `auth/wechat` 模块补齐：`wechat-auth.service`（查/绑/建/手机号规范化/事务）、`wechat-ticket.service`（bindTicket SHA-256 + GETDEL）、`wechat.setting.service`（开关/限流）、`wechat.module`；app 层 controller / DTO / guard |
| 后端 · Web    | `oauth/wechat`（网站应用）：`wechat-web.service`（code 换 token、userinfo、错误映射）、`wechat-web.strategy`/guard、controller（`/url`、`/callback`、`/sse/:fp`）                                                            |
| 后端 · 扫码   | 通用 `qr` 模块：ticket 状态机（PENDING/SCANNED/CONFIRMED/CONSUMED/EXPIRED）、Redis key、原子迁移；先做占位/接口，不接真实小程序码                                                                                            |
| 后端 · 签名   | `sign/miniapp`：per-session signKey 签发/校验/撤销；`SignGuard` native 分支（不改守卫顺序）；`POST /security/sign/miniapp/key`（契约已有 `SIGN_MINIAPP_KEY`）                                                                |
| 前端 · Web    | `api/auth/wechat.ts`；`views/auth/src/common/` 的微信二维码/快速登录组件；`shared/other.vue` 图标；`user-auth.ts` 动作；40131-40136 分支；i18n                                                                               |
| 前端 · 桌面   | 主进程 ticket 兑换 + `walnut-admin://auth/callback` 路由；或 loopback 内扫码 + 轮询；不要依赖系统浏览器 callback 种 cookie                                                                                                   |
| 前端 · 小程序 | `api/wechat.ts`（wx.login/getPhoneNumber 端口注入）、`api/wechat-sign.ts`（HMAC-SHA256）、登录页微信按钮/手机号按钮、`auth-token.ts` signKey 槽、`axios-client.ts` 自动签名与 40131-40136 映射                               |
| 数据/配置     | `sys_user_wechat` 迁移（工作区已有）、`app-user`、`app.auth.wechat`、`sys_log_auth` CHECK（工作区已有）；网站应用 env；手机号唯一索引加固                                                                                    |

### 7.3 不要复用 / 不要新增

- **不要**把微信塞进 `sys_user_oauth`：CHECK、`(provider, provider_id)` 语义、缺 `app_id/unionid`
  都不匹配。
- **不要**新增 `clientType`（如 `wechat` / `wechat-web`）：登录方式是审计维度
  （`sys_log_auth.type`），不是客户端形态；新增会牵连 realm 映射、策略种子、会话唯一索引。
- **不要**把 admin 用户和 app 用户按手机号自动打通；跨 realm 冲突应拒绝（40136 语义）。
- **不要**让微信 `session_key` 落库/回传/进日志；`sys_user_wechat` 刻意没有该列。
- **不要**在 `app.auth.qrcode` 打开的情况下保留指向百度的 `QR.vue`。

## 8. 测试现状与缺口

### 8.1 已有真实 HTTP / PG / Redis 的登录测试

| 文件                                                                                                                                              | 覆盖                                                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `apps/server/apps/api/test/integration/auth/auth.login-chain.pg.int-spec.ts`                                                                      | OPAQUE 登录/补挂口令、OTP 签发/校验、Gitee/GitHub/Google 身份建立、signout 三触发、MFA verify、sensitive 生命周期                                            |
| `apps/server/apps/api/test/api/auth/client-account.api-spec.ts`                                                                                   | admin-desktop 登录四方一致、miniapp/mobile-app 入口 40122、AUTH_REALM_ENFORCE 40121、AUTH_CLIENT_ENFORCE、端策略 status=false、app realm 40108（已提交基线） |
| `apps/server/apps/api/test/api/auth/refresh-rotation.api-spec.ts`                                                                                 | cookie/header/body 三通道、跨站 Origin 40000、浏览器行禁止 header/body、原生行双通道、绝对上限 40123、reuse 40124                                            |
| `apps/server/apps/api/test/api/auth/session-management.api-spec.ts`                                                                               | 会话列表过滤、按 sid 踢、revoke-all                                                                                                                          |
| `apps/server/apps/api/test/api/auth/oauth/external-oauth.api-spec.ts`                                                                             | Google/Gitee/GitHub 开关、`/url` 形态、state 篡改/重放/跨设备、缺 code                                                                                       |
| `apps/server/apps/api/test/api/auth/otp/otp.api-spec.ts`                                                                                          | OTP 发送/校验、默认角色脏值、限流                                                                                                                            |
| `apps/server/apps/api/test/api/auth/opaque/opaque-admin.api-spec.ts`                                                                              | 管理员改密/清密                                                                                                                                              |
| `apps/server/apps/api/test/api/auth/reauth-forgot-password.api-spec.ts`                                                                           | 再认证 / 忘记口令                                                                                                                                            |
| `apps/server/apps/api/test/api/auth/{authz-p0,authorization-matrix,admin-target-protection,jwt-guard,visitor-semantics,auth-session}.api-spec.ts` | 授权、JWT、会话、目标保护                                                                                                                                    |
| `apps/server/apps/api/test/integration/device/device.miniapp-contract.int-spec.ts`                                                                | miniapp device header、OPAQUE 浏览器 RT 不回 body、miniapp 入口 40122、OTP 40122                                                                             |

### 8.2 已有单测

- `libs/auth`：opaque、otp、google、oauth state、jwt、client policy/context、mfa、session、
  signout、refresh policy/reuse、shared、audit、cookie。
- `libs/identity`：user shared/authz、user repo、user_device、user_identity、user_mfa、
  user_lock、user_oauth。
- `libs/guards`：sign guard、client security profile。
- 小程序：`apps/miniapp/src/api/app-session.test.ts`（B3 后取代历史 `auth.test.ts`；
  OPAQUE 入口已移除）、`device.test.ts`、`http/axios-client.test.ts`、
  `pages/login/guard.test.ts`；runtime `apps/miniapp/test/runtime/login.spec.ts:51` 只验证
  表单渲染与本地校验。
- 桌面：`apps/desktop/src/main/loopback.test.ts`（路径映射/转发头/Host/cookie 改写）；
  `apps/desktop/test/smoke/app.spec.ts:196` 真实 Electron + 后端 OPAQUE 登录 → 鉴权请求 → socket。

### 8.3 微信 / 二维码测试缺口

| 缺口                  | 说明                                                                                 |
| --------------------- | ------------------------------------------------------------------------------------ |
| 微信登录 API spec     | 没有 controller，无法测 `/auth/wechat/login                                          | phone    | bind                                         | unbind | status` 的 40131-40136、bindTicket 一次性、事务回滚 |
| 微信绑定表 PG 集成    | `sys_user_wechat` 只有实体/仓库，没有真实 PG 的唯一约束/级联/软删测试                |
| 微信账号规则          | openid 冲突、手机号属于 admin、unionid 歧义、app realm 建号/角色授予均无 HTTP 级用例 |
| 小程序签名            | 无 signKey 签发/校验/撤销、无 `x-device-id` native 分支、无 nonce 重放测试           |
| 小程序 wx API         | 无 `wx.login` / `getPhoneNumber` 端口 fake；无 `errno=1400001` / user deny 分支      |
| Web 网站应用          | 无 `/auth/wechat/web/url                                                             | callback | sse`单测/API spec；无`token:wechat` 契约快照 |
| 二维码状态机          | 无 ticket 创建/扫描/确认/兑换/过期、无并发 GETDEL、无设备绑定测试                    |
| 桌面 ticket/deep-link | 无协议回调、无 ticket 兑换、无「系统浏览器 callback 设备不一致」回归                 |
| 真实凭证 smoke        | `test:wechat:smoke` 未在 `apps/server/package.json` 落地；缺 Secret 时应 skip        |
| E2E                   | 无小程序真机/automator 的微信登录；无桌面微信登录；无 Web 扫码端到端                 |

### 8.4 可用的测试基建

- `apps/server/apps/api/test/api/helpers/create-api-app.ts` / `api-client.ts`：真实 HTTP + PG + Redis
  的 API spec 基座；`app-settings.ts` 可种 `APP:SETTING`。
- `apps/server/apps/api/test/integration/helpers/redis-isolation.ts`：Redis 租约隔离。
- `apps/server/libs/auth/src/modules/wechat/__tests__/wechat-api.service.spec.ts`：已经用**窄 HTTP 端口**
  `IWechatHttpRequest` 做 fake，错误映射/缓存/watermark/脱敏都有用例；可直接扩展成
  `wechat-auth.service` 的单测。
- 小程序 `DeviceRegistrationPort`（`apps/miniapp/src/api/device.ts:46-49`）与 `AuthStorage`
  （`auth-token.ts:27-32`）是可注入端口，适合做 wx API fake。
- 桌面 `loopback.test.ts` 的纯函数测试 + `test/smoke/app.spec.ts` 的真实 Electron 链路。

### 8.5 建议补的测试基建

1. **微信 HTTP stub**：本地 `http.createServer`，通过 `WECHAT_MINIAPP_API_BASE_URL` 覆盖；
   `WechatApiService` 已支持，不需要 nock/msw。
2. **微信 auth service 单测**：注入 repo / cache / identity shared / token 签发 fake，覆盖
   「未绑定不建号」「手机号属于 admin 40136」「openid 冲突 40133」「新号建号 + app-user」。
3. **PG 集成**：`sys_user_wechat` 唯一约束、级联删除、`unionid` 多行；`app-user` seed/迁移幂等。
4. **小程序 fake wx 端口**：`wx.login`、`getPhoneNumber` 事件、`errno=1400001`、user deny；
   不依赖 DevTools。
5. **签名向量**：固定 method/path/body/nonce/timestamp 的 HMAC 结果与 Node 侧一致；
   signKey 缺失/过期/跨设备/跨会话。
6. **二维码状态机**：ticket 创建/扫描/确认/兑换/过期，并发兑换只有一个赢家；设备不符拒绝。
7. **桌面 ticket**：协议 URL 解析、ticket 一次性、loopback 兑换后 RT 可刷新。
8. **真实凭证 smoke**：`WECHAT_MINIAPP_APPID/SECRET` 非空且 `WECHAT_MINIAPP_SMOKE=1` 才跑；
   缺凭证 skip 并写明「未验证」，不伪造成功。

## 9. 建议模块边界

> 以下只给边界与落点，不落代码。已存在的文件用真实路径；建议新增的路径放在代码块里，
> 避免与「现状」混淆。

### 9.1 后端

```text
apps/server/libs/identity/src/user_wechat/          # 已存在（工作区）：绑定载体
  entity/ repo/ user_wechat.module.ts index.ts

apps/server/libs/auth/src/modules/wechat/          # 小程序微信通道（Batch A 已有 api service）
  wechat.module.ts
  wechat-api.service.ts                            # 已存在（工作区）
  wechat-auth.service.ts                           # 建议新增：查/绑/建/手机号规范化/事务
  wechat-ticket.service.ts                         # 建议新增：bindTicket SHA-256 + GETDEL
  wechat.setting.service.ts                        # 建议新增：authEnable/newUserSignup/限流
  dto/wechat.dto.ts

apps/server/libs/auth/src/modules/oauth/wechat/    # Web/PC 网站应用 provider
  wechat-web.module.ts
  wechat-web.service.ts                            # code 换 token、userinfo、错误映射
  wechat-web.strategy.ts                           # 可选；也可直接 fetch

apps/server/libs/auth/src/modules/qr/              # 通用扫码登录（先占位/状态机）
  qr.module.ts
  qr-ticket.service.ts                             # PENDING/SCANNED/CONFIRMED/CONSUMED/EXPIRED
  qr.ticket.const.ts

apps/server/libs/auth/src/modules/sign/miniapp/    # 小程序签名通道
  miniapp-sign.module.ts
  miniapp-sign.service.ts                          # signKey 签发/校验/撤销

apps/server/apps/api/src/modules/auth/modules/wechat/        # 小程序 HTTP 面
  wechat.controller.ts
  dto/wechat.dto.ts

apps/server/apps/api/src/modules/auth/modules/oauth/wechat/  # Web HTTP 面
  wechat-web.controller.ts
  wechat-web.guard.ts

apps/server/apps/api/src/modules/auth/modules/qr/            # 扫码 HTTP 面（占位）
  qr.controller.ts

apps/server/apps/api/src/modules/security/sign/              # signKey 重发端点
  miniapp-sign.controller.ts
```

边界规则：

1. **小程序 `/auth/wechat/*` 与 Web `/auth/wechat/web/*` 分开**。现有 contract 的
   `AuthRoutes.WECHAT_LOGIN` 等是小程序语义，Web 不要复用，避免端白名单/请求形状冲突。
2. `auth/wechat` 只依赖 identity 的 `user_wechat` 与 `user_identity`；不要反向依赖
   `system` / `security`。
3. `qr` 模块只做 ticket 状态机，不知道微信；微信小程序只是「确认端」之一。
4. `sign/miniapp` 只做 signKey；`SignGuard` 的 native 分支放在 guards，但**不改守卫顺序**
   （AGENTS 纪律）。
5. `SignGuard` native 分支读取 deviceId 时按端解析：浏览器仍只认签名 cookie；miniapp 允许
   `x-device-id` + signKey，且 signKey 绑定 userId/deviceId/sessionId。
6. 不要新增 `clientType`；登录方式进 `sys_log_auth.type` / `AuthAuditService` 事件。

### 9.2 前端

```text
apps/admin/src/api/auth/wechat.ts                         # Web 微信登录 API
apps/admin/src/views/auth/src/common/wechat-qr.vue        # 替换 QR.vue 的百度占位
apps/admin/src/views/auth/src/shared/other.vue            # wechat 图标 / handler
apps/admin/src/store/modules/user/user-auth.ts            # AuthWithWechatWeb（复用 ExecuteCoreFnAfterAuth）
apps/admin/src/store/modules/app/app-setting-backend.ts   # Web 开关（qrcode 或 webEnable）
apps/admin/src/views/me/tabs/security/                    # 绑定/解绑入口

apps/desktop/src/main/deeplink.ts                         # 协议路由（现有文件，扩展 auth/callback）
apps/desktop/src/main/auth-ticket.ts                      # 建议新增：ticket 兑换 / 轮询
apps/desktop/src/preload/index.ts                         # 可选：不暴露认证，保持最小面

apps/miniapp/src/api/wechat.ts                            # wx.login / getPhoneNumber 端口
apps/miniapp/src/api/wechat-sign.ts                       # HMAC-SHA256 / signKey
apps/miniapp/src/pages/login/index.vue                    # 微信一键 / 手机号按钮
apps/miniapp/src/api/auth-token.ts                        # signKey 槽
apps/miniapp/src/http/axios-client.ts                     # 自动签名 / 40131-40136
```

边界规则：

- Web 二维码组件只负责「展示 + 过期刷新 + 状态轮询/SSE」，不直接拼微信 URL；URL/state 由
  服务端 `/url` 返回。
- 桌面不要复用 Web 的「弹窗 + 公网 callback」；用 ticket/协议或 loopback 内扫码。
- 小程序 `wx.login` / `getPhoneNumber` 必须经可注入端口（`port`），页面只消费纯函数，
  以便在 Node 单测里 fake。
- 所有 40131-40136 文案进 i18n（DB `sys_locale`），不要硬编码。

## 10. 待用户配置项

> 这些不是代码能替代的；缺失时对应能力应保持关闭/不可见，并给出可诊断提示。

### 10.1 微信开放平台（Web/PC）

| 项                    | 现状     | 需要                                                                               |
| --------------------- | -------- | ---------------------------------------------------------------------------------- |
| 开放平台账号主体      | 未知     | 企业/组织主体；个人主体自 2026-09-14 起不支持新建网站应用                          |
| 开发者资质认证        | 未知     | 网站应用审核实际要求；费用以后台为准                                               |
| 网站应用              | **没有** | 创建并审核通过；拿到网站应用 AppID / AppSecret                                     |
| 微信登录权限          | **没有** | 网站应用审核通过后申请「微信登录」并等待通过                                       |
| 授权回调域            | **没有** | 生产 API 域名（纯域名，不带协议/路径/端口）；与代码 `redirect_uri` 完全一致        |
| 官网 / ICP            | 未知     | 官网展示服务详情、协议、备案号；备案主体与开放平台主体一致                         |
| HTTPS                 | 生产已有 | 回调域必须 HTTPS                                                                   |
| 快速登录              | 未验证   | Windows 微信 3.9.11+ / Mac 4.0.0+、本机已登录未锁定、Chrome 142+ LNA；需要真机矩阵 |
| 与小程序 unionid 打通 | 未绑定   | 把现有小程序 `wx9028775f9f42e6aa` 绑定到同一开放平台账号                           |

### 10.2 小程序后台

| 项               | 现状                                                                                                            | 需要                                                                  |
| ---------------- | --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| AppID / Secret   | `env-local` 已有 `WECHAT_MINIAPP_APPID` / `WECHAT_MINIAPP_SECRET`；来源与有效性未验证；`env-encrypted` 无这两项 | 确认有效；补进加密模板/CI Secret；Secret 只放服务端                   |
| 主体与认证       | 未知                                                                                                            | 手机号快速验证要求非个人主体 + 微信认证                               |
| 手机号组件额度   | 未知                                                                                                            | 0.03 元/次，1000 次体验额度；额度不足 `errno=1400001`                 |
| request 合法域名 | 开发期 `project.config.json` 的 `urlCheck=false`                                                                | 真机/体验/线上改回 `true`，登记 HTTPS 域名                            |
| 隐私保护指引     | 未确认                                                                                                          | 声明手机号/头像昵称用途；用户拒绝要有分支                             |
| IP 白名单        | 未知                                                                                                            | 若开启，服务器出口 IP 必须加入，否则 stable_token / code2Session 失败 |

### 10.3 部署 / 前端

| 项            | 需要                                                                                                                                                                       |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 环境变量      | 小程序：`WECHAT_MINIAPP_APPID/SECRET`，可选 `WECHAT_MINIAPP_API_BASE_URL/TIMEOUT_MS`；Web：建议 `WECHAT_WEB_APPID/SECRET/CALLBACK`，快速登录默认值 `WECHAT_WEB_FAST_LOGIN` |
| 应用设置      | `app.auth.wechat`（小程序，默认 `authEnable=0`、`newUserSignup=1`）；Web 开关建议复用 `app.auth.qrcode` 或新增 `webEnable`，二选一                                         |
| CSP           | 如启用：`frame-src https://open.weixin.qq.com`、`script-src https://res.wx.qq.com`、`connect-src` 放开 SSE、`img-src` 放开微信头像域                                       |
| 反代 / Cookie | Web 回调域与 API 同站；桌面 loopback 的 Set-Cookie 去 Domain 已有；不要依赖公网 callback 给 loopback 种 cookie                                                             |
| 桌面协议      | `walnut-admin://` 已注册；若新增 `walnut-admin://auth/callback`，需在主进程解析并做单实例/DNS rebinding 校验                                                               |
| Electron LNA  | 需为目标 Electron 版本真机验证 `local-network-access` 权限；当前权限处理器只放行 notifications                                                                             |
| 密钥治理      | Secret 不进仓库明文/日志/截图/命令行历史；泄露即后台重置并更新部署                                                                                                         |

### 10.4 需要产品拍板

1. 小程序首登是否允许「手机号验证后自动建 app 用户」（`newUserSignup=1`）。
2. Web/桌面微信登录是否允许自动建号（建议**不允许**，只允许已绑定用户登录）。
3. openid / 手机号 / unionid 冲突是否允许自动合并（建议**不允许**，40133/40136 + 人工）。
4. 桌面端采用「ticket + 自定义协议」还是「loopback 内扫码 + 轮询」。
5. 小程序同设备重登用 `replace` 还是保持 `reject`（工作区迁移已改 `replace`）。
6. 二维码 ticket TTL、轮询频率、过期刷新策略。
7. 小程序签名通道是否接受 per-session signKey + HMAC-SHA256（建议），不降级 SignFree。

## 11. 参考文件索引

### 11.1 前端

- `apps/admin/src/views/auth/index.vue`
- `apps/admin/src/views/auth/src/index.vue`
- `apps/admin/src/views/auth/src/common/opaque.vue`
- `apps/admin/src/views/auth/src/common/SMS.vue`
- `apps/admin/src/views/auth/src/common/email.vue`
- `apps/admin/src/views/auth/src/common/QR.vue`
- `apps/admin/src/views/auth/src/shared/other.vue`
- `apps/admin/src/views/auth/src/hooks/useGoogleOneTap.ts`
- `apps/admin/src/store/modules/user/user-auth.ts`
- `apps/admin/src/store/modules/app/app-setting-backend.ts`
- `apps/admin/src/utils/http/interceptors/request/interceptor.ts`
- `apps/admin/src/utils/http/interceptors/response/interceptor.ts`
- `apps/admin/src/router/routes/mainout.ts`
- `apps/desktop/src/main/loopback.ts`
- `apps/desktop/src/main/security.ts`
- `apps/desktop/src/main/deeplink.ts`
- `apps/desktop/src/main/window.ts`
- `apps/desktop/src/preload/index.ts`
- `apps/miniapp/src/api/auth.ts`
- `apps/miniapp/src/api/auth-token.ts`
- `apps/miniapp/src/api/device.ts`
- `apps/miniapp/src/http/axios-client.ts`
- `apps/miniapp/src/pages/login/index.vue`
- `apps/miniapp/src/pages/login/guard.ts`
- `packages/platform-web/ui/composite/src/components/QRCode/index.vue`

### 11.2 后端

- `apps/server/apps/api/src/modules/auth/auth.controller.ts`
- `apps/server/apps/api/src/modules/auth/auth-http.module.ts`
- `apps/server/apps/api/src/modules/auth/modules/opaque/user/opaque.user.controller.ts`
- `apps/server/apps/api/src/modules/auth/modules/otp/otp.controller.ts`
- `apps/server/apps/api/src/modules/auth/modules/refresh/refresh.controller.ts`
- `apps/server/apps/api/src/modules/auth/modules/oauth/github/github.controller.ts`
- `apps/server/apps/api/src/modules/auth/modules/oauth/gitee/gitee.guard.ts`
- `apps/server/apps/api/src/modules/auth/modules/oauth/oauth-done.page.ts`
- `apps/server/apps/api/src/modules/system/device/device.controller.ts`
- `apps/server/libs/auth/src/modules/client/client-context.ts`
- `apps/server/libs/auth/src/modules/oauth/shared/oauth-state.service.ts`
- `apps/server/libs/auth/src/modules/shared/shared.service.ts`
- `apps/server/libs/auth/src/modules/cookie/cookie.service.ts`
- `apps/server/libs/auth/src/modules/wechat/wechat-api.service.ts`（工作区）
- `apps/server/libs/guards/src/guards/sign.guard.ts`
- `apps/server/libs/identity/src/user/entity/user.entity.ts`
- `apps/server/libs/identity/src/user/shared/user.shared.service.ts`
- `apps/server/libs/identity/src/user_oauth/entity/user-oauth.entity.ts`
- `apps/server/libs/identity/src/user_identity/entity/user-identity.entity.ts`
- `apps/server/libs/identity/src/user_identity/shared/user_identity.shared.service.ts`
- `apps/server/libs/identity/src/user_device/entity/user-device.entity.ts`
- `apps/server/libs/identity/src/user_wechat/`（工作区）
- `apps/server/libs/system/src/device/device-id.ts`
- `apps/server/libs/const/src/app/{cache,setting}.ts`
- `apps/server/libs/const/src/role/index.ts`
- `apps/server/libs/config/src/modules/auth.config.ts`
- `apps/server/libs/config/src/validation.ts`
- `apps/server/apps/api/migrations/1792922206018-InitSchema.ts`
- `apps/server/apps/api/migrations/1793440000000-MultiClientKernel.ts`
- `apps/server/apps/api/migrations/1793490000000-AuthWechatMiniapp.ts`（工作区）
- `apps/server/db/seed/{app_setting,sys_role}.json`

### 11.3 契约

- `packages/platform-any/contract/src/client.ts`
- `packages/platform-any/contract/src/token.ts`
- `packages/platform-any/contract/src/identity.ts`
- `packages/platform-any/contract/src/routes.ts`
- `packages/platform-any/contract/src/response-code.ts`
- `packages/platform-any/contract/src/audit.ts`
- `packages/platform-any/contract/src/sse.ts`
- `packages/platform-any/contract/src/cookie.ts`

### 11.4 测试

- `apps/server/apps/api/test/api/auth/`
- `apps/server/apps/api/test/integration/auth/`
- `apps/server/apps/api/test/integration/device/device.miniapp-contract.int-spec.ts`
- `apps/server/libs/auth/src/modules/wechat/__tests__/wechat-api.service.spec.ts`（工作区）
- `apps/miniapp/src/api/app-session.test.ts`（B3 后取代历史 `auth.test.ts`）
- `apps/miniapp/src/api/device.test.ts`
- `apps/miniapp/src/http/axios-client.test.ts`
- `apps/miniapp/test/runtime/login.spec.ts`
- `apps/desktop/src/main/loopback.test.ts`
- `apps/desktop/test/smoke/app.spec.ts`

### 11.5 文档

- `apps/docs/src/zh-CN/content/backend/modules/auth.md`（模块地图第 15-36 行；OAuth 第 543-604 行；接口表第 606 行起）
- `apps/docs/src/zh-CN/content/roadmap/auth.md`（R5 第 95-106 行；暂缓与触发条件第 123-132 行）
- `apps/docs/src/zh-CN/content/plans/auth-multi-client-upgrade-plan.md`（P1-8 第 195 行；P3-3 第 457 行）
- `apps/docs/src/zh-CN/content/industry-research/miniapp-login-research.md`（第 330-398 行）
- `apps/docs/src/zh-CN/content/industry-research/wechat-web-pc-qr-login-research.md`（工作区；推荐方案第 50-66 行；仓库映射第 563-736 行；二维码 roadmap 第 737-831 行）
- `apps/docs/src/zh-CN/content/industry-research/wechat-miniapp-login-latest-research.md`（工作区；仓库映射第 436-655 行）
- `apps/docs/src/zh-CN/content/plans/auth-miniapp-wechat-plan.md`（工作区；决策摘要第 89-102 行；端点总表第 380-403 行；批量与文件改动第 816-997 行）

### 11.6 门禁命令

```bash
pnpm walnut lint:docs-refs
pnpm walnut lint:doc-ts
pnpm exec oxfmt --write apps/docs/src/zh-CN/content/plans/wechat-ecosystem-integration-assessment.md
```
