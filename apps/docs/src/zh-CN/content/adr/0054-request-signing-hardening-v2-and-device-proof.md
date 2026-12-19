# ADR-0054: 请求签名 v2 与设备证明方向——分层加固、80% 简化目标与「不做白盒」

**Date:** 2026-12-19
**Status:** Proposed

## Context

当前（最终主树 `fa6d86a3`，2026-12-19 Round6 收口）的请求签名是 v1：**四端已统一 browser-style** —— 用
`HMAC(raw, aesKey)`（未登录）/ `HMAC(raw, HKDF(SHA256(sessionKey), aesKey, hkdfInfo))`（已登录），`X-Sign` 裸 64 hex +
`X-Timestamp` + `X-Nonce`；native 登录后设备 RSA + PoP + `/aes-key` 取 `aesKey`，旧 `signKey` / `X-Sign: v1.<kid>.<hmac>` 已退役（40112）。
Round6 已合并 R2 PoP（`challenge` + `initial`，`8a158302`；四端开放，native 需 AT + `x-device-id` 绑定）、native browser-only（`ea4ae5dd` / `674037e5`）、miniapp RSA（`544fd985`）、mobile RSA（`52d2c34f`）。
`exportKey` 最终统一为**客户端加密根**（所有认证方式在客户端获得、服务端不签发；旧 `sessionDataKey` / `sessionExportKey` 已移除；`sessionKey` 仍为签名根）；`exportKey` 不参与签名，v2 也不消费它（见 [Auth 路线图 §2.9](../roadmap/auth.md)）。
v1 已有时间戳 ±5 分钟、一次性 nonce（TTL 660s）、admin/desktop 设备级 `SIGN_TICKET`（native 跳过）、RSA-OAEP 设备密钥、CAP / Device / Risk / Lock / 限流与权限链。

但 Round5 审计与 Round6 调研暴露/确认了一批问题，用户也明确要「先把调研与计划落实好，给一个大概方向：
还能优化什么、做复杂版什么路线、80% 简化版就 OK」：

- **`P2-5` body 扁平碰撞**仍只记录不改 wire（`a.b` vs 嵌套、`a[0]` vs 数组、`__proto__` 等）；这是 canonical 歧义，不是「加个 HMAC 算法」能解决的。
- **无版本协商 / 无 epoch 分域 / 无响应签名**：浏览器协议没有版本头；请求与响应不共享密钥分域；响应完整性完全依赖 TLS。
- **`SIGN_TICKET` 是长期设备 cookie**：不是一次性 challenge；高风险操作缺少「服务端发起、内容绑定、一次消费」的凭证。
- **敏感操作是 15 分钟设备级授权、可重放**：`sensitive_op:<userId>:<deviceId>:<level>` 验证后重放原请求，无 action / resource / bodyHash 绑定；
  Risk 分只驱动 CAP，未按路由 / 动作形成挑战阶梯（大厂调研 G5 / G6）。
- **R2 残余（B 类）**：admin/desktop 持设备签名 cookie 的一方可用自己的 keypair 完成 PoP 并 force 覆盖（PoP-A 只防「注册自己解不开的公钥」）；
  旧钥 proof / 设备绑定未做。native 已改为登录后 AT + `x-device-id` 绑定握手（匿名 native 拒绝）；miniapp 纯 JS RSA 私钥同沙箱 AES-GCM、mobile WebCrypto + Keystore 包裹（真 Keystore RSA 未做）。
- **反爬 / 设备证明 / 第三方手段**没有落地：现有 CAP / Risk 是自研基础层，既没有 Play Integrity / App Attest，
  也没有边缘 WAF / Bot Management；需要判断哪些值得接、哪些是噪音。
- 外部调研（TikTok / 抖音、淘宝 / 京东 / 小红书、海外大厂与设备证明）表明：这些系统不是「一个更强的 HMAC」，
  而是 **多签名层 + 设备注册/证明 + 服务端风险 + 边缘检测 + 持续对抗**；1:1 复刻其白盒 / 自定义 VM 维护成本极高且不可持续。
  详见[请求签名与反爬行业调研（2026-12-19）](../industry-research/request-signing-and-anti-abuse-research-2026-12-19.md)。

因此需要一个**方向性决策**：v2 要不要做、做到哪、哪些明确不做、怎么兼容 / 回滚 / 不夸大安全边界。
本轮只做调研、计划与文档，**不改业务代码**；ADR 状态为 `Proposed`，等用户就计划的 §7 拍板后再实施。

## Decision 1: 采用「Sign v2 · 80% 简化目标」作为下一阶段方案（Proposed，尚未实施）

采纳分层加固方向，但**不追求 1:1 复刻**。80% 简化目标（详见[计划](../plans/request-signing-hardening-plan.md) §3）：

1. **canonical v2 + raw body hash**：长度前缀字段序列，含 content-type，body 直接对实际发送的原始字节取 SHA-256，不再扁平化；
   一次性消灭 `P2-5` 碰撞面；**去掉 UA**（UA 不是安全边界，通道由 AT `ct` 决定）。
2. **显式版本 + 信封**：`X-Sign-Version: 2`，缺省 = v1；`X-Sign: v2.<kid>.<hmac>`（kid = epoch；沿用 v1 信封思路）；服务端按版本显式分派、
   校验版本头与信封前缀一致、未知版本 fail-closed、**不静默降级**；双读观察窗口 + 指标 + 回滚开关。
3. **per-session / per-epoch / per-purpose HKDF 分域**：`kReq` / `kResp` 由 `sessionKey` hash + `aesKey` + epoch 派生；
   `kid = e<epoch>`；不新增持久密钥、不新增 DB 状态；`exportKey`（客户端加密根，非签名根）不参与签名派生。
4. **高风险操作一次性 ticket + CAP / Risk 绑定（替代敏感操作 15 分钟重放）**：`POST /security/sign/ticket` 发 30–60s、一次性、绑定
   `userId/sid/deviceId/kid/action/method/path/resourceHash/bodyHash` 的票；签发以当前请求通过 CAP / step-up（按路由要求）为前提，ticket 记录 `riskDecisionId` / step-up 等级；
   请求带 `X-Sign-Ticket` 并写入 canonical；`GETDEL` 消费。优先落在 `@Sensitive` / 40119 流程，替代「15 分钟设备级授权后重放原请求」；
   过渡期旧语义保留作回滚。**不做**每请求全量 ticket（批量预取留 P1 可选）。
5. **成功 JSON 响应签名**：`X-Response-Sign: v2.<kid>.<hmac>`，签名输入绑定本次 `requestNonce`、HTTP status 与响应体 hash；
   客户端 fail-closed 验签后再解密 / 消费；SSE / 文件 / CAP 协议 / 错误壳首版不签（错误壳 P1）。
6. **v2 nonce 命名空间 + 缩小时间窗**：`SECURITY:SIGN:V2:NONCE:<kid>:<nonce>`，窗口 past 120s / future 60s（可配置）；
   v1 ±5 分钟 / 660s 不变；40113 重同步后只重放一次。
7. **端点保护清单 + 灰度 / 回滚 / 可观测**：sign tier 清单声明哪些路由要 ticket / step-up / 响应签名（低风险读只签名，高风险写加约束）；
   按端灰度（admin-web → desktop → miniapp → mobile；native 已是 browser-style，v2 接入需客户端适配）；按版本 / 失败原因 / ticket / 响应签名打点；
   版本注册表 + 可选影子对拍 / 漂移告警；服务端 `acceptVersions` 与客户端构建 flag 可回滚。

**首版范围**：只覆盖**已认证请求**（双因子）；pre-auth（登录 / OTP / OPAQUE / CAP / 设备注册）继续 v1 + 现有 CAP / Risk / Device / PoP；
匿名 v2（单因子 HKDF）留 P1 评估。**本轮不新增 contract 错误码、不改 DB / 缓存格式**；普通 ticket / 响应签名失败先复用 40112 / 40113，
高敏 ticket 缺失 / 过期优先 40119（要求重新 step-up；具体码由 owner 定）。

## Decision 2: 不做 1:1 复刻 TikTok 白盒 / 自定义 VM，不夸大「防逆向」

- 不把白盒、自定义 VM、1:1 多签名算法作为本仓路线；前端密钥对同源脚本仍然可见，白盒 / 混淆 / 反 tamper 只能提高成本，
  不能作为安全边界或「绝对安全」承诺。
- 不把浏览器指纹 / 行为埋点当作设备身份；最多作为风控信号（需隐私评审）。设备身份仍以服务端签发的 deviceId + 设备密钥 / 会话绑定为准。
- **WASM / native signer** 仅作为 P2 可选（提高逆向成本）；默认不做；不做「为了防逆向而重写全部签名逻辑」。
- 行业调研中的公开仓库多来自逆向 / 第三方，算法会变、无授权规范；只借鉴**架构分层与边界**，不复制其密钥 / 绕过实现。

## Decision 3: 设备证明与风险信号分层——PoP-A 保留，B 类与平台证明按拍板推进

- **保留并承认现状**：R2 PoP-A 已合并（challenge → OAEP nonce → initial；首次登记与 force 覆盖都证明新私钥；challenge 120s、GETDEL 一次性）。
  它不防持签名 cookie + 自有 keypair 的 force 覆盖。
- **B 类（P1，需用户拍板）**：force 换钥增加旧私钥 proof，或要求已认证会话（AT + device）+ device key 绑定；同时必须设计
  「旧钥丢失 / IDB 清空 / 30 天过期」的恢复路径（重新登录 / 新设备身份 / 管理员重置），不能把用户永久锁死。
- **设备证明（P2，可选）**：Android Play Integrity、iOS App Attest / DeviceCheck 只在服务端校验结果为**信任等级 / 风控信号**，
  用于高风险操作的 allow / step-up / deny 决策；不当作身份 / 授权。Web 与小程序没有同等证明能力，不宣称有。
- **第三方 WAF / Bot Management / CAPTCHA / 风控**是部署与采购决策（P2，需预算与合规评估），不写进协议核心；
  自研签名 / CAP / Risk 继续保留，不把判定完全外包。
- **First-party 风险绑定**：80% 内通过 ticket 签发前提 + ticket 记录绑定 CAP / step-up 判定（不新增 header、无第三方）；
  若需跨路由复用同一风险判定，P1 再评估独立 `riskRef`（`sid/deviceId/level` + 短 TTL，写入 canonical）。
  两者都只绑定服务端已做过的判定，不把客户端自报的「可信」写进 canonical；不是新的认证因子。
- **WebAuthn / passkey step-up**（P1，可复用现有 MFA 设施）与**请求序列 / 业务幂等键**（P1，仅风控信号）为低成本加分项，不纳入 80% 首版必需。
- **按路由的风险阶梯（P1）**：读 / 写 / 登录 OTP / 高敏导出分层，Risk 分 + CAP + step-up 联动，先 observe 后 enforce；不把所有接口都加挑战。

## Decision 4: 兼容、迁移与回滚——v1 是默认，v2 双读、可回退、无静默降级

- v1 是默认，且 v1 的共享 canonical / 双因子 / browser-style 通道在观察期内**不改、不删**；旧 native `signKey` 已在 Round6 退役（40112），
  不属于保留范围；v2 是新增 canonical 与 verifier，
  不改 `ADR 0026` 的 v1 同源结论。
- 服务端显式按 `X-Sign-Version` 分派；v2 验签失败**不回落 v1**；客户端只在构建 / 服务端声明的支持版本内选择；
  禁止「v2 失败就改发 v1」的降级重试（降级攻击面）。
- `acceptVersions` / `minVersion` / 时间窗 / ticket 路由 / 响应签名开关先走代码常量 / env（ADR 0046 口径），稳定后再评估
  Policy Center / `auth_client_policy`；本轮不新增 contract 错误码、DB 迁移或缓存 key 结构。
- 新请求头先进 `@walnut/contract` 的 `RequestHeaders`（CORS allowHeader 自动派生）；`X-Response-Sign` 需要进 CORS
  `exposedHeaders` 并补 `middleware.config.spec.ts`。
- **native browser-only 已落地（Round6）**：native 已是 browser-style（设备 RSA + PoP + `/aes-key` + 双因子 HMAC；旧 `signKey` 40112）。
  v2 首版只做已认证浏览器通道（admin-web / admin-desktop 同源）；miniapp / mobile 的 v2 接入放 P1（客户端适配 + 旧端升级窗口）。
  `@NativePreAuth` 仍只保留给登录 / refresh 等 pre-auth；v2 不改 pre-auth 免签语义。
- 回滚：服务端 `acceptVersions` 加回 1、客户端 flag 回 v1、响应签名 / ticket 独立开关；无需 DB / wire 回滚；
  v1 解析在流量归零并观察后按「先停发、再删 CORS、最后删解析」分窗口 sunset。

## Decision 5: 安全边界与不承诺

- 签名只解决「请求是否持有密钥、是否被改、是否新鲜」；不解决「操作者是不是人、有没有权限、数据该不该返回」。
  TLS、AT 会话、RBAC、CAP、Risk、Rate、Lock、审计仍是主边界；v2 是加深而不是替代。
- 不承诺防 XSS / 同源脚本 / root / 越狱 / 本机恶意程序 / 被攻陷的服务端 / 持有合法会话的自动化；不承诺 E2E 机密性。
- 服务端不再签发会话加密 key（旧 `sessionDataKey` / `sessionExportKey` 已移除）；`exportKey` 是**客户端单端本地根**（OPAQUE 口令派生 / 其他登录本地随机），同一客户端侧也不等于 E2E，本轮不消费、不用于签名。
  响应签名的对象是「成功 JSON 响应 + 请求 nonce + status」，不保护响应头其他字段、不防完全被攻陷的服务端。
- 不宣称响应签名 / ticket / 设备证明能「彻底防爬」；它们是提高成本、缩小暴露面与可观测的层，不能替代业务风控与运营。

## Decision 6: 与 ADR 0026 / 0051 / 0053 的关系

- [ADR 0026](./0026-shared-sign-raw-across-frontend-and-backend.md)（v1 canonical 跨端同源）继续有效；v2 是新增协议，不修改其 v1 结论。
- [ADR 0053](./0053-client-sdk-four-packages-and-session-key-policies.md) 的四包分层、`sessionKey`（签名根）/ `exportKey`（客户端加密根）用途分离继续有效；
  v2 复用 `sessionKey` hash + `aesKey` 派生，不消费 `exportKey`，不新增 SDK 包 / 不打破分层。
  0053 Decision 5 中「R2 未修 / native `signKey` 为主」等时点描述已在 Round6 变化（R2 PoP 已合并、native browser-only 已合并且旧 `signKey` 退役、`exportKey` 统一为客户端加密根且旧 `sessionDataKey` / `sessionExportKey` 移除），
  本条与计划按当前 main 记录；0053 已落地结论不回退。
- [ADR 0051](./0051-client-sdk-auth-and-logging-boundaries.md) 的 SDK 下沉边界继续有效；本 ADR 不新开通用认证 / 风控 SDK。
- [ADR 0045](./0045-internal-typed-policy-center-evolution.md) / [ADR 0047](./0047-auth-multi-instance-readiness-shared-state.md)：
  v2 的配置先走轻量开关，nonce / ticket / challenge 必须走共享 Redis，保持多实例正确性。

## Decision 7: 长期标准路线（per-session 非对称 / DPoP / RFC 9421 / mTLS）按条件触发，不是必选

> 来源：[P1/P2 与长期路线计划](../plans/request-signing-p1-p2-longterm-plan.md) ·
> [DPoP 调研](../industry-research/dpop-rfc9449-research-2026-12-20.md) · [DPoP 计划](../plans/dpop-rfc9449-adoption-plan.md) ·
> [RFC 9421 调研](../industry-research/rfc9421-http-message-signatures-research-2026-12-20.md) · [RFC 9421 迁移计划](../plans/rfc9421-http-message-signatures-migration-plan.md)。

- **per-session 非对称密钥（P-256 / Ed25519）**：长期最值得保留的「共享 secret 不落客户端」方向，但属 **P2 / 长期、条件触发**，不是 P0/P1 默认项。
  已有设备 RSA 是 **RSA-OAEP 解密 / 包裹密钥，不能用于签名**；需要新的签名密钥对与签名原语。可复用的是 PoP 模式、加密槽与验证器骨架，
  **不是「已实现 per-session 非对称请求签名」**。若立项先做 Web / Desktop + server 的 P-256 试点，与 v2 双读；token 绑定、响应签、轮换 / 撤销另设计。
- **RFC 9449 DPoP**：解决「token 被窃后的 sender-constraining」，**不覆盖 body / headers、不能替代 X-Sign v2**；**不是 client authentication**，与 OPAQUE 无关
  （不是「OPAQUE 推荐流程」）。2026-12-21 由用户决定是否做：若做，首选 **B′ refresh-token-only 最小试点**（只把 public client 的 refresh token 绑定到
  P-256 公钥；AT 仍短寿 Bearer；不改 API 路径 / 网关 / 错误码 / DB），是 **DPoP-like 自定义 profile**，不宣称完整 RFC 9449 合规；
  B（资源访问每请求 proof）范围更大；完整 RFC 9449 / OAuth 兼容属 P2 另立 ADR。
- **RFC 9421 HTTP Message Signatures（+ RFC 9530 Content-Digest）**：**后续架构升级选项**（先 profile + 双读 PoC，再分期；本轮不实施）。
  可替代自定义 `X-Sign` canonical / 响应签名格式，但需要 profile（覆盖组件、参数、算法、keyid、tag、重放 / 时间窗、响应绑定）；
  `@path` 是实际完整绝对 path（不是 v2 剥离前缀后的业务 path）、`Content-Digest` 固定对 actual content（content-coding 后，标准 base64）等不能沿用 v2 假设；
  **不是安全能力自动升级**，不是必选。
- **mTLS**：传输层客户端证书，仅 server-to-server / 企业内网 / 托管桌面等场景；浏览器 / 小程序 / 普通移动端不适合，**不是四端主路径**；与请求签名互补，不替代每请求完整性。
- 以上均为**条件触发选项**（触发条件 / 阶段 / 成本见长期路线计划 §3）；本轮只落文档，不改业务代码 / contract / DB。

## Decision 8: P2 反滥用只评估开源自托管（不做云端第三方）；R1b 权限范围维持现状、留待用户

- **P2 第三方反滥用**：按用户决定，**不做云端第三方**（WAF / DataDome / Akamai / HUMAN / Kasada / 云验证码等）；**开源且可自托管**组件可评估
  （Cap 已在用；Anubis / ALTCHA / mCaptcha / CrowdSec / Coraza / ModSecurity+CRS / BunkerWeb / SafeLine 等）。
  「开源自托管优先」：先用足现有自托管 Cap + Risk + 限流；有真实滥用再做、按层选一个、只 observe → 小流量 enforce、保留回滚与数据主权
  （关闭 CrowdSec 社区 / Central 上报）；自托管≠零成本，仍需运维 / 误杀 / 合规评估。详见长期路线计划 §4 与
  [开源自托管反滥用调研](../industry-research/self-hosted-open-source-anti-abuse-research-2026-12-20.md)。
- **R1b 权限**：Round6 已落地「同一 controller 跨 realm、app realm 默认拒绝、可显式授予」；app realm 是否授予 `app:shared:ali:sts` / `app:shared:vendor:keys`、
  Ali STS app 权限范围（F-12）、旧库 `db:seed:pg` 重播、native 加密响应消费**留待用户拍板**，本轮不改权限 / seed / DB；
  建议维持默认拒绝（明确用例再最小化开放）。详见长期路线计划 §5 与 [授权文档](../backend/permissions/authorization.md)。

## Alternatives considered

- **只把 HMAC 换得更强 / 加盐，不改 canonical**：无法解决 `P2-5` 的 body 歧义、响应完整性、服务端 challenge 与版本治理；拒绝作为唯一方案。
- **1:1 复刻 TikTok / 抖音多签名、白盒、自定义 VM**：逆向与维护成本极高、算法频繁变化、跨端不可持续，且仍可被逆向；
  只借鉴分层思路，拒绝复刻。
- **照搬公开逆向生态的 browser-rpc / 身份池 / 环境指纹 / 签名服务**：那是第三方对抗平台的运营方案，对自有第一方客户端无必要，
  且引入隐私、误杀与合规风险；只借鉴「协议版本注册表 / 端点保护清单 / 影子对拍 / 漂移告警」等治理经验，拒绝照搬实现。
- **每请求都由服务端发一次性 challenge**：安全性收益相对 nonce + 时间窗有限，但每请求多一次 RTT、失败 / 重试语义复杂；
  拒绝作为 80% 首版，改为「高风险操作 ticket（P0）+ 批量票（P1 可选）」。
- **先用非对称会话密钥 / DPoP / RFC 9421 / mTLS 起步**：长期更标准、密钥不出存储，但需要设备 / 会话公钥登记、轮换、吊销、
  多端与性能改造，明显超出 80%；作为路线 B / P2 备选，不否决长期价值。
- **先接第三方 WAF / 设备证明**：能提升识别与反自动化，但依赖预算、外部账号、真机与合规；且不修复协议本身的 canonical / 响应完整性问题；
  作为 P2 可选项，不阻塞 P0。
- **只做 WAF / 验证码，不做签名 v2**：把判定全部交给外部黑盒，协议歧义 / 版本 / 响应问题仍在；拒绝。
- **全量载荷加密 / 真 E2E**：威胁模型不同（需要「服务端不可信」），成本高；另立线（OPAQUE `exportKey` 等），不塞进 v2。
- **什么都不做**：`P2-5`、无响应签名、无版本 / 回滚等风险长期暴露；拒绝作为完整方案（P0 小项可单独先做，但仍建议纳入 v2）。
- **立刻做 per-session 非对称 / 完整 RFC 9449 / RFC 9421 / mTLS**：长期有价值，但工程量 / 密钥生命周期 / 四端与网关兼容 / 迁移成本明显大于当前 v2；
  在 v2 尚未稳定、无明确触发（共享 secret 提取 / token 窃取 / 外部互通 / PKI 需求）前不立项；拒绝作为首选。
- **接入云端 WAF / Bot Management / 云验证码**：用户已明确不做；改为评估开源自托管方案（见 Decision 8），且只在真实滥用时。
- **用 DPoP 替代 X-Sign v2**：DPoP 不覆盖 body / headers，只覆盖 method + URI（+ `ath` / `nonce`）；不能替代 v2 的 body / query / ticket / 响应签；拒绝。
- **把 RFC 9421 当安全升级 / 直接改头名**：RFC 9421 是签名格式与 canonical 标准，需要 profile 与密钥 / 重放 / ticket 等应用层语义；不是「换头就安全」；拒绝。

## Consequences

**正面**

- 给出可执行的 80% 路线：小投入先解决 canonical 歧义、版本治理、密钥分域、高风险 challenge + CAP/Risk 绑定、响应完整性与端点保护清单，再按拍板扩展。
- 明确不做白盒 / 指纹身份 / 全量加密，避免把预算投向低 ROI 的逆向对抗；安全边界与用户预期一致。
- 与现有 v1 / 四 SDK / request 层 / 现有 guard 链兼容：v2 主要新增 canonical、verifier、派生与可选 header；
  无 DB 迁移、无 SDK 包拆分、不破坏 0026 / 0053 已落地结论。
- 为 P1/P2 的设备证明、第三方 WAF、非对称密钥路线保留端口与决策点；可用指标驱动是否继续投入。

**负面 / 代价**

- v2 双读、按版本 / 端 / 失败原因指标、响应签名与 ticket 的重试语义都会增加实现与测试成本；灰度 / 回滚需要 owner。
- 高风险 ticket 增加一次 RTT；响应签名会触及 CORS、压缩 / 代理、加密拦截器顺序，需跨端联调。
- 缩小时间窗 / 去掉 UA 需要客户端配合与时钟同步；旧端覆盖不足时 v1 难以 sunset。
- 80% 方案仍不防 XSS / 合法会话自动化 / 定向逆向；若真正威胁是后者，需转向风控 / 设备证明 / 第三方（P2）或非对称路线 B。

**中性 / 进行中**

- ADR 为 `Proposed`：是否进入实施、先做哪些 P0 子集、P1 的 R2-B / 设备证明 / 第三方接入，均以用户拍板为准（计划 §7）。
- Round6 的 native browser-only 已合入；v2 的 native 接入顺序取决于 miniapp / mobile 客户端对 v2 的适配与旧端升级窗口。

## Implementation Progress

- **2026-12-19 · Round6 调研 / 计划（仅文档，未改业务代码）**：
  - 新增[请求签名加固与 Sign v2 简化目标计划](../plans/request-signing-hardening-plan.md) 与
    [请求签名与反爬行业调研（2026-12-19）](../industry-research/request-signing-and-anti-abuse-research-2026-12-19.md)。
  - 更新 [设备与请求安全](../backend/permissions/request-security.md) §9「尚未实施」、[安全与 guard 链](../backend/modules/security.md)、
    [架构待办](../monorepo/architecture-todo.md)、[四端客户端 JSSDK 路线图](../roadmap/client-sdk.md)、各 index / sidebar 与相关 ADR 反向链接。
  - 记录现状：初始读码基线 `c9bbdb39`；收口时 `main` @ `314ec391`；**最终本地 main `fa6d86a3`**。R2 PoP（`8a158302`）、
    native browser-only（`ea4ae5dd` / `674037e5`）、miniapp RSA（`544fd985`）、mobile RSA（`52d2c34f`）已合并；
    `exportKey` 最终统一为客户端加密根（`48e50c47` 等；服务端不再签发 `sessionDataKey` / `sessionExportKey`；`sessionKey` 仍为签名根）。
    v2 **未实现**，未新增错误码 / contract / DB 迁移。
  - 门禁与报告：见 gitignored `verification-artifacts/2026-12-19-round6/reports/signing-plan.md`。
- **2026-12-19 · Round6 文档收口追记（HEAD `fa6d86a3`；仅文档，不改业务代码）**：
  - `pnpm prepush` **40/40（202.9s）**；`pnpm test` **40/40**；`openapi:check` / `auth:manifest` / `format:check` / `lint` / `types:check` / `build` 通过（详见 prepush log 与 [Round6 实现摘要](../monorepo/round6-native-rsa-exportkey.md)）。
  - 最终文档对齐：`exportKey` 客户端口径（`sessionDataKey` / `sessionExportKey` 移除、`sessionKey` 签名根不变）已同步到本 ADR 与计划；`R1b`（`/auth/keys` 权限门 `app:shared:vendor:keys`、shared `RequireRealm(admin, app)`）、`R4`（锁屏 strict 信封）、`error P2`、native RSA / storage / auth P2 摘要见 [Round6 实现摘要](../monorepo/round6-native-rsa-exportkey.md)。**0054 仍为 `Proposed`，v2 仍未实施。**
- **2026-12-20 · Round7 P1/P2 与标准路线文档（仅文档，不改业务代码）**：
  - 新增 [四端 SDK 架构与 Sign v2 数据流](../plans/request-signing-architecture.md)（Mermaid 架构 + 签名材料 + Sign v2 / ticket / 响应签时序）、
    [P1/P2 与长期路线](../plans/request-signing-p1-p2-longterm-plan.md)、[DPoP 调研](../industry-research/dpop-rfc9449-research-2026-12-20.md) · [DPoP 计划](../plans/dpop-rfc9449-adoption-plan.md)（2026-12-21 待用户决定；首选 B′ refresh-token-only）、
    [RFC 9421 调研](../industry-research/rfc9421-http-message-signatures-research-2026-12-20.md) · [RFC 9421 迁移计划](../plans/rfc9421-http-message-signatures-migration-plan.md)（后续架构升级选项）、
    [开源自托管反滥用调研](../industry-research/self-hosted-open-source-anti-abuse-research-2026-12-20.md)（不做云端第三方）。
  - 同步更新：[请求签名加固计划](../plans/request-signing-hardening-plan.md)、[request-security §9](../backend/permissions/request-security.md#planned-sign-v2)、
    [架构待办](../monorepo/architecture-todo.md)、[四端 JSSDK 路线图](../roadmap/client-sdk.md)、[四端覆盖矩阵](../shared/sign-four-end-coverage.md)、
    [sign-sdk](../shared/sign-sdk.md)、[授权](../backend/permissions/authorization.md)、[共享模块](../backend/modules/app-shared.md)、错误码目录 / 矩阵、index / sidebar。
  - **Round7 P0（Sign v2 / 一次性 ticket / 响应签名 / R2-B）正由其它任务实施中；本文完成时 main 仍为 `4143628c`，未合并**；
    本 ADR 仍为 `Proposed`，v2 未实施。最终字段 / 状态以 lead 收口后的 main 与 Round7 追记更新为准。
  - 门禁与报告：`verification-artifacts/2026-12-20-round7/reports/p1p2-docs.md`（gitignored）。

## Related

- [请求签名加固与 Sign v2 简化目标计划](../plans/request-signing-hardening-plan.md) — 现状基线、候选矩阵、80% 目标、阶段 / 验收 / 估算 / 拍板项
- [请求签名与反爬行业调研（2026-12-19）](../industry-research/request-signing-and-anti-abuse-research-2026-12-19.md) — TikTok / 淘宝 / 京东 / 小红书 / 海外大厂 / 设备证明
- [ADR 0026 请求签名原文跨端统一](./0026-shared-sign-raw-across-frontend-and-backend.md) — v1 canonical；本条不改其结论
- [ADR 0053 客户端 SDK 四包与会话 / 密钥策略](./0053-client-sdk-four-packages-and-session-key-policies.md) — 四包分层与 `sessionKey`（签名根）/ `exportKey`（客户端加密根）分离
- [ADR 0051 客户端 SDK 下沉边界](./0051-client-sdk-auth-and-logging-boundaries.md) · [ADR 0045 策略中心](./0045-internal-typed-policy-center-evolution.md) · [ADR 0047 多实例就绪](./0047-auth-multi-instance-readiness-shared-state.md)
- [四端签名与加密覆盖矩阵](../shared/sign-four-end-coverage.md) · [请求签名 SDK](../shared/sign-sdk.md) · [Round5 四 SDK 审计](../monorepo/sdk-audit-round5.md)
- [设备与请求安全 §9（尚未实施）](../backend/permissions/request-security.md) · [安全与 guard 链 §2](../backend/modules/security.md)
- [四端 SDK 架构与 Sign v2 数据流](../plans/request-signing-architecture.md) · [P1/P2 与长期路线](../plans/request-signing-p1-p2-longterm-plan.md)
- [DPoP 调研](../industry-research/dpop-rfc9449-research-2026-12-20.md) · [DPoP 计划](../plans/dpop-rfc9449-adoption-plan.md) · [RFC 9421 调研](../industry-research/rfc9421-http-message-signatures-research-2026-12-20.md) · [RFC 9421 迁移计划](../plans/rfc9421-http-message-signatures-migration-plan.md) · [开源自托管反滥用调研](../industry-research/self-hosted-open-source-anti-abuse-research-2026-12-20.md)
