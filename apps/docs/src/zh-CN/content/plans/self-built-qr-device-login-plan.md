# 自建扫码登录 + Web 发现本机桌面端一键登录：实施计划

> **状态：主路径已完成；D4b 已实现；Q4 / Q5 正式 won't-do；Q-App 由中立 QR 取代（2026-12-17 最终收口）**。
> 已完成：H0–H4、Q0–Q3、D0–D3、D4a、M0a、M0b、M1、M2（自动化；D4a Web 侧真实 e2e 已补（目标 run 4 passed），
> 小程序 DevTools automator 10/10（含扫码 mock）；OS 深链 / Electron 原生确认与真机相机 / 相册等人工证据待补）。
> **2026-12-17 追记**：D4b loopback 探测 UI / 诊断 / 兜底页修复已实现（ADR 0049；真实 Chromium LNA 弹窗仍是人工
> 发布门禁）；**Q-App 不另建独立 app 站点**，app realm 扫码由 admin-web 双域 + 中立票 + 同域确认覆盖（O-01 / O-16）；
> **Q4 SSE / Q5 抗截图正式 won't-do**（O-19，理由 / 触发条件见决策记录）；**M3（商店 / 真机矩阵 / 发布）** 按所有者
> 决定本轮不做商店发布，真机验收走移动端清单 / AU-22 人工发布门禁。**K7c 已放开确认端：
> `admin-web` / `admin-desktop` / `miniapp` / `mobile-app` 的 admin 会话都可确认，app 会话按同域矩阵确认 app 票；
> `admin-mobile` 已完全删除（无兼容层）。** 正文中的 `admin-mobile`
> 是立项时的历史设计值（M0a/M0b/M2 的实施记录），K7c 后不再签发；现役统一 `mobile-app`。
> 本文保留范围、共享原语、接口、批次、验收与回滚；正文中「blocked / 暂缓 / backlog / 未开始」为立项 / 评估期历史
> 状态，最终状态以本追记与 [最终收口计划](./auth-permission-audit-final-closure-plan.md) 为准。
>
> **定位**：把[自建扫码登录调研](../industry-research/self-built-qr-login-research.md)、
> [本机桌面端一键登录调研](../industry-research/nearby-device-one-click-login-research.md)与
> [仓库现状评估](./self-built-qr-device-login-repo-assessment.md)的结论落成**可分批执行的计划**。
> 「为什么」在两篇调研与评估篇；本篇只写「做什么、按什么顺序、怎么验、怎么退」。
>
> **依赖与边界**：
> [Auth 内核重构计划](./auth-kernel-refactor-plan.md)（**K0–K6，硬前置**；本计划所有端点批次在
> **K4 契约冻结前保持 `blocked`**，接口引用见「Auth 内核衔接」节）；
> [App realm 登录计划](./auth-app-realm-otp-plan.md)（账号域、`sys_user_identity`、小程序 OTP/密码，
> **不在本计划实施**，只作为「扫码端不能是 app realm」的判据）；
> [Auth R3 多实例计划](./auth-r3-multi-instance-observability-plan.md)（事件总线与 SSE 跨实例，
> 本计划 P1 的 SSE 依赖它）；[多端认证升级计划](./auth-multi-client-upgrade-plan.md)（realm /
> clientType / 端策略真源）；[桌面端壳实施计划](./desktop-app-plan.md)（壳形态、生命周期、
> Windows-first）。
>
> **Auth 内核重构是硬前置**（所有者 2026-12-12 补充约束）：权限模块反复 review 出问题的根因是
> Realm / 端 / 会话判定点分散。本计划**不新增散落 Guard、不在端点里手写 realm 比较、
> 不复制 `resolveClientContext` / `assertEndpointClientAllowed` 一类判定**；端点一律用统一的
> **AuthContext + `RequireRealm` / `RequireClientType` / `Public` 声明式元数据**表达。
> 端点批次排在 Auth 内核重构之后，衔接细节见下方「Auth 内核衔接（前置约束）」节。
> 纯本地能力（固定端口、深链解析、设备密钥原语、契约常量、admin-mobile 数据面）写成独立前置批次，
> 不夹带任何 auth 判定。
>
> **本次修订（Review 后）**：H0 补齐错误码五层生成物与验收；M0b 明确 Risk / CAP / Sign 原生
> 预认证通道并重估成本；桌面原生确认框只信任服务端签名摘要；D4 拆 D4a（深链 Web UI）与
> D4b（loopback 探测）；K readiness、确认端 realm、动态允许集、admin-mobile 维护任务、e2e
> 常量镜像、DTO 形状、M2 相机、exchange CAP、TTL 边界全部落到正文与验收。
>
> **所有者已拍板（2026-12-12，本文按此执行，不再论证）**：
>
> 1. 自建扫码先服务 **admin-web**；扫码端必须是 **admin realm** 的已登录客户端；手机 APP 扫码
>    新增 **`admin-mobile`** clientType，不复用 `admin-desktop` / `mobile-app`。
> 2. 设备发现只做 **Web/浏览器发现本机桌面端 + 一键登录**；不做 LAN 其他设备、不做 mDNS/UDP。
> 3. 小程序 `app-user` **不扫 admin-web**；跨 realm 绑定是后续独立议题，不进入本计划。
> 4. 小程序登录 = 账号密码（手机/邮箱标识）+ 手机/邮箱 OTP；微信 legacy 默认关闭（另计划）。
> 5. Web 扫码确认后签发 **admin-web** 的 AT/RT（RT 走 HttpOnly cookie，AT 仅内存）；
>    桌面端经 loopback 发起时是 **admin-desktop** 会话，同一规则的另一端。
>
> **2026-12-14 后续（K7c）**：上面第 1 条拍板的 `admin-mobile` 载体已被
> [账号定 realm（K7）计划](./auth-realm-from-account-plan.md) 完全移除（无兼容层，不再签发）；
> 现役确认端是 `admin-web` / `admin-desktop` / `miniapp` / `mobile-app` 的 **admin 会话**，
> app 会话仍被拒绝。正文中的 `admin-mobile` 只作历史设计值。
>
> **一句话目标**：用**一套 Redis 状态机**承载「扫码 ticket」与「本机 intent」两种一次性票据，
> 让 admin-web 能在「已登录 admin realm 设备确认」后拿到自己的会话，让 Web 能在本机桌面端
> 用户当面确认后一键登录；扫码端与桌面端**永远拿不到 Web 的 RT**，且不新增第二套会话。

## 0. 结论速览

- **两条链路、一套原语**：QR ticket 与 device intent 共用 `login intent` 状态机（创建 → 绑定
  确认端 → 批准 → 原子消费），只在「载体、确认端、兑换凭据」三处分叉；不复制两套 Lua。
- **判定面统一**：所有端点用 AuthContext + `Public` / `RequireRealm` / `RequireClientType`
  声明，**不在 QR / device 模块里复制 realm 比较与端白名单**；端点批次排在 Auth 内核重构之后。
  不依赖判定的能力（契约、状态机、固定端口、深链、设备密钥原语、admin-mobile 数据面）先做。
- **端点批状态（2026-12-13 设计快照；2026-12-17 最终更新）**：K4 已满足，`Q1` / `D0` / `D1` / `D2` / `D3` / `D4a` /
  `Q2` / `Q3` / `M0b` 已落地（自动化）；**D4b 已于 2026-12-17 实现**（ADR 0049）；**Q4 / Q5 正式 won't-do**（O-19）；
  **Q-App 由中立 QR 取代**（不建独立 app Web 站点）；`M1` / `M2` 已落地，`M3` 商店发布本轮不做、真机按 AU-22。
  本文保留「K4 前一律 blocked」的原始排期约束作为历史口径；现状以本追记、页头与「Auth 内核衔接」的批次表为准。
- **最小技术闭环（不依赖移动端、不依赖 loopback）**：`H0` + `Q0` + `H1` + `H4` + `D0` + `D1` +
  `D2`（**D0/D1/D2 在 K4 之后**）—— Web 创建 intent → 打开 `walnut-admin://auth/device` →
  桌面主进程取服务端签名摘要 → 原生确认框 → 主进程签名 → 壳内 admin 渲染层调 approve →
  Web 用 verifier 调 claim → 拿到 admin-web AT/RT。**D2 本身可演示（集成测试 / 手工 harness），
  但外部 Web 入口在 D4a**。这条闭环不引入 CORS / LNA / 固定端口 / 摄像头。
- **产品可用顺序**：桌面一键登录先以 **D4a（深链-only Web UI）** 灰度；**D4b（loopback 探测）**
  依赖 D3，条件批准、后置。扫码（Q 系列）后端与 Web UI 已落地；**2026-12-14 K7c 后**确认端改为
  `miniapp` / `mobile-app` 的 admin 会话（`admin-mobile` 已完全移除），admin-web 二维码已是正式能力
  （app 会话仍拒绝、Q-App 未开始）。
- **不造第二套会话**：兑换/领取只调 `AuthSharedService.generateAuthTokens`，`clientContext`
  取票据里服务端写入的 `web.clientType`；RT 只经 `AuthCookieService.setRTJtiCookie` 写 HttpOnly
  cookie；不新增 token 类型、cookie 名、session 表。
- **明确不做**：小程序 app-user 确认 admin-web；把 ticket / verifier 放 URL / query / 日志；
  自签名 HTTPS loopback；零点击自动批准；用进程内 Map 保存票据状态；为扫码新增
  `qrcode` / `wechat` 这类 clientType（登录方式落 `sys_log_auth.type`，不是端）；
  **在主进程原生确认框里展示 renderer 提交的站点 / 账号 / 短码**（展示载荷只认服务端签名摘要）。

## 1. 范围与不变量

### 1.1 realm / clientType 矩阵

| 端                 | clientType             | realm | 本计划中的角色                         | RT 交付                               |
| ------------------ | ---------------------- | ----- | -------------------------------------- | ------------------------------------- |
| 管理后台浏览器     | `admin-web`            | admin | 发起扫码 / 发起一键登录 / 最终登录的端 | HttpOnly cookie                       |
| 桌面壳（loopback） | `admin-desktop`        | admin | 一键登录的确认端；也可作 QR 确认端     | HttpOnly cookie（loopback host-only） |
| 管理员手机 APP     | `admin-mobile`（新增） | admin | QR 扫码确认端；自己的登录会话          | body（原生端无 cookie jar）           |
| 小程序             | `miniapp`              | app   | **不参与**（跨 realm 明确不支持）      | body                                  |
| 现有移动端骨架     | `mobile-app`           | app   | **不参与**（不改造为 admin）           | body                                  |

`getRealmByClientType` 仍是唯一映射；客户端只自报 clientType，realm 由服务端推导。

**`admin-mobile` 与 `apps/mobile-app` 包的关系**：复用现有 `apps/mobile-app` 壳（Vue + Vite +
Capacitor），**包名不变**；但该壳内所有带认证的请求必须固定发送
`x-client-type: admin-mobile`（常量集中在 `fetch-client.ts` + `clientType.ts`），**禁止**把
`mobile-app` 作为请求端类型发进 admin 链路。`mobile-app` 仍是 app realm 的历史端类型，只用于
老会话 / 老数据；任何 admin 端点收到 `x-client-type: mobile-app` 一律 40122。M1 的端到端测试
必须断言实际 header 是 `admin-mobile`，而不是包名。

### 1.2 信任边界

```mermaid
flowchart LR
  subgraph Browser["浏览器进程（不可信）"]
    W["admin-web 登录页<br/>公网 origin"]
  end
  subgraph Host["用户本机（同机；本机进程之间互不可信）"]
    L["桌面 loopback<br/>127.0.0.1:固定端口"]
    DR["壳内渲染层<br/>admin SPA，已登录"]
    D["桌面主进程<br/>原生确认 / Ed25519 私钥<br/>服务端摘要公钥"]
    K[("safeStorage<br/>设备私钥")]
  end
  subgraph Cloud["后端（唯一权威）"]
    A["Login Intent API<br/>/auth/qr/* · /auth/device/*"]
    R[("Redis<br/>intent 状态 / 限流")]
    P[("PostgreSQL<br/>auth_device_key / RT 行 / sys_log_auth")]
  end
  W -- "创建 intent / ticket（device cookie + Origin）" --> A
  W -- "唤醒（只带 intentId + challenge）" --> L
  L -- "IPC" --> D
  D --- K
  D -- "GET summary（TLS + 服务端签名）" --> A
  D -- "只读请求上下文（intentId + challenge）" --> DR
  DR -- "detail / attach / approve（AT + 签名）" --> A
  W -- "status / claim / exchange" --> A
  A --- R
  A --- P
```

要点：

- **loopback 只是「同机」通道，不是身份**。请求到达 loopback 只说明来自同一台机器，任何本机
  进程/网页都能访问；身份由「后端签发的 intent + 桌面端设备私钥 + 用户原生确认」共同成立。
- **浏览器不可信**：页面可能被 XSS、恶意扩展、钓鱼站仿冒。loopback 响应、二维码内容都不能被
  当作身份。
- **桌面主进程是本地信任锚**：私钥只在主进程内存与 `safeStorage` 中，原生对话框不可被网页仿冒。
  **确认框展示的站点 / 浏览器 / 地点 / 短码只来自主进程直接向服务端取得的签名摘要**（或
  `intentId`-only 降级），不接受 renderer 经 IPC 提交的展示载荷。
- **壳内 renderer 不可信**：它只能带自己的 AT 调 detail / attach / approve，不能决定原生
  对话框显示什么；恶意 renderer 伪造站点 / 账号 / 短码时，主进程显示的服务端摘要不会跟着变。
- **后端是唯一权威**：intent 状态、设备公钥、绑定关系、会话签发都在服务端；客户端自报的
  `webDeviceId` / `clientType` 只用于一致性校验，不用于签发决策。

### 1.3 不变量（实施与评审的机械判据）

| 编号 | 不变量                                                                                                                                              | 违反时的表现                                                                                                 |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| I1   | 只有 admin realm 端能确认 admin-web：`realm === 'admin'` 且 clientType 在显式允许集合内                                                             | 40122 / 40121（40137 归身份解析点，不在本链路抛）；不得只依赖 `AUTH_REALM_ENFORCE`（默认观察）               |
| I2   | ticket / intent 只证明「哪台设备在请求登录」，**不携带任何令牌**；唯一签发点是 `exchange` / `claim`                                                 | 票据被截图也换不到会话                                                                                       |
| I3   | 确认端永远拿不到 Web 的 AT / RT / sessionKey；confirm / approve 响应只有状态字段                                                                    | DTO 无 token 字段；测试断言字段不存在                                                                        |
| I4   | ticket 只走 POST body / URL fragment / 深链 fragment；不进 query / path；不进日志、埋点、Referrer                                                   | nginx access log 无 ticket；深链日志只有 path + digest                                                       |
| I5   | Web RT 只走 HttpOnly cookie；AT 只在内存；不写 `localStorage` / `sessionStorage` 的 AT 槽                                                           | 刷新页面靠 `/auth/refresh` 恢复                                                                              |
| I6   | 单 Web 设备同一时刻只有一个活跃 intent；一个 ticket 只能换一个会话                                                                                  | 重复创建返回现有票；重复兑换 40052                                                                           |
| I7   | 所有状态迁移在 Redis 单键 Lua 内完成；没有进程内状态；Redis 故障 fail-closed                                                                        | 多实例不 split-brain；Redis 挂了 5xx                                                                         |
| I8   | 不新增 token / cookie / session 类型；不手写 JWT、不直写 RT 行                                                                                      | code review + integration 断言 RT 行 `client_type` / `realm`                                                 |
| I9   | 任何深链 / loopback 唤醒都**只弹确认，不自动批准**                                                                                                  | 深链处理函数不调用 approve                                                                                   |
| I10  | loopback 本地端点不读 / 不设 cookie、不返回账号 / token / deviceId 明文                                                                             | CORS 不回 `*`，不带 credentials                                                                              |
| I11  | 默认策略 `onNewLogin=reject`：已存在现役 admin-web 会话时 40109，不静默顶号                                                                         | 客户端显式提示「先退出 / 换账号」                                                                            |
| I12  | 审计与日志只记 digest / 枚举 / id，不记 ticket、verifier、token、手机号、邮箱原文                                                                   | 日志 canary 测试                                                                                             |
| I13  | 开关未开启时入口不可见、**所有 QR / device 端点**返回 50301（含已发出的 ticket）、**不渲染假二维码**                                                | QR 组件在拿不到 ticket 时只显示占位说明；已发 ticket 的 status / exchange / claim / detail / attach 也 50301 |
| I14  | 每个 intent 都必须有服务端生成的 **6 位** `matchCode` 并同时展示在发起端与确认端                                                                    | 确认页无短码即视为实现不完整                                                                                 |
| I15  | 确认端 realm 写入票值；`exchange` / `claim` 消费前**显式校验** `attach.realm === 'admin' && approve.realm === 'admin'`，不依赖 `AUTH_REALM_ENFORCE` | app realm 确认端即使绕过端点元数据也换不到 admin 会话                                                        |
| I16  | 桌面主进程原生确认框的展示载荷只来自**服务端签名摘要**（主进程直连 API）；renderer 经 IPC 提交的展示字段一律忽略                                    | 恶意 renderer 不能伪造站点 / 账号 / 短码诱导确认                                                             |
| I17  | `AUTH_QR_ALLOW_WEB_CONFIRMER` 在 production 打开时**启动失败**；运行时允许集也不含 `admin-web`                                                      | 生产误开不可能静默生效                                                                                       |

## Auth 内核衔接（前置约束，必须先于端点批次）

> 本节是所有者 2026-12-12 补充的硬约束：权限模块的根因是「Realm / 端 / 会话判定点分散」。
> QR / 设备端点是新的判定面，**不能继续复制散判定**。内核重构由三路架构调研并行推进
> （AuthContext + RealmGuard + AuthPolicyService + 声明式元数据），本计划只消费其契约。

### 判定面归位

- **AuthContext**：请求的 realm / clientType / 是否已认证 / 设备 / 会话 / 策略来源，全部由内核
  解析一次，端点只读，**不自己解析 header/body/query**。
- **声明式元数据**：端点用 `@Public`、`@RequireRealm(...)`、`@RequireClientType([...])` 表达
  身份要求；step-up / 签名 / CAP / 设备要求由 `AuthPolicyService` 按端策略裁决，端点不手写
  `if (realm !== 'admin')`、不手写白名单、不挂 `VisitorDeny` 一类散 Guard。
- **AuthPolicyService**：`require_sign` / `require_cap` / `require_mfa` / `onNewLogin` 继续按端
  策略生效；QR / device 不能成为绕过策略的旁路。

### K readiness contract（本计划冻结消费的接口）

> K 的最终命名以 [`auth-kernel-refactor-plan.md`](./auth-kernel-refactor-plan.md) 为准；本节把
> 本计划**实际依赖的字段、装饰器语义、policy 决策与错误码 owner** 固定下来。K 改这些接口 =
> 改本计划的集成契约，必须先更新 K 与本节的对应行，再允许端点批开工。

**批次与 K 阶段的依赖（K4 已满足；状态为 2026-12-14 口径）**：

| 本计划批次                             | 需要的 K 阶段                                       | 状态                           | 说明                                                                                                                    |
| -------------------------------------- | --------------------------------------------------- | ------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| H0 / H1 / H2 / H4 / Q0 / M0a           | 无（K0 可并行，但不得 import K 的运行时）           | 已完成                         | 契约 / 本地能力 / 状态机 / 数据面已落地                                                                                 |
| Q1 / D0 / D1 / D2 / D3 / D4a / Q2 / Q3 | **K4**（元数据全量 + enforce 契约冻结）             | 已完成（自动化）               | 端点 / Web UI / 审计限流已落地；D4a Web 侧真实 e2e 已补（4 passed）；真机扫码与 OS 深链 / Electron 原生确认人工证据待补 |
| D4b                                    | K4                                                  | 已实现（2026-12-17，ADR 0049） | 显式点击渐进增强 / 诊断 / 兜底页修复已落地；真实 LNA 弹窗 / OS 深链 / SmartScreen 为 AU-22 人工发布门禁                 |
| Q4                                     | K4 + R3-B1                                          | 正式 won't-do（O-19）          | SSE 非关键路径，轮询是 P0；事件总线虽就绪但无强体验需求，未来另立项                                                     |
| M0b                                    | **K3 + K4 + K 的 admin-mobile 预认证 CAP 契约扩展** | 已完成（自动化）               | Risk / CAP / Sign 原生预认证与 admin-mobile CAP override 已落地                                                         |
| M1 / M2                                | M0b 之后                                            | 已完成（自动化）               | App 登录 / 扫码确认代码已落地；小程序 DevTools automator 10/10（含扫码 mock）；真机相机 / 相册待补                      |
| M3                                     | M2 之后                                             | 未开始                         | 商店 / 真机矩阵 / 发布链                                                                                                |

**本计划读取的 AuthContext 字段**（只读；写入者见 K §1.2.2）：

| 字段                                                                            | 用途                                       | 空值语义                                                       |
| ------------------------------------------------------------------------------- | ------------------------------------------ | -------------------------------------------------------------- |
| `declaration.clientType` / `declaration.valid` / `declaration.derivedRealm`     | 匿名入口端允许集、40099 判定               | `null` = 未声明；非法值 `valid=false`，端点不得自行解析 header |
| `device.deviceId` / `device.source` / `device.verified` / `device.state`        | Risk / CAP / Sign 原生预认证、设备维度审计 | `null` = 无设备；`verified=false` 不得跳过 CAP                 |
| `subject.userId` / `subject.sessionId` / `subject.realm` / `subject.clientType` | 确认端绑定、票内 attach、验签身份          | 受保护端点缺失 = 40101（内核已判，端点不兜底）                 |
| `session.realm` / `session.clientType`                                          | 会话一致性展示 / 审计                      | 缺失按内核 40101                                               |
| `realmFacts.consistent`                                                         | 跨 realm 拒绝的前置事实                    | `false` 按内核 40121/40122，端点不重算                         |
| `policy.entry` / `policy.subject` / `policy.source`                             | 端策略展示、CAP/Sign/MFA/onNewLogin 输入   | 读失败由内核按最严档位处理，端点不回落                         |

**本计划依赖的装饰器语义**（K0–K4 用正交装饰器；K6 若提供 `@Auth` 复合语法糖，只做等价映射）：

| 装饰器 / 元数据                                           | 语义                                                                       | 本计划使用点                                            |
| --------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------- |
| `@Public({ reason })`                                     | 允许匿名；`reason` 必填；RealmGuard 用声明 + 端点允许集                    | 所有匿名 QR / device 端点                               |
| `@RequireRealm('admin')`                                  | 已认证 subject 的 realm 必须为 admin；与 `realmFacts` 一致                 | scan / confirm / detail / attach / approve / deny / key |
| `@RequireClientType([...])`                               | 匿名时校验声明端，已登录时校验 `subject.clientType`；空数组 fail-closed    | 所有 QR / device 端点                                   |
| `@NativePreAuth()`                                        | **仅登录入口**：匿名 native 可免签 + 走 `evaluateCapPreAuth`；不是全局免签 | OTP / OPAQUE / MFA 登录入口（M0b）                      |
| `@RequireStepUp({ level, type })`                         | 敏感操作二次验证；由 `SensitiveGuard` 执行                                 | confirm / approve（按端策略；`stepUpTicket`）           |
| `@CapFree({ reason })` / `@Auth({ cap: 'login-intent' })` | 显式 CAP 意图；K0–K4 用前者，K6 sugar 用后者；登记 owner / reason / 过期   | `exchange` / `claim`（见 §3.1、§7.3）                   |

**AuthPolicyService 的决策面**（方法名以 K 最终契约为准，语义如下）：

| 决策                        | 本计划依赖的输入                                    | 本计划期望的输出                                                           |
| --------------------------- | --------------------------------------------------- | -------------------------------------------------------------------------- |
| `evaluateEntry`（匿名入口） | declaration + 端点允许集 + entry policy             | allow / 40099 / 40122                                                      |
| `evaluateAccess`（已登录）  | subject + realmFacts + 端点元数据 + subject policy  | allow / 40121 / 40122                                                      |
| `evaluateRefresh`           | AT + 会话 + RT 行 + 端点元数据                      | allow / 40102 / 40121                                                      |
| `evaluateDevice`            | policy.requireDevice + context.device               | requireDevice / 40605                                                      |
| `evaluateCapPreAuth`        | declaration + `device.verified` + policy.requireCap | requireCap / skip（仅 app realm native 四条件 + realm floor，见 K §1.5.3） |
| `evaluateSign`              | policy.requireSign + 登录态 + 端点意图              | requireSign / `@NativePreAuth` 匿名免签                                    |
| `evaluateStepUp`            | 端点敏感级 + subject + device                       | level / operationType / supportedMethods                                   |
| `evaluateOnNewLogin`        | policy.onNewLogin + 现役会话                        | reject / replace / allow（exchange 预检用）                                |

> **admin-mobile 的 CAP 缺口（必须在 K 冻结前解决）**：K §1.5.3 的 realm floor 只允许
> `declaredRealm === app` 进入 native CAP 例外，`admin-mobile` 是 admin realm，**不会**因为
> `require_cap=false` 自动跳过。K 需要新增一个**显式 override / policy intent**（限定
> admin-mobile 登录入口，带 owner / reason / expiresAt；条件仍是 `device.verified` +
> `policy.requireCap=false` + `policyReadFailed=false`）。本计划把 M0b 标 `blocked` 直到
> 该契约落地；不在 QR / device / 移动端手写豁免。

**错误码 owner（本计划只消费，不抢 owner）**：

| 码            | owner                                   | 本计划使用点                            |
| ------------- | --------------------------------------- | --------------------------------------- |
| 40099         | RealmGuard（匿名声明）                  | 非法 clientType（QR / device 匿名端点） |
| 40121 / 40122 | JWT 内核 / RealmGuard                   | 身份不一致 / 端点不允许该端             |
| 40109         | 登录策略（exchange/claim 预检）         | 同设备已有现役 admin-web 会话           |
| 40119         | SensitiveGuard                          | step-up 未通过                          |
| 40137         | 身份解析点（B2 落地后）；**本计划不抛** | 跨 realm 登录，不是确认端错误           |
| 40050–40066   | LoginIntent service（本计划新增）       | QR / device 票与设备密钥错误，见 §2.10  |

**固定 Guard 顺序（K §1.7）**：`IP → Security → Device → Risk(pre) → Cap(pre) → JWT → Realm →
Risk(post) → Cap(post) → MFA → Sign → Lock → Authorization（K5）→ Throttler →
方法级 Functional / VisitorDeny / Sensitive`。本计划不使用方法级散 Guard；原生登录入口只靠
`@NativePreAuth` + policy，不把 `Device` / `Risk` / `Cap` / `Sign` 挪出全局管线。

**动态允许集必须写进 K 契约**：`AUTH_QR_ALLOW_WEB_CONFIRMER` 不能靠静态
`@RequireClientType([...])` 字面量。K 需提供以下任一等价能力，并由本计划在 Q1 消费：

- `@RequireClientTypeFromProvider('qr-confirmer-allow-list')`：RealmGuard 运行时从 provider
  取允许集；或
- `AuthPolicyService.resolveAllowedClientTypes(declaration, endpointMeta)`：把 env / 端策略合并
  成允许集，RealmGuard 只读结果；或
- `@AllowClientTypeFromEnv('AUTH_QR_ALLOW_WEB_CONFIRMER')`：元数据声明 env 名，K 负责解析。

无论哪种，**生产门禁**：`NODE_ENV=production` 且 `AUTH_QR_ALLOW_WEB_CONFIRMER` 为真时启动失败；
运行时允许集在 production 永不含 `admin-web`。e2e / 本地栈可显式打开，且必须有测试证明
「生产误开 → 启动失败 / 端点拒绝」。K 未提供该能力前，Q1 不允许用自定义 Guard 绕过。

### 本计划端点的声明式形态（语义固定，装饰器名以内核最终契约为准）

| 端点                                                               | 身份语义     | 目标声明                                                                                                                 | 端点内禁止                                         |
| ------------------------------------------------------------------ | ------------ | ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| `/auth/qr/ticket`                                                  | 匿名         | `@Public({ reason })` + `@RequireClientType([admin-web, admin-desktop])`                                                 | 手写 clientType 比较 / 自造 realm                  |
| `/auth/qr/status`                                                  | 匿名         | `@Public` + 同上                                                                                                         | 同上                                               |
| `/auth/qr/scan`                                                    | 已登录 admin | `@RequireRealm(admin)` + 动态允许集（`admin-desktop` / `admin-mobile`，e2e 可加 `admin-web`）                            | 手写 realm 比较 / 散挂 VisitorDeny                 |
| `/auth/qr/confirm`                                                 | 已登录 admin | 同上 + `@RequireStepUp`（按策略）                                                                                        | 同上                                               |
| `/auth/qr/cancel`                                                  | 匿名         | `@Public` + `@RequireClientType([admin-web, admin-desktop])`                                                             | 同上                                               |
| `/auth/qr/exchange`                                                | 匿名         | `@Public` + `@RequireClientType([admin-web, admin-desktop])` + CAP 意图 `login-intent`；会话按票内 `web.clientType` 签发 | 固定写 `admin-web` / 手写 realm 判定               |
| `/auth/qr/events`（P1）                                            | 匿名         | `@Public` + 设备维度元数据                                                                                               | 自造频道鉴权                                       |
| `/auth/device/intent` `.../status` `.../claim`                     | 匿名         | `@Public` + `@RequireClientType([admin-web, admin-desktop])` + CAP 意图 `login-intent`                                   | 手写 device cookie 判定                            |
| `/auth/device/intent/summary`                                      | 匿名         | `@Public` + `@RequireClientType([admin-desktop])`；只给主进程读签名摘要（不含账号）                                      | 返回账号（原文 / 掩码）/ userId / token / verifier |
| `/auth/device/intent/detail` `.../attach` `.../approve` `.../deny` | 已登录 admin | `@RequireRealm(admin)` + `@RequireClientType([admin-desktop])`                                                           | 手写 realm / 白名单                                |
| `/auth/device/key` `.../rotate` `.../revoke` `.../list`            | 已登录 admin | 同上                                                                                                                     | 同上                                               |

`AUTH_QR_ALLOW_WEB_CONFIRMER` **只能通过上面的动态 provider** 把 `admin-web` 加进 scan/confirm
允许集（e2e / 本地），不改变 realm；生产启动失败（见上）。

### 过渡映射（内核未落地时不得开工端点批）

| 现状原语                                           | 目标归属                            | 过渡规则                                                   |
| -------------------------------------------------- | ----------------------------------- | ---------------------------------------------------------- |
| `resolveClientContext(req)`                        | AuthContext                         | 端点不再直接调用；由内核注入                               |
| `assertEndpointClientAllowed(ctx, [...])`          | `@RequireClientType([...])`         | 不允许在新 controller 里出现                               |
| `user.realm !== getRealmByClientType(ct)` 手写比较 | `@RequireRealm` / AuthPolicyService | 不允许出现在 QR / device 模块                              |
| `@WalnutAdminGuardSignFree` / `SignFreeNative`     | 端策略（AuthPolicyService）         | 由内核按 clientType 决定；端点不自行豁免                   |
| `AuthRequestOriginGuard` 单独挂载                  | 内核统一 Origin / CSRF 策略         | 若内核尚未接管，可临时保留既有守卫，但**不复制其判定逻辑** |
| `VisitorDeny` 等散 Guard                           | 元数据 + 策略                       | 新端点一律不挂                                             |

### 阻塞规则

- **K 未落地**：只允许开工「无 HTTP 判定的前置批次」——契约常量与错误码、Redis intent
  状态机、桌面固定端口与本地通道、深链解析与 IPC、设备密钥原语、admin-mobile 的数据面
  （clientType / realm 映射 / DB CHECK / 策略种子）。
- **K4 未冻结**：Q1 / D0 / D1 / D2 / D3 / D4a / D4b / Q2 / Q3 / Q4 状态写 `blocked`，
  **不是「可并行」**；K4 冻结后按 §7.2 顺序开工。
- **K3 未覆盖 native 预认证，或 K 未给出 admin-mobile 的 CAP 契约**：M0b 继续 `blocked`；
  不得在 QR / device / 移动端模块里自造 `CapFreeNative` / `SignFreeNative` / `RiskNative`
  或手写 Risk 读取逻辑。K §1.5.3 的 realm floor 当前只允许 app realm 走 native CAP 例外；
  `admin-mobile` 需要 K 的显式扩展（见 §5.2）。
- 若内核重构最终命名（`RequireRealm` / `RequireClientType` / `Public` / AuthContext 字段）与
  本文不同，**以内核契约为准**；本文只固定语义与不变量，不固定装饰器拼写。
- 内核重构若顺带提供「匿名 + 设备 + 原生免签」的统一表达，原生签名参数化随内核一起落地，
  本计划不再单独改 `SignGuard`（见 §7.6 的说明）。

## 2. 共享原语：login intent 状态机

### 2.1 两类票的差异（同一实现，三处分叉）

| 维度         | QR ticket                                                                                | device intent                                           |
| ------------ | ---------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| 载体         | 二维码字符串（前端渲染，内容含 ticket）                                                  | `intentId` + `challenge`（loopback / 深链）             |
| Web 侧秘密   | ticket 本身（同时是查找凭据）                                                            | `verifier`（只存 hash，只在 Web 内存）                  |
| 确认端       | 任意 admin realm 已登录端（`admin-mobile`；e2e 可临时 `admin-web`）                      | 绑定 `desktopDeviceId` + 设备私钥签名                   |
| 确认端 realm | scan / confirm 写入 `attach.realm`，approve 写入 `approve.realm`；兑换前显式校验 `admin` | 同左；approve 前校验 AT 的 realm                        |
| 确认端点     | `/auth/qr/scan` → `/auth/qr/confirm`                                                     | `/auth/device/intent/attach` → `/approve`               |
| 兑换凭据     | ticket + Web `DEVICE_ID` cookie + Origin                                                 | `intentId` + verifier + Web `DEVICE_ID` cookie + Origin |
| 审计维度     | `sys_log_auth.type='qrcode'`                                                             | `sys_log_auth.type='device'`（新增）                    |

两类票在 Redis 里是**同一种值形状**（`kind` 区分），因此限流、tombstone、并发、审计骨架全部共用。

### 2.2 状态与迁移

```mermaid
stateDiagram-v2
  [*] --> PENDING: 创建（写入 kind / web / origin / matchCode）
  PENDING --> ATTACHED: QR scan / 桌面 attach（绑定确认端 userId+deviceId+sid）
  ATTACHED --> APPROVED: QR confirm / 桌面 approve（可 step-up）
  ATTACHED --> DENIED: 拒绝
  PENDING --> CANCELLED: Web 取消 / 换票
  ATTACHED --> CANCELLED: Web 取消
  APPROVED --> CONSUMING: exchange / claim 抢占（Lua CAS + owner 租约）
  CONSUMING --> CONSUMED: 签发成功
  CONSUMING --> CONSUMED: 租约过期（下一次访问收敛，fail-closed；不回到 APPROVED）
  CONSUMING --> APPROVED: 签发失败回滚（仅同 owner、租约内）
  PENDING --> EXPIRED: attachDeadline 到期 / 键 TTL
  ATTACHED --> EXPIRED: attachDeadline 到期 / 键 TTL
  APPROVED --> EXPIRED: claimDeadline 到期 / 键 TTL
  CONSUMED --> [*]
  DENIED --> [*]
  CANCELLED --> [*]
  EXPIRED --> [*]
```

允许迁移的机械表：

```text
PENDING   -> ATTACHED | CANCELLED | EXPIRED
ATTACHED  -> APPROVED | DENIED | CANCELLED | EXPIRED
APPROVED  -> CONSUMING | CANCELLED | EXPIRED
CONSUMING -> CONSUMED | APPROVED（仅同 owner 且租约内）
CONSUMING 租约过期 -> CONSUMED（fail-closed；任何 late exchange/claim 见 40052 / 40062）
CONSUMED / DENIED / CANCELLED / EXPIRED -> 终态
```

`confirm`（QR）与 `approve`（device）也必须校验 `attachDeadline`：状态仍是 ATTACHED 但已过
attach 窗口时，返回 40051 / 40061（明确过期），而不是继续批准。`attachDeadline` 只约束
「绑定确认端」，不约束批准后的 `claimDeadline`。

### 2.3 时间窗口与 TTL（可配置，P0 先常量）

| 项                                             | 建议值                                                                      | 判据                                                                                     |
| ---------------------------------------------- | --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `attachDeadline`（创建后可扫码/attach 的窗口） | 创建 + 120s                                                                 | 够扫码 + 看清确认页；比 Telegram 宽松，比「几分钟」抗截图                                |
| `claimDeadline`（批准后可兑换的窗口）          | 批准 + 60s                                                                  | 发起端通常在前台；超过一分钟要求重来                                                     |
| 键硬上限 `expiresAt`                           | `max(createdAt + 180s, claimDeadline + 10s)`；批准时在 Lua 内原子延长到该值 | 覆盖最晚批准 + 兑换；**不能固定写 created+180**，否则 119s 批准只剩 1s 兑换              |
| `CONSUMING` 租约                               | 10s                                                                         | 只覆盖一次 token 签发的网络 + DB 时间                                                    |
| `CONSUMED` tombstone                           | 600s                                                                        | 拒绝重放、给出「已使用」提示、支持审计关联                                               |
| `DENIED` / `CANCELLED` tombstone               | 120s                                                                        | 让发起端看到明确终态而不是「未知票据」                                                   |
| 单 Web 设备活跃票                              | 1 个                                                                        | 重复创建幂等返回现有票；`replace=true` 时先取消旧票；索引指向的票已过期 / 终态时直接替换 |

时间一律用服务端 `Date.now()` 传入 Lua（不用客户端时间、不依赖脚本内 `TIME`）。

**边界判据**：attach 在 119s 成功、120s 拒绝、121s 拒绝；approve 在 119s 成功时，
`expiresAt` 至少为 `approvedAt + claimTtl + 10s`；`claimDeadline` 到期后 `expiresAt` 仍可再
保留 10s 用于返回「已过期」而不是「未知票据」。测试用注入时钟覆盖 119/120/121s 三档。

### 2.4 Redis 键族

| Key                               | 值                            | TTL                        | 用途                                                                                   |
| --------------------------------- | ----------------------------- | -------------------------- | -------------------------------------------------------------------------------------- |
| `AUTH:INTENT:{<idHash>}:STATE`    | JSON（见 §2.5）               | 随状态：硬上限或 tombstone | 票据主状态；键里只有 SHA-256，没有 ticket / verifier 原文                              |
| `AUTH:INTENT:{<idHash>}:VERIFIER` | `sha256(verifier)` 的十六进制 | 与票同 TTL                 | device 流专用；claim / status 用它做等长 hex 比较（Lua 无 `timingSafeEqual`，见 §2.6） |
| `AUTH:INTENT:{<idHash>}:ATTEMPTS` | 整数                          | 与票同 TTL                 | 确认端绑定失败 / verifier 猜测计数，达上限直接删票                                     |
| `AUTH:INTENT:{<idHash>}:EXCHANGE` | `sha256(code)`（P1 可选）     | 60s                        | 仅在 owner 决定引入独立 exchange code 时使用；P0 不建                                  |
| `AUTH:INTENT:WEB:{<webDeviceId>}` | `{ idHash, kind, expiresAt }` | 300s                       | 单设备活跃票索引；也是「过期 vs 未知」的判据                                           |
| `AUTH:INTENT:RATE:<scope>:<id>`   | 整数                          | 窗口长度                   | 跨实例限流计数（见 §2.8）                                                              |

命名说明：

- `idHash` = `sha256(ticket)`（QR）或 `sha256(intentId)`（device），统一十六进制；
  **键里不出现任何原文凭据**。
- 键前缀沿用 `WALNUT_CACHE_`（`APP_CACHE_PREFIX` 覆盖）。前缀拼键目前是 `cache.service.ts`
  的模块内私有函数，本计划第一步把它提成可复用函数（见 H0），避免 QR 服务复制一份前缀逻辑。
- **独立命名空间 + 缓存保护**：`AUTH:INTENT:` 与普通读穿缓存分开；同时在
  `apps/server/libs/cache/src/cache-protected.ts` 增加「受保护键前缀」集合
  （`WALNUT_ADMIN_CACHE_PROTECTED_KEY_PREFIXES`，含 `AUTH:INTENT:`），让监控 API 的
  `assertDeletable` / `clear()` 拒绝清理票据键。判据：运维点「清缓存」不能删掉正在流程中的票；
  单测覆盖「monitor delete / clear 跳过 AUTH:INTENT:*」。
- `{<idHash>}` 的花括号是给未来 Redis Cluster 预留的同 slot 标记；当前单实例不需要，
  但**现在就用这个形状**，避免将来迁移键名。
- 所有键都有 TTL；禁止把票据塞进无界 List/Set，禁止滑动 TTL。

### 2.5 票值形状

```jsonc
{
  "v": 1,
  "kind": "qr", // qr | device
  "state": "PENDING",
  "createdAt": 1760000000000,
  "attachDeadline": 1760000120000,
  "claimDeadline": null,
  "expiresAt": 1760000180000,
  "matchCode": "482103", // 固定 6 位数字，服务端生成，仅用于人眼比对
  "challenge": "<base64url>", // device 流：唤醒通道携带的公开随机值，参与签名；qr 流为 null
  "consumingOwner": null, // CONSUMING 时写入请求 owner（租约），成功后清空
  "web": {
    "deviceId": "d1_...",
    "clientType": "admin-web", // 服务端解析后写入；兑换时以它为准
    "origin": "https://admin.example.com",
    "uaLabel": "Chrome 142 / macOS",
    "region": "中国 上海", // 可选，粗粒度
    "ipHash": "<sha256>",
  },
  "attach": null, // ATTACHED 后写 { userId, realm, deviceId, clientType, sid, at }
  "approve": null, // APPROVED 后写 { userId, realm, method, at }
  "version": 0,
}
```

禁止写入：AT / RT / sessionKey / signKey / verifier 原文 / 精确 IP / 手机号 / 邮箱 / 角色清单。
`uaLabel` 由服务端从 UA 清洗生成（长度、字符集），不回显原始 UA。`attach.realm` /
`approve.realm` 是服务端从 AT / 会话推导的值，兑换前必须显式为 `admin`（见 I15）。

### 2.6 Lua CAS 契约

所有迁移用参数化脚本（禁止拼 Lua 字符串），走 `EVAL` / `EVALSHA` 并在 `NOSCRIPT` 时回落。

```text
transition(idHash, expectState, nextState, patchJson, nowMs, deadlineField, tombstoneTtl)
  -> "OK:<version>" | "CONFLICT:<state>" | "EXPIRED" | "MISSING"

consume(idHash, webDeviceId, verifierHashOrNull, nowMs, owner, leaseMs)
  -> "OK:<version>" | "CONFLICT:<state>" | "EXPIRED" | "MISMATCH" | "MISSING"
```

语义要求（评审逐条对）：

1. 读 → 校验 `state` → 校验 deadline（`attachDeadline` 或 `claimDeadline`）→ 合并 patch →
   `version + 1` → 写回 → 重设 TTL，全部在脚本内。
2. `consume` 额外校验 `web.deviceId === 请求 deviceId`；device 流还要校验 verifier 哈希。
   **Lua 内没有 `crypto.timingSafeEqual`**：`VERIFIER` 键只存 `sha256(verifier)` 的 64 位十六进制，
   脚本内做**等长 hex 字符串比较**（先判长度再逐字节）；这不等价于密码学常量时间，但 verifier
   是 256-bit 随机值、猜测面在限流与 40060 统一码之后，敏感比较不使用用户口令。该限制在代码注释
   与评审清单中注明，不能写成「已做 timingSafeEqual」。
3. 抢占写 `state=CONSUMING` 与 `consumingOwner=<owner>`；成功签发后再 `CONSUMING -> CONSUMED`；
   失败回滚只在 `owner` 相同时允许。**租约过期后不得回滚到 APPROVED**：下一次访问看到
   `CONSUMING` 且 `now > leaseUntil` 时，按 `CONSUMED` 收敛（fail-closed），避免「签发已成功但
   状态被改回可兑换」的双发窗口。
4. 脚本不生成随机数、不读时钟、不做网络 IO：`nowMs` / owner / 随机值都由应用传入。
5. `MISSING` 与 `EXPIRED` 要能区分：先查 `AUTH:INTENT:WEB:<webDeviceId>` 索引，索引指向的票
   已过期 → 可返回「过期」；索引不存在 → 返回通用「无效」，避免枚举。

### 2.7 绑定关系

| 绑定                                 | 写入时机                             | 校验点                                        | 失败语义                                                  |
| ------------------------------------ | ------------------------------------ | --------------------------------------------- | --------------------------------------------------------- |
| Web `deviceId`                       | 创建                                 | status / claim / exchange / cancel            | 40056（device 流用 40060 通用码）                         |
| Web `clientType`                     | 创建（服务端解析）                   | 兑换签发                                      | 请求声明与票不一致 → 40121                                |
| Web `origin`                         | 创建                                 | 兑换前的 Origin 守卫 + 确认页展示             | 40000（跨站）                                             |
| 确认端 `userId` / `deviceId` / `sid` | 首次 scan / attach                   | confirm / approve                             | 40054 / 40063                                             |
| 确认端 `realm`                       | 首次 scan / attach；approve 再次写入 | exchange / claim 消费前显式校验 `=== 'admin'` | 40054（QR）/ 40062（device），不依赖 `AUTH_REALM_ENFORCE` |
| 确认端 `clientType`                  | 首次 scan / attach                   | 确认 + 审计                                   | 40122（端点不允许该端；40137 不在此链路抛）               |
| 设备公钥                             | 注册时                               | approve 验签                                  | 40064 / 40065                                             |

确认端在 attach 后换账号、换设备、会话被 refresh 轮换（`sid` 变）都按 fail-closed 拒绝，
要求重新扫码 / 重新发起；**不自动把「同 userId 新会话」当成同一确认端**。

### 2.8 限流（Redis 维度，跨实例）

| 端点              | 维度                  | 建议                            | 超限                  |
| ----------------- | --------------------- | ------------------------------- | --------------------- |
| 创建              | `deviceId`            | 5 / 分钟；同时只允许 1 个活跃票 | 42901 / 40057         |
| 创建              | IP（摘要）            | 20 / 分钟                       | 42901                 |
| status            | `deviceId`            | 40 / 分钟                       | 42901 + `Retry-After` |
| scan / attach     | `userId` + `deviceId` | 10 / 分钟                       | 42901                 |
| scan / attach     | 单票不同确认端        | 3 次                            | 40053 / 40063         |
| confirm / approve | `userId` + 单票       | 10 / 分钟 / 3 次                | 42901 / 40052         |
| claim / exchange  | `deviceId` + IP       | 10 / 分钟 / 30 分钟             | 42901                 |
| 全站              | IP                    | 300 / 分钟                      | 42901                 |

实现：新增 `LoginIntentRateService`，用现有 `AppTechCacheService.incr(key, ttl)`（INCR + EXPIRE
同一 Lua）计数；不依赖进程内 `@nestjs/throttler`（多副本会按副本数放大）。`@WalnutAdminDecoratorThrottle`
仍可叠加，作为单实例兜底。

### 2.9 幂等矩阵

| 操作              | 重复请求                   | 结果                                          |
| ----------------- | -------------------------- | --------------------------------------------- |
| 创建              | 同设备在窗口内再创建       | 返回现有票（幂等）；`replace=true` 先取消旧票 |
| status            | 任意次                     | 幂等；返回 state / version / 掩码账号         |
| scan / attach     | 同 userId + deviceId + sid | 幂等返回上下文；不同绑定 → 40053 / 40063      |
| confirm / approve | 同绑定且已 APPROVED        | 幂等返回 APPROVED；已 CONSUMED → 40052        |
| cancel            | 任意次                     | 非终态 → CANCELLED；终态返回当前终态          |
| exchange / claim  | 并发                       | Lua 单赢家；第二个 40052 / 40055              |
| 版本号            | 每次成功迁移 +1            | 客户端只接受更大版本，丢弃乱序事件            |

### 2.10 错误码（契约新增，编号需 contract 评审）

| 码    | 名称                             | 触发                                                | 客户端动作               |
| ----- | -------------------------------- | --------------------------------------------------- | ------------------------ |
| 40050 | `QR_TICKET_INVALID`              | 票据不存在 / 格式错 / 未知                          | 刷新二维码               |
| 40051 | `QR_TICKET_EXPIRED`              | 明确过期（仅绑定设备可见）                          | 刷新                     |
| 40052 | `QR_TICKET_STATE_CONFLICT`       | 状态不允许（已消费 / 已拒绝 / 已取消）              | 重新发起                 |
| 40053 | `QR_TICKET_ALREADY_SCANNED`      | 已被其它确认端绑定                                  | 取消重来                 |
| 40054 | `QR_TICKET_SCANNER_MISMATCH`     | 确认端用户 / 设备 / 会话与绑定不一致                | 重新扫码                 |
| 40055 | `QR_EXCHANGE_INVALID`            | 兑换凭据无效 / 已用（P1 code 场景）                 | 重新扫码                 |
| 40056 | `QR_EXCHANGE_DEVICE_MISMATCH`    | 兑换设备不是创建票的 Web                            | 不要在其它设备兑换       |
| 40057 | `QR_TICKET_LIMIT`                | 活跃票或尝试次数超限                                | 稍后 / 取消旧票          |
| 40060 | `DEVICE_INTENT_INVALID`          | intent 不存在 / verifier 不匹配（统一，不区分原因） | 重新发起                 |
| 40061 | `DEVICE_INTENT_EXPIRED`          | 明确过期                                            | 重新发起                 |
| 40062 | `DEVICE_INTENT_STATE_CONFLICT`   | 状态不允许 / 已领取                                 | 重新发起                 |
| 40063 | `DEVICE_INTENT_ALREADY_ATTACHED` | 已被其它桌面端绑定                                  | 换一台设备或在原设备完成 |
| 40064 | `DEVICE_SIGNATURE_INVALID`       | 签名缺失 / 不匹配 / `issuedAt` 越窗                 | 重新确认                 |
| 40065 | `DEVICE_KEY_INVALID`             | 公钥未注册 / 已吊销 / 算法不支持                    | 重新注册设备密钥         |
| 40066 | `DEVICE_KEY_CONFLICT`            | 同设备已有 active key                               | 走轮换                   |

复用：40109（已有现役会话）、40119（step-up）、40121（realm / 端不一致）、40122（端点不允许该端）、
42901、50301（开关关闭）。40137 归身份解析点（B2 落地后才进 contract）；本链路不抛，也不拿它
当确认端错误的兜底码。

枚举防护：未知票据一律 40050 / 40060；只有持有匹配 `DEVICE_ID`（QR）或 verifier（device）的
发起端才能看到 40051 / 40052 / 40061 的细分。

40058 / 40059 预留不用：step-up 复用 40119，避免同一语义出现两个码。

**错误码五层同步（H0 的机械验收，任一漏项都会表现为演练 50000 / 客户端无文案 / 门禁红）**：

1. **contract**：`response-code.ts` 加 40050–40066（不含 40058/40059），更新 contract 快照；
2. **异常类 / 异常入口**：exceptions 的 `business/login-intent.ts` 新增 15 个
   `WalnutAdminException*`（继承 `WalnutAdminExceptionBadRequest` / `Forbidden` 的既有基类），
   并从 exceptions 的 barrel 导出；仓内没有独立「异常工厂」，`ErrorMap` 就是统一的按码
   实例化入口（下一步）；
3. **ErrorMap**：`apps/server/libs/app-domain/src/error/error.controller.ts` 的 `ErrorMap`
   逐码映射到新异常类（`error-map.drift.spec` 的判据是 contract enum（除 20000）== ErrorMap 键集）；
4. **手抄码表**：`apps/server/apps/api/test/api/app/error/error.api-spec.ts` 的
   `ERROR_MAP_CODES` 加 40050–40066；这是第二份手抄清单，必须与 ErrorMap 同改；
5. **i18n + 生成物**：`response.json`（zh_CN / en_US）各加 15 个码，重新生成
   `i18n.generated.d.ts`；`openapi.json` 重导（响应码 enum 会变）、
   `packages/generated/api-types/src/schema.d.ts` 重生成；错误码文档基线
   `apps/docs/src/zh-CN/content/backend/permissions/error-codes.md` 增加 40050–40066 小节。

> 验收命令见 §13：`pnpm --filter @walnut/server test -- error`（ErrorMap / api-spec）、
> `pnpm walnut contract:i18n`、`pnpm walnut openapi:check`；H0 不含 controller，但生成物与
> 异常类必须在这一批全部落盘，避免 Q1/D0 再补一轮。

### 2.11 审计事件

`AuthAuditService` 新增枚举（值只是审计标签，不新增表）：

| 事件                                        | 触发                         | 字段（不含 secret）                                       |
| ------------------------------------------- | ---------------------------- | --------------------------------------------------------- |
| `login_intent_create`                       | 创建成功 / 失败              | kind、intentRef、webDeviceId、clientType、outcome、reason |
| `login_intent_attach`                       | scan / attach                | 确认端 userId、deviceId、clientType、intentRef、outcome   |
| `login_intent_approve`                      | confirm approve              | 同上 + method（gesture / totp）                           |
| `login_intent_deny`                         | 拒绝                         | 同上 + reason                                             |
| `login_intent_consume`                      | exchange / claim 成功 / 失败 | 发起端 deviceId、clientType、intentRef、outcome、reason   |
| `login_intent_cancel`                       | Web 取消                     | deviceId、intentRef                                       |
| `login_intent_expire`                       | 惰性发现过期                 | intentRef、state                                          |
| `login_intent_reuse`                        | 重放 / 重复兑换              | intentRef、deviceId、reason                               |
| `device_key_register` / `device_key_revoke` | 设备密钥生命周期             | deviceId、keyId（digest）、userId、outcome                |
| `device_signature_invalid`                  | 验签失败                     | deviceId、keyId（digest）、intentRef、reason              |
| `device_summary_unavailable`                | 主进程摘要取不到 / 验签失败  | intentRef、reason（不记 renderer 字段）                   |

`intentRef` = `idHash` 前 12 个十六进制字符。**它不是票据本身**，但能在一轮流程里把
create → attach → consume 串起来；不要写 ticket / verifier / code 原文。

## 3. 扫码链路（QR）

### 3.1 路由与声明式身份要求

| 方法 | 路由                    | 身份语义     | 目标声明（Auth 内核元数据）                                                                   | 关键校验                                                             |
| ---- | ----------------------- | ------------ | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| POST | `/auth/qr/ticket`       | 匿名         | `@Public({ reason })` + `@RequireClientType([admin-web, admin-desktop])` + 设备维度           | `app.auth.qrcode=1`；限流                                            |
| POST | `/auth/qr/status`       | 匿名         | `@Public` + 同上                                                                              | ticket 存在且 `webDeviceId` 匹配；不返回 token                       |
| POST | `/auth/qr/scan`         | 已登录 admin | `@RequireRealm(admin)` + 动态允许集（`admin-desktop` / `admin-mobile`，e2e 可扩 `admin-web`） | 首次绑定确认端；写入 `attach.realm`                                  |
| POST | `/auth/qr/confirm`      | 已登录 admin | 同上 + `@RequireStepUp`（按策略；`stepUpTicket`）                                             | 与 scan 绑定完全一致；校验 `attachDeadline`；`decision` 显式         |
| POST | `/auth/qr/cancel`       | 匿名         | `@Public` + `@RequireClientType([admin-web, admin-desktop])`                                  | 只能取消自己的票                                                     |
| POST | `/auth/qr/exchange`     | 匿名         | `@Public` + `@RequireClientType([admin-web, admin-desktop])` + CAP 意图 `login-intent`        | 票 APPROVED；device 匹配；`attach/approve.realm === admin`；Lua 消费 |
| GET  | `/auth/qr/events`（P1） | 匿名         | `@Public` + 设备维度                                                                          | SSE 只推状态 / 版本；频道键由签名 `deviceId` 派生                    |

- **判定只来自内核**：端点不调用 `resolveClientContext`、不手写 realm / clientType 比较、
  不挂 `VisitorDeny` 一类散 Guard；`@RequireRealm` / `@RequireClientType` 的允许集就是本节
  表格里的值。`AUTH_QR_ALLOW_WEB_CONFIRMER` 只能通过 K 的动态允许集 provider 扩
  scan/confirm，生产打开即启动失败（见「Auth 内核衔接」）。
- **签名 / CAP / 设备要求**由 AuthPolicyService 按端策略裁决：匿名端点沿用现有登录端点的
  匿名边界（登录前没有 signKey），但**不在 controller 里散挂 `SignFree`**；`confirm` 必须
  保持端策略的签名要求，不能借扫码放宽。
- **会话的 clientType 以票为准**：exchange 用票据里服务端写入的 `web.clientType` 重建上下文
  （`realm` 由映射推导），请求自报值只做一致性校验；不一致 40121。不要固定写 `admin-web`，
  否则桌面端会 40121。
- **Origin / CSRF**：由内核统一策略承担；过渡期若内核尚未接管，可保留现有守卫，但 QR 模块
  不复制其判定逻辑。
- **CAP 语义（写进 K 元数据）**：`exchange`（以及 device 的 `claim`）使用 K 的 CAP 意图
  `cap: 'login-intent'`；K0–K4 用 `@CapFree({ reason: 'login-intent-exchange' })` 等价表达，
  K6 的 `@Auth({ cap: 'login-intent' })` 只做语法糖。该意图的判据是「票已 APPROVED + 设备匹配 +
  确认端已登录且显式确认」，不是「匿名端点一律免 CAP」；登记 owner / reason / 过期，不改变
  其它 admin-web 端点的 CAP。Q1 集成测试必须有 **带 CAP token / 不带 CAP token 两条**都通过，
  且普通 admin-web 端点仍要求 CAP。

### 3.2 时序

```mermaid
sequenceDiagram
  autonumber
  participant U as 用户
  participant W as Web（admin-web）
  participant A as Auth API
  participant R as Redis
  participant S as 确认端（admin-mobile）
  U->>W: 打开登录页，切到「扫码登录」
  W->>A: POST /auth/qr/ticket（DEVICE_ID cookie + Origin）
  A->>R: SET NX intent（PENDING / 120s 窗口 / webDeviceId / matchCode）
  A-->>W: ticket + expiresAt + matchCode + qrPayload
  W->>U: 渲染二维码 + 短码 + 倒计时
  U->>S: 用 App 扫二维码
  S->>A: POST /auth/qr/scan（Bearer AT + ticket）
  A->>R: Lua CAS PENDING→ATTACHED（绑定 userId/realm/deviceId/sid）
  A-->>S: 站点域名 / 浏览器 / 地点 / 时间 / 短码 / 当前账号
  S->>U: 确认页（默认焦点在「拒绝」）
  U->>S: 确认登录
  S->>A: POST /auth/qr/confirm（decision=approve）
  A->>R: Lua CAS ATTACHED→APPROVED
  loop Web 轮询（1.5s 起，指数退避）
    W->>A: POST /auth/qr/status（ticket）
    A-->>W: state + version + 掩码账号
  end
  U->>W: 点击「进入管理后台」
  W->>A: POST /auth/qr/exchange（ticket + cookie + Origin）
  A->>R: Lua CAS APPROVED→CONSUMING→CONSUMED
  A->>A: generateAuthTokens(..., web.clientType)
  A-->>W: AT + sessionKey + Set-Cookie RT（HttpOnly）
  W->>W: ExecuteCoreFnAfterAuth(at, sessionKey)
```

### 3.3 Web 二维码 UI（替换占位实现）

现有 `apps/admin/src/views/auth/src/common/QR.vue` 的 `getUrl()` 指向示例站点，**必须整体替换**，
不是「改个 URL」。要求：

1. tab 可见时才创建 ticket（`display-directive="show:lazy"` 已保证懒挂载）；创建失败 / 50301
   时显示「扫码登录暂不可用」+「改用密码 / 验证码」，**不渲染二维码组件**。
2. 创建成功才渲染 `WQRCode`，内容为 `qrPayload`；**payload 形状固定为
   `walnut-admin://auth/qr#t=<ticket>`**（ticket 只在 fragment，不进 query / path / Referrer）。
   `ticket` 字段同时返回给当前页面用于 status / exchange，但不得渲染成 URL 或写入存储。
   同时展示 **6 位数字** `matchCode`、剩余有效期倒计时（用服务端 `expiresAt`，不用本地创建时间）。
3. 轮询：`POST /auth/qr/status`，首次 1.5s、之后 2s、失败指数退避，总时长不超过
   `expiresAt + 30s`；收到更大 `version` 才更新 UI。`APPROVED` 时读
   `approved.userNameMasked` 展示掩码账号，不读 ticket / token。
4. `APPROVED` 后**不自动登录**：显示「已确认：<掩码账号>」（`approved.userNameMasked`），
   主按钮「进入管理后台」才调 `exchange`；次按钮「不是我」→ `cancel`。若确认账号与上次登录
   账号不同，额外提示「将切换为 <账号>」。
5. `exchange` 成功后调 `ExecuteCoreFnAfterAuth(accessToken, sessionKey)`；不要自己写 token
   存储，不要读响应里的 `refreshToken`。若端策略要求 step-up，先在确认步骤取得
   `stepUpTicket` 并随 `QrConfirmRequest.stepUpTicket?` 提交；`exchange` 不重复 step-up。
6. 过期 / 拒绝 / 已使用 / 已扫：每种终态都有明确文案与「刷新 / 改用密码」出口；不允许无限转圈。
7. ticket 只存组件内存；刷新页面即丢弃（旧的靠 TTL 过期）；禁止写 `localStorage` / URL / 埋点。
8. 登录路由设置 `Referrer-Policy: no-referrer`、`Cache-Control: no-store`（前台静态头由部署
   层补；桌面 loopback 的静态头已是 no-store）。

### 3.4 确认端 UX（QR）

确认页必须是**服务端数据驱动**，展示顺序按风险感知强度：

| 信息                | 来源                                               | 说明                                                            |
| ------------------- | -------------------------------------------------- | --------------------------------------------------------------- |
| 站点身份            | 服务端按 intent 的 `web.origin` 映射到配置的站点名 | 显示完整域名，不只写产品名                                      |
| 动作                | 固定文案                                           | 「授权这台浏览器登录管理后台」                                  |
| 发起端浏览器 / 系统 | `web.uaLabel`                                      | 服务端清洗后的标签                                              |
| 地点                | `web.region`（粗粒度）                             | 不给精确坐标                                                    |
| 时间 / 剩余         | `createdAt` / `expiresAt`                          | 倒计时用服务端时间                                              |
| 当前确认账号        | AT 对应 profile                                    | 掩码姓名 + 用户名后缀；后端在 `QrScanResponse.account` 返回     |
| 短码                | `matchCode`（6 位数字）                            | 与 Web 屏幕上的短码逐位比对；不匹配时只提示重新核对，不自动拒绝 |
| 安全提示            | 固定文案                                           | 「只确认你自己刚在浏览器上发起的登录」                          |
| 操作                | 主按钮「确认登录」/ 次按钮「不是我，拒绝」         | 默认焦点在拒绝；确认可要求二次点击                              |
| step-up（按策略）   | `QrConfirmRequest.stepUpTicket?`                   | 需要时先完成 40119 流程；ticket 只放 body，不显示、不落盘       |

不展示：AT / RT / sessionKey / 完整 IP / 其它用户信息 / ticket 原文。确认页只看服务端返回的
`QrScanResponse`；`account.userNameMasked` 与 `matchCode` 必须来自服务端，不能由本地路由参数拼。

### 3.5 QRLJacking 与二维码调包

残余风险必须如实写进入口文案与评审结论：**没有就近证明时，被充分话术欺骗的用户仍可能
批准攻击者的浏览器**。缓解组合：

1. 确认页展示站点 / 浏览器 / 地点 / 时间 / 短码；Web 在 `APPROVED` 后要求二次点击。
2. 短 TTL + 一次性 + 单设备单票；`scan` 后 Web 端二维码置灰（不能再次被扫）。
3. 服务端记录确认端 userId / deviceId / clientType，`sys_log_auth` 留痕。
4. 登录页最小依赖、CSP（后续批）、`Referrer-Policy: no-referrer`、`Cache-Control: no-store`；
   二维码在客户端按 ticket 渲染，不走图片 URL。
5. 短码只是人眼比对，**不是密码学因子**；文档与文案不能宣称「已解决钓鱼」。

### 3.6 轮询 P0、SSE P1

- P0 只做 POST 轮询：天然跨实例、无额外基础设施、失败恢复直观。轮询参数由服务端返回
  `pollAfterMs`，客户端按 `429` 的 `Retry-After` 退避。
- P1 的 `GET /auth/qr/events` 依赖 R3 的跨实例事件总线（`auth-r3-multi-instance-observability-plan.md`
  的 B1）。在那之前**不要**用现有 `AppTechSseService` 做跨实例投递（进程内 `Map`）。
- SSE 事件只含 `state / version / expiresAt / intentRef`，**不推 AT / RT / sessionKey**；
  重连后先调 `status` 对齐，再按版本丢弃旧事件。
- 若 R3 事件总线未落地，QR 也能完整工作——SSE 只是延迟优化，不是单点。

### 3.7 `sys_log_auth` 与审计落点

- `exchange` 成功 / 失败各写一条：`type='qrcode'`、`client_type=票里的 web.clientType`、
  `realm='admin'`、`device_id=webDeviceId`、`identifier='qr:<intentRef>'`、`msg` 只放
  i18n 文案 / 枚举（可含确认端 clientType，不含设备名 / 账号 / 地点原文）。
- `AuthAuditService` 事件见 §2.11；`intentRef` 与 `sys_log_auth.identifier` 同一口径，
  便于串联。
- 不给 `status` / `scan` / `confirm` 写 `sys_log_auth`（它们是中间态）；中间态只走
  `[AuthAudit]` 结构化日志。

### 3.8 40109 处理

1. **服务端预检**：`exchange` / `claim` 在抢占 `CONSUMING` 之前读
   `auth_client_policy.onNewLogin` 与「同 user × webDeviceId × admin-web 的现役 RT 行」：
   - `reject` 且现役存在 → 直接 40109，**不消费票据**（用户还能在票有效期内先退出再兑换）；
   - `replace` → 允许消费，由既有策略撤销旧会话；
   - `allow` → 允许并存（受 `maxSessions` 约束）。
2. **客户端**：40109 时不自动重试、不静默登出；显示「该设备已有登录会话」+「退出当前会话」/
   「改用其它账号」；二维码此时通常已过期，提示重新扫码。
3. **不绕过**：不要为了「体验顺滑」在 QR 模块里跳过端策略或手写 replace。
4. **并发**：预检只做快速失败；真正的赢家由 `CONSUMING` 的 Lua CAS + owner 租约裁决。两个
   exchange / claim 并发时只有一个拿到 token，第二个必须 40052 / 40062；预检与消费之间不允许
   用进程内锁冒充原子性。测试用真实 Redis `Promise.all` 覆盖「同票双兑换」与「40109 预检 +
   另一个请求先兑换」两种竞态。

## 4. 桌面发现链路（device intent 一键登录）

### 4.1 组件与职责

| 组件                  | 职责                                                                           | 不做什么                                                                           |
| --------------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| Web 登录页            | 创建 intent；打开深链；轮询 claim；展示状态；降级                              | 不自造 intent；不把 verifier 写 URL；不接触设备私钥；**不向桌面端提供展示载荷**    |
| 后端 Login Intent API | 创建 / 摘要 / 详情 / attach / approve / deny / claim；验签；签发会话；审计限流 | 不信任 loopback 响应；不把 verifier 返回给桌面端；摘要不含账号 / token             |
| 桌面 loopback         | 固定端口；Host/Origin/CORS/JSON/限流；唤醒主进程                               | 不返回账号 / token；不读不写 cookie；不做授权决策                                  |
| 桌面主进程            | 持有私钥；**直连 API 取服务端签名摘要**；原生确认框；签名；深链解析与排队      | 不自动批准；不把私钥 / signKey 暴露给 renderer；**不展示 renderer 提交的展示字段** |
| 壳内渲染层            | 用自己已有 AT 调 detail / attach / approve；展示结果                           | 不签名；不直接决定 intent 内容；不能替主进程决定确认框内容                         |
| 设备密钥存储          | Ed25519 私钥 `safeStorage` 加密；公钥注册                                      | 不存明文；不跨 OS 用户共享                                                         |

### 4.2 时序

```mermaid
sequenceDiagram
  autonumber
  participant U as 用户
  participant W as Web（外部浏览器）
  participant A as Auth API
  participant L as 桌面 loopback
  participant R as 壳内渲染层（已登录）
  participant D as 桌面主进程
  U->>W: 点击「使用本机桌面端登录」
  W->>A: POST /auth/device/intent（cookie + Origin）
  A-->>W: intentId + challenge + verifier + matchCode + expiresAt
  W->>L: POST /v1/desktop/intent（intentId + challenge）
  alt loopback 可达
    L->>D: IPC 唤醒（只带 intentId + challenge）
  else 不可达 / LNA 拒绝
    W->>D: 打开 walnut-admin://auth/device?intent=..&challenge=..
  end
  D->>A: POST /auth/device/intent/summary（intentId + challenge；无 cookie / 无 AT）
  A-->>D: 服务端签名摘要（站点 / 浏览器 / 地点 / 短码 / 过期）
  D->>D: 用内置公钥验签；失败只显示 intentId + 拒绝
  D->>R: IPC 通知（intentId + challenge，仅此）
  R->>A: POST /auth/device/intent/detail（AT + Device + Sign）
  R->>A: POST /auth/device/intent/attach（先绑定，防被其它桌面端抢走）
  R->>D: IPC 通知「已 attach」
  D->>A: POST /auth/device/intent/summary（重取；匿名摘要仍不含账号）
  D->>D: 原生确认框（只显示服务端签名摘要，默认拒绝，60s 超时）
  U->>D: 允许
  D->>D: Ed25519 签名（intentId + challenge + decision + issuedAt）
  D-->>R: keyId + signature + decision
  R->>A: POST /auth/device/intent/approve（keyId + signature）
  loop Web 轮询 claim
    W->>A: POST /auth/device/intent/claim（intentId + verifier + cookie）
    A-->>W: 200 PENDING 或 200 AT + sessionKey + Set-Cookie RT
  end
  W->>W: ExecuteCoreFnAfterAuth
```

**主进程展示数据只信服务端摘要**：主进程从 loopback / 深链只拿 `intentId + challenge`，随后
**自己**（Electron `net.fetch` / 内置 HTTPS 客户端）请求 `POST /auth/device/intent/summary`
（也可以用 GET，但推荐 POST body，避免 `intentId` 进访问日志）。响应带服务端 Ed25519 签名
（私钥在服务端 env，公钥随桌面端构建内置并支持轮换）；主进程验签并核对 `intentId` /
`challenge` / `expiresAt` 后才展示站点、浏览器、地点、短码。摘要是**匿名端点**（只凭
`intentId + challenge` 可取），因此不含账号（连掩码也不含）、`userId`、token、verifier 或
`deviceId`；桌面确认框也不展示账号。**renderer 经 IPC 提交的任何展示字段都不参与对话框**；
摘要取不到 / 验签失败 / 过期时，只显示 `intentId` 与「无法验证来源，拒绝」按钮，并记安全日志。
该降级路径必须在开放决策里登记残余风险（§11 #9）。

**签名在主进程、API 调用在渲染层**的取舍：桌面主进程没有 signKey（会话根密钥只在渲染层内存），
让它直连业务 API 需要把 AT / signKey 跨 IPC 传递，反而扩大暴露面。因此由渲染层调
detail / attach / approve，主进程只调**匿名摘要端点**并签名；服务端会用**自己状态里的值**
重算签名载荷并校验 `intentId / challenge / decision / issuedAt`，不信任渲染层提交的展示字段。
渲染层若替换 intentId，签名与状态不匹配，approve 失败（fail-closed）。

### 4.3 固定端口与本机端点契约

端口列表单一真源放 `@walnut/contract`，**固定顺序 `[47821, 47822, 47823]`**；桌面端按顺序尝试
绑定，冲突时静默试下一个并记日志（日志只打端口号与跳过原因）。`DESKTOP_LOCAL_PORTS` 可覆盖
（逗号分隔，最多 3 个），仅开发 / 企业内网用；生产壳不允许 Web 改端口。Web 并行探测，单端口
超时 ~700ms、总预算 1.5s 内必须给出「未发现」。

**Windows / Hyper-V 排除段**：`[47821, 47822, 47823]` 位于 Windows 动态端口默认区间
（49152–65535）之下，但仍可能被 Hyper-V / WSL 的 excluded port range 占用。落盘前必须在目标
Windows 版本执行 `netsh int ipv4 show excludedportrange protocol=tcp` 核对；若命中排除段，
按同一规则换一组连续高位端口并同步 contract / 文档，不得运行时随机挑选。Linux / macOS
用 `ss -ltn` / `lsof -iTCP` 做同样核对。端口被占用不是安全失败，只是 discovery 降级到深链。

| 端点                 | 方法 | 作用           | 请求                      | 响应                           | 安全要求                                          |
| -------------------- | ---- | -------------- | ------------------------- | ------------------------------ | ------------------------------------------------- |
| `/v1/desktop/hello`  | GET  | 只读存在性探测 | 无参数                    | `{ protocol, instanceId, ts }` | 仅白名单 Origin 返回 CORS；不含账号 / deviceId    |
| `/v1/desktop/intent` | POST | 唤醒确认       | `{ intentId, challenge }` | `202 { accepted: true }`       | JSON + 自定义头 + Origin 白名单；限流；不返回秘密 |
| `/v1/desktop/health` | GET  | 运维 / 冒烟    | 无                        | `{ ok: true }`                 | 最小信息                                          |

所有响应：`Cache-Control: no-store`、`X-Content-Type-Options: nosniff`、移除 `Server` 头；
未知路径 404；无目录列表；请求体上限 4KB；只接受 `application/json`；超时 2s。
**这些端点不查询 intent 详情**——详情必须由桌面端带自己的 AT 去后端取。

### 4.4 CORS / PNA / OPTIONS / Host / Origin 检查清单

| 检查             | 规则                                                                                                      | 目的                                                                                 |
| ---------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `Host`           | 精确等于 `127.0.0.1:<实际端口>`（或 `localhost:<port>`）                                                  | 防 DNS rebinding；拒绝 `0.0.0.0`                                                     |
| `Origin`         | 精确等于配置的 admin 源（生产域名 + 开发 `http://localhost:<admin 端口>`，单一真源在配置）                | 防任意网页调用 loopback                                                              |
| `Origin` 缺失    | 对 POST 拒绝                                                                                              | 浏览器跨源请求一定带 Origin                                                          |
| `Sec-Fetch-Site` | 记录 `cross-site` / `same-site` / `none`；POST 的 `cross-site` 或缺失（现代 Chromium 下）记安全日志并告警 | Origin 可被非浏览器伪造，`Sec-Fetch-*` 是浏览器侧信号；只做检测 / 告警，不作唯一控制 |
| `Content-Type`   | 必须 `application/json`                                                                                   | 阻止表单 / `text/plain` 简单请求                                                     |
| 自定义头         | 必须 `x-walnut-client: admin-web`                                                                         | 强制 preflight；简单 CSRF 无法伪造                                                   |
| 方法             | 只允许 GET（只读）与 POST（JSON）                                                                         | 减少攻击面                                                                           |
| CORS 响应        | 只对白名单 Origin 回 `Access-Control-Allow-Origin`，加 `Vary: Origin`；不回 `*`、不带 credentials         | CORS 只挡读取，不挡请求到达，所以要服务端自己判                                      |
| OPTIONS          | 显式 204 + allow methods/headers + `Access-Control-Max-Age`                                               | 预检必须成功，且只对白名单                                                           |
| PNA              | 对旧版 Chromium 可回 `Access-Control-Allow-Private-Network: true`（仅白名单），但它不是安全控制           | 兼容，不作为边界                                                                     |
| 限流             | 按 Origin + 本地源                                                                                        | 防弹窗轰炸 / 探测                                                                    |
| Cookie           | 一律不读、不设                                                                                            | 避免 CSRF 与第三方 cookie 问题                                                       |

Web 侧探测：

```ts
// 说明：targetAddressSpace 是 LNA 的 fetch 选项，TypeScript DOM 类型尚未内置。
const init = {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-walnut-client': 'admin-web' },
  body: JSON.stringify({ intentId, challenge }),
  cache: 'no-store',
  signal: AbortSignal.timeout(800),
  targetAddressSpace: 'loopback',
} as RequestInit & { targetAddressSpace: 'loopback' }

await fetch(`http://127.0.0.1:${port}/v1/desktop/intent`, init)
```

- 探测只能由「使用本机桌面端登录」按钮的**同步点击回调**触发；页面加载时不得自动探测
  （既无必要地触发 LNA 弹窗，也违背用户意图）。
- `navigator.permissions.query({ name: 'loopback-network' })` 只用于 UX 提示；Firefox / Safari
  会抛 `TypeError`，必须 catch，不能当成「权限被拒」。
- LNA 不可用 / 被拒 / 端口不通都走深链；不要在失败后循环重试。
- loopback 用 HTTP（`127.0.0.1` 是安全上下文）；**不做自签名 HTTPS**，也不放开
  `certificate-error`。

### 4.5 设备密钥与 `auth_device_key`

- 算法 Ed25519（Node `crypto` 原生）；私钥 `safeStorage.encryptString` 后写入
  `app.getPath('userData')` 下专用文件，只在主进程内存中使用。
- **分平台存储**：
  - Windows：`safeStorage` 走 DPAPI（按 OS 用户 + 机器绑定）；文件本身再用 userData 目录的
    NTFS ACL 限制到当前用户。**不要把它描述成 POSIX `0600`**（Windows 没有该语义）；
  - macOS：Keychain + 文件 `0600`；
  - Linux：`safeStorage.getSelectedStorageBackend()` 返回 `basic_text` 时**默认禁用设备登录**
    （提示用户改用深链以外的登录方式），不静默存明文；`kwallet` / `gnome_libsecret` 时文件
    `0600`。是否允许「仅会话降级」见开放决策。
- 公钥 base64url 原始字节；`keyId = base64url(sha256(publicKey))` 前段；随注册返回。
- 注册 / 轮换 / 吊销：`POST /auth/device/key`、`/rotate`、`/revoke`、`/list`；身份要求由内核
  元数据声明（`@RequireRealm(admin)` + `@RequireClientType([admin-desktop])`），
  签名要求由端策略裁决；轮换要求旧 key 签名或重新登录。
- 密钥是**设备**身份；账号由确认时渲染层的 AT 决定；共享机器上不同 OS 用户各自 `userData`
  与 `safeStorage`，天然隔离。

表结构（新迁移）：

| 列                                           | 类型                 | 说明                                                                                                  |
| -------------------------------------------- | -------------------- | ----------------------------------------------------------------------------------------------------- |
| `id`                                         | uuid PK              | uuidv7（沿用仓内口径）                                                                                |
| `device_id`                                  | text NOT NULL        | 服务端签发的 `d1_` 设备 id                                                                            |
| `key_id`                                     | text NOT NULL        | 公钥摘要，唯一                                                                                        |
| `public_key`                                 | text NOT NULL        | base64url 原始公钥                                                                                    |
| `device_label`                               | varchar(64) NULL     | 用户可读设备名（注册时清洗：去控制字符 / 截断 64）；与 DTO `deviceLabel` 一一对应，**不再另建设备表** |
| `alg`                                        | varchar(16) NOT NULL | `CHECK (alg IN ('ed25519'))`                                                                          |
| `status`                                     | varchar(16) NOT NULL | `CHECK (status IN ('active','rotated','revoked'))`                                                    |
| `user_id`                                    | uuid NULL            | 最后一次批准的用户（审计 / 展示，松引用）                                                             |
| `created_at` / `last_used_at` / `revoked_at` | timestamptz          | 生命周期                                                                                              |

约束：部分唯一索引保证「同设备只有一个 active key」；`revoked` 不可复活。表属于 auth 基础
设施，**不进数据权限 RLS 覆盖**（与 `auth_refresh_token` 同口径），只由 auth 模块以系统通道
读写。

### 4.6 签名载荷

```text
walnut-device-approve-v1
<intentId>
<challenge>
<decision: approve|deny>
<issuedAt: epoch ms>
```

换行分隔、UTF-8。服务端校验：

1. `keyId` 属于 `AT.deviceId` 且 `status='active'`（否则 40065）；
2. 票 `state=ATTACHED` 且 `attach.userId === AT.userId`、`attach.deviceId === AT.deviceId`、
   `attach.realm === 'admin'`、`AT.realm === 'admin'`；
3. `challenge` 与票内一致；`issuedAt` 在 ±60s 内；`now <= attachDeadline`；
4. Ed25519 验签通过（否则 40064）；
5. 通过后 `ATTACHED -> APPROVED`（`decision=deny` 则 `-> DENIED`），并在同一 Lua 内写
   `approve.realm`、`claimDeadline`、延长 `expiresAt`。

**摘要签名（主进程展示用）**：服务端另有 `GET/POST /auth/device/intent/summary`，用独立的
Ed25519 摘要密钥对 canonical JSON 签名（字段：`v`、`intentId`、`challenge`、`origin`、
`uaLabel`、`region`、`matchCode`、`createdAt`、`expiresAt`；`v` 当前为 `2`）。
桌面端内置公钥验签，公钥轮换随壳更新；摘要私钥只进服务端 secret，不进 contract / 日志。
摘要端点是匿名的，不返回账号（原文 / 掩码）、`userId`、token、verifier，也不写 `sys_log_auth`；
`attach` 只影响状态机（`approve` 需要），不改变摘要字段。

**与调研篇的差异（有意）**：调研建议签名覆盖 `webDeviceId / webOrigin / desktopDeviceId /
desktopUserId`。本计划只签「票内唯一值 + 决定 + 时间」，其余字段由服务端从票据状态与 AT 绑定，
原因是主进程拿不到这些值时不应当被迫信任渲染层；绑定强度由「intentId + challenge 唯一 +
key 绑定设备 + 状态机」保证。若后续要求「签名内容可离线审计」，再把这些字段加入载荷并让
主进程自己 fetch 详情（需要给主进程一条独立的只读凭据路径，不在 P0）。

### 4.7 原生确认框与 renderer 分工

- 用 `dialog.showMessageBox`（`noLink: true`，`cancelId` 指向拒绝，60s 超时自动拒绝）。
  **展示字段只来自主进程验签后的服务端摘要**：站点域名、浏览器 / 系统、地点、6 位短码、
  发起 / 过期时间；摘要不含账号，确认框也不显示账号值（账号掩码只在渲染层自己的详情页展示）。
- **renderer 不能提供展示载荷**：`confirmDeviceIntent` 只接受 `intentId + decision`，任何
  额外的 `origin` / `account` / `matchCode` 参数一律忽略；主进程不把 renderer 传来的字符串
  拼进对话框。恶意 renderer 最多能让用户看到一个「真实属于该 intent 的服务端摘要」——
  它不能把 A 站点伪装成 B 站点。
- 渲染层在弹框**之前**先 `attach` 绑定本机，避免另一台桌面端在弹框期间抢走 intent；
  弹框超时由主进程按 `deny` 签名收尾，intent 落到明确的终态而不是悬挂在 ATTACHED。
- 默认按钮 = 拒绝；确认需显式点击（高风险可按策略要求二次点击）。
- 主进程维护「已下发但未处理的 intent」内存集合（含 `challenge` / `expiresAt` / 摘要
  fingerprint）；渲染层只能对集合内的 intent 请求签名——防止渲染层凭空让用户确认一个
  未收到的 intent。集合项在 `expiresAt` / 终态 / 拒绝后清除。
- 渲染层通过 `contextBridge` 只拿到三个最小能力：`onDeviceIntent(cb)`、
  `confirmDeviceIntent(intentId, decision)`、`notifyDeviceIntentAttached(intentId)`；
  不暴露私钥、文件路径、原始 IPC 通道。
- 主进程校验 IPC 发送方（沿用 `isTrustedSender`）；窗口未 ready 时排队，renderer 订阅后
  再投递；未登录时保留 intent 到窗口 ready + 登录完成（上限 `expiresAt`），超时丢弃。
- **摘要不可用降级**：服务端摘要取不到 / 验签失败 / 已过期时，原生框只显示 `intentId` 与
  「无法验证来源，拒绝」，不显示任何 renderer 提供的站点 / 账号 / 短码；该路径记
  `device_summary_unavailable` 审计事件，并在 §11 #9 登记残余风险。

### 4.8 深链降级

URL 形状（只允许这些路径，其余丢弃并记脱敏日志）：

```text
walnut-admin://auth/device?intent=<intentId>&challenge=<challenge>
walnut-admin://auth/qr#t=<ticket>            # admin-web 二维码 payload / 手机扫码解析
walnut-admin://qr/confirm#t=<ticket>         # P1：桌面确认 QR（可选）
```

- 协议必须 `walnut-admin:`；host / path 精确匹配白名单；`auth/device` 的 query 只接受
  `intent` / `challenge`，`auth/qr` 与 `qr/confirm` 的 fragment 只接受 `t`；长度上限
  （intent / challenge 各 128，ticket 256）；非法即丢弃。
- **QR payload 固定为 `walnut-admin://auth/qr#t=<ticket>`**；扫码端只从 fragment 取 ticket，
  不接受 query / path 里的 ticket。`QrScanRequest.ticket` 仍是 body 字段，不是 URL。
- **不把 verifier / AT / RT / sessionKey 放进 URL**；`intentId` / `challenge` 是公开值，
  没有 verifier 也换不到会话。
- 日志只打 `path + ref=<digest 前 8 字节>`，**不打完整 URL / query / fragment**；
  现有 `deeplink.ts` 打印完整 URL 的行为必须先改掉（H1）。
- 冷启动：Windows 首启 URL 在 `process.argv`，已有实例走 `second-instance`，macOS
  `open-url`；三种入口收敛到同一解析器，并统一入队。
- 深链只能证明「桌面端被唤起」，不能证明它已在运行；Web 端无法可靠得知是否安装，只能
  超时后给「没有反应？使用验证码登录」。

### 4.9 Web 登录页的发现与降级 UI

**D4a（深链-only）** 只实现「用户未点击 → 深链打开 → claim 轮询 → 40109 / OTP 降级」，
不含 LNA / loopback 探测行。**D4b（loopback 探测）** 在 D3 之后条件批准，才实现下表的
LNA / loopback 行；D4a 不因 D4b 未上线而阻塞。

| 状态                 | Web 行为                                            | 降级                              |
| -------------------- | --------------------------------------------------- | --------------------------------- |
| 用户未点击           | 不探测、不弹权限、不打开深链                        | —                                 |
| 深链打开（D4a）      | 显示「正在唤起桌面端…」；无法判断结果               | 3s 后提示「没有反应？使用验证码」 |
| LNA `granted`（D4b） | 直接探测固定端口                                    | 端口不通 → 深链                   |
| LNA `prompt`（D4b）  | 点击后再探测（触发权限弹窗）                        | 拒绝 → 深链                       |
| LNA `denied`（D4b）  | 不自动探测；提示去站点设置，提供深链按钮            | 深链 / OTP                        |
| 不支持 LNA（D4b）    | 仍可尝试 loopback（CORS 允许时），但不承诺          | 深链 / OTP                        |
| loopback 202（D4b）  | 显示「已通知桌面端，请在桌面端确认」+ 倒计时 + 取消 | 60s 无确认 → 提示重试 / OTP       |
| claim 成功           | 「已确认：<掩码账号>」→ 点击进入                    | —                                 |
| 40109                | 「该设备已有会话，请先退出或换账号」                | 退出后重试 / OTP                  |

入口位置：登录 tabs 之外的独立按钮（不要默认选中、不要与 QR tab 混在一起），文案如实写
「一键发起，桌面端确认」。

## 5. admin-mobile（新增 clientType）

### 5.1 契约、realm 与 DB

- `packages/platform-any/contract/src/client.ts`：`ClientType.ADMIN_MOBILE = 'admin-mobile'`；
  `ClientTypeList` 追加；`CLIENT_TYPE_REALM_MAP` 映射 admin；`BROWSER_CLIENT_TYPES` **不**包含它
  （原生端无 cookie jar，RT 走 body）。
- 影响面（缺一不可）：
  - `auth_refresh_token` 的 `ck_rt_client_type`；
  - `sys_log_auth` 的 `ck_log_auth_client_type`；
  - `auth_client_policy` 的 `ck_client_policy_client_type` + 初始策略行；
  - `createDefaultClientPolicy` 对 `admin-mobile` 增加**显式分支**（不能只靠
    `requireCap = clientType === ADMIN_WEB` 的兜底；见下）；
  - `session-maintenance.basic.repository.ts` 的 `listLegacy`：现在用
    `NOT IN ('admin-web','admin-desktop','miniapp','mobile-app')` 判「遗留端」、用 `CASE`
    映射 realm；**不加 `admin-mobile` 会把它的 RT 行当历史数据删掉**。同步 `CASE` / `IN` /
    `GROUP BY` 三处，并补「维护任务不误删 admin-mobile RT 行」测试；
  - `client-policy-seed.parity.spec.ts`：从「四端各一行」改为五端，并断言
    `admin-mobile` 的 contract 默认与 seed 行**同源**（seed 全 NULL + status=true，
    默认值由 `createDefaultClientPolicy` 提供）；
  - refresh / mfa / socket 的端一致性校验（`ct` 白名单若有硬编码需同步）。
- 初始策略（`createDefaultClientPolicy` 的 admin-mobile 分支 + seed 行）：
  `allow_concurrent=true`、`share_token=false`、`max_sessions=3`（比 web/desktop 更紧，
  手机端不需要长期多开）、`on_new_login='replace'` 且 `replace_scope='same_client'`
  （只替换同端旧会话，不动 web/desktop）、绝对 TTL 按 admin 默认（null → 7 天）、
  `require_device=true`、`require_sign=true`、`require_cap=false`（**仅当 K 扩展了
  admin-mobile 预认证 CAP 契约后才有意义；否则该端登录仍被 CAP 拦住，见 §5.2**）、
  `require_mfa=false`。
- **seed 与 contract 默认同源**：迁移里的 `// -- row:` 是 seed 可机读真源；新迁移只为
  `admin-mobile` 插入一行（全配置列 NULL + status=true），默认值不在迁移里复制一份，
  由 `createDefaultClientPolicy` 决定。parity spec 同时读旧 seed 行与新行，任何一侧漂移即红。
- `realm` 列已从 `auth_client_policy` 删除（以 clientType → realm 映射为准），迁移不要复活它。

### 5.2 登录入口与原生预认证通道（M0b）

> **结论先行**：M0b **不是「三处登录入口加一个 clientType」的低成本改动**。当前匿名链路
> 默认按 admin-web 最严档位：Risk 只读 `DEVICE_ID` cookie、CAP 匿名恒按 admin-web、Sign
> native 分支硬编码 `miniapp`。不先解决这三条，`admin-mobile` 在真机上「登录前」就会被
> 40667 / 40116 / 40112 挡住。M0b 成本重估为 **高**，且强依赖 K3（Risk / Sign native 通道）、
> K4（元数据 enforce）以及 **K 对 admin-mobile 预认证 CAP 的显式契约扩展**（K §1.5.3 的
> realm floor 当前只让 app realm 跳过 CAP）。

- **入口允许集**：OTP / OPAQUE / MFA 三处登录入口把 `admin-mobile` 加入
  `@RequireClientType([...])` 的允许集（登录端点是 `@Public` + `@NativePreAuth`），
  **不再改 controller 内的白名单数组、不新增 `assertEndpointClientAllowed` 调用**；
  三处共享同一份端允许集常量，避免再度分散。
- **Risk（匿名预认证）**：现状 `RiskGuard` 用 `getWalnutAdminCookie(...DEVICE_ID)` 取设备，
  真机没有 cookie ⇒ 永远 `no-device-id`，敏感端点 40667、其余 fail-open 留痕。目标：
  - 读 `AuthContext.device.deviceId`（`DeviceGuard` 已校验 `x-device-id`，`source='header'`、
    `verified=true`），**不再直接读 cookie**；
  - `device.verified !== true` 时不得跳过 Risk：敏感登录端点 fail-closed（40667），非敏感端点
    fail-open + `meta.riskDegraded`；不得把「没有 cookie」当成「无设备」；
  - 真实 App 夹具只用 `x-device-id` + `x-client-type: admin-mobile`，**不造 DEVICE_ID cookie**；
    测试覆盖「无 cookie、有合法 `d1_` header」的 Pre-Auth Risk 路径。
- **CAP（匿名预认证）**：**K 的当前契约有 realm floor** —— §1.5.3 只有
  `declaredRealm === app` 才可能进入 native 例外；`admin-mobile` 属于 admin realm，
  **即使 `require_cap=false` 也不能按 native 跳过 CAP**。因此 M0b **不能只写元数据或默认
  `require_cap=false`**；必须先由 K 明确扩展「admin-mobile 登录入口的预认证 CAP 契约」：
  - **选项 A（推荐）**：K 增加显式 override / 意图（例如 `adminMobilePreAuthCapExempt`，
    只限定 OTP send/verify、OPAQUE、MFA 登录入口；带 owner / reason / expiresAt；条件仍是
    `device.verified === true` + 该端 policy `status=true`、`requireCap=false` +
    `policyReadFailed=false`）。本计划只消费该契约，不在 controller 自造；
  - **选项 B**：保留 CAP，App 内实现验证码 —— 成本更高，且与「原生端不能运行 cap.js」冲突；
  - **选项 C**：M0b 不做、admin-mobile 不登录 —— 等于 QR 确认端不可用。
    未选定 / K 未扩展前，M0b 保持 `blocked`；**不得在登录 controller / OtpStrategy / OPAQUE
    strategy 里手写豁免**，也不得把「声明 native」当成全局降档。
- **Sign（匿名与登录后）**：
  - 匿名登录入口：由 `@NativePreAuth()` 表达「匿名 native 可免签」；不是全局免签，也不把
    `SignFree` 挂在每个 handler 上；
  - 登录后：`SignGuard` 的 native 分支当前把 `x-sign-mode` 硬编码为 `miniapp`、签名原文固定
    `MINIAPP_SIGN_UA`、绑定 `MiniAppSignService`。目标：`x-sign-mode: native`（`miniapp` 作为
    别名继续可用）；按 clientType 选 UA 常量（`miniapp` 字符串逐字不变，零回归）；把
    `MiniAppSignService` 抽成通用 per-session 签名服务（或薄适配）；signKey 端点按端策略允许
    `admin-mobile`；失败一律 40112 / 40113，**不回落浏览器分支**；
  - 上述参数化归 K（H3 并入 K）；K 不覆盖时 M0b 作为独立前置，仍不允许在 QR / device /
    移动端模块里自造豁免。
- **MFA**：`admin-mobile` 必须出现在 `/auth/mfa/*` 的端允许集里，否则开了 MFA 的管理员无法
  在 App 登录。P0 只支持 TOTP；WebAuthn MFA 用户提示改用 Web / 桌面端。
- **无 cookie 夹具**：M0b 的 API / integration 用例必须用
  `x-client-type: admin-mobile` + `x-device-id: d1_...`（无 `DEVICE_ID` cookie、无 CAP token）
  跑通 send / verify / MFA / `/auth/permissions`；另有用例证明 admin-web 在这些端点上仍要求
  CAP，且 `mobile-app` 声明被 40122 拒绝。
- **成本重估**：M0b 从「低-中」上调为 **高**。它同时改 K3/K4 的 policy 与 guard 义务、
  DeviceGuard → Risk 的设备事实消费、CapGuard 的预认证分支、**K 的 admin-mobile CAP 契约扩展**、
  SignGuard 的 native 参数化，以及移动端 signKey 接入；不能按「加一行 allowed clientTypes」估算。

### 5.3 mobile-app 的最小范围与成本

`apps/mobile-app` 目前只有零业务骨架（Vue + Vite + Capacitor、fetch adapter）。本计划只做
「登录 + 扫码确认」最小面，不搬后台业务页：

| 批次 | 内容                                                                                                         | 相对成本 | 主要风险                                                                                                         |
| ---- | ------------------------------------------------------------------------------------------------------------ | -------- | ---------------------------------------------------------------------------------------------------------------- |
| M0a  | 数据面：contract / realm 映射 / DB CHECK / 策略种子 / 默认策略 / **维护任务四端硬编码** / 测试（无登录入口） | 中       | 漏一处 CHECK、策略行或维护任务 → 端不可用 / RT 行被误删；迁移锁表                                                |
| M0b  | 登录入口允许集 + **Risk/CAP/Sign 原生预认证通道**（依赖 K3/K4 + K 的 admin-mobile CAP 扩展）                 | **高**   | 入口漏端 → App 登不上；Risk 仍读 cookie → 40667；CAP 未过 policy / 未扩展 → 40116；Sign 仍硬编码 miniapp → 40112 |
| M1   | 登录：标识 + 密码（OPAQUE）/ OTP + MFA(TOTP) + signKey + 会话持久化 + `fetch-client.ts` 固定 `admin-mobile`  | 高       | 原生签名实现错 → 全站 40112；KDF / WASM 在真机 WebView 的兼容性；误发 `mobile-app` 端类型                        |
| M2   | 扫码确认：**相机 / 相册插件 + 权限 + 隐私声明** + 扫码页 + 确认页 + 调 scan/confirm                          | 中-高    | 相机权限、隐私声明、扫码库选型与包体；依赖 Q1 端点                                                               |
| M3   | 真机矩阵与发布配置：Android 签名、深链 intent-filter、商店审核、真机矩阵                                     | 中       | 商店审核 / 隐私政策；**不含相机权限实现**（已前移 M2）                                                           |

**P0/P1 切分建议**：M0a 先上（服务端数据面就绪，不暴露 App）；M0b 在 K3/K4 + K 的
admin-mobile CAP 契约扩展后上（服务端原生预认证通道 + 入口，仍不暴露 App）；M1 + M2 是
「QR 对真实用户可用」的前置，M2 **依赖 Q1**；二者都完成前 `app.auth.qrcode` 保持 0；
M3 随发布节奏。

### 5.4 与 QR 的关系

- `admin-mobile` 是 QR 的**正式确认端**；`admin-web` 第二会话只作为 e2e / 内部 PoC 的确认端，
  由 `AUTH_QR_ALLOW_WEB_CONFIRMER`（服务端 env，默认 false）门住。该 env 只能通过 K 的动态
  允许集 provider 生效；**production 打开即启动失败**，运行时允许集也不含 `admin-web`
  （见 I17）。
- `admin-desktop` 也允许作 QR 确认端（clientType 在允许集合内），但桌面端没有摄像头能力时
  只能通过「粘贴 ticket」进入确认页（P1 可选）；不作为 P0 产品路径。

## 6. 前置改造与收口（H / Q3 / Q4 的内容清单）

> 只列**非判定面**的前置与可观测 / 限流收口；身份判定相关改动全部归 K（Auth 内核重构），
> 本文不重复设计。

| 项                            | 现状                                                                 | 本计划要求                                                                                       |
| ----------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| loopback 固定端口             | 默认 `port=0`（内核随机），Web 不可发现                              | 端口列表进 contract；冲突静默回退；日志记录实际端口                                              |
| loopback CORS / PNA / OPTIONS | 全文无 `access-control-*`、无 OPTIONS                                | 新本地路由显式处理；只对白名单 Origin；不回 `*`；不带 credentials                                |
| Host / Origin                 | 只有 `isAllowedHost`（Host 白名单）与 loopback 页面自身信号          | 本地端点自己做 Origin 精确校验；缺失 Origin 的 POST 拒绝                                         |
| 深链解析与脱敏                | 只 `find` + 打印完整 URL + focus                                     | 白名单解析、长度上限、日志只打 path + digest、冷启动排队                                         |
| IPC                           | 只有 `getVersion / getEnvironment / notify`                          | 新增最小 intent 通道；校验发送方；不暴露私钥                                                     |
| 设备密钥                      | 无                                                                   | Ed25519 + safeStorage + `auth_device_key` + 轮换 / 吊销                                          |
| 桌面确认展示数据              | 计划原稿由 renderer 提供展示字段                                     | 主进程直连服务端摘要端点并验签；renderer 只传 intentId + decision；摘要不可用只显示 intentId     |
| admin-mobile 维护任务         | `listLegacy` 的 `NOT IN` 只认四端，`CASE` 也只映射四端               | 加 `admin-mobile` 到 `NOT IN` / `CASE` / `GROUP BY`；补「维护任务不误删 admin-mobile RT 行」测试 |
| 缓存保护                      | `AUTH:INTENT:*` 会被监控 API 的 `clear()` / 单条删除波及             | 加受保护键前缀 `AUTH:INTENT:`；monitor delete / clear 跳过并单测                                 |
| 动态允许集                    | `AUTH_QR_ALLOW_WEB_CONFIRMER` 若用静态 `@RequireClientType` 无法表达 | 写进 K 契约（policy provider / `@AllowClientTypeFromEnv`）；生产误开启动失败                     |
| admin-mobile 预认证 CAP       | K §1.5.3 realm floor 只放 app realm 走 native 例外                   | K 显式扩展 admin-mobile 登录入口的 CAP override；未扩展前 M0b `blocked`                          |
| 错误码生成物                  | 计划原稿只写 `response-code.ts` + `response.json`                    | 异常类 / ErrorMap / 手抄码表 / i18n 生成物 / OpenAPI / schema / 文档基线全部进 H0（见 §2.10）    |
| SSE 跨实例                    | `AppTechSseService` 进程内 `Map`                                     | P0 轮询；P1 依赖 R3 事件总线；不在本计划自建第二套总线                                           |
| 40109 自愈                    | 客户端有 signout 防递归处理                                          | QR/claim 前预检；客户端显式提示，不静默重试                                                      |
| 限流                          | `@nestjs/throttler` 进程内                                           | 新增 Redis 维度计数器；多副本阈值不放大                                                          |
| 指标                          | `[AuthAudit]` / 进程内计数                                           | 新增 intent 生命周期计数与延迟分桶（日志或 R3 指标端点，二选一，不新增依赖）                     |
| e2e 双 context                | 现有 profile 单浏览器多 context 能力可用                             | 两个 context 各用 `uniqueLocalIp()`；新 spec 走 `bootstrap()`，不手写 IP                         |
| Redis key family 对账         | `apps/e2e/lib/redis.ts` 与 GC 的 `DEVICE_KEY_FAMILIES` 双表          | 新增 `AUTH:INTENT:WEB:<deviceId>` 与 rate 键族；票本体按索引收敛后精确删                         |

## 7. 批次表

### 7.1 批次依赖

```mermaid
flowchart TB
  K3["K3 AuthPolicyService 义务<br/>native CAP / Sign / Risk（外部前置）"]
  K4["K4 元数据 + EnforceAll<br/>准入契约冻结（外部前置）"]
  H0["H0 契约 / 错误码五层 / 共享原语（无判定）"]
  H1["H1 深链与 IPC 地基（无判定）"]
  H2["H2 loopback 本地通道地基（无判定）"]
  H4["H4 设备密钥原语（无判定）"]
  Q0["Q0 intent 纯状态机（无 HTTP 判定）"]
  M0a["M0a admin-mobile 数据面（无判定）"]
  D0["D0 device intent 端点"]
  D1["D1 设备密钥端点（注册/轮换/吊销）"]
  D2["D2 桌面原生确认 + 深链闭环"]
  D3["D3 loopback 探测 + 唤醒"]
  D4a["D4a 深链-only Web UI + e2e"]
  D4b["D4b loopback 探测 UI（条件批）"]
  Q1["Q1 QR 服务端端点"]
  Q2["Q2 Web 扫码 UI"]
  Q3["Q3 审计/限流/40109 收口"]
  Q4["Q4 SSE（P1，依赖 R3）"]
  M0b["M0b admin-mobile 原生预认证 + 登录入口"]
  M1["M1 App 登录 + 签名 + MFA"]
  M2["M2 App 扫码确认（含相机）"]
  M3["M3 商店 / 真机矩阵"]
  H0 --> Q0
  H0 --> H1
  H0 --> H2
  H0 --> H4
  H0 --> M0a
  K4 --> Q1
  K4 --> D0
  K4 --> D1
  K3 --> M0b
  K4 --> M0b
  Q0 --> D0
  Q0 --> Q1
  H4 --> D1
  D0 --> D1
  D1 --> D2
  H1 --> D2
  D2 --> D3
  H2 --> D3
  D2 --> D4a
  D0 --> D4a
  D3 --> D4b
  D4a --> D4b
  Q1 --> Q2
  Q2 --> Q3
  D4a --> Q3
  Q3 --> Q4
  M0a --> M0b
  M0b --> M1
  Q1 --> M2
  M1 --> M2
  M2 --> M3
```

### 7.2 执行顺序（建议）

| 顺序 | 批次                         | 交付                                                                                                                                         | 产品可见                      |
| ---- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| 1    | H0 + Q0 + H1 + H2 + H4 + M0a | 契约 / 错误码五层 / 纯状态机 / 深链 / 本地通道 / 设备密钥原语 / admin-mobile 数据面（**全部无 HTTP 判定**）                                  | 否                            |
| 2    | **K0–K4（外部）**            | AuthContext + `Public` / `RequireRealm` / `RequireClientType` + `AuthPolicyService`（native CAP / Sign / Risk）+ EnforceAll；**K4 冻结契约** | 判定面统一                    |
| 3    | D0 + D1                      | device intent 端点（含 summary）、设备密钥注册 / 轮换 / 吊销端点（元数据化）                                                                 | 否                            |
| 4    | D2                           | **技术最小闭环**：深链 → 主进程取摘要 → 原生确认 → 签名 → approve → claim；集成测试 / 手工 harness 可演示，**外部 Web 入口不在本批**         | 内部验证                      |
| 5    | **D4a**                      | **深链-only Web UI**：创建 intent、打开深链、claim 轮询、40109、OTP 降级；e2e 双 context                                                     | `app.auth.deviceLogin=1` 灰度 |
| 6    | D3 + D4b                     | loopback 固定端口探测与唤醒、LNA 权限态、D4b UI（**条件批准**）                                                                              | 灰度（可选）                  |
| 7    | Q1 + Q2                      | QR 端点、Web 扫码 UI、PoC 确认端（e2e）                                                                                                      | 否（flag 仍 0）               |
| 8    | Q3                           | 审计 / `sys_log_auth` / 40109 预检 / Redis 限流 / 指标 / 日志 canary（Q0 不接线）                                                            | 随 D4a                        |
| 9    | M0b + M1 + M2                | App 原生预认证 + 登录 + 扫码确认（含相机）                                                                                                   | `app.auth.qrcode=1` 灰度      |
| 10   | Q4                           | SSE 推送（R3 事件总线就绪后）                                                                                                                | P1                            |
| 11   | M3                           | 商店 / 真机矩阵 / 发布                                                                                                                       | 随发版                        |

> 顺序 1 与顺序 2 的**无判定部分**可并行；**端点批（顺序 3 起）在 K4 冻结前状态是
> `blocked`，不是「可并行」**。顺序 3 之后的任何批次**不得回退**到「在 controller 里挂
> guard / 手写 realm 比较」的旧形态。D4b 在 D3 验收前不批；若产品接受「只深链、不探测」，
> D4b 可整批推迟而不影响 D4a 上线。

### 7.3 Q 批次

| 批次 | 阶段  | 目标                                                                                                                                                                    | 依赖      | 验收命令                                                                      | 回滚 / 开关                 |
| ---- | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | ----------------------------------------------------------------------------- | --------------------------- |
| Q0   | 前置  | **纯函数 / 状态机**：类型、Lua CAS、tombstone、deadline、单测（**无 HTTP、无限流接线、无审计接线**）                                                                    | H0        | `pnpm --filter @walnut/server test`                                           | 纯新增，revert              |
| Q1   | K4 后 | QR 端点（元数据声明）：ticket / status / scan / confirm / cancel / exchange + DTO + integration；**显式校验 `attach/approve.realm === admin`**；CAP 意图 `login-intent` | Q0、K4    | `pnpm --filter @walnut/server test:integration`、`pnpm walnut openapi:check`  | `app.auth.qrcode=0` → 50301 |
| Q2   | K4 后 | Web 扫码 UI：API 模块、替换占位 `QR.vue`、状态机 UI、确认页、i18n                                                                                                       | Q1        | `pnpm --filter @walnut/admin test`、`pnpm --filter @walnut/admin types:check` | 开关关 → tab 不渲染         |
| Q3   | K4 后 | **端点接线**：审计 / `sys_log_auth` / 40109 预检 / `LoginIntentRateService` / Redis 限流 / 指标 / 日志 canary                                                           | Q2、D4a   | `pnpm walnut e2e:default`、`pnpm walnut lint:secrets`                         | 只改行为参数，可回退常量    |
| Q4   | K4 后 | SSE：`/auth/qr/events`、版本去重、断线重连；跨实例走 R3 总线；**在 R3 `event-bus.types.ts` 增加 `auth.login-intent.state` 类型**（未实施，正式 won't-do O-19）          | Q3、R3 B1 | `pnpm walnut e2e:default`、双实例手测                                         | 不实施（轮询 P0 足够）      |

### 7.4 D 批次

| 批次 | 阶段  | 目标                                                                                                                                                                                                              | 依赖       | 验收命令                                                               | 回滚 / 开关                                           |
| ---- | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ---------------------------------------------------------------------- | ----------------------------------------------------- |
| D0   | K4 后 | device intent 端点（元数据声明）：创建 / status / **summary** / detail / attach / approve / deny / claim + verifier + 签发 + integration；summary 服务端签名                                                      | Q0、K4     | `pnpm --filter @walnut/server test:integration`                        | `app.auth.deviceLogin=0` → 50301                      |
| D1   | K4 后 | 设备密钥端点：注册 / 轮换 / 吊销 / 列表（密钥原语与表在 H4；含 `device_label`）                                                                                                                                   | H4、D0、K4 | `pnpm walnut migration:run`、`pnpm walnut db:seed:verify`、integration | 迁移可 revert（表新增；首版文档标注 down 会删表）     |
| D2   | K4 后 | 桌面主进程：**直连 summary + 验签**、原生确认框、签名（H4 原语）、深链解析（H1）、IPC；壳内 detail / attach / approve。**交付定义：服务端 + 桌面端技术闭环，集成测试 / 手工 harness 可演示；外部 Web 入口在 D4a** | D1、H1、D0 | `pnpm --filter @walnut/desktop test`、手工 smoke、integration          | 服务端 `app.auth.deviceLogin=0`（入口由公开设置隐藏） |
| D3   | K4 后 | loopback：固定端口列表 `[47821,47822,47823]`、`/v1/desktop/intent` 唤醒、限流、Sec-Fetch-Site 记录（宿主能力在 H2）                                                                                               | D2、H2     | `pnpm --filter @walnut/desktop test`、curl 冒烟                        | `DESKTOP_LOCAL_API=0`                                 |
| D4a  | K4 后 | **深链-only Web UI**：创建 intent、打开 `walnut-admin://auth/device`、claim 轮询、40109、OTP / 密码降级；e2e 双 context；**不做 LNA / loopback 探测**                                                             | D2、D0、H1 | `pnpm walnut e2e:default`、`pnpm --filter @walnut/admin test`          | `app.auth.deviceLogin=0`                              |
| D4b  | K4 后 | **loopback 探测 UI（条件批）**：LNA 权限态、固定端口探测、loopback 202 状态、失败降级；复用 D4a 的登录入口                                                                                                        | D3、D4a    | `pnpm walnut e2e:default`、`pnpm --filter @walnut/admin test`          | `DESKTOP_LOCAL_API=0` / 隐藏入口                      |

### 7.5 M 批次（admin-mobile）

| 批次 | 阶段     | 目标                                                                                                                                                     | 依赖                       | 验收命令                                                                          | 回滚 / 开关                |
| ---- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- | --------------------------------------------------------------------------------- | -------------------------- |
| M0a  | 前置     | 数据面：contract clientType / realm 映射 / DB CHECK / 策略种子 / 默认策略 / **维护任务四端硬编码** / 数据层测试（**无登录入口、无白名单**）              | H0                         | `pnpm --filter @walnut/server test`、`pnpm walnut openapi:check`                  | 新端无流量，revert         |
| M0b  | K3+K4 后 | 登录入口允许集 + **Risk/CAP/Sign 原生预认证通道**（无 cookie 夹具）+ **K 的 admin-mobile CAP 契约扩展** + native sign 参数化（K 未覆盖时单独立批）+ 测试 | M0a、K3、K4、K 的 CAP 扩展 | `pnpm --filter @walnut/server test`、`pnpm --filter @walnut/server test:security` | 端点开关 / 回退允许集      |
| M1   | K4 后    | App 登录（OPAQUE / OTP）+ MFA(TOTP) + signKey + 会话持久化；`fetch-client.ts` / `clientType.ts` 固定 `admin-mobile`                                      | M0b                        | `pnpm --filter @walnut/mobile-app test`、真机手测                                 | `app.auth.qrcode` 不依赖它 |
| M2   | K4 后    | App 扫码确认：**相机 / 相册插件 + 权限 + 隐私声明** + 扫码页 + 确认页 + 深链 intent-filter；调 scan/confirm                                              | M1、Q1                     | 真机手测 + `pnpm walnut e2e:default`                                              | 关闭入口                   |
| M3   | K4 后    | 发布配置：Android 签名、商店审核、真机矩阵、隐私合规复核（**相机权限已在 M2**）                                                                          | M2                         | `pnpm --filter @walnut/mobile-app build:android`、真机矩阵                        | 回滚安装包                 |

### 7.6 H 批次（前置，不含 auth 判定）

| 批次 | 阶段 | 目标                                                                                                                                                                                        | 依赖 | 验收命令                                                                                                                                                                                                                   | 回滚 / 开关                                 |
| ---- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| H0   | 前置 | 契约（路由 / 错误码 40050–40066 / 审计类型 / 桌面端口常量）、**错误码五层生成物**（异常类 / ErrorMap / 手抄码表 / i18n 生成物 / OpenAPI / schema / 文档基线）、键前缀函数上收、e2e 常量镜像 | 无   | `pnpm walnut contract:lint`、`pnpm --filter @walnut/contract test`、`pnpm walnut contract:i18n`、`pnpm walnut openapi:check`、`pnpm --filter @walnut/server test -- error`（含 `error-map.drift.spec` + `error.api-spec`） | 纯新增                                      |
| H1   | 前置 | 深链解析 / 白名单 / 脱敏 / 冷启动排队 / renderer ready 握手 / 最小 IPC                                                                                                                      | H0   | `pnpm --filter @walnut/desktop test`                                                                                                                                                                                       | 新解析器先只打日志                          |
| H2   | 前置 | loopback 固定端口 + `/v1/desktop/hello` + CORS / OPTIONS / PNA / Host / Origin / **Sec-Fetch-Site 记录** / 限流 / 单测（**只读握手，不判身份**）                                            | H0   | `pnpm --filter @walnut/desktop test`、curl 冒烟                                                                                                                                                                            | `DESKTOP_LOCAL_API=0`                       |
| H4   | 前置 | 设备密钥原语：Ed25519 生成 / `safeStorage` 加解密 / 签名验签纯函数 + `auth_device_key` 表与 repo（含 `device_label`；**无注册端点**）                                                       | H0   | `pnpm --filter @walnut/desktop test`、`pnpm walnut migration:run`                                                                                                                                                          | 表新增可 revert（首版 down 删表，文档登记） |

> H3（原生签名参数化）**并入 K**：它改的是 `SignGuard` 与端策略，属于内核判定面。
> 若 K 不覆盖原生签名，则作为 M0b 的前置单独立批，仍不允许在 QR / device 模块里自造豁免。
> H0 的错误码与生成物是 Q1/D0 的硬前置；**H0 未全绿时，Q1/D0 不允许开工**。

### 7.7 文件清单（按批次）

```text
# H0
packages/platform-any/contract/src/routes.ts                         改（QR_* / DEVICE_* / DEVICE_INTENT_SUMMARY）
packages/platform-any/contract/src/response-code.ts                  改（40050-40066，不含 40058/40059）
packages/platform-any/contract/src/audit.ts                          改（DEVICE: 'device'）
packages/platform-any/contract/src/client.ts                         改（admin-mobile + 默认策略显式分支）
packages/platform-any/contract/src/desktop.ts                        新（端口 / 本机路径 / 协议常量 / summary 签名算法）
packages/platform-any/contract/src/__snapshots__/index.test.ts.snap  改（快照）
apps/server/libs/exceptions/src/business/login-intent.ts             新（15 个 4xx 异常类）
apps/server/libs/exceptions/src/index.ts                             改（导出 login-intent）
apps/server/libs/app-domain/src/error/error.controller.ts            改（ErrorMap 15 项）
apps/server/apps/api/test/api/app/error/error.api-spec.ts            改（手抄码表 15 项）
apps/server/apps/api/src/i18n/zh_CN/response.json                    改（新错误码文案）
apps/server/apps/api/src/i18n/en_US/response.json                    改
apps/server/libs/types/src/i18n.generated.d.ts                       改（重新生成，DO NOT EDIT）
apps/server/openapi.json                                             改（重导；响应码 enum 变化）
packages/generated/api-types/src/schema.d.ts                         改（重生成，不手改）
apps/docs/src/zh-CN/content/backend/permissions/error-codes.md        改（基线 + 40050-40066 小节）
apps/server/libs/const/src/app/cache.ts                              改（AUTH:INTENT:* 常量 + APP_AUTH_DEVICE_LOGIN）
apps/server/libs/cache/src/cache.service.ts                          改（导出键前缀构造器）
apps/server/libs/cache/src/cache-protected.ts                        改（受保护键前缀 AUTH:INTENT:）
apps/server/libs/cache/src/index.ts                                  改（导出）
apps/server/libs/app-domain/src/setting/setting.service.ts           改（deviceLogin 公开设置映射）
apps/server/db/seed/app_setting.json                                 改（deviceLogin 行，默认 0）
apps/e2e/lib/server-consts.ts                                        改（AUTH:INTENT / rate 键族镜像）
apps/e2e/lib/server-consts.test.ts                                   改（镜像对账）

# H1
apps/desktop/src/main/deeplink.ts                                    改（解析 / 白名单 / 脱敏）
apps/desktop/src/main/deeplink.test.ts                               新
apps/desktop/src/shared/ipc.ts                                       改（新通道名）
apps/desktop/src/shared/desktop-api.ts                               改（最小 API 形状）
apps/desktop/src/preload/index.ts                                    改（contextBridge 暴露）
apps/desktop/src/main/index.ts                                       改（入队 / ready 后投递）

# H2
apps/desktop/src/main/loopback.ts                                    改（本地路由 / CORS / OPTIONS）
apps/desktop/src/main/local-api.ts                                   新（/v1/desktop/hello 只读握手）
apps/desktop/src/main/local-api.test.ts                              新

# H4（无注册端点）
apps/desktop/src/main/device-key.ts                                  新（生成 / 加解密 / 读取）
apps/desktop/src/main/device-key.test.ts                             新
apps/server/apps/api/migrations/<new>-AuthDeviceKey.ts               新（表 + 部分唯一索引）
apps/server/libs/auth/src/modules/login-intent/entity/device-key.entity.ts 新
apps/server/libs/auth/src/modules/login-intent/device-key.repo.ts    新（纯数据访问）

# 原生签名参数化（并入 K；K 不覆盖时作为 M0b 前置）
apps/server/libs/guards/src/guards/sign.guard.ts                     改（native 参数化）
apps/server/libs/auth/src/modules/sign/native-sign.service.ts         新（从 miniapp 抽出）
apps/server/libs/auth/src/modules/sign/miniapp-sign.service.ts        改（薄适配，行为不变）
packages/platform-any/utils-core/src/sign-raw.ts                     改（按端 UA 常量）
apps/server/libs/guards/src/guards/__tests__/sign.guard.spec.ts      改

# Q0（纯函数 / 状态机；不接 HTTP、不做限流/审计接线）
apps/server/libs/auth/src/modules/login-intent/login-intent.types.ts        新
apps/server/libs/auth/src/modules/login-intent/login-intent.ticket.service.ts 新（Lua 状态机）
apps/server/libs/auth/src/modules/login-intent/login-intent.module.ts         新（最小装配）
apps/server/libs/auth/src/modules/login-intent/__tests__/*.spec.ts            新（状态机 / 并发 / 边界）
apps/server/libs/auth/src/auth.module.ts                                       改（接线）

# Q1
apps/server/libs/auth/src/modules/login-intent/login-intent.qr.service.ts     新
apps/server/apps/api/src/modules/auth/modules/qr/qr.controller.ts             新
apps/server/apps/api/src/modules/auth/modules/qr/qr.dto.ts                    新
apps/server/apps/api/src/modules/auth/modules/qr/qr.module.ts                 新
apps/server/apps/api/src/modules/auth/auth-http.module.ts                     改
apps/server/apps/api/test/api/auth/qr/qr.api-spec.ts                          新
apps/server/apps/api/test/integration/auth/qr.pg.int-spec.ts                  新

# Q2
apps/admin/src/api/auth/qr.ts                                        新
apps/admin/src/views/auth/src/common/QR.vue                          改（替换占位）
apps/admin/src/views/qr/Confirm.vue                                  新
apps/admin/src/router/routes/mainout.ts                              改（确认页路由）
apps/admin/src/locales/**                                            改（i18n）

# Q3（端点接线：审计 / 限流 / 40109 / 指标）
apps/server/libs/auth/src/modules/login-intent/login-intent.rate.service.ts   新
apps/server/libs/auth/src/modules/login-intent/login-intent.audit.ts          新
apps/server/libs/auth/src/modules/login-intent/login-intent.metrics.ts        新（或复用 R3 指标）
apps/server/libs/auth/src/modules/login-intent/__tests__/rate.spec.ts         新

# Q4
apps/server/libs/auth/src/modules/login-intent/login-intent.sse.ts            新（Q4）
apps/server/libs/observability/src/event-bus/event-bus.types.ts               改（R3 类型加 auth.login-intent.state）

# D0
apps/server/libs/auth/src/modules/login-intent/login-intent.device.service.ts  新（含 summary 签名）
apps/server/apps/api/src/modules/auth/modules/device/device.controller.ts      新
apps/server/apps/api/src/modules/auth/modules/device/device.dto.ts             新
apps/server/apps/api/src/modules/auth/modules/device/device.module.ts          新
apps/server/apps/api/migrations/<new>-AuthDeviceLogType.ts                     新（ck_log_auth_type 加 device）
apps/server/db/seed/sys_dict_data.json                                         改（device 认证类型）
apps/server/libs/system/src/logs/auth/entity/log-auth.entity.ts                改（类型 / 注释）
apps/server/apps/api/test/integration/auth/device.pg.int-spec.ts               新
apps/server/apps/api/test/integration/auth/device-summary.pg.int-spec.ts       新（签名 / 伪造 / 过期）

# D1
apps/server/libs/auth/src/modules/login-intent/device-key.service.ts  新（注册 / 轮换 / 吊销 / 列表）
apps/server/apps/api/src/modules/auth/modules/device/device-key.dto.ts  新
apps/server/apps/api/test/integration/auth/device-key.pg.int-spec.ts  新

# D2
apps/desktop/src/main/device-confirm.ts    新（原生对话框 + 签名；只接受 intentId + decision）
apps/desktop/src/main/device-summary.ts    新（直连 summary + 公钥验签 + 降级）
apps/desktop/src/main/device-summary.test.ts 新（伪造 / 过期 / 不可用）
apps/desktop/src/main/device-intent.ts     新（内存队列 / 与 renderer 协作）
apps/desktop/src/main/index.ts             改（device intent 接线）
apps/desktop/src/main/device-confirm.test.ts 新（renderer 伪造展示字段被忽略）
apps/admin/src/utils/desktop/device-login.ts  新（壳内调用 detail/attach/approve）

# D3 / D4a / D4b
apps/desktop/src/main/local-api.ts                          改（intent 唤醒）
apps/admin/src/views/auth/src/common/DesktopLoginButton.vue  新（D4a）
apps/admin/src/views/auth/src/index.vue                      改（入口；D4a）
apps/admin/src/store/modules/app/app-setting-backend.ts      改（deviceLogin getter；D4a）
apps/admin/src/utils/desktop/device-login-flow.ts            新（创建 intent / 深链 / claim 轮询；D4a）
apps/admin/src/utils/desktop/loopback-probe.ts               新（D4b）
apps/admin/src/utils/desktop/loopback-probe.test.ts          新（D4b）
apps/e2e/tests/journey/device-login.spec.ts                  新（D4a）
apps/e2e/lib/redis.ts                                        改（键族）
apps/e2e/scripts/redis-gc.ts                                 改（DEVICE_KEY_FAMILIES）

# M0a（数据面，无判定；contract client.ts / createDefaultClientPolicy 已在 H0）
apps/server/apps/api/migrations/<new>-AdminMobileClientType.ts 新（三处 CHECK + 策略种子）
apps/server/libs/auth/src/modules/maintenance/session-maintenance.basic.repository.ts 改（五端 NOT IN / CASE / GROUP BY）
apps/server/libs/auth/src/modules/maintenance/__tests__/session-maintenance.admin-mobile.spec.ts 新
apps/server/apps/api/test/architecture/client-policy-seed.parity.spec.ts 改（五端 + 同源断言）

# M0b（K3+K4 后：登录入口 + 原生预认证）
apps/server/libs/auth/src/modules/otp/otp.controller.ts       改（端允许集 + @NativePreAuth）
apps/server/libs/auth/src/modules/otp/otp.strategy.ts        改（端允许集）
apps/server/libs/auth/src/modules/opaque/**                  改（端允许集 + @NativePreAuth）
apps/server/libs/auth/src/modules/mfa/**                     改（端允许集）
apps/server/libs/guards/src/guards/risk.guard.ts             改（读 context.device，不读 cookie）
apps/server/libs/guards/src/guards/cap.guard.ts              改（evaluateCapPreAuth，仅 K3 契约）
apps/server/apps/api/test/api/auth/otp/otp.native-no-cookie.api-spec.ts 新
apps/server/apps/api/test/api/auth/opaque/opaque.native-no-cookie.api-spec.ts 新

# M1 / M2 / M3
apps/mobile-app/src/api/auth.ts                              新
apps/mobile-app/src/api/qr.ts                                新
apps/mobile-app/src/http/fetch-client.ts                     改（固定 x-client-type: admin-mobile）
apps/mobile-app/src/http/clientType.ts                       新（ADMIN_MOBILE 常量 + 禁 mobile-app）
apps/mobile-app/src/http/sign.ts                             新（原生签名）
apps/mobile-app/src/views/login/**                           新
apps/mobile-app/src/views/scan/**                            新（M2）
apps/mobile-app/capacitor.config.ts                          改（深链 / 相机 / 相册权限；M2）
```

## 8. 测试矩阵

### 8.1 单测

| 面       | 用例                                                                                                                                   |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| 状态机   | 合法迁移全覆盖；非法迁移返回 `CONFLICT`；过期返回 `EXPIRED`；版本单调递增；tombstone 生效；**CONSUMING 租约过期收敛为 CONSUMED**       |
| 并发     | 两个 confirm / 两个 exchange 并发只有一个赢家（真实 Redis，`Promise.all`）；租约过期后 late claim 不得回到 APPROVED                    |
| 幂等     | 重复 scan / attach / confirm / cancel 的返回形状                                                                                       |
| verifier | `VERIFIER` 存 sha256 hex；Lua 内等长 hex 比较（**不是 `timingSafeEqual`**，注释注明）；错误 verifier 统一 40060；verifier 不出现在日志 |
| 设备签名 | 正确 / 错误 key / 已吊销 key / `issuedAt` 越窗 / challenge 不匹配 / intent 不匹配 / `attachDeadline` 过期                              |
| 摘要     | 服务端签名正确 / 篡改字段 / 过期 / 缺签名；主进程验签失败只显示 intentId                                                               |
| 深链     | 合法三条路径（`auth/device`、`auth/qr`、`qr/confirm`）；未知 host/path/参数；超长；fragment 提取；日志字符串不含 ticket                |
| loopback | Host 不匹配 403；Origin 缺失 / 不在白名单；OPTIONS；非 JSON；body 超限；限流；未知 Origin 无 ACAO；`Sec-Fetch-Site: cross-site` 记日志 |
| 端口     | 固定列表按序回退；`DESKTOP_LOCAL_PORTS` 覆盖；Windows excluded range 命中时跳过并记日志                                                |
| 缓存保护 | monitor cache `assertDeletable` / `clear()` 跳过 `AUTH:INTENT:*`                                                                       |
| 契约     | 路由常量唯一；错误码 40050–40066 不重复；ErrorMap / 手抄码表 / i18n / OpenAPI / schema 全等；快照 diff 需人工确认                      |

### 8.2 API / integration（真实 PG + Redis）

1. create → status(PENDING) → scan → status(ATTACHED) → confirm → status(APPROVED) →
   exchange → refresh → `/auth/permissions` 全通。
2. 断言新 RT 行：`client_type='admin-web'`、`realm='admin'`、`device_id=webDeviceId`；
   `AUTH:SESSIONS` 键存在；`/auth/sessions` 可见。
3. 重复 exchange：第二个 40052，不产生第二个会话；两个 exchange 并发只有一个 200。
4. 票过期（TTL 注入）/ 设备不匹配（40056）/ 确认端不匹配（40054）/ 已拒绝（40052）；
   **119s / 120s / 121s 三档 attach + confirm 边界**；119s 批准后 `expiresAt >= claimDeadline + 10s`。
5. 跨 realm 完整流程：app realm AT 依次尝试 scan / confirm / device attach / approve，
   全部被 `@RequireRealm(admin)` 拒绝（语义 40122；40121 只用于身份不一致），票保持无 attach；
   不签发任何 token；断言端点里没有手写 realm 比较。
   **另构造一张 `attach.realm='app'` 的票**（测试夹具直接写 Redis），exchange / claim 必须
   40054 / 40062，证明消费前显式校验 realm，不依赖 `AUTH_REALM_ENFORCE`。
6. 40109：同设备已有现役 admin-web 会话 → exchange 返回 40109 且票未被消费；同一票同时
   40109 预检 + 另一请求先兑换的竞态下，最多一个会话。
7. device：create → attach → detail → summary（验签）→ approve（正确签名）→ claim；
   unknown key 40065；错误签名 40064；attach 冲突 40063；claim 重放 40062；summary 篡改 /
   过期 40064（或 40061）。
8. **exchange / claim CAP**：带有效 CAP token 与完全不带 CAP token 两条都成功；普通
   admin-web 端点仍要求 CAP（40116/40117）；CAP 意图不扩散到其它端点。
9. **开关关闭**：先创建票（开关开），再把 `app.auth.qrcode` / `app.auth.deviceLogin` 置 0；
   status / exchange / claim / detail / attach 全部 50301，且不消费票、不签发 token。
10. **admin-mobile 维护任务**：插入 `client_type='admin-mobile'` 的 RT 行，跑
    `listLegacy` / 会话维护，断言该行不被删除；`client-policy-seed.parity.spec` 五端全绿。
11. Redis 故障注入：create / claim 返回 5xx，不回退内存状态。

### 8.3 e2e（真实栈）

- 两个 browser context，各自 `uniqueLocalIp()`（设备登记与风控桶隔离），一个发起、一个确认；
  确认端为 e2e 专用账号（`AUTH_QR_ALLOW_WEB_CONFIRMER=1` 只在该栈环境开；production 门禁用
  启动失败用例覆盖）。
- 断言：发起端 URL / history / localStorage / sessionStorage 里没有 ticket；AT 不在
  `localStorage`；结束后首页可达、刷新可恢复（RT cookie）。
- 桌面壳：可选用 Playwright 启动 Electron，模拟 `second-instance` argv 注入深链；
  原生对话框无法可靠自动化时降级为手工 smoke 清单（记录在批次验收里）。
- **恶意 renderer 伪造展示数据**：在壳内注入脚本，向 `confirmDeviceIntent` 附加
  `origin/account/matchCode`；断言主进程对话框只显示服务端摘要，伪造字段不出现；
  摘要签名被篡改 / 不可用时只显示 intentId + 拒绝。
- **跨实例限流**：两个服务实例共享同一 Redis，单设备 1 分钟内第 6 次 create 必须 42901
  （证明计数不在进程内）。
- 桌面 loopback：用 Node 直接请求 `127.0.0.1:<port>` 覆盖 Host / Origin / CORS / 限流；
  不依赖浏览器 LNA；另用 `Sec-Fetch-Site: cross-site` 断言告警日志。
- 移动端：`apps/mobile-app` 的 Maestro 用例（登录 + 手动输入 ticket）作为可选层，
  不作为 CI 硬门禁；至少断言请求头是 `x-client-type: admin-mobile`。

> **2026-12-17 收口追记**：Q4 SSE 正式 won't-do（轮询 P0 足够、无强体验需求）；Q5 抗截图 / 抗翻拍正式 won't-do
> （只提高成本非安全边界，且损失可访问性 / 兼容性）；Q-App 不另建独立站点（由 admin-web 双域 + 中立 QR 承载）；
> D4b 已实现（ADR 0049）；M3 商店发布本轮不做、真机人工门禁按 AU-22。详见
> [决策 O-19 / O-20](./auth-module-audit-2026-12-15-decisions.md) 与 [最终收口计划](./auth-permission-audit-final-closure-plan.md)。
>
> **2026-12-17 收口追记（批次表状态）**：D4b 已实现、Q4/Q5 正式 won't-do、Q-App 由中立 QR 取代、M3 商店发布本轮不做
> （真机按 AU-22）；下文表格中的 blocked / 暂缓 / backlog 为设计时点记录，以本追记与页头为准。
>
> **2026-12-14 自动化补充**
>
> - **D4a Web 侧真实 e2e**：`apps/e2e/tests/journey/device-login.spec.ts` 用真实浏览器点击
>   `DesktopLoginButton` → 创建 intent → 测试侧真实 admin-desktop 会话 + 临时 Ed25519 设备密钥
>   走 detail / summary / attach / approve → claim → Web 登录；另有 deny 负向（claim 40062）。
>   目标 run 4 passed；`pnpm --filter @walnut/e2e test` 18 files / 277 tests passed。
> - **仍待人工（D4a / D4b）**：OS 协议真正唤起 Electron、桌面原生确认框、窗口焦点、托盘、
>   DPAPI / Keystore 跨重启。**D4b 已于 2026-12-17 实现**（显式点击探测 / LNA 权限态 / 诊断页 / 兜底页修复，
>   `test:loopback` 4/4，ADR 0049）；真实 Chromium LNA 权限弹窗与 OS 深链仍为人工发布门禁（AU-22）。
> - **miniapp DevTools automator**：`pnpm --filter @walnut/miniapp test:weapp` 10 passed / 10；
>   新增扫码页 mock（mock `wx.scanCode` 返回 `walnut-admin://auth/qr#t=<ticket>` + mock
>   `/auth/qr/scan`，验证进入 confirm 阶段、短码、origin、掩码账号与 ticket 上报）。
>   真机相机 / 相册选择 / 微信原生扫码 UI / 权限弹窗仍需人工。

### 8.4 安全专项

| 攻击                               | 用例                                                              | 期望                                                         |
| ---------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------ |
| DNS rebinding                      | `Host: evil.example`、`Origin: https://evil.example` 打 loopback  | 403；无 `Access-Control-Allow-Origin`；不产生 intent         |
| 伪造桌面端                         | 自造 keyId / 随机签名调 approve                                   | 40064 / 40065；票保持 ATTACHED                               |
| 签名重放                           | 同一 approve body 重放                                            | 40062（状态已变）；审计有 `login_intent_reuse`               |
| 跨设备领取                         | A 创建、B（不同 device cookie）claim                              | 40056 / 40060                                                |
| 跨 realm 确认                      | `miniapp` AT 调 scan；构造 `attach.realm='app'` 的票后 exchange   | 端点 40122 / 消费 40054 / 40062；不签发 token                |
| 深链日志                           | 打开带 ticket 的深链，抓主进程 stdout                             | 无 ticket 原文，只有 path + digest                           |
| 二维码截图                         | 第三方拿到 ticket 但无 Web device cookie                          | exchange 40056                                               |
| 伪造确认页                         | 任意网页 iframe / 弹窗仿冒                                        | 原生对话框不可被网页仿冒；确认页 `X-Frame-Options`           |
| 恶意 renderer 伪造展示             | renderer 向 IPC 传伪造 origin / account / matchCode；篡改摘要签名 | 主进程忽略 renderer 字段；摘要验签失败只显示 intentId + 拒绝 |
| `AUTH_QR_ALLOW_WEB_CONFIRMER` 误开 | production + env=true 启动；运行时请求                            | 启动失败；即使绕过启动，端点 40122（允许集不含 admin-web）   |
| 开关关闭后旧票                     | 开关开时创建票，关闭后 status / exchange / claim                  | 全部 50301；票不被消费、不签发 token                         |
| 摘要端点滥用                       | 无 challenge / 错 challenge / 高频请求                            | 40060 或 42901；不返回账号 / token；不区分 intent 是否存在   |

### 8.5 日志与 PII 断言

- canary：用固定 ticket / token 字符串跑完整流程，grep 服务端与桌面端日志，断言零命中。
- 审计行：`sys_log_auth.identifier` 只含 `qr:<intentRef>` / `device:<intentRef>`，不含账号 / 设备名。
- `[AuthAudit]` 行不含 verifier / signature / AT / RT / 手机号 / 邮箱。
- **2026-12-14 补充**：`verifier` 已加入 `REQUEST_LOG_SENSITIVE_KEYS` / `SENSITIVE_TEXT_KEYS`
  与 `log-redaction.drift.spec.ts` 的敏感键基线（`99dc8b24`）；claim 请求体不再原样落日志 /
  审计。

## 9. 契约、DB 与迁移

### 9.1 路由（`AuthRoutes` 追加，保持扁平风格）

```text
QR_TICKET        '/auth/qr/ticket'
QR_STATUS        '/auth/qr/status'
QR_SCAN          '/auth/qr/scan'
QR_CONFIRM       '/auth/qr/confirm'
QR_CANCEL        '/auth/qr/cancel'
QR_EXCHANGE      '/auth/qr/exchange'
QR_EVENTS        '/auth/qr/events'          # P1
DEVICE_INTENT        '/auth/device/intent'
DEVICE_INTENT_STATUS '/auth/device/intent/status'
DEVICE_INTENT_SUMMARY '/auth/device/intent/summary'
DEVICE_INTENT_DETAIL '/auth/device/intent/detail'
DEVICE_INTENT_ATTACH '/auth/device/intent/attach'
DEVICE_INTENT_APPROVE '/auth/device/intent/approve'
DEVICE_INTENT_DENY   '/auth/device/intent/deny'
DEVICE_INTENT_CLAIM  '/auth/device/intent/claim'
DEVICE_KEY           '/auth/device/key'
DEVICE_KEY_ROTATE    '/auth/device/key/rotate'
DEVICE_KEY_REVOKE    '/auth/device/key/revoke'
DEVICE_KEY_LIST      '/auth/device/key/list'

# SecurityRoutes 追加（K 或 M0b）
SECURITY_SIGN_NATIVE_KEY '/security/sign/native/key'
```

### 9.2 DTO 草案

```text
QrTicketRequest      {}                                   # clientType 以 header 为准
QrTicketResponse     { ticket, expiresAt, pollAfterMs, matchCode, qrPayload }
                     # qrPayload 固定 'walnut-admin://auth/qr#t=<ticket>'；matchCode 固定 6 位数字
QrStatusRequest      { ticket }
QrStatusResponse     { state, version, expiresAt, attached?, approved?:{ userNameMasked, displayNameMasked? } }
QrScanRequest        { ticket }
QrScanResponse       { state, version, expiresAt, web:{ clientType, uaLabel, region, createdAt }, account:{ userId, displayName, userNameMasked }, matchCode }
QrConfirmRequest     { ticket, decision:'approve'|'deny', matchCode?, stepUpTicket? }
QrConfirmResponse    { state, approvedAt? }
QrExchangeRequest    { ticket }
QrExchangeResponse   { accessToken, sessionKey, clientType }        # 无 refreshToken
DeviceIntentRequest  {}
DeviceIntentResponse { intentId, challenge, verifier, expiresAt, pollAfterMs, matchCode }
DeviceStatusRequest  { intentId, verifier }
DeviceStatusResponse { state, version, expiresAt, approvedAt? }
DeviceSummaryRequest { intentId, challenge }
DeviceSummaryResponse { v, intentId, challenge, origin, uaLabel, region, matchCode, createdAt, expiresAt, sig }
DeviceDetailRequest  { intentId }
DeviceDetailResponse { intentId, state, expiresAt, web:{...}, account:{...}, matchCode }
DeviceAttachRequest  { intentId, challenge }
DeviceApproveRequest { intentId, challenge, decision, keyId, signature, issuedAt }
DeviceClaimRequest   { intentId, verifier }
DeviceClaimResponse  { state:'PENDING', pollAfterMs, expiresAt }
                    | { state:'CLAIMED', accessToken, sessionKey, clientType }   # 判别联合
DeviceKeyRegisterRequest { publicKey, alg:'ed25519', deviceLabel? }
                       # deviceLabel 落在 auth_device_key.device_label（varchar(64) NULL），不另建表
DeviceKeyRegisterResponse { keyId, createdAt, deviceLabel? }
```

所有请求 `Cache-Control: no-store`；响应体不回显 ticket / verifier。`DeviceSummaryResponse`
只给主进程，不返回账号（原文 / 掩码）、`userId`、token、deviceId 全值。

### 9.3 生成物同步

| 文件                                                                  | 变更                                                         |
| --------------------------------------------------------------------- | ------------------------------------------------------------ |
| `packages/platform-any/contract/src/__snapshots__/index.test.ts.snap` | 快照 diff 人工 review                                        |
| exceptions 的 `business/login-intent.ts`（新）                        | 15 个新异常类 + barrel 导出（H0）                            |
| `apps/server/libs/app-domain/src/error/error.controller.ts`           | ErrorMap 15 项（H0）                                         |
| `apps/server/apps/api/test/api/app/error/error.api-spec.ts`           | 手抄码表 15 项（H0）                                         |
| `apps/server/openapi.json`                                            | `pnpm walnut openapi:check:export` 重导                      |
| `packages/generated/api-types/src/schema.d.ts`                        | `pnpm walnut openapi:check:schema` 重生成，不手改            |
| `apps/server/apps/api/src/i18n/{zh_CN,en_US}/response.json`           | 新错误码文案                                                 |
| `apps/server/libs/types/src/i18n.generated.d.ts`                      | 重新生成（nestjs-i18n 类型生成器；`contract:i18n` 双向对账） |
| `apps/docs/src/zh-CN/content/backend/permissions/error-codes.md`      | 基线改「覆盖 40050–40066」+ 新小节                           |
| `apps/server/db/seed/app_setting.json`                                | `app.auth.deviceLogin` 行                                    |
| `apps/server/db/seed/sys_dict_data.json`                              | `sys_auth_type.device` + 翻译                                |
| `apps/server/apps/api/migrations/<new>-AuthDeviceKey.ts`              | 新表 + 索引 + `device_label`                                 |
| `apps/server/apps/api/migrations/<new>-AdminMobileClientType.ts`      | 三处 CHECK + 策略种子                                        |
| `apps/server/apps/api/migrations/<new>-AuthDeviceLogType.ts`          | `ck_log_auth_type` 加 `device`                               |

迁移顺序（按批次）：`ck_log_auth_type` 加 `device`（D0）→ 设备密钥表（D1）→
`admin-mobile` 三处 CHECK + 策略种子（M0a）。CHECK 迁移按仓内既有模式 `DROP CONSTRAINT` +
`ADD CONSTRAINT`；大表上低峰执行，必要时 `NOT VALID` + `VALIDATE`。

**down migration 规则**：

- `auth_device_key` 是**新表**，首版 down 允许 `DROP TABLE`；但文档必须写明「down 会丢设备
  密钥，需重新注册」，且只在无生产流量的窗口执行。
- `admin-mobile` 的 CHECK 扩展 down **不能直接 `DROP CONSTRAINT` 后恢复旧 CHECK**：
  必须先归档 / 删除 `auth_refresh_token` / `sys_log_auth` / `auth_client_policy` 里
  `client_type='admin-mobile'` 的行（或整表只前滚）。选择「前滚」时迁移类标注
  `irreversible: true` 并在批次验收里登记，不允许静默失败。
- `ck_log_auth_type` 加 `device` 的 down 同理：先删除 `type='device'` 日志行或标记前滚。
  禁止 down 时留下「约束回退但数据仍在」的半状态。

### 9.4 RLS / 数据权限

- `auth_device_key` 与 `auth_refresh_token` 同属认证基础设施，**不纳入** `RLS_TABLES`；
  仅 auth 模块以系统通道读写（与 `sys_log_auth` 一致）。
- 若后续引入设备管理面（用户查看 / 吊销自己的设备），再按 `user_id` 补策略；本计划只提供
  `/auth/device/key/*` 的自助端点（当前会话维度）。
- 不新增数据权限通道；QR / device 控制器若读写 `sys_user`，沿用现有
  `@WalnutAdminDecoratorDataScopeSystemChannel()` 声明。

### 9.5 e2e Redis 键族

新增到 `apps/e2e/lib/redis.ts` 与 `apps/e2e/scripts/redis-gc.ts` 的双表：

```text
AUTH:INTENT:WEB:<webDeviceId>            # 设备级精确删
AUTH:INTENT:RATE:*:<deviceId>            # scope 里含 deviceId 的计数键，精确删
AUTH:INTENT:{<idHash>}:*                 # 先读 WEB 索引拿 idHash，再按前缀精确删
```

`apps/e2e/lib/server-consts.ts` 是 e2e 侧 server-only 常量的唯一镜像：H0 必须把
`AUTH:INTENT` 基名、`WEB` / `RATE` 段与 `APP_AUTH_DEVICE_LOGIN` 写进 `ServerCacheKey` /
`ServerSettingKey`，并由 `server-consts.test.ts` 与 server 源码逐字对账。`apps/e2e/lib/redis.ts`
与 `apps/e2e/scripts/redis-gc.ts` 的 `DEVICE_KEY_FAMILIES` 增加
`WALNUT_CACHE_AUTH:INTENT:WEB:`（deviceIndex 指向 webDeviceId）与
`WALNUT_CACHE_AUTH:INTENT:RATE:` 的 device 维条目；`lib/redis.test.ts` 会拿 GC 表交叉校验，
漏一族即红。禁止 `FLUSHDB`。

## 10. 开关、灰度与回滚

### 10.1 开关真源

| 开关              | 键 / 变量                                    | 默认                     | 作用                                           | 未开启时                                                  |
| ----------------- | -------------------------------------------- | ------------------------ | ---------------------------------------------- | --------------------------------------------------------- |
| 扫码入口          | `app.auth.qrcode`（既有，保持 0/1 布尔形状） | 0                        | 登录页 QR tab + `/auth/qr/*`                   | tab 不渲染；所有 `/auth/qr/*` **含已发 ticket** 50301     |
| 一键登录          | `app.auth.deviceLogin`（新增，0/1）          | 0                        | 登录页按钮 + `/auth/device/*`                  | 按钮不渲染；所有 `/auth/device/*` **含已发 ticket** 50301 |
| PoC 确认端        | env `AUTH_QR_ALLOW_WEB_CONFIRMER`            | false                    | 允许 `admin-web` 作 QR 确认端（仅 e2e / 本地） | production 打开 = 启动失败；运行时允许集不含 admin-web    |
| loopback 本地 API | env `DESKTOP_LOCAL_API`                      | 0（D3 起可置 1）         | `/v1/desktop/*`                                | 只静态 + 反代                                             |
| 固定端口覆盖      | env `DESKTOP_LOCAL_PORTS`                    | 空 = `47821,47822,47823` | 开发 / 企业内网覆盖端口列表                    | 用 contract 默认列表                                      |
| 摘要签名私钥      | env `AUTH_INTENT_SUMMARY_PRIVATE_KEY`        | 无（D0 必须配置）        | 服务端签发摘要                                 | 未配置 = 启动失败（不静默降级到不签名）                   |
| Linux 明文密钥    | env `DESKTOP_DEVICE_KEY_BASIC_TEXT`          | deny                     | `basic_text` 时是否允许                        | 禁用设备登录                                              |

**单一真源约束**：`app.auth.qrcode` 不再新增第二个「web 开关」；TTL / 限流参数进服务端配置，
不改变设置行的形状（现有 `setting.service.ts` 把它映射成布尔，改成对象会破坏公开设置契约）。

### 10.2 未配置 / 依赖缺失时的行为

- 开关开但端点未部署：create 返回 404 / 50301 → UI 显示「暂不可用」+ 密码 / OTP 入口，
  **不渲染二维码、不轮询**。
- **开关关闭是硬闸**：在路由入口处先判开关，再碰 Redis。已发出的 ticket 调
  status / exchange / claim / detail / attach 同样 50301；不消费、不延长、不签发。
  不允许「已发 ticket 继续可用」的窗口（见 I13 与 §8.2 #9）。
- 开关关但前端缓存仍是旧的（`appSettings` memo 60s + 客户端 store）：服务端仍拒绝；
  客户端以 50301 为准更新 UI。
- 桌面端未运行 / 未登录 / 密钥不可用：Web 侧分别给「未发现桌面端」「请先登录桌面端」
  「该设备不支持一键登录」文案，均可在一次点击内切到 OTP。

### 10.3 灰度顺序

1. 后端 + 契约合并，开关全 0；e2e / 本地用 env 打开 PoC 确认端验证闭环。
2. 在 staging 先开 **D4a（深链-only）**：桌面端随内测包分发，观察 claim 成功率 / 40109 比例 /
   摘要验签失败率；**D4b（loopback 探测）不作为上线前置**。
3. `app.auth.deviceLogin=1` 对生产开放 D4a；同时保留 OTP / 密码入口。D4b 在 D3 验收通过后
   再单独灰度，失败可隐藏探测按钮回到 D4a。
4. `admin-mobile` 发布、M1+M2 验收通过后，`app.auth.qrcode=1` 灰度；先只对内部账号宣传，
   观察确认拒绝率 / 过期率 / 异常地点。
5. SSE 在 R3 总线就绪后作为纯优化上线；未就绪不影响功能。

### 10.4 回滚

| 场景             | 动作                                                                                     | 生效时间                                               |
| ---------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| QR 异常          | `app.auth.qrcode=0`                                                                      | 服务端立即拒绝（含已发 ticket）；客户端 ≤ 设置缓存 TTL |
| 一键登录异常     | `app.auth.deviceLogin=0`                                                                 | 同上                                                   |
| 桌面端异常       | 发版关闭入口 / `DESKTOP_LOCAL_API=0`                                                     | 随壳版本                                               |
| D4b 探测异常     | 隐藏探测按钮 / `DESKTOP_LOCAL_API=0`；保留 D4a 深链                                      | 随前端版本                                             |
| 设备密钥策略问题 | `DESKTOP_DEVICE_KEY_BASIC_TEXT=deny` + 吊销端点批量吊销                                  | 下一次确认即失败                                       |
| 摘要签名密钥泄露 | 轮换 `AUTH_INTENT_SUMMARY_PRIVATE_KEY` + 发壳更新公钥；短期先关 `deviceLogin`            | 服务端立即 / 桌面随版本                                |
| 票据状态机 bug   | 关闭两个开关；已发出的票自然过期（TTL）                                                  | ≤ 键 TTL                                               |
| 迁移问题         | 新增表可 `migration:revert`（会丢设备密钥）；CHECK 扩展 / 日志类型按 §9.3 先清行或只前滚 | 低峰执行                                               |

## 11. 开放决策（需要所有者拍板）

| #   | 决策                                   | 选项                                                                                                                                                                                                                                                 | 建议                                                                                                          | 影响                                                                                                |
| --- | -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| 1   | 确认强度                               | A. 显式点击即可；B. 每次 step-up；C. 按风险（异地 / 新设备）自适应                                                                                                                                                                                   | **A 为 P0，C 为 P1**                                                                                          | 决定 QRLJacking 残余风险与日常摩擦；B 会让高频登录不可用                                            |
| 2   | TTL 与短码                             | 120s / 60s / 180s 是否接受；**短码统一 6 位数字**；是否支持手动输入                                                                                                                                                                                  | **接受当前 TTL；短码只做 6 位比对，不做输入兜底**                                                             | 手动输入是低熵凭据，需要独立限流；比对短码几乎零成本                                                |
| 3   | admin-mobile 的 P0 范围                | A. 只做 M0a（数据面就绪）；B. M0a+M0b+M1（能登录）；C. M0a+M0b+M1+M2（能扫码）                                                                                                                                                                       | **B 作为「QR 可对内」门槛，C 才对外**；M0b 成本按 §5.2 重估为高                                               | 决定 QR 何时对真实用户可见；M1 + M0b 是主要成本                                                     |
| 4   | CAP 豁免                               | A. K 显式扩展 admin-mobile 预认证 CAP 契约（命名 override / allowlist + owner/reason/expiresAt；条件：设备已验证 + policy `requireCap=false` + `policyReadFailed=false`），M0b 消费；B. 保留 CAP，App 内实现验证码；C. 不做 M0b，admin-mobile 不登录 | **A，但必须先由 K 扩展契约（K §1.5.3 的 realm floor 当前排除 admin-mobile）；不得先默认 `require_cap=false`** | 未扩展就开 A = 原生端仍被 40116/40667 挡住；B 成本高且原生端无法运行 cap.js；C 等于 QR 确认端不可用 |
| 5   | Linux 设备密钥                         | A. `basic_text` 时禁用设备登录；B. 降级为「仅会话、不需密钥」                                                                                                                                                                                        | **A**                                                                                                         | B 等于取消「伪造桌面端」防线，只保留会话强度                                                        |
| 6   | 独立 exchange code                     | A. P0 不做（ticket + device cookie 绑定）；B. P0 就做（研究推荐）                                                                                                                                                                                    | **A**，P1 视评审再评估                                                                                        | B 需要 SSE/一次性投递与丢码恢复，复杂度明显上升                                                     |
| 7   | 票据表                                 | A. P0 不建表（Redis TTL + `sys_log_auth`）；B. 建 `auth_login_intent` 审计表                                                                                                                                                                         | **A**                                                                                                         | B 增加写放大与清理任务，收益只在「可查询每一次确认」                                                |
| 8   | SSE 时机                               | A. 跟随 R3 B1；B. 自建 Redis pub/sub                                                                                                                                                                                                                 | **A**                                                                                                         | B 会造第二套事件总线，和 R3 冲突                                                                    |
| 9   | 桌面确认框展示数据                     | A. 主进程直连服务端签名摘要（D0 summary）；B. 不新增摘要，只显示 `intentId` + 显式残余风险                                                                                                                                                           | **A**；B 仅作为摘要端点不可用时的降级                                                                         | A 需要服务端摘要签名密钥与桌面内置公钥轮换；B 让用户无法核对站点 / 短码，钓鱼风险显著上升           |
| 10  | `AUTH_QR_ALLOW_WEB_CONFIRMER` 生产误开 | A. production 启动失败 + 运行时允许集不含 admin-web；B. 仅文档提醒                                                                                                                                                                                   | **A**                                                                                                         | B 依赖人不出错，不满足「机械门禁」；A 需要 K 的动态允许集 provider                                  |

## 12. 风险与缓解

| 风险                                       | 等级 | 缓解                                                                                                                  |
| ------------------------------------------ | ---- | --------------------------------------------------------------------------------------------------------------------- |
| Auth 内核重构延期，端点批次阻塞            | 高   | 先交付无判定前置（H / Q0 / M0a）；端点批显式 `blocked` 到 K4；**不接受**在 QR / device 端点里临时写散判定             |
| QRLJacking（用户误确认）                   | 高   | 确认页信息 + 6 位短码 + Web 二次点击 + 短 TTL + 审计；如实写残余风险                                                  |
| 伪造桌面端 / 端口抢注                      | 高   | 设备公钥 + 原生确认 + 服务端重算签名载荷；loopback 只唤醒                                                             |
| 恶意 renderer 伪造确认框展示               | 高   | 主进程只显示服务端签名摘要；renderer 字段忽略；摘要不可用只显示 intentId + 拒绝；安全用例覆盖                         |
| realm 越界（app 用户确认 admin）           | 高   | 入口元数据 + 票内 `attach/approve.realm` 显式断言 + `generateAuthTokens` 双闸 + 集成测试，不依赖 `AUTH_REALM_ENFORCE` |
| ticket / verifier 进日志                   | 高   | 只走 body / fragment；深链日志脱敏；canary 测试；nginx 侧不记录 body                                                  |
| 摘要签名密钥泄露                           | 高   | 私钥只进 secret；轮换流程 + 桌面公钥随壳更新；短期关闭 deviceLogin 回滚                                               |
| M0b 被低估（Risk/CAP/Sign 原生通道）       | 高   | 成本按「高」排期；K3 未覆盖 / K 未扩展 admin-mobile CAP 契约即 `blocked`；无 cookie API spec 作为门槛                 |
| `AUTH_QR_ALLOW_WEB_CONFIRMER` 生产误开     | 高   | 启动失败 + 运行时允许集不含 admin-web；e2e 只在该栈开                                                                 |
| SSE 跨实例丢消息                           | 中   | P0 轮询；P1 依赖 R3 总线；事件只做优化                                                                                |
| 40109 导致「确认了却登录不上」             | 中   | 兑换前预检、不消费票据；UI 明确出口；并发由 Lua 单赢家兜底                                                            |
| 桌面端未运行 / 关窗即退出                  | 中   | 深链冷启动 + OTP 兜底；不把发现做成硬依赖；托盘常驻另议                                                               |
| Linux `basic_text`                         | 中   | 默认禁用设备登录；清晰提示；登记为开放决策                                                                            |
| `admin-mobile` 迁移漏 CHECK / 维护任务误删 | 中   | 三处 CHECK + 策略行 + 维护任务五端 + parity spec + 集成测试逐项断言                                                   |
| 原生签名改造回归 miniapp                   | 中   | UA / mode 逐字兼容；`test:security` + sign guard 单测                                                                 |
| 桌面端循环探测 / 弹窗轰炸                  | 低   | 单次点击一次探测、限流、主进程单队列                                                                                  |
| 端口被 Hyper-V 占用                        | 低   | 固定列表 + 启动核对 excluded range + 深链降级                                                                         |

## 13. 验收命令与门禁

```bash
pnpm --filter @walnut/contract test
pnpm --filter @walnut/server test
pnpm --filter @walnut/server test -- error                 # ErrorMap / error.api-spec 手抄码表
pnpm --filter @walnut/server test:integration      # 需 setup-env + PG/Redis
pnpm --filter @walnut/server test:security
pnpm --filter @walnut/admin test
pnpm --filter @walnut/desktop test
pnpm --filter @walnut/mobile-app test
pnpm walnut migration:run
pnpm walnut db:seed:verify
pnpm walnut contract:i18n                          # JSON ↔ i18n.generated.d.ts ↔ contract 码表
pnpm walnut openapi:check                          # 导出 openapi.json + 重生成 schema.d.ts + diff
pnpm walnut contract:lint
pnpm walnut boundaries
pnpm walnut types:check
pnpm walnut lint
pnpm walnut format:check
pnpm walnut e2e:default
pnpm walnut lint:docs-refs
pnpm walnut lint:doc-ts
pnpm walnut lint:doc-budget
pnpm walnut build:docs
pnpm prepush
```

> `test:integration` / `openapi:check` / e2e 需要解密后的 env 与 PG/Redis；环境缺失时先修环境，
> 不摘闸。桌面原生对话框与摄像头属于「手工 smoke + 真机」验收，不冒充 CI 门禁。
> H0 的最低验收：`contract:lint` + `contract:i18n` + `openapi:check` + `server test -- error`
> 全绿，且 `response-code` / 异常类 / ErrorMap / 手抄码表 / i18n / OpenAPI / schema / 文档基线
> 八处一致。

## 14. 与既有计划的接缝

- **App realm 登录计划**：本计划不实施小程序的 OTP / 密码；native 签名参数化与
  「匿名 + 原生免签」表达并入 Auth 内核重构 `K`，两篇共用，不要各写一份。
- **Auth 内核重构（K）**：本计划消费 [`auth-kernel-refactor-plan.md`](./auth-kernel-refactor-plan.md)
  的 `AuthContext` / `@Public` / `@RequireRealm` / `@RequireClientType` / `@NativePreAuth` /
  `AuthPolicyService` / 错误码 owner / guard 顺序；**K4 冻结前端点批 `blocked`**。K 的
  §4.3 已登记本计划需要回改的章节，本稿即该回改结果。若 K 的元数据命名变化，以 K 为准
  （见「Auth 内核衔接」节）。
- **R3**：`/auth/qr/events` 与「确认发生在 A 实例、轮询在 B 实例」只依赖 Redis 状态；
  推送依赖 R3 的 `auth.*` 事件总线。Q4 必须在 R3 的 `event-bus.types.ts` 增加
  `auth.login-intent.state`，不另建总线。R3 未落地时 SSE 不启动。
- **桌面端壳计划**：本计划不改变「关窗即退出」的 P0 语义；托盘常驻是独立议题。壳的自动更新
  通道必须先于「设备密钥 + 深链」对外发布，否则安全修复 / 摘要公钥轮换无法下发。
- **小程序计划**：`miniapp` 仍只服务 app realm；本计划明确拒绝其作为 admin-web 确认端，
  页面若被扫到只提示「当前账号不能确认管理端登录」。
- **文档**：本文新增后需要在 `apps/docs/.vitepress/config/zh.ts` 的 plans 侧边栏登记才可达；
  本计划不改侧边栏，留主对话处理（已登记，评审不改）。

## 15. 术语

| 术语             | 含义                                                                                                        |
| ---------------- | ----------------------------------------------------------------------------------------------------------- |
| intent / 票      | 一次登录请求的服务端状态对象；QR 与 device 两类，同一状态机                                                 |
| verifier         | device 流中只由 Web 持有的随机秘密；服务端只存 `sha256` 哈希                                                |
| challenge        | 服务端生成、随唤醒通道传递的公开随机值；参与签名，防拼接                                                    |
| matchCode        | 服务端生成的 **6 位数字**短码，同时展示在发起端与确认端，仅供人眼比对                                       |
| 确认端           | 已登录的 admin realm 客户端；QR 为 `admin-mobile`，device 为桌面壳；票内写 `attach.realm` / `approve.realm` |
| claim / exchange | 唯一签发会话的两个端点；原子消费票据后调 `generateAuthTokens`                                               |
| summary          | 服务端签名的主进程展示摘要（站点 / 浏览器 / 地点 / 短码 / 过期），renderer 不参与                           |
| tombstone        | 终态票据的短时保留记录，用于拒绝重放与给出明确提示                                                          |
