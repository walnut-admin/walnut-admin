# 自建扫码登录行业调研（admin-web · 2026-12）

> **状态：调研 · 2026-12-12 定版（as-of 快照，不随代码维护）**
>
> **后续事实（2026-12-14）**：本文按当时口径推荐的 `admin-mobile` 确认端已在 K7c 完全移除
> （无兼容层，不再签发）；现役确认端是 `admin-web` / `admin-desktop` / `miniapp` / `mobile-app`
> 的 **admin 会话**。下文中的 `admin-mobile` 全部是历史设计值与决策记录。
>
> **基线**：HEAD `fcbf6e3b`；工作区有并行改动，本篇只把已提交代码当基线，不把并行改动当已发布。
>
> **定位**：回答「Web/桌面端生成二维码，已登录的管理端设备确认，Web 完成登录」如何落地；
> 重点不是抄 UI，而是**票据状态机、确认端如何证明用户在场、Web 如何拿到令牌**。
>
> **证据口径**：`weixin.qq.com` / `core.telegram.org` / 厂商官方文档标【官方】；RFC / W3C / FIDO 标【规范】；
> 逆向工程、第三方库、社区观测标【社区】；本仓代码事实标【仓库】。微信、浏览器、Redis 的接口与限额会变，
> 实施前按文末链接复核，不要把本篇当永久事实库。
>
> **读者**：评审自建扫码登录范围的所有者、后端 / 前端 / 桌面 / 小程序 / 移动端 agent。
>
> **一句话结论**：推荐「Web 创建一次性 ticket + 扫码端用**自己的 admin 旧账号隔离维度 会话**确认 + Web 用
> ticket + `DEVICE_ID` cookie 兑换 admin-web 的 AT/RT」；ticket 只证明「哪台浏览器在请求登录」，
> 不携带任何 Web 令牌；扫码端永远拿不到 Web 的 RT。首期只服务 admin-web，**小程序 app-user 不能
> 确认 admin-web**，这是 旧账号隔离维度 硬约束，不是 UI 限制。契约以
> [实施计划](../plans/self-built-qr-device-login-plan.md) 为准（含 `admin-mobile`、状态机、错误码）。

## 0. 结论先行

### 0.1 所有者裁决与实施口径（2026-12-12，不再论证）

以下五条是**范围前提与契约口径**，后文所有设计都服从它们；与实施计划冲突时以实施计划为准：

1. **自建扫码先服务 `admin-web`。** 扫码端必须是 **admin 旧账号隔离维度** 的已登录客户端；手机 APP 扫码
   新增 **`admin-mobile`** 已拍板，**不复用** `admin-desktop` / `mobile-app` 作为手机端类型
   （`admin-desktop` 仍可在桌面壳上作 P1 确认端）；小程序 `app-user` **不扫** `admin-web`，
   跨 旧账号隔离维度 绑定是后续独立议题。
2. **设备发现只做 Web/浏览器发现本机桌面端**；不做 LAN 其他设备（详见
   [NEARBY 篇](./nearby-device-one-click-login-research.md)）。
3. **小程序登录 = 账号密码（手机/邮箱标识）+ 手机/邮箱 OTP**；微信 legacy 默认关闭（另计划）。
4. **实施顺序：D2 深链 + 设备密钥最小闭环先做；D3 loopback 固定端口探测是 P1 发现增强。**
   loopback 只是通道，身份 = 设备密钥 + 原生确认 + 后端 intent + Web verifier（详见 NEARBY 篇）。
5. **QR 契约以实施计划为准**：路由 `/auth/qr/ticket|status|scan|confirm|cancel|exchange`；状态
   `PENDING/ATTACHED/APPROVED/CONSUMING/CONSUMED/DENIED/CANCELLED/EXPIRED`；错误码用
   `40050–40066` 段，**40137 保留给跨 旧账号隔离维度 身份冲突**（App 登录计划）；exchange 的
   clientType 用 ticket 内服务端写入的 `web.clientType`，不固定 `admin-web`；ticket 不进
   URL/query，示例只用 `#t=` 或 ticket 原文。

### 0.2 推荐方案（P0 与 P1 分离）

| 层                 | P0（实施计划已选）                                                                                       | P1（增强，不阻塞 P0）                            |
| ------------------ | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| 协议               | ticket + Web `DEVICE_ID` cookie + POST 轮询                                                              | SSE 推送，复用 R3 事件总线；**不自建第二套总线** |
| 票据               | Redis 单键状态机 + Lua CAS；`PENDING → ATTACHED → APPROVED → CONSUMING → CONSUMED`，终态三态 + `EXPIRED` | 同左，不二次迁移                                 |
| 绑定               | Web `deviceId`（签名 `DEVICE_ID` cookie）+ 确认端 `userId/deviceId/sid`                                  | 同左                                             |
| 令牌交付           | RT 只进 HttpOnly cookie，AT 只进内存；`generateAuthTokens` + `setRTJtiCookie`                            | 同左                                             |
| 确认端             | `admin-mobile`（正式）；e2e 用 `admin-web` 第二会话，由 env 门住                                         | `admin-desktop` 粘贴 ticket / 深链确认（可选）   |
| 独立 exchange code | **P0 不做**（开放决策 #6）；ticket + device cookie 即兑换凭据                                            | 评审后再评估；不是默认                           |
| 小程序             | 不参与                                                                                                   | 不参与                                           |

> P0 的数据模型必须按完整状态机设计（含 `CONSUMING` 租约、tombstone、版本号），避免 P1 加 SSE
> 时二次迁移。`exchange code` 是 P1 可选，不是 P0 契约的一部分。

### 0.3 明确不做

- **不做**「小程序 app-user 扫 admin-web」；不按手机号 / openid 自动把 app 用户桥接成 admin 用户。
- **不做**把 Web 的 AT/RT/sessionKey 放进二维码、URL、`location.hash`、Referer、日志或 SSE 的 `data`。
- **不做**让扫码端在确认响应里拿到 Web 的 RT；扫码端只拿自己的会话，确认只是一次授权动作。
- **不做**用进程内 Map 保存 ticket 状态；ticket 的权威状态必须在 Redis（多实例下尤其如此）。
- **不做**为了扫码新增 `wechat` / `qrcode` 这类 clientType；登录方式是审计维度（`sys_log_auth.type`），
  不是客户端形态。未来若要 admin 手机端，新增的是 `admin-mobile` 这类**端**，不是登录方式。
- **不做**把 `QR.vue` 继续指向百度；功能开关打开前必须替换占位实现。

## 1. 范围、角色与信任边界

### 1.1 目标链路

```text
浏览器 A（admin-web，未登录）
  └─ 创建 ticket，显示二维码
        └─ 已登录的 admin 旧账号隔离维度 确认端 B（admin-mobile；e2e 用 admin-web 第二会话）扫码
              └─ B 在自己的确认页看到「A 的浏览器 / 设备 / 地点 / 时间 / 短码」
                    └─ B 点「确认登录」（可按策略要求 step-up）
                          └─ 服务端把 ticket 标为 APPROVED
                                └─ A 轮询看到 APPROVED 后，用 ticket + 自己的 DEVICE_ID cookie 兑换
                                      └─ RT 进 HttpOnly cookie，AT 进内存，进入后台
```

关键点：**A 和 B 是两个独立的 admin 旧账号隔离维度 会话**。B 的确认不是把 B 的令牌复制给 A，而是 B 以
自己的身份对「A 这台浏览器」做一次授权；A 最终拿到的是**新签发的 A 会话**。P0 不引入独立
exchange code：ticket + `DEVICE_ID` cookie + Origin 就是兑换凭据；独立 code 是 P1 开放决策。

### 1.2 admin 旧账号隔离维度 的扫码端矩阵

| 形态                                              | 现状                                                                      | 旧账号隔离维度 | 能否确认 admin-web | 需要的工作                                                                                                                                | 结论                                    |
| ------------------------------------------------- | ------------------------------------------------------------------------- | -------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `admin-desktop`（Electron 桌面壳）                | 已有 admin 会话；loopback 把 `/api` 的 `admin-web` 纠正为 `admin-desktop` | admin          | 可以               | 摄像头权限 + QR 解码；或同机复制/粘贴 ticket、深链确认；`apps/desktop/src/main/security.ts` 当前只放行 `notifications`，要加 `media` 权限 | P1 可选（无摄像头时粘贴 ticket）        |
| 第二个 `admin-web` 会话（手机浏览器或另一台电脑） | 已有 admin 会话；浏览器可直接用摄像头                                     | admin          | 可以               | 浏览器 `getUserMedia` + QR 解码（`BarcodeDetector` 或 JS 库）；或同机复制/粘贴 ticket                                                     | 仅 e2e / 内部 PoC（env 门住，生产恒关） |
| 手机 APP 的**管理员会话**                         | 当前 `mobile-app` 映射 app 旧账号隔离维度，且没有 admin 登录入口          | app（现状）    | 不能直接           | 新增 `admin-mobile` clientType（admin 旧账号隔离维度）+ admin 登录入口 + 策略/CHECK/种子/测试；**所有者已拍板**                           | P0 正式确认端（实施计划 M 系列）        |
| 未来 admin 小程序                                 | 当前 `miniapp` 微信登录只产 app-user                                      | app（现状）    | 不能直接           | 独立 admin 小程序或管理端登录 + 新 clientType + 账号体系                                                                                  | 不做（本方向不投入）                    |
| 当前 `miniapp`（app-user）                        | 已登录的 C 端用户                                                         | app            | **明确不支持**     | 无；除非未来做跨 旧账号隔离维度 绑定                                                                                                      | 不做                                    |

**结论**：手机扫码的**正式**确认端是新增的 `admin-mobile`（已拍板，不是待定项）；在此之前扫码
链路只能在 e2e / 内部环境用 `admin-web` 第二会话验证，生产不暴露。`admin-desktop` 允许出现在
确认端集合里，但桌面端通常没有摄像头，只能粘贴 ticket / 深链确认，作为 P1 可选路径。当前
`mobile-app`（app 旧账号隔离维度）不能承担这个角色；小程序 app-user 明确不参与。

### 1.3 为什么小程序 app-user 不能扫 admin-web

这不是产品偏好，是三条硬约束叠加：

1. **clientType → 旧账号隔离维度 是固定映射。** `packages/platform-any/contract/src/client.ts` 中
   `miniapp` / `mobile-app` → `app`，`admin-web` / `admin-desktop` → `admin`；没有「同一个
   clientType 按用户切 旧账号隔离维度」的分支。
2. **`generateAuthTokens` 会拒绝跨 旧账号隔离维度。** `apps/server/libs/auth/src/modules/shared/shared.service.ts`
   在签发前比较「入口 旧账号隔离维度」与「用户实体 旧账号隔离维度」；不一致时强制模式抛 `40121`（观察模式只告警）。
   admin-web 入口的入口 旧账号隔离维度 是 `admin`；app 用户的 `旧账号隔离列` 是 `app`，走不到签发。
3. **小程序微信入口只允许 `miniapp`。** `apps/server/apps/api/src/modules/auth/modules/wechat/wechat.controller.ts`
   （工作区并行批次，未提交）对 `/auth/wechat/*` 逐端点
   `assertEndpointClientAllowed(..., [ClientType.MINIAPP])`；它产出的是 app 旧账号隔离维度 的 `app-user`。
   现有 `40136` 也明确拒绝「手机号属于 admin 旧账号隔离维度 用户」的跨 旧账号隔离维度 桥接。

所以，即使扫码端点「允许 miniapp 调用」，确认后的 exchange 仍会在 `generateAuthTokens` 的 旧账号隔离维度
闸上失败。**不要用 UI 提示掩盖这个失败**；正确做法是：admin-web 的二维码只接受 admin 旧账号隔离维度 的
确认端，小程序入口明确提示「当前账号不能确认管理端登录」。

### 1.4 只有 app 旧账号隔离维度 小程序在线时怎么降级

| 场景                                                 | 处理                                                                                                                                            |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 用户只有小程序 app-user 会话，没有 admin 凭据        | **不能登录 admin-web**；提示先使用管理员账号的密码 / OTP / 邮箱登录，或联系管理员开通 admin 账号。                                              |
| 用户是管理员，但手边只有装了小程序（app-user）的手机 | 在 Web 用 **OPAQUE 口令 / OTP / 邮箱** 登录；二维码 tab 显示「需要已登录的管理端设备确认」，并提供「改用密码 / 验证码」链接。                   |
| 用户是管理员，手机浏览器可打开 admin 站点            | 用手机浏览器登录 `admin-web`（密码 / OTP），再作为第二个 `admin-web` 会话扫码确认；不需要新 clientType。                                        |
| 用户希望「手机就是登录器」且不想每次输密码           | P2 评估 passkey / WebAuthn hybrid（手机持有 passkey，浏览器用 QR + 就近验证）；这是比「自建扫码」更强的方向，但需要平台支持，不能由小程序替代。 |
| 二维码过期 / 没有可用确认端                          | Web 显示「刷新二维码」与「改用密码 / 验证码」；不要无限轮询。                                                                                   |

**不要**把「小程序在线」误判为「可以确认 admin-web」；也不要为了让流程走通而放宽 旧账号隔离维度 闸。
跨 旧账号隔离维度 绑定如果是未来需求，必须是显式的账号绑定功能（证明两端归属、明确角色映射、审计、可解绑），
不是扫码登录的附属品。

### 1.5 术语

| 术语            | 含义                                                                                               |
| --------------- | -------------------------------------------------------------------------------------------------- |
| 发起端 / Web    | 显示二维码、最终要登录的那台浏览器或桌面壳；本文默认 `admin-web`，桌面为 `admin-desktop`。         |
| 确认端 / 扫码端 | 已登录的 admin 旧账号隔离维度 客户端；用自己的 AT 调用 scan/confirm。正式端是 `admin-mobile`。     |
| ticket          | 二维码里携带的一次性票据；只用于「找到这次登录请求」，不是 Web 会话令牌。                          |
| exchange code   | P1 可选的一次性兑换码；**P0 不做**，P0 用 ticket + `DEVICE_ID` cookie 兑换。                       |
| matchCode       | 服务端生成的短码，同时展示在发起端与确认端，仅供人眼比对，不是密码学因子。                         |
| `DEVICE_ID`     | 服务端签发的设备标识（`d1_` + 随机串），浏览器走**签名 HttpOnly cookie**，原生端走 `x-device-id`。 |
| step-up         | 确认前的再次认证（TOTP / passkey / 口令 / MFA ticket）；证明「人还在」。                           |
| `intentRef`     | 审计关联用的 `idHash` 前缀；不是票据本身，可在一轮流程里串起 create → attach → consume。           |

## 2. 业界实现

> 这一节只回答三个问题：**票据状态机怎么走、确认端如何证明用户在场、Web 如何拿到令牌**。
> UI 细节只在与这三个问题相关时提。

### 2.1 WhatsApp Web：主手机扫码，companion 获得自己的密钥

【官方】Meta 工程博客（2021-07）给出的多设备模型：

- 用户可以在手机之外同时使用多台 companion 设备；companion 通过**扫描手机上的二维码**配对；
  手机启用生物识别时，配对前需要生物识别。
- 每台设备有**自己的 identity key**；服务端维护「账号 → 设备 identity」的映射；消息按设备 fan-out。
- 配对时主手机把近期聊天记录加密后发给新设备；密钥通过 E2EE 消息传递，随后删除。
- 用户可以在手机上查看已连接设备、最后使用时间，并远程登出。

【社区】对 WhatsApp Web 二维码的逆向与观测（仅作工程参考，不是官方契约）：

- 二维码内容包含一次性 `ref` 与 companion 的公钥/密钥材料；扫码不是「把手机令牌复制给浏览器」，
  而是完成一次密钥交换与设备授权。
- 二维码大约每分钟轮换；截图应在短时间后失效；配对是一次性 token。
- 这是一次 **device linking**，不是「把手机会话搬到浏览器」；浏览器之后有自己的密钥。

**对我们的启示**：

- WhatsApp 的 QR 里含密钥材料，所以「二维码被拍照/被恶意脚本截图」是真实攻击面；安全依赖
  手机在场 + 生物识别 + 短窗口，而不是用户比对浏览器信息。
- 我们做的是**会话授权**，不是 E2EE 设备配对；不要照搬「QR 里放密钥」。QR 里只放**一次性 ticket**，
  且 ticket 不能直接换 Web 令牌。
- 「已登录设备 + 显式确认 + 短 TTL」是共同底线；生物识别/step-up 是加强项。

### 2.2 Telegram：token 绑定 Web 的 MTProto 会话，扫码端 accept，Web 轮询 import

【官方】Telegram QR login API 的核心方法（`core.telegram.org/api/qr-login`）：

- Web 客户端在自己的 MTProto 会话上调用 `auth.exportLoginToken`，拿到 `token` 与 `expires`；
  二维码内容是 `tg://login?token=<base64url>`。
- 已登录的 Telegram 客户端扫码后调用 `auth.acceptLoginToken(token)`，用自己的账号授权这个 token；
  如果账号开了 2FA，需要密码（否则 `SESSION_PASSWORD_NEEDED`）。
- Web 继续在**同一个 MTProto 会话**上调用 `auth.exportLoginToken` 轮询；一旦被接受，返回
  `auth.loginTokenSuccess`；`updateLoginToken` 只是提示客户端「可以提前重新 export」。
- 如果接受者账号在另一个 DC，会返回 `loginTokenMigrateTo`，Web 需要在目标 DC 调
  `auth.importLoginToken`；2FA 时同样要 `checkPassword`。
- token 约 30 秒过期（以服务端返回的 `expires` 为准）；重新 export 会得到新 token；客户端应按
  服务端时间校正本地时钟。

【社区】gotd 的 `qrlogin` 包把流程拆成 `Export → Accept → Import`，并明确：

- `ExportResult` 恰好是 `Token`、`Authorization`、`MigrateTo` 之一；
- `Accept` 是扫码端用的；`Import` 是 Web 完成登录用的；
- `Auth` 辅助函数会在 QR 过期时多次调用 `show`，并对刷新错误做退避；
- `updateLoginToken` 是 latch：导出/展示期间到达的更新不会丢。

**对我们的启示**：

- **token 绑定发起端的会话**：只有创建 token 的那个 Web 会话能 import；这比「全局 ticket 谁都能换」
  强。我们的 ticket 必须绑定 Web `deviceId`，exchange 只允许同一设备。
- **轮询是可靠的接受机制，push 只是优化**：Telegram Web 不依赖推送也能完成登录；这直接支持我们
  「SSE 优先、轮询兜底」的选择。
- **扫码端用自己的会话授权**：不是把扫码端的 AT 传给 Web；Web 最终拿到的是自己的会话。
- **2FA 在扫码端做**：高价值账号在确认时 step-up，而不是在 Web 端补。
- **跨 DC / 多实例**：Telegram 用 `MigrateTo` 处理；我们用 Redis 共享状态 + 任意实例可处理，
  不需要客户端迁移，但要在设计上保证「确认端和 Web 可以落在不同实例」。

### 2.3 Discord：QR 里放公钥指纹，桌面证明私钥，手机把令牌加密给桌面

【社区】Discord 反向工程文档（userdoccers，非官方，但细节完整）：

- 桌面端连接 `wss://remote-auth-gateway.discord.gg/?v=2`，生成 **2048-bit RSA-OAEP** 密钥对；
  用 `init` 把公钥（SPKI base64）发给网关。
- 网关回 `nonce_proof`（用桌面公钥加密的 nonce）；桌面解密后回 `nonce_proof`，证明自己持有私钥。
- 网关回 `pending_remote_init`，其中 `fingerprint` = 公钥的 base64url SHA-256；二维码内容是
  `https://discord.com/ra/<fingerprint>`——**QR 里只有公钥指纹，没有 bearer token**。
- 手机（已登录）扫码后，用 fingerprint 初始化远程认证，拿到 `handshake_token`；桌面收到
  `pending_ticket`（加密的用户信息）；手机确认后，桌面收到 `pending_login` 的 ticket，
  用 `POST /users/@me/remote-auth/login` 换 `encrypted_token`，再用自己的私钥解密得到 auth token。
- 网关有 `timeout_ms`（通常几分钟），超时关连接；手机关闭/取消会发 `cancel`。
- 文档与 Discord 支持页都提醒：**不要扫描来路不明的二维码**；这是已知的账号钓鱼手法。

**对我们的启示**：

- **QR 可以不含 bearer secret**：Discord 用「公钥指纹 + 私钥证明」把 QR 变成「指向一台设备的
  公开地址」，而不是「一张可被截图复用的登录券」。这是方案 C 的原型。
- 但即使这样，**QRLJacking 仍然成立**：攻击者把自己的 QR 发给受害者，受害者确认后，攻击者
  用自己的私钥解密拿到会话。密码学只解决「QR 被第三方截获后能否直接复用」，不解决「受害者
  愿不愿意确认」。
- **手机把令牌加密给桌面**，而不是桌面把令牌给手机；方向很重要。我们的扫码端只做授权，
  不接收 Web 令牌，方向一致。
- 桌面端用「私钥证明」把 QR 与本次桌面进程绑定；我们的等价物是 `DEVICE_ID` + 短 TTL +
  exchange 仅限同设备。P2 可以升级为公钥证明。

### 2.4 Slack：反方向的「桌面已登录 → 手机扫码登录」

【官方】Slack 帮助中心：在桌面已登录的情况下，可以从桌面侧边栏的 workspace 菜单选择
「Sign in on mobile」，按提示显示二维码，再用手机 Slack 扫码登录手机端；SSO-only 或管理员
禁用时不可用。

**对我们的启示**：

- Slack 的 QR 是**已认证桌面给移动端发一个便利登录**，不是「未认证 Web 获得会话」。方向不同，
  不能直接类比。
- 它说明 QR 很适合「同一账号、跨设备、低摩擦」；但高价值后台的「未认证 Web 登录」需要更强的
  确认与审计。
- 如果未来做「已登录 admin-web → 手机 admin-web 快速登录」，可以借鉴 Slack 的方向；本期不做。

### 2.5 RFC 8628：Device Authorization Grant 的状态机与轮询规则

【规范】RFC 8628 定义的是「输入受限设备」的 OAuth 流程，但它的**两通道 + 轮询**模型与扫码登录同构：

- 设备向授权服务器请求，拿到 `device_code`（高熵、不给用户看）、`user_code`（短、给人看/输入）、
  `verification_uri`、`expires_in`、可选 `interval`。
- 用户在第二台设备上打开 `verification_uri`，登录并输入 `user_code`，批准或拒绝。
- 设备用 `device_code` 轮询 token 端点：
  - `authorization_pending`：继续轮询，至少等 `interval`（默认 5 秒）；
  - `slow_down`：本次及后续间隔**增加 5 秒**；
  - `expired_token`：停止，重新发起；
  - 其它错误：停止并处理。
- 超时/连接失败应降低轮询频率，最好指数退避；成功响应后轮询会话结束，`device_code` 事实上是一次性。
- `user_code` 熵低，必须限流；`device_code` 熵高，不能给用户看。
- 安全考虑明确提到**远程钓鱼**：攻击者可以把 `verification_uri` + code 发给受害者；服务器应显示
  设备信息，短 code 生命周期能降低钓鱼价值；`verification_uri_complete` 可以做成 QR，但仍要显示
  code 让用户比对。

**对我们的启示**：

- 我们的 QR ticket 是 `device_code` 角色（高熵、机器读），不是 `user_code`（短、人读）。P0 不需要
  短码；如果 P2 做「摄像头坏了，手动输入」，那才需要短码 + 严格限流 + 显示比对。
- 轮询的 `authorization_pending / slow_down / expired_token` 语义可以直接借用到
  `POST /auth/qr/status` 的响应：`PENDING` 时给 `retryAfterMs`，`SLOW_DOWN` 用 429/`Retry-After`，
  `EXPIRED` 终止。
- RFC 明确说「服务器应显示设备信息」；这正是我们确认页必须展示浏览器/设备/地点/时间的原因。

### 2.6 Apple / Google 跨设备：就近证明是最高一档

【官方】Apple「Use Another Apple Device」：

- 在 iPhone/iPad/Apple TV/Vision Pro 上登录时，可以把附近已登录同一 Apple Account 的设备拿过来，
  按两边屏幕提示完成登录；要求两台设备都开蓝牙、系统版本兼容；帮助设备必须已经登录目标账号。
- Apple TV / 流媒体设备还支持用手机扫描屏幕上的二维码，或短码方式登录；账号仍受 2FA 保护。

【官方】Google 的 passkey 跨设备登录（Google Security Blog，2023-05）：

- 新设备显示二维码；手机扫码后，先做一次**匿名 BLE 就近检查**，再通过互联网建立**端到端加密隧道**；
- 手机通过隧道发送**一次性 passkey 签名**，需要用户在手机上批准并做生物识别/锁屏验证；
- passkey 本身和锁屏信息**不会发送给新设备**；
- BLE 就近检查的作用是：**远程攻击者不能靠发一张自己设备的二维码截图，骗用户释放 passkey 签名**。

【规范】WebAuthn Level 3 / CTAP 2.2 把这类机制标准化为 **hybrid transport（caBLE）**：
QR 发起事务、BLE 就近、隧道、一次性认证器断言。Passkey 是 RP 绑定的公钥凭据，跨设备使用时
不是「复制私钥」，而是「用手机上的凭据做一次签名」。

**对我们的启示**：

- 这是**防远程二维码钓鱼的最强形态**：就近 + 用户在场 + 一次性签名，三者缺一不可。
- 但它的前提是「手机上有该 RP 的 passkey / 平台支持 hybrid」；微信小程序没有 WebAuthn，
  自建扫码也拿不到 BLE 就近证明。所以它是 admin 登录的**长期替代/增强**，不是本期扫码的
  可直接复用件。
- 如果 owner 的目标是「用手机登录后台」，P2 应认真评估 passkey + hybrid，而不是把「扫码确认」
  做得越来越像认证器。

### 2.7 横向对比

| 实现                     | 发起端                                   | 确认端 / 在场证明                               | QR 里放什么                                        | Web 如何拿令牌                                        | TTL / 一次性                        | 对我们的启示                                       |
| ------------------------ | ---------------------------------------- | ----------------------------------------------- | -------------------------------------------------- | ----------------------------------------------------- | ----------------------------------- | -------------------------------------------------- |
| WhatsApp Web             | companion 生成密钥，显示 QR              | 主手机（已登录、在线、可要求生物识别）扫码      | 一次性 `ref` + companion 密钥材料【社区】          | 配对后 companion 获得自己的密钥，不是复制手机令牌     | QR 约每分钟轮换【社区】；配对一次性 | 不要照搬密钥材料；短 TTL + 显式确认 + step-up      |
| Telegram                 | Web 在自己的 MTProto 会话上 export token | 任意已登录 Telegram 客户端 accept；2FA 在扫码端 | `tg://login?token=...`                             | Web 在同一会话上轮询 export，直到 `loginTokenSuccess` | 约 30 秒；一次性；绑定会话          | token 绑定发起会话；轮询可靠；2FA 在扫码端         |
| Discord                  | 桌面生成 RSA 密钥对，QR 放公钥指纹       | 已登录手机扫码 + 确认；桌面用 nonce 证明私钥    | `https://discord.com/ra/<fingerprint>`（公开指纹） | 桌面用 ticket 换 `encrypted_token`，私钥解密          | `timeout_ms` 几分钟；一次性         | QR 可不含 bearer secret；但 QRLJacking 仍在        |
| Slack                    | 已登录桌面显示 QR                        | 手机 Slack 扫码（登录手机端）                   | 未公开                                             | 手机端获得自己的会话                                  | 未公开                              | 方向是「已认证 → 移动端」，不是「未认证 Web 登录」 |
| RFC 8628                 | 设备显示 user_code + URI                 | 用户在第二设备登录并输入 code                   | 通常不是 QR；可把 complete URI 做成 QR             | 设备用 device_code 轮询 token 端点                    | `expires_in`；成功后会话结束        | 两通道、轮询退避、短码限流、显示设备信息           |
| Apple 跨设备             | 新设备显示 QR/提示                       | 附近已登录 Apple 设备（蓝牙、同账号）确认       | 设备/账号绑定信息                                  | 新设备获得自己的会话                                  | 短时；2FA                           | 就近是强证明；QR + 短码可兜底                      |
| Google / WebAuthn hybrid | 新设备显示 QR                            | 手机 passkey + BLE 就近 + 生物识别 + 一次性签名 | 隧道/会话信息（非 bearer）                         | 一次性断言，不是复制私钥                              | 一次性；短时                        | 防远程 QR 钓鱼最强；小程序不可用                   |

### 2.8 在场证明强度

| 证明方式                       | 代表实现                                          | 强度                                                   | 我们能否用                                    |
| ------------------------------ | ------------------------------------------------- | ------------------------------------------------------ | --------------------------------------------- |
| 已登录会话 + 显式点击          | Telegram、Slack、本文的 confirm                   | 弱～中：证明「这个账号的会话还在」，不证明「本人在场」 | 能；P0 基线                                   |
| + 设备生物识别/锁屏            | WhatsApp 配对前的生物识别                         | 中：证明「设备持有人解锁了」                           | 原生 App 能；普通 Web 不能强制                |
| + step-up（TOTP/口令/passkey） | RFC 8628 的 2FA、admin 现有 MFA                   | 中～强：证明「知道/持有第二因子」                      | 能；复用现有 MFA，P1                          |
| + BLE 就近                     | Apple「Use Another Apple Device」、Google passkey | 强：证明「手机就在发起端附近」                         | 当前不能：小程序/普通浏览器拿不到可信就近信号 |
| + passkey 一次性签名           | WebAuthn hybrid / caBLE                           | 最强：RP 绑定 + 就近 + 一次性签名                      | P2 评估：需要平台/原生端支持                  |

**结论**：P0/P1 的确认强度是「已登录会话 + 显式点击（+ step-up）」，属于中等；不要把「短 TTL +
一次性」说成「已经证明本人在场」。就近证明是另一个量级的能力，需要单独投入。

### 2.9 可借鉴 / 不可照搬

**可借鉴**：

- Telegram：token 绑定发起会话；扫码端用自己的会话授权；轮询兜底；2FA 在扫码端；按服务端
  `expires` 处理时钟。
- Discord：QR 不含 bearer secret（公钥指纹）；发起端证明私钥；手机把结果加密给发起端；
  明确的取消/超时。
- RFC 8628：两通道、`pending/slow_down/expired`、短码限流、显示设备信息、远程钓鱼警告。
- Apple / Google / WebAuthn：就近 + 在场 + 一次性；这是长期方向。
- OWASP / RFC 9700：一次性 code、绑定 client/device、不要把 token 放 URL、CSRF/会话固定防护。

**不可照搬**：

- WhatsApp 的「QR 里放密钥材料」——我们是会话授权，不是 E2EE 设备配对。
- Slack 的「已登录桌面 → 手机」方向——我们的主场景是未登录 Web。
- Discord 的「手机把 auth token 加密给桌面」——我们的扫码端不应该接触 Web 的 RT；只授权，
  令牌由服务端在 exchange 时签发。
- WebAuthn 的 BLE 就近——小程序/普通浏览器拿不到；不要假装有。

## 3. 票据生命周期与状态机

### 3.1 状态定义

> 状态名以实施计划为准：`scan` / `confirm` 是**端点名**，票据里的值是 `ATTACHED` / `APPROVED`；
> 字段名是 `attach` / `approve`，不要写成 `scan` / `confirm`。

| 状态        | 含义                                         | 谁可以进入                               | 是否终态 |
| ----------- | -------------------------------------------- | ---------------------------------------- | -------- |
| `PENDING`   | Web 已创建 ticket，等待扫码                  | Web 创建                                 | 否       |
| `ATTACHED`  | 某个 admin 旧账号隔离维度 确认端已扫码并绑定 | 已登录确认端 `scan`                      | 否       |
| `APPROVED`  | 确认端已批准，等待 Web 兑换                  | 绑定的确认端 `confirm(decision=approve)` | 否       |
| `CONSUMING` | Web 已抢占兑换（租约内）                     | 绑定的 Web `exchange`                    | 否       |
| `CONSUMED`  | Web 已成功兑换，ticket 作废                  | `CONSUMING` 签发成功                     | 是       |
| `DENIED`    | 确认端拒绝                                   | 绑定的确认端 `confirm(decision=deny)`    | 是       |
| `CANCELLED` | Web 主动取消/刷新                            | 绑定的 Web `cancel`                      | 是       |
| `EXPIRED`   | 超过对应 deadline / 键 TTL                   | 系统（TTL/惰性判断）                     | 是       |

### 3.2 迁移与不变量

允许的迁移：

```text
PENDING   → ATTACHED | CANCELLED | EXPIRED
ATTACHED  → APPROVED | DENIED | CANCELLED | EXPIRED
APPROVED  → CONSUMING | CANCELLED | EXPIRED
CONSUMING → CONSUMED | APPROVED（仅同 owner 且租约内回滚）
CONSUMED / DENIED / CANCELLED / EXPIRED → 终态，不再迁移
```

必须机械保证的不变量：

1. **一个 ticket 只属于一个 Web 设备。** 创建时写入 `web.deviceId`；status/cancel/exchange 都要求
   同一 `deviceId`，否则拒绝且不泄露状态。
2. **一个 ticket 只绑定一个确认端。** 第一次 `scan` 以 CAS 写入
   `attach.userId / attach.deviceId / attach.clientType / attach.sid`；后续不同用户/设备的 scan 返回
   `QR_TICKET_ALREADY_SCANNED`（40053），不覆盖绑定。
3. **confirm 只能由绑定的确认端做。** 必须同时匹配 `userId`、`deviceId`、`sid`；账号切换、
   换设备、会话被撤销都返回 `QR_TICKET_SCANNER_MISMATCH`（40054），要求重新扫码。
4. **exchange 只能由绑定的 Web 设备做。** 必须匹配 `web.deviceId`；ticket 泄露给第三方不足以换令牌
   （40056）。
5. **旧账号隔离维度 闸必须显式断言，不能只靠全局开关。** 即便 `旧准入强制开关=false`，`scan` /
   `confirm` / `exchange` 也必须显式断言「确认端用户 `旧账号隔离维度 === 'admin'` 且 clientType 在管理端
   允许集合内」；跨 旧账号隔离维度 返回 40121（语义等价），**40137 留给 App 登录计划的跨 旧账号隔离维度
   身份冲突**，不要拿来表达 ticket 无效。
6. **每个迁移都是原子的。** 用 Redis Lua / `EVAL` 在单键上完成「读状态 → 校验过期 → 比对期望状态
   → 写新状态 → 版本 +1」，不能「GET 后 SET」两步；`CONSUMING` 用 owner 租约防双发。
7. **时间窗口不滑动。** `attachDeadline`（创建 + 120 秒）与 `claimDeadline`（确认 + 60 秒）
   一经写入不因 scan/confirm 延长；ticket 键另有 180 秒硬上限 `expiresAt`，只用于清理。任何操作
   都按对应 deadline 判断，不按客户端时间。
8. **终态不可变。** `CONSUMED` 保留短时 tombstone，用于拒绝重放和给 Web 明确提示；`EXPIRED`
   可以由键缺失推断。
9. **ticket / exchange code 不明文落库、不进日志、不进 query/path。** Redis 只存 SHA-256；日志只打
   `digestLogIdentifier` 的长度 + 哈希前缀；二维码内容只放 ticket 或 `#t=`。

### 3.3 TTL、一次性、tombstone

建议值（可配置，P1 进 `app.auth.qrcode` 设置；P0 先常量）：

| 项                                | 建议                       | 理由                                                                                                      |
| --------------------------------- | -------------------------- | --------------------------------------------------------------------------------------------------------- |
| `PENDING` / `ATTACHED` 可操作窗口 | 120 秒（`attachDeadline`） | 足够扫码 + 确认；比 Telegram 的约 30 秒宽松，比「几分钟」更抗截图；后台登录不需要长窗口。                 |
| `APPROVED` 兑换窗口               | 60 秒（`claimDeadline`）   | 确认后 Web 通常已在前台；超过一分钟要求重新扫码，降低 ticket 被截获的价值。                               |
| ticket 键硬上限                   | 180 秒（`expiresAt`）      | 覆盖最晚确认（120 秒）+ 兑换（60 秒）；键到期自动清理，不依赖后台任务。                                   |
| `CONSUMING` 租约                  | 10 秒                      | 只覆盖一次 token 签发的网络 + DB 时间；租约过期按 fail-closed 收敛。                                      |
| `CONSUMED` tombstone              | 10 分钟                    | 拒绝重放、给「已使用」提示、支持审计关联。                                                                |
| `DENIED` / `CANCELLED` tombstone  | 2 分钟                     | 让 Web 看到明确终态，而不是「未知 ticket」。                                                              |
| 单设备活跃 ticket                 | 1 个                       | **重复创建走 replace**：先取消同设备旧票再发新票，不把旧 ticket 当新票返回，避免已扫/已批准的旧票被复用。 |

一次性语义：

- **scan 一次性**：第一次 scan 绑定确认端；同一用户/设备/会话的重复 scan 幂等返回上下文；不同
  用户/设备返回 40053。
- **confirm 一次性**：`ATTACHED → APPROVED` 只有一次；重复 confirm（同一绑定）幂等返回
  `APPROVED`；已经 `CONSUMED` 返回 40052。
- **exchange 一次性**：`APPROVED → CONSUMING` 抢占 + `CONSUMING → CONSUMED` 提交；Lua 保证并发
  只有一个赢家；第二个返回 40052。
- **ticket 不能重复创建出多个有效会话**：一个 ticket 最多换一个 Web 会话；换完即 `CONSUMED`。

### 3.4 绑定关系

| 绑定                         | 写入时机    | 校验点                     | 失败语义                                          |
| ---------------------------- | ----------- | -------------------------- | ------------------------------------------------- |
| Web `deviceId`               | 创建 ticket | status / cancel / exchange | 40056 `QR_EXCHANGE_DEVICE_MISMATCH`；不泄露状态   |
| Web `clientType`             | 创建 ticket | exchange 签发会话          | 只允许 `admin-web` / `admin-desktop`；其它 40122  |
| Web IP / UA 摘要             | 创建 ticket | 确认页展示、风险判断       | 只存 hash / 粗粒度 `uaLabel` / `region`，不存原文 |
| 确认端 `userId`              | 第一次 scan | confirm / deny             | 不一致 → 40054 `QR_TICKET_SCANNER_MISMATCH`       |
| 确认端 `deviceId`            | 第一次 scan | confirm / deny             | 换设备 → 重新扫码                                 |
| 确认端 `sid`（AT 的会话 id） | 第一次 scan | confirm / deny             | 会话轮换/重新登录 → 重新扫码                      |
| 确认端 `clientType`          | 第一次 scan | confirm / deny             | 只允许 admin 旧账号隔离维度 端；用于审计与展示    |
| `matchCode`                  | 创建 ticket | 确认页展示、人眼比对       | 不匹配只提示重新核对，不作为密码学因子            |

**P0 的浏览器绑定就是 `DEVICE_ID` cookie。** 该 cookie 由服务端签发（`d1_` + 随机串）、带签名、
`HttpOnly`，浏览器 JS 读不到；ticket 只有与这个 cookie 同时提交才能兑换。残余风险必须如实写清：

- 同一浏览器配置文件 / 同一 OS 用户下的其他标签页、扩展或恶意脚本仍可借 cookie 发起兑换；
  `HttpOnly` 只挡 JS 读取，不挡「已登录会话被操作」。
- cookie 被清空 / 换浏览器 / 隐私模式 → 旧 ticket 无法兑换，只能重新扫码；这是有意的 fail-closed。
- 共享机器上不同人共用同一浏览器配置文件时，`DEVICE_ID` 相同；防线退化为「ticket + 短 TTL +
  用户确认」，不能宣称「设备强绑定」。
- 因此 P0 不把 `DEVICE_ID` 当作身份，只当作「发起端绑定」；身份仍由确认端 admin 会话 + 显式
  确认 + 服务端 ticket 状态决定。

### 3.5 状态机（Mermaid）

```mermaid
stateDiagram-v2
  [*] --> PENDING: Web 创建 ticket（绑定 webDeviceId）
  PENDING --> ATTACHED: 确认端 scan（绑定 userId/deviceId/sid）
  PENDING --> CANCELLED: Web 取消 / 刷新
  PENDING --> EXPIRED: 扫描窗口到期 / 键 TTL
  ATTACHED --> APPROVED: 确认端 confirm(approve)（可要求 step-up）
  ATTACHED --> DENIED: 确认端 confirm(deny)
  ATTACHED --> CANCELLED: Web 取消
  ATTACHED --> EXPIRED: 扫描窗口到期 / 键 TTL
  APPROVED --> CONSUMING: Web exchange 抢占（Lua CAS + owner 租约）
  CONSUMING --> CONSUMED: 签发成功
  CONSUMING --> APPROVED: 签发失败回滚（同 owner、租约内）
  APPROVED --> CANCELLED: Web 取消（兑换前）
  APPROVED --> EXPIRED: 兑换窗口到期
  CONSUMED --> [*]
  DENIED --> [*]
  CANCELLED --> [*]
  EXPIRED --> [*]
```

**注意**：

- `APPROVED → CANCELLED` 只在 exchange 尚未抢占 `CONSUMING` 时允许；cancel 与 exchange 的 Lua
  竞争，先到者赢。若已 `CONSUMING`/`CONSUMED`，cancel 返回 40052。
- `EXPIRED` 的判定：`PENDING`/`ATTACHED` 看 `attachDeadline`，`APPROVED` 看 `claimDeadline`；
  键已不存在也按过期/无效处理。为了给 Web 明确提示，status 可以在「ticket 缺失但 device 索引
  指向它」或「deadline 已过」时返回 `EXPIRED`，否则返回通用 `QR_TICKET_INVALID`（40050），避免枚举。
- 确认端的 `DENIED` 是明确终态；Web 显示「已拒绝」，允许重新创建。

### 3.6 版本号与并发

- ticket JSON 里带 `version`（整数），每次成功迁移 +1。
- status / SSE 响应都带 `version`；客户端只接受更大的版本，丢弃旧事件（SSE 重连、轮询与 SSE
  并发时尤其重要）。
- 所有迁移 Lua 都返回 `OK:<version>` / `CONFLICT:<state>` / `EXPIRED` / `MISSING`，调用方据此映射
  错误码与 UI，不靠「先读后判断」。

## 4. 推荐协议

### 4.1 方案 A：Web ticket + 设备绑定轮询（P0，实施计划已选）

**流程**：

1. Web 调 `POST /auth/qr/ticket`，服务端生成高熵 ticket，存 `sha256(ticket)`，绑定
   `web.deviceId / web.clientType / web.origin`，返回 ticket 明文（只此一次）、`expiresAt`、
   `matchCode`、`pollAfterMs`。
2. Web 渲染二维码；每 1.5～2 秒 `POST /auth/qr/status`（body 带 ticket），直到终态。
3. 确认端 `scan`（自己的 AT）→ `confirm`（自己的 AT + step-up）。
4. Web 看到 `APPROVED` 后，`POST /auth/qr/exchange`（body 带 ticket + `DEVICE_ID` cookie），
   服务端 Lua 原子 `APPROVED → CONSUMING → CONSUMED`，调 `generateAuthTokens`（`clientContext`
   用票内 `web.clientType`），写 RT cookie，返回 AT + sessionKey。

**安全**：ticket 是兑换的凭据之一，但必须同时有 Web 的 `DEVICE_ID`（签名 HttpOnly cookie）与
Origin；ticket 泄露给第三方不足以换令牌。扫码端全程不接触 Web 令牌。

**复杂度**：低。跨实例天然成立（状态在 Redis，轮询打到任意实例）。**延迟**：1～2 秒级。
**适用**：P0 最小闭环；SSE 不可用时的兜底；**永远保留**。

### 4.2 方案 B：ticket + 一次性 exchange code + SSE（P1 可选，不是 P0）

**流程**：

1. 同 A 的创建与扫码/确认。
2. 确认成功时，服务端可生成**独立的** exchange code（高熵、一次性），Redis 只存 `sha256(code)`；
   通过 SSE 把 code 推给「绑定该 ticket 的 Web 设备」，SSE 事件里**不放 AT/RT**。
3. Web 收到 `qr:approved` 后，先展示「手机已确认：<掩码账号>」，要求用户点击「进入管理后台」；
   然后 `POST /auth/qr/exchange`（body 带 code + `DEVICE_ID` + 自定义头 + Origin）。
4. 服务端 Lua 原子消费 code（校验 `webDeviceId`、`state=APPROVED`、未过期），`generateAuthTokens`，
   写 RT cookie，返回 AT + sessionKey。
5. SSE 断线/丢消息时，Web 用 `POST /auth/qr/status` 轮询；如果 status 只返回 `APPROVED` 而
   code 丢了，允许用 `{ ticket }` + `DEVICE_ID` 走 A 的兑换路径（ticket 仍绑定设备，安全等价）；
   这样 SSE 是优化，不是单点。

**为什么它是 P1 而不是 P0**：

- 独立 exchange code 需要额外的投递通道与丢码恢复；实施计划已把它列为**开放决策 #6，P0 不做**
  （ticket + device cookie 绑定已经足够），避免把复杂度提前。
- SSE 依赖 R3 的跨实例事件总线（`auth-r3-multi-instance-observability-plan.md` 的 B1）；R3 未
  落地前**不要**用现有 `AppTechSseService`（进程内 `Map`）做跨实例投递，也不自建 Redis pub/sub。
- 如果未来要做，SSE 只推 `state / version / expiresAt / intentRef`，不推 AT/RT/sessionKey；
  重连后先调 `status` 对齐，再按版本丢弃旧事件。

**复杂度**：中。**延迟**：亚秒级。**适用**：R3 总线就绪后，作为纯延迟优化；不改变 P0 契约。

### 4.3 方案 C：Web 公钥 + 扫码端 proof（Discord 式，P2 可选）

**流程**：

1. Web 在浏览器内存生成临时密钥对（Web Crypto，私钥不可导出），创建 ticket 时把公钥/指纹写入
   ticket；二维码含 ticket + 公钥指纹（不含 bearer secret）。
2. 确认端扫码后，服务端给一个 challenge；确认端用自己的会话确认，并把「确认结果 + challenge」
   用 Web 公钥加密（或签名后加密）后提交。
3. Web 用私钥解密/验证，证明「二维码确实是这台 Web 生成的」；再用 ticket（+ device cookie）换令牌。

**安全**：QR 里没有 bearer secret，ticket 被截图/偷走也不能直接换令牌；Web 的私钥证明把 ticket
与本次浏览器进程绑定。**但它不防 QRLJacking**：攻击者把自己的公钥二维码发给受害者，受害者
确认后，攻击者仍能用私钥解密。**复杂度**：高（浏览器密钥生命周期、原生端加密、challenge 管理）。
**适用**：合规要求「二维码不得含任何 bearer 凭据」、或需要把「QR 调包」降到密码学级别时。P2 评估，
不作为 P0。

> 与 Discord 的差异：Discord 是「手机把 auth token 加密给桌面」；我们不应该让扫码端接触 Web 的
> RT。方案 C 里扫码端加密的是「确认结果/challenge」，令牌仍由服务端在 exchange 时签发。

### 4.4 方案对比与推荐

| 维度                    | A：ticket + 轮询（P0）                | B：ticket + exchange code + SSE（P1） | C：公钥 proof                    |
| ----------------------- | ------------------------------------- | ------------------------------------- | -------------------------------- |
| QR 是否含 bearer secret | 是（ticket 可换，但需 device cookie） | 是（ticket 不可直接换）               | 否（只有公开指纹）               |
| ticket 被截图           | 需同时有 Web device cookie 才能换     | 不能换；只能触发确认                  | 不能换；只能触发确认             |
| 防 QRLJacking           | 靠确认页信息 + 用户                   | 同 A                                  | 同 A；密码学不解决「用户误确认」 |
| 复杂度                  | 低                                    | 中                                    | 高                               |
| 延迟                    | 1～2 秒                               | 亚秒（SSE，依赖 R3 总线）             | 亚秒（SSE）                      |
| 跨实例                  | 天然                                  | 需 R3 事件总线；轮询兜底              | 同 B；状态仍要 Redis             |
| 离线/跨网               | 两端都要能到 API                      | 同 A                                  | 同 A                             |
| 浏览器要求              | 无特殊                                | EventSource（可降级轮询）             | Web Crypto + 密钥生命周期        |
| 结论                    | **P0（实施计划已选）**                | P1 可选（开放决策 #6）                | P2 评估                          |

**推荐 A 作为 P0**。理由：实施计划已选择「ticket + `DEVICE_ID` cookie + 轮询」，安全上
ticket 不能单独换令牌（还要设备 cookie + Origin），复杂度最低、跨实例天然成立；B 的
exchange code 增量有限，等 R3 总线与评审后再评估；C 的密码学收益不覆盖主要威胁（QRLJacking），
性价比低。

**关于「离线」**：三种方案都不是离线认证——二维码只是把 ticket 从 Web 传到确认端，
scan/confirm/exchange 都要打到 API。所谓「跨网」是指两端可以在不同 NAT/网段，只要都能访问 API；
不要求同一局域网。真正无网/弱网场景应走已有的本地会话或后续 passkey/本地生物识别，不在本期范围。

### 4.5 推荐时序（P0，Mermaid）

```mermaid
sequenceDiagram
  autonumber
  participant U as 用户
  participant W as Web（admin-web）
  participant A as Auth API
  participant R as Redis
  participant S as 确认端（admin-mobile；e2e 用 admin-web）

  U->>W: 打开登录页，切到「扫码登录」
  W->>A: POST /auth/qr/ticket（DEVICE_ID cookie + x-client-type + Origin）
  A->>R: SET NX ticketHash（PENDING / 180s 键 TTL / attachDeadline 120s / webDeviceId / matchCode）
  A-->>W: ticket 明文 + expiresAt + matchCode + qrPayload
  W->>U: 渲染二维码 + 短码 + 倒计时
  U->>S: 用已登录的管理端设备扫码
  S->>A: POST /auth/qr/scan（Bearer AT + ticket）
  A->>R: Lua CAS PENDING→ATTACHED（绑定 userId/deviceId/sid）
  A-->>S: 站点 / 浏览器 / 地点 / 时间 / 短码 / 当前账号
  S->>U: 确认页：对比信息 + 确认 / 拒绝
  U->>S: 确认（按策略 step-up）
  S->>A: POST /auth/qr/confirm（Bearer AT + step-up + decision=approve）
  A->>R: Lua CAS ATTACHED→APPROVED
  loop Web 轮询（1.5s 起，指数退避）
    W->>A: POST /auth/qr/status（ticket + DEVICE_ID）
    A-->>W: state + version + 掩码账号
  end
  W->>U: 显示「已确认：<掩码账号>」，要求点击「进入管理后台」
  U->>W: 点击
  W->>A: POST /auth/qr/exchange（ticket + DEVICE_ID + Origin + 自定义头）
  A->>R: Lua CAS APPROVED→CONSUMING→CONSUMED（owner 租约）
  A->>A: generateAuthTokens(..., 票内 web.clientType)
  A-->>W: AT + sessionKey + Set-Cookie RT_JTI（HttpOnly）
  W->>W: ExecuteCoreFnAfterAuth(accessToken, sessionKey)
```

**说明**：

- 扫码端正式是 `admin-mobile`；e2e / 内部 PoC 用第二个 `admin-web` 会话，由
  `AUTH_QR_ALLOW_WEB_CONFIRMER` 门住，生产恒关。`admin-desktop` 允许但通常无摄像头，只能粘贴 ticket。
- P0 没有 SSE / exchange code；Web 用 `status` 轮询，再走 exchange。SSE 是 P1 的 R3 优化。
- Web 在 `APPROVED` 后**不自动登录**，必须由用户点击确认账号；这是防「登录 CSRF / 账号混淆」的
  关键 UX。
- `generateAuthTokens` 的 `clientContext` 必须用票据里服务端写入的 `web.clientType`，不能固定
  `admin-web`；否则桌面端兑换会 40121。

### 4.6 失败恢复矩阵

| 失败点                        | 表现                            | 恢复                                                                                |
| ----------------------------- | ------------------------------- | ----------------------------------------------------------------------------------- |
| Web 轮询超时/网络断           | 停在 `PENDING`/`ATTACHED`       | 指数退避重试；恢复后先 `status` 对齐版本；不要新建 ticket。                         |
| SSE 断线                      | 收不到 `qr:approved`            | EventSource 自动重连；重连后立即 `status`；仍以 status 为准。                       |
| SSE 丢消息                    | Web 不知道已确认                | 轮询兜底；`status` 返回 `APPROVED` 后用 ticket + device 兑换（A 路径）。            |
| 确认端 scan 成功但响应丢失    | 确认端以为没扫上                | 重试 scan；同一 user/device/sid 幂等返回上下文。                                    |
| 确认端 confirm 成功但响应丢失 | 确认端以为没确认                | 重试 confirm；已 `APPROVED` 幂等返回；已 `CONSUMED` 返回冲突/已使用。               |
| 确认端会话被撤销              | confirm 401                     | 重新登录确认端；ticket 仍 `ATTACHED`，可重新 scan（同用户新会话需更新绑定？见下）。 |
| Web 刷新页面                  | 内存里的 ticket 丢失            | 旧 ticket 到期；创建新 ticket；不要从 `localStorage` 恢复 ticket。                  |
| exchange 响应丢失             | Web 没拿到 AT                   | 若 RT cookie 已设置，调 `/auth/refresh` 恢复；否则重新扫码。                        |
| Redis 短暂不可用              | 创建/状态/兑换 5xx              | fail-closed；不要回退到进程内状态；用户重试或改用密码/OTP。                         |
| 确认端与 Web 不同实例         | 状态在 Redis，scan/confirm 成功 | 只有 SSE 推送需要 pub/sub 桥；轮询天然跨实例。                                      |

**会话轮换的特殊情况**：确认端在 `ATTACHED` 后会话被轮换（refresh 导致 `sid` 变化），confirm 会因
`sid` 不匹配失败。这是有意的 fail-closed；用户重新扫码即可。不要把「同 userId 但新 session」
自动视为同一确认端，否则等于放宽了「确认时用户在场」的证明。

## 5. 威胁模型

### 5.1 资产、角色与信任边界

| 资产                        | 说明                                                                                         |
| --------------------------- | -------------------------------------------------------------------------------------------- |
| Web 的 AT / RT / sessionKey | 最高价值；拿到即可访问管理后台。                                                             |
| 确认端的 AT / RT            | 高价值；但它只用于「授权别人登录」，不应被复制给 Web。                                       |
| ticket / exchange code      | 中价值；ticket 可触发确认，只有叠加 Web `DEVICE_ID` + Origin 才能换令牌；code 是 P1 可选项。 |
| 用户身份 / 角色 / 审计      | 高价值；不能因扫码被绕过 旧账号隔离维度、MFA、CAP、设备策略。                                |

角色：

- **Web 发起者**：未登录或已登录的 admin-web/admin-desktop 浏览器。
- **确认端用户**：已登录的 admin 旧账号隔离维度 用户；可能是同一个人，也可能是被社交工程的人。
- **远程攻击者**：能建自己的 ticket、发钓鱼链接/二维码、猜/枚举 ticket。
- **本地攻击者**：能看屏幕、拍照、装扩展/恶意软件、控制确认端。
- **内部/基础设施攻击者**：能读 Redis/PG/日志（现有信任边界内）。

信任边界：

- 浏览器/手机是**不可信**的；服务端、Redis、PG 是**可信**的。
- 二维码是**不可信传输通道**：任何人可以拍照、转发、替换。
- 确认端的「已登录」只证明账号会话，不自动证明「用户本人在场」；在场证明要靠显式操作 +
  step-up +（可选）就近。
- **admin 旧账号隔离维度 与 app 旧账号隔离维度 是硬边界**；扫码不能成为跨 旧账号隔离维度 的旁路。

### 5.2 威胁表

| 威胁                       | 攻击路径                                                              | 影响                                                 | 主要缓解                                                                                             | 残余风险                                       |
| -------------------------- | --------------------------------------------------------------------- | ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| 二维码钓鱼 / QRLJacking    | 攻击者创建 ticket，把二维码发给受害者；受害者用已登录确认端扫码并确认 | 攻击者的浏览器登录为受害者                           | 确认页显示浏览器/设备/地点/时间；Web 显示确认账号并要求点击；短 TTL；step-up；用户教育；审计/通知    | 用户无视信息仍确认；无就近证明时无法密码学消除 |
| 二维码调包                 | 恶意扩展/脚本/XSS 把页面上的 QR 换成攻击者的                          | 受害者确认攻击者的 ticket，受害者的 Web 登录为攻击者 | CSP、无第三方脚本、SRI、`Referrer-Policy: no-referrer`、`Cache-Control: no-store`、二维码客户端生成  | 被完全控制的浏览器无法在服务端救               |
| ticket 被截图/偷走         | 攻击者拍照/截屏/读日志拿到 ticket                                     | 可能触发确认或骚扰；不能直接换 Web 令牌              | 短 TTL、一次性、device cookie 绑定、只存 hash、日志脱敏                                              | 攻击者若有 admin 账号可扫码确认，造成登录 CSRF |
| ticket 进 URL/Referer/日志 | 把 ticket 放 query/path；页面引用第三方资源；日志打印原文             | ticket 泄露到浏览器历史、代理、日志、分析平台        | 所有 QR API 用 POST body；不放 URL；`no-referrer`；日志只打 digest；Redis 存 hash                    | 二维码本身必然含 ticket；截图/拍照不可防       |
| 会话固定                   | 攻击者预先给受害者一个 session id/ticket，受害者登录后沿用            | 攻击者复用会话                                       | QR 登录一律新建 session；不把 ticket 当 session；不把预认证 id 带进 `generateAuthTokens`；登录后旋转 | 设备 cookie 被完全控制时仍有风险               |
| 登录 CSRF / 账号混淆       | 受害者浏览器显示攻击者的二维码，受害者确认后浏览器登录为攻击者        | 受害者在攻击者账号下操作，可能泄露数据               | Web 在 `APPROVED` 后显示账号并要求点击；与上次账号不同则强提示；允许取消；审计                       | 用户不看的提示无法强制                         |
| 跨账号确认                 | 确认端在 scan 后切换账号/设备/会话再 confirm                          | 以另一个账号授权                                     | scan 绑定 `userId/deviceId/sid`；confirm 全匹配；不匹配 40054；重新扫码                              | 同一人多个 admin 账号时需用户自己选对          |
| 误确认                     | 用户没看清就点确认                                                    | 攻击者登录                                           | 默认按钮是「拒绝」/确认需二次动作；显示关键信息；倒计时；可取消；高风险 step-up                      | 用户习惯性点击                                 |
| 重放                       | 重复使用 ticket（P1 还有 code）                                       | 重复登录/会话混淆                                    | Lua CAS；`CONSUMED` tombstone；重复返回冲突；审计                                                    | 无（一次性语义）                               |
| 并发确认                   | 两个确认端同时 confirm                                                | 双会话/状态错乱                                      | 单键 Lua CAS；只有第一个赢；第二个 409；版本号                                                       | 无                                             |
| 并发兑换                   | 两个请求同时 exchange                                                 | 双会话/双 RT                                         | Lua/GETDEL 单赢家；`auth_refresh_token` 唯一索引兜底；第二个冲突                                     | 第一个响应丢失时需 refresh/重扫                |
| 过期重用                   | TTL 到期后继续用                                                      | 延长窗口                                             | 绝对 TTL；Lua 校验 `expiresAt`；Redis TTL；过期返回明确终态                                          | 时钟/Redis 故障见 9.5                          |
| 枚举                       | 猜 ticket / 遍历状态                                                  | 发现有效 ticket、骚扰                                | 128-bit 熵；通用错误；限流；状态不泄露确认端身份；ticket 不进 URL                                    | 低                                             |
| DoS                        | 大量创建/轮询/SSE/确认尝试                                            | 资源耗尽、正常用户不可用                             | 单设备单 ticket；IP/设备/用户限流；SSE 连接上限；Redis TTL；CAP 可选                                 | 分布式肉鸡仍可能压垮；需边缘限流               |
| 跨实例竞态                 | confirm 落 A、Web SSE 落 B；或两实例同时 exchange                     | 状态不一致/重复                                      | 状态只在 Redis；Lua 原子；pub/sub 只做通知；轮询兜底；版本号                                         | pub/sub 丢消息时靠轮询                         |
| 确认端恶意/被控            | 木马自动确认、批量授权                                                | 账号被登录                                           | step-up；确认页信息；异常地点/设备告警；审计；会话撤销                                               | 被完全控制的确认端无法在服务端救               |
| 内部人读 Redis/日志        | 直接读 ticket/会话                                                    | 冒充                                                 | Redis 只存 hash；日志脱敏；最小权限；审计                                                            | 基础设施被攻破是现有信任边界问题               |

### 5.3 二维码钓鱼 / QRLJacking（重点）

OWASP 把 QRLJacking 定义为：攻击者先在真实服务上开一个 QR 登录会话，把二维码克隆到钓鱼页，
诱导受害者用目标 App 扫码；受害者的 App 确认的是**攻击者的会话**，于是攻击者拿到受害者账号。

**攻击时序**：

```mermaid
sequenceDiagram
  autonumber
  participant Att as 攻击者浏览器
  participant API as Auth API
  participant V as 受害者（已登录 admin 的手机/桌面）
  participant Web as 受害者的 Web 浏览器（可选）

  Att->>API: POST /auth/qr/ticket
  API-->>Att: 攻击者的 ticket + 二维码
  Att->>V: 把二维码发到钓鱼页/聊天/邮件
  V->>API: scan（受害者的 admin AT）
  API-->>V: 攻击者的浏览器 / 设备 / 地点 / 时间
  V->>API: confirm（误信「这是我自己在登录」）
  API-->>Att: qr:approved（P1，事件不含 code）
  Att->>API: exchange（攻击者的 DEVICE_ID）
  API-->>Att: 受害者账号的 admin-web AT/RT
  Note over Web: 受害者的 Web 可能根本没参与；<br/>受害者只是「用自己的账号批准了攻击者的浏览器」
```

**关键认知**：这不是「ticket 被偷」，而是「用户把确认给错了对象」。任何没有就近证明的 QR 登录
（Telegram、WhatsApp、Discord、Slack 的某些形态）都面临它；Discord 的支持页也明确警告不要扫
来路不明的二维码。

**我们的缓解组合**：

1. **确认页展示足够的信息**：站点名 + 域名、浏览器/OS/设备、IP 归属地（粗粒度）、时间、发起端
   类型（admin-web/admin-desktop）、当前确认账号。让用户能发现「这不是我的浏览器/地点」。
2. **Web 端二次确认**：`APPROVED` 后不自动登录；显示「手机已确认：<掩码账号>」，用户点击
   「进入管理后台」才 exchange。这样即使受害者误确认，受害者的 Web 也会看到「登录为攻击者账号」
   的提示（如果受害者的 Web 参与了）；对「受害者只是被钓鱼去确认」的场景，至少留下审计。
3. **短 TTL + 一次性**：二维码 120 秒、确认后 60 秒内兑换；截图/转发的价值随时间快速下降。
4. **step-up**：admin 旧账号隔离维度 高风险登录（异地、新设备、策略要求）在确认端要求 TOTP/passkey/口令；
   攻击者要骗受害者完成一次「为攻击者浏览器的登录」的 step-up，难度显著提高。
5. **通知与审计**：登录成功给用户发安全通知（新设备/地点）；`sys_log_auth` 记录 `qrcode` 类型、
   Web 设备、确认端类型、时间；异常可追溯。
6. **用户教育**：登录页与确认页明确写「只扫描你自己刚在浏览器上生成的二维码；不要扫描别人发来的
   二维码」；提供「不是我，拒绝」。
7. **可选 match code**：Web 与手机显示同一短码，用户比对后确认。它能对抗「盲转发/截图」，但
   不能对抗能实时读取自己 Web 页面的攻击者；作为 UX 辅助，不作为唯一防线。
8. **P2 方向**：passkey/WebAuthn hybrid（就近 + 一次性签名）或原生 App 的 BLE 就近；这是唯一
   能把「远程 QR 钓鱼」降到密码学级别的路线，但需要平台/端支持。

**残余风险**：只要确认端没有「就近」证明，一个被充分话术欺骗的用户仍然可以批准攻击者的浏览器。
这不是实现 bug，是 QR 登录的模型上限；文档必须如实说明，不能用「一次性/短 TTL」宣称已解决钓鱼。

### 5.4 票据调包 / 劫持 / 截图

| 攻击              | 细节                                                           | 缓解                                                                                                                      |
| ----------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| 页面 QR 被替换    | 恶意扩展、XSS、被篡改的前端资源把 canvas/img 换成攻击者 ticket | CSP（禁止第三方脚本/内联）、SRI、二维码在客户端用 ticket 生成、`no-store`、`no-referrer`、登录页最小依赖；桌面壳 CSP 待补 |
| QR 图片被替换     | 中间人/代理替换图片响应                                        | 二维码不走图片 URL（客户端渲染）；若必须走图片，用 POST + 短时签名 URL，禁止缓存                                          |
| 截图/拍照         | 旁人拍下屏幕，短窗口内自己扫                                   | 短 TTL、一次性、scan 后隐藏 QR、倒计时、确认页显示浏览器信息；无法完全防                                                  |
| 日志/分析泄露     | ticket 进 URL、Referer、前端埋点、服务端日志                   | ticket 只走 POST body；`Referrer-Policy: no-referrer`；埋点禁采 ticket；日志 `digestLogIdentifier`；Redis 存 hash         |
| 小程序 scene 泄露 | 小程序码的 scene 可能被平台/分析记录                           | 若未来用小程序码，scene 只放短 ticket；短 TTL + 一次性；不放大程序码长期有效造成误解                                      |

### 5.5 会话固定 / 登录 CSRF / 跨账号

- **会话固定**：QR 登录不沿用任何预认证 session id。`generateAuthTokens` 每次新建 `sid`、
  新 RT 行、新 `authSessionKey`；ticket 只是「登录请求的引用」，不是会话。登录成功后旧的匿名状态
  不升级，直接丢弃。
- **登录 CSRF**：攻击者的 QR 出现在受害者的浏览器上（换图/钓鱼页），受害者确认后，受害者的浏览器
  登录为攻击者。缓解：Web 在 `APPROVED` 后显示账号并要求点击；账号与上次不同则强提示；允许
  「不是我」取消；成功后给安全通知。服务端无法区分「用户想登录这个账号」和「用户被诱导」，
  所以 UX 是防线的一部分。
- **跨账号确认**：scan 绑定 `userId + deviceId + sid`；confirm 必须完全匹配。用户在确认页
  切换账号、App 重新登录导致 `sid` 变化，都返回 `QR_TICKET_SCANNER_MISMATCH`，要求重新扫码。
  P0 不做「在确认页选择账号」；确认页只显示当前账号。
- **已登录 Web 换号**：如果 Web 已有 admin 会话，扫码确认的是另一个账号，exchange 时
  `generateAuthTokens` 会按 `auth_client_policy.onNewLogin`（reject/replace/allow）处理；返回
  40109 时要给明确提示（「该设备已有会话，请先退出或按策略替换」），不要静默顶号。

### 5.6 重放 / 并发 / 过期重用

- **ticket 重放**：`CONSUMED` tombstone + Lua 状态校验；重复 scan/confirm/exchange 返回冲突，
  不产生第二个会话。
- **重复兑换**：Lua 单赢家；第二个请求返回 `QR_TICKET_STATE_CONFLICT`（40052）；记录审计
  `login_intent_reuse`。不撤销第一个会话（避免攻击者用偷来的 ticket 把正常用户踢下线），
  但异常时告警。
- **并发 confirm**：单键 CAS；第一个 `ATTACHED → APPROVED` 赢；第二个返回 `QR_TICKET_STATE_CONFLICT`。
- **并发 exchange**：单键 Lua + `auth_refresh_token` 唯一索引（`user_id, device_id, client_type`
  的现役行唯一）兜底；第二个要么冲突，要么被策略拒绝。
- **过期重用**：Lua 在迁移前检查 `expiresAt`；过期返回 `EXPIRED`，不写新状态；Redis TTL 是第二道。
- **确认后取消**：`APPROVED` 且未 exchange 时允许 Web cancel；cancel 与 exchange 竞争，Lua 先到者赢。

### 5.7 枚举 / DoS / 跨实例竞态

- **枚举**：ticket 用 128-bit 随机（base64url 约 22 字符），不可猜；status 对未知/过期/已消费
  返回通用错误，只有持有匹配 `DEVICE_ID` 的 Web 才能看到 `EXPIRED`/`CONSUMED` 细分；确认端
  看不到其它 ticket 的确认者身份。
- **DoS**：创建/轮询/SSE/确认/兑换分别限流（见 8.10）；单设备单活跃 ticket；SSE 每设备连接上限；
  Redis 每个键都有 TTL；禁止把 ticket 存进无界 List/Set。
- **跨实例竞态**：所有状态迁移在 Redis 单键 Lua 内完成；SSE/通知只是旁路。确认端与 Web 落在不同
  实例不影响 scan/confirm/exchange；只影响「推送能否到达」，用轮询兜底。

### 5.8 残余风险（必须如实写进评审结论）

1. **没有就近证明**：无法密码学区分「用户在自己的手机前确认」和「用户被远程诱导确认」。缓解是
   信息展示 + step-up + 短 TTL + 通知，不是消除。
2. **确认端被完全控制**：木马可以等用户解锁后自动确认；step-up 也只能提高成本。
3. **Web 浏览器被完全控制**：XSS/恶意扩展可以在 exchange 后读走内存 AT；HttpOnly RT 能防 RT
   被 JS 读，但不能防「已登录会话被操作」。CSP、最小依赖、短会话是现有边界。
4. **Redis/PG 被攻破**：现有会话模型同样受影响；QR 不引入新的长期密钥，但 ticket 状态可被篡改。
5. **用户习惯**：再好的确认页也可能被无视；安全通知与审计是事后补救。

## 6. 确认端 UX

### 6.1 确认端形态与能力

| 形态                             | 扫码方式                                             | 确认方式                                       | 现状/改动                                                                      |
| -------------------------------- | ---------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------ |
| `admin-desktop`                  | 摄像头（Electron `getUserMedia`）或同机粘贴 ticket   | 桌面确认页 + 显式按钮；可要求系统生物识别/口令 | P1 可选；需加 `media` 权限与 QR 解码；`security.ts` 当前只放行 `notifications` |
| 第二个 `admin-web`（另一台电脑） | 浏览器摄像头 + QR 解码（`BarcodeDetector` 或 JS 库） | 页面确认 + step-up                             | 仅 e2e / 内部 PoC（env 门住）；生产不暴露                                      |
| `admin-mobile`（已拍板）         | 原生相机/扫码插件                                    | 原生确认页 + 生物识别/step-up                  | 正式确认端；需新 clientType、登录入口、策略/CHECK/种子/测试（见 7.8）          |
| 当前 `miniapp` app-user          | `wx.scanCode` 可用                                   | 不应提供 admin 确认入口                        | **明确不支持**；页面如被扫到，提示「当前账号不能确认管理端登录」               |

### 6.2 确认页必须展示的信息

按重要性排序：

1. **站点身份**：产品名 + 完整域名（例如 `admin.example.com`），不是只写「Walnut Admin」；
   防止用户把钓鱼站当成正式站。
2. **动作**：「正在登录管理后台」/「授权这台浏览器登录」，一句话说清后果。
3. **发起端浏览器/设备**：`Chrome 142 · macOS` / `Edge · Windows 11` / `Walnut Admin 桌面端 ·
   Windows`；由服务端从 UA/客户端声明生成，客户端不可篡改展示值。
4. **地点**：IP 归属地到城市/省级即可；不要展示精确坐标。与确认端当前地点差异大时给风险提示。
5. **时间**：发起时间 + 剩余有效期；用服务端 `expiresAt` 倒计时，不用本地创建时间推算。
6. **当前确认账号**：头像/首字母 + 掩码姓名 + 用户名后缀；让用户确认「我要用这个账号授权」。
7. **风险提示**（按需）：新设备、异地、近期有失败登录、策略要求 step-up。
8. **操作**：主按钮「确认登录」，次按钮「不是我，拒绝」；确认可用长按/二次点击，降低误触。
9. **安全提示**：「只确认你自己刚在浏览器上发起的登录；不要扫描别人发来的二维码」。
10. **可选 match code**：Web 与手机显示同一 4～6 位短码，用户比对；不作为唯一防线。

**不要展示**：Web 的 AT/RT/sessionKey、Web 的完整 IP、确认端的 RT、其它用户的任何信息。

### 6.3 确认 / 拒绝 / 超时 / 过期

| 事件           | 确认端                                               | Web                                                                             |
| -------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------- |
| scan 成功      | 显示上下文 + 确认/拒绝 + 倒计时                      | `ATTACHED`：显示「已扫描：<掩码账号> · <设备>」，提示「请在手机上确认」，可取消 |
| confirm 成功   | 「已确认，请回到浏览器完成登录」；可显示「完成」按钮 | `APPROVED`：显示「手机已确认：<掩码账号>」，用户点击「进入管理后台」才 exchange |
| deny           | 「已拒绝；浏览器不会登录」                           | `DENIED`：「登录已取消」，可重新扫码/改用密码                                   |
| 超时           | 「二维码已过期，请在浏览器刷新」                     | `EXPIRED`：「二维码已过期」+ 刷新按钮                                           |
| 已被其它设备扫 | 「该二维码已被其它设备扫描」；不显示对方身份         | `ATTACHED` 但确认端不是当前设备；Web 只显示「已被扫描」，可取消重来             |
| 已确认/已使用  | 「该二维码已使用；如非本人操作请检查登录记录」       | `CONSUMED`：提示重新发起；不自动重试                                            |
| 账号/会话变化  | `QR_TICKET_SCANNER_MISMATCH`：请重新扫码             | 仍 `ATTACHED`；Web 可取消/刷新                                                  |
| step-up 失败   | 显示失败原因与剩余次数；可重试                       | 仍 `ATTACHED`；不要假装 `APPROVED`                                              |

### 6.4 Web 端状态与文案

| 状态        | 主文案                       | 辅助                                                                  | 操作                          |
| ----------- | ---------------------------- | --------------------------------------------------------------------- | ----------------------------- |
| `PENDING`   | 请使用已登录的管理端设备扫码 | 「仅支持 admin-web / admin-desktop 的管理员会话；小程序账号不能确认」 | 刷新二维码 / 改用密码或验证码 |
| `ATTACHED`  | 已扫描：<掩码账号>           | `<设备> · <时间>`；「请在手机上确认」                                 | 取消登录                      |
| `APPROVED`  | 手机已确认：<掩码账号>       | 「确认是你要登录的账号？」                                            | 进入管理后台 / 不是我         |
| `DENIED`    | 登录已取消                   | 「确认端拒绝了本次登录」                                              | 重新扫码 / 改用密码           |
| `EXPIRED`   | 二维码已过期                 | 「请刷新后重新扫码」                                                  | 刷新                          |
| `CANCELLED` | 已取消                       | —                                                                     | 重新扫码                      |
| 错误        | 登录未完成                   | 通用错误码 + 重试；不泄露 ticket 状态                                 | 重试 / 改用密码               |

**账号切换提示**：如果 `APPROVED` 的账号与当前 Web 上次登录账号不同，显示「将切换为 <账号>，
是否继续？」；不要静默换号。

### 6.5 桌面端与手机端的差异

- **桌面壳 loopback**：页面 origin 是 `http://127.0.0.1:<port>`；`/api` 反代会把 `admin-web` 纠正为
  `admin-desktop`，并剥掉 `Set-Cookie` 的 `Domain`，让 RT cookie 成为 loopback host-only。
  因此桌面端扫码登录的 exchange 必须允许 `admin-desktop`，签发的是 `admin-desktop` 会话；二维码
  内容不能使用 loopback URL（手机访问不到），只能用公网站点/ticket。
- **桌面作为确认端**：需要摄像头权限（`media`）与 QR 解码；没有摄像头时用「同机复制/粘贴 ticket」
  或深链打开确认页。桌面确认端是 P1 可选，不是 P0 的正式路径。
- **手机浏览器 admin-web**：需要 HTTPS（`getUserMedia` 安全上下文）；iOS Safari 的
  `BarcodeDetector` 支持有限，准备 JS 解码库兜底；失败时允许复制/粘贴 ticket（短码只做比对）。
- **小程序**：`wx.scanCode` 只能由用户点击触发；当前 app-user 不能确认 admin-web。2026-12-12
  新方向已否定「admin 小程序扫码」；不要为它预留入口。

### 6.6 可访问性与误操作防护

- 确认按钮与拒绝按钮视觉区分明显；默认焦点不要落在「确认」上，避免回车误确认。
- 倒计时用文字 + 进度条，不只靠颜色；屏幕阅读器可读。
- 确认页信息用语义化标题/列表；不要用图片代替文字。
- 高风险操作可要求长按 2 秒或二次确认；step-up 失败给明确剩余次数。
- 所有错误都可返回「改用密码/验证码」，不要让用户卡死在二维码。

## 7. 与 Walnut 现状的接缝

> 只做调研，不实现。下面标出「可复用」「要新增」「不要动」。

### 7.1 可复用原语

| 原语                  | 位置                                                                                 | 复用方式                                                                                                                                                                                   | 注意                                                                                                     |
| --------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| 端上下文解析 / 白名单 | `apps/server/libs/auth/src/modules/client/client-context.ts`                         | `resolveClientContext`、`assertEndpointClientAllowed`                                                                                                                                      | Web 端点只允许 `admin-web`/`admin-desktop`；确认端点同样只允许 admin 旧账号隔离维度 端                   |
| 令牌签发              | `apps/server/libs/auth/src/modules/shared/shared.service.ts` 的 `generateAuthTokens` | exchange 成功后调用；传入 Web 的 `deviceId`、`em`、`clientContext`                                                                                                                         | 它会做 旧账号隔离维度 闸、端策略、maxSessions、RT 行、设备绑定、审计；不要绕过                           |
| RT cookie             | `apps/server/libs/auth/src/modules/cookie/cookie.service.ts` 的 `setRTJtiCookie`     | exchange 响应写 HttpOnly cookie                                                                                                                                                            | 浏览器不返回 jti；`shouldExposeRefreshTokenInBody` 已按 RT 行 clientType 判定                            |
| 会话存储              | `apps/server/libs/auth/src/modules/session/session.service.ts`                       | 复用 `AUTH:SESSIONS`、绝对 TTL、撤销                                                                                                                                                       | 不要为扫码另建会话表                                                                                     |
| Redis 缓存            | `apps/server/libs/cache/src/cache.service.ts`                                        | `setIfAbsent`（SET NX）、`take`（GETDEL）、`deleteIfValue`（Lua CAS）、`incr`、`redis.eval`                                                                                                | QR 建议用独立 key + 原生 JSON，避免通用缓存信封双层编码；至少复用其连接/前缀                             |
| 分布式锁              | `apps/server/libs/lock/src/lock.port.ts`                                             | 需要跨请求临界区时用 `runWithLock`                                                                                                                                                         | QR 状态迁移优先用 Redis Lua 单键原子，不要用锁包住多步                                                   |
| 认证审计              | `apps/server/libs/auth/src/modules/audit/auth-audit.service.ts`                      | 新增 QR 事件类型并 `emit`                                                                                                                                                                  | 只记 id/枚举，不记 token/ticket 原文                                                                     |
| 登录日志              | `apps/server/libs/system/src/logs/auth/entity/log-auth.entity.ts`                    | exchange 成功/失败写 `sys_log_auth`，`type='qrcode'`                                                                                                                                       | CHECK 已含 `qrcode`；`clientType` 用票内 `web.clientType`、`旧账号隔离维度=admin`、`deviceId=Web device` |
| Origin/CSRF           | `apps/server/apps/api/src/modules/auth/auth-request-origin.guard.ts`                 | exchange / ticket 挂 `AuthRequestOriginGuard`                                                                                                                                              | 桌面 loopback 的 `x-walnut-loopback-origin` 已兼容                                                       |
| SSE                   | `apps/server/libs/sse/src/sse.service.ts`                                            | P0 不用；P1 只复用 R3 事件总线推送 state/version/intentRef                                                                                                                                 | 进程内 `Map` 不能跨实例；不要自建第二套总线（见 9）                                                      |
| 设备守卫              | `apps/server/libs/guards/src/guards/device.guard.ts`                                 | ticket/status/exchange 要求 `DEVICE_ID`                                                                                                                                                    | 设备 cookie 是 `d1_` 签名 HttpOnly 值；原生端 `x-device-id`                                              |
| 签名守卫 / signKey    | `旧 MiniAppSignService（Round7 已删除）`（工作区）                                   | 确认端按 `auth_client_policy.require_sign` 走现有 SignGuard；`signKey` 是 per-session HMAC 密钥，扫码端沿用自己会话的 key；exchange 是登录端点，按 OAuth/OTP 边界 SignFree，不新发 signKey | 不要为 QR 单独放宽签名策略；不要把 Web 的 sessionKey/signKey 传给扫码端                                  |
| 端策略                | `apps/server/libs/auth/src/modules/client/client-policy.service.ts`                  | `maxSessions`、`onNewLogin`、`requireMfa/Cap/Sign` 照常生效                                                                                                                                | 扫码不是绕过 MFA/CAP 的旁路                                                                              |
| 管理端 QR 开关        | `apps/server/libs/const/src/app/cache.ts` 的 `APP_AUTH_QR`（`app.auth.qrcode`）      | 控制登录页 tab 显隐                                                                                                                                                                        | 默认 0；打开前必须替换占位 `QR.vue`                                                                      |
| 管理端 QR 占位        | `apps/admin/src/views/auth/src/common/QR.vue`                                        | 直接替换                                                                                                                                                                                   | 当前 `getUrl()` 指向百度，不可上线                                                                       |
| 管理端登录页          | `apps/admin/src/views/auth/src/index.vue`                                            | QR tab 已存在（`getQrcodeEnabled`）                                                                                                                                                        | 新组件接入 `ExecuteCoreFnAfterAuth`                                                                      |
| 桌面 loopback         | `apps/desktop/src/main/loopback.ts`                                                  | 静态 dist + `/api` 反代 + 剥 Domain + 注入 `admin-desktop`                                                                                                                                 | 二维码内容不要用 loopback URL                                                                            |
| 微信 API 客户端       | `apps/server/libs/auth/src/modules/wechat/wechat-api.service.ts`（工作区）           | P1 若做小程序码，可扩 `getUnlimitedQRCode`                                                                                                                                                 | 当前只有 `code2Session` / `stable_token` / `getPhoneNumber`；没有 `getUnlimitedQRCode`                   |
| 日志脱敏              | `apps/server/libs/utils/src/mask.ts` 的 `digestLogIdentifier`                        | ticket/exchange code 只打长度 + sha256 前缀                                                                                                                                                | 不要打印原文                                                                                             |

### 7.2 需要新增

| 层     | 新增项                                                                             | 说明                                                                                              |
| ------ | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| 契约   | `AuthRoutes.QR_TICKET/STATUS/SCAN/CONFIRM/CANCEL/EXCHANGE`（`QR_EVENTS` P1）       | 全部用 POST body 传 ticket，避免进 URL；SSE 用 GET 但只按设备订阅                                 |
| 契约   | `WalnutAdminSseEvents.QR = 'qr:state'`（P1，复用 R3 总线）                         | 事件只含 state/version/intentRef，不含 AT/RT、ticket、code                                        |
| 契约   | 错误码 `40050–40066`（需 contract 评审）                                           | `QR_TICKET_*` / `QR_EXCHANGE_*` / `DEVICE_*`；复用 40109/40119/40121/40122/40137/42901/50301      |
| 服务端 | `libs/auth/src/modules/login-intent/`：ticket service、rate service、audit、module | 状态机、Lua、限流、审计；QR controller 放 `apps/api/.../auth/modules/qr/`，不要塞进 `wechat` 模块 |
| 服务端 | `AUTH:INTENT:*` Redis key 常量                                                     | 加进 `apps/server/libs/const/src/app/cache.ts`；键形 `AUTH:INTENT:{<idHash>}:*`                   |
| 服务端 | `AuthAuditService` 新事件类型                                                      | `login_intent_create/attach/approve/deny/consume/cancel/expire/reuse`                             |
| 管理端 | `api/auth/qr.ts`、重写 `QR.vue`、确认页/扫码页、状态轮询/SSE、i18n                 | 复用 `WQRCode`；登录成功后 `ExecuteCoreFnAfterAuth`                                               |
| 桌面端 | 确认页/扫码页、摄像头权限、粘贴 ticket/深链                                        | 需改 `apps/desktop/src/main/security.ts` 的权限白名单；P1 可先同机粘贴 ticket                     |
| 移动端 | **`admin-mobile` 已拍板**：clientType + 登录入口 + native 签名 + 相机/扫码插件     | 当前 `apps/mobile-app` 只有骨架；不能复用 `mobile-app` 的 app 旧账号隔离维度                      |
| 小程序 | **本期不做**                                                                       | 当前 `miniapp` 只服务 app-user；不扫 admin-web                                                    |
| 数据   | P0 不建表；P1 可选 `auth_qr_ticket` 审计表                                         | `sys_log_auth` 已够登录审计；建表要有明确合规/排障理由                                            |
| 测试   | 状态机单测、Lua 并发测试、HTTP API 测试、E2E 扫码闭环、旧账号隔离维度 拒绝测试     | 至少覆盖：跨 旧账号隔离维度、跨设备、重放、并发、过期、确认端换号                                 |

### 7.3 旧账号隔离维度 / clientType / `generateAuthTokens` 的硬约束

- **不要新增 `clientType` 来表示「扫码登录」**。登录方式是 `sys_log_auth.type='qrcode'`，不是端。
  新增 clientType 会牵动 `ClientType` 契约、旧账号隔离维度 映射、`auth_client_policy` 种子、
  `auth_refresh_token` / `sys_log_auth` 的 CHECK、会话唯一索引与大量测试。
- **不要复用 `admin-desktop` 给手机 APP**。桌面与手机的操作系统、权限、CAP/Sign 策略可能不同；
  如果 product 需要手机管理员，新增 `admin-mobile` 并在策略/审计上区分，而不是借一个桌面端类型。
- **Web 端点只允许 `admin-web` / `admin-desktop`**。ticket/status/exchange 用
  `resolveClientContext` + `assertEndpointClientAllowed`；桌面 loopback 已把 `admin-web` 纠正为
  `admin-desktop`，所以桌面端自然会走对分支。
- **确认端点只允许 admin 旧账号隔离维度 的端**：正式集合是 `[admin-mobile, admin-desktop]`；`admin-web`
  只在 e2e/本地由 `AUTH_QR_ALLOW_WEB_CONFIRMER` 临时加入，生产恒关。不要允许
  `miniapp` / `mobile-app`。
- **旧账号隔离维度 闸必须显式断言，不能只靠 `旧准入强制开关`**。即使 `旧准入强制开关=false`，
  scan/confirm 也必须显式检查 `用户旧隔离列 === 'admin'` 且确认端 clientType 在集合内；跨 旧账号隔离维度
  返回 40121（语义等价）。不要用 40137 表达 ticket 无效；40137 留给 App 登录计划的
  跨 旧账号隔离维度 身份冲突。
- **exchange 的 `clientType` 以 ticket 里服务端写入的 `web.clientType` 为准。** 创建时
  `resolveClientContext` 解析并存进 ticket；exchange 时再解析一次请求声明只做一致性校验，不一致
  返回 40121/40056。`generateAuthTokens` 用 ticket 里的值写 `ct`、旧账号隔离维度、RT 行与策略——否则客户端
  改一个 `x-client-type` 就能把 admin-web 会话伪装成 admin-desktop（或反之）。不要固定写
  `admin-web`，否则桌面端会 40121。
- **旧账号隔离维度 闸不可绕过**。如果确认端用户是 app 旧账号隔离维度，`generateAuthTokens` 会 40121；这是设计，
  不是 bug。错误响应要提示「当前账号不能登录管理后台」，不要提示「请重试」。
- **`shouldExposeRefreshTokenInBody` 对浏览器返回 false**；exchange 响应不要手写 `refreshToken`
  字段，避免绕过该判定。

### 7.4 deviceId / cookie / 桌面 loopback

- `DEVICE_ID` 是服务端签发的 `d1_` + 随机串，浏览器走**签名 HttpOnly cookie**，原生端走
  `x-device-id`；它不是「浏览器指纹」，不要用 `X-Fingerprint` 替代（OAuth SSE 已踩过这个坑）。
- `DeviceGuard` 在登录端点之前；ticket/status/exchange 必须过 DeviceGuard，否则无法绑定 Web 设备。
- 桌面 loopback 的 `stripCookieDomain` 把 RT cookie 变成 `127.0.0.1` host-only；`/api` 反代把
  `x-client-type` 纠正为 `admin-desktop`；`applyLoopbackOriginSignal` 只为「Origin 恰为 loopback
  页面」的请求注入信任头，后端 `AuthRequestOriginGuard` 只认这个信号。扫码 exchange 沿用这套，
  不需要为桌面另开 CSRF 例外。
- 桌面端的二维码内容不要用 `http://127.0.0.1:<port>`：手机扫不到；二维码只放 ticket 或公网站点
  的确认 URL。桌面端自己的 exchange 仍然走 loopback 的 `/api`，由壳转发到公网 API。

### 7.5 SSE / socket / 多实例现状

- `AppTechSseService` 的订阅表是**进程内 `Map`**；`apps/server/libs/const/src/app/event.ts` 明确写
  「跨实例广播不在本仓当前部署口径内（单实例），因此不引入 Redis pub/sub」。
- `SocketGateway` 是**登录后**的实时通道：握手要求 Bearer AT + `DEVICE_ID` + fingerprint，并校验
  会话/设备/授权版本；未登录的 Web 不能用来接收扫码结果。不要为扫码开一个 pre-auth socket。
- 因此：
  - **P0**：轮询足够；SSE 不启动。
  - **P1**：SSE 只复用 **R3 事件总线**（`auth-r3-multi-instance-observability-plan.md` 的 B1）；
    总线是 at-most-once，必须配合「连接时先 status 对齐 + 轮询兜底」。
- SSE 只推 state/version/intentRef；不推 AT/RT、不推 ticket/code。EventSource 断线自动重连，
  重连后先 `status`。

### 7.6 小程序码 vs 普通二维码（历史备查，已被新方向否定）

> 2026-12-12 所有者裁决：小程序 app-user **不扫 admin-web**，也没有「admin 小程序」这个方向。
> 本节只保留为「当时为什么不做」的证据，不再作为实施路径。

| 方式                                        | 体验                               | 依赖                                              | 当时的适用判断                    |
| ------------------------------------------- | ---------------------------------- | ------------------------------------------------- | --------------------------------- |
| 普通二维码 + App 内 `wx.scanCode`           | 用户先打开小程序，再点扫一扫       | 无微信 API；小程序需有扫码入口                    | 不采用（app 旧账号隔离维度）      |
| 小程序码 `getUnlimitedQRCode(scene=ticket)` | 微信「扫一扫」直接打开小程序确认页 | 微信 `access_token`、已发布 page、scene ≤ 32 字符 | 不采用（需 admin 小程序账号体系） |
| URL Link / URL Scheme                       | 扫码打开小程序/网页                | 微信申请与限额；可能被拦截                        | 不作为主路径                      |

【官方】`getUnlimitedQRCode` 的 `scene` 最多 32 个可见字符，支持数字/大小写英文与部分符号；
不支持 `%`；`page` 不能以 `/` 开头、不能带参数；`check_path` 默认要求 page 已发布；码本身永久有效，
**真正控制登录有效期的是我们放在 scene 里的 ticket 的 Redis TTL**。

本仓现状（工作区并行批次）：`wechat-api.service.ts` 已有 `code2Session` / `stable_token` /
`getPhoneNumber`，**没有** `getUnlimitedQRCode`；`apps/miniapp` 里也没有 `wx.scanCode` 的业务调用
（只有类型定义）。如果未来方向变化（当前已否定），才需要：扩 WeChat API 客户端、小程序确认页、
admin 旧账号隔离维度 的 clientType 与登录入口，且不能复用当前 app-user 的微信登录链路。

**结论**：不做。不要把范围拖进微信开放平台配置、审核、token 缓存与 admin 小程序账号体系；
当前正式确认端是 `admin-mobile`（原生 App），不是小程序。

### 7.7 契约、错误码、审计的落点

- `packages/platform-any/contract/src/routes.ts`：新增 `QR_TICKET` / `QR_STATUS` / `QR_SCAN` /
  `QR_CONFIRM` / `QR_CANCEL` / `QR_EXCHANGE`（`QR_EVENTS` 为 P1）。**不要把 ticket 放 path/query**。
- `packages/platform-any/contract/src/sse.ts`：P1 才新增 QR 事件常量；payload 类型单独定义，不要复用
  `IWalnutAdminSseOAuthPayload`（那个含 `accessToken`）。
- `packages/platform-any/contract/src/response-code.ts`：新增 `40050–40066`（编号需 contract 评审）；
  复用 40109（现役会话）、40119（step-up）、40121（旧账号隔离维度）、40122（clientType）、42901（限流）、
  50301（开关关闭）。**40137 保留给跨 旧账号隔离维度 身份冲突**。
- `packages/platform-any/contract/src/audit.ts`：`QR: 'qrcode'` 已存在，直接用；不要新增
  `wechatQr` 之类的类型。
- `sys_log_auth`：exchange 成功/失败各写一条，`type='qrcode'`，`success`、`msg`、`ip`、
  `location`、`os`、`browser`、`device_id`、`client_type`、`旧账号隔离维度` 按 Web 请求填；确认端信息放
  `msg`/`AuthAudit` meta，不要塞进 `identifier`（那是登录标识，不是设备）。
- `AuthAuditService`：新增 `login_intent_*` 事件；事件只带 id/枚举/摘要，不带 ticket/code 原文。

### 7.8 `admin-mobile` 的前置成本（已拍板，不是可选项）

`admin-mobile` 不是一个 `ClientType` 常量就能上线；以下每一处缺一不可：

| 面             | 成本 / 落点                                                                                                                                                                                                                              | 漏了会怎样                                             |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| contract       | `ClientType.ADMIN_MOBILE = 'admin-mobile'`、`ClientTypeList`、`CLIENT_TYPE_旧隔离_MAP` 映射 admin；`BROWSER_CLIENT_TYPES` **不**含它（原生端 RT 走 body）                                                                                | 端不被识别；RT body/cookie 判定错                      |
| 旧账号隔离维度 | `按端反推旧隔离维度的函数` 返回 admin；`createDefaultClientPolicy` 给新端合理默认，不能落到 `?? Default旧账号隔离体系`                                                                                                                   | 新端被当 app 旧账号隔离维度 或策略为空                 |
| DB CHECK       | `auth_refresh_token.ck_rt_client_type`、`sys_log_auth.ck_log_auth_client_type`、`auth_client_policy.ck_client_policy_client_type` + 初始策略行                                                                                           | 登录/刷新/审计写库直接 CHECK 失败                      |
| maintenance    | 迁移按 `DROP CONSTRAINT` + `ADD CONSTRAINT`（大表低峰，必要时 `NOT VALID` + `VALIDATE`）；seed / openapi / api-types 同步                                                                                                                | 迁移锁表或生成物漂移                                   |
| parity         | refresh / mfa / socket 的端一致性校验与白名单；`requireDevice=true`、`requireSign=true`、`requireCap=false`、`maxSessions=3`、`onNewLogin=replace`（`same_client`）                                                                      | 刷新被拒、MFA 登不上、Socket 握手失败                  |
| sign guard     | `sign.guard.ts` 的 native 分支当前把 `x-sign-mode` 硬编码为 `miniapp`、签名原文固定 `MINIAPP_SIGN_UA`、依赖 `MiniAppSignService`；要参数化为 `x-sign-mode: native`（`miniapp` 作别名）、按 clientType 选 UA、抽通用 per-session 签名服务 | App 全站 40112/40113；或为省事开 `SignFree` 把防线拆掉 |
| 登录入口       | OTP / OPAQUE / MFA 三处端允许集加 `admin-mobile`（登录端点是 `@Public`）；三处共享同一份常量                                                                                                                                             | App 登不上；或入口散落成第三处白名单                   |
| 发布           | 相机/相册扫码插件、Android 签名、深链 intent-filter、隐私合规、真机矩阵                                                                                                                                                                  | 无法上架 / 扫码不可用                                  |

成本判断：M0a（数据面）/ M0b（登录入口 + native 签名）相对低；M1（登录）/ M2（扫码确认）/
M3（摄像头与发布）是主要工作量。**在这些完成前，`app.auth.qrcode` 保持 0，不对生产用户暴露。**

## 8. 数据模型与接口草案

### 8.1 Redis key

> 键族以实施计划 §2.4 为准：`AUTH:INTENT:*`。`{<idHash>}` 的花括号是给未来 Redis Cluster
> 预留的同 slot 标记；当前单实例也用这个形状，避免将来迁移键名。`idHash = sha256(ticket)`，
> **键里不出现任何原文凭据**。

| Key                               | 值                            | TTL                | 用途                                       |
| --------------------------------- | ----------------------------- | ------------------ | ------------------------------------------ |
| `AUTH:INTENT:{<idHash>}:STATE`    | JSON（见 8.2）                | 硬上限或 tombstone | 票据主状态；键里只有 SHA-256               |
| `AUTH:INTENT:{<idHash>}:ATTEMPTS` | 整数                          | 与票同 TTL         | 确认端绑定失败 / 猜测计数，达上限删票      |
| `AUTH:INTENT:{<idHash>}:VERIFIER` | `sha256(verifier)` hex        | 与票同 TTL         | device 流专用；QR 流不建                   |
| `AUTH:INTENT:{<idHash>}:EXCHANGE` | `sha256(code)`（P1 可选）     | 60s                | 仅在开放决策 #6 选择引入独立 code 时使用   |
| `AUTH:INTENT:WEB:{<webDeviceId>}` | `{ idHash, kind, expiresAt }` | 300s               | 单设备活跃票索引；也是「过期 vs 未知」判据 |
| `AUTH:INTENT:RATE:<scope>:<id>`   | 整数                          | 窗口长度           | 跨实例限流计数                             |

**不要**把 ticket 明文作为 key；key 里是 SHA-256。**不要**把 exchange code 明文存 Redis；只存
`sha256(code)`。**不要**给 intent key 设置滑动 TTL；用绝对 `expiresAt` + `PEXPIREAT`。
所有键都有 TTL；禁止把票据塞进无界 List/Set。

### 8.2 ticket 值形状

```jsonc
{
  "v": 1,
  "kind": "qr", // qr | device
  "state": "PENDING",
  "createdAt": 1760000000000,
  "attachDeadline": 1760000120000,
  "claimDeadline": null,
  "expiresAt": 1760000180000,
  "matchCode": "4821", // 6 位，服务端生成，仅用于人眼比对
  "challenge": null, // qr 流为 null；device 流才是公开随机值
  "consumingOwner": null,
  "web": {
    "deviceId": "d1_...",
    "clientType": "admin-web", // 服务端解析后写入；兑换时以它为准
    "origin": "https://admin.example.com",
    "uaLabel": "Chrome 142 / macOS",
    "region": "中国 上海", // 可选，粗粒度
    "ipHash": "<sha256>",
  },
  "attach": null,
  "approve": null,
  "version": 0,
}
```

`ATTACHED` 后：

```jsonc
{
  "attach": {
    "userId": "uuid",
    "deviceId": "d1_...",
    "clientType": "admin-mobile",
    "sid": "32hex",
    "at": 1760000030000,
  },
}
```

`APPROVED` 后：

```jsonc
{
  "claimDeadline": 1760000100000,
  "approve": {
    "userId": "uuid",
    "method": "gesture+totp",
    "at": 1760000040000,
  },
}
```

说明：

- `attachDeadline` 是创建 + 120 秒；scan/confirm 超过它一律按 `EXPIRED` 处理。`claimDeadline`
  在 confirm 成功时写入（确认 + 60 秒）；exchange 超过它按过期处理。`expiresAt` 是键的硬上限
  （创建 + 180 秒），只用于清理，不作为业务窗口。
- `matchCode` 是服务端生成的 6 位短码，同时展示在发起端与确认端；它只做人眼比对，不是密码学因子。
- `web.uaLabel` 由服务端从 UA / 客户端声明生成并清洗（长度、字符集），不要直接回显原始 UA。
- `ipHash` 用 SHA-256；如果确认页要显示归属地，创建时按 IP 查一次粗粒度地区，存 `region`
  字符串（可选），不存精确 IP。
- `attach.sid` 是确认端 AT 的 `sid`，用于防「scan 后换会话再 confirm」。
- 不要在 ticket 里存 Web 的 AT/RT/sessionKey、用户角色、手机号、邮箱。
- 审计关联用 `intentRef`（`idHash` 前 12 个十六进制字符），不要另造 `ticketId`。

### 8.3 Lua 原子迁移

示意（不是最终脚本；实现时按 `cache.service.ts` 的键前缀/信封风格调整）：

```lua
-- KEYS[1] = ticket key
-- ARGV[1] = expectedState
-- ARGV[2] = nextState
-- ARGV[3] = nowMs
-- ARGV[4] = patchJson（对象，合并到 ticket）
-- ARGV[5] = tombstoneTtlSec（仅终态用）
-- ARGV[6] = deadlineField（scan/confirm 传 attachDeadline；exchange 传 claimDeadline）
local raw = redis.call('GET', KEYS[1])
if not raw then
  return 'MISSING'
end
local obj = cjson.decode(raw)
if obj.state ~= ARGV[1] then
  return 'CONFLICT:' .. obj.state
end
local deadline = tonumber(obj[ARGV[6]] or obj.expiresAt)
if deadline <= tonumber(ARGV[3]) then
  return 'EXPIRED'
end
local patch = cjson.decode(ARGV[4])
for k, v in pairs(patch) do
  obj[k] = v
end
obj.state = ARGV[2]
obj.version = (obj.version or 0) + 1
redis.call('SET', KEYS[1], cjson.encode(obj))
if ARGV[2] == 'CONSUMED' or ARGV[2] == 'DENIED' or ARGV[2] == 'CANCELLED' then
  redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[5]) * 1000)
else
  redis.call('PEXPIREAT', KEYS[1], tonumber(obj.expiresAt))
end
return 'OK:' .. obj.version
```

要点：

- 单键内完成「读 → 校验 deadline → 校验 state → 合并 patch → 版本 +1 → 写回 → 重设 TTL」；
  不会两个 confirm / exchange 同时成功。
- `consume(idHash, webDeviceId, nowMs, owner, leaseMs)` 额外校验 `web.deviceId === 请求 deviceId`；
  抢占写 `state=CONSUMING` 与 `consumingOwner`，签发成功后再 `CONSUMING → CONSUMED`；失败回滚只在
  同 owner、租约内允许。
- 终态用较短 tombstone TTL；非终态保持 `expiresAt`（键硬上限），业务窗口由 `attachDeadline` /
  `claimDeadline` 判断。
- 脚本参数化，不要动态拼 Lua；用 `EVAL` / `EVALSHA`，处理 `NOSCRIPT`（脚本缓存易失）。
- Cluster 下脚本访问的所有 key 必须在同一 slot；用 `{<idHash>}` 同 slot 标记。
- 脚本不生成随机数、不读时钟、不做网络 IO；`nowMs` / owner / 随机值都由应用传入。
- `MISSING` 与 `EXPIRED` 要能区分：先查 `AUTH:INTENT:WEB:<webDeviceId>` 索引，索引指向的票已过期
  → 可返回「过期」；索引不存在 → 返回通用「无效」，避免枚举。

### 8.4 兑换（P0：ticket + device cookie）

**P0 不做独立 exchange code**。兑换请求只有 `{ ticket }` + `DEVICE_ID` cookie + Origin：

```text
exchange:
  1. Origin / 自定义头 / DeviceGuard 校验
  2. Lua consume：state=APPROVED、web.deviceId 匹配、claimDeadline 未过
  3. 抢占 APPROVED → CONSUMING（owner 租约 10s）
  4. 40109 预检（见 8.12）：onNewLogin=reject 且已有现役同设备会话 → 回滚 APPROVED，返回 40109
  5. generateAuthTokens(..., clientContext 用票内 web.clientType)
  6. 成功 → CONSUMING → CONSUMED；失败 → 同 owner 回滚 APPROVED
```

**P1 可选**（仅在开放决策 #6 选择 B 时）：confirm 成功时生成独立 code，Redis 只存
`sha256(code)`，TTL 60s；SSE 只投递 code 一次，Web 用 `{ code }` + device cookie 兑换。即使启用，
也必须保留 `{ ticket }` 兜底路径；不要让 status 无限制地重新生成 code。

**与 `generateAuthTokens` 的原子性**：

- 先抢占 `CONSUMING`，再签发令牌。签发失败同 owner 回滚 `APPROVED`；租约过期按 fail-closed
  收敛，用户重新扫码。
- 若签发成功但响应丢失：RT cookie 可能已写；Web 调 `/auth/refresh` 恢复；否则重新扫码。
- 若并发 exchange：Lua 只有一个赢家；第二个返回 40052。不要用「先签发再消费」的顺序，否则会双发。
- 若需要更高可靠性，P1 可加幂等结果缓存；P0 不做，避免把令牌材料缓存到 Redis。

### 8.5 DB 表（P0 可选，不建）

**P0 建议不建表**。理由：

- `sys_log_auth` 已经能记录登录成功/失败（`type='qrcode'`、Web device、clientType、旧账号隔离维度、ip、
  browser/os、msg），足够排障与合规基线。
- `AuthAuditService` 的结构化日志能记录中间事件。
- ticket 是短命状态，Redis TTL 是权威；把每次扫码写 PG 会增加写放大与清理负担。

如果 P1 合规要求「可查询每一次扫码/确认/拒绝」，再建 `auth_qr_ticket`：

| 列                                                                          | 类型             | 说明                                                                         |
| --------------------------------------------------------------------------- | ---------------- | ---------------------------------------------------------------------------- |
| `id`                                                                        | uuidv7           | PK                                                                           |
| `ticket_hash`                                                               | text unique      | SHA-256，不存明文                                                            |
| `state`                                                                     | varchar(16)      | CHECK：PENDING/ATTACHED/APPROVED/CONSUMING/CONSUMED/DENIED/CANCELLED/EXPIRED |
| `web_device_id`                                                             | text             | Web 设备                                                                     |
| `web_client_type`                                                           | varchar(24)      | admin-web/admin-desktop                                                      |
| `web_ip_hash` / `web_ua_hash`                                               | text             | 摘要，不存原文                                                               |
| `attach_user_id`                                                            | uuid null        | 确认端用户                                                                   |
| `attach_device_id`                                                          | text null        | 确认端设备                                                                   |
| `attach_client_type`                                                        | varchar(24) null | 确认端类型                                                                   |
| `created_at` / `attached_at` / `approved_at` / `consumed_at` / `expires_at` | timestamptz      | 时间线                                                                       |
| `reason`                                                                    | text null        | DENIED/CANCELLED/EXPIRED 原因                                                |

注意：不要存 ticket/code 明文、不要存 AT/RT/sessionKey、不要存精确 IP/手机号/邮箱。表要有 purge
job（按 `expires_at` 或保留期清理）。

### 8.6 API 路由

> **ticket 不进 URL**：所有带 ticket 的接口用 POST body。status 虽然是读操作，也用 POST，
> 避免 ticket 出现在访问日志/Referer/浏览器历史。SSE 用 GET，但只按设备订阅，URL 不带 ticket。

| Method | Route               | 身份语义 / 目标声明（Auth 内核元数据）                                   | 说明                                                                     |
| ------ | ------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| `POST` | `/auth/qr/ticket`   | `@Public` + `@RequireClientType([admin-web, admin-desktop])` + 设备维度  | 创建 ticket；body 可空；返回 ticket/expiresAt/matchCode/qrPayload        |
| `POST` | `/auth/qr/status`   | `@Public` + 同上                                                         | body `{ ticket }`；只允许同一 deviceId；返回 state/version/掩码账号      |
| `POST` | `/auth/qr/scan`     | `@RequireAccess()` + `@RequireClientType([admin-desktop, admin-mobile])` | body `{ ticket }`；确认端 AT 必须是 admin 旧账号隔离维度；首次 scan 绑定 |
| `POST` | `/auth/qr/confirm`  | 同上 + step-up 元数据（按策略）                                          | body `{ ticket, decision, matchCode?, stepUpTicket? }`；只允许绑定确认端 |
| `POST` | `/auth/qr/cancel`   | `@Public` + `@RequireClientType([admin-web, admin-desktop])`             | body `{ ticket }`；只允许 Web 设备；PENDING/ATTACHED/APPROVED 可取消     |
| `POST` | `/auth/qr/exchange` | `@Public` + 同上；会话按票内 `web.clientType` 签发                       | body `{ ticket }`；原子消费；写 RT cookie；返回 AT+sessionKey            |
| `GET`  | `/auth/qr/events`   | `@Public` + 设备维度（P1）                                               | SSE；按 deviceId 订阅当前活跃 ticket；事件只含 state/version/intentRef   |

- `AUTH_QR_ALLOW_WEB_CONFIRMER` 只允许把 `admin-web` 加进 scan/confirm 的 `@RequireClientType`
  允许集（e2e / 本地），不改变 旧账号隔离维度；生产恒关。
- **判定只来自内核**：端点不调用 `resolveClientContext`、不手写 旧账号隔离维度 / clientType 比较、
  不挂 `VisitorDeny` 一类散 Guard；允许集就是上表的值。
- **exchange 不固定 `admin-web`**：`clientContext` 用票据里服务端写入的 `web.clientType` 重建
  （`旧账号隔离维度` 由 `按端反推旧隔离维度的函数` 推导）；请求自报值只做一致性校验，不一致 40121。
- **CAP 矩阵**见 8.12；`exchange` 的 P0 取舍（CapFree）是开放决策，不要散挂 `CapFree`。

**为什么 status 用 POST**：GET 把 ticket 放 query 会进访问日志、浏览器历史、Referer；放 header 又
不如 body 自然。POST + JSON + 自定义头（如 `x-qr-client: 1`）还能强制 CORS 预检，顺便做 CSRF
纵深。status 无副作用，重复调用安全。

**SSE 连接**（P1）：`GET /auth/qr/events` 是 cookie + `DEVICE_ID` 鉴权，必须校验 `Origin` 同源/白名单；
不要允许 `Access-Control-Allow-Origin: *` 带 credentials。EventSource 不能加自定义头，所以不能靠
`x-qr-client` 做 CSRF 防线，靠 Origin + 设备 cookie + 只读状态。

### 8.7 请求/响应字段

**创建**：

```jsonc
// request（clientType 以 header x-client-type 为准；body 可空）
{}
// response
{
  "ticket": "q1_...",
  "expiresAt": 1760000120000,
  "pollAfterMs": 1500,
  "matchCode": "4821",
  "qrPayload": "walnut-admin://qr/confirm#t=q1_...",
}
```

`clientType` 以 header `x-client-type` 为准，body 只做兼容；服务端仍用
`resolveClientContext` 校验。`qrPayload` 只是给前端渲染二维码的字符串：**只放 ticket 原文，
或带 `#t=` fragment 的 URL；绝不使用 `?t=` query**。前端不要把它写进 URL/日志/埋点。

**状态**：

```jsonc
// request
{ "ticket": "q1_..." }
// response
{
  "state": "ATTACHED",
  "version": 2,
  "expiresAt": 1760000120000,
  "attached": {
    "displayName": "张*",
    "clientType": "admin-mobile",
    "deviceLabel": "Walnut Admin · Android",
    "at": 1760000030000,
  },
  "approved": null,
}
```

**扫码上下文**（确认端）：

```jsonc
{
  "state": "PENDING",
  "expiresAt": 1760000120000,
  "web": {
    "clientType": "admin-web",
    "uaLabel": "Chrome 142 · macOS",
    "region": "中国 上海",
    "createdAt": 1760000000000,
  },
  "account": {
    "userId": "uuid",
    "displayName": "张*",
    "userNameMasked": "z***n",
  },
  "matchCode": "4821",
}
```

**确认**：

```jsonc
// request
{ "ticket": "q1_...", "decision": "approve", "matchCode": "4821", "stepUpTicket": "..." }
// response
{ "state": "APPROVED", "approvedAt": 1760000040000 }
```

**兑换**：

```jsonc
// request
{ "ticket": "q1_..." }
// response: AuthSuccessDTO
{ "accessToken": "...", "sessionKey": "...", "clientType": "admin-web" }
// Set-Cookie: RT_JTI=...; HttpOnly; Secure; SameSite=Lax; Path=/
```

浏览器响应**不要**出现 `refreshToken` 字段；`shouldExposeRefreshTokenInBody` 已保证这一点。
非浏览器端（`admin-mobile`）才按既有规则回 body。

**SSE 事件（P1）**：

```text
event: qr:state
data: {"state":"APPROVED","version":3,"intentRef":"<idHash 前 12 位>","expiresAt":...}
```

SSE 事件不含 AT/RT/sessionKey，也不含 ticket / exchange code；P0 没有 SSE。

### 8.8 错误码

> 编号以实施计划 §2.10 为准：`40050–40066`。新增前仍需全局 grep + contract 评审，不要与既有
> 码冲突。**40137 保留给跨 旧账号隔离维度 身份冲突**（App 登录计划），不要拿来表达 ticket 无效。

| 码    | 名称                                           | 语义                                                | 客户端动作                    |
| ----- | ---------------------------------------------- | --------------------------------------------------- | ----------------------------- |
| 40050 | `QR_TICKET_INVALID`                            | 票据不存在 / 格式错 / 未知                          | 刷新二维码                    |
| 40051 | `QR_TICKET_EXPIRED`                            | 明确过期（仅绑定设备可见）                          | 刷新                          |
| 40052 | `QR_TICKET_STATE_CONFLICT`                     | 状态不允许（已消费 / 已拒绝 / 已取消）              | 重新发起                      |
| 40053 | `QR_TICKET_ALREADY_SCANNED`                    | 已被其它确认端绑定                                  | 取消重来                      |
| 40054 | `QR_TICKET_SCANNER_MISMATCH`                   | 确认端用户 / 设备 / 会话与绑定不一致                | 重新扫码                      |
| 40055 | `QR_EXCHANGE_INVALID`                          | 兑换凭据无效 / 已用（P1 code 场景）                 | 重新扫码                      |
| 40056 | `QR_EXCHANGE_DEVICE_MISMATCH`                  | 兑换设备不是创建票的 Web                            | 不要在其它设备兑换            |
| 40057 | `QR_TICKET_LIMIT`                              | 活跃票或尝试次数超限                                | 稍后 / 取消旧票               |
| 40060 | `DEVICE_INTENT_INVALID`                        | intent 不存在 / verifier 不匹配（统一，不区分原因） | 重新发起                      |
| 40061 | `DEVICE_INTENT_EXPIRED`                        | 明确过期                                            | 重新发起                      |
| 40062 | `DEVICE_INTENT_STATE_CONFLICT`                 | 状态不允许 / 已领取                                 | 重新发起                      |
| 40063 | `DEVICE_INTENT_ALREADY_ATTACHED`               | 已被其它桌面端绑定                                  | 换一台设备或在原设备完成      |
| 40064 | `DEVICE_SIGNATURE_INVALID`                     | 签名缺失 / 不匹配 / `issuedAt` 越窗                 | 重新确认                      |
| 40065 | `DEVICE_KEY_INVALID`                           | 公钥未注册 / 已吊销 / 算法不支持                    | 重新注册设备密钥              |
| 40066 | `DEVICE_KEY_CONFLICT`                          | 同设备已有 active key                               | 走轮换                        |
| 40109 | `UNAUTHORIZED_DUPLICATE_AUTH`                  | 已有现役会话（默认 `onNewLogin=reject`）            | 先退出 / 换账号；不要静默顶号 |
| 40119 | `UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED` | 现有 step-up 语义                                   | 走 MFA                        |
| 40121 | `UNAUTHORIZED_CLIENT_MISMATCH`                 | 旧账号隔离维度 / 端不一致                           | 换 admin 账号                 |
| 40122 | `UNAUTHORIZED_CLIENT_NOT_ALLOWED`              | 该端不允许此端点                                    | 换正确端                      |
| 40137 | 新增（App 登录计划）                           | 标识属于另一 旧账号隔离维度；**不用于 ticket 无效** | 换正确 旧账号隔离维度 的账号  |
| 42901 | `TOO_MANY_REQUESTS_RATE_LIMITED`               | 限流                                                | 按 `Retry-After` 退避         |
| 50301 | `SERVICE_UNAVAILABLE_ENDPOINT_DOWN`            | 开关关闭 / 依赖未部署                               | 改用密码 / OTP                |

`40058` / `40059` 预留不用：step-up 复用 40119，避免同一语义出现两个码。

**枚举防护**：未知 ticket 统一 40050；只有持有匹配 `DEVICE_ID` 的 Web 才可能拿到 40051/40052 的
细分。确认端 scan 未知 ticket 也返回 40050，不暴露「这个 ticket 是否存在」。

### 8.9 审计事件

> 命名以实施计划 §2.11 为准：`login_intent_*`（`AuthAuditService` 的审计标签，不新增表）。
> `sys_log_auth.type` 仍是 `qrcode`，那是**登录类型**，不是审计事件名。

| 事件                                        | 触发               | 字段（不含 secret）                                       |
| ------------------------------------------- | ------------------ | --------------------------------------------------------- |
| `login_intent_create`                       | 创建成功 / 失败    | kind、intentRef、webDeviceId、clientType、outcome、reason |
| `login_intent_attach`                       | scan / attach      | 确认端 userId、deviceId、clientType、intentRef、outcome   |
| `login_intent_approve`                      | confirm approve    | 同上 + method（gesture / totp）                           |
| `login_intent_deny`                         | confirm deny       | 同上 + reason                                             |
| `login_intent_consume`                      | exchange 成功/失败 | 发起端 deviceId、clientType、intentRef、outcome、reason   |
| `login_intent_cancel`                       | Web 取消           | deviceId、intentRef                                       |
| `login_intent_expire`                       | 过期（惰性/清理）  | intentRef、state                                          |
| `login_intent_reuse`                        | 重放 / 重复兑换    | intentRef、deviceId、reason                               |
| `device_key_register` / `device_key_revoke` | 设备密钥生命周期   | deviceId、keyId（digest）、userId、outcome                |
| `device_signature_invalid`                  | 验签失败           | deviceId、keyId（digest）、intentRef、reason              |

落地：

- `intentRef` = `idHash` 前 12 个十六进制字符；**它不是票据本身**，但能在一轮流程里把
  create → attach → consume 串起来；不要写 ticket / verifier / code 原文。
- `AuthAuditService.emit` 打结构化日志 `[AuthAudit]`；`meta` 里只放 digest / 枚举 / id。
- `sys_log_auth` 只在 exchange 成功/失败写，`type='qrcode'`；成功时 `userId` 是 Web 最终登录用户，
  `device_id` 是 Web 设备，`client_type` 是票内 `web.clientType`，`旧账号隔离维度='admin'`，
  `identifier='qr:<intentRef>'`；`msg` 只放 i18n 文案 / 枚举。
- 安全通知（P1）：exchange 成功后给用户发「新设备登录」通知，含时间、Web 设备、地点、确认端类型；
  提供「不是我」入口。

### 8.10 限流

> 维度与阈值以实施计划 §2.8 为准；计数用 Redis（跨实例），不依赖进程内 `@nestjs/throttler`。

| 端点          | 维度                  | 建议                            | 超限                  |
| ------------- | --------------------- | ------------------------------- | --------------------- |
| ticket        | `deviceId`            | 5 / 分钟；同时只允许 1 个活跃票 | 42901 / 40057         |
| ticket        | IP（摘要）            | 20 / 分钟                       | 42901                 |
| status        | `deviceId`            | 40 / 分钟                       | 42901 + `Retry-After` |
| scan / attach | `userId` + `deviceId` | 10 / 分钟                       | 42901                 |
| scan / attach | 单票不同确认端        | 3 次                            | 40053 / 40063         |
| confirm       | `userId` + 单票       | 10 / 分钟 / 3 次                | 42901 / 40052         |
| exchange      | `deviceId` + IP       | 10 / 分钟 / 30 分钟             | 42901                 |
| 全局          | IP                    | 300 / 分钟                      | 42901                 |

实现：`LoginIntentRateService` 用现有 `AppTechCacheService.incr(key, ttl)`（INCR + EXPIRE 同一 Lua）；
`@WalnutAdminDecoratorThrottle` 只作单实例兜底。429 响应带 `Retry-After`（秒），前端按它退避。

### 8.11 幂等矩阵

| 操作     | 重复请求                   | 结果                                                                          |
| -------- | -------------------------- | ----------------------------------------------------------------------------- |
| ticket   | 同 device 在窗口内再次创建 | **replace**：先取消旧票再发新票；不返回原 ticket（避免旧票已扫/已批准被复用） |
| status   | 任意次                     | 幂等；返回当前 state/version                                                  |
| scan     | 同 user/device/sid         | 幂等返回上下文；不同绑定 → 40053                                              |
| confirm  | 同绑定且已 APPROVED        | 幂等返回 APPROVED；已 CONSUMED → 40052；不同绑定 → 40054                      |
| cancel   | 任意次                     | PENDING/ATTACHED/APPROVED → CANCELLED；终态返回当前终态（幂等）               |
| exchange | 第一个成功；第二个         | 40052；若第一个响应丢失，用 RT cookie refresh 或重扫                          |
| SSE      | 重连                       | 先 `status` 对齐；按 `version` 丢弃旧事件                                     |

### 8.12 CAP / 签名 / 40109 矩阵

**CAP**（P0 口径；`exchange` 的取舍见开放决策 #6）：

| 端点                | CAP                                       | 理由                                                                    |
| ------------------- | ----------------------------------------- | ----------------------------------------------------------------------- |
| `/auth/qr/ticket`   | 与登录入口一致（admin-web 现有 CAP 口径） | 匿名创建，防止批量刷票；没有 CAP 时至少要有 IP/device 限流              |
| `/auth/qr/status`   | CapFree                                   | 只读、绑定 deviceId，无签发行为                                         |
| `/auth/qr/scan`     | 走确认端端策略                            | 已登录 admin 客户端；`admin-mobile` 策略 `require_cap=false`            |
| `/auth/qr/confirm`  | 走确认端端策略 + step-up                  | 不能借扫码放宽；高风险按策略 step-up                                    |
| `/auth/qr/cancel`   | CapFree                                   | 只能取消自己的票                                                        |
| `/auth/qr/exchange` | **P0 CapFree**（开放决策）                | 确认端已完成一次完整登录 + 显式确认；CAP 针对的批量撞库在这里没有对应面 |

**签名**：匿名端点（ticket/status/cancel/exchange）沿用现有登录端点的匿名边界；`scan`/`confirm`
是已登录端点，按端策略验签（`require_sign`）。`admin-mobile` 的 native 签名由 Auth 内核 /
AuthPolicyService 裁决，**不在 QR 模块里自造 `SignFree` 豁免**。

**40109 / maxSessions**：

- `exchange` 在抢占 `CONSUMING` **之前**读 `auth_client_policy.onNewLogin` 与「同 user ×
  webDeviceId × 票内 `web.clientType` 的现役 RT 行」：
  - `reject` 且现役存在 → 直接 40109，**不消费票据**（用户还能在票有效期内先退出再兑换）；
  - `replace` → 允许消费，由既有策略撤销旧会话；
  - `allow` → 允许并存，但受 `maxSessions` 约束。
- 客户端 40109 时不自动重试、不静默登出；显示「该设备已有登录会话」+「退出当前会话」/
  「改用其它账号」；二维码此时通常已过期，提示重新扫码。
- 不要为了「体验顺滑」在 QR 模块里跳过端策略或手写 replace。

## 9. 跨实例与一致性

### 9.1 权威状态在 Redis

- intent 状态 / rate counter 全部在 Redis；API 实例**无状态**。
- 任何实例都能处理 ticket/status/scan/confirm/cancel/exchange；结果由 Redis Lua 的原子性保证。
- 不要用「实例本地缓存 + 最后写入」；不要用「先查本地 Map，miss 再查 Redis」；不要在 Redis
  故障时回退到进程内状态（会 split-brain）。
- SSE 连接是实例本地的；P0 用轮询，P1 推送复用 R3 事件总线，不自建第二套总线。

### 9.2 轮询 vs 事件总线 vs Streams

| 机制                    | 语义                               | 优点                                                | 缺点                                                                                 | 适用                  |
| ----------------------- | ---------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------ | --------------------- |
| 客户端轮询 `status`     | 客户端拉取                         | 最简单；天然跨实例；无额外基础设施；失败恢复直观    | 1～2 秒延迟；QPS 随在线登录数增长；需要退避                                          | P0 / 永远保留的兜底   |
| R3 事件总线             | 仓库统一的总线（见 R3 计划）       | 与 OAuth / 多实例观测复用同一套投递；不新增基础设施 | 依赖 R3 落地；at-most-once 语义仍需轮询兜底                                          | P1 推送               |
| Redis Streams           | at-least-once；PEL/XACK；可 replay | 可靠、可回放、可审计                                | 每 ticket 一个 stream 或全局 stream 过滤，复杂度和内存更高；登录是短命事件，收益有限 | 需要审计/回放时再评估 |
| Socket.IO Redis adapter | 广播                               | 与现有 socket 生态一致                              | 未登录 Web 没有 AT，socket 握手过不了；为 pre-auth 开 socket 攻击面更大              | 不适用                |

**结论**：P0 用轮询；P1 的 SSE 只复用 **R3 事件总线**（`auth-r3-multi-instance-observability-plan.md`
的 B1），**不自建 Redis pub/sub / `qr:device:*` 频道**，并**永远保留轮询**。Streams 不作为登录
票据的主通道；如果未来要「扫码审计回放」，用 PG 表或日志，不要为每个 ticket 建 stream。

### 9.3 推荐拓扑

```mermaid
flowchart LR
  subgraph Clients["不可信客户端"]
    W["Web / Desktop SPA<br/>admin-web / admin-desktop"]
    S["确认端<br/>admin-mobile（正式）<br/>admin-web（仅 e2e）"]
    M["小程序 app-user<br/>app 旧账号隔离维度"]
  end

  subgraph Edge["API 实例 A..N（可信）"]
    API["Auth QR API<br/>ticket / status / scan / confirm / exchange"]
    LOCAL["本地 SSE 连接表（P1）"]
  end

  subgraph Shared["共享基础设施（可信）"]
    REDIS[("Redis<br/>intent state / rate")]
    BUS[("R3 事件总线<br/>auth.*")]
    PG[("PostgreSQL<br/>auth_refresh_token / auth_session / sys_log_auth")]
  end

  W -->|"HTTPS + DEVICE_ID cookie"| API
  S -->|"HTTPS + Bearer AT"| API
  M -.->|"明确不支持：旧账号隔离维度 不一致"| API
  API --> REDIS
  API --> PG
  API --> LOCAL
  BUS -.->|"P1 跨实例推送"| LOCAL
```

**信任边界**：

- 左侧客户端全部不可信；ticket/二维码可被拍照、转发、替换。
- API / Redis / PG 是可信执行环境；但 Redis 里的 ticket 只存 hash，日志只存 digest。
- `miniapp app-user` 与 admin-web 之间是**硬边界**；虚线表示「明确不支持」，不是待实现。
- SSE 只传 state/version/intentRef；AT/RT 不经过 SSE。

### 9.4 确认端与 Web 在不同实例

- scan/confirm/exchange 都只读写 Redis，落在哪个实例都一样；Lua 保证单键原子。
- P0 的轮询天然跨实例：确认在实例 B、Web 轮询打到实例 A，A 直接读 Redis 的 `APPROVED`。
- P1 才有「确认在实例 B、SSE 连接在实例 A」的问题：由 **R3 事件总线**投递（频道 / 键由 R3 的
  统一键规则决定，不在这里自造 `qr:device:*`）；没有连接/消息丢失时，Web 的轮询 `status`
  会拿到 `APPROVED`，不依赖推送。
- 事件带 `version`；Web 只接受更大版本，避免乱序/重复。

### 9.5 故障与时钟

| 故障                    | 行为                                                            | 恢复                                            |
| ----------------------- | --------------------------------------------------------------- | ----------------------------------------------- |
| Redis 不可用            | ticket/status/scan/confirm/exchange 全部 fail-closed（503/500） | 不降级到内存；用户重试或改用密码/OTP            |
| Redis 主从切换丢写      | ticket 可能消失 → 视为过期/无效                                 | 重新扫码；不要用「重试同一个 ticket」假设它还在 |
| R3 总线丢消息（P1）     | Web 收不到推送                                                  | 轮询兜底；SSE 重连后先 status                   |
| 实例崩溃（confirm 后）  | 状态已在 Redis；Web 轮询可见                                    | 正常完成                                        |
| 实例崩溃（exchange 中） | 票据可能已 `CONSUMING`/`CONSUMED`；RT cookie 可能已写/未写      | 有 cookie → refresh；无 cookie → 重扫           |
| 时钟漂移                | 以服务端 `expiresAt` 为准；Redis TTL 兜底                       | 客户端只显示倒计时，不用本地时间判断有效性      |
| 客户端时间被改          | 不影响服务端                                                    | 不信任客户端时间                                |

**时钟细节**：`expiresAt` 用 epoch 毫秒，由服务端生成；Lua 用 `ARGV nowMs` 或 Redis `TIME`（但
脚本里用 `TIME` 要注意确定性与集群；更简单是应用传入 `Date.now()`，服务端时钟统一）。不要用
客户端传来的时间。

## 10. 令牌交付

### 10.1 Web：RT 只进 HttpOnly cookie，AT 只进内存

- **RT**：`AuthCookieService.setRTJtiCookie` 写 `RT_JTI`，HttpOnly、Secure、SameSite=Lax；生产 Web
  按现有 cookie 配置带 Domain（www/API 子域），桌面 loopback 会剥掉 Domain、变成 `127.0.0.1`
  host-only。浏览器 JS 读不到。
- **AT**：exchange 响应体返回 `accessToken`；前端 `ExecuteCoreFnAfterAuth(accessToken, sessionKey)`
  存内存；刷新页面靠 RT cookie + `/auth/refresh` 恢复。
- **sessionKey**：随 exchange 响应返回，进 `sessionStorage`（现有 admin 行为）；它不是 RT，但也是
  会话材料，不要进 URL/日志。
- **不要**把 AT/RT 放 `localStorage`、`sessionStorage` 的 AT 槽、URL query/hash、SSE `data`、
  二维码、日志、错误上报。
- **不要**在 exchange 响应里手写 `refreshToken`；浏览器端 `shouldExposeRefreshTokenInBody` 返回
  false，服务端不应回 jti。

### 10.2 exchange 端点的顺序

1. 校验 `Origin`/`Referer`（`AuthRequestOriginGuard`），校验自定义头（强制预检）。
2. `DeviceGuard` 取 `deviceId`；没有设备 cookie/header → 40605。
3. Lua 原子消费 ticket：校验 `webDeviceId`、`state=APPROVED`、`claimDeadline`、未消费，
   并校验请求声明的 `clientType` 与 ticket 里的 `web.clientType` 一致；返回 `userId` 与
   `web.clientType`；抢占用 `CONSUMING` + owner 租约。
4. 组装 `IWalnutAdminAccessTokenPayload`（用户、角色、`av`、`旧账号隔离维度`）。
5. `generateAuthTokens(payload, deviceId, em, sessionKey?, clientContext)`；`clientContext` 用
   ticket 里的 `web.clientType` 重建（`旧账号隔离维度` 由 `按端反推旧隔离维度的函数` 推导，`isBrowser` 按端
   判定），不用请求自报值。
6. `setRTJtiCookie(req, refreshTokenJti)`；返回 `AuthSuccessDTO`（AT + sessionKey），不返回 jti。
7. `AuthAuditService` + `sys_log_auth`；失败按错误码映射，不泄露内部状态。
8. 如果 `generateAuthTokens` 抛 40109（同设备已有现役 RT），返回明确错误；不要让 ticket 处于
   「已消费但没登录」的模糊状态——要么在消费前预检策略，要么提示重新扫码。P0 建议：消费前
   先按 `auth_client_policy` 预检 `onNewLogin`；若会 reject，直接返回 40109，不消费 ticket。

### 10.3 扫码端：自己的 AT + step-up

- scan/confirm 是普通已登录端点：`JwtAccessGuard` 验 AT（签名、过期、会话、`av`、ct），
  `DeviceGuard` 验设备，`SignGuard` 按策略验签名。
- 确认端的 AT `ct` 必须是 admin 旧账号隔离维度 的端；`resolveClientContext` 解析后
  `assertEndpointClientAllowed([admin-mobile, admin-desktop])`，并**显式断言** `用户旧隔离列 === 'admin'`
  （不依赖 `旧准入强制开关`）。`admin-web` 仅 e2e/本地由 env 加入。
- step-up：复用现有 MFA/reauth 体系（`AUTH_MFA_TICKET` / `AUTH_MFA_VERIFIED` / TOTP / passkey）。
  要求时，confirm 必须带有效的 step-up 凭证；凭证绑定确认端的 `userId`/`sid`，不能拿 Web
  的凭证。
- 确认端**不接收** Web 的 AT/RT/sessionKey；confirm 响应只有状态。
- 确认端的 RT 仍是它自己的（admin 旧账号隔离维度），与 Web 会话无关；不要因为「确认了别人登录」而轮换
  确认端自己的 RT。

### 10.4 如何避免把 Web 的 RT 暴露给扫码端

| 风险                       | 防护                                                                                               |
| -------------------------- | -------------------------------------------------------------------------------------------------- |
| confirm 响应里带 Web 令牌  | 响应 DTO 只允许 `state/approvedAt`；code review + 测试断言无 `accessToken/refreshToken/sessionKey` |
| SSE 频道被扫码端订阅       | P1 的 SSE 频道键由 R3 总线按设备维度派生；扫码端没有 Web 的设备 cookie；不要用 ticket 明文做频道键 |
| exchange code 被扫码端拿到 | P1 若启用 code，只在 confirm 成功后生成、只推给 Web；scan/confirm 响应不返回 code；P0 没有 code    |
| 扫码端把自己的 AT 传给 Web | 不需要；Web 的 exchange 只用 ticket + 自己的 device cookie；服务端不信任客户端传来的 AT            |
| 日志/错误信息泄露          | 错误只返回枚举码；日志用 digest；不要把 confirm 的请求体整体打印                                   |
| 二维码含 RT                | 二维码只含 ticket；ticket 不是 RT，且不能单独换 RT（还要 device cookie）                           |

### 10.5 账号切换与 40109

- Web 已登录 A，扫码确认 B：`APPROVED` 后显示「将切换为 B」；exchange 时 `generateAuthTokens`
  按策略处理。若策略是 reject，返回 40109；前端提示「该设备已有会话，请先退出或改用其它设备」。
- Web 未登录，扫码确认 B：正常签发 B 的 admin-web 会话。
- 确认端当前是 A，scan 后切到 B：confirm 的 `userId` 不匹配 → 40054；要求重新扫码，不要用 B
  的会话替 A 确认。
- 确认端 A 的会话在 scan 后被 refresh 轮换（`sid` 变）：confirm 40054；重新扫码。这是有意的
  fail-closed，避免「旧会话被撤销后仍能确认」。

## 11. 分阶段实施建议

> 只给阶段目标与边界，不写详细排期/任务拆解（后续 Plan Agent 负责）。

### P0：最小闭环（admin-web + admin-mobile 确认端）

- **范围**：admin-web 发起；正式确认端是 `admin-mobile`（见 7.8 的前置成本）。在 `admin-mobile`
  可用之前，后端与 Web UI 先落地，**只在 e2e / 内部环境**用 `admin-web` 第二会话 +
  `AUTH_QR_ALLOW_WEB_CONFIRMER` 验证闭环；生产 `app.auth.qrcode=0`。
- **协议**：方案 A 的轮询（ticket + `DEVICE_ID` cookie + 一次性消费 + tombstone）；**P0 不做
  独立 exchange code**，数据模型保留 `CONSUMING`/租约/版本号，避免 P1 二次迁移。
- **后端**：`libs/auth/src/modules/login-intent`（状态机 / Lua / 限流 / 审计）+ `modules/qr`
  controller/DTO；ticket/status/scan/confirm/cancel/exchange；`generateAuthTokens`；RT cookie；
  错误码 40050–40066；contract routes。
- **前端**：替换 `QR.vue` 占位；状态机 UI；`matchCode` 展示；`ExecuteCoreFnAfterAuth`；i18n；
  「改用密码/OTP」降级。
- **确认端**：`admin-mobile` 的 M0a/M0b/M1/M2（数据面 → 登录入口 → 登录 → 扫码确认）；完成前
  `app.auth.qrcode` 保持 0。
- **不做**：小程序 app-user 确认、跨 旧账号隔离维度 绑定、SSE、多实例自建总线、小程序码、passkey。
- **验收**：admin-web 创建 → admin 会话确认 → admin-web 登录成功；跨 旧账号隔离维度 确认被显式 旧账号隔离维度 闸
  拒绝（40121 语义）；ticket 重放/并发/过期/换设备全部有测试；40109 预检不消费票据。

### P1：安全加固与体验

- **SSE**：只复用 **R3 事件总线**（`auth-r3-multi-instance-observability-plan.md` 的 B1）；
  连接时 status 对齐、版本去重、心跳、断线重连；**永远保留轮询**。不自建 Redis pub/sub。
- **桌面确认端**：`admin-desktop` 粘贴 ticket / 深链确认；摄像头扫码属于可选增强，不作为 P0。
- **step-up**：admin 旧账号隔离维度 高风险（异地/新设备/策略）要求 TOTP/passkey；确认页显示风险提示。
- **防钓鱼 UX**：matchCode（P0 已有）、确认账号二次点击、登录通知、异常地点告警、
  `Referrer-Policy: no-referrer`、`Cache-Control: no-store`、CSP（至少登录路由）。
- **多实例**：R3 总线 + 轮询兜底；跨实例测试；SSE 连接上限。
- **审计**：`AuthAuditService` 的 `login_intent_*`；`sys_log_auth` 成功/失败；可选
  `auth_qr_ticket` 表（合规要求时）。
- **策略**：单设备单 ticket（replace）、TTL 可配置、限流参数化、40109 预检。
- **独立 exchange code**：仅作为开放决策 #6 的评审项，不默认启用。

### P2：体验 / 多端

- **passkey / WebAuthn hybrid**：作为「手机登录 admin」的长期方案评估；它比自建扫码更强，
  但需要平台/端支持；与扫码不是互斥，可以作为并行登录方式。
- **无摄像头兜底**：短 user_code（RFC 8628 风格）+ 严格限流；或深链打开确认页。
- **跨 旧账号隔离维度 账号绑定**：如果业务确实需要 app-user 确认 admin-web，另立项目：证明两端归属、
  角色映射、审计、可解绑、策略；不要把它塞进扫码 P2。
- **未来 admin 小程序**：不在本方向；当前 `miniapp` 仍只服务 app-user。

### 不建议 / 后续议题

- 用当前 `miniapp` app-user 直接确认 admin-web。
- 为了扫码新增 `wechat` / `qrcode` clientType。
- 把 Web RT 放进 URL/二维码/SSE。
- 用进程内 Map 保存 ticket 状态。
- 在 `app.auth.qrcode` 打开时保留指向百度的 `QR.vue`。
- 用「一次性 + 短 TTL」宣称已解决二维码钓鱼；必须如实说明残余风险。

## 12. 仍需拍板 / 已拍板对照

**已拍板（不再论证）**：

1. **手机确认端形态**：新增 `admin-mobile` clientType（admin 旧账号隔离维度），不复用 `admin-desktop` /
   `mobile-app`；前置成本见 7.8。
2. **跨 旧账号隔离维度**：永久保持「小程序 app-user 不能确认 admin-web」；跨 旧账号隔离维度 账号绑定是独立议题，
   不进入扫码链路。
3. **多实例与推送**：P0 轮询；P1 只复用 R3 事件总线，不自建 Redis pub/sub。
4. **票据表**：P0 不建表（Redis TTL + `sys_log_auth` + `AuthAudit`）。

**仍开放**（与实施计划 §11 一致）：

1. **确认强度**：一次显式点击即可，还是每次 step-up，还是按风险（异地/新设备/策略）自适应？
   这直接影响 QRLJacking 的残余风险与日常体验。计划建议 A（显式点击）为 P0、C（按风险）为 P1。
2. **TTL 与短码**：`attachDeadline` 120s / `claimDeadline` 60s 是否接受？短码只做比对、不做
   手动输入兜底（计划建议）；是否允许 P1 加「记住此设备」？
3. **独立 exchange code**：计划建议 P0 不做、P1 视评审再评估；若要做，需要投递/丢码恢复设计。
4. **CAP 豁免**：`admin-mobile require_cap=false`、QR exchange P0 CapFree 是否接受？计划建议 A，
   并在审计里登记。
5. **Linux 设备密钥**：`basic_text` 时禁用设备登录（计划建议 A），还是降级为「仅会话」？

## 13. 一句话总结

自建扫码登录的难点不在二维码，而在**把「哪台浏览器在请求登录」和「谁在用哪台已登录设备批准」**
这两件事用一次性、可审计、跨实例一致的状态机绑起来；首期只服务 admin-web，扫码端必须是 admin
旧账号隔离维度 的已登录客户端，小程序 app-user 明确不参与；令牌只从 exchange 端点签发给发起端，扫码端
永远拿不到 Web 的 RT。

## Sources

### 规范与安全

- [RFC 8628 — OAuth 2.0 Device Authorization Grant](https://datatracker.ietf.org/doc/html/rfc8628)
- [RFC 9700 — OAuth 2.0 Security Best Current Practice](https://www.rfc-editor.org/rfc/rfc9700.html)
- [OAuth 2.0 for Browser-Based Apps (IETF draft)](https://datatracker.ietf.org/doc/html/draft-ietf-oauth-browser-based-apps)
- [W3C WebAuthn Level 3](https://w3c.github.io/webauthn/)
- [FIDO CTAP 2.2 — Client to Authenticator Protocol](https://fidoalliance.org/specs/fido-v2.2-rd-20241003/fido-client-to-authenticator-protocol-v2.2-rd-20241003.html)
- [OWASP — QRLJacking](https://community.owasp.org/attacks/Qrljacking)
- [OWASP — Session Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
- [OWASP — Authentication Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html)
- [OWASP — Cross-Site Request Forgery Prevention Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)
- [On the Security of E2EE Device Linking Protocols: QR Sniffing Attacks and SAS Authentication Defense](https://spies.engr.tamu.edu/wp-content/uploads/sites/239/2025/04/On-the-Security-of-E2EE-Device-Linking-Protocols.pdf)

### 厂商与协议实现

- [Telegram — QR Login API](https://core.telegram.org/api/qr-login)
- [gotd/td — qrlogin package](https://pkg.go.dev/github.com/gotd/td/telegram/auth/qrlogin)
- [Telethon — qr_login](https://docs.telethon.dev/en/stable/modules/client.html)
- [Meta Engineering — WhatsApp Multi-Device](https://engineering.fb.com/2021/07/14/security/whatsapp-multi-device/)
- [Discord Userdoccers — Remote Authentication Overview](https://docs.discord.food/remote-authentication/overview)
- [Discord Userdoccers — Remote Authentication Desktop](https://docs.discord.food/remote-authentication/desktop)
- [Discord Userdoccers — Remote Authentication Mobile](https://docs.discord.food/remote-authentication/mobile)
- [Slack Help — Sign in to Slack](https://slack.com/help/articles/212681477-Sign-in-to-Slack)
- [Apple Support — Sign in to your Apple Account](https://support.apple.com/en-us/111001)
- [Apple Support — Passkeys](https://support.apple.com/en-us/102195)
- [Google for Developers — Passkeys use cases](https://developers.google.com/identity/passkeys/use-cases)
- [Google Security Blog — So long passwords, thanks for all the phish](https://security.googleblog.com/2023/05/so-long-passwords-thanks-for-all-phish.html)
- [微信官方 — 获取不限制的小程序码](https://developers.weixin.qq.com/miniprogram/dev/server/API/qrcode-link/qr-code/api_getunlimitedqrcode.html)

### Redis 与浏览器

- [Redis — Pub/Sub](https://redis.io/docs/latest/develop/pubsub/)
- [Redis — Streaming use cases](https://redis.io/docs/latest/develop/use-cases/streaming/)
- [Redis — GETDEL](https://redis.io/docs/latest/commands/getdel/)
- [Redis — Scripting with Lua](https://redis.io/docs/latest/develop/programmability/eval-intro/)
- [Redis — SET (NX/EX)](https://redis.io/docs/latest/commands/set/)
- [MDN — Server-sent events](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events)
- [MDN — WebSockets API](https://developer.mozilla.org/en-US/docs/Web/API/WebSockets_API)
