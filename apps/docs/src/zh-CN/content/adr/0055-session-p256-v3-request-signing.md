# ADR-0055: 每会话 P-256 请求签名（`@walnut/session-key-sdk`）、v3 / v3-pre 协议与 MFA-pending 宽限

> **状态：Accepted（Implementation Progress）**。用户已批准「四端整条签名流程（含未登录）」，并拍板 **B2**（设备级 `pk1-` + `v3-pre`，仅 admin / desktop 未登录签名；native 未登录保持 sign-free）、**MFA-pending 宽限必修**。Round12 实现在分支 `feat/round12-v3-full-flow` 已提交（`f73cfe67` 等；**未合并 / 未发布**）；**当时 `SIGN_V3_MODE` 默认 `off`、v2 仍是生产协议**——该状态已被下方 v3-only 注记取代。
>
> **后续取代（2026-12-21，Round14 收口）**：**请求签 v3-only 已落地** —— `SIGN_V3_MODE` 四态（off / observe / prefer / required）与 v2 / v1 请求验签已删除；`X-Sign-Version` 只接受 `3`；已认证走 v3（`sk1-`），未登录 admin / desktop 走 v3-pre（`pk1-`）；**MFA-pending 改为服务端状态判定 + `pk1-` v3-pre**（不再允许已认证 v2）；`/auth/mfa/*` 与 `/system/user/mfa/totp/*` 为 SignFree，session-key 的 challenge / register / status 为 SignFree + MFAFree；`signVersions` 固定 `{ accepted: [3], recommended: 3, required: true }`（无 `mode`）；`registration.reason` 新增 `mfa_pending`；**40129 保留为 reserved、不 emit**；响应签 v3-only（`resp-v3`）；`@walnut/sign-sdk` 只暴露 `/protocol` `/response`（`/request` 删除）；`auth.response-sign.runtime` catalog 1.5.0 只有 `errorShell` / `anonymous` / `signFree` / `extraPaths`。下文 `SIGN_V3_MODE` / `off` / `required` / v2 宽限等均为时点决策；当前以 [签名与加密体系](../shared/sign.md) 为准。
>
> **现行口径（2026-12-22 审计复核；v3-only 已随 v0.4.0 发布）**：本页正文是 **Round12（2026-12-20）时点快照**，只保留决策取舍；其中 `SIGN_V3_MODE` 四态、v2 / v1 验签、`required` 下 MFA-pending 的 v2 宽限、40129 回退、`resp-v3` 默认 `off` / `RESPONSE_SIGN_ENABLED` 开关、sign-sdk `/request` 子路径均已删除。现行请求签只认 `X-Sign-Version: 3`：已认证走 `sk1-` v3；未登录与 MFA-pending 的 admin / desktop 走 `pk1-` v3-pre（native 未登录 sign-free）；响应签唯一 `resp-v3`；`signVersions` 恒 `{ accepted: [3], recommended: 3, required: true }`。**现行唯一入口：[签名与加密体系](../shared/sign.md)**；下文凡与本节冲突处以本节为准。
>
> **时点**：2026-12-20 21:20（Asia/Shanghai）快照。核心协议 / 原语 / SDK / 服务端 / 已登录四端客户端 / preauth 客户端 / mobile-miniapp 客户端同步 / miniapp 真 DevTools 修复均已交付报告并各自通过定向测试。**独立 review 的 7 项发现已全部修复并验证（跨层）**：V3R-01 服务端 + admin 客户端、V3R-02 SDK + request/admin + mobile/miniapp、V3R-03/04 SDK、V3R-05/07 server、V3R-06 request + admin + mobile/miniapp。**仍无真实浏览器 / 桌面壳 / 真机 v3 E2E，无 v3-server 真 DevTools 联调**；`SIGN_V3_MODE` 默认 `off`、未合并 / 未发布。详细读数与未验边界见 [Round12 交付与验证快照](../reports/round12-v3-validation.md)。不要把未验项当成已验收 / 已上线。
>
> 威胁模型、现行密钥关系与流程图以 [签名与加密体系](../shared/sign.md) 为唯一现行总览；本 ADR 保留决策与取舍。
> **现行事实入口**：实现进度、开关默认值与验证边界以 [签名与加密体系](../shared/sign.md) 与 [V3 / pre-auth 验证快照](../reports/round12-v3-validation.md) 为准；本 ADR 的 `Status` 只表示决策生效。
> **Round12 收尾补记（最终）**：server legacy 已删除（v1 验签、`SIGN_V2_MODE` 双读、旧 `SIGN_TICKET` cookie、旧头、`deriveApiSignKey`）；`X-Sign-Version` 缺失 / 未知 → 40112；v2 是唯一回退版本。响应签 v3 / 错误壳 / 设备绑定已落盘（默认 `off`）；设备身份 SDK 已三端收编（ADR 0056）；`@walnut/sign-sdk` 已拆 `/protocol` / `/request` / `/response`，原语与 `exportKey` 归 `@walnut/crypto-sdk`。下文「工作区 WIP / 未 commit」是 21:20 时点快照，已被本补记取代。

**Date:** 2026-12-20
**Status:** Accepted
**Implementation Progress:** v3-only 已收口（无版本模式、无 v2 回退；40129 reserved；响应签 v3-only；MFA-pending 走 pk1 v3-pre）；Round12 的 review 7/7 修复、设备 SDK 三端收编与 sign-sdk `/protocol` `/response` 拆分仍有效；时点详情见顶部注记。

## Context

v2 的请求签名由 `sessionKey` / `aesKey` 经 HKDF 派生 `kReq`，是双方共享的 HMAC 密钥：服务端保存的材料足以离线重构签名能力。设备 RSA 是 RSA-OAEP 的设备级解密 / 包裹密钥，不是请求签名密钥；`exportKey` 是客户端独占加密根，不参与 v2 签名。

Round11 用户与 lead 追加确认：

1. **四端整条签名流程（含未登录）** 都要纳入 v3 范围；随后拍板 **B2**：未登录签名面只覆盖 admin-web / admin-desktop（desktop 共用 admin 构建），用设备级 P-256 `pk1-` + `v3-pre`；miniapp / mobile 未登录按 `@NativePreAuth` **保持 sign-free**（不做 B-native）。
2. **MFA-pending 宽限必修**：`SIGN_V3_MODE=required` 下 `/auth/mfa/*` 是「有 AT + MFAFree + 仍需签名」，而 session-key `register` 不允许 MFA-pending；若 `required` 简单拒绝所有已认证 v2，会把首次 MFA 登录锁死。需要**有界、服务端状态驱动**的 v2 宽限（§4.7）。
3. Round11 独立 review（P1-3 / P2-3 / P2-5）指出原文只覆盖已登录 v3、工作量未包含 pre-auth、设备 SDK 状态表述不一致；本修订一并纠正。
4. 用户要求新增 `@walnut/session-key-sdk`，按四端完整交付，不做单端生产试点；先 ADR，再实现。

## Decision

### 4.1 `@walnut/session-key-sdk` 与会话密钥（已建包）

新增并实现 `@walnut/session-key-sdk`：只负责**每会话 P-256（ES256）密钥对生命周期、challenge + PoP 登记、v3 请求签名与清理**；不做登录 / OPAQUE / CAP / MFA、会话状态机 / refresh 单飞、HTTP 重试、响应签、设备 RSA/PoP/R2-B 或 UI。包内不复制 canonical，只消费 `@walnut/sign-sdk/protocol` 与 `@walnut/crypto-sdk/p256`。

- 登录后由客户端 CSPRNG 独立生成 P-256 密钥对（**不派生自 `exportKey` / `sessionKey`**；不替换设备 RSA；服务端只见公钥）；每 `sid` 一把，服务端把公钥存入会话记录（`sessionKeys`：`sid ↔ kid ↔ SPKI`），**不新增 DB 迁移**。
- 采用 **`sid` map 绑定**，不引入 AT/RT `cnf` claim；AT-only 不能重登记；登记用 challenge（120s）+ PoP，仅 fresh-login（5 分钟内）且当前无旧 key 可登记；丢钥走重新登录；`rotate` 提供候选 120s 旧钥宽限。
- 当前 **只有 `sk1-` 会话密钥**；设备级 `pk1-` 是 pre-auth 独立记录（§4.3），两者不互换、不与 `device-identity-sdk` 合并。

### 4.2 v3 请求签名（已登录，`sk1-`）

> **现行口径**：v3 canonical 独立于 v2；响应签为 `resp-v3`（仍 HMAC `kResp`，`kid` 仍 `e<epoch>`、不是 `sk1-`）。段内「响应签继续 HMAC `kResp`（v2 协议）」的 `v2` 仅指遗留的 HKDF 域名 / wire-body 归一 helper，不代表协议版本。

复用现有 `X-Timestamp` / `X-Nonce` / `X-Sign-Version` / `X-Sign` 四个头：`X-Sign-Version: 3`、`X-Sign: v3.<sk1-kid>.<签名>`；canonical = v2 的 10 字段 + `sid`（共 11 字段）；时间窗 past 120s / future 60s、一次性 nonce（`SECURITY:SIGN:NONCE:V3:<kid>:<nonce>`，240s）、`X-Sign-Ticket` 语义与 v2 对齐。字段信封、设备 RSA、ticket、CAP / Risk / RBAC 不变。

- 响应签继续 **HMAC `kResp`（v2 协议）**，不改非对称响应签。v3 请求上下文以 `factor='session-key'` 进入既有响应签拦截器，响应 `kid` 用请求 `X-Timestamp` 推导的 `e<epoch>`（**不是 `sk1-`**）；真实 HTTP 已用客户端独立 `kResp` 验签通过。
- 验签失败 / 状态错误映射为 §4.6 的 40125–40129；`off` 时 v3 请求 → 40129。

### 4.3 未登录 pre-auth B2（`pk1-` / `v3-pre`）

> **已被 Round14 取代的时点内容**：段内 `off` → 40129、`observe` / `prefer` 接受 v3-pre 且「匿名 v2 仍可用」、`required` 下匿名 v2 → 40125 `preauth_key_required` 等模式描述均已删除。现行：`v3-pre` 只用于未登录与 MFA-pending 的 admin / desktop（`pk1-`），native 未登录保持 sign-free；具体错误码触发以 [签名与加密体系](../shared/sign.md) §1.2 / §4 为准。

- **范围**：只给 **admin-web / admin-desktop 未登录**、且原本就需要签名的请求使用 `v3-pre`；miniapp / mobile 未登录保持 sign-free；`refresh`、Google / OAuth / SSE、微信登录、CAP、设备引导、能力查询等 sign-free 端点不新增签名。
- **设备级 `pk1-`**：客户端生成独立 P-256 keypair（与 `sk1` 槽分离、Web 侧 WebCrypto non-extractable + IDB）；服务端记录 `SECURITY:SIGN:PREAUTH_KEY:<deviceId>`，TTL 30 天（与设备 RSA 对齐，不滑动）。
- **登记复用**：不新增端点、不新增头、不新增 DB 表。既有 `POST /security/sign/challenge` / `POST /security/sign/initial` 增加可选 `preAuthKey`；与 RSA PoP 同一次 challenge / 锁 / 先验后写，P-256 PoP 原文域为 `walnut-preauth-key-pop-v1`（binding deviceId / kid / alg / spkiSha256 / challengeId / nonce / issuedAt / expiresAt），失败仍 40099 且不写状态。challenge 响应追加 `issuedAt`（追加式，旧客户端忽略）。
- **`v3-pre` 请求**：`X-Sign-Version: 3` + `X-Sign: v3.<pk1-kid>.<sig>`；canonical 首行 `v3-pre`，11 字段用 `deviceId` 代 `sid`（其余字段与 v3 同序）；`deviceId` 只取 `resolveSignDeviceSource`（浏览器只认签名 `DEVICE_ID` cookie）；nonce 命名空间 `:V3P:`（240s）。已认证只接受 `sk1-` / `v3`，未认证只接受 `pk1-` / `v3-pre`；前缀与主体不匹配 → 40126。
- **生命周期**：R2-B reset / RSA 换钥清旧 `pk1-`；同 RSA `force` 可补登记 / 替换；`off` → 40129；`observe` / `prefer` 接受 `v3-pre`（匿名 v2 仍可用）；`required` 下匿名 v2 → 40125 `preauth_key_required`。pre-auth 响应**不签** `X-Response-Sign`（与匿名 v2 一致）。
- 复用错误码 40125 / 40126 / 40129 / 40113，不新增 40130–40132；`meta.reason` 增加 `preauth_*` 受控词。当前未实现独立 `pk1-` rotate / retiring grace。

### 4.4 接口（已落盘，不新增 DB 迁移）

- **会话 key**：`POST /auth/session-key/{challenge,register,rotate}`、`DELETE /auth/session-key`、`GET /auth/session-key/status`。均为 `@AuthenticatedOnly` + 设备绑定（`resolveSignDeviceSource`），realm 接受 admin / app、四端可用；身份取 AT，设备取服务器解析（不信任 body / 头里的 userId / sid / deviceId）。`challenge` / `register` / `status` 为 SignFree（仍要求 AT + 设备绑定）；`rotate` / `revoke` 走正常签名链。`challenge` / `register` / `rotate` 挂每 handler 20 次 / 60s / IP 的限流桶。
- **pre-auth**：复用 `POST /security/sign/challenge` 与 `POST /security/sign/initial` 的可选 `preAuthKey` 字段（`kid` / `alg` / `publicKey` / `signature`），challenge 响应追加 `issuedAt`；不新增端点 / 头 / 表。
- **状态**：会话记录增加 `sessionKeys`（`state` / `activeKid` / keys / retiring 等）；pre-auth 记录在 `SECURITY:SIGN:PREAUTH_KEY:<deviceId>`（30d）。当前没有独立 `pk1-` rotate 端点。

### 4.5 会话密钥生命周期（已落盘）

> **现行口径**：`revoke` 后后续 v3 → 40127（需重新登记 / 重登）；段内「`v2` 会话仍可用」已不成立（v2 已删）。

- 登记：仅 fresh-login（`session.createdAt` ≤ 5 分钟，refresh 不续期）且当前无旧 key；challenge 120s 一次性 `GETDEL` + PoP（用会话私钥签名）；成功后 `state=active`；AT-only 不能登记；丢钥走重新登录。
- 轮换：`rotate` 需要新钥 PoP + 旧钥 proof；旧 kid 在 **120s** 宽限内仍可验签（`retiring` + `retireAt`），新钥随后 active；同一 sid 的 challenge / register / rotate 有 per-sid 锁；`revoke` 后 `state=revoked`、后续 v3 → 40127、v2 会话仍可用（幂等）。
- 清理：登出 / 撤销 / 踢出时清本地私钥与服务器 `sessionKeys`；refresh 同 sid 不换 key；客户端登出 best-effort `DELETE /auth/session-key`。

### 4.6 错误码（新增 40125–40129；行为分类不可合并）

> **现行错误码（Round14 收口后；下表 `off` / `observe` / `prefer` / `required` 语境已删）**：版本缺失或非 `3` → 40112；时间窗越界 → 40113；无可用 key → 40125（`no_session_key` / `preauth_key_required`）；签名 / 信封 / 版本头 / kid / nonce / body / deviceId 或 MFA-pending 状态不满足 → 40126；key 终止 / 登记冲突 → 40127；challenge / PoP 错 → 40128；**40129 reserved、无 emit 路径**。客户端分类以 [错误码总览](/content/errors/) 与 [签名与加密体系](../shared/sign.md) §1.2 / §4 为准。

- **40125 `UNAUTHORIZED_SESSION_KEY_REQUIRED`**：`required` 下已认证 v2（非宽限）→ `v3_required`；`required` 下匿名 v2 / 缺 pre-auth key → `preauth_key_required`；v3 请求但会话无 key → `no_session_key`。客户端 ensure / 登记后**重签一次**；不降级 v2。
- **40126 `UNAUTHORIZED_SESSION_KEY_INVALID`**：v3 / v3-pre 信封、版本头、kid、nonce、签名、body、deviceId 等无效。客户端用同一 key 新 timestamp + 新 nonce **只重签一次**；不换 key、不失效设备材料、不降级、不清会话。
- **40127 `UNAUTHORIZED_SESSION_KEY_REVOKED`**：key 已撤销、登记冲突、非 fresh-login、rotate 状态不允许等；canonical 为终态（清 key + 清会话 → 重登）。
- **40128 `UNAUTHORIZED_SESSION_KEY_CHALLENGE_INVALID`**：challenge 不存在 / 过期 / 已用 / 绑定不符、kid 与 SPKI 不一致、alg 非 ES256、PoP 签名错、rotate 旧钥 proof 错。客户端重新 challenge + 重签 PoP 重试一次；请求层按 business。
- **40129 `UNAUTHORIZED_SIGN_VERSION_UNSUPPORTED`**：客户端发 v3 但服务端 `SIGN_V3_MODE=off`；仅 `auto` 客户端查 status 后**回退 v2 重放一次**；`force=3` / `required` 下报错。
- 复用：v3 / v3-pre 时间窗越界 → **40113**；未知版本 → 既有 **40112**；v2 的 40112/40113 语义不变；`required` 下 v1 一律 40112（**V3R-05 已修**）。
- **review 修复状态（21:20 最终）**：**7 项均已修并验证（跨层）** —— V3R-01 服务端（task-107：MFA-pending 改服务端状态；单测 6 + sign.guard 57 + 真实 HTTP 8/8）与 admin 客户端（task-110：删除 `mfaVerified` 预判，status → ensure；post-MFA untrusted 可登记；MFA gate 40114/40115 才 skipped）；V3R-02 SDK 侧（task-108）+ request/admin（task-110：`40127 + rotation_in_progress` → business 不终态；同时修复 admin rotate 同源 signer 死锁）+ mobile（task-111）+ miniapp（task-112）；V3R-03（rotate 歧义保留候选 + `rotate-ambiguous`；dist 14/14）；V3R-04（pending + active 自动对齐；dist 14/14）；V3R-05（required 下 v1 封堵 + mode 归一）；V3R-06 request + admin（task-110：`sentSignVersion`，40112-on-v3 → fallback，不失效材料）+ mobile/miniapp（task-111/112：旧服务端探针失败粘性切 v2；required 不降级）；V3R-07（throttle 仅 challenge / register / rotate）。**仍无真实浏览器 / 桌面壳 / 真机 v3 E2E。** 详见 [Round12 验证快照](../reports/round12-v3-validation.md)。

### 4.7 MFA-pending 宽限、灰度开关与回滚

> **已作废（Round14 收口；现行口径见 [签名与加密体系](../shared/sign.md) §1.2 / §4）**：`SIGN_V3_MODE` 四态与回滚矩阵已删除 —— **没有** v2 / v1 请求验签、模式开关、`observe` / `prefer` 灰度、`off` 回退或 40129 回退路径；请求签只接受 `X-Sign-Version: 3`。
>
> - **MFA-pending**：不再走「已认证 v2 宽限」，改为**服务端状态判定 + `pk1-` v3-pre**：`sessionKeys.state === 'none'` + 会话 `createdAt` 起 ≤5 分钟 + 已启用 MFA 且本会话 verified cache 未命中 + 非 native 载体；`active` / `revoked` / 超窗 / 缺会话 / cache 命中 / cache 读失败 → 40126（`meta.pending` 给受控原因）。**不看 AT `mfaVerified`**。`signVersions` 恒 `{ accepted: [3], recommended: 3, required: true }`，无 `mode`；`registration.reason` 可含 `mfa_pending`。MFA 收尾端点（`/auth/mfa/*`、`/system/user/mfa/totp/*`）为 SignFree；`challenge` / `register` / `status` 为 SignFree + MFAFree。
> - 下表（`off` / `observe` / `prefer` / `required` 矩阵）、「灰度 / 开关与回滚」与「四端交付顺序」均为 Round12 时点设计，不是现行行为。

**MFA-pending 宽限（`required` 下唯一允许已认证 v2 的例外；最终目标语义）**

`SIGN_V3_MODE=required` 下，已认证 v2 仅当**服务端状态**同时满足以下条件才放行（不满足 → 40125 `v3_required`）：

1. 该会话 `AuthSession.sessionKeys.state` 为 `none`（尚未登记 `sk1`；`active` / `revoked` 一律拒）；
2. `now - session.createdAt <= 5min`（`SIGN_V3_REGISTER_FRESH_MS`；refresh 不续期）；
3. 本会话 MFA 尚未完成：读 MFA verified cache 未命中；未启用 MFA（`mfaSetup === false`）时无 pending 阶段，保留 fresh + state none 的短暂登记窗口；
4. 读会话 / verified cache 失败或服务依赖不可用 → **fail-closed**（不放行）。

**不得**用 AT 的 `mfaVerified` 判断 MFA-pending —— 它的语义是设备信任 `isTrusted`，不是「本会话 MFA 已完成」；MFA 通过但 `trusted=false` / 备用码会话仍会得到 `mfaVerified=false`。客户端也不应以该 claim 决定是否登记 `sk1`；应依据 `GET /auth/session-key/status` / 显式信号。

> **修复状态（重要）**：Round12 独立 review **V3R-01（P1）** 发现 review 时工作区实现只看 `mfaVerified` claim、未读 session 状态 / fresh 窗口，导致已通过 MFA 的不可信设备 / 备用码会话可长期走 v2。**服务端已修（task-107 报告）**：SignGuard 改读 `AuthSession` + 本会话 MFA verified cache，`mfaVerified` 不再作为宽限依据；40125 `meta` 追加受控 `graceReason`；单测（mfa-pending 6 + sign.guard 57）与真实 HTTP 8/8 覆盖「post-MFA untrusted → 40125、active + untrusted → 40125、fresh pending → 20000、seed verified cache 后 → 40125」；未加显式 `mfaPending` claim。**客户端 helper 已修（task-110）**：admin 删除 `isMfaPendingAccessTokenPayload` 预判，对有效 sid 先 status → ensure；MFA guard 拒绝（40114/40115）才 skipped；post-MFA untrusted 可登记；不再读 AT `mfaVerified`。**无真实 TOTP 前端全链路 E2E**。

**灰度、开关与回滚**

- 单一 `SIGN_V3_MODE=off|observe|prefer|required`（**默认 `off`**；`SIGN_V2_MODE=off` 强制 v3 `off`；未知 / 非法 → `off`）。行为矩阵：

| 模式          | 匿名 v2                      | 匿名 v3-pre         | 已认证 v2                                            | 已认证 v3                      |
| ------------- | ---------------------------- | ------------------- | ---------------------------------------------------- | ------------------------------ |
| `off`（默认） | 通过                         | 40129 `v3_disabled` | 既有 v2 规则                                         | 40129 `v3_disabled`            |
| `observe`     | 通过                         | 接受                | 通过                                                 | 接受                           |
| `prefer`      | 通过                         | 接受                | 通过                                                 | 接受（status `recommended=3`） |
| `required`    | 40125 `preauth_key_required` | 接受                | 非 MFA-pending 宽限 → 40125 `v3_required`；宽限 → v2 | 接受（无 key → 40125；等）     |

- 反向回滚 `required → prefer → observe → off`；`off` 时客户端 v3 请求收 40129 → auto 自动切 v2。**不要**靠删 key / 清会话回滚。`required` 的固有代价：旧 admin 标签页 / 旧桌面壳的匿名或已认证 v2 会被 40125 拒绝，必须重载拿新构建；开启前需确认 admin / desktop 新构建已覆盖。
- 观察窗口建议 ≥7 天（登录成功率、40125/40126/40129、registration 失败率、延迟）；**本轮没有开启 observe / prefer / required，没有生产流量切换**。
- 四端交付顺序：后端 → admin-web（desktop 共用构建）→ miniapp → mobile；不设单端生产试点，但每端验收 / 未验边界分别记录（§8）。

### 4.8 范围外

非对称响应签（`resp-v3` 是 HMAC 增强，另见 [签名与加密体系](../shared/sign.md)）；设备 key 绑定 / 设备证明；DPoP / RFC 9421 / mTLS；完整在线自动轮换 / 多端恢复；SDK 四端全量迁移与 legacy 清理（以当前代码与 [架构待办](../monorepo/architecture-todo.md) 为准）。

## Implementation Progress（Round12 快照）

> **时点**：以下为 Round12 收尾读数（2026-12-20/21），非现行状态；v3-only 收口后的现状与未验边界见 [签名与加密体系](../shared/sign.md) 与 [架构待办](../monorepo/architecture-todo.md)。

> 状态口径：**已实现** = 代码已落盘且有报告中的定向测试；**未验证** = 没有真实运行端 / 真机证据。所有代码在工作区，**未提交、未发布**；默认 `off`。时点 2026-12-20 21:20；review 7 项均已修并验证。

| 范围                                         | 状态                                   | 关键落盘 / 读数（2026-12-20 各报告）                                                                                                                                                                                                      |
| -------------------------------------------- | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@walnut/contract`                           | 已实现                                 | 40125–40129、`/auth/session-key/*`、v3 / v3-pre 常量、模式与 reason 词表；10 files / 234 tests                                                                                                                                            |
| `@walnut/crypto-sdk` P-256                   | 已实现                                 | WebCrypto `/p256` + `@noble/curves` 2.5.1 纯 JS `/p256-purejs`；SPKI / 指纹 / raw 64B ECDSA；`@noble/hashes` 2.5.1；9 files / 125 tests；verify-bundle P-256 62 checks 通过；**未做独立密码学审计 / 真机性能**                            |
| `@walnut/sign-sdk/protocol`                  | 已实现                                 | v3 canonical / envelope / PoP + v3-pre / pre-auth PoP / `pk1-`；10 files / 162 tests；v2 不回归                                                                                                                                           |
| `@walnut/session-key-sdk`                    | 已实现；review 7 项均已修              | 新包，`createSessionKeyManager`、store / transport / P-256 port；**49/49 tests**、dist 对抗 14/14；V3R-03（歧义保留候选）/ V3R-04（pending+active 自动对齐）已修，V3R-02 SDK 侧分类已修；**V3R-02 请求层 / admin 分流已修（task-110）**   |
| server：session-key + SignGuard v3 + preauth | 已实现；V3R-01/05/07 已修              | 5 个 session-key 端点；v3 / v3-pre 验签；challenge/initial `preAuthKey`；修复后：unit 77/77、`session-key-v3.api-spec` 8/8、`sign-v3-preauth.api-spec` 6/6、旧安全回归 44/44、架构 344 passed / 1 skipped；types / build / 定向 lint 通过 |
| admin-web / admin-desktop                    | 已登录 v3 + preauth 已实现             | admin **70 files / 613 tests**、client **24 / 139**；已登录 v3 真实 WebCrypto + 真实 HTTP 1/1；preauth 真实 WebCrypto + 真实 HTTP 3/3（task-106 报告）；desktop 共用 admin 构建，**桌面壳未跑 E2E**；**无真实浏览器 preauth E2E**         |
| miniapp                                      | 已登录 v3 已实现                       | 76 files / 759 tests；runtime 9 files / 31 tests（真实编译产物）；主包 1687.6 KB / 2048 KB；**无 v3-server 真 DevTools E2E**；压缩产物 boot 与暖会话自动恢复导航已由 task-105 修复并真 DevTools 复验 7/7（minified v3 + 基线后端）        |
| mobile-app                                   | 已登录 v3 已实现                       | 56 files / 537 tests；真实 P-256 + 本地 HTTP fake backend；**无 v3 AVD / 真机 E2E**；WebCrypto + IDB / Keystore 真持久化未验                                                                                                              |
| 真机 / 真运行端基线                          | 已跑 **v3 前** 基线 + miniapp 修复复验 | HEAD `8fb49160`：Web smoke 11/11、Web risk 3/3、miniapp 真实 DevTools R2-B 通过（暖会话自动导航 / minify boot 缺口已由 task-105 修复并复验 7/7）、mobile AVD 6/6；desktop 壳 / 真机未跑；**都不是 v3 证据**                               |
| 只读运维总览（第二轮，独立于 v3）            | 已实现                                 | `GET /app/monitor/ops/overview` + 服务监控页顶部区域；server 21 unit + 3 API、admin 13、授权 12/12；**真实登录后页面 / 真实轮询未验**；复用 `app:monitor:server:system`，零 seed                                                          |

## Verification readings 与未验边界

> **时点读数**：本节的「未合并 / 默认 off / 无 v3 真端 E2E / `required` 不可上线」等为 Round12 时点判断，已被 Round14 收口与 v0.4.0 发布更新；现行未验边界以 [签名与加密体系 §7](../shared/sign.md) 与 [架构待办](../monorepo/architecture-todo.md) 为准。

**读数（各报告时点，不能替代 lead 合并后的全量复跑）**：

- 协议 / SDK：contract 234、sign-sdk 162、crypto 125、session-key-sdk **49**（含 review 回归；dist 14/14）、request **13 files / 275 tests**。
- 服务端：修复后 unit **77/77**、`session-key-v3.api-spec` **8/8**（含 post-MFA untrusted / active / fresh pending / v1-under-dual）、`sign-v3-preauth.api-spec` **6/6**、旧安全 API 回归 **44/44**、架构 344 passed / 1 skipped；`types:check` / build / 定向 lint 通过；OpenAPI 无需重生成（无 DTO / wire / 路由变化）。
- 客户端：admin **70 files / 613 tests**、client **24 / 139**、request **13 / 275**、miniapp **76 / 759** + runtime **9 / 31**、mobile **56 / 537**；各端 types / lint / build（admin / miniapp / mobile）通过；已登录 v3 真实 WebCrypto + 真实 HTTP 1/1；preauth 真实 WebCrypto + 真实 HTTP 3/3；admin build 50.52s。
- 真机基线（HEAD `8fb49160`、**v3 前**、独立 clean worktree）：Web smoke 11/11（5.0m）与 risk 3/3（1.6m）；miniapp 真实微信 DevTools + 真后端 R2-B（自动 reset → 40119 → 内联 MFA → 首次登记 → done）走通，但暖会话未自动跳恢复页、`wv build --minify` 产物 boot 失败；**这两项由 task-105 修复并在真 DevTools 复验 7/7**（minified v3 + 基线后端；v3-server 真联调未验）；mobile 真 AVD + 真 APK R2-B 6/6。

**未验 / 不等于通过**：

- **没有 v3 的真运行端 E2E**：已登录 v3 只在单测 + 真实 HTTP API / admin 混合签名器定向验证；miniapp / mobile 的 v3 是 fake backend / 模拟器；真实 DevTools / AVD 的 v3 登录 → ensure → refresh → 40125–29 → 登出未跑。
- **没有真实浏览器 / Electron 的 preauth 端到端证据**：task-106 已用真实 WebCrypto + 真实 HTTP（admin 实际代码）3/3 验证，但「冷启动 → preauth 登记 → 未登录 v3-pre → 登录 → sk1 v3 → 登出保留 pk1 → 再 v3-pre」的真实 Chromium / desktop 流程未跑；desktop 壳未验。
- **review 7 项已全部修复并验证**（task-107 / 108 / 110 / 111 / 112）：V3R-02（SDK + request/admin + mobile/miniapp）、V3R-06（request + admin + mobile/miniapp，旧服务端以 adapter / fake server 模拟）、V3R-01（服务端真实 HTTP + admin 单测）；但**无真实浏览器 / 桌面壳 / 真机 v3 E2E**，旧 Round11 服务端回滚 / 真 TOTP untrusted 前端全链路未联调；`required` 仍不可宣称已上线。
- desktop Electron 壳、Web 端 R2-B 旧钥 reset UI、miniapp 真机 / 真实微信客户端 / 冷启动 / 静默重登、mobile old-key 自动 reset / 真机 Keystore / Maestro 等未验。
- 多标签真实并发、真实 40112-on-v3 回退、rotate `rotation_in_progress` 跨层（admin + request + SDK + server 的真实 HTTP 联调）尚无单一端到端回归（SDK / request / admin / mobile / miniapp 各有跨层或 fake server 测试，server 有真实状态机 API spec）；MFA-pending 服务端已有真实 HTTP 回归，客户端 helper 已修（task-110），无真实 TOTP 前端 E2E。

## Workload / 成本

> 时点估算（Round12）；`@walnut/sign-sdk` 子路径现只有 `/protocol` `/response`，其余只作历史成本记录。

| 工作包                                                              | 估算                           | 说明                                                                                                                                                        |
| ------------------------------------------------------------------- | ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 已登录 per-session P-256 v3（四端 + server + 新 SDK + 测试 / 集成） | **23–38 人日（预期约 30–32）** | Round11 P-256 WBS；`shared/sign.md` 旧「20–40」已作废，统一引用本行                                                                                         |
| 未登录 pre-auth B2（admin/desktop + server + protocol + 测试）      | **13–23 人日（预期约 16–18）** | B2 拍板后增量；不含 native 未登录签名                                                                                                                       |
| **整条签名流程合计（v3 + preauth）**                                | **36–61 人日（预期约 46–50）** | 不含非对称响应签、设备身份 SDK、legacy 清理与 SDK 四端全量迁移                                                                                              |
| 只读运维总览（第二轮，另一工作包）                                  | 1.0–1.5 人日                   | 已实现（MVP A）；真实页面冒烟未做                                                                                                                           |
| 响应签增强 / 错误壳 / SignGuard 拆分（第二轮蓝图）                  | 13.5–18.5 人日                 | 已落盘（默认关闭）；现行结构见 [签名与加密体系](../shared/sign.md)                                                                                          |
| SDK 拆分 / legacy 删除 / 四端全量迁移（SDK 审计）                   | 9–14 人日                      | 进行中 / 以当前代码为准；`@walnut/device-identity-sdk` 已建包（ADR 0056），三端收编见 [架构待办](../monorepo/architecture-todo.md)                          |
| 安全边界 / 仍需排除                                                 | —                              | 不解决 XSS / 被控端 / 服务端被完全攻陷、RT 盗用、传输层、权限 / 风控 / 限流；不构成不可否认签名；`required` 防降级只在服务端显式模式 + 客户端不静默回落成立 |

## Consequences

> **后续（Round14 收口 / v0.4.0）**：v3-only 已合并并随 v0.4.0 发布；以下「尚未合并 / 发布」「`SIGN_V3_MODE=off`」「`required` 尚不可宣称可上线」均为 Round12 时点，已不成立。现行请求签 v3-only（仅 `sk1-` / `pk1-`），响应签唯一 `resp-v3`；未验边界与线下证据状态见 [签名与加密体系 §7](../shared/sign.md)。

- 四端 + 服务端 + 新 SDK 的完整改造已从设计进入实现；但**尚未合并 / 发布**，`SIGN_V3_MODE=off` 下行为不变；`required` 尚不可宣称可上线 —— review 7 项均已修并验证，但仍缺真实浏览器 / 桌面壳 / 真机 v3 E2E、旧服务端回滚联调与 `observe` / `prefer` 灰度观察。
- 收益只在 `required` 稳态、已登录与（admin/desktop）未登录 v2 都被拒后完整成立：降低「服务端静态材料可伪造请求」的面；**不解决** XSS / 被控端 / 服务端被完全攻陷、RT 盗用、响应签、传输层、权限 / 风控 / 限流；不构成不可否认签名。
- 新依赖供应链：`@noble/curves` / `@noble/hashes` 2.5.1（MIT、无 native / 无 postinstall）仅经 `/p256-purejs` 子路径引入；主入口 / 主 IIFE 不含 `@noble/*`；未做独立密码学审计与全仓依赖审计。
- pre-auth 的 `pk1-` 在 WebCrypto 下 non-extractable，miniapp / mobile 未登录不签；设备级 `pk1-` 的换钥 / 清理已覆盖 R2-B reset 与 RSA 换钥，但设备删除 / 封禁路径未逐一加清理（30d TTL 兜底）；字段 `rsaFingerprint` 仅写未校（review 低置信观察）。
- legacy 兼容面与 SDK 归属以当前代码与 [架构待办](../monorepo/architecture-todo.md) 为准；`@walnut/device-identity-sdk` 已建包（ADR 0056），三端收编进度不写在本 ADR。
- 后续触发：合并 → 真实浏览器 / DevTools / AVD / 桌面壳的 v3 端到端验收（含真实 v3-server、旧服务端回滚、多标签、TOTP untrusted）→ 可选 `observe/prefer` 观察（≥7 天）→ 再评估 `required`；设备 SDK 与 legacy 清理另批。

## Alternatives considered

- **继续加固 HMAC v2**：换算法 / 加盐 / 更多 HKDF 分域仍是双方共享，服务端静态材料仍可离线签；拒绝。
- **用设备 RSA 直接签请求**：设备 RSA 是 RSA-OAEP 解密 / 包裹用途，不能签名；且它是约 30 天设备级密钥，不是每会话、不能随登出 / 撤销失效；拒绝。
- **从 OPAQUE `exportKey` 派生会话密钥**：`exportKey` 在 OPAQUE 下跨登录稳定（其他登录方式每次随机），会得到长期 / 生命周期不一致的密钥，并把加密根与签名根耦合；拒绝，改为客户端独立生成每会话密钥。
- **先做单端生产试点 / 只做 Web+Desktop**：用户已明确要求不做单端试点，按四端完整交付；拒绝。
- **未登录也做 B-native（miniapp / mobile 也签）**：需另做 native P-256 签名/存储/恢复，+8–14 人日且扩大范围；用户拍板未登录只 admin / desktop、native 保持 sign-free；拒绝本轮纳入。
- **允许 MFA-pending 先登记 `sk1` 来绕过死锁**：违背 AT 盗用防护（攻击者可占位）；拒绝；改为有界状态宽限。
- **直接上 DPoP / RFC 9421**：标准互通 / 外部 API 的收益不成立，且需先有会话密钥底座；先做自研 v3，标准协议保留条件触发；拒绝在本项引入。
- **独立 `riskRef` / 非对称响应签**：与本项正交，另项评估 / 排期；不在本 ADR 范围。

## Related

- [签名与加密体系（唯一现行总览）](../shared/sign.md) —— 密钥关系、v3 / v3-pre 数据流与现行边界。
- [Round12 交付与验证快照](../reports/round12-v3-validation.md) —— Round12 时点快照（已被 v3-only 取代）：测试读数、真机基线、review 修复状态与未验清单。
- [ADR 0054](./0054-request-signing-hardening-v2-and-device-proof.md) —— v2 与设备证明方向（本文继承其边界，不回溯修改）。
- [ADR 0053](./0053-client-sdk-four-packages-and-session-key-policies.md) —— 现有客户端 SDK 与会话 / 密钥边界。
- [ADR 0056](./0056-device-identity-sdk.md) —— 设备身份 SDK（已建包；三端收编以当前代码为准）。
- [设备与请求安全](../backend/permissions/request-security.md) / [认证与权限错误码目录](../backend/permissions/error-codes.md) / [四端错误码决策矩阵](../backend/permissions/error-code-matrix.md)。

## Round12 第二批 ① 追记（响应签增强；2026-12-21，工作区 WIP）

> **已被 Round14 收口取代**：`resp-v3` 已为唯一响应信封，客户端恒发 `X-Response-Sign-Version: 3` + `X-Nonce`（缺则由 runtime 补发）；`RESPONSE_SIGN_ENABLED`、响应签模式开关、`prefer`→`required` 灰度、Policy Center `v3:'off'` 默认均已删除；`auth.response-sign.runtime` catalog 1.5.0 仅保留 `errorShell` / `anonymous` / `signFree` / `extraPaths` 四个非模式扩展，任何字段都不能关闭或降级会话 v3 响应签。以下为 Round12 第二批时点记录；现行见 [签名与加密体系](../shared/sign.md) §1.3。

> 本 ADR 的 v3 / v3-pre 决策不变。**响应签增强已实现但默认关闭**（服务端 `auth.response-sign.runtime.v3='off'`；四端 `*_RESPONSE_SIGN_V3_MODE='off'`）；**不是非对称响应签**，仍 HMAC。

- **`resp-v3`**：`X-Response-Sign-Version: 3`（accept 请求头）协商；`X-Response-Sign: v3.<e-epoch>.<hmac>`；raw 在既有 `resp-v2` 字段（request nonce / status / bodyHash）之外**新增 METHOD + 归一化业务 path**（仍不绑 query；不 URL 解码；`kid` 仍 `e<epoch>` 不是 `sk1-` / `pk1-`）；`kResp` 公式与 `v2` 完全不动，旧端零变化。
- **错误壳**：仅 accept-v3 + 已验证上下文（Sign 守卫通过后写入 `walnutSignV2`）+ `policy.errorShell` + **4xxxx 安全壳**（`data===null` / 整数 4xxxx / `msg` string / 无 `_devMsg`·stack·trace）；5xxxx / 不安全壳 / 非 2xx / 匿名 / sign-free 错误壳不签。客户端错误壳 verify-if-present（缺头走原流程；带头验不过 40099 且先于 `resolveCodePolicy` / replay）。
- **设备绑定（R4）**：`kRespDevice`（`walnut-reqsign-v2:anon:resp:<epoch>`，aesKey 域）+ 匿名 single-factor / v3-pre 匿名白名单 + sign-free（refresh / signout）白名单；仅成功响应；`prefer` 有头才验、`required` 缺头 fail-closed。**设备级、非用户级、不是加密、不替代请求签**（sign-free 请求仍无认证）。
- **Policy Center**：新增安全族 `auth.response-sign.runtime`（enforce-only、可编辑、只追加 `extraPaths`、不删共享白名单；目录 `1.4.0` + 数组 `itemPattern`）；15s 内存 TTL + 单飞 + 读失败 baseline；仅 accept-v3 才读；`RESPONSE_SIGN_ENABLED` 仍为唯一 env kill switch；`RESPONSE_SIGN_EXTRA_PATHS` 保留一个版本。
- **默认 / 灰度**：服务端 policy `off`、四端模式 `off`；灰度顺序 policy `prefer` → 端 `prefer` → 端 `required`；回滚反向。`prefer` 不防 accept 头被剥离（退回 v2 现状）；`required` 才关闭降级。
- **边界 / 未验**：不以「有错误壳签 / 设备签」宣称响应能防主动中间人（错误壳 best-effort；匿名 / sign-free 仅设备级）；无真实四端 v3 响应签 E2E；R4 匿名仅单测、R4 无 v3-pre 真实 HTTP 成功用例；错误壳安全壳签 v3 无 production/stage 真实 HTTP（集成环境为 development，只验 `_devMsg` 安全闸）；Policy Center 变更传播 / 回滚演练仅单测。完整细节见 [签名与加密体系 §10](../shared/sign.md) 与 `response-sign-v3-report.md`。
