---
docType: architecture
owner: auth
---

# 签名与加密体系

<!-- round12-final: 按 f73cfe67 复核：server legacy 已删、device SDK 已三端收编、sign-sdk 已拆 /protocol /request /response、响应签 v3 默认 off。 -->

> **定位**：签名、加密、非对称密钥、请求签名、响应签名、设备密钥与一次性 ticket 的**现行结构与不变量**。
> **读者**：改客户端 / 服务端 / 认证 / 测试的人与评审。
> **权威边界**：协议常量与实现以代码为准；决策理由看 ADR 0054–0057；某个时点的验证读数看 [V3 / pre-auth 交付与验证快照](/content/reports/round12-v3-validation)。

## 1. 一页速览

这套体系由六类材料组成：**设备 RSA**、**`sessionKey`**、**`aesKey`**、**`exportKey`**、**会话 P-256（`sk1-`）**、**pre-auth P-256（`pk1-`）**；请求签名有 v2 / v3 / v3-pre 三条路径，响应签名有 v2 / `resp-v3` 两种信封，另有一个一次性 step-up ticket 与少量字段信封。

### 1.1 密钥根与材料

| 名称                         | 谁生成 / 持有                                                                  | 生命周期                                  | 用途                                                            |
| ---------------------------- | ------------------------------------------------------------------------------ | ----------------------------------------- | --------------------------------------------------------------- |
| **设备 RSA**                 | 客户端生成，私钥留本地，公钥经 PoP 登记到服务端                                | 设备级；约 30 天；R2-B 换钥 / reset       | PoP、RSA-OAEP 包裹 `aesKey`、解少量字段密文；**不用于请求签名** |
| **`sessionKey`**             | 登录时产生；客户端与服务端都知道（服务端存 hash）                              | 会话级；refresh / MFA 不重发              | v2 签名根：HKDF 派生 `kReq` / `kResp`                           |
| **`aesKey`**                 | 服务端用设备 RSA 公钥包裹下发；客户端设备私钥解出                              | 设备因子；换钥 / reset 清掉；客户端仅内存 | v2 的 HKDF salt；**不是业务数据加密 key**                       |
| **`exportKey`**              | 仅客户端：OPAQUE 来自 `finishOpaqueLogin().exportKey`；其他登录方式本地 CSPRNG | 客户端加密根                              | 预留本地加密 / vault；**不参与签名**，服务端不知道              |
| **会话 P-256（`sk1-`）**     | 登录后客户端生成；私钥只在客户端；服务端只存 SPKI                              | 每 `sid` 一把；`rotate` 旧钥有 120s 宽限  | **v3 已登录请求签名**（ES256）                                  |
| **pre-auth P-256（`pk1-`）** | admin-web / admin-desktop 客户端生成；设备级                                   | 30 天；R2-B reset / 换 RSA 钥时清除       | **v3-pre 未登录请求签名**（ES256）                              |

> `sessionKey`、`aesKey`、`exportKey`、`sk1-`、`pk1-` **不能混用**：前两者只服务 v2 签 / 验；`exportKey` 是客户端加密根；`sk1-` 是每会话非对称签名根；`pk1-` 是设备级未登录签名根。设备 RSA 是加密 / 解密密钥，不是签名密钥。
> 安全边界要诚实：WebCrypto `non-extractable` 不等于硬件 Keystore；小程序 / 手机的 pure-JS P-256 私钥在 JS 内存可导出，只能靠加密封存槽做 best-effort；被完全控制的客户端 / XSS 不在防护范围。

### 1.2 三条请求签路径

| 路径       | 信封                                              | 签名 / 主体                                  | canonical 要点                                                                                     | 开关 / 典型失败码                                                         |
| ---------- | ------------------------------------------------- | -------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| **v2**     | `X-Sign-Version: 2`；`X-Sign: v2.<kid>.<hmac>`    | HMAC-SHA256；`kReq`（双因子 / 匿名）         | method / path / query / content-type / wire body SHA-256 / timestamp / nonce / kid / ticketId / UA | 生产默认；**唯一回退版本**；40112 无效 / 重放；40113 越窗                 |
| **v3**     | `X-Sign-Version: 3`；`X-Sign: v3.<sk1-kid>.<sig>` | ES256；每 `sid` 私钥；`sid` 由服务端从 AT 取 | v2 的 10 字段 + `sid`（共 11，顺序固定）                                                           | `SIGN_V3_MODE=off` 默认 → 40129；40126 签名 / 信封错；40125 无 key        |
| **v3-pre** | `X-Sign-Version: 3`；`X-Sign: v3.<pk1-kid>.<sig>` | ES256；每设备 `pk1-` 私钥                    | 首行 `v3-pre`；11 字段，用 `deviceId` 代 `sid`                                                     | 仅 admin-web / admin-desktop 未登录；40129 / 40125 `preauth_key_required` |

- **v2 密钥派生**：`kReq` / `kResp` 由 `sessionKey` 与 `aesKey` 经 HKDF 按 `req:<epoch>` / `resp:<epoch>` 分域；`kid = e<epoch>`。
- **v3 登记**：登录（含 MFA）完成后 `challenge → PoP → register`；每 `sid` 一把；`refresh` 不换 key；`rotate` 有旧钥宽限；丢钥走重新登录。
- **v3-pre 登记**：复用设备 RSA 的 `challenge` / `initial`，可选 `preAuthKey` + P-256 PoP（同一 challenge、锁、先验后写）；不新增端点。
- **开关**：`SIGN_V3_MODE=off|observe|prefer|required`，默认 `off`。`off` 下 v3 / v3-pre 请求 → 40129；`required` 下无 key 的已登录请求 → 40125（MFA-pending 有界宽限除外）；匿名 v2 → 40125 `preauth_key_required`。
- **版本分派（最终收尾）**：`X-Sign-Version` 只接受 `2` / `3`；缺失或 `1` / `4` / `02` 等未知值 → 40112。v1 验签、`SIGN_V2_MODE` 双读 / 回滚档位、旧 `SIGN_TICKET` cookie、旧头 `X-Sign-Mode` / `X-Sign-Key-Id`、`deriveApiSignKey` 已从 server 与 contract 删除；**没有任何 env 能恢复 v1**，v2 是唯一回退版本。
- **SignGuard 拆分**：v2 验签、v3（已登录）与 v3-pre（未登录）分派到各自 verifier；`SIGN_V3_MODE` 只读 `app.signV3`（不再与 v2 模式联动）；`X-Sign-Ticket` 一次性头保留。
- **MFA-pending 宽限**：只允许 `state=none` + 会话 fresh ≤ 5 分钟 + 本会话 MFA 未完成 + 读取不失败；**不看 AT 的 `mfaVerified`**（它是设备信任，不是本会话 MFA 状态）。
- **不静默降级**：服务端按版本头显式分派，不「v3 失败试 v2」；只有 `off`（40129）或 sentV3 + 40112 时 `auto` 客户端可回退 v2 一次。

### 1.3 响应签名

- **v2 信封**：`X-Response-Sign: v2.<kid>.<hmac>`；`kResp` 与 `kReq` 同根、不同 HKDF 域；原文绑定 request nonce + status + 响应体 hash，**不含 method / path**；白名单约束签发范围。
- **`resp-v3`**：客户端带 `X-Response-Sign-Version: 3` 且服务端 `auth.response-sign.runtime.v3 = 'prefer'` 时签发 `X-Response-Sign: v3.<e-epoch>.<hmac>`；原文额外绑定 **METHOD + 归一化业务 path**（仍不绑 query）；`kid` 恒 `e<epoch>`，不是 `sk1-`。
- **模式**：服务端 `auth.response-sign.runtime` 默认 `v3: 'off'`；四端 `responseSignAccept` = `off` / `prefer` / `required`，默认 `off`。旧端 / 不带 accept 头 → 完全沿用 v2；`required` 下收到 v2 → 拒绝（version-downgrade）。
- **错误壳签**：仅 accept-v3 + 已验证上下文 + `policy.errorShell` + 安全 4xxxx 壳（`data === null`、无 `_devMsg` / stack / trace）才签；缺头不校验（恢复流程不变），带头必须验，验不过 fail-closed 40099。
- **设备绑定签**：匿名 / sign-free 白名单用 `kRespDevice`（由 `aesKey` 派生，设备级）；`prefer` 下 verify-if-present，`required` 下白名单缺头 fail-closed。
- **校验失败**：`version-downgrade` / `unexpected-version` / `malformed` / `kid-mismatch` / `bad-signature` 一律 40099 `kind='response-signature'`；不 refresh、不重签、不清态、不重试。

### 1.4 ticket、字段信封与本地存储

- **一次性 step-up ticket**：`40119` → 敏感验证（TOTP / email / SMS 等）→ 约 45s 的 `st_…`；绑定 user / device / sid / action / resource / body；重放时 `X-Sign-Ticket` 进入 canonical，由 Sensitive 守卫原子消费。**它是授权凭证，不是密钥**。旧设备级 `SIGN_TICKET` cookie 已删除；`X-Sign-Ticket` 是唯一 ticket 头。
- **字段信封**：只覆盖少量字段，不是全量加密、不是签名、不是端到端加密。请求字段用服务端 RSA 公钥 + 每次随机 AES-GCM key；响应字段（`aesKey`、`/auth/keys`、`/shared/ali/sts` 等）用客户端设备 RSA 公钥。
- **本地存储**：`storage-sdk` 的加密记录 / 平台安全存储属于客户端持久化层，与服务端签名链无关。
- **CAP / Risk / 权限**：独立闸门，不是密码原语；CAP / Risk 结果目前不进入密码学 ticket 绑定。

## 2. 现行关系图

```mermaid
flowchart LR
  LOGIN["登录：OPAQUE / OTP / 二维码 等"] -->|"客户端 + 服务端"| SK["sessionKey<br/>v2 签名根"]
  LOGIN -->|"仅客户端"| EK["exportKey<br/>客户端加密根"]
  LOGIN -->|"客户端生成，每 sid 一把"| SK1["sk1- 会话 P-256<br/>v3 已登录签名"]
  DEV["设备 RSA<br/>30 天设备身份"] -->|"PoP 登记公钥"| PUB["服务端：设备公钥"]
  PUB -->|"RSA-OAEP 包裹"| AES["aesKey<br/>设备因子"]
  DEV -->|"设备私钥解出"| AES
  DEV -.->|"可选 preAuthKey + PoP"| PK1["pk1- 设备 P-256<br/>v3-pre 未登录签名"]
  SK -->|"HKDF ikm"| KREQ["kReq"]
  AES -->|"HKDF salt"| KREQ
  SK -->|"HKDF ikm"| KRESP["kResp"]
  AES -->|"HKDF salt"| KRESP
  KREQ --> XS["X-Sign v2<br/>生产默认 / 唯一回退"]
  SK1 --> XV3["X-Sign v3<br/>已登录"]
  PK1 --> XV3P["X-Sign v3-pre<br/>admin/desktop 未登录"]
  KRESP --> XRS["X-Response-Sign v2 / resp-v3<br/>HMAC"]
  TICKET["X-Sign-Ticket<br/>一次性 45s"] -->|"ticketId 进入 canonical"| XS
  TICKET -->|"ticketId 进入 canonical"| XV3
  DEV -->|"设备私钥解字段密文"| FIELD["少量响应字段密文"]
  SRV["服务端 RSA 公钥 + 随机 AES-GCM key"] --> REQENC["少量请求字段信封"]
  EK -.->|"不参与任何签名"| FUTURE["客户端加密 / vault"]
```

**读图要点**

- v2 请求签与响应签共用 `sessionKey` + `aesKey`，靠 HKDF `info` 分域；v3 / v3-pre 是独立的非对称签名根，不改变 v2 派生。
- 设备 RSA 通过 `aesKey` 间接支撑 v2 签 / 验，也为 pre-auth 登记提供 PoP；`pk1-` 是独立 P-256。
- `sk1-` 每会话、`pk1-` 设备级；都是客户端私钥、服务端只存公钥；不派生自 `exportKey` / `sessionKey`。
- `exportKey` 与任何签名路径无数据流关系，服务端不知道它。
- `resp-v3` 仍是 HMAC（`kResp` / `kRespDevice`），不是非对称响应签。
- ticket 进入 v2 / v3 canonical，但不参与密钥派生；字段信封与本地存储各自独立。

## 3. 请求流程（简化）

```mermaid
sequenceDiagram
  participant C as 客户端
  participant S as 服务端
  participant G as Sensitive 守卫

  C->>C: 取或生成设备 RSA；私钥只留本地
  C->>S: challenge（公钥 + 可选 preAuthKey）
  S-->>C: challenge + challengeId
  C->>S: initial（PoP；换钥附旧钥 proof）
  S-->>C: 登记设备公钥（约 30 天）
  C->>S: 登录（OPAQUE / OTP / 二维码 等）
  S-->>C: AT / RT + sessionKey
  C->>S: /security/sign/aes-key
  S-->>C: 设备 RSA 公钥加密的 aesKey
  C->>C: 设备私钥解出 aesKey（仅内存）
  C->>S: 已登录业务请求（v2；非 off 且已登记时用 v3 / sk1-）
  S->>S: 版本分派 / 时间窗 / kid / nonce / 重建 canonical / HMAC 或 ECDSA
  S-->>C: 40119 meta{challengeId, level, operationType, …}
  C->>S: /security/sensitive/verify → 取 st_ ticket
  C->>S: 重放同一请求 + X-Sign-Ticket（ticketId 进 canonical）
  S->>G: 原子消费 ticket，核对 user/device/sid/action/resource/bodyHash
  G-->>S: 通过 → 业务与权限链
  S-->>C: 业务响应 + X-Response-Sign + Cache-Control: no-store
  C->>C: 原始响应文本验签；失败 fail-closed 40099
```

## 4. 不变量

1. **一个 key 一个用途**：`sessionKey`、`aesKey`、`exportKey`、设备 RSA、`sk1-`、`pk1-` 不得互相当替身；HKDF 必须分域。
2. **共享协议只有一份**：header 名 / 版本 / 错误码 / 响应白名单在 `@walnut/contract`；签名协议在 `@walnut/sign-sdk` 的 `/protocol`、`/request`、`/response` 子路径；不要新增第二份 canonical。
3. **依赖单向**：编排层 → 签名协议 / 会话密钥域 → 原语层；原语不 import 业务；会话密钥域不 import request / auth 状态。
4. **不静默降级**：版本 / 签名 / 响应验签失败 fail-closed；缺版本 / 未知版本 → 40112（v1 已删）；`required` 下已认证 v2（非宽限）/ 匿名 v2 → 40125；只有 `off` 或 sentV3 + 40112 时 `auto` 可回退 v2 一次。
5. **MFA-pending 有界且不信任 claim**：只允许 `state=none` + fresh 5 分钟 + 本会话 MFA 未完成；读失败 fail-closed；不得用 `mfaVerified` 代替；refresh 不续期。
6. **pre-auth 边界**：只有 admin-web / admin-desktop 未登录签 `v3-pre`；miniapp / mobile 未登录保持 sign-free；pre-auth 响应不签；`pk1-` / `sk1-` 按主体严格分派。
7. **不夸大安全边界**：请求 / 响应签是完整性，不是加密；字段信封只覆盖少量字段；设备 RSA 不是每请求签名；P-256 不防被完全控制的客户端 / XSS；不构成不可否认签名。

## 5. 反模式

- 把 `exportKey` 当签名 key，或拿它派生 `sk1-` / `pk1-` 私钥。
- 把设备 RSA 当「每请求签名」；它只做 PoP 与密钥 / 字段包裹。
- 用 `sk1-` 签未登录请求、用 `pk1-` 签已登录请求（前缀与主体不匹配 → 40126）。
- 把 `X-Sign-Ticket` 当密钥；`SIGN_TICKET` cookie 已删除，不要再按它设计客户端。
- 把响应签名当加密，或把字段信封当全量端到端加密。
- 在 `@walnut/sign-sdk` 里放密钥存储、登录状态、HTTP 重试或响应白名单策略。
- 客户端和服务端各写一份 canonical / HKDF info / 白名单，靠注释保持一致。
- 用 AT 的 `mfaVerified` 判断「本会话 MFA 是否完成」。

## 6. 代码在哪看

| 关注点                                                      | 位置                                                                                                                                                                                                   |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 共享契约 / 错误码 / 白名单                                  | `packages/platform-any/contract`                                                                                                                                                                       |
| 签名协议（v2 / v3 / v3-pre / 响应）                         | `packages/platform-any/sdk/sign`：`/protocol`（v2 canonical 委托 utils + v3 / v3-pre / PoP / nonce / UA）、`/request`（v2 请求签）、`/response`（kResp / kRespDevice / resp-v2 / resp-v3 / HMAC 比对） |
| 会话 P-256 生命周期                                         | `packages/platform-any/sdk/session-key`（三套端已接；v3 / v3-pre 默认 `off`）                                                                                                                          |
| 设备身份 / 设备 RSA / PoP                                   | `packages/platform-any/sdk/device`（已三端收编；旧 PoP / v1 解包 / RSA 生命周期副本已删）                                                                                                              |
| 密码学原语（AES / RSA / P-256 / HMAC / HKDF / `exportKey`） | `packages/platform-any/sdk/crypto`（sign-sdk 的原语与 `exportKey` helper 已迁到这里）                                                                                                                  |
| 请求编排 / 重试 / step-up / 响应验签                        | `packages/business/request`；错误码 UI 表现策略在 `packages/business/error-presentation`（90 码 BASE + 三端 override + 变体 + 会话终态；三端已接，见 [错误码总览](/content/errors/)）                  |
| 服务端守卫与验签                                            | `apps/server/libs/guards/src/guards`、`apps/server/libs/auth/src/modules/session-key`                                                                                                                  |
| 后端说明                                                    | [设备与请求安全](/content/backend/permissions/request-security)、[安全与 guard 链](/content/backend/modules/security)                                                                                  |
| 登录协议 / `exportKey` 来源                                 | [OPAQUE 认证](/content/shared/opaque)                                                                                                                                                                  |

> **最终收尾现状**：v1 验签、`SIGN_V2_MODE` 双读 / 回滚档位、旧 `SIGN_TICKET` cookie、旧头 `X-Sign-Mode` / `X-Sign-Key-Id`、`deriveApiSignKey` 已从 server / contract 删除；`SIGN_V2_MODE` / `SIGN_V2_REQUIRED_PATHS` / `SIGN_V2_SHADOW_SAMPLE_RATE` 已从 env 注册表移除。设备身份由 `@walnut/device-identity-sdk` 拥有，admin / desktop、miniapp、mobile 已切换并删除旧副本。签名协议已收口到 `@walnut/sign-sdk` 的 `/protocol`、`/request`、`/response`；原语与 `exportKey` helper 归 `@walnut/crypto-sdk`。`v3` / `v3-pre` 与 `resp-v3` 均已落盘，默认 `off`；`v2` 仍是生产默认与唯一回退版本。用户侧错误码表现由 `@walnut/error-presentation` 三端接入（40117 / 40118 / 40102 / 40119 / 40114–15 / 40606–07 的 UI 落点见 [错误码总览](/content/errors/)）；影像覆盖与未采集清单见 [错误码影像归档](/content/errors/evidence#gaps)。见 [V3 / pre-auth 交付与验证快照](/content/reports/round12-v3-validation) 与 [ADR 0055](/content/adr/0055-session-p256-v3-request-signing)。

## 7. 未验 / 边界

- 本页描述协议结构与不变量；**某个时点的验证读数、未验清单、review 修复状态**只写在 [V3 / pre-auth 交付与验证快照](/content/reports/round12-v3-validation)（写 as-of）与 `verification-artifacts/`（gitignored）。
- 真运行端 v3 全链路已在 Web 三模式 / Desktop 真壳 / miniapp 真 DevTools / mobile 真 AVD 复跑（读数见 `round12-final-report.md`，ignored）；`resp-v3` 端到端、`required` 灰度与真机未验；不要把单测 / API spec 当作真机证据。
- 决策理由：[ADR 0054](/content/adr/0054-request-signing-hardening-v2-and-device-proof)、[0055](/content/adr/0055-session-p256-v3-request-signing)、[0056](/content/adr/0056-device-identity-sdk)、[0057](/content/adr/0057-realm-permission-convergence)。

## 相关

[OPAQUE 认证](/content/shared/opaque) ｜ [Cap.js 简易人机验证](/content/shared/capjs) ｜ [设备追踪](/content/shared/device) ｜ [流程总览](/content/flows/) ｜ [错误码总览](/content/errors/)
