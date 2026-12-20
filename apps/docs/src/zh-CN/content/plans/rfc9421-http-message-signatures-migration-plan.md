# RFC 9421 HTTP Message Signatures 架构迁移计划：Round8 决策暂不立项、条件触发（2026-12-20）

> **状态**：**Round8 决策（2026-12-20）：A 暂不立项 / 保持 X-Sign v2；Profile v3 迁移保留条件触发（不排期）；本轮不实施**（不改业务代码、contract、DB、端点；X-Sign v2 已按 Round7 计划落地）。
> 决策依据：本仓是内部四端闭环、无第三方 verifier / 网关互通需求；RFC 9421 是标准签名格式，不会自动提高安全性；全量迁移粗估 **18–37 人日**，且会与刚稳定、四端 E2E 已覆盖的 v2 并行增加复杂度与协议面；无外部互通 / 合规驱动。未来出现触发条件时，先做 R0（profile + 测试向量）再决定 R1；不宣称 RFC 9421 兼容。
> 本文是 [RFC 9421 调研](../industry-research/rfc9421-http-message-signatures-research-2026-12-20.md) 的分阶段计划：
> 调研负责标准 / 组件 / 签名基 / 与 v2 映射 / 风险，本文回答「如果要做，先做什么、怎么兼容、怎么退、需要多少」。
> **口径**：RFC 9421 是**标准签名格式**，不是安全能力自动升级；与 OPAQUE 无关，不是必选；可与 per-session 非对称 / DPoP 搭配但互不替代。
> **Round7 P0（Sign v2 / ticket / 响应签 / R2-B）已落地**（收口 `b6c56772`）；本文不打断 / 不取代它。RFC 9421 本身**仍未实施**（A 保留 v2 借鉴；B profile 18–37 人日）；与 v2 的差异见 [Round7 实现摘要](../monorepo/round7-signing-hardening.md)（如 canonical 保留 UA、响应 raw 不含 method/path 等）。
>
> **相关**：[RFC 9421 调研](../industry-research/rfc9421-http-message-signatures-research-2026-12-20.md) ｜
> [P1/P2 与长期路线](./request-signing-p1-p2-longterm-plan.md) ｜ [四端 SDK 架构与 Sign v2 数据流](./request-signing-architecture.md) ｜
> [请求签名加固计划](./request-signing-hardening-plan.md) ｜ [ADR 0054](../adr/0054-request-signing-hardening-v2-and-device-proof.md) ｜
> [DPoP 调研](../industry-research/dpop-rfc9449-research-2026-12-20.md) · [DPoP 计划](./dpop-rfc9449-adoption-plan.md)

## 0. 一页结论

- **Round8 决策（2026-12-20）**：**A 暂不立项，保持自定义 X-Sign v2**；不推进 R0–R4，不占排期。**Profile v3 双读（B）保留条件触发**：若未来出现对外 API / 网关 / 第三方 verifier / 合规要求，先批 **R0（profile + 测试向量）**，再决定是否进 **R1（服务端双读 PoC）**；**不要**只改头名就宣称兼容，也不要为了「标准化」在无驱动时重写 v2。
- **决策理由**：内部四端闭环、无外部互通需求；迁移不是改头名，需 profile + 双读 + 四端 + 响应签，粗估 **18–37 人日**；v2 已稳定且四端 E2E 覆盖；无真实互通 / 标准化驱动。**不宣称 RFC 9421 合规**。
- **迁移架构**：**RFC 9421 Profile v3 与 v2 双读**（显式版本分派、无静默降级）；先请求后响应、先 Web/Desktop 后四端；
  网关 / 对外互通可走独立路线（仅网关层 9421，内部保持 v2）。
- **Profile 是第一交付物**：覆盖组件、必需参数、算法白名单、`keyid` 解析、`Content-Digest`（sha-256）字节口径、`tag`、版本分派、重放 / 时间窗、
  响应与请求绑定、错误码映射都必须先写定并测试，不能留给实现顺手决定。
- **工作量粗估**：R0 2–4 人日、R1 4–8、R2 4–8、R3 6–12、R4 2–5；全量约 **18–37 人日**（推断，不含 per-session 非对称 / 真机 / 外部合规）；
  只做「网关互通」路线会显著更小。
- **不要同时开三个变量**：v2 稳定 → RFC 9421（先 HMAC）→ per-session 非对称 / DPoP。若未来要非对称，RFC 9421 的 `alg` 可以承接，
  但密钥登记 / token 绑定 / 轮换 / 吊销 / 响应签仍是独立工作。
- **未来触发后需拍板（保留）**：是否推进、驱动是什么；R0 还是 R0+R1；HMAC 还是非对称；覆盖组件与响应绑定方案；是否只做网关层（见 §8）。

## 1. 目标与非目标

**目标（如果立项）**

- 用 RFC 9421（+ RFC 9530 `Content-Digest`）标准化请求与响应的签名格式，替代自定义 `X-Sign` canonical / `X-Response-Sign`（或先在网关层互通）。
- 保持现有安全语义不退化：body / path / query / ticket / 时间窗 / nonce / 会话绑定 / 响应绑定 / 端点保护清单 / 回滚。
- 可双读、可灰度、可回滚、可观测、无静默降级；有标准测试向量与跨端一致性。

**非目标 / 本轮不做**

- 不替代 ticket、CAP / Risk 绑定、会话 / 设备绑定、epoch 派生、密钥登记 / PoP / R2-B、DPoP、per-session 非对称、mTLS。
- 不解决「合法会话自动化 / 反爬」；不把 RFC 9421 写成「防逆向 / 绝对安全」。
- 不在本轮实现；不新增 contract 错误码 / DB migration；不改四端 / 网关。
- 不宣称与 RFC 9421 完全兼容，除非 profile 与一致性测试真正覆盖（含多实现互操作 / Appendix B 向量）。

**安全目标（不能因换格式而丢）**

1. 请求成分覆盖至少等价于 v2：method、path、query、content-type（有 body 时）、body digest、timestamp、nonce、keyid；ticket 路由覆盖 ticket。
2. 响应签名至少等价于 v2 设计：status、response body digest、与本次请求的绑定（requestNonce / 请求组件）。
3. 时间窗、nonce 一次性、ticket 一次性、CAP / Risk / step-up 绑定、会话 / 设备绑定、端点保护清单、灰度 / 回滚继续由应用层强制执行。
4. 无静默降级；未知版本 / 缺失必需组件 / 验签失败 / digest 不符 / 重放一律拒绝。

## 2. 迁移原则

1. **Profile 先行**：先写「Walnut RFC 9421 Profile」并通过测试向量，再写服务端 / 客户端代码；没有 profile 不进入主链。
2. **双读、显式分派**：服务端按 `X-Sign-Version`（缺省 = v1；`2` = v2；`3` = RFC 9421 profile）或独立 scheme 头分派；
   未知版本 / 头与信封不一致 → 40112（fail-closed）；**9421 失败不得回落 v2**；客户端不自动降级重试。
3. **不双签进主链**：过渡期按端 / 版本选择单签；如需双签只做 shadow 对拍（不影响放行、不记录 raw / 签名 / 密钥）。
4. **先请求，后响应；先浏览器通道，后 native 四端**；先 observe / shadow，再按端 / 端点灰度。
5. **安全语义不外包**：ticket、nonce、时间窗、CAP / Risk、会话绑定、错误码 / 重试预算、端点清单仍在本仓应用层；RFC 9421 只提供签名格式与 canonical。
6. **可回滚**：服务端 `acceptVersions` 保留 `2`；客户端构建 flag 回 v2；9421 响应签独立开关；回滚不需要 DB / wire 回滚。
7. **标准合规有证据**：RFC 9421 Appendix B 向量、自建正反向量、至少 2 个独立实现 / 库的交叉验证、CORS / 反代 / 桌面 loopback E2E。

## 3. 目标架构与双读分派（设计 · 未实施）

```mermaid
flowchart LR
  REQ["业务请求进入 SignGuard"] --> VER{"X-Sign-Version 分派<br/>（设计）"}
  VER -->|"缺省 / 1"| V1["v1 verifier<br/>兼容窗口"]
  VER -->|"2"| V2["v2 verifier<br/>Round7 已实施"]
  VER -->|"3 / RFC 9421"| V3["RFC 9421 verifier<br/>profile v1（设计）"]
  VER -->|"其他 / 头不一致"| REJ["40112 fail-closed<br/>不静默降级"]
  V3 --> P["Profile 校验<br/>必需覆盖组件 / 参数 / alg / keyid / tag<br/>Content-Digest / 响应 req 绑定"]
  P --> SIG["重建签名基 → 验签<br/>Signature-Input + Signature"]
  SIG --> APP["应用层安全语义<br/>时间窗 · nonce / 重放 · ticket · CAP / Risk<br/>会话 / 设备绑定 · 端点保护清单"]
  APP --> OK["进入业务 / 权限链"]
```

**双读期的口径**

- **`X-Sign-Version: 3`** 是应用层版本，不是 RFC 标准字段；RFC 9421 的 `tag` 建议固定为 `walnut-api-v3`（或 profile 名）以区分用途。
- **v2 请求不能因服务端开了 9421 而改变**；服务端 `acceptVersions` 仍含 `2`，直到按端收窄 / sunset。
- **观测**：按版本 / 端 / 失败原因（缺组件 / 参数不符 / 验签 / digest / 时间 / nonce / ticket / binding）打点；不记 raw / 签名 / 密钥 / digest 原文（可记长度 / 摘要前缀）。
- **回滚**：`acceptVersions` 移除 3、客户端 flag 回 2；9421 响应签独立关闭；旧 v2 路径不删。

## 4. 分阶段计划

> 阶段是**增量**，R0 通过后再决定是否继续。每阶段有明确 exit；估时为粗估（推断），须 PoC 校准。

### R0 —— Profile 草案 + 测试向量（2–4 人日）

**交付**

1. 文档：`Walnut RFC 9421 Profile v1`（草案，落 tracked 页或 ADR；含覆盖组件、参数、算法、key / keyid、tag、版本、错误映射、响应绑定、字节口径）。
   必须写清：**`@path` 用实际完整绝对 path（含 `/api/v1` 等前缀，不能沿用 v2 剥离前缀后的业务 path）**、`@query` 含前导 `?`；
   `Content-Digest` 按 RFC 9530 对 actual content（content-coding 后）计算；`alg` 只用 §6.2.2 注册名（JWS 算法另路且不写 `alg`）。
2. 测试向量：RFC 9421 Appendix B（至少 minimal / HMAC / ECDSA / Ed25519 相关）+ 自建正反向量（method / path（含前缀）/ query / 空 query / 多 query 参数 /
   `Content-Digest`（标准 base64）/ 空 body / 非 JSON / 压缩（gzip）/ 必填参数缺失 / 未知参 / 重复组件 / 多签名 / 标签混淆 / 错 alg / 错 keyid / 错 nonce / 过期）。
3. 参考实现 / 沙箱脚本（gitignored）：用至少 2 个独立库 / 语言验证向量可复现（不接入生产）；记录库版本 / 许可证 / 维护状态与已知缺口
   （2026-12 快照：`http-message-sig` 0.4.0 pre-1.0 / 无 HMAC；`dhensby/http-message-signatures` 1.1.2 README 仍写 draft rev13、未见 nonce / tag；`@misskey-dev` 1.1.3 偏 ActivityPub）；
   **不直接依赖单一库——自建 profile canonical 兜底**，库只做底层解析 / 验签。

**Exit**：Profile 评审通过；向量 100% 可复现（正例通过 / 负例拒绝）；确认覆盖组件与 RFC 9530 的 `Content-Digest` 字节口径；明确不做项。
**不做**：不改服务端 / SDK / 四端 / 网关 / contract / DB。

### R1 —— 服务端双读 verifier（shadow / observe，4–8 人日）

**交付**

- 新 verifier（独立模块 / 纯验证层，便于单测）：解析 `Signature-Input` / `Signature` / `Content-Digest`（Structured Fields 库），
  按 profile 校验必需组件 / 参数 / 算法 / keyid / tag / `Content-Digest` / 响应 `req` 绑定；用 v2 的 `kid` / epoch / 会话派生或独立 key 映射。
- 与 `SignGuard` 的版本分派接入（`X-Sign-Version: 3`）；默认 **shadow / observe**（只记录若按 9421 会通过 / 失败，不改变放行结果，不放过错签）；
  之后按端 / 端点打开 enforce。
- CORS：`Signature-Input` / `Signature` / `Content-Digest` 进 allowHeader（响应 `Signature-Input` / `Signature` 进 exposedHeaders，如需）；
  预检不要求签名；`middleware.config.spec.ts` 更新。
- 测试：Appendix B + 自建向量、时间窗 / nonce / 重放、ticket 绑定、并发、错误码映射、与 v2 隔离；body 原始字节 / `Content-Digest` 的解析顺序（先 digest / 验签，后解析）。

**Exit**：正例通过、负例拒绝；v2 全量回归绿；shadow 指标可看；回滚开关演练；无敏感日志。
**不做**：不改客户端默认；不删 v2；不要求四端。

### R2 —— SDK signer + Web / Desktop 灰度（4–8 人日）

**交付**

- `@walnut/sign-sdk` 增加 RFC 9421 signer（请求 + 可选响应验签）：`Signature-Input` / `Signature`、`Content-Digest`、`created` / `expires` / `nonce` / `keyid` / `alg` / `tag`；
  profile 约束（组件顺序、参数序列化、keyid）集中在 SDK，不散在各端。
- `Content-Digest` 的字节口径落在请求层：签名前对实际发送的 body 字节算 digest（必要时在压缩 / transforms 之前），并保证 wire 字节一致。
- `@walnut/request`：版本选择（构建 flag / 服务端 `supportedVersions`）、9421 请求的 40112 / 40113 预算与不降级；
  Web / Desktop 灰度（先内部 / 观察，再比例）；回滚 flag。
- 测试：SDK 向量 vs 服务端 / 独立实现；Web E2E（真实后端）、桌面 loopback、反代 / 路径前缀、CORS；v2 回归。

**Exit**：Web / Desktop 9421 请求在灰度中通过；v2 仍可用；回滚恢复；E2E 证据。
**不做**：不切 native 四端；不删 v2；响应签先只做 shadow / 可选。

### R3 —— 响应签 + 四端 + 网关 / 观测（6–12 人日，可拆批）

**交付**

- 响应签（RFC 9421 响应 `Signature-Input` / `Signature`：`@status` + `content-digest` + `content-type` + 请求绑定；决定用 `req` 覆盖请求组件还是保留应用层 requestNonce 头）；
  客户端验签 fail-closed、排除项（SSE / 文件 / CAP 协议 / 错误壳首版）与 v2 相同。
- miniapp / mobile 的 signer / crypto 实现（纯 JS / WebCrypto / Keystore 槽）与包体 / 性能评估；旧端 v2 继续。
- 网关 / 反代 / WAF 适配与验证；观测（版本 / 失败原因 / 延迟 / digest 失败 / nonce / ticket）；文档与 runbook。
- 逐步把 `minVersion` 提到 3（按端策略）；v2 继续双读。

**Exit**：四端真实 / 近似真实 E2E（按现有能力）；响应签正反用例通过；灰度 / 回滚 / 指标齐全；文档上线。

### R4 —— 收窄与 sunset v2（2–5 人日，按旧端升级窗口）

- 先停发旧字段 / 旧头（客户端），再删服务端 v2 解析 / CORS 头 / docs（分两个发布窗口）；v1 已先于 v2 sunset；
- 保留回滚窗口与指标；最终清理 v2 专属文档 / 测试（保留历史 ADR）。

**总估**：R0 2–4 + R1 4–8 + R2 4–8 + R3 6–12 + R4 2–5 ≈ **18–37 人日**（粗估，不含 per-session 非对称 / 真机 / 合规 / 网关采购）；
只做 R0 + 网关层互通（选项 C）会显著更小。

## 5. Profile 草案要点（待 R0 定稿）

> 以下是最小 profile 的**候选项**，不是已定；R0 必须逐项拍定并写入文档 / 向量。

### 5.1 请求（提议）

- **覆盖组件**（顺序固定，R0 定）：`"@method"`、`"@authority"`、`"@path"`（**实际完整绝对 path**，不是剥离前缀后的业务 path；空归一 `/`，不 percent-decode）、
  `"@query"`（含 `?`；无 query 时按 profile 决定是否省略或签 `?`）、
  `"content-digest"`（有 body 时**必需**）、`"content-type"`（有 body 时）、`"content-encoding"`（涉 content-coding 时，按 RFC 9530 §6.3）、`"x-sign-ticket"`（要求 ticket 的路由必需）、
  `"x-client-type"`（可选，仅声明；不应当作身份）、`"x-nonce"`（若保留 v2 的请求头做重放 / 响应绑定；或改用 `nonce` 参数 + 额外请求 ID）。
- **签名参数**：`created`（必需）、`expires`（可选）、`nonce`（必需 / 或保留 `X-Nonce`，二选一并写清）、`keyid`（必需）、
  `alg`（必需，R0 先 `hmac-sha256`）、`tag="walnut-api-v3"`（必需，防跨协议 / 跨用途混用）。
- **`Content-Digest`**：`sha-256`，Byte Sequence 用**标准 base64（不是 base64url / hex）**；按 RFC 9530 固定对 **actual content**（`Content-Encoding` 之后的线上字节）计算——
  **不能由 profile 重新定义**；若响应经 gzip 中间件，必须对压缩后的 content 计算（若想在压缩前算，改用 `Repr-Digest` 并在 profile 说明）。
  验证方必须对实际收到的内容复算 digest；同时覆盖 `content-type`（+ 适用时 `content-encoding`）；R0 用空 body、unicode、非 JSON、gzip 测。
  请求为 JSON / 空 body；`multipart/form-data` / 二进制 / 流式是否支持由 R0 决定（v2 目前只对 `application/json` 与空 body 生效，其他走 v1）。
- **query**：建议覆盖完整 `@query`（含前导 `?`，保留原始编码）而不是拆 `@query-param`（后者是解析后重编码，可能与「签 wire」冲突）；
  若用 `@query-param`，必须明确百分号编码 / 空值 / `+` 语义并测试。`@authority` 需覆盖（`Host` / `:authority` 的 canonical 规则按 RFC / 受信代理）。
- **`@target-uri` vs 分组件**：建议用 `@method` + `@authority` + `@path` + `@query`，避免 `@target-uri` 对 scheme / 反代 / 默认端口太敏感；
  R0 用 E2E 验证实际拓扑。注意 v2 的「业务 path（剥离前缀）」与 RFC 9421 `@path`（实际完整 path）不同；**不要沿用 v2 strip 后的值**。

### 5.2 响应（提议）

- 覆盖：`@status`、`content-digest`（成功 JSON；空体 / 204 等按 profile）、`content-type`（如适用）；可选 `@authority` / `@path`（响应上下文）。
- **请求绑定**：两种候选，R0 选一并写清：
  - (a) `req` 参数：覆盖请求组件，如 `"x-nonce";req`、`"@method";req`、`"@path";req`、`"x-sign-ticket";req`；
    不覆盖请求的 `Signature` / `Signature-Input` 本身（RFC 不建议「签名的签名」）。
  - (b) 应用层 request ID / nonce 放进响应签（例如自定义 `X-Request-Id` 或响应头 + 覆盖组件 / 应用层校验），与 v2 的 `requestNonce` 等价。
- 排除：SSE / 文件下载 / CAP 协议响应 / 错误壳（首版同 v2）；无静默降级；缺失 / 不匹配 fail-closed（客户端）。

### 5.3 算法与密钥（R0 先 HMAC，非对称留后）

- 首版：`hmac-sha256`，key 沿用 v2 的 `kReq` / `kResp`（`sessionKey` hash + `aesKey` + epoch）——**RFC 9421 不改变密钥派生**；
  `keyid` 沿用 `e<epoch>`；`alg="hmac-sha256"`。
- 后续若用 per-session 非对称：`alg` 改 `ecdsa-p256-sha256` / `ed25519`，`keyid` 指向会话公钥；密钥登记 / token 绑定 / 轮换另做。
- **`alg` 参数只用 RFC 9421 §6.2.2 的 6 个注册名**（`hmac-sha256` / `ecdsa-p256-sha256` / `ed25519` 等）；**JWS 算法（`ES256` 等）按 §3.3.7 另路，且不写 `alg` 参数**；
  `hmac-sha256` 是直接 HMAC-SHA256(signature base)，无额外 prehash。
- 算法白名单由服务端策略；`alg` 与 key 类型一致；`none` / 对称 / 非对称混用拒绝；`tag` / label 参与验证；**算法不能由请求自报值决定**。

### 5.4 版本 / 错误 / 重放

- 版本：`X-Sign-Version: 3`（或独立 scheme 头）；`tag="walnut-api-v3"`；未知版本 fail-closed；不静默降级。
- 重放：RFC 9421 **不自动防重放**；应用必须校验 `created` / `expires` 窗口，并可强制 `nonce` 唯一（RFC 9421 没有 `jti`；若用 `nonce` 参数做唯一值，
  由服务端缓存 `nonce + keyid + created` 或 `nonce` 全局 TTL）；时间窗用 `created`（秒）与非对称窗口；`expires` 只作为上限；40112 / 40113 语义沿用 v2（具体映射 R0 / owner 定）。
- ticket：仍是服务端状态 + 路由保护清单；签名只保证 ticket 头 / 票号被覆盖 + 绑定校验；`GETDEL` 消费与 CAP / step-up 不变。
- 错误码：不新增 contract 码；复用现有 401xx 或后续拍板；`WWW-Authenticate` 是否使用由 R0 决定（本仓统一壳 HTTP 200 + body code，不一定走 HTTP 401）。

## 6. 测试与验收矩阵（R0–R3 共用）

| 类别            | 用例                                                                                                                                              | 通过标准                                               |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| 标准向量        | RFC 9421 Appendix B 的 minimal / HMAC / ECDSA / Ed25519（按 profile 选用）；RFC 9530 `Content-Digest` 示例                                        | 签名基逐字节一致；正例验签通过；负例拒绝               |
| 签名基 / 序列化 | 组件顺序、参数顺序 / 类型、`@signature-params` 最后一行、无尾换行、ASCII、重复 / 未知组件、未知 / 不兼容参数、缺字段                              | 与独立实现 / 参考库一致；错误即拒                      |
| 请求覆盖        | method / path / query（含特殊字符、空 query、多参数）/ `@authority` / content-type / `Content-Digest` / ticket / 时间 / nonce / keyid / alg / tag | 任一被改 → 验签 / digest 失败                          |
| body / digest   | 空 body、JSON、unicode、非 JSON、gzip / 压缩、解析前先后顺序、`multipart` 排除                                                                    | 字节口径一致；错 digest 拒绝；不因压缩 / 解压误伤      |
| 重放 / 时间     | 同 nonce / 同签名重放、并发、跨 keyid、窗内 / 窗外、`expires` 超限                                                                                | 仅一路通过；窗边界正确；40113 / 40112 归因正确         |
| alg / 密钥      | 非白名单 alg、`none`、对称 / 非对称混用、错 keyid、key 轮换 / 旧 epoch、错 `tag` / label、多签名策略                                              | 拒绝；不降级                                           |
| 响应            | `@status`、`content-digest`、`content-type`、请求绑定（`req` / requestNonce）、缺头 / 改 body / 跨请求替换                                        | 篡改必拒；跨请求必拒；排除项不误伤                     |
| 版本 / 回滚     | v1 / v2 / 9421 分派；未知版本；头 / 信封不一致；9421 失败后不回落 v2；flag 回滚                                                                   | fail-closed；无静默降级；回滚恢复基线                  |
| 拓扑            | Web、Desktop loopback、反代（X-Forwarded-*）、路径前缀、多域名、CORS 预检、网关透传                                                               | `@authority` / path / query 规范一致；预检不带签名可过 |
| 兼容            | v1 / v2 回归；旧端 / 旧 APK；miniapp / mobile（R3）                                                                                               | 全绿；不删旧断言                                       |
| 观测 / 安全     | 日志无 raw / 签名 / 密钥；指标按版本 / 失败原因 / 端 / 端点                                                                                       | 可观测、可回滚                                         |

## 7. 风险、回滚与停止条件

**主要风险（详见调研 §5.2）**：Structured Fields / 签名基序列化不一致；代理 / loopback 下 `@authority` / `@path` / `@query` 不一致；
`Content-Digest` 与 raw body 字节口径（压缩 / 解压 / 空体）；忽略 digest / 多 digest 挑一个；多签名 / 标签混淆；算法降级；
把 9421 当完整安全方案；CORS / 网关 / 响应头处理；双读期降级；与 per-session / DPoP 同时开工导致变量过多。

**回滚**：`acceptVersions` 去掉 3（服务端一键回 v2）；客户端 feature flag 回 v2；响应签独立开关；旧端 v2 不删；
shadow / observe 先于 enforce；回滚后校验 v2 通过率 / 40112 恢复基线、无重试风暴；无需 DB / contract 回滚。

**停止 / 重新评估条件**：

- R0 发现 profile 覆盖无法等价 v2（例如 ticket / 响应绑定 / 压缩场景无法可靠表达或成本过高）；
- R1 PoC 在真实反代 / 桌面 loopback / CORS 下 `@authority` / `@path` / `@query` 一致性不可控；
- 需要改 DB / contract / 大面积四端才能继续，而用户未批准；
- 无真实互通 / 标准化驱动，且 v2 已满足威胁模型 → 停，保留为长期选项；
- 与 per-session 非对称 / DPoP 同时立项造成排期或安全语义混乱 → 拆开。

## 8. Round8 决策（2026-12-20）与未来触发条件

> **Round8 决策（2026-12-20）**：**A 暂不立项（保持 X-Sign v2）**；B Profile v3 双读、C 仅网关层互通、D 全量替换均保留为条件触发 / 长期选项，不排期。理由是内部四端闭环、无外部互通需求、迁移 18–37 人日、v2 已稳定且 E2E 覆盖；不为「标准」二字叠加第二套签名。**不宣称 RFC 9421 合规**。

**未来触发条件（任一成立再启动 R0 评估）**：

1. 出现对外 API / 第三方 verifier / 网关 / 合作方要求 RFC 9421 互通；
2. 合规 / 外部安全评审明确要求标准签名格式（不只是「偏好」）；
3. v2 因密钥模型（如需 per-session 非对称 / 标准 `alg`）或互操作需要被重新评估，且 v2 稳定、四端升级窗口可接受。

**触发后仍需先拍板（原 9 项保留）**：

1. **驱动**：对外互通 / 第三方 / 标准审计 / 偏好的具体来源与验收标准是什么？
2. **先做哪阶段**：只批 R0（profile + 向量）？还是 R0 + R1（服务端双读 PoC）？时间盒 / owner / 截止？
3. **走哪条路线**：B Profile v3 双读 / C 仅网关层互通 / D 全量替换（长期）？建议 C / B 的 R0–R1。
4. **密钥与算法**：首版 HMAC（`kReq` / `kResp`）还是直接非对称（per-session P-256/Ed25519）？是否与 per-session 非对称分开立项？
5. **覆盖组件**：`@method` + `@authority` + `@path` + `@query`（含 `?`）？`@target-uri`？`@query-param`？`content-type` 是否归一？`x-client-type` 是否签？
6. **响应绑定**：`req` 覆盖请求组件，还是保留应用层 requestNonce / request ID 方案？响应覆盖 `@status` / `content-digest` / `content-type` 是否足够？
7. **网关 / 反代 / loopback**：public URL / authority 规则由谁配置、怎么验证？是否先在网关层做 9421 互通（C）？
8. **版本 / 错误码**：`X-Sign-Version: 3` vs 独立 scheme 头；复用 40112 / 40113 还是新增；与 v2 sunset 的窗口。
9. **与 DPoP 的关系**：DPoP 若触发 B′，是否只作为 token 层，与 RFC 9421 分开；两者是否共用 P-256 会话密钥底座？

## 9. 相关

- [RFC 9421 HTTP Message Signatures 调研](../industry-research/rfc9421-http-message-signatures-research-2026-12-20.md)
- [P1/P2 与长期路线](./request-signing-p1-p2-longterm-plan.md) ｜ [四端 SDK 架构与 Sign v2 数据流](./request-signing-architecture.md) ｜ [请求签名加固计划](./request-signing-hardening-plan.md)
- [DPoP 调研](../industry-research/dpop-rfc9449-research-2026-12-20.md) · [DPoP 计划](./dpop-rfc9449-adoption-plan.md)
- [ADR 0054（Accepted）](../adr/0054-request-signing-hardening-v2-and-device-proof.md) ｜ [四端签名与加密覆盖矩阵](../shared/sign-four-end-coverage.md) ｜ [设备与请求安全](../backend/permissions/request-security.md)
- [roadmap/client-sdk §3.3](../roadmap/client-sdk.md) ｜ [架构待办](../monorepo/architecture-todo.md)
