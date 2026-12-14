# Web 发现本机桌面端并一键登录调研（2026-12）

> **状态：调研 · 2026-12-12 定版（as-of 快照，不随代码维护）**
>
> **后续事实（2026-12-14）**：K7c 已完全移除 `admin-mobile`（无兼容层，不再签发）；
> 现役扫码确认端是 `admin-web` / `admin-desktop` / `miniapp` / `mobile-app` 的 admin 会话。
> 下文中的 `admin-mobile` 都是当时的设计 / 裁决记录，以
> [账号定 realm（K7）计划](../plans/auth-realm-from-account-plan.md) 为准。
>
> **范围**：只讨论「浏览器里的 Walnut Admin 登录页发现**同一台机器上正在运行的 Walnut Desktop**，
> 并让用户一键登录 Web」。**不讨论**「桌面端扫描同局域网其他设备」，也不把 mDNS/BLE 作为 P0。
>
> **证据口径**：规范与浏览器/平台官方文档标【官方】；产品帮助文档与公开实现标【产品】；
> 社区/逆向/企业发布说明标【社区】；未做真机实测的标「待验证」。浏览器权限与 Chromium 版本
> 变化很快，实施前按文末链接复核，不要把本篇当永久事实库。
>
> **读者**：仓库所有者、后续 Plan Agent、负责桌面端与认证链路的实现者。
>
> **一句话结论**：loopback 只是「同机」通道，不是身份。可信的一键登录 =
> **已注册的桌面端密钥 + 桌面端原生确认 + 后端签发的一次性 intent + Web 持有的 verifier**
> 四件事同时成立；IP、同 Wi-Fi、同公网出口都不构成认证。P0 先做**深链 + 设备密钥最小闭环**，
> loopback 固定端口探测是 P1 的发现增强。

## 0. 结论先行

### 0.1 所有者裁决与实施口径（2026-12-12，不再论证）

以下口径与[实施计划](../plans/self-built-qr-device-login-plan.md)一致；与旧版本篇或
[仓库评估](../plans/self-built-qr-device-login-repo-assessment.md)冲突时，以新口径为准：

1. **设备发现只做 Web/浏览器发现本机桌面端**；不做 LAN 其他设备、不做 mDNS/UDP/BLE。
2. **实施顺序：D2 深链 + 设备密钥最小闭环先做；D3 loopback 固定端口探测作为 P1 发现增强。**
   loopback 只是通道，身份 = 设备密钥 + 原生确认 + 后端 intent + Web verifier。
3. **手机 APP 扫码新增 `admin-mobile` 已拍板**，不复用 `admin-desktop` / `mobile-app` 作为手机端
   类型（`admin-desktop` 仍是本机一键登录的桌面确认端）；小程序 app-user 不扫 admin-web
   （与本篇的「本机发现」无直接关系，但同属一条登录路线）。
4. **小程序登录 = 账号密码 + 手机/邮箱 OTP**；微信 legacy 默认关闭（另计划）。
5. **QR 契约以实施计划为准**：错误码 `40050–40066`，40137 保留给跨 realm 身份冲突；
   exchange 的 clientType 用 ticket 内 `web.clientType`，不固定 admin-web。

### 0.2 推荐路线（按实施计划重排）

| 优先级          | 路线                         | 做什么                                                                                                                                                                                                                  | 为什么                                                                                            |
| --------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| **P0 主路径**   | **D2 深链 + 设备密钥**       | Web 创建 intent（`intentId + challenge + verifier`）→ 打开 `walnut-admin://auth/device?intent=...&challenge=...` → 桌面主进程原生确认框 → 主进程 Ed25519 签名 → 壳内渲染层调 `attach/approve` → Web 用 verifier `claim` | 不依赖固定端口 / CORS / LNA；能冷启动未运行的桌面端；密钥 + 原生确认 + 后端 intent 构成完整身份链 |
| **P0 兜底**     | 现有 OTP / 密码              | 邮箱/短信验证码或密码登录                                                                                                                                                                                               | 深链无响应 / 桌面端未装 / 未登录时，不能把用户挡在门外                                            |
| **P1 发现增强** | **D3 loopback 固定端口探测** | Web 探测 `127.0.0.1:<固定端口>`，带 Origin + 自定义头；桌面端校验后唤醒同一套 intent/确认/领取状态机                                                                                                                    | 已安装且运行时可提前显示「本机桌面端在线」；失败静默降级深链。**需要修订 ADR 0040**               |
| **P1 增强**     | 端口回退 / 密钥轮换 / 指标   | 固定端口列表与健康检查；密钥轮换与吊销；成功率指标                                                                                                                                                                      | 提升可达性与可运维性，但不改变信任模型                                                            |
| **P2 未来**     | mDNS / UDP / BLE             | 仅当产品扩展到「同 LAN 另一台设备」时再评估                                                                                                                                                                             | 普通网页读不到 mDNS；后端也看不到用户 LAN；当前同机场景不需要（见 §3.8 一段式边界）               |

### 0.3 关键结论

1. **同机证明不等于 IP 证明。** `127.0.0.1` 只能说明「请求来自这台机器」，任何本机进程/网页都能访问；
   真正让它变成登录的是**已注册桌面端密钥 + 用户在桌面端的显式确认 + 一次性 intent**。
2. **P0 用深链，loopback 是 P1 增强。** 深链不依赖端口/LNA/CORS，能冷启动桌面端，是实施计划
   已选的最小闭环；loopback 的提前发现体验更好，但受 LNA、端口占用、企业策略影响，放到 P1。
3. **不要用自签名 HTTPS 做 loopback。** `http://127.0.0.1` 本身就是安全上下文；自签名证书会让
   `fetch` 直接失败，浏览器没有「继续访问」的旁路。需要 TLS 时只能用受信任证书（企业 CA 或
   Plex 式受控域名），成本与风险都高于 HTTP loopback。
4. **LNA 是 Chromium 能力，不是通用标准。** Chrome 142+ 对 fetch/XHR 强制，145 拆成
   `local-network` / `loopback-network`，147 扩展到 WebSocket/WebTransport；Firefox/Safari 没有
   LNA。Web 端必须把「LNA 不可用/被拒绝」当作一等失败分支，而不是异常。
5. **普通网页不能做 mDNS/UDP 发现。** 没有 raw UDP socket；Direct Sockets 只对 Isolated Web App
   开放；后端也无法看到用户 LAN。因此「Web 后端发现局域网桌面端」在当前形态下不成立。
6. **深链/二维码都是「用户判断」通道。** IETF RFC 10027 明确指出跨设备通道本身未认证，
   主要依赖用户判断；二维码可被 Cross-Device Consent Phishing（CDCP）利用。必须短 TTL、一次性、
   展示来源与账号、默认拒绝。
7. **intent 必须由后端签发并只存哈希。** Web 持有 verifier，深链与 loopback 只传 `intentId` 与
   `challenge`；领取用 Redis `GETDEL`/CAS 原子消费；绑定 Web 的 `deviceId`、Origin、桌面端
   `deviceId` 与用户。不要把 verifier、AT、RT 放进 URL、日志或 mDNS TXT。
8. **现有 SSE 不适合直接复用为跨实例登录通道。** `AppTechSseService` 是进程内 Map；P0 用轮询
   claim；P1 若加推送，只复用 R3 事件总线，不自建 Redis pub/sub。

### 0.4 明确不做

- 不做「桌面端扫描同 LAN 其他桌面端/手机」；不做 mDNS/UDP 自动发现作为 P0。
- 不做 Web Bluetooth / WebUSB / NFC 去「找桌面端」；普通网页没有静默 BLE 扫描能力。
- 不做自签名证书 + `certificate-error` 放行；现有桌面端已经明确拒绝证书错误，不能倒退。
- 不做「同公网 IP / 同 Wi-Fi 即自动登录」；这会把 NAT/代理/合租网络变成认证因子。
- 不做零点击自动批准；桌面端必须有一次用户手势确认。

## 1. 范围与产品语义

### 1.1 为什么必须限定「同一台机器」

`127.0.0.1` 是**每台主机自己的** loopback。手机浏览器访问 `127.0.0.1` 访问到的是手机自己，不是桌面端；
另一台 PC 同理。因此：

- 「Web 发现本机桌面端」= 浏览器与桌面端在**同一操作系统实例/同一台机器**上。
- 若产品要让「手机/另一台 PC 的浏览器」登录到桌面端，需要的是**跨设备**通道（二维码、BLE、
  同 LAN 的 LNA 探测等），不是 loopback；这是另一个产品问题，本文只在第 8 节做边界说明。
- 当前所有者的拍板是「只做 Web/浏览器发现本机正在运行的桌面端」，本文严格遵守该范围。

### 1.2 浏览器里的「发现」到底是什么

普通网页**无法枚举本机安装了什么应用**，也没有「列出 localhost 服务」的 API。可用的「发现」只有两类：

| 方式              | 浏览器能做什么                                                         | 不能做什么                                                      | 适用           |
| ----------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------- | -------------- |
| 自定义协议        | 用户手势下打开 `walnut-admin://...`，由 OS 唤起已注册应用              | 不能判断应用是否已安装/已运行；不能静默唤起；不能拿到应用返回值 | **P0 主路径**  |
| loopback 端口探测 | 对已知的 `127.0.0.1:<port>` 发 `fetch`，按响应判断是否是 Walnut 桌面端 | 不能端口扫描全网；不能读进程列表；不能保证端口属于谁            | P1 发现增强    |
| 二维码/短码       | 展示二维码或数字码，让另一台设备扫码/输入                              | 不是「本机发现」；是跨设备用户中介                              | 不做（本方向） |

### 1.3 「一键」的真实含义

安全上可接受的「一键」是：

1. 用户在 Web 登录页点一次「使用本机桌面端登录」；
2. 用户在**桌面端原生确认框**点一次「允许登录」。

也就是 **1 次 Web 点击 + 1 次桌面确认**。零点击（自动批准）会把「用户在场」这个唯一强信号删掉，
只剩「某台机器上有个进程」，不值得做。产品文案应如实写成「一键发起，桌面端确认」，而不是「完全无感」。

### 1.4 「就在用户身边」的证明分解

| 信号                     | 能证明什么                            | 不能证明什么                         | 在本方案中的角色      |
| ------------------------ | ------------------------------------- | ------------------------------------ | --------------------- |
| 深链被 OS 唤起           | 桌面端已安装（或至少注册了协议）      | 桌面端正在运行；用户是否在场         | P0 唤醒通道           |
| `127.0.0.1` 可达         | 请求来自同一台机器                    | 是哪个进程/哪个网页；用户是否在场    | P1 候选通道，不是身份 |
| LNA 权限被授予           | 用户曾允许该站点访问本机              | 本次请求是用户想要的；桌面端可信     | P1 浏览器侧护栏       |
| 桌面端密钥签名           | 响应方持有已注册的桌面端私钥          | 用户在场；账号属于谁                 | 设备身份              |
| 桌面端原生确认           | 有一个能看到桌面屏幕的人点了允许      | 这个人一定是账号主人（共享机器除外） | 用户在场              |
| 一次性 intent + verifier | 本次批准只绑定到发起它的那个 Web 会话 | 不能防止用户主动点错                 | 会话绑定/防重放       |
| 同 LAN / 同公网 IP       | 网络位置相近                          | 身份、设备、用户意图                 | 不采用                |

**结论**：本方案证明的是「**同一台机器上的、已注册的 Walnut 桌面端，在用户当面确认后，为当前 Web 会话背书**」。
这比「同 LAN」强，但不是密码学意义上的距离证明；文档与 UI 都不要过度宣称。深链只能证明「桌面端被
唤起」，不能证明它已在运行；loopback 探测（P1）补的是「已运行」的发现，不是身份。

### 1.5 与现有微信方案的关系

仓库已有 [`wechat-web-pc-qr-login-research.md`](./wechat-web-pc-qr-login-research.md)，结论是微信快速登录
依赖本机微信客户端 + Chrome 142+ LNA。本方案是**自有能力**，不依赖微信：

- 复用对 LNA/loopback 的认知，但不复用微信的 iframe/`wxLogin.js`/端口探测。
- 微信链路按所有者裁决**只保留 legacy、默认关闭、不扩展**；本方案是独立的「桌面端」登录方式，
  两者不共享 ticket/确认端假设。
- 不要把微信快速登录的「探测本机客户端」误当成通用「设备发现」；它探测的是微信自己的端口，
  没有公开 API，也不适合作为自有协议模板。

## 2. 仓库现状与可复用面（先看接缝）

| 位置                                                                            | 现状                                                                                                                                                                                                                   | 对本方案的意义                                                                                                                   |
| ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `apps/desktop/src/main/loopback.ts`                                             | `127.0.0.1` 上起 HTTP 服务；静态 admin dist；`/api`、`/socket` 反代；`isAllowedHost` 只认 `127.0.0.1:<port>` / `localhost:<port>`；注入 `x-walnut-loopback-origin` 与 `admin-desktop` clientType；端口默认 `0`（随机） | **核心复用点**：Host 白名单、反代、clientType、Origin 信号都已存在；需要**固定端口/端口列表**与新的本地路由、CORS、Origin 白名单 |
| `apps/desktop/src/main/deeplink.ts`                                             | `walnut-admin://` 已注册；`findDeepLink` 从 argv 找 URL；`handleDeepLink` 目前只打日志 + 聚焦主窗；**日志会打印完整 URL**                                                                                              | 协议注册与单实例入口可复用；需要解析/校验/路由、日志脱敏；当前没有业务处理                                                       |
| `apps/desktop/src/main/security.ts`                                             | 权限处理器只放行 loopback origin 的 `notifications`；导航只允许 loopback；新窗口只放行 https 外链；IPC 发送方校验                                                                                                      | 安全默认是对的；**不要**为了 LNA 全局放开权限；桌面端自己的 renderer 与 loopback 同源，不需要 LNA                                |
| `apps/desktop/src/main/index.ts`                                                | 单实例锁、`second-instance`、`open-url`、`certificate-error` 拒绝、`persist:desktop` 分区                                                                                                                              | 深链冷启动/二次唤起、证书拒绝都可复用；需要把 intent 处理接到这些入口                                                            |
| `apps/desktop/src/preload/index.ts` + `shared/desktop-api.ts` + `shared/ipc.ts` | 只暴露 `getVersion` / `getEnvironment` / `notify`；通道名集中                                                                                                                                                          | 如确需 renderer 触发确认，只加最小 IPC 并校验 sender；**不要把私钥/verifier 暴露给 renderer**                                    |
| `apps/admin/src/views/auth/src/index.vue`                                       | 登录 tabs：OPAQUE / 短信 / 邮箱 / QR；`QR.vue` 目前是占位实现（指向示例 URL）                                                                                                                                          | 可加「桌面端」tab/按钮；QR 兜底需要另做，不能把占位当已完成                                                                      |
| `apps/admin/src/store/modules/user/user-auth.ts`                                | `ExecuteCoreFnAfterAuth(accessToken, sessionKey)` 统一收尾                                                                                                                                                             | 领取成功后直接复用，不新造登录态                                                                                                 |
| `apps/admin/src/utils/http/interceptors/request/interceptor.ts`                 | 请求固定声明 `admin-web`                                                                                                                                                                                               | Web 会话的 clientType 语义已存在；桌面端主进程直连后端时要显式声明 `admin-desktop`                                               |
| `apps/server/libs/auth/.../shared.service.ts`                                   | `generateAuthTokens` 统一签发 AT/RT/session，处理 realm/clientType/策略                                                                                                                                                | **核心复用点**：claim 成功后调用它，不要另写 token 逻辑                                                                          |
| `apps/server/libs/auth/.../session.service.ts`                                  | Redis 会话，存 session key 哈希、realm/clientType/绝对过期                                                                                                                                                             | 直接复用                                                                                                                         |
| `apps/server/libs/auth/.../cookie.service.ts`                                   | `setRTJtiCookie`                                                                                                                                                                                                       | claim 响应里设置 RT cookie，复用                                                                                                 |
| `apps/server/libs/auth/src/modules/audit/auth-audit.service.ts`                 | 结构化 `[AuthAudit]` 日志 + 进程内计数，不新增表                                                                                                                                                                       | 增加 `login_intent_*` / `device_key_*` 事件；不要记录 token/verifier                                                             |
| `apps/server/libs/cache/src/cache.service.ts`                                   | `take()` 使用 Redis `GETDEL` 原子消费                                                                                                                                                                                  | ticket/verifier 一次性消费直接复用                                                                                               |
| `apps/server/libs/sse/src/sse.service.ts`                                       | 进程内 `Map`，同频道复用 Subject；跨实例不共享                                                                                                                                                                         | P0 用 claim 轮询；P1 若加 SSE 只复用 R3 事件总线，不自建 Redis pub/sub                                                           |
| `apps/server/apps/api/src/modules/auth/auth-request-origin.guard.ts`            | 只挂 refresh/signout；Origin 优先、Referer 回落；loopback 信号例外                                                                                                                                                     | 可复用判定函数；但设备登录需要**更严格**的「浏览器请求必须带 Origin」                                                            |
| `apps/server/libs/const/src/app/device.ts`                                      | `deviceId` 形态 `d1_` + 32 hex，服务端随机签发                                                                                                                                                                         | Web 与桌面端各自的 `deviceId` 都是服务端可信标识；不要退回指纹                                                                   |
| `apps/server/apps/api/src/modules/system/device/device.controller.ts`           | `POST /system/device/initial` 签发 deviceId cookie                                                                                                                                                                     | Web 端已有设备身份；claim 绑定它，防止跨设备领取                                                                                 |
| `packages/platform-any/contract/src/client.ts`                                  | `ClientType.ADMIN_WEB` / `ADMIN_DESKTOP`；admin-web 需要 CAP，admin-desktop 是独立档位                                                                                                                                 | 新端点要明确 clientType 与是否豁免 CAP（见未决问题）                                                                             |
| `packages/platform-any/contract/src/routes.ts`                                  | `AuthRoutes` 单一真源                                                                                                                                                                                                  | 在 `AuthRoutes` 追加 `DEVICE_*`（不用独立的 `AuthDeviceRoutes`），前后端共用；有快照测试                                         |
| `apps/desktop/build/electron-builder.yml`                                       | 未声明 `protocols`；Windows 运行时 `setAsDefaultProtocolClient` 可用                                                                                                                                                   | Windows 首发可用；若未来 macOS 分发，必须在 Info.plist 声明协议                                                                  |

**一句话**：桌面端 loopback 已经有「反代 + Host 白名单 + Origin 信号 + clientType」四件基础设施，
本方案主要是**在同一个 loopback 服务上增加一组最小本地路由**，而不是另起一套本地服务。

## 3. 浏览器 → 本机桌面端：发现与信任技术

### 3.1 loopback 探测：固定端口与端口列表

#### 3.1.1 为什么用 `127.0.0.1` 字面量

- `localhost` 可能先解析到 `::1`；如果桌面端只监听 IPv4，`fetch('http://localhost:<port>')` 在部分
  环境会先失败再回落，增加超时与不确定性。
- Web 端固定使用 `http://127.0.0.1:<port>`；桌面端只绑定 `127.0.0.1`（不绑 `0.0.0.0`），
  这样不会被同 LAN 其他机器访问，也通常不触发 Windows 防火墙的入站提示。
- 如果未来要支持 `localhost`/IPv6，桌面端需要同时监听 `::1` 或在 Host 白名单加入 `[::1]:<port>`；
  P0 不做，减少变量。

#### 3.1.2 端口策略对比（D3 / P1）

| 策略                    | 优点                             | 缺点                                                   | 结论                                                                               |
| ----------------------- | -------------------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| 单一固定端口            | Web 无需发现；实现最简单；可预测 | 端口冲突即失败；固定端口可被本机其他进程抢注；易被指纹 | 不单独用，至少配 2 个回退端口                                                      |
| 固定端口列表（如 3 个） | 冲突时仍可用；Web 可并行探测     | 轻微「端口扫描」观感；需要统一常量                     | **P1 推荐**：`[47821, 47822, 47823]` 这类高位端口，避开 Windows/Hyper-V 常见保留段 |
| 随机端口 + 本地文件     | 无冲突；难指纹                   | 浏览器读不到本地文件；必须有另一个发现通道             | 不适合；只能作为未来「发现端口 → 临时 auth 端口」                                  |
| 完全随机 + 深链告知端口 | 无固定端口                       | 深链本身是主通道；多一步                               | 不需要                                                                             |

> **必须先修订 ADR 0040。** 现行 [ADR 0040](../adr/0040-desktop-shell-loopback-integration.md)
> 在「Alternatives considered」里明确否定了「固定端口（如 3000）」、选择了随机端口（`port=0`）。
> D3 要改固定端口，必须先在 ADR 0040（或新 ADR）里登记：为什么固定端口只用于**发现握手**、
> 与随机主端口分离、仍只绑 `127.0.0.1`、Host/Origin 白名单不变、冲突静默回退。**不要在代码里
> 先改端口再补 ADR。**

**端口选择注意**：

- Windows 上 Hyper-V/WSL/Docker 会随机保留 TCP 端口段，绑定会报 `WSAEACCES`；用
  `netsh interface ipv4 show excludedportrange protocol=tcp` 检查，端口列表要避开常见保留段。
- 端口冲突时桌面端**静默尝试下一个**，并在日志里记录；不要弹「端口被占用」打断用户。
- Web 端并行探测 3 个端口，单个超时 600–800ms；总预算 1.5s 内必须给出「未发现」并降级。
- 探测请求**不携带 verifier、token、账号信息**；只带 `intentId` 与 `challenge`，即使被伪造服务端
  拿到也无法换取会话。

#### 3.1.3 本地端点最小契约

| 端点                 | 方法 | 作用                      | 请求                      | 响应                                     | 安全要求                                                   |
| -------------------- | ---- | ------------------------- | ------------------------- | ---------------------------------------- | ---------------------------------------------------------- |
| `/v1/desktop/hello`  | GET  | 可选的存在性探测          | 无敏感参数                | `{ protocol, instanceId, ts }`，可带签名 | 只对白名单 Origin 返回 CORS；不返回账号/邮箱/deviceId 明文 |
| `/v1/desktop/intent` | POST | 唤醒桌面端处理某个 intent | `{ intentId, challenge }` | `202 { accepted: true }`                 | 必须 JSON + 自定义头 + Origin 白名单；限流；不返回任何秘密 |
| `/v1/desktop/health` | GET  | 运维/冒烟                 | 无                        | `{ ok: true }`                           | 最小信息；不要暴露版本号以外的构建信息                     |

- 所有响应 `Cache-Control: no-store`，`X-Content-Type-Options: nosniff`，移除 `Server` 头。
- 未知路径统一 404；不要提供目录列表、调试页、静态文件浏览。
- 请求体上限 4KB；超时 2s；只接受 `application/json`。
- 不要在这些端点里做「查询 intent 详情」；详情由桌面端主进程带 AT 去后端取，避免把后端数据
  暴露给任意本机网页。

### 3.2 HTTP 还是 HTTPS：不要来自签名证书的坑

| 方案                                                          | 浏览器行为                                                                                                          | 结论                     |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| `http://127.0.0.1:<port>`                                     | loopback 是**安全上下文**；`fetch` 可用；LNA 授予后豁免 mixed content                                               | **P0 采用**              |
| `https://127.0.0.1:<port>` + 自签名                           | `fetch` 直接 `ERR_CERT_AUTHORITY_INVALID`；没有「继续访问」旁路；用户装 CA 成本高                                   | **不采用**               |
| `https://<device>.<owned-domain>` 解析到 127.0.0.1 + 公网证书 | 证书可信，但「公网域名解析到 loopback」正是 DNS rebinding 的形状，企业 DNS/安全软件可能拦截；证书签发与域名管理复杂 | 仅企业/合规特例，P0 不做 |
| `https://127.0.0.1` + 企业 CA                                 | 可行，但依赖 MDM 分发根证书；跨平台/跨企业不可控                                                                    | P2 企业选项              |

关键事实：

- MDN 明确 `127.0.0.0/8`、`::1/128`、`localhost` 属于 potentially trustworthy origin，
  `http://127.0.0.1` 是安全上下文。
- Chrome LNA 规范允许在授予权限后对「已知本地目标」豁免 mixed content；`fetch` 需要
  `targetAddressSpace: 'loopback'` 提前声明目标地址空间，否则 HTTPS 页面请求 HTTP loopback 可能
  在 DNS 解析前就被 mixed content 拦下。
- Plex 的经验是：HTTPS Web 应用要访问用户 LAN 服务，必须用**受信任证书 + 受控 DNS**；自签名证书
  在 XHR/fetch 场景没有可用旁路。Plex 用 `plex.direct` 通配证书解决，但也因此需要用户/路由器
  放行 DNS rebinding 保护。对 loopback 来说，这套复杂度没有必要。

### 3.3 Chrome Local Network Access（LNA）权限模型

#### 3.3.1 地址空间与权限

| 地址空间   | 范围（示例）                                   | 访问要求                                        |
| ---------- | ---------------------------------------------- | ----------------------------------------------- |
| `public`   | 公网 IP                                        | 普通请求                                        |
| `local`    | RFC1918、CGNAT、link-local、IPv6 ULA、`.local` | public/local → local 需要 `local-network`       |
| `loopback` | `127.0.0.0/8`、`::1/128`、`localhost`          | public/local → loopback 需要 `loopback-network` |

- Chrome 142 起对 fetch/XHR 默认强制；更早版本是逐步启用/Origin Trial。
- Chrome 145 把单一 `local-network-access` 拆成 `local-network` 与 `loopback-network`，旧名保留为
  alias；新代码优先查询/处理两个细粒度权限。
- 权限只对**安全上下文**生效；`http://` 顶层页面（非 localhost）会被自动拒绝。
- 被拒绝后页面**不能**用脚本再次弹窗；只能引导用户去站点设置改权限，或直接走降级。
- `Permissions-Policy` 默认 `'self'`；iframe 需要显式委派；顶层登录页不需要额外配置。
- Chrome 147 起 LNA 扩展到 WebSocket/WebTransport；【社区】观测 WebSocket **不弹用户权限框**，
  被拦后只能由企业策略放行。因此本方案**不用 WebSocket 作为 Web→loopback 的唯一通道**。

#### 3.3.2 Web 端探测代码（示意）

```ts
// 说明：targetAddressSpace 是 LNA 的 fetch 选项，TypeScript DOM 类型尚未内置。
const init = {
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    'x-walnut-client': 'admin-web',
  },
  body: JSON.stringify({ intentId, challenge }),
  cache: 'no-store',
  signal: AbortSignal.timeout(800),
  targetAddressSpace: 'loopback',
} as RequestInit & { targetAddressSpace: 'loopback' }

const response = await fetch(`http://127.0.0.1:${port}/v1/desktop/intent`, init)
```

- 浏览器不支持 `targetAddressSpace` 时，该字段被忽略；HTTP loopback 仍是安全上下文，CORS 仍生效。
- 不要用 `mode: 'no-cors'`：那会让请求变成不可读的简单请求，既拿不到响应，也无法保证服务端
  区分来源；服务端必须依赖 Origin/Content-Type/自定义头拒绝。
- 探测前可用 `navigator.permissions.query({ name: 'loopback-network' })` 做 UX 判断；
  Firefox/Safari 会抛 `TypeError`，必须 catch，不能当作「权限被拒」。

#### 3.3.3 LNA 的 UX 状态

| 状态       | Web 行为                                           | 降级            |
| ---------- | -------------------------------------------------- | --------------- |
| `granted`  | 直接探测                                           | 端口不通 → 深链 |
| `prompt`   | 用户点击「查找本机桌面端」后再探测（触发权限弹窗） | 用户拒绝 → 深链 |
| `denied`   | 不自动探测；提示去站点设置开启；提供深链按钮       | 深链/OTP        |
| 不支持 LNA | 仍可尝试 loopback（CORS 允许时），但不要承诺       | 深链/OTP        |

**不要**在页面加载时自动探测：一是不必要地触发 LNA 弹窗，二是用户还没表达意图。必须由
「使用本机桌面端登录」按钮的点击触发。

### 3.4 CORS、PNA 与「请求已经发出去了」

- Private Network Access（PNA）的 preflight 方案**没有完整落地**，Chrome 142 起已被 LNA 取代；
  `Access-Control-Allow-Private-Network` 不再是有效控制，别把它当安全边界。
- LNA 不替代 CORS：普通跨源 fetch 仍然需要服务端返回正确的 CORS 头；自定义头/JSON 仍会触发
  `OPTIONS` preflight。
- 关键区别：**CORS 只阻止页面读取响应，不阻止请求到达服务端**。一个 `no-cors` 的简单 POST
  仍可能产生副作用。因此 loopback 服务端必须：
  - 校验 `Origin` 是否在白名单（不是只看 CORS 响应头）；
  - 要求 `Content-Type: application/json` 与自定义头（让简单请求无法通过）；
  - 对 `GET` 不做任何状态变更；
  - 对未知 Origin 返回 403，且不返回 `Access-Control-Allow-Origin`。
- 推荐的 CORS 响应（仅对白名单 Origin）：

```http
Access-Control-Allow-Origin: https://www.walnut-admin.com
Vary: Origin
Access-Control-Allow-Methods: POST, OPTIONS
Access-Control-Allow-Headers: content-type, x-walnut-client
Access-Control-Max-Age: 600
```

- **不要**返回 `Access-Control-Allow-Origin: *`；**不要**带 `Access-Control-Allow-Credentials: true`。
  本方案 loopback 请求不依赖 cookie，Web 的 deviceId cookie 属于 admin 源，不会自动带到
  `127.0.0.1`。这也避开第三方 cookie 逐步退场的兼容问题。
- 对旧版 Chromium 的 PNA preflight 可选地返回 `Access-Control-Allow-Private-Network: true`（仅白名单
  Origin），但它不是安全控制，LNA 才是。

### 3.5 Origin / Host / CSRF / DNS rebinding 检查清单

| 检查             | 规则                                                                                                | 目的                                                                |
| ---------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `Host`           | 必须精确等于 `127.0.0.1:<实际端口>`（或 `localhost:<port>`，如支持）                                | 防 DNS rebinding：攻击者域名解析到 127.0.0.1 时 Host 仍是攻击者域名 |
| `Origin`         | 必须精确等于配置的 admin 源（生产 `https://www.walnut-admin.com`；开发 `http://localhost:3100` 等） | 防任意网页调用 loopback                                             |
| `Origin` 缺失    | 对浏览器端点**拒绝**（与现有 auth guard 的「缺失放行」不同）                                        | 浏览器跨源请求一定带 Origin；缺失通常是非浏览器/异常                |
| `Sec-Fetch-Site` | 记录并做异常告警；合法 Web→loopback 是 `cross-site`，不能因此拒绝                                   | 辅助判断，不作为唯一门槛                                            |
| `Content-Type`   | 必须 `application/json`                                                                             | 阻止表单/`text/plain` 简单请求                                      |
| 自定义头         | 必须带 `x-walnut-client: admin-web`                                                                 | 强制 preflight；简单 CSRF 无法伪造                                  |
| 方法             | 只允许 `GET`（只读）与 `POST`（带 JSON）                                                            | 减少攻击面                                                          |
| 请求体           | ≤ 4KB，字段白名单                                                                                   | 防滥用                                                              |
| 限流             | 按 Origin/IP/时间窗                                                                                 | 防弹窗轰炸/探测                                                     |
| Cookie           | loopback 端点不读/不设 cookie                                                                       | 避免 CSRF 与第三方 cookie 问题                                      |

**DNS rebinding 的具体路径**：

1. 攻击者页面 `https://evil.example` 的域名解析先指向攻击者服务器，再切到 `127.0.0.1`；
2. 浏览器仍认为 origin 是 `https://evil.example`，向 `127.0.0.1` 发请求，`Host: evil.example`；
3. 现有 `isAllowedHost` 只认 `127.0.0.1:<port>`/`localhost:<port>`，直接 403；
4. 即使攻击者用 `http://127.0.0.1:<port>` 直连，浏览器发出的 `Origin` 仍是 `https://evil.example`，
   服务端 Origin 白名单拒绝。

`0.0.0.0` 日（Oligo 2026）说明浏览器曾把 `0.0.0.0` 当成本地地址绕过 PNA；修复后仍需服务端
自己做好 Host/Origin 校验。桌面端只绑 `127.0.0.1`、拒绝 `Host: 0.0.0.0`，是低成本纵深。

### 3.6 自定义协议深链

#### 3.6.1 现有能力

- `apps/desktop/src/main/deeplink.ts` 已注册 `walnut-admin://`；Windows 打包态
  `app.setAsDefaultProtocolClient` 可用；开发态显式带 `electron.exe` 与 app 路径。
- 单实例：`requestSingleInstanceLock` + `second-instance`；macOS `open-url`；Windows 首启 URL 在
  `process.argv`。
- 当前 `handleDeepLink` 只打日志 + 聚焦主窗；日志会打印完整 URL（如果 URL 带 ticket 会泄漏）。

#### 3.6.2 建议的 URL 形状

```text
walnut-admin://auth/device?intent=<intentId>&challenge=<challenge>
```

- **不要把 verifier、AT、RT、sessionKey 放进 URL**；这些只应出现在 Web 内存与后端响应里。
- `intentId`/`challenge` 是公开值；即使被其他应用看到，没有 verifier 也无法领取会话。
- 桌面端解析时限制：协议必须 `walnut-admin:`，host/path 必须 `auth/device`，query 只接受
  `intent`/`challenge`，长度上限（如 128/256），非法即丢弃并记日志（脱敏）。
- 桌面端向后端取 intent 详情时使用自己的 AT；不要相信 URL 里的 origin/账号/端口。

#### 3.6.3 浏览器行为与限制

- Chrome 对自定义协议的外部启动有**用户手势**要求；脚本在异步回调里触发通常会弹「此站点要打开
  Walnut Admin」或直接失败。Web 端必须把打开深链绑定在按钮的同步点击回调里。
- Chrome 会按「origin + protocol」记住允许决定；但企业策略/浏览器版本可能改变行为。
- iframe 内触发受 sandbox/`allow-top-navigation-*` 限制；登录页是顶层页面，不涉及。
- 如果桌面端未安装/未注册，浏览器可能报错或静默失败；Web 端无法可靠得知，只能等超时后提示
  「没有反应？使用验证码登录」。
- 深链的优点是**能冷启动**未运行的桌面端；loopback 探测做不到这一点。实施计划已选
  **P0 = 深链**；P1 再加 loopback 探测以提前显示「本机在线」，顺序是
  「先深链（P0）→ P1 在按钮点击时探测 loopback → 都失败走 OTP」。
- 深链只带 `intentId` + `challenge`，配合后端 intent + 设备密钥 + 原生确认；不要把它当身份。

### 3.7 二维码 / OTP 兜底

- 现有 `QR.vue` 是占位实现（示例 URL），不是可用的扫码登录；不要把它当作已落地能力。
- 自建二维码是**跨设备**通道，已由[扫码调研](./self-built-qr-login-research.md)与实施计划接管；
  它不属于「本机发现」。本篇只保留 OTP/密码作为最后兜底。
- OTP/密码已有完整的限流、审计、会话链路，不引入新风险；二维码不作为本机一键登录的兜底。
- P0 的最稳兜底其实是**现有 OTP/密码**：它们已经有完整的限流、审计、会话链路，不引入新风险。
  二维码列为 P1，等产品确实需要跨设备时再做。

### 3.8 未来扩展：mDNS / UDP / SSDP / WebRTC / BLE（一段式边界）

**边界**：这些技术都不是本方向（同机 Web → 本机桌面端）的 P0/P1 依赖。普通网页不能做 mDNS /
UDP 广播 / SSDP 发现（没有 raw UDP socket，Direct Sockets 只对 IWA 开放），后端也看不到用户 LAN；
WebRTC 的 host candidate 被 mDNS 随机名混淆，不能用来枚举设备；Web Bluetooth 需要用户手势 +
chooser，caBLE 是浏览器/平台特权，站点无法自研。mDNS/DNS-SD 本身没有认证机制（同名服务、伪造 TXT
都可能），Sonos 的 SSDP 无认证是「LAN 即信任」的反面教材；未来若做 LAN 发现，只能把 mDNS 当
**候选提示**，身份仍靠设备密钥 + 用户确认，且要重新做 CDCP / ARP 欺骗 / TLS 威胁建模。当前同机
方案只用 `node:http` 的 loopback 或深链，不需要 `dgram`、BLE 或超声波。

### 3.9 浏览器 / Electron 兼容矩阵

| 环境                  | 深链                               | loopback fetch（P1）                                                       | LNA               | 结论                                           |
| --------------------- | ---------------------------------- | -------------------------------------------------------------------------- | ----------------- | ---------------------------------------------- |
| Chrome / Edge 142+    | 可用（用户手势）                   | 可用（需 LNA 授权）                                                        | 有；145+ 细分权限 | **P0 深链主路径**；P1 加 loopback              |
| Firefox               | 可用（行为待验证）                 | 可能可用（CORS/安全上下文允许），无 LNA                                    | 无                | 深链优先；loopback 仅 P1 增强                  |
| Safari macOS          | 可用（行为待验证）                 | 可能可用；macOS 14+ 有 OS 级 Local Network 隐私（Safari 通常豁免，待验证） | 无                | 深链优先；loopback 仅 P1 增强                  |
| Electron 壳内页面     | 不需要                             | **同源 loopback，不需要 LNA/CORS**                                         | 不需要            | 内部能力，不走本登录流程                       |
| Electron 加载远程站点 | 可用                               | 取决于内置 Chromium；需权限处理器放行                                      | 取决于版本        | 不推荐把远程站点装进壳；如必须，按最小权限放行 |
| 手机浏览器            | 打开手机上的协议（通常没有桌面端） | `127.0.0.1` 是手机自己                                                     | 不适用            | **不支持**；跨设备走 QR/OTP，不是本方案        |

**代理 / 防火墙 / 企业网络**：

- Chromium 对 `127.0.0.1/8` 有隐式 proxy bypass；PAC、`<-loopback>`、VPN/企业代理仍可能改变
  行为。探测失败时先排查「浏览器是否把 loopback 送进了代理」，但产品不要求用户改全局代理——
  直接走深链降级。
- 只绑定 `127.0.0.1` 通常不会触发 Windows 防火墙的入站提示；企业 EDR/终端防护仍可能拦截本地
  监听或浏览器→localhost。此类环境用深链/OTP 兜底，不把防火墙配置写进用户手册。
- 同机 loopback 不受 Wi-Fi AP 隔离、Guest 网络、mDNS 禁用影响；这些只影响未来的跨设备/LAN 方案。

## 4. 业界产品：它们如何证明「这台设备就在用户身边」

### 4.1 对照表

| 产品/能力                                   | 发现方式                                        | 身份/账号                                  | 「在身边」的证明                                                    | 数据/控制通道                               | 对 Walnut 的启示                                                     |
| ------------------------------------------- | ----------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------- | ------------------------------------------- | -------------------------------------------------------------------- |
| Apple Handoff / Continuity                  | BLE 广告（设备间）                              | 同一 iCloud 账号；APNs 带外配对            | BLE 近距离 + 已配对设备；AES-GCM 加密广告 + 防重放                  | BLE；大数据升级到 P2P Wi-Fi + TLS           | 近距离 + 账号 + 加密广告是强组合；但需要平台级 BLE，Web 做不到       |
| Windows Phone Link                          | PC 显示二维码/配对码；同 Wi-Fi                  | 同一 Microsoft 账号                        | 二维码在 PC 屏幕上（物理在场）+ 账号                                | Wi-Fi/蓝牙                                  | 「屏幕上的码」是物理在场信号；二维码本身可被转发，必须配合账号与确认 |
| Google Better Together / Nearby / Fast Pair | BLE 广告 + Wi-Fi；Nearby Connections 抽象多介质 | 同一 Google 账号；Fast Pair 的 Account Key | BLE 近距离 + TxPower 估算距离 + Account Key Bloom filter + 防伪密钥 | BLE/Wi-Fi                                   | 账号密钥 + 近距离 + 隐私地址轮换；不要只靠 LAN                       |
| WebAuthn hybrid / caBLE                     | 二维码 + BLE 广告（EID）                        | 平台/认证器密钥                            | **BLE 广告接收**作为 proximity proof；防止远端 QR 钓鱼              | BLE + WebSocket tunnel（Apple/Google 隧道） | 最强的跨设备 proximity 方案；但普通网页不能自建，caBLE 是浏览器特权  |
| Plex                                        | GDM/SSDP、`plex.direct` DNS                     | Plex 账号 token                            | 基本没有 proximity；同 LAN + 账号                                   | HTTPS（通配证书）                           | LAN 发现只是路由；身份靠账号 token；自签名证书不可行                 |
| Sonos                                       | SSDP/UPnP                                       | 基本无认证；Guest Access 默认开            | 没有；同 LAN 即信任                                                 | HTTP/UPnP/SOAP                              | **反面教材**：LAN 不是信任边界；不要复制无认证本地 API               |
| Spotify Connect                             | mDNS `_spotify-connect._tcp`                    | Spotify 账号；DH 交换 + 加密凭据           | 没有强 proximity；用户在同 LAN 选择设备                             | mDNS + HTTP/WebSocket                       | 发现 + 密码学握手可借鉴；但「同 LAN 可选」不等于身份                 |
| Zoom Rooms Direct Share                     | 超声波（房间控制器发声）                        | Zoom 账号/会议                             | **超声波**被笔记本麦克风收到，证明在房间内                          | 同网络/云端                                 | 超声波是强 proximity；失败回退分享码；可作为未来跨设备参考           |
| Teams Rooms Proximity Join                  | BLE 广告（不配对）+ 超声波                      | 同一租户/可信组织                          | BLE/超声波近距离；BLE 穿墙、超声波更准                              | **全部走 Teams 云**，不需要直连             | 发现介质在本地，认证/控制在云端；用户仍需在房间端接受                |
| AirPlay                                     | Bonjour                                         | Apple ID/设备                              | 首次连接屏幕显示 4 位码                                             | 局域网                                      | 4 位码主要防误连，不是强认证；代码对比是 UX，不是密码学              |

### 4.2 从产品里提炼的判据

1. **强 proximity 方案都依赖「本地物理介质」**：BLE 广告、超声波、屏幕上的二维码/码、NFC。
   单靠 IP/同 LAN 的产品（Plex、Sonos、Spotify）都把身份放在账号/token 上，或者干脆不认证。
2. **本地发现 + 云端认证**是成熟模式（Teams）：发现介质只负责「候选」，真正的授权/会话由云端
   完成，避免在 LAN 上暴露控制面。
3. **二维码不是 proximity 的替代品**：caBLE 之所以加 BLE 广告，就是因为纯二维码可被远端转发；
   RFC 10027 把 CDCP 列为跨设备流程的核心威胁。
4. **短码/4 位码是 UX 安全，不是密码学安全**：AirPlay 的 4 位码在屏幕上可见，主要防误连；
   不要把它当作抗攻击的认证因子。
5. **账号 + 设备密钥 + 用户确认**是可落地的最小组合；平台级 BLE 是加分项，不是必需项。

### 4.3 映射到 Walnut 的同机场景

- 同机 loopback 比「同 LAN」更强：请求不可能来自另一台机器（除非本机被攻陷）。
- 但 loopback 不能证明「用户在场」，所以必须保留桌面端原生确认；这相当于把 Handoff 的
  「BLE 近距离」换成了「同一台机器的屏幕 + 用户手势」。
- 设备密钥相当于 Phone Link 的「已配对设备」/Handoff 的「已配对 iCloud 设备」，用来排除
  「本机任意进程冒充桌面端」。
- 不需要 BLE/超声波，因为同机场景没有「选错房间/选错设备」的问题；这也是当前范围合理的理由。

## 5. 安全威胁模型

### 5.1 信任边界

```mermaid
flowchart LR
  subgraph Browser["浏览器进程（不可信）"]
    W["Admin Web 登录页<br/>公网 origin"]
  end
  subgraph Host["用户本机（同一台机器）"]
    L["Desktop loopback<br/>127.0.0.1:固定端口（P1）"]
    D["Desktop 主进程<br/>原生确认 / 设备密钥"]
    K[("safeStorage<br/>Ed25519 私钥")]
  end
  subgraph Cloud["后端（权威）"]
    B["Auth Device Service"]
    R[("Redis<br/>intent / ticket")]
    DB[("PG<br/>device key / audit")]
  end
  W -- "P0：深链（intentId + challenge）" --> D
  W -- "P1：LNA + CORS + Origin 白名单" --> L
  L -- "P1 唤醒（只带 intentId/challenge）" --> D
  D --- K
  W -- "intent / claim（HTTPS）" --> B
  D -- "attach / approve（AT + 签名）" --> B
  B --- R
  B --- DB
  B -- "一次性 intent → AT/RT" --> W
```

**边界解释**：

- **浏览器不可信**：页面可能被 XSS、恶意扩展、钓鱼站仿冒；loopback / 深链响应都不能被当作身份。
- **loopback 不是信任边界**：本机任何进程/网页都能访问；它只提供「同机」这一事实（P1 才用）。
- **深链不是身份**：只证明「桌面端被唤起」，不证明它已在运行，也不证明用户在场。
- **桌面端主进程是本地信任锚**：它持有设备私钥、能显示原生对话框、能用桌面会话调用后端。
- **后端是唯一权威**：intent 状态、设备公钥、用户绑定、ticket 消费、会话签发都在后端。
- **用户是最终批准者**：桌面端确认框是「用户在场」的唯一可靠信号。

### 5.2 威胁与处置

| #   | 威胁                       | 攻击路径                                                      | 影响                     | 处置                                                                                                 | 残余风险                                    |
| --- | -------------------------- | ------------------------------------------------------------- | ------------------------ | ---------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| 1   | 恶意网页访问 loopback      | 任意站点 `fetch('http://127.0.0.1:<port>')`，探测/触发 intent | 弹窗轰炸、信息探测       | LNA 权限；Origin 白名单；JSON+自定义头；限流；无状态变更的 GET                                       | 用户授予 LNA 后仍可探测；靠限流与最小信息   |
| 2   | DNS rebinding              | 攻击者域名解析到 127.0.0.1，浏览器带攻击者 Host/Origin        | 绕过「仅本机」假设       | `isAllowedHost` 精确 Host；Origin 白名单；只绑 127.0.0.1；不使用 `*` CORS                            | 浏览器 0day；企业 DNS 配置错误              |
| 3   | `0.0.0.0` / localhost 别名 | 用 `0.0.0.0` 或 `localhost.evil` 访问                         | 绕过地址判断             | Host 精确匹配；拒绝 `0.0.0.0`；Web 用 `127.0.0.1` 字面量                                             | 旧浏览器                                    |
| 4   | 伪造桌面端 / 端口抢注      | 恶意本机进程先绑固定端口，冒充 Walnut                         | 钓鱼确认、骗取信任       | 后端校验设备公钥；attach/approve 必须 AT+签名；loopback 不接收 verifier；原生对话框显示应用身份      | 本机恶意软件；用户仍可能点错                |
| 5   | 中间人                     | 本机恶意代理/扩展篡改 loopback 响应                           | 误导用户                 | loopback 只做唤醒，不传秘密；会话由后端 claim；HTTPS 后端                                            | 本机 root/管理员被攻陷                      |
| 6   | 重放 intent/深链/二维码    | 复制 `intentId`/深链，重复使用                                | 未授权登录               | 一次性 `GETDEL`；短 TTL；challenge；状态机；绑定 webDeviceId/origin/desktopDeviceId                  | 时钟偏差；极端并发（用原子操作收敛）        |
| 7   | CSRF / `no-cors` POST      | 恶意站点发简单 POST 触发副作用                                | 弹窗/状态变更            | 只接受 JSON+自定义头（强制 preflight）；Origin 校验；GET 无副作用；用户确认                          | 旧浏览器/插件                               |
| 8   | 用户误确认 / CDCP          | 攻击者把自己的 intent 伪装成用户的登录请求                    | 用户把账号登进攻击者会话 | 桌面端展示 origin/账号/代码；默认拒绝；60s 超时；只允许白名单 origin；文案强调「只在你刚点击时允许」 | 社会工程；用户仍可能忽略                    |
| 9   | 设备密钥盗用               | 复制 safeStorage 文件/内存抓取                                | 冒充桌面端               | OS keystore/DPAPI/Keychain；按 OS 用户隔离；密钥可吊销/轮换；签名+审计                               | 本机恶意软件；Linux `basic_text` 退化为明文 |
| 10  | 离线重放                   | 断网时捕获签名/深链，恢复后重放                               | 未授权                   | 服务端状态；TTL；一次性；不允许离线批准；时间窗                                                      | 服务端时钟/Redis 故障（fail closed）        |
| 11  | 跨实例竞态                 | 两个实例同时 approve/claim                                    | 双花/状态错乱            | Redis 原子状态迁移/`GETDEL`；单赢家；幂等响应；审计                                                  | Redis 分区；需监控                          |
| 12  | DoS / 弹窗轰炸             | 高频触发 intent/attach                                        | 骚扰、资源耗尽           | 按 Origin/IP/设备限流；队列一次一个；429；用户可屏蔽                                                 | 本机资源耗尽                                |
| 13  | Token 泄漏                 | 日志/URL/Referer/第三方脚本拿到 AT/RT/verifier                | 会话劫持                 | 不把 token 放 URL；日志脱敏；只在 claim 响应中返回；CSP/Trusted Types；不加载第三方脚本              | XSS/扩展                                    |
| 14  | 共享机器/账号混淆          | A 用户浏览器触发，B 用户桌面端批准                            | 登进错误账号             | 桌面端展示当前账号；Web claim 后展示账号；用户可取消；审计                                           | 用户忽略提示                                |

### 5.3 必须保持的安全不变量

1. **不以 IP/loopback/LAN 单独认证**；它们只决定候选通道。
2. **intent 由后端创建**；Web 不能自造 ticket；verifier 只存 Web 内存，绝不进 URL/深链/loopback。
3. **桌面端批准必须同时具备**：有效桌面会话（AT）+ 设备私钥签名 + 用户原生确认。
4. **claim 必须原子一次性**：`GETDEL` 或等价 CAS；TTL 短；绑定 `webDeviceId` + Origin +
   `desktopDeviceId` + `userId`。
5. **loopback 端点只做唤醒**：不返回账号/设备详情/ token；不接受 verifier；所有状态变更由后端裁决。
6. **Origin 白名单同时用于 CORS 与 intent 创建**；未知 Origin 在源头拒绝，而不是只在响应头拒绝。
7. **不放开证书错误**；不引入自签名 HTTPS；需要 TLS 时用受信任证书。
8. **不记录 token/verifier/完整深链**；审计只记 id 与结果。

### 5.4 40109 / maxSessions / CAP 处理

- **会话的 clientType 以 intent 为准**：claim 用票据里服务端写入的 `web.clientType`（通常是
  `admin-web`）重建 `clientContext`，不要固定写 `admin-web`，否则桌面端经 loopback 发起时会
  40121。
- **40109 预检**：claim 在抢占 `CONSUMING` 之前读 `auth_client_policy.onNewLogin` 与「同 user ×
  webDeviceId × 票内 clientType 的现役 RT 行」：
  - `reject` 且现役存在 → 直接 40109，**不消费 intent**；用户先退出再重试；
  - `replace` → 允许消费，由既有策略撤销旧会话；
  - `allow` → 允许并存，但受 `maxSessions` 约束。
    客户端 40109 不自动重试、不静默登出；显示「该设备已有登录会话」+「退出当前会话 / 改用 OTP」。
- **maxSessions**：`admin-web` / `admin-desktop` 各自按 `auth_client_policy` 生效；不要为设备登录
  另开一条「无限会话」旁路。多开的旧会话由策略撤销，桌面端确认结果不受影响。
- **CAP**：Web 侧 create/claim 按登录入口的 CAP 口径处理（与 OTP/密码登录一致）；桌面端
  attach/approve 是已登录 admin 端点，按端策略验签，**不要**给整个 `admin-desktop` 开 CapFree；
  `admin-mobile` 的 `require_cap=false` 是 QR 确认端的策略，不影响本链路。

## 6. 方案对比

### 6.1 方案 A：Web 通过 LNA 直接访问桌面端 loopback

**流程**：Web 探测 `127.0.0.1:<port>` → 桌面端校验 Origin → 后端 intent → 桌面端确认/签名 →
Web claim。

| 维度       | 评价                                                            |
| ---------- | --------------------------------------------------------------- |
| 安全       | 高（同机 + LNA + Origin + 设备密钥 + 用户确认 + 一次性 ticket） |
| 复杂度     | 中（固定端口、CORS、LNA 兼容、桌面端本地路由、密钥）            |
| 跨平台     | Chromium 最佳；Firefox/Safari 可尝试但无 LNA 保证               |
| 浏览器兼容 | Chrome/Edge 142+ 主路径；其他降级                               |
| 失败降级   | 端口不通/LNA 拒绝 → 深链 → OTP                                  |
| 适用       | **P1 发现增强**（提前显示「本机在线」），不是 P0 主路径         |

**优点**：无需协议弹窗；延迟低；可做存在性探测；不依赖桌面端窗口已聚焦。
**缺点**：固定端口冲突；LNA 仅 Chromium；企业策略可能拦；本机任意进程可抢注端口（靠设备密钥
与后端裁决缓解）。

### 6.2 方案 B：Web 生成/获取 ticket + 打开深链 + 桌面端确认 + Web 轮询

**流程**：Web 从后端拿 intent/verifier → 打开 `walnut-admin://auth/device?...` → 桌面端确认/签名 →
Web 轮询 claim。

> 任务描述里的「Web 生成 ticket」在实现上应改成「**Web 向后端申请 ticket**」：ticket/intent 的
> 权威必须在后端，Web 只持有不可预测的 verifier；否则 Web 可以自造任意 ticket，整套绑定失效。

| 维度       | 评价                                                        |
| ---------- | ----------------------------------------------------------- |
| 安全       | 高（同机 + 用户手势 + 设备密钥 + 用户确认 + 一次性 ticket） |
| 复杂度     | 低（复用已注册协议与单实例）                                |
| 跨平台     | 所有能注册协议的桌面浏览器；需处理「未安装/未注册」         |
| 浏览器兼容 | 较好；但自定义协议弹窗/静默失败因浏览器而异                 |
| 失败降级   | 无响应 → OTP/二维码                                         |
| 适用       | **P0 主路径**（D2 深链 + 设备密钥最小闭环）；P1 仍作降级    |

**优点**：不依赖端口/LNA；能冷启动桌面端；实现比 loopback 少一层 CORS。
**缺点**：必须用户手势；浏览器可能弹确认；无法可靠知道应用是否安装；不能证明桌面端已运行
（只能证明它被唤起）；URL 日志容易泄漏（需脱敏）。

### 6.3 方案 C：桌面端 mDNS/UDP 广播，Web 后端/本地代理发现

| 维度       | 评价                                                          |
| ---------- | ------------------------------------------------------------- |
| 安全       | 低到中（mDNS 无认证、可伪造；同 LAN 不是身份）                |
| 复杂度     | 高（mDNS 库、防火墙、企业网络、跨平台）                       |
| 跨平台     | 桌面端可做；浏览器不可做                                      |
| 浏览器兼容 | **普通网页不能 mDNS/UDP**；需要本地代理或 IWA                 |
| 失败降级   | 手动 IP/二维码                                                |
| 适用       | **不作为当前 P0**；仅未来「同 LAN 另一台设备」或桌面端↔桌面端 |

**关键澄清**：如果「Web」指的是桌面壳自己的 renderer，那么主进程可以做 mDNS 并把结果显示在
页面里；但这不是「浏览器发现本机桌面端」，而是「桌面端发现其他设备」。如果「Web」是公网页面，
后端看不到用户 LAN，方案不成立。

### 6.4 方案 D：WebAuthn hybrid / caBLE 风格（BLE 发现 + LAN 通道）

| 维度       | 评价                                                                      |
| ---------- | ------------------------------------------------------------------------- |
| 安全       | 很高（BLE proximity proof，抗远端 QR 钓鱼）                               |
| 复杂度     | 极高（BLE 外设/扫描、隧道服务、Noise 握手、平台差异）                     |
| 跨平台     | 需要原生两端；Web 不能静默扫 BLE                                          |
| 浏览器兼容 | Web Bluetooth 要用户手势 + chooser；caBLE 是浏览器/平台特权，不开放给站点 |
| 失败降级   | 二维码/OTP                                                                |
| 适用       | **不推荐自研**；若战略需要，直接用 WebAuthn/passkeys                      |

**结论**：caBLE 的价值在「跨设备、抗远程钓鱼」，而当前范围是「同机」。为同机场景引入 BLE
是过度设计；为跨设备自研 caBLE 则是重复造平台轮子，且没有公开完整规范（实现主要在 Chromium）。

### 6.5 方案 E：二维码 / OTP 兜底

| 维度       | 评价                                     |
| ---------- | ---------------------------------------- |
| 安全       | 中（OTP 有现有风控；密码走既有登录链路） |
| 复杂度     | 低（已有端点、限流、审计）               |
| 跨平台     | 全平台                                   |
| 浏览器兼容 | 全浏览器                                 |
| 失败降级   | 另一条 OTP 通道 / 密码                   |
| 适用       | **P0 最后兜底（OTP/密码）**              |

### 6.6 对比矩阵与推荐

| 方案       | 发现/唤醒      | 「同机」证明     | 身份               | 安全  | 复杂度 | 浏览器        | 降级 | 结论              |
| ---------- | -------------- | ---------------- | ------------------ | ----- | ------ | ------------- | ---- | ----------------- |
| B 深链     | OS 协议        | 同机 + 用户手势  | 设备密钥 + 会话    | 高    | 低     | 较广          | OTP  | **P0 主路径**     |
| A loopback | 固定端口 fetch | 同机 + LNA       | 设备密钥 + 会话    | 高    | 中     | Chromium 最佳 | 深链 | **P1 发现增强**   |
| C mDNS/UDP | 组播           | 同 LAN（弱）     | 设备密钥（需额外） | 低-中 | 高     | 网页不可      | 手动 | **不做 / 超范围** |
| D caBLE    | BLE            | BLE 近距离（强） | 平台密钥           | 很高  | 极高   | 站点不可      | QR   | **不做**          |
| E OTP/密码 | 输入           | 用户中介         | 账号 + 确认        | 中    | 低     | 全            | 密码 | **P0 兜底**       |

**推荐**：**B（深链 + 设备密钥）P0 主路径 + A（loopback）P1 发现增强 + E（OTP/密码）兜底**。
A 和 B 共用同一套后端 intent/状态机，只是「唤醒桌面端」的传输不同；这样不会出现两套 ticket
逻辑，也方便测试与审计。这与旧版评估「P0 深链、P0 不需要 keypair」的差异是：**keypair 也进了
P0**，深链不再是「无密钥的降级」，而是完整的设备身份闭环。

## 7. 推荐架构

### 7.1 组件与职责

| 组件                     | 职责                                                                                    | 不做什么                                                |
| ------------------------ | --------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| Web 登录页               | 发起 intent；P1 探测 loopback；打开深链；轮询 claim；展示状态；失败降级                 | 不生成可信 intent；不接触桌面私钥；不把 verifier 写 URL |
| 后端 Auth Device Service | 创建/存储 intent；校验 Origin/deviceId；校验桌面签名；状态机；claim 签发会话；审计/限流 | 不信任 loopback/深链响应；不把 verifier 返回给桌面端    |
| Desktop loopback（P1）   | 固定端口监听；Host/Origin/CORS/JSON/限流；唤醒主进程                                    | 不返回账号/token；不接受 verifier；不做授权决策         |
| Desktop 主进程           | 解析深链；原生确认；读取设备私钥签名；密钥注册/轮换                                     | 不把私钥暴露给 renderer；不自动批准                     |
| 壳内渲染层               | 用自己已有 AT 调 detail / attach / approve；展示结果                                    | 不签名；不直接决定 intent 内容                          |
| 设备密钥存储             | Ed25519 私钥，safeStorage 加密；公钥注册到后端                                          | 不存明文；不跨 OS 用户共享                              |
| Redis                    | intent 状态、verifier 哈希、TTL、原子消费                                               | 不存明文 verifier/token                                 |
| PG                       | 设备公钥、用户-设备关联、审计（现有 sys_log_auth）                                      | 不存 token                                              |
| 审计/指标                | 记录 intent 生命周期与失败原因                                                          | 不记录 secret                                           |

### 7.2 P0 时序（深链主路径）

```mermaid
sequenceDiagram
  autonumber
  participant W as Web 登录页
  participant B as 后端
  participant L as Desktop loopback
  participant D as Desktop 主进程
  W->>B: POST /auth/device/intent（Origin + DEVICE_ID cookie）
  B-->>W: intentId / challenge / verifier / expiresAt / matchCode
  W->>D: 打开 walnut-admin://auth/device?intent=...&challenge=...（P0）
  D->>D: 解析深链、入队（未 ready / 未登录则等待）
  D->>B: POST /auth/device/intent/detail（壳内渲染层 AT + Device + Sign）
  B-->>D: origin / 浏览器 / 账号 / 短码 / 过期时间
  D->>B: POST /auth/device/intent/attach（renderer AT + intentId + challenge）
  B-->>D: ATTACHED
  D->>D: 原生确认（默认拒绝，60s 超时）
  D->>D: Ed25519 签名（intentId + challenge + decision + issuedAt）
  D->>B: POST /auth/device/intent/approve（keyId + signature + decision）
  B-->>D: APPROVED
  loop Web 轮询（1.5s → 2s，上限 expiresAt + 30s）
    W->>B: POST /auth/device/intent/claim（intentId + verifier + device cookie）
    B-->>W: 200 PENDING 或 200 AT + sessionKey + RT cookie
  end
```

> P1 才在按钮点击回调里先探测 loopback（`POST /v1/desktop/intent`），可达则走同一条
> attach/approve/claim 状态机；不可达再打开深链。深链是 P0，loopback 是 P1 增强。

### 7.3 loopback 本地协议（P1，只做唤醒）

```mermaid
sequenceDiagram
  autonumber
  participant W as Web
  participant L as Loopback
  participant D as Desktop
  W->>L: OPTIONS /v1/desktop/intent（Origin: admin）
  L-->>W: 204 + CORS 仅白名单 origin
  W->>L: POST /v1/desktop/intent（JSON + X-Walnut-Client）
  L->>L: Host / Origin / Content-Type / 限流
  L->>D: IPC 唤醒
  D-->>L: accepted
  L-->>W: 202 accepted
  Note over W,L: LNA 被拒 / 端口不通 / 非 Chromium → 深链降级
```

**要点**：

- 这个端点的语义是「请桌面端看一下这个 intent」，不是「请桌面端登录这个 Web」。它不返回任何
  会话材料，也不接受 verifier。
- 桌面端收到后，必须自己带 AT 去后端取 intent 详情；后端会校验 intent 存在、未过期、Origin
  合法、webDeviceId 合法。
- 桌面端 attach 时把 `desktopDeviceId`/`userId` 写入 intent；之后只有这个桌面端能 approve，
  防止多台桌面端/多个用户抢同一个 intent。

### 7.4 intent 状态机（与实施计划一致）

```mermaid
stateDiagram-v2
  [*] --> PENDING: Web 创建 intent
  PENDING --> ATTACHED: 桌面端 attach（绑定 userId/deviceId/sid）
  PENDING --> CANCELLED: Web 取消
  PENDING --> EXPIRED: attachDeadline / TTL
  ATTACHED --> APPROVED: 用户允许 + 签名
  ATTACHED --> DENIED: 用户拒绝
  ATTACHED --> CANCELLED: Web 取消
  ATTACHED --> EXPIRED: attachDeadline / TTL
  APPROVED --> CONSUMING: Web claim 抢占
  CONSUMING --> CONSUMED: 签发成功
  CONSUMING --> APPROVED: 签发失败（同 owner 租约内）
  APPROVED --> EXPIRED: claimDeadline
  CONSUMED --> [*]
  DENIED --> [*]
  CANCELLED --> [*]
  EXPIRED --> [*]
```

- `PENDING`：已创建，等待桌面端 attach；只有 Web 知道 verifier。
- `ATTACHED`：某个桌面端已认领；记录 `attach.userId/deviceId/sid`；其他桌面端 attach 返回
  40063。
- `APPROVED`：用户允许且签名校验通过；等待 Web claim。
- `CONSUMING` / `CONSUMED`：Web 已抢占 / 已用 verifier 换取会话；tombstone 拒绝重放。
- `DENIED` / `CANCELLED` / `EXPIRED`：终态；Web 停止轮询并提示。

### 7.5 设备身份密钥（keypair）

#### 7.5.1 生成与存储

- 算法：**Ed25519**（Node `crypto.generateKeyPairSync('ed25519')` 原生支持，签名短、验证快；
  未来可加算法字段做敏捷）。
- 私钥存储：`safeStorage.encryptString` 后写入 `app.getPath('userData')` 下的专用文件，权限 0600；
  - Windows：DPAPI（同一 OS 用户可解密）；
  - macOS：Keychain；
  - Linux：kwallet/gnome-libsecret；若 `safeStorage.getSelectedStorageBackend()` 返回 `basic_text`，
    说明退化为硬编码明文密码，**应禁用设备登录**并提示用户，而不是静默存明文。
- 私钥永不进入 renderer、日志、IPC 返回值；只在主进程内存中使用。
- 公钥：base64url 原始 32 字节；`keyId = base64url(SHA-256(publicKey))`；随注册返回。

#### 7.5.2 注册/轮换/吊销与 `auth_device_key`

| 动作 | 触发                           | 端点                           | 要求                                                                 |
| ---- | ------------------------------ | ------------------------------ | -------------------------------------------------------------------- |
| 注册 | 桌面端首次登录后/首次批准前    | `POST /auth/device/key`        | 桌面 AT + DeviceGuard + `clientType=admin-desktop`；公钥/算法/设备名 |
| 轮换 | 旧密钥将过期/怀疑泄漏          | `POST /auth/device/key/rotate` | 旧密钥签名 + 新公钥 + 桌面 AT；或重新登录                            |
| 吊销 | 用户踢设备/管理员封禁/设备丢失 | `POST /auth/device/key/revoke` | 账号会话 + 设备维度权限；撤销会话                                    |
| 查询 | 设备列表/确认页                | `GET /auth/device/key/list`    | 只返回 keyId/算法/创建时间/最后使用；不返回私钥                      |

表结构（以实施计划 §4.5 为准）：

| 列                                           | 类型                 | 说明                                               |
| -------------------------------------------- | -------------------- | -------------------------------------------------- |
| `id`                                         | uuid PK              | uuidv7                                             |
| `device_id`                                  | text NOT NULL        | 服务端签发的 `d1_` 设备 id                         |
| `key_id`                                     | text NOT NULL        | 公钥摘要，唯一                                     |
| `public_key`                                 | text NOT NULL        | base64url 原始公钥                                 |
| `alg`                                        | varchar(16) NOT NULL | `CHECK (alg IN ('ed25519'))`                       |
| `status`                                     | varchar(16) NOT NULL | `CHECK (status IN ('active','rotated','revoked'))` |
| `user_id`                                    | uuid NULL            | 最后一次批准的用户（审计/展示，松引用）            |
| `created_at` / `last_used_at` / `revoked_at` | timestamptz          | 生命周期                                           |

- **唯一约束**：部分唯一索引保证「同设备只有一个 active key」；`revoked` 不可复活。
- **data scope**：表属于认证基础设施，**不纳入 `RLS_TABLES`**（与 `auth_refresh_token` 同口径），
  只由 auth 模块以系统通道读写；若后续做「用户查看/吊销自己的设备」，再按 `user_id` 补策略。
- **迁移**：新表 + 索引，可 revert；低峰执行；不要与 `auth_refresh_token` / `sys_log_auth` 的
  CHECK 迁移混在一个事务里。
- **清理**：`rotated` / `revoked` 行按保留期（建议与登录审计同档）由 purge 任务清理；设备删除 /
  账号注销时级联或显式吊销；不要留 active 孤儿行。
- **审计**：`device_key_register` / `device_key_revoke` / `device_signature_invalid`（见 7.9）；
  只记 `deviceId` + `keyId` digest + userId + outcome，不记公钥/私钥/签名原文。
- **多 OS 用户 / 共享机器**：不同 OS 用户有各自的 `userData` 与 safeStorage，密钥天然隔离；
  同一 OS 用户切换 Walnut 账号时，密钥仍代表这台设备，批准时以当前桌面会话账号为准。
- **密钥丢失恢复**：私钥不可恢复。丢失/损坏时设备登录失败（40065），用户用密码/OTP 重新登录
  后重新注册新 key，并吊销旧 key；管理员可通过 `/auth/device/key/revoke` 批量吊销。不要做
  「导入/导出私钥」或云端备份。

#### 7.5.3 签名载荷（以实施计划为准）

```text
walnut-device-approve-v1
<intentId>
<challenge>
<decision: approve|deny>
<issuedAt: epoch ms>
```

换行分隔、UTF-8。服务端校验：`keyId` 属于 `AT.deviceId` 且 `status='active'`（否则 40065）；
票 `state=ATTACHED` 且 `attach.userId === AT.userId`、`attach.deviceId === AT.deviceId`；
`challenge` 与票内一致；`issuedAt` 在 ±60s 内；Ed25519 验签通过（否则 40064）。

> **与旧版调研的差异（有意）**：旧版建议签名覆盖 `webDeviceId / webOrigin / desktopDeviceId /
> desktopUserId`。实施计划只签「票内唯一值 + 决定 + 时间」，其余字段由服务端从票据状态与 AT
> 绑定；原因是主进程拿不到这些值时不应当被迫信任渲染层。绑定强度由「intentId + challenge 唯一 +
> key 绑定设备 + 状态机」保证。若后续要求「签名内容可离线审计」，再把字段加入载荷并给主进程
> 一条独立只读凭据路径（不在 P0）。

### 7.6 intent 设计（与实施计划共用一套状态机）

| 字段             | 生成方                        | 存储                          | 说明                                                                    |
| ---------------- | ----------------------------- | ----------------------------- | ----------------------------------------------------------------------- |
| `intentId`       | 后端                          | 只在创建响应返回；键里是 hash | 16 字节随机，base64url；可公开                                          |
| `verifier`       | 后端                          | 只存 `sha256(verifier)`       | 32 字节随机；只返回 Web 一次；Web 内存保存                              |
| `challenge`      | 后端                          | 票内                          | 32 字节随机；深链/loopback 可携带；参与签名，防拼接                     |
| `web.deviceId`   | 后端（来自 DEVICE_ID cookie） | 票内                          | 必须是合法 `d1_...`；claim 时比对                                       |
| `web.clientType` | 后端（服务端解析）            | 票内                          | claim 签发会话时以它为准，不固定 `admin-web`                            |
| `web.origin`     | 后端（来自 Origin）           | 票内                          | 只允许白名单；桌面端展示                                                |
| `matchCode`      | 后端                          | 票内                          | 6 位短码，两端展示；人眼比对                                            |
| `state`          | 后端                          | 票内                          | `PENDING/ATTACHED/APPROVED/CONSUMING/CONSUMED/DENIED/CANCELLED/EXPIRED` |
| `attach`         | 桌面端 attach                 | 票内                          | `{ userId, deviceId, clientType, sid, at }`                             |
| `approve`        | 桌面端 approve                | 票内                          | `{ userId, method, at }`                                                |
| `expiresAt`      | 后端                          | Redis TTL                     | 硬上限 180s；`attachDeadline` 120s、`claimDeadline` 60s                 |

- Redis key：`AUTH:INTENT:{<idHash>}:STATE`（`idHash = sha256(intentId)`）+ `:VERIFIER` +
  `:ATTEMPTS`；`AUTH:INTENT:WEB:{<webDeviceId>}` 做单设备活跃票索引。
- claim 原子性：Lua CAS `APPROVED → CONSUMING → CONSUMED`；并发只有一个赢家；失败同 owner
  回滚；verifier 用 `timingSafeEqual`，不匹配统一 40060（不区分原因）。
- **不把 verifier 放进深链**：深链会经过 OS 日志、浏览器历史、第三方应用；只放 intentId/challenge。
- claim 成功：`generateAuthTokens(user, webDeviceId, em, sessionKey?, clientContext)`，
  `clientContext.clientType` 取票内 `web.clientType`（K7a 起 realm 取账号 `user.realm`，不再由映射推导）；
  `setRTJtiCookie` 写 RT；返回 AT + sessionKey；前端 `ExecuteCoreFnAfterAuth`。

### 7.7 桌面端确认页展示什么

| 信息                | 来源                                          | 目的                                                           |
| ------------------- | --------------------------------------------- | -------------------------------------------------------------- |
| 请求来源 Origin     | 后端 intent（来自请求 Origin，不是 URL 参数） | 用户判断是不是自己刚点的站点；非白名单直接不展示               |
| 浏览器/系统/设备名  | 后端根据 UA/deviceId 记录                     | 识别「这是不是我刚才用的浏览器」                               |
| 将登录的账号        | 桌面端当前会话                                | 防止登错账号；共享机器尤其重要                                 |
| 请求时间/剩余有效期 | 后端 intent                                   | 让用户感知新鲜度                                               |
| 6 位请求码          | 后端生成，Web 与桌面端同时展示                | 人眼比对，降低误确认；不是密码学因子                           |
| 安全提示            | 固定文案                                      | 「仅当你在浏览器刚点击『使用本机桌面端登录』时才允许」         |
| 按钮                | —                                             | **默认/回车 = 拒绝**；允许需要显式点击；无「记住此设备」（P0） |

- 用 Electron 主进程 `dialog.showMessageBox`（原生、不可被网页 clickjack）；`noLink: true`；
  `cancelId` 指向拒绝；60s 超时自动拒绝。
- 不展示完整 IP（可展示网段/城市或省略）；不展示 token/verifier。
- 如果 Origin 不在白名单：不弹确认，直接拒绝并记审计；Web 收到失败后降级。
- 如果桌面端未登录/锁屏：提示先登录/解锁；不批准。

### 7.8 超时、拒绝、重试

| 事件                         | 行为                          | Web 表现                       |
| ---------------------------- | ----------------------------- | ------------------------------ |
| intent 创建后 120s 未 attach | `EXPIRED`                     | 「请求已过期，请重试」         |
| 桌面端确认框 60s 无操作      | 自动拒绝 → `DENIED`           | 「桌面端未确认」               |
| 用户点拒绝                   | `DENIED`                      | 「已拒绝本次登录」；可重新发起 |
| claim 60s 窗口错过           | `APPROVED → EXPIRED`          | 「确认已过期，请重试」         |
| 端口探测 800ms 超时（P1）    | 尝试下一个端口；全失败 → 深链 | 「未发现桌面端，正在打开…」    |
| 深链 3s 无响应               | 无法可靠判断；提示            | 「没有反应？使用验证码登录」   |
| 轮询网络错误                 | 指数退避 1.5s→2s，上限 90s    | 可取消；不无限重试             |
| 重复点击                     | 复用当前 intent；按钮禁用     | 防止多 intent 弹窗             |

### 7.9 审计、限流、指标

- 审计事件（复用 `AuthAuditService` 的结构化日志，不新增表；命名与实施计划一致）：
  `login_intent_create`、`login_intent_attach`、`login_intent_approve`、`login_intent_deny`、
  `login_intent_consume`、`login_intent_cancel`、`login_intent_expire`、`login_intent_reuse`、
  `device_key_register`、`device_key_revoke`、`device_signature_invalid`；字段：intentRef
  （`idHash` 前 12 位）、userId、webDeviceId、desktopDeviceId、clientType、keyId（digest）、
  outcome、reason、latency；**不含 verifier / token / 签名原文**。
- 限流：
  - intent 创建：按 IP/device 5/min、20/hour；
  - attach/approve：按 desktopDeviceId 10/min；
  - claim：按 intent/device 10/min；
  - 端口探测（P1）：桌面端按 Origin/IP 30/min；
  - 超限 429 + `Retry-After`；连续失败触发 CAP/封禁（复用现有策略）。
- 指标：深链唤起率、loopback 成功率（P1）、LNA 拒绝率（P1）、确认拒绝率、过期率、claim 失败率、
  p50/p95 延迟、端口冲突次数；按浏览器/平台分桶。
- 告警：拒绝率突增、同一 Origin 高频 intent、同一桌面端高频 attach、claim 失败突增。

### 7.10 跨实例与离线降级

- **跨实例**：intent 全在 Redis；claim 用原子操作；任何实例都能处理 claim；不需要 sticky session。
  P0 用轮询；P1 若加 SSE，只复用 **R3 事件总线**（`auth-r3-multi-instance-observability-plan.md`
  的 B1），不自建 Redis pub/sub，也不把频道键做成可猜值。
- **离线**：
  - 后端不可达 → 无法创建/批准/claim；Web 显示网络错误；OTP 也需要后端，不能离线登录。
  - 桌面端离线（网络断开）→ 无法调用后端 attach/approve；Web 走 OTP。
  - 桌面端本地 loopback 仍可响应，但不能替代后端授权；不要做「离线批准、恢复后补交」，那会
    引入重放与状态冲突。
- **Redis 故障**：fail closed；intent 不可用；回退 OTP；不要让内存状态成为第二真源。

## 8. 与 Walnut 现状的接缝：复用与新增

### 8.1 桌面端

| 文件                                                                          | 复用                                                                                                          | 需要新增/调整                                                                                                                                             | 风险/注意                                                                                                                     |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `apps/desktop/src/main/loopback.ts`                                           | `isAllowedHost`、静态服务、`/api` `/socket` 反代、`applyDesktopClientTypeHeader`、`applyLoopbackOriginSignal` | **P1**：固定端口/端口列表（先改 ADR 0040）；新增 `/v1/desktop/*` 路由（在静态回落之前）；CORS/Origin 白名单；JSON/body 限流；`no-store`；移除 `Server` 头 | 新路由不能走 `/api` 反代；不要放开 Host；不要绑 `0.0.0.0`；`applyLoopbackOriginSignal` 只适用于 `/api`，新路由自己校验 Origin |
| `apps/desktop/src/main/deeplink.ts`                                           | `DEEP_LINK_PROTOCOL`、`findDeepLink`、`registerProtocolClient`                                                | 新增 `parseDeviceAuthLink`（协议/路径/query/长度校验）；把 intent 交给主进程处理器；**日志脱敏**（当前打印完整 URL）                                      | 不把 verifier/token 放 URL；未知路径丢弃；冷启动时窗口未 ready 要排队                                                         |
| `apps/desktop/src/main/security.ts`                                           | `originOf`、导航白名单、`isTrustedSender`、窗口打开策略                                                       | 如未来壳加载远程站点，才按需放行 `local-network`/`loopback-network`；当前**不要**全局放开                                                                 | 不要为了 LNA 把 `setPermissionRequestHandler` 改成 `callback(true)`；桌面端自己的 loopback 同源不需要 LNA                     |
| `apps/desktop/src/main/index.ts`                                              | 单实例、`second-instance`、`open-url`、`certificate-error` 拒绝、`persist:desktop`                            | 密钥初始化/加载；intent 处理器；初始深链在 ready 后处理；确认对话框                                                                                       | 保持证书错误拒绝；不要把 intent 处理放在 ready 之前碰窗口                                                                     |
| `apps/desktop/src/preload/index.ts`、`shared/desktop-api.ts`、`shared/ipc.ts` | 只读环境 API、通道名集中                                                                                      | 如 renderer 需要展示「本机桌面端」状态，加最小 IPC；校验 sender；不暴露私钥/verifier                                                                      | 桌面端确认应在主进程原生对话框，不要让 renderer 自己弹一个可被网页仿冒的框                                                    |
| `apps/desktop/build/electron-builder.yml`                                     | Windows 运行时协议注册                                                                                        | 若未来 macOS 分发，加 `protocols`/Info.plist；代码签名（当前未签名）                                                                                      | 未签名安装包的「应用身份」弱，确认框文案要说明；不要用未签名更新通道做敏感能力                                                |

### 8.2 Web（admin）

| 文件/模块                                                       | 复用                       | 需要新增/调整                                                                                     | 注意                                                                                                           |
| --------------------------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `apps/admin/src/views/auth/src/index.vue`                       | tabs 结构                  | 新增「桌面端」tab/按钮；或放在 OPAQUE 下方的独立入口                                              | 不要默认选中；避免页面加载自动探测                                                                             |
| `apps/admin/src/views/auth/src/common/QR.vue`                   | 组件壳                     | **不在本方案**；扫码走 [QR 调研](./self-built-qr-login-research.md) 与实施计划                    | 当前不是可用扫码登录                                                                                           |
| `apps/admin/src/store/modules/user/user-auth.ts`                | `ExecuteCoreFnAfterAuth`   | claim 成功后调用；处理 sessionKey                                                                 | 不要把 verifier 存 localStorage                                                                                |
| `apps/admin/src/utils/http/interceptors/request/interceptor.ts` | 固定 `admin-web`           | 新增 device auth API 客户端；claim 需要 `withCredentials`（同源 cookie）                          | loopback 探测不要走 axios 全局拦截器（会带 sign/加密头，且目标不是后端）                                       |
| 登录页 CSP/安全头                                               | nginx 的 HSTS/XFO/Referrer | 若新增 CSP，`connect-src` 必须允许 `http://127.0.0.1:*`（生产）与开发源；`frame-ancestors 'self'` | 当前前台静态无 CSP；加 CSP 时别把 loopback 探测一并封死；`block-all-mixed-content` 与 LNA 豁免可能冲突，需实测 |

### 8.3 后端

| 模块                                                         | 复用                                                                                                                                                                        | 需要新增/调整                                                                   | 注意                                                                                          |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `apps/server/libs/auth`                                      | `AuthSharedService.generateAuthTokens`、`AuthSessionService`、`AuthRefreshSharedService`、`AuthCookieService.setRTJtiCookie`、`AuthAuditService`、`AuthClientPolicyService` | 新增 `device` 模块：intent service、claim controller、approve/deny、key service | 不要复制 token 逻辑；claim 必须走 `generateAuthTokens`，否则 realm/clientType/策略/审计会分叉 |
| `apps/server/apps/api/src/modules/auth`                      | controller/module 组织方式、`AuthRequestOriginGuard` 判定函数                                                                                                               | 新增 device controller；更严格的浏览器 Origin guard（缺失拒绝）；throttle       | 现有 guard 对缺失 Origin 放行（CLI），设备端点不能照搬                                        |
| `apps/server/libs/cache`                                     | `take()`（Redis GETDEL）、`set` TTL                                                                                                                                         | 新增 cache key；Lua/CAS 状态迁移                                                | verifier 比较用 `timingSafeEqual`；错误不区分原因                                             |
| `apps/server/libs/const`                                     | cache key 常量                                                                                                                                                              | `AUTH:INTENT:*`（与 QR 共用）                                                   | 不新增基础设施                                                                                |
| `apps/server/libs/identity`                                  | `sys_user_device` 列表/踢设备                                                                                                                                               | 设备密钥状态展示/吊销；新表或 `sys_device` 扩展                                 | 密钥是设备维度；用户维度仍走 `sys_user_device`                                                |
| `apps/server/libs/sse`                                       | OAuth SSE 的频道键经验                                                                                                                                                      | P0 不用；P1 若用 SSE 只复用 R3 事件总线，不自建 Redis pub/sub                   | 进程内 Map 不能跨实例；不要把 token 投递到可猜频道                                            |
| `apps/server/apps/api/src/middleware/src/cors.middleware.ts` | 生产单源/开发白名单                                                                                                                                                         | 确保 admin 生产源精确；loopback CORS 是桌面端自己的事                           | 不要用 `*`；不要开 credentials 给 loopback                                                    |
| `apps/server/apps/api/src/middleware/src/csp.middleware.ts`  | API 响应 CSP                                                                                                                                                                | 若前台加 CSP，单独评估 `connect-src`                                            | API CSP 不影响静态页；别误以为已经保护了登录页                                                |

### 8.4 契约与测试

| 位置                                                  | 复用                     | 需要新增/调整                                                                                                                                                                                   |
| ----------------------------------------------------- | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/platform-any/contract/src/routes.ts`        | `AuthRoutes`             | `AuthRoutes` 追加：`DEVICE_INTENT`、`DEVICE_INTENT_STATUS`、`DEVICE_INTENT_DETAIL`、`DEVICE_INTENT_ATTACH`、`DEVICE_INTENT_APPROVE`、`DEVICE_INTENT_DENY`、`DEVICE_INTENT_CLAIM`、`DEVICE_KEY*` |
| `packages/platform-any/contract/src/client.ts`        | `ClientType`、realm 映射 | 设备登录错误码、状态枚举、超时/端口常量（如需跨端共享）                                                                                                                                         |
| `packages/platform-any/contract/src/response-code.ts` | 现有认证错误码           | 新增 `DEVICE_INTENT_INVALID`、`DEVICE_INTENT_EXPIRED`、`DEVICE_INTENT_ALREADY_ATTACHED`、`DEVICE_KEY_INVALID` 等                                                                                |
| 快照测试                                              | `contract` 快照机制      | 新增类型/常量会触发快照 diff；按流程更新                                                                                                                                                        |
| `apps/desktop/src/main/loopback.test.ts`              | Host/clientType 测试     | 新增 Origin/CORS/端口/限流测试                                                                                                                                                                  |
| `apps/desktop/src/main/deeplink`                      | `findDeepLink` 测试      | 新增 URL 解析/非法输入/脱敏日志测试                                                                                                                                                             |

## 9. 产品语义：到底是谁发现谁

### 9.1 场景矩阵

| 场景                           | 浏览器所在机器     | `127.0.0.1` 指向 | 能否用本方案                | 建议                                  |
| ------------------------------ | ------------------ | ---------------- | --------------------------- | ------------------------------------- |
| Web（系统浏览器）→ 本机桌面端  | 与桌面端同一台机器 | 桌面端           | **能**                      | **P0 唯一范围**                       |
| 桌面壳自己的 renderer → 主进程 | 桌面端内部         | 桌面端 loopback  | 能，但同源，不需要 LNA/CORS | 内部能力，不走登录流程                |
| 手机浏览器 → 桌面端            | 手机               | 手机自己         | **不能**                    | 跨设备：二维码/OTP；P2 再评估 LNA/BLE |
| 另一台 PC 浏览器 → 桌面端      | 另一台 PC          | 另一台 PC        | **不能**                    | 同上                                  |
| 桌面端 → 同 LAN 另一台桌面端   | 桌面端             | 本机             | 不是本方案                  | 超范围；mDNS 只作未来评估             |

### 9.2 优先级建议

1. **P0：同机 Web → 本机桌面端，深链 + 设备密钥**。这是唯一能同时做到「不需要用户输入账号密码」
   「有强用户在场信号」「不依赖跨设备 proximity」的场景。
2. **P1：同机 + loopback 固定端口发现**。仅作「提前显示本机在线」的增强，失败静默回深链。
3. **P0 兜底：OTP / 密码**。深链无响应 / 桌面端未装 / 未登录时使用。
4. **P2：跨设备（手机/另一台 PC）**。只有产品明确需要时才做；届时要重新做威胁建模（CDCP、
   proximity、二维码转发），不能把同机方案直接平移到 LAN。
5. **不做：桌面端扫描其他设备**。没有当前产品收益，且会引入 mDNS/防火墙/企业网络/隐私问题。

### 9.3 为什么不是「Web 后端发现局域网设备」

后端运行在云上，看不到用户的 LAN；浏览器的 mDNS/UDP 又被沙箱禁止。所谓「Web 后端发现」实际上
只能是：

- 桌面端把 LAN IP 上报后端，Web 从后端拿候选，再让浏览器去探测——仍然需要 LNA + 有效证书/
  mixed content 处理，且跨设备 proximity 很弱；
- 或者本地装一个代理/扩展——那就不是纯 Web 了。

当前范围下，深链（P0）+ loopback 探测（P1）已经足够，不需要把问题复杂化为 LAN 发现。

## 10. 分阶段建议（与实施计划 D2/D3 对齐）

### P0：深链 + 设备密钥最小闭环（D2）

**目标**：用户点「使用本机桌面端登录」→ 打开深链 → 桌面主进程原生确认 → 签名 → 壳内渲染层
approve → Web claim 成功；不依赖 loopback / LNA / 固定端口。

**范围**：

- 桌面端：深链解析 / 白名单 / 脱敏 / 冷启动排队；设备密钥生成/注册/轮换/吊销；原生确认 +
  Ed25519 签名；最小 IPC（不暴露私钥）。
- 后端：intent create/status/detail/attach/approve/deny/claim；key 注册/轮换/吊销/列表；
  Redis 状态机（`PENDING → ATTACHED → APPROVED → CONSUMING → CONSUMED`）；`generateAuthTokens`
  - RT cookie（clientType 取票内 `web.clientType`）；40109 预检；审计/限流；错误码
    `40060–40066` + 40109/40119/40121/40122/40137。
- Web：登录页入口（独立按钮，不默认选中）；打开深链（同步点击回调）；轮询 claim；
  `ExecuteCoreFnAfterAuth`；深链无响应 → OTP 兜底。
- 契约：`AuthRoutes` 追加 `DEVICE_*` + DTO + 错误码 + 快照。

**验收判据（安全/功能）**：

- 正常路径：深链唤起 → 原生确认 → 签名 → approve → claim；桌面端拒绝/超时 Web 有明确提示。
- 深链无响应 / 未安装 / 未登录：UI 有明确指引，OTP 可用；不无限转圈。
- 伪造桌面端：未注册密钥无法 attach/approve；错误签名 40064；已吊销 key 40065。
- 重放：同一 intent 只能 claim 一次；过期/已用返回统一错误；`login_intent_reuse` 有审计。
- 40109：现役会话存在时 claim 返回 40109 且不消费 intent。
- 日志：无 token/verifier/完整深链；审计字段齐全。
- 密钥：safeStorage 加密；Linux `basic_text` 时禁用并提示；密钥丢失可重新注册（旧 key 吊销）。

### P1：loopback 发现 + 加固（D3）

> **前置：先修订 [ADR 0040](../adr/0040-desktop-shell-loopback-integration.md)**（现行 ADR 明确
> 选择随机端口、否定固定端口）；ADR 未改之前不写固定端口代码。

- 固定发现端口/回退列表；`/v1/desktop/hello|intent`；Host/Origin/CORS/JSON/限流；端口冲突指标；
  企业策略文档（LNA allowlist）。
- 浏览器矩阵实测（Firefox/Safari/macOS 14+ Local Network 隐私）；按结果调整默认顺序。
- 密钥轮换/吊销/设备列表展示；异常登录告警。
- CSP/`connect-src` 评估；如果加 CSP，确保 loopback 探测不被误杀。
- 跨实例压测：Redis 原子性、claim 并发、限流一致性。
- 可观测性：深链/loopback 成功率、拒绝率、回退率、延迟分桶。

### P2：未来扩展（仅当范围变化）

- 同 LAN 跨设备：mDNS/SSDP 只作候选；需要本地代理或 IWA；proximity 需 BLE/超声波/二维码，
  并重新做 CDCP 威胁建模。
- WebAuthn/passkeys：如果目标是「免密 + 抗钓鱼」，优先接平台 passkeys，而不是自研 caBLE。
- 企业 TLS/CA：仅在有明确合规要求时评估受信任证书方案。

### 不要做

- 不要为了「零点击」自动批准；不要用同公网 IP/同 Wi-Fi 作为认证。
- 不要把自签名 HTTPS 作为默认；不要放开 `certificate-error`。
- 不要把 verifier/token 放进深链、二维码、mDNS TXT、日志。
- 不要用进程内 SSE 作为跨实例登录通道；不要自建第二套事件总线。

## 11. 仍需拍板 / 已拍板对照

**已拍板（不再论证）**：

1. **P0 范围**：只支持同一台机器上的 Web → 本机桌面端；手机/另一台 PC 明确不支持（走 OTP）。
2. **P0 机制**：深链 + 设备密钥 + 原生确认 + 后端 intent + Web verifier；loopback 固定端口是 P1。
3. **设备密钥 P0 必上**：否则「伪造桌面端」只能靠会话，强度不足。
4. **会话交付**：P0 轮询 claim；P1 若加 SSE 只复用 R3 事件总线。
5. **密钥丢失**：不恢复私钥；重新登录后注册新 key 并吊销旧 key。

**仍开放**：

1. **Linux `basic_text`**：禁用设备登录（建议 A）还是降级为仅会话？前者安全、后者可用。
2. **CAP 与「记住设备」**：Web 侧 create/claim 的 CAP 口径；是否允许 P1 加「记住此设备/此浏览器」
   （会引入长期信任与吊销问题）。
3. **浏览器支持承诺**：深链主路径下是否还要承诺 loopback 在 Firefox/Safari 可用？如果要，
   需要真机矩阵与 macOS 本地网络权限验证。
4. **ADR 0040 修订范围**：固定端口只用于发现握手，还是也允许临时 auth 端口拆分？

## 12. 参考来源

### 规范 / 浏览器 / 平台

- [Chrome for Developers — New permission prompt for Local Network Access](https://developer.chrome.com/blog/local-network-access)（Chrome 142、地址空间、权限名、mixed content；Google 域名，部分网络环境可能不可达）
- [Chrome for Developers — Local Network Access guide](https://developer.chrome.com/docs/modern-web-guidance/guides/security/local-network-access)（`targetAddressSpace`、`local-network` / `loopback-network`、iframe/Permissions-Policy）
- [Local Network Access 规范（WICG）](https://wicg.github.io/local-network-access/)（local network request 定义、权限检查、mixed content、WebSocket）
- [Local Network Access explainer](https://github.com/explainers-by-googlers/local-network-access)（设计目标、与 PNA 的关系、残余风险）
- [Chrome Enterprise release notes](https://support.google.com/chrome/a/answer/10314655)（LNA 版本、企业策略、WebSocket/WebTransport）
- [Chrome 147 release notes](https://developer.chrome.com/release-notes/147)（LNA 扩展到 WebSocket/WebTransport）
- [MDN — Secure Contexts](https://developer.mozilla.org/en-US/docs/Web/Security/Secure_Contexts)（`127.0.0.1`/`localhost` 是 potentially trustworthy）
- [MDN — CORS](https://developer.mozilla.org/en-US/docs/Web/HTTP/CORS)（preflight、简单请求、凭据限制）
- [MDN — Web Bluetooth API](https://developer.mozilla.org/en-US/docs/Web/API/Web_Bluetooth_API)（安全上下文、用户手势、chooser）
- [Chrome — Direct Sockets (IWA)](https://developer.chrome.com/docs/iwa/direct-sockets)（普通网页不能 raw UDP；IWA 才能 mDNS/组播）
- [RFC 6762 — Multicast DNS](https://datatracker.ietf.org/doc/html/rfc6762)（`.local`、5353、缓存/冲突）
- [RFC 6763 — DNS-Based Service Discovery](https://datatracker.ietf.org/doc/html/rfc6763)（PTR/SRV/TXT；无额外认证）
- [RFC 8252 — OAuth 2.0 for Native Apps](https://datatracker.ietf.org/doc/html/rfc8252)（loopback redirect、HTTP 不出设备、端口只开一次）
- [RFC 7636 — PKCE](https://datatracker.ietf.org/doc/html/rfc7636)（verifier/challenge 的同类思路）
- [RFC 8628 — OAuth 2.0 Device Authorization Grant](https://datatracker.ietf.org/doc/html/rfc8628)（设备码/轮询的对照）
- [RFC 10027 — Best Current Practice for Security of Cross-Device Flows](https://datatracker.ietf.org/doc/html/rfc10027)（CDCP/CDSP、proximity、FIDO/WebAuthn 建议）
- [WebRTC mDNS ICE candidates（draft）](https://datatracker.ietf.org/doc/html/draft-ietf-mmusic-mdns-ice-candidates)（host candidate 用随机 `.local` 名混淆）
- [RFC 8828 — WebRTC IP Address Handling Requirements](https://datatracker.ietf.org/doc/html/rfc8828)（私网地址暴露与指纹风险）
- [UPnP Device Architecture](https://openconnectivity.org/developer/specifications/upnp-resources/upnp/)（SSDP/UPnP 发现与安全说明）
- [Apple TN3179 — Understanding local network privacy](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy)（macOS 本地网络权限、Info.plist）
- [Chromium net/docs/proxy.md](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/net/docs/proxy.md)（localhost 隐式 bypass、`<-loopback>`）
- [Microsoft — TCP/IP port exhaustion troubleshooting](https://learn.microsoft.com/en-us/troubleshoot/windows-client/networking/tcp-ip-port-exhaustion-troubleshooting)（Windows 动态/排除端口）
- [Docker for Windows #3171](https://github.com/docker/for-win/issues/3171)（Hyper-V 保留端口导致 bind 失败）

### Electron / Node

- [Electron — session](https://www.electronjs.org/docs/latest/api/session)（`setPermissionRequestHandler` / `setPermissionCheckHandler`；`local-network`、`loopback-network`、`local-network-access`）
- [Electron — app](https://www.electronjs.org/docs/latest/api/app)（`setAsDefaultProtocolClient`、`second-instance`、`open-url`）
- [Electron — protocol](https://www.electronjs.org/docs/latest/api/protocol)（`protocol.handle`、`registerSchemesAsPrivileged`、`initiatorOrigin`）
- [Electron — safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage)（DPAPI/Keychain/kwallet；Linux `basic_text` 退化）
- [Node — dgram](https://nodejs.org/api/dgram.html)（UDP、broadcast、multicast；无认证）
- [Node — crypto](https://nodejs.org/api/crypto.html)（Ed25519 keypair/sign/verify）

### 产品 / 实现

- [Apple — Handoff security](https://support.apple.com/guide/security/secf78dbe639/1)（iCloud 配对、BLE 广告 AES-GCM、防重放）
- [Apple — Universal Clipboard 使用条件](https://support.apple.com/en-us/102430)（同账号、蓝牙/Wi-Fi、设备靠近）
- [Apple — AirPlay 密码](https://support.apple.com/en-us/102324)（首次连接屏幕显示密码）
- [Microsoft — Phone Link requirements and setup](https://support.microsoft.com/windows/apps/phonelink/phone-link-requirements-and-setup)（同 Microsoft 账号、同 Wi-Fi、QR/手动配对）
- [Microsoft Learn — Teams Rooms Proximity Join](https://learn.microsoft.com/en-us/microsoftteams/rooms/proximity-join)（BLE 广告、超声波、全部走 Teams 云）
- [Google — Nearby Connections overview](https://developers.google.com/nearby/connections/overview)（BT/BLE/Wi-Fi LAN 多介质发现）
- [Google — Fast Pair specifications](https://developers.google.com/nearby/fast-pair/specifications/configuration)（BLE 广告、Account Key、TxPower、RPA）
- [Zoom — Direct sharing in Zoom Rooms](https://support.zoom.com/hc/en/article?id=zm_kb&sysparm_article=KB0068103)（超声波 proximity、分享码兜底）
- [Spotify — ZeroConf API](https://developer.spotify.com/documentation/commercial-hardware/implementation/guides/zeroconf)（`_spotify-connect._tcp`、DH 握手、加密凭据）
- [Plex — Secure Server Connections](https://support.plex.tv/articles/206225077-how-to-use-secure-server-connections/)（受信任证书、`plex.direct`、LAN 限制）
- [Plex — Connect a Player App](https://support.plex.tv/articles/203395277-connect-app-to-your-plex-account/)（4 位 link code + 账号确认 + 轮询）
- [Filippo Valsorda — How Plex is doing HTTPS for all its users](https://words.filippo.io/how-plex-is-doing-https-for-all-its-users/)（通配证书、mixed content、DNS rebinding 取舍）
- [Sonos — Adjust connection security settings](https://support.sonos.com/en-us/article/adjust-connection-security-settings)（Authentication/UPnP/Guest Access 默认值）
- [W3C — WebAuthn Level 3](https://www.w3.org/TR/webauthn-3/)（`hybrid` transport）
- [FIDO — CTAP 2.2](https://fidoalliance.org/specs/fido-v2.2-rd-20241003/fido-client-to-authenticator-protocol-v2.2-rd-20241003.html)（hybrid/caBLE、BLE 广告、tunnel）
- [Chromium — device/fido/cable](https://chromium.googlesource.com/chromium/src/+/main/device/fido/cable/)（caBLE 参考实现；无独立公开完整规范）

### 安全研究 / 事件

- [Oligo Security — 0.0.0.0 Day](https://www.oligo.security/blog/0-0-0-0-day-exploiting-localhost-apis-from-the-browser)（浏览器访问本地服务、PNA 绕过、Host/CSRF 建议）
- [Stanford — Protecting Browsers from DNS Rebinding Attacks](https://theory.stanford.edu/~dabo/abstracts/dnsrebind.html)（DNS rebinding、DNS pinning 失效、host name authorization）
- [Meraki — Wireless Client Isolation](https://documentation.meraki.com/Wireless/Operate_and_Maintain/How_Tos/Firewall_and_Traffic_Shaping/Wireless_Client_Isolation)（AP 隔离会阻断 mDNS/同 VLAN 互访）

### 本仓（实现接缝）

- `apps/desktop/src/main/loopback.ts` — loopback 静态/反代、Host 白名单、Origin 信号、clientType
- `apps/desktop/src/main/deeplink.ts` — 协议注册、单实例深链入口（当前只聚焦 + 日志）
- `apps/desktop/src/main/security.ts` — 权限/导航/IPC 安全默认
- `apps/desktop/src/main/index.ts` — 单实例、`second-instance`/`open-url`、证书错误拒绝
- `apps/desktop/src/preload/index.ts`、`apps/desktop/src/shared/desktop-api.ts`、`apps/desktop/src/shared/ipc.ts` — 壳 API 边界
- `apps/admin/src/views/auth/src/index.vue`、`apps/admin/src/views/auth/src/common/QR.vue` — 登录 tabs 与 QR 占位
- `apps/admin/src/store/modules/user/user-auth.ts` — `ExecuteCoreFnAfterAuth`
- `apps/server/libs/auth/src/modules/shared/shared.service.ts` — `generateAuthTokens`
- `apps/server/libs/auth/src/modules/session/session.service.ts` — 会话存储
- `apps/server/libs/auth/src/modules/cookie/cookie.service.ts` — `setRTJtiCookie`
- `apps/server/libs/auth/src/modules/audit/auth-audit.service.ts` — 认证审计
- `apps/server/libs/cache/src/cache.service.ts` — `take()` / Redis `GETDEL`
- `apps/server/libs/sse/src/sse.service.ts` — 进程内 SSE（跨实例限制）
- `apps/server/apps/api/src/modules/auth/auth-request-origin.guard.ts` — Origin/Referer 判定
- `apps/server/libs/const/src/app/device.ts` — `d1_` 设备 id 判据
- `apps/server/apps/api/src/modules/system/device/device.controller.ts` — `POST /system/device/initial`
- `apps/server/apps/api/src/modules/auth/modules/oauth/github/github.controller.ts` — SSE 频道键按 `deviceId` 绑定（可借鉴）
- `packages/platform-any/contract/src/client.ts`、`packages/platform-any/contract/src/routes.ts` — clientType/realm、路由常量
- `apps/desktop/build/electron-builder.yml` — Windows 打包/协议注册现状

---

**最后提醒**：这篇是决策输入，不是实现契约。真正落地前，先在目标机器上做一次 spike，把
「Chrome LNA 弹窗与拒绝」「固定端口冲突」「loopback CORS/Origin」「桌面端原生确认」「深链冷启动」
「claim 一次性/过期」「DNS rebinding Host/Origin」「Linux safeStorage」这些点各跑一遍，再排期。
