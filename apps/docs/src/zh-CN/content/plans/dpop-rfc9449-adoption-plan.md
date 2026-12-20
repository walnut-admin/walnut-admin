# DPoP（RFC 9449）采纳计划：Round8 决策 A 暂不立项、B′ 保留条件触发（2026-12-20）

> **状态**：**Round8 决策（2026-12-20）：A 暂不立项 / 保持 X-Sign v2；B′ refresh-token-only 保留条件触发（不排期）；本轮不实施**（不改业务代码、token、contract、DB、端点）。
> 决策依据：本仓是内部四端闭环、无 OAuth 授权服务器（AT 是自定义 HS256 JWT，无 `cnf`），DPoP 不覆盖 body / headers、不能替代 X-Sign v2；无外部互通 / 合规驱动，也无「RT 被窃后离线重放」的量化事件。完整 RFC 9449 / B / C 均不立项；未来出现触发条件时再按 §3 的 B′ 范围评估，且仍不宣称 RFC 9449 合规。
> 本文是 [DPoP 调研](../industry-research/dpop-rfc9449-research-2026-12-20.md) 的计划配套；调研负责标准、字段、与 OPAQUE / 现有签名 /
> 四端 / 网关的对比，本文只回答「做不做、做到哪、先做什么、怎么退」。
> **口径**：Round7 P0（Sign v2 / ticket / 响应签 / R2-B）**已落地**（收口 `b6c56772`）；DPoP **不替代** X-Sign v2 的 body 完整性覆盖，
> DPoP 与 OPAQUE 无关、不是「OPAQUE 推荐流程」。本文的工作量为粗估（推断），须 PoC 校准。
>
> **相关**：[P1/P2 与长期路线](./request-signing-p1-p2-longterm-plan.md) ｜ [四端 SDK 架构与 Sign v2 数据流](./request-signing-architecture.md) ｜
> [请求签名加固计划](./request-signing-hardening-plan.md) ｜ [ADR 0054](../adr/0054-request-signing-hardening-v2-and-device-proof.md) ｜
> [RFC 9421 迁移计划](./rfc9421-http-message-signatures-migration-plan.md) ｜ [roadmap/client-sdk §3.3](../roadmap/client-sdk.md)

## 0. 一页结论

- **定位**：DPoP 是「OAuth token 的 sender-constraining」标准（RFC 9449）：客户端每请求附一个用会话 / 客户端私钥签的 proof JWT，
  服务端用公钥验签并核对 token 的 `cnf.jkt`，从而让「偷到 token 但没有私钥」的一方无法使用。
- **不是**请求体完整性签名（不覆盖 body / 大部分 headers），**不是** client authentication，也不是 OPAQUE 的替代或推荐组合；**不能替代** X-Sign v2。
- **不是**「在自定义 API 上叫 DPoP 就合规」：RFC 9449 是 OAuth 2.0 token sender-constraining；自定义 API 只应叫 **DPoP-like / 自定义 PoP**（复用 proof 形状与验证子集），
  除非完整实现 OAuth AS / RS 角色、token_type、Authorization scheme、`cnf.jkt`、`ath` 等并对齐错误语义。
- **与现状的差距**：没有 OAuth 授权服务器 / token endpoint；AT 是自定义 HS256 JWT，无 `cnf`；无 `Authorization: DPoP`；
  `htu` 在反代 / 桌面 loopback / 路径前缀下需要 canonical 规则；四端与网关都要适配。
- **Round8 决策（2026-12-20）**：**A 暂不立项**——保持 X-Sign v2 + 现有 CAP / Risk / Device / 限流，不占排期。**B′（refresh-token-only DPoP-like 最小试点）保留为条件触发选项**：只把 public client 的 refresh token 绑定到 P-256 公钥，只在登录 / 刷新端点带 proof，**AT 仍是短寿 Bearer**，X-Sign v2 / ticket / 响应签 / API 路径 / 网关全不动；粗版 1–2 天、含测试 / 评审 / 可能的 RT 绑定 migration 为 **4–8 人日**，默认关闭 feature flag。
  B（资源访问每请求 proof，6–12 人日 Web/Desktop + server）与 C（完整 RFC 9449 + OAuth 兼容）**均不立项**。
- **决策理由**：内部四端闭环、无第三方 verifier；无 OAuth AS，AT 无 `cnf`、无 `Authorization: DPoP`；DPoP 不覆盖 body / headers，不能减少 X-Sign v2 / ticket / 响应签的工作；无外部互通 / 合规需求，也无 token 被窃跨端重放的量化事件。两套机制叠加会增加复杂度与排障面；**不宣称 RFC 9449 合规**。
- **触发条件（任一成立再评估 B′）**：出现「refresh token 被窃后离线重放」的真实威胁 / 安全事件；要开放 OAuth 风格 API 或第三方客户端互通；合规 / 外部安全评审明确要求 token sender-constraining。触发时先安全评审 + 所有签发 RT 入口清单 + 范围锁定（见 §3 / §6），仍不默认扩到 B / C。

## 1. 决策问题与边界

**要回答的问题**：我们是否要把一部分请求的 token 安全从「Bearer（谁拿到谁用）」升级为「sender-constrained（持有私钥才能用）」？
以及这件事是现在做、做最小试点，还是留作 P2 / 等 OAuth 需求？

**本轮 / 本文不解决**：

- 不替换 X-Sign v2 的 body / path / query / ticket / 响应签；
- 不改 OPAQUE 登录（OPAQUE 仍然负责用户认证，RFC 9807 与 RFC 9449 互不依赖）；
- 不新开 OAuth 2.0 授权服务器、不做客户端注册 / 同意页 / OAuth 生态兼容（那是选项 C）；
- 不把 DPoP 写成「OPAQUE 推荐流程」或「已解决请求篡改」；
- 不在本轮改 contract 错误码、DB migration、四端全量升级窗口。

**威胁模型（决定值不值得做的关键）**

| 威胁                                                            | X-Sign v2 是否相关                                                    | DPoP 是否相关                                                                                            |
| --------------------------------------------------------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| 请求被改 / body 被换 / 重放                                     | 是（覆盖 path / query / body / ticket / nonce / 时间窗）              | 否（仅 method + URI）；**不能替代**                                                                      |
| token 被窃（XSS 导出、日志 / 代理泄露、跨设备复制）后在别处重放 | 部分（AT + 签名材料都可能被一起偷；若只偷 AT，签名仍要求 `kReq`）     | **是**：没有私钥无法生成 proof；`cnf.jkt` 绑住 token 与 key                                              |
| 共享 secret 被提取 / 服务端拖库                                 | 不解决（`aesKey` / `sessionKey` 派生 HMAC；服务端有 hash / 共享材料） | 部分：DPoP 私钥只在客户端；但 token 仍由服务端签发，且服务端被完全攻陷仍可发 token（只是没私钥签 proof） |
| 合法会话自动化 / 爬虫                                           | 不直接解决（靠 Risk / CAP / 行为 / 限流）                             | 不解决（攻击者可用真实客户端 key）                                                                       |
| 已登录自动化脚本调用私钥                                        | 不解决                                                                | 不解决（XSS / 同源脚本仍可签 proof；RFC 明确）                                                           |
| 凭证被导出后离线使用（refresh token）                           | 部分（RT 绑定 sid / jti / device，但不绑公钥）                        | **是**：public client 的 RT 绑定 key，刷新需 proof——**B′ 即只解决这一层**（AT 仍 Bearer）                |

> 如果主要威胁是「请求内容被改 / 无密钥伪造」→ 现有 v2 已经对症；如果主要威胁是「token 被偷后还能用」→ DPoP 对症；
> 如果主要威胁是「合法会话自动化 / 撞库」→ 应投 Risk / CAP / 限流 / 行为，不是 DPoP。

## 2. 四个选项与建议 {#options}

| 选项                                                  | 内容                                                                                                                                                                                                                                                                                                                                                                                     |                                                              粗估（推断） | 建议                                                                                                                                                                                 |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **A. 不做（维持现状）**                               | 保留 X-Sign v2 + 现有 CAP / Risk / Device / 限流；DPoP 作为 P2 选项登记，等触发条件                                                                                                                                                                                                                                                                                                      |                                                                         0 | **Round8 决策（2026-12-20）：暂不立项**，不占排期                                                                                                                                    |
| **B′. refresh-token-only DPoP（条件触发的最小试点）** | Web / Desktop + server；新 ES256 keypair；**所有向试点端签发 RT 的登录入口 + `/auth/refresh`** 都带 `DPoP` proof（无 `ath`）；public client 的 **RT 绑定 `jkt`**（优先不改表：RT 载荷 / claim 或 Redis；不可行则加列 migration），刷新需同一 key proof；**AT 仍为短寿 Bearer**；**不改** API 路径 / `Authorization: DPoP` / X-Sign v2 / ticket / 响应签 / 网关；feature flag；错误码复用 | 粗版 1–2 天；含测试 / 评审 / 可能 migration **4–8 人日**；四端 10–18 人日 | **保留条件触发、不排期**：出现 RT 窃取真实威胁 / OAuth 互通 / 合规要求再批；先回答「RT 窃取防护值不值得继续」；诚实写成 refresh token sender-constraining 试点，不是 per-request PoP |
| **B. 资源访问 DPoP-like**                             | 在 B′ 上再加：`Authorization: DPoP` + 每请求 proof（`ath` MUST）+ AT `cnf.jkt` + API 路径 `htu` + CORS / 网关 / 请求层适配；保留 X-Sign v2                                                                                                                                                                                                                                               |                 **6–12 人日**（Web/Desktop + server，不含四端）；四端另计 | 仅当用户要求 access token 也 sender-constrained / 做 per-request PoP；比 B′ 明显更重                                                                                                 |
| **C. 完整 RFC 9449 + OAuth 兼容**                     | OAuth 授权服务器 / token endpoint、`token_type=DPoP`、`Authorization: DPoP`、`cnf` / introspection、metadata、错误语义、客户端注册；四端 + 网关全量适配                                                                                                                                                                                                                                  |                                      另加 15–30 人日（+ 四端 12–22 人日） | **本轮不做**；另立 ADR；只有当要开放 OAuth 风格 API / 第三方接入时才有必要                                                                                                           |

**为什么 Round8 决策 A，并把 B′ 保留为条件触发，而不是 B / C**：

- 本仓没有 OAuth 2.0 授权服务器的既有抽象；完整 RFC 9449 需要改 token 签发、资源访问、错误、元数据、客户端与网关，不是加 guard；
- DPoP 不覆盖 body / headers，**不能减少 X-Sign v2 的工作**；两套机制叠加会增加复杂度与排障面；
- 当前没有「token 被窃跨端重放」的已量化事件；按「先用监控回答哪类攻击在发生」的原则，不应无数据地复杂化；
- 若未来出现触发条件，**B′** 只在 token endpoint 验证、不改 API 请求 / 网关 / CORS 全域，能用最小改动回答「RT 窃取防护值不值得继续」；
  同时**不破坏**已实施的 v2。B 的 per-request proof 代价高得多，先不默认。

## 3. 若选 B′ / B：最小试点计划

> **B′ = 只约束 refresh token（首选）**；**B = B′ 的基础上再做资源访问每请求 proof**。下面先给 B′ 的范围与时间盒，再列 B 的追加项。

### 3.1 范围与非目标

**B′ 做（首选范围）**

- 仅 **Web / Desktop + server**（WebCrypto ES256 / P-256；共享 admin 产物）；不接 miniapp / mobile。
- 客户端：**新的** P-256 签名密钥对（non-extractable；现有设备 RSA 是 RSA-OAEP 解密密钥，**不能用于签名**）；私钥进 IDB（Web/Desktop）。
- 只在**登录 / 刷新 token 的端点**带 `DPoP: proof`：`typ=dpop+jwt`、`alg=ES256`、`jwk`、`jti`、`htm`、`htu`（token / refresh endpoint 的固定公共 URL，不含 query / fragment）、`iat`；
  server 下发 nonce 时带 `nonce`；**无 `ath`**。
- **必须覆盖所有会签发 RT 的登录入口（关键，防绕过）**：当前能拿到 RT 的路径不止 OPAQUE（OTP、OAuth、微信、QR exchange、device claim 等登录路径与 `/auth/refresh`）。
  B′ 的试点端 / 账号策略下，**所有向 public client 签发 RT 的入口都必须要求 DPoP proof 并在 RT 上写 `jkt`**；否则攻击者走未覆盖入口就能拿到未绑定 RT，B′ 价值被打穿。
  D1 必须按实际 controller 路由清单列出所有签发 / 轮换 RT 的端点（含 `/auth/refresh`），逐个覆盖；未覆盖的入口在试点期对试点端**拒绝签发 RT**（或仅允许无 DPoP 旧端 + 明确记录缺口），不能默认放过。`htm=POST`、`htu` 用各端点的固定公共 URL。
- 服务端：登录 / 刷新链验证 proof；**public client 的 RT 绑定 `jkt`**（RT 主记录当前在 PG `auth_refresh_token`，没有 `jkt` 列：优先不改表——在 RT JWT / 加密载荷携带 `jkt`，或 Redis `rt-jti → jkt` 映射；不可行则**加列 migration**，工作包另计）；
  刷新必须带同一 key 的 proof；新 RT 继续绑定（RT 轮换 revoke-and-insert 时**继承 `jkt`**）；踢端 / 撤销 / 删除设备时清理覆盖；
  **AT 仍为短寿 Bearer**，继续由现有 X-Sign v2 + ticket + 响应签 + CAP / Risk / Device 保护。`Authorization`、API 路径、CORS、网关均**不改**。
- **不改** X-Sign v2 的全部行为；feature flag 默认关；指标按端 / 绑定状态 / 失败原因；结构化日志不记 token / proof / 私钥。
- **诚实口径**：fresh-token-only 是 **refresh token sender-constraining 试点**（DPoP-like，只约束 RT）；不是 per-request PoP，不是完整 RFC 9449；
  偷到的 AT 在有效期内仍可用；XSS / 活的恶意客户端仍可。它直接防的是「长期 refresh token 被窃后的持久离线冒充」。

**B 追加（仅当要求 access token 也 sender-constrained）**

- 仅 **已认证请求**（pre-auth 登录 / OPAQUE / OTP / CAP / 设备注册仍走 v1/v2 + 现有链路）。
- 在 B′ 基础上：每请求带 `DPoP: proof`（含 `ath` MUST）；`Authorization: DPoP`；AT 绑定 `cnf.jkt`（或 Redis `sid → jkt`）；
  proof 校验 guard 在 JWT 之后、业务 / 权限之前（顺序需评审）；`htu` 覆盖 API 路径 / 反代 / 桌面 loopback；CORS allow `DPoP` / expose `DPoP-Nonce`、`WWW-Authenticate`；网关透传；
  拒绝 Bearer 回落的开关（试点端）。
- 两套随机数 / 重放明确分工（建议：`jti` 承担 token 层、`X-Nonce` 承担请求层）。

**明确不做（B′ / B 共同）**

- 不改 OPAQUE、不改登录方式、不新增 OAuth 端点 / 元数据 / token_type 语义（试点是自定义 profile，**不宣称完整 RFC 9449**）。
- 不改错误码 contract（优先复用 401xx；具体映射由 owner 在评审定）。
- **不预设「不做 DB migration」**：B′ 的 RT 当前在 PG `auth_refresh_token`（无 `jkt` 列）。优先不改表（RT 载荷 / claim 或 Redis 映射）；若 RT 格式不允许、或 Redis 映射与 PG 权威不一致风险不可接受，则**加列 migration**（D1 评估，另计 0.5–1 天，含实体 / 查询 / 清理 / 回滚）。
  B 优先 AT claim / Redis 映射；任何 migration 走评审 + 回滚。
- 不做 miniapp / mobile、不做响应签、不做 per-session 非对称请求主签名（那是另一个长期项）。

### 3.2 工作包与顺序（B′ 时间盒 1–2 天；B 追加）

| #          | 工作包                                       | 内容                                                                                                                                                                                                                                                                |                                 估时 | 依赖 / 出口                                                         |
| ---------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -----------------------------------: | ------------------------------------------------------------------- |
| D0         | 决策与范围锁定                               | 用户拍板 A / **B′** / B / C；锁定 B′ 范围 / 时间盒 / owner / 回滚                                                                                                                                                                                                   |                               0.5 天 | 本文 §6；不做 C                                                     |
| D1         | 服务端 proof 校验 + RT 格式 / 入口清单（B′） | JOSE 库解析 JWT / JWK、`typ` / alg 白名单 / 无私钥 / 签名；`htm` / `htu`（各签发入口固定公共 URL）/ `iat` / `jti` / `nonce`；Redis `jti` 重放；**列出所有签发 / 轮换 RT 的入口**；确认 RT 格式能否携带 `jkt`（否则评估加列 migration）；单测 + 负例；**不含 `ath`** |                                 1 天 | 参考向量 & 负例通过；入口清单完整；RT 绑定载体定案；不改 v2 / API   |
| D2         | RT 绑定 + 客户端（B′）                       | Web / Desktop ES256 keypair；所有试点端登录入口 + 刷新请求带 `DPoP` proof；RT 记录绑定 `jkt`（优先不改表；不可行则含 migration）；轮换继承 `jkt`；未覆盖入口拒发 RT；AT 仍 Bearer；feature flag                                                                     | 1 天（+ migration 0.5–1 天，若需要） | 正常登录 / 刷新通过；无 key / 错 key / 错 htu / 重放 / 绕过入口拒绝 |
| D3         | 集成与验收（B′）                             | Web E2E 所有登录入口 + 刷新（真实后端）；偷 RT 无 key / 错 key / 重放 / 撤销 / 踢端 / key 丢失；X-Sign v2 全量回归；回滚；指标                                                                                                                                      |                       1 天（可并行） | 验收矩阵（见调研 §6.2 `#rt-only-pilot`）通过；回滚演练              |
| D4（仅 B） | 资源访问 proof                               | `Authorization: DPoP` + 每请求 proof（`ath` MUST）+ AT `cnf.jkt` + API 路径 `htu` + 请求层 / CORS / 网关；Bearer 回落拒绝                                                                                                                                           |                               3–5 天 | 见调研 §6.3 矩阵；v2 仍保留                                         |
| D5（仅 B） | B 的桌面 loopback / 反代 / 灰度 / 四端评估   | 桌面 loopback `htu`、反代、CORS、多标签、指标；miniapp / mobile 另估                                                                                                                                                                                                |                               2–4 天 | 验收 / 回滚；是否继续由用户决定                                     |

> **B′ 口径**：**粗版 1–2 天**（proof 校验 + RT 绑定 + 基本验收）；**含完整测试 / 安全评审 / 可能的 RT 绑定 migration 为 4–8 人日**（四端另计 10–18）。
> 若 D1 就发现 token endpoint / RT 格式 / 入口清单 / `htu` 需要大改，**立即停**并在 §6 记录，不蔓延成 B / C。
> **RT 绑定实现**：现 RT 主记录在 PG `auth_refresh_token`（无 `jkt` 列）。优先不改表（RT 载荷 / claim 或 Redis `rt-jti → jkt`）；若不可行则加列 migration（另计 0.5–1 天）；
> 无论哪种都必须随 RT 轮换（revoke-and-insert）继承 `jkt`，并覆盖踢端 / 撤销 / 删设备清理。**不要把「不改表」写成既定事实。**

### 3.3 技术决策点（试点前必须写进实现说明）

1. **绑定载体**：**B′** 把 `jkt` 写 RT 记录（DB 列或 Redis；TTL / 轮换 / 撤销随 RT）；**B** 再把 `cnf.jkt` 写进 AT（JWT 仍 HS256，需改 payload 读取与旧 token 兼容）或 Redis `sid → jkt`。
   实现后写清刷新 / 轮换 / 撤销 / 踢端 / 旧 token 窗口。
2. **`htu` canonical**：**B′** 只用 token / refresh endpoint 的固定公共 URL（客户端实际请求 URL 去掉 query / fragment；服务端按 public base URL 重建）；
   **B** 才需要覆盖 API 路径 / 桌面 loopback / 反代（桌面 loopback 由主进程传真实对外 URL；反代以受信 `X-Forwarded-*` 配置为源，**不能信客户端自报**）。
3. **nonce**：是否在本试点就启用服务端 nonce？建议启用（`DPoP-Nonce` + `use_dpop_nonce` 重试一次），否则只能靠 `jti` + 短 `iat` 窗口；
   **一旦下发过 nonce，就必须拒绝不带 nonce 的 proof**；同一 nonce 可多次复用（防重放靠 `jti` 唯一 + `iat` 窗口，不是 nonce 一次性）；
   注意 CORS expose `DPoP-Nonce` 与 `WWW-Authenticate`、响应缓存策略、客户端重试预算。
4. **是否强制 `Authorization: DPoP`**：**B′ 不涉及**（AT 仍 Bearer）；**B** 才对试点端强制（禁 Bearer 回落）；开关可回滚。
5. **与 X-Sign 的顺序**：**B′** 只在登录 / 刷新链验 proof（无 `ath`）；**B** 再在 JWT 之后、业务之前验每请求 proof（需要 token 的 `ath`），并先于 / 独立于 SignGuard 的 X-Sign v2；
   失败码与指标要能区分「DPoP 失败」与「X-Sign 失败」。Guard 顺序改动需架构 drift / 测试。
6. **key 存储 / 多标签 / 刷新 / 登出**：Web 用 IDB non-extractable + Web Locks；新登录 / 刷新是否轮换 key；key 丢失 → 重新登录；登出清 key；
   多标签共享同一看。miniapp / mobile 本轮不接，但接口预留。
7. **CORS / 网关**：**B′** 只涉及 token / refresh 端点（`DPoP` 头在该端点 allow；`DPoP-Nonce` / `WWW-Authenticate` expose）；**B** 再把 `DPoP` 加进 API allowHeader；预检不算 DPoP；WAF / 反代透传头。

### 3.4 验收与回滚

- **验收**：**B′** 见 [调研 §6.2 RT-only 测试矩阵](../industry-research/dpop-rfc9449-research-2026-12-20.md#rt-only-pilot)；**B** 见 [§6.3 资源访问矩阵](../industry-research/dpop-rfc9449-research-2026-12-20.md#pilot-acceptance)。
  正常登录 / 刷新通过；偷 RT 无 key / 错 key / 错 htu / 重放 / 撤销 / 踢端拒绝；B 还要 `ath` / 绑定不符 / Bearer 回落拒绝；alg / typ / 私钥泄露拒绝；
  v2 全量回归；回滚后基线恢复。
- **回滚**：feature flag 关 DPoP 校验 + 恢复 Bearer；无需 DB / wire 回滚（若写 AT claim 注意旧 token TTL）；保留 v2 路径与开关；
  观察指标：DPoP 失败率、nonce 重试率、401 分布、延迟；达到停止条件即回滚并记录。
- **停止条件**：`htu` / token endpoint / RT 记录问题无法在时间盒内稳定；RT 绑定链（刷新 / 撤销 / 旧 RT）风险不可控；v2 回归受影响；需要改 DB / contract 才能继续；用户不批准范围扩大。

## 4. 若选 C：完整 RFC 9449 / OAuth 兼容（本轮不做，仅登记）

若未来决定开放 OAuth 风格 API / 第三方客户端 / 合规要求，再单独立 ADR 评估：

- **阶段 C0**：调研 OAuth 2.0 授权服务器引入范围（是否自建 / 用成熟库），token 模型（JWT / opaque / introspection）与现有自定义 JWT 的共存；
- **阶段 C1**：token endpoint + `token_type=DPoP` + `cnf.jkt` + `dpop_jkt` + metadata + 错误语义；
- **阶段 C2**：资源服务器统一 `Authorization: DPoP` + proof 校验；与 v2 叠加；四端 / 网关 / CORS / 撤销 / 刷新；
- **阶段 C3**：与 RFC 9421（请求 / 响应签名）和 per-session 非对称底座合并评估，避免三套并行；
- **阶段 C4**：灰度 / 指标 / sunset Bearer（如果适用）。

> 触发：出现真实 OAuth 互通 / 第三方客户端需求，或用户明确要求标准化 token 安全；不是本轮讨论范围。

## 5. 与现有系统的接缝（评审清单）

- **token 签发 / 刷新**：AT / RT 当前自定义 JWT；无 `cnf`、无 `token_type`；**B′** 只在 RT 记录绑定 `jkt`（DB / Redis）；**B** 才在 AT 里放 `cnf.jkt` 或 Redis `sid → jkt`。
  刷新是否轮换 key、旧 AT / 旧 RT 仍有效的窗口、撤销 / 踢端要写清。
- **Guard 顺序**：现有 `IP → Security → Device → Risk → CAP → JWT → Realm → Risk → CAP → MFA → Sign → Lock → Throttler → Authorization`；
  **B′** 的 proof 校验在登录 / 刷新链（签发 / 轮换 token 之前）；**B** 的每请求 proof 校验在 JWT 之后（需要 token 绑定信息）、业务 / 权限之前，与 `SignGuard` 的相对顺序要定。
- **`X-Sign` v2 不回归**：v2 的 canonical / ticket / 响应签 / nonce / 时间窗 / 双读继续有效；DPoP 失败码不能与 40112 / 40113 混淆导致错误重试。
- **错误码**：不新增 contract 码；评估复用 401xx（如 40101 / 40112）还是后续新增；AS / RS 的 `invalid_dpop_proof` / `use_dpop_nonce` 与现有错误壳 / `WWW-Authenticate` 如何映射（B′ 只有 token endpoint 侧）。
- **CORS**：**B′** 只涉及 token / refresh 端点（`DPoP` allow；`DPoP-Nonce` / `WWW-Authenticate` expose）；**B** 再把 `DPoP` 加进 API allowHeader；`X-Sign` / `X-Sign-Version` / `X-Sign-Ticket` 已在的 allowlist 保持。
- **网关 / 反代**：**B′** 不改 API 路径 / `Authorization`；**B** 才涉及 `Authorization` scheme 变化、API `DPoP` / `DPoP-Nonce` 透传、`htu` 的 public URL、缓存带 nonce 的响应、WAF 不误判。
- **SDK 分层**：DPoP proof 构造放 `@walnut/sign-sdk`（或新子路径）/ 端口；key 生命周期在 adapter / auth-sdk / storage-sdk；request 层只管重试预算与开关；
  不要把 HTTP / 错误码塞进 SDK。
- **四端**：Web / Desktop 试点优先；miniapp 纯 JS ECC 与 RNG / 包体；mobile WebCrypto / Keystore；多标签 / 刷新 / 登出清 key。
- **可观测**：结构化失败原因（无 proof / 验签失败 / bind 不符 / nonce 过期 / jti 重放 / alg 拒绝 / htu 不符）；不记录 token / proof / 私钥；
  按端 / 版本 / 失败原因指标；回滚开关。

## 6. Round8 决策（2026-12-20）与未来触发条件

> **Round8 文档收口（2026-12-20）**：用户 / lead 口径为 **A 暂不立项（保持 X-Sign v2）**；**B′ 保留条件触发、不排期**；B / C 不立项。原「2026-12-21 待用户拍板」的问题保留为触发后的评估清单；未触发时无需拍板、不占排期。

| #   | 决策项                                   | Round8 决策（2026-12-20）                                                                                                                                                                                                | 触发 / 说明                                                                                                            |
| --- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| 1   | 是否实施                                 | **A 暂不立项**；B′ 保留条件触发；B 资源访问 DPoP-like / C 完整 RFC 9449 不立项                                                                                                                                           | 内部四端闭环、无 OAuth AS、DPoP 不覆盖 body / headers、无量化 token 窃取事件；保持 X-Sign v2；**不宣称 RFC 9449 合规** |
| 2   | 若未来触发 B′：范围                      | 仅 Web/Desktop + server；**所有向试点端签发 RT 的入口 + `/auth/refresh`** 带 proof；RT 绑定 `jkt`；**AT 仍 Bearer**；不改 API / 网关 / X-Sign v2 / 错误码；feature flag；粗估 4–8 人日（含测试 / 评审 / 可能 migration） | 出现 RT 窃取真实威胁 / OAuth 互通 / 合规要求；先安全评审 + RT 入口清单 + 范围锁定                                      |
| 3   | 绑定载体                                 | B′：RT JWT / 加密载荷携带 `jkt`、或 Redis `rt-jti → jkt`、或加列 migration；B：AT `cnf.jkt` 或 Redis `sid → jkt`                                                                                                         | 触发后由 D1 定稿；**不预设「不改表」**（不可行则 migration，另计 0.5–1 天）                                            |
| 4   | 刷新 / 轮换                              | RT 绑定与轮换；key 是否随刷新 / 登录轮换；key 丢失恢复                                                                                                                                                                   | 触发后评审；B′ 默认 RT 绑定 + 重登录恢复                                                                               |
| 5   | `htu` 规则                               | B′：token / refresh endpoint 固定公共 URL；B：API 路径 / loopback / 反代                                                                                                                                                 | B′ 只覆盖 token endpoint；B 再测桌面 loopback / 反代（触发 B 时）                                                      |
| 6   | Bearer 共存                              | B′：AT 仍 Bearer；B：试点端禁 Bearer 回落                                                                                                                                                                                | B′ 不改；B 试点端强制、开关可回滚                                                                                      |
| 7   | nonce                                    | 是否启用服务端 nonce；重试一次策略                                                                                                                                                                                       | 触发后建议启用；`DPoP-Nonce` CORS expose                                                                               |
| 8   | 失败码                                   | 复用 401xx 还是新增                                                                                                                                                                                                      | 不改 contract；先复用 + 结构化日志（触发后确认）                                                                       |
| 9   | 与 v2 / per-session asym / RFC 9421 关系 | 独立试点 / 作为 P-256 会话密钥底座的一部分                                                                                                                                                                               | B′ 先独立（不增大范围）；结论供长期路线复用                                                                            |

**未来触发条件（保留，任一成立再启动评估）**：

1. 出现「refresh token 被窃后离线重放」的真实威胁 / 安全事件（监控或事故证明）；
2. 需要开放 OAuth 风格 API / 第三方客户端互通 / 合规（如 FAPI 类）要求 token sender-constraining；
3. 决定推进 per-session 非对称（session key 底座）并希望先做 token 绑定试点。

触发后的工作包 / 时间盒 / 回滚 / 停止条件仍按 **§3（B′ 试点计划）**、**§4（C 阶段）** 执行；若 D1 发现 token endpoint / RT 格式 / 入口清单 / `htu` 需要大改，立即停在 §6 记录，不蔓延成 B / C。

## 7. 相关

- [DPoP（RFC 9449）调研](../industry-research/dpop-rfc9449-research-2026-12-20.md) —— 标准、字段、流程、OPAQUE 区别、兼容 / 风险 / 试点测试矩阵
- [P1/P2 与长期路线](./request-signing-p1-p2-longterm-plan.md) —— 与 per-session 非对称、RFC 9421、mTLS 的阶段关系
- [四端 SDK 架构与 Sign v2 数据流](./request-signing-architecture.md) ｜ [请求签名加固计划](./request-signing-hardening-plan.md) ｜ [ADR 0054](../adr/0054-request-signing-hardening-v2-and-device-proof.md)
- [RFC 9421 调研](../industry-research/rfc9421-http-message-signatures-research-2026-12-20.md) · [RFC 9421 迁移计划](./rfc9421-http-message-signatures-migration-plan.md)
- [OPAQUE 认证](../shared/opaque.md) · [接口签名安全防护](../shared/sign.md) · [设备与请求安全](../backend/permissions/request-security.md)
- [四端客户端 JSSDK 路线图 §3.3](../roadmap/client-sdk.md) · [架构待办](../monorepo/architecture-todo.md)
