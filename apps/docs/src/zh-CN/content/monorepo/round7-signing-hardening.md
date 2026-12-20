# Round7 实现摘要：Sign v2 / 一次性 step-up ticket / 响应签名 / R2-B / 退役旧签名

> **定位**：2026-12-20 Round7 的实现级摘要 —— **Sign v2（`X-Sign-Version: 2` + `X-Sign: v2.<kid>.<hmac>`）**、
> **一次性高风险 step-up ticket**（替代 15 分钟设备级授权）、**高价值响应签名 `X-Response-Sign`**、
> **R2-B 旧钥 proof + 丢钥安全重置**、**旧 native `signKey` / 旧拦截器退役**，以及两处真实回归修复（MFA-pending 握手、响应签名 session key hash）。
> **口径**：最终收口 `main` @ **`b90f8a94`**（Round7 代码、安全 review 修复、test-audit 与 docs 全部合入；未 push）；
> 测试读数取自 `main7-test5.log` / `main7-prepush7.log`。E2E 阶段：Web/Desktop 最终运行时 `a573de31`（+ manifest `d151744c`），
> Mobile/Miniapp 在 `b6c56772`；之后仅有测试、文档与 manifest 变更。最终以 `final-round7-summary.md` 为准。
> 逐项证据在 gitignored `verification-artifacts/2026-12-20-round7/reports/`（`sign-v2-core` / `one-time-ticket` /
> `response-signing` / `r2b-old-key-proof` / `retire-legacy` / `e2e-web-desktop` / `e2e-mobile-miniapp` / `media-recording` / `docs-round7-final`）。
> **Round8 追记（2026-12-20）见 §13**：默认 `SIGN_V2_MODE=required`（v1 sunset）、SEC-5 nonce 后置 + challenge 限流、OTP-only 改密 reauth 等价 proof（仅无可用 step-up 方式时）、sign / 响应签名指标；与 §2–§12 的 Round7 口径冲突处以 §13 为准。
> **设计基线**（Round6 调研 / Round7 计划）仍见 [请求签名加固与 Sign v2 简化目标计划](../plans/request-signing-hardening-plan.md)、
> [四端 SDK 架构与 Sign v2 数据流](../plans/request-signing-architecture.md) 与 [ADR 0054](../adr/0054-request-signing-hardening-v2-and-device-proof.md)（**Accepted**）；
> 与设计的偏差（UA 保留、ticket 端点、reset 不再读旧 grant 等）逐项列在 §7。
> **P1/P2 未实施**：per-session 非对称 / DPoP / RFC 9421 / mTLS / 开源自托管 / R1b 权限只有文档，见
> [P1/P2 与长期路线](../plans/request-signing-p1-p2-longterm-plan.md)。

## 1. 一页结论

| 主题              | Round7 最终状态                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | 主要落点                                                                                                                      |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| **Sign v2**       | `X-Sign-Version: 2` + `X-Sign: v2.<kid>.<hmac>`；canonical `v2\n` + 10 个长度前缀字段（含 **UA** 与 `ticketId`）；body = **实际 wire 字节** SHA-256；**保留 UA 绑定**；支持双因子与匿名单因子；`kid=e<epoch>` 12h；时间窗 past 120s / future 60s（越窗 **40113**）；nonce TTL 240s、独立 `:V2:<kid>:` 命名空间                                                                                                                                                                      | `@walnut/utils/sign-raw`、`@walnut/sign-sdk`、`sign.guard.ts`、`libs/security/src/sign/sign-v2.ts`、`libs/cache`、四端 signer |
| **版本 / 灰度**   | `SIGN_V2_MODE=off\|observe\|dual\|required`，**默认 `dual`**（双读 + 高敏清单 required v2）；`SIGN_V2_REQUIRED_PATHS` 可整体覆盖；`SIGN_V2_SHADOW_SAMPLE_RATE` 默认 0；v2 失败不回落 v1                                                                                                                                                                                                                                                                                             | `resolveSignV2Config`、`sign.guard.ts`                                                                                        |
| **一次性 ticket** | 40119 挑战（`challengeId`，120s）→ `POST /security/sensitive/verify` → 一次性 `st_<exp>_<43 base64url>`（45s）→ 目标请求 `X-Sign-Ticket` 重放一次、Lua 原子消费 + 300s 墓碑；绑定 user/device/sid/realm/action/resourceHash/bodyHash/level/operationType；**旧 `sensitive_op:*` 不再读写、遗留键不放行**                                                                                                                                                                            | `sensitive-ticket.ts`、`sensitive-step-up.ts`、`sensitive.service.ts`、`@walnut/request` 的 step-up 端口、四端 step-up UI     |
| **响应签名**      | `X-Response-Sign: v2.<kid>.<hmac>`，raw `resp-v2\n<len>:<requestNonce>\n<len>:<status>\n64:<bodySha256Hex>\n`；kResp `HKDF(…,"walnut-reqsign-v2:resp:<epoch>")`；只签 **v2 dual-factor 成功 JSON** 命中共享 `RESPONSE_SIGN_WHITELIST` 的响应；`Cache-Control: no-store`；CORS expose；客户端 fail-closed `BusinessRequestError(code=40099, kind='response-signature')`（不 refresh / 不清态 / 不重试）                                                                              | `contract/src/response-sign.ts`、`guards/interceptors/response/*`、`@walnut/request/src/response-sign.ts`、四端组合根         |
| **R2-B**          | `force` 换不同公钥要**旧私钥 proof**（`previousChallenge` → `previousNonce`，同一 `challengeId`）；首次 / 同钥 force 不要求；缺 / 错 / 旧指纹变 → 40099；设备级锁串行；旧公钥损坏只新钥 PoP（warn）；`POST /security/sign/reset` 已认证 + 设备绑定 + **fresh-login（完整登录、MFA 已验 的 ≤5min 会话；refresh 不续期；MFA-pending 不算）或内联 `{method,credential}` 单次验证**；限流 8/60s → 42900；成功清 RSA / aesKey / sign ticket、审计 `sign_key_reset`                       | `sign.service.ts`、`sign-pop.ts`、`sign.dto.ts`、admin `sign-recovery.ts`、miniapp / mobile 握手                              |
| **旧签名退役**    | 删除 `MiniAppSignService` / `NativeSignService` / `MiniAppSignModule` / `/security/sign/miniapp/key`（**40400 NOT_FOUND**）/ 微信登录 `signKey*` 字段；删除 admin 旧拦截器、`USE_LEGACY_INTERCEPTORS`、`LEGACY_TERMINAL_AUTH_ERROR_CODES`；删除 miniapp `wechat-sign.ts`、mobile `http/sign.ts` / `SIGN_CREDENTIALS`；旧 API / server-e2e 夹具迁 v2 设备 RSA 握手                                                                                                                   | `retire-legacy.md`；残留 grep 见 §8                                                                                           |
| **真实回归**      | **BUG-1**：MFA-pending 会话握手被 40115 拦死 → `SecuritySignController` / `SecurityRsaController` 加 `@WalnutAdminGuardMFAFree()`；**BUG-2**：响应签名读 Redis JSON 的 `authSessionKeyHash`（`{type:'Buffer',data}`）`instanceof Uint8Array` 失败 → 静默不签 → 客户端 fail-closed；`getAuthSessionKeyHash` 统一回水 Buffer                                                                                                                                                          | `8e887ca5`、`4d2eee99`                                                                                                        |
| **真实 E2E**      | 最终 `b6c56772`：**Web 回归 54/54 + 新增特性 66/66**、**Desktop 41/41**（以 `e2e-web-desktop.md` 更新为准）；**Mobile run-7 PASS**（v2 13/13、`X-Response-Sign` mfa verify 1、40113/40012/40112 自愈、冷启、signout；ticket 合并后无回归）；**Miniapp run-4 8/8**（v2 10/10）+ **ticket 真实 DevTools E2E PASS**（改密 40119→verify TOTP→ticket→重放成功；40119=4；v2 16 signed；审计 challenge_issued→ticket_issued→ticket_consumed）；`8e887ca5` v1 基线 Web 45/45、Desktop 39/39 | `e2e-web-desktop.md`、`e2e-mobile-miniapp.md`                                                                                 |
| **媒体**          | 小程序真实 DevTools 录屏 48.00s（`8e887ca5` 基线）+ 4 张截图，已入 docs；**不是截图合成**；仅 replay 页 / 图库                                                                                                                                                                                                                                                                                                                                                                      | [Round7 流程媒体](./round7-flow-media.md)                                                                                     |
| **长期路线**      | DPoP（首选 **B′ refresh-token-only**；A 不做；不是 OPAQUE 流程）/ RFC 9421（A 保留 v2 借鉴；B profile 18–37 人日）/ RFC 9530 / per-session 非对称 / mTLS / 开源自托管 / R1b 权限 —— **仅文档，未实施**                                                                                                                                                                                                                                                                              | [P1/P2 与长期路线](../plans/request-signing-p1-p2-longterm-plan.md)                                                           |

## 2. Sign v2（`X-Sign-Version: 2`）

### 2.1 wire 与 canonical

```text
X-Sign-Version: 2
X-Sign: v2.<kid>.<hmac64hex>
X-Timestamp: <ms>
X-Nonce: <32 hex>
X-Sign-Ticket: <可选；原值进 canonical ticketId，缺失 = 空串>
```

canonical 唯一实现为 `@walnut/utils/sign-raw#buildSignV2Raw`（SDK 与 server 同源），首行 `v2`，随后 **10 个长度前缀字段**
（`<utf8 字节数>:<原文>`，每行 `\n` 结尾，顺序不可改）：

```text
METHOD, path, query, content-type, bodySha256Hex, timestamp, nonce, kid, ticketId, ua
```

- `path` = 剥离 `/{prefix}/v{version}` 后的业务路径；`query` = 实际 wire query 原文（不重编码）；`content-type` = 小写 media type、去参数，无 body 时空串。
- `bodySha256Hex` = **实际发送 body 字节**的 SHA-256 小写 hex（无 body 为空字节串 hash）；客户端按归一后的 `wireBody` 发送完全相同文本，server 用 Nest `rawBody: true` 在 JSON parser 前捕获的 `req.rawBody` 计算，**不重新 `JSON.stringify`**；因此 `{"a.b":1}` 与 `{"a":{"b":1}}` 不再同 hash（修正 v1 的 `P2-5`）。
- `ticketId` = `X-Sign-Ticket` 原值（供一次性 step-up ticket 与请求绑定；见 §3）。
- `ua` = **保留 UA 绑定**：admin / desktop 用实际请求 UA；miniapp / mobile 固定 `MINIAPP_SIGN_UA='walnut-miniapp'`。这是对 Round6 计划「去掉 UA」的**有意修正**，以实现与 Round7 拍板为准。
- 只支持 JSON / 空 body；`FormData` / URLSearchParams / Blob / 非 JSON Content-Type 在 prepare 阶段明确报错（不静默签空 body）。

### 2.2 密钥派生（HKDF-SHA256，32B）

| 用途                | ikm                                | salt           | info                                 |
| ------------------- | ---------------------------------- | -------------- | ------------------------------------ |
| 已登录双因子 `kReq` | `SHA256(base64decode(sessionKey))` | `UTF8(aesKey)` | `walnut-reqsign-v2:req:<epoch>`      |
| 未登录匿名 `kReq`   | `SHA256(UTF8(aesKey))`             | `UTF8(aesKey)` | `walnut-reqsign-v2:anon:req:<epoch>` |
| 响应 `kResp`        | 同双因子                           | `UTF8(aesKey)` | `walnut-reqsign-v2:resp:<epoch>`     |
| ticket 域（预留）   | 同双因子                           | `UTF8(aesKey)` | `walnut-reqsign-v2:ticket:<epoch>`   |

- 四域互不可用；`exportKey`（客户端加密根）不参与、不新增持久密钥 / DB 状态；`kReq` / `kResp` 沿用 `sessionKey` hash + `aesKey`，不产生新会话态。
- 客户端不缓存 key / kid：每次请求按当前 timestamp 现算 epoch / kid。

### 2.3 校验顺序与语义

1. `X-Sign-Version` 分派：未知 / 与信封不一致 / 旧 `X-Sign-Key-Id` / `X-Sign-Mode` 混用 → 40112（不静默降级）。
2. 时间格式；**v2 时间窗 past 120s / future 60s** → 越窗 **40113**（v1 仍 ±5 分钟 / 40112）；`kid = e<epoch>`，12h 切片；白名单 `{epoch(now), epoch(now)-1, epoch(timestamp)}`，更早 / 更晚 → 40112 且不消费 nonce。
3. nonce：32 hex，`SET NX EX` 写入 `SECURITY:SIGN:NONCE:V2:<kid>:<nonce>`，**TTL 240s**（120+60+60 grace）；与 v1 `SECURITY:SIGN:NONCE:<nonce>` 隔离。
4. device / RSA / 签名材料：双因子 → `getAuthSessionKeyHash` → `kReq`；无会话 → 匿名单因子；缺材料 → 40112（绝不回落单因子 / v1）。
5. 常量时间比对；成功后挂 `req.walnutSignV2 = { version: 2, kid, epoch, factor, ticketId, aesKey, sessionKeyHash, nonce }`（响应签名 / ticket / 审计读取；不写日志）。
6. 拒绝日志只打 `reason / version / kid / client / native / endpoint`，无 raw / 签名 / 密钥 / query 原值。

### 2.4 灰度 / 回滚

`app.signV2`（env：`SIGN_V2_MODE` / `SIGN_V2_REQUIRED_PATHS` / `SIGN_V2_SHADOW_SAMPLE_RATE`）：

| env                          | 值                                         | 默认         | 语义                                                                                                                                              |
| ---------------------------- | ------------------------------------------ | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SIGN_V2_MODE`               | `off` \| `observe` \| `dual` \| `required` | **`dual`**   | off = 仅 v1（回滚）；observe = 双读不强制；dual = 双读 + 高敏清单 required v2；required = 所有已签名端点只收 v2；非法值 fail-closed 按 `required` |
| `SIGN_V2_REQUIRED_PATHS`     | 逗号分隔业务路径，`*` 通配                 | 内置高敏清单 | 整体覆盖 required-v2 清单；空串 = 显式空清单                                                                                                      |
| `SIGN_V2_SHADOW_SAMPLE_RATE` | 0..1                                       | `0`          | 影子就绪度采样（v1 成功后按采样记录「切 v2 前置条件是否就绪」，不拦截、不改放行；默认关）                                                         |

默认 required-v2 高敏清单：`/auth/keys`、`/shared/ali/sts`、`/security/sensitive/*`、`/auth/sessions/revoke-all`、`/auth/device/key/rotate`、`/auth/device/key/revoke`、
`/system/user/device/force-quit/*`、`/system/user/device/lock/*`、`/system/user/mfa/totp/unbind`（精确）、`/system/user/mfa/webauthn/unbind/*`、`/system/user/lock/reset/*`（**SEC-1**：改为真实参数路由）。

> **路径归一（SEC-1）**：`isSignV2RequiredPath` 与 Express 同口径 —— 大小写不敏感、忽略尾斜杠、去 query 后再匹配（否则 `/AUTH/KEYS`、`/auth/keys/` 会命中同一 handler 却绕过 required-v2）；`normalizeResponseSignPath` 同步小写 + 尾斜杠；单测覆盖 `/AUTH/KEYS`、`/auth/keys/`、参数路由。**默认 `dual` + 高敏清单强制 v2；其余端点 v1 / v2 短双读；响应签仅 v2 dual-factor**。**v1 扁平 canonical 碰撞仍为已知残余（仅 v2 修 `P2-5`）**。

**上线建议**：先 `dual`（四端全部签名请求已发 v2；旧端 v1 非高敏仍可）→ 观察 40112 / 40113 by version、v1 占比 → 切 `required` → 两个发布窗口 + v1 流量趋零后再评估停 v1 解析（先停客户端、再收 CORS、后删 verifier）。回滚：`observe`（配新端 flag 回 v1）或 `off`；无需 DB / wire 回滚。

### 2.5 四端接入

- 四端**所有签名请求发 v2**（admin / desktop：`admin-browser-sign.ts` + `request.ts`；miniapp：`browser-sign.ts` + `http/business/request.ts`；mobile：`sign-engine.ts` + `mobile-crypto-session.ts`）；sign-free 端点仍不签。
- `@walnut/request`：签名前用 `resolveSignV2WireBody` 归一 `wireBody`（string / null），axios / fetch 同源发送同一文本；`SignerInput.wireBody`；`X-Sign-Ticket` 在 signer 前写入；40112 / 40113 自愈沿用 sign 预算（一次重放；40112 失效材料，40113 仅重签）。
- 登录前也走 v2：**匿名单因子**（`anon:req:<epoch>` HKDF + 独立域）覆盖 admin 登录 / refresh / OPAQUE 等 pre-auth 签名请求；响应签名只对 dual-factor 生效。

### 2.6 边界修订（F1）与 reset 端点策略（F2）

- **F1（架构决策，显式修订 ADR 0052）**：`@walnut/request` 的 `src/response-sign.ts` 直接 import `@walnut/sign-sdk` 的纯、无状态 crypto 原语（`base64ToBytes` / `hkdfSha256` / `hmacSha256Bytes` / `sha256Bytes` / `utf8Bytes`），与 ADR 0052 Decision 2 原「零 import sign-sdk」冲突。用户 / lead 决定：**显式修订**（ADR 0052 Decision 2 追记 + Alternatives + Consequences；request README / architecture 页同步）—— 仅 `response-sign.ts` 可消费 sign-sdk 纯 crypto 原语（不 import session / auth SDK / transport / 状态 / 签名编排），并加边界测试；**不再写「request 零 import sign-sdk」**。`@walnut/request` 仍不 import `@walnut/auth-sdk`，请求签名仍走 `SignerPort`。
- **F2（miniapp R2-B reset 死锁修复）**：`SIGN_RESET` 加入 miniapp `SIGN_FREE_URLS`；miniapp / mobile 的 `POST /security/sign/reset` 端点策略 `{sign:'none', signRetry:'none', stepUpRetry:'none'}`（mobile 另 `notify:'none'`）。原因：reset 的 40119 **没有 `challengeId`**，不能进通用 step-up 页；签名通道此时可能正坏着，必须免签。**reset 40119 只认 fresh-login 或显式内联凭据**：admin recovery 的 `resetSignKey({ method, credential })`；mobile `resetSigningKey` **无 UI 入口**；miniapp **无内联入口 / 自动 reset 仅在 fresh-login（会话 `createdAt` ≤5min）生效**；旧 `sensitive_op` 不读。**miniapp 自动 reset 未做 E2E 验证**（原 fake transport 测试覆盖不到；已加 miniapp-business / mobile policy 测试）。

### 2.7 安全 review 修复（SEC-1 / SEC-4）

- **SEC-1（required-v2 清单 / 路径归一）**：默认 `DEFAULT_SIGN_V2_REQUIRED_PATHS` 的 4 条改真实参数路由（`/system/user/device/force-quit/*`、`/system/user/device/lock/*`、`/system/user/mfa/webauthn/unbind/*`、`/system/user/lock/reset/*`；`/system/user/mfa/totp/unbind` 精确）；`isSignV2RequiredPath` 按 Express 同口径归一（大小写不敏感 / 忽略尾斜杠 / 去 query）再匹配；`normalizeResponseSignPath` 同步小写 + 尾斜杠；单测覆盖 `/AUTH/KEYS`、`/auth/keys/`、参数路由。**默认 `dual` + 高敏清单强制 v2；其余端点 v1/v2 短双读；响应签仅 v2 dual-factor**。**v1 扁平 canonical 碰撞仍为已知残余（仅 v2 修 `P2-5`）**。
- **SEC-4（reset fresh-login 收紧）**：`isFreshLogin` 对 `mfaVerified === false && mfaSetup !== false` 的 **MFA-pending 会话返回 false**（reset 在 MFAFree 控制器，不能只看 `createdAt`）；controller 传 `mfaVerified/mfaSetup`；sign.service 单测。**reset 证明 = 完整登录（含 MFA 已验）的 ≤5min 会话，或显式内联凭据**。
- **响应签白名单收紧**：`admin-user-write` / `admin-role-write` 排除 `list|export|import|template`（POST `/system/user/list`、`/system/role/list`、`/system/user/export` 不再签；E2E 之前观察到多签，已修；contract test 66 passed）。

## 3. 一次性高风险 step-up ticket（替代 15 分钟设备级授权）

**旧 `sensitive_op:<userId>:<deviceId>:<level>` 15 分钟设备级授权已下线**：不再写、不再读、遗留键不放行；`GET /security/sensitive/check` 恒 `needsVerification: true`（仅能力探测）。

1. **40119 挑战**：目标高敏端点无票 / 无效 / 过期 / 重放 / 绑定不符 → 40119。`meta` 含 `needsVerification / level / operationType / availableMethods / preferredMethod`，外加
   **`challengeId`（`sc_` + 22 base64url，120s）/ `challengeExpiresAt` / `reason`**；服务端把本次请求事实固化进 `SECURITY:SENSITIVE:CHALLENGE:<challengeId>`：
   `userId / deviceId / sid / realm / action(METHOD + route pattern) / resourceHash(params+query 稳定 JSON) / bodyHash(请求体稳定 JSON) / level / operationType`。客户端无法在 verify 时改写。
   `reason`：`ticket_missing` / `ticket_invalid` / `ticket_expired` / `ticket_unknown` / `ticket_replayed` / `ticket_binding_mismatch`（不新增 contract 码）。
2. **验证与签发**：`POST /security/sensitive/verify { level, operationType, method, credential, challengeId }`（缺 `challengeId` → 40099 DTO）。
   校验 challenge 与调用者 / level / operationType（不符 → 40000 `sensitiveChallengeMismatch`，不消费）→ 策略与凭据（错码 → `verificationFailed`；不可用方式 → `verifyMethodNotAllowed`；无方式 → `noVerifyMethodAvailable`；错码 / 不可用方式不消费 challenge）→ `GETDEL` 原子消费 challenge（并发 verify 只有一个成功）→ 生成 `st_<expiresAtBase36>_<base64url(32B)>`，TTL **45s**，返回 `{ ticket, expiresAt }`。Redis 只存 `sha256(ticket)`。
3. **目标请求消费**：`X-Sign-Ticket` 重放同一目标请求**一次**。守卫 Lua 原子 `GET → DEL → SET USED 墓碑`（`SECURITY:SENSITIVE:TICKET:USED:<sha256>`，300s）；逐字段核对绑定（user/device/sid/realm/action/resourceHash/bodyHash/level/operationType）全等才放行；**消费即焚**（业务失败也需重新验证）。
   墓碑用于区分 `ticket_replayed` 与 `ticket_expired` / `ticket_unknown`；Redis 异常 / 记录损坏 → `ticket_invalid`（fail-closed）。
4. **客户端**：`StepUpPort.verify` 可返回 `{ ticket, expiresAt }`；runtime 把 ticket 写入重放 state，并在 signer 调用**之前**写 `X-Sign-Ticket`（同时成为 v2 canonical 的 `ticketId`）；每请求 `stepUp` 预算 1 次，重放仍 40119 不再弹窗 / 不循环。`POST /security/sensitive/verify` 自身 `stepUpRetry: 'none'`（防递归）。admin VerifyAuth、miniapp / mobile step-up 页均改为「采集验证码 → 换 ticket」。
5. **覆盖清单（显式，不套全写接口）**：身份 unbind / update / status / OAuth unbind（既有）、锁屏偏好、设备解绑 `DELETE /system/user/device/force-quit/:deviceId`、MFA 凭证变更（TOTP unbind / status / backup-codes regenerate、WebAuthn unbind）、改密 finish（`POST /auth/opaque/user/change-password/finish`，策略补 `email` 通道）、高角色目标管理（既有 `SensitiveForTarget`）、auth-policy 写、policy-center 写（app-settings / modes / rollback）、系统设备 lock / unlock / ban / unban、`DELETE /app/monitor/user/force-quit/:id`。
   **不在本轮**：常规业务 CRUD、desktop device-key register / rotate / revoke（登录自动 sync，需单独设计）、敏感数据导出（当前无导出端点）、读取；`SIGN_TICKET` 设备长期 cookie（v1 签名缓存）与 `X-Sign-Ticket` 是两回事；OPAQUE reauth ticket / `MFA_ENROLL` 与之并存。
6. **审计**：`AuthAuditService` 新事件 `sensitive_ticket`（`stage=challenge|issue|consume`、`outcome`、`reason`、`action`、`resourceHash` / `bodyHash` 前缀、`challengeRef` / `ticketRef` 前 12 hex）；不记 ticket 原文 / 验证码 / 口令 / 请求体。

## 4. 高价值响应签名（`X-Response-Sign`）

```text
X-Response-Sign: v2.<kid>.<hmacHex>
raw = "resp-v2\n" + <len>:<requestNonce> + "\n" + <len>:<http status> + "\n" + <len>:<bodySha256Hex> + "\n"
kResp = HKDF-SHA256(SHA256(base64decode(sessionKey)), UTF8(aesKey), "walnut-reqsign-v2:resp:" + epoch, 32)
```

- **只签**：v2 **dual-factor** 请求、成功 JSON 壳（`code === 20000`）、2xx、路径命中共享 `RESPONSE_SIGN_WHITELIST`（或 `RESPONSE_SIGN_EXTRA_PATHS`）。body hash 取**发送点实际写出的最终文本**（字段加密之后），客户端对 transport 的**原始响应文本**验签，不重序列化对象。
- **白名单**（`@walnut/contract/response-sign`，两端共用）：`/security/sensitive/*`、`/auth/keys`、`/shared/ali/sts`、`/auth/opaque/admin/password/(update|clear)`、`/auth/opaque/user/(register|change-password|reauth)`、`/auth/device/key*`、`/auth/sessions*`、`/system/user/mfa*`、`/system/user/identity*`、`/system/user/device*`、`/system/user/lock*`、`/system/device/:id/(lock|unlock|ban|unban)`、`/system/user/me/(role|roleMode)/switch*`、`/system/policy-center*`、`/system/auth/policy*`、`/system/user` / `/system/user/:id` 的写、`/system/role` / `/system/role/:id` 的写（**review 后收紧**：`/system/user`、`/system/role` 的 `list` / `export` / `import` / `template` 即使方法为 POST 也不纳入白名单）。
- **不签**：sign-free 握手（`/security/sign/*`、`/security/cap/*`、`/security/rsa/public-key`）、匿名单因子、v1、错误壳、非 2xx、`@FreeResponse`、SSE / 文件 / 二进制、普通读（含 POST 查询入口 `/system/user/list`、`/system/role/list` 等）。
- **服务端**：`WalnutAdminInterceptorResponseSign` 在 `APP_INTERCEPTOR` 最前（响应链最后）；patch `res.json` 在发送点签；同时 `Cache-Control: no-store`；`cors.exposedHeaders` 加 `X-Response-Sign`；`RESPONSE_SIGN_ENABLED`（默认开，`0/false/off/no` 关）+ `RESPONSE_SIGN_EXTRA_PATHS`。无 DB / 缓存结构变更。
- **客户端**（`@walnut/request` 共享层）：成功壳解出后、`afterSuccess` 字段解密前验签；失败 → `BusinessRequestError(code=40099, kind='response-signature')`，**不** refresh / 清态 / 自动重试；白名单路径对 v2 请求缺头也 fail-closed；非白名单若带头仍严格验签。axios 捕获 `transformResponse` 入参原文；fetch 用 `response.text()` 原文。白名单路径强制 `_cache=false`。开关：admin `ADMIN_RESPONSE_SIGN_MODE`、miniapp `MINIAPP_RESPONSE_SIGN_MODE`、mobile 注入 `responseSign: null`；两侧必须同步。
- **真实 API 证据**：`response-sign.api-spec.ts` **5/5**（白名单带签 + 独立 Node crypto 验签、字段加密后文本、跨请求 nonce 重放失败、非白名单无头、白名单错误壳无头）；`sign-guard.api-spec.ts` 18/18 共存回归（Round7 时点；Round8 扩至 23 tests）。
- **BUG-2（真实 API + 真机发现）**：v2 验签成功后 `req.walnutSignV2.sessionKeyHash` 来自 Redis JSON 的 `{ type: 'Buffer', data: [...] }`，不是 `Uint8Array`；`readResponseSignV2Context` 的 `instanceof Uint8Array` 校验失败 → 白名单响应**静默不签** → 客户端 fail-closed。修复：`4d2eee99` 在 `getAuthSessionKeyHash` 统一回水 Buffer，并在读取侧 `normalizeSessionKeyHash`；复测 `run-6` 真机观察到 `POST /system/user/mfa/totp/verify` 的 `X-Response-Sign` 并验签通过。

## 5. R2-B：旧钥 proof 与丢钥安全重置

- **`POST /security/sign/challenge`**：`force=true` 且**已有可解析旧公钥**且**新公钥不同** → 响应额外带 `previousChallenge`（旧公钥 RSA-OAEP-SHA256 加密的 `previousNonce`）。首次登记 / 同钥 force **不出现**；旧公钥损坏（非合法 SPKI PEM）→ 无法加密旧挑战 → 只要求新钥 PoP 并 warn 允许覆盖。新旧 nonce 绑定在同一份 120s 一次性 challenge 记录上。
- **`POST /security/sign/initial`**：新增可选 `previousNonce`。首次 / 同钥 force 不要求旧 proof；已登记 + `force` + 不同公钥 → **必须**旧 proof（缺 / 错 / 旧指纹与当前 cached 不符 → 40099，公钥 / aesKey / sign ticket 原样）；`challenge` 消费在设备级分布式锁（`APP:MURLOCK:SIGN:INITIAL:<deviceId>`，TTL 5s）内、写缓存前，失败也不可重放；并发换钥只有先到者成功，后到者指纹不等 → 40099。
- **`POST /security/sign/reset`**（丢钥出口）：`@AuthenticatedOnly`（非 Public）+ 设备绑定（admin 只认签名 `DEVICE_ID` cookie；native 只认 AT 绑定的 `x-device-id`，错配 40605）+ `@RequireRealm(admin, app)` + `@WalnutAdminGuardMFAFree()`。**证明只有两种**：
  1. **重新登录证明**：**完整登录（含 MFA 已验）** 的会话 `createdAt` ≤ 5 分钟（**refresh 不更新 `createdAt`，续 AT 不算**）；`mfaVerified === false && mfaSetup !== false` 的 **MFA-pending 会话不算**（reset 在 MFAFree 控制器，不能只看 `createdAt`）；
  2. **内联凭据单次校验**：`{ method, credential }`（mfa / sms / email；错 → 40000 `verificationFailed`；不可用方式 → `verifyMethodNotAllowed`；无可用方式 → `noVerifyMethodAvailable`）。

  两者都不满足 → 40119（带 `level/operationType/availableMethods`）。**不再读取旧 15 分钟 `sensitive_op:*` 授权**（`sensitive-grant` 路径已移除；旧键仅负向测试）。
  限流 `SECURITY:SIGN:RESET:ATTEMPTS:<userId>:<deviceId>` 8 次 / 60s → 42900；成功清 RSA 公钥 + `aesKey` + sign ticket（`delRsaPubKeyCache` + `resetSignHandshakeState`），审计 `sign_key_reset`（`stepUp` / `hadRsaKey`；不记 credential / nonce / 公钥）；旧 cookie 仍有效，下一次 `initial` 走首次登记。

- **客户端**：admin / desktop 增 `rotateDeviceRsaKeyPair()`（计划内换钥：新 + 旧私钥都在手，带 `previousNonce`）与 `resetSignKey()`（reset → 首次登记 → 重取 aesKey）；`sign-recovery.ts` / bootstrap 错误屏提供旧钥丢失恢复区（TOTP 重置 / 换设备身份，不再「删本机密钥重试」死循环）。miniapp / mobile 握手识别 `previousChallenge`：能解就带 `previousNonce`；解不开＝旧钥丢失 → 尝试**自动 `reset` 最多一次** → 重走首次登记（**仅 fresh-login 生效**；miniapp 无内联入口；**未 E2E 验证**；reset 端点免签、不进通用 step-up）；不循环。
- **错误码**：全部复用既有码（40101 / 40605 / 40119 / 40000 / 42900 / 40099），不新增 contract 错误码。

## 6. 两处真实回归（BUG-1 / BUG-2）

1. **BUG-1：MFA-pending 会话首签被 40115 拦死**（真实 AVD / DevTools 发现）。`SecuritySignController` / `SecurityRsaController` 缺 `@WalnutAdminGuardMFAFree()` → MFA guard 先于 Sign 抛 40115 → `/security/sign/challenge` 不可达 → 无法完成登录后的 MFA 步骤。修复 `8e887ca5`：两个 controller 加 `@WalnutAdminGuardMFAFree()`（只跳 MFA 检查；JWT / Device / CAP / Sign 校验仍生效，业务端点仍 40115）。复测通过（MFA-pending 期间握手成功、MFA 门仍生效）。
2. **BUG-2：响应签名静默跳过（Redis JSON Buffer 形状）**。见 §4；`4d2eee99` 修复；`getAuthSessionKeyHash` 统一回水 + `normalizeSessionKeyHash`，补单测 + 真机 `run-6` / 真 API 5/5 复测。

## 7. 与设计基线的偏差（以实现为准）

| 设计（Round6 计划 / 早期 ADR 措辞）                                               | 最终实现                                                                                                                                                                                        |
| --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| canonical **去掉 UA**                                                             | **保留 UA 绑定**（第 10 字段；miniapp / mobile 固定 `walnut-miniapp`）                                                                                                                          |
| `POST /security/sign/ticket` 通用 ticket 端点、CAP / Risk 摘要写进 ticket         | 改为 **`POST /security/sensitive/verify` 签发一次性 step-up ticket**（无独立 `/sign/ticket`）；绑定的是请求事实（action / resource / body / level / operationType）；不绑定 CAP / Risk 判定摘要 |
| 旧 15 分钟授权保留作回滚                                                          | **直接下线**，不读不写、遗留键不放行（无回滚开关）                                                                                                                                              |
| v2 首版只覆盖已认证双因子                                                         | 同时支持 **匿名单因子**（`anon:req` 域），四端所有签名请求发 v2                                                                                                                                 |
| R2-B reset 可用「当前设备已有 15 分钟敏感授权」                                   | reset **只认** fresh-login（完整登录 + MFA 已验，≤5min）或内联凭据单次校验；不读旧 grant                                                                                                        |
| 响应签名含 method / path、先签 `/security/*` 含 sign-free                         | raw **不含 method / path**（nonce + status + bodyHash + 请求 kid 绑定；path 由共享白名单约束）；**不签** sign-free（需另立匿名响应 key，未做）                                                  |
| 敏感操作 40119 `meta` 只有 `level/operationType/availableMethods/preferredMethod` | 增 `challengeId` / `challengeExpiresAt` / `reason`                                                                                                                                              |
| `SIGN_TICKET` 设备长期 cookie 与 step-up 共用命名                                 | `SIGN_TICKET`（v1 签名缓存 cookie）与 `X-Sign-Ticket`（一次性 step-up 票）**彻底分开**                                                                                                          |
| `X-Sign-Version` 缺省 = v1；v2 首版只接 admin                                     | 四端均发 v2；默认 `dual`；v1 继续双读（off / observe / dual / required 四态）                                                                                                                   |

## 8. 旧签名退役与残留

- **服务端删除**：`MiniAppSignService` / `NativeSignService` / `MiniAppSignModule` / `/security/sign/miniapp/key` controller 与路由；`AuthWechatLoginResponseDTO` 的 `signKey*` 字段与 `AuthMiniAppSignKeyResponseDTO`；`SECURITY_SIGN_MINIAPP_KEY` 缓存 key；风险敏感度登记、权限豁免、错误归属 / realm decision 白名单；`contract` 的 `SIGN_MINIAPP` 常量与 request 的 lifecycle rule。旧路径 → **40400 NOT_FOUND**（全局异常壳 HTTP 200 + `code: NOT_FOUND`）。
- **admin**：删除旧 request / response 拦截器、`USE_LEGACY_INTERCEPTORS` 开关、`LEGACY_TERMINAL_AUTH_ERROR_CODES` / `isLegacyTerminalAuthErrorCode` / `shouldRevokeServerSessionOnLegacyTerminalAuthError`；唯一管线是 `@walnut/request` 业务层。
- **miniapp / mobile**：删除 `api/wechat-sign.ts`、`http/sign.ts`、`SIGN_CREDENTIALS` 旧安全槽、`LEGACY_SIGN_KEY_STORAGE_KEY`、`WALNUT_MINI_SIGN_KEY` / `WALNUT_MOBILE_APP_SIGN_KEY`、`MiniAppSignChannelUnavailableError` / `SignChannelUnavailableError`；旧存储清理槽移除。
- **测试迁移**：`wechat-login` / `miniapp-wasm-auth` / `miniapp-cap-advanced` / `qr-login` / `mobile-app-sign` 与 server-e2e `native-client` / `miniapp-client` 改走「设备 RSA 握手 + 浏览器式 v2 签名」；新增 server-e2e 共享 helper `native-sign-handshake.ts`。
- **刻意保留**（非残留）：`@walnut/sign-sdk` 的 v1 / native 原语（`buildSignRaw` / `buildNativeSignHeaders` 等，verify-bundle 自洽）；`RequestHeaders.SIGN_MODE` / `SIGN_KEY_ID` 与 `SignGuard` 的旧头拒绝分支（负向安全测试 40112）；`@NativePreAuth`（登录 / refresh 等 pre-auth）。
- **残留 grep**（代码面，`-- . ':!pnpm-lock.yaml' ':!*.md'`）：`MiniAppSign(Service|Module)|NativeSignService|SIGN_MINIAPP|SECURITY_SIGN_MINIAPP_KEY|miniapp-sign\.controller` → 0；`LEGACY_TERMINAL_AUTH_ERROR_CODES|isLegacyTerminalAuthErrorCode|SIGN_CREDENTIALS|LEGACY_SIGN_KEY_STORAGE_KEY` → 0；`USE_LEGACY_INTERCEPTORS` 仅剩「已删除」注释 + 1 条架构回归断言；openapi / api-types 的 `signKey` → 0。
- **server-e2e 已对齐并全绿（release CI 失败后修复）**：server-e2e 客户端升级为 Sign v2（`X-Sign-Version` + `v2.<kid>.<hmac>`）并为 root 夹具挂最小 security email 锚点 + 一次性 ticket 夹具（仅非验证类既有用例；真实验证流由 API spec 覆盖）；`auth-admin-native` 3 条旧期望改为当前语义（app realm MFA 自助 20000；signout 重放先撞 CAP 40116）、`auth-entry` 的 OTP 默认值 50301→20000（Policy Center descriptor 默认 `sendEnable=1`）。本地实跑：默认 66 passed/36 skipped、entry 76、all 72、default-deny 71、admin-native 13/13 全通过（4 skipped 是各模式不跑的套件，不是失败）。

## 9. E2E 与媒体（如实）

| 面                                                        | 结果                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | 证据                                      |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------- |
| **Web（Chromium）**                                       | **最终 `b6c56772`：回归 54/54 + 新增特性 66/66**（含 v2 + ticket + 响应签 + R2-B；`e2e-web-desktop.md` 更新中、以报告为准）；`8e887ca5` v1 基线 45/45（含 OPAQUE + TOTP、匿名 PoP、40113 / 40112 / 40012 自愈各 1 次、Policy Center）                                                                                                                                                                                                                                          | `e2e-web-desktop.md`                      |
| **Desktop（Electron win-unpacked）**                      | **最终 `b6c56772`：41/41**（以报告为准）；`8e887ca5` 基线 39/39（loopback / clientType 四向对拍、登录 / 握手 / 签名 API / 登出）                                                                                                                                                                                                                                                                                                                                               | `e2e-web-desktop.md`                      |
| **Web / Desktop latest（v2 + ticket + response + R2-B）** | **最终阶段 B（白名单修复后）：Web 54/54 + 新特性 66/66、Desktop 41/41**（`e2e-web-desktop.md` 已更新）；全部签名请求 v2（0 v1）；**ticket**：`PATCH .../lock/preference` → 40119 `ticket_missing` → verify（真 TOTP）→ 带 `X-Sign-Ticket` 重放 20000；同票重放 → `ticket_replayed`；换 body → `ticket_binding_mismatch`；**R2-B**：同钥 force 幂等；丢钥 reset（内联 TOTP，审计 `reason=mfa`）→ 新 keypair 首次登记 → 受保护请求 20000；缺旧 proof 的 force → 40099 且密钥不变 | `e2e-web-desktop.md`                      |
| **Mobile AVD**                                            | **最终 `b6c56772` run-7 PASS**：v2 **13/13**、握手 5/5/5、40113 / 40012 / 40112 自愈、冷启恢复、signout、**`X-Response-Sign` 1（mfa verify）**、日志无明文；**ticket 合并后无回归**；`8e887ca5` / `4d2eee99` run-6 亦 PASS                                                                                                                                                                                                                                                     | `e2e-mobile-miniapp.md`                   |
| **Miniapp 真实 DevTools**                                 | **最终 `b6c56772` run-4 8/8**：v2 **10/10**、`responseSigned=0`（未命中白名单 = 边界）；`8e887ca5` 8/8、`73941b00` 8/8 v2 10/10；**ticket run-7 PASS**：改密 finish **40119（`ticket_missing`）** → step-up 页 TOTP → `/security/sensitive/verify` → `X-Sign-Ticket` 重放成功；**40119=4**、v2 **16 signed**、审计 `challenge_issued→ticket_issued→ticket_consumed`、`responseSigned=7`；新口令可登录                                                                          | `e2e-mobile-miniapp.md`                   |
| **未验（不写成通过）**                                    | **miniapp 自动 reset 未 E2E 验证**（Web E2E 已覆盖 reset 内联 TOTP / 缺旧 proof 40099）；**mobile 无 ticket-guarded UI 流程**（ticket 由 Miniapp 改密 + Web E2E 验证）；ticket 重放 / 换 body 的 miniapp UI E2E 未单独隔离（Web E2E + API spec 已验证）；真机 iOS / Android 实机；生产部署                                                                                                                                                                                     | —                                         |
| **媒体**                                                  | 小程序 DevTools 真实录屏 **48.00s**（`8e887ca5` 基线，ffmpeg 窗口区域 gdigrab；非截图合成；OTP 行与 Automator 预览小窗已遮盖）+ 4 张真实截图；Web / Desktop / Mobile 复用 Round5 录屏                                                                                                                                                                                                                                                                                          | [Round7 流程媒体](./round7-flow-media.md) |

**Web / Desktop 最终复跑要点（`e2e-web-desktop.md`，阶段 B = 白名单修复后；54/54 + 66/66、41/41）**：

- **v2**：全部签名请求 `X-Sign-Version: 2` + `X-Sign: v2.e41613.<64hex>`，**0 条 v1**；独立 Node crypto 重算 22/22；9 种坏形态 → 40112。
- **响应签名**：8 类白名单路径 `X-Response-Sign`、独立 Node 验签 12/12；非白名单不签；`Cache-Control: no-store`；篡改 body / 改签名 / 缺头 → 客户端 40099 不重试 / 不登出。
- **一次性 ticket**：锁屏偏好 `PATCH /system/user/lock/preference` → 40119 `ticket_missing` → `POST /security/sensitive/verify`（真 TOTP）→ `{ticket,expiresAt}` → 带 `X-Sign-Ticket` 重放 **20000**；同票重放 → 40119 `ticket_replayed`；换 body → 40119 `ticket_binding_mismatch`。
- **R2-B**：同钥 force 幂等（无 `previousChallenge`、20000、key 不变）；丢钥 reset（内联 TOTP，审计 `reason=mfa`）→ 新 keypair 首次登记（`force:false`、无 `previousChallenge`、`challenge/initial/aes-key` 20000）→ 受保护请求 20000；缺旧私钥 proof 的 force → **40099** 且服务端 / 客户端密钥与缓存不变。
- **白名单低危 bug（E2E 发现，lead 已修）**：修复前 `POST /system/user/list`、`/system/role/list` 被当「写」签；收紧后 **list 不再签、写仍签**、contract test 66/66。

## 10. 测试读数（最终 `main7-test5.log`，HEAD `b90f8a94`）

| 包                    | 结果                                                             |
| --------------------- | ---------------------------------------------------------------- |
| `@walnut/server`      | **364 files passed / 3 skipped（367）；3764 passed / 6 skipped** |
| `@walnut/admin`       | 59 files / **529** passed                                        |
| `@walnut/miniapp`     | 68 files / **684** passed                                        |
| `@walnut/mobile-app`  | 45 files / **456** passed                                        |
| `@walnut/contract`    | 9 files / **219** passed（response-sign 单文件 66）              |
| `@walnut/sign-sdk`    | 8 files / **90** passed                                          |
| `@walnut/utils`       | 13 files / **129** passed                                        |
| `@walnut/request`     | 13 files / **249** passed（含 ADR 0052 边界 drift）              |
| `@walnut/crypto-sdk`  | 7 files / **91** passed                                          |
| `@walnut/storage-sdk` | 4 files / **52** passed                                          |
| `@walnut/client`      | 22 files / **129** passed                                        |

- 专项：Sign v2 单测 / API 18、ticket 单测 + API、响应签名 25 + 真实 API **5/5**、R2-B 单测 / API、四端定向；`openapi` / `api-types` / `auth:manifest` / `contract:routes` 重生成。
- **门禁**：`pnpm prepush` 最终第 7 次 **40/40 通过（146.4s，`main7-prepush7.log`，HEAD `b90f8a94`）**；此前分别暴露并修复测试 / 格式 / manifest / 契约账本等问题。test-audit 后 `test:security` 清单 96→129（33 个安全相关 spec 纳入门禁，含 2 文件/3 条既有腐化修复）；新增 Sign v2 时间窗/kid/并发 nonce/真实 wire/query/required-v2、R4 第三端点、响应签 transport、F2 reset 死锁回归、request 边界 drift 等测试。docs 门禁全过（`docs-round7-final.md`）。
- **E2E final**：Web 回归 **54/54** + 新增特性 **66/66**、Desktop **41/41**（`a573de31`）；Mobile run-7 **PASS**（v2 13/13、`X-Response-Sign` 1、自愈/冷启/signout）；Miniapp run-4 **8/8** + ticket 真实 DevTools **PASS**（改密 40119→TOTP→ticket→重放成功；v2 16/16；ticket 重放→`ticket_replayed`、换 body→`ticket_binding_mismatch`）；R2-B reset 内联 TOTP→新 keypair 首登、缺旧 proof→40099（Web/Desktop E2E）；未覆盖项见报告与 §11。

## 11. 未做 / 风险 / 边界（不夸大）

- **P1/P2 未实施**：per-session 非对称（现仅设备 RSA / PoP，请求签名仍 HMAC）、DPoP（首选 B′ refresh-token-only；A 不做）、RFC 9421 / RFC 9530（A 保留 v2 借鉴；B profile 18–37 人日）、mTLS、开源自托管反滥用、R1b 权限（默认拒绝，app 不授角色；seed 重播待拍板）—— 均只文档。
- **未接**：native 字段加密 / 加密响应消费；CAP / Risk 判定摘要绑定 ticket；通用 `/sign/ticket`；响应签名不签错误壳 / 流 / 文件 / sign-free；服务端响应签名 metrics / Policy Center 配置（开关仍 env）；sign-free / 匿名响应签名（需另设匿名响应 key）。
- **边界**：响应签名不是加密、不防被攻陷服务端；ticket 消费即焚，业务失败也需重新验证；`x-client-type` 仍是自报；miniapp 设备 RSA 同沙箱 best-effort；mobile 真 Keystore RSA 未做；旧 v1 双读窗口仍在，sunset 未做；旧公钥损坏覆盖是显式 warn 取舍。
- **产品 / 策略缺口（记录，未改）**：miniapp / mobile 无绑定 security-purpose 邮箱 / 手机 / TOTP 的 UI —— 仅 login 邮箱身份的 OTP app 用户设过口令后改密会 **40000 `noVerifyMethodAvailable`**（`password_change` 只支持 email/sms/mfa 的 security 因子；见 `e2e-mobile-miniapp.md` §2.6.2）；待产品确认是否补绑定入口或调整 app realm 策略。
- **非 Round7 范围**：生产 30 天观察、外部安全审计、商店发布、多副本拓扑演练；**发布 0.3.0** 由 lead 按 `pnpm release` 流程执行（tag / GitHub Release / CI 结果见 `final-round7-summary.md`；本文不预写未发生的状态）。

## 12. 证据索引

- 报告（gitignored）：`sign-v2-core.md`、`one-time-ticket.md`、`response-signing.md`、`r2b-old-key-proof.md`、`retire-legacy.md`、`e2e-web-desktop.md`、`e2e-mobile-miniapp.md`、`media-recording.md`、`p1p2-docs.md`、`research-rfc9449-9421.md`、`docs-round7-final.md`、`final-round7-summary.md`。
- 设计 / 决策：[请求签名加固计划](../plans/request-signing-hardening-plan.md) ｜ [四端 SDK 架构与 Sign v2 数据流](../plans/request-signing-architecture.md) ｜ [P1/P2 与长期路线](../plans/request-signing-p1-p2-longterm-plan.md) ｜ [ADR 0054](../adr/0054-request-signing-hardening-v2-and-device-proof.md) ｜ [请求签名加固计划](../plans/request-signing-hardening-plan.md)。
- 现状：[设备与请求安全](../backend/permissions/request-security.md) §5.4 / §5.5 / §9 ｜ [安全与 guard 链](../backend/modules/security.md) ｜ [四端覆盖矩阵](../shared/sign-four-end-coverage.md) ｜ [sign-sdk](../shared/sign-sdk.md) ｜ [接口签名安全防护](../shared/sign.md)。
- 流程：[Round7 流程媒体](./round7-flow-media.md) ｜ [Round6 实现摘要](./round6-native-rsa-exportkey.md) ｜ [台账 §16](../plans/auth-module-audit-2026-12-15-ledger.md) ｜ [收口计划 §14](../plans/auth-permission-audit-final-closure-plan.md)。

## 13. Round8 追记（2026-12-20）：v1 sunset / SEC-5 / OTP-only 改密 / sign 指标

> **基线 / 提交**：`main` @ `3182fc8b`（v0.3.0 合并提交）+ Round8 改动。已 push 到 PR #41（`feat/round8-signing-closure`）：`5fe6c124` 核心（默认 required / SEC-5 / reauth 等价 / sign 指标）、`776406ca` e2e 客户端 / TOTP、`0cb194f6` deploy post-verify / robots、`5c48d059` docs；**本轮独立 review 后的 reauth 收窄 / deploy / metrics 小修以 lead 最终提交与 PR CI 为准**（收口时的 working tree 改动不再用「未 commit」描述）。
> **定位**：Round8 **不是新的 P0 范围**，而是 Round7 P0 的收尾 + P1 中高 ROI 残余：默认 `required` 关闭 v1 双读、SEC-5 两处加固、OTP-only 改密闭环、sign / 响应签名指标，以及部署 post-verify 误报修复。
> **未实施项不写成已实施**；逐项状态见 §13.1，实现与报告见 gitignored `verification-artifacts/2026-12-20-round8/reports/`（`status-audit.md` 为 lead 工作稿）。

### 13.1 P0（Round7）已实施 / 未做边界

| P0 项                                                                            | Round7 已实施                                                                                                                                                                                                                      | Round8 变化 / 仍余                                                                                                                                    |
| -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sign v2 canonical + raw body hash + `X-Sign-Version` / `X-Sign: v2.<kid>.<hmac>` | 已实施（含 UA / `ticketId`、wire body SHA-256）                                                                                                                                                                                    | 维持                                                                                                                                                  |
| 版本双读 / required 端点清单                                                     | 默认 `dual` + 高敏清单                                                                                                                                                                                                             | **Round8 默认 `required`**（v1 已签名端点 → 40112）；`dual` / `observe` / `off` 仅显式回滚 / 兼容测试；v1 解析保留                                    |
| epoch / purpose HKDF、v2 nonce 命名空间、时间窗、kid                             | 已实施（v2 240s / 120s·60s；v1 660s / ±5min）                                                                                                                                                                                      | 维持；**SEC-5 nonce 验签后记录**                                                                                                                      |
| 一次性高风险 step-up ticket                                                      | 已实施（40119 → verify → 45s ticket → 重放；绑定动作 / 资源 / body / sid / device；**不绑 CAP / Risk 摘要**；无 `/sign/ticket`、无批量 ticket）                                                                                    | 维持；**OTP-only 改密 finish 以有效 reauth ticket 等价 `X-Sign-Ticket`**（仅此端点，且仅账号无可用 step-up 方式时；有 email / phone / TOTP 仍 40119） |
| 高价值响应签名 `X-Response-Sign`                                                 | 已实施（白名单 + v2 dual-factor + 成功 JSON；不含错误壳 / sign-free / 匿名 / SSE / 文件；raw 不含 method / path；无 Policy Center 配置面）                                                                                         | 维持；**新增 `walnut_auth_sign_responses_total`**                                                                                                     |
| R2-B 旧钥 proof + 丢钥 reset                                                     | 已实施（fresh-login 须 MFA 已验 / 内联凭据；不读旧 grant）                                                                                                                                                                         | 维持                                                                                                                                                  |
| 旧 `signKey` / 旧拦截器 / `/sign/miniapp/key` 退役                               | 已实施（旧头拒绝；旧路径 40400）                                                                                                                                                                                                   | 维持                                                                                                                                                  |
| 四端 v2 接入 / E2E                                                               | 已实施（Web / Desktop / Mobile / Miniapp 有覆盖边界）                                                                                                                                                                              | API spec / server-e2e / E2E 协议客户端迁 v2；**不重新声称全量真机 / 旧 APK 最终 HEAD / R2-B native UI 已验**                                          |
| **P0 明确未做 / 边界**                                                           | CAP / Risk 判定摘要绑 ticket、独立 `riskRef`、错误壳响应签 / sign-free / 匿名响应签、response method/path 绑定、响应 Policy Center 配置面、设备证明（Play Integrity / App Attest / DeviceCheck）、WASM / native signer、P1/P2 全部 | **同左，仍不做 / 未做**；不要因 Round8 收尾读成 P0 全部设计项完成                                                                                     |

### 13.2 P1 实施矩阵（Round8 实际）

| P1 项（[hardening-plan §4.2](../plans/request-signing-hardening-plan.md)） | Round7 后            | Round8 实际 / 仍缺                                                                                                                                                                                                                                                                                                        |
| -------------------------------------------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R2 残余（旧钥 proof / reset）                                              | 已实施               | 维持                                                                                                                                                                                                                                                                                                                      |
| native v2                                                                  | 已实施               | 维持；测试客户端迁 v2                                                                                                                                                                                                                                                                                                     |
| v1 sunset / `minVersion=2`                                                 | 未实施（默认 dual）  | **已做**：默认 `required`；显式 `dual` / `observe` / `off` 回滚；v1 解析保留                                                                                                                                                                                                                                              |
| SEC-5（先记 nonce 后验签；challenge 无前置限流）                           | 残余                 | **已做**：nonce 移至验签后 `SET NX`（无效签名不写 nonce；并发 / 重放语义不变）；`POST /security/sign/challenge` 20 次 / 60s / IP → 42900（`SecuritySignSettingService`）                                                                                                                                                  |
| OTP-only app 用户改密 40000 `noVerifyMethodAvailable`                      | 产品缺口             | **已做（review 后收窄）**：仅 `change-password/finish` 声明 `reauthOperation`；**仅当账号无任何可用 step-up 方式（`getUserAvailableMethods(...).length === 0`）时**，有效一次性 reauth ticket 才等价 `X-Sign-Ticket`（只验不消费；controller 唯一消费）；有 email / phone / TOTP 等可用方式时仍 40119；其他高敏端点不放宽 |
| 端点清单 / 影子对拍 / 漂移告警 / 按版本指标                                | 部分（无 sign 指标） | **部分完成**：`walnut_auth_sign_requests_total` / `walnut_auth_sign_responses_total`（标签见 [审计与指标](../backend/permissions/audit-metrics.md#prometheus-metrics)）；端点清单测试继续；Policy Center 配置面未做                                                                                                       |
| 设备 key 绑定（kid / 公钥指纹进会话）                                      | 未实施               | **未做**（已有 `deviceId` 绑定 + R2-B；每请求设备私钥签名 / 会话公钥绑定 / 轮换属 per-session 非对称前置）                                                                                                                                                                                                                |
| 独立 `riskRef` / step-up 状态绑定                                          | 未实施               | **未做**（ticket 仍不绑 CAP / Risk 摘要）                                                                                                                                                                                                                                                                                 |
| 错误壳响应签名 / 匿名 / sign-free / response raw method·path               | 未实施               | **未做**                                                                                                                                                                                                                                                                                                                  |
| 批量 ticket                                                                | 未实施               | **未做**（收益有限，不推荐）                                                                                                                                                                                                                                                                                              |
| WebAuthn / passkey step-up                                                 | 未实施               | **未做**（WebAuthn MFA 已有；敏感 verify 仅 email / sms / mfa-TOTP）                                                                                                                                                                                                                                                      |
| 请求序列 / 幂等键 / 会话异常信号                                           | 未实施               | **未做**                                                                                                                                                                                                                                                                                                                  |
| 路由风险阶梯与 CAP / Risk 联动                                             | 部分                 | **未做**（保留为触发条件）                                                                                                                                                                                                                                                                                                |
| SignGuard 拆分（F-09）                                                     | 未实施               | **未做**（大文件设计债）                                                                                                                                                                                                                                                                                                  |
| R2-B reset UI / 旧 APK 最终 HEAD / miniapp 自动 reset E2E                  | 未完成               | **未做 / 未验**                                                                                                                                                                                                                                                                                                           |
| per-session 非对称 / DPoP / RFC 9421 / mTLS / 开源自托管 / R1b 权限        | 仅文档               | **仅文档；Round8 决策**：DPoP / RFC 9421 **A 暂不立项、条件触发**；其余仍条件触发 / 待拍板                                                                                                                                                                                                                                |

### 13.3 Round8 关键实现口径

- **默认 `SIGN_V2_MODE=required`**：`resolveSignV2Config` 未配置即 `required`；`dual` / `observe` / `off` 必须显式设置；非法值仍 fail-closed `required`；`SIGN_V2_REQUIRED_PATHS` 仅 `dual` 生效；`SIGN_V2_SHADOW_SAMPLE_RATE` 保留。v1 失败不再回落 / 不再默认可达；`SIGN_TICKET` 与 v1 verifier 保留用于显式回滚。
- **SEC-5 nonce 后置**：v1 / v2 仅做 nonce 形态检查，HMAC 比对通过后才 `SET NX EX` 记录（v1 660s / v2 240s，v2 仍按 kid 命名空间）；无效签名 / 越窗 / 错 kid / 错票 / 缺 `aesKey` 不写 nonce；并发同 nonce + 有效签名只有先到者成功（后到 40112），重放仍 40112。
- **SEC-5 challenge 限流**：`POST /security/sign/challenge` 挂 `@WalnutAdminDecoratorThrottle(SecuritySignSettingService)` —— 20 次 / 60s / IP（共享 Redis 桶，`req.realIp`）→ 42900 + `Retry-After`；控制器类级 SignFree，故 Throttler 在 RSA-OAEP 加密 / Redis 写之前；`initial` / `aes-key` 不挂该桶。
- **OTP-only 改密 reauth 等价（review 后收窄）**：`POST /auth/opaque/user/change-password/finish` 的 `@WalnutAdminGuardRequireSensitive({ reauthOperation: 'change-password' })` 只在**账号无任何可用 step-up 方式**（`getUserAvailableMethods(...).length === 0`，如 OTP-only 无 security 身份）时，允许同一请求 body 内 `reauthToken` 通过 `AuthPasswordService.assertReauthTicket`（只验不消费）等价 `X-Sign-Ticket`；**有 email / phone / TOTP 等可用方式时仍要求 `X-Sign-Ticket`（40119 + challenge），即使带有效 reauth ticket**（先消费 `X-Sign-Ticket`，无票再探测可用方式）。无效 / 过期 / 跨设备 / 错操作 / 跨会话均回退原 step-up；`consumeReauthTicket` 仍由 controller 唯一消费；**仅此端点**，其他高敏端点（锁屏 / TOTP / WebAuthn 等）仍要求 40119 + ticket 或原 step-up。
- **sign 指标**：`walnut_auth_sign_requests_total{version,client_type,result,reason}`（`version`: 1 / 2 / unknown；`result`: success / rejected；`reason`: ok / unsupported_version / v2_disabled / v1_rejected_required_v2_endpoint / expired_or_time_window / missing_signing_material / invalid_signature / unknown；由 `SignGuard` 的 `recordSignRequest` 记录，policy 判定需签的请求才计；v1 越窗仍 40112 但指标归因 `expired_or_time_window`，缺 `aesKey` 记 `missing_signing_material`）与 `walnut_auth_sign_responses_total{result}`（signed / skipped / error；由响应签拦截器在写出成功后记录，写出失败计 `error`）；受控标签、非法值归 unknown / rejected / error；不含 path / raw / 签名 / 密钥。
- **部署 post-verify / robots**：v0.3.0 首次 Deploy 因外部爬虫（`OAI-SearchBot`）请求 `/robots.txt` 的 5xx 被 `deploy/post-verify.sh` 的「本应用 5xx」判据计入而失败（当时前台 `/`、API probe 均 200、安全头齐全；同一镜像重跑 Deploy 通过）。Round8 修复：post-verify 先按 quoted referer 过滤，再按 **User-Agent 字段**排除已知爬虫 / 扫描器（保留真实浏览器 / 未识别 UA / `curl` 探测的 5xx fail-closed）；`apps/admin/public/robots.txt`（`Disallow: /`）+ frontend nginx `location = /robots.txt { try_files $uri =404; }` 不再回退 SPA；文档站 `apps/docs/src/public/robots.txt`（并镜像 `apps/docs/public/robots.txt`）允许抓取并声明 sitemap。**500 根因未定位**：现场只留访问日志一行、无 nginx error log；实测缺 `robots.txt` 本身不会 500（会回退 SPA），故按部署窗口瞬态 5xx 处理，**不宣称已定位根因**。详见 `deploy/README.md` 与 [CI/CD 与容器](./ci-cd.md)。**这是部署观测误报修复，不改变应用签名协议 / 错误码；未在 Round8 重新发版验证。**

### 13.4 RFC 决策（2026-12-20 Round8）

- **DPoP（RFC 9449）**：**A 暂不立项 / 保持 X-Sign v2；B′ refresh-token-only 保留条件触发、不排期**。理由：内部四端闭环、无 OAuth AS（AT 为自定义 HS256 JWT、无 `cnf`）、DPoP 不覆盖 body / headers、无外部互通 / 合规驱动、无量化 RT 窃取事件；B′ 粗估 4–8 人日、B 6–12 人日（不含四端）；不宣称 RFC 9449 合规。见 [DPoP 计划 §6](../plans/dpop-rfc9449-adoption-plan.md) 与 [DPoP 调研](../industry-research/dpop-rfc9449-research-2026-12-20.md)。
- **RFC 9421 + RFC 9530**：**A 暂不立项 / 保持 X-Sign v2；Profile v3 迁移保留条件触发、不排期**（全量粗估 18–37 人日；RFC 9421 是标准签名格式，不会自动提高安全性；内部四端闭环、无外部互通需求）。触发时先 R0 profile + 测试向量，再决定 R1 服务端双读 PoC。见 [RFC 9421 迁移计划 §8](../plans/rfc9421-http-message-signatures-migration-plan.md) 与 [RFC 9421 调研](../industry-research/rfc9421-http-message-signatures-research-2026-12-20.md)。
- 两份调研正文保留 2026-12-20 原文事实，顶部已加决策状态；长期路线 / 阶段 / 触发条件保留在 [P1/P2 与长期路线 §3.1](../plans/request-signing-p1-p2-longterm-plan.md)。

### 13.5 测试 / 门禁读数（收口实跑）

- **Round8 docs 收口定向单测（本文件收口时）**：`sign-v2.spec.ts`、`sign.guard.spec.ts`、`sensitive-step-up.spec.ts`、`sensitive.guard.spec.ts`、`auth.metrics.spec.ts`、`response-sign.interceptor.spec.ts` —— **6 files / 126 tests passed**（`round8-docs-unit.log`，gitignored `reports/`）。
- **sign 指标接线后复跑（lead，09:30）**：`sign-v2.spec.ts` + `sign.guard.spec.ts` **2 files / 65 passed**（`logs/sign-guard-metrics-wire.log`）；`recordSignRequest` 已在 `sign.guard.ts` 的版本分派 / 验签 / 异常分支调用。
- **指标 / 响应签 review 小修后（lead，10:26，`logs/metrics-fixes-tests.log`）**：`auth.metrics.spec.ts`（15）+ `response-sign.interceptor.spec.ts`（27）+ `sign.guard.spec.ts`（54）**3 files / 96 passed**；`sign-guard.api-spec.ts` 实际 **23 tests**（Round7 时点 18 → Round8 23）；`response-sign.interceptor.spec.ts` **26 → 27**。
- **reauth-stepup 读数（收窄前 / 收窄后）**：收窄前（09:27–09:31）API 3 文件 **29/29**、`sensitive-ticket` 11/11、unit+drift 23/23、guards/auth 单测 + 5 drift **39 files / 555 passed**（`reports/reauth-stepup-report.md`）。**独立 review 收窄后（10:27–10:33）**：API 4 文件 **41/41**（`miniapp-cap-advanced` **14**、`opaque-admin` 8、`unified-opaque` 8、`sensitive-ticket` 11；含「无可用 step-up 方式才等价」「有 email / phone / TOTP 等可用方式仍 40119，即使带有效 reauth ticket」「无效 / 缺失 / 错操作 / 过期 / 跨设备回退」用例）、`sensitive-step-up` 14 + `sensitive.guard` 10 + optional-dependency drift 4 = **3 files / 28 passed**、guards/auth 单测 + 5 drift **39 files / 560 passed**、server `types:check` 通过、eslint 0 errors / 2 warnings（`logs/reauth-p1-*.log`）。**审计未新增独立 reauth-equivalent 事件**（沿用 `reauth_verify` + `security_policy` + 操作日志）。
- **本地全量 `test:security`**：收口时 script 129 files → **129 files / 1228 passed**（`logs/local-test-security-round8.log`）；随后把 `sign-v2-required.api-spec.ts` / `sign-challenge-throttle.api-spec.ts` 纳入 `test:security`（script 131 files / 新增 6 tests；两 spec 单独 **6/6 passed**）。CI Auth matrix 为最终全量读数。
- **server-e2e 五模式**：默认 66 passed / 36 skipped、entry 76 / 26、all 72 / 30、default-deny 71 / 31、admin-native 13/13（`logs/server-e2e-*.log`；均在 `required` 默认代码上，entry/all/default-deny 由 lead 重建 dist 后复跑）。
- **E2E**：Playwright smoke **11/11 passed（285.3s）**；`apps/e2e` 单测 **24 files / 316 passed**；协议客户端已发 v2（含 R2 PoP challenge 修复）；新增跨 worker 时间步账本 `freshTotpCode` 避免同一 30s TOTP 码复用（服务端 `claimTotpTimeStep` 防重放未弱化）。**未重跑 risk / journey 全量、未重打旧 APK**。
- **prepush**：Round8 最终工作树 **40/40 passed（215.9s）**（`logs/round8-prepush3.log`）；收口期间修复 2 个 drift（新安全 spec 纳入 `test:security`、`sign.guard` 的 `@Optional authMetrics` 登记）、格式与 auth manifest 同步。
- **docs 门禁**：`lint:docs-refs`（429 篇）/ `lint:adr`（54 篇）/ `lint:doc-ts`（305 篇）/ `lint:doc-budget` / `format` / `build:docs`（357 pages）通过；未新增独立页面（本页追加 §13），无需改 sidebar；日志见 `verification-artifacts/2026-12-20-round8/reports/gate-round8-*.log`。
- **独立 review 后 docs 修正（10:26–10:40）**：`request-signing-hardening-plan.md` 补齐实际 **§13 Round8 收尾追记**（§4.2 / §8 引用的 §13 / §13.1 现已存在）并修正 §12 旧「默认 dual / v1 双读 / metrics 未做」；`shared/sign-sdk.md`、`shared/sign.md` 正文、ADR 0054 Decision 1 第 7 条改按 Round8（其余 Round7 句标「Round7 时点 / Round8 已改」）；测试读数修正（`sign-guard.api-spec.ts` **23**、`response-sign.interceptor.spec.ts` **26 → 27**）；reauth 口径按 review 收窄为**仅账号无可用 step-up 方式时**等价；PR #41 已推送（4 commits，`5c48d059` 含 docs）后本轮的 docs 修正由 lead 追加提交。

### 13.6 未做 / 残余（不夸大）

1. **P1 未做项**：设备 key 绑定、独立 `riskRef`、错误壳 / 匿名 / sign-free 响应签、response raw method/path 绑定、批量 ticket、WebAuthn step-up、请求幂等 / 序列信号、完整风险阶梯、SignGuard 拆分、响应签名 Policy Center 配置面、R2-B reset UI、旧 APK 最终 HEAD 重跑、miniapp 自动 reset E2E。
2. **P2 / 长期**：per-session 非对称、DPoP、RFC 9421、mTLS、开源自托管反滥用、R1b 权限；DPoP / RFC 9421 已决策 A 暂不立项、条件触发；其余仅文档 / 待拍板。
3. **验证边界**：未重跑全量真机 / 旧 APK / 生产观察；部署 post-verify / robots 为脚本与测试级验证（不声称已在生产再次发版）；sign 指标值 / 告警看板接线是部署侧待办。
4. **不把 docs 门禁 / 定向单测当全量验收**；最终以 lead 的 `final-round8-summary.md` 为准。

## 14. 0.3.1：线上启动自愈与剩余项 ROI（2026-12-20）

### 14.1 线上探测发现（Computer Use，www.walnut-admin.com）

- **`3w.walnut-admin.com` 不存在**：DNS 解析 NXDOMAIN（无此主机名）；生产入口是 **`https://www.walnut-admin.com/`**。apex `walnut-admin.com` 返回 API 404 JSON，不是 SPA；分享/验收请用 `www` 域名。
- **干净浏览器可正常进登录页**：Chrome 无痕窗口打开 `www.walnut-admin.com` → 跳 `/auth`，账号/短信/邮箱登录、CAP、OAuth 按钮齐全。
- **返回用户可能卡在启动错误屏**：同一 Chrome 普通窗口（localStorage 留有旧 `GEO_IP_DEVICE_ID`、HttpOnly `DEVICE_ID` cookie 已失效）→ 页面显示「应用启动失败 / 失败的步骤：sign / [40667] 风控服务不可用」，重试仍失败。
- **根因**：`setupDeviceId()` 见 localStorage 有 `deviceId` 就早退，不重签 cookie；随后 blocking 的 `sign` 步骤请求 `/security/sign/*`（RiskGuard fail-close 端点）时缺 deviceId → 40667。已有 40605 自愈只覆盖**已挂载后的运行期请求**，覆盖不到 startup。

### 14.2 本轮修复（0.3.1）

- `apps/admin/src/store/modules/app/sign-recovery.ts` 新增 `shouldRecoverBootstrapDeviceIdentity(error, hasStoredOrFailedDeviceId)`：只认 `40667` / `40605` 且存在旧设备状态。
- `apps/admin/src/App/src/bootstrap.ts`：`sign` 步骤失败命中上述判据 → `resetDeviceId()`（清旧 deviceId，重走 `/system/device/initial` 取得新 deviceId + 新签名 cookie）→ **重试 `setupSign()` 一次**；只成功一次即继续启动，重试仍失败或其它错误仍走原错误屏（不掩盖真风控故障）。未改服务端 fail-close 语义、未降级签名。
- 验证：`sign-recovery.test.ts` **9/9**；E2E **U8b**（clear cookie + 保留 localStorage → reload → 落到 `/auth`、无「应用启动失败」、新 deviceId / cookie / 库内行一致）通过；`admin types:check` 通过。生产生效以 0.3.1 部署后复测为准。

### 14.3 剩余项优先级 / ROI（粗估，不承诺；0.3.1 只做高 ROI）

| 待办                                                   | 价值 / 紧迫                                             |                       粗估 | ROI        | 本轮决策                                            |
| ------------------------------------------------------ | ------------------------------------------------------- | -------------------------: | ---------- | --------------------------------------------------- |
| 启动期 stale device 自愈（本次线上发现）               | 高（真实返回用户进不去）                                |                 0.5–1 人日 | **高**     | **已做**（0.3.1）                                   |
| 部署 robots / post-verify 过滤随 0.3.1 上线            | 高（部署门禁误红、robots 正确性）                       |                     已完成 | **高**     | **随 0.3.1 上线**                                   |
| R2-B native 自动 reset / reset UI（miniapp/mobile）    | 中高（丢钥用户需重登）                                  |        2–4 人日 + 旧端验证 | 中         | 未做；当前可新设备/fresh-login 恢复，等丢钥工单再排 |
| 独立 `riskRef` / CAP 摘要绑 ticket                     | 中（纵深；ticket 已绑 user/sid/device/action/bodyHash） |                   2–4 人日 | 中         | 未做；先定 digest 字段与兼容                        |
| 错误壳 / 匿名 / sign-free 响应签 + raw method/path     | 中（改四端错误处理与协议）                              |                   3–6 人日 | 中低       | 未做；有篡改事件/合规要求再立                       |
| 设备 key 绑定（kid / 公钥指纹进会话）                  | 中高但大                                                | 8–15 人日试点 / 20–40 全端 | 低（当前） | 未做；并入 per-session 非对称 P2                    |
| WebAuthn / passkey step-up                             | 中                                                      |                   3–6 人日 | 中低       | 未做；已有 email/sms/TOTP                           |
| 请求幂等 / 序列信号                                    | 中                                                      |      2–4 人日 + DTO/客户端 | 中         | 未做；先有并发/重放业务案例                         |
| 完整风险阶梯与 CAP/Risk 联动                           | 中                                                      |                  5–10 人日 | 中低       | 未做；现有 Risk→CAP 保留                            |
| 响应签 Policy Center 配置面                            | 低中                                                    |                   1–2 人日 | 中低       | 未做；当前代码白名单 + 审计                         |
| SignGuard 拆分（F-09）                                 | 低（工程债，行为不变）                                  |                   2–4 人日 | 低         | 未做；不挤热修版本                                  |
| 批量 ticket                                            | 低                                                      |                          — | 低         | 不做（收益有限）                                    |
| 旧 APK / 真机 / miniapp 自动 reset E2E                 | 验证债                                                  |            1–3 人日 + 设备 | 中         | 未做；本轮补 U8b/J10/smoke/CI                       |
| DPoP B′ / RFC 9421 / per-session / mTLS / 自托管 / R1b | 条件触发 / 待拍板                                       |                  4–37 人日 | 低（当前） | 未做；保留 Round8 A 决策与触发条件                  |
| 指标告警看板（Prometheus 侧）                          | 低中                                                    |                 0.5–1 人日 | 中         | 未做；指标已暴露，待部署侧接线                      |

- **`3w` 子域**：无代码可修（DNS 无记录）；正确入口 `www.walnut-admin.com`。若确需 `3w`，需在 DNS/CDN 侧新增别名并同步 CORS/cookie 域，不在本轮擅改。
- **robots 500 根因**：现场无 nginx error log，仍未定位；0.3.1 上线后复测 `/robots.txt` 200 text/plain 与缺文件 404，不把「降噪 + 显式路由」写成根因修复。

## 15. Round10 / 0.3.2：生产认证数据事件、40608 文案与 E2E 债清零（2026-12-20）

### 15.1 两个「签名错误」不是同一件事

- **DSH 内置 / 无头浏览器打开就报「sign / Not Allowed」**：无头 UA（如 `… HeadlessChrome/…`）被 `isbot` 判为 bot → `/app/monitor/user/state`、`/system/device/initial`、`/security/sign/challenge` 返回 **40608 Bot Detected**；前端把 40608 映射为 `notAllowed`，bootstrap 的 `sign` 步骤因此失败，错误屏写「失败的步骤：sign」。**没有 40112/40113 签名校验失败**；不是 DB / Redis / OPAQUE / 部署问题。普通 Chrome UA 同一路径全部 20000 → `/auth`。
- **处理**：保留风控，**不把 HeadlessChrome / 无头 UA 加白**（UA 可伪造，加白等于给自动化开敏感路径）。`bootstrap-failure-copy.ts` 把 40608 单独展示为「当前浏览器被风控拦截 / [40608] Bot Detected …不是签名算法失败（40112/40113），也不是数据库、Redis 或 OPAQUE 密钥故障；请改用普通 Chrome/Edge/Firefox/Safari」；隐藏「重置本机密钥」；测试 2/2。
- **生产打开页面的「sign 40667」是另一条历史问题**（Round9）：旧 localStorage deviceId + 失效 HttpOnly cookie；0.3.1 的启动自愈已修（§14），0.3.1 上线后普通窗口实测进 `/auth`。

### 15.2 visitor 登不进去：生产库从未初始化凭证（不是 OPAQUE key / Redis / 部署）

- **现象**：普通 Chrome + 真实 CAP 登录 visitor → 40103。生产 backend 日志：`reason: credential-missing`。
- **DB 审计（只读；walnut_pg，修复前状态）**：`sys_user_identity` **0 行**（`pg_stat_user_tables` 自上次统计重置以来 `n_tup_ins=0`、`n_tup_del=0` —— 统计可能被重置，不能单凭它断言绝对历史；但当前确实无任何凭证行）；`sys_user_mfa` / `sys_user_lock` / `auth_refresh_token` / `auth_device_key` / `sys_user_oauth` / `sys_user_wechat` 全 0；`sys_user` 23（admin + visitor + 21 demo.*，**无 root / developer**，root 角色 0 人）；`sys_log_auth` 176 行是 **demo bundle 种子**（不是真实登录史）；`app_key` 2 条 ACTIVE；`sys_user_role` 28。Redis `PING` PONG / dbsize 95；容器 healthy、镜像 tag v0.3.1、seed/health 成功 —— **不是 Redis、不是漏迁移/错库、不是镜像没部署**。
- **密钥指纹**：生产运行时 `AUTH_OPAQUE_SECRET`（len 171, adfa7193c5）与本地 `.env.production` 一致 → **不是 OPAQUE serverSetup 轮换**；`APP_COOKIE_SECRET` 一致；`USER_ID_ENCRYPTION_KEY`（len 43, cf3b75deb6）与 `USER_ID_HASH_SALT`（len 43, 5b103c6ae0）与本地文件（len 44, 3a8bc68f44 / 0ff8e696ce）**不一致**（生产较新/本机陈旧或已轮换）。没有旧 identity 行可解，所以 40103 的直接原因是 `credential-missing`；但**旧 env 下生成的密文/旧备份不能直接恢复**，补建必须在生产容器内用 `/app/env-local/.env.production`。
- **修复（显式运维，用户提供 account.txt 口令）**：从本机 dev 档案补建 root/developer（含 root/developer 角色）；root 补 email/phone 的 login+security 四条（verified/status=true）；生产容器内用生产 env 走真实 OPAQUE 注册并自验 root/developer/admin 口令（account.txt）与 visitor 公示口令 `2020abcd`。结果：`users=2, rolesInserted=2, identities=4, passwordsVerified=root,developer,admin,visitor`；修复后 `sys_user_identity` 8 行（4 password opaque-v1 + root email×2 + phone×2），`sys_user` 25；页面登录实测 visitor→`/home`，root/admin/developer 密码通过→`/mfa-required`（首次绑定 MFA；root 的 TOTP 未跨环境迁移，绑定后即可用手机/邮箱 OTP 与安全验证）。
- **一次性运维 payload 已在 GitHub Secret 用后删除**；未把任何口令/明文身份写进仓库或报告。

### 15.3 E2E 全量 19 个失败与两个 flake（0.3.2 修复）

- 裸 `e2e`（default 栈，57 tests）38 passed / 19 failed；官方 E2E matrix（run 50588638405）同样：smoke / network / pages **通过**，risk 15 passed / 10 failed，journey 6 passed / 9 failed。根因（0.3.2 前）：`auth_client_policy` 默认 `onNewLogin=replace` 使「共享 authedContext root 会话 + 用例内 rootClient」互相替换（J9/J7/J8、M5、U11 等）；`PATCH /system/user/lock/preference` 等敏感动作仍是旧「设备级授权」测试假设（需真实 40119 step-up ticket）；U19/U20 把协议 cookie 搬进无 RSA 旧私钥的浏览器 context（R2-B 旧钥 proof 失败）；U12 failed_login Redis 键已摘要化；S1/S2 邮箱 OTP 被刚 bind 的 60s 冷却挡住；D4a/J8 `app.auth.deviceLogin`/`app.functional.role` 已迁 Policy Center（`sys_policy_value`），测试还读 `app_setting`；U11 `app.global.ipBlackList` 同样在 Policy Center（旧 helper 读写 app_setting → guard 读到 `[]`）。
- **修复原则**：测试/helper 迁移到真协议（真实 TOTP step-up → X-Sign-Ticket；跨端并存用真实 `admin-desktop` clientType；浏览器自己 bootstrap 保留私钥；按摘要构造 Redis 键；仅清本用例唯一邮箱 OTP 冷却；Policy Center 读写走其 API）——**不改 onNewLogin 默认策略、不绕过 40119、不弱化服务端安全、不 skip 断言**。最终读数见 `final-round10-summary.md`。
- **两个 flake 不是并发数据竞争**：① `rsa-purejs.test.ts` 纯 JS RSA keygen 在满载 CI 超过默认 5s（CPU 竞争；release Quality gates 实测超时、rerun 通过）→ 该重测显式 45s、断言不变；② `auth-wave-migrations.int-spec.ts` 的索引规划在空/小表 + 统计波动下选中 Seq Scan（或旧 `idx_rt_expired`）→ 事务内 `DROP idx_rt_expired`（回滚恢复）、`enable_seqscan/bitmapscan/sort=off`，只验证新部分索引；单文件 13/13 通过。
- **post-verify 新噪声**：0.3.1 首次 Deploy 被外部扫描器 `GET /boaform/...`（通用 UA `Mozilla/5.0`）触发 nginx 500 的 5xx 命中；`post-verify.sh` 新增**请求路径**过滤 `SCAN_PATH_TOKENS`（与 UA 无关；`/`、`/auth`、`/api/*`、`/robots.txt` 不在内；`/admin` 也不豁免，避免误盖未来 `VITE_PUBLIC_PATH=/admin/`）；用例 27→32，32/32 通过。仍不宣称扫描器 500 根因修复。

### 15.4 剩余项：建议与不做

- **不做/不建议现在做**（需要单独设计/排期，不能用热修塞入 0.3.2）：设备 key 绑定 / per-session 非对称（8–15 人日试点、20–40 全端）、独立 `riskRef`/CAP 摘要绑定（2–4 人日，需定 digest/兼容）、错误壳/匿名响应签 + raw method/path（3–6 人日，改四端协议）、WebAuthn step-up（3–6 人日）、请求幂等/序列（2–4 人日 + DTO/客户端）、完整风险阶梯（5–10 人日）、mTLS、DPoP/RFC 9421（Round8 A 暂不立项、条件触发）、开源自托管、R1b。批量 ticket 无价值；SignGuard 拆分为低 ROI 工程债。
- **建议下一轮优先**（若用户要立项）：R2-B native reset UI / miniapp 自动 reset E2E（2–4 人日，丢钥用户当前需重登）；`riskRef`（2–4 人日，若需要跨路由复用风险判定）；WebAuthn step-up（若产品要 passkey）。所有身份/安全类改动仍需生产 env 指纹与 `db:credential-check` 核查。
- 生产数据核查建议固化：新库/恢复库/数据平面部署后必须 `pnpm walnut db:credential-check` + `sys_user_identity` 非空 + root/developer 存在性检查；本次事故就是缺这一步（`sys_log_auth` 的 demo 数据造成「曾经能登录」的假象）。
