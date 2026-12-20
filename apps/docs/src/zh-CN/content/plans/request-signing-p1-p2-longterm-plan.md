# 请求签名 P1/P2 与长期路线：per-session 非对称 · DPoP · RFC 9421 · mTLS · 开源自托管 · R1b（2026-12-20）

> **定位**：把「本轮不做、但需要说清怎么做 / 什么时候才值得做」的路线收在一页：**per-session 非对称密钥**、
> **mTLS**、**采用阶段与触发条件**、**P2 开源自托管反滥用（不做云第三方）**、**R1b 权限范围（仅文档、待用户拍板）**。
> **状态**：**本文的长期候选（per-session 非对称 / DPoP / RFC 9421 / mTLS / 开源自托管 / R1b）仍是调研 / 计划、未实施**；Round7 P0（Sign v2 / ticket / 响应签名 / R2-B）**已落地**（收口 `b6c56772`）；
> **Round8（2026-12-20）** 落地 P1 中的 v1 sunset / SEC-5 / OTP-only 改密 reauth proof（仅无可用 step-up 方式时）/ sign 指标等收尾项（见 §3.1 与 [Round7 实现摘要 §13](../monorepo/round7-signing-hardening.md)），其余 P1 残余见 §3.1，仍不写成已实现。本文不把任何候选写成已实现、必选或承诺。
> **专项文档**：
> [DPoP 调研](../industry-research/dpop-rfc9449-research-2026-12-20.md) · [DPoP 计划（Round8 决策：A 暂不立项；B′ 条件触发）](./dpop-rfc9449-adoption-plan.md) ·
> [RFC 9421 调研](../industry-research/rfc9421-http-message-signatures-research-2026-12-20.md) · [RFC 9421 迁移计划（后续架构升级选项）](./rfc9421-http-message-signatures-migration-plan.md) ·
> [开源自托管反滥用调研](../industry-research/self-hosted-open-source-anti-abuse-research-2026-12-20.md) ·
> [四端 SDK 架构与 Sign v2 数据流](./request-signing-architecture.md) ·
> [请求签名加固计划](./request-signing-hardening-plan.md) · [ADR 0054（Accepted）](../adr/0054-request-signing-hardening-v2-and-device-proof.md)。

## 0. 结论速览（先看这张表）

| 候选                                                                                                              | 属于                            | 建议阶段                                                                            | 一句话结论                                                                                                                                                                                                                                                       |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| per-session 非对称密钥（P-256 / Ed25519）                                                                         | 请求签名 / token 绑定           | **P2 / 长期**，条件触发                                                             | 长期最值得保留的「共享 secret 不落客户端」方向；但**不是** P0/P1 默认项。先在 Web / Desktop + server 做 P-256 试点，复用 PoP 模式，别把设备 RSA 基建说成已实现                                                                                                   |
| RFC 9449 DPoP                                                                                                     | OAuth token sender-constraining | **Round8 决策（2026-12-20）：A 暂不立项；B′ 条件触发、不排期**；完整 RFC 9449 属 P2 | 解决「token 被偷后还能不能用」；**不覆盖 body / headers**，不能替代 X-Sign v2；无 OAuth AS、无外部互通需求、无量化 RT 窃取事件。B′ 只把 public client 的 RT 绑到 P-256 公钥、AT 仍短寿 Bearer；触发后再评估。专项见 [DPoP 计划](./dpop-rfc9449-adoption-plan.md) |
| RFC 9421 HTTP Message Signatures（+ RFC 9530 Content-Digest）                                                     | 标准化 HTTP 消息签名格式        | **Round8 决策：A 暂不立项；Profile 迁移条件触发、不排期**（18–37 人日）             | 可以替代自定义 `X-Sign` canonical 与响应签名格式，但需要先定 profile（覆盖组件 / 参数 / 密钥 / 重放），迁移不是改头名；内部四端闭环、无外部互通需求时不为了「标准」重写。专项见 [RFC 9421 迁移计划](./rfc9421-http-message-signatures-migration-plan.md)         |
| mTLS                                                                                                              | 传输层客户端证书                | **仅特定场景**（server-to-server / 企业内网 / 托管桌面）；**不是四端主路径**        | 与请求签名互补，不替代每请求完整性；浏览器 / 小程序 / 普通移动端不可行或成本过高                                                                                                                                                                                 |
| 开源自托管反滥用（Cap / Anubis / ALTCHA / mCaptcha / CrowdSec / Coraza / ModSecurity+CRS / BunkerWeb / SafeLine） | P2 反自动化 / 边缘              | **P2，有真实滥用再做**；只选开源自托管，**不做云第三方**                            | 现有 Cap（cap.js）就是自托管 PoW，先把它用足；按层选一个，避免 PoW + CAPTCHA 叠床架屋；自托管≠零成本                                                                                                                                                             |
| R1b 权限范围（app realm 是否授 `app:shared:ali:sts` / `app:shared:vendor:keys`）                                  | 权限 / 治理                     | **待用户拍板；本轮不改权限**                                                        | 现状：同 controller 跨 realm、app realm 默认拒绝、可显式授予；F-12 Ali STS 范围、native 加密响应能力、旧库 `db:seed:pg` 重播是前置；**建议继续默认拒绝**，除非有明确 app 端用例                                                                                  |
| 云 WAF / DataDome / Akamai / HUMAN / Kasada / 云验证码                                                            | P2 第三方                       | **明确不做 / 不在评估范围**                                                         | 用户已明确不要云端第三方；本文只评估开源且可自托管方案                                                                                                                                                                                                           |

**一句话阶段观**：**P0 的 HMAC v2 是当前最高性价比**；P1 先闭合 R2-B、设备 key 绑定、native v2、风险阶梯等真实残余；
**per-session 非对称 / DPoP / RFC 9421 / mTLS 都是「有触发条件才立项」的长期选项，不是 roadmap 上必须依次做完的任务**；
开源自托管反滥用只在有真实滥用且自研 CAP / Risk / 限流不足时，按层小步接入。

## 1. per-session 非对称密钥设计评估 {#per-session-asym}

### 1.1 是什么、不是什么

**候选方案**：客户端在会话建立时生成一对非对称密钥（首选 **P-256 ECDSA**；Ed25519 作为候补，按四端运行时支持度评估）；
**公钥登记 / 绑定到会话或 token**，此后每个请求用**私钥签名**，服务端用**公钥验签**。请求完整性不再依赖「客户端与服务端共享的
HMAC secret」（`aesKey` / `sessionKey` 派生量）。

- **不是**「已有设备 RSA 就自动成立」：设备 RSA 现在是**设备级**（30 天）密钥，用于 PoP 与包裹 `aesKey`；
  请求签名仍是 `sessionKey` + `aesKey` 的 HMAC。两者是不同生命周期、不同用途的密钥；**现有设备 RSA 是 RSA-OAEP 解密 / 包裹密钥，不能直接用于签名**
  （RSA-OAEP 不是签名算法，WebCrypto 的非可导出句柄也只暴露 OAEP 用途）；若走非对称请求签名，需要**新的签名密钥对**（P-256 / Ed25519）与新的签名原语。
- **不是** OPAQUE：OPAQUE（RFC 9807）是口令登录的 aPAKE；它不提供「每请求私钥签名 / token key binding」。
- **不是** DPoP 本身：DPoP（RFC 9449）是 OAuth token 的 sender-constraining **标准 profile**；per-session 非对称是它底层的密钥与证明原语。
  我们可以用「类 DPoP 的 proof」而不做完整 OAuth，也可以只做自定义请求签名 + token `cnf` 绑定；两者不是同义词。
- **不防** XSS / 同源脚本 / 本机恶意程序：密钥在客户端上下文里，脚本可调用；它改善的是**token / 共享 secret 被导出后的可滥用性**、
  服务端只存公钥后的拖库面、以及跨设备重放面，不是「防逆向」。

### 1.2 已有基建（事实）与真实缺口

**已有（不要写成没有）**

| 基建                  | 现状                                                                                                                                                                                                                                                           | 能复用什么                                                                                          |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| 设备 RSA 密钥对       | Web / Desktop：IDB non-extractable；miniapp：纯 JS `node-rsa` PKCS#8 经 storage-sdk v2 AES-GCM+AAD 包裹（同沙箱 best-effort）；mobile：WebCrypto 生成 + Keystore AES 包裹（**API 35+ 真 Keystore RSA 未做**）。**它是 RSA-OAEP 解密 / 包裹密钥，不能用于签名** | 密钥生成、加密槽、`RsaProvider` 的「WebCrypto 优先 + 纯 JS 兜底」模式；签名密钥需另生成             |
| R2 PoP 握手           | `POST /security/sign/challenge`（120s 一次性、`GETDEL`）→ `POST /security/sign/initial`（首次与 `force` 都要新私钥 PoP）；四端开放；admin/desktop 用签名 `DEVICE_ID` cookie，native 登录后必须有效 AT + `x-device-id` 绑定                                     | 挑战 / 一次性消费 / 公钥指纹绑定 / 幂等与 force 的**服务端模式**；`R2-B`（旧钥 proof）Round7 实施中 |
| `aesKey` 信封与双因子 | `/security/sign/aes-key` 用客户端 RSA 公钥 RSA-OAEP 包裹 `aesKey`；已登录 `HKDF(SHA256(sessionKey), salt=aesKey, info)` → HMAC                                                                                                                                 | `aesKey` / `sessionKey` / `exportKey` 的职责分离沿用；v2 `kReq` / `kResp` 已按 purpose / epoch 分域 |
| 存储与 SDK            | `@walnut/storage-sdk` 加密槽 / `kid` / rotation；`@walnut/auth-sdk` signMaterial 协调；`@walnut/request` 自愈与重放预算；`@walnut/crypto-sdk` 的 RSA / AES / KDF                                                                                               | 新会话密钥的存储槽、清理时机、401xx 自愈与回滚开关可沿用同一套端口与预算                            |

**真实缺口（实现前必须先补）**

- 没有「per-session 非对称 keypair」的生成 / 生命周期 / 多标签协调；现有设备 RSA 是 30 天设备级，不是会话级。
- 没有「会话公钥登记 / 绑定」端点与存储模型；没有 `sid → 公钥 / jkt` 的权威映射，也没有换钥 / 吊销 / 恢复流程。
- 没有 **token key binding**：当前 AT 是自定义 JWT（HS256，无 `cnf`）；RT 绑定 `sid/jti`，但不绑定客户端公钥。
- 没有非对称**请求验签器**（SignGuard 只验 HMAC）与对应的 canonical / 版本 / 响应签方案。
- `@walnut/crypto-sdk` 当前公开原语以 AES-GCM / RSA-OAEP / RSA-PSS 为主，**没有 P-256 / Ed25519 签名原语**；
  `@walnut/sign-sdk` 只有 HMAC / HKDF 与 v1 / v2 设计，没有 ECDSA / EdDSA signer 与 JWK / 公钥序列化。
- miniapp 没有 `crypto.subtle`；纯 JS ECC 依赖（如 `@noble/curves` 等）与性能 / 包体 / RNG 尚未选型与实测。
- 响应签名未定义非对称方案：客户端用私钥签请求 ≠ 服务端能签响应；需要服务端签名密钥（客户端固定公钥 / 证书）或 ECDH 派生共享响应 key，二者都是新设计。
- 设备 RSA 私钥保护边界仍在：Web non-extractable 只防导出、不防同源脚本调用；miniapp 同沙箱；mobile 真 Keystore RSA 未做。

> **结论**：`已有设备 RSA / PoP / RSA 信封基建 ≠ 已实现 per-session 非对称请求签名`。可以复用**模式与底座**，
> 但密钥模型、注册、token 绑定、验签器、轮换与四端适配都是新工作。

### 1.3 目标流程（设计候选，未实施）

```mermaid
sequenceDiagram
    autonumber
    participant C as 客户端<br/>sign-sdk + crypto-sdk + storage-sdk
    participant S as 服务端<br/>Sign / Session / 密钥登记（设计）
    participant K as 会话与公钥记录<br/>Redis / 会话存储（设计）

    Note over C,K: 登录后建立 per-session 非对称密钥（设计 · 未实施）
    C->>C: 生成 P-256 / Ed25519 keypair<br/>私钥进 non-extractable / Keystore / 加密槽
    C->>S: 申请会话密钥挑战（登录后，AT + 设备绑定）
    S->>K: 写一次性 challenge（绑定 sid / deviceId / 公钥指纹）
    S-->>C: challenge（nonce）
    C->>S: 提交会话公钥 + 用私钥签名的 challenge（PoP）
    S->>S: 验签 → 绑定 sid ↔ 公钥 / jkt
    S->>K: 写会话公钥映射（随会话过期 / 撤销）
    S-->>C: 绑定成功（AT 可含 cnf / 会话密钥指纹）
    C->>S: 请求 + 每请求签名（method / path / query / body digest / timestamp / nonce / kid）
    S->>K: 按 sid / kid 取公钥（或从 AT cnf 解析）
    S->>S: 验签 + 时间窗 + nonce + 会话 / 设备绑定
    S-->>C: 业务响应（响应签方案另定）
```

**关键设计点（待 PoC 定稿，不在本轮拍死）**

1. **注册 / 绑定**：
   - 倾向「登录后、用已认证会话 + 设备绑定」登记会话公钥；按现有 PoP 模式做一次性 challenge（server nonce → 客户端签名 / 证明持有）。
   - **不能直接复用现有 `/security/sign/challenge`**：它是 RSA-OAEP 解 nonce 的挑战，P-256 / Ed25519 自然形态是「签 server nonce」；
     可复用 `GETDEL` 一次性、公钥指纹绑定、过期与限流的**模式**，但协议与 DTO 要新做。
   - **`/sign/initial` 也不等于会话公钥登记**：它登记设备 RSA 公钥、按 `deviceId` 绑定、30 天；会话密钥需要按 `sid` 绑定、随会话 / 登出 / 踢端失效。
   - token key binding 两种载体：AT 里放 `cnf`（如 `jkt` / 公钥指纹，需在 JWT 验签与刷新链消费）；或 Redis 里维护 `sid → 公钥 / 指纹` 权威映射。
     两者都要处理 refresh 轮换、踢端、撤销、多标签、`sid` 复用与旧 AT 仍有效窗口（当前 RT 轮换不使旧 AT 失效 —— 见 [架构待办](../monorepo/architecture-todo.md)）。
2. **与设备 RSA / PoP 的关系**：**建议分工不合并**——设备 RSA 继续负责设备身份、PoP 与（如仍需要）`aesKey` 包裹；会话密钥只负责请求签名。
   也可选择「用设备 RSA 直接签请求」（省一套生命周期），但那就不是 per-session，且 RSA 验签成本 / 30 天 TTL / 换钥语义都不同，不建议作为首选。
   可在登记会话公钥时用设备密钥做一层签名，形成「设备 → 会话」授权链（PoC 再定）。
3. **与 `aesKey` / HKDF / v2 的关系**：
   - 请求签改非对称后，`kReq` 不再必需；`aesKey` 可继续用于字段信封 / HKDF（若保留 v1 / v2 兼容）与设备因子；`sessionKey` 继续服务 v1 / v2 与旧端兼容窗口。
   - **响应签不能自动继承**：可选（a）仍用 `kResp` 的 HMAC（客户端与服务端仍共享派生 secret，只解决请求侧私钥不共享）；
     （b）服务端用独立签名密钥签响应、客户端预置公钥验签；（c）ECDH（客户端会话私钥 + 服务端公钥）派生响应 key。三者成本 / 密钥生命周期不同，PoC 必须明确。
   - 版本：建议新增 **v3 或显式 scheme 字段**（如 `X-Sign-Version: 3` / `alg`），与 v2 **双读、不静默降级**；未登录 / pre-auth 继续 v1/v2，会话密钥只作用于已认证请求。
4. **轮换 / 撤销 / 恢复**：
   - 每次登录 / refresh 是否轮换密钥、还是同 `sid` 内复用，需拍板；倾向「每个会话一对、登出 / 撤销即失效、新登录新密钥」。
   - 丢失私钥（清站点数据 / 重装 / 多标签竞争）时：不能锁死用户；应允许「已认证重新登记」或重新登录（与 R2-B 的恢复路径同思路）。
   - 旧请求自愈（40112 / 40113 / 40102 / 40122）要能表达「密钥不匹配 / 已撤销 / 需重登记」，**不新增 contract 错误码**前先复用现有码并由 owner 定稿。
   - 旧设备 / 旧端 v1/v2 流量与 sunset 仍需同一套版本治理和指标，不能假设「上非对称就立刻退 HMAC」。

### 1.4 小程序无 `crypto.subtle` 的纯 JS 方案与成本

- **可选依赖**（需在实施前核实版本、许可证、维护与供应链；本轮未引入）：
  - `@noble/curves`（纯 JS，支持 P-256 / Ed25519；通常配合 `@noble/hashes`）是候选；**不要**用 `node-rsa` 做 ECC（它只做 RSA）。
    引入前确认许可证（MIT 类）、最近发布 / 安全公告、是否满足小程序构建与代码审计要求。
  - Web / Desktop 优先用 **WebCrypto**（P-256 ECDSA 兼容面最广；Ed25519 需按运行环境版本核实），移动 WebView 也优先 WebCrypto；
    无 subtle 的小程序才落纯 JS。保持 `RsaProvider` 同样的「`prefer` + 显式 fallback + 失败不降级」模式。
- **随机源**：必须用 `wx.getRandomValues` 预取池（Round6 RSA 已有 256 KiB 池与不足 fail-closed 的先例），**绝不**回落 `Math.random`。
- **性能 / 包体**：Ed25519 / P-256 的密钥与签名远小于 RSA-2048（更利于小程序存储与传输）；但纯 JS ECC 的 keygen / sign 开销、
  包体增量、主包预算必须实测（与 Round6 的 `node-rsa` 纯 JS 路径同法做 benchmark）；低端机每请求签名延迟要设验收阈值。
- **私钥保护**：miniapp 仍只能把私钥经 storage-sdk v2 AES-GCM+AAD 包裹在同沙箱（best-effort，非 OS Keystore）；
  mobile 可放 Keystore 包裹槽；Web non-extractable。**同沙箱不防 XSS / 恶意脚本**，只改善静态导出与服务器拖库面。
- **本地存储 / 多标签**：Web 需要 IDB 存 non-extractable 会话私钥 + Web Locks 协调轮换；sessionStorage 存不了 CryptoKey；
  miniapp 单运行时；mobile 单 WebView。多标签 / 并发刷新与 v2 signMaterial 的串行逻辑要一起设计。

### 1.5 与 DPoP 的区别 / 联系（避免混写）

| 维度           | per-session 非对称（本节的通用原语）                                    | RFC 9449 DPoP（标准 profile）                                                                                                                                                                             |
| -------------- | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 解决的问题     | 请求由持有会话私钥的一方发出；服务端只存公钥；可配合 token 绑定         | 让 OAuth access / refresh token **sender-constrained**：token 偷走但没有私钥也用不了                                                                                                                      |
| 签名覆盖       | 由我们定义（通常含 method / path / query / body digest / 时间 / nonce） | proof 头含 `typ=dpop+jwt`、`alg`、`jwk`；claims 含 `htm`、`htu`（去掉 query / fragment）、`iat`、`jti`；**受保护资源访问时 `ath` MUST**；`nonce` 仅在 server 下发时 MUST；**不含 body / headers 完整性**  |
| 是否依赖 OAuth | 不必须（可用于当前自定义 JWT 体系）                                     | 是 OAuth 2.0 扩展：token endpoint、`token_type=DPoP`、`Authorization: DPoP`、`cnf.jkt`（或 introspection）等；**DPoP 本身不是 client authentication，也不是认证 / 授权机制**；自定义 API 只能叫 DPoP-like |
| 与 `X-Sign` v2 | 可替代 / 补充请求 HMAC（需新 canonical 与 verifier）                    | **不能替代** X-Sign v2 的 body 覆盖；只能与它叠加或另做带 `ath` 的扩展 proof                                                                                                                              |
| 推荐度         | 长期核心候选，条件触发；先 Web/Desktop P-256 试点                       | 若重点是「token 被偷」或未来开放 OAuth API，优先用标准 DPoP；详见 [DPoP 调研](../industry-research/dpop-rfc9449-research-2026-12-20.md)                                                                   |

### 1.6 成本 / 风险 / 建议

**粗估（推断，非承诺；不含外部合规 / 真机）**

| 范围                                                                                                             |           粗估 | 说明                                                                    |
| ---------------------------------------------------------------------------------------------------------------- | -------------: | ----------------------------------------------------------------------- |
| Web / Desktop + server 的 P-256 单端试点（会话 keypair、登记 / PoP、AT `cnf` 或 sid 映射、验签器、feature flag） |      8–15 人日 | 不含四端、不含响应签、不含完整轮换 / 恢复；可先只做「登录后已认证请求」 |
| 四端接入（miniapp 纯 JS ECC、mobile、多标签 / 刷新 / 恢复）+ 轮换 / 撤销 / 灰度 / 测试向量                       |     20–40 人日 | 依赖上面试点结论；含跨端 E2E 与旧端兼容窗口                             |
| 若同时要响应签（服务端签名密钥或 ECDH）或叠加 DPoP / RFC 9421                                                    | 另加 8–20 人日 | 需单独设计评审；不是简单加一个 header                                   |

**主要风险**：会话密钥丢失 / 多标签竞态导致误锁；token 绑定与刷新 / 撤销链不一致；四端 ECC 支持与性能；服务端验签 CPU 与高并发；
`@noble/curves` 等第三方供应链与包体；旧端 / 旧 APK 共存；「上了非对称却仍共享 `aesKey` / `sessionKey`」造成安全叙事夸大；
测试向量与 canonical 跨端不一致（v2 已有此风险，非对称下签名算法变多更难）。

**建议**：**不做为首版 / P0 / P1 默认项**；作为 **P2 / 长期**候选。触发条件（任一成立再立项）：

1. 威胁模型把「共享 secret 被提取 / 服务端拖库后仍能伪造请求 / 合规要求密钥不共享」列为主要风险；
2. 决定采用 DPoP 或 RFC 9421 + 非对称密钥，需要先有会话密钥底座；
3. v2 + R2-B + 设备 key 绑定稳定后，希望进一步降低客户端共享密钥暴露面。

试点顺序建议：**先 Web / Desktop（WebCrypto P-256）→ server 验签 + 会话绑定 + 灰度 → 再 miniapp / mobile**；
与 v2 双读，不静默降级；先写 ADR / 安全评审再写代码。**不要**为了「四端一致」在设备 RSA 之外再叠一套无明确收益的密钥。

## 2. mTLS 设计评估 {#mtls}

### 2.1 概念与流程

mTLS = 双向 TLS：服务端在 TLS 握手里通过 `CertificateRequest` 要求客户端出示 **X.509 客户端证书**，客户端发送证书与
`CertificateVerify`（对握手 transcript 的签名），服务端校验证书链、有效期、用途（`clientAuth` / EKU）、吊销状态，并把证书身份
（Subject / SAN / SPIFFE ID 等）映射到应用主体。它证明的是**这条 TLS 连接的另一端持有某张证书的私钥**。

- **证书生命周期**：Root CA（离线）→ Intermediate CA → 签发客户端证书（CSR；可由企业 MDM / 内部 PKI / EST / ACME 类流程）→
  到期前续期 / 轮换 → 吊销（CRL / OCSP / OCSP stapling；或短寿命证书降低吊销压力）→ 审计与清退。
  私钥应在 OS keychain / TPM / Keystore / 安全芯片中，尽量不可导出；证书身份与授权（RBAC / scope）分离。
- **OAuth token 绑定**（RFC 8705）：mTLS 客户端认证可把 token 绑定到证书指纹（`cnf.x5t#S256`），防止 token 被换一个连接使用。
- **OCSP / 隐私**：在线 OCSP 会暴露「谁在访问」；可用 OCSP stapling / CRLite / 短寿命证书；CRL 分发与可用性要设计；
  Web 端不要做证书 pinning（会破坏轮换与 CT 生态）；服务端证书仍用公共信任 + CT + HSTS。

### 2.2 四端可用性差异（为什么不能当主路径）

| 载体                        | 客户端证书可用性                                                                                                          | 结论                                                                          |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| 公共 Web（admin-web 对外）  | 浏览器可从 OS 证书库选证书，但选择 / 续期 UX 依 OS / 浏览器而异，普通用户无证书；企业托管设备可由策略预装                 | 不适合作为四端主路径；企业内网 / 托管管理端可评估                             |
| Desktop（Electron 壳）      | 主进程 / Node TLS 可加载客户端证书；但私钥保护、系统证书库集成、轮换与跨平台差异需自建；渲染层 `fetch` 不自动带客户端证书 | 仅「托管桌面 / 企业内网」场景可评估（OS 证书库 + loopback 代理 / 主进程 TLS） |
| Miniapp                     | 微信网络栈不提供通用客户端证书注入；无法要求用户装证书                                                                    | **不可行**（不要设计进主路径）                                                |
| Mobile（Capacitor WebView） | WebView `fetch` 默认无客户端证书选择；需原生 HTTP 栈 / 自定义 TLS 与 Keychain / Keystore 集成，成本高                     | 仅企业托管 App 可评估；不作为消费端主路径                                     |
| Server-to-server            | Kubernetes / service mesh（Istio / SPIRE 等）或 Nginx / Envoy 原生支持 mTLS；证书自动化成熟                               | **最合适**：内部服务、第三方 B2B API、批处理任务                              |

### 2.3 适用场景与与请求签名的互补

- **适合**：server-to-server（内部服务 / 第三方 B2B）、企业内网 / 托管设备的桌面管理端、已有 PKI 的组织、需要强客户端身份且能集中运维证书的场景。
- **不适合**：面向公众的四端主路径、小程序、普通移动端、无 PKI 的小团队、频繁变化的客户端集合。
- **互补而非替代**：mTLS 是**连接级**身份；不覆盖 method / path / body / 每次请求的 nonce，也不天然绑定「这一次操作」。
  TLS 在网关终结时，mTLS 只在「客户端 ↔ 网关」一段成立；要端到端需网关重新发起 mTLS 或应用层再签名。
  与 DPoP / RFC 9421 / 请求签名叠加时：mTLS 管「谁连上来」，请求签名 / DPoP 管「这条请求 / 这个 token 是否被改、被重放」。
- **成本**：CA 运维（签发 / 续期 / 吊销 / CRL / OCSP）、证书分发与设备管理、网关与证书链支持、排障（证书过期 / 错 CA / 主机名）、
  私钥保护、监控与告警、应急吊销；组织成本通常高于技术成本。

**建议**：**不是四端主路径**；列为特定场景候选（P2 / 长期）。若未来有「内部服务 / B2B / 托管桌面」需求，再单独立项并评估 PKI（或
service mesh / 托管 PKI）与证书轮换；不建议为此改造四端客户端或把 mTLS 写进用户端登录流程。

## 3. 采用阶段与触发条件 {#adoption-stages}

| 候选                                                                       | 层级                            | 建议阶段                                                  | 触发条件                                                                    | 不建议的场景                                           |
| -------------------------------------------------------------------------- | ------------------------------- | --------------------------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------ |
| P0：Sign v2 / ticket / 响应签 / R2-B                                       | 请求完整性 + 服务端 challenge   | **Round7 已落地；Round8 已收尾 v1 sunset / SEC-5 / 指标** | 已由用户方向确认；见 [计划](./request-signing-hardening-plan.md)            | —                                                      |
| P1：设备 key 绑定、riskRef、error 响应签、批量 ticket、WebAuthn step-up 等 | 请求完整性 + 风控               | **Round8 部分实施；其余 P1，视拍板**                      | 现有计划 §4.2 与 §3.1；先 v2 稳定                                           | 不要与 P2 标准迁移同时开工                             |
| per-session 非对称密钥                                                     | 请求签名 / token 绑定           | **P2 / 长期**，条件触发                                   | 共享 secret 提取 / 服务端拖库 / 合规「密钥不共享」；或 DPoP / RFC 9421 需要 | 当前无此威胁、或只想要「更花哨的签名」                 |
| RFC 9449 DPoP                                                              | OAuth token sender-constraining | **Round8 决策：A 暂不立项**；B′ 条件触发                  | token 被窃 / 开放 OAuth API / FAPI 类要求；仅做最小试点也需安全评审         | 想用它替代 body 完整性签名；无 OAuth 或 token 窃取威胁 |
| RFC 9421 + RFC 9530                                                        | 标准 HTTP 消息签名格式          | **Round8 决策：A 暂不立项**；条件触发                     | 需要与第三方 / 网关 / 标准生态互通，或要统一标准签名格式；v2 稳定后         | 仅内部四端、无互通需求时为了「标准化」重写             |
| mTLS                                                                       | 传输层客户端身份                | 特定场景（S2S / 企业 / 托管桌面）                         | 有 PKI / 企业 MDM / 内部服务网格；第三方 B2B 要求                           | 面向公众的四端主路径、小程序、普通移动端               |
| 开源自托管反滥用                                                           | 反自动化 / 边缘                 | **P2，有真实滥用再做**                                    | CAP / Risk / 限流不足且能承担运维；**只选自托管开源**                       | 没有滥用数据时先叠一堆网关；任何云端第三方（明确不做） |
| R1b 权限范围                                                               | 授权                            | **用户拍板前维持现状**                                    | 应用侧有明确 app realm 用 STS / vendor keys 的需求，且 F-12 / 加密响应对齐  | 仅为「以后可能用」就默认授予高价值云凭证               |

### 3.1 Round8 P1 实施状态（2026-12-20）

> 以 Round8 实际代码为准（PR #41 已合入 `b6f10573`）；「已做」只列真实落地，未落地的留在「仍缺」。**Round9 / 0.3.1** 追加 admin 启动期 stale device 自愈（40667 → 重建设备身份重试一次）与线上探测，见 [Round7 实现摘要 §14](../monorepo/round7-signing-hardening.md)；其余 P1 的 ROI 排序见同页 §14.3，本轮未另立项。

| P1 项（[hardening-plan §4.2](./request-signing-hardening-plan.md)） | Round7 后                                          | Round8 实际 / 仍缺                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R2 残余（旧钥 proof / reset）                                       | 已实施                                             | 维持（reset fresh-login 仍要求 MFA 已验；内联凭据有效）                                                                                                                                                                                                                                                                                                                                                                              |
| native v2                                                           | 已实施                                             | 维持；API spec / server-e2e / E2E 协议客户端由 v1 迁 v2（v1 负路径仅显式 dual/off 或断言 40112）                                                                                                                                                                                                                                                                                                                                     |
| v1 sunset / `minVersion=2`                                          | 未实施（默认 dual）                                | **已做**：`SIGN_V2_MODE` 默认 `required`（v1 已签名端点 40112）；`dual` / `observe` / `off` 仅显式回滚 / 兼容测试开关；v1 解析保留用于回滚，不删除                                                                                                                                                                                                                                                                                   |
| SEC-5（先记 nonce 后验签；challenge 无前置限流）                    | 残余                                               | **已做**：v1 / v2 nonce 移至验签通过后 `SET NX` 记录（无效签名不写 nonce；并发同 nonce 仍只一路成功）；`POST /security/sign/challenge` 限流 20 次 / 60s / IP → 42900（`SecuritySignSettingService` + `@WalnutAdminDecoratorThrottle`）                                                                                                                                                                                               |
| OTP-only app 用户改密 40000 `noVerifyMethodAvailable`               | 产品缺口                                           | **已做（review 后收窄）**：仅 `POST /auth/opaque/user/change-password/finish` 显式声明 `reauthOperation`；**仅当账号无任何可用 step-up 方式（`getUserAvailableMethods(...).length === 0`）时**，同一请求内有效的一次性 reauth ticket 才视为 `X-Sign-Ticket` 等价 proof（只验不消费，controller 唯一消费）；有 email / phone / TOTP 等可用方式时仍 40119（即使带有效 reauth ticket）；其他高敏端点不默认放宽；无效 / 缺失仍走 step-up |
| 端点清单扩展 / 影子对拍 / 漂移告警 / 按版本指标                     | 部分（无 sign 指标）                               | **部分完成**：sign / 响应签名指标已定义并接线；端点清单测试继续；Policy Center 配置面未做                                                                                                                                                                                                                                                                                                                                            |
| 设备 key 绑定（kid / 公钥指纹进会话）                               | 未实施                                             | **未做**：已有 `deviceId` 绑定 + R2-B；每请求设备私钥签名 / 会话公钥绑定 / `kid` 轮换属 per-session 非对称前置                                                                                                                                                                                                                                                                                                                       |
| 独立 `riskRef` / step-up 状态绑定                                   | 未实施                                             | **未做**：ticket 仍绑定动作 / 资源 / body / sid / device，不绑 CAP / Risk 判定摘要                                                                                                                                                                                                                                                                                                                                                   |
| 错误壳响应签名 / 匿名 / sign-free / response raw method·path 绑定   | 未实施                                             | **未做**：白名单只签 v2 dual-factor 成功 JSON；无响应签名 Policy Center 配置面                                                                                                                                                                                                                                                                                                                                                       |
| 批量 ticket                                                         | 未实施                                             | **未做**（多 RTT 收益有限，不推荐）                                                                                                                                                                                                                                                                                                                                                                                                  |
| WebAuthn / passkey step-up                                          | 未实施                                             | **未做**（WebAuthn MFA 已有；敏感 verify 仅 email / sms / mfa-TOTP）；按独立产品功能评估                                                                                                                                                                                                                                                                                                                                             |
| 请求序列 / 幂等键 / 会话异常信号                                    | 未实施                                             | **未做**（需 Risk 信号与业务幂等设计）                                                                                                                                                                                                                                                                                                                                                                                               |
| 路由风险阶梯与 CAP / Risk 联动                                      | 部分（有 RiskGuard / CAP；未与 ticket / 阶梯统一） | **未做**：保留为触发条件（先 observe 再 enforce）                                                                                                                                                                                                                                                                                                                                                                                    |
| SignGuard 拆分（F-09）                                              | 未实施                                             | **未做**（大文件设计债；见 [F-09 清单](./f09-large-files-inventory.md)）                                                                                                                                                                                                                                                                                                                                                             |
| R2-B reset UI / 旧 APK 最终 HEAD / miniapp 自动 reset E2E           | 未完成                                             | **未做 / 未验**：本轮不造 UI、不重打旧 APK                                                                                                                                                                                                                                                                                                                                                                                           |
| per-session 非对称 / DPoP / RFC 9421 / mTLS / 开源自托管 / R1b 权限 | 仅文档                                             | **仅文档；Round8 决策**：DPoP / RFC 9421 A 暂不立项、条件触发；其余保持条件触发 / 待拍板                                                                                                                                                                                                                                                                                                                                             |

> **部署侧 Round8**：v0.3.0 首次 Deploy 的 post-verify 误报（外部爬虫 `OAI-SearchBot` 请求 `/robots.txt` 的 5xx 被计入应用 5xx）与静态 `robots.txt` 修复见 [Round8 追记](../monorepo/round7-signing-hardening.md) 与 `deploy/README.md`；不改变应用签名协议。

## 4. P2 开源自托管反滥用（不做云第三方） {#self-hosted}

### 4.1 原则：自托管优先，云第三方不做

- 用户明确：**不接云端第三方**（Cloudflare / Akamai / DataDome / HUMAN / Kasada / 云验证码等不做）；**开源且可自托管**可以评估。
- 本仓已走在这条路上：**CAP 是自托管 cap.js**（`tiagozip/cap`，Apache-2.0；widget 与 WASM 求解器都在自托管静态目录，不依赖 CDN；
  miniapp 走 `cap-wx` / WXWebAssembly 适配层）——这是「开源自托管优先」的现成基准，不是从零开始。
- **原则**：能在自有基础设施上闭环的，不把请求 / 设备 / 行为数据交给第三方；任何新增组件都必须**自托管、可审计、可回滚、可卸载**；
  不新增云服务依赖，不把 CAP / 风险判定外包。

### 4.2 候选组件（只列实际存在、活跃维护的开源项目；细节与来源见专项调研）

| 组件                        | 类别                                                        | 许可证                                               | 适配点                                                                                                | 主要限制 / 注意                                                                                                                         |
| --------------------------- | ----------------------------------------------------------- | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| **Cap（cap.js）**           | PoW + instrumentation CAPTCHA                               | Apache-2.0                                           | **已在用**：四端 CAP；自托管 widget / WASM、`cap-wx`、`cap-js`；PoW 在客户端算                        | 不是 bot 情报 / 行为风控；PoW 对低端设备与无障碍有成本；要防「求解器农场」结合 Risk / 限流                                              |
| **Anubis**（TecharoHQ）     | PoW 反向代理（拦爬虫 / AI 抓取）                            | MIT                                                  | 放在站点 / 文档 / 公共只读页前面；按 UA / 路径发 PoW challenge；Go 单二进制；自托管                   | 主要面向「浏览器 / 爬虫」场景；可能影响无障碍 / 屏幕阅读器 / 非浏览器客户端与缓存；不适合 JSON API / 小程序；需灰度                     |
| **ALTCHA**                  | 自托管 PoW CAPTCHA（widget + 验证服务）                     | MIT（开源核心；另有付费 Cloud / Sentinel，**不选**） | Cap 的替代或补充；自托管、隐私友好                                                                    | 只用开源核心；需自建验证服务与前端接入；对脚本化 / 真机农场不提供行为风控                                                               |
| **mCaptcha**                | PoW CAPTCHA，自托管                                         | AGPL-3.0（核心）                                     | Docker 自托管；隐私友好；可评估                                                                       | AGPL 义务需评估；生态与运维成熟度低于 Cap；先 PoC                                                                                       |
| **CrowdSec**                | 行为 / 日志检测 + 决策（可做 IP 封禁）                      | MIT（Security Engine）                               | 读 Nginx / 应用日志，按场景检测扫描 / 暴力破解 / 爬虫；本地 LAPI + bouncer；可与 Traefik / Nginx 集成 | **社区 blocklist / Central API 可选**——要做到数据主权应关闭外部分享，只用本地决策；需调规则 / 防误杀 / on-call；不是完整的 bot 风险评分 |
| **OWASP Coraza**            | 开源 WAF 引擎（Go）                                         | Apache-2.0                                           | 兼容 ModSecurity 规则与 OWASP CRS；可嵌入 / 反代；适合放在网关                                        | 规则型 WAF，不提供商业 Bot Management 的 ML / 指纹 / 行为分；规则误杀与升级要人管                                                       |
| **ModSecurity + OWASP CRS** | 开源 WAF + 规则集                                           | Apache-2.0                                           | Nginx / Apache / 反代侧成熟方案；CRS 规则丰富                                                         | 同上；规则调优、性能、误杀；CVE 跟进                                                                                                    |
| **BunkerWeb**               | 一体化开源 WAF（Nginx + ModSecurity / CRS + 可选 CrowdSec） | AGPL-3.0（核心；另有 PRO）                           | 想少拼几个组件时的封装；自托管 Docker                                                                 | AGPL；组件多、资源占用与排障成本；不是 bot 风险评分系统                                                                                 |
| **SafeLine**（长亭）        | 开源 WAF / 反代（Docker）                                   | GPL-3.0（社区版；有商业版）                          | 自托管可视化 WAF；可做 PoC                                                                            | 社区版与商业版能力需核对；GPL 义务；非 Bot Management 完整替代                                                                          |
| ~~FingerprintJS OSS~~       | 浏览器指纹                                                  | **BSL 1.1（source-available，生产需商业许可）**      | 不是 OSI 开源；且指纹属隐私敏感信号、不是身份                                                         | 不纳入「开源自托管」评估；不把指纹当身份                                                                                                |

> 来源与逐项评估（许可证、维护活跃度、部署形态、误杀与隐私）见
> [开源自托管反滥用调研（2026-12-20）](../industry-research/self-hosted-open-source-anti-abuse-research-2026-12-20.md)。
> 所有版本 / 许可证 / 功能以实施前核实为准；本页不承诺任何项目一定适合生产。

### 4.3 自托管成本、运维、误杀、数据主权与合规

- **成本**：不是「免费」——要付 CPU / 内存（PoW 校验、WAF 正则、日志聚合）、Redis / 存储、HA 与备份、升级窗口、值班；
  还要承担规则 / challenge 调优与用户支持。PoW 主要在客户端消耗算力，但服务端 challenge 签发 / 校验与 anti-replay 仍需容量。
- **误杀 / 体验**：PoW 对低端手机 / 老旧浏览器 / 无障碍用户有摩擦；Anubis 可能挡住非浏览器客户端与合法爬虫（搜索引擎 / 监控）；
  WAF 规则易误伤正常 JSON / 大请求 / 特殊字符；CrowdSec 社区 blocklist 可能误封共享出口 IP。必须 **observe → 小流量 → enforce**，有 bypass / 白名单 / 回滚。
- **数据主权**：选开源自托管 = 数据留在自有基础设施，不向云厂商发送设备 / 行为 / IP 数据；但仍要按最小化采集、访问控制、日志留存
  （《网络安全法》要求的日志留存）与隐私告知执行。**不要启用** CrowdSec Central API / 社区 blocklist 上报（除非用户明确同意）；不要用云端 CAP。
- **合规**：自托管不自动满足合规；若采集指纹 / 行为 / 设备信号，仍要做 PIPL / GDPR 的告知、必要性、保留期与影响评估；
  AGPL / GPL 组件的分发与修改义务要法务确认；安全补丁与供应链（镜像 / 依赖）要跟。
- **运维原则**：一层一个问题只选一个组件（别同时堆 Anubis + WAF + CAP + CrowdSec 在同一个登录链）；服务端 CAP / Risk / Rate / Lock
  仍是主边界；不能把可用性押在单一开源网关；每个组件都要有 owner、SLO、升级与下线方案。

### 4.4 建议的评估顺序

1. **先量**：看 40111 / 40116 / 40117、Risk / CAP 命中、异常 IP / UA / 路径、登录失败与限流数据；确认主要威胁是「无密钥脚本 / 撞库 / 抓取 / 代理池」哪类。
2. **先用足现有层**：Cap（自托管）+ Risk + Device + 限流 + 端点保护清单；不新增依赖。
3. **公共只读页 / 文档 / 营销页**被爬：PoC **Anubis**（只放该路径，先 observe；注意无障碍与缓存）。
4. **HTTP 攻击 / 注入 / 异常请求**：网关放 **ModSecurity + OWASP CRS** 或 **Coraza** / **BunkerWeb**（按团队栈选一），先 log-only 再拦。
5. **登录 / 注册 / 批量行为**：若 Cap 仍不足，再评估 **ALTCHA** 或 **mCaptcha** 做 PoW 挑战（先 A/B 与误杀评估，别与 Cap 叠在同一流程）。
6. **日志驱动的 IP / 行为封禁**：有 on-call 与规则运营能力时再评估 **CrowdSec**；关闭外部分享，仅本地决策。
7. **不做的**：云 WAF / 云 CAP / 云 bot management、指纹身份、白盒 / VM；不与第三方共享请求 / 设备数据。

## 5. R1b 权限范围：仅文档、待用户拍板 {#r1b-permission}

> **本轮不改权限、不改 seed、不改 DB / migration、不改端点 / 错误码**。本节只复核 Round6 落地现状并列出待拍板点；
> 相关权限文档同步了「待拍板」说明：[授权](../backend/permissions/authorization.md) ·
> [共享模块（app-shared）](../backend/modules/app-shared.md) · [错误码目录](../backend/permissions/error-codes.md) ·
> [错误码矩阵](../backend/permissions/error-code-matrix.md) · [Round6 实现摘要](../monorepo/round6-native-rsa-exportkey.md)。

### 5.1 现状（Round6 已实现，不是本轮变更）

- **不复制 controller、同一 controller 跨 realm**：`/shared/ali/sts`、`/shared/area/children|feedback` → `@RequireRealm(admin, app)` + 既有权限点；
  `/auth/keys` 去掉 admin realm 与 `@HasRole(root, developer)` 角色门 → `@RequireRealm(admin, app)` + **独立权限 `app:shared:vendor:keys`**；
  均不挂 `@RequireClientType`。
- **app realm 默认拒绝**：seed 为 app realm 预置 4 个 `is_show=false` 的同权限 `element` 菜单（**可授予路径**），
  **不给任何 app 角色默认授权** → app 调用默认 **40105**；admin 的 root / developer 维持 20000，admin / visitor 40105（`/auth/keys` 的拒绝码由 40106 归因到 40105）。
- **权限串**：`app:shared:ali:sts`（ALI STS）、`app:shared:vendor:keys`（第三方 vendor key，独立于 `app:key:read`）、`app:shared:area:*`；
  `sys_menu.realm` / `sys_role.realm` 必须同域，**不能复用 admin 菜单**；要在 app realm 授予，须建 app realm 的同权限菜单行 + 授给 app realm 角色，
  并同步 `seed-permission-parity` 的内置角色覆盖治理。
- **Ali STS 的 app 权限范围（F-12）**：所有签发都带 policy 且资源收窄到本 bucket；visitor 只读（`GetObject` / `ListObjects`）；
  其余任何角色（含 app realm 角色）为「只读 + 上传」（`GetObject` / `PutObject` / `AbortMultipartUpload` / `ListParts`），**不含 `DeleteObject`**；
  `objectKeyPrefix` 当前为 `null`（bucket 级、无用户前缀）。→ 要把 STS 授给 app 角色，**必须先决定它是只读还是上传、是否加用户前缀**，不能只加权限点。
- **加密响应能力**：`/shared/ali/sts` 的三个敏感字段与 `/auth/keys` 的 vendor keys 都需客户端 RSA 公钥信封；
  **当前实际具备并接通的是 Web / Desktop**；native 有设备 RSA 但字段加密 transforms 未打标使用，调用会先撞 **40012**（能力未就绪，不等于可用）。
- **旧库 / seed 重播**：Round6 未加 migration；既有库需重播 `db:seed:pg`（或后续补迁移）才能拿到 app realm 的隐藏菜单 / developer 授权。
  未重播的旧库：app realm 无法授予 → 仍 40105（fail-closed）；admin 既有行为不受影响。重播前需备份并确认幂等 / 审计，由 owner 在维护窗口执行（**本轮未执行**）。
- **visitor 边界**：visitor 自动只读 STS 仅 **admin realm**；app realm 的 visitor 不自动获得 ALI STS，须由 app realm 菜单显式授予。

### 5.2 待用户拍板（本轮决定留待用户）

| #   | 决策                                        | 选项                                                                                                  | 建议                                                                            | 不拍板的后果                                                |
| --- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| 1   | app realm 是否授予 `app:shared:ali:sts`     | A 继续默认拒绝；B 仅个别 app 角色、只读 + 资源前缀；C 个别角色、只读 + 上传；D 不授予但保留可授予路径 | **A（默认拒绝）**；有明确用例再按 B 做最小授权                                  | app 默认 40105；不会误发云凭证；如产品有真实需求需另立单    |
| 2   | app realm 是否授予 `app:shared:vendor:keys` | A 默认拒绝；B 授给指定 app 角色                                                                       | **A**；先确认 app realm 是否真的消费第三方 vendor key、且目标端具备加密响应能力 | 同上；native 即使有权限也 40012                             |
| 3   | Ali STS app 权限范围（F-12）                | 只读 / 只读 + 上传 / 加用户前缀 / 按操作细分                                                          | 若走 B：**先只读 + 前缀**，再按需放开上传                                       | 不能只加权限点就开；bucket 级上传凭证风险高                 |
| 4   | native 加密响应消费                         | 接字段加密 transforms / `responseEnvelope` 能力；或明确 app 端只用 Web/Desktop                        | 与 app 授予一起评估；不单独为 app STS 放开 native                               | native 有权限也撞 40012；能力未就绪不代表可用               |
| 5   | 旧库处理                                    | 重播 `db:seed:pg` / 补 migration / 手工补菜单                                                         | 统一用 seed 重播或单独立迁移，避免手改                                          | 旧库没有 app 可授予菜单；管理员可能误以为「已授权但没生效」 |
| 6   | 治理 / 审计                                 | 授权后是否加 `seed-permission-parity` 覆盖、审计与限流                                                | 与现有 RBAC / 审计一致；STS 增加调用审计与阈值                                  | 高价值云凭证的授权缺少持续治理                              |

**为什么建议继续默认拒绝**：`/shared/ali/sts` 是**真实云凭证签发**（当前策略为 bucket 级、含上传；无用户前缀），`/auth/keys` 是第三方 key 材料；
app realm 是终端用户域，默认拒绝保住最小权限与爆炸半径；目前没有证据表明 app 端有明确消费者。**不要因为「端能调」就授予**；
即使要授，也先做 F-12 最小化 + 加密响应能力 + 审计 / 限流，再小步开放。

## 6. 用户拍板 / 待定清单 {#decisions}

1. **per-session 非对称**：是否同意「P2 / 长期、条件触发」的定位？若未来立项，是否先做 **Web / Desktop + server P-256 试点**（不先动 native / 响应签）？
2. ~~**DPoP**~~ **Round8 已决策（2026-12-20）：A 暂不立项（保持 X-Sign v2）；B′ refresh-token-only 保留条件触发、不排期**。见 [DPoP 计划](./dpop-rfc9449-adoption-plan.md) §6 的决策与触发条件。
3. ~~**RFC 9421**~~ **Round8 已决策：A 暂不立项（保持 X-Sign v2）；Profile 迁移保留条件触发、不排期**。未来触发后先评估 R0（profile + 向量），见 [RFC 9421 迁移计划](./rfc9421-http-message-signatures-migration-plan.md) §8。
4. **mTLS**：当前是否有 S2S / 企业内网 / 托管桌面的真实需求？若无，维持「不做四端主路径、不立项」。
5. **开源自托管反滥用**：是否已有可量化的滥用数据？选哪一层先试（Anubis / WAF / CrowdSec / ALTCHA）？是否同意「只用自托管、关闭外部分享」？
6. **R1b 权限**：app realm 是否授 `app:shared:ali:sts` / `app:shared:vendor:keys`？Ali STS app 范围（F-12）怎么定？旧库是否允许重播 `db:seed:pg`？
7. **Round8 后的余项**：P1 残余（设备 key 绑定 / riskRef / 错误壳响应签 / 批量 ticket / WebAuthn step-up / 请求幂等 / 风险阶梯 / SignGuard 拆分 / R2-B UI / 旧 APK 等）是否立项与排期；R1b 权限仍待拍板。

## 7. 参考与证据 {#sources}

- 本仓：[请求签名加固计划](./request-signing-hardening-plan.md) ｜ [ADR 0054](../adr/0054-request-signing-hardening-v2-and-device-proof.md) ｜
  [四端 SDK 架构与 Sign v2 数据流](./request-signing-architecture.md) ｜ [四端覆盖矩阵](../shared/sign-four-end-coverage.md) ｜
  [request-security §9](../backend/permissions/request-security.md#planned-sign-v2) ｜ [Round6 实现摘要](../monorepo/round6-native-rsa-exportkey.md)
- 标准：[RFC 9449 DPoP](https://www.rfc-editor.org/rfc/rfc9449) · [RFC 9421 HTTP Message Signatures](https://www.rfc-editor.org/rfc/rfc9421) ·
  [RFC 9530 Digest Fields](https://www.rfc-editor.org/rfc/rfc9530) · [RFC 8705 mTLS / certificate-bound tokens](https://www.rfc-editor.org/rfc/rfc8705) ·
  [RFC 9807 OPAQUE](https://www.rfc-editor.org/rfc/rfc9807) · [RFC 9700 OAuth 2.0 Security BCP](https://www.rfc-editor.org/rfc/rfc9700) ·
  [RFC 7638 JWK Thumbprint](https://www.rfc-editor.org/rfc/rfc7638)
- 专项调研：[DPoP 调研](../industry-research/dpop-rfc9449-research-2026-12-20.md) ｜ [RFC 9421 调研](../industry-research/rfc9421-http-message-signatures-research-2026-12-20.md) ｜
  [开源自托管反滥用调研](../industry-research/self-hosted-open-source-anti-abuse-research-2026-12-20.md) ｜
  [请求签名与反爬行业调研（2026-12-19）](../industry-research/request-signing-and-anti-abuse-research-2026-12-19.md)
- 权限：[授权](../backend/permissions/authorization.md) ｜ [共享模块](../backend/modules/app-shared.md) ｜ [错误码目录](../backend/permissions/error-codes.md) ｜
  [错误码矩阵](../backend/permissions/error-code-matrix.md) ｜ [Round6 实现摘要 §4](../monorepo/round6-native-rsa-exportkey.md)
- 权限现状来源：Round6 `realm-shared-review.md` / `r1b-r4.md`（gitignored，`verification-artifacts/2026-12-19-round6/reports/`）；
  本文只转录已落入 tracked 文档的口径，不代替原报告。
