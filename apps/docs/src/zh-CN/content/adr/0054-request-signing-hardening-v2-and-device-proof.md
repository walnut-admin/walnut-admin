# ADR-0054: 请求签名 v2 与设备证明方向——分层加固、80% 简化目标与「不做白盒」

> **历史决策记录（已被取代）**：本文只记录当时的决定与背景；当前签名 / 加密 / 密钥体系与 SDK 分层以 [签名与加密体系](../shared/sign.md) 为准。
> **完全取代（2026-12-22 审计复核；v3-only 已随 v0.4.0 发布）**：本 ADR 的 `Status` 为 `Superseded by ADR-0055` —— **v2 请求签协议、v2 / v1 双读与 `SIGN_V2_MODE` 回滚档位、响应签模式开关与 `resp-v2` 信封**均已由 [ADR 0055](./0055-session-p256-v3-request-signing.md) 的 v3-only 取代（请求签只认 `X-Sign-Version: 3` + `sk1-` / `pk1-`；响应签唯一 `resp-v3`；无版本模式 / 回退；40129 reserved、不 emit）。下文 Decision 1 / 4 / 7 的 v2 协议与开关、Implementation Progress 的 Round7/8 读数均为**当时决策 / 时点记录**，不再代表现行。
> **不因 Superseded 失效的边界**：Decision 2「不做白盒 / 不夸大防逆向」、Decision 3 的 PoP / R2-B 设备证明分层（设备身份 SDK 见 [ADR 0056](./0056-device-identity-sdk.md)；`aesKey` 现只服务响应签 `kResp` / `kRespDevice`）、Decision 5 的安全边界与不承诺、Decision 8 的开源自托管 / R1b 边界继续有效；响应签现为 `resp-v3` 但仍 HMAC（`kResp`）。
> **现行事实入口**：实现进度与验证边界以 [签名与加密体系](../shared/sign.md) 为准；[V3 / pre-auth 验证快照](../reports/round12-v3-validation.md) 是已被 v3-only 取代的时点读数。
> **后续取代（2026-12-21，Round14 收口）**：本 ADR 的 **v2 请求签、v2 / v1 双读与回滚档位、响应签模式开关与 `resp-v2` 信封均已删除**。现行：请求签 v3-only（`X-Sign-Version` 只接受 `3`；已认证 `sk1-` / 未登录与 MFA-pending 的 admin·desktop `pk1-`；无 `SIGN_V3_MODE` 等模式 / 回退；40129 reserved、不 emit）；响应签 v3-only（`resp-v3`；无 `RESPONSE_SIGN_ENABLED` / 模式开关）；响应签的路径白名单与 `auth.response-sign.runtime` 策略族已由 [ADR 0061](./0061-response-signing-default-coverage.md) 取代（默认全覆盖，SignFree 请求不再发 `sk1`）。当前以 [签名与加密体系](../shared/sign.md) 与 [ADR 0055](./0055-session-p256-v3-request-signing.md) 顶部注记为准；下文 `SIGN_V2_MODE` / `SIGN_V3_MODE` / `resp-v2` / 开关默认值均为当时决策。

**Date:** 2026-12-19
**Status:** Superseded by ADR-0055

> **Round7 落地（2026-12-20）**：用户已拍板 **P0 全量 + R2-B**；Round7 代码已合入 main（收口 `b6c56772`），
> 本 ADR 由 `Proposed` 改为 **`Accepted`**。实现摘要见 [Round7 实现摘要](/content/shared/sign)；
> **P1/P2（DPoP / RFC 9421 / mTLS / 开源自托管 / R1b 权限）未实施、仍按决策 7/8 的文档口径**；原本同列的 **per-session 非对称已由 Round12 的 [ADR 0055](./0055-session-p256-v3-request-signing.md) 实现**（`SIGN_V3_MODE` 默认 `off`；见下方 Round12 注）。
> 落地的偏差（**保留 UA**、ticket 由 `POST /security/sensitive/verify` 签发而非 `/security/sign/ticket`、旧 15 分钟 grant 直接下线、
> R2-B reset 不读旧授权只认 fresh-login / 内联凭据、响应签名不含 method/path 且不签 sign-free 等）见 Decision 1 与 Implementation Progress。
> **Round8 收尾（2026-12-20）**：`SIGN_V2_MODE` 默认改为 **`required`**（v1 sunset；`dual` / `observe` / `off` 仅显式回滚 / 兼容测试开关）、**SEC-5**（nonce 验签后记录 + `POST /security/sign/challenge` 20 次 / 60s / IP 限流）、**OTP-only 改密 reauth ticket 等价 proof**（仅 `change-password/finish`，且仅账号无任何可用 step-up 方式时）、**sign / 响应签名指标**；
> **DPoP / RFC 9421 Round8 决策：A 暂不立项（保持 X-Sign v2）；B′ / RFC 9421 迁移保留条件触发、不排期**（见 Decision 7 与 [DPoP 计划](/content/shared/sign) §6 / [RFC 9421 迁移计划](/content/shared/sign) §8）；
> P1 其余项仍未实施。实现摘要见 [Round7 实现摘要 §13](/content/shared/sign)。

> **Round12 追记（2026-12-20，工作区 WIP，未提交 / 未发布）**：本 ADR 的范围（v2 / 响应签 / R2-B）保持不变；**per-session 非对称现已实现** —— 每会话 P-256 `sk1-`（v3）与设备级 `pk1-` / `v3-pre`（仅 admin/desktop 未登录；native sign-free）、`@walnut/session-key-sdk`、`crypto-sdk` P-256、server session-key / SignGuard v3。**`SIGN_V3_MODE` 默认 `off`**，v2 仍是生产默认；独立 review 的 7 项均已修并验证（跨层）；preauth 客户端（task-106）已交报告（无真实浏览器 E2E）；未切 `required`。DPoP / RFC 9421 / mTLS / 开源自托管 / R1b 权限仍未做。详见 [ADR 0055](./0055-session-p256-v3-request-signing.md) 与 [Round12 验证快照](../reports/round12-v3-validation.md)。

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
- **无版本协商 / 无 epoch 按端 / 无响应签名**：浏览器协议没有版本头；请求与响应不共享密钥按端；响应完整性完全依赖 TLS。
- **`SIGN_TICKET` 是长期设备 cookie**：不是一次性 challenge；高风险操作缺少「服务端发起、内容绑定、一次消费」的凭证。
- **敏感操作是 15 分钟设备级授权、可重放**：`sensitive_op:<userId>:<deviceId>:<level>` 验证后重放原请求，无 action / resource / bodyHash 绑定；
  Risk 分只驱动 CAP，未按路由 / 动作形成挑战阶梯（大厂调研 G5 / G6）。
- **R2 残余（B 类）**：admin/desktop 持设备签名 cookie 的一方可用自己的 keypair 完成 PoP 并 force 覆盖（PoP-A 只防「注册自己解不开的公钥」）；
  旧钥 proof / 设备绑定未做。native 已改为登录后 AT + `x-device-id` 绑定握手（匿名 native 拒绝）；miniapp 纯 JS RSA 私钥同沙箱 AES-GCM、mobile WebCrypto + Keystore 包裹（真 Keystore RSA 未做）。
- **反爬 / 设备证明 / 第三方手段**没有落地：现有 CAP / Risk 是自研基础层，既没有 Play Integrity / App Attest，
  也没有边缘 WAF / Bot Management；需要判断哪些值得接、哪些是噪音。
- 外部调研（TikTok / 抖音、淘宝 / 京东 / 小红书、海外大厂与设备证明）表明：这些系统不是「一个更强的 HMAC」，
  而是 **多签名层 + 设备注册/证明 + 服务端风险 + 边缘检测 + 持续对抗**；1:1 复刻其白盒 / 自定义 VM 维护成本极高且不可持续。
  详见[请求签名与反爬行业调研（2026-12-19）](/content/shared/sign)。

因此需要一个**方向性决策**：v2 要不要做、做到哪、哪些明确不做、怎么兼容 / 回滚 / 不夸大安全边界。
2026-12-19 本轮只做调研、计划与文档，**不改业务代码**；2026-12-20 用户拍板 **P0 全量 + R2-B**，Round7 实施并合入 main，
本 ADR 转 `Accepted`（逐项落地 / 偏差 / 读数见 [Round7 实现摘要](/content/shared/sign) 与 Implementation Progress）。

## Decision 1: 采用「Sign v2 · 80% 简化目标」作为下一阶段方案（Accepted；P0 + R2-B 已落地）

> **已被 ADR 0055 取代**：本决策的 v2 canonical / 信封 / 版本分派 / 双读与回滚开关 / v2 响应信封均为当时协议；现行请求签 v3-only、响应签 `resp-v3`（仍 HMAC `kResp`）。一次性 step-up ticket、R2-B、响应签名（含 `no-store` / fail-closed）等机制继续存在，细节以 [签名与加密体系](../shared/sign.md) 为准。

采纳分层加固方向，但**不追求 1:1 复刻**。80% 简化目标（详见[计划](/content/shared/sign) §3）；
**Round7 落地口径**（与设计稿不同的以实现为准）：

1. **canonical v2 + raw body hash**：长度前缀字段序列，含 content-type，body 直接对实际发送的原始字节取 SHA-256，不再扁平化；
   一次性消灭 `P2-5` 碰撞面；**保留 UA**（Round7 拍板修正：UA 是 canonical 第 10 字段；miniapp / mobile 固定 `walnut-miniapp`），
   并新增 `ticketId`（`X-Sign-Ticket` 原值）。canonical 字段顺序：METHOD,path,query,content-type,bodySha256Hex,timestamp,nonce,kid,ticketId,ua。
2. **显式版本 + 信封**：`X-Sign-Version: 2`，缺省 = v1；`X-Sign: v2.<kid>.<hmac>`（kid = epoch；沿用 v1 信封思路）；服务端按版本显式分派、
   校验版本头与信封前缀一致、未知版本 fail-closed、**不静默降级**；双读观察窗口 + 指标 + 回滚开关。
3. **per-session / per-epoch / per-purpose HKDF 按端**：`kReq` / `kResp` 由 `sessionKey` hash + `aesKey` + epoch 派生；
   `kid = e<epoch>`；不新增持久密钥、不新增 DB 状态；`exportKey`（客户端加密根，非签名根）不参与签名派生。
4. **高风险操作一次性 ticket（替代敏感操作 15 分钟重放）**：**最终实现没有**通用 `POST /security/sign/ticket` ——
   由 40119 下发的 `challengeId`（120s）→ `POST /security/sensitive/verify { level, operationType, method, credential, challengeId }` 签发
   `st_<exp>_<43 base64url>`（**45s**，`{ ticket, expiresAt }`）；Redis 只存 `sha256(ticket)` + 300s `USED` 墓碑；Lua 原子 `GET→DEL→SET USED` 消费；
   绑定 `userId / deviceId / sid / action(METHOD+route) / resourceHash(params+query) / bodyHash(稳定 JSON) / level / operationType`；
   目标请求带 `X-Sign-Ticket` 重放一次（`ticketId` 进 v2 canonical）、**消费即焚**。旧 `sensitive_op:<userId>:<deviceId>:<level>` **直接下线**
   （不读写、遗留键不放行，无回滚开关）；不做每请求全量 ticket；不复用通用 `POST /security/sign/ticket`。CAP / Risk 判定摘要**未**写入 ticket（P1 候选）。
5. **成功 JSON 响应签名**：`X-Response-Sign: v2.<kid>.<hmac>`，签名输入绑定本次 `requestNonce`、HTTP status 与响应体 hash；
   客户端 fail-closed 验签后再解密 / 消费；SSE / 文件 / CAP 协议 / 错误壳 / 非 2xx / 匿名单因子 / sign-free 首版不签（错误壳 P1）。
   **最终 raw 不含 method / path**：`resp-v2\n<len>:requestNonce\n<len>:status\n<len>:bodySha256Hex\n`（path 由共享 `RESPONSE_SIGN_WHITELIST` 约束）；
   签名时同时 `Cache-Control: no-store`，CORS expose `X-Response-Sign`；失败统一 `BusinessRequestError(code=40099, kind='response-signature')`，不 refresh / 不清态 / 不重试。
6. **v2 nonce 命名空间 + 缩小时间窗**：`SECURITY:SIGN:NONCE:V2:<kid>:<nonce>`，窗口 past 120s / future 60s；
   v1 ±5 分钟 / 660s 不变；40113 重同步后只重放一次。
7. **端点保护清单 + 灰度 / 回滚 / 可观测**：**step-up ticket 覆盖清单**（`Sensitive` / `SensitiveForTarget` 显式端点：身份 / 锁屏偏好 / 设备强退 / MFA 凭证变更 / 改密 finish / auth-policy / policy-center 写 / 系统设备 lock·unlock·ban·unban / monitor force-quit 等）+ **响应签名共享白名单**（`/security/sensitive/*`、`/auth/keys`、`/shared/ali/sts` 等）共同承担端点保护清单；
   **Round7 时点**：服务端 `SIGN_V2_MODE=off|observe|dual(默认)|required` + `SIGN_V2_REQUIRED_PATHS` 高敏清单 + `SIGN_V2_SHADOW_SAMPLE_RATE`（默认 0）；按版本 / 失败原因打点；
   回滚：`observe` / `off`（v1 双读）、`RESPONSE_SIGN_ENABLED=0`（客户端同步 `*_RESPONSE_SIGN_MODE=off` / `responseSign:null`）；无 DB / wire 回滚。
   **Round8 更新（2026-12-20）**：默认改 **`required`**（v1 sunset；`dual` / `observe` / `off` 仅显式回滚 / 兼容测试；`SIGN_V2_REQUIRED_PATHS` 仅 `dual` 生效）；**sign / 响应签名指标已接入**（`walnut_auth_sign_requests_total` / `walnut_auth_sign_responses_total`，见 [审计与指标](../backend/permissions/audit-metrics.md#prometheus-metrics)）；**SEC-5**（nonce 验签后记录 + `POST /security/sign/challenge` 20 次 / 60s / IP 限流）与 **OTP-only 改密 reauth 等价**（仅 `change-password/finish`，且仅账号无任何可用 step-up 方式时）见 [Round7 实现摘要 §13](/content/shared/sign)。**仍未做**：独立 sign tier 注册表、Policy Center 配置面。

**最终范围**：**四端全部签名请求发 v2**，v2 同时支持**双因子**（`req:`）与**匿名单因子**（`anon:req:`，覆盖登录 / refresh / OPAQUE 等 pre-auth 签名请求）；
响应签名只对 dual-factor 生效。**不新增 contract 错误码**：v2 越窗 → 40113（v1 仍 40112）、版本 / 信封 / nonce 等 → 40112、step-up → 40119（`meta.reason`）、
响应签名失败 → 40099 `kind='response-signature'`、R2-B 旧 proof / reset 复用 40099 / 40119 / 40605 / 42900 / 40000。无 DB migration；新增 Redis challenge / ticket / USED 键与 v2 nonce 命名空间。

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

## Decision 4: 兼容、迁移与回滚——v2 双读、可回退、无静默降级（Round7 默认 `dual`；Round8 默认 `required` = v1 sunset）

> **已被 ADR 0055 取代**：`SIGN_V2_MODE` 的 `dual` / `observe` / `off` 回滚档位、v1 双读、客户端版本选择 / 回退与 `RESPONSE_SIGN_ENABLED` / `*_RESPONSE_SIGN_MODE` 开关均已删除；现行无版本模式、无回退，`X-Sign-Version` 非 `3` → 40112。

- 设计稿原写「v1 是默认」；**Round7 落地为 `SIGN_V2_MODE=dual` 默认**（v1 / v2 双读，高敏清单 required v2）；**Round8 起默认改为 `required`**（全量已签名端点只收 v2，v1 → 40112 = v1 sunset）；`dual`（高敏清单强制 v2）/ `observe`（双读不强制）/ `off`（仅 v1）仅显式回滚 / 兼容测试开关，必须显式设置；非法值仍 fail-closed `required`。
  v1 的共享 canonical / 双因子 / browser-style 通道在观察期内**不改、不删**；旧 native `signKey` 已退役（Round6 40112 → Round7 彻底删除，旧路径 40400）。
  不属于保留范围；v2 是新增 canonical 与 verifier，
  不改 `ADR 0026` 的 v1 同源结论。
- 服务端显式按 `X-Sign-Version` 分派；v2 验签失败**不回落 v1**；客户端只在构建 / 服务端声明的支持版本内选择；
  禁止「v2 失败就改发 v1」的降级重试（降级攻击面）。
- `acceptVersions` / `minVersion` / 时间窗 / ticket 路由 / 响应签名开关先走代码常量 / env（ADR 0046 口径），稳定后再评估
  Policy Center / `auth_client_policy`；本轮不新增 contract 错误码、DB 迁移或缓存 key 结构。
- 新请求头先进 `@walnut/contract` 的 `RequestHeaders`（CORS allowHeader 自动派生）；`X-Response-Sign` 需要进 CORS
  `exposedHeaders` 并补 `middleware.config.spec.ts`。
- **native browser-only 已落地（Round6）**：native 已是 browser-style（设备 RSA + PoP + `/aes-key` + 双因子 HMAC；旧 `signKey` 40112 → Round7 删除）。
  **Round7 最终：四端（admin-web / admin-desktop / miniapp / mobile-app）全部签名请求发 v2**；pre-auth 的签名请求走匿名单因子 v2，
  `@NativePreAuth` 仍只保留给登录 / refresh 等 pre-auth（v2 不改 pre-auth 免签语义）。
- 回滚：服务端显式 `SIGN_V2_MODE=dual|observe|off`、客户端 flag 回 v1、`RESPONSE_SIGN_ENABLED` / 客户端 `*_RESPONSE_SIGN_MODE` 独立开关；无需 DB / wire 回滚；
  **Round8 已切默认 `required`（v1 sunset 的默认收口）**；v1 解析 / `SIGN_TICKET` 仍保留用于显式回滚，按「先停发、再收 CORS、最后删解析」分窗口删除（**删除未做**，不写成已删除）。`SIGN_V2_REQUIRED_PATHS` 仅 `dual` 生效。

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
  v2 复用 `sessionKey` hash + `aesKey` 派生，不消费 `exportKey`，不新增 SDK 包 / 不打破分层（**Round7 F1 修订**：`@walnut/request` 的 `response-sign.ts` 直接 import `@walnut/sign-sdk` 纯、无状态 crypto 原语，显式修订 ADR 0052 Decision 2「零 import」；仍不新增 SDK 包、不 import session / auth / transport / 状态）。
  0053 Decision 5 中「R2 未修 / native `signKey` 为主」等时点描述已在 Round6 变化（R2 PoP 已合并、native browser-only 已合并且旧 `signKey` 退役、`exportKey` 统一为客户端加密根且旧 `sessionDataKey` / `sessionExportKey` 移除），
  本条与计划按当前 main 记录；0053 已落地结论不回退。
- [ADR 0051](./0051-client-sdk-auth-and-logging-boundaries.md) 的 SDK 下沉边界继续有效；本 ADR 不新开通用认证 / 风控 SDK。
- [ADR 0045](./0045-internal-typed-policy-center-evolution.md) / [ADR 0047](./0047-auth-multi-instance-readiness-shared-state.md)：
  v2 的配置先走轻量开关，nonce / ticket / challenge 必须走共享 Redis，保持多实例正确性。

## Decision 7: 长期标准路线（per-session 非对称 / DPoP / RFC 9421 / mTLS）按条件触发，不是必选

> **后续（ADR 0055）**：per-session 非对称（每会话 `sk1-` + 设备级 `pk1-` / v3-pre）已落地并随 v3-only 收口；DPoP / RFC 9421 / mTLS / 开源自托管 / R1b 仍未立项或未定，仍按条件触发。

> 来源：[P1/P2 与长期路线计划](/content/shared/sign) ·
> [DPoP 调研](/content/shared/sign) · [DPoP 计划](/content/shared/sign) ·
> [RFC 9421 调研](/content/shared/sign) · [RFC 9421 迁移计划](/content/shared/sign)。

- **per-session 非对称密钥（P-256 / Ed25519）**：长期最值得保留的「共享 secret 不落客户端」方向，但属 **P2 / 长期、条件触发**，不是 P0/P1 默认项。
  已有设备 RSA 是 **RSA-OAEP 解密 / 包裹密钥，不能用于签名**；需要新的签名密钥对与签名原语。可复用的是 PoP 模式、加密槽与验证器骨架，
  **不是「已实现 per-session 非对称请求签名」**。若立项先做 Web / Desktop + server 的 P-256 试点，与 v2 双读；token 绑定、响应签、轮换 / 撤销另设计。
- **RFC 9449 DPoP**：解决「token 被窃后的 sender-constraining」，**不覆盖 body / headers、不能替代 X-Sign v2**；**不是 client authentication**，与 OPAQUE 无关
  （不是「OPAQUE 推荐流程」）。**Round8 决策（2026-12-20）：A 暂不立项 / 保持 X-Sign v2；B′ refresh-token-only 保留条件触发、不排期** ——
  本仓是内部四端闭环、无 OAuth AS（AT 是自定义 HS256 JWT、无 `cnf`）、DPoP 不覆盖 body / headers、无外部互通 / 合规驱动、无量化 RT 窃取事件。
  若未来出现触发条件（RT 被窃真实威胁 / OAuth 互通 / 合规要求），首选 **B′ refresh-token-only 最小试点**（只把 public client 的 refresh token 绑定到
  P-256 公钥；AT 仍短寿 Bearer；不改 API 路径 / 网关 / 错误码 / DB），是 **DPoP-like 自定义 profile**，不宣称完整 RFC 9449 合规；
  B（资源访问每请求 proof）范围更大；完整 RFC 9449 / OAuth 兼容不立项（另立 ADR 才评估）。
- **RFC 9421 HTTP Message Signatures（+ RFC 9530 Content-Digest）**：**Round8 决策（2026-12-20）：A 暂不立项 / 保持 X-Sign v2；Profile v3 迁移保留条件触发、不排期**。
  本仓是内部四端闭环、无第三方 verifier / 网关互通需求；RFC 9421 是标准签名格式，不会自动提高安全性；全量迁移粗估 **18–37 人日**，与刚稳定、四端 E2E 已覆盖的 v2 并行会增加复杂度；无外部互通 / 合规驱动。未来触发后先 R0（profile + 向量）再决定 R1；不宣称 RFC 9421 兼容。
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
  [开源自托管反滥用调研](/content/shared/sign)。
- **R1b 权限**：Round6 已落地「同一 controller 跨 旧账号隔离维度、app 旧账号隔离维度 默认拒绝、可显式授予」；app 旧账号隔离维度 是否授予 `app:shared:ali:sts` / `app:shared:vendor:keys`、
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

> **时点说明**：本节的「v2 双读 / 回滚 / 灰度」正面与代价均以当时 v2 为前提；v2 已删除，v3-only 已随 v0.4.0 发布。现行见 [签名与加密体系](../shared/sign.md)。

**正面**

- 给出可执行的 80% 路线：小投入先解决 canonical 歧义、版本治理、密钥按端、高风险 challenge + CAP/Risk 绑定、响应完整性与端点保护清单，再按拍板扩展。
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

- **Round7 已落地（2026-12-20，ADR → `Accepted`）**：用户拍板 P0 全量 + R2-B；Sign v2、一次性 step-up ticket、响应签名、R2-B、旧签名退役已合入。
  - **正面的实际兑现**：canonical v2 + wire body SHA-256 修掉 `P2-5`；默认 `dual` + 高敏 required 清单 + `off/observe/required` 提供双读与回滚；`kReq` / `kResp` / `ticket` 按端；一次性 ticket 替代 15 分钟设备级授权并可原子消费；白名单响应签名 + 客户端 fail-closed；R2-B 关闭「持签名 cookie 即可 force 换钥」缺口并给丢钥出口。
  - **新增的代价 / 未做**：v1 仍双读（sunset 未做）；签名请求只支持 JSON（multipart / 二进制明确拒绝）；响应签名不含 method/path、不签 sign-free / 错误壳；ticket 不绑定 CAP / Risk 判定摘要；无 metrics / Policy Center 配置面；`auth-admin-native` 3 条 base 语义漂移未清。
- **P1 / P2 仍未实施**：per-session 非对称、DPoP（Round8 决策：A 暂不立项；B′ 条件触发）、RFC 9421 / RFC 9530（Round8 决策：A 暂不立项；Profile 18–37 人日、条件触发）、mTLS、开源自托管反滥用、R1b 权限（默认拒绝 / 待拍板）。
- **Round8 收尾（2026-12-20）**：`SIGN_V2_MODE` 默认改 **`required`**（v1 sunset；`dual` / `observe` / `off` 仅显式回滚 / 兼容测试），v1 解析保留用于回滚；**SEC-5**：nonce 改为验签通过后才 `SET NX EX` 记录（无效签名不写 nonce；并发同 nonce 仍一过）、`POST /security/sign/challenge` 20 次 / 60s / IP 限流（42900）；**OTP-only 改密**：仅 `change-password/finish` 声明 `reauthOperation`，且**仅当账号无任何可用 step-up 方式（`getUserAvailableMethods(...).length === 0`）时**有效一次性 reauth ticket 才等价 `X-Sign-Ticket`（有 email / phone / TOTP 仍 40119）；**sign / 响应签名指标**。仍余：设备 key 绑定、`riskRef`、错误壳响应签、批量 ticket、WebAuthn step-up、请求幂等、完整风险阶梯、SignGuard 拆分、R2-B reset UI、旧 APK 最终 HEAD、miniapp 自动 reset E2E、响应签名 Policy Center 配置面。DPoP / RFC 9421 **A 暂不立项、条件触发**。

## Implementation Progress

> **时点记录**：以下为 Round6–Round12 的过程读数；现行架构与 v3-only 事实只以 [签名与加密体系](../shared/sign.md) 为准。

- **2026-12-19 · Round6 调研 / 计划（仅文档，未改业务代码）**：
  - 新增[请求签名加固与 Sign v2 简化目标计划](/content/shared/sign) 与
    [请求签名与反爬行业调研（2026-12-19）](/content/shared/sign)。
  - 更新 [设备与请求安全](../backend/permissions/request-security.md) §9「尚未实施」、[安全与 guard 链](../backend/modules/security.md)、
    [架构待办](../monorepo/architecture-todo.md)、[四端客户端 JSSDK 路线图](../roadmap/client-sdk.md)、各 index / sidebar 与相关 ADR 反向链接。
  - 记录现状：初始读码基线 `c9bbdb39`；收口时 `main` @ `314ec391`；**最终本地 main `fa6d86a3`**。R2 PoP（`8a158302`）、
    native browser-only（`ea4ae5dd` / `674037e5`）、miniapp RSA（`544fd985`）、mobile RSA（`52d2c34f`）已合并；
    `exportKey` 最终统一为客户端加密根（`48e50c47` 等；服务端不再签发 `sessionDataKey` / `sessionExportKey`；`sessionKey` 仍为签名根）。
    v2 **未实现**，未新增错误码 / contract / DB 迁移。
  - 门禁与报告：见 gitignored `verification-artifacts/2026-12-19-round6/reports/signing-plan.md`。
- **2026-12-19 · Round6 文档收口追记（HEAD `fa6d86a3`；仅文档，不改业务代码）**：
  - `pnpm prepush` **40/40（202.9s）**；`pnpm test` **40/40**；`openapi:check` / `auth:manifest` / `format:check` / `lint` / `types:check` / `build` 通过（详见 prepush log 与 [Round6 实现摘要](/content/shared/sign)）。
  - 最终文档对齐：`exportKey` 客户端口径（`sessionDataKey` / `sessionExportKey` 移除、`sessionKey` 签名根不变）已同步到本 ADR 与计划；`R1b`（`/auth/keys` 权限门 `app:shared:vendor:keys`、shared `RequireAccess()`）、`R4`（锁屏 strict 信封）、`error P2`、native RSA / storage / auth P2 摘要见 [Round6 实现摘要](/content/shared/sign)。该时点「仍为 Proposed」的表述已由头部 `Status: Accepted` 与下方 Round7 / Round12 追记取代。
- **2026-12-20 · Round7 P1/P2 与标准路线文档（仅文档，不改业务代码）**：
  - 新增 [四端 SDK 架构与 Sign v2 数据流](/content/shared/sign)（Mermaid 架构 + 签名材料 + Sign v2 / ticket / 响应签时序）、
    [P1/P2 与长期路线](/content/shared/sign)、[DPoP 调研](/content/shared/sign) · [DPoP 计划](/content/shared/sign)（Round8 决策：A 暂不立项；B′ 条件触发）、
    [RFC 9421 调研](/content/shared/sign) · [RFC 9421 迁移计划](/content/shared/sign)（后续架构升级选项）、
    [开源自托管反滥用调研](/content/shared/sign)（不做云端第三方）。
  - 同步更新：[请求签名加固计划](/content/shared/sign)、[request-security §9](../backend/permissions/request-security.md#planned-sign-v2)、
    [架构待办](../monorepo/architecture-todo.md)、[四端 JSSDK 路线图](../roadmap/client-sdk.md)、[四端覆盖矩阵](/content/shared/sign)、
    [sign-sdk](/content/shared/sign)、[授权](../backend/permissions/authorization.md)、[共享模块](../backend/modules/app-shared.md)、错误码目录 / 矩阵、index / sidebar。
  - **Round7 P0（Sign v2 / 一次性 ticket / 响应签名 / R2-B）正由其它任务实施中；本文完成时 main 仍为 `4143628c`，未合并**；
    该时点的「仍为 Proposed / 未实施」已由头部 `Status: Accepted` 与 Round7 追记取代；当前实现进度见 [签名与加密体系](/content/shared/sign)。
  - 门禁与报告：`verification-artifacts/2026-12-20-round7/reports/p1p2-docs.md`（gitignored）。
- **2026-12-20 · Round7 落地收口（ADR → `Accepted`；最终 HEAD / 门禁 / 读数以 lead `final-round7-summary.md` 为准）**：
  - **Sign v2**：`X-Sign-Version: 2` + `X-Sign: v2.<kid>.<hmac>`；canonical 10 字段（含 **UA** 与 `ticketId`）；body = wire 原始字节 SHA-256（Nest `rawBody: true`）；
    双因子 + 匿名单因子；`kid=e<epoch>` 12h；past 120s / future 60s（越窗 40113）；nonce `SECURITY:SIGN:NONCE:V2:<kid>:<nonce>` TTL 240s；
    Round7 时点 `SIGN_V2_MODE` 默认 `dual` + 高敏清单（Round8 起默认 `required`，见下）；四端全部签名请求发 v2；`req.walnutSignV2`。
  - **一次性 step-up ticket**：40119（`challengeId` 120s / `reason`）→ `POST /security/sensitive/verify` → 45s `st_…` → `X-Sign-Ticket` 重放一次 →
    Lua 原子消费 + 300s USED 墓碑；绑定 user/device/sid/action/resourceHash/bodyHash/level/operationType；覆盖敏感 / 身份 / MFA 变更 / 改密 finish / auth-policy / policy-center 写 / 系统设备 / monitor 等；
    **旧 15 分钟 `sensitive_op:*` 下线**（不读不写、遗留键不放行）。无通用 `/security/sign/ticket`。
  - **响应签名**：`X-Response-Sign: v2.<kid>.<hmac>`，`resp-v2` + nonce + status + bodyHash；共享 `RESPONSE_SIGN_WHITELIST`；只签 v2 dual-factor 成功 JSON；
    `Cache-Control: no-store` + CORS expose；客户端 fail-closed `40099 / response-signature`（不 refresh / 不清态 / 不重试）；真实 API 5/5。
  - **R2-B**：`force` 换不同公钥要旧私钥 proof（`previousChallenge` → `previousNonce`；缺 / 错 / 旧指纹变 → 40099；设备级锁；旧公钥损坏只新钥 PoP）；
    `POST /security/sign/reset` **只认 fresh-login（完整登录 + MFA 已验 的 ≤5min 会话，refresh 不续期；MFA-pending 不算，SEC-4）或内联凭据单次校验**（**不再读旧 grant**）；限流 8/60s → 42900；审计 `sign_key_reset`；miniapp / mobile 尝试自动 reset 最多一次（仅 fresh-login 生效；无内联入口；未 E2E 验证）。
  - **退役**：`MiniAppSignService` / `NativeSignService` / `/security/sign/miniapp/key`（40400）/ 微信 `signKey*` 字段 / admin 旧拦截器 / `USE_LEGACY_INTERCEPTORS` / `LEGACY_TERMINAL_*` / miniapp `wechat-sign.ts` / mobile `http/sign.ts` + `SIGN_CREDENTIALS` 均删；旧 API / server-e2e 夹具迁移。
  - **真实回归**：MFA-pending 握手 40115 → `SecuritySignController` / `SecurityRsaController` 加 `@WalnutAdminGuardMFAFree()`（`8e887ca5`）；
    响应签 Redis JSON Buffer 形状导致静默跳过 → `getAuthSessionKeyHash` 回水 + `normalizeSessionKeyHash`（`4d2eee99`）。
  - **安全 review 修复（SEC-1 / SEC-4 / 白名单）**：**SEC-1**：`DEFAULT_SIGN_V2_REQUIRED_PATHS` 4 条改真实参数路由（`/system/user/device/force-quit/*`、`/system/user/device/lock/*`、`/system/user/mfa/webauthn/unbind/*`、`/system/user/lock/reset/*`；`totp/unbind` 精确）；`isSignV2RequiredPath` 大小写 / 尾斜杠 / query 归一（Express 同口径），`normalizeResponseSignPath` 同步小写 + 尾斜杠；单测（`/AUTH/KEYS`、`/auth/keys/`、参数路由）。**Round7 时点默认 `dual` + 高敏清单强制 v2；其余 v1/v2 短双读；响应签仅 v2 dual；v1 扁平 canonical 碰撞仍为已知残余（仅 v2 修）**（Round8 起默认 `required`，见 Round8 追记）。**SEC-4**：`isFreshLogin` 对 `mfaVerified===false && mfaSetup!==false` 的 MFA-pending 会话返回 false（reset 是 MFAFree，不能只看 `createdAt`）；controller 传 `mfaVerified/mfaSetup`；sign.service 单测。**白名单**：`admin-user-write` / `admin-role-write` 排除 `list|export|import|template`（POST `/system/user/list`、`/system/role/list`、`/system/user/export` 不签；contract test 66 passed）。
  - **边界修订（F1）与 reset 端点策略（F2）**：`@walnut/request` 的 `response-sign.ts` 直接 import `@walnut/sign-sdk` 纯 crypto 原语 → **显式修订 ADR 0052 Decision 2**「零 import sign-sdk」（仅此文件 / 仅纯原语；不 import auth / session / transport / 状态；边界测试守护）；miniapp `SIGN_FREE_URLS` 加 `SIGN_RESET`，miniapp / mobile 的 reset 端点策略 `{sign:'none', signRetry:'none', stepUpRetry:'none'}`（reset 40119 无 `challengeId`，不进通用 step-up）；**40119 只认 fresh-login 或显式内联凭据**（admin `resetSignKey({method,credential})`；mobile 无 UI 入口；miniapp 无内联入口 / 自动 reset 仅 fresh-login 生效）；不读旧 `sensitive_op`；**miniapp 自动 reset 未 E2E 验证**。
  - **真实 E2E / 媒体**：最终 `b6c56772`：Web 回归 54/54 + 新增特性 66/66、Desktop 41/41（以 `e2e-web-desktop.md` 更新为准）；Mobile run-7 PASS（v2 13/13 + `X-Response-Sign` 1 + 自愈 / 冷启 / signout）；Miniapp run-4 8/8（v2 10/10）+ **ticket 真实 DevTools E2E PASS**（改密 40119→verify TOTP→ticket→重放成功；40119=4；v2 16 signed；审计 challenge_issued→ticket_issued→ticket_consumed）；Web / Desktop E2E 另验证 **ticket 重放 → `ticket_replayed`、换 body → `ticket_binding_mismatch`**，**R2-B reset（内联 TOTP）→ 新 keypair 首次登记、缺旧 proof force → 40099**；小程序 48.00s 真实录屏。
  - **读数 / 证据**：`main7-test4.log`（server 364 files / 3757 passed / 6 skipped；admin 57/506；miniapp 67/671；mobile 44/453；contract 9/219；sign-sdk 8/90；request 12/243）；`pnpm prepush` 第 4 次 **40/40（576.6s）** 通过；
    逐项报告 `verification-artifacts/2026-12-20-round7/reports/`；摘要 [Round7 实现摘要](/content/shared/sign)。**P1/P2 仍未实施**。
- **2026-12-20 · Round8 收尾（基线 `main` @ `3182fc8b` + 本轮工作区改动；最终以 lead 提交 / `final-round8-summary.md` 为准）**：
  - **v1 sunset**：`resolveSignV2Config` 默认从 `dual` 改为 `required`（v1 已签名端点 → 40112）；`SIGN_V2_MODE=dual|observe|off` 仅显式回滚 / 兼容测试开关，非法值仍 fail-closed `required`；`SIGN_V2_REQUIRED_PATHS` 仅 `dual` 生效；v1 解析 / `SIGN_TICKET` 保留不删。
  - **SEC-5**：v1 / v2 nonce 后置到 HMAC 比对通过后 `SET NX EX`（无效签名不写 nonce；并发同 nonce 仍只一路成功、重放 40112）；`POST /security/sign/challenge` 加 `SecuritySignSettingService` + `@WalnutAdminDecoratorThrottle` 20 次 / 60s / IP → 42900（在 RSA-OAEP / Redis 写之前）；`initial` / `aes-key` 不挂该桶。
  - **OTP-only 改密**：`POST /auth/opaque/user/change-password/finish` 声明 `reauthOperation: 'change-password'`；**仅当账号无任何可用 step-up 方式**（`getUserAvailableMethods(...).length === 0`）时，同一请求内有效一次性 reauth ticket（`assertReauthTicket`，只验不消费）才等价 `X-Sign-Ticket`；`consumeReauthTicket` 仍由 handler 唯一消费；**仅此端点**，其他高敏端点不默认放宽；有可用方式仍 40119；无效 / 缺失回退原 step-up。
  - **指标**：`walnut_auth_sign_requests_total{version,client_type,result,reason}` / `walnut_auth_sign_responses_total{result}`（受控标签；不记 path / raw / 签名 / 密钥）；见 [审计与指标 §4.3.2](../backend/permissions/audit-metrics.md#prometheus-metrics)。
  - **测试 / 迁移**：默认 required 后 API spec / server-e2e / E2E 协议客户端普通流程签 v2；v1 负路径在显式 `dual` / `off` 或断言 40112 下保留；新增 `sign-v2-required.api-spec.ts` / `sign-challenge-throttle.api-spec.ts` / `sensitive-step-up.spec.ts` / `sensitive.guard.spec.ts` 等；最终读数以 lead `final-round8-summary.md` 为准（不把未跑的 prepush 写成通过）。
- **决策**：DPoP / RFC 9421 **A 暂不立项、条件触发**（分别见 [DPoP 计划 §6](/content/shared/sign)、[RFC 9421 迁移计划 §8](/content/shared/sign)）；**其余 P1 残余仍未做**：设备 key 绑定 / `riskRef` / 错误壳响应签 / 批量 ticket / WebAuthn step-up / 请求幂等 / 完整风险阶梯 / SignGuard 拆分 / R2-B reset UI / 旧 APK 最终 HEAD / miniapp 自动 reset E2E。

> **Round12 第二批 ① 追记（2026-12-21，工作区 WIP，未提交 / 未发布）**：本 ADR 的 `resp-v2` / 白名单 / 40099 / `no-store` 决策**不变**；第二批①新增的 `resp-v3`（METHOD + 归一化 path）、4xxxx 安全错误壳签、匿名 / sign-free 设备绑定（`kRespDevice`）与 `auth.response-sign.runtime` Policy Center 族是**纯增量且默认关闭**（服务端 `v3:'off'`；四端 `*_RESPONSE_SIGN_V3_MODE='off'`）。`resp-v2` 一行未改；仍 HMAC，非对称响应签仍未做；不绑 query 残余、错误壳 best-effort、设备级非用户级、无真实四端 v3 响应签 E2E 均已在 [签名与加密体系 §10](/content/shared/sign) 登记。此前「错误壳响应签 / 响应签 Policy Center 配置面未做」的表述自本追记起被取代。

- 文档 / 报告：`verification-artifacts/2026-12-20-round8/reports/final-round8-summary.md`（gitignored）；摘要追记 [Round7 实现摘要 §13](/content/shared/sign)。

## Related

- [ADR 0055 每会话 P-256 请求签名](./0055-session-p256-v3-request-signing.md) —— v3-only 取代本文的 v2 请求签 / 双读回滚 / 响应签模式；本文仍有效的边界见顶部。
- [ADR 0056 设备身份 SDK](./0056-device-identity-sdk.md) —— 设备 RSA / PoP / R2-B 收编；`aesKey` 现只服务响应签。
- [请求签名加固与 Sign v2 简化目标计划](/content/shared/sign) — 现状基线、候选矩阵、80% 目标、阶段 / 验收 / 估算 / 拍板项
- [请求签名与反爬行业调研（2026-12-19）](/content/shared/sign) — TikTok / 淘宝 / 京东 / 小红书 / 海外大厂 / 设备证明
- [ADR 0026 请求签名原文跨端统一](./0026-shared-sign-raw-across-frontend-and-backend.md) — v1 canonical；本条不改其结论
- [ADR 0053 客户端 SDK 四包与会话 / 密钥策略](./0053-client-sdk-four-packages-and-session-key-policies.md) — 四包分层与 `sessionKey`（签名根）/ `exportKey`（客户端加密根）分离
- [ADR 0051 客户端 SDK 下沉边界](./0051-client-sdk-auth-and-logging-boundaries.md) · [ADR 0045 策略中心](./0045-internal-typed-policy-center-evolution.md) · [ADR 0047 多实例就绪](./0047-auth-multi-instance-readiness-shared-state.md)
- [四端签名与加密覆盖矩阵](/content/shared/sign) · [请求签名 SDK](/content/shared/sign) · [Round5 四 SDK 审计](/content/shared/sign)
- [设备与请求安全 §5.4 / §5.5 / §9](../backend/permissions/request-security.md) · [安全与 guard 链 §2](../backend/modules/security.md) · [Round7 实现摘要](/content/shared/sign)
- [四端 SDK 架构与 Sign v2 数据流](/content/shared/sign) · [P1/P2 与长期路线](/content/shared/sign) · [Round7 实现摘要](/content/shared/sign)
- [DPoP 调研](/content/shared/sign) · [DPoP 计划](/content/shared/sign) · [RFC 9421 调研](/content/shared/sign) · [RFC 9421 迁移计划](/content/shared/sign) · [开源自托管反滥用调研](/content/shared/sign)
