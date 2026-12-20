# <WPageTitle></WPageTitle>

> **唯一入口**：签名、加密、非对称密钥、请求签名、响应签名、设备密钥与一次性 ticket 的现行结构与目标 SDK 设计，以本页为准。
> 旧的签名设计、计划、Round 实施摘要、覆盖矩阵与相关调研页已从文档站移除；ADR 只保留为历史决策记录，**不代表当前实现**。
>
> **状态**：第 1–6 节描述 **0.3.2 现行实现**；第 7–9 节标 **【设计待实施】** 的部分是下一版 SDK 拆分、legacy 清理与 P-256 目标设计，**尚未改代码**。

## 1. 一页速览

这套东西不要按「加密 / 签名」两个词一刀切。现行实现是 **四个密钥根或材料 + 两条签名通道 + 两类字段信封 + 一个一次性 ticket**，它们有的必须共用同一份事实，有的必须互相独立。

### 1.1 四个根 / 材料

| 名称             | 谁生成、谁持有                                                                             | 生命周期                                        | 用途                                                                                           | 与其它部分的关系                                                      |
| ---------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| **设备 RSA**     | 客户端生成；私钥留本地，公钥经 PoP 登记到服务端                                            | 设备级；约 30 天；R2-B 管理换钥 / reset         | 设备身份、PoP（解 challenge nonce，**不是 RSA 签名**）、RSA-OAEP 包裹 `aesKey`、解少量字段密文 | 通过 `aesKey` **间接支撑**请求 / 响应签名；**不能用于请求签名**       |
| **`sessionKey`** | 登录时产生；客户端和服务端都知道（服务端存 hash）                                          | 会话级；refresh / MFA 不重发；登出 / 撤销失效   | **签名根**：经 HKDF 派生 `kReq` 与 `kResp`                                                     | 请求签与响应签共用它；不参与 `exportKey`、不用于设备握手              |
| **`aesKey`**     | 服务端通过 `/security/sign/aes-key` 用设备 RSA 公钥包裹下发；客户端设备私钥解出            | 设备因子；换钥 / reset 时清掉；客户端仅内存持有 | **双因子签名的 HKDF salt**；未登录的匿名请求签名也由它派生；**不是业务数据加密的 AES key**     | 与 `sessionKey` 一起派生 `kReq` / `kResp`；本身来自设备 RSA           |
| **`exportKey`**  | **仅客户端**：OPAQUE 从 `finishOpaqueLogin().exportKey` 得到；其他登录方式本地 CSPRNG 生成 | 客户端加密根；OPAQUE 跨登录稳定，其他登录每次变 | 预留给客户端本地加密 / vault；**当前业务未接**                                                 | **不参与 v2 请求签 / 响应签；服务端不知道**；不要用它派生会话签名私钥 |

> `sessionKey`、`aesKey`、`exportKey` 三个根**不能混用**：前两者供请求 / 响应签名，第三个是客户端加密根。
> 设备 RSA 是 RSA-OAEP 的加密 / 解密密钥，不是签名密钥；未来的 P-256 是另一层「会话级签名密钥」。

### 1.2 两条签名、一个 ticket、两类字段信封

- **请求签名 v2**：`X-Sign-Version: 2` + `X-Sign: v2.<kid>.<hmac>` + `X-Timestamp` + `X-Nonce`；canonical 含 method / path / query / content-type / wire body SHA-256 / timestamp / nonce / kid / `ticketId` / UA。`kReq` 由 `sessionKey` 与 `aesKey` 经 HKDF 按 `req:<epoch>` 分域派生。
- **响应签名**：`X-Response-Sign: v2.<kid>.<hmac>`；`kResp` 与 `kReq` 同根、不同 HKDF 域（`resp:<epoch>`），原文绑定 **request nonce + status + 响应体 hash**；当前不绑定 method / path，且只签共享白名单里的 v2 双因子**成功 JSON**。
- **一次性 step-up ticket**：`40119` → 敏感验证（TOTP / email / SMS）→ 服务端签发约 45s 的 `st_…`，绑定 user / device / sid / action / resource / body 等；重放时 `X-Sign-Ticket` 进入请求 canonical，由 Sensitive 守卫原子消费。**它是授权凭证，不是密钥**；`X-Sign-Ticket` 也**不是**旧设备级 `SIGN_TICKET` cookie——后者属于被删除的 legacy 层。
- **字段级信封**：只覆盖少量字段，不是全量加密、不是签名、不是端到端加密。请求字段（如锁屏口令类）用**服务端 RSA 公钥** + 每次随机 AES-GCM key；响应字段（`aesKey`、`/auth/keys`、`/shared/ali/sts` 等）用**客户端的设备 RSA 公钥**。
- **本地存储**：`storage-sdk` 的加密记录 / 平台安全存储属于客户端持久化层，和服务端签名链无关。
- **CAP / Risk / 权限**：独立闸门，不是密码原语；当前 CAP / Risk 判定没有密码学绑定进 ticket（`riskRef` 是未来可选）。

### 1.3 现状关系图

```mermaid
flowchart LR
  LOGIN["登录：OPAQUE / OTP / 二维码 等"] -->|"客户端 + 服务端"| SK["sessionKey<br/>签名根"]
  LOGIN -->|"仅客户端"| EK["exportKey<br/>客户端加密根"]
  DEV["设备 RSA<br/>30 天设备身份"] -->|"PoP 登记公钥"| PUB["服务端：设备公钥"]
  PUB -->|"RSA-OAEP 包裹"| AES["aesKey<br/>设备因子"]
  DEV -->|"设备私钥解出"| AES
  SK -->|"HKDF ikm = SHA256(sessionKey)"| KREQ["kReq"]
  AES -->|"HKDF salt"| KREQ
  SK -->|"HKDF ikm"| KRESP["kResp"]
  AES -->|"HKDF salt"| KRESP
  KREQ --> XS["X-Sign v2<br/>请求签"]
  KRESP --> XRS["X-Response-Sign<br/>响应签"]
  TICKET["X-Sign-Ticket<br/>一次性 45s"] -->|"ticketId 进入 canonical"| XS
  DEV -->|"设备私钥解字段密文"| FIELD["少量响应字段密文"]
  SRV["服务端 RSA 公钥 + 随机 AES-GCM key"] --> REQENC["少量请求字段信封"]
  EK -.->|"不参与 v2；当前业务未接"| FUTURE["后续客户端加密 / vault"]
```

**读图要点**

- 请求签与响应签**共用 `sessionKey` + `aesKey` 两个根**，靠 HKDF `info` 分域；这是有意的共享。
- 设备 RSA 通过 `aesKey` **间接**支撑请求 / 响应签，但它是设备级、30 天、非签名的密钥。
- `exportKey` 只和登录事件同时产生，**与 v2 签名无数据流关系**，服务端也不知道它。
- ticket 进入请求 canonical，但不参与密钥派生；字段信封与本地存储各自独立。

## 2. 流程一：设备登记 → 登录 → 会话材料

```mermaid
sequenceDiagram
  participant C as 客户端
  participant S as 服务端

  C->>C: 取或生成设备 RSA 密钥对<br/>私钥只留本地
  C->>S: POST /security/sign/challenge（公钥 + force）
  S-->>C: challenge + challengeId<br/>换不同公钥时附 previousChallenge
  C->>S: POST /security/sign/initial（公钥 + PoP<br/>换钥时附旧钥 proof）
  S-->>C: 登记设备公钥（约 30 天）
  C->>S: 登录（OPAQUE / OTP / 二维码 / …）
  S-->>C: AT / RT + sessionKey（签名根）
  C->>C: exportKey 客户端本地获得（不上送）
  C->>S: POST /security/sign/aes-key
  S-->>C: 设备 RSA 公钥加密的 aesKey
  C->>C: 设备私钥解出 aesKey（仅内存）
```

- 设备 RSA 的 **PoP 是解密 challenge nonce**；不是 RSA 签名。R2-B 的 `force` 换钥要求旧私钥 proof，丢钥走 `/security/sign/reset`（已登录 + 设备绑定 + fresh-login 或内联凭据）。
- `sessionKey` 由登录产生：OPAQUE 双方共享；其他登录方式服务端生成。refresh / MFA 不重发 `sessionKey`。
- `exportKey` 为客户端独占：OPAQUE 用 `finishOpaqueLogin().exportKey`（同一账号 + 口令跨登录稳定）；其他登录方式本地生成随机值（每次登录变）；**服务端不签发、不返回、不参与**。
- 设备私钥丢失或清除后：设备 RSA 由 R2-B 流程恢复；`sessionKey` / `aesKey` / `exportKey` 随会话或重新登录重建。**P-256 会话密钥的未来丢失恢复走重新登录（见第 8 节）**。

## 3. 流程二：请求签名、step-up ticket、响应签名

```mermaid
sequenceDiagram
  participant C as 客户端
  participant S as 服务端
  participant G as Sensitive 守卫
  participant H as 业务 Handler

  C->>C: kid 按 epoch 生成，<br/>kReq / kResp = HKDF(SHA256(sessionKey), salt=aesKey, info=req|resp+epoch)
  C->>S: 业务请求（尚无 ticket）
  S-->>C: 40119 meta{challengeId, level, operationType, availableMethods, …}
  C->>S: POST /security/sensitive/verify（TOTP / email / SMS）
  S-->>C: 20000 {ticket: st_…, expiresAt}（约 45s）
  C->>S: 重放同一请求：先写 X-Sign-Ticket，再按 v2 规则签名
  S->>S: 版本 / 时间窗 / kid / nonce / 重建 canonical / HMAC
  S->>G: 若为敏感端点：原子消费 ticket，核对 user/device/sid/action/resource/bodyHash
  G->>H: 通过 → 业务与权限链
  H-->>S: 成功 JSON
  S->>S: 白名单 + v2 双因子成功 JSON → kResp 签 resp-v2(nonce, status, bodyHash)
  S-->>C: 业务响应 + X-Response-Sign + Cache-Control: no-store
  C->>C: 原始响应文本验签；缺失 / 不匹配 → 40099 fail-closed
```

**当前边界（写清楚，避免误读）**

| 点             | 现行口径                                                                                                                                                  |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 请求 canonical | method / path / query / content-type / **wire body SHA-256** / timestamp / nonce / kid / `ticketId` / ua；版本 v2                                         |
| 响应原文       | `resp-v2` + request nonce + status + 响应体 SHA-256；**当前不含 method / path**；path 由共享白名单约束                                                    |
| 响应白名单     | 只对共享规则命中的高价值端点、且 v2 **dual-factor**、且 2xx + `code=20000` 的成功 JSON 签发                                                               |
| 不签的响应     | 错误壳（HTTP 200 + 业务失败）、非 2xx、`@FreeResponse`、SSE、文件、普通读请求、匿名 / sign-free 响应——**当前都不签**（错误壳 / 匿名响应签是下一轮设计项） |
| step-up ticket | 一次性、内容绑定、原子消费；在业务 handler 前由 Sensitive 守卫处理；`X-Sign-Ticket` 进 canonical；不是密钥                                                |
| 防重放         | 请求时间窗 + 一次性 nonce；响应签绑定请求 nonce；具体窗口以 SignGuard 实现为准                                                                            |
| 安全边界       | 这是对请求 / 响应完整性的保护，不是加密；不防完全被攻陷的客户端或服务端                                                                                   |

> **v1 与旧 native `signKey` 不再是协议的一部分**：当前生产路径只有 v2；旧 v1 / native 构造器、`SIGN_TICKET` cookie 与 `dual/observe/off` 回滚模式均属于要删除的 legacy（见第 7.6 节）。

## 4. 流程三：字段信封与本地存储

| 方向              | 谁加密 | 用什么密钥                                      | 覆盖范围                                             | 与签名关系                                            |
| ----------------- | ------ | ----------------------------------------------- | ---------------------------------------------------- | ----------------------------------------------------- |
| 请求字段信封      | 客户端 | **服务端 RSA 公钥** + 每次随机 AES-GCM key      | 少量标注字段（例如锁屏口令类）                       | 独立于请求签；先字段加密再签 wire 字节                |
| 响应字段信封      | 服务端 | **客户端设备 RSA 公钥**（或信封内随机 AES key） | `aesKey`、`/auth/keys`、`/shared/ali/sts` 等少量字段 | 独立于响应签；响应签对**发送点最终文本**取 hash       |
| 本地存储          | 客户端 | `storage-sdk` / 平台安全存储                    | 本地记录、凭据、缓存                                 | 独立于服务端签名；不参与网络协议                      |
| CAP / Risk / 权限 | 服务端 | 非密码学密钥；业务状态                          | 登录、请求、敏感操作                                 | 独立闸门；CAP / Risk 结果目前不进入密码学 ticket 绑定 |

字段加密只是**少量字段的补充机密性**，不是全量请求加密、不是响应签名、也不是端到端加密。请求签名 / 响应签名证明完整性，不提供机密性。

## 5. 关系原则：什么必须共享，什么必须独立

**目标不是让各模块毫无关系，也不是全部共用一个 SDK。**

| 必须共享 / 对齐                                                                         | 必须独立 / 不允许共用                                                          |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| canonical、协议头、版本、错误码、响应白名单——客户端与服务端同源                         | 请求签名密钥、响应签名密钥、字段加密 key、`exportKey`、设备 RSA 不共用一把 key |
| `sessionKey` / `aesKey` 的根与 HKDF 分域标签；请求签与响应签必须是同一套派生            | 设备 RSA（30 天）与未来的会话 P-256（每次登录）生命周期互相独立                |
| `sid` / user / device / realm / clientType 等会话事实；ticket 绑定与 canonical 字段一致 | 密钥生命周期、存储、算法实现不能放进 canonical 协议、HTTP 重试层或权限层       |
| 一次操作里的 `X-Sign` 与 `X-Sign-Ticket` 的绑定关系                                     | CAP / Risk / RBAC 不是密码原语；不能把「权限通过」当「签名通过」               |
| 同一套测试向量 / KAT（客户端与服务端互相校验）                                          | 设备 RSA 层不能知道请求重试、响应白名单或 UI 逻辑                              |

依赖只能**单向**：

```text
编排层    auth-sdk（会话状态） · @walnut/request（重试 / step-up / ticket） · 服务端 guards
          ↓ 通过端口、事件、会话上下文协作
应用层    请求签名 v2/v3 · 响应签名 · step-up ticket · 字段信封 · R2-B
          ↓ 共享协议契约
密钥域    设备 RSA 身份 · sessionKey / aesKey · exportKey · 未来的 per-session P-256
          ↓ 只调用无状态原语
原语层    AES-GCM · RSA-OAEP · ECDSA P-256 · HMAC · HKDF · SHA · 编码 / 信封 / KAT
```

**反模式清单**

- 把 `exportKey` 当签名 key，或拿它派生会话 P-256 私钥（见第 8 节）。
- 把设备 RSA 当「每请求签名」；它只能做 PoP 和密钥 / 字段包裹。
- 把 `X-Sign-Ticket` 当密钥，或和旧 `SIGN_TICKET` cookie 混写。
- 把响应签名当加密，或把字段信封当全量 E2E。
- 在 `@walnut/sign-sdk` 里放密钥存储、登录状态、HTTP 重试或响应白名单策略。
- 客户端和服务端各写一份 canonical / HKDF info / 白名单，靠注释保持一致。
- 把 CAP / Risk 判定说成已经密码学绑定进 ticket（那是 `riskRef` 的未来范围）。

## 6. 现行代码在哪里看

- 后端守卫与错误码：[设备与请求安全](../backend/permissions/request-security.md)
- 设备标识与续期：[设备追踪](./device.md)
- 登录协议与 `exportKey` 来源：[OPAQUE 认证](./opaque.md)
- CAP：[Cap.js 简易人机验证](./capjs.md)
- 决策记录：[ADR 索引](/content/adr/)（ADR 只保留决策背景，当前实现以本页为准）

---

## 7.【设计待实施】目标 SDK 与分层

> 本节是已确认方向的**目标设计**：新增两个 SDK 包（会话密钥、设备身份）；legacy 直接删除，不保留兼容层；P-256 按四端完整交付。**以下 SDK 拆分 / v3 / 设备 SDK 尚未实施**；决策见 [ADR 0055](../adr/0055-session-p256-v3-request-signing.md)、[ADR 0056](../adr/0056-device-identity-sdk.md)。

### 7.1 包结论：新增 `@walnut/session-key-sdk` 与 `@walnut/device-identity-sdk`

| 包                                | 是否新增                          | 定位（一句话）                                                                     | 包名 / 语义                                                               |
| --------------------------------- | --------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `@walnut/crypto-sdk`              | 已有                              | **原语层**：AES-GCM、RSA-OAEP、P-256、HMAC、HKDF、SHA、编码、KAT、`exportKey` 辅助 | `crypto` = 只回答「怎么算」                                               |
| `@walnut/sign-sdk`                | 已有，重定义边界                  | **签名协议层**：HTTP 请求签名 + 响应签名（canonical、信封、头、派生、校验）        | `sign` = 「HTTP 签名协议」，不是仅请求签名；**不新建 response-sign-sdk**  |
| **`@walnut/session-key-sdk`**     | **新增**                          | **会话密钥生命周期**：每会话 P-256 密钥对、登记 / PoP、v3 请求签名、清理           | `session-key` = 钥匙怎么来 / 怎么登记 / 怎么丢；语义独立清晰              |
| **`@walnut/device-identity-sdk`** | **新增**                          | **设备身份与设备密钥生命周期**：Device ID ensure/自愈、设备 RSA、PoP、R2-B         | `device-identity` = 设备级身份与设备钥匙；不碰会话 / 请求签 / 设备管理 UI |
| `@walnut/auth-sdk`                | 已有                              | 会话状态机、refresh 单飞、过期 / 失效、签名材料与生命周期协调                      | 通过端口协调，不内置算法                                                  |
| `@walnut/storage-sdk`             | 已有                              | 客户端加密存储、AAD、keyring / rotation                                            | 本地持久化，不参与服务端签名                                              |
| `@walnut/request`                 | 已有（business 请求层，不是 SDK） | 请求编排、响应码策略、重试 / 重放、step-up 重放、响应验签编排                      | 不生成密钥、不做算法原语                                                  |
| `@walnut/contract`                | 已有                              | 共享契约：header 名、版本、canonical 常量与类型、响应白名单、错误码                | 客户端 / 服务端单一事实来源                                               |

**不新增的包**：`response-sign-sdk`、`signing-protocol-sdk`、新的 `crypto` 包或改名后的 `sign` 包。`@walnut/sign-sdk` **不改名**，以明确文档和子路径替代。除上面两个新 SDK 外，其余能力都归已有包或 `auth` 域。

### 7.2 目标分层图

```mermaid
flowchart TB
  subgraph ENDS["四端载体 / 组合根"]
    APP["admin-web · admin-desktop · miniapp · mobile-app"]
  end
  subgraph ORCH["L3 编排层"]
    REQ["@walnut/request<br/>重试 / step-up / 响应验签"]
    AUTH["@walnut/auth-sdk<br/>会话状态 / 刷新单飞"]
    STOR["@walnut/storage-sdk<br/>加密存储"]
  end
  subgraph PROTO["L2 签名协议层（已有，清理后）"]
    SIGN["@walnut/sign-sdk<br/>/request · /response · /protocol"]
  end
  subgraph KEY["L2 密钥域（新增两个 SDK）"]
    SK["@walnut/session-key-sdk<br/>P-256 密钥生命周期 + v3 请求签"]
    DEV["@walnut/device-identity-sdk<br/>Device ID · 设备 RSA · PoP · R2-B"]
  end
  subgraph PRIM["L1 原语层（已有）"]
    CRYPTO["@walnut/crypto-sdk<br/>AES · RSA · P-256 · HMAC/HKDF · exportKey"]
  end
  subgraph CONTRACT["L0 共享契约（已有）"]
    CT["@walnut/contract<br/>headers · canonical · 白名单 · 错误码"]
  end

  APP --> ORCH
  ORCH --> PROTO
  ORCH --> KEY
  ORCH --> PRIM
  ORCH --> STOR
  SIGN --> CT
  SIGN --> CRYPTO
  SK --> SIGN
  SK --> CRYPTO
  AUTH -.->|"port / provider"| KEY
  AUTH -.->|"port / provider"| DEV
  DEV --> CRYPTO
  DEV --> STOR
```

**读图要点**

- `@walnut/sign-sdk` 管**协议**（请求 + 响应），`@walnut/session-key-sdk` 管**会话密钥生命周期**，`@walnut/device-identity-sdk` 管**设备身份与设备密钥生命周期**，`@walnut/crypto-sdk` 管**算法原语**；四者不重叠。
- `@walnut/auth-sdk` 只做编排，通过端口调用会话密钥与设备身份（`AUTH -.-> KEY/DEV` 是 port / provider，不是 import）；它不 import 密码学实现。
- 响应签的规则（白名单）在 `@walnut/contract`，签发 / 验签在 `@walnut/sign-sdk/response`，客户端的失败处理 / 重试策略在 `@walnut/request`；**服务端仍由 guard / interceptor 做最终权威**。
- 设备身份域是独立 SDK（`@walnut/device-identity-sdk`）；R2-B 与设备 RSA 保持独立，**不是** P-256 的 Phase 0 硬依赖，也不能和会话 P-256 共用 key / 生命周期。

### 7.3 `@walnut/sign-sdk` 的清理与拆分

现在 `sign-sdk` 根入口混了：v2 请求签、v1 / native 旧构造器、HMAC / HKDF / SHA 原语、`exportKey` 辅助、响应密钥派生与旧 `request-signer`。目标按子路径重新分工：

| 子路径                      | 负责                                                                              | 不负责                                                            |
| --------------------------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `@walnut/sign-sdk/request`  | 请求签 v2 的 canonical、头、签名器 / 验签器（纯函数）；未来只承接协议版本分派     | 密钥生成 / 存储 / 刷新；不 import auth-sdk                        |
| `@walnut/sign-sdk/response` | 响应签的 `kResp` 派生、原文规范、签 / 验纯函数；后续错误壳 / 匿名响应签在这里扩展 | 不拥有响应重试 / 刷新策略（在 `@walnut/request`）；不签发业务响应 |
| `@walnut/sign-sdk/protocol` | 版本、header、envelope、canonical、key schedule 等共享协议类型与纯函数            | 不读存储、不发 HTTP、不碰业务错误码策略                           |
| 主入口 `@walnut/sign-sdk`   | 只保留公共协议类型 / 入口；**不再从根 barrel 导出 legacy 或 `exportKey`**         | 不再是大杂烩 barrel                                               |

**移出 sign-sdk**：

- `exportKey` 生成 / 派生辅助 → `@walnut/crypto-sdk`（它是客户端加密根，不是签名协议）。
- HMAC-SHA256、HKDF、SHA、base64 等底层实现 → `@walnut/crypto-sdk`（`sign-sdk` 只调用它们）。
- 密钥存储、会话状态、HTTP 重试等：本来就不该在 sign-sdk，仍留在 auth-sdk / request / storage。

**响应签不新建包**：`@walnut/sign-sdk/response` 负责纯协议计算；共享白名单仍在 `@walnut/contract`；客户端验签编排仍在 `@walnut/request`。`sign` = 请求 + 响应两向的**签名协议**，所以不再造一个 `response-sign-sdk`。

### 7.4 新 `@walnut/session-key-sdk`

**只做三件事**：

1. **会话 P-256 密钥对生命周期**：生成（CSPRNG）、安全存储适配（WebCrypto non-extractable / 平台 Keystore 槽等）、加载 / 清理 / 丢失检测；不导出私钥。
2. **登记与 PoP**：拿 challenge → 用新私钥签 PoP → 登记公钥；服务端按 `sid` / user / device 绑定 `kid`。
3. **v3 请求签名**：使用 `@walnut/sign-sdk/protocol` 的共享 canonical / 头格式，用会话私钥签请求，输出版本 3 的签名头；供 `@walnut/request` 调用。

**明确不拥有**（写进包 README，防再次膨胀）：登录 / OPAQUE / CAP / MFA、会话状态机 / refresh 单飞（`auth-sdk`）、HTTP 重试 / 错误码策略（`request`）、响应签（`sign-sdk/response`）、设备 RSA / PoP / R2-B、UI。包内不复制 canonical；只消费共享协议和原语。

完整 ADR（威胁模型、sid 绑定、v3 canonical、接口 / 错误码候选、四端里程碑与 WBS）见 [ADR 0055](../adr/0055-session-p256-v3-request-signing.md)。

### 7.5 新 `@walnut/device-identity-sdk`（设备身份与设备密钥域）

设备体系本来就是一套独立、跨端重复的「设备身份域」，值得从各端 adapter / auth 组合根抽成一个 SDK：

- **拥有**：Device ID 的客户端 ensure / 注册 / reset 能力；设备 RSA 生成 / 安全存储 / 加载 / 清理（非可导出、平台槽位）；PoP（challenge → initial）与 R2-B 旧钥 proof / reset / rotate；设备私钥的受控能力（解 `aesKey`、字段解密用的私钥句柄 / 签名材料 provider）。**bootstrap 40667 / 40605 的触发、重试和跳转仍留 app / request**，SDK 只提供 reset 能力。
- **不拥有**：设备服务端签发与 Device Guard、设备管理（ban / lock / list / 强制下线）UI 与服务端状态、登录 / 会话 / 请求重试、请求签 / 响应签 / 字段加密策略（只给私钥句柄）、CAP / Risk、UI 文案；桌面快捷登录的 Ed25519 批准钥（ADR 0042）是另一域，不混入。
- **与 P-256 分开**：设备 RSA（约 30 天设备级）和会话 P-256（每次登录）是两把 key、两种算法、两套生命周期；可以共享 `crypto-sdk` 原语、`storage-sdk` 适配与 kid / 指纹概念，但**不合并**。
- **与其它包**：只依赖 `@walnut/crypto-sdk` 原语 + `@walnut/contract`；不 import `sign-sdk`，也不把 HTTP / 存储硬编码进包——传输、存储、设备 ID 存取由 app adapter 以端口注入；状态编排由 `auth-sdk` / 组合根通过端口调用（`auth-sdk` 继续拥有会话记录、refresh 单飞、step-up；设备 SDK 提供设备签名材料端口）。
- **推荐子路径**：`/id`（Device ID ensure / 注册 / reset 能力）、`/key`（设备 RSA 与安全存储适配）、`/pop`（challenge / initial、旧钥 proof）、`/handshake`（握手 / `aesKey` / reset 编排）。不要叫 `/pow`：这里是持有私钥的 PoP，不是 CAP 的工作量证明。
- **现状对照**：目前分散在 admin 的 `app-security.ts` / `sign-initial-pop.ts` / `sign-recovery.ts` 与平台存储、miniapp 的 `sign-handshake.ts` / `device-rsa.ts`、mobile 的 crypto 模块和各端 adapter；抽 SDK 的核心收益是统一设备状态机、PoP / R2-B 与存储适配边界，减少四端漂移。
- **迁移顺序**：先 R2-B native reset 收口（避免重复改），再把纯函数 / 状态机抽入 SDK，最后收编 admin / miniapp / mobile 适配器并**删除旧副本**；如果只搬家而旧实现继续并行，收益为负。全量粗估 **8–12 人日**（设计 / 抽象 0.5–1、包核心 2–3、三端切换与删旧 3–5、回归 / 测试 / 文档 2–3；只做包核心 + 1–2 端不是完整交付）。前置可先做：`isValidDeviceId` 等共享判据上提 `@walnut/contract`、补齐 `crypto-sdk` 的 RSA 句柄 + v1 解包入口。

包边界、三端重复 / 漂移证据、API 草案与分阶段迁移见 [ADR 0056](../adr/0056-device-identity-sdk.md)。

### 7.6 Legacy 清理（直接删除，不保留兼容层）

因为当前没有真实存量用户，**不做 legacy 兼容**；随 SDK 拆分一起删除：

- `@walnut/sign-sdk` 的 v1 / native 旧构造器、旧 `request-signer`、`browser-session` v1、`native-session`、v1 envelope 常量 / 解析与旧头；
- 服务端 v1 解析路径、`SIGN_V2_MODE=dual/observe/off` 旧回滚模式、旧 `SIGN_TICKET` cookie、`X-Sign-Mode` / `X-Sign-Key-Id` 旧头分支与响应兼容；
- 对应的 v1 / native 测试夹具、已删除旧文档 / 旧调研 / 实施日志；
- 不再保留旧版本 `X-Sign` 裸 64hex 或 native `signKey` 的兼容入口。

**保留为现行、不是 legacy**：

- v2 请求签（当前唯一生产协议）；`X-Sign-Ticket` 一次性 ticket；响应签 `v2.<kid>.<hmac>`；
- 设备 RSA / R2-B / `sessionKey` / `aesKey` / `exportKey`（`exportKey` 只换归属）。
- 后续 P-256 是 **v3** 新协议，与「删除 legacy」分开；v2 在四端全部切到 v3 前仍是现行回退。

### 7.7 目标 P-256 叠加关系【设计待实施】

```mermaid
flowchart LR
  LOGIN["登录完成（sid / AT / RT）"] --> GEN["客户端生成 P-256 密钥对<br/>私钥本地、non-extractable"]
  GEN --> REG["challenge + PoP 登记公钥"]
  REG --> STORE["服务端：sid ↔ kid ↔ 公钥"]
  REQ["已登录业务请求"] --> V3["X-Sign-Version: 3<br/>P-256 私钥签名"]
  V3 --> VERIFY["验签：sid ↔ kid ↔ 公钥<br/>nonce / timestamp / ticket"]
  STORE --> VERIFY
  VERIFY --> HANDLER["业务 Handler"]
  HANDLER --> RESP["响应签仍走 kResp（本阶段不变）"]
  LOGOUT["登出 / 踢出 / 撤销"] --> REVOKE["撤销会话公钥记录<br/>客户端清私钥"]
```

- P-256 是**新增的会话级签名根**：登录后客户端 CSPRNG 独立生成，**不派生自 `exportKey` / `sessionKey`，服务端不接触私钥**；不替换设备 RSA。
- 只替换 / 补充「已登录请求签」：未登录请求、设备 RSA / R2-B、`exportKey`、ticket、字段信封、响应签都保持；响应签未来若要非对称，另立项。
- **实现口径**：不做单端生产试点；后端先改 → 先接一个端用新 SDK 跑通验收 → 其余三端全部接入；中间不再按端确认。实际发布保留 feature flag / v2 回退 / 观察；不硬切。
- 粗估：四端完整 ADR 1–3 人日；四端完整实现（Web / Desktop / miniapp / mobile + server + 新 SDK + 刷新 / 撤销 / 兼容 / E2E）20–40 人日；不含非对称响应签、设备 key 绑定。详细接口与流程在 P-256 ADR 中定稿；本轮只做 ADR 与文档。

## 8. 不变量 / 验收底线

1. **一个 key 一个用途**：`sessionKey`、`aesKey`、`exportKey`、设备 RSA、未来的会话 P-256 不得互相当替身；HKDF 必须分域。
2. **共享协议只有一份**：header 名 / 版本 / 错误码 / 响应白名单在 `@walnut/contract`；canonical / envelope / key schedule 纯函数在 `@walnut/sign-sdk/protocol`（由 contract 常量驱动）。服务端与四端消费同一份，不再各写一份。
3. **依赖单向、无环**：编排层 → 应用协议 / 会话密钥域 → 原语层；原语不 import 业务，会话密钥域不 import request / auth 状态。
4. **不静默降级**：v2 / 未来 v3 都按显式版本校验；签名 / 响应验签失败 fail-closed；版本 / 权限 / 风险都不得用「默认通过」兜底。
5. **不夸大安全边界**：请求 / 响应签是完整性，不是加密；字段信封只覆盖少量字段；设备 RSA 不是每请求签名；P-256 也不能防被完全控制的客户端 / XSS。
6. **无 legacy 包袱**：不保留 v1 / native / 旧 cookie / 旧回滚模式；新协议不为旧端做第二套分支。

## 9. 术语表

| 词                                    | 含义                                                                                                              |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| **设备 RSA**                          | 客户端生成的 RSA-OAEP 2048 位密钥对；约 30 天设备身份；PoP、包裹 `aesKey`、解字段密文；不是请求签                 |
| **PoP**                               | Proof of Possession：客户端用设备私钥解 challenge nonce，证明持有设备私钥；不是 RSA 签名                          |
| **R2-B**                              | 换设备 RSA 的「旧私钥 proof」与丢钥 reset 流程                                                                    |
| **OPAQUE**                            | 口令认证协议；登录后得到会话材料；`exportKey` 从客户端 `finishOpaqueLogin()` 得到                                 |
| **`sessionKey`**                      | 会话签名根；请求 / 响应签的 HKDF ikm 来源；服务端知道                                                             |
| **`aesKey`**                          | 设备因子；服务端用设备 RSA 公钥包裹下发；HKDF salt；不是业务 AES key                                              |
| **`exportKey`**                       | 客户端加密根；仅客户端持有、服务端不知道；v2 不消费；当前业务未接                                                 |
| **`kReq` / `kResp`**                  | 由 `sessionKey` + `aesKey` 经 HKDF 分域派生的请求 / 响应签名 key；`kid = e<epoch>`                                |
| **`X-Sign`**                          | 请求签名头：`X-Sign-Version: 2` + `X-Sign: v2.<kid>.<hmac>` + `X-Timestamp` + `X-Nonce`（+ 可选 `X-Sign-Ticket`） |
| **`X-Response-Sign`**                 | 响应签名头：`v2.<kid>.<hmac>`；当前绑定 request nonce + status + body hash，不绑 method / path                    |
| **`X-Sign-Ticket`**                   | 一次性 step-up ticket：40119 → 敏感验证 → 约 45s；进请求 canonical；由 Sensitive 守卫原子消费；不是密钥           |
| **`SIGN_TICKET` cookie**              | 旧 v1 设备级 cookie；属于要删除的 legacy，和 `X-Sign-Ticket` 无关                                                 |
| **字段信封**                          | 少量字段的 RSA-OAEP / AES-GCM 补充机密性；不是全量加密、不是签名                                                  |
| **P-256 / `@walnut/session-key-sdk`** | 未来每会话非对称签名密钥与 SDK；与设备 RSA、`exportKey` 分开；四端完整交付，当前仅设计                            |
| **`@walnut/device-identity-sdk`**     | 设备身份与设备密钥 SDK：Device ID、设备 RSA、PoP、R2-B；与会话 P-256 分开；当前仅设计                             |
| **ADR**                               | 架构决策记录；只记录当时决定，不是现状说明；现行以本页为准                                                        |
