# RFC 9421 HTTP Message Signatures（+ RFC 9530 Content-Digest）调研：与 X-Sign v2 的映射与迁移评估（2026-12-20）

> **Round8 决策状态（2026-12-20）**：**A 暂不立项 / 保持 X-Sign v2；RFC 9421 Profile v3 迁移保留条件触发（不排期）**；迁移粗估 18–37 人日，无外部互通驱动时不立项 —— 见 [RFC 9421 迁移计划](../plans/rfc9421-http-message-signatures-migration-plan.md)（§8）。本文正文保留 2026-12-20 调研时点的事实。
> **定位**：用户明确「后续可能按 RFC 9421 这个 HTTP 标准改造现有设计和架构」；本文是**架构迁移调研**（不实施），
> 配套分阶段计划见 [RFC 9421 迁移计划](../plans/rfc9421-http-message-signatures-migration-plan.md)。
> **状态**：**本轮不实施、不改 X-Sign v2**；Round7 P0（Sign v2 / ticket / 响应签 / R2-B）**已落地**（收口 `b6c56772`）；RFC 9421 本身未实施（A 保留 v2 借鉴；B profile 18–37 人日）。
> 结论是「长期标准选项 / 需要时再迁」，**不是必选**；与 OPAQUE 无关，也不是「OPAQUE 推荐流程」。
> **方法**：以 RFC 9421 / RFC 9530 正文（2026-12-20 取回）为主，辅以 RFC 8941（Structured Fields）、RFC 9110 与公开生态资料；
> 未在本仓做 PoC / 互通测试。外部实现的支持状态以实施前核实为准。
>
> **相关**：[请求签名 P1/P2 与长期路线](../plans/request-signing-p1-p2-longterm-plan.md) ｜
> [四端 SDK 架构与 Sign v2 数据流](../plans/request-signing-architecture.md) ｜ [请求签名加固计划](../plans/request-signing-hardening-plan.md) ｜
> [ADR 0054](../adr/0054-request-signing-hardening-v2-and-device-proof.md) ｜ [DPoP 调研](./dpop-rfc9449-research-2026-12-20.md) ｜
> [开源自托管反滥用调研](./self-hosted-open-source-anti-abuse-research-2026-12-20.md) ｜ [接口签名安全防护](../shared/sign.md)

## 0. 结论速览

1. **RFC 9421（HTTP Message Signatures，2024-02，Standards Track）** 是 IETF 对「HTTP 消息成分签名」的标准化：
   用一组**覆盖组件（covered components）** + **签名参数（signature parameters）** 构造**签名基（signature base）**，
   用 `Signature-Input` 与 `Signature` 两个 HTTP 字段传递；支持对称 HMAC 与非对称签名，也支持请求 / 响应 / 多重签名。
   **RFC 9530（Digest Fields，2024-02）** 定义 `Content-Digest`（对实际消息内容）与 `Repr-Digest`（对 representation），取代 RFC 3230 的 `Digest`；
   RFC 9421 **本身不直接覆盖 body**，要签 body 必须把 `Content-Digest` 作为覆盖组件（如 `"content-digest"`）。
2. **它是「工具箱」而不是完整安全协议**：RFC 9421 §1.4 要求应用 / profile 自己规定：覆盖组件集合与必需参数、Structured Field 类型、
   取公钥 / 验签密钥的方式、允许算法、算法与 key / 上下文是否匹配、重放与时间窗、标签（tag）、响应与请求的关联等。
   **协议语义（ticket、CAP / Risk 绑定、会话 / 设备绑定、epoch / kid 轮换、错误码、版本治理）不会因为换成 RFC 9421 而消失**，仍在应用层。
3. **与现有 X-Sign v2 是「目标相近、格式与 canonical 不同」**：v2 用长度前缀字段 + 自定义 `X-Sign: v2.<kid>.<hmac>` + `X-Timestamp` / `X-Nonce` /
   `X-Sign-Ticket` + `X-Response-Sign`；RFC 9421 用 Structured Fields 的 `Signature-Input` / `Signature`、`@method` / `@path` / `@query` /
   `@authority` 等派生组件、`created` / `expires` / `nonce` / `keyid` / `alg` / `tag` 参数，以及 `@signature-params` 必须作为签名基**最后一行**。
   **不能把 v2 的 HMAC 原文塞进 RFC 9421 头就宣称兼容**；需要按标准重新实现 canonical 与验签并做测试向量对拍。
4. **迁移不是只有「全换」一条路**：可选（A）保持自定义 v2、只借鉴思路；（B）定义 **RFC 9421 Profile v3**，与 v2 双读双签 / 按版本分派，
   先 Web/Desktop 再四端；（C）仅在网关 / 对外互通 / 第三方客户端层用 RFC 9421，内部仍用 v2；（D）最终全量替换 v2。
   **建议**：当前（v2 尚在实施）不迁；先把 v2 稳定 + 观测真实需求；若用户要推进标准化，先做「profile 草案 + RFC 9421 服务端双读 PoC」，
   分阶段、可回滚、无静默降级。
5. **RFC 9421 与 per-session 非对称天然搭配**：其注册算法含 `ed25519`、`ecdsa-p256-sha256`、`rsa-pss-sha512`、`hmac-sha256` 等；
   如果未来采用 per-session 非对称（或 DPoP），RFC 9421 可作为请求 / 响应签名的标准格式。但**采用 RFC 9421 不会自动获得非对称密钥 /
   token 绑定 / DPoP 语义**——那仍是独立的密钥与 token 设计。
6. **主要成本 / 风险**：Structured Fields 与 `@signature-params` 的精确序列化；多组件 / 多签名 / 参数顺序；反向代理 / 桌面 loopback /
   路径前缀导致 `@authority` / `@path` / `@query` / `@target-uri` 不一致；`Content-Digest` 的「消息内容（含 content coding 后）」与
   v2「raw body 字节」差异；CORS（`Signature-Input` / `Signature` / `Content-Digest` 都不在 safelisted 头里）；body 压缩 / 流式 / 多部分；
   非对称密钥 / 轮换 / 吊销与重放仍是应用层；四端 SDK 与网关 / 生态兼容需 PoC。
7. **采纳现状（公开资料）**：标准已稳定并有 Go / Java / Python / JS / PHP 等多语言实现；**Web Bot Auth**（Cloudflare / OpenAI 等推动，
   用 RFC 9421 给 agent / bot 请求签名）与 **Open Payments / Interledger** 等已在用；但普通业务 API 的默认签名仍是自定义 HMAC / OAuth / mTLS。
   对 Walnut，这是「**长期 / 有互通或标准化驱动时**」的选项，不是现在必须做的升级。

## 1. 标准与采纳现状

| 项        | 内容                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| RFC 9421  | **HTTP Message Signatures**，2024-02，Standards Track；定义 HTTP 消息组件、签名参数、签名基、`Signature-Input` / `Signature`、`Accept-Signature`、算法注册表、安全 / 隐私考量。参考向量见 Appendix B                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| RFC 9530  | **Digest Fields**，2024-02，Standards Track；定义 `Content-Digest`、`Repr-Digest`、`Want-Content-Digest` / `Want-Repr-Digest`，取代 RFC 3230 的 `Digest` / `Want-Digest`；RFC 9421 用它覆盖 body                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 依赖      | RFC 8941（Structured Field Values，`Signature-Input` / `Signature` / `Content-Digest` 都是 Structured Fields）、RFC 9110（HTTP 语义）、RFC 9421 算法注册表                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 算法      | RFC 9421 §6.2.2 注册的 `alg` 参数值只有 6 个：`rsa-pss-sha512`、`rsa-v1_5-sha256`、`hmac-sha256`、`ecdsa-p256-sha256`、`ecdsa-p384-sha384`、`ed25519`。JWS 算法（`ES256` 等）走 §3.3.7 的另一条路，**此时不写 `alg` 参数**；应用仍需定义允许集合与密钥 / 算法绑定规则                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 生态      | 标准稳定，但**库 / 网关仍不统一、不能直接替换**：**Web Bot Auth** 用 RFC 9421（公开资料：Ed25519、只覆盖 `@authority` / `@method` 等子集、不支持 `sf` / `bs` / `key` / `req` / `@query-param`、推荐短 `expires`、目前不做 nonce 重放校验）；**Open Payments / Interledger** 要求 RFC 9421 请求签名；`curl` 8.22.0 起有 experimental HTTPSIG（Ed25519）；未见 nginx / Envoy 核心内置验签器（多为商业模块 / 扩展）；npm 侧库多为 pre-1.0 或 README 仍标 draft（如 Cloudflare `http-message-sig` 0.4.0、`dhensby/http-message-signatures`、`@misskey-dev/node-http-message-signatures`、`@sdxc/digest-fields` 等，采用前逐一核实维护 / 审计状态）。一般业务 API 仍以自定义签名 / OAuth Bearer / mTLS 为主 |
| 与 Walnut | 现状是自定义 `X-Sign` v1 / v2 设计（v2 实施中）；没有 RFC 9421 实现、没有 `Signature-Input` / `Signature` / `Content-Digest` 头；没有 profile                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

> **读法**：RFC 9421 标准本身稳定，足以作为长期候选；但生态 / 库 / 网关支持仍不统一，**不是「装上库就能替换」**。它要求**部署方定义 profile**，
> 收益主要体现在互通 / 标准审计 / 多实现兼容。若只是自有四端 + 自有服务端，自定义 v2 与 RFC 9421 的安全目标相同，
> **不是安全升级**（安全取决于密钥、覆盖、重放、时间窗与实现正确性）。

**库选型注意（2026-12 公开快照，实施前复核）**：`http-message-sig` 0.4.0（pre-1.0、无 HMAC）；`dhensby/http-message-signatures` 1.1.2（README 仍写 draft rev13、未见 nonce / tag）；`@misskey-dev/node-http-message-signatures` 1.1.3（偏 ActivityPub）；`@sdxc/digest-fields` 2026.12.15（MIT，sha-256 / sha-512）。
建议 R0 **至少两家实现交叉对拍 + 自建 profile canonical 兜底**，不要直接依赖单一库；库只做底层解析 / 验签，profile 约束与密钥 / 重放 / 错误策略仍由本仓掌握。

## 2. 组件、参数与签名基 {#components}

### 2.1 HTTP 消息组件

RFC 9421 的「覆盖组件」分两类（组件名在签名基里是带引号的 String）：

| 类别                                        | 示例                                                                                                               | 说明                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 派生组件（derived components，以 `@` 开头） | `@method`、`@target-uri`、`@authority`、`@scheme`、`@request-target`、`@path`、`@query`、`@query-param`、`@status` | 从 HTTP 消息的语义成分派生；**`@path` 是 target URI 的实际绝对 path（空归一 `/`，不 percent-decode）**，**不是 v2 剥离 `/{prefix}/v{version}` 后的业务 path**；`@query` **包含前导 `?`**（空 query 为单独 `?`）；`@query-param` 是解析 / 重编码后的单个 query 参数（必须带 `name`、只从 target URI 取，语义与 raw query 有差异）；`@status` 用于响应；`@authority` 排除 userinfo 等 |
| HTTP 字段（非 `@`）                         | `content-digest`、`content-type`、`content-length`、`authorization`、`x-nonce` 等                                  | 按 RFC 9421 §2.1 的规则做字段值 canonicalization（Structured Field 可用 `sf` 参数）；字段必须存在，否则签名基构造失败（除可空场景）                                                                                                                                                                                                                                                 |

- 组件可带参数：`sf`（按严格 Structured Field 序列化）、`key`（取 Dictionary 成员）、`bs`（binary-wrapped）、`req`（**仅响应**中使用，表示取关联请求的组件值）；
  `req` 不能用于请求签名；RFC 不建议把请求的 `Signature` / `Signature-Input` 本身纳入响应签（「签名的签名」不等价于传递覆盖，且有已知风险）。
- 同一组件标识（含参数）不能在覆盖列表里重复；未知组件 / 未知或不兼容参数 / 组件缺失都**必须失败**，不能跳过。
- `@signature-params` **不能**出现在覆盖组件列表里；它必须总是签名基的**最后一行**，由签名参数自动生成（保证签名覆盖自身元数据）。

### 2.2 签名参数（Signature Parameters）

规范参数（都在 `@signature-params` 这一行被签名，所以改参数等于改签名基）：

| 参数      | 类型               | 含义 / 本仓映射注意                                                                                                                                                                                                                                                        |
| --------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `created` | Integer（Unix 秒） | 签名创建时间（RECOMMENDED）；**v2 `X-Timestamp` 是毫秒**，迁移需换算 / 明确精度                                                                                                                                                                                            |
| `expires` | Integer（Unix 秒） | 过期时间（可选）；服务端仍可按本地策略更早拒绝；v2 目前靠时间窗，没有 per-signature `expires`                                                                                                                                                                              |
| `nonce`   | String             | 随机唯一值；服务端仍需自己做重放缓存；v2 `X-Nonce`（32 hex）可对应，但语义 / TTL 需重定                                                                                                                                                                                    |
| `alg`     | String             | **只能用** RFC 9421 §6.2.2 的 6 个注册名（`rsa-pss-sha512` / `rsa-v1_5-sha256` / `hmac-sha256` / `ecdsa-p256-sha256` / `ecdsa-p384-sha384` / `ed25519`）；**JWS 算法（`ES256` 等）按 §3.3.7 另路，且不使用 `alg` 参数**；须与密钥 / 策略一致的白名单（不能由请求自报决定） |
| `keyid`   | String             | 取验证密钥的标识；可对应 v2 `kid`（`e<epoch>`）或未来会话公钥 ID；解析规则由应用定义                                                                                                                                                                                       |
| `tag`     | String             | 应用 / profile 标签（例如 `walnut-api-v3`），用于区分用途 / 防跨协议混用；v2 用 `X-Sign-Version` 表达版本，迁移时需决定是否同时保留                                                                                                                                        |

参数顺序由签名方决定，但一旦选定不能在验证时变；RFC 建议应用要求必需参数（例如本仓 profile 应要求 `created` + `keyid` + `alg` + `tag` + `nonce`）。

### 2.3 签名基（Signature Base）

构造规则（RFC 9421 §2.5，摘要）：

1. 按覆盖组件列表**顺序**，对每个组件输出一行：`"<组件标识>": <canonical 值>\n`（组件标识含参数时如 `"@query-param";name="b"`）；
2. 最后追加一行：`"@signature-params": <签名参数 Inner List 的严格序列化>`（**不带末尾换行**）；
3. 整个签名基必须是 ASCII；重复组件 / 未知组件 / 参数错误 / 取不到值 → 立刻失败；
4. 签名 / HMAC 的输入就是这个字节串（不是 HTTP 原文，也不是 v2 的长度前缀串）。

示例（**示意**，签名值用占位符；输入与 RFC 9421 的示例同形）：

```http
POST /foo?param=Value&Pet=dog HTTP/1.1
Host: example.com
Content-Type: application/json
Content-Digest: sha-256=:<base64 digest>:
Content-Length: 18

{"hello": "world"}
```

```text
Signature-Input: sig1=("@method" "@authority" "@path" "@query" "content-digest" "content-type");created=1618884473;keyid="walnut-e20452";alg="hmac-sha256";tag="walnut-api-v3"
Signature: sig1=:<base64 signature>:
```

对应签名基：

```text
"@method": POST
"@authority": example.com
"@path": /foo
"@query": ?param=Value&Pet=dog
"content-digest": sha-256=:<base64 digest>:
"content-type": application/json
"@signature-params": ("@method" "@authority" "@path" "@query" "content-digest" "content-type");created=1618884473;keyid="walnut-e20452";alg="hmac-sha256";tag="walnut-api-v3"
```

### 2.4 `Signature-Input` 与 `Signature` 字段

- `Signature-Input`：Structured Field **Dictionary**，每个成员 `label=("<组件>" ...);参数...`，即一个带参数的 Inner List；`Signature` 的成员必须用**相同 label**。
- `Signature`：Structured Field **Dictionary**，每个成员 `label=:<签名字节序列>:`（Byte Sequence；**标准 base64（RFC 4648 §4，含 `+` `/` 与 `=` padding），不是 base64url**）。
- 支持**多个签名**（不同 label、不同 key / alg）；验证方按本地策略选一个并确保 `Signature` 与 `Signature-Input` 的 label 一一对应；
  多个签名不会互相替代，不能「挑一个能过的就行」而不做策略约束。`Accept-Signature` 可请求对响应签名 / 指定参数（可选，不是必需）。
- **label 本身没有安全语义**（只是匹配 `Signature-Input` 与 `Signature` 的键）；选择哪个签名 / 是否接受应由 `tag` 与应用策略决定；
  应防标签混淆 / 重放（RFC §7.2.5 / §7.2.6），并固定应用要求的 `tag` / 必需组件。

### 2.5 算法

`HTTP_SIGN` / `HTTP_VERIFY` 是对签名基字节串做签名 / 验签的通用原语；RFC 9421 §3.3 定义了算法：
`rsa-pss-sha512`、`rsa-v1_5-sha256`、`hmac-sha256`、`ecdsa-p256-sha256`、`ecdsa-p384-sha384`、`ed25519` 是 §6.2.2 注册的 **`alg` 参数值**；
JWS 算法（如 `ES256`）走 §3.3.7 的**另一条路径**，此时 **`alg` 参数不使用**（不能写 `alg="ES256"`）。
`hmac-sha256` 是**直接 HMAC-SHA256(signature base)**，没有额外 prehash（见 §3.3.3；现有 Reported erratum 9395（2026-12-06 report，未 verified）只是措辞澄清）。
验证方必须：只接受白名单算法；确认算法与密钥材料 / 上下文一致（**算法不能由请求自报值决定**）；禁止 `none` / 对称与不对称混用；防降级；
密钥解析（`keyid`）失败即拒绝；**不要把 `keyid` 当作 URL 去远程取钥**（密钥只能来自可信本地配置 / 注册）。

### 2.6 RFC 9530 `Content-Digest`（与 `Repr-Digest`）

- `Content-Digest` 是 Structured Field **Dictionary**：`sha-256=:<base64 SHA-256 of message content>:`（算法 key 小写；Byte Sequence 用**标准 base64**，不是 hex、不是 base64url）；
  计算对象是 **actual message content**（`Content-Encoding` 等 content-coding 之后的线上字节）；`Repr-Digest` 才是对 selected representation（编码前 / range 重建前）计算。
  这两者由 RFC 9530 定义，**profile 只能选「用哪个字段」，不能重新定义 `Content-Digest` 的字节层**。
- RFC 9421 **不直接签 body**：要在签名里覆盖内容，必须让 `Content-Digest` 字段出现在覆盖组件中（如 `"content-digest"`），并**同时覆盖 `content-type`**；
  若涉及 content-coding，还要按 RFC 9530 §6.3 覆盖 `content-encoding` 等 representation metadata（不能只签 digest）。
  验证方必须先验签，再**对实际收到的内容复算 digest** 并核对（RFC 9421 §7.2.8；不是只验签就够），在解析 JSON 之前完成；
  还要防「算法降级 / 多 digest 挑一个 / 不验证直接忽略」。
- **与 v2 的差异**：v2 是对实际发送的 raw request body 字节取 SHA-256 并写进长度前缀 canonical；RFC 9530 是 HTTP 头 `Content-Digest`，
  digest 是 **content 字节**（若响应经 gzip 中间件压缩，`Content-Digest` 必须对压缩后的实际 content 计算；若想在压缩前算，应改用 `Repr-Digest` 并在 profile 说明）。
  因此服务器 body parser / 压缩 / 反代解压重压都会影响 digest；服务端要显式保留验签 / digest 所需的原始字节（v2 的 raw body 捕获已有先例），
  固定顺序（先算 digest → 签名 → 发送；验证在解压 / 解密前完成），并在 R0 用 gzip / 空 body / 非 JSON 用例钉住。
- `Repr-Digest` 适合「同一 representation 被 Range / 转码后仍可验证」等场景；本仓第一版 request / response 签名用 `Content-Digest` 即可，不默认要求 `Repr-Digest`。

## 3. 与 X-Sign v2 的映射 / 差异 {#mapping}

> 下表左边是 [请求签名加固计划](../plans/request-signing-hardening-plan.md) 的 v2 设计（Round7 已实施；落地字段以 [Round7 实现摘要](../monorepo/round7-signing-hardening.md) 为准：保留 UA / `ticketId`、响应 raw 不含 method/path），右边是 RFC 9421 / RFC 9530 的对应物。
> 「对应」不等于「可直接替换」——canonical 与签名基不同，任何映射都需要新实现和测试向量。

| X-Sign v2（设计）                                                                      | RFC 9421 / 9530 对应                                                                                                                                       | 差异 / 迁移注意                                                                                                                                                                                                                                                                                                                                                       |
| -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `X-Sign-Version: 2`                                                                    | 无标准版本字段；用 `tag`（如 `walnut-api-v3`）+ `keyid` / profile 区分                                                                                     | 版本分派 / 兼容窗口仍需应用层（可保留 `X-Sign-Version` 做 v2 / 9421 分派、未知值 fail-closed）                                                                                                                                                                                                                                                                        |
| `X-Sign: v2.<kid>.<hmac>`                                                              | `Signature-Input: sig1=(...);...keyid="<kid>";alg="hmac-sha256"...` + `Signature: sig1=:<sig>:`                                                            | 字段名 / 结构完全不同；`kid` 语义可沿用，但 label、alg、签名编码要按标准                                                                                                                                                                                                                                                                                              |
| 长度前缀 canonical：`method` / `path` / `query`                                        | `@method`、`@path`、`@query`（含 `?`；或 `@target-uri` / `@query-param`）                                                                                  | RFC 用派生组件 + 严格序列化；**`@path` 是实际完整绝对 path（含 `/api/v1` 等前缀，空归一 `/`，不 percent-decode）**，不能沿用 v2 剥离 `/{prefix}/v{version}` 后的业务 path——若坚持签剥离后的 path，就不是标准 `@path`（只能用自定义组件 / 字段，失去互通价值）；query 是否按 `@query-param` 拆、host / authority 如何取都要 profile 定；**不能再沿用 v2 的长度前缀串** |
| `content-type`（v2 设计：小写 media type，去参数）                                     | 字段 `content-type`（RFC 9421 字段 canonicalization，保留字段值语义）                                                                                      | v2 的归一规则与 RFC 字段值不一定相同；若 profile 要求去参数，需两边一致实现并在签名基用归一后的值（不能只签原始头）                                                                                                                                                                                                                                                   |
| `raw body SHA-256`（v2 写进 canonical）                                                | `Content-Digest: sha-256=:...:`（标准 base64）头 + 覆盖 `"content-digest"` + `"content-type"`（+ 适用时 `"content-encoding"`）                             | v2 直接对发送的 raw body 取 hash 并写入 canonical；RFC 9421 把 digest 放 HTTP 头（body 不在签名基里）；`Content-Digest` 按 RFC 9530 固定对 actual content（content-coding 后），`Repr-Digest` 对编码前 representation；**不能由 profile 重新定义字节层**；响应经 gzip 时对压缩后 content 算（或改用 Repr-Digest 并说明）；空 body / 非 JSON 也需定义                  |
| `X-Timestamp`（毫秒）                                                                  | `created`（Unix **秒**）+ 可选 `expires`                                                                                                                   | 单位 / 精度不同；时间窗仍由服务端策略（`created` 窗口 / `expires` 上限）；时钟偏移与重试语义仍需设计                                                                                                                                                                                                                                                                  |
| `X-Nonce`（32 hex）                                                                    | `nonce` 参数（String，签名参数）                                                                                                                           | 仍是应用层一次性 / 重放缓存（`jti` 概念在 9421 里没有；不能因标准有 `nonce` 就假设自动防重放）                                                                                                                                                                                                                                                                        |
| `kid`（`e<epoch>`）                                                                    | `keyid` 参数                                                                                                                                               | 取密钥 / 验签密钥的规则由 profile 定义；epoch 派生 / 轮换仍是应用层（`kReq` / `kResp` 的 HKDF 逻辑不因 9421 改变，除非同时改用非对称）                                                                                                                                                                                                                                |
| `X-Sign-Ticket` + canonical `ticketId`                                                 | 覆盖请求头 `"x-sign-ticket"`（字段必须存在，或按 profile 在无票路由省略） / 或自定义组件                                                                   | RFC 9421 没有「一次性 ticket」概念；签名不解决「票只能用一次」——它仍是服务端状态（GETDEL / 绑定校验）；需要定义「ticket 头是否必须被覆盖」和「是否参与签名参数」                                                                                                                                                                                                      |
| `X-Response-Sign: v2.<kid>.<hmac>`（响应绑定 requestNonce + status + bodySha256）      | 响应 `Signature-Input` / `Signature`：`@status`、`content-digest`、`content-type`，可用 `req` 参数覆盖关联请求组件（如 `"x-nonce";req` / `"@method";req`） | 响应签也要新 canonical；RFC 不建议把请求 `Signature` / `Signature-Input` 本身纳入响应签；想绑定请求 nonce 时，可用 `req` 覆盖请求的非签名字段（如 `x-nonce`），或保留自己的 requestNonce 方案并在 profile 写明；不能宣称「用了 9421 就自动防跨请求替换」                                                                                                              |
| endpoint 保护清单 / ticket 路由 / step-up / CAP / Risk 绑定                            | 无对应；应用层                                                                                                                                             | 完全保留：哪些路由要 ticket / step-up / 响应签、CAP / Risk 结论绑定、敏感操作一次性授权，都仍是服务端策略与状态                                                                                                                                                                                                                                                       |
| 会话 / 设备绑定（`kReq` 由 sessionKey + aesKey + epoch 派生；native AT + x-device-id） | 无对应；应用层 / 密钥选择                                                                                                                                  | RFC 9421 只规定签名格式；密钥绑定与「哪个密钥属于哪个会话 / 设备」由应用层解析 `keyid` / token 绑定决定                                                                                                                                                                                                                                                               |
| 双读 / 灰度 / 不静默降级 / 无静默回退                                                  | 无对应；应用层                                                                                                                                             | 版本分派（v2 vs 9421）、`minVersion`、回滚开关仍需自建                                                                                                                                                                                                                                                                                                                |

### 3.1 不能一一映射的语义（必须留在应用层）

- **一次性 ticket**（发行、`GETDEL` 原子消费、绑定 `user/sid/device/kid/action/method/path/bodyHash`、CAP / Risk / step-up 前提、重放 / 过期 / 40119 语义）。
- **CAP / Risk 结果绑定**、端点保护清单（sign tier）、高风险操作 15 分钟授权替代。
- **epoch / purpose HKDF 与 `kid` 轮换**、`kReq` / `kResp` 分域；`exportKey` 不参与签名。
- **响应签名的范围选择**（成功 JSON / 错误壳 / SSE / 文件 / CAP 协议）与客户端 fail-closed 重试预算。
- **多端 / 旧端兼容、灰度、回滚、错误码与 40112 / 40113 归因**、观测与告警。
- **密钥登记（PoP / R2-B）、设备 key 绑定、token key binding、DPoP** 等（RFC 9421 可以配合它们，但不替代）。

### 3.2 结论：是「格式与 canonical 的标准化」，不是「安全能力自动升级」

- 如果目标是「**我们想要一个标准、别人也能验的 HTTP 签名格式**」→ RFC 9421 对症；如果目标是「**更强的防篡改 / 防重放 / 密钥不共享**」→ 应看覆盖是否完整、密钥生命周期、token 绑定、防重放与实现正确性，换头名不自动变安全。
- 与 OPAQUE 无关；与 DPoP 互补：DPoP 管 token 与 key 的绑定（且不覆盖 body），RFC 9421 管请求 / 响应消息成分签名（可覆盖 body digest），两者可叠加，但仍需各自配置 / 测试，不能互相替代。
- 与 per-session 非对称天然搭配：RFC 9421 的 `alg` 允许 `ecdsa-p256-sha256` / `ed25519`，届时验签密钥来自会话公钥；HMAC 版 RFC 9421 仍共享 secret，不解决「共享密钥被提取」。

## 4. 向 RFC 9421 迁移的架构选项 {#migration-options}

> 详细分期 / 工作包 / 验收 / 回滚见 [RFC 9421 迁移计划](../plans/rfc9421-http-message-signatures-migration-plan.md)；
> 本节给出架构层面的比较与建议。

### 4.1 选项 A：保持自定义 v2（只借鉴，不迁移）

- 继续 `X-Sign: v2.<kid>.<hmac>` + 自定义 canonical + `X-Response-Sign`；可以借鉴 RFC 9421 / 9530 的**思想**（如把 body digest 单独放头、
  明确覆盖组件清单、`tag` 区分用途、请求 / 响应绑定），但**不声称** RFC 9421 兼容。
- 优点：不增加实现 / 互操作 / 网关改造成本；v2 已按本仓威胁模型设计（长度前缀防歧义、ticket、epoch、响应签、双读）。
- 缺点：不是标准格式，第三方 / 网关 / 工具链不能直接用 RFC 9421 的库验；长期自行维护 canonical 与版本。
- **适用**：只有自有四端、无外部互通 / 标准化要求。当前默认建议。

### 4.2 选项 B：RFC 9421 Profile v3 与 v2 双读（长期主线候选）

- **定义「Walnut RFC 9421 Profile」（草案）**：固定覆盖组件集合、必需签名参数、算法白名单、`keyid` 解析、`tag`、
  `Content-Digest` 要求、请求 / 响应双向规则、重放 / 时间窗、错误码映射、版本分派。profile 是迁移的**第一交付物**，不是可选项。
- **双读**：服务端同时支持 v2 verifier 与 RFC 9421 verifier；用 `X-Sign-Version: 3`（或独立 scheme / header）显式分派；
  未知版本 fail-closed；**不允许** 9421 失败后静默降级 v2。
- **双签 / 单签**：客户端按构建 flag 与服务端 `supportedVersions` 选择；在过渡期可让 Web/Desktop 发 9421（v3），旧端继续 v2；
  不建议同一请求同时带两套签名（重复防重放 / 成本 / 歧义），除非仅作为影子验证（shadow，不改变放行）。
- **覆盖面**：先请求签名（含 `Content-Digest`），再响应签名（`@status` + `content-digest`，用 `req` 覆盖请求 nonce / method / ticket 等）；
  再考虑四端（miniapp / mobile 的签名库 / 包体 / 兼容）。
- **兼容**：旧端 v1 / v2 的双读窗口、`minVersion`、灰度、回滚和 sunset 继续沿用 v2 的版本治理。
- **优点**：标准格式 + 生态库可验；未来可平移 `alg` 到 per-session 非对称（`ecdsa-p256-sha256` / `ed25519`）；响应签名与请求绑定可按标准表达。
- **缺点**：需要新 SDK signer、服务端 verifier、网关 / CORS、测试向量、双读窗口；`Content-Digest` 与 v2 raw body 的差异要处理；
  不是安全能力自动升级（仍要钥匙 / 重放 / ticket / 密钥轮换）。

### 4.3 选项 C：RFC 9421 只用于网关 / 对外互通层

- 在网关 / 边缘或对外 API 层用 RFC 9421（例如给第三方 / agent / B2B 请求签名，或接入 Web Bot Auth 类生态），内部应用仍保留 v2；
  网关验签后转内部签名 / mTLS / 可信网络。
- 适合：外部互操作驱动、第三方客户端、合作方网关；可先做独立 PoC，不动四端与主 API。
- 不适合：想「一套统一到四端」；会形成两套签名体系与两套测试面。
- **注意**：网关到应用之间仍要保证内部链路可信（mTLS / 网络隔离 / 内部签名），否则网关就是新的信任边界。

### 4.4 选项 D：全量替换 v2（长期目标，不是现在）

- 当 9421 覆盖全部请求 / 响应，四端 + 网关 + 运维都稳定，且 v2 流量归零后，分窗口停发 / 删解析 / 删头 / 删文档；
- 可与 per-session 非对称统一切换（`alg` 从 `hmac-sha256` → `ecdsa-p256-sha256`），但那会同时引入两重变量，建议分开。
- 成本最高，只有在 B / C 证实价值后再做。

### 4.5 建议

1. **当前**：保持 v2（A）。v2 正在 Round7 实施，先把 v2 + ticket + 响应签稳定、拿到指标；**不要**在 v2 未稳定时并行迁 9421。
2. **若用户要推进标准化**：批准「Profile 草案 + 服务端双读 PoC」阶段（R0 / R1，见迁移计划），用 RFC 9421 Appendix B 向量 + 自建向量验证；
   先请求、后响应；先 Web/Desktop、后四端。
3. **若目的是对外互通 / 第三方 / agent**：优先选 C（网关层 9421），不要动四端主路径。
4. **若未来采用 per-session 非对称 / DPoP**：那时再评估「v3 = RFC 9421 + 非对称」；RFC 9421 是格式，不替代密钥与 token 设计。

## 5. 迁移成本、风险与前置条件

### 5.1 粗估（推断，非承诺；须 PoC 校准）

| 阶段                                         | 范围                                                                                                                                   |              粗估 | 备注                                                               |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ----------------: | ------------------------------------------------------------------ |
| R0 profile + 测试向量（不接业务）            | 覆盖组件 / 参数 / `Content-Digest` / 版本分派 / keyid / 错误语义 / 请求 + 响应 profile；RFC Appendix B 向量 + 自建正反向量；参考库对拍 |          2–4 人日 | 产出是 profile 文档 + vectors；不进入主链                          |
| R1 服务端双读（v2 + 9421，shadow / observe） | 新 verifier、canonical、`Signature-Input` / `Signature` / `Content-Digest` 解析、时间 / nonce / 重放、头 / CORS、指标；不改放行        |          4–8 人日 | 与 v2 隔离；需要解析器 / 库选型与安全评审                          |
| R2 SDK signer + Web/Desktop 灰度             | `@walnut/sign-sdk` 9421 signer、`Content-Digest` 取字节时机、request 版本选择 / 重试预算、灰度 / 回滚                                  |          4–8 人日 | 需定「双签 or 单签」；旧端 v2 继续                                 |
| R3 四端 + 网关 / 响应签 / 观测 / 文档        | miniapp / mobile、响应签名、网关、CORS、E2E、迁移文档、错误码 / 指标                                                                   |         6–12 人日 | 以 R1/R2 结论为准；可能拆批                                        |
| R4 收窄 / sunset v2                          | `minVersion`、删解析 / 头 / 文档、清理                                                                                                 |          2–5 人日 | 旧端升级窗口决定；不可硬删                                         |
| 合计（全量，不含 per-session 非对称）        |                                                                                                                                        | **约 18–37 人日** | 粗估，不含真机 / 外部合规 / 网关采购；若只做 C（网关互通）会小很多 |

### 5.2 风险登记

| 风险                                                                                          | 影响                             | 缓解                                                                                                                                                                                                                                                                                     |
| --------------------------------------------------------------------------------------------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Structured Fields / `@signature-params` 序列化不一致                                          | 验签全挂 / 互操作失败            | 用成熟解析库；RFC Appendix B 向量 + 自建向量 + 跨库对拍；profile 固定参数顺序 / 类型                                                                                                                                                                                                     |
| `@authority` / `@path` / `@query` / `@target-uri` 在反代、桌面 loopback、前缀下不一致         | 401 风暴                         | 像 v2 一样定义 canonical public URL 规则；受信 `X-Forwarded-*` / 配置；E2E 覆盖真实拓扑                                                                                                                                                                                                  |
| `Content-Digest` 与 v2 raw body 的字节口径不同（`Content-Encoding`、压缩、解压重压、空 body） | digest 不符 / 误拒               | 按 RFC 9530 固定：`Content-Digest` 对 actual content（content-coding 后）；`Repr-Digest` 对编码前 representation；响应 gzip 时对压缩后 content 算 / 或改 Repr-Digest；服务端显式保留验签所需原始字节；同时覆盖 `content-type`（+ 适用时 `content-encoding`）；测试 gzip / 空体 / 非 JSON |
| 忽略 digest / 多 digest 挑一个 / 验签后不核 body                                              | 完整性形同虚设                   | 验证方策略：必需 `content-digest`、算法白名单、验签与 digest 双检查、失败即拒                                                                                                                                                                                                            |
| 多签名 / 标签混淆                                                                             | 绕过应用策略                     | profile 固定必需 label / tag / 必需组件；多签名只在受控场景；不「挑一个能过的」                                                                                                                                                                                                          |
| 算法降级 / 密钥混淆                                                                           | 伪造                             | alg 白名单 + 密钥与 alg 绑定；`keyid` 解析失败即拒；禁止对称 / 非对称混用                                                                                                                                                                                                                |
| 把 RFC 9421 当完整安全方案（忽略 ticket / 重放 / 密钥生命周期）                               | 真实缺口仍在                     | profile + 应用层清单（本文 §3.1）；测试与评审逐项核对                                                                                                                                                                                                                                    |
| CORS / 网关 / 响应头处理                                                                      | 浏览器预检失败 / 头被剥 / 缓存错 | `Signature-Input` / `Signature` / `Content-Digest` 进 allowHeader；响应头 expose；预检不要求签名；网关透传测试                                                                                                                                                                           |
| 双读期版本混淆 / 降级                                                                         | 绕过 9421 校验                   | 显式版本分派、未知版本 fail-closed、失败不回落 v2；指标按版本                                                                                                                                                                                                                            |
| 工作量被低估 / 与 per-session、DPoP 同时开工                                                  | 排期失控、变量过多               | 先 R0 profile + PoC；与 per-session / DPoP 分开立项；不把 9421 当「安全问题一键修复」                                                                                                                                                                                                    |
| 旧端 / 旧 APK 不升级                                                                          | v2 长期无法 sunset               | 沿用 v2 的灰度 / 升级窗口；不建议为 9421 提前强推                                                                                                                                                                                                                                        |

### 5.3 前置条件（开工前）

1. **用户明确驱动**：是外部互通 / 第三方验签 / 标准审计，还是「想用标准」？没有具体驱动时不建议开工。
2. **v2 稳定**：Round7 P0 已合入并经过观察；否则双读 / 回滚面太大。
3. **Profile 草案**先评审：覆盖组件清单（请求 / 响应）、必需参数、`Content-Digest` 算法（sha-256）、`keyid` / key 解析、`tag`、版本分派、重放与窗口、错误映射。
4. **库 / 实现选型**：Structured Fields 解析、签名算法库（HMAC / ECDSA / Ed25519 等）、是否复用现有 `@walnut/sign-sdk` 的底层 crypto；评估许可证、维护与包体（小程序）。
5. **网关 / 代理 / CORS / 观测**方案；测试向量与正反用例；回滚开关与 owner。

## 6. 与 DPoP / per-session 非对称 / OPAQUE 的关系

| 组合                          | 关系                                                                                                                                                                                                                   |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| RFC 9421 + OPAQUE             | **无关**：OPAQUE 是登录 aPAKE；RFC 9421 不涉及口令登录；不是「OPAQUE 推荐流程」，也不是 OPAQUE 的替代                                                                                                                  |
| RFC 9421 + DPoP               | 互补但独立：DPoP 把 token 绑到 key（覆盖 method + URI，不覆盖 body）；RFC 9421 签消息成分（可覆盖 body digest）。可以并存，需各自 profile；DPoP proof 头 / `ath` 与 9421 的 `Signature-Input` 是两套字段，不能互相替代 |
| RFC 9421 + per-session 非对称 | 天然搭配：`alg` 可用 `ecdsa-p256-sha256` / `ed25519`，`keyid` 指向会话公钥；但密钥登记 / token 绑定 / 轮换 / 吊销 / 响应签名密钥仍是独立设计                                                                           |
| RFC 9421 + X-Sign v2          | 先双读后迁移（选项 B）；不能把 v2 的 HMAC 结果包装成 9421 头；v2 的 ticket / epoch / 响应签逻辑仍需在新格式下重做 / 保留                                                                                               |

## 7. 未决 / 待用户拍板

1. 是否要推进 RFC 9421？驱动是什么（对外互通 / 第三方 / 标准审计 / 单纯偏好）？若没有具体驱动，是否同意「保留为长期选项，不立项」？
2. 若推进：先做 R0（profile + 向量）还是连 R1（服务端双读 PoC）一起批？时间盒与 owner？
3. Profile 选择：HMAC（沿用 `kReq`）还是非对称（per-session / Ed25519 / P-256）？是否要求 `Content-Digest`（sha-256）覆盖所有有 body 的请求？
4. 覆盖组件：`@authority` + `@path` + `@query` vs `@target-uri`；`@query-param` 是否拆；`content-type` 是否归一；是否覆盖 `authorization`（不建议）？
5. 响应签：是否用 `@status` + `content-digest` + `req` 覆盖请求 nonce？是否继续 `X-Response-Sign` 作为兼容？
6. 是否只在网关层用 9421（选项 C）而不动四端主路径？
7. 与 per-session 非对称 / DPoP 的先后：先 9421 + HMAC，再换非对称；还是等非对称一起？建议分开。
8. 版本治理：v3 = RFC 9421 单独版本号，还是用 `X-Sign-Version` 扩值？回滚 / 灰度 / 旧端窗口。

## 8. 来源

- [RFC 9421 — HTTP Message Signatures](https://www.rfc-editor.org/rfc/rfc9421)（2024-02，Standards Track；正文依据）
- [RFC 9530 — Digest Fields](https://www.rfc-editor.org/rfc/rfc9530)（2024-02，Standards Track；`Content-Digest` / `Repr-Digest`；取代 RFC 3230）
- [RFC 8941 — Structured Field Values for HTTP](https://www.rfc-editor.org/rfc/rfc8941) · [RFC 9110 — HTTP Semantics](https://www.rfc-editor.org/rfc/rfc9110)
- [RFC 9421 §1.4 Application of HTTP Message Signatures](https://www.rfc-editor.org/rfc/rfc9421#section-1.4)（profile 必需项）
- [RFC 9421 §2.5 Creating the Signature Base](https://www.rfc-editor.org/rfc/rfc9421#section-2.5) · [§2.3 Signature Parameters](https://www.rfc-editor.org/rfc/rfc9421#section-2.3) · [§4 Signature-Input / Signature](https://www.rfc-editor.org/rfc/rfc9421#section-4)
- [RFC 9530 §6.3 Usage in Signatures](https://www.rfc-editor.org/rfc/rfc9530#section-6.3) · [§2 Content-Digest](https://www.rfc-editor.org/rfc/rfc9530#section-2)
- Web Bot Auth（RFC 9421 用于 bot / agent 请求签名）：公开资料（Cloudflare 博客 / IETF WebBotAuth 相关材料；具体草案状态以实施前核实为准）
- Open Payments / Interledger 对 RFC 9421 的使用：公开仓库/文档（以实施前核实为准）
- 本仓：[请求签名与反爬行业调研（2026-12-19）](./request-signing-and-anti-abuse-research-2026-12-19.md) · [接口签名安全防护](../shared/sign.md) · [请求签名加固计划](../plans/request-signing-hardening-plan.md) · [RFC 9421 迁移计划](../plans/rfc9421-http-message-signatures-migration-plan.md)
