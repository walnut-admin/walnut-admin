# 四端请求签名 SDK 封装架构与 Sign v2 数据流（2026-12-20）

> **定位**：用两张总图 + 两张时序图回答三件事：**四端怎么接同一套签名机制**、**SDK 机制与 business 拦截器的边界在哪**、
> **Sign v2 + 一次性 ticket + 响应签名按设计怎么走**。
> **状态口径**：写作基线是 `main` @ `4143628c`（2026-12-20）。Round7 P0（Sign v2 / 一次性 ticket / 响应签名 / R2-B）
> 正由其它工作树实施，**本文完成时尚未合入 main**。图里的 v2 字段、头名与时序来自
> [请求签名加固与 Sign v2 简化目标计划](./request-signing-hardening-plan.md) §3 与
> [ADR 0054（Proposed）](../adr/0054-request-signing-hardening-v2-and-device-proof.md)，统一标为「设计 / P0 实施中」，
> **不当作已实现**；最终读数以 lead 收口的 main、ADR 追记与 Round7 报告为准。
> **配套**：[P1/P2 与长期路线](./request-signing-p1-p2-longterm-plan.md) ｜
> [DPoP 调研](../industry-research/dpop-rfc9449-research-2026-12-20.md) · [DPoP 计划](./dpop-rfc9449-adoption-plan.md) ｜
> [RFC 9421 调研](../industry-research/rfc9421-http-message-signatures-research-2026-12-20.md) · [RFC 9421 迁移计划](./rfc9421-http-message-signatures-migration-plan.md) ｜
> [开源自托管反滥用调研](../industry-research/self-hosted-open-source-anti-abuse-research-2026-12-20.md) ｜
> [四端签名与加密覆盖矩阵](../shared/sign-four-end-coverage.md) ｜ [请求签名 SDK](../shared/sign-sdk.md) ｜
> [设备与请求安全](../backend/permissions/request-security.md) §5.4 / §9。

## 0. 一页结论

1. **四端只有三份前端认证 / 签名代码**：`apps/admin` 与 `apps/desktop` 共用同一份 admin 渲染产物；
   `apps/miniapp`、`apps/mobile-app` 各自一份。Round6 起四端统一 **browser-style**（设备 RSA + PoP + `/aes-key` +
   双因子 HMAC），旧 native `signKey` 已退役（`X-Sign: v1.<kid>.<hmac>` → 40112；`/security/sign/miniapp/key` → 40122）。
2. **「SDK 机制」与「business 拦截器」不是一层**：
   - `@walnut/sign-sdk` / `@walnut/crypto-sdk` / `@walnut/storage-sdk` / `@walnut/auth-sdk` 是纯机制（canonical、HMAC、HKDF、
     RSA / AES、加密槽、会话状态机 / 单飞 / 版本）；不碰 HTTP、不拥有错误码 / 重试 / UI / 业务端点。
   - `@walnut/request` 是 **business** 层（不是 SDK）：请求编排、响应码策略、重试 / 重放预算、40112 / 40113 / 40102-rotate、
     签名材料 `ensure` 与「何时带 ticket / 验响应签」的编排；通过 `SignerPort` 等端口调用机制，**不 import 四个 SDK**。
   - 端内 adapter / 组合根把 SDK 绑到端口上；服务端 `SignGuard` 是唯一验签权威。
3. **签名材料三个根不能混**：`sessionKey` = 会话签名根；`aesKey` = 设备因子（HMAC / HKDF salt，不是数据 AES key）；
   `exportKey` = 客户端加密根（**客户端本地获得、不上送、不参与签名**）。v2 的 `kReq` / `kResp` 由 `sessionKey` hash + `aesKey` + epoch 派生，
   不消费 `exportKey`。
4. **Round6 已实现**的设备 RSA / PoP / `aesKey` 信封 / 四端 browser-style 与 **Round7 设计的 v2 canonical / version / epoch / ticket / 响应签**
   是两件事：前者是底座，后者是 Round7 P0；本文用两个时序图分开画，避免把「已有基建」写成「v2 已完成」。
5. **长期路线（per-session 非对称 / DPoP / RFC 9421 / mTLS）不在本文的已实现范围**；它们是条件触发的 P2 / 长期候选，见
   [P1/P2 与长期路线](./request-signing-p1-p2-longterm-plan.md) 及其专项页面。

## 1. 分层与职责边界

| 层              | 目录 / 包                                                                                            | 负责                                                                                                                                                                                              | 不负责（边界）                                                                      |
| --------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| 四端载体        | `apps/admin` · `apps/desktop` · `apps/miniapp` · `apps/mobile-app`                                   | UI、登录页、路由、存储 adapter 实现、组合根                                                                                                                                                       | 不各自复制一套 canonical / HMAC / HKDF 内核                                         |
| 机制 SDK        | `@walnut/sign-sdk`（`packages/platform-any/sdk/sign`）                                               | 签名原文 / canonical 组装、HMAC-SHA256（WebCrypto 优先 / 纯 JS 回退）、HKDF、nonce / timestamp、协议头、v1 浏览器原语、`exportKey` 通用 helper                                                    | 不读存储、不发 HTTP、不判定错误码、不决定重试 / ticket                              |
| 机制 SDK        | `@walnut/crypto-sdk`（`packages/platform-any/sdk/crypto`）                                           | AES-GCM、RSA-OAEP-SHA256、编码、v1 信封、KAT；`RsaProvider`（WebCrypto 优先 + `@walnut/crypto-sdk/rsa-purejs` 兜底）                                                                              | 不管理设备 / 会话生命周期，不落盘                                                   |
| 机制 SDK        | `@walnut/storage-sdk`（`packages/platform-any/sdk/storage`）                                         | 记录 v2、AAD、`kid` / keyring / rotation、SecureVault 核心；Web adapter 在 `@walnut/client/persistent/storage-vault`                                                                              | 不决定「谁能读」（业务 / 权限）；不替代 OS Keystore / TEE                           |
| 机制 SDK        | `@walnut/auth-sdk`（`packages/platform-any/sdk/auth`）                                               | 会话记录、一次 issue + merge、`version` / stale 守卫、刷新单飞、signMaterial 协调、清理、step-up 事件；端口注入                                                                                   | 不拥有错误码表 / 重试 / 失败清态 / revoke（在 `@walnut/request` 的 refresh-policy） |
| business 请求层 | `@walnut/request`（`packages/business/request`）                                                     | 请求组装顺序、响应码 canonical 策略、重试 / 重放预算、40102-rotate、40011 / 40012 / 40112 / 40113 自愈、单飞 `endSession`、陈旧守卫、端口 `SignerPort` / `SessionPort` / `CapPort` / `StepUpPort` | **不是 SDK**；不 import 签名 / 认证 SDK；不持有密钥 / 存储实现                      |
| 端内 adapter    | `apps/*` 的组合根（`apps/admin/src/utils/http/business` 等）                                         | 把 `SignerPort` / `SessionPort` / `CapPort` / `StepUpPort` 绑到 `sign-sdk` / `auth-sdk` / 存储 / CAP；实现 `@walnut/request` 端口与请求 transforms                                                | 不复制签名原文 / 加密原语                                                           |
| 服务端          | `SignGuard`（`apps/server/libs/guards/src/guards/sign.guard.ts`）+ `libs/security` sign 服务 + Redis | 版本分派（v1 / v2）、canonical 重建、时间窗、nonce、epoch / kid、ticket 原子消费、响应签名；唯一验签权威                                                                                          | 不依赖客户端「自报可信」；不做设备证明 / 反自动化判断（那是 Risk / CAP / 证明层）   |

> 分层依据：[ADR 0052](../adr/0052-client-business-request-layer-and-business-group.md)（business 请求层）、
> [ADR 0053](../adr/0053-client-sdk-four-packages-and-session-key-policies.md)（四 SDK 与 `sessionKey` / `exportKey` 分离）、
> [ADR 0051](../adr/0051-client-sdk-auth-and-logging-boundaries.md)（SDK 下沉边界）。

## 2. 四端统一 SDK 封装架构（总图）

> 图例：实线 = 调用 / 数据流；标「设计」的节点是 Round7 P0 规划，**不是现状**。
> `@walnut/request` 通过端口回调机制层，所以「端内 adapter」是胶水：它把 `sign-sdk` 等绑到端口上，而不是 request 直接 import SDK。

```mermaid
flowchart TB
  subgraph ENDS["四端载体 · 只有三份前端认证代码"]
    WEB["Web · admin-web"]
    DESK["Desktop · admin-desktop<br/>同一 admin 构建 + loopback 反代"]
    MINI["Miniapp · miniapp"]
    MOB["Mobile · mobile-app"]
  end

  subgraph ADAPTER["端内 adapter / 组合根（apps/*）"]
    PORTS["端口实现<br/>SignerPort · SessionPort · CapPort · StepUpPort<br/>RequestTransforms · 响应验签钩子（设计）"]
  end

  subgraph SDK["platform-any/sdk · 纯机制层，不含 HTTP / 业务码"]
    SIGN["@walnut/sign-sdk<br/>canonical · HMAC · HKDF · nonce · 协议头<br/>v2 信封与签发（设计）"]
    CRYPTO["@walnut/crypto-sdk<br/>AES-GCM · RSA-OAEP · RsaProvider<br/>WebCrypto 优先 → rsa-purejs 兜底"]
    STORAGE["@walnut/storage-sdk<br/>记录 v2 · AAD · keyring · rotation<br/>加密槽：设备 RSA / sessionKey / exportKey"]
    AUTH["@walnut/auth-sdk<br/>会话记录 · 刷新单飞 · version / stale<br/>signMaterial 协调 · 清理 · step-up 事件"]
  end

  subgraph BIZ["business 业务封装层（不是 SDK）"]
    REQ["@walnut/request<br/>请求编排 · 响应码策略 · 重试 / 重放预算<br/>40112 / 40113 / 40011 / 40012 · 40102-rotate<br/>ticket 编排 · 响应验签 fail-closed（设计）"]
  end

  subgraph SERVER["服务端（apps/server）"]
    GUARD["SignGuard<br/>v1 / v2 版本分派 · canonical 重建<br/>时间窗 · nonce · epoch / kid · ticket 消费（设计）"]
    SSIGN["Sign / Session / Cache<br/>RSA 公钥 · PoP challenge · aesKey<br/>sessionKey hash · ticket 记录（设计）"]
    RESP["响应链<br/>成功 JSON 响应签名（设计）"]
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
  REQ -->|"HTTP + X-Sign 等签名头"| GUARD
  GUARD --> SSIGN
  SSIGN --> RESP
  RESP -->|"响应体 + X-Response-Sign（设计）"| REQ
```

**读图要点**

- **Web / Desktop 共用 admin 构建**：Desktop 不在渲染层另写一套 RSA / 签名；差异只在 Electron 壳（loopback 反代把
  `x-client-type` 纠正为 `admin-desktop`、承载登录确认 / 设备密钥等）。所以「Web / Desktop 同源」是代码事实，不是口号。
- **native 统一 browser-style**：miniapp / mobile 同样走设备 RSA + PoP + `/aes-key` + 双因子 HMAC（Round6）；
  旧 `signKey` 通道已失败关闭（40112 / 40122），**不再有第二套 native 签名协议**。Round7 的退休旧路由 / 旧拦截器工作仍属实现清理，
  以最终 main 为准。
- **`@walnut/crypto-sdk` 不直接编排**：RsaProvider / AES / HKDF 是原语；谁生成设备密钥、何时登记、何时清材料，由 adapter + auth-sdk + request 编排。
- **`@walnut/request` 是拦截器所在层**：业务请求的「是否补签 / 是否重放一次 / ticket 何时申请 / 响应验签失败怎么报」都在这一层；
  它不知道密钥怎么做，也不打印 raw / 签名 / 密钥。
- **服务端 SignGuard 是唯一权威**：SDK 只决定「怎么签」，是否放行由服务端按版本分派 + canonical 重建 + 时间窗 / nonce / 绑定校验决定。

## 3. 时序一：签名材料生命周期（Round6 已实现底座 + v2 设计落点）

这张图把「**已经落地**」的握手链路与 v2 将接入的位置画在一起。v2 只替换「每请求怎么签」和「响应怎么签」；
RSA / PoP / `/aes-key` / 会话材料这条底座**不重做**。

```mermaid
sequenceDiagram
    autonumber
    participant C as 客户端<br/>sign-sdk · crypto-sdk · storage-sdk
    participant R as 端内 adapter · request
    participant S as 服务端<br/>Sign 服务 · Security
    participant Cache as Redis

    Note over C,Cache: 阶段 1 · 设备 RSA 与 PoP（Round6 已实现，四端同构）
    C->>C: 取或生成设备 RSA 密钥对<br/>Web / Desktop non-extractable；miniapp 纯 JS + AES-GCM 槽；mobile WebCrypto / Keystore 槽
    C->>S: POST /security/sign/challenge（公钥 + force）
    S->>Cache: 写 120s 一次性挑战<br/>deviceId + 公钥指纹 + force
    S-->>C: RSA-OAEP 信封挑战 + challengeId
    C->>C: 私钥解出 nonce（Pop）
    C->>S: POST /security/sign/initial（公钥 · challengeId · nonce · force）
    S->>S: 验 PoP 与绑定 → 登记设备公钥（TTL 30 天）
    Note over C,Cache: 阶段 2 · 登录与会话材料
    C->>S: 登录（OPAQUE / OTP / 二维码 / ...）
    S-->>C: AT + RT + sessionKey（签名根）<br/>exportKey 由客户端本地获得，不上送
    C->>C: sessionRoot = SHA-256（sessionKey）
    Note over C,Cache: 阶段 3 · 取 aesKey 与每请求签名
    C->>S: POST /security/sign/aes-key
    S-->>C: RSA-OAEP 加密的 aesKey + hkdfInfo
    C->>C: 私钥解出 aesKey（仅内存）<br/>v1 双因子 key = HKDF（sessionRoot, salt = aesKey, info = hkdfInfo）
    C->>R: 业务请求（method / path / query / body / timestamp / nonce）
    R->>C: sign-sdk 计算 X-Sign（v1 裸 64 hex）+ X-Timestamp + X-Nonce
    C->>S: HTTP 请求 + 签名头
    S->>S: SignGuard：时间窗 → nonce → 重建 canonical → HMAC 比对
    S-->>C: 业务响应（v1 无响应签名）
    Note over C,S: Round7 设计 · 同一条底座上：epoch / purpose HKDF → kReq / kResp；请求带 X-Sign-Version: 2 与 v2 信封（见下一图）
```

**口径说明**

- 阶段 1 / 2 / 3 的路径、TTL、PoP 与双因子公式以 [设备与请求安全 §5.4](../backend/permissions/request-security.md) 与
  [四端签名与加密覆盖矩阵](../shared/sign-four-end-coverage.md) 为准；图是示意，不替代 `sign.guard.ts` / `sign.controller.ts` 的逐行事实。
- **Round6 已实现**：四端统一 browser-style；native 登录后必须带有效 AT + `x-device-id`（与会话绑定）才可做 PoP / 取 `aesKey`；
  admin / desktop 匿名 PoP 依赖签名 `DEVICE_ID` cookie。旧 native `signKey` 已 40112 / 40122 失败关闭。
- **Round6 未做 / 仍在别处**：R2-B（旧钥 proof / 设备绑定，Round7 实施中）、`device key` 绑定到请求（P1）、
  `SIGN_TICKET` 仍是设备级长期 cookie（不是一次性票）。四个端共用同一个 `SignGuard` 分支，不靠 UA 或自报头选通道。
- **v2 的落点**：仍然是 `sessionKey` + `aesKey` 两个已有材料派生 `kReq` / `kResp`，**不新增持久密钥**；`exportKey` 完全不参与。

## 4. 时序二：Sign v2 请求 / 一次性 ticket / 响应签名（设计 · P0 实施中）

> 本图是 [计划](./request-signing-hardening-plan.md) §3.3 的设计口径：**不是已合并实现的验收证据**。
> 头名 / 信封 / 字段若与 Round7 最终实现不同，以 main 与 ADR 追记为准（例如 canonical 是否包含 UA 在计划与
> Round7 任务描述之间存在待收口差异）。

```mermaid
sequenceDiagram
    autonumber
    participant C as 客户端<br/>@walnut/request + sign-sdk
    participant S as 服务端<br/>SignGuard v2（设计）
    participant T as ticket / nonce 存储<br/>Redis GETDEL（设计）
    participant B as 业务 Handler

    C->>C: sessionKey → sessionRoot；aesKey 已在手
    C->>C: epoch = floor（timestamp / 12h）；kid = e<epoch><br/>kReq = HKDF（sessionRoot, salt=aesKey, info=req:epoch）<br/>kResp = HKDF（sessionRoot, salt=aesKey, info=resp:epoch）
    alt 路由要求一次性 ticket（端点保护清单 / sign tier）
        C->>S: POST /security/sign/ticket（AT + 设备；已过 CAP / step-up）
        S->>T: 写 ticket：user / sid / device / kid / action / method / path / bodyHash / risk，TTL 30–60s
        S-->>C: { ticketId, expiresAt }
        C->>C: ticketId 写入 canonical v2 与 X-Sign-Ticket
    end
    C->>S: 业务请求 + X-Sign-Version: 2<br/>+ X-Sign: v2.<kid>.<hmac> + X-Timestamp + X-Nonce<br/>+ 可选 X-Sign-Ticket
    S->>S: 版本分派 v2 → 时间窗 → kid / epoch → 重建 canonical v2<br/>method / path / query / content-type / raw body SHA-256 / ticketId
    S->>S: 验 HMAC；校验 ticketId 绑定；消费 nonce（v2 命名空间）
    S->>T: GETDEL 原子消费 ticket（验签通过后；仅要求 ticket 的路由）
    S->>B: 进入业务与权限链
    B-->>S: 成功 JSON 响应体
    S->>S: kResp 签 requestNonce + HTTP status + bodySha256 → X-Response-Sign
    S-->>C: 响应 + X-Response-Sign: v2.<kid>.<hmac>
    C->>C: 验签（缺失 / 不匹配 fail-closed）→ 再解密 / 解析业务
```

**设计要点（与计划 / ADR 对齐）**

| 设计点        | 口径                                                                                                                                                                                                         |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 显式版本      | `X-Sign-Version: 2`；缺省 = v1；`X-Sign: v2.<kid>.<hmac>`；版本头与信封前缀不一致 / 未知版本 → 40112；**不静默降级**                                                                                         |
| canonical v2  | 长度前缀字段：method / path / query / content-type / raw body SHA-256 / timestamp / nonce / `kid` / `ticketId`；不再扁平化 body，修 `P2-5`；**不再把 UA 当安全边界**（实现是否保留 UA 以 Round7 收口为准）   |
| 密钥分域      | `kReq` / `kResp` 用不同 `info` 派生；`kid = e<epoch>`；`exportKey` 不参与；不新增持久密钥                                                                                                                    |
| 时间 / nonce  | v2 时间窗建议 past 120s / future 60s；nonce 独立命名空间 `SECURITY:SIGN:V2:NONCE:<kid>:<nonce>`；40113 重同步后最多重放一次                                                                                  |
| 高风险 ticket | `POST /security/sign/ticket` → 绑定 `user/sid/device/kid/action/method/path/bodyHash` + 风险判定；TTL 30–60s、`GETDEL` 一次性；签发以 CAP / step-up 通过为前提；优先替代「敏感操作 15 分钟设备级授权可重放」 |
| 响应签名      | 先成功 JSON；`X-Response-Sign: v2.<kid>.<hmac>` 绑定 `requestNonce + status + bodySha256`；客户端 fail-closed；SSE / 文件 / CAP 协议 / 错误壳首版不签                                                        |
| 端点保护清单  | 服务端声明哪些路由要求 ticket / step-up / 响应签；客户端不自选强度；普通读只签名                                                                                                                             |
| 灰度 / 回滚   | 按端、按版本双读；`acceptVersions` / `minVersion`；v2 失败不回落 v1；回滚无需 DB / wire 回滚                                                                                                                 |
| 首版范围      | 已认证请求（双因子）；pre-auth（登录 / OTP / OPAQUE / CAP / 设备注册）继续 v1 + CAP / Risk / Device / PoP；native 四端 v2 接入放 P1                                                                          |

**要特别避免的误读**

- **「有设备 RSA 就等于有 per-session 非对称请求签名」是错的**：设备 RSA 现在做的是 PoP 证明与 `aesKey` 包裹；
  每请求签名仍是 HMAC（`sessionKey` + `aesKey` 派生）。per-session 非对称密钥另见
  [P1/P2 与长期路线 §1](./request-signing-p1-p2-longterm-plan.md#per-session-asym)。
- **「响应签名 = 全量加密 / E2E」是错的**：响应签名只证明成功 JSON 的完整性并绑定本次请求 nonce；服务端仍能读明文，
  `exportKey` 不参与；它不防完全被攻陷的服务端。
- **「ticket = `SIGN_TICKET` cookie」是错的**：`SIGN_TICKET` 是设备级长期 cookie；`X-Sign-Ticket` 是规划中的一次性、内容绑定 challenge；
  两者在文档与日志里必须分开写。

## 5. 与长期路线的关系

| 候选                                      | 与本文架构的关系                                                                                                                 | 是否当前路线                                                                                                                            |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| per-session 非对称密钥（P-256 / Ed25519） | 替换 / 补充「每请求 HMAC」；复用设备 RSA / PoP / 存储槽的**模式**，但需要新的会话公钥登记、token key binding、轮换与验签         | 否；P2 / 条件触发；见 [长期路线 §1](./request-signing-p1-p2-longterm-plan.md#per-session-asym)                                          |
| RFC 9449 DPoP                             | 标准化的 token sender-constraining（证明持有 key），**不覆盖 body / headers**；不能在保留当前 X-Sign 覆盖面的同时直接替代它      | 否；2026-12-21 待用户决定；若做首选 **B′ refresh-token-only 最小试点**（AT 仍 Bearer）；见 [DPoP 计划](./dpop-rfc9449-adoption-plan.md) |
| RFC 9421 + RFC 9530                       | 可替换自定义 `X-Sign` canonical 与 `X-Response-Sign` 的**标准签名格式**；仍需要本仓定义 profile（覆盖组件 / 参数 / 密钥 / 重放） | 否；后续架构升级选项；见 [RFC 9421 迁移计划](./rfc9421-http-message-signatures-migration-plan.md)                                       |
| mTLS                                      | 传输层客户端证书；不替代每请求完整性；只适合 server-to-server / 企业内网 / 桌面壳等场景                                          | 否；不是四端主路径；见 [长期路线 §2](./request-signing-p1-p2-longterm-plan.md#mtls)                                                     |

## 6. Round7 合入后的收口清单（给 lead / 后续维护者）

Round7 的 P0 代码合入后，以下位置需要按**实际实现**更新（本文与计划是设计口径，不预先写成事实）：

1. 本文 §4 的头名 / canonical 字段 / 是否含 UA / nonce 顺序 / ticket 端点 / 响应头名，与 `sign.guard.ts`、`sign.cache.ts`、
   `packages/platform-any/sdk/sign` 的实现逐项对齐；把「设计 / P0 实施中」改成实际状态。
2. [请求签名加固计划](./request-signing-hardening-plan.md) 的 §1 / §3 / §4 状态表与 [ADR 0054](../adr/0054-request-signing-hardening-v2-and-device-proof.md)
   的 Implementation Progress（追加 Round7 落地 / 未做 / 测试读数）；[request-security.md §9](../backend/permissions/request-security.md#planned-sign-v2) 同步。
3. [四端覆盖矩阵](../shared/sign-four-end-coverage.md) 与 [sign-sdk](../shared/sign-sdk.md) 的 v2 覆盖 / 头名 / 灰度范围。
4. 本文的 Mermaid 图（改完后跑 `pnpm walnut build:docs`，并可用 `verification-artifacts/2026-12-20-round7/reports/validate-mermaid.ts` 校验）。
5. 媒体链接（Round7 截图 / 录屏）由 lead / media 任务收口；本文**不预填不存在的媒体路径**。

## 7. 相关文档

- [请求签名加固与 Sign v2 简化目标计划（2026-12-19）](./request-signing-hardening-plan.md)
- [P1/P2 与长期路线：per-session 非对称 · DPoP · RFC 9421 · mTLS · 开源自托管 · R1b](./request-signing-p1-p2-longterm-plan.md)
- [ADR 0054：请求签名 v2 与设备证明方向](../adr/0054-request-signing-hardening-v2-and-device-proof.md)（Proposed）
- [四端签名与加密覆盖矩阵](../shared/sign-four-end-coverage.md) ｜ [请求签名 SDK](../shared/sign-sdk.md) ｜ [接口签名安全防护](../shared/sign.md)
- [设备与请求安全](../backend/permissions/request-security.md) ｜ [安全与 guard 链](../backend/modules/security.md)
- [四端客户端 JSSDK 路线图](../roadmap/client-sdk.md) ｜ [架构待办](../monorepo/architecture-todo.md) ｜ [架构地图](../monorepo/architecture.md)
