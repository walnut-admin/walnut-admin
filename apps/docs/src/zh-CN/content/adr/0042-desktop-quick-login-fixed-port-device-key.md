# ADR-0042: 桌面快捷登录——固定 loopback 端口与 Ed25519 设备密钥

**Date:** 2026-12-12
**Status:** Accepted

> **部分取代**：[ADR-0040](./0040-desktop-shell-loopback-integration.md) 的**随机端口**决策（Decision 1 的
> 「内核分配的随机端口（port 0）」与 Alternatives 里对「固定端口」的否决）由本文取代。ADR 0040 的
> 其余结论——本地 dist 托管、`/api` / `/socket` 反代、Host / cookie / 转发头适配、安全基线、
> 生命周期与壳内回退——**继续有效**。
>
> **2026-12-16 追记**：所有者批准 [ADR 0043](./0043-auth-realm-capability-unification-and-unified-opaque.md)
> 与 [ADR 0044](./0044-native-cap-strategy-and-miniapp-wxwebassembly-gate.md)：`admin-desktop`
> 允许域扩为 `admin + app` 并接入标准 cap.js；扫码深链 `auth/qr` / `qr/confirm` 的原始
> ticket 仅经内存交给 admin renderer 显式确认（不落盘 / 不进日志 / 不经 URL），本地分支
> 已补齐去重、bootstrap 前排队与登录后接续确认页（未 push）；设备一键登录的 admin 语义、固定端口、
> 设备密钥与签名 summary 结论保持不变。
>
> **2026-12-17 追记**：D4b loopback 探测作为显式点击触发的渐进增强落地（LNA 权限态 / 固定端口
> hello / 202 通知 / 60s 无确认提示 / 失败回落深链），并新增契约白名单 loopback 状态快照与只读
> 诊断面；真实 Chromium / Windows LNA 权限弹窗与 OS 协议唤起仍为人工发布门禁。见
> [ADR-0049](./0049-desktop-loopback-progressive-enhancement-diagnostics.md)。

## Context

桌面端主形态是**打包本地 dist**（[ADR 0039](./0039-multi-end-client-selection.md) Decision 1），
壳内 loopback 负责静态托管并把 `/api` / `/socket` 反代到真实后端
（[ADR 0040](./0040-desktop-shell-loopback-integration.md)）。当时的取舍是「随机端口让攻击面至少不固定」。

桌面快捷登录（Web 创建 login intent → 本机桌面端当面确认 → Web 领取会话）改变了这个前提：

- **Web 需要发现本机桌面端**。深链能唤起桌面端，但唤起的瞬间没有回执，Web 无法判断「已安装 /
  已在运行」；若要在用户点击后显示「已通知桌面端」，必须有一个 Web 能访问的、**可预测**的本地地址。
  浏览器读不到本地文件、也扫不了端口，随机端口没有发现通道。
- **固定端口不是新服务**。现有 loopback 已具备静态托管、Host 白名单、Origin 信号与
  `admin-desktop` clientType；快捷登录只需在同一台服务上增加一组**最小本地路由**，
  不值得再起第二套本地 HTTP 服务。
- **确认动作需要设备身份**。桌面端要证明「是同一个人在同一台设备上点的允许」，需要一个绑定设备、
  可轮换、可吊销的密钥；私钥不能进 renderer，也不能明文落盘。
- **原生确认框的展示字段必须可信**。站点域名、浏览器、地点、短码若由 renderer 提供，恶意 renderer
  就能把 A 站点伪装成 B 站点。展示数据必须由服务端签名、桌面主进程验签。
- **约束不变**：只绑 `127.0.0.1`；admin 既有登录协议不改；本地发现端点不判身份、不读 / 不设
  cookie；同机其它进程与网页也可能访问固定端口。

## Decision 1: loopback 绑定固定端口列表 `47821 / 47822 / 47823`

- 端口列表的**单一真源**是 `@walnut/contract` 的 `DESKTOP_LOCAL_PORTS = [47821, 47822, 47823]`。
  桌面主进程**按顺序尝试绑定**，第一个成功的端口就是本轮 loopback 的 origin（既是壳内 admin 的页面
  origin，也是 Web 的发现 origin）。冲突时静默试下一个，日志只打端口号与跳过原因，不弹窗打断用户。
- 端口选择**落盘前**要在目标 Windows 版本执行
  `netsh int ipv4 show excludedportrange protocol=tcp` 核对：Hyper-V / WSL / Docker 会保留 TCP 段，
  绑定时报 `WSAEACCES`。命中排除段就**记录并跳过**；若整组都命中、需要换一组连续高位端口，
  必须**同时改 contract 与文档**，**不得**在运行时随机挑选。Linux / macOS 用 `ss -ltn` /
  `lsof -iTCP` 做同样核对。
- 三个端口**全部绑定失败**时，只允许回退到 `port = 0` 承载壳内页面（深链仍可用），同时把
  「本地发现不可用」显式记入日志与诊断信息。**不得**用一个随机端口冒充发现端口——Web 探测不到它，
  静默随机只会制造「有时能发现、有时不能」的假象。
- 开发 / 企业内网可用 `DESKTOP_LOCAL_PORTS` 覆盖（逗号分隔，最多三个）；生产壳不允许网页修改端口。
- 既有结论保留：静态根、SPA history fallback、MIME 白名单、`/api` / `/socket` 各自可配上游、
  Set-Cookie 去 Domain、Host / X-Forwarded-* 适配都不变；本文只替换「端口从哪里来」。

## Decision 2: 本地发现面只提供只读握手与唤醒

在同一台 loopback 上新增三个 `/v1/desktop/**` 路由，**它们不进入业务认证链**：

| 端点                 | 方法 | 作用           | 请求                      | 响应                           |
| -------------------- | ---- | -------------- | ------------------------- | ------------------------------ |
| `/v1/desktop/hello`  | GET  | 只读存在性探测 | 无参数                    | `{ protocol, instanceId, ts }` |
| `/v1/desktop/intent` | POST | 唤醒桌面端     | `{ intentId, challenge }` | `202 { accepted: true }`       |
| `/v1/desktop/health` | GET  | 运维 / 冒烟    | 无                        | `{ ok: true }`                 |

- `protocol` 固定为 `walnut-desktop-local-v1`（contract 常量 `DESKTOP_LOCAL_PROTOCOL`）；
  `instanceId` 是**本次进程**的随机标识（不落盘、不跨启动复用），只用于让 Web 确认「响应的是同一个
  桌面实例」，不是设备 id。
- `/v1/desktop/hello` **不返回**账号、邮箱、`deviceId`、token、verifier 或构建版本；只有协议名、
  实例 id 与时间戳。
- `/v1/desktop/intent` 只把 `intentId + challenge` 这两个**公开值**投递给主进程唤醒；它
  **不查询 intent 详情、不判身份、不签任何东西**。详情必须由桌面端带自己的 AT 去后端取。
- **不读、不设任何 cookie**；不返回 `Set-Cookie`；不读 `Authorization`。
- 所有响应：`Cache-Control: no-store`、`X-Content-Type-Options: nosniff`、移除 `Server` 头；
  未知路径统一 404；无目录列表、无调试页；请求体上限 4KB；只接受 `application/json`；
  单请求超时 2s。
- 这三个端点与 `/api` / `/socket` 反代**分离**：永不转发上游，也不因为命中 loopback 就注入
  `admin-desktop` 身份。

## Decision 3: Host / Origin / Sec-Fetch-Site / PNA / OPTIONS / 限流边界

| 检查             | 规则                                                                                              | 目的                                                      |
| ---------------- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `Host`           | 精确等于 `127.0.0.1:<实际端口>` 或 `localhost:<实际端口>`（端口参与比较）                         | 防 DNS rebinding；拒绝 `0.0.0.0` 与其它 loopback 服务借道 |
| `Origin`（POST） | 精确命中白名单：生产 admin origin + 开发 `http://localhost:<admin 端口>`；缺失即拒绝              | 防任意网页调用 loopback                                   |
| `Origin`（GET）  | 只对白名单回 `Access-Control-Allow-Origin`；不回 `*`、不带 credentials、加 `Vary: Origin`         | CORS 只挡读取，服务端仍要自己判                           |
| `Sec-Fetch-Site` | 记录 `cross-site` / `same-site` / `none`；POST 为 `cross-site` 或现代 Chromium 下缺失时记安全日志 | 浏览器侧信号，只做检测 / 告警，**不作为唯一控制**         |
| `Content-Type`   | POST 必须 `application/json`                                                                      | 阻止表单 / `text/plain` 简单请求                          |
| 自定义头         | 必须 `x-walnut-client: admin-web`                                                                 | 强制 preflight；简单 CSRF 无法伪造                        |
| 方法             | 只允许 GET（只读）与 POST（JSON）                                                                 | 减少攻击面                                                |
| `OPTIONS`        | 显式 204 + allow methods / headers + `Access-Control-Max-Age`，只对白名单                         | 预检必须成功，且不向未知 Origin 泄漏能力                  |
| PNA              | 可对白名单回 `Access-Control-Allow-Private-Network: true`                                         | 兼容旧版 Chromium；它不是安全控制                         |
| 限流             | 按 Origin + 本地源计数                                                                            | 防弹窗轰炸与端口探测                                      |
| Cookie           | 一律不读、不设                                                                                    | 避免 CSRF 与第三方 cookie 语义                            |

Web 侧探测纪律：

- 只在用户点击「使用本机桌面端登录」的**同步回调**里探测；页面加载时不得自动探测。
- 三个端口**并行**探测，单端口超时约 700ms，总预算 1.5s 内必须给出「未发现」。
- 拿到 `hello` 后必须核对 `protocol`；多个端口都响应但 `instanceId` 不一致时，视为「不是同一
  桌面实例」，按不可信处理，不得把 `intentId` 发给它们。
- `navigator.permissions.query({ name: 'loopback-network' })` 只用于 UX 提示；Firefox / Safari 抛
  `TypeError` 时必须 catch，不能当成「权限被拒」。
- LNA 不可用、权限被拒、端口不通、`hello` 不匹配，全部走深链；**失败后不循环重试**。
- loopback 用 HTTP（`127.0.0.1` 是 potentially trustworthy 的安全上下文）；**不做自签名 HTTPS**，
  也不放开 `certificate-error`。

## Decision 4: Ed25519 设备密钥与 `auth_device_key`

- 算法 **Ed25519**（Node `crypto` 原生）。私钥经 `safeStorage.encryptString` 加密后写入
  `app.getPath('userData')` 下的专用文件，只在主进程内存中解密使用；**renderer 永远拿不到私钥、
  文件路径或原始 IPC 通道**。
- 分平台存储：
  - Windows：`safeStorage` 走 DPAPI（按 OS 用户 + 机器绑定）；文件再用 userData 目录的 NTFS ACL
    限制到当前用户。**不要把它描述成 POSIX `0600`**——Windows 没有该语义。
  - macOS：Keychain + 文件 `0600`。
  - Linux：`safeStorage.getSelectedStorageBackend()` 返回 `basic_text` 时**默认禁用设备登录**
    （提示改用深链以外的登录方式），不静默存明文；`kwallet` / `gnome_libsecret` 时文件 `0600`。
- 公钥用 base64url 原始字节；`keyId = base64url(sha256(publicKey))` 的前段。`alg` 固定
  `ed25519`（contract 常量 `DESKTOP_DEVICE_KEY_ALG`），存储标识固定 `safeStorage`
  （`DESKTOP_DEVICE_KEY_STORAGE`）。
- 公钥注册到 `auth_device_key`（迁移与 repo 在 H4，端点在 D1）：

| 列                                           | 类型                 | 说明                                                              |
| -------------------------------------------- | -------------------- | ----------------------------------------------------------------- |
| `id`                                         | uuid PK              | uuidv7（沿用仓内口径）                                            |
| `device_id`                                  | text NOT NULL        | 服务端签发的 `d1_` 设备 id                                        |
| `key_id`                                     | text NOT NULL        | 公钥摘要，唯一                                                    |
| `public_key`                                 | text NOT NULL        | base64url 原始公钥                                                |
| `device_label`                               | varchar(64) NULL     | 用户可读设备名（注册时清洗：去控制字符 / 截断）；**不另建设备表** |
| `alg`                                        | varchar(16) NOT NULL | `CHECK (alg IN ('ed25519'))`                                      |
| `status`                                     | varchar(16) NOT NULL | `CHECK (status IN ('active','rotated','revoked'))`                |
| `user_id`                                    | uuid NULL            | 最后一次批准的用户（审计 / 展示，松引用）                         |
| `created_at` / `last_used_at` / `revoked_at` | timestamptz          | 生命周期                                                          |

- 部分唯一索引保证「同设备只有一个 active key」；`revoked` 不可复活。表属于 auth 基础设施，
  **不进数据权限 RLS 覆盖**（与 `auth_refresh_token` 同口径），只由 auth 模块以系统通道读写。
- 注册 / 轮换 / 吊销 / 列表的身份要求由内核元数据声明（`@RequireRealm(admin)` +
  `@RequireClientType([admin-desktop])`）；轮换要求旧 key 签名或重新登录。
- 批准 / 拒绝的签名载荷固定为换行分隔的 UTF-8 文本：

```text
walnut-device-approve-v1
<intentId>
<challenge>
<decision: approve|deny>
<issuedAt: epoch ms>
```

服务端校验顺序：`keyId` 属于 `AT.deviceId` 且 `status='active'` → 票 `state=ATTACHED` 且
`attach` 的 user / device / realm 与 AT 一致 → `challenge` 与票内一致、`issuedAt` 在 ±60s 内、
`now <= attachDeadline` → Ed25519 验签通过 → 状态机迁移。任何一步失败都 fail-closed。

- 密钥是**设备**身份；账号由确认时渲染层的 AT 决定（主进程没有会话，也不接收账号）；
  共享机器上不同 OS 用户各自 `userData` 与 `safeStorage`，天然隔离。

## Decision 5: summary 由服务端签名，桌面主进程验签后才展示

- 主进程从 loopback / 深链只拿 `intentId + challenge`，随后**自己**（Electron `net.fetch` 或内置
  HTTPS 客户端）请求 `POST /auth/device/intent/summary`，**不带 cookie、不带 AT**。
- 摘要载荷字段固定（顺序即签名顺序）：`v`、`intentId`、`challenge`、`origin`、`uaLabel`、`region`、
  `matchCode`、`createdAt`、`expiresAt`。`v` 当前为 `2`（contract `DESKTOP_SUMMARY_VERSION`；
  v2 移除了 v1 里仅在 ATTACHED 后出现的 `confirmer.userNameMasked`）。
- 摘要端点是**匿名端点**：只凭 `intentId + challenge` 就能取到，因此载荷刻意不含账号（连掩码
  都不含）、`userId`、token、verifier 或 `deviceId` —— 不让拿到这两个公开值的人看到账号信息。
  账号掩码只出现在已认证的 `detail` 响应里（渲染层自己展示），**不进入桌面确认框**。
- 签名算法 **Ed25519**（contract `DESKTOP_SUMMARY_SIGN_ALG`）；签名对象是
  `DESKTOP_SUMMARY_SIGN_CONTEXT + '\n' + canonicalJson(payload)`，其中 context 为
  `walnut-desktop-summary-v1`，canonical JSON 是按上述字段顺序、无空白的 UTF-8 文本。
  `sig` 为 base64url。摘要私钥只进服务端 secret，公钥随桌面端构建内置并支持轮换。
- 主进程**验签并核对** `intentId` / `challenge` / `expiresAt` 与本次收到的一致后，才展示站点、
  浏览器、地点、6 位短码与时间。摘要端点不返回账号（原文 / 掩码）、`userId`、token、verifier，
  也不写 `sys_log_auth`；`attach` 只影响状态机（`approve` 需要），不改变摘要字段。
- **renderer 不得伪造展示字段**：IPC 只暴露 `onDeviceIntent(cb)`、`confirmDeviceIntent(intentId, decision)`、
  `notifyDeviceIntentAttached(intentId)` 三个最小能力；`confirmDeviceIntent` 的任何额外
  `origin` / `account` / `matchCode` 参数一律忽略，主进程不把 renderer 传来的字符串拼进对话框。
- 主进程维护「已下发但未处理」的 intent 内存集合（含 `challenge` / `expiresAt` / 摘要 fingerprint）；
  renderer 只能对集合内的 intent 请求签名，集合项在过期 / 终态 / 拒绝后清除。
- 原生确认框：`dialog.showMessageBox`（`noLink: true`，`cancelId` 指向拒绝），默认按钮 = 拒绝，
  60s 超时自动拒绝；确认需显式点击。
- **降级**：摘要取不到 / 验签失败 / 已过期时，对话框只显示 `intentId` 与「无法验证来源，拒绝」，
  不显示任何 renderer 提供的站点 / 账号 / 短码；记 `device_summary_unavailable` 审计事件。
  该路径的钓鱼风险登记在专项计划的残余风险里，不因降级而接受 renderer 字段。

## Decision 6: 深链是首期主路径，loopback 是增强，失败逐级降级

- **D4a（深链-only）先交付**：Web 创建 intent → `walnut-admin://auth/device?intent=<intentId>&challenge=<challenge>`
  → 桌面解析、聚焦、原生确认 → Web 轮询 `claim` → 会话。它不需要 CORS、LNA、固定端口，也不依赖
  Web 能读 loopback。
- **D3 / D4b（loopback 探测）是增强**：只在深链闭环之后条件批准；未上线不影响 D4a。
- 降级链：loopback 不可达 / LNA 拒绝 / `hello` 不匹配 → 深链；深链无反应（3s 超时提示）→
  密码或 OTP。**深链只能在唤起时证明「有人点了」，不能证明桌面端已在运行**。
- URL 只放公开值：`intentId` / `challenge` / ticket；**不把 verifier / AT / RT / sessionKey 放进 URL**。
  桌面端日志只打 `path + ref`（摘要前 8 字节），不打完整 URL / query / fragment。
- 开关：桌面侧 `DESKTOP_LOCAL_API=0` 关闭 loopback 发现（保留深链）；服务端
  `app.auth.deviceLogin=0` 让入口隐藏、`/auth/device/*` 返回 50301。两个开关都必须能独立回滚。

## Alternatives considered

- **维持 ADR 0040 的随机端口 + 深链告知端口**。深链本身是主通道，看起来不需要固定端口；但 Web 在
  用户点击前 / 点击时无法知道随机端口，浏览器也读不到本地文件，「已通知桌面端」的体验与
  `hello` 存在性探测都做不了。随机端口保留为「三个固定端口全部失败」时的壳内页面回退，不承担发现。
- **单一固定端口**。实现最简单、Web 不用回退探测；但一个端口被占用就彻底失去发现能力，
  同机进程抢注的代价也最大。至少配两个回退端口，代价只是 Web 并行探测。
- **独立固定发现服务 + 随机主端口（两套 loopback）**。隔离性更好：暴露给网页的固定端口只跑
  `hello` / `intent`，承载 admin dist 与 `/api` 反代的主端口仍可随机。代价是第二套 Host / Origin /
  限流 / 生命周期与第二份端口状态，安全评审面翻倍；而 `hello` 能提供的「同一实例」证明并不要求
  同端口。本轮选择**单服务 + 固定端口**，把「固定端口可被同机进程抢注 / 探测」登记为残余风险；
  若后续要求隔离，再按本备选拆出。
- **自签名 HTTPS loopback**。浏览器对自签名证书直接 `ERR_CERT_AUTHORITY_INVALID`，没有「继续访问」
  旁路；安装 CA 的成本与跨平台不可控性都高。`http://127.0.0.1` 本身是安全上下文，保持 HTTP。
- **设备私钥放 renderer / localStorage / 明文文件**。renderer 的 XSS 可以直接导出长期设备身份，
  违背「私钥只在主进程」；`basic_text` 后端下静默落明文同样不可接受，因此 Linux 该后端默认禁用
  设备登录。
- **不新增 summary，只显示 `intentId`**。少一个签名端点与密钥轮换面；但用户无法核对站点与短码，
  钓鱼风险显著上升。它只作为摘要端点不可用时的**降级**，不作为主路径。
- **renderer 提供展示字段、主进程直接渲染**。省掉主进程直连与验签；但恶意 renderer 可以把 A 站点
  伪装成 B 站点，原生确认框失去意义，直接否决。
- **深链 URL 携带 verifier / token**。省掉 claim 轮询；但 URL 会进浏览器历史、日志与崩溃报告，
  verifier 泄露即可换会话，直接否决。

## Consequences

- 正面：Web 可以在用户点击后真正发现本机桌面端；固定端口让 e2e / curl 可以稳定验收；设备密钥把
  「允许」绑定到具体设备并可轮换 / 吊销；原生确认框只展示服务端签名摘要，renderer 伪造无效；
  单服务方案复用 ADR 0040 已有的 Host / cookie / 反代基础设施。
- 负面：固定端口可预测，同机恶意进程可以抢注（发现降级到深链）或伪装 `hello`（只能拿到公开的
  `intentId` / `challenge`，拿不到 verifier / token）；Windows 排除段会让端口组随环境变化，
  需要落盘前核对并记录；`auth_device_key` 增加一张表与迁移；Linux `basic_text` 后端下设备登录不可用。
- 中性：端口列表与协议常量进 `@walnut/contract`，三端与 e2e 共用一份；`DESKTOP_LOCAL_PORTS` 覆盖
  只影响开发 / 企业内网；`instanceId` 每次启动变化，不承担持久身份。
- 约束：固定端口列表只许有 contract 一个真源；本地发现端点不得判身份、不得读 / 设 cookie、
  不得转发上游；摘要展示字段只能来自服务端签名；所有失败必须降级到深链，再降级到 OTP / 密码；
  新增反代前缀或本地路由仍要过 Host / Origin / 限流 / upgrade 语义的安全评审。

## Implementation Progress

- 2026-12-12：`packages/platform-any/contract/src/desktop.ts` 落地固定端口、本地路径、协议名、
  summary / 设备密钥常量与 `IWalnutAdminDesktop*` 类型。H2 / H4 / D1 / D3 的**决策阻塞**解除，
  实现仍按批次顺序推进；D0 的 summary 签名与服务端校验消费同一份常量。
- H1 / H2 / H4 的实现不在本文范围；ADR 只记录决策，不表示代码已完成。

## Related

- [ADR 0040 桌面壳 loopback 集成](./0040-desktop-shell-loopback-integration.md) — 本文部分取代其随机
  端口决策，其余反代与安全结论保留
- [ADR 0039 多端客户端选型](./0039-multi-end-client-selection.md) — 桌面端 Electron 与本地 dist 主形态
- [自建扫码 + 本机桌面端一键登录计划](../plans/self-built-qr-device-login-plan.md) — 状态机、端点、
  错误码与批次验收
- [仓库现状评估](../plans/self-built-qr-device-login-repo-assessment.md) — 推荐边界：深链先、loopback 后
- [桌面端套壳计划](../plans/desktop-app-plan.md) — 壳的生命周期、安全清单与分发
- [本机桌面端一键登录调研](../industry-research/nearby-device-one-click-login-research.md) —
  端口策略对比、PNA / LNA 行为与端点最小契约
- [后端安全与 guard 链](../backend/modules/security.md) — `realIp`、cookie、签名与 UA 白名单
- [错误码基线](../backend/permissions/error-codes.md) — `40050–40066` 的 device 错误码
