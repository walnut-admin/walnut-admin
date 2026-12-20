# 请求签名加固与 Sign v2 简化目标计划（2026-12-19）

> **定位**：回答「现有请求签名还能优化什么、做复杂版大概什么路线、80% 简化版做到哪、需要哪些依赖和拍板」。
> 本文是 Round6 时点的**方案 / 调研文档**；初始读码基线 `main` @ `c9bbdb39`，收口时 `main` 已推进到 **`314ec391`**，最终 Round6 main 为 **`fa6d86a3`**。
> **Round7（2026-12-20）已实施 P0 全量 + R2-B**（收口 `b6c56772`）—— 实现事实与设计偏差见 **§12** 与 [Round7 实现摘要](../monorepo/round7-signing-hardening.md)；本文 §1–§11 保留设计基线，**与 §12 冲突处以 §12 为准**（Round8 以 **§13** 为准）。
> **Round8（2026-12-20）收尾**：在 Round7 P0 之上落地 **v1 sunset（默认 `SIGN_V2_MODE=required`）**、**SEC-5（nonce 验签后记录 + `/security/sign/challenge` 20/60s/IP 限流）**、**OTP-only 改密 reauth ticket 等价 proof（仅无可用 step-up 方式时；review 后收窄）**、**sign / 响应签名指标** 等；P1 其余残余仍未做，部署 post-verify / robots 修复见 **§13** 与 [Round7 实现摘要 §13](../monorepo/round7-signing-hardening.md)。**§13 为 Round8 最新口径，与 §12 / 前文冲突处以 §13 为准**。
>
> **配套**：[ADR 0054（Accepted）](../adr/0054-request-signing-hardening-v2-and-device-proof.md) ｜
> [请求签名与反爬行业调研（2026-12-19）](../industry-research/request-signing-and-anti-abuse-research-2026-12-19.md) ｜
> [设备与请求安全](../backend/permissions/request-security.md)（§9 已按 Round7 / Round8 实现更新）｜
> [四端签名与加密覆盖矩阵](../shared/sign-four-end-coverage.md) ｜ [Round5 四 SDK 审计](../monorepo/sdk-audit-round5.md)。
>
> **基线口径（最终主树 `fa6d86a3`；收口时 `314ec391`）**：已并入 R2 PoP（`8a158302`）、
> **native browser-only**（`ea4ae5dd` / `674037e5`）、miniapp RSA（`544fd985`）、mobile RSA（`52d2c34f`）、R1b/R4（`895669e6`）、
> realm shared（`7afa875d`）、纯 JS RSA 兜底（`7e5b1988`）与严格锁屏信封。**四端已统一 browser-style 签名通道**；
> 旧 native `signKey`（`X-Sign: v1.<kid>.<hmac>` / `X-Sign-Key-Id` / `X-Sign-Mode`）已退役（统一 40112）、`/security/sign/miniapp/key` 恒 40122。
> `exportKey` 最终统一为**客户端加密根**（`48e50c47` 等；所有认证方式在客户端获得；服务端不再签发 `sessionDataKey` / `sessionExportKey`；`sessionKey` 仍为签名根）；见 [Auth 路线图 §2.9](../roadmap/auth.md)。
> **Round6 时点：v2 方案尚未实施**；v2 首版只覆盖已认证浏览器通道（admin-web / admin-desktop），native 四端 v2 接入放 P1（Round7 已落地，见 §12 / [Round7 实现摘要](../monorepo/round7-signing-hardening.md)）。
>
> **Round7 落地追记（2026-12-20，已实施，收口 `b6c56772`）**：**Sign v2**（`X-Sign-Version: 2` + `X-Sign: v2.<kid>.<hmac>`；canonical 10 字段含 **UA** / `ticketId`；wire body SHA-256；`kid=e<epoch>` 12h；past 120s / future 60s → 40113；nonce TTL 240s；**Round7 时点默认 `dual`** + 高敏清单；四端全量 + 匿名单因子；**Round8 起默认 `required`，见 §13**）、
> **一次性 step-up ticket**（40119 → `/security/sensitive/verify` → 45s `st_…` → `X-Sign-Ticket` 原子消费；旧 15 分钟 `sensitive_op:*` 下线；无通用 `/security/sign/ticket`）、
> **响应签名**（`X-Response-Sign`；共享白名单；`no-store`；客户端 fail-closed 40099；真实 API 5/5）、**R2-B**（旧钥 proof；reset 只认 fresh-login / 内联凭据，不读旧 grant）与**旧签名退役**（`/security/sign/miniapp/key` 40400；旧拦截器 / `SIGN_CREDENTIALS` 删除）均已落地。
> 同日新增并保留：[四端 SDK 架构与 Sign v2 数据流](./request-signing-architecture.md)（已按实现更新）、
> [P1/P2 与长期路线](./request-signing-p1-p2-longterm-plan.md)（per-session 非对称 / mTLS / 开源自托管 / R1b 权限）、
> [DPoP 调研](../industry-research/dpop-rfc9449-research-2026-12-20.md) · [DPoP 计划](./dpop-rfc9449-adoption-plan.md)（Round8 决策：A 暂不立项；B′ 条件触发）、
> [RFC 9421 调研](../industry-research/rfc9421-http-message-signatures-research-2026-12-20.md) · [RFC 9421 迁移计划](./rfc9421-http-message-signatures-migration-plan.md)（后续架构升级选项）、
> [开源自托管反滥用调研](../industry-research/self-hosted-open-source-anti-abuse-research-2026-12-20.md)（不做云端第三方）。**Round7 时点 P1/P2 均未实施；Round8 已收尾项见 §13，其余仍未做**。
> 最终字段 / 状态 / 读数以 lead 的 `final-round7-summary.md` 与 [Round7 实现摘要](../monorepo/round7-signing-hardening.md) 为准；**设计 vs 落地偏差见 §12**。

## 0. 结论速览

1. **现状不是「裸奔」**：v1 已有 TLS 之内的请求完整性签名（单因子 `aesKey` / 双因子 `HKDF(sessionKey) + aesKey`；**四端已统一 browser-style**）、
   ±5 分钟时间窗、一次性 nonce（`SET NX EX`，TTL 660s）、设备级 `SIGN_TICKET`（admin/desktop）、RSA-OAEP 设备密钥与 R2 PoP（四端）、
   CAP / Device / Risk / Lock / IP / 限流 / 权限链。它主要防「无密钥伪造、篡改、重放、跨会话冒用」与自动化脚本，
   **不是**反逆向 / 反白盒的信任根。
2. **还能优化什么（投入小、收益高，按优先级）**：
   ① 一次性高风险操作 ticket（当前 `SIGN_TICKET` 是长期设备 cookie，不是一次性凭证）；
   ② canonical v2 + **raw body hash**（含 content-type），一次修掉 `P2-5` 的 body 扁平碰撞并去掉 UA 歧义；
   ③ 显式 `X-Sign-Version` + 服务端双读 + **端点保护清单（sign tier）** + 指标 + 无静默降级；
   ④ per-session / per-epoch HKDF 分域 + `kid`（请求、响应、ticket 密钥互相不可替代）；
   ⑤ 响应签名（先成功 JSON，绑定请求 nonce）；
   ⑥ 缩小 v2 时间窗 + 独立 nonce 命名空间 + 服务端时间辅助；
   ⑦ **CAP / Risk 结果绑定**：高风险 ticket 仅在已通过 CAP / step-up 后签发，ticket 自身绑定风险判定与请求内容（first-party，无需第三方）；独立 `X-Risk-Ref` 留 P1；
   ⑧ 闭合 R2 残余（force 换钥要旧钥 proof 或已认证会话绑定）与 device key 绑定、PoP challenge 限流、影子对拍 / 漂移告警、SignGuard 拆分。
3. **复杂路线**：不是把算法换成更花的 HMAC，而是 **标准化的请求签名 + 设备证明 + 服务端风险决策 + 边缘 WAF** 四层。
   关键第三方手段：Google Play Integrity / Apple App Attest / DeviceCheck、Cloudflare / Akamai / DataDome / HUMAN / Kasada 等
   Bot Management、CAPTCHA / Turnstile、mTLS / DPoP / RFC 9421；可选 WASM / native signer 只提高逆向成本，不是安全边界。
4. **80% 简化目标**（本文 §3）：`canonical v2 + raw body hash`、`X-Sign-Version` 双读、`epoch/per-purpose HKDF + kid`、
   **高风险操作一次性 ticket（CAP / Risk 结果绑定）**、**成功 JSON 响应签名**、端点保护清单、v1/v2 灰度与回滚、可观测。
   首版只覆盖**已认证请求**（pre-auth 登录链继续 v1 + CAP/Risk/Device/PoP），不做白盒/VM 1:1 复刻、不做全量设备指纹、
   **不默认上第三方 WAF / 设备证明**（它们列为 P2 可选，需预算与合规拍板）。
   粗估 **P0 约 13–20 人日**（1–2 名全栈约 2–3 周，含测试与灰度）；P1 另 10–18 人日；P2 15–30+ 人日并依赖外部账号 / 预算。
5. **需用户拍板**：旧钥 proof / 换钥失败 UX、旧端强制升级窗口（native browser-only 已合并，旧 `X-Sign: v1.*` 已 40112）、一次性 ticket 的覆盖范围、
   时间窗与 UA 移除、是否上第三方 WAF / Play Integrity / App Attest 及预算 / 合规、是否做 WASM / native signer、
   响应签名范围、是否新增错误码 / contract、灰度与 sunset owner。详见 §7。

## 1. 现状基线（最终主树 `fa6d86a3`；读码时 `314ec391`，Round6 收口）

### 1.1 已实现（均有代码 / 测试证据）

| 机制                         | 现行实现（证据）                                                                                                                                                                                                                                                        | 口径与边界                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Canonical v1                 | `packages/platform-any/utils-core/src/sign-raw.ts:64-86`；`object-paths.ts` 的 `objectToPaths`                                                                                                                                                                          | `METHOD\|path?query\|扁平 body 排序串\|timestamp=…\|nonce=…\|ua=…`；两端共用同一纯函数（ADR 0026）。query 原文保留，不做重编码；body 扁平化后按 key 排序                                                                                                                                                                                                                                                                         |
| 浏览器签名                   | `packages/platform-any/sdk/sign/src/browser-session.ts:85-127`、`kdf.ts:85-97`；接入 `apps/admin/src/utils/http/business/admin-browser-sign.ts:91-121`、`request.ts:48-70`                                                                                              | 未登录 `HMAC(raw, aesKey)`；已登录 `HMAC(raw, HKDF-SHA256(ikm=SHA256(sessionKey), salt=aesKey, info=hkdfInfo))`；`aesKey` 由设备 RSA 公钥 RSA-OAEP 包裹后下发，仅内存；`sessionKey` 在 sessionStorage（24h 滑动）                                                                                                                                                                                                                |
| native 签名（Round6 已统一） | `apps/server/libs/guards/src/guards/sign.guard.ts:130-260`（四端同一浏览式分支）、`sign-device-source.ts:62-130`；`apps/server/apps/api/src/modules/security/sign/sign.controller.ts:52-140`；客户端 `apps/miniapp/src/**/device-rsa*`、`apps/mobile-app/src/crypto/**` | **四端统一 browser-style**：`X-Sign` 裸 64 hex + `X-Timestamp` + `X-Nonce`；native 登录后用设备 RSA + PoP + `/aes-key` 得 `aesKey`，双因子 HKDF 同 admin；UA 固定 `walnut-miniapp`、`x-device-id` 与 AT 绑定、跳过 signTicket、无 cookie。**旧 `X-Sign: v1.<kid>.<hmac>` / `X-Sign-Key-Id` / `X-Sign-Mode` 一律 40112；`/security/sign/miniapp/key` 恒 40122**（退役）                                                           |
| 设备 RSA / PoP（R2）         | `sign.controller.ts:58-140`、`libs/security/src/sign/sign.service.ts:34-175`、`sign-pop.ts:21-136`；客户端 `apps/admin/src/store/modules/app/sign-initial-pop.ts`；native 见 `native-miniapp-rsa.md` / `native-mobile-rsa.md`                                           | Round6 已合并（`8a158302` + `ea4ae5dd`/`674037e5` 等）：`POST /security/sign/challenge` → `/initial`（首次登记与 `force` 覆盖都要新私钥 PoP；challenge 120s、`GETDEL` 一次性）；`@Public({ auth: 'optional' })`，`@RequireClientType` **四端开放**；admin/desktop 匿名 = 签名 `DEVICE_ID` cookie；native = 登录后**有效 AT + `x-device-id` 且与会话绑定**（匿名 / 错配拒绝，不回落 cookie）；换钥成功清旧 `aesKey` + sign ticket |
| 时间窗 / nonce / ticket      | `sign.guard.ts:62,177-185,340-370`；`apps/server/libs/cache/src/service/sign.cache.ts:18,109-114`；`sign.guard.ts:373-420`                                                                                                                                              | 四端统一 browser 语义：时间窗 ±5 分钟，越窗 / 格式错 **40112**；nonce 32 hex、`SET NX EX`、TTL 660s（P2-6）；四端均先记 nonce 后验签（P3-1，native 旧「验签后写」已随统一分支移除）；`SIGN_TICKET` 是**设备级长期 cookie**（admin/desktop；首次自动签发、缓存与 cookie 不一致 40112），**native 完全跳过 signTicket**；不是一次性票据                                                                                            |
| 双因子 / 会话密钥            | `apps/server/libs/auth/src/modules/session/session.service.ts:277-315`；`apps/server/libs/auth/src/modules/shared/shared.service.ts:122,230`；`apps/server/libs/auth/src/dto/auth.dto.ts:68-98`                                                                         | `sessionKey` = 签名根（Redis 只存 hash）；Round6 最终 **`exportKey` = 客户端加密根**（所有认证方式在客户端获得；服务端不签发、不落库、不返回；旧 `sessionDataKey` / `sessionExportKey` 已移除；不参与签名）；二者不得混用。v2 只用 `sessionKey` hash + `aesKey` 派生，不消费 `exportKey`                                                                                                                                         |
| Guard 链 / 机器人防护        | `apps/server/libs/guards/src/guards/{cap,device,risk,lock,sign}.guard.ts`；`risk.sensitivity.ts`；`apps/server/libs/auth/src/modules/admission/auth-policy.service.ts:986`                                                                                              | IP → Security → Device → Risk → CAP → JWT → Realm → Risk → CAP → MFA → Sign → Lock → Throttler → Authorization；`/security/sign/*` 在风险敏感度表 fail-close；CAP 由 Risk 推荐触发（不直接阻塞）；风控 / CAP 只做升级挑战                                                                                                                                                                                                        |
| 客户端重放预算               | `packages/business/request/src/runtime.ts`（`replayResult` / `sign` 分支）                                                                                                                                                                                              | 40112 / 40113 最多重放一次；40011 / 40012 由 request 层预算；40122 保留会话；`signRetryExhausted` 端语义不同                                                                                                                                                                                                                                                                                                                     |
| 字段级信封                   | `apps/admin/src/utils/http/interceptors/request/crypto.ts`、`.../response/crypto.ts`；`apps/server/libs/guards/src/interceptors/response/encrypt.interceptor.ts`                                                                                                        | 仅少量字段（锁屏口令、`aes-key`、`/auth/keys`、`/shared/ali/sts`）；**不是全量加密**，也不等于响应签名；Round6 `r1b-r4` 已加强锁屏严格信封；native 已具备 v1 信封解码能力（`/aes-key` 必用），但字段加密 transforms 当前 API 未打标使用（未验证）                                                                                                                                                                                |
| SDK / 构建                   | `packages/platform-any/sdk/sign/`；`packages/platform-any/sdk/sign/scripts/verify-bundle.ts`                                                                                                                                                                            | 四端共用签名内核；tsdown ESM/CJS/IIFE + javascript-obfuscator + verify-bundle；**混淆只提高逆向成本，不是安全边界**                                                                                                                                                                                                                                                                                                              |
| 测试                         | `apps/server/libs/guards/src/guards/__tests__/sign.guard.spec.ts`、`apps/server/apps/api/test/api/security/sign-guard.api-spec.ts`、`.../sign-initial-pop.api-spec.ts`、`.../mobile-app-sign.api-spec.ts`、`packages/platform-any/sdk/sign/src/*.test.ts`               | 现有单测 / API spec 覆盖 v1、PoP 与四端 browser-only（Round6 最终：server 3659 passed / 6 skipped；miniapp 66 files / 665 tests；mobile 44 files / 447 tests）；v2 尚无任何实现或测试                                                                                                                                                                                                                                            |

### 1.2 审计已确认的 P2/P3 与未做（不写成已修）

- **sign P2-5 body 扁平碰撞**（`sdk-audit-round5.md` §1）：`{"a.b":1}` 与 `{"a":{"b":1}}`、`a[0]` 与数组、`__proto__` 等
  可能落到同一扁平串；当前「只记录，不改 wire」。这既是完整性歧义，也是 v2 必须用 raw body hash 解决的根因。
- **P3-1 / P3-2**：浏览器分支先记 nonce 后验签、`Math.random` nonce 回退（见 `packages/platform-any/sdk/sign/src/nonce.ts:25-28,47-50`）；
  `DEFAULT_BROWSER_SIGN_HKDF_INFO` 与 server 常量各写一份，未共享同源。
- **R2 残余（PoP-A 边界）**：拿到设备签名 cookie 的一方仍可用自己的 keypair 完成 PoP 并 `force` 覆盖（R2 报告 §2.4）；
  旧钥 proof / 设备绑定是 B 类，未做；force 覆盖后旧 `aesKey/ticket` 立即失效，但攻击者可再取新 `aesKey`。
- **R3 / R4（Round6 更新）**：native 已不再用 `signKey`；miniapp 用纯 JS `node-rsa` 生成设备 RSA、私钥用 storage-sdk v2 AES-GCM+AAD 包裹（同沙箱，非 OS Keystore）、`sessionKey` 随 ACCESS 记录加密落盘；
  mobile 用 WebCrypto 生成 RSA、私钥存 Keystore AES 包裹槽（运行时重新导入为 non-extractable 句柄；**真 Keystore RSA 未做**）、`sessionKey` 在安全存储；两者字段加密 transforms 能力就绪但当前未使用。
  R4 的 app realm shared 权限已于 Round6 落地（默认不授予）；加密响应仍主要是 Web / Desktop 消费（native 有设备 RSA 后具备解码能力，但未接）。
- **无版本协商 / 无 epoch 分域 / 无响应签名 / 无正式设备证明**：四端 `X-Sign` 都是裸 64 hex（旧 native `v1.<kid>.<hmac>` 已退役），没有浏览器版本头；
  无 server-issued challenge 用于普通请求；响应完整性靠 TLS；没有 Play Integrity / App Attest / 第三方风控集成。
- **敏感操作是 15 分钟设备级授权、可重放**（`request-security.md` §5.5：`sensitive_op:<userId>:<deviceId>:<level>`，验证后重放原请求）：
  没有「一次一证」的动作 / 资源 / body 绑定；本轮调研把它列为最明确的真实边界缺口（G5）。v2 高风险 ticket 要替代这条旧语义。
- **native browser-only 已合并（Round6）**：server `674037e5`（merge `ea4ae5dd`）+ miniapp `544fd985` + mobile `52d2c34f`；native 登录后设备 RSA + PoP + `/aes-key` +
  browser-style HMAC；旧 `v1.<kid>.<hmac>` / `X-Sign-Key-Id` / `X-Sign-Mode` 统一 40112，`/sign/miniapp/key` 恒 40122；`@NativePreAuth` 仅保留给登录 / refresh 等 pre-auth；
  `feat/native-browser-sign6` 不再是待合并项。**R2-B 旧钥 proof / 设备绑定仍未做**；真机 / 旧端升级 / 旧 APK 升级 E2E 仍未完成（客户端报告未做真实 DevTools / AVD 全链）。

### 1.3 威胁模型：v1 挡什么、不挡什么

| 威胁                                       | v1 现状                                                                                 | 说明                                                                                                                    |
| ------------------------------------------ | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| 无密钥伪造请求 / 改 method/path/query/body | 基本挡（TLS 内 HMAC；双因子还绑会话根）                                                 | 密钥 / 会话材料泄露则失效；body 扁平碰撞是边界缺口                                                                      |
| 捕获请求重放                               | 普通请求：nonce + 660s TTL；**敏感操作：15 分钟设备级授权可重放原请求 / 换 body**       | `SIGN_TICKET` 可重放但不是请求凭证；敏感授权不是一次性；跨设备 / 换 body 无绑定                                         |
| 跨会话冒用 / 旧会话继续用                  | 双因子绑定 `sessionKey`；会话撤销后 `deriveApiSignKey` 失败直接 40112                   | 仅持 `aesKey` 伪造不了双因子；已登录请求不降级单因子（P0-2 已修）                                                       |
| 设备公钥被匿名覆盖 / 拿 aesKey             | Round6 PoP-A 防「注册自己解不开的公钥」；`device/initial` 不再给 header 复用者签 cookie | **不防**持签名 cookie + 自有 keypair 的 force 覆盖（B 类）                                                              |
| XSS / 同源脚本 / 本机恶意程序              | 不挡                                                                                    | 可读内存/`sessionKey`/AT，可调用 CryptoKey；non-extractable 只降低离线导出面                                            |
| 响应被篡改 / 跨请求替换                    | **不挡（无响应签名）**                                                                  | TLS 终结代理、被攻陷的中间层可改响应；字段解密只保护个别字段                                                            |
| 自动化 / 撞库 / 爬虫                       | CAP + Risk + Device + IP 限流 + 签名提高门槛                                            | 签名本身不判断「人 / 机器人」；有合法会话的自动化仍能通过；Rate/Risk 是主边界                                           |
| 定向逆向 / 白盒                            | 不挡；混淆只是成本                                                                      | 前端密钥对同源脚本可见；没有 1:1 复刻 TikTok 的必要，也做不到「绝对防逆向」                                             |
| 服务端 / Redis / 数据库被攻陷              | 不在本方案边界                                                                          | 签名 / 响应签名不解决 E2E；服务端不持有客户端 `exportKey`（旧 `sessionDataKey` 已移除），v2 不改变这一点；真 E2E 另立线 |

## 2. 候选优化矩阵

评分口径：收益按「对请求完整性 / 重放 / 会话绑定 / 反自动化 / 响应可信 / 逆向成本」的相对提升；
工期为粗估（含实现 + 单测，不含跨端真机）；S ≈ 0.5–2 人日、M ≈ 2–5 人日、L ≈ 5–15 人日。

| #   | 候选                                                                                                    | 安全收益                                       | 逆向成本                 | 工期     | 维护 / 用户影响                             | 依赖                                                                     | 优先级 / 结论                                         |
| --- | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | ------------------------ | -------- | ------------------------------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------- |
| 1   | **Canonical v2 + raw body hash**（弃扁平化，修 P2-5；含 content-type；去 UA）                           | 高（确定性、消除碰撞类）                       | 低                       | S–M      | 低；v1 双读                                 | 版本头、raw body 捕获                                                    | **P0，首选**                                          |
| 2   | **显式 `X-Sign-Version` + 双读 + 指标 + 无静默降级**                                                    | 中（迁移安全、可观测）                         | 低                       | S        | 低                                          | contract header / CORS                                                   | **P0**                                                |
| 3   | **per-epoch / per-purpose HKDF + `kid`**                                                                | 中（密钥分域、缩短单钥寿命）                   | 低                       | S–M      | 低；无 DB 迁移（按 timestamp 时间片）       | 现有 `sessionKey`/`aesKey`                                               | **P0**                                                |
| 4   | **高风险操作一次性 ticket + CAP / Risk 绑定**（route+bodyHash、60s、GETDEL；签发以 CAP/step-up 为前提） | 高（服务端挑战、防跨请求替换、挑战与动作绑定） | 低–中                    | M        | 仅高风险操作 +1 RTT；重试语义需定义         | 新端点 / 缓存 / 路由 metadata / 现有 CAP、Risk、step-up                  | **P0（高风险路由）**                                  |
| 5   | **成功 JSON 响应签名**（绑定请求 nonce）                                                                | 高（响应完整性 / 抗中间层篡改）                | 中                       | M        | 中；CORS expose、客户端验签、流式除外       | `kResp`、响应拦截器、request 层                                          | **P0（成功 JSON；错误壳 P1）**                        |
| 6   | **v2 nonce 命名空间 + 缩小时间窗（past 120s / future 60s）+ serverTime**                                | 中（减小重放窗口、隔离 v1/v2）                 | 低                       | S        | 中（时钟偏移；需 40113 重同步）             | 服务端时间源 / 重试预算                                                  | **P0**                                                |
| 7   | **R2 残余：旧钥 proof / 已认证会话 + AT 绑定换钥**                                                      | 高（关 cookie 被窃后的换钥面）                 | 中                       | M        | 中（丢 IDB / 过期无法自助换钥，需恢复路径） | 需用户拍板；R2 报告 §5.2                                                 | **P1（拍板后）**                                      |
| 8   | **PoP challenge 限流 + 签名失败指标 / 审计**                                                            | 中（防刷 challenge、灰度可观测）               | 低                       | S        | 低                                          | 现有 cache / logger                                                      | **P0（与 2/3 同步）**                                 |
| 9   | **设备 key 绑定**（`kid`/设备公钥指纹进会话记录或 canonical）                                           | 中（请求绑定当前设备 key）                     | 低                       | S–M      | 低                                          | 现有 `SECURITY:RSA:PUB_KEY`                                              | **P1**                                                |
| 10  | **批量一次性 ticket（全部请求预取 N 张）**                                                              | 中（服务端挑战，边际收益低于 4）               | 低–中                    | M        | 中（补票 / 重试 / 并发池；每 N 请求 1 RTT） | ticket 服务                                                              | **P1 可选，不进 80% 首版**                            |
| 11  | **独立 first-party riskRef / step-up 状态绑定**（超出 ticket 共同绑定）                                 | 中（跨路由复用风险判定 / 精细等级）            | 中                       | M        | 低–中                                       | 会话记录 / policy；无第三方                                              | **P1**（80% 先做 ticket 绑定）                        |
| 12  | **全部 JSON 响应（含错误壳）签名**                                                                      | 中（防伪造错误诱导重试 / 登出）                | 中                       | M        | 中                                          | 响应签名扩展                                                             | **P1**                                                |
| 13  | **native browser-only + 退役 signKey（Round6 已落地）**                                                 | 高（统一通道、消除 native 交付差异）           | 中                       | M–L      | 高（旧端强制升级）                          | Round6 已合入（`ea4ae5dd` / `674037e5` 等）；旧 APK / 小程序升级仍在观察 | **已落地（Round6）；v2 接 native 为 P1**              |
| 14  | **SignGuard 拆分 / 纯验证器 + 版本 dispatch**                                                           | 中（可测试性 / 维护）                          | —                        | M        | 低                                          | F-09；与 v2 同批                                                         | **P1**                                                |
| 15  | **Play Integrity / App Attest / DeviceCheck**                                                           | 高（平台证明设备 / App 完整性）                | 高                       | M–L      | 高（外部账号、构建、真机、隐私 / 合规）     | Google / Apple；Android / iOS 真机                                       | **P2 可选，需拍板**                                   |
| 16  | **第三方 WAF / Bot Management / CAPTCHA / 风控**                                                        | 高（边缘 bot 检测 + 运营规则）                 | 高（黑盒服务）           | L + 预算 | 中–高（成本、数据出境 / 合规、供应商锁定）  | Cloudflare / Akamai / DataDome / HUMAN / Kasada、Turnstile / hCaptcha 等 | **P2 可选，需预算 / 合规**                            |
| 17  | **WASM / native signer / 混淆 / 反 tamper**                                                             | 低–中（只提逆向成本）                          | 中–高                    | M–L      | 中（构建、性能、兼容、持续对抗）            | WASM 工具链 / 原生桥                                                     | **P2，默认不做；不做白盒 / VM 复刻**                  |
| 18  | **非对称会话密钥 / DPoP / RFC 9421 / mTLS**                                                             | 高（标准、密钥不出 TEE / 不共享）              | 高（实现 / 轮换 / 多端） | L        | 高；设备 / 会话公钥登记、吊销               | WebCrypto / native / 标准库                                              | **路线 B / P2 备选**（见 §4.3）                       |
| 19  | **全量请求 / 响应载荷加密（TTEncrypt 类）**                                                             | 中（TLS 之外机密性）                           | 中                       | L        | 高（性能、调试、兼容、KMS）                 | 额外密钥体系                                                             | **不做（本轮）**；字段信封已覆盖少数敏感字段          |
| 20  | **浏览器指纹 / 行为埋点作为身份**                                                                       | 低（可伪造、会漂移）                           | —                        | M        | 高（隐私 / 合规）                           | 第三方指纹 / 自研                                                        | **不采纳为身份**；只作风控信号，且需隐私评审          |
| 21  | **1:1 复刻 TikTok 多签名 / 白盒 / 自定义 VM**                                                           | 低–中（高维护、仍可逆）                        | 高                       | L+       | 极高；算法频繁变更、跨端困难                | 逆向 / 混淆 / 海量测试                                                   | **明确不做**（不抄不可持续方案）                      |
| 22  | **端点保护清单 / sign tier**（低风险读=仅签名；高风险写=+ticket+step-up+响应签）                        | 中（把强度用在刀口、减少漏保护）               | 低                       | S–M      | 低–中；需评审 / 维护清单                    | 路由 metadata / 现有 AuthPolicy / 端点清单                               | **P0（随 4/5 一起）**                                 |
| 23  | **影子对拍 / 协议版本注册表 / 漂移告警**（v1/v2、按版本 / 端 / 端点 40112）                             | 中（可运营性、升级不靠猜）                     | 低                       | S–M      | 低；观测不得拖慢主路径                      | 现有日志 / metrics / Policy Center                                       | **P0 起指标；影子对拍 P1**                            |
| 24  | **WebAuthn / passkey step-up 用于高风险操作**                                                           | 高（用户在场、抗钓鱼、抗远程会话盗用）         | 中                       | S–M      | 低–中；兼容 / 恢复路径                      | 现有 WebAuthn MFA 设施（可复用）                                         | **P1（可与 ticket 合流）**                            |
| 25  | **请求序列 / 业务幂等键 / 会话异常信号**                                                                | 中（批量脚本 / 乱序 / 并发信号、幂等）         | 低                       | S–M      | 低–中；多标签 / 重试容错                    | Risk / 业务幂等                                                          | **P1，仅信号不做硬拒**                                |
| 26  | **服务端密钥 KMS / HSM**（若未来引入 master / epoch key）                                               | 中（密钥托管 / 审计 / 轮换）                   | 低                       | M        | 中；云依赖                                  | KMS / Vault                                                              | **P2 / 条件触发**（当前 epoch 派生不新增 master key） |

### 2.1 投入小、收益高的 8 项（建议先做）

1. **一次性高风险操作 ticket + CAP / Risk 绑定**（#4）：把当前「长期 `SIGN_TICKET` cookie」与「一次性授权」分开；先覆盖改密 / 换钥 / 敏感管理写等；
   ticket 绑定 `sid + deviceId + method + path + bodyHash + exp`，`GETDEL` 原子消费，60s TTL；签发以当前请求已通过 CAP / step-up（按路由要求）为前提，
   把「通过一次挑战」与「这次动作」绑定，而不是让 CAP / risk 结论与签名各自独立。
2. **canonical v2 + raw body hash**（#1）：不再对 body 做扁平化，直接对原始字节 SHA-256（并纳入 content-type）；一次性消灭 P2-5 全部碰撞面，
   并去掉 UA（UA 不是安全边界，且 native 固定 UA / 浏览器实际 UA 容易漂移）。
3. **版本头 + 双读 + 端点保护清单 + 无静默降级**（#2 / #22）：`X-Sign-Version` 显式选择 verifier；新旧并存；v2 失败不自动回落 v1；
   用端点保护清单声明「低风险读只签名 / 高风险写加 ticket、step-up、响应签」，按版本 / 端 / 失败原因打点，作为灰度与回滚依据。
4. **epoch / purpose HKDF 分域 + `kid`**（#3）：请求密钥、响应密钥、ticket 密钥分别派生；`kid` 由时间片 epoch 决定；
   单钥泄露影响面变小，且请求 / 响应签名不能互相冒用。
5. **成功 JSON 响应签名**（#5）：先覆盖成功响应（含 `code`），绑定请求 nonce；客户端在业务消费 / 字段解密前验签；
   缺签名 / 验签失败 fail-closed；SSE / 文件 / CAP 协议响应除外。
6. **v2 nonce 独立命名空间 + 缩短时间窗**（#6）：`SECURITY:SIGN:V2:NONCE:<kid>:<nonce>`，TTL 随窗口；past 120s / future 60s，
   以服务端时间校准 + 40113 重同步兜底；v1 维持 ±5 分钟 / 660s。
7. **R2 残余（B 类）**（#7）：force 覆盖必须证明旧私钥，或由已认证会话（AT + device）发起；先拍板，再评估「旧钥丢失」恢复路径。
8. **可观测与维护性**（#8 / #14 / #23）：PoP challenge 限流、失败原因结构化（不记 raw / 签名 / 密钥）、协议版本注册表 /
   影子对拍 / 漂移告警、SignGuard 抽出纯验证层；让 v2 的灰度 / 回滚有数据可依。

**P1 加分项（成本低、收益真实）**：WebAuthn / passkey step-up 用于高风险操作（#24，可复用现有 MFA 设施，与 ticket 合流）；
请求序列 / 业务幂等键作为风控信号（#25，不做硬拒）。

### 2.2 明确不做 / 暂不做

- 不 1:1 复刻 TikTok / 抖音的多签名、白盒、自定义 VM；不把「逆向难度」当安全保证。
- 不把浏览器指纹 / 行为埋点当设备身份；最多作风控信号（且需隐私评审）。
- 本轮不做全量载荷加密、不做真 E2E 密钥（客户端 `exportKey` 服务端不可见但不等于 E2E；本轮不消费 `exportKey`，另立线）。
- 不在 80% 首版上第三方 WAF / 设备证明 / WASM signer；它们是 P2 可选项（需预算 / 合规 / 真机验证）。
- native browser-only 已在 Round6 落地（miniapp 纯 JS `node-rsa` + AES-GCM 包裹；mobile WebCrypto + Keystore 包裹）；不再回退 `signKey`，也不为「四端一致」再叠白盒 / 设备证明。

## 3. Sign v2 · 80% 简化目标架构

> 这里的 **80%** 指「用约 20–30% 的复杂度拿到大部分可落地收益」：协议确定性、密钥分域、服务端一次性挑战、
> 响应完整性、可灰度 / 可回滚 —— 不是 80% 的 TikTok 复杂度，也不是「80% 防住国家级攻击」。

### 3.1 目标与非目标

**目标（80% 内）**

- 已认证请求的请求完整性、重放与跨会话绑定更清晰；body 不再有扁平碰撞歧义。
- 服务端对高风险操作发一次性 challenge；客户端无法离线预造。
- 响应完整性可验证（成功 JSON）；捕获响应不能用于另一个请求。
- 密钥按用途 / 时间片分域；版本可灰度、可回滚、可观测。
- 为后续设备证明 / 第三方 WAF 留出端口，而不把它们写进协议核心。

**非目标（80% 外）**

- 不承诺防 XSS / 同源脚本 / root / 越狱 / 本机恶意程序；不承诺防住持有合法会话的自动化。
- 不做「绝对防逆向」或 1:1 白盒；不把客户端指纹当身份。
- 不默认上第三方 WAF、Play Integrity / App Attest；不做全量载荷加密 / 真 E2E。
- 首版 v2 **只覆盖已认证请求**；pre-auth（登录 / OTP / OPAQUE / CAP / 设备注册）继续 v1 + 现有 CAP / Risk / Device / PoP；
  P1 再评估匿名 v2（单因子 HKDF 分域）。

### 3.2 总览

```mermaid
sequenceDiagram
    participant C as 客户端（sign-sdk）
    participant S as 服务端（SignGuard v2）
    C->>C: sessionKey → sessionRoot；aesKey（已握手）
    C->>S: 登录（已有；返回 sessionKey；exportKey 由客户端本地获得）
    S-->>C: 已有 session；后续请求走 v2
    C->>C: epoch = floor(timestamp / 12h)；kid = e<epoch>
    C->>C: kReq = HKDF(sessionRoot, salt=aesKey, info=req:epoch)
    alt 高风险操作
        C->>S: POST /security/sign/ticket {method,path,bodySha256}
        S-->>C: {ticketId, expiresAt}（GETDEL 一次性，60s）
    end
    C->>S: 请求（X-Sign-Version: 2, X-Sign: v2.<kid>.<hmac>, X-Timestamp, X-Nonce, 可选 X-Sign-Ticket）
    S->>S: 版本分派 → 验时间窗 → 校验 kid/epoch → 重建 canonical v2（raw body hash）→ 验 HMAC
    S->>S: 一次性消费 ticket（若该路由要求）→ 消费 nonce → 继续业务 / 权限等
    S->>S: 响应前：kResp = HKDF(..., info=resp:epoch)；签 requestNonce + status + bodyHash
    S-->>C: 响应 + X-Response-Sign: v2.<kid>.<hmac>
    C->>C: 校验响应签名（缺失 / 不符 → fail-closed），再解密 / 消费业务数据
```

### 3.3 七项机制

#### 3.3.1 Canonical v2 + raw body hash（修 P2-5；去 UA）

v2 原文不再使用 `|` 分隔与扁平 body，而是**带字节长度前缀的字段序列**，字段值可含任意字节（长度明确、无可解析歧义）：

```text
v2\n
<len>:<METHOD>\n
<len>:<path>\n
<len>:<query>\n
<len>:<content-type>\n
<len>:<bodySha256Hex>\n
<len>:<timestamp ms>\n
<len>:<nonce>\n
<len>:<keyId>\n
<len>:<ticketId>\n
```

- `len` = 该字段 UTF-8 字节数（十进制）；`path` 为剥离 `/{prefix}/v{version}` 后的业务路径；`query` 为原样 query（无则空串）；
  `content-type` 为小写媒体类型（去掉 `; charset=…` 等参数；无 body 为空串）；`bodySha256Hex` = **实际发出的请求体原始字节**的 SHA-256 hex（无 body 时对空字节串取 hash）；
  `ticketId` 无则空串。文本字段不含裸换行（method/path/query 由 HTTP 约束；nonce/kid 为 `[A-Za-z0-9_-]`）。
- **raw body 捕获**：服务端在 JSON body parser 的 `verify` 钩子保存原始 buffer；v2 只对 `application/json` 与空 body 生效，
  `multipart/form-data` / `application/x-www-form-urlencoded` / 二进制继续 v1。若拿不到 raw body，v2 请求按 40112 拒绝（不降级 v1）。
- 去 UA：v2 不把 `User-Agent` 放进签名原文；UA 仍是风控 / 审计信号。通道由 AT `ct`（服务端验签值）决定，不靠 UA / 自报头。
- `deviceId` / `sid` 不写进 canonical：`kReq` 由 `sessionKey` + `aesKey` 派生，会话与设备事实由 AT / 服务端会话记录约束；
  canonical 只放 `kid`（epoch）与 `ticketId`。多 token 链靠服务端事实绑定，不依赖客户端自报字段（`x-client-type` 仍只是声明）。
- 由于不再扁平化，`{"a.b":1}` vs `{"a":{"b":1}}`、数组 vs 字符串 key 等（P2-5）在 v2 下天然不同；
  原始字节不同即 hash 不同，键序 / 空白 / `\u` 转义差异也会体现（这正是「签实际 wire」）。
- v1 的 `buildSignRaw` / `sign-raw.ts` 原样保留（v1 兼容窗口），不再往它上面加特判。

#### 3.3.2 版本协商与双读

- 请求头：`X-Sign-Version: 2`；**缺省 = v1**（旧客户端不发送也能工作）。`X-Sign` 采用信封 **`v2.<kid>.<hmac>`**（`kid = e<epoch>`；
  `hmac` 64 hex；沿用 native v1 `X-Sign: v1.<kid>.<hmac>` 的信封解析思路，用前缀 `v2.` 区分）；`X-Nonce` / `X-Timestamp` 不变。
  v2 **不再发送** `X-Sign-Key-Id`（v1 legacy / native 兼容仍接受）；`X-Sign-Mode` 不再参与选择（旧客户端兼容期继续忽略）。
- 服务端按 `X-Sign-Version` **显式分派**：`1` / 缺省 → 现有 v1 verifier；`2` → v2 verifier；其它值 → 40112（fail-closed）。
  v2 verifier 还要求 `X-Sign` 是合法 `v2.` 信封；**版本头与信封前缀不一致 → 40112**。不做「看前缀猜版本」的启发式；
  旧 native `signKey` 分支已退役（40112）；v2 首版只在已认证浏览器通道（admin-web / admin-desktop）启用，native 四端 v2 接入放 P1（它们现在同一 browser-style 通道）。
- 新请求头（`X-Sign-Version`、`X-Sign-Ticket` 等）必须先进 `packages/platform-any/contract/src/http.ts` 的 `RequestHeaders`（CORS allowHeader 自动派生）；
  响应头 `X-Response-Sign` 需要进 CORS **exposedHeaders**（当前 `apps/server/libs/config/src/modules/middleware.config.ts:80-104`
  只配了 allowHeader），并补 `middleware.config.spec.ts` 断言。
- 服务端 `acceptVersions` / `minVersion` 为发布期配置（先代码常量 / env registry，稳定后再迁 Policy Center / `auth_client_policy`；
  本轮不新增 contract 错误码、不新增 DB 迁移）。**v2 验签失败不得自动回落 v1**；客户端只在构建配置 / 服务端明确下发的
  `supportedVersions` 内选择版本，禁止「v2 失败就改发 v1」的降级重试。
- 兼容窗口：至少跨 2 个发布窗口；服务端先 `accept=[1,2]`，灰度后对部分端 `minVersion=2`，指标确认后再收窄；具体 sunset 见 §6。

#### 3.3.3 per-session / per-epoch HKDF 分域 + `kid`

- `epoch = floor(timestamp / 12h)`（毫秒）；`kid = "e" + epoch`。**不新增会话状态**：时间戳本身已有 ±窗口校验，
  服务端按「请求 timestamp 的 epoch」与「服务器当前 epoch」各算一次，最多接受相邻两个（跨边界 / 时钟偏移），其余 40112。
- 已登录双因子密钥：
  - `kReq = HKDF-SHA256(ikm = SHA256(base64decode(sessionKey)), salt = aesKey, info = "walnut-reqsign-v2:req:" + epoch, 32)`
  - `kResp = HKDF-SHA256(同 ikm/salt, info = "walnut-reqsign-v2:resp:" + epoch, 32)`
  - 客户端从 `sessionKey` 计算 `sessionRoot`；服务端用已存的 `authSessionKeyHash`（`session.service.ts:277-315` 同口径）。
    salt 仍是 `aesKey`（设备因子），**不新增持久密钥**。
- 请求 / 响应 / （未来）ticket 密钥因 info 不同而不可互用；v1 的 `walnut-admin-api-sign-v1` 保持不变；`exportKey`（客户端加密根）不参与派生。
- v2 nonce 缓存键独立：`SECURITY:SIGN:V2:NONCE:<kid>:<nonce>`，TTL = `pastSkew + futureSkew + grace`（建议 120 + 60 + 60 = 240s）；
  v1 继续 `SECURITY:SIGN:NONCE:<nonce>` / 660s。这样 v2 缩短窗口不影响 v1，也避免同 nonce 跨版本 / 跨 epoch 冲突。
- 时间窗建议：v2 **非对称** —— 过去 `pastSkew = 120s`、未来 `futureSkew = 60s`（可配置）；服务端在登录 / `/aes-key` / 可选 context
  响应里给 `serverTime`（或客户端用响应 Date 粗校），40113 时重新校准并只重放一次。**不要**把窗口缩到小于常见移动网络 RTT + 时钟漂移，
  否则 40113 会变成噪声；异步 future-skew 也减少「未来时间戳重放」窗口。
- 匿名 pre-auth 的 v2（P1 再评估）：`kReq = HKDF-SHA256(ikm = SHA256(aesKey), info = "walnut-reqsign-v2:anon:req:" + epoch)`；
  单因子强度不高于 v1，价值主要是确定性 canonical 与响应签名；80% 首版不做。

#### 3.3.4 一次性 ticket / challenge（80%：高风险操作）

- 当前 `SIGN_TICKET` cookie 是**长期设备凭据**：首次自动生成、可重放、与请求内容无关；它不能替代一次性 challenge。
- **CAP / Risk 结果绑定（first-party，80% 内）**：ticket 只在当前请求已通过所需的 CAP / Risk / step-up 后签发；签发时把风险判定摘要
  （如 `riskDecisionId` / step-up 等级）写进 ticket 记录。这样「解一次 CAP / 过一次 step-up」只能用于这一张票 / 这一次动作，
  CAP / risk 结论不再与签名原文各自独立；不需要新增第三方 token。**独立 `X-Risk-Ref`**（跨路由复用同一风险判定）留 P1 再评估。
- **替代「敏感操作 15 分钟设备级授权可重放」**：这是本轮调研认为最明确的真实缺口（G5）。优先落在现有 `@Sensitive` / 40119 流程：
  用户完成 MFA / Passkey / SOTER / attestation（按路由要求）后，服务端签发**一次性 step-up ticket**（绑定 `user/device/sid/action/resourceHash/bodyHash`，
  TTL 30–60s），原请求带 `X-Sign-Ticket`；Guard 原子消费。旧的 `sensitive_op:<userId>:<deviceId>:<level>`（15 分钟、验证后重放原请求）在过渡期保留作回滚 /
  旧端兼容，观察后 deprecate；不能把「15 分钟内同一设备已通过」当无限重放。高敏 ticket 缺失 / 过期 → 优先 `40119`（要求重新 step-up，
  不自动重放，避免重试风暴）；普通 ticket 失败 → 40112 / 40113；**本轮不新增 contract 码**（最终码由 owner 定）。
- v2 新增（规划，未实现）`POST /security/sign/ticket`（要求 AT + 设备；按路由要求已有 CAP / step-up 授权）：
  - 请求 `{ method, path, bodySha256, action? }`；仅允许当前会话 / 设备为「高风险路由」申请（由**端点保护清单 / sign tier**——路由 metadata 或服务端配置——声明）；
  - 服务端生成 `ticketId`（16B base64url），写 `SECURITY:SIGN:V2:TICKET:<ticketId>`：
    `{ userId, sid, deviceId, keyId, action, method, path, resourceHash?, bodySha256, riskDecisionId, stepUpLevel, exp }`，TTL 30–60s（高敏 step-up 30–60s；普通高风险操作 60s 级别），**一次性**；
  - 响应 `{ ticketId, expiresAt }`；客户端把它放进 `X-Sign-Ticket`，并写入 canonical v2 的 `ticketId` 字段；
  - SignGuard 在验签通过后 `GETDEL` 消费（先验签后消费，避免无效请求烧票）；记录缺失 / 过期 / 绑定不符 → 高敏 `40119`、普通 `40112/40113`；
    只接受当前 `userId` / `sid` / `deviceId` / `keyId` 且 `action/method/path/resourceHash/bodySha256` 全匹配的票；并发同票 `Promise.all` 只一路通过。
  - 客户端重试：高敏 ticket 过期 / 缺失 → 提示用户重新 step-up（40119）；普通 ticket 过期 → 重新申请一张并重签，预算仍为一次；**本轮不新增 contract 码**。
- **不做全量每请求 ticket**（每请求多一次 RTT，收益相对 nonce + 时间窗有限）；如后续需要，P1 再做「批量预取 N 张」：
  `POST /security/sign/tickets` 一次领 N 张泛会话票（TTL 120s，按 `sid/deviceId` 绑定），客户端池化；性能与重试复杂度另评估。
- **端点保护清单（sign tier）**：哪些路由要求 ticket / step-up / 响应签名，由服务端清单统一声明（低风险读 = 仅 v2；高风险写 = +ticket + 响应签 + 按需 step-up）；
  清单要代码评审 + 测试钉表（漏加是静默弱保护，多加是摩擦）。参考公开生态的 `protected path` 清单实践，但本仓用**服务端声明 + 测试**而不是客户端自觉。
- `SIGN_TICKET` cookie：v1 保留；v2 不依赖它做会话绑定（`kReq` 已绑 `sessionKey + aesKey`）。等 v1 流量归零后与旧头一起 sunset，
  避免两个「ticket」概念长期并存（文档与日志明确区分 `SIGN_TICKET` 与 `X-Sign-Ticket`）。

#### 3.3.5 响应签名（先成功 JSON）

- 签名输入（`kResp` 如 §3.3.3）：

```text
resp-v2\n
<len>:<requestNonce>\n
<len>:<status>\n
<len>:<bodySha256Hex>\n
```

`status` 为 HTTP 状态码（当前统一壳恒 200，照样签）；`bodySha256Hex` 为**实际写出的响应体原始字节** hash；
`requestNonce` 来自本次请求，天然绑定「这个响应只能配这个请求」。

- 响应头：`X-Response-Sign: v2.<kid>.<hmacHex>`（`hmacHex` = HMAC-SHA256(kResp, 上述原文)）。加 `X-Response-Sign` 进
  `RequestHeaders` 之外的响应头常量 + CORS `exposedHeaders`；不放进请求 allowHeader 也无害（浏览器不发送）。
- 服务端只在 v2 请求的**成功业务 JSON 响应**上签名（`2xx` 且非 `@FreeResponse`；错误壳、SSE、文件下载、OAuth 回调、CAP 协议响应除外）。
  响应体必须只序列化 / 压缩一次；在压缩 / 加密 / 包装之前对未压缩 JSON 字节取 hash（客户端在解压后、字段解密前 / 解析前校验）。
- 客户端在 `@walnut/request` / admin 响应拦截器验签：原始响应文本 → 对比 `X-Response-Sign`；缺失 / 版本不符 / 验签失败 →
  **fail-closed**（typed error，**不**当普通业务错误重试；只有明确配置回滚时关闭）。验签通过后才解密信封 / 解析业务。
- 兼容：服务端对 v2 请求必须带签名（配置关闭时显式 `responseSigning: false`，客户端同步关闭）；v1 请求不签响应；
  第三方 / 非浏览器消费者若不能用 v2 则继续 v1；灰度初期先按**高价值端点白名单**开启（`/security/*`、`/auth/keys`、`/shared/ali/sts`、
  安全设置 / 权限 / 导出等），再扩到全部成功 JSON —— 大厂调研把「全量响应签」列为 P2，本计划只在 80% 内做成功 JSON 的保守版本。
- 边界：只证明「响应体 + 状态 + 请求 nonce」由持有 `kResp` 的服务端产生；不保护响应头其他字段、不防重放同一响应给同一 nonce
  （nonce 一次；重放同一请求本身已被 nonce 挡），不解决服务端被完全攻陷。

#### 3.3.6 risk / device attestation 绑定（80% 先做 first-party 钩子）

- **80% 首版**：不做第三方证明；请求绑定依赖 `kReq`（`sessionKey + aesKey` + epoch）与**高风险操作 ticket**；
  CAP / Risk / Device / Lock / step-up 仍按现有 guard 链运行。ticket 的签发以当前请求通过 CAP / step-up 为前提，
  并把 `riskDecisionId` / step-up 等级写进 ticket 记录（§3.3.4）；**不**把客户端自报的「设备可信」写进签名原文（自报不可信）。
  这等价于把 CAP / Risk 结果绑定进请求（first-party、无第三方、无额外 header），80% 阶段够用。
- **P1 独立 first-party `riskRef`**：若需要跨路由复用同一风险判定（而不只是「这次动作一张票」），再由服务端签发短 TTL（如 5 分钟）的
  `riskRef`，绑定 `sid/deviceId/level`；客户端在需要的高风险请求中带 `X-Risk-Ref` 并写入 canonical；SignGuard 校验绑定与有效期。
  它绑定的是**服务端已做过的判定**，不是新的认证因子；仍不防 XSS / 本机恶意程序。**不是 80% 首版必需**。
- **P2 设备证明（可选）**：
  - Android：Google Play Integrity API（服务端校验 integrity token，绑定 server challenge；标准 / classic 请求需 Play Console / 云项目；
    AVD / 侧载场景需测试响应或不可用）；
  - iOS：Apple App Attest（服务端校验 attestation + assertion；需 entitlements / 真机；模拟器不可用）与 DeviceCheck（位标记）；
  - Web：无通用、可强制、跨浏览器的设备证明；只有 CAP / Turnstile / 第三方 WAF 风险分等信号；
  - 小程序：无 OS 级证明；依赖微信登录态、CAP（`cap-wx`）、Risk / Rate。
  - 证明结果只作为**服务端信任等级**（会话 / 设备状态）决定是否允许高风险操作，不当作身份；不通过时降级为「要求 CAP / step-up / 拒绝高风险」。
- 外部调研与来源见[请求签名与反爬行业调研（2026-12-19）](../industry-research/request-signing-and-anti-abuse-research-2026-12-19.md)；
  不在此重复 vendor 细节。

#### 3.3.7 多版本灰度、回滚与可观测

- **灰度顺序**：内部账号 / admin-web → admin-desktop（同一 admin 产物，共用 `ct` 不同但代码同源）→ miniapp → mobile-app
  （native 已是 browser-style，但 v2 接入需客户端先适配）。每个端先 `accept=[1,2]` 双读，再对该端开 v2 比例（客户端构建标记 / 配置下发），最后 `minVersion=2`。
- **协议版本注册表 + 影子对拍 / 漂移告警**：服务端集中声明 `{v1, v2}` 的验签策略 / 开启状态 / 端点档位；v2 先双读、按版本统计；
  可选影子对拍（对确定性 HMAC，同一请求在 v1 / v2 各算一次，记录一致率与差异，不改变放行结果 / 不放过错签）；
  SDK 版本 × 协议版本 × 端 × 端点出 40112 / 40113 与漂移告警（如某版本 40112 突增、v1 占比不降）。
  **观测分支不得影响主路径延迟、不记录 raw / 签名 / 密钥**。
- **指标**（结构化日志 / metrics，禁止 raw / 签名 / 密钥；只记摘要 / 长度 / 版本 / 原因）：
  请求验签成功数与失败原因（`version`、`ct`、`kid`、`ticket`、`nonce`、`timestamp`）、40112 / 40113 按版本与端、
  ticket 申请 / 消费 / 重放 / 过期、响应签名缺失 / 失败、v1/v2 流量占比、p95 延迟、challenge 限流命中。
- **回滚**：服务端 `acceptVersions` 一键加回 `1`；客户端 feature flag 回 v1；响应签名开关；ticket 路由白名单降级；
  **不需要 DB / contract 迁移**。回滚验收：回滚后客户端不再发 v2 请求，v1 通过率 / 40112 恢复基线，无持续重试风暴。
- **sunset**：v1 流量低于阈值并持续观察后，先停发旧头 / 旧签名字段，再删 v1 解析；客户端停发与服务端删 CORS 分两个发布窗口。
  具体天数 / 阈值由 owner 定（建议至少 2 个发布窗口 + 7 天观察）。

### 3.4 协议示意（非最终实现，字段名待定稿）

```http
POST /w/v1/system/user/me HTTP/1.1
X-Sign-Version: 2
X-Sign: v2.e20452.<64 hex HMAC>
X-Timestamp: 1792720000000
X-Nonce: 0123456789abcdef0123456789abcdef
X-Sign-Ticket: <optional 16B base64url>
X-Response-Sign: v2.e20452.<64 hex HMAC>
```

- 新请求头：`X-Sign-Version`、`X-Sign-Ticket`（`X-Sign` 为既有头，v2 用 `v2.<kid>.<hmac>` 信封）；新响应头：`X-Response-Sign`。
- 是否走 ticket / 响应签名按**路由 / 端策略**；不由客户端单独决定（客户端带 ticket 只对要求的路由生效；响应签名由服务端按 v2 请求开启）。
- 待定：`v2.` 信封与旧 `v1.<kid>.<hmac>` **不共存**（旧 v1 信封已在 Round6 退役为 40112）；v2 只在启用版本使用；v1 旧的 `X-Sign-Key-Id` / `X-Sign-Mode` 仅兼容路径继续接受（native 已不再发送）。

### 3.5 安全边界（不夸大）

- 签名解决的是「这条请求是否持有对应密钥、是否被改动、是否是新鲜的」；不解决「操作者是不是人 / 是否有权限 / 数据是否应返回」。
- 服务端密钥 / Redis 被攻陷、XSS 同源脚本、恶意扩展、被 root 的设备、持有合法会话的自动化，**都在边界外**；v2 只抬高成本、缩小暴露面。
- 响应签名不是 E2E：服务端仍能读取明文；服务端不持有客户端 `exportKey`（旧 `sessionDataKey` 已移除），但也不承诺对服务端保密。
- 一次性 ticket 不是「防重放」的唯一手段（nonce + 时间窗已有）；它的主要收益是服务端发起挑战、内容绑定、短寿命与可审计。
- 设备证明（P2）只对受支持平台 / 正规安装有效；Web / 小程序没有等价能力；不把「证明通过」当作身份或授权。

### 3.6 80% 范围 vs 超出

| 能力                                                 | 80% 首版（P0）      | P1（视拍板）                        | P2 / 超出                                             |
| ---------------------------------------------------- | ------------------- | ----------------------------------- | ----------------------------------------------------- |
| Canonical v2 + raw body hash + 去 UA                 | ✅                  | 匿名 v2 评估                        | —                                                     |
| 版本头 + 双读 + 无静默降级                           | ✅                  | 收窄 `minVersion` / sunset          | —                                                     |
| Epoch / purpose HKDF + kid                           | ✅                  | 设备 key 绑定                       | 非对称会话密钥 / DPoP                                 |
| 高风险操作一次性 ticket（替代敏感 15 分钟重放）      | ✅                  | 批量 ticket                         | —                                                     |
| CAP / Risk 结果绑定（ticket 签发前提 + 记录）        | ✅                  | 独立 `riskRef`                      | —                                                     |
| 响应签名（成功 JSON）                                | ✅                  | 错误壳 / 全部 JSON                  | —                                                     |
| 缩小时间窗（past 120s / future 60s）+ nonce 命名空间 | ✅                  | —                                   | —                                                     |
| 端点保护清单 / sign tier                             | ✅                  | 扩展更多端点 / Policy 化            | —                                                     |
| 灰度 / 回滚 / 指标                                   | ✅                  | 影子对拍 / 漂移告警 / Policy Center | —                                                     |
| R2 残余闭合 / 旧钥 proof                             | ❌                  | ✅（拍板后）                        | —                                                     |
| 独立 first-party riskRef                             | ❌（ticket 内已绑） | ✅                                  | —                                                     |
| WebAuthn / passkey step-up                           | ❌                  | ✅（可复用现有设施）                | —                                                     |
| 请求序列 / 业务幂等键                                | ❌                  | ✅（仅信号，不硬拒）                | —                                                     |
| native browser-only / 退役 signKey                   | ✅（Round6 已落地） | 四端 v2 接入（P1）                  | —                                                     |
| Play Integrity / App Attest                          | ❌                  | 接口预留                            | ✅ 需外部账号 / 真机                                  |
| 第三方 WAF / Bot Mgmt / CAPTCHA                      | ❌                  | —                                   | ✅ 需预算 / 合规                                      |
| WASM / native signer / 白盒                          | ❌                  | —                                   | 评估后可选；不做 1:1 复刻                             |
| 全量载荷加密 / 真 E2E                                | ❌                  | —                                   | 另立线（客户端 `exportKey` 消费等；不按登录方式分叉） |

## 4. 分阶段落地

> 本轮**只交付文档与方案**；下列均未实施。每阶段的估算是粗估，不是承诺；实际排期以 owner 确认与人力为准。

### 4.1 P0 —— 小投入、先止血与可灰度（约 13–20 人日）

| 工作包                      | 内容                                                                                                                                        | 粗估 | 依赖                                  | 验收（摘要）                                                                                                                      |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ---: | ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| A. Canonical v2 / raw body  | SDK v2 raw 构造 + 长度前缀 + content-type + body hash；server raw body 捕获 + 重建；v2 test vectors（含 P2-5 反例）                         |  3–5 | raw body capture；SDK                 | 单测 / 跨端 parity；无 body / JSON / unicode / 空体 / 键序 / 特殊 key；P2-5 向量不同 hash                                         |
| B. 版本与双读               | `X-Sign-Version`、`X-Sign: v2.<kid>.<hmac>` 信封、SignGuard 显式 dispatch、`acceptVersions` / `minVersion`                                  |  1–2 | A；contract header / CORS             | v1 全量回归；v2 通过；版本与信封前缀不一致 / 未知版本 40112；无静默降级；CORS 预检                                                |
| C. 密钥分域 / 时间窗        | epoch / kid；`kReq`/`kResp`；nonce 命名空间与 TTL；时间窗 past 120s / future 60s；serverTime / 40113 重同步                                 |  2–3 | B；现有 sessionKey / aesKey           | 跨 epoch / 错 kid / 跨版本重放；窗口边界；v1 660s 不受影响                                                                        |
| D. 响应签名                 | 服务端成功 JSON 签名（绑定 requestNonce）；admin / request 层验签；CORS expose；fail-closed                                                 |  3–4 | C；响应拦截器                         | 篡改 body / status / nonce / 缺头 / 跨请求重放均拒；SSE / 文件不受影响                                                            |
| E. 高风险 ticket + 风险绑定 | `/security/sign/ticket` + cache GETDEL + 端点保护清单（sign tier）+ CAP/Risk/step-up 绑定 + 敏感 15 分钟重放替代 + SDK 取票重试；30–60s TTL |  3–4 | B/C；guard 顺序；`@Sensitive` / 40119 | 并发同票只过一路；错 route / body / sid / 过期拒；未过 CAP/step-up 不发票；高敏重放旧请求被拒；回滚回 15 分钟语义；重试预算可解释 |
| F. 可观测 / 测试 / 灰度     | 指标 + 40112/40113 分版本 + 版本注册表 / 影子对拍预留；PoP challenge 限流；测试矩阵；灰度 / 回滚脚本                                        |  1–2 | A–E                                   | 看板可看 v1/v2 占比；回滚后 v1 基线恢复；无敏感日志                                                                               |

**P0 出口条件**：v2 单测 + API spec + 至少 admin-web 真实后端 E2E；v1 回归全绿；回滚演练通过；用户拍板项（§7）有结论。

**分期口径与两份调研的对照**：TikTok 调研给「v2 minimal ≈ 1–2 人 2–3 周（含四端）」，大厂调研给「O1–O5 约 8–14 人日、80% = S0+S1+O6+O7 约 3–5 人周」；
本文 P0 把 epoch、响应签名、CAP/Risk 绑定也放进 80% 首版（13–20 人日），因此比「只修 canonical + ticket + 分域」略大。
若希望更小起步：先做 **A + B + C + E**（约 9–14 人日，canonical/版本/时间窗/ticket），D（响应签名）与 F 的灰度观测随后跟上；
**不要**跳过 E 的「敏感操作 15 分钟重放替代」——它是本轮两份调研共同指向的最高 ROI 真实边界缺口。

### 4.2 P1 —— 闭合残余 + 四端 + 设备 / 风险绑定（约 10–18 人日，视范围）

> **Round8 状态（2026-12-20）**：以下 P1 项中已落地 **v1 sunset / SEC-5 / OTP-only 改密 / sign 指标**；设备 key 绑定、`riskRef`、错误壳响应签、批量 ticket、WebAuthn step-up、请求幂等、完整风险阶梯、SignGuard 拆分、R2-B reset UI、旧 APK 重跑等**仍未做**。逐项矩阵见 **§13.1**；不要把本列表读成「已完成」。

- R2 残余：旧钥 proof 或「已认证会话 + AT 绑定」换钥；丢失旧钥 / IDB 清空 / 30 天过期时的恢复路径（强制重新登录 / 新设备身份 / 管理员重置）。
- 设备 key 绑定：`kid` / 设备公钥指纹进会话记录（或 AT 声明），请求绑定当前设备 key；换钥 / 换设备时旧请求自动失效。
- native 四端已在 Round6 走 browser-style；P1 把 v2 接到 miniapp / mobile（客户端适配、旧端升级观察）；`signKey` / `/security/sign/miniapp/key` 已退役（40122），无需再退。
- 独立 first-party `riskRef` / step-up 状态绑定；错误壳响应签名；批量 ticket（如决定要做）；`minVersion=2` 与 v1 sunset。
- **WebAuthn / passkey step-up** 用于高风险操作（可复用现有 WebAuthn MFA 设施；与 ticket / 敏感操作授权合流；浏览器 / 桌面优先，native 用系统 passkey）。
- **请求序列 / 业务幂等键 / 会话异常信号**（多标签 / 重试要容错；只进 Risk 信号，不做硬拒）；请求幂等键用于高风险写。
- **按路由的风险阶梯**（读 / 写 / 登录 OTP / 高敏导出）：把现有 Risk 分 + CAP 与动作联动（MEDIUM→CAP，HIGH/CRITICAL→step-up/拒绝），
  先 `observe` 再 `enforce`，补可解释原因 / 审计；与端点保护清单 / ticket 一致，不把「所有接口都加挑战」。
- 端点保护清单扩展 + 评审 / 测试钉表；**影子对拍 / 漂移告警**、按端 / 版本 / 端点指标；`riskRef` / 批量 ticket 评估。
- SignGuard 拆分（F-09）：纯 canonical / 验证 / ticket / 版本 dispatch 分层，便于测试与增量。
- 验收：四端真实环境 E2E（Web / Desktop / miniapp DevTools / Android AVD），旧端升级矩阵，旧 APK 升级 E2E（若涉及）。

> **长期项与 P1 分开**：per-session 非对称、DPoP、RFC 9421、mTLS、开源自托管反滥用、R1b 权限范围**不归入 P1 必做**；
> 它们按触发条件 / 用户拍板另行立项，见 [P1/P2 与长期路线](./request-signing-p1-p2-longterm-plan.md) 与 [DPoP 计划](./dpop-rfc9449-adoption-plan.md)（Round8 决策：A 暂不立项；B′ 条件触发）。

### 4.3 P2 —— 「复杂版」路线（15–30+ 人日 + 外部依赖）

若用户要把复杂度继续往上做，按**收益 / 成本**排序：

1. **设备证明与信任等级**（Android Play Integrity、iOS App Attest / DeviceCheck）：
   - 前提：真实设备矩阵、Google Play Console / Apple 开发者账号、服务端校验、隐私声明 / 合规；AVD / 模拟器 / 侧载 / Web / 小程序不适用。
   - 设计：登录或高风险操作前用 server challenge 取 token → 服务端校验 → 写会话 / 设备信任等级 → 高风险路由按等级 allow / step-up / deny；
     定期复验；失败不直接封号，降级到 CAP / step-up。
2. **P2 反滥用（用户已明确：不做云端第三方）**：不接 Cloudflare / Akamai / DataDome / HUMAN / Kasada / 云验证码等云端服务；
   改为评估**开源且可自托管**组件（现有自托管 Cap 已在用；Anubis / ALTCHA / mCaptcha / CrowdSec / Coraza / ModSecurity+CRS / BunkerWeb / SafeLine 等）。
   原则：先量滥用 → 用足现有 Cap / Risk / 限流 → 按层只选一个、先 observe → 小流量 enforce，保留回滚与数据主权（关闭 CrowdSec 社区 / Central 上报）；
   **自托管≠零成本**（CPU / 运维 / 误杀 / 合规仍要付）。详见 [P1/P2 与长期路线 §4](./request-signing-p1-p2-longterm-plan.md#self-hosted) 与
   [开源自托管反滥用调研](../industry-research/self-hosted-open-source-anti-abuse-research-2026-12-20.md)。**不是 80% 必选项**；无实际滥用时可延后。
3. **标准化的强绑定路线（路线 B）**：把 HMAC 共享密钥升级为 per-session 非对称密钥 —— WebCrypto 生成不可导出 P-256 / Ed25519
   会话密钥（或设备密钥），每会话登记公钥，请求用私钥签名；标准形态参考 OAuth **DPoP**（RFC 9449）或 **HTTP Message Signatures**
   （RFC 9421）；native 可用 Keystore / TEE 保管。优势：私钥不离开密钥存储、服务端只存公钥、天然抗「共享密钥拖库」；
   代价：密钥生命周期 / 注册 / 轮换 / 吊销 / 多端兼容 / 性能，明显大于 80% 目标；**不建议作为首版**。
   - per-session 非对称（P-256 / Ed25519）：[长期路线 §1](./request-signing-p1-p2-longterm-plan.md#per-session-asym)（P2 / 条件触发；现有设备 RSA 是 RSA-OAEP 密钥，不能用于签名）。
   - **DPoP**：[调研](../industry-research/dpop-rfc9449-research-2026-12-20.md) · [计划](./dpop-rfc9449-adoption-plan.md)（Round8 决策：**A 暂不立项**；B′ refresh-token-only 保留条件触发、不排期；**不替代 X-Sign v2 的 body 覆盖**）。
   - **RFC 9421 + RFC 9530**：[调研](../industry-research/rfc9421-http-message-signatures-research-2026-12-20.md) · [迁移计划](./rfc9421-http-message-signatures-migration-plan.md)（Round8 决策：**A 暂不立项**；Profile 迁移 18–37 人日，保留条件触发、不排期）。
4. **mTLS / 设备证书**：适合内部服务 / server-to-server / 企业内网 / 托管桌面等有 PKI 的场景；浏览器 / 小程序 / 普通移动端不可行或成本过高，**不是四端主路径**；
   与请求签名互补、不替代每请求完整性。详见 [长期路线 §2](./request-signing-p1-p2-longterm-plan.md#mtls)。
5. **WASM / native signer / 白盒**：若目标是「提高逆向成本」，可评估 WASM（Rust / AssemblyScript）或原生桥签名器 + 完整性校验；
   收益有限、持续维护成本高；不承诺防逆向；不 1:1 复刻 TikTok 自定义 VM / 白盒算法。商业加固 / RASP（如 Jscrambler、Guardsquare、AppSealing）
   同属 cost-raising，按逆向 / 合规预算评估，不作为安全边界。
6. **全量载荷加密 / 真 E2E**：若威胁模型包含「服务端不可信」，需另立线：客户端 `exportKey`（OPAQUE 口令派生 / 其他登录本地随机；服务端不可见但 OPAQUE 根可离线字典猜测；本地持久 vault 统一 app 级解锁 / 设备根，不按登录方式分叉）
   / HPKE / KMS 混合信封；与请求签名不是同一问题。服务端不再签发会话加密 key（旧 `sessionDataKey` 已移除），不能把当前 v1 冒充 E2E。
7. **服务端密钥托管（KMS / HSM）**：当前 v2 的 epoch 密钥由 `sessionKey` hash + `aesKey` 派生，**不新增服务端 master key**；
   若未来引入独立 master / epoch key（或 KMS 加密的签名密钥），再评估 AWS / GCP KMS、Vault 等，按密钥 / 请求计费，需云依赖与本地 dev fallback。

### 4.4 工作量与依赖汇总

| 范围                           | 粗估人日 | 主要依赖                                                                      | 备注                                  |
| ------------------------------ | -------: | ----------------------------------------------------------------------------- | ------------------------------------- |
| P0（v2 首版，80% 核心）        |    13–20 | 现有 SDK / server / request / admin；raw body capture；CORS；指标             | 1–2 名全栈约 2–3 周；不含真机与第三方 |
| P1（残余 + 四端 + 风控钩子）   |    10–18 | native 四端 browser-only 已合并；四端真机 / E2E；用户拍板；可能的 policy 配置 | 视旧钥 proof / 批量 ticket 范围浮动   |
| P2（证明 / 第三方 / 复杂路线） |   15–30+ | Play Console / Apple 开发者账号、WAF 订阅、合规评审、真机矩阵                 | 不含预算与采购周期；外部周期可能数周  |

**不做的事也要算成本**：白盒 / 自定义 VM 的长期维护、算法更新与多端同步成本远高于其收益；本方案明确不选。

## 5. 验收、测试与回滚

### 5.1 验收矩阵（实施阶段执行；本轮不执行）

| 类别                 | 用例                                                                                                                                     | 通过标准                                                                                     |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Canonical v2         | 空 body / JSON / unicode / 嵌套 / `{"a.b":1}` vs `{"a":{"b":1}}` / `a[0]` / `__proto__` / query 特殊字符 / content-type 缺省·参数·大小写 | 跨端（Node / WebCrypto / 纯 JS）逐字节一致；P2-5 反例 hash 不同；不依赖 UA                   |
| 版本 / 降级          | v1 无版本头；v2 正确；未知版本；v2 头 + `v1.` 信封 / 裸 hex；v2 失败后客户端不回落                                                       | 未知 / 前缀不一致 40112；v1 回归全绿；无静默降级；`minVersion` 生效                          |
| 时间 / nonce         | 窗内 / 窗外 / 未来时间；同 nonce 并发 `Promise.all`；同 nonce 不同 kid；v1 / v2 隔离                                                     | 仅一路通过；窗口边界准确；40113 仅时间窗；TTL 与版本对应                                     |
| Epoch / 分域         | 跨 epoch / 边界 / 错 kid；req 签成 resp / 反之；`exportKey` 参与派生                                                                     | 错 kid / 跨用途签拒绝；`exportKey` 不影响签名；旧 epoch 在窗口外拒绝                         |
| 一次性 ticket        | 并发同票；过期；错 route / bodyHash / sid / device；重放；未要求 ticket 的路由；未过 CAP/step-up 发票                                    | 仅一路成功；绑定不符 40112/40113；不破坏普通路由；未过挑战不发票；重试预算一次               |
| 敏感操作 15 分钟替代 | 旧 `sensitive_op` 15 分钟授权后重放原请求 / 换 body；带 ticket 的新流程；旧端 / 回滚开关                                                 | 旧语义在开关打开时仍可回滚；新流程重放 / 换 body / 跨资源被拒；高敏缺失 → 40119 重新 step-up |
| 响应签名             | 改 body / status / requestNonce；跨请求替换；缺头；SSE / 文件 / CAP / 错误壳；先高价值端点白名单再扩成功 JSON                            | 成功 JSON 篡改必拒；跨请求必拒；排除项不误伤；客户端 fail-closed                             |
| CORS / 头            | 预检 allow 新请求头；浏览器可读 `X-Response-Sign`；旧头兼容                                                                              | 预检通过；expose 生效；`middleware.config.spec.ts` 更新                                      |
| 真实端               | admin-web / admin-desktop / miniapp / mobile 真环境（native 已 browser-style；v2 接入后）                                                | v2 成功、v1 兼容、40112/40113 不异常；日志无敏感值                                           |
| 性能                 | body hash / HKDF / HMAC / 响应签名；ticket 仅高风险                                                                                      | 相对 v1 p95 增量在可接受范围（建议 < 5ms CPU 级；以实测为准）；高风险 +1 RTT 有预期          |
| 回滚                 | 服务端 `acceptVersions` 加回 1；客户端回 v1；响应签名 / ticket 关；v1 基线恢复                                                           | 回滚后无 v2 请求、v1 通过、无重试风暴、灰度指标回落                                          |
| 已有测试             | 现有 sign.guard / sign-initial-pop / sign-guard API / SDK 单测 / 全仓门禁                                                                | 全绿；不删除旧断言；新增 v2 用例独立                                                         |

### 5.2 回滚与停止条件

- **回滚**：无 DB / contract 破坏性变更；服务端版本开关 + 客户端构建 flag 即可回 v1；响应签名 / ticket 独立开关；
  回滚后 v1 必须仍通过（v1 解析在观察期内不删）。v2 失败重试只重签一次，不自动降级；避免「越回滚越乱」。
- **停止 / 重新评估条件**：
  - v2 40112/40113 比例显著高于 v1 且定位为时钟 / 实现问题；p95 延迟超预算；ticket 重试风暴；
  - 客户端覆盖率长期不足（旧端 / 旧 APK 不升级），导致 v1 无法 sunset；
  - 用户否定旧钥 proof / 设备证明 / 预算，或合规不通过第三方方案；
  - 风险模型显示主要威胁是合法会话自动化 / 业务风控，而不是请求伪造 —— 此时应把预算转向 Risk / 行为 / 风控，而不是继续加签名层。

## 6. 风险、成本与依赖

| 风险                                       | 影响                 | 缓解                                                                                   |
| ------------------------------------------ | -------------------- | -------------------------------------------------------------------------------------- |
| 双读期版本混淆 / 降级攻击                  | 绕过 v2 校验         | 显式版本头、未知版本 fail-closed、无自动降级、v2 失败不回落 v1；指标按版本             |
| 时钟偏移 / 时区 / 移动网络延迟             | 40113 增多           | 保留较宽容窗口（±90–120s）；`serverTime` 辅助；40113 重同步一次；先灰度观察            |
| 响应签名误伤流式 / 压缩 / 代理改写         | 业务失败             | 首版只签成功 JSON；排除 SSE / 文件 / CAP；服务端签最终字节；压测与代理链验证           |
| ticket 重试 / 并发 / 网络丢响应            | 高风险操作失败或重复 | 60s 短 TTL、幂等申请、消费后重试一次、错误码复用 40112/40113；不把 ticket 用于所有请求 |
| 减少 UA / 缩小窗口导致旧客户端不适配       | 客诉 / 401           | 仅 v2 生效；v1 不变；灰度与回滚；文档给出客户端适配清单                                |
| 旧端无法升级（miniapp / APK）              | v1 长期无法 sunset   | 用户拍板强推 / 兼容周期；服务端按端策略；先内部端后外部端                              |
| 旧钥 proof 导致丢钥用户被锁                | 可用性下降           | 提供「已认证会话换钥」「重新登录 / 新设备身份」恢复路径；用户决策                      |
| 第三方 WAF / 证明成本与合规                | 预算 / 法务阻塞      | 先 PoC 小流量；数据最小化；评估数据出境 / PIPL / GDPR；不替代自有防线                  |
| 安全过度承诺 / 错误宣传                    | 预期错位             | 本文与 ADR 明确边界；不写「防逆向 / 绝对安全」；审计 / 测试覆盖说清楚                  |
| 维护复杂度（多版本、多端、ticket、响应签） | 长期债务             | 先 80% 范围；P1/P2 分批；SignGuard 拆分；指标驱动收窄；不引入白盒 / 自研密码           |

**主要依赖**：`@walnut/sign-sdk` / `@walnut/utils` / `@walnut/contract` / `@walnut/request` / admin / server SignGuard 与 auth session；
raw body 捕获中间件；CORS allow/exposed headers；现有 `@walnut/sign-sdk` 构建（tsdown + IIFE + verify）；Redis / metrics；
native 四端 browser-only（Round6 已合并）；四端真机 / 真环境 E2E 工具链；P2 的 Google / Apple / 第三方账号与预算；P1 可能需要的 Policy Center 配置面。

## 7. 必须用户拍板

| #   | 决策                                             | 选项 / 建议                                                                                                                                                                    | 不拍板的后果                                |
| --- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------- |
| 1   | **目标与威胁模型**                               | 80% 简化版（建议）vs 只修 P2-5 / 只做小项 vs 做复杂版（设备证明 + 第三方 WAF）                                                                                                 | 范围与投入无法定                            |
| 2   | **R2 残余 / 旧钥 proof**                         | 仅新钥 PoP（现状）→ 可被 cookie 窃取者覆盖；旧钥 proof 或「已认证会话 + AT 换钥」（建议，需恢复路径）                                                                          | cookie 泄露后换钥面仍在；非阻断但残余       |
| 3   | **旧端升级 / 强制升级窗口**                      | native browser-only 已合入（旧 `X-Sign: v1.*` 已 40112）；是否强制旧 APK / 小程序升级、给多长窗口                                                                              | 旧端仍撞 40112；v2 无法收口四端             |
| 4   | **一次性 ticket 范围**                           | 高风险操作（建议，80% 首版）；全部请求（批量预取，P1）；不做                                                                                                                   | 不拍板只能默认高风险白名单                  |
| 5   | **时间窗 / UA**                                  | v2 past 120s / future 60s + 去掉 UA（建议）；保留 ±5m / UA 兼容                                                                                                                | 40113 与兼容性难平衡                        |
| 6   | **响应签名范围**                                 | 成功 JSON（建议先）；错误壳 / 全部 JSON；仅高价值端点                                                                                                                          | 客户端验签与拦截器范围不明                  |
| 7   | **P2 反滥用：只做开源自托管（不做云端第三方）**  | 用户已明确不做云 WAF / 云 CAP / 云 bot；先量滥用 → 用足 Cap / Risk / 限流 → 按层选一个自托管开源组件（P2）                                                                     | 是否批准 PoC / 运维与误杀成本 / 数据主权    |
| 8   | **Play Integrity / App Attest**                  | 不做（80%）；只做 Android 或 iOS；两端都做（P2）                                                                                                                               | 需要 Google / Apple 账号、真机、隐私声明    |
| 9   | **WASM / native signer / 反 tamper**             | 不做（建议）；仅针对特定端做成本提升（P2）                                                                                                                                     | 可能把预算投向低 ROI 的逆向对抗             |
| 10  | **非对称会话密钥 / DPoP / RFC 9421 / mTLS**      | 不作为首版。per-session 非对称 / mTLS：P2 / 条件触发；**Round8 决策：DPoP 与 RFC 9421 均 A 暂不立项、条件触发**（DPoP B′ RT-only 触发后再评估；RFC 9421 先 R0 profile + 向量） | 复杂度与排期不确定；详见长期路线 / 专项计划 |
| 11  | **错误码 / contract**                            | 本轮不新增；ticket / 响应签名复用 40112/40113 / 40119 或后续新增 401xx                                                                                                         | 客户端重试与可观测语义未定                  |
| 12  | **灰度 / sunset / 指标 owner**                   | 建议 2 个发布窗口 + ≥7 天观察；按端 / 版本指标；谁 on-call                                                                                                                     | 旧版永不退场、双轨长期化                    |
| 13  | **开源自托管反滥用（P2）**                       | 不做（默认）；有真实滥用数据后按层选一个自托管开源组件（Anubis / WAF / CrowdSec / ALTCHA）；不接云第三方                                                                       | 没有 owner / 运维时不应引入新网关           |
| 14  | **R1b 权限：app realm 是否授 STS / vendor keys** | 建议维持默认拒绝；有明确用例再按 F-12 最小化 + 加密响应能力 + 审计开放；旧库需重播 `db:seed:pg`                                                                                | app 默认 40105；有需求时另立单              |

## 8. 与现有文档 / ADR 的关系

- [ADR 0026](../adr/0026-shared-sign-raw-across-frontend-and-backend.md)：v1 原文同源；**v2 是新增 canonical，不改 v1 的共享函数结论**。
- [ADR 0053](../adr/0053-client-sdk-four-packages-and-session-key-policies.md)：四包分层、`sessionKey`（签名根）与 `exportKey`（客户端加密根）用途分离继续有效；
  v2 的 key 派生（`kReq` / `kResp`）复用 `sessionKey` hash + `aesKey`，不新增存储、不消费 `exportKey`。
- [ADR 0054（Accepted）](../adr/0054-request-signing-hardening-v2-and-device-proof.md)：本计划对应的决策记录；Round7 已落地、状态 `Accepted`；Round8 追记见本页 §13。
- [ADR 0045](../adr/0045-internal-typed-policy-center-evolution.md) / [ADR 0047](../adr/0047-auth-multi-instance-readiness-shared-state.md)：v2 的 `acceptVersions` / 时间窗 / ticket 配置先走代码常量 / env，稳定后再评估 Policy Center；nonce / ticket 缓存必须走共享 Redis（多实例）。
- [四端请求签名与字段加密覆盖矩阵](../shared/sign-four-end-coverage.md)、[请求签名 SDK](../shared/sign-sdk.md)、[接口签名安全防护](../shared/sign.md)：v1 / PoP 现状；
  v2 上线后需同步更新「四端覆盖」「ticket / 响应签名 / 版本」段落。
- [设备与请求安全](../backend/permissions/request-security.md) §9、[安全与 guard 链](../backend/modules/security.md)、
  [架构待办](../monorepo/architecture-todo.md)、[四端客户端 JSSDK 路线图](../roadmap/client-sdk.md)：已登记「尚未实施 / 规划中」条目与反向链接。
- 外部依据：[请求签名与反爬行业调研（2026-12-19）](../industry-research/request-signing-and-anti-abuse-research-2026-12-19.md)。
- **Round7 新增**：[四端 SDK 架构与 Sign v2 数据流](./request-signing-architecture.md) ｜ [P1/P2 与长期路线](./request-signing-p1-p2-longterm-plan.md) ｜
  [DPoP 调研](../industry-research/dpop-rfc9449-research-2026-12-20.md) · [DPoP 计划](./dpop-rfc9449-adoption-plan.md) ｜
  [RFC 9421 调研](../industry-research/rfc9421-http-message-signatures-research-2026-12-20.md) · [RFC 9421 迁移计划](./rfc9421-http-message-signatures-migration-plan.md) ｜
  [开源自托管反滥用调研](../industry-research/self-hosted-open-source-anti-abuse-research-2026-12-20.md)

## 9. 本轮交付与未做

**本轮已交付（仅 tracked 文档 + gitignored 报告）**

- 本计划；[行业调研](../industry-research/request-signing-and-anti-abuse-research-2026-12-19.md)；[ADR 0054](../adr/0054-request-signing-hardening-v2-and-device-proof.md)；
- [设备与请求安全](../backend/permissions/request-security.md) §9「尚未实施」、[安全与 guard 链](../backend/modules/security.md)、
  [架构待办](../monorepo/architecture-todo.md)、[四端客户端 JSSDK 路线图](../roadmap/client-sdk.md)、各 index / sidebar 登记；
- 报告：`verification-artifacts/2026-12-19-round6/reports/signing-plan.md`（gitignored）。

**本轮未做（明确）**

- 未改任何业务代码、依赖、contract、错误码、DB / 缓存结构、API 路由；未新增 v2 实现或测试。
- 未改 native browser-only / R2 PoP（其它 Round6 任务已合入，本任务只照录）；未实现旧钥 proof / 设备绑定。
- 未做 Play Integrity / App Attest / 第三方 WAF / WASM signer / DPoP / mTLS；未做真机 / 本轮新建 E2E。
- 现有文档中仍有历史页（如 `shared/sign.md` / `shared/sign-sdk.md` 部分段落）保留当时口径；本计划与 ADR 0054 以当前 main 为准，
  后续文档收口应统一清理（不把历史页当作 v2 现状）。

## 10. 参考与证据

- 外部调研：见[请求签名与反爬行业调研（2026-12-19）](../industry-research/request-signing-and-anti-abuse-research-2026-12-19.md) 的「来源」清单；
  本文不重复引用未核实的 vendor 声明。Round6 的两份原始调研报告（gitignored）：
  `verification-artifacts/2026-12-19-round6/reports/research-tiktok-signing.md`（含 `spleenish/tiktok-api` 真相、同类仓库对比与 80% 阶段建议）、
  `verification-artifacts/2026-12-19-round6/reports/research-bigtech-signing.md`（淘宝 / 京东 / 小红书 / 海外大厂 / 设备证明；含第三方报价与合规边界）。
- 本仓基线：`monorepo/sdk-audit-round5.md`、`shared/sign-four-end-coverage.md`、`backend/permissions/request-security.md`、
  以及 Round6 gitignored 报告 `r2-sign-initial.md`、`session-export-key.md`、`r1b-r4.md`、`realm-shared-review.md`。
- 本仓 v1 / PoP 单测：`apps/server/libs/guards/src/guards/__tests__/sign.guard.spec.ts`、
  `apps/server/apps/api/test/api/security/sign-guard.api-spec.ts`、`apps/server/apps/api/test/api/security/sign-initial-pop.api-spec.ts`。
- 最终主树 `fa6d86a3`（Round6 收口；初始读码基线 `c9bbdb39`，收口时 `314ec391`）；native browser-only 已合并（`ea4ae5dd` / `674037e5` / `544fd985` / `52d2c34f`），`exportKey` 客户端口径已合并（`48e50c47` 等），v2 未实现。

## 11. Round7 追记（2026-12-20，仅文档）

- **基线 / 状态**：Round7 读码 / 写作基线 `main` @ `4143628c`；Round7 P0（Sign v2 / 一次性 ticket / 响应签名 / R2-B）由其它任务在 worktree 实施中，
  **本文完成时尚未合入 main**，最终字段 / 状态 / 读数以 lead 收口后的 main 与 ADR 追记为准（尤其 canonical 是否含 UA、头名 / ticket 端点 / 响应签范围）。
- **新增文档**：[四端 SDK 架构与 Sign v2 数据流](./request-signing-architecture.md)、[P1/P2 与长期路线](./request-signing-p1-p2-longterm-plan.md)、
  [DPoP 调研](../industry-research/dpop-rfc9449-research-2026-12-20.md) · [DPoP 计划](./dpop-rfc9449-adoption-plan.md)、
  [RFC 9421 调研](../industry-research/rfc9421-http-message-signatures-research-2026-12-20.md) · [RFC 9421 迁移计划](./rfc9421-http-message-signatures-migration-plan.md)、
  [开源自托管反滥用调研](../industry-research/self-hosted-open-source-anti-abuse-research-2026-12-20.md)。
- **长期路线结论**：per-session 非对称（P2 / 条件触发，现有设备 RSA 是 RSA-OAEP 密钥不能用于签名）、mTLS（特定场景，不是四端主路径）、
  DPoP（Round8 决策：A 暂不立项；B′ refresh-token-only 条件触发、不排期，AT 仍 Bearer；不替代 X-Sign v2）、
  RFC 9421 + RFC 9530（后续架构升级选项，先 profile + 双读 PoC；不是必选）、P2 只评估开源自托管（不做云端第三方）、
  R1b 权限决定留待用户（本轮不改权限 / seed / DB）。详见长期路线计划。
- **本轮不做**：未改业务代码 / contract / 错误码 / DB / 权限实现；未实施 DPoP / RFC 9421 / per-session 非对称 / mTLS / 新反滥用组件；
  未合并 Round7 P0 代码；未新增媒体文件（媒体链接由 lead / media 任务收口）。
- **门禁 / 报告**：见 `verification-artifacts/2026-12-20-round7/reports/p1p2-docs.md`（gitignored）。

## 12. Round7 落地追记（2026-12-20；已实施 P0 全量 + R2-B）

> **用户拍板**：P0 全量 + R2-B；Round7 代码已合入 main（收口 `b6c56772`）；ADR 0054 → `Accepted`。
> 实现摘要：[Round7 实现摘要](../monorepo/round7-signing-hardening.md)；逐项报告在 gitignored `verification-artifacts/2026-12-20-round7/reports/`。
> 本节逐项记录**落地口径与设计稿的偏差**（与 §1–§11 冲突处以本节为准）。
> **Round8 更新（2026-12-20）**：本节是 Round7 时点记录；其中「默认 `dual` / v1 仍双读 / v1 sunset 未做 / metrics 未做」已变更 —— **默认改 `required`（v1 sunset）、sign / 响应签名指标已接、SEC-5 与 OTP-only 改密见 §13**。

| 设计稿（§3 等）                                                                       | Round7 落地实现                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| canonical **去掉 UA**                                                                 | **保留 UA 绑定**（第 10 字段，`ua`）；`ticketId` 为新增字段。canonical = `v2\n` + `METHOD, path, query, content-type, bodySha256Hex, timestamp, nonce, kid, ticketId, ua`                                                                                                                                                                                                                                                                                                      |
| `POST /security/sign/ticket`（30–60s，CAP / Risk 摘要，`riskDecisionId`）             | **无该端点**。改为 40119 挑战（`challengeId` 120s）→ `POST /security/sensitive/verify`（可用方式 + 凭据）→ 一次性 `st_<exp>_<43 base64url>`（**45s**）→ `X-Sign-Ticket` 重放一次 → Lua 原子 `GET→DEL→SET USED`（300s 墓碑）。绑定 user/device/sid/realm/action(route)/resourceHash/bodyHash/level/operationType；**不绑 CAP / Risk 判定摘要**；无每请求全量 ticket                                                                                                             |
| 旧 15 分钟 `sensitive_op:*` 保留作回滚                                                | **直接下线**（不读不写、遗留键不放行；无回滚开关）；`GET /security/sensitive/check` 恒 `needsVerification: true`                                                                                                                                                                                                                                                                                                                                                               |
| v2 首版只已认证（双因子）；匿名 v2 留 P1                                              | 四端**所有签名请求发 v2**，并实现**匿名单因子** `anon:req:<epoch>`（`ikm=SHA256(aesKey)`，salt `aesKey`）；响应签名仍只对 dual-factor                                                                                                                                                                                                                                                                                                                                          |
| 响应签名：`requestNonce + status + bodyHash`（先签 `/security/*`，含 sign-free 待定） | raw 具体为 `resp-v2\n<len>:requestNonce\n<len>:status\n<len>:bodySha256Hex\n`（**不含 method / path**）；只签**共享白名单**内 v2 dual-factor 成功 JSON；**不签** sign-free / 匿名 / 错误壳 / 非 2xx / SSE / 文件；`Cache-Control: no-store`；真实 API 5/5                                                                                                                                                                                                                      |
| R2-B：`force` 旧钥 proof；reset 读「本设备已有敏感授权」                              | 旧钥 proof = `previousChallenge` → `previousNonce`（同一 challenge；缺 / 错 / 旧指纹变 → 40099；设备级锁；旧公钥损坏只新钥 PoP）；**reset 不读旧 grant**，只认 **fresh-login（完整登录 + MFA 已验的 ≤5min 会话，refresh 不续期；MFA-pending 不算）** 或 **内联凭据单次验证**（mfa/sms/email）；8/60s → 42900；审计 `sign_key_reset`；miniapp / mobile 尝试自动 reset 最多一次（仅 fresh-login 生效；miniapp 无内联入口；未 E2E 验证）；reset 端点免签 / 不进通用 step-up（F2） |
| 灰度：按端 admin-web → desktop → miniapp / mobile；`acceptVersions` / `minVersion`    | Round7 时点：`SIGN_V2_MODE=off\|observe\|dual(默认)\|required` + `SIGN_V2_REQUIRED_PATHS`（默认高敏清单）+ `SIGN_V2_SHADOW_SAMPLE_RATE`（默认 0）；回滚 `observe` / `off`；**v1 仍双读**（sunset 未做）；metrics / Policy Center 配置面未做。**Round8 已改**：默认 `required`（v1 sunset；`dual` / `observe` / `off` 仅显式回滚）；sign / 响应签名指标已接；Policy Center 配置面仍未做（见 §13）                                                                               |
| 首版只支持 JSON；表单 / 二进制待定                                                    | v2 canonical 只支持 JSON / 空 body；multipart / FormData / 二进制在 prepare 阶段明确拒绝；`rawBody: true` 捕获实际字节                                                                                                                                                                                                                                                                                                                                                         |

**落地新增 / 未做**：

- **新增**：`X-Sign-Version` / `X-Sign-Ticket` 头；`@walnut/contract/response-sign` 共享白名单；`@walnut/request` 的 `responseSign` 端口与 wireBody 归一；`@walnut/sign-sdk` v2 信封 / 派生；`@WalnutAdminGuardMFAFree()`（BUG-1）；`getAuthSessionKeyHash` Buffer 回水（BUG-2）。
- **未做（Round7 时点）**：CAP / Risk 摘要绑 ticket；ticket 的 `riskDecisionId` / `riskRef`；响应签名 metrics；错误壳响应签名；sign-free / 匿名响应签名；response raw 的 method/path 绑定；v1 sunset；设备证明（Play Integrity / App Attest / DeviceCheck）；WASM / native signer；P1/P2 全部（per-session 非对称 / DPoP / RFC 9421 / mTLS / 开源自托管 / R1b 权限）。**Round8 已补**：sign / 响应签名指标、默认 `required` 的 v1 sunset 收口（v1 解析保留回滚）；其余仍未做，见 §13。
- **真实回归**（与本计划设计假设不同）：MFA-pending 会话首签被 40115 拦死（→ `@WalnutAdminGuardMFAFree()`）；响应签读取 Redis JSON Buffer 形状失败导致静默跳过（→ `getAuthSessionKeyHash` 回水 + `normalizeSessionKeyHash`）。
- **测试 / E2E / 读数**：见 [Round7 实现摘要](../monorepo/round7-signing-hardening.md) §9–§10；最终 `b6c56772`：Web 回归 54/54 + 新增特性 66/66、Desktop 41/41（以 `e2e-web-desktop.md` 为准）、Mobile run-7（v2 13/13 + 响应签 1）、Miniapp run-4 8/8（v2 10/10）+ ticket run-7 PASS（40119=4、v2 16 signed）；`8e887ca5` 基线 Web 45/45、Desktop 39/39；小程序 48.00s 真实录屏。**最终以 lead `final-round7-summary.md` 为准**。
- **F1 / F2 收口**：① **F1 边界修订** —— `@walnut/request` 的 `response-sign.ts` 直接 import `@walnut/sign-sdk` 纯、无状态 crypto 原语（`base64ToBytes` / `hkdfSha256` / `hmacSha256Bytes` / `sha256Bytes` / `utf8Bytes`），**显式修订 ADR 0052 Decision 2「零 import」**（仅此文件 / 仅纯原语；不 import session / auth / transport / 状态；边界测试守护）；不再写「request 零 import sign-sdk」。② **F2 miniapp reset 死锁修复** —— miniapp `SIGN_FREE_URLS` 加 `SIGN_RESET`；miniapp / mobile reset 端点策略 `{sign:'none', signRetry:'none', stepUpRetry:'none'}`（reset 40119 无 `challengeId`，不进通用 step-up）；40119 只认 fresh-login（≤5min）或显式内联凭据（admin `resetSignKey({method,credential})`；mobile 无 UI 入口；miniapp 无内联入口 / 自动 reset 仅 fresh-login 生效）；旧 `sensitive_op` 不读；**miniapp 自动 reset 未 E2E 验证**（已加 miniapp-business / mobile policy 测试）。③ **SEC-1 / SEC-4 / 白名单**：required-v2 4 条改参数路由 + 路径大小写 / 尾斜杠 / query 归一（`isSignV2RequiredPath` / `normalizeResponseSignPath`；单测 `/AUTH/KEYS`、`/auth/keys/`、参数路由）；reset fresh-login 要求完整登录 + MFA 已验（MFA-pending 不算；controller 传 `mfaVerified/mfaSetup`；sign.service 单测）；响应签 `admin-user-write` / `admin-role-write` 排除 `list|export|import|template`（contract 66 passed）；**v1 扁平 canonical 碰撞仅 v2 修、仍为已知残余**。④ `apps/admin/src/api/security/sign.ts` 已移除 retired `_sensitiveVerifyRetried`；admin dead v1 helpers / miniapp runtime mocks 等 review 项由 lead / test-audit 处理（以最终报告为准）。

## 13. Round8 收尾追记（2026-12-20）

> **状态**：Round8 代码 / 文档已提交并推送（PR #41 `feat/round8-signing-closure`）：`5fe6c124` 核心（默认 required / SEC-5 / reauth 等价 / sign 指标）、`776406ca` e2e 客户端 / TOTP、`0cb194f6` deploy post-verify / robots、`5c48d059` docs；**本轮独立 review 后的 reauth 收窄 / deploy / metrics 小修以 lead 最终提交与 PR CI 为准**。基线 `main` @ `3182fc8b`。
> 逐项实现 / 测试 / 残余见 [Round7 实现摘要 §13](../monorepo/round7-signing-hardening.md)；**本节为 Round8 最新口径，与 §12 / 前文冲突处以本节为准**。

### 13.1 本轮已落地

| 项                        | Round8 实际                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| v1 sunset                 | `SIGN_V2_MODE` 默认 `required`（v1 已签名端点 → 40112）；`dual` / `observe` / `off` 仅显式回滚 / 兼容测试；`SIGN_V2_REQUIRED_PATHS` 仅 `dual` 生效；v1 解析保留用于回滚                                                                                                                                                                                                                                                                                                                                                                                                                          |
| SEC-5                     | v1 / v2 nonce 改为**验签通过后** `SET NX EX`（无效签名不写 nonce；并发 / 重放语义不变；v1 越窗 / 缺签名材料按受控 reason 归因，`missing_signing_material` 单列）；`POST /security/sign/challenge` 20 次 / 60s / IP → 42900（`SecuritySignSettingService`）；`initial` / `aes-key` 不挂该桶                                                                                                                                                                                                                                                                                                       |
| OTP-only 改密 reauth 等价 | 仅 `change-password/finish` 声明 `reauthOperation`；**且仅当账号无任何可用 step-up 方式（`getUserAvailableMethods(...).length === 0`，如 OTP-only 无 security 身份）时**，同一请求内有效一次性 reauth ticket 才等价 `X-Sign-Ticket`（只验不消费；controller 唯一消费）。**有 email / phone / TOTP 等可用方式时仍要求 `X-Sign-Ticket`（40119 + challenge），即使带有效 reauth ticket**；其他高敏端点不默认放宽；无效 / 缺失 / 过期 / 跨设备 / 错操作回退原 step-up（无可用方式 → 40000 `noVerifyMethodAvailable`）；审计沿用 `reauth_verify` + `security_policy` + 操作日志（未新增独立等价事件） |
| sign / 响应签名指标       | `walnut_auth_sign_requests_total{version,client_type,result,reason}`（`SignGuard`；`reason` 含 `missing_signing_material`）与 `walnut_auth_sign_responses_total{result}`（响应签拦截器；写出成功后才计 `signed` / `skipped`，写出失败计 `error`）；详见 [审计与指标](../backend/permissions/audit-metrics.md#prometheus-metrics)                                                                                                                                                                                                                                                                 |
| 部署 post-verify / robots | post-verify 先按 referer、再按 UA 字段排除已知爬虫 / 扫描器（**UA 可伪造：仅降噪、不是健康证明**；WhatsApp 内置 WebView 等正常 UA 不豁免）；admin `robots.txt`（`Disallow: /`）+ frontend nginx 精确 location；docs `robots.txt` + sitemap；**500 根因未定位、未重新发版验证**；详见 `deploy/README.md`                                                                                                                                                                                                                                                                                          |
| 测试 / 文档               | API spec / server-e2e / E2E 协议客户端迁 v2；新增 `sign-v2-required` / `sign-challenge-throttle` 并纳入 `test:security`；DPoP / RFC 9421 Round8 决策（A 暂不立项 / 条件触发）写在 [Round7 实现摘要 §13](../monorepo/round7-signing-hardening.md)                                                                                                                                                                                                                                                                                                                                                 |

### 13.2 仍未做

- P1 残余：设备 key 绑定、独立 `riskRef`、错误壳 / 匿名 / sign-free 响应签、response raw method/path 绑定、批量 ticket、WebAuthn step-up、请求幂等 / 序列信号、完整风险阶梯、SignGuard 拆分、响应签名 Policy Center 配置面、R2-B reset UI、旧 APK 最终 HEAD、miniapp 自动 reset E2E。
- P2：per-session 非对称 / DPoP / RFC 9421 / mTLS / 开源自托管 / R1b 权限；DPoP / RFC 9421 **A 暂不立项、条件触发**。

### 13.3 最终读数（lead 2026-12-20 10:15 +08:00）

- `test:security`：**129 files / 1228 passed**；纳入 2 个新 spec（`sign-v2-required` 4 tests、`sign-challenge-throttle` 2 tests）后 script **131 files**，两 spec 单独 **6/6 passed**；CI Auth matrix 为最终 131-file 读数。
- reauth review 收窄后：API 4 文件 **41/41**、`sensitive-step-up` / `sensitive.guard` + drift **3 files / 28 passed**、guards/auth 单测 + 5 drift **39 files / 560 passed**（`logs/reauth-p1-*.log`）；审计未新增独立 reauth-equivalent 事件。
- server-e2e 五模式：默认 **66** / entry **76** / all **72** / default-deny **71** / admin-native **13/13**（均在 `required` 默认代码上；entry / all / default-deny 重建 dist 后复跑）。
- E2E：Playwright smoke **11/11**；`apps/e2e` 单测 **24 files / 316 passed**；协议客户端 v2；**未重跑 risk / journey 全量、未重打旧 APK**。
- `prepush`：**40/40 passed（215.9s）**（`logs/round8-prepush3.log`）；修复新安全 spec 的 `test:security` drift、`sign.guard` 的 `@Optional authMetrics` 登记、格式与 auth manifest。
- docs 门禁：refs 429 / adr 54 / doc-ts 305 / doc-budget / format / build:docs 357 pages 全过；详见 gitignored `verification-artifacts/2026-12-20-round8/reports/final-round8-summary.md`。
- PR #41 首轮 CI 全绿；review 后新增提交的最终 CI 以 lead / PR 为准。
