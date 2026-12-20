# OAuth 2.0 DPoP（RFC 9449）调研：标准流程、与 OPAQUE / 现有签名的关系及 Walnut 适配（2026-12-20）

> **Round8 决策状态（2026-12-20）**：**A 暂不立项 / 保持 X-Sign v2；B′ refresh-token-only 保留条件触发（不排期）**；完整 RFC 9449 / B / C 不立项 —— 见 [DPoP 采纳计划](../plans/dpop-rfc9449-adoption-plan.md)（§6）。本文正文保留 2026-12-20 调研时点的事实，文中「2026-12-21 拍板 / 选项」为当时表述，最终以决策与计划为准。
> **定位**：为 2026-12-21 用户决定「是否简单实施 DPoP」提供依据的**调研文档**；对应计划见
> [DPoP 采纳计划](../plans/dpop-rfc9449-adoption-plan.md)。**本轮只做调研与计划，不实施**。
> **方法**：以 RFC 9449 正文（2026-12-20 取回）为主依据，辅以 RFC 9700 / 9807 / 8705 与公开的生态资料；未在本仓做 PoC 或实测。
> **状态口径**：Round7 P0（Sign v2 / ticket / 响应签 / R2-B）**已落地**（收口 `b6c56772`）；**DPoP 本身仍未实施**（待用户决定：首选 B′ refresh-token-only；A 不做；不替代 X-Sign v2、不是 OPAQUE 流程）。
> 文中「建议 / 试点」不是已批准或已实现。外部产品的支持状态以实施前核实为准。
>
> **相关**：[请求签名 P1/P2 与长期路线](../plans/request-signing-p1-p2-longterm-plan.md) ｜
> [四端 SDK 架构与 Sign v2 数据流](../plans/request-signing-architecture.md) ｜
> [请求签名加固计划](../plans/request-signing-hardening-plan.md) ｜ [ADR 0054](../adr/0054-request-signing-hardening-v2-and-device-proof.md) ｜
> [RFC 9421 调研](./rfc9421-http-message-signatures-research-2026-12-20.md) ｜ [开源自托管反滥用调研](./self-hosted-open-source-anti-abuse-research-2026-12-20.md) ｜
> [OPAQUE 认证](../shared/opaque.md) ｜ [接口签名安全防护](../shared/sign.md)

## 0. 结论速览

1. **DPoP 是 OAuth token 的 sender-constraining 机制**（RFC 9449，2023-09）：客户端用一对非对称密钥，对**每个请求**附一个 DPoP proof JWT；
   授权服务器把签发的 access token 绑定到该公钥的 JWK 指纹（`cnf.jkt`）；**发给 public client 的 refresh token 也 MUST 绑定**（confidential client 的 RT 不绑定——它已有 client authentication 的 sender-constraining）。
   资源服务器验证 proof 的签名、`htm` / `htu` / `iat` / `jti`、访问受保护资源时 MUST 的 `ath`、server 下发过才 MUST 的 `nonce`，以及 token 的 `cnf.jkt`。
   它让「偷到 token 但没有私钥」的一方无法使用该 token。
2. **DPoP 不是完整请求完整性签名**：RFC 9449 明确「DPoP does not ensure the integrity of the payload or headers」；
   proof 只覆盖 HTTP method、URI（不含 query / fragment）、时间、随机 ID、access token 哈希（`ath`，访问受保护资源时 MUST）与 server 下发的 nonce（下发后 MUST）。
   **body / 其他 headers 不在覆盖内**。DPoP 必须与 HTTPS 一起用；它**不是 client authentication，也不是认证 / 授权机制**，必须有有效 token 才有意义。
   因此它**不能替代** Walnut 的 `X-Sign` v2（v2 覆盖 path / query / content-type / raw body hash / ticket 等）；只能与 v2 叠加，
   或另做带 body digest 的扩展 profile（那就不是纯 RFC 9449）。
3. **DPoP 与 OPAQUE 没有替代 / 推荐关系**：OPAQUE（RFC 9807，2025-07，IRTF Informational）是**口令登录的 aPAKE**，
   防离线字典与预计算，产出会话密钥；DPoP 是**已签发 token 的持有证明**，不做用户认证。**DPoP 不是「OPAQUE 的推荐流程」**；
   两者可并存（OPAQUE 登录 → 签发 DPoP-bound token），但互不替代。
4. **标准成熟、生态在增长，但 Bearer 仍是默认**：RFC 9700（2025-01 BCP）建议对 token 做 sender-constraining（mTLS 或 DPoP）；
   Spring Security 6.5（2025-05）已 GA DPoP、7.1 起有服务端 DPoP 支持；Google OAuth 于 2026-10-15 宣布 DPoP 支持（**先只用于 refresh token** 的约束，access token 仍 Bearer）；
   FAPI 2.0 也要求 sender-constrained token。另一方面，Bearer 仍是最普遍默认，客户端 / 资源服务器 / 网关对 DPoP 的支持并非处处开箱即用。
5. **与 Walnut 现状的落差**：当前是**自定义 JWT（HS256）+ 自定义 `X-Sign` v2 + 自研登录链**，不是 OAuth 2.0 授权服务器；
   AT 没有 `cnf`，资源请求是 `Authorization: Bearer`；四端 / 网关 / 桌面 loopback 都会影响 `htu` 的计算。
   「简单实施」若指**完整 RFC 9449 + OAuth 兼容**，成本不小；若指**在当前 JWT 上做 DPoP-like 最小 profile**，可以做时间盒试点，
   但必须明确它是**自定义 profile（自定义 API 只能叫 DPoP-like / 自定义 PoP），不是完整 RFC 9449**，且**保留 X-Sign v2 的 body 覆盖**。
6. **建议**：**不把 DPoP 作为当前必需的 P0/P1**。2026-12-21 的选项：
   - **A 不做（默认建议）**：把 DPoP 留作「token 被窃 / 开放 OAuth API」触发时的 P2；
   - **B′ refresh-token-only DPoP（若明天要动手，首选）**：只把 **public client 的 refresh token** 绑定到 P-256 公钥；只在登录 / 刷新端点带 proof；
     AT 仍是短寿 Bearer，X-Sign v2 / ticket / 响应签 / API 路径全不动；粗版 1–2 天，含测试 / 评审 / 可能 migration **4–8 人日**（见 [§6.2](#rt-only-pilot)）。
     RFC 9449 §5 明确允许 AT 不绑定 DPoP（`token_type=Bearer`）而只绑定 RT；Google OAuth 2026-10-15 的 DPoP 支持即此形态；
   - **B 资源访问 DPoP-like（范围更大）**：Web/Desktop + server，P-256，`Authorization: DPoP` + 每请求 proof + `ath` + AT 绑定，**保留 v2**；**6–12 人日**（不含四端；见 [§6.3](#pilot-acceptance)）；
   - **C 完整 RFC 9449 / OAuth 兼容**：另立 ADR，不在一两天内做。
7. **主要风险**：误以为 DPoP 能替代 body 完整性；把自定义 DPoP-like 说成 RFC 9449 合规；`htu` 在反代 / 桌面 loopback / API 前缀 / 多域名下不一致；
   XSS 仍可调用私钥签 proof；nonce 降级 / 重放；alg 混淆；refresh token 绑定与轮换不一致；混用 Bearer 使 DPoP 形同虚设；四端（尤其小程序纯 JS）与网关的兼容成本。

## 1. 标准与采纳现状（截至 2026-12-20 的公开资料）

| 项          | 内容                                                                                                                                                                                                                    |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 标准        | **RFC 9449《OAuth 2.0 Demonstrating Proof of Possession (DPoP)》**，2023-09，IETF Standards Track。定义 `DPoP` 请求头、DPoP proof JWT、`cnf.jkt`、`DPoP-Nonce`、`token_type=DPoP`、`Authorization: DPoP`、`dpop_jkt` 等 |
| 相关 BCP    | **RFC 9700《Best Current Practice for OAuth 2.0 Security》**（2025-01）：建议使用 sender-constrained access token（如 mTLS 或 DPoP）；DPoP 也用于 public client 的 refresh token 约束                                   |
| 行业要求    | FAPI 2.0（2025 定稿）等金融级 profile 要求 sender-constrained token；无 mTLS 基础设施时 DPoP 是常见选择（公开资料，非本仓验证）                                                                                         |
| 服务端实现  | Spring Security 6.5（2025-05 GA）已支持 DPoP；Spring Security 7.1（2026）有服务端 DPoP 与 token exchange 支持；其他 IdP / AS 的支持需逐一核实                                                                           |
| 大厂采纳    | Google OAuth 2026-10-15 宣布 DPoP 支持，先用于 refresh token 的 sender-constraining（公开博客）；其他生态在跟进，但并非 OAuth 默认                                                                                      |
| 客户端 / 库 | 常见 JOSE / OAuth 库提供 JWS / JWK 能力，可自行组 proof；完整 DPoP 需客户端与服务端都实现校验细则。小程序 / 非浏览器运行时通常没有现成内置支持                                                                          |
| 本仓        | 未接入、未评估过 OAuth 2.0 授权服务器；当前 token 是自定义 JWT（HS256），无 `cnf`、无 `token_type`、无 `Authorization: DPoP`                                                                                            |

> 采纳判断：**标准成熟度足够，值得作为长期选项；但「生态已默认」不成立**。是否值得现在做，取决于我们的威胁模型是否真的包含
> 「access / refresh token 被窃后跨端 / 跨设备重放」，以及是否计划开放 OAuth 风格 API。

## 2. 标准流程

### 2.1 角色与总流程

```mermaid
sequenceDiagram
    autonumber
    participant C as 客户端<br/>私钥在 WebCrypto / Keystore / 纯 JS 槽
    participant AS as 授权服务器 AS
    participant RS as 资源服务器 RS

    C->>C: 生成 P-256 / Ed25519 keypair（私钥不出存储）
    C->>AS: 令牌请求 + DPoP: proof<br/>typ=dpop+jwt · jwk · jti · htm · htu · iat
    AS->>AS: 验签 · typ / alg / jwk 无私钥 · htm / htu / iat / jti
    AS-->>C: access_token（token_type=DPoP，cnf.jkt=公钥指纹）<br/>+ refresh_token（public client 同样绑定该 key）
    C->>RS: 资源请求<br/>Authorization: DPoP access_token + DPoP: proof<br/>（ath 必需；nonce 仅在 server 下发后必需）
    RS->>RS: 验签 · jkt 与 cnf.jkt 一致 · ath 与 token 一致<br/>htm / htu / iat / jti / nonce
    RS-->>C: 业务响应；401 时 WWW-Authenticate: DPoP error="invalid_dpop_proof" 或 error="use_dpop_nonce"（后者带 DPoP-Nonce）
    C->>AS: 刷新：RT + DPoP: proof（同一 key）
    AS-->>C: 新 access_token（仍绑定同一公钥）
```

### 2.2 分步说明

1. **key pair**：客户端生成非对称密钥对；推荐 ES256（P-256）或 EdDSA（Ed25519），按 RFC 的算法注册与本地策略选。
   私钥保存在非可导出 WebCrypto key / OS Keystore / 安全存储；`jwk` 只放**公钥**，**不得**包含私钥参数。
2. **令牌请求**：向 token endpoint 发请求时附 `DPoP: <JWT>`。JOSE Header 至少含 `typ: "dpop+jwt"`、`alg`（非对称、不能 `none` / 对称）、`jwk`（公钥）。
   Payload 至少 `jti`（唯一、≥96 bit 随机或 UUIDv4）、`htm`（HTTP 方法）、`htu`（**不含 query / fragment** 的目标 URI）、`iat`（创建时间）；
   server 已下发 `DPoP-Nonce` 时还要带 `nonce`。token endpoint 的 proof **不含 `ath`**（`ath` 只用于访问受保护资源）。
3. **绑定 token**：AS 校验 proof 后，把 access token 绑定到 `jwk` 的 JWK SHA-256 Thumbprint（`jkt`，RFC 7638）：JWT token 里写 `cnf: { "jkt": "..." }`；
   返回 `token_type: "DPoP"`（**MUST**；若响应 token_type 不是 `DPoP`，需要 DPoP 保护的客户端应丢弃该响应）。**public client** 的 refresh token 也 **MUST** 绑定同一公钥，
   后续刷新请求同样要带 DPoP proof；**confidential client** 的 RT 不绑定（已有 client authentication 的 sender-constraining）。
   `dpop_jkt`（授权请求参数）可在授权码阶段提前绑定 key，值与 `jkt` 相同；`dpop_signing_alg_values_supported`、`dpop_bound_access_tokens` 为元数据（非必须）。
4. **资源访问**：请求头改为 `Authorization: DPoP <access_token>`，并附 `DPoP: <proof>`；proof **MUST** 含 `ath` =
   `base64url(SHA-256(ASCII(access_token 值)))`。RS 除验签外，还要校验 token 的 `cnf.jkt`（JWT 内或 introspection）与 proof 的 `jwk` 一致、
   `ath` 匹配当前 token、`htm` / `htu` / `iat` / `jti` / `nonce`。`DPoP` 头只能有一个，值必须是单个 well-formed JWT。
5. **nonce（可选，但一旦下发就不能降级）**：AS / RS 可以在响应里下发 `DPoP-Nonce` 头（每个响应最多一个），要求下一个 proof 的 `nonce` 匹配；
   未带或过期时返回 `use_dpop_nonce`（AS：HTTP 400 token 错误 + `DPoP-Nonce`；RS：401 + `WWW-Authenticate: DPoP error="use_dpop_nonce"` + `DPoP-Nonce`），
   客户端用新 nonce 重试。**server 一旦下发过 nonce，就 MUST NOT 再接受不带 nonce 的 proof**；客户端不能因收到错误就退回无 nonce 或 Bearer。
   nonce 是 opaque 值，客户端可多次复用同一个 nonce，server 也可多次接受它；**防重放靠 `jti` 唯一性 + `iat` 窗口**，不是靠 nonce 一次性。
   AS 与 RS 的 nonce 不通用；server 应限制 `jti` 长度并只存 hash（或等效的防内存放大存储）；具体时间窗 RFC 未规定秒数，由本地策略定。
6. **错误**：AS / token endpoint 用 OAuth 错误：`invalid_dpop_proof`（HTTP 400）、`use_dpop_nonce`（HTTP 400 + `DPoP-Nonce`）；
   RS 用 **HTTP 401** + `WWW-Authenticate: DPoP error="invalid_dpop_proof"` 或 `error="use_dpop_nonce"`（后者带 `DPoP-Nonce`）。
   `WWW-Authenticate: DPoP algs="ES256 PS256"` 可用于声明支持的 proof 算法。浏览器要读 `WWW-Authenticate` / `DPoP-Nonce`，CORS 需 expose 它们；
   `DPoP` 请求头要进 allowHeader。**不要**把 DPoP 失败降级为 Bearer 或忽略。
7. **刷新**：**public client** 的 RT 已绑定 key，刷新请求必须带同一 key 的 DPoP proof；新 access token 继续绑定同一公钥；
   轮换 RT 时保持 / 更新绑定的策略由 AS 决定（RFC 留有政策空间，但必须一致，否则出现「刷新后 token 绑错 key」）。
   confidential client 的 RT 不绑定 DPoP；它已有 client auth 的 sender-constraining（如 mTLS / private_key_jwt）。

### 2.3 proof 字段与校验清单

| 位置       | 字段                                                             | 要求 / 说明                                                                                                                                           |
| ---------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| HTTP       | `DPoP`                                                           | 请求头，值为单个 well-formed JWT；**最多一个** `DPoP` 头                                                                                              |
| JWT Header | `typ`                                                            | 必须 `dpop+jwt`（防 JWT 类型混淆）                                                                                                                    |
| JWT Header | `alg`                                                            | 注册的非对称算法（如 `ES256`、`PS256`、`EdDSA`）；**不能** `none` 或对称 MAC；只接受本地策略允许的集合                                                |
| JWT Header | `jwk`                                                            | 公钥 JWK；**不得含私钥**；签名必须能用该公钥验证；建议**只接受内嵌 `jwk`**，不按 `jku` / `x5u` 远程取钥（防 SSRF / 密钥注入；实现加固建议）           |
| Payload    | `jti`                                                            | 唯一随机 ID（≥96 bit 或 UUIDv4）；服务端做重放缓存（`jti + htm + htu + iat` 维度，TTL ≥ 接受窗口）；限长、只存 hash                                   |
| Payload    | `htm`                                                            | 与当前 HTTP method 一致（大小写敏感按 RFC 9110 方法规则）                                                                                             |
| Payload    | `htu`                                                            | 与请求目标 URI 一致，**忽略 query / fragment**；需按 RFC 3986 做语法 / scheme 规范化；反代 / loopback / 前缀会改变它                                  |
| Payload    | `iat`                                                            | 创建时间（秒）；服务端在可接受窗口内（RFC 只说 seconds / minutes 量级，可容忍近未来；窗口与时钟偏移是本地策略；nonce 可作服务器管理的时间锚）         |
| Payload    | `ath`                                                            | 访问受保护资源时**必须**：`base64url(SHA-256(ASCII(access_token)))`                                                                                   |
| Payload    | `nonce`                                                          | 服务端下发过就必须匹配；下发后 server MUST NOT 接受无 nonce 的 proof；同一个 nonce 可重复用（防重放靠 `jti` 唯一 + `iat` 窗口）；AS / RS nonce 不通用 |
| Token      | `cnf.jkt`                                                        | token（或 introspection）绑定公钥指纹；RS 必须比对 proof 的 `jwk` 与它一致                                                                            |
| Token 响应 | `token_type`                                                     | **MUST** 为 `DPoP`（不是 `Bearer`）；需要 DPoP 保护的客户端遇到其它值应丢弃；introspection 也应返回绑定信息                                           |
| 响应头     | `DPoP-Nonce`                                                     | 每响应最多一个；客户端要 CORS expose 才能读；与 `WWW-Authenticate` 一起 expose                                                                        |
| 错误       | `invalid_dpop_proof` / `use_dpop_nonce`                          | AS：OAuth 错误（HTTP 400；`use_dpop_nonce` 带 `DPoP-Nonce`）；RS：401 + `WWW-Authenticate: DPoP error="..."`；**不要**错误地退回 Bearer               |
| 元数据     | `dpop_signing_alg_values_supported` / `dpop_bound_access_tokens` | AS 元数据 / 客户端注册元数据（可选，按部署）                                                                                                          |

> RFC 9449 §4.3 的检查顺序 / 要点：单个 header → JWT 格式 → 必需 claims → `typ` → `alg` 允许 → 签名验证 → `jwk` 无私钥 →
> `htm` → `htu` → nonce（若服务端提供）→ `iat` 窗口 → 若访问受保护资源：`ath` 匹配 + 公钥与 token 的 `cnf.jkt` 一致。任一失败都必须拒绝，不能「记录后放行」。

## 3. DPoP 与 OPAQUE 的区别（重点）

| 维度           | OPAQUE（RFC 9807，2025-07）                                                             | DPoP（RFC 9449，2023-09）                                            |
| -------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| 类别           | **aPAKE**（增强型口令认证密钥交换）                                                     | OAuth token 的 **sender-constraining** 协议                          |
| 解决什么问题   | 用户用口令登录时，服务端不存口令 / 不暴露等价物；防离线字典、预计算、服务端拖库直接冒充 | 已签发的 access / refresh token 被窃后，没有对应私钥的一方无法使用   |
| 是否认证用户   | **是**（口令 + 密钥交换；依赖注册时的 envelope）                                        | **否**（不是 client authentication，也不验证用户；必须有有效 token） |
| 输入 / 输出    | 口令 / 注册记录 → 双向验证 + 客户端 `exportKey` / 会话密钥                              | 已签发 token + 客户端私钥 → 每请求 proof；输出是「允许 / 拒绝」      |
| 依赖           | 无 PKI；客户端 / 服务端实现 OPAQUE（本仓经 WASM / 纯 JS 等）                            | JOSE / JWT、JWK / 指纹、token 签发与绑定、时钟 / nonce / 重放缓存    |
| 与 Walnut 现状 | **已用于登录**（OPAQUE 是统一口令登录方式；`exportKey` 是客户端加密根）                 | **未实现**；当前没有 OAuth AS、没有 `cnf`、没有 DPoP proof           |
| 能否互相替代   | 不能                                                                                    | 不能                                                                 |

**明确结论**：

- **DPoP 不是 OPAQUE 的推荐流程，也不是 OPAQUE 的替代品**。RFC 9449 不依赖也不规定 OPAQUE；把 DPoP 说成「OPAQUE + DPoP 推荐组合」是错误表述。
- 两者**可以并存**：OPAQUE 负责「用户如何登录」，DPoP 负责「登录后签发的 token 如何绑定到客户端公钥」。
  引入 DPoP 不会替换现有 OPAQUE；反之，用了 OPAQUE 也不自动获得 token 被窃保护。
- **`exportKey` 与 DPoP 无关**：`exportKey` 是客户端本地加密根（OPAQUE 或本地随机），不上送、不参与签名；DPoP 用的是客户端生成的**非对称密钥对**，两者不要混写。

## 4. 与现有签名、token、四端、网关的兼容与影响

### 4.1 和 `X-Sign` v2 的关系（先避免错误替代）

| 覆盖项                     | `X-Sign` v2（当前设计）                                                    | RFC 9449 DPoP proof                                        |
| -------------------------- | -------------------------------------------------------------------------- | ---------------------------------------------------------- |
| HTTP method                | ✅ canonical                                                               | ✅ `htm`                                                   |
| path / query               | ✅ path + 原样 query                                                       | 只有 `htu`（**不含 query / fragment**）；query 不覆盖      |
| content-type / body 完整性 | ✅ content-type + raw body SHA-256                                         | ❌ **不覆盖**（RFC 明确说明）                              |
| 其他 headers（ticket 等）  | ✅ `ticketId` 进 canonical；header 由方案定义                              | ❌ 不覆盖                                                  |
| 时间 / 随机数              | `X-Timestamp` + `X-Nonce`                                                  | `iat` + `jti` + 可选 `nonce`                               |
| 会话 / 设备绑定            | `kReq`（`sessionKey` + `aesKey` + epoch）；ticket 绑定 user / sid / device | token 的 `cnf.jkt`（+ `ath`）绑定到公钥；不绑定设备 / body |
| 响应签名                   | `X-Response-Sign`（设计）                                                  | 不定义响应签（RFC 9421 才做响应）                          |

**结论**：DPoP 是「token 和私钥绑定」层，**不是**「请求内容完整性」层。采用 DPoP 后仍需：

- 继续用 `X-Sign` v2（或未来的 RFC 9421）覆盖 path / query / body / ticket；
- 或做扩展 proof（把 body digest / ticket 放进自定义 claim），但那已不是标准 RFC 9449，不能自称完整兼容。
- 若同时发两套随机数 / 重放缓存（`X-Nonce` 与 `jti`），要明确各自 TTL、消费顺序与失败码；否则会出现「一个过了另一个没过」的排障黑洞。

### 4.2 token 与登录链

- **现状**：AT 是自定义 JWT（HS256），payload 有 `userId` / `sid` / 角色等，没有 `cnf`；RT 绑定 `sid/jti`；资源请求是 `Authorization: Bearer`；
  没有 OAuth token endpoint / authorization server / client 注册。
- **完整 RFC 9449 需要**：OAuth 2.0 授权服务器 / token endpoint、`token_type=DPoP`、`Authorization: DPoP` scheme、`cnf.jkt`（JWT 或 introspection）、
  `dpop_jkt` / 非对称算法元数据、token 错误语义、client 认证与 DPoP 的关系等。对 Walnut 不是「加一个 guard」，而是 token 体系升级。
- **最小 DPoP-like profile（只做试点）**：
  - 在当前登录 / 刷新时让客户端提交会话公钥（或把 `jkt` 写进 AT 的 `cnf` / Redis `sid → jkt`）；
  - 资源请求带 `DPoP: proof`，由新 Guard 验签 + 校验 `htm` / `htu` / `iat` / `jti`、`ath`（受保护资源 MUST）、`nonce`（server 下发后 MUST）与 `cnf.jkt`；
  - 把 `Authorization: Bearer` 改为 `Authorization: DPoP`（或协议阶段只对试点端启用），并禁止同一 token 的 Bearer 回落；
  - 保留 `X-Sign` v2（body / ticket / 响应签）；
  - **口径**：这是「复用 DPoP proof 形状 / 验证子集的自定义 PoP profile（DPoP-like）」，**不是完整 RFC 9449 合规**；自定义 API 不应对外宣称 RFC 9449 合规；
    若要对外宣称兼容，需要做完整一致性测试（OAuth token endpoint、`token_type`、错误码、元数据等）。
- **刷新 / 轮换**：**public client** 的 RT 绑定 key（MUST），刷新也必须带同一 key 的 DPoP proof；confidential client 的 RT 不绑定（已有 client auth）；
  RT 轮换与 key 绑定策略（保持 / 重新绑定）要明确；
  key 丢失（清数据 / 新设备）时的恢复路径：重新登录 → 新 keypair → 新 token 绑定，不能让用户永久失效。
- **多标签 / 多设备**：Web 多标签共享同一会话 key（IDB non-extractable + 锁）；同账号另一设备是另一对 key，不能互用 proof；踢端 / 撤销要让对应绑定失效。

### 4.3 四端与网关 / CORS

- **Web / Desktop**：WebCrypto P-256 可直接用（non-extractable）；Desktop 同 admin 构建。要处理：私钥存储（IDB）、多标签、刷新、登出清 key。
- **Mobile**：WebView `crypto.subtle` 一般可用，优先 WebCrypto；私钥放 Keystore 包裹槽 / 安全存储；background / 多 WebView 场景单人单 key。
- **Miniapp**：无 `crypto.subtle`，需纯 JS ECC（`@noble/curves` 等；仓库当前没有 ECC 签名原语）与 `wx.getRandomValues` 池；包体 / 性能 / RNG 需实测；
  私钥只能同沙箱加密存储（best-effort）。**现有设备 RSA 是 RSA-OAEP 解密密钥，不能用于签名**——DPoP 需要新的 P-256 / Ed25519 签名密钥对。
- **网关 / 反代**：`htu` 必须是**客户端认为的目标 URI**，服务端验证时也要重建同一个 URI：
  - 桌面 loopback（`http://127.0.0.1:<port>` 反代到后端）会使客户端 `htu` 与服务端看到的 host / scheme 不同；
  - `X-Forwarded-*` / 外部域名 / API 前缀（`/w/v1`） / 多域名 / CDN 重写都可能让 `htu` 不一致；
  - 需要固定「对外 canonical URI」规则（例如由服务端配置 public base URL，验证端做 normalize），并在 E2E 中覆盖；否则 DPoP 会大面积 401。
  - CORS：`DPoP` 不是 CORS 安全头，需进 `Access-Control-Allow-Headers`；`DPoP-Nonce` 与 `WWW-Authenticate` 需 `Access-Control-Expose-Headers`；预检 `OPTIONS` 本身不应要求 DPoP。
- **WAF / 代理**：`Authorization: DPoP` 的 scheme 变化、`DPoP` 头长度、`WWW-Authenticate` 透传、`DPoP-Nonce` 不能被缓存错；需验证网关不会剥头 / 缓存带 nonce 的响应。
- **可观测 / 错误码**：需新的结构化失败原因（proof 无效 / nonce 过期 / 绑定不符 / 重放 / alg 不允许），并决定复用 401xx 还是新增码；
  客户端重试预算要能区分「nonce 重试一次」与「重新登录」。**本轮不改 contract 错误码**。

## 5. 依赖、工作量、风险

### 5.1 依赖

- **服务端**：JOSE / JWS 验证库（安全地解析 JWT / JWK / 公钥、校验 alg 白名单与 JWK 无私钥；不要手写 JWS 解析）、JWK thumbprint（RFC 7638）、
  token 签发链（AT `cnf` / Redis 映射）、nonce 下发 / 缓存、`jti` 重放缓存（共享 Redis，多实例）、`htu` canonical 配置、Guard 接入、CORS、指标、测试。
- **客户端**：WebCrypto / Keystore / 纯 JS ECC（miniapp；需新增 ECC 签名原语与新的签名密钥，现有设备 RSA-OAEP non-extractable 不能用于签名）、私钥生命周期、
  proof 构造（JWS 编码、`ath` 计算）、nonce 处理与重试、与现有 sign / auth / storage SDK 的分层与端口。
- **文档 / 测试**：RFC 9449 示例向量、负面用例（缺 claim、错 htm/htu/ath、alg=none、对称 alg、jwk 含私钥、重复 jti、过期 iat、错 nonce、跨 token 使用）、
  CORS / 网关 / loopback / 多标签 E2E。

### 5.2 粗估工作量（推断，非承诺；须 PoC 校准）

| 范围                                                                                                                                                                                                    |                                                             粗估 | 说明                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------: | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 调研 + 决策（本文 + 计划）                                                                                                                                                                              |                                                       0.5–1 人日 | 已完成文档部分；不含 PoC                                                                                                                                                                                                            |
| **B′ refresh-token-only 最小试点**（Web/Desktop + server：ES256 keypair、**所有签发 RT 入口 + `/auth/refresh`** proof 校验、public client RT 绑定 `jkt`、nonce / 重放、开关；AT 仍 Bearer + X-Sign v2） | 粗版 1–2 天；含测试 / 评审 / 可能 RT 绑定 migration **4–8 人日** | **若明天要做，首选**；验证面只在 token endpoint，不改 API 路径 / Authorization / CORS 全域；不含四端；RT 主记录在 PG `auth_refresh_token`（无 jkt 列），优先不改表（RT 载荷 / claim 或 Redis），不可行则加列 migration（+0.5–1 天） |
| B′ 四端接入（miniapp 纯 JS ECC / mobile / Web 多标签 / 恢复）+ 灰度 / 指标 / 回滚                                                                                                                       |                                                       10–18 人日 | 依赖试点结论；含 E2E 与安全评审                                                                                                                                                                                                     |
| **B 资源访问 DPoP-like 试点**（在 B′ 上加 AT `cnf` + 每请求 proof + `ath` + API 路径 / 网关 / CORS）                                                                                                    |                            **6–12 人日**（Web/Desktop + server） | 仅当要求 access token 也 sender-constrained；不含 miniapp / mobile、不含完整 OAuth、不含响应签                                                                                                                                      |
| 四端接入（miniapp 纯 JS、mobile、刷新 / 多标签 / 恢复）+ 灰度 / 指标 / 回滚                                                                                                                             |                                                       12–22 人日 | 依赖试点结论；含 E2E 与安全评审                                                                                                                                                                                                     |
| 完整 RFC 9449 + OAuth 兼容（token endpoint、`token_type`、metadata、错误、introspection、OAuth 客户端）                                                                                                 |                                                  另加 15–30 人日 | 另立 ADR；不是本轮「简单实施」范围                                                                                                                                                                                                  |

### 5.3 风险登记

| 风险                                            | 影响                                        | 缓解                                                                                                   |
| ----------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| 误把 DPoP 当完整请求签名                        | body / query / 其他 header 可被改而不被发现 | 明确保留 `X-Sign` v2（或 RFC 9421）；文档 / 评审写明 DPoP 只覆盖 method + URI                          |
| `htu` 不一致（反代 / loopback / 前缀 / 多域名） | 合法请求大面积 401                          | 固定 canonical public URL 规则；服务端可配置；E2E 覆盖实际拓扑；先 observe                             |
| XSS / 同源脚本                                  | 仍可调用私钥生成 proof（RFC 也承认）        | 不宣称防 XSS；CSP / 输出编码仍是主边界；私钥 non-extractable 只防导出                                  |
| nonce 降级 / 重放                               | 攻击者退回无 nonce 或 Bearer                | 一旦策略要求 nonce / DPoP，错误不得触发静默降级；策略可配置但不可被客户端单方关闭                      |
| alg 混淆 / 弱 key                               | 伪造 / 降级                                 | 仅白名单非对称 alg；禁 `none` / 对称；校验 `jwk` 类型与曲线；key 大小 / 算法由服务端策略决定           |
| token 绑定 / refresh / 撤销不一致               | 旧 token 仍可用 / 刷新失败                  | 绑定写进权威 token 记录；refresh 轮换与撤销同路径；测试覆盖踢端 / 多标签 / key 丢失                    |
| 混用 Bearer 与 DPoP                             | 偷到 token 仍可按 Bearer 使用               | 对启用 DPoP 的端强制只接受 `Authorization: DPoP`；监控 Bearer 回落；灰度 / 回滚显式                    |
| 网关 / 代理剥头、缓存带 nonce 的响应            | 验签失败 / nonce 错配                       | 网关配置测试；`DPoP` / `DPoP-Nonce` 透传；响应缓存策略；CORS expose                                    |
| 四端实现不一致 / 小程序性能                     | 401 增多、体验下降                          | 试点先 Web/Desktop；统一 SDK 签名向量；小程序 benchmark / RNG 池 / 包体预算；灰度按端                  |
| 范围蔓延成「完整 OAuth」                        | 工期失控                                    | 明天只决定「是否做最小试点」；完整 RFC 9449 另立 ADR / 另排期                                          |
| 与 v2 两套随机数 / 重放缓存冲突                 | 排障困难、重复消费                          | 明确两个 nonce 的语义与 TTL；可由 DPoP `jti` 承担 token 层防重放、`X-Nonce` 承担请求层；文档与指标分清 |

## 6. 试点方案（供 2026-12-21 拍板）

### 6.1 选项

| 选项                                            | 内容                                                                                                                                                                                                                                                                                                                                                        | 建议                                                                                                                                                         |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **A. 不做**                                     | 维持现状：X-Sign v2 + 现有 CAP / Risk / device；DPoP 留作 P2 选项                                                                                                                                                                                                                                                                                           | **默认推荐**，除非用户把「token 被窃」列为主要风险或计划开放 OAuth API                                                                                       |
| **B′. refresh-token-only DPoP（首选最小试点）** | Web / Desktop + server；新 ES256 keypair；**所有向试点端签发 RT 的登录入口 + `/auth/refresh`** 带 `DPoP` proof（无 `ath`）；public client 的 **RT 绑定 `jkt`**（优先不改表：RT 载荷 / claim 或 Redis；不可行则加列 migration），刷新需同一 key proof；**AT 仍是短寿 Bearer**；X-Sign v2 / ticket / 响应签 / API 路径 / 网关全不动；feature flag；错误码复用 | 若用户想明天看到可运行结果：**首选此范围**；诚实写成「refresh token sender-constraining 试点」，不是 per-request PoP / 完整 RFC 9449；粗版 1–2 天 / 4–8 人日 |
| **B. 资源访问 DPoP-like**                       | 在 B′ 基础上再做 access token 绑定：`Authorization: DPoP` + 每请求 proof（`ath` MUST）+ AT `cnf.jkt`；需要 API 路径 / 网关 / CORS / 四端改造；保留 X-Sign v2                                                                                                                                                                                                | 仅当用户要求 access token 也 sender-constrained / 做 per-request PoP；**6–12 人日**（Web/Desktop + server，不含四端），范围明显更大（见 §6.3）               |
| **C. 完整 RFC 9449 + OAuth 兼容**               | OAuth 授权服务器 / token endpoint / metadata / 错误 / introspection / 客户端；四端 + 网关适配                                                                                                                                                                                                                                                               | **本轮不做**；另立 ADR，排期另议                                                                                                                             |

### 6.2 B′：refresh-token-only DPoP（首选最小试点） {#rt-only-pilot}

> **依据**：RFC 9449 §5 明确允许 AS 签发**不绑定 DPoP 的 access token**（`token_type=Bearer`）；对同时拿到 refresh token 的 public client，
> 这等于「**只把 refresh token 绑定到公钥**」，RFC 原文称其可在受保护资源尚未支持 DPoP 时提升安全姿态；同时，public client 在 token endpoint
> 出示有效 proof 时，签发的 RT **MUST** 绑定同一公钥，后续刷新必须同 key proof。Google OAuth 2026-10-15 的 DPoP 支持即此形态（先约束 refresh token，AT 仍 Bearer）。
> 这是**明天若要做、最现实的最小范围**。

**范围**

- 客户端：**新的** P-256 / ES256 keypair（Web / Desktop WebCrypto，non-extractable；小程序后续可走纯 JS ECC；现有设备 RSA-OAEP 不能用于签名）；私钥进存储槽。
- **覆盖所有会签发 RT 的登录入口（关键，防绕过）**：当前能拿到 RT 的不止 OPAQUE（OTP、OAuth、微信、QR exchange、device claim 等登录路径 + `/auth/refresh`）。
  试点端 / 账号策略下，**所有向 public client 签发 RT 的入口都必须要求 DPoP proof 并在 RT 上写 `jkt`**；否则攻击者走未覆盖入口即可拿到未绑定 RT，B′ 价值被打穿。
  D1 按实际 controller 路由清单列出全部签发 / 轮换 RT 的端点并逐个覆盖；未覆盖的入口在试点期对试点端**拒绝签发 RT**（或仅允许无 DPoP 旧端 + 明确记录缺口），不能默认放过。`htm=POST`。
- 只在**所有签发 RT 的登录入口 + `/auth/refresh`** 带 `DPoP: proof`：`typ=dpop+jwt`、`alg=ES256`、`jwk`、`jti`、`htm`、`htu`（各端点固定公共 URL，不含 query / fragment）、`iat`；
  server 下发 nonce 时带 `nonce`；**无 `ath`**（AT 不是 DPoP-bound）。
- 服务端：在登录 / 刷新链验证 proof；把 **public client 的 RT 绑定到 `jkt`**——**RT 主记录当前在 PG `auth_refresh_token`（无 `jkt` 列）**，优先不改表（在 RT JWT / 加密载荷携带 `jkt`，或 Redis `rt-jti → jkt` 映射；后者要与 PG 权威 / 清理一致）；
  不可行则**加列 migration**（+0.5–1 天；含实体 / 查询 / 清理 / 回滚）。刷新时必须带同一 key 的 proof；新 RT 继续绑定（RT 轮换 revoke-and-insert 时**继承 `jkt`**）；踢端 / 撤销 / 删设备时清理覆盖；
  **AT 仍是短寿 Bearer**，仍由现有 X-Sign v2 + ticket + 响应签保护；**不改** `Authorization: DPoP`、不加 per-request proof、不碰 X-Sign v2 / ticket / 响应签 / API 路径的 `htu`。
- 验证面只集中在登录 / 刷新端点（固定公共 URL，`htu` 风险显著小）；CORS 只涉及 token / refresh 端点；请求层几乎不改；网关 / 反代不改 API 路径。
- 不改 contract 错误码（优先复用现有 401xx / 登录错误）；**不预设「不做 DB migration」**：优先不改表（RT 载荷 / claim 或 Redis 映射），不可行则加列 migration（另计 0.5–1 天，走评审 / 回滚）。feature flag 默认关。
- **诚实口径**：这是 **refresh token sender-constraining 试点（DPoP-like，只约束 RT）**，不是 per-request PoP、不是完整 RFC 9449、不是「AT 被偷也没事」。
  偷到的 AT 在有效期内仍可按 Bearer 用；XSS / 活的恶意客户端仍可；它直接防的是「**长期 refresh token 被窃后的持久离线冒充**」。

**验收（草案）**

| 用例                                                                | 期望                                                                                        |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| 正常登录 / 刷新（带 proof）                                         | 通过；RT 记录绑定 `jkt`；AT 仍 Bearer，X-Sign v2 正常                                       |
| 偷到 RT 但无 key / 无 proof / 错 key / 错 `jkt` / 错 htu / 错 nonce | 刷新被拒（明确原因）；不签发新 token                                                        |
| 同 proof / `jti` 重放、并发                                         | 仅一路通过；TTL 覆盖窗口                                                                    |
| 刷新轮换：旧 RT 复用 / 新 RT 绑定 / 踢端 / 撤销                     | 旧绑定失效；新 RT 仍绑定；撤销后刷新失败                                                    |
| key 丢失（清数据 / 新设备）                                         | 重新登录 → 新 keypair → 新 RT 绑定；不永久锁死                                              |
| **任一签发 RT 的登录入口未覆盖 / 可绕过**                           | **拒绝签发 RT 或明确缺口并阻断**；不能通过未覆盖入口拿到未绑定 RT（D1 逐入口列清单 + 测试） |
| 无 `DPoP` 的旧客户端 / 非试点端                                     | 行为不变（feature flag 关）；开启试点后的端/策略可配强制；试点端未带 proof 的登录 → 拒发 RT |
| 全量回归                                                            | X-Sign v2 / ticket / 响应签 / 四端 API 请求均不受影响                                       |

**回滚**：关 feature flag（停止要求 RT proof / 绑定）；旧 RT 继续可用；若加了列 / migration 则回滚需按 migration 方案（保留列或回退）；指标按端 / 绑定状态 / 失败原因。

### 6.3 B：资源访问 DPoP-like（完整请求 proof）的范围与验收 {#pilot-acceptance}

> 仅当用户要求 **access token 也 sender-constrained / 做 per-request PoP** 时才做；在 B′ 基础上增加每请求 proof、`Authorization: DPoP`、AT `cnf.jkt`、
> API 路径 `htu`、CORS / 网关 / 请求层改造，范围明显更大；**6–12 人日**（Web/Desktop + server，不含四端）。

**范围**

- 只做已认证请求（pre-auth 登录链继续 v1/v2 + CAP / Risk / Device / PoP）。
- 只做 Web / Desktop（WebCrypto P-256；`@walnut/sign-sdk` / `@walnut/request` / adapter 试点）；miniapp / mobile 不动。
- 服务端：新增 proof 校验（不替代 `SignGuard` 的 X-Sign 校验），非对称公钥绑定与 nonce / 重放缓存（Redis，多实例正确）；
  `htu` 的 canonical 规则先固定为「客户端实际请求的对外 URL」并覆盖 desktop loopback / 反代场景。
- 绑定载体：优先 AT `cnf.jkt`（JWT 里加 claim）或 Redis `sid → jkt`；选一种并写清刷新 / 撤销量。
- 保留 `X-Sign` v2 全部行为；可配置「Bearer 禁用 / DPoP 必需」只对试点端生效；默认关闭（feature flag）。
- 不新增 contract 错误码 / 无需 DB migration（B 的 AT 用 `cnf.jkt` / Redis；**B′ 的 RT 绑定另见 §6.2**，可能涉及 RT 记录 / migration；优先复用现有 401xx 与结构化日志；具体码由 owner 定）。

**验收 / 测试矩阵（草案）**

| 用例                                                        | 期望                                                  |
| ----------------------------------------------------------- | ----------------------------------------------------- |
| 正常 proof + X-Sign v2                                      | 200；`jkt` 与 token 绑定一致                          |
| 缺 `DPoP` 头 / `Authorization: Bearer` 回落到试用 DPoP 的端 | 拒绝（401，明确原因），不得静默当 Bearer 放过         |
| `htm` / `htu` / `iat` / `ath` 不符                          | 拒绝；`htu` 忽略 query 但 path / host 要一致          |
| 同一 proof 重放（同 jti）                                   | 拒绝；并发同 jti 只过一路                             |
| 错 `cnf.jkt`（用另一 key 的 proof）                         | 拒绝                                                  |
| 无 nonce / 错 nonce / 过期 nonce                            | 按策略 `use_dpop_nonce` + 新 nonce 重试一次；不得降级 |
| `alg=none` / 对称 alg / `jwk` 含私钥 / 非 dpop+jwt typ      | 拒绝                                                  |
| 跨 token 使用 proof（ath 不匹配）                           | 拒绝                                                  |
| 刷新：RT 绑定 / 新 AT 绑定 / 撤销 / 踢端                    | 旧绑定失效；刷新后仍一致                              |
| 桌面 loopback / 反向代理 / 多域名 / 路径前缀                | `htu` 一致、通过；不一致时明确诊断                    |
| 原 v2 回归                                                  | 全绿；未启用试点的端 / 端不受影响；开关回滚后恢复基线 |

**回滚**：feature flag 关闭 DPoP 校验 / `Authorization: DPoP` 限制；保留现有 Bearer + X-Sign v2 路径；无需 DB / wire 回滚（若用 AT claim，注意旧 token 仍有效窗口）；
指标按「端 / 绑定状态 / 失败原因」打点并 watch。

## 7. 待用户拍板 / 未决

1. **明天是否做**：A 不做 / **B′ refresh-token-only 最小试点** / B 资源访问 DPoP-like / C 完整 RFC 9449？
   （建议 A，或若明天要动手 → **B′**；B 仅当要求每请求 PoP；不做 C）
2. 若做 B′：是否接受「**所有签发 RT 入口 + `/auth/refresh`** 绑定 RT；AT 仍 Bearer + X-Sign v2；不改 API / 网关 / 四端全量；不改错误码；RT 绑定优先不改表、不可行则 migration；feature flag」的范围与粗版 1–2 天 / 4–8 人日？
   若做 B：在 B′ 上再加 `Authorization: DPoP` + 每请求 proof + API 路径 `htu` 是否接受？
3. token 绑定载体：B′ 的 RT 绑定写 DB 还是 Redis；刷新轮换 / 踢端 / key 丢失恢复策略。B 的 AT `cnf.jkt` vs Redis `sid → jkt` 另议。
4. `htu` 的 canonical 对外 URL 规则：B′ 只需 token / refresh endpoint（固定公共 URL）；B 还需覆盖 API 路径 / 反代 / 桌面 loopback。
5. 是否允许 `Authorization: DPoP` 与既有 `Bearer` 并存（B 才涉及）；B′ 的 AT 仍是 Bearer。
6. 错误码：复用 40112 / 40113 等，还是新增 401xx（本轮不改 contract）。
7. 和 X-Sign v2 的重放 / nonce 职责划分；是否需要「`jti` 由 token 层、`X-Nonce` 由请求层」双缓存。
8. 与 per-session 非对称 / RFC 9421 的关系：DPoP 试点是否可以顺手验证 P-256 会话密钥底座，还是保持独立？

## 8. 来源

- [RFC 9449 — OAuth 2.0 Demonstrating Proof of Possession (DPoP)](https://www.rfc-editor.org/rfc/rfc9449)（2023-09，Standards Track；正文依据）
- [RFC 9700 — Best Current Practice for OAuth 2.0 Security](https://www.rfc-editor.org/rfc/rfc9700)（2025-01；sender-constrained token 建议）
- [RFC 9807 — The OPAQUE Augmented Password-Authenticated Key Exchange (aPAKE) Protocol](https://www.rfc-editor.org/rfc/rfc9807)（2025-07，IRTF Informational）
- [RFC 7638 — JSON Web Key (JWK) Thumbprint](https://www.rfc-editor.org/rfc/rfc7638) · [RFC 7515 JWS](https://www.rfc-editor.org/rfc/rfc7515) · [RFC 7517 JWK](https://www.rfc-editor.org/rfc/rfc7517) · [RFC 7519 JWT](https://www.rfc-editor.org/rfc/rfc7519)
- [RFC 8705 — OAuth 2.0 Mutual-TLS Client Authentication and Certificate-Bound Access Tokens](https://www.rfc-editor.org/rfc/rfc8705)
- [RFC 9110 — HTTP Semantics](https://www.rfc-editor.org/rfc/rfc9110)（`WWW-Authenticate` 等）
- [Google Developers Blog — Announcing DPoP Support for Google OAuth: Securing Refresh Tokens](https://developers.googleblog.com/en/announcing-dpop-support-for-google-oauth-securing-refresh-tokens/)（2026-10-15）
- [Spring Security 7 — Server-Side DPoP and Token Exchange（InfoQ）](https://www.infoq.com/articles/spring-security-7-server-side-dpop-token-exchange/)（2026；Spring Security 6.5 已 GA DPoP）
- [OpenID Foundation — FAPI 2.0 Security Profile](https://openid.net/specs/fapi-2_0-security-profile.html)（sender-constrained token 要求）
- 本仓：[请求签名与反爬行业调研（2026-12-19）](./request-signing-and-anti-abuse-research-2026-12-19.md) · [OPAQUE 认证](../shared/opaque.md) · [请求签名加固计划](../plans/request-signing-hardening-plan.md)

> 外部资料为公开来源；采纳 / 实现前需再次核对版本、规范更新与许可证。本文不构成对任何第三方库 / 产品的选型承诺。
