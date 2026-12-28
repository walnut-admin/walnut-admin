---
docType: architecture
owner: auth
---

# 签名与加密体系

> **定位**：签名、加密、非对称密钥、请求签名、响应签名、设备密钥与一次性 ticket 的**现行结构与不变量**。
> **读者**：改客户端 / 服务端 / 认证 / 测试的人与评审。
> **权威边界**：协议常量与实现以代码为准；决策理由看 ADR 0054–0057、0059–0061；某个时点的验证读数看 [V3 / pre-auth 交付与验证快照](/content/reports/round12-v3-validation)。

## 1. 一页速览

这套体系由六类材料组成：**设备 RSA**、**`sessionKey`**、**`aesKey`**、**`exportKey`**、**会话 P-256（`sk1-`）**、**pre-auth P-256（`pk1-`）**。**请求签名只有 v3（已登录）与 v3-pre（未登录 / MFA-pending 的 admin·desktop）两种路径；响应签名只有 `resp-v3` 一种信封**；另有一个一次性 step-up ticket 与少量字段信封。

### 1.1 密钥根与材料

| 名称                         | 谁生成 / 持有                                                                  | 生命周期                                  | 用途                                                                         |
| ---------------------------- | ------------------------------------------------------------------------------ | ----------------------------------------- | ---------------------------------------------------------------------------- |
| **设备 RSA**                 | 客户端生成，私钥留本地，公钥经 PoP 登记到服务端                                | 设备级；约 30 天；R2-B 换钥 / reset       | PoP、RSA-OAEP 包裹 `aesKey`、解少量字段密文；**不用于请求签名**              |
| **`sessionKey`**             | 登录时产生；客户端与服务端都知道（服务端存 hash）                              | 会话级；refresh / MFA 不重发              | **仅响应签**：`kResp` 的 HKDF ikm；不参与请求签名                            |
| **`aesKey`**                 | 服务端用设备 RSA 公钥包裹下发；客户端设备私钥解出                              | 设备因子；换钥 / reset 清掉；客户端仅内存 | **仅响应签**：`kResp` 的 HKDF salt、`kRespDevice` 的派生根；不是业务加密 key |
| **`exportKey`**              | 仅客户端：OPAQUE 来自 `finishOpaqueLogin().exportKey`；其他登录方式本地 CSPRNG | 客户端加密根                              | 预留本地加密 / vault；**不参与签名**，服务端不知道                           |
| **会话 P-256（`sk1-`）**     | 登录（含 MFA）完成后客户端生成；私钥只在客户端；服务端只存 SPKI                | 每 `sid` 一把；`rotate` 旧钥有 120s 宽限  | **v3 已登录请求签名**（ES256）                                               |
| **pre-auth P-256（`pk1-`）** | admin-web / admin-desktop 客户端生成；设备级                                   | 30 天；R2-B reset / 换 RSA 钥时清除       | **v3-pre 签名根**：未登录请求与 MFA-pending 已认证请求（ES256）              |

> **不混用**：`sessionKey` / `aesKey` 只服务响应签的 `kResp` / `kRespDevice`（HKDF 域字符串里的 `v2` 是既有域名字，不代表协议版本）；`exportKey` 是客户端加密根；`sk1-` 是每会话请求签名根；`pk1-` 是设备级 pre-auth 请求签名根。设备 RSA 是加密 / 解密密钥，不是签名密钥。
> **安全边界要诚实**：WebCrypto `non-extractable` 不等于硬件 Keystore；小程序 / 手机的 pure-JS P-256 私钥在 JS 内存可导出，只能靠加密封存槽做 best-effort；被完全控制的客户端 / XSS 不在防护范围。

### 1.2 两条请求签路径

| 路径       | 信封                                              | 签名 / 主体                                  | canonical 要点                                                                                               | 典型失败码                                                                                                      |
| ---------- | ------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| **v3**     | `X-Sign-Version: 3`；`X-Sign: v3.<sk1-kid>.<sig>` | ES256；每 `sid` 私钥；`sid` 由服务端从 AT 取 | 11 字段：method / path / query / contentType / bodySha256Hex / timestamp / nonce / kid / sid / ticketId / ua | 40112 版本缺失或非 `3`；40113 越窗；40125 无 key；40126 签名 / 信封错；40127 key 终止；40128 challenge / PoP 错 |
| **v3-pre** | `X-Sign-Version: 3`；`X-Sign: v3.<pk1-kid>.<sig>` | ES256；每设备 `pk1-` 私钥                    | 首行 `v3-pre`；11 字段同 v3，用 `deviceId` 代 `sid`                                                          | 40112 / 40113；40125 `preauth_key_required`；40126 `preauth_envelope_invalid`；40128                            |

- **版本门**：`X-Sign-Version` 只接受 `3`；缺失、`2`、`1`、`4`、`02`、`v2` 等 → **40112**（先判版本，不消费 nonce）。没有 v2 / v1 请求验签、没有任何模式或回退开关；客户端不发送 v2 请求头。
- **v3 登记**：登录（含 MFA）完成后 `GET status → challenge → PoP → register`；每 `sid` 一把；`refresh` 不换 key；`rotate` 旧钥有 120s `retiring` 宽限；丢钥重新登记或重登。`challenge` / `register` / `status` 为 **SignFree + MFAFree**（仍要求 AT、设备绑定；`challenge` / `register` 受 fresh-login 5 分钟与已启用 MFA 时的 verified cache 约束）；`rotate` / `revoke` 走正常签名链。
- **v3-pre 登记**：复用 `/security/sign/{challenge,initial}` 的可选 `preAuthKey` + P-256 PoP（同一 challenge、锁、先验后写）；不新增端点。
- **MFA-pending**：AT 已发、MFA 未完成且尚无 `sk1-` 时，服务端按状态判定是否允许已认证请求用 `pk1-` 的 v3-pre —— `sessionKeys.state === 'none'` + `now - createdAt ≤ 5min` + 已启用 MFA 且本会话 MFA verified cache 未命中 + 非 native 载体；active / revoked / 超窗 / 缺会话 / cache 命中 / cache 读失败 → **40126**（`meta.pending` 给受控原因）。**不看 AT `mfaVerified`**（设备信任）；普通已认证请求只认 v3。
- **MFA 端点 SignFree**：`/auth/mfa/*` 与 `/system/user/mfa/totp/*` 类级 `SignFree`，仍强制 AT + MFA / Lock 守卫；native 没有 `pk1-`，MFA 收尾可完成。admin 的 reauth 端点仍要求签名，走 pending v3-pre。
- **40129 reserved**：`UNAUTHORIZED_SIGN_VERSION_UNSUPPORTED` 枚举保留为保留位，服务端没有 emit 路径、客户端没有 v2 回退；`@walnut/request` 把它归 `business`（不重放、不清态）。
- **`signVersions` 固定**：`GET /auth/session-key/status` 的 `signVersions` 恒为 `{ accepted: [3], recommended: 3, required: true }`，没有 `mode` 字段；`registration.reason` 可为 `fresh_login_ok` / `already_registered` / `register_not_fresh` / `key_state_revoked` / `mfa_pending`。
- **SignGuard 分派**：策略门 → 版本门 → v3（已认证）/ v3-pre（未登录、MFA-pending）→ observer；`X-Sign-Ticket` 一次性头保留并进入 canonical。
- **不静默降级**：服务端只认 v3 / v3-pre，不「失败后试 v2」；客户端没有版本偏好、没有 fallback 预算。
- **同步请求策略**：管理端 refresh 等 SignFree 请求不再发送 `sk1-` 签名头；这只影响同步请求的附加头策略，不改变会话认证、响应签或错误恢复。

### 1.3 响应签名

- **唯一信封 `resp-v3`**：`X-Response-Sign: v3.<e-epoch>.<64hex>`；raw 绑定 **METHOD + 归一化业务 path + request nonce + status + 响应体 SHA-256**（不绑 query）；`kid` 恒 `e<epoch>`，不是 `sk1-`。没有 v2 响应信封、v2 raw 或版本协商。
- **客户端发送**：`X-Response-Sign-Version: 3` 由客户端发送；`X-Nonce` 缺失时补发。不新增请求头、不保留旧客户端双轨；响应签由服务端按默认计划执行，不依赖路径白名单或客户端开关。
- **默认签发（端无关）**：有签名计划就签——已验证 v3 会话（`sk1-`）的成功信封响应**全路径恒签** `kResp`（HKDF(`SHA256(sessionKey)`, `aesKey`, `walnut-reqsign-v2:resp:<epoch>`)）；安全 4xxxx 错误壳（`data === null`、无 `_devMsg` / stack / trace）默认签；无会话上下文但设备 `aesKey` + nonce 可用时，成功信封响应**全路径用 `kRespDevice`** 签（`walnut-reqsign-v2:anon:resp:<epoch>`）。签的是字段加密后的最终 wire body；`Cache-Control: no-store`；CORS `exposedHeaders` 含 `X-Response-Sign`。
- **没有路径 / 端 / 策略特例**：不按 `clientType` 或 path 选择性签名，Policy Center 不提供响应签运行期策略族。响应签不是加密、授权或身份证明，不能替代权限校验。
- **缺头与失败（客户端）**：成功信封缺签名头时，仅当该请求属于已签名 v3 会话请求才 fail-closed，不再看 path；错误壳带头必验，缺头走原恢复路径；raw 响应跳过；40099 不触发恢复。`malformed` / `kid-mismatch` / `bad-signature` 等一律 40099 `kind='response-signature'`；不 refresh、不重签、不清态、不重试。
- **客户端缓存**：配置响应验签的请求禁用 HTTP 客户端缓存（`_cache=false`）与 GET 去重窗口（`_throttle=0`），避免缓存响应带着旧 nonce / 旧请求上下文绕过验签。
- **诚实边界**：首次原生登录 / 冷启动尚无预置密钥、签名材料引导端点（`@WalnutAdminDecoratorResponseSignBootstrap()`：`/system/device/initial`、`/security/sign/{challenge,initial,aes-key,reset}`、`/security/rsa/public-key`，材料正在下发 / 刚重置、客户端此刻无法验签）、`@FreeResponse`、raw / 非信封响应属于无签名材料或协议客观例外，不承诺凭空签；这类响应走既有错误处理与登录流程。

### 1.4 ticket、字段信封与本地存储

- **一次性 step-up ticket**：`40119` → 敏感验证（TOTP / email / SMS 等）→ 约 45s 的 `st_…`；绑定 user / device / sid / action / resource / body；重放时 `X-Sign-Ticket` 进入 canonical，由 Sensitive 守卫原子消费。**它是授权凭证，不是密钥**；`X-Sign-Ticket` 是唯一 ticket 头，设备级 `SIGN_TICKET` cookie 不存在。
- **字段信封**：只覆盖少量字段，不是全量加密、不是签名、不是端到端加密。请求字段用服务端 RSA 公钥 + 每次随机 AES-GCM key；响应字段（`aesKey`、`/auth/keys`、`/shared/ali/sts` 等）用客户端设备 RSA 公钥。
- **本地存储**：`storage-sdk` 的加密记录 / 平台安全存储属于客户端持久化层，与服务端签名链无关。
- **CAP / Risk / 权限**：独立闸门，不是密码原语；CAP / Risk 结果不进入密码学 ticket 绑定。

## 2. 现行关系图

```mermaid
flowchart LR
  LOGIN["登录：OPAQUE / OTP / 二维码 等"] -->|"客户端 + 服务端"| SK["sessionKey<br/>响应签 kResp ikm"]
  LOGIN -->|"仅客户端"| EK["exportKey<br/>客户端加密根"]
  LOGIN -->|"客户端生成，每 sid 一把"| SK1["sk1- 会话 P-256<br/>v3 已登录签名"]
  DEV["设备 RSA<br/>30 天设备身份"] -->|"PoP 登记公钥"| PUB["服务端：设备公钥"]
  PUB -->|"RSA-OAEP 包裹"| AES["aesKey<br/>响应签 kResp salt / kRespDevice 根"]
  DEV -->|"设备私钥解出"| AES
  DEV -.->|"可选 preAuthKey + PoP"| PK1["pk1- 设备 P-256<br/>v3-pre 未登录 / MFA-pending"]
  SK -->|"HKDF ikm"| KRESP["kResp"]
  AES -->|"HKDF salt"| KRESP
  AES -->|"HKDF"| KRESPD["kRespDevice"]
  SK1 --> XV3["X-Sign v3<br/>已登录"]
  PK1 --> XV3P["X-Sign v3-pre<br/>未登录 / MFA-pending"]
  KRESP --> XRS["X-Response-Sign resp-v3<br/>HMAC"]
  KRESPD --> XRS
  TICKET["X-Sign-Ticket<br/>一次性 45s"] -->|"ticketId 进入 canonical"| XV3
  TICKET -->|"ticketId 进入 canonical"| XV3P
  DEV -->|"设备私钥解字段密文"| FIELD["少量响应字段密文"]
  SRV["服务端 RSA 公钥 + 随机 AES-GCM key"] --> REQENC["少量请求字段信封"]
  EK -.->|"不参与任何签名"| FUTURE["客户端加密 / vault"]
```

**读图要点**

- 请求签只有 `sk1-`（v3）与 `pk1-`（v3-pre）两条路径；`sessionKey` + `aesKey` 只经 HKDF 派生响应签的 `kResp`，`aesKey` 另派生 `kRespDevice`，都不参与请求签名。
- 设备 RSA 通过 `aesKey` 间接支撑响应签，也为 pre-auth 登记提供 PoP；`pk1-` 是独立 P-256。
- `sk1-` 每会话、`pk1-` 设备级；都是客户端私钥、服务端只存公钥；不派生自 `exportKey` / `sessionKey`。
- `exportKey` 与任何签名路径无数据流关系，服务端不知道它。
- `resp-v3` 仍是 HMAC（`kResp` / `kRespDevice`），不是非对称响应签。
- ticket 进入 v3 / v3-pre canonical，但不参与密钥派生；字段信封与本地存储各自独立。

## 3. 请求流程（简化）

```mermaid
sequenceDiagram
  participant C as 客户端
  participant S as 服务端
  participant G as Sensitive 守卫

  C->>C: 取或生成设备 RSA；私钥只留本地
  C->>S: challenge（公钥 + 可选 preAuthKey）
  S-->>C: challenge + challengeId + issuedAt
  C->>S: initial（PoP；换钥附旧钥 proof；可登记 pk1-）
  S-->>C: 登记设备公钥（约 30 天）
  C->>S: 登录（OPAQUE / OTP / 二维码 等）
  S-->>C: AT / RT + sessionKey
  C->>S: /security/sign/aes-key
  S-->>C: 设备 RSA 公钥加密的 aesKey
  C->>C: 设备私钥解出 aesKey（仅内存）
  alt MFA-pending 且为 admin / desktop
    C->>S: 已认证请求：pk1 的 v3-pre（服务端状态判定）
    C->>S: MFA 收尾端点（SignFree；仍要 AT）
    C->>S: 登录后登记 sk1：status → challenge → register（SignFree）
  else MFA 已完成或无 MFA
    C->>S: status → challenge → register（SignFree）登记 sk1
  end
  C->>S: 已登录业务请求：v3（sk1 私钥，canonical 含 sid）
  S->>S: 版本门 3 → 时间窗 / kid / nonce / 重建 canonical / ECDSA 验签
  S-->>C: 40119 meta{challengeId, level, operationType, …}
  C->>S: /security/sensitive/verify → 取 st_ ticket
  C->>S: 重放同一请求 + X-Sign-Ticket（ticketId 进 canonical）
  S->>G: 原子消费 ticket，核对 user/device/sid/action/resource/bodyHash
  G-->>S: 通过 → 业务与权限链
  S-->>C: 业务响应 + X-Response-Sign: v3.<e-kid>.<hmac> + Cache-Control: no-store
  C->>C: 原始响应文本验签；失败 fail-closed 40099
```

- 未登录的 admin / desktop 请求（非 SignFree 端点）用 `pk1-` 的 v3-pre；未登录的 miniapp / mobile 没有 `pk1-`，只走 `@NativePreAuth` / `SignFree` 端点（登录、CAP、MFA 收尾等）。
- 已认证的 admin / desktop 在 MFA-pending 期间用 `pk1-` v3-pre 完成 MFA 收尾；MFA 完成后立即登记 `sk1-`，后续请求全部走 v3。

## 4. 不变量

1. **一个 key 一个用途**：`sessionKey` / `aesKey` 仅服务响应签（`kResp` / `kRespDevice`）；`exportKey` 是客户端加密根；设备 RSA 只做 PoP 与加密 / 字段包裹；`sk1-` 只签已认证请求；`pk1-` 只签未登录或 MFA-pending 的 admin / desktop 请求。不得互相当替身；HKDF 必须做用途分离。
2. **共享协议只有一份**：header 名 / 版本 / 错误码 / 签名计划判据在 `@walnut/contract`；签名协议在 `@walnut/sign-sdk` 的 `/protocol`、`/response` 两个子路径（`/request` 不存在）；不要新增第二份 canonical。
3. **依赖单向**：编排层 → 签名协议 / 会话密钥域 → 原语层；原语不 import 业务；会话密钥域不 import request / auth 状态。
4. **不静默降级**：版本只接受 `3`，缺 / 非 3 → 40112；v3 / v3-pre 签名失败 → 40126、key 状态 → 40127、challenge / PoP → 40128、无 key → 40125；40129 保留但不 emit；没有 v2 回退、没有模式开关。响应签恒 v3；已签名 v3 会话请求缺头 / 带头验签失败 → 40099；错误壳带头必验、缺头走原恢复；raw 跳过；40099 不触发恢复。
5. **MFA-pending 有界且不信任 claim**：只允许 `state=none` + fresh 5 分钟 + 已启用 MFA 且本会话 verified cache 未命中 + 非 native；读失败 fail-closed；不得用 `mfaVerified` 代替；refresh 不续期。
6. **pre-auth 边界**：`pk1-` / v3-pre 只属于 admin-web / admin-desktop；miniapp / mobile 没有 `pk1-`，未登录保持 sign-free，MFA 端点 SignFree；`pk1-` / `sk1-` 按主体严格分派。
7. **不夸大安全边界**：请求 / 响应签是完整性，不是加密；字段信封只覆盖少量字段；设备 RSA 不是每请求签名；P-256 不防被完全控制的客户端 / XSS；不构成不可否认签名。

## 5. 反模式

- 把 `exportKey` 当签名 key，或拿它派生 `sk1-` / `pk1-` 私钥。
- 用 `sessionKey` / `aesKey` 做请求签名（它们是响应签 `kResp` / `kRespDevice` 的材料）。
- 把设备 RSA 当「每请求签名」；它只做 PoP 与密钥 / 字段包裹。
- 用 `sk1-` 签未登录请求、用 `pk1-` 签普通已认证请求（MFA-pending 由服务端状态放行除外；其余 → 40126）。
- 发送 `X-Sign-Version: 2`，或期待 40129 / 模式 flag / v2 回退路径。
- 把 `X-Sign-Ticket` 当密钥；`SIGN_TICKET` cookie 不存在，不要再按它设计客户端。
- 把响应签名当加密或授权，或把字段信封当全量端到端加密；误以为首次原生登录 / 冷启动无密钥、签名材料引导端点、`@FreeResponse`、raw / 非信封响应也能凭空签。
- 在 `@walnut/sign-sdk` 里放密钥存储、登录状态、HTTP 重试或响应签路径策略。
- 客户端和服务端各写一份 canonical / HKDF info / 签名计划判据，靠注释保持一致。
- 用 AT 的 `mfaVerified` 判断「本会话 MFA 是否完成」。

## 6. 代码在哪看

| 关注点                                                      | 位置                                                                                                                                                                                                                                 |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 共享契约 / 错误码 / 签名计划判据                            | `packages/platform-any/contract`（`sign-v3.ts`、`response-sign.ts`、`response-code.ts`）                                                                                                                                             |
| 签名协议（v3 / v3-pre / 响应）                              | `packages/platform-any/sdk/sign`：`/protocol`（v3 / v3-pre canonical、PoP、nonce、UA；含 v2 canonical 的 wire body 归一 helper）、`/response`（kResp / kRespDevice / resp-v3 / HMAC 比对）                                           |
| 会话 P-256 生命周期与 `signVersions`                        | `packages/platform-any/sdk/session-key`；`SignV3Mode` 不存在，状态能力固定 `{accepted:[3],recommended:3,required:true}`                                                                                                              |
| 设备身份 / 设备 RSA / PoP                                   | `packages/platform-any/sdk/device`（旧 PoP / v1 解包 / RSA 生命周期副本已删）                                                                                                                                                        |
| 密码学原语（AES / RSA / P-256 / HMAC / HKDF / `exportKey`） | `packages/platform-any/sdk/crypto`（sign-sdk 的原语与 `exportKey` helper 已迁到这里）                                                                                                                                                |
| 请求编排 / 重试 / step-up / 响应验签                        | `packages/business/request`；错误码 UI 表现策略在 `packages/business/error-presentation`（错误码 BASE + 三端 override + 变体 + 会话终态；三端已接，见 [错误码总览](/content/errors/)）                                               |
| 服务端守卫与验签                                            | `apps/server/libs/guards/src/guards`（`sign.guard.ts`、`mfa-pending.ts`、`sign-v3*.verifier.ts`）、`apps/server/libs/auth/src/modules/session-key`、响应签在 `libs/guards/src/interceptors/response`（默认计划覆盖，无响应签策略族） |
| 后端说明                                                    | [设备与请求安全](/content/backend/permissions/request-security)、[安全与 guard 链](/content/backend/modules/security)                                                                                                                |
| 登录协议 / `exportKey` 来源                                 | [OPAQUE 认证](/content/shared/opaque)                                                                                                                                                                                                |

> **现行口径**：请求签 v3-only（`sk1-` / `pk1-`、无模式开关、无 v2 回退、40129 reserved）；响应签 v3-only（`resp-v3`、客户端发版本头并补 nonce、默认覆盖所有有签名材料的成功信封路径与安全 4xxxx 错误壳；签名材料引导端点、`@FreeResponse`、raw、非信封、无材料为客观例外）；`@walnut/sign-sdk` 只暴露 `/protocol` `/response`；原语与 `exportKey` helper 归 `@walnut/crypto-sdk`；设备身份归 `@walnut/device-identity-sdk`。错误码表现面见 [错误码总览](/content/errors/)；影像覆盖与未采集清单见 [错误码影像归档](/content/errors/evidence#gaps)。决策与演进背景看 [ADR 0055](/content/adr/0055-session-p256-v3-request-signing)、[ADR 0054](/content/adr/0054-request-signing-hardening-v2-and-device-proof) 与 [ADR 0061](/content/adr/0061-response-signing-default-coverage)。

## 7. 未验 / 边界

- 本页描述协议结构与不变量；**某个时点的验证读数、未验清单、review 修复状态**写在 [V3 / pre-auth 交付与验证快照](/content/reports/round12-v3-validation)（as-of）、各轮验证报告与 `verification-artifacts/`。
- 已覆盖：v3 / v3-pre 的 API spec、contract / sign-sdk / request 单测、e2e protocol 客户端（pk1 登记 + v3-pre / lazy sk1 + v3）；真 Web `auth-setup`（真实 CAP + MFA UI 登录）记录 MFA-pending 走 pk1 v3-pre、MFA 后登记 sk1 走 v3。
- 仍需真端补证：响应签默认覆盖后的真浏览器 / Desktop 全链、miniapp 真 DevTools、mobile 真 AVD / 真机、无会话但具备设备 `aesKey` + nonce 的成功响应签名、安全 4xxxx 错误壳签名、首次原生登录 / 冷启动无密钥的客观例外，以及 SignFree 请求不再发送 sk1 的客户端行为。单测 / API spec 不等于真机或全量 E2E 证据。
- 决策理由：[ADR 0054](/content/adr/0054-request-signing-hardening-v2-and-device-proof)、[0055](/content/adr/0055-session-p256-v3-request-signing)、[0056](/content/adr/0056-device-identity-sdk)、[0057](/content/adr/0057-permission-convergence)、[0061](/content/adr/0061-response-signing-default-coverage)。

## 相关

[OPAQUE 认证](/content/shared/opaque) ｜ [Cap.js 简易人机验证](/content/shared/capjs) ｜ [设备追踪](/content/shared/device) ｜ [流程总览](/content/flows/) ｜ [错误码总览](/content/errors/)
