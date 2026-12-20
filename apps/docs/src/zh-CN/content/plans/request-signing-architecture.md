# 四端请求签名 SDK 封装架构与 Sign v2 数据流（Round7 已实现，2026-12-20）

> **定位**：用两张总图 + 两张时序图回答三件事：**四端怎么接同一套签名机制**、**SDK 机制与 business 拦截器的边界在哪**、
> **Round7 已实现的 Sign v2 / 一次性 ticket / 响应签名 / R2-B 怎么走**。
> **状态口径（2026-12-20，Round7 已合入）**：收口 `main` @ `b6c56772`；Sign v2、一次性 step-up ticket、高价值响应签名、R2-B、
> 旧签名退役**均已落地**（ADR 0054 → `Accepted`）。逐项实现摘要见 [Round7 实现摘要](../monorepo/round7-signing-hardening.md)；
> 证据在 gitignored `verification-artifacts/2026-12-20-round7/reports/`。**P1/P2（per-session 非对称 / DPoP / RFC 9421 / mTLS /
> 开源自托管 / R1b 权限）仍未实施**，见 [P1/P2 与长期路线](./request-signing-p1-p2-longterm-plan.md)。
> **Round8 追记（2026-12-20）**：`SIGN_V2_MODE` 默认改 **`required`**（v1 sunset；`dual` / `observe` / `off` 仅显式回滚 / 兼容测试）；SEC-5（nonce 验签后记录 + `/security/sign/challenge` 20 次 / 60s / IP 限流）；OTP-only 改密 reauth ticket 等价 proof（仅 `change-password/finish`，且仅账号无可用 step-up 方式时）；sign / 响应签名指标。见 [Round7 实现摘要 §13](../monorepo/round7-signing-hardening.md)。
> **配套**：[请求签名加固计划](./request-signing-hardening-plan.md) ｜ [P1/P2 与长期路线](./request-signing-p1-p2-longterm-plan.md) ｜
> [DPoP 调研](../industry-research/dpop-rfc9449-research-2026-12-20.md) · [DPoP 计划](./dpop-rfc9449-adoption-plan.md) ｜
> [RFC 9421 调研](../industry-research/rfc9421-http-message-signatures-research-2026-12-20.md) · [RFC 9421 迁移计划](./rfc9421-http-message-signatures-migration-plan.md) ｜
> [开源自托管反滥用调研](../industry-research/self-hosted-open-source-anti-abuse-research-2026-12-20.md) ｜
> [四端签名与加密覆盖矩阵](../shared/sign-four-end-coverage.md) ｜ [请求签名 SDK](../shared/sign-sdk.md) ｜
> [设备与请求安全](../backend/permissions/request-security.md) §5.4 / §5.5 / §9。

## 0. 一页结论

1. **四端只有三份前端认证 / 签名代码**：`apps/admin` 与 `apps/desktop` 共用同一份 admin 渲染产物；
   `apps/miniapp`、`apps/mobile-app` 各自一份。四端统一 **browser-style**（设备 RSA + PoP + `/aes-key` + 双因子 / 匿名单因子 HKDF），
   旧 native `signKey` 体系（`MiniAppSignService` / `NativeSignService` / `/security/sign/miniapp/key` / 微信 `signKey*` 字段）与旧拦截器
   **已在 Round7 彻底删除**（旧路径 → 40400 NOT_FOUND）。
2. **「SDK 机制」与「business 拦截器」不是一层**：
   - `@walnut/sign-sdk` / `@walnut/crypto-sdk` / `@walnut/storage-sdk` / `@walnut/auth-sdk` 是纯机制（canonical、HMAC、HKDF、
     RSA / AES、加密槽、会话状态机 / 单飞 / 版本）；不碰 HTTP、不拥有错误码 / 重试 / UI / 业务端点。
   - `@walnut/request` 是 **business** 层（不是 SDK）：请求编排、响应码策略、重试 / 重放预算、40112 / 40113 / 40102-rotate、
     签名材料 `ensure`、**`X-Sign-Ticket` 重放**、**响应验签 fail-closed**；通过 `SignerPort` 等端口调用机制；**不 import 认证 / 会话 SDK、不 import 签名编排**（**唯一例外（Round7 F1）**：`response-sign.ts` 为响应验签直接 import `@walnut/sign-sdk` 纯、无状态 crypto 原语；不 import session / auth / transport / 状态）。
   - 端内 adapter / 组合根把 SDK 绑到端口上；服务端 `SignGuard` 是唯一验签权威。
3. **签名材料三个根不能混**：`sessionKey` = 会话签名根；`aesKey` = 设备因子（HMAC / HKDF salt，不是数据 AES key）；
   `exportKey` = 客户端加密根（**客户端本地获得、不上送、不参与签名**）。v2 的 `kReq` / `kResp` / ticket 域由 `SHA256(sessionKey)` + `aesKey` + epoch 派生，
   不消费 `exportKey`；v2 新增的只有「派生」与「会话键 hash 回水」，不新增持久密钥 / DB 状态。
4. **Round7 四件实现**：**Sign v2**（`X-Sign-Version: 2` + `X-Sign: v2.<kid>.<hmac>`，canonical 10 字段含 **UA** 与 `ticketId`，body = wire 原始字节 SHA-256）；
   **一次性 step-up ticket**（40119 challenge → `POST /security/sensitive/verify` → 45s `st_…` → `X-Sign-Ticket` 重放一次 → Lua 原子消费；旧 15 分钟 `sensitive_op:*` 下线）；
   **响应签名**（`X-Response-Sign: v2.<kid>.<hmac>`，只签 v2 dual-factor 成功 JSON 白名单，客户端 fail-closed）；
   **R2-B**（`force` 换钥旧私钥 proof；`POST /security/sign/reset` 丢掉旧私钥的出口）。
5. **长期路线（per-session 非对称 / DPoP / RFC 9421 / mTLS）不在已实现范围**；它们是条件触发的 P2 / 长期候选，见
   [P1/P2 与长期路线](./request-signing-p1-p2-longterm-plan.md) 及其专项页面。

## 1. 分层与职责边界

| 层              | 目录 / 包                                                                                            | 负责（Round7 后）                                                                                                                                                                                                                                                                     | 不负责（边界）                                                                                                                                                                                            |
| --------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 四端载体        | `apps/admin` · `apps/desktop` · `apps/miniapp` · `apps/mobile-app`                                   | UI、登录页、路由、存储 adapter 实现、组合根、响应验签凭据注入、step-up UI                                                                                                                                                                                                             | 不各自复制一套 canonical / HMAC / HKDF 内核                                                                                                                                                               |
| 机制 SDK        | `@walnut/sign-sdk`（`packages/platform-any/sdk/sign`）                                               | v1 / v2 canonical 组装、HMAC-SHA256（WebCrypto 优先 / 纯 JS 回退）、HKDF（`deriveSignV2{Request,AnonymousRequest,Response,Key}`）、nonce / timestamp、协议头、v2 信封解析 / 签发、`exportKey` 通用 helper                                                                             | 不读存储、不发 HTTP、不判定错误码、不决定重试 / ticket / 响应验签                                                                                                                                         |
| 机制 SDK        | `@walnut/crypto-sdk`（`packages/platform-any/sdk/crypto`）                                           | AES-GCM、RSA-OAEP-SHA256、编码、v1 信封、KAT；`RsaProvider`（WebCrypto 优先 + `@walnut/crypto-sdk/rsa-purejs` 兜底）                                                                                                                                                                  | 不管理设备 / 会话生命周期，不落盘                                                                                                                                                                         |
| 机制 SDK        | `@walnut/storage-sdk`（`packages/platform-any/sdk/storage`）                                         | 记录 v2、AAD、`kid` / keyring / rotation、SecureVault 核心；Web adapter 在 `@walnut/client/persistent/storage-vault`                                                                                                                                                                  | 不决定「谁能读」（业务 / 权限）；不替代 OS Keystore / TEE                                                                                                                                                 |
| 机制 SDK        | `@walnut/auth-sdk`（`packages/platform-any/sdk/auth`）                                               | 会话记录、一次 issue + merge、`version` / stale 守卫、刷新单飞、signMaterial 协调、清理、step-up 事件；端口注入                                                                                                                                                                       | 不拥有错误码表 / 重试 / 失败清态 / revoke（在 `@walnut/request` 的 refresh-policy）                                                                                                                       |
| business 请求层 | `@walnut/request`（`packages/business/request`）                                                     | 请求组装顺序、响应码 canonical 策略、重试 / 重放预算、40102-rotate、40011 / 40012 / 40112 / 40113 自愈、单飞 `endSession`、陈旧守卫；`SignerPort` / `SessionPort` / `CapPort` / `StepUpPort` / **`responseSign` 端口**；**wireBody 归一、`X-Sign-Ticket` 写入、响应验签 fail-closed** | **不是 SDK**；不 import 认证 / 会话 SDK；**唯一例外（F1）**：`response-sign.ts` 可 import `@walnut/sign-sdk` 纯、无状态 crypto 原语（不 import 编排 / session / transport / 状态）；不持有密钥 / 存储实现 |
| 端内 adapter    | `apps/*` 的组合根（`apps/admin/src/utils/http/business` 等）                                         | 把 `SignerPort` / `SessionPort` / `CapPort` / `StepUpPort` / `responseSign` 绑到 `sign-sdk` / `auth-sdk` / 存储 / CAP；实现 `@walnut/request` 端口与请求 transforms                                                                                                                   | 不复制签名原文 / 加密原语                                                                                                                                                                                 |
| 服务端          | `SignGuard`（`apps/server/libs/guards/src/guards/sign.guard.ts`）+ `libs/security` sign 服务 + Redis | 版本分派（v1 / v2）、canonical 重建（含 rawBody）、时间窗、nonce、epoch / kid、**ticket 原子消费**、响应签名拦截器；唯一验签权威                                                                                                                                                      | 不依赖客户端「自报可信」；不做设备证明 / 反自动化判断（那是 Risk / CAP / 证明层）                                                                                                                         |

> 分层依据：[ADR 0052](../adr/0052-client-business-request-layer-and-business-group.md)（business 请求层）、
> [ADR 0053](../adr/0053-client-sdk-four-packages-and-session-key-policies.md)（四 SDK 与 `sessionKey` / `exportKey` 分离）、
> [ADR 0051](../adr/0051-client-sdk-auth-and-logging-boundaries.md)（SDK 下沉边界）。

## 2. 四端统一 SDK 封装架构（总图）

> 图例：实线 = 调用 / 数据流。Round7 已全部落地；P1/P2 候选不在本图。

```mermaid
flowchart TB
  subgraph ENDS["四端载体 · 只有三份前端认证代码"]
    WEB["Web · admin-web"]
    DESK["Desktop · admin-desktop<br/>同一 admin 构建 + loopback 反代"]
    MINI["Miniapp · miniapp"]
    MOB["Mobile · mobile-app"]
  end

  subgraph ADAPTER["端内 adapter / 组合根（apps/*）"]
    PORTS["端口实现<br/>SignerPort · SessionPort · CapPort · StepUpPort<br/>responseSign 验签 · RequestTransforms"]
  end

  subgraph SDK["platform-any/sdk · 纯机制层，不含 HTTP / 业务码"]
    SIGN["@walnut/sign-sdk<br/>v1 / v2 canonical · HMAC · HKDF · nonce · 协议头<br/>v2 信封与签发 · 响应 / anon key 派生"]
    CRYPTO["@walnut/crypto-sdk<br/>AES-GCM · RSA-OAEP · RsaProvider<br/>WebCrypto 优先 → rsa-purejs 兜底"]
    STORAGE["@walnut/storage-sdk<br/>记录 v2 · AAD · keyring · rotation<br/>加密槽：设备 RSA / sessionKey / exportKey"]
    AUTH["@walnut/auth-sdk<br/>会话记录 · 刷新单飞 · version / stale<br/>signMaterial 协调 · 清理 · step-up 事件"]
  end

  subgraph BIZ["business 业务封装层（不是 SDK）"]
    REQ["@walnut/request<br/>请求编排 · 响应码策略 · 重试 / 重放预算<br/>40112 / 40113 / 40011 / 40012 · 40102-rotate<br/>wireBody · X-Sign-Ticket 重放 · 响应验签 fail-closed"]
  end

  subgraph SERVER["服务端（apps/server）"]
    GUARD["SignGuard<br/>v1 / v2 版本分派 · canonical 重建<br/>时间窗 · nonce · kid / epoch · ticket 绑定"]
    SSTORE["Sign / Sensitive / Session / Cache<br/>RSA 公钥 · PoP challenge · aesKey<br/>sessionKey hash · challenge / ticket · USED 墓碑"]
    RESP["响应链<br/>WalnutAdminInterceptorResponseSign<br/>成功 JSON + X-Response-Sign + no-store"]
  end

  WEB --> ADAPTER
  DESK --> ADAPTER
  MINI --> ADAPTER
  MOB --> ADAPTER
  ADAPTER --> REQ
  ADAPTER --> SIGN
  ADAPTER --> AUTH
  ADAPTER --> STORAGE
  ADAPTER --> CRYPTO
  REQ -->|"HTTP + X-Sign / X-Sign-Version / X-Sign-Ticket"| GUARD
  GUARD --> SSTORE
  GUARD --> RESP
  RESP -->|"响应体 + X-Response-Sign"| REQ
```

**读图要点**

- **Web / Desktop 共用 admin 构建**：Desktop 不在渲染层另写一套 RSA / 签名；差异只在 Electron 壳（loopback 反代把
  `x-client-type` 纠正为 `admin-desktop`、承载登录确认 / 设备密钥等）。所以「Web / Desktop 同源」是代码事实，不是口号。
- **native 统一 browser-style**：miniapp / mobile 同样走设备 RSA + PoP + `/aes-key` + HKDF 派生 + 浏览器式 v2；旧 `signKey` 通道已删除（无第二套 native 签名协议）。
- **`@walnut/crypto-sdk` 不直接编排**：RsaProvider / AES / HKDF 是原语；谁生成设备密钥、何时登记、何时清材料，由 adapter + auth-sdk + request 编排。
- **`@walnut/request` 是拦截器所在层**：业务请求的「是否补签 / 是否重放一次 / ticket 何时写入 / 响应验签失败怎么报」都在这一层；
  它不知道密钥怎么做，也不打印 raw / 签名 / 密钥。
- **服务端 SignGuard 是唯一权威**：SDK 只决定「怎么签」，是否放行由服务端按版本分派 + canonical 重建 + 时间窗 / nonce / 绑定校验决定；
  `X-Sign-Ticket` 的**消费**在 `Sensitive` / `SensitiveForTarget` 守卫（业务 handler 之前），不在客户端。

## 3. 时序一：签名材料生命周期（含 R2-B 旧钥 proof / reset）

这张图把「设备 RSA / PoP / `/aes-key` / 会话材料」这条底座与 Round7 的 R2-B 扩展画在一起：**v2 只替换「每请求怎么签」和「响应怎么签」**，
RSA / PoP / `/aes-key` / 会话材料这条底座**不重做**。

```mermaid
sequenceDiagram
    autonumber
    participant C as 客户端<br/>sign-sdk · crypto-sdk · storage-sdk
    participant R as 端内 adapter · request
    participant S as 服务端<br/>Sign 服务 · Security
    participant Cache as Redis

    Note over C,Cache: 阶段 1 · 设备 RSA 与 PoP（Round6 底座 + Round7 R2-B）
    C->>C: 取或生成设备 RSA 密钥对<br/>Web / Desktop non-extractable；miniapp 纯 JS + AES-GCM 槽；mobile WebCrypto / Keystore 槽
    C->>S: POST /security/sign/challenge（公钥 + force）
    S->>Cache: 写 120s 一次性挑战<br/>deviceId + 新公钥指纹 + force + nonce
    S-->>C: challenge + challengeId<br/>force 换不同公钥时另带 previousChallenge（旧公钥加密的 previousNonce）
    C->>C: 新私钥解出 nonce；有 previousChallenge 时旧私钥解出 previousNonce<br/>解不开 = 旧钥丢失 → 走 /security/sign/reset
    C->>S: POST /security/sign/initial（公钥 · challengeId · nonce · force · 可选 previousNonce）
    S->>S: 设备级锁内 GETDEL 消费 challenge → 验新钥 PoP + 旧钥 proof / 指纹
    alt 已登记且 force 换不同公钥
      S->>S: 缺 / 错旧 proof 或旧指纹变 → 40099（公钥 / aesKey / sign ticket 不动）
    end
    S->>S: 验 PoP 通过 → 登记设备公钥（TTL 30 天）；覆盖成功清旧 aesKey + sign ticket
    Note over C,Cache: 阶段 2 · 登录与会话材料
    C->>S: 登录（OPAQUE / OTP / 二维码 / ...）
    S-->>C: AT + RT + sessionKey（签名根）<br/>exportKey 由客户端本地获得，不上送
    C->>C: sessionRoot = SHA-256（sessionKey）
    Note over C,Cache: 阶段 3 · 取 aesKey 与每请求签名
    C->>S: POST /security/sign/aes-key
    S-->>C: RSA-OAEP 加密的 aesKey + hkdfInfo
    C->>C: 私钥解出 aesKey（仅内存）<br/>按 epoch 现算 kReq / kResp（不缓存 key / kid）
    C->>R: 业务请求（method / path / query / content-type / wireBody / timestamp / nonce）
    R->>C: sign-sdk 计算 X-Sign（v2.<kid>.<hmac>）+ X-Timestamp + X-Nonce + X-Sign-Version: 2
    C->>S: HTTP 请求 + 签名头（+ 可选 X-Sign-Ticket）
    S->>S: SignGuard：版本分派 → 时间窗 → kid/nonce → 重建 canonical → HMAC 比对
    S-->>C: 业务响应（命中白名单的 v2 成功响应带 X-Response-Sign）
    Note over C,S: 旧钥丢失：POST /security/sign/reset（已认证 + 设备绑定 + fresh-login 或 内联凭据）→ 清公钥 / aesKey / ticket → 重新首次登记
```

**口径说明**

- 阶段 1 / 2 / 3 的路径、TTL、PoP 与双因子公式以 [设备与请求安全 §5.4](../backend/permissions/request-security.md) 与
  [四端签名与加密覆盖矩阵](../shared/sign-four-end-coverage.md) 为准；图是示意，不替代 `sign.guard.ts` / `sign.controller.ts` 的逐行事实。
- **Round6 已实现**：四端统一 browser-style；native 登录后必须带有效 AT + `x-device-id`（与会话绑定）才可做 PoP / 取 `aesKey`；
  admin / desktop 匿名 PoP 依赖签名 `DEVICE_ID` cookie。
- **Round7 R2-B**：`force` 覆盖不同公钥要求**旧私钥 proof**（`previousChallenge` → `previousNonce`，同一 challenge）；首次 / 同钥 force 不要求；
  旧公钥损坏（非合法 SPKI）只要求新钥 PoP 并 warn；`POST /security/sign/reset` 已认证 + 设备绑定 + fresh-login（**完整登录 + MFA 已验**的 ≤5min 会话，**refresh 不续期**；MFA-pending 不算，SEC-4）或内联 `{method,credential}`；
  **不再读旧 15 分钟 grant**；限流 8/60s → 42900；审计 `sign_key_reset`。
- **`SIGN_TICKET` 仍是设备级长期 cookie（v1 签名缓存，native 跳过）**；它与一次性 step-up 的 `X-Sign-Ticket` 是两回事，文档与日志必须分开写。

## 4. 时序二：Sign v2 请求 / 一次性 step-up ticket / 响应签名（已实现）

> 本图按 Round7 最终实现画：canonical 10 字段（含 **UA** 与 `ticketId`）、**无**通用 `POST /security/sign/ticket`（ticket 由
> `POST /security/sensitive/verify` 签发，见 §5.5）、响应 raw 为 `resp-v2` + nonce + status + bodyHash。详见
> [Round7 实现摘要](../monorepo/round7-signing-hardening.md) §2–§5。

```mermaid
sequenceDiagram
    autonumber
    participant C as 客户端<br/>@walnut/request + sign-sdk
    participant S as 服务端<br/>SignGuard v2 · Sensitive 守卫
    participant T as Redis<br/>challenge / ticket · v2 nonce
    participant B as 业务 Handler
    participant R as 响应签名拦截器

    C->>C: epoch = floor(timestamp / 12h)；kid = e<epoch><br/>kReq = HKDF(SHA256(sessionKey), aesKey, "walnut-reqsign-v2:req:"+epoch)<br/>kResp = HKDF(…, "walnut-reqsign-v2:resp:"+epoch)
    alt 目标端点要求高敏 step-up（Sensitive / SensitiveForTarget）
        C->>S: 业务请求（无 X-Sign-Ticket）
        S-->>C: 40119 meta{challengeId(sc_…,120s), level, operationType, availableMethods, preferredMethod, reason:ticket_missing}
        C->>S: POST /security/sensitive/verify {level, operationType, method, credential, challengeId}
        S->>T: GETDEL SECURITY:SENSITIVE:CHALLENGE:<id>（120s 一次性）
        S-->>C: 20000 {ticket: st_<exp>_<43 base64url>, expiresAt}（TTL 45s）
        C->>C: 重放同一目标请求：prepare 先写 X-Sign-Ticket，再 v2 签名（ticketId 进 canonical）
    end
    C->>S: 请求 + X-Sign-Version: 2 + X-Sign: v2.<kid>.<hmac> + X-Timestamp + X-Nonce<br/>+ 可选 X-Sign-Ticket
    S->>S: 版本分派 → 时间窗(past 120s / future 60s) → kid / epoch → canonical v2<br/>method/path/query/content-type/wireBody SHA-256/timestamp/nonce/kid/ticketId/ua
    S->>T: SET NX EX SECURITY:SIGN:NONCE:V2:<kid>:<nonce>（240s）
    S->>S: 重建 canonical + HMAC 常量时间比对 → 挂 req.walnutSignV2
    S->>T: Lua 原子 GET→DEL→SET USED（300s）SECURITY:SENSITIVE:TICKET:<sha256>
    S->>S: 逐字段核对绑定 user/device/sid/realm/action/resourceHash/bodyHash/level/operationType
    S->>B: 通过 → 进入业务与权限链
    B-->>S: 成功 JSON 响应体
    S->>R: 发送点对最终 JSON 文本签名
    R->>R: resp-v2\n<len>:requestNonce\n<len>:status\n64:<bodySha256Hex>\n → HMAC(kResp)
    R-->>C: 响应 + X-Response-Sign: v2.<kid>.<hmac> + Cache-Control: no-store
    C->>C: 成功壳解出后、字段解密前验签（原始响应文本；requestKid 一致）<br/>缺失 / 不匹配 → BusinessRequestError(code=40099, kind='response-signature')，不 refresh / 不清态 / 不重试
```

**实现要点（与计划 / 设计的差异以实现为准）**

| 点            | 实现口径                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 显式版本      | `X-Sign-Version: 2`；缺省 = v1；`X-Sign: v2.<kid>.<hmac>`；版本头与信封前缀不一致 / 未知版本 / 混用 `X-Sign-Key-Id`、`X-Sign-Mode` → **40112**，**不静默降级**                                                                                                                                                                                                                                |
| canonical v2  | 首行 `v2` + 10 个长度前缀字段：method / path / query / content-type / **wire body 字节 SHA-256** / timestamp / nonce / `kid` / **`ticketId`** / **`ua`**（**保留 UA 绑定**，与 Round6 计划「去 UA」相反）；不再扁平化 body，修 `P2-5`                                                                                                                                                         |
| 密钥分域      | `kReq` / `kResp` / `ticket` 用不同 HKDF info（`req:` / `resp:` / `ticket:`）；匿名 `kReq` 用 `anon:req:` + `SHA256(aesKey)`；`kid = e<epoch>`（12h）；`exportKey` 不参与；不新增持久密钥                                                                                                                                                                                                      |
| 时间 / nonce  | v2 时间窗 **past 120s / future 60s**，越窗 → **40113**；nonce 命名空间 `SECURITY:SIGN:NONCE:V2:<kid>:<nonce>`，TTL **240s**；v1 仍 ±5 分钟 / 660s / 40112；40113 重同步后最多重放一次                                                                                                                                                                                                         |
| 灰度 / 模式   | Round7：`SIGN_V2_MODE=off\|observe\|dual(默认)\|required`，`dual` 下高敏清单 required v2；**Round8 起默认 `required`**（v1 已签名端点 → 40112 = v1 sunset）；`dual`（高敏清单强制 v2）/ `observe` / `off` 仅显式回滚 / 兼容测试开关；`SIGN_V2_REQUIRED_PATHS` 仅 `dual` 生效（可整体覆盖）；`SIGN_V2_SHADOW_SAMPLE_RATE` 默认 0；无静默降级；v1 解析保留用于回滚                              |
| 一次性 ticket | **没有**通用 `POST /security/sign/ticket`：由 `POST /security/sensitive/verify` 签发（`challengeId` + 凭据）；45s、`st_<exp>_<43 base64url>`、Redis 只存 sha256 + 300s USED 墓碑；Lua 原子消费；绑定 user/device/sid/realm/action/resourceHash/bodyHash/level/operationType；消费即焚（handler 前）；目标请求带 `X-Sign-Ticket` 重放一次（`ticketId` 进 v2 canonical）；旧 15 分钟 grant 下线 |
| 响应签名      | `X-Response-Sign: v2.<kid>.<hmac>`；raw `resp-v2\n<len>:requestNonce\n<len>:status\n<len>:bodySha256Hex\n`（**不含 method / path**；path 由共享白名单约束）；`kResp` 同双因子域；只签 v2 dual-factor 成功 JSON 白名单；`Cache-Control: no-store`；CORS expose；客户端 fail-closed `40099 / response-signature`；不签 sign-free / 匿名 / 错误壳 / 非 2xx / SSE / 文件                          |
| 端点保护清单  | 高敏写走 step-up ticket 清单（§5.5），响应签名走共享 `RESPONSE_SIGN_WHITELIST`；客户端不自选强度；普通读只签名                                                                                                                                                                                                                                                                                |
| 首版范围      | **四端全部签名请求发 v2**（含 pre-auth 的匿名单因子 `anon:req`）；响应签名只对 dual-factor 生效；R2-B 重置的 fresh-login / 内联凭据单次验证；**Round8 起默认 `required`，v1 仅显式 `dual` / `observe` / `off` 回滚模式可达（v1 解析保留）**；SEC-5 nonce 后置 + challenge 限流；OTP-only 改密 reauth 等价（仅无可用 step-up 方式时）                                                          |

**要特别避免的误读**

- **「有设备 RSA 就等于有 per-session 非对称请求签名」是错的**：设备 RSA 现在做的是 PoP 证明与 `aesKey` 包裹；
  每请求签名仍是 HMAC（`sessionKey` + `aesKey` 派生）。per-session 非对称密钥另见
  [P1/P2 与长期路线 §1](./request-signing-p1-p2-longterm-plan.md#per-session-asym)，**未实施**。
- **「响应签名 = 全量加密 / E2E」是错的**：响应签名只证明成功 JSON 的完整性并绑定本次请求 nonce；服务端仍能读明文，
  `exportKey` 不参与；它不防完全被攻陷的服务端。
- **「ticket = `SIGN_TICKET` cookie」是错的**：`SIGN_TICKET` 是设备级长期 cookie（v1 签名缓存）；`X-Sign-Ticket` 是一次性、内容绑定的 step-up 票。
- **「40119 的 15 分钟授权还在做回滚」是错的**：`sensitive_op:*` 已下线，不读不写，遗留键也不放行；没有回滚开关。
- **「旧私钥丢了就删本机密钥重试」是错的**：走 `POST /security/sign/reset`（fresh-login 或内联凭据），且 miniapp / mobile 尝试自动 reset 最多一次（仅 fresh-login 生效；miniapp 无内联入口；未 E2E 验证）；reset 端点免签 / 不进通用 step-up（F2）。

## 5. 与长期路线的关系

| 候选                                      | 与本文架构的关系                                                                                                                 | 是否当前路线                                                                                                                                                                            |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| per-session 非对称密钥（P-256 / Ed25519） | 替换 / 补充「每请求 HMAC」；复用设备 RSA / PoP / 存储槽的**模式**，但需要新的会话公钥登记、token key binding、轮换与验签         | 否；P2 / 条件触发；**未实施**；见 [长期路线 §1](./request-signing-p1-p2-longterm-plan.md#per-session-asym)                                                                              |
| RFC 9449 DPoP                             | 标准化的 token sender-constraining（证明持有 key），**不覆盖 body / headers**；不能在保留当前 X-Sign 覆盖面的同时直接替代它      | 否；**未实施**；若做首选 **B′ refresh-token-only 最小试点**（AT 仍 Bearer）；A 不做；见 [DPoP 计划](./dpop-rfc9449-adoption-plan.md)                                                    |
| RFC 9421 + RFC 9530                       | 可替换自定义 `X-Sign` canonical 与 `X-Response-Sign` 的**标准签名格式**；仍需要本仓定义 profile（覆盖组件 / 参数 / 密钥 / 重放） | 否；后续架构升级选项；A 保留 v2 借鉴、B profile 18–37 人日；**未实施**；见 [RFC 9421 迁移计划](./rfc9421-http-message-signatures-migration-plan.md)                                     |
| mTLS                                      | 传输层客户端证书；不替代每请求完整性；只适合 server-to-server / 企业内网 / 桌面壳等场景                                          | 否；不是四端主路径；见 [长期路线 §2](./request-signing-p1-p2-longterm-plan.md#mtls)                                                                                                     |
| 开源自托管反滥用（P2）                    | 不做云端第三方；现有 Cap（cap.js）为先；按层选一个自托管组件，先 observe 再小流量 enforce                                        | 否；P2，有真实滥用再做；见 [长期路线 §4](./request-signing-p1-p2-longterm-plan.md#self-hosted) · [调研](../industry-research/self-hosted-open-source-anti-abuse-research-2026-12-20.md) |
| R1b 权限范围                              | app realm 默认拒绝；是否显式授予 `app:shared:ali:sts` / `app:shared:vendor:keys` 待拍板；本轮不改权限 / seed / DB                | 否；仅文档；建议继续默认拒绝；见 [长期路线 §5](./request-signing-p1-p2-longterm-plan.md#r1b-permission)                                                                                 |

## 6. Round7 收口对照（设计 → 实现）

| 设计文档里的说法（收口前）                    | 收口后（实现事实）                                                                                                                                                                                                                                              |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 「Round7 P0 正由其它工作树实施，未合入 main」 | **已合入**：`82e39a01`（Sign v2）、`9e3b0eee` + `a33e8d53`（响应签名）、`435ba90d`（R2-B）、`8a04d70c`（ticket）、`ee8ceb62`（退役）、`4d2eee99`（BUG-2）、`8e887ca5`（BUG-1）等；最终 HEAD / 清单见 [Round7 实现摘要](../monorepo/round7-signing-hardening.md) |
| canonical 去掉 UA                             | **保留 UA**（第 10 字段）                                                                                                                                                                                                                                       |
| `POST /security/sign/ticket` 通用票           | 改为 `POST /security/sensitive/verify` 签一次性 step-up ticket；`X-Sign-Ticket` 进 canonical                                                                                                                                                                    |
| 旧 15 分钟 grant 保留作回滚                   | **直接下线**（不读不写）                                                                                                                                                                                                                                        |
| R2-B reset 读旧敏感授权                       | **只认** fresh-login / 内联凭据                                                                                                                                                                                                                                 |
| v2 首版只已认证                               | 四端全量 v2 + 匿名单因子                                                                                                                                                                                                                                        |
| 响应签 `/security/*` 含 sign-free             | 不签 sign-free / 匿名 / 错误壳；共享白名单；`no-store`                                                                                                                                                                                                          |
| ADR 0054 `Proposed`                           | **`Accepted`**（P0 全量 + R2-B 已落地；P1/P2 未实施）                                                                                                                                                                                                           |
| 测试 / 门禁：「未跑」                         | 见 [Round7 实现摘要 §10](../monorepo/round7-signing-hardening.md) 与 lead 的 `final-round7-summary.md`（最终读数以 summary 为准）                                                                                                                               |

## 7. 相关文档

- [Round7 实现摘要（Sign v2 / ticket / 响应签 / R2-B / 退役 / 真实回归 / E2E）](../monorepo/round7-signing-hardening.md)
- [请求签名加固与 Sign v2 简化目标计划（2026-12-19，设计基线 + Round7 落地追记）](./request-signing-hardening-plan.md)
- [P1/P2 与长期路线：per-session 非对称 · DPoP · RFC 9421 · mTLS · 开源自托管 · R1b](./request-signing-p1-p2-longterm-plan.md)
- [ADR 0054：请求签名 v2 与设备证明方向](../adr/0054-request-signing-hardening-v2-and-device-proof.md)（Accepted）
- [四端签名与加密覆盖矩阵](../shared/sign-four-end-coverage.md) ｜ [请求签名 SDK](../shared/sign-sdk.md) ｜ [接口签名安全防护](../shared/sign.md)
- [设备与请求安全](../backend/permissions/request-security.md) ｜ [安全与 guard 链](../backend/modules/security.md)
- [Round7 流程媒体](../monorepo/round7-flow-media.md) ｜ [四端客户端 JSSDK 路线图](../roadmap/client-sdk.md) ｜ [架构待办](../monorepo/architecture-todo.md) ｜ [架构地图](../monorepo/architecture.md)
