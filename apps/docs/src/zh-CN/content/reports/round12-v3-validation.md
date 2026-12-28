# Round12 交付与验证快照（V3 / pre-auth / 运维总览 / 真机 E2E）

> **这不是发布说明，而是一份带时点的交付快照**。口径：分支 `feat/round12-v3-full-flow`、HEAD `8fb49160` + **未提交工作区**（Round12 WIP），时点 **2026-12-20 21:20（Asia/Shanghai）**。报告在 `verification-artifacts/2026-12-21-round12/reports/`（gitignored）。**未 commit / 未 push / 未发布**；默认 `SIGN_V3_MODE=off`，v2 仍是生产默认协议。
>
> **已收到的报告**：`v3-core-review.md`（20:22，review 基线）；`session-key-sdk-review-fixes.md`（20:32，V3R-02 SDK 侧 / 03 / 04）；`v3-review-server-fixes.md`（20:36，V3R-01 服务端 / 05 / 07）；`v3-client-web-preauth-report.md`（20:38，pre-auth 客户端）；`v3-review-client-fixes.md`（20:56，V3R-02/06/01 request + admin）；`miniapp-e2e-fixes.md`（21:03，暖会话自动恢复导航 + minify boot 根因 / 修复 / 真 DevTools 7/7）；`v3-review-native-client-sync.md`（21:18，mobile task-111 + miniapp task-112 同步）。**独立 review 7 项已全部修复并验证（跨层）**；**没有任务在途**。仍无真实浏览器 / 桌面壳 / 真机 v3 E2E，无 v3-server 真 DevTools 联调；`SIGN_V3_MODE` 默认 `off`。不要把无真实端到端证据写成已验收。
>
> 现行总览看 [签名与加密体系](../shared/sign.md)；决策与取舍看 [ADR 0055](../adr/0055-session-p256-v3-request-signing.md)。
>
> **已被取代（2026-12-21）**：本页是 Round12 时点快照 —— 文中 `SIGN_V3_MODE` 默认 `off`、v2 生产默认 / 唯一回退、`resp-v3` 默认 `off`、40129 回退与 `/request` 子路径均为当时状态。现行请求签 / 响应签均 v3-only（无模式开关、无 v2 回退、40129 reserved、sign-sdk 只暴露 `/protocol` `/response`）；以 [签名与加密体系](../shared/sign.md) 与 [ADR 0055](../adr/0055-session-p256-v3-request-signing.md) 顶部注记为准。
>
> **最终收尾补记（本页是 21:20 时点快照，以下事项随后已变，以 [签名与加密体系](../shared/sign.md)、[ADR 0056](../adr/0056-device-identity-sdk.md) 与代码为准）**：
>
> - server legacy 已删除：v1 验签、`SIGN_V2_MODE` 双读 / 回滚档位、旧 `SIGN_TICKET` cookie、旧头 `X-Sign-Mode` / `X-Sign-Key-Id`、`deriveApiSignKey`；`X-Sign-Version` 缺失 / 未知 → 40112；v2 是唯一回退版本。
> - 响应签 v3（`resp-v3`）/ 错误壳 / 匿名与 sign-free 设备绑定已落盘，当时默认 `off`（时点口径；响应签路径白名单与策略族后由 [ADR 0061](../adr/0061-response-signing-default-coverage.md) 取代为默认全覆盖）；SignGuard 当时拆分为 v2 / v3 / v3-pre。
> - `@walnut/device-identity-sdk` 已三端收编（admin / desktop、miniapp、mobile），旧 PoP / v1 解包 / RSA 生命周期副本已删除或降为 adapter；核心包 80 tests。
> - `@walnut/sign-sdk` 已拆为 `/protocol` / `/request` / `/response`；原语（SHA / HMAC / HKDF / base64 / `exportKey`）归 `@walnut/crypto-sdk`。
> - 真实运行端 v3 E2E 的最终证据见 `round12-final-report.md`（gitignored）；本页是 21:20 时点快照，未回填最终 E2E 读数。

## 1. 到了什么、没到什么

| 工作包                                           | 状态（时点）                    | 证据 / 边界                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------ | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@walnut/contract` v3 / v3-pre 契约              | **已实现**                      | 40125–40129、`/auth/session-key/*`、v3 / `pk1-` / `v3-pre` 常量、模式与 `meta.reason`；10 files / 234 tests                                                                                                                                                                                                                    |
| `@walnut/crypto-sdk` P-256 原语                  | **已实现**                      | `/p256`（WebCrypto）+ `/p256-purejs`（`@noble/curves` 2.5.1）；SPKI / 指纹 / kid / raw 64B ECDSA；9 files / 125 tests；无独立密码学审计                                                                                                                                                                                        |
| `@walnut/sign-sdk/protocol`                      | **已实现**                      | v3 canonical / envelope / session PoP；`v3-pre` / `pk1-` / pre-auth PoP；10 files / 162 tests；v2 不回归                                                                                                                                                                                                                       |
| `@walnut/session-key-sdk`                        | **已实现；review 7 项均已修**   | 新包；manager / store / transport / P-256 port；**49/49 tests**、dist 对抗 14/14；V3R-03（rotate 歧义保留候选）与 V3R-04（pending + active 自动对齐）已修；V3R-02 的 SDK 分类已修（`rotation-in-progress` retryable vs terminal `rotate-rejected`）                                                                            |
| server：session-key + SignGuard v3 + pre-auth    | **已实现；V3R-01/05/07 已修**   | 5 个 session-key 端点；v3 / v3-pre 验签；`/security/sign/{challenge,initial}` 可选 `preAuthKey`。修复后读数：unit **77/77**、`session-key-v3.api-spec` **8/8**、`sign-v3-preauth.api-spec` **6/6**、旧安全回归 **44/44**、架构 344 passed / 1 skipped；types / build / 定向 lint 通过                                          |
| admin-web 已登录 v3 + review 客户端修复          | **已实现；V3R-01/02/06 已修**   | admin **70 files / 613 tests**、client **24 files / 139 tests**、request **13 files / 275 tests**；已登录 v3 真实 WebCrypto + 真实 HTTP 1/1；V3R-02（rotation_in_progress → business、rotate 预签解死锁）、V3R-06（40112-on-v3 → fallback）、V3R-01（删除 mfaVerified 预判）已修；响应签 v2 上下文补齐                         |
| admin-web / desktop 未登录 `v3-pre`（B2 客户端） | **已实现（task-106 报告已交）** | 独立 IDB `preauth-p256-v1:<deviceId>` non-extractable 槽；复用 RSA challenge/initial + `preAuthKey` + `issuedAt` + P-256 PoP；40125 重登记 / 40126 重签 / 40129 粘性回退；真实 WebCrypto + 真实 HTTP + admin 实际代码 **3/3**、server preauth 6/6；types / 改动文件 eslint / admin build 通过。**无真实浏览器 / Electron E2E** |
| admin-desktop                                    | **共用 admin 构建**             | 不独立接 SDK；桌面 Electron 壳本轮未跑；v3 / preauth 随 admin 构建继承，但**未验证**                                                                                                                                                                                                                                           |
| miniapp 已登录 v3                                | **已实现；task-105/112 已修**   | 76 files / 759 tests；runtime 9 files / 31 tests（真实编译产物）；主包 1687.6 KB / 2048 KB；task-112 同步 V3R-02/06；task-105 修 minify boot 根因与暖会话自动恢复导航（真 DevTools 7/7，minified v3 + **基线后端**）；**无真实 v3-server DevTools E2E**；真实微信客户端 / 真机未验                                             |
| mobile-app 已登录 v3                             | **已实现；task-111 已修**       | 56 files / 537 tests；task-111 同步 V3R-02/06（旧服务端 40112 回退、rotate 预签解死锁）；types / lint / build / oxfmt 通过；**无 v3 AVD / 真机 E2E**；WebCrypto + IDB / Keystore 真持久化未验                                                                                                                                  |
| 只读运维总览（第二批，独立于 v3）                | **已实现**                      | `GET /app/monitor/ops/overview` + 服务监控页顶部区域；server 21 unit + 3 API；admin 13；授权 12/12；**真实登录页面 / 真实轮询未验**                                                                                                                                                                                            |
| SignGuard 拆分（第二批③，v3 冻结后）             | **已实现（2026-12-20 晚）**     | `sign.guard.ts` 1236 → 309 行编排器 + v1 / v2 / v3 / v3-pre verifier + normalizer / ticket / crypto / observer / shared-types；构造器 / DI / 守卫顺序 / 上下文 / 错误码不变（纯移动）。读数：`sign.guard.spec` 57、新增专项 65、真实 API 6 spec 58/58、架构 344 passed / 1 skipped、types / build / 定向 lint 通过；见 §10     |
| `@walnut/device-identity-sdk`                    | **仍只是设计**                  | ADR 0056 Proposed；未建包；设备身份逻辑仍分散在 admin / miniapp / mobile                                                                                                                                                                                                                                                       |
| legacy 清理 / SDK 四端全量迁移                   | **未做**                        | v1 verify、`SIGN_V2_MODE=dual\|observe\|off`、旧 `SIGN_TICKET` cookie 仍在；`sign-sdk` 原语归属 / 四端 import 未收编（见 §7）                                                                                                                                                                                                  |

## 2. 模式矩阵（`SIGN_V3_MODE`）

默认 `off`；`SIGN_V2_MODE=off` 强制 v3 `off`；非法 / 未知模式归 `off`。**本轮未开启 observe / prefer / required**。

| 模式          | 匿名 v2                          | 匿名 v3-pre（`pk1-`） | 已认证 v2                                               | 已认证 v3（`sk1-`）            |
| ------------- | -------------------------------- | --------------------- | ------------------------------------------------------- | ------------------------------ |
| `off`（默认） | 通过                             | 40129 `v3_disabled`   | 既有 v2 规则                                            | 40129 `v3_disabled`            |
| `observe`     | 通过                             | 接受                  | 通过                                                    | 接受                           |
| `prefer`      | 通过                             | 接受                  | 通过                                                    | 接受（status `recommended=3`） |
| `required`    | **40125 `preauth_key_required`** | 接受                  | 非宽限 → 40125 `v3_required`；**MFA-pending 宽限** → v2 | 接受（无 key → 40125；等）     |

- `required` 下 v1 一律 40112（V3R-05 已修；独立于 `SIGN_V2_MODE` / 高敏清单；`SIGN_V2_MODE=' OFF '` 归一为 off，强制 v3 off 而非绕过）；`off` 早拒在主体分派前（匿名 / 已认证都 40129）。
- 匿名 native（miniapp / mobile）到需签端点：`resolveSignDeviceSource` 无 AT → 40126 `preauth_device_missing`；`@NativePreAuth` 登录入口仍免签。
- pre-auth 请求不产生 `X-Response-Sign`；已登录 v3 的成功响应仍为 **HMAC v2**（`v2.<e-epoch>.<hmac>`，`kid` 不是 `sk1-`）。

## 3. 40125–40129 行为分类与 review 修复状态

| 码                                    | 语义 / 主触发                                                                                             | 客户端动作（目标）                                                            | canonical（请求层）                           |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | --------------------------------------------- |
| 40125 `SESSION_KEY_REQUIRED`          | `required` 下已认证 v2（`v3_required`）/ 匿名 v2（`preauth_key_required`）/ v3 无 key（`no_session_key`） | ensure 会话 key 或 preauth key → 重签一次；不降级                             | `sessionKey`                                  |
| 40126 `SESSION_KEY_INVALID`           | v3 / v3-pre 信封、签名、kid、nonce、body、device 等无效                                                   | 同 key 新 timestamp + nonce 重签一次；不换 key / 不失效材料 / 不降级 / 不清态 | `resign`                                      |
| 40127 `SESSION_KEY_REVOKED`           | key 已撤销、登记冲突、非 fresh-login、rotate 状态冲突                                                     | 终态清 key + 清会话 → 重登（**`rotation_in_progress` 的例外见下**）           | `terminal`（`endReason=session-key-revoked`） |
| 40128 `SESSION_KEY_CHALLENGE_INVALID` | challenge / PoP / kid / alg / rotate 旧 proof 无效                                                        | 重新 challenge + 重签 PoP 一次；不直接清会话                                  | `business`                                    |
| 40129 `SIGN_VERSION_UNSUPPORTED`      | 发 v3 但服务端 `off`                                                                                      | 仅 `auto`：查 status → 切 v2 重放一次并粘性；`force=3` / `required` 报错      | `signVersionFallback`                         |

复用：v3 / v3-pre 时间窗越界 → **40113**；未知版本 → **40112**；v2 的 40112/40113 语义不变。`meta.reason` 受控词含 `v3_required` / `no_session_key` / `preauth_key_required` / `signature_invalid` / `envelope_invalid` / `unknown_kid` / `kid_expired` / `nonce_replay` / `preauth_*` 等；40125 另带 `graceReason` 诊断词；不新增 40130–40132。

**review 7 项修复结果（全部已修并验证；分层证据，非单一真实端到端）**：

- **V3R-02**：已修（跨层）—— SDK 侧区分 `rotation-in-progress`（retryable）与终态 `rotate-rejected`；request canonical 在 override 之后把 `40127 + meta.reason=rotation_in_progress` 定型为 `business`（不清会话、不 revoke），其它 40127 仍 terminal；admin 按 reason 分流（`Rotation In Progress` / `Session Key Revoked`）；**同时修复 admin rotate 同源 signer 重入 `withSidLock` 死锁**（生命周期请求用基准 active key 预签 + `sign:'none'`）；mobile task-111 / miniapp task-112 同步。**无真实浏览器 rotate E2E**。
- **V3R-03**：已修 —— 网络 / timeout / 5xx / 响应损坏等歧义失败保留 `rotation` 候选、抛 `rotate-ambiguous`（retryable）；`ensure` / `signRequest` / `reconcile` 按 status 提升或清理（dist 9 项对抗通过）。
- **V3R-04**：已修 —— `ensureRegistered` 对 pending / rotation 先按 status 对齐（同 kid active → active；server none → 重试）；challenge 40127 时按 status adopt；不同 kid → `key-lost`；mock challenge 对齐真实 server。
- **V3R-05**：已修 —— `required` 下任何 v1 → 40112（不消费 nonce）；`resolveSignV3Mode` 对 v2 mode trim/lowercase；单测 + 真实 HTTP（required + dual 下 v1 → 40112）通过。
- **V3R-06**：已修（跨层）—— request runtime 记录本次实际发出的签名版本 `sentSignVersion`；v3 / v3-pre 收到 40112 → `signVersionFallback`（不失效材料 / 不清会话；budget 1）；admin 40112 时临时抑制 v3 + 静默 v2 status 探针（旧服务端 404 → 切 v2，不递归）；mobile / miniapp 对 40112 探针失败粘性切 v2、`required` 不降级；40129 仍要求 status 明确 offline。**旧 Round11 服务端用 adapter / fake server 模拟，无真实旧服务端回滚联调**。
- **V3R-07**：已修 —— throttle 仅挂 `challenge` / `register` / `rotate`；`status` / `revoke` 不挂 20/60s 桶；方法元数据单测通过。

## 4. MFA-pending 宽限（服务端 + admin 客户端已修）

**目标语义**（ADR 0055 §4.7）：`required` 下已认证 v2 仅当服务端判断同时满足才放行：`AuthSession.sessionKeys.state === 'none'`、`now - session.createdAt <= 5min`（refresh 不续期）、本会话 MFA 尚未完成（verified cache 未命中；`mfaSetup=false` 仅保留 fresh 登记窗口）、读失败 fail-closed。**不看 AT `mfaVerified`**（它的语义是设备信任 `isTrusted`）。

**修复结果（V3R-01，server 侧已修并验证）**：SignGuard 改为读 `AuthSession` + 本会话 MFA verified cache（`AppTechCacheMfaService.getVerifiedCache`）；`mfaVerified` 不再作为宽限依据；40125 `meta` 增 `graceReason`（`session_missing` / `session_key_active` / `session_key_revoked` / `session_key_unknown` / `not_fresh` / `mfa_already_verified` / `mfa_state_unknown` / `grace_allowed`）；未选显式 `mfaPending` claim。读数：`mfa-pending.spec.ts` 6 + `sign.guard.spec.ts` 57 通过；真实 HTTP：post-MFA untrusted / active + untrusted → 40125、fresh pending → 20000、seed verified cache 后 → 40125。

**客户端 helper 已修（task-110）**：admin 删除 `isMfaPendingAccessTokenPayload` 预判，对有效 sid 先 status → ensure；MFA guard 拒绝（40114 MFA Required / 40115 MFA Verify Failed）才 skipped；MFA 完成后再次进入即登记（post-MFA `mfaVerified=false` 不可信设备可登记）；不再读取 AT `mfaVerified` 决策。miniapp / mobile 已有 ensure 路径；`mfaPending` 显式 claim 未加。**无真实 TOTP / 备用码前端全链路 E2E**。

## 5. 独立 review 结论与修复状态（review 时点：0 P0 / 3 P1 / 4 P2）

| ID     | 级别 | 摘要                                                                                                   | 状态（2026-12-20 21:20）                                                                                                                                       |
| ------ | ---- | ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| V3R-01 | P1   | MFA-pending 只看 `mfaVerified`（设备信任）+ 不看 session 状态 / fresh → 已过 MFA 的不可信会话长期走 v2 | **已修**：服务端（task-107：真实 HTTP 8/8）+ admin 客户端（task-110：删除 `mfaVerified` 预判）；无真实 TOTP 前端 E2E                                           |
| V3R-02 | P1   | `/auth/session-key/*` 40127 全 terminal；`rotation_in_progress` 在 admin 会清会话登出                  | **已修**：SDK（task-108）+ request/admin（task-110：rotation → business；admin rotate 死锁）+ mobile（task-111）+ miniapp（task-112）；无真实浏览器 rotate E2E |
| V3R-03 | P1   | rotate 对「服务端已提交、响应丢失」歧义错误 rollback，丢新私钥                                         | **已修**（task-108；dist 14/14；49/49 tests）                                                                                                                  |
| V3R-04 | P2   | 本地 pending + 服务端 active 同 kid 的 ensure 卡死；生产不调 reconcile；mock 假绿                      | **已修**（task-108；dist 14/14）                                                                                                                               |
| V3R-05 | P2   | `required` 下 v1 未完全封堵；`SIGN_V2_MODE=' OFF '` 绕过 v2 off ⇒ v3 off                               | **已修**（task-107；单测 + 真实 HTTP）                                                                                                                         |
| V3R-06 | P2   | v3 请求收到 40112 未回退 v2，反走 v2 `invalidateSignMaterial`                                          | **已修**：request/admin（task-110：sentSignVersion → fallback）+ mobile/miniapp（task-111/112）；旧服务端用 adapter / fake server 模拟                         |
| V3R-07 | P2   | controller 级 throttle 覆盖 status / revoke                                                            | **已修**（task-107；方法元数据单测）                                                                                                                           |

review 已核对 OK 的主路径：canonical / 域分隔（`sk1-` / `pk1-` / `v3` / `v3-pre`）、`sid` / deviceId 服务端来源、时间窗与 nonce 命名空间（`:V3:` / `:V3P:`，验签后才写）、P-256 句柄 / RNG / 拒绝语义、pre-auth 登记先验后写、响应签 `v2.<e-epoch>`、40125–40129 的 contract / ErrorMap / i18n 齐备。**review 时全绿测试不覆盖上述 P1/P2**；修复后的回归见各报告，未修项不得当成已关闭。

## 6. 真机 / 真运行端 E2E 基线（**v3 前**）

> 运行基线：**独立 clean worktree，detached HEAD `8fb49160`**（Round11 合并后的 main 等价；**不含** 19:29 起主树的 v3 WIP）。以下为 e2e-baseline 报告（20:07）时点；其中 miniapp 的两个偏差已由 task-105 修复并在真 DevTools 复验 7/7（minified v3 + 基线后端，非 v3-server）。

| 端 / 场景                                               | 结果                           | 关键读数 / 边界                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web / Desktop — Playwright `smoke`                      | **PASS 11/11**（5.0m，exit 0） | 真实 UI 登录（CAP 求解 + TOTP MFA）→ `/home`；`DEVICE_ID` cookie / 设备门禁读数；cache-clear / home / 菜单×3 / 角色×2 / 设置 / 用户 CRUD                                                                                                                                                                                                                                                                                                                                                                                              |
| Web — 敏感操作 40119 定向                               | **PASS 3/3**（1.6m）           | 解绑安全邮箱 40119 → VerifyAuth TOTP → 自动重放成功；错码负对照不放行、改对恢复                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Miniapp — 真实微信开发者工具 + 真后端 R2-B              | **基线 R2-B 通过；偏差已修**   | 真实编译产物（未压缩 `build:weapp`）+ OPAQUE/CAP/TOTP 登录；旧钥丢失 → 40113 → 自动 reset → 40119 → 内联 MFA → reset 200 → challenge/initial/aes-key 1/1/1 → done → 资料页 200。**基线偏差**：暖会话 40113 后未自动跳恢复页；task-105 修统一恢复触发点后，**真 DevTools 暖会话 7/7（自动导航 4.86s 命中）**；v3-server 真联调未验                                                                                                                                                                                                     |
| Miniapp — 压缩产物（`wv build --minify`）               | **基线 boot 失败 → 已修**      | 根因：标识符被压短后，DevTools「增强编译」（Babel es6→es5）把块级 `let` 升为函数级 `var` 且不重命名遮蔽闭包的绑定：weapp-vite 顶层 helper 被覆盖会 boot 失败，request `interpret()` 的 `let switched` → `na` 遮蔽闭包 `codeOverrides` 会让 40113 override 丢失、不重握手。修 `weapp-vite.config.ts` 的 `build.rolldownOptions.output.minify.mangle: false`（compress 保留）+ 主包安全门禁（校验顶层 helper 长名与关键标识符未压短，`b671c43b`）。**真 DevTools minified v3 boot + 登录 + 暖会话 7/7 通过**；真实微信客户端 / 真机未验 |
| Mobile — 真 AVD（Android 15 / API 35）+ 真 APK + 真后端 | **PASS 6/6**                   | OPAQUE+CAP+TOTP 登录 → 资料页 → 设备签名密钥入口 → 恢复页 → `reset {}` 20000 → challenge/initial/aes-key 20000 → done → 回首页 → 资料页 20000、无 reset 循环；审计 `sign_key_reset success reason=fresh-login`                                                                                                                                                                                                                                                                                                                        |

**未跑 / 未验（不是通过）**：**无真实浏览器 v3 E2E、无真实 v3-server DevTools 联调、无 desktop 壳 E2E、无真机**；Desktop Electron 壳；Web 端 R2-B 旧钥 reset UI；Miniapp 真机 / 真实微信客户端 / 冷启动 / 静默重登 / 一次 MFA 错码负对照；Mobile old-key 自动 reset → 内联 MFA、Maestro、真机 / Keystore 硬件 / 指纹；旧 Round11 服务端 40112 回滚联调；真实 TOTP untrusted 前端全链路；多标签真实并发；**且没有任何 v3 的真运行端 E2E**（v3 仅在单测 / 本地 fake / 真实 HTTP API spec 级；miniapp 真 DevTools 的 7/7 是 minified v3 客户端 + **基线 v2 后端**）。

## 7. SDK 四端现状（Round12 更新）

| 包                                    | admin-web                            | admin-desktop           | miniapp            | mobile-app                                       |
| ------------------------------------- | ------------------------------------ | ----------------------- | ------------------ | ------------------------------------------------ |
| `@walnut/sign-sdk`                    | ✅ v2 / v3 `protocol`                | ✅ 共用 admin 构建      | ✅                 | ✅                                               |
| `@walnut/crypto-sdk`                  | ✅ 含 P-256                          | ✅ 共用 admin           | ✅ 含 P-256 purejs | ✅ 含 P-256                                      |
| `@walnut/auth-sdk`                    | ✅                                   | ✅ 共用 admin           | ✅                 | ✅                                               |
| `@walnut/request`（业务层，不是 SDK） | ✅                                   | ✅ 共用 admin           | ✅                 | ✅                                               |
| `@walnut/storage-sdk`                 | ◐ 经 `@walnut/client` 间接           | ◐ 同 admin              | ✅ 完整            | ◐ 仅 AAD / record 常量；AEAD 在 Android Keystore |
| **`@walnut/session-key-sdk`**         | ✅ 已接（store / signer / 生命周期） | ✅ 共用 admin（未单测） | ✅ 已接            | ✅ 已接                                          |
| `@walnut/device-identity-sdk`         | ✗ 未建包（设计）                     | ✗                       | ✗                  | ✗                                                |

- **新 SDK**：`@walnut/session-key-sdk` 已建包并实现（Round12；49/49 tests，含 review 回归）；`@walnut/device-identity-sdk` 仍是 ADR 0056 Proposed 设计，未建包。
- **desktop 不是独立 SDK 接入**：`apps/desktop` 只复用 admin 构建并做 loopback / `x-client-type` 等壳层适配；其 `dependencies` 没有业务 SDK。
- **四端全量迁移仍未做**：`sign-sdk` 的 v1 / native 构造器、`request-signer`、HMAC / HKDF / exportKey 原语归属、`sign-sdk` 子路径拆分，以及 admin 空 `aesKey` 旧 wire fallback、miniapp `hkdfInfo` fallback、mobile v1 签名函数等仍在；设备身份逻辑仍分散三端；`SIGN_TICKET` 旧 cookie 仍在 v2 浏览器路径生效。**不能说「legacy 已删除」或「SDK 四端全量迁移完成」**。
- 审计基线（HEAD `8fb49160`）时 `session-key-sdk` 尚未建包；以本文 §1 / 本节为准，旧审计里「两个新 SDK 都无包」已过时。

## 8. 只读运维总览（第二轮 MVP A）

- 路由：`GET /app/monitor/ops/overview`（唯一只读端点）；admin 页面在既有服务监控页顶部「运维总览」区，**不新增菜单 / 路由 / seed / 权限**；复用 `app:monitor:server:system`。
- 权限 / 顺序：`@RequireAccess()` + `@HasRole([root, developer], OR)` + `@VisitorDeny` + `app:monitor:server:system`；实测 root / developer 20000、admin 40106、visitor 40105、匿名 40101；POST/PUT/PATCH/DELETE → 40400（无写路由）。
- 响应：固定 10 个指标信号（`signRequests` / `signResponses` / `sessionKeyEvents` / `loginAttempts` / `mfaVerify` / `securityErrors` / `sessionsActive` / `eventBusUp` / `cleanupConsecutiveFailures` / `workerHeartbeat`），每项 ≤50 行，`workerHeartbeat` 只露 `role`（不露 hostname）；PG `SELECT 1` / Redis `PING` 探活；10s 内存缓存 + 单飞；`Cache-Control: no-store`；**不签响应签名**；无 PII / 密钥 / 日志原文 / 任意 SQL。
- 页面：20s 轮询、隐藏停表、卸载清理、错误 / 空 / 降级 / 重试；**只读**无写按钮；文案走 fallback（不写 `sys_locale`）。
- 验证：server 21 unit + 真实 HTTP 3/3、授权矩阵 12/12、monitor 回归 9/9、admin 组件 13/13、contract 234/234、`contract:routes` / `contract:permissions` 通过；**截图是组件夹具**（loaded / empty+degraded / error），**不是登录后的真实 admin 页面**；真实轮询 / 真实 kill 依赖 / 多副本聚合未验。

## 9. 这一轮明确没做 / 下一步

- **v3 真端 E2E（剩余最大门槛）**：Web 真实浏览器（含多标签）冷启动 → preauth 登记 → 未登录 `v3-pre` → 登录 → `sk1` v3 → 登出保留 `pk1` → 再 `v3-pre`；miniapp 真 DevTools 接真实 v3-server（40125–29 / ensure）；mobile AVD；桌面 Electron 壳；`off` 回滚实测。
- **旧服务端回滚联调**：真实 Round11 服务端 + v3 客户端（当前 40112 / 40129 用 adapter / fake server 模拟）；**真实 TOTP / 备用码 untrusted 设备前端全链路**；**多标签真实并发**。
- **未修 / 未做**：`required` 仍不可宣称已上线（review 7 项已修，但以上端到端未验）；灰度 `off → observe → prefer → required`（≥7 天观察）未开始；`SIGN_V3_MODE` 默认 `off`、未合并 / 未发布。
- **灰度**：`off → observe → prefer → required`（≥7 天观察）；本轮未开启任何非 off 模式。
- **SDK 拆分 / legacy 删除 / 四端全量迁移**（9–14 人日）；`@walnut/device-identity-sdk`（8–12 人日，设计未建包）。
- **响应签增强 / 错误壳**（第二轮蓝图 ①，并行任务交付，状态以 `response-sign-v3` 报告为准）；**SignGuard 拆分（第二批③）已落地**（见 §10）；ops 真实页面冒烟 / 多副本聚合。
- **未合并 / 未发布**：所有 Round12 WIP 仍在工作区；合入前需 lead 跑全仓门禁、重新生成 OpenAPI / auth manifest，并按最终 diff 更新本页与 ADR 0055。

## 10. SignGuard 拆分（第二批③，2026-12-20 晚追记）

> 追加时点晚于页首快照（21:20）。拆分在 v3 / v3-pre 冻结之后进行，只移动代码、不改验签语义。

- **结构**：`sign.guard.ts` 只留策略门（`AuthPolicyService.evaluateSign`）、版本 / 降级门控、verifier 分派、指标与失败 reason 归类（1236 → 309 行）。协议校验：`sign-v1.verifier.ts`（v1 裸 64hex / ±5min / ticket / 双因子 / shadow）、`sign-v2.verifier.ts`（canonical v2 / kid / 时间窗 / rawBody / 双单因子）、`sign-v3.verifier.ts`、`sign-v3-preauth.verifier.ts`。共用件：`sign-request-normalizer.ts`（header / 业务路径 / wire body，原 `sign-request-body.ts` 合入）、`sign-ticket.ts`、`sign-crypto.ts`、`sign-observability.ts`、`sign-shared-types.ts`；`mfa-pending.ts` 承接 `required` 宽限的状态读取（V3R-01 语义不变）。
- **不变面**：`WalnutAdminGuardSign` 构造器依赖顺序与 `@Optional`（`authPolicyService` / `authMetrics` / `cacheMfaService`）留原位；导出面、14 条 `APP_GUARD` 顺序、`req.walnutSignV2` / `req.walnutSignV3Pre` 形状、40112 / 40113 / 40125–40129 与 `meta.reason`、nonce 命名空间与验签后写入时机、日志摘要口径均不变。
- **读数**（2026-12-20 21:38，分支 `feat/round12-v3-full-flow` 工作区 WIP）：`sign.guard.spec` **57/57**（未改）、新增拆分专项 6 文件 + `mfa-pending.spec` 共 **65/65**、真实 HTTP 6 spec **58/58**（sign-guard 23、session-key-v3 8、sign-v3-preauth 6、sign-v2-required 4、sign-initial-pop 9、sign-r2b-reset 8）、架构 **343 passed / 1 skipped**（`auth-manifest.committed` 需重新生成 digest，已重生成）、types:check / build / 定向 lint / oxfmt 通过。
- **残余 / 注意**：`risk.sensitivity.spec.ts` 的既有失败（session-key 5 条路由未归类）已由 task-120 补齐：challenge / register / rotate 为 **fail-close**，`DELETE`（撤销自救）与 `GET status`（只读）为 **fail-open**；`libs/guards/src` 全量 **45 files / 695 passed**。`auth-admission-coverage.json` 仅 `sourceDigest` / `generatedAt` 变化；并行 response-sign 任务若继续改服务端源码，合入前需最终再跑一次 `pnpm walnut auth:manifest`。
