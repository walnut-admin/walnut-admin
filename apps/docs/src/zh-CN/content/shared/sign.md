# <WPageTitle></WPageTitle>

> **唯一现行总览**：签名、加密、非对称密钥、请求签名、响应签名、设备密钥与一次性 ticket 的现行结构、已落地的 v3 / v3-pre 与剩余目标，以本页为准。
> 旧的签名设计、计划、Round 实施摘要、覆盖矩阵与相关调研页已从文档站移除；ADR 只保留为历史决策记录，**不代表当前实现**。
>
> **状态（2026-12-21 Round12 第二批 ① 快照，工作区未提交）**：**现行生产默认仍是 v2**。Round12 已落盘「每会话 P-256 v3（已登录 `sk1-`）」与「pre-auth B2（`pk1-` / `v3-pre`，仅 admin-web / admin-desktop 未登录）」，`@walnut/session-key-sdk` 已建包并被 admin / miniapp / mobile 消费；**`SIGN_V3_MODE` 默认 `off`，尚未切 `observe` / `prefer` / `required`**。独立 review 7 项（3 P1 + 4 P2）**已全部修复并验证（跨层）**；admin preauth 客户端（task-106）、request/admin 客户端修复（task-110）、mobile（task-111）、miniapp（task-112）、miniapp 真 DevTools 修复（task-105）均已交报告。**第二批 ① 响应签增强已落盘（§10）**：`resp-v3`（绑定 METHOD + 归一化 path）、错误壳签（4xxxx 安全壳）、匿名 / sign-free 设备绑定（`kRespDevice`）、`auth.response-sign.runtime` Policy Center 族与四端 `off/prefer/required` 模式；**服务端 policy 默认 `v3:'off'`、四端 `*_RESPONSE_SIGN_V3_MODE` 默认 `off`**，旧 `v2` 完全不动；真实 API spec 已覆盖 v3 成功 / sign-free refresh / dev `_devMsg` 安全闸。legacy 清理、`@walnut/device-identity-sdk`、SDK 四端全量迁移、非对称响应签**仍未做**。**仍无真实浏览器 / 桌面壳 / 真机 v3 E2E，无 v3-server 真 DevTools 联调**。带时点的测试读数与未验边界见 [Round12 交付与验证快照](../monorepo/round12-v3-preauth-validation.md) 与 `response-sign-v3-report.md`；决策见 [ADR 0055](../adr/0055-session-p256-v3-request-signing.md)。

## 1. 一页速览

这套东西不要按「加密 / 签名」两个词一刀切。现行实现是**设备 RSA + 三个客户端 / 会话材料 + 两把 P-256（`sk1-` 会话级、`pk1-` 设备级 pre-auth）+ 请求签名三条路径（v2 / v3 / v3-pre）+ 响应签 v2 + 一个一次性 ticket**；它们有的必须共用同一份事实，有的必须互相独立。

### 1.1 密钥根 / 材料

| 名称                         | 谁生成、谁持有                                                                                                                                                                 | 生命周期                                                                                   | 用途                                                                                           | 与其它部分的关系                                                                             |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| **设备 RSA**                 | 客户端生成；私钥留本地，公钥经 PoP 登记到服务端                                                                                                                                | 设备级；约 30 天；R2-B 管理换钥 / reset                                                    | 设备身份、PoP（解 challenge nonce，**不是 RSA 签名**）、RSA-OAEP 包裹 `aesKey`、解少量字段密文 | 通过 `aesKey` **间接支撑**请求 / 响应签名；**不能用于请求签名**                              |
| **`sessionKey`**             | 登录时产生；客户端和服务端都知道（服务端存 hash）                                                                                                                              | 会话级；refresh / MFA 不重发；登出 / 撤销失效                                              | v2 签名根：经 HKDF 派生 `kReq` 与 `kResp`                                                      | v2 请求签与响应签共用它；不参与 `exportKey`、v3 私钥或设备握手                               |
| **`aesKey`**                 | 服务端通过 `/security/sign/aes-key` 用设备 RSA 公钥包裹下发；客户端设备私钥解出                                                                                                | 设备因子；换钥 / reset 时清掉；客户端仅内存持有                                            | v2 双因子签名的 HKDF salt；v2 匿名请求签名也由它派生；**不是业务数据加密的 AES key**           | 与 `sessionKey` 一起派生 v2 `kReq` / `kResp`；本身来自设备 RSA                               |
| **`exportKey`**              | **仅客户端**：OPAQUE 从 `finishOpaqueLogin().exportKey` 得到；其他登录方式本地 CSPRNG 生成                                                                                     | 客户端加密根；OPAQUE 跨登录稳定，其他登录每次变                                            | 预留给客户端本地加密 / vault；**当前业务未接**                                                 | **不参与任何请求签 / 响应签；服务端不知道**；不要用它派生 P-256 私钥                         |
| **会话 P-256（`sk1-`）**     | 登录后客户端 CSPRNG 独立生成；私钥只在客户端（Web：WebCrypto non-extractable + IDB；miniapp / mobile：原生 / storage 封存槽，纯 JS 路径私钥在 JS 内存可导出）；服务端只存 SPKI | 每 `sid` 一把；fresh-login 5 分钟内登记；`rotate` 有 120s 旧钥宽限；登出 / 撤销 / 踢出失效 | **v3 已登录请求签名**（ES256）                                                                 | 不派生自 `exportKey` / `sessionKey`，不替换设备 RSA；响应签仍用 `kResp`（HMAC）              |
| **pre-auth P-256（`pk1-`）** | admin-web / admin-desktop 客户端生成；WebCrypto non-extractable + IDB 独立槽；服务端存于 `SECURITY:SIGN:PREAUTH_KEY:<deviceId>`                                                | 设备级 30 天（不滑动）；R2-B reset / RSA 换钥清除；可同 RSA 补登记 / 替换                  | **v3-pre 未登录请求签名**（ES256）                                                             | 与 `sk1-` 分开；仅 admin / desktop 未登录用；miniapp / mobile 未登录保持 sign-free；不签响应 |

> `sessionKey`、`aesKey`、`exportKey`、`sk1-`、`pk1-` **不能混用**：前两者只服务 v2 签 / 验；`exportKey` 是客户端加密根；`sk1-` 是每会话非对称签名根；`pk1-` 是设备级未登录签名根。设备 RSA 是 RSA-OAEP 加密 / 解密密钥，不是签名密钥。
> 安全边界要诚实：WebCrypto `non-extractable` 不等于硬件 Keystore；小程序 / 手机的 pure-JS P-256 私钥在 JS 内存可导出、只能靠加密封存槽做 best-effort；被完全控制的客户端 / XSS 不在防护范围。

### 1.2 三条请求签路径、一个 ticket、两类字段信封

- **请求签名 v2（默认生产）**：`X-Sign-Version: 2` + `X-Sign: v2.<kid>.<hmac>` + `X-Timestamp` + `X-Nonce`；canonical 含 method / path / query / content-type / wire body SHA-256 / timestamp / nonce / kid / `ticketId` / UA。`kReq` 由 `sessionKey` 与 `aesKey` 经 HKDF 按 `req:<epoch>` 分域派生；四端全量，含匿名 v2。
- **请求签名 v3（已登录，`sk1-`）**：`X-Sign-Version: 3` + `X-Sign: v3.<sk1-kid>.<sig>`；canonical = v2 的 10 字段 + `sid`（11 字段）；私钥签 ES256；`sid` 由服务端从 AT 取。**`SIGN_V3_MODE=off`（默认）下 v3 请求 → 40129**；`observe` / `prefer` 接受；`required` 下已认证 v2 仅在 MFA-pending 有界宽限内可用，否则 40125。
- **请求签名 v3-pre（未登录，`pk1-`）**：`X-Sign-Version: 3` + `X-Sign: v3.<pk1-kid>.<sig>`；canonical 首行 `v3-pre`、11 字段用 `deviceId` 代 `sid`；设备级 key 30 天，经既有 RSA `challenge` + `initial` 的可选 `preAuthKey` + P-256 PoP（`walnut-preauth-key-pop-v1`）登记。**只覆盖 admin-web / admin-desktop 未登录的签名请求**；`observe` / `prefer` / `required` 接受；`off` → 40129；`required` 下匿名 v2 → 40125 `preauth_key_required`。pre-auth 响应**不签** `X-Response-Sign`。
- **响应签名**：**旧端 / 无 accept = HMAC v2 原样**（`X-Response-Sign: v2.<kid>.<hmac>`；`kResp` 与 `kReq` 同根、不同 HKDF 域（`resp:<epoch>`）；原文绑定 request nonce + status + 响应体 hash；不绑 method / path）。**accept-v3 客户端**（`X-Response-Sign-Version: 3`）+ 服务端 `auth.response-sign.runtime` 允许时发 **`resp-v3`**：`X-Response-Sign: v3.<e-epoch>.<hmac>`，原文额外绑定 **METHOD + 归一化业务 path**（仍不绑 query）；`kid` 恒 `e<epoch>`（不是 `sk1-`）。同时可签 **4xxxx 安全错误壳**（`data===null`、无 `_devMsg`/stack/trace）与 **匿名 / sign-free 设备绑定**（`kRespDevice`，aesKey 域）；细节与残余风险见 §10。v3 请求的成功响应仍可用 v2 或 v3（独立协商）；pre-auth 响应在未满足 R4 条件时不签。
- **一次性 step-up ticket**：`40119` → 敏感验证（TOTP / email / SMS）→ 服务端签发约 45s 的 `st_…`，绑定 user / device / sid / action / resource / body 等；重放时 `X-Sign-Ticket` 进入请求 canonical，由 Sensitive 守卫原子消费。**它是授权凭证，不是密钥**；`X-Sign-Ticket` 也**不是**旧设备级 `SIGN_TICKET` cookie——后者目前仍留在 v2 浏览器路径（见 §7.6）。
- **字段级信封**：只覆盖少量字段，不是全量加密、不是签名、不是端到端加密。请求字段（如锁屏口令类）用**服务端 RSA 公钥** + 每次随机 AES-GCM key；响应字段（`aesKey`、`/auth/keys`、`/shared/ali/sts` 等）用**客户端的设备 RSA 公钥**。
- **本地存储**：`storage-sdk` 的加密记录 / 平台安全存储属于客户端持久化层，和服务端签名链无关。
- **CAP / Risk / 权限**：独立闸门，不是密码原语；当前 CAP / Risk 判定没有密码学绑定进 ticket（`riskRef` 是未来可选）。
- **MFA-pending 宽限（`required` 的最终目标语义）**：仅当服务端判断该会话 `sessionKeys.state='none'`、`now - createdAt ≤ 5min`、本会话 MFA 尚未完成（verified cache 未命中；`mfaSetup=false` 仅保留 fresh 登记窗口）、且读取不失败时才允许已认证 v2；**不看 AT `mfaVerified`（它是设备信任）**。review 发现原实现只看 `mfaVerified`（V3R-01）；**服务端已修并回归（task-107：mfa-pending 6 + sign.guard 57 + 真实 HTTP 8/8）**，**客户端 helper 已修（task-110：admin 删除 `mfaVerified` 预判，post-MFA untrusted 可登记）**（见 §7.7）。

### 1.3 现行关系图（v2 + P-256 根）

```mermaid
flowchart LR
  LOGIN["登录：OPAQUE / OTP / 二维码 等"] -->|"客户端 + 服务端"| SK["sessionKey<br/>v2 签名根"]
  LOGIN -->|"仅客户端"| EK["exportKey<br/>客户端加密根"]
  LOGIN -->|"客户端生成，每 sid 一把"| SK1["sk1- 会话 P-256<br/>v3 已登录签名"]
  DEV["设备 RSA<br/>30 天设备身份"] -->|"PoP 登记公钥"| PUB["服务端：设备公钥"]
  PUB -->|"RSA-OAEP 包裹"| AES["aesKey<br/>设备因子"]
  DEV -->|"设备私钥解出"| AES
  DEV -.->|"可选 preAuthKey + PoP 登记"| PK1["pk1- 设备 P-256<br/>v3-pre 未登录签名"]
  SK -->|"HKDF ikm = SHA256(sessionKey)"| KREQ["kReq"]
  AES -->|"HKDF salt"| KREQ
  SK -->|"HKDF ikm"| KRESP["kResp"]
  AES -->|"HKDF salt"| KRESP
  KREQ --> XS["X-Sign v2<br/>默认生产请求签"]
  SK1 --> XV3["X-Sign v3<br/>已登录"]
  PK1 --> XV3P["X-Sign v3-pre<br/>admin/desktop 未登录"]
  KRESP --> XRS["X-Response-Sign v2<br/>响应签（v3 请求也用它）"]
  TICKET["X-Sign-Ticket<br/>一次性 45s"] -->|"ticketId 进入 canonical"| XS
  TICKET -->|"ticketId 进入 canonical"| XV3
  DEV -->|"设备私钥解字段密文"| FIELD["少量响应字段密文"]
  SRV["服务端 RSA 公钥 + 随机 AES-GCM key"] --> REQENC["少量请求字段信封"]
  EK -.->|"不参与任何签名；当前业务未接"| FUTURE["后续客户端加密 / vault"]
```

**读图要点**

- v2 请求签与响应签**共用 `sessionKey` + `aesKey` 两个根**，靠 HKDF `info` 分域；这是有意的共享。v3 / v3-pre 是**新增的非对称签名根**，不改变 v2 的派生，也不改变响应签（仍 HMAC v2）。
- 设备 RSA 通过 `aesKey` **间接**支撑 v2 请求 / 响应签，但它是设备级、30 天、非签名的密钥；它也用于 pre-auth 登记的 PoP，但 `pk1-` 是独立 P-256。
- `sk1-` 每会话、`pk1-` 设备级；两者都是客户端私钥、服务端只存公钥；不派生自 `exportKey` / `sessionKey`。
- `exportKey` 只和登录事件同时产生，**与任何签名路径无数据流关系**，服务端也不知道它。
- ticket 进入 v2 / v3 canonical，但不参与密钥派生；字段信封与本地存储各自独立。
- 模式开关：默认 `SIGN_V3_MODE=off`；此时只有 v2 路径生效（发 v3 / v3-pre 会 40129）。灰度开关 / 回滚见 §7.7。

## 2. 流程一：设备登记 → 登录 → 会话材料 →（可选）v3 登记

```mermaid
sequenceDiagram
  participant C as 客户端
  participant S as 服务端

  C->>C: 取或生成设备 RSA 密钥对<br/>私钥只留本地
  C->>S: POST /security/sign/challenge（公钥 + force<br/>admin/desktop 可选 preAuthKey）
  S-->>C: challenge + challengeId + issuedAt<br/>换不同公钥时附 previousChallenge
  C->>S: POST /security/sign/initial（公钥 + PoP<br/>换钥时附旧钥 proof；可带 preAuthKey + P-256 PoP）
  S-->>C: 登记设备公钥（约 30 天）；可选登记 pk1-（30 天）
  C->>S: 登录（OPAQUE / OTP / 二维码 / …）
  S-->>C: AT / RT + sessionKey（v2 签名根）
  C->>C: exportKey 客户端本地获得（不上送）
  C->>S: POST /security/sign/aes-key
  S-->>C: 设备 RSA 公钥加密的 aesKey
  C->>C: 设备私钥解出 aesKey（仅内存）
  opt SIGN_V3_MODE 非 off（登录后；MFA 完成后）
    C->>S: POST /auth/session-key/challenge（SignFree，AT）
    S-->>C: challenge + challengeId（120s 一次性）
    C->>C: 新会话 P-256 私钥签 PoP
    C->>S: POST /auth/session-key/register（PoP；fresh-login 5min 内）
    S-->>C: 20000；会话记录 state=active
    C->>S: 之后已登录请求走 X-Sign-Version: 3 / v3.<sk1-…>
  end
```

- 设备 RSA 的 **PoP 是解密 challenge nonce**；不是 RSA 签名。R2-B 的 `force` 换钥要求旧私钥 proof，丢钥走 `/security/sign/reset`（已登录 + 设备绑定 + fresh-login 或内联凭据）。
- `sessionKey` 由登录产生：OPAQUE 双方共享；其他登录方式服务端生成。refresh / MFA 不重发 `sessionKey`。
- `exportKey` 为客户端独占：OPAQUE 用 `finishOpaqueLogin().exportKey`（同一账号 + 口令跨登录稳定）；其他登录方式本地生成随机值（每次登录变）；**服务端不签发、不返回、不参与**。
- 设备私钥丢失或清除后：设备 RSA 由 R2-B 流程恢复；`sessionKey` / `aesKey` / `exportKey` 随会话或重新登录重建。**`sk1-` 丢了走重新登录**（会话内不能重登记；fresh-login 5min 窗口外只能重登）；`pk1-` 丢失 / 被清后由未登录请求收到 40125 触发重登记（B2 客户端已接，task-106 报告；无真实浏览器 E2E）。
- **pre-auth 登记**（admin/desktop）：`preAuthKey` 是可选项，和 RSA 的 challenge / initial 同一次 challenge、锁、先验后写；不新增端点；失败仍 40099 且不写状态。`v3-pre` 不改变 `sk1-` 的登记流程。

## 3. 流程二：请求签名（v2 / v3 / v3-pre）、step-up ticket、响应签名

```mermaid
sequenceDiagram
  participant C as 客户端
  participant S as 服务端
  participant G as Sensitive 守卫
  participant H as 业务 Handler

  C->>C: v2: kid 按 epoch 生成，<br/>kReq / kResp = HKDF(SHA256(sessionKey), salt=aesKey, info=req|resp+epoch)
  C->>S: 业务请求（尚无 ticket）
  S-->>C: 40119 meta{challengeId, level, operationType, availableMethods, …}
  C->>S: POST /security/sensitive/verify（TOTP / email / SMS）
  S-->>C: 20000 {ticket: st_…, expiresAt}（约 45s）
  C->>S: 重放同一请求：先写 X-Sign-Ticket，再按 v2 / v3 规则签名
  S->>S: 版本分派 / 时间窗 / kid / nonce / 重建 canonical / HMAC 或 ECDSA
  S->>G: 若为敏感端点：原子消费 ticket，核对 user/device/sid/action/resource/bodyHash
  G->>H: 通过 → 业务与权限链
  H-->>S: 成功 JSON
  S->>S: 白名单 + 成功 JSON → kResp 签 resp-v2(nonce, status, bodyHash)
  S-->>C: 业务响应 + X-Response-Sign + Cache-Control: no-store
  C->>C: 原始响应文本验签；缺失 / 不匹配 → 40099 fail-closed
```

**v2 / v3 / v3-pre 的请求口径**

| 点             | v2（默认生产）                                                                                            | v3（已登录）                                                                          | v3-pre（admin/desktop 未登录）                                                                       |
| -------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 版本 / 信封    | `X-Sign-Version: 2`；`v2.<kid>.<hmac>`                                                                    | `X-Sign-Version: 3`；`v3.<sk1-kid>.<sig>`                                             | `X-Sign-Version: 3`；`v3.<pk1-kid>.<sig>`                                                            |
| canonical      | `v2` + method / path / query / content-type / wire body SHA-256 / timestamp / nonce / kid / ticketId / ua | 首行 `v3`；同 v2 的 10 字段 + `sid`（共 11，顺序固定）                                | 首行 `v3-pre`；11 字段，`deviceId` 代 `sid`                                                          |
| 签名 / 密钥    | HMAC-SHA256；`kReq`（双因子 / 匿名）                                                                      | ECDSA P-256 / ES256；每 `sid` 私钥                                                    | ECDSA P-256 / ES256；每设备 `pk1-` 私钥                                                              |
| 时间窗 / nonce | past 120s / future 60s；`SECURITY:SIGN:NONCE:V2:<kid>:<nonce>` 240s                                       | 同窗；`...:NONCE:V3:<kid>:<nonce>` 240s                                               | 同窗；`...:NONCE:V3P:<kid>:<nonce>` 240s                                                             |
| 主体绑定       | `sessionKey` / `aesKey` 会话与设备                                                                        | `sid` 取 `req.user.sid`（不接受客户端自报）                                           | `deviceId` 取 `resolveSignDeviceSource`（浏览器只认签名 `DEVICE_ID` cookie）                         |
| 失败码         | 40112（无效 / 重放 / 缺材料 / 未知版本）；40113（越窗）                                                   | 40126（信封 / 签名 / kid / nonce / body 等）；40113（越窗）；40125（无 key / 需登记） | 40126（`preauth_*` reason）；40113（越窗）；40125（无 `pk1-` 记录 / required 匿名 v2）；40129（off） |
| 响应签         | 白名单 v2 双因子成功 JSON                                                                                 | **仍是 v2 HMAC**；响应 `kid=e<epoch>`，不是 `sk1-`                                    | **不签**                                                                                             |
| 默认状态       | 现行生产默认；`SIGN_V2_MODE=required`                                                                     | `SIGN_V3_MODE=off` 默认 → 40129                                                       | 同左；`off` → 40129；`observe/prefer/required` 接受                                                  |

**当前边界（写清楚，避免误读）**

| 点             | 现行口径                                                                                                                                                                                                          |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 请求 canonical | v2 见上；v3 / v3-pre 的 canonical 常量与纯函数在 `@walnut/sign-sdk/protocol` 与 `@walnut/contract`；v2 仍走 `@walnut/utils/sign-raw`                                                                              |
| 响应原文       | `resp-v2` + request nonce + status + 响应体 SHA-256；**当前不含 method / path**；path 由共享白名单约束                                                                                                            |
| 响应白名单     | 只对共享规则命中的高价值端点、且成功 JSON（`code=20000`、2xx）签发；v3 请求的响应仍按同一白名单 → v2 HMAC，`kid=e<epoch>`                                                                                         |
| 不签的响应     | 错误壳（HTTP 200 + 业务失败）、非 2xx、`@FreeResponse`、SSE、文件、普通读请求、匿名 / sign-free / pre-auth 响应——当前都不签                                                                                       |
| step-up ticket | 一次性、内容绑定、原子消费；在业务 handler 前由 Sensitive 守卫处理；`X-Sign-Ticket` 进 canonical；不是密钥                                                                                                        |
| 防重放         | 请求时间窗 + 一次性 nonce（验签通过后才写）；响应签绑定请求 nonce；v3 / v3-pre 的 nonce 与 v2 命名空间隔离                                                                                                        |
| 防降级         | 服务端按版本头显式分派，不「v3 失败试 v2」；`required` 下已认证 v2 → 40125（MFA-pending 有界宽限例外），匿名 v2 → 40125 `preauth_key_required`；仅 `off`（40129）或 sentV3 + 40112 时 `auto` 客户端可回退 v2 一次 |
| 安全边界       | 这是对请求 / 响应完整性的保护，不是加密；不防完全被攻陷的客户端或服务端；不构成不可否认签名                                                                                                                       |

> **legacy 现状**：v1 / native `signKey` / 旧 `SIGN_TICKET` cookie 已**不是目标协议的一部分**，但截至 Round12 **尚未删除**：`verifyV1`、`SIGN_V2_MODE=dual|observe|off` 回滚模式、`SIGN_TICKET` cookie 仍在（默认 `required` 下 v1 被拒，v2 浏览器请求仍在校验 / 续签旧 cookie）；`required` 下 v1 封堵已由 V3R-05 修复（任何 v2 模式 / 大小写都不能绕过）。清理计划与工作量见 §7.6。

## 4. 流程三：字段信封与本地存储

| 方向              | 谁加密 | 用什么密钥                                      | 覆盖范围                                             | 与签名关系                                            |
| ----------------- | ------ | ----------------------------------------------- | ---------------------------------------------------- | ----------------------------------------------------- |
| 请求字段信封      | 客户端 | **服务端 RSA 公钥** + 每次随机 AES-GCM key      | 少量标注字段（例如锁屏口令类）                       | 独立于请求签；先字段加密再签 wire 字节                |
| 响应字段信封      | 服务端 | **客户端设备 RSA 公钥**（或信封内随机 AES key） | `aesKey`、`/auth/keys`、`/shared/ali/sts` 等少量字段 | 独立于响应签；响应签对**发送点最终文本**取 hash       |
| 本地存储          | 客户端 | `storage-sdk` / 平台安全存储                    | 本地记录、凭据、缓存                                 | 独立于服务端签名；不参与网络协议                      |
| CAP / Risk / 权限 | 服务端 | 非密码学密钥；业务状态                          | 登录、请求、敏感操作                                 | 独立闸门；CAP / Risk 结果目前不进入密码学 ticket 绑定 |

字段加密只是**少量字段的补充机密性**，不是全量请求加密、不是响应签名、也不是端到端加密。请求签名 / 响应签名证明完整性，不提供机密性。**P-256（`sk1-` / `pk1-`）只用于请求签名，不用于字段加密、不替换设备 RSA。**

## 5. 关系原则：什么必须共享，什么必须独立

**目标不是让各模块毫无关系，也不是全部共用一个 SDK。**

| 必须共享 / 对齐                                                                         | 必须独立 / 不允许共用                                                                          |
| --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| canonical、协议头、版本、错误码、响应白名单——客户端与服务端同源                         | 请求签名密钥、响应签名密钥、字段加密 key、`exportKey`、设备 RSA、`sk1-`、`pk1-` 不共用一把 key |
| `sessionKey` / `aesKey` 的根与 HKDF 分域标签；v2 请求签与响应签必须是同一套派生         | 设备 RSA（30 天设备级）、`pk1-`（30 天 pre-auth）、`sk1-`（每会话）三者生命周期互相独立        |
| `sid` / user / device / realm / clientType 等会话事实；ticket 绑定与 canonical 字段一致 | 密钥生命周期、存储、算法实现不能放进 canonical 协议、HTTP 重试层或权限层                       |
| 一次操作里的 `X-Sign` 与 `X-Sign-Ticket` 的绑定关系                                     | CAP / Risk / RBAC 不是密码原语；不能把「权限通过」当「签名通过」                               |
| 同一套测试向量 / KAT（客户端与服务端互相校验）；v3 / v3-pre 域分隔                      | 设备 RSA / 设备身份层不能知道请求重试、响应白名单或 UI 逻辑                                    |

依赖只能**单向**；**下图标的是目标分层，当前实现尚未完全收编（见 §7）**：

```text
编排层    auth-sdk（会话状态） · @walnut/request（重试 / step-up / ticket / 40125–29 自愈） · 服务端 guards
          ↓ 通过端口、事件、会话上下文协作
应用层    请求签名 v2 / v3 / v3-pre · 响应签名 · step-up ticket · 字段信封 · R2-B
          ↓ 共享协议契约
密钥域    设备 RSA · sessionKey / aesKey · exportKey · sk1-（每会话 P-256）· pk1-（设备级 pre-auth）
          ↓ 只调用无状态原语
原语层    AES-GCM · RSA-OAEP · ECDSA P-256 · HMAC · HKDF · SHA · 编码 / 信封 / KAT
```

**当前与目标的差距（诚实口径）**：`sign-sdk` 仍混有 HMAC / HKDF / `exportKey` 原语与 v1 / native 构造器；`@walnut/device-identity-sdk` 仍是设计；`@walnut/request` 的 `response-sign` 仍自带一份 kResp 公式（边界测试有例外）；v3 的 canonical 已收口到 `sign-sdk/protocol`，但 v2 仍有 `@walnut/utils/sign-raw` 与服务端 / 客户端多处消费。**不要读成「分层已经完成」**。

**反模式清单**

- 把 `exportKey` 当签名 key，或拿它派生 `sk1-` / `pk1-` 私钥（见 §7.7）。
- 把设备 RSA 当「每请求签名」；它只能做 PoP 和密钥 / 字段包裹。
- 用 `sk1-` 签未登录请求、用 `pk1-` 签已登录请求（前缀与主体不匹配 → 40126）。
- 把 `X-Sign-Ticket` 当密钥，或和旧 `SIGN_TICKET` cookie 混写。
- 把响应签名当加密，或把字段信封当全量 E2E。
- 在 `@walnut/sign-sdk` 里放密钥存储、登录状态、HTTP 重试或响应白名单策略。
- 客户端和服务端各写一份 canonical / HKDF info / 白名单，靠注释保持一致。
- 把 CAP / Risk 判定说成已经密码学绑定进 ticket（那是 `riskRef` 的未来范围）。
- 用 AT 的 `mfaVerified` 判断「本会话 MFA 是否完成」——它的语义是设备信任 `isTrusted`（见 §7.7）。

## 6. 现行代码在哪里看

- 后端守卫与错误码：[设备与请求安全](../backend/permissions/request-security.md) ｜ [安全与 guard 链](../backend/modules/security.md) ｜ [认证与权限错误码目录](../backend/permissions/error-codes.md) ｜ [四端错误码决策矩阵](../backend/permissions/error-code-matrix.md)
- 登录协议与 `exportKey` 来源：[OPAQUE 认证](./opaque.md)
- CAP：[Cap.js 简易人机验证](./capjs.md) ｜ 设备：[设备追踪](./device.md)
- v3 / pre-auth 协议：`@walnut/sign-sdk/protocol`、`@walnut/contract` 的 sign-v3 / session-key 模块；服务端 `apps/server/libs/auth/src/modules/session-key/`、`apps/server/libs/guards/src/guards/sign-v3.verifier.ts`、`sign-v3-preauth.verifier.ts`；客户端 `@walnut/session-key-sdk` 与各端 `src/utils/http/business/session-key*` / `src/crypto/session-key/`。
- 实施时点、测试读数与未验清单：[Round12 交付与验证快照](../monorepo/round12-v3-preauth-validation.md)；决策：[ADR 0055](../adr/0055-session-p256-v3-request-signing.md)、[ADR 0056](../adr/0056-device-identity-sdk.md)。

---

## 7. 落地状态、目标 SDK 与剩余目标（2026-12-20 Round12 快照）

> 本节不再是「【设计待实施】」：v3 已登录、pre-auth B2、`@walnut/session-key-sdk`、P-256 原语已实现并在工作区；**默认 `SIGN_V3_MODE=off`，未合并、未发布、未切 `required`**。仍属设计 / 未做：`@walnut/device-identity-sdk`、legacy 清理与 `sign-sdk` 子路径拆分、SDK 四端全量迁移、非对称响应签。

### 7.1 包结论与状态

| 包                                | 状态                                    | 定位 / 现状                                                                                                                                                      |
| --------------------------------- | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@walnut/crypto-sdk`              | 已有；**P-256 已实现**                  | 原语层：AES-GCM、RSA-OAEP、**P-256（ES256）**、HMAC、HKDF、SHA、编码、KAT、`exportKey` 辅助；新增 `/p256`（WebCrypto）与 `/p256-purejs`（`@noble/curves` 2.5.1） |
| `@walnut/sign-sdk`                | 已有；**`protocol` 已实现 v3 / v3-pre** | 签名协议层：HTTP 请求签名 + 响应签名（canonical、信封、头、派生、校验）；`/protocol` 已落 v3 / v3-pre / PoP；v2 仍在根 / `sign-v2`；**拆分 / 去 legacy 未做**    |
| **`@walnut/session-key-sdk`**     | **已建包、已实现（Round12）**           | 会话密钥生命周期：每会话 P-256 密钥对、登记 / PoP、v3 请求签名、清理；40/40 tests；admin / miniapp / mobile 已消费                                               |
| **`@walnut/device-identity-sdk`** | **仅设计（ADR 0056 Proposed，未建包）** | 设备身份与设备密钥生命周期：Device ID ensure / 自愈、设备 RSA、PoP、R2-B；当前逻辑仍分散三端                                                                     |
| `@walnut/auth-sdk`                | 已有                                    | 会话状态机、refresh 单飞、过期 / 失效、签名材料与生命周期协调；不内置算法                                                                                        |
| `@walnut/storage-sdk`             | 已有（部分端使用）                      | 客户端加密存储、AAD、keyring / rotation；miniapp 完整，mobile 只用 AAD / record 常量，admin 经 `@walnut/client` 间接                                             |
| `@walnut/request`                 | 已有（business 请求层，不是 SDK）       | 请求编排、响应码策略、重试 / 重放、step-up 重放、响应验签编排；**已接 40125–40129 动作**（`sessionKey` / `resign` / `terminal` / `signVersionFallback`）与端口   |
| `@walnut/contract`                | 已有；**v3 契约已实现**                 | 共享契约：header 名、版本、canonical 常量与类型、响应白名单、错误码 40125–40129、v3 / v3-pre 常量与 reason 词表                                                  |

**不新增的包**：`response-sign-sdk`、`signing-protocol-sdk`、新的 `crypto` 包或改名后的 `sign` 包。`@walnut/sign-sdk` **不改名**，以明确文档和子路径替代。`@walnut/device-identity-sdk` 仍是拟新增（未建）；**`pk1-` pre-auth 没有独立 SDK 包**，协议在 `sign-sdk/protocol`，客户端接线在 admin 端组合根（task-106 报告已交；真实 WebCrypto + 真实 HTTP 3/3，无真实浏览器 E2E）。

### 7.2 目标分层图（现状对照）

```mermaid
flowchart TB
  subgraph ENDS["四端载体 / 组合根"]
    APP["admin-web · admin-desktop · miniapp · mobile-app"]
  end
  subgraph ORCH["L3 编排层"]
    REQ["@walnut/request<br/>重试 / step-up / 响应验签 / 40125–29"]
    AUTH["@walnut/auth-sdk<br/>会话状态 / 刷新单飞"]
    STOR["@walnut/storage-sdk<br/>加密存储"]
  end
  subgraph PROTO["L2 签名协议层"]
    SIGN["@walnut/sign-sdk<br/>/protocol 已落 v3/v3-pre；v2 在根"]
  end
  subgraph KEY["L2 密钥域"]
    SK["@walnut/session-key-sdk<br/>已实现：sk1- 生命周期 + v3 签名"]
    DEV["@walnut/device-identity-sdk<br/>仍为设计（未建包）"]
  end
  subgraph PRIM["L1 原语层"]
    CRYPTO["@walnut/crypto-sdk<br/>AES · RSA · P-256 · HMAC/HKDF · exportKey"]
  end
  subgraph CONTRACT["L0 共享契约"]
    CT["@walnut/contract<br/>headers · canonical · 白名单 · 错误码 · v3 常量"]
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
  DEV -.->|"待建"| CRYPTO
```

- `@walnut/sign-sdk` 管**协议**；`@walnut/session-key-sdk` 管**会话密钥生命周期**（已实现）；`@walnut/device-identity-sdk` 仍管**设备身份域**（未建）；`@walnut/crypto-sdk` 管**算法原语**（已含 P-256）。
- `@walnut/auth-sdk` 只做编排，通过端口调用会话密钥与设备身份（不 import 密码学实现）。
- 响应签白名单在 `@walnut/contract`；签发 / 验签在 `@walnut/sign-sdk/response`（**目标，未收编**）；客户端失败 / 重试策略在 `@walnut/request`；服务端 guard / interceptor 仍是最终权威。
- `pk1-` 的 pre-auth 登记与验签直接消费 `sign-sdk/protocol` 和 server；没有 `session-key-sdk` 的 `PreAuthKeyManager`（设计曾提议，本轮未做）。

### 7.3 `@walnut/sign-sdk` 的清理与拆分（status: 部分）

现在 `sign-sdk` 根入口仍混有：v2 请求签、v1 / native 旧构造器、HMAC / HKDF / SHA 原语、`exportKey` 辅助、响应密钥派生与旧 `request-signer`。Round12 新增的 `@walnut/sign-sdk/protocol` 已承载 **v3 / v3-pre / PoP / envelope 纯函数**，v2 不回归，但以下拆分**仍未做**：

| 子路径                      | 目标职责                                                               | 现状                                               |
| --------------------------- | ---------------------------------------------------------------------- | -------------------------------------------------- |
| `@walnut/sign-sdk/protocol` | 版本、header、envelope、canonical、key schedule 等共享协议类型与纯函数 | **已落** v3 / v3-pre / PoP；v2 仍部分在 utils / 根 |
| `@walnut/sign-sdk/request`  | v2 请求签 / 验签纯函数；未来版本分派                                   | **未拆**（仍在 `sign-v2` / 根）                    |
| `@walnut/sign-sdk/response` | 响应签 `kResp` 派生、原文规范、签 / 验纯函数                           | **未拆**（`@walnut/request` 仍自带一份）           |
| 主入口 `@walnut/sign-sdk`   | 只保留公共协议类型 / 入口；不再从根 barrel 导出 legacy 或 `exportKey`  | **未收口**                                         |

**仍待移出 sign-sdk**：`exportKey` 生成 / 派生辅助 → crypto-sdk；HMAC / HKDF / SHA / base64 → crypto-sdk；v1 / native / request-signer / v1 `browser-session` → 直接删除。响应签不新建包，`/response` 归 sign-sdk。拆分与迁移的详细清单 / 估算仍以 Round12 SDK 审计为准（约 9–14 人日；§7.6）。

### 7.4 `@walnut/session-key-sdk`（已实现）

**已落地**：`createSessionKeyManager(options)`、`createP256CryptoPort(provider)`、`createMemorySessionKeyStore`，以及 store / transport / P-256 provider 端口；ESM + CJS + `.d.ts`、IIFE、混淆 `.min.js`、verify-bundle；**49/49 tests**（含 review 回归，+9）、dist 对抗 **14/14**。只依赖 `@walnut/sign-sdk`（共享 protocol），**无 HTTP / axios / request 依赖**；`@walnut/crypto-sdk` 仅作 devDependency（测试用真实 WebCrypto provider）。

**状态机与行为**：`none`（无 key）→ fresh-login 5min 内 `challenge` + PoP → `register` → `active`；`rotate` 生成候选、新钥 PoP + 旧钥 proof、旧钥 120s `retiring`；`revoke` → `revoked`；`ensureRegistered` 幂等复用；丢钥 / 非 fresh / 40127 → 重登。客户端接入：admin 组合根（`session-key.ts` / `session-key-signer.ts` / IDB 槽）、miniapp（`src/api/session-key/` + 纯 JS P-256 + 加密封存槽）、mobile（`src/crypto/session-key/` + WebCrypto/IDB 优先、Keystore 槽 / pure-js fallback）。签名选版：有 `sk1-` → v3；无 key / 非 v3 模式 → v2（required 下由 40125 heal 兜底）；`off` 不签 v3。

**review 修复（2026-12-20 20:32，task-108 报告）**：**V3R-03 已修** —— 网络 / timeout / 5xx / 响应损坏等歧义失败保留 `rotation` 候选、抛 `rotate-ambiguous`（retryable）；`ensure` / `signRequest` / `reconcile` 按 status 提升或清理；dist 9 项对抗通过。**V3R-04 已修** —— `ensureRegistered` 对 pending / rotation 先按 status 对齐（同 kid active → active；server none → 重试）；challenge 40127 时按 status adopt；不同 kid → `key-lost`；mock challenge 对齐真实 server；dist 5 项通过。**V3R-02 已修（跨层）** —— SDK 区分 `rotation-in-progress`（retryable）与终态 `rotate-rejected`；request canonical 把 `rotation_in_progress` 定型为 business（不清会话），admin / mobile / miniapp 按 reason 分流（task-110/111/112）；admin / mobile / miniapp 的 rotate / revoke 生命周期请求改为基准 active 预签 + `sign:'none'`，避免同源 signer 重入 `withSidLock` 死锁。`sk1-` 丢失恢复只走重登；无自动定时轮换；不处理多标签硬件并发（Web Locks + CAS + 服务端 per-sid 锁兜底）。

### 7.5 `@walnut/device-identity-sdk`（仍为设计，未建包）

设备体系本来就是一套独立、跨端重复的「设备身份域」，值得从各端 adapter / auth 组合根抽成一个 SDK（[ADR 0056](../adr/0056-device-identity-sdk.md)）。

- **拥有**：Device ID 的客户端 ensure / 注册 / reset 能力；设备 RSA 生成 / 安全存储 / 加载 / 清理；PoP（challenge → initial）与 R2-B 旧钥 proof / reset / rotate；设备私钥的受控能力（解 `aesKey`、字段解密用句柄 / 签名材料 provider）。**bootstrap 40667 / 40605 的触发、重试和跳转仍留 app / request**。
- **不拥有**：设备服务端签发与 Device Guard、设备管理 UI 与服务端状态、登录 / 会话 / 请求重试、请求签 / 响应签 / 字段加密策略、CAP / Risk、UI 文案；桌面快捷登录的 Ed25519 批准钥（ADR 0042）是另一域。
- **与 P-256 分开**：设备 RSA / `pk1-`（设备级）和 `sk1-`（每会话）是不同 key、不同生命周期；可以共享 crypto-sdk 原语、存储适配与 kid / 指纹概念，但不合并。
- **边界**：运行时只依赖 `@walnut/crypto-sdk` + `@walnut/contract`；**不 import `@walnut/storage-sdk`**，存储由 app adapter 以端口注入（与 ADR 0056 的「契约 + crypto、storage 端口注入」一致）；不 import `sign-sdk`。HTTP / 存储 / Device ID 存取由端口注入。
- **现状对照**：仍分散在 admin 的 `app-security.ts` / `sign-initial-pop.ts` / `sign-recovery.ts` 与平台存储、miniapp 的 `sign-handshake.ts` / `device-rsa.ts`、mobile 的 crypto 模块和各端 adapter。**本轮没有建包，也没有把旧实现搬进新包**；Round12 的 `pk1-` 登记复用了既有 RSA 握手，不改变这一定位。
- **工作量**：全量粗估 **8–12 人日**；只做包核心 + 1–2 端不是完整交付。迁移顺序：R2-B native reset 收口 → 纯函数 / 状态机抽入 SDK → 收编 admin / miniapp / mobile 适配器并**删除旧副本**。

### 7.6 legacy 清理（仍未做；直接删除，不保留兼容层）

因为当前没有真实存量用户，目标仍是**不做 legacy 兼容**；**但截至 Round12 清理尚未执行**。仍在代码里的 legacy / 待收编项：

- `@walnut/sign-sdk` 的 v1 / native 构造器、旧 `request-signer`、v1 `browser-session`、`native-session`、v1 envelope 常量 / 解析与旧头；根 barrel 的 `exportKey` / HMAC / HKDF 原语。
- 服务端 `verifyV1`、`SIGN_V2_MODE=dual|observe|off` 回滚模式、默认高敏清单 / shadow；旧 `SIGN_TICKET` cookie（**v2 浏览器请求仍在 validate / 自动签发**）；旧 `X-Sign-Mode` / `X-Sign-Key-Id` 分支；`deriveApiSignKey`。
- 端侧仍“活”的 v1 残留：admin 空 `aesKey` 时发 3 头旧 wire fallback；miniapp `hkdfInfo` fallback / `buildMiniAppSignRaw`；mobile v1 `computeBrowserSignature` / `runtime.signRaw` / 未使用的 `hmac-sha256`；`@walnut/client` 旧 crypto helper（疑似无 importer）。
- 对应的 v1 / native 测试夹具、e2e helper、`utils-core/sign-header`；`sign/scripts/verify-bundle.ts` 仍断言旧导出，拆分会先红。

**保留为现行、不是 legacy**：v2 请求签（当前默认生产）、`X-Sign-Ticket` 一次性 ticket、响应签 `v2.<kid>.<hmac>`、设备 RSA / R2-B、`sessionKey` / `aesKey` / `exportKey`（`exportKey` 只换归属）、**v3 / v3-pre 新协议**（已实现，默认 `off`）。

**清理顺序 / 粗略估算**（SDK 审计，不含 v3 本体）：C1 原语上移 crypto-sdk（1–2 人日）→ C2 sign-sdk split + 删 legacy + 三端 import（2–3 + 2–3 人日）→ C3 server legacy 删除（3–5 人日，需与 v3 server 协调）→ C4 文档 / 门禁 / 收尾（1 人日）；合计约 **9–14 人日（预期 ~11–12）**。**未做，不能写成「legacy 已删除」**；`greenfield` 不是跳过验收的理由。

### 7.7 P-256 叠加：v3 / v3-pre / MFA-pending / 开关（已实现，默认 off）

```mermaid
flowchart LR
  U["admin / desktop 未登录<br/>需签名请求"] -->|"有 pk1- 且 v3 非 off"| PRE["X-Sign-Version: 3<br/>v3-pre · pk1- 私钥"]
  PRE --> PREV["验签：deviceId ↔ pk1- 记录<br/>:V3P: nonce / 时间窗 / 不签响应"]
  PREV --> HANDLER["业务 Handler / 登录链"]
  PREV -->|"无 pk1- 或 required 匿名 v2"| E40125["40125 preauth_key_required"]
  LOGIN["登录完成（sid / AT / RT）"] --> FRESH{"MFA 已完成？<br/>MFA-pending 用 v2 宽限"}
  FRESH -->|"是 / 非 pending"| GEN["客户端生成会话 P-256<br/>Web: non-extractable；native: 封存槽"]
  GEN --> REG["/auth/session-key/challenge → PoP → register"]
  REG --> STORE["服务端：sid ↔ kid ↔ SPKI<br/>sessionKeys.state=active"]
  REQ["已登录业务请求"] --> V3["X-Sign-Version: 3<br/>v3 · sk1- 私钥"]
  V3 --> VERIFY["验签：sid ↔ kid ↔ 公钥<br/>:V3: nonce / 时间窗 / ticket"]
  STORE --> VERIFY
  VERIFY --> HANDLER
  HANDLER --> RESP["响应签仍是 kResp HMAC v2<br/>kid=e-epoch（不是 sk1-）"]
  LOGOUT["登出 / 踢出 / 撤销"] --> REVOKE["撤销会话公钥记录<br/>客户端清私钥"]
```

- **已登录 v3**：客户端登录（含 MFA）完成后 `GET /auth/session-key/status` → 按模式决定；`observe` / `prefer` / `required` 下 `ensureRegistered(sid)` → challenge → PoP → register → 后续请求 `v3.<sk1-…>`；refresh 同 sid 不换 key；`required` 下无 key 的 40125 → heal 重登记后重放一次；`off` 不登记、继续 v2。
- **pre-auth B2**：`pk1-` 与 `sk1-` 分开；未登录请求在 v3 可用（非 `off`）时用 `v3-pre` + `pk1-`；`required` 下匿名 v2 → 40125 `preauth_key_required`；`off` → 40129 → `auto` 回退 v2 一次（粘性）；`observe` / `prefer` 下匿名 v2 仍可用。**仅 admin-web / admin-desktop**；miniapp / mobile 未登录保持 sign-free（`@NativePreAuth`）。**pre-auth 客户端（task-106）已交报告**：独立 IDB `pk1-` non-extractable 槽、复用 RSA challenge/initial + `preAuthKey`、40125 重登记 / 40126 重签 / 40129 粘性回退、登出保留 `pk1-`；真实 WebCrypto + 真实 HTTP 3/3；**无真实浏览器 / Electron E2E**；`40112-on-v3` 回退由 task-110（admin）/ task-111/112（mobile/miniapp）修复（旧服务端以 adapter / fake server 模拟）；组合根登记为两步（RSA 后独立 force 登记 `pk1-`，多 2 RTT），同 challenge 合并写法已实现并由真实 HTTP 验证但组合根未走。
- **MFA-pending**：见 §1.2 / ADR 0055 §4.7；最终目标 = 服务端 `state=none` + `createdAt ≤ 5min` + 本会话 MFA 未完成（verified cache 未命中）+ fail-closed；**不看 `mfaVerified`**。**服务端已修（task-107）**：读 `AuthSession` + 本会话 verified cache，40125 `meta.graceReason`；单测 + 真实 HTTP 8/8 覆盖 post-MFA untrusted / active+untrusted / fresh pending / seed cache 后 40125；未加显式 `mfaPending` claim。**客户端 helper 已修（task-110）**：admin 删除 `isMfaPendingAccessTokenPayload` 预判，对有效 sid 先 status → ensure；MFA guard 拒绝（40114/40115）才 skipped；post-MFA untrusted 可登记；不再读 AT `mfaVerified`。**无真实 TOTP 前端全链路 E2E**。
- **模式 / 回滚**：单一 `SIGN_V3_MODE=off|observe|prefer|required`（默认 `off`；`SIGN_V2_MODE=off` 强制 v3 `off`；非法 → `off`）。`required` 下匿名 v2 / 已认证 v2（非宽限）都 40125；`required` 下 v1 一律 40112（**V3R-05 已修**；`SIGN_V2_MODE=' OFF '` 归一为 off、强制 v3 off 而非绕过）。回滚 `required → prefer → observe → off`，`off` 时客户端收到 40129 自动切 v2；**不要**靠删 key / 清会话回滚。**本轮未开启任何非 off 模式，未切生产 / 未发布。**
- **响应签**：v3 / v3-pre 都不改变 HMAC 响应签协议；v3 响应 `kid` 由请求 `X-Timestamp` 推 `e<epoch>`；pre-auth 不签。非对称响应签、错误壳 / 匿名响应签仍是未实施蓝图。
- **review 发现与状态（2026-12-20 20:22，0 P0 / 3 P1 / 4 P2；21:20 全部修复并验证）**：V3R-01 MFA-pending 语义漏洞 —— **服务端已修**（task-107）+ **admin 客户端 helper 已修**（task-110）；V3R-02 `40127` 全 terminal 误伤 `rotation_in_progress` —— **SDK（task-108）+ request/admin（task-110）+ mobile（task-111）+ miniapp（task-112）已修**（含 admin rotate 死锁修复）；V3R-03 rotate 歧义回滚丢新私钥 —— **已修**（task-108；dist 14/14）；V3R-04 pending+active 同 kid 卡死 —— **已修**（task-108；dist 14/14）；V3R-05 `required` 下 v1 / `' OFF '` 绕过 —— **已修**（task-107；单测 + 真实 HTTP）；V3R-06 v3 收到 40112 不回退 —— **request/admin（task-110）+ mobile/miniapp（task-111/112）已修**；V3R-07 throttle 覆盖 status / revoke —— **已修**（task-107）。详见 [验证快照 §5](../monorepo/round12-v3-preauth-validation.md)。
- **工作量**：已登录 v3 **23–38 人日（预期约 30–32）**；pre-auth 增量 **13–23 人日（预期约 16–18）**；合计 **36–61 人日（预期约 46–50）**。旧文「四端 20–40」已作废。不含非对称响应签、设备身份 SDK（8–12）、legacy 清理（9–14）。

### 7.8 验证读数与未验边界（摘要）

> 完整读数、E2E 细节和时点见 [Round12 交付与验证快照](../monorepo/round12-v3-preauth-validation.md)。**以下都是未合并工作区在 2026-12-20 报告时点的读数，不是 lead 合并后的全量复跑，也不是发布证据。**

- **协议 / 原语 / SDK**：contract 10 files / 234 tests；sign-sdk 10 / 162（protocol 38 + protocol-pre 34）；crypto 9 / 125（P-256 29 新增）；session-key-sdk **49 tests**（含 review 回归；dist 14/14）。
- **server**：修复后 unit **77/77**、`session-key-v3.api-spec` **8/8**、`sign-v3-preauth.api-spec` **6/6**、旧安全 API 回归 **44/44**、架构 344 passed / 1 skipped；`types:check` / build / 定向 lint 通过；OpenAPI 无需重生成。
- **客户端**：admin **70 files / 613 tests**、client **24 / 139**、request **13 / 275**、miniapp **76 / 759** + runtime **9 / 31**、mobile **56 / 537**；已登录 v3 真实 WebCrypto + 真实 HTTP 1/1；preauth 真实 WebCrypto + 真实 HTTP **3/3**；各端 types / lint / build 通过（miniapp 主包 1687.6 KB / 2048 KB）；miniapp 真 DevTools 修复复验 7/7（minified v3 + 基线后端）；mobile / miniapp 同步与 round12 客户端修复已交报告。
- **真机 / 真运行端基线（HEAD `8fb49160`，v3 前，clean worktree）**：Web smoke **11/11**、Web risk 定向 **3/3**；miniapp 真实微信 DevTools + 真后端 R2-B 全链通过（基线暖会话未自动跳恢复页 + `wv build --minify` boot 失败，**均已由 task-105 修复并在真 DevTools 复验 7/7**：minified v3 + 基线后端；v3-server 真联调未验）；mobile 真 AVD + 真 APK R2-B **6/6**。**这些不是 v3 的 E2E 证据。**
- **未验（不假称通过）**：**没有任何 v3 的真运行端 E2E**（Web 真实浏览器 / 桌面壳 / miniapp 真 DevTools 接真实 v3-server / mobile AVD）；preauth 客户端已交报告但**无真实浏览器 / Electron E2E**；真实 DevTools / AVD 的 v3 登录 → ensure → refresh → 40125–29 → 登出未跑；桌面 Electron 壳、miniapp 真机 / 真实微信客户端 / 冷启动、mobile 真机 Keystore / old-key 自动 reset、多标签真实并发未验；旧 Round11 服务端 40112 回滚用 adapter / fake server 模拟、无真实旧服务端联调；真实 TOTP untrusted 前端全链路未验；`rotation_in_progress` 跨层没有单一真实 HTTP 端到端；preauth 真实浏览器链路未验；独立密码学审计未做。

## 8. 不变量 / 验收底线

1. **一个 key 一个用途**：`sessionKey`、`aesKey`、`exportKey`、设备 RSA、`sk1-`、`pk1-` 不得互相当替身；HKDF 必须分域；`sk1-` / `pk1-` 不派生自 `exportKey` / `sessionKey`。
2. **共享协议只有一份**：header 名 / 版本 / 错误码 / 响应白名单在 `@walnut/contract`；v3 / v3-pre canonical / envelope / PoP 纯函数在 `@walnut/sign-sdk/protocol`（由 contract 常量驱动）。v2 仍在 `@walnut/utils/sign-raw`，收编到 `protocol` 是剩余项；**不要新增第二份 v3 canonical**。
3. **依赖单向、无环**：编排层 → 应用协议 / 会话密钥域 → 原语层；原语不 import 业务；会话密钥域不 import request / auth 状态。
4. **不静默降级**：版本 / 签名 / 响应验签失败 fail-closed；`required` 下已认证 v2（非宽限）/ 匿名 v2 → 40125，v1 一律 40112（V3R-05 已修）；仅在 `off`（40129）或 sentV3 + 40112 时 `auto` 可回退 v2 一次；**40126 / 40125 不触发 v2 材料失效，40129 不循环**。
5. **MFA-pending 有界且不信任 claim**：只允许 `state=none` + fresh 5min + 本会话 MFA 未完成；读失败 fail-closed；**不得用 `mfaVerified`（设备信任）替代**；refresh 不续期。
6. **pre-auth 边界**：只有 admin-web / admin-desktop 未登录签 `v3-pre`；miniapp / mobile 未登录保持 sign-free；pre-auth 响应不签；`pk1-` / `sk1-` 按主体严格分派，不嗅探、不互换、不降级。
7. **不夸大安全边界**：请求 / 响应签是完整性，不是加密；字段信封只覆盖少量字段；设备 RSA 不是每请求签名；P-256 不防被完全控制的客户端 / XSS；miniapp / mobile pure-JS 私钥不是 non-extractable；`required` 防降级只对遵守协议且不静默回落的客户端成立；不构成不可否认签名。
8. **无 legacy 包袱（目标，尚未完成）**：不保留 v1 / native / 旧 cookie / 旧回滚模式；新协议不为旧端做第二套分支。**在真正清理并验收前，不得声称「legacy 已删」**。
9. **review 是门槛**：`required` 之前 V3R-01/02/03 必须有修复 + 回归证据（特别是 MFA 后不可信设备、rotate 40127、歧义传输）；全绿单测不能替代这些路径的回归。

## 9. 术语表

| 词                                | 含义                                                                                                                                                                                                        |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **设备 RSA**                      | 客户端生成的 RSA-OAEP 2048 位密钥对；约 30 天设备身份；PoP、包裹 `aesKey`、解字段密文；不是请求签                                                                                                           |
| **PoP**                           | Proof of Possession：设备 RSA 场景是客户端用设备私钥解 challenge nonce（不是 RSA 签名）；P-256 场景是用 P-256 私钥签 challenge 原文（session PoP / pre-auth PoP）                                           |
| **R2-B**                          | 换设备 RSA 的「旧私钥 proof」与丢钥 reset 流程                                                                                                                                                              |
| **OPAQUE**                        | 口令认证协议；登录后得到会话材料；`exportKey` 从客户端 `finishOpaqueLogin()` 得到                                                                                                                           |
| **`sessionKey`**                  | v2 签名根；请求 / 响应签的 HKDF ikm 来源；服务端知道                                                                                                                                                        |
| **`aesKey`**                      | 设备因子；服务端用设备 RSA 公钥包裹下发；HKDF salt；不是业务 AES key                                                                                                                                        |
| **`exportKey`**                   | 客户端加密根；仅客户端持有、服务端不知道；v2 / v3 都不消费；当前业务未接                                                                                                                                    |
| **`kReq` / `kResp`**              | 由 `sessionKey` + `aesKey` 经 HKDF 分域派生的 v2 请求 / 响应签名 key；`kid = e<epoch>`                                                                                                                      |
| **`sk1-` / v3**                   | 每会话 P-256（ES256）公钥 kid 前缀与已登录 v3 请求签名；canonical 含 `sid`；响应签仍 HMAC v2                                                                                                                |
| **`pk1-` / v3-pre**               | 设备级 pre-auth P-256 公钥 kid 前缀与未登录 v3 请求签名（仅 admin/desktop）；canonical 用 `deviceId` 代 `sid`；响应不签                                                                                     |
| **`@walnut/session-key-sdk`**     | **已实现**：每会话 P-256 密钥生命周期 + 登记 / PoP + v3 请求签名 + 清理；不含登录 / 重试 / 响应签                                                                                                           |
| **`SIGN_V3_MODE`**                | v3 / v3-pre 灰度开关 `off                                                                                                                                                                                   | observe | prefer | required`；**默认 `off`**；本轮未切非 off |
| **MFA-pending 宽限**              | `required` 下允许已认证 v2 的唯一例外：`state=none` + fresh ≤5min + 本会话 MFA 未完成 + fail-closed；**不看 `mfaVerified`**；服务端已修（task-107），客户端 helper 已修（task-110）                         |
| **`X-Sign`**                      | 请求签名头：v2 `X-Sign-Version: 2` + `X-Sign: v2.<kid>.<hmac>`；v3 `X-Sign-Version: 3` + `X-Sign: v3.<sk1/pk1-kid>.<sig>`；+ `X-Timestamp` + `X-Nonce`（+ 可选 `X-Sign-Ticket`）                            |
| **`X-Response-Sign`**             | 响应签名头：旧端 `v2.<kid>.<hmac>`（nonce + status + body hash）；accept-v3 新端 `v3.<e-epoch>.<hmac>`（+ METHOD + 归一化 path，仍不绑 query）；`kid` 恒 `e<epoch>`；错误壳 / 匿名 / sign-free 仅 v3（§10） |
| **`X-Sign-Ticket`**               | 一次性 step-up ticket：40119 → 敏感验证 → 约 45s；进请求 canonical；由 Sensitive 守卫原子消费；不是密钥                                                                                                     |
| **`SIGN_TICKET` cookie**          | 旧设备级长期 cookie，目前仍在 v2 浏览器路径生效；属于待清理 legacy，和 `X-Sign-Ticket` 无关                                                                                                                 |
| **字段信封**                      | 少量字段的 RSA-OAEP / AES-GCM 补充机密性；不是全量加密、不是签名                                                                                                                                            |
| **`@walnut/device-identity-sdk`** | 设备身份与设备密钥 SDK：Device ID、设备 RSA、PoP、R2-B；与会话 P-256 分开；**仍是设计，未建包**                                                                                                             |
| **ADR**                           | 架构决策记录；只记录当时决定；现行以本页为准（ADR 0055 已随 Round12 修订为 Accepted · Implementation Progress）                                                                                             |

## 10. Round12 第二批 ①：响应签增强（`resp-v3` / 错误壳 / 设备绑定 / Policy Center）

> 状态（2026-12-21，工作区 WIP，未提交 / 未发布）：**已实现，默认关闭**。服务端 `auth.response-sign.runtime.v3 = 'off'`；四端 `ADMIN_RESPONSE_SIGN_V3_MODE` / `MINIAPP_RESPONSE_SIGN_V3_MODE` / `MOBILE_RESPONSE_SIGN_V3_MODE` = `'off'`。旧端 / 不带 `X-Response-Sign-Version: 3` 的请求**完全沿用 v2**，`resp-v2` 一行未改。完整改动 / 测试读数 / 未验边界见 `verification-artifacts/2026-12-21-round12/reports/response-sign-v3-report.md`。

### 10.1 协商与模式

- 新请求头 **`X-Response-Sign-Version: 3`**（`RequestHeaders.RESPONSE_SIGN_VERSION`，CORS `allowHeader` 自动派生）；只有 accept-v3 才可能收到 v3 信封。
- **服务端策略**（`auth.response-sign.runtime`，Policy Center 安全族、恒 enforce）：`v3: 'off' | 'prefer'`、`errorShell`、`anonymous`、`signFree`、`extraPaths`。只有 `accept-v3 && v3 === 'prefer'` 才走 v3；否则回落 v2 现状（旧服务端忽略 accept 头同语义）。
- **四端模式**（`responseSignAccept`，组合根与 verifier 用同一常量）：`off`（默认；不发 accept、只验 v2）→ `prefer`（发 accept；有 v3 头验 v3 / 无则 v2；错误壳有头就验；匿名 / sign-free 缺头放行）→ `required`（只接受 v3；v2 头 = `version-downgrade`；匿名 / sign-free 白名单缺头 = `missing`）。
- **灰度顺序**：服务端 policy `v3:'prefer'` → 端上 `prefer` → 端上 `required`；回滚反向（先端 `prefer`，再服务端 `off`；`RESPONSE_SIGN_ENABLED=false` 为唯一 env kill switch，不依赖 DB）。
- `prefer` 下中间层剥掉 accept 头会退回 v2（当前安全基线，不是新缺口）；只有 `required` 关闭降级。**不能宣称 `prefer` 已获得 method/path 绑定。**

### 10.2 `resp-v3` 协议（HMAC，仍不是非对称响应签）

- 信封：`X-Response-Sign: v3.<e-epoch>.<hmacHex>`；`kid = e<epoch>`（12h；**不是 `sk1-` / `pk1-`**）；`kResp` 派生公式不变。
- raw（UTF-8 字节，全部长度前缀，末尾 LF）：

```text
resp-v3
<utf8len>:<METHOD>
<utf8len>:<path>
<utf8len>:<nonce>
<utf8len>:<status>
<utf8len>:<bodySha256Hex>
```

- `METHOD` 大写；`path` = 业务路径（剥 `/w/v1`）经共享 `normalizeResponseSignPath`（去 query / 尾斜杠 / 小写；**不做 URL 解码**）；`nonce` = 本次请求 `X-Nonce` 原值；`status` = 发送点 status；body hash 仍取**最终 wire 文本**（字段加密之后）。
- 不绑 query（本轮范围；残余风险：同一路径不同 query 的响应可互换，后续可在 r4 加 `queryHash`）。
- 纯函数 / 向量只有一份：`@walnut/contract/response-sign` 的 `buildResponseSignRawV3`；server / request 复用；contract / server / request 三处固定向量逐字节对拍。
- `v2` 信封 / raw / 白名单 / 客户端旧行为**全部不变**；v3 请求也可拿 v2 响应（accept 未开 / 服务端 `v3:'off'` / 端 `off`）。
- 客户端 `version-downgrade`（required 收到 v2）、`unexpected-version`（off 收到 v3）、`malformed`、`kid-mismatch`、`bad-signature` 等一律 fail-closed 40099 `kind='response-signature'`；不 refresh / 不重签 / 不清态 / 不重试。

### 10.3 错误壳签（R2）

- **只签**：`accept-v3` + 已验证上下文（`req.walnutSignV2`；Sign 守卫通过后写入）+ `policy.errorShell` + **安全 4xxxx 壳**：
  `code` 为整数 40000–49999、`data === null`、`msg` 为 string、**无 `_devMsg` / `stack` / `trace`**、HTTP 200。只签成功响应的扩展路径同理不改变 body / status。
- **不签**：5xxxx、非安全壳（`data!==null` / 带 `_devMsg` 等）、非 2xx、签名前守卫失败（无上下文；40112 / 40113 / 40125–40129 仍原样）、`@FreeResponse`、匿名 / sign-free 错误壳。
- **开发态 `_devMsg`**：`NODE_ENV=development` 时统一异常壳带 `_devMsg` → 安全闸跳过（即使 `errorShell=true`）；生产 / stage 无 `_devMsg` 才签。真实 API 集成测试（development）验证的是「带 `_devMsg` 不签」，安全壳签 v3 由 server 拦截器单测 + request transport 测试覆盖。
- **客户端**：错误壳**缺头不校验**（原 40112 重签 / 40119 step-up / 40102 refresh 等流程不变）；**带头必须验**（任何 version），验不过 → 40099，且发生在 `resolveCodePolicy` / replay / stale 守卫**之前**，不给篡改的 40112 / 40119 / 40102 触发恢复的机会；telemetry 记 `response-sign` `scope:'error'`（已验 `verified` / 失败 `failed`）。
- **残余风险**：错误壳是 best-effort（缺头放行）；主动中间人可剥离错误签、把服务端错误替换成任意**未签名**错误（但仍无法伪造成功响应）。错误壳签名只提升「带签错误」的完整性，不认证错误来源。

### 10.4 设备绑定响应签（R4：匿名 / sign-free）

- 新增 key 域 **`kRespDevice(epoch) = HKDF-SHA256(ikm=SHA256(UTF8(aesKey)), salt=UTF8(aesKey), info="walnut-reqsign-v2:anon:resp:"+epoch, 32)`**（与 anon kReq 镜像、与 kResp 域分离）；仍 `kid=e<epoch>`、仍 `resp-v3`。
- **匿名白名单**（`RESPONSE_SIGN_ANONYMOUS_WHITELIST`，仅成功响应）：`POST /auth/opaque/login/start|finish`、`POST /auth/opaque/user/login/start|finish`、`POST /auth/otp/verify`、`POST /auth/qr/exchange`、`POST /auth/opaque/user/password/forget/start|finish`。服务端来源：v2 **single-factor** 上下文（`walnutSignV2.factor='single-factor'` + aesKey + nonce）或 **v3-pre** 上下文（`walnutSignV3Pre` + aesKey 缓存）。需 `policy.anonymous`。
- **sign-free 白名单**（`RESPONSE_SIGN_SIGN_FREE_WHITELIST`，仅成功响应）：`POST /auth/refresh`、`POST /auth/signout`。Sign 守卫不运行 → interceptor 自行解析设备：`resolveSignDeviceSource`（浏览器只认签名 cookie；native 已绑定 AT 时 header 一致）优先，AT-less 的 refresh / signout 回落 `getWalnutAdminDeviceId`（与端点自身 `@WalnutAdminDecoratorDeviceId()` 同源；浏览器仍只认签名 cookie、原生端 `x-device-id`）→ `cacheSignService.getAesKeyCache(deviceId)` + 请求 `X-Nonce`；缺任一不签。需 `policy.signFree`。`@FreeResponse` 永不签。
- **请求层补 `X-Nonce`**：`responseSignAccept !== 'off'` 的请求若尚无 `X-Nonce`，在签名前补 32hex（已签名请求由 signer 覆盖为签名 nonce；sign-free 请求保留）；accept 头在签名之后补（不在 v2/v3 canonical）。
- **客户端密钥选择**：`requestSignFactor`（`dual-factor` / `single-factor` / `session-key` / `none`，由已发头推导：v3 `sk1-` → session-key；v3 `pk1-` → single-factor；v2 信封按有无 `Authorization` 判 dual/single）；sign-free 路径**始终** `kRespDevice`（admin 的 refresh / signout 可能仍带 `X-Sign`，服务端 SignFree 不读它）；匿名路径 single/none → `kRespDevice`，已登录 dual/session → `kResp`；非设备路径仍 kResp。
- **缺头**：共享白名单的 v2/v3 已签名请求照旧 fail-closed；匿名 / sign-free 设备白名单只在 `required` 模式缺头 fail-closed，`prefer` 只 verify-if-present（服务端先上、客户端后上不破登录 / 刷新）。
- **边界**：`kRespDevice` 是**设备级**（同设备不同用户不区分）；不替代请求签（sign-free 请求本身仍未认证）；不是加密；不防被控端 / 被攻陷服务端；TTL / 轮换跟随 `aesKey`（reset 换钥即失效，客户端 fail-closed）。

### 10.5 Policy Center 配置面（`auth.response-sign.runtime`）

- 目录版本 `1.4.0`；`group: security`、`BOUNDED_TUNABLE`、**enforce-only**、`editable: true`；数组字段新增 `itemPattern`（`extraPaths` 受控路径校验）。
- 默认值 = `failClosedValue` = baseline：`{ v3:'off', errorShell:false, anonymous:false, signFree:false, extraPaths:[] }`。读失败 / `source=read-failed|invalid` / 非法值 / 缺字段 / 超限 → baseline（**全关**，不阻断响应）。
- `extraPaths`：最多 20 条、严格小写绝对路径（无 `..` / `//` / 通配 / query / 尾斜杠）、`/a` 或 `/a/...` 前缀匹配；**只追加，不删共享 `RESPONSE_SIGN_WHITELIST`**（编译期下界）；仅 accept-v3 的 dual-factor / session-key 成功响应用 `policy-extra:<path>`；`RESPONSE_SIGN_EXTRA_PATHS` env 保留一个版本（旧行为 / 回滚，`rule=extra:<path>`；对所有已签请求生效，含旧端）。
- 读路径：`ResponseSignPolicyService`（interceptor 内部单例）注入 `@Optional()` `PolicyCenterService`；**仅 accept-v3 才读**（旧端零额外 DB 读）；15s 内存 TTL + 单飞；读失败 warn 一次（不落策略原值 / 密钥）；不接 `AUTH_POLICY_RUNTIME_KEYS` preview 门面。策略变更 ≤15s 生效；更新走既有 `PATCH /system/policy-center/app-settings`（schema + CAS + revision + 审计 + step-up）。
- 总 kill switch 仍是 env `RESPONSE_SIGN_ENABLED`（bootstrap，不依赖 DB）。

### 10.6 指标 / 观测 / 测试口径

- `walnut_auth_sign_responses_total{result}` 仍只有 `signed` / `skipped` / `error` 三值（**不新增标签**）：v3 成功 / 错误壳签成功 / R4 成功都计 `signed`；不签计 `skipped`；派生或写头失败计 `error`（发送点失败不阻断业务）。
- 日志只打 `method + path digest` / `version` / `kind`（`success` / `error-shell`）/ `kid` / `ruleId`（`shared` 规则 id / `extra:<path>` / `policy-extra:<path>` / `device:anonymous` / `device:sign-free`）/ `bytes`；不落 body / key / 签名。
- 服务端单测：`response-sign.interceptor.spec.ts`（49，含 v3 / 错误壳 / R4）、`response-sign.policy.spec.ts`（12）；真实 HTTP：`response-sign.api-spec.ts`（10，v3 成功 / sign-free refresh / dev `_devMsg` 安全闸 + 旧 v2 用例全保留）。请求层：`response-sign.test.ts`（43）、`response-sign-v3.transport.test.ts`（11）；四端响应签定向测试均已补 v3 / 设备 key 用例。
- **未验**：无真实浏览器 / Desktop / miniapp 真 DevTools / mobile 真 AVD 的 v3 响应签 E2E；R4 匿名 single-factor 仅单测（真实登录全链依赖登录 payload / 验证码，未在 API spec 走 20000 成功）；R4 暂无 v3-pre 真实 HTTP 成功用例（单测覆盖）；无真实中间人剥离错误签的联调；错误壳「安全壳签 v3」无 production/ stage 真实 HTTP 用例（集成环境为 development，`_devMsg` 安全闸只验证跳过路径）。`RESPONSE_SIGN_EXTRA_PATHS` 与 policy `extraPaths` 的并集仅单测。
