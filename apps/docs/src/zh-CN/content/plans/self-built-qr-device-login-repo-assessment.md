# 自建扫码登录与本机桌面端发现：仓库现状评估

> **状态：只读评估 · 2026-12-12（契约口径日）**。本文只回答「按新方向，仓库已有什么、缺什么、
> 风险在哪」，不写详细排期、不改代码、不改侧边栏、不 commit/push。
>
> **2026-12-13 进展**：本文列出的缺口已由后续批次闭合——Q0–Q3、D0–D3、D4a、M0a / M0b / M1 / M2
> 已落地（自动化；真机 / 扫码人工证据待补）；Q-App、M3 未开始，D4b 条件批准，Q4 暂缓。
> **2026-12-14**：K7c 已完全移除 `admin-mobile`（无兼容层，不再签发），
> `miniapp` / `mobile-app` 的 admin 会话接管扫码确认；正文中的 `admin-mobile` 为历史判据。
> 现状以 [实施计划](./self-built-qr-device-login-plan.md) 与 [Auth 路线图](../roadmap/auth.md) 为准。
>
> **所有者裁决与实施口径（2026-12-12，不再论证）**：
>
> 1. 自建扫码先服务 **admin-web**；扫码端必须是 **admin realm** 的已登录客户端。手机 APP 扫码新增
>    **`admin-mobile`** 已拍板，不复用 `admin-desktop` / `mobile-app` 作为手机端类型
>    （`admin-desktop` 仍可作 P1 确认端）；小程序 app-user **不扫** admin-web，跨 realm 绑定列为
>    后续独立议题。
> 2. 设备发现只做 **Web/浏览器发现本机桌面端 + 一键登录**；不做 LAN 其他设备、不做 mDNS/UDP/BLE。
> 3. 小程序登录 = 账号密码（手机/邮箱标识）+ 手机/邮箱 OTP；微信 legacy 默认关闭。
> 4. 实施计划采用：**D2 深链 + 设备密钥最小闭环先做；D3 loopback 固定端口探测作为 P1 发现增强**。
>    loopback 只是通道，身份 = 设备密钥 + 原生确认 + 后端 intent + Web verifier。
> 5. QR 契约以[实施计划](./self-built-qr-device-login-plan.md)为准：路由
>    `/auth/qr/ticket|status|scan|confirm|cancel|exchange`；状态
>    `PENDING/ATTACHED/APPROVED/CONSUMING/CONSUMED/DENIED/CANCELLED/EXPIRED`；错误码
>    `40050–40066`，**40137 保留给跨 realm 身份冲突**（App realm 登录计划）；exchange 的
>    clientType 用 ticket 内服务端写入的 `web.clientType`，不固定 `admin-web`；ticket 不进
>    URL/query，示例只用 `#t=` 或 ticket 原文。
>
> **基线**：已提交 `HEAD fcbf6e3b` + 工作区并行改动。行号以当前工作区文件为准，后续改动可能漂移；
> 工作区里 `apps/desktop/src/main/loopback.ts`、`apps/miniapp/src/pages/login/index.vue` 等有未提交改动，
> 本文不把任何未提交半成品当成已上线能力。
>
> **历史材料**：[微信生态接入路线图](./wechat-ecosystem-roadmap.md) 的二维码章节已加注「小程序
> app-user 扫 admin-web 被 2026-12-12 新方向否定」；其中的 ticket 设计可复用，客户端假设不可复用。
> [多端认证升级计划](./auth-multi-client-upgrade-plan.md) 与
> [Auth R3 多实例计划](./auth-r3-multi-instance-observability-plan.md) 是本文引用最多的两份现状基线；
> [App realm 登录计划](./auth-app-realm-otp-plan.md) 提供 `admin-mobile` 与 40137 的账号域判据。

## 0. 结论摘要

- **扫码登录：只有入口壳，没有链路，但有明确契约。** `app.auth.qrcode` 只控制登录页 tab 显隐；
  `QR.vue` 的二维码内容是百度占位；没有 ticket、状态机、确认端 API、兑换端点、审计事件或测试。
  目标契约已由实施计划固定（ticket/status/scan/confirm/cancel/exchange、统一状态机、40050–40066），
  不需要再设计第二套。
- **扫码端：正式端是 `admin-mobile`，已拍板。** 在它完成前，扫码链路只能在 e2e / 内部环境用
  `admin-web` 第二会话验证（`AUTH_QR_ALLOW_WEB_CONFIRMER`，生产恒关）；`admin-desktop` 允许作
  确认端但通常无摄像头，只能粘贴 ticket，属于 P1 可选。
- **本机桌面端发现：反代能力可用，发现能力为零；P0 深链 + 设备密钥，P1 loopback。**
  loopback 只做静态 + `/api` + `/socket`，没有本地 API、没有 CORS / OPTIONS、没有固定端口；
  深链 handler 只打日志 + 聚焦窗口，不解析 payload、不通知渲染层。实施计划已选 **D2 深链 +
  设备密钥**先做，**D3 loopback 固定端口探测**后做；这与旧版评估「P0 深链、P0 不需要 keypair」
  的差异是 **keypair 也进了 P0**，深链不再是「无密钥的降级」。
- **不造第二套会话**：所有签发只走 `generateAuthTokens` + `AuthCookieService.setRTJtiCookie`；
  `clientContext` 用票据内 `web.clientType`，不固定 `admin-web`。

## 1. 已有可复用原语

| 能力                            | 文件                                                                                                                                                                                                                                                           | 可复用点                                                                                                                                                         | 限制                                                                                                                                                                                               |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Redis 原子 ticket 原语          | `apps/server/libs/cache/src/cache.service.ts`（`SET NX EX` / Lua 比对删除 / `GETDEL` / `INCR`+`EXPIRE`）                                                                                                                                                       | 一次性票据的创建、原子消费、失败计数、限流计数都有现成实现                                                                                                       | **没有通用的 JSON 状态 CAS**：`take()` 先删后返回，调用方拿到时已无法再校验 device/state；QR 状态迁移需要新增一段 Lua（`PENDING → ATTACHED → APPROVED → CONSUMING → CONSUMED`）                    |
| Redis key 命名 / TTL 信封       | `apps/server/libs/cache/src/cache.service.ts`（统一前缀 / `{v,ttl,start,t}` 包装）                                                                                                                                                                             | 新 key 自动带 `WALNUT_CACHE_` 前缀；TTL 与 payload 同存                                                                                                          | 前缀由环境变量覆盖；e2e 的 Redis 对账表需要同步新 key family（`apps/e2e/AGENTS.md`）                                                                                                               |
| 认证 session 存储               | `apps/server/libs/auth/src/modules/session/session.service.ts`                                                                                                                                                                                                 | QR 兑换只需要以 **Web 的 deviceId** 调 `createAuthSession`；会话键、绝对上限、撤销事件全部复用                                                                   | session 键按 `userId:deviceId:sid`；QR 必须拿到 Web 浏览器当前的 deviceId，不能拿确认端的                                                                                                          |
| AT / RT 签发与轮换              | `apps/server/libs/token/src/token.service.ts`；`apps/server/libs/auth/src/modules/refresh/shared/refresh.shared.service.ts`                                                                                                                                    | AT 带 `sid` / `realm` / `ct` / `av`；RT 行带 `client_type` / `realm` / `absolute_expires_at`；QR 兑换直接复用                                                    | 默认 `onNewLogin=REJECT`（`packages/platform-any/contract/src/client.ts`），同浏览器已有现役 RT 时 QR 兑换会 40109；必须在消费票据前预检                                                           |
| `generateAuthTokens` 一站式登录 | `apps/server/libs/auth/src/modules/shared/shared.service.ts`                                                                                                                                                                                                   | 一次完成：realm 校验 → 端策略 → 会话 → AT → RT 行 → 设备绑定 → authz 快照 → 审计；返回 `accessToken / refreshTokenJti / clientType / authSessionKey / sessionId` | **realm 校验默认只观察**（`isRealmEnforced()`，默认值见 `auth-multi-client-upgrade-plan.md`）。不能只依赖它拦住 app realm 用户；QR 服务必须显式断言 admin realm（即便 `AUTH_REALM_ENFORCE=false`） |
| clientType / realm 解析         | `packages/platform-any/contract/src/client.ts`；`apps/server/libs/auth/src/modules/client/client-context.ts`；`assertEndpointClientAllowed`                                                                                                                    | header `x-client-type` → body → query → 默认 `admin-web`；端点白名单可精确到端                                                                                   | `mobile-app` 当前映射 **app realm**，不是「管理员 APP」；没有 `admin-mobile`（M0a 新增）                                                                                                           |
| 设备身份签发                    | `apps/server/libs/system/src/device/device-id.ts`；`apps/server/apps/api/src/modules/system/device/device.controller.ts`                                                                                                                                       | Web / 桌面各自有服务端随机签发的 deviceId；QR ticket 可绑定 Web deviceId                                                                                         | deviceId 是标识不是凭据；Web 页面读不到桌面端的 HttpOnly cookie；keypair 在 H4 新增                                                                                                                |
| signKey / 原生 HMAC             | `apps/server/libs/auth/src/modules/sign/miniapp-sign.service.ts`；`apps/server/libs/guards/src/guards/sign.guard.ts`                                                                                                                                           | 非浏览器端已有 per-session signKey + HMAC + nonce 的完整实现                                                                                                     | native 分支的 `x-sign-mode` **硬编码为 `miniapp`**，签名原文固定 `MINIAPP_SIGN_UA`，依赖 `MiniAppSignService`；`admin-mobile` 复用必须参数化，不能把确认端点改成 `SignFree`                        |
| SSE                             | `apps/server/libs/sse/src/sse.service.ts`；OAuth SSE 端点 `apps/server/apps/api/src/modules/auth/modules/oauth/github/github.controller.ts`                                                                                                                    | 匿名、按签名 device cookie 绑定的长连接通道；已有前端 `EventSource` 用法                                                                                         | `clients` 是进程内 `Map`，跨实例投递会丢；OAuth SSE payload 直接带 AT + sessionKey，QR 不应照搬；P1 只复用 R3 事件总线                                                                             |
| socket 鉴权与撤销               | `apps/server/apps/api/src/socket/socket.middleware.ts`；`apps/server/apps/api/src/socket/socket.service.ts`                                                                                                                                                    | QR 兑换后的新会话天然可被现有 socket 撤销机制覆盖；socket 握手与 HTTP 同源校验                                                                                   | 没有 Redis adapter；`kickUserSockets` 只遍历本进程 namespace，跨实例踢人仍是进程内                                                                                                                 |
| admin-web AT / RT 通道          | `apps/admin/src/store/modules/user/access-token.ts`、`apps/admin/src/utils/http/core/config.ts`、`apps/admin/src/store/modules/user/user-auth.ts`、`apps/server/libs/auth/src/modules/cookie/cookie.service.ts`                                                | QR 兑换返回 `accessToken` + `sessionKey` 后，可直接走 `ExecuteCoreFnAfterAuth`，刷新 / 权限 / socket 全部沿用                                                    | 浏览器端 RT 只走 HttpOnly cookie；QR 兑换必须由服务端 `Set-Cookie`，不能把 jti 回 body；AT 不能落 localStorage                                                                                     |
| desktop loopback 静态 + 反代    | `apps/desktop/src/main/loopback.ts`                                                                                                                                                                                                                            | 桌面 admin 产物零改动即可登录 / 刷新 / socket；反代头、Cookie Domain 剥离、clientType 纠正都已验证                                                               | 只代理 `/api`、`/socket`；其余路径走静态 / SPA 回落，**没有本地 JSON API**；没有 CORS / OPTIONS；随机端口 Web 不可发现；HTTP 不是 HTTPS                                                            |
| 桌面端深链 + 单实例             | `apps/desktop/src/main/deeplink.ts`；`apps/desktop/src/main/index.ts`                                                                                                                                                                                          | `walnut-admin://` 已注册为默认协议；单实例锁已就绪，第二实例会把 argv 交给已有进程                                                                               | handler **只 `console.info` + focus**，不解析 payload、不通知 renderer、不排队；日志打印完整 URL（ticket 会进日志）                                                                                |
| 桌面端安全策略                  | `apps/desktop/src/main/security.ts`；`apps/desktop/src/main/index.ts`                                                                                                                                                                                          | 默认拒绝的基线很好；深链 / IPC / 本地端点都应沿用同一套 origin 校验                                                                                              | 相机 / 麦克风等权限默认拒绝；自签名 HTTPS 也会被证书策略拒绝；关窗即退出使「随时可发现」不成立                                                                                                     |
| admin QR 开关与占位             | `apps/admin/src/store/modules/app/app-setting-backend.ts`、`apps/admin/src/views/auth/src/index.vue`、`apps/admin/src/views/auth/src/common/QR.vue`；seed `apps/server/db/seed/app_setting.json`；`apps/server/libs/app-domain/src/setting/setting.service.ts` | 开关、tab、二维码组件、i18n key 都已存在；`WQRCode` 支持过期 / 刷新 / success 态                                                                                 | 开关只控制 UI；`WQRCode` 的过期计时是本地 `setInterval`，不是服务端 ticket 状态；没有创建 / 轮询 / 兑换逻辑                                                                                        |
| 审计类型                        | `packages/platform-any/contract/src/audit.ts`（`QR: 'qrcode'`）；`apps/server/libs/system/src/logs/auth/entity/log-auth.entity.ts`（`ck_log_auth_type` 已含 `qrcode`）；`apps/server/libs/auth/src/modules/audit/auth-audit.service.ts`                        | 登录审计可直接用 `@WalnutAdminDecoratorAuthLog(QR)`，落 `sys_log_auth.type=qrcode`                                                                               | `AuthAuditService` 的事件枚举没有 intent / 确认 / 拒绝事件；新增 `login_intent_*`，不能记 ticket 原文                                                                                              |
| 限流                            | `apps/server/libs/throttle/src/throttler.service.ts`；`apps/server/libs/guards/src/guards/throttler.guard.ts`                                                                                                                                                  | 端点可挂 `@WalnutAdminDecoratorThrottle(...)`；现有登录 / OTP / 微信都这么做                                                                                     | **进程内计数器**，多副本会按副本数放大；QR 的 ticket / scan / confirm / exchange 还需要 Redis 维度的 per-IP / per-device / per-ticket 计数                                                         |
| e2e 编排与安全闸                | `apps/e2e/AGENTS.md`；`apps/e2e/scripts/stack-profiles.ts`                                                                                                                                                                                                     | QR 双浏览器用例可复用「每个 context 一个 127/8 地址」的 `uniqueLocalIp()`；静态代理已有 `/api` 反代                                                              | `POST /system/device/initial` 是限流的（见 `apps/e2e/AGENTS.md`），两个浏览器 context 必须各用独立 IP；禁止 `FLUSHDB`；新增 spec 不要自造第二套端口                                                |

## 2. 缺口

### 2.1 自建 QR（admin-web 发起，admin realm 客户端确认）

| 缺口                           | 现状证据                                                                                                                                                                                                                         | 需要补什么                                                                                                                                                                                                           |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ticket 存储与状态机            | `packages/platform-any/contract/src/routes.ts` 的 `AuthRoutes` 没有任何 QR 端点；`apps/server/apps/api/src/modules/auth` 下没有 QR controller / service / DTO；迁移里只有 `qrcode` 审计类型                                      | `AUTH:INTENT:{<idHash>}:STATE/VERIFIER/ATTEMPTS` + `AUTH:INTENT:WEB:<webDeviceId>` 索引；状态 `PENDING/ATTACHED/APPROVED/CONSUMING/CONSUMED/DENIED/CANCELLED/EXPIRED`；Lua CAS + `CONSUMING` 租约 + tombstone        |
| 创建 / 状态 / 确认 / 兑换 API  | 同上；没有 DTO，也没有 OpenAPI 路径；`WQRCode` 只是展示组件                                                                                                                                                                      | `POST /auth/qr/ticket`、`/status`、`/scan`、`/confirm`、`/cancel`、`/exchange`；`/events` 为 P1；状态查询用 POST body，避免 ticket 进 URL                                                                            |
| 一次性兑换 + 发 token 的原子性 | `cache.service.ts` 的 `GETDEL` 只能「读 + 删」，不能校验状态 / device / 重放；`generateAuthTokens` 是普通方法，失败会抛 40109 / 40120 等                                                                                         | 先 `APPROVED → CONSUMING` 原子抢占，再发 token；失败同 owner 回滚 `APPROVED`；并发兑换只有一个赢家；重复兑换 40052                                                                                                   |
| 确认端身份                     | 小程序是 app realm；小程序没有扫码页，也没有 `wx.scanCode` 调用；`apps/mobile-app` 只有骨架                                                                                                                                      | **已拍板新增 `admin-mobile`**；e2e 用 `admin-web` 第二会话（env 门住）；`admin-desktop` 粘贴 ticket 为 P1 可选                                                                                                       |
| realm 边界                     | `shared.service.ts` 的 realm 校验在 `AUTH_REALM_ENFORCE=false` 时只 warn；`mobile-app` 当前映射 app realm                                                                                                                        | QR scan/confirm **显式**检查 `user.realm === 'admin'` 与确认端 clientType；**即便 `AUTH_REALM_ENFORCE=false` 也必须断言**；跨 realm 返回 40121 语义；40137 保留给 App realm 登录计划的身份冲突，不要表达 ticket 无效 |
| 审计                           | `audit.ts` 有 `QR` 登录类型，`log-auth.entity.ts` 的 CHECK 也接受 `qrcode`；但 `auth-audit.service.ts` 没有 intent 事件                                                                                                          | 新增 `login_intent_create/attach/approve/deny/consume/cancel/expire/reuse`；记录 `intentRef` / userId / webDeviceId / desktopDeviceId / outcome / reason；**不记 ticket 原文**                                       |
| 跨实例状态通知                 | `AppTechSseService.clients` 是进程内 `Map`，`sendToClient` 只投本进程；R3 计划已登记 OAuth SSE 跨实例缺口                                                                                                                        | P0 用 POST 轮询读 Redis 状态（天然跨实例）；P1 的 SSE **只复用 R3 事件总线**，不自建 Redis pub/sub                                                                                                                   |
| 限流                           | `throttler.service.ts` 明确进程内；多副本阈值会线性放大                                                                                                                                                                          | ticket 按 IP + device；scan/confirm 按 userId + device + ticket；exchange 按 device + IP；失败按 ticket 计数；不要只依赖 `@WalnutAdminDecoratorThrottle`                                                             |
| admin 登录页 UI                | `QR.vue` 的 `getUrl()` 返回百度占位；`WQRCode` 只在本地计时                                                                                                                                                                      | ticket → 渲染二维码（内容只用 ticket 原文或 `#t=` fragment）→ 轮询 `state` → `exchange` → `ExecuteCoreFnAfterAuth(at, sessionKey)`；失败 / 过期 / 被拒绝都有明确文案；不渲染假二维码                                 |
| 开关语义                       | `app.auth.qrcode` seed 为 `0`；服务端只把它映射成 `qrcode: boolean`                                                                                                                                                              | 复用这一个开关作为唯一真源；开启后若确认端未上线，返回「暂不可用」；不要新增第二个 `webEnable`                                                                                                                       |
| ticket 传输与日志              | 服务端日志已剥 query（`apps/server/apps/api/src/middleware/src/logger.middleware.ts`）且 `ticket` 在敏感键里，但 nginx access log 的 `$request` 仍包含 query（`deploy/nginx/nginx.conf`）；深链日志打印完整 URL（`deeplink.ts`） | ticket 只放 POST body / URL fragment / 深链 fragment；深链日志只打 path + 摘要；二维码内容只放 ticket，不放 AT / RT / 用户信息                                                                                       |
| 与现有登录策略的冲突           | 默认 `onNewLogin=REJECT`，`generateRefreshToken` 在同设备同端已有现役行时抛 40109                                                                                                                                                | exchange/claim **消费前预检**：`reject` 且现役存在 → 40109 且不消费；`replace` → 由策略撤销旧会话；`allow` → 受 `maxSessions` 约束                                                                                   |
| 测试与运维                     | 没有 QR spec；e2e profile 以 `apps/e2e/scripts/stack-profiles.ts` 当前清单为准，没有 QR 专用 profile                                                                                                                             | 单测覆盖 CAS / 过期 / 设备不符 / 重放 / 并发；集成覆盖 ticket→scan→confirm→exchange→refresh→permissions；e2e 用两个浏览器 context（各自独立 127/8 IP）                                                               |
| ticket 清理                    | 没有 QR 表，只能靠 Redis TTL                                                                                                                                                                                                     | P0 不建表；TTL 到期即失效；审计只落 `sys_log_auth` / `[AuthAudit]`，不要把 ticket 原文入库                                                                                                                           |

### 2.2 本机桌面端发现 / 一键登录

| 缺口                             | 现状证据                                                                                                                                                              | 需要补什么                                                                                                                                                                       |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 本地发现 API                     | `loopback.ts` 只分流 `/api`、`/socket`，其余一律走静态 / SPA 回落；全文没有 `access-control-*` / `OPTIONS` 处理                                                       | **P1**：新增只服务本机的 `/v1/desktop/*`，显式处理 OPTIONS、限定 allowlist origin；P0 深链不需要本地 API                                                                         |
| 端口可发现性                     | `loopback.ts` 默认 `port=0`（内核随机），Web 无法从页面得知端口                                                                                                       | 深链方案不需要端口；P1 的 loopback 探测需要固定发现端口（与随机主端口分离），**且必须先在 ADR 0040（或新 ADR）登记**（现行 ADR 明确否定固定端口）                                |
| 深链 payload                     | `deeplink.ts` 只 `find` 字符串，`handleDeepLink` 只日志 + focus；`index.ts` 三个入口都调同一个 handler                                                                | 解析 `walnut-admin://auth/device?intent=...&challenge=...`（允许的 path 白名单）；verifier 不进 URL；冷启动排队到窗口 ready；通过 IPC 通知 renderer；日志脱敏                    |
| 渲染层确认 UI                    | 没有确认页 / 路由 / API；admin 路由只有 `/auth`、`/mfa-required` 等                                                                                                   | 新增 admin 路由（建议 `_auth: true`）或当前页 modal：显示「即将登录的站点 + 浏览器/系统 + 掩码账号 + 短码 + 确认端设备名」，用户显式确认；未登录桌面端时提示先登录，不能自动确认 |
| IPC 通道                         | preload 只暴露 `getVersion / getEnvironment / notify`；没有 intent 相关通道                                                                                           | 新增最小 `desktop:device-intent`（main → renderer）与 `desktop:confirm-device-intent`；沿用 `isTrustedSender` 校验发送方；intent 只存内存；不暴露私钥 / 文件路径 / 原始通道      |
| 已安装检测 / 唤起                | Web 侧没有 `window.desktop` 或 `walnut-admin://` 的任何引用；深链未处理时浏览器只会弹协议提示或静默失败                                                               | 登录页提供「使用桌面端登录」按钮 + 失败兜底文案；P1 才评估 loopback 固定端口探测；不要假设所有浏览器都支持自定义协议唤起                                                         |
| HTTPS / 证书                     | loopback 是 `http://127.0.0.1:<port>`；`certificate-error` 一律拒绝；[ADR 0040](../adr/0040-desktop-shell-loopback-integration.md) 明确「壳到 loopback 这一跳是明文」 | P0 不做 loopback HTTPS；若未来要 HTTPS，需要本地 CA / 系统信任策略，不能自签名后指望 Electron 放行；Web → loopback 还要过浏览器 LNA / 混合内容 / CORS                            |
| Web → loopback 的浏览器限制      | loopback 无 CORS；Chrome 142+ 的 Local Network Access 会对公网页面访问本机网络弹权限；Safari / Firefox 行为不同                                                       | P0 深链绕开这些问题；P1 loopback 探测必须实现 CORS allowlist + `Access-Control-Allow-Private-Network` / LNA 权限失败兜底，并在产品上接受「部分浏览器不可用」                     |
| loopback Origin 信号不适用于 Web | `applyLoopbackOriginSignal` 只在 `Origin === http://<Host>`（即 loopback 页面自身）时注入；后端只认 `Origin` 是 loopback 且与信号相等                                 | 不要让 Web 页面直接调 `/api` 并指望这个信号；Web 的认证走正常同源 API；P1 本地端点不能把它当成「已认证 Web 用户」的通道                                                          |
| 桌面端生命周期                   | `index.ts` 窗口全关即退出；`desktop-app-plan.md` 明确托盘常驻不做                                                                                                     | 「Web 随时一键登录」要求桌面端常驻；P0 只能要求用户先打开桌面端，深链失败给明确指引（「没有反应？使用验证码」）                                                                  |
| 本地端点的认证                   | Web 不能读桌面端的 HttpOnly `DEVICE_ID` / `RT_JTI`；桌面端 session 在 `persist:desktop` 分区                                                                          | P1 本地端点只接受「intentId + challenge + 显式确认」的唤醒，不返回账号 / token；桌面端确认时用自己的 AT 调服务端，服务端才是唯一权威                                             |
| 设备身份 / keypair               | 只有服务端随机 deviceId；桌面端没有本地密钥对                                                                                                                         | **P0 就上**（实施计划 H4/D1/D2）：Ed25519 私钥 `safeStorage`、公钥注册到 `auth_device_key`；loopback 只是通道，身份 = 密钥 + 原生确认 + intent + verifier                        |
| 管理员手机 APP                   | `apps/mobile-app` 零业务，没有 clientType / device / sign；`mobile-app` 在 contract 里是 app realm                                                                    | **`admin-mobile` 已拍板**；前置成本见 2.3；它是 QR 的正式确认端，不退化为 `admin-web` 第二会话                                                                                   |

### 2.3 `admin-mobile` 的前置成本（已拍板）

| 面              | 缺口 / 落点                                                                                                                                                                                                                          | 漏了会怎样                                             |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| contract        | `ClientType.ADMIN_MOBILE = 'admin-mobile'`、`ClientTypeList`、`CLIENT_TYPE_REALM_MAP` 映射 admin；`BROWSER_CLIENT_TYPES` 不含它（原生端 RT 走 body）                                                                                 | 端不被识别；RT body/cookie 判定错                      |
| realm / 策略    | `getRealmByClientType` 返回 admin；`createDefaultClientPolicy` 给新端合理默认，不能落到 `?? DefaultRealm`；`auth_client_policy` 初始行                                                                                               | 新端被当 app realm 或策略为空                          |
| DB CHECK / 迁移 | `auth_refresh_token.ck_rt_client_type`、`sys_log_auth.ck_log_auth_client_type`、`auth_client_policy.ck_client_policy_client_type` + 初始策略行；按 `DROP CONSTRAINT` + `ADD CONSTRAINT`，大表低峰，必要时 `NOT VALID` + `VALIDATE`   | 登录 / 刷新 / 审计写库 CHECK 失败；迁移锁表            |
| parity          | refresh / mfa / socket 的端一致性校验与白名单；建议 `requireDevice=true`、`requireSign=true`、`requireCap=false`、`maxSessions=3`、`onNewLogin=replace`（`same_client`）                                                             | 刷新被拒、MFA 登不上、Socket 握手失败                  |
| sign guard      | `sign.guard.ts` 的 native 分支把 `x-sign-mode` 硬编码为 `miniapp`、签名原文固定 `MINIAPP_SIGN_UA`、依赖 `MiniAppSignService`；需参数化为 `x-sign-mode: native`（`miniapp` 作别名）、按 clientType 选 UA、抽通用 per-session 签名服务 | App 全站 40112/40113；或为省事开 `SignFree` 把防线拆掉 |
| 登录入口        | OTP / OPAQUE / MFA 三处端允许集加 `admin-mobile`（登录端点是 `@Public`）；三处共享同一份常量                                                                                                                                         | App 登不上；或入口散落成第三处白名单                   |
| 发布            | 相机 / 相册扫码插件、Android 签名、深链 intent-filter、隐私合规、真机矩阵                                                                                                                                                            | 无法上架 / 扫码不可用                                  |

## 3. 风险

| 风险                                              | 证据                                                                                                                                                                  | 影响 / 缓解                                                                                                                                                                                                                               |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **登录 CSRF / 二维码调包**（高）                  | 任何网页都能导航到 `walnut-admin://...`；深链 handler 现在会直接聚焦；确认端若自动确认，攻击者可把自己的 ticket 发给受害者扫 / 点                                     | 确认端必须显示「登录到哪个站点 + 哪个浏览器/系统 + 哪个账号 + 短码」，用户显式点确认；ticket 绑定 Web deviceId（签名 HttpOnly cookie）；短 TTL；服务端记录确认端 user/device；**绝不自动确认**                                            |
| **realm 越界**（高）                              | `AUTH_REALM_ENFORCE` / `AUTH_CLIENT_ENFORCE` 默认都是 `false`，`shared.service.ts` 与 `access-payload.validator.ts` 在 observe 模式只 warn；`mobile-app` 是 app realm | QR scan/confirm 与 device approve **显式断言** `realm === admin` 且 clientType 在 admin 集合；**即便 `AUTH_REALM_ENFORCE=false` 也不能省**；跨 realm 直接拒绝；集成测试不依赖环境开关                                                     |
| **Web 与 loopback 的 Origin / Cookie 边界**（高） | `applyLoopbackOriginSignal` 只认 loopback 页面自身；后端 guard 同口径；Web 的 origin 是 `https://...`，不会命中                                                       | 不要把 loopback 信号放宽到任意 Web origin；Web 认证走同源 `/api`；P1 本地端点必须单独做 CORS allowlist + intent + 显式确认                                                                                                                |
| **ticket 进 URL / 日志**（高）                    | nginx `$request` 含 query；深链日志打印完整 URL；二维码内容天然可被截图                                                                                               | ticket 放 POST body / URL fragment / 深链 fragment；服务端日志已掩码 `ticket`（`apps/server/apps/api/src/middleware/src/logger.middleware.ts`），但 nginx 与深链日志仍需处理；二维码只放 ticket，不放 AT / RT / 用户信息；短 TTL + 一次性 |
| **SSE 跨实例丢消息 / 匿名通道**（高）             | `AppTechSseService.clients` 是进程内 `Map`；`sendToClient` 不在本进程返回 false；R3 计划已登记 OAuth SSE 跨实例缺口；OAuth SSE 直接投 AT + sessionKey                 | P0 用 **POST 轮询** 查状态；P1 若加 SSE，只推 state/version/intentRef，不推 token；跨实例只复用 R3 事件总线，不自建 pub/sub                                                                                                               |
| **跨实例 socket 撤销仍是进程内**（中）            | `libs/const/src/app/event.ts` 明确进程内；`socket.service.ts` 只遍历本进程；`socket.adapter.ts` 没有 Redis adapter                                                    | HTTP 面靠 Redis 会话键已即时失效；已建立的长连接可能继续收到事件，直到重连 / reconcile。QR 登录本身不依赖 socket                                                                                                                          |
| **桌面端没运行 / 关窗即退出**（中）               | `index.ts` 窗口全关即退出；`desktop-app-plan.md` 明确托盘常驻不做                                                                                                     | 不把「发现桌面端」做成登录硬依赖；P0 深链失败提示「请先打开桌面端 / 使用验证码」；要随时一键登录，需所有者拍板托盘常驻                                                                                                                    |
| **固定端口与 ADR 0040 冲突**（中）                | ADR 0040 在 Alternatives 中明确否定固定端口、选择随机端口（`port=0`）                                                                                                 | D3 开工前先修订 ADR 0040（或新 ADR）：固定端口只用于发现握手、与随机主端口分离、仍只绑 `127.0.0.1`、Host/Origin 白名单不变、冲突静默回退；**不要先改代码再补 ADR**                                                                        |
| **默认登录策略导致 40109**（中）                  | `createDefaultClientPolicy` 的 `onNewLogin=REJECT`；`generateRefreshToken` 同设备同端现役行抛 40109                                                                   | claim/exchange 消费前预检；`reject` 不消费票据；`replace` 由策略撤销旧会话；`allow` 受 `maxSessions` 约束；客户端明确出口，不静默顶号                                                                                                     |
| **CAP 误豁免**（中）                              | admin-web 登录入口有 CAP；admin-mobile 原生端不能跑 cap.js；QR exchange 的 CAP 是开放决策                                                                             | Web 侧 ticket/claim 按登录入口 CAP 口径；scan/confirm 走已登录端策略；`admin-mobile require_cap=false` 只对新端生效；exchange 的 CapFree 是 P0 开放决策，必须登记                                                                         |
| **同机任意网页 / 进程访问 loopback**（中）        | ADR 0040 已登记：Host 白名单只挡 DNS rebinding，挡不住同机恶意进程 / 网页直接访问随机端口                                                                             | P1 本地端点保持只绑 `127.0.0.1`、Host + Origin + JSON + 自定义头 + 限流；不把本地端点做成「无认证的发 token / 代理」入口                                                                                                                  |
| **realIp 退化 127.0.0.1**（低-中）                | ADR 0040 明确桌面端 `realIp` 恒为 127.0.0.1                                                                                                                           | QR / device 的 IP 风控对桌面端会退化；按 userId / deviceId / intentRef 维度补限流与审计，不要只靠 IP                                                                                                                                      |
| **移动端 SignFree 诱惑**（中）                    | `sign.guard.ts` 对非浏览器端强制 native 签名；`client-policy.validation.ts` 要求启用端 `requireDevice && requireSign`                                                 | `admin-mobile` 必须实现 native 签名；不要为了 QR confirm 给整个端开 `SignFree`，最多对单个 confirm 端点做有理由的豁免并登记                                                                                                               |
| **审计 / 日志含凭据**（中）                       | `auth-audit.service.ts` 只记 id；OAuth SSE payload 带 AT + sessionKey；`sys_log_auth` 有 `qrcode` 类型                                                                | 审计只记 `intentRef` / userId / deviceId / 结果；状态查询不返回 AT；兑换响应只在成功时返回 AT + sessionKey，且不写日志                                                                                                                    |

## 4. 建议模块边界

### 4.1 状态机与 Redis 键

状态（与实施计划一致）：

```text
PENDING --scan--> ATTACHED --confirm--> APPROVED --exchange CAS--> CONSUMING --issue ok--> CONSUMED
   |                 |                     |                              |
   +-- TTL ----------+-- TTL --------------+-- TTL -----------------------+-- issue fail --> APPROVED（同 owner 租约内）
   +-- cancel ------> CANCELLED             +-- deny ---------------------> DENIED
```

- `ATTACHED` 只在确认端先「打开确认页 / attach」时写入；P0 不要允许 `PENDING -> APPROVED`
  （会少掉「确认端绑定」这一道，和计划的状态机不一致）。
- ticket 原文建议 `randomBytes(32).toString('base64url')`；Redis 键只存 `sha256(ticket)`，原文只在
  ticket 响应里回一次。
- 所有迁移用一段 Lua 原子完成：读 `{v,state,...}` → 校验 `state` / `webDeviceId` / deadline →
  写新状态 / 版本 +1 / TTL；现有 `cache.service.ts` 的 `GETDEL` / `deleteIfValue` /
  `takeIfValueWithAttempts` 都不足以表达「多状态 + 设备绑定 + 幂等确认」，在
  `login-intent.ticket.service.ts` 内自带 Lua，不扩散到通用 cache。
- `CONSUMING` 用 owner 租约（10s）；`CONSUMED` tombstone 10 分钟；`DENIED/CANCELLED` 2 分钟。

| Redis key                         | 值                                                                         | TTL                | 用途                               |
| --------------------------------- | -------------------------------------------------------------------------- | ------------------ | ---------------------------------- |
| `AUTH:INTENT:{<idHash>}:STATE`    | `{ v, kind, state, web, attach, approve, matchCode, consumingOwner, ... }` | 硬上限或 tombstone | 票据主状态；键只存 hash            |
| `AUTH:INTENT:{<idHash>}:ATTEMPTS` | 整数                                                                       | 与票同 TTL         | 确认失败 / 猜测计数；达上限删票    |
| `AUTH:INTENT:{<idHash>}:VERIFIER` | `sha256(verifier)`                                                         | 与票同 TTL         | device 流专用；QR 流不建           |
| `AUTH:INTENT:WEB:{<webDeviceId>}` | `{ idHash, kind, expiresAt }`                                              | 300s               | 单设备活跃票索引；过期 vs 未知判据 |
| `AUTH:INTENT:RATE:<scope>:<id>`   | 整数                                                                       | 窗口长度           | 跨实例限流                         |

不新增 QR 表。审计落现有 `sys_log_auth`（`type=qrcode`）与 `[AuthAudit]` 结构化日志；P0 不需要
持久化 ticket 全生命周期。

### 4.2 API 与 guard 组合

| 端点                     | 身份语义                                                                                       | 关键校验                                                                                                   | 返回                                                                            |
| ------------------------ | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `POST /auth/qr/ticket`   | `@Public` + `@RequireClientType([admin-web, admin-desktop])`；签名 HttpOnly `DEVICE_ID` cookie | `app.auth.qrcode` 开启；设备存在；按 IP / device 限流；CAP 按登录入口口径                                  | `{ ticket, expiresAt, pollAfterMs, matchCode, qrPayload }`；ticket 原文只回一次 |
| `POST /auth/qr/status`   | 匿名 + `DEVICE_ID` cookie                                                                      | ticket 存在；`web.deviceId` 与当前设备一致；不返回 AT                                                      | `{ state, version, expiresAt, attached?, approved? }`                           |
| `POST /auth/qr/scan`     | `@RequireRealm(admin)` + `@RequireClientType([admin-desktop, admin-mobile])`                   | 显式 admin realm；clientType 在集合；ticket 未过期；首次绑定                                               | `{ state, version, expiresAt, web, account, matchCode }`                        |
| `POST /auth/qr/confirm`  | 同上 + step-up（按策略）                                                                       | 与 attach 绑定完全一致；显式 `decision: 'approve' \| 'deny'`                                               | `{ state, approvedAt? }`                                                        |
| `POST /auth/qr/exchange` | 匿名 + `DEVICE_ID` cookie + Origin                                                             | `state=APPROVED`；`webDeviceId` 匹配；Lua `CONSUMING`；40109 预检；`clientContext` 用票内 `web.clientType` | `{ accessToken, sessionKey, clientType }`；RT jti 只写 HttpOnly cookie          |
| `POST /auth/qr/cancel`   | 匿名 + `DEVICE_ID` cookie                                                                      | 只能取消自己的 ticket；PENDING/ATTACHED/APPROVED → CANCELLED                                               | `{ state }`                                                                     |

要点：

- `ticket / status / exchange / cancel` 应挂 `AuthRequestOriginGuard`（`apps/server/apps/api/src/modules/auth/auth-request-origin.guard.ts`），
  防跨站创建 / 兑换；`scan/confirm` 是原生 / 桌面客户端，走自己的会话与签名。
- `ticket / status / exchange` 的匿名边界沿用现有登录端点；但不能给 `confirm` 也开 `SignFree`，
  否则任何拿到 AT 的客户端都能确认。
- `exchange` 的 `clientContext` 用票内 `web.clientType`（`realm` 由 `getRealmByClientType` 推导），
  `deviceId` 用票内 `web.deviceId`，**不要**用桌面端 / 扫码端的 deviceId，也不要固定 `admin-web`。
- 如果 e2e 允许扫码端是 admin-web 第二会话，`scan/confirm` 的 clientType 白名单由
  `AUTH_QR_ALLOW_WEB_CONFIRMER` 临时扩集；生产恒关。

### 4.3 代码落点

| 层        | 新增 / 修改                      | 建议路径                                                                                                                                                                                   | 说明                                                                                                                                             |
| --------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| contract  | 新增 QR / device 路由常量        | `packages/platform-any/contract/src/routes.ts`                                                                                                                                             | `AuthRoutes.QR_TICKET / STATUS / SCAN / CONFIRM / CANCEL / EXCHANGE`（`QR_EVENTS` P1）+ `DEVICE_*`；保持 `as const`，更新快照                    |
| contract  | 新增响应码                       | `packages/platform-any/contract/src/response-code.ts`                                                                                                                                      | `40050–40066`；复用 40109/40119/40121/40122/42901/50301；40137 保留                                                                              |
| contract  | 可选 SSE 事件                    | `packages/platform-any/contract/src/sse.ts`                                                                                                                                                | P0 用轮询则**不加**；P1 只加 state/version/intentRef，不投 token                                                                                 |
| contract  | clientType 决策                  | `packages/platform-any/contract/src/client.ts`                                                                                                                                             | M0a：新增 `admin-mobile`（admin realm）；不改造 `mobile-app`                                                                                     |
| libs/auth | intent 领域模块                  | 规划目录 apps/server/libs/auth/src/modules/login-intent/                                                                                                                                   | 状态机 / Lua / rate / audit / module；只依赖 `AppTechCacheService`                                                                               |
| libs/auth | ticket 服务                      | 规划文件 login-intent.ticket.service.ts                                                                                                                                                    | Redis 键、状态机 Lua、创建 / 读取 / 迁移 / 消费、失败计数                                                                                        |
| libs/auth | 登录编排                         | 规划文件 login-intent.qr.service.ts / `login-intent.device.service.ts`                                                                                                                     | 校验确认端 realm / clientType；调 `generateAuthTokens`；发审计                                                                                   |
| libs/auth | 审计 / 限流                      | 复用 `AuthAuditService`、Redis 计数                                                                                                                                                        | 新增 `login_intent_*`；不要只依赖进程内 throttle                                                                                                 |
| app       | QR controller / DTO / module     | 规划目录 apps/server/apps/api/src/modules/auth/modules/qr/                                                                                                                                 | controller 留 app（依赖 Swagger DTO 与 guard 组合），与 OAuth / Wechat 同构；在 `auth-http.module.ts` 注册                                       |
| app       | device controller / DTO / module | 规划目录 apps/server/apps/api/src/modules/auth/modules/device/                                                                                                                             | intent create/status/detail/attach/approve/deny/claim + key 注册 / 轮换 / 吊销 / 列表                                                            |
| admin     | 真实 QR 组件                     | `apps/admin/src/views/auth/src/common/QR.vue`                                                                                                                                              | 替换百度占位；ticket → 渲染 → 轮询 → exchange → `ExecuteCoreFnAfterAuth`；过期 / 拒绝 / 成功态                                                   |
| admin     | API 模块                         | 规划文件 apps/admin/src/api/auth/qr.ts                                                                                                                                                     | 端点 + 类型；不要新增 axios 实例，复用现有 `API` 惯例                                                                                            |
| admin     | 确认页（仅 e2e PoC）             | 规划文件 apps/admin/src/views/qr/Confirm.vue + 路由                                                                                                                                        | 仅当 e2e 用 admin-web 第二会话时需要；显示站点 / 浏览器 / 账号 / 短码，显式确认                                                                  |
| desktop   | 深链解析 + IPC + 密钥            | `apps/desktop/src/main/deeplink.ts`、`apps/desktop/src/shared/ipc.ts`、`apps/desktop/src/preload/index.ts`、`apps/desktop/src/main/index.ts`、规划文件 apps/desktop/src/main/device-key.ts | 解析 `walnut-admin://auth/device?...`；日志脱敏；冷启动排队；`device-key` 只主进程可用                                                           |
| desktop   | 原生确认 + 签名                  | 规划文件 apps/desktop/src/main/device-confirm.ts                                                                                                                                           | `dialog.showMessageBox` 默认拒绝、60s 超时；Ed25519 签名；不自动批准                                                                             |
| desktop   | P1 本地探测                      | `apps/desktop/src/main/loopback.ts` + `local-api.ts`                                                                                                                                       | **先改 ADR 0040**；固定发现端口、`/v1/desktop/hello` 与 `/v1/desktop/intent`、CORS allowlist、OPTIONS、Host 校验；不要复用 `/api` 的 Origin 信号 |
| 测试      | 单测 / 集成 / e2e                | `apps/server/libs/auth/src/modules/login-intent/__tests__/*`、`apps/server/apps/api/test/integration/auth/{qr,device}.*`、规划文件 apps/e2e/tests/journey/device-login.spec.ts             | 覆盖并发、过期、设备不符、重放、realm 拒绝、40109 分支                                                                                           |
| 文档      | 侧边栏                           | `apps/docs/.vitepress/config/zh.ts`                                                                                                                                                        | **已登记**（plans 段有 `self-built-qr-device-login-repo-assessment` 条目）；不需要再改侧边栏                                                     |

### 4.4 不造第二套会话

- 不新增 token 类型、不新增 cookie 名、不新增 session 表；QR / device 只调 `generateAuthTokens`，
  拿到的就是现有 `AUTH:SESSIONS` 键 + `auth_refresh_token` 行。
- 不把 ticket 当作 session：ticket 只在 `APPROVED -> exchange` 之间作为一次性凭据；兑换后立即失效。
- 不在 QR / device 模块里复制 `AuthClientPolicyService` 的端策略；通过 `clientContext` 传入票内
  `web.clientType`，让现有策略生效。
- 不在桌面端本地保存 AT / RT；桌面端确认只用它自己现有的 session（`persist:desktop` 分区）。

### 4.5 本机桌面端发现的推荐边界（D2 先、D3 后）

- **P0：D2 深链 + 设备密钥最小闭环，不做 loopback 探测。** Web 创建 intent →
  `window.location.href = 'walnut-admin://auth/device?intent=...&challenge=...'` → 桌面端解析、
  聚焦、IPC 给 renderer → 用户在桌面端原生确认 → 主进程签名 → renderer `attach/approve` →
  Web 轮询 `claim`。这样不需要 CORS、LNA、证书、固定端口，也不依赖 Web 能读 loopback。
- **P1：D3 loopback 固定端口探测。** 只有产品坚持「未点击前显示桌面端在线」时才做：与随机主端口
  分离的 `127.0.0.1:<固定端口>`，只提供 `/v1/desktop/hello`（返回协议 / 实例 / 时间，不返回
  deviceId / token），CORS 只允许配置过的 admin origin，OPTIONS 显式处理，失败静默降级到深链。
  **开工前先修订 ADR 0040。**
- **不做**：桌面端扫局域网、mDNS、UDP 广播、BLE；这些只在未来「跨设备发现」时才有意义。

## 5. PoC 最小闭环（D2）

### 5.1 最小文件 / 接口

1. `packages/platform-any/contract/src/routes.ts`：新增 `DEVICE_INTENT / STATUS / DETAIL / ATTACH /
   APPROVE / DENY / CLAIM` + `DEVICE_KEY*`。
2. `packages/platform-any/contract/src/response-code.ts`：新增 `40060–40066`（复用 40109/40119/40121/40122/40137）。
3. 规划目录 apps/server/libs/auth/src/modules/login-intent/：`login-intent.types.ts`、`login-intent.ticket.service.ts`、
   `login-intent.rate.service.ts`、`login-intent.audit.ts`、`login-intent.module.ts`。
4. 规划目录 apps/server/apps/api/src/modules/auth/modules/device/：controller / DTO / module；在
   `auth-http.module.ts` 注册。
5. 规划文件 apps/desktop/src/main/device-key.ts、`device-confirm.ts`、`deeplink.ts`、`shared/ipc.ts`、
   `preload/index.ts`、`main/index.ts`。
6. 规划文件 apps/admin/src/utils/desktop/device-login.ts、规划文件 apps/admin/src/views/auth/src/common/DesktopLoginButton.vue、
   `apps/admin/src/views/auth/src/index.vue`。
7. `apps/server/libs/auth/src/modules/login-intent/__tests__/*`、
   `apps/server/apps/api/test/integration/auth/device.*`（规划）。

最小接口（字段级，不列实现）：

```text
POST /auth/device/intent          -> { intentId, challenge, verifier, expiresAt, pollAfterMs, matchCode }
POST /auth/device/intent/status   body { intentId, verifier } -> { state, version, expiresAt }
POST /auth/device/intent/detail   body { intentId } -> { intentId, state, web, account, matchCode, expiresAt }
POST /auth/device/intent/attach   body { intentId, challenge } -> { state }
POST /auth/device/intent/approve  body { intentId, challenge, decision, keyId, signature, issuedAt } -> { state }
POST /auth/device/intent/deny     body { intentId, challenge, keyId, signature, issuedAt } -> { state }
POST /auth/device/intent/claim    body { intentId, verifier } -> 200 PENDING | 200 { accessToken, sessionKey, clientType }
POST /auth/device/key             body { publicKey, alg: 'ed25519', deviceLabel? } -> { keyId, createdAt }
```

P0 的确认端是桌面壳自己的会话（`admin-desktop`）；Web 最终拿到的是 `admin-web` 会话（票内
`web.clientType`）。扫码（QR）的正式确认端是 `admin-mobile`，不在这个 PoC 内。

### 5.2 必须有的测试

- 单测：state 迁移全覆盖；两个 confirm / 两个 claim 并发只有一个赢家；过期 / 已用 / 设备不符；
  verifier `timingSafeEqual`；签名正确 / 错误 key / 已吊销 key / `issuedAt` 越窗 / challenge 不匹配；
  深链白名单 / 超长 / fragment 提取 / 日志不含 ticket。
- 集成：真实 PG + Redis；create → attach → detail → approve（正确签名）→ claim；断言新 RT 行
  `client_type=admin-web`、`realm=admin`、`device_id=webDeviceId`；refresh 成功；`/auth/sessions`
  可见；40109 时票未被消费；跨 realm 拒绝。
- e2e：两个 browser context 各用 `uniqueLocalIp()`；一个发起、一个确认；断言发起端 URL / history /
  localStorage / sessionStorage 里没有 ticket / verifier；AT 不在 `localStorage`。
- 手工 smoke：Windows 协议注册；冷启动 / 已有实例 / 关窗后重开三种入口；日志不含 ticket；
  原生对话框默认拒绝、60s 超时。

### 5.3 不在 P0 的内容

- 不做 loopback 固定端口 / CORS / LNA（D3 / P1）。
- 不做管理员手机 APP 的 M1/M2（`admin-mobile` 已拍板，但排在 D2 之后）。
- 不做小程序扫码（app realm + 无扫码页 + 无相机声明）。
- 不做桌面端 LAN 扫描 / mDNS / UDP。
- 不做 loopback HTTPS / 自签名证书。
- 不做 SSE 推送 token；P0 用 POST 轮询 + claim。

## 6. 决策对照

| #   | 决策                  | 结论                                                                                  |
| --- | --------------------- | ------------------------------------------------------------------------------------- |
| 1   | 首发扫码端            | **`admin-mobile`（已拍板）**；e2e 用 admin-web 第二会话；桌面端粘贴 ticket 为 P1 可选 |
| 2   | `mobile-app` 的 realm | **新增 `admin-mobile`（admin realm）**；不改造现有 `mobile-app` 的 app realm 语义     |
| 3   | 本机发现方式          | **D2 深链 + 设备密钥先做；D3 loopback 固定端口 P1**；D3 前先修订 ADR 0040             |
| 4   | 桌面端生命周期        | 维持关窗即退出（P0）；「随时一键登录」需要托盘常驻，另议                              |
| 5   | 设备身份              | **P0 就上 keypair**（Ed25519 + safeStorage + `auth_device_key`）；不是 P1 才评估      |
| 6   | 独立 exchange code    | **P0 不做**（开放决策 #6）；ticket + `DEVICE_ID` 即兑换凭据                           |
| 7   | 票据表                | **P0 不建表**（Redis TTL + `sys_log_auth`）；P1 视合规再评估                          |

另需明确的非决策项（直接按安全基线执行）：

- 确认页必须显示「站点 + 浏览器/系统 + 账号 + 短码 + 确认端设备」，用户显式确认；**任何深链都
  不得自动确认**。
- ticket 只放 POST body / URL fragment / 深链 fragment；不放 query / path；不写日志；短 TTL、
  一次性、绑定 Web deviceId。
- QR scan/confirm 与 device approve 必须显式校验 admin realm；不能依赖 `AUTH_REALM_ENFORCE`
  的默认 observe 模式；40137 只用于跨 realm 身份冲突。
- 不新增第二套 session / token / cookie；QR / device 只调现有 `generateAuthTokens`。

## 7. 后续文档与实施提示

- 本页已在 `apps/docs/.vitepress/config/zh.ts` 的 **plans** 侧边栏登记（2026-12-12 核对：
  plans 段有 `self-built-qr-device-login-repo-assessment` 条目）；不需要再改侧边栏。
- 实施时先补 contract 快照（`packages/platform-any/contract/src/__snapshots__/index.test.ts.snap`），
  再改 server / admin / desktop；contract 快照 diff 是跨端契约变更的第一道门禁。
- QR / device 的 Redis key family 若进入 e2e 的设备清理 / 对账表，需要同步 `apps/e2e/lib/redis.ts`
  与 `apps/e2e/scripts/redis-gc.ts` 的 `DEVICE_KEY_FAMILIES`（`apps/e2e/AGENTS.md`）；
  至少不要让 e2e 的 `FLUSHDB` 禁用规则被破坏。
- 历史二维码章节（`wechat-ecosystem-roadmap.md` 的 §2.3 / §8）仍以「小程序 + 微信」为扫码端；
  新方向只复用其中的 ticket / 防重放原则，不复用其客户端假设。该文已在二维码章节加注
  「小程序 app-user 扫 admin-web 已被 2026-12-12 新方向否定，见新计划」。
