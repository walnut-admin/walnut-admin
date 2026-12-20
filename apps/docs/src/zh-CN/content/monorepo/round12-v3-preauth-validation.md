# Round12 交付与验证快照（V3 / pre-auth / 运维总览 / 真机 E2E）

> **这不是发布说明，而是一份带时点的交付快照**。口径：分支 `feat/round12-v3-full-flow`、HEAD `8fb49160` + **未提交工作区**（Round12 WIP），时点 **2026-12-20 20:42（Asia/Shanghai）**。报告在 `verification-artifacts/2026-12-21-round12/reports/`（gitignored）。**未 commit / 未 push / 未发布**；默认 `SIGN_V3_MODE=off`，v2 仍是生产默认协议。
>
> **已收到的修复 / 客户端报告**：`v3-core-review.md`（20:22，review 基线）；`session-key-sdk-review-fixes.md`（20:32，V3R-02 SDK 侧 / 03 / 04）；`v3-review-server-fixes.md`（20:36，V3R-01 服务端 / 05 / 07）；`v3-client-web-preauth-report.md`（20:38，pre-auth 客户端）。**仍在途**：task-110（V3R-02 请求层 / admin 40127 分流、V3R-06 40112-on-v3 回退、V3R-01 客户端 helper）；task-105（miniapp 暖会话自动恢复导航 + 压缩产物 boot）；`miniapp-e2e-fixes.md` 尚未交付。**不要把 5/7 已修写成全部关闭，也不要把无真实端到端证据写成已验收。**
>
> 现行总览看 [签名与加密体系](../shared/sign.md)；决策与取舍看 [ADR 0055](../adr/0055-session-p256-v3-request-signing.md)。

## 1. 到了什么、没到什么

| 工作包                                           | 状态（时点）                      | 证据 / 边界                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------ | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@walnut/contract` v3 / v3-pre 契约              | **已实现**                        | 40125–40129、`/auth/session-key/*`、v3 / `pk1-` / `v3-pre` 常量、模式与 `meta.reason`；10 files / 234 tests                                                                                                                                                                                                                    |
| `@walnut/crypto-sdk` P-256 原语                  | **已实现**                        | `/p256`（WebCrypto）+ `/p256-purejs`（`@noble/curves` 2.5.1）；SPKI / 指纹 / kid / raw 64B ECDSA；9 files / 125 tests；无独立密码学审计                                                                                                                                                                                        |
| `@walnut/sign-sdk/protocol`                      | **已实现**                        | v3 canonical / envelope / session PoP；`v3-pre` / `pk1-` / pre-auth PoP；10 files / 162 tests；v2 不回归                                                                                                                                                                                                                       |
| `@walnut/session-key-sdk`                        | **已实现；review 修复已交报告**   | 新包；manager / store / transport / P-256 port；**49/49 tests**、dist 对抗 14/14；V3R-03（rotate 歧义保留候选）与 V3R-04（pending + active 自动对齐）已修；V3R-02 的 SDK 分类已修（`rotation-in-progress` retryable vs terminal `rotate-rejected`）                                                                            |
| server：session-key + SignGuard v3 + pre-auth    | **已实现；V3R-01 / 05 / 07 已修** | 5 个 session-key 端点；v3 / v3-pre 验签；`/security/sign/{challenge,initial}` 可选 `preAuthKey`。修复后读数：unit **77/77**、`session-key-v3.api-spec` **8/8**、`sign-v3-preauth.api-spec` **6/6**、旧安全回归 **44/44**、架构 344 passed / 1 skipped；types / build / 定向 lint 通过                                          |
| admin-web 已登录 v3                              | **已实现**                        | admin **68 files / 605 tests**、client **24 files / 139 tests**（含 preauth 新增）；已登录 v3 真实 WebCrypto + 真实 HTTP 1/1；响应签 v2 上下文补齐                                                                                                                                                                             |
| admin-web / desktop 未登录 `v3-pre`（B2 客户端） | **已实现（task-106 报告已交）**   | 独立 IDB `preauth-p256-v1:<deviceId>` non-extractable 槽；复用 RSA challenge/initial + `preAuthKey` + `issuedAt` + P-256 PoP；40125 重登记 / 40126 重签 / 40129 粘性回退；真实 WebCrypto + 真实 HTTP + admin 实际代码 **3/3**、server preauth 6/6；types / 改动文件 eslint / admin build 通过。**无真实浏览器 / Electron E2E** |
| admin-desktop                                    | **共用 admin 构建**               | 不独立接 SDK；桌面 Electron 壳本轮未跑；v3 / preauth 随 admin 构建继承，但**未验证**                                                                                                                                                                                                                                           |
| miniapp 已登录 v3                                | **已实现**                        | 75 files / 745 tests；runtime 9 files / 30 tests（真实编译产物）；主包 1487.9 KB / 2048 KB；**无真实 DevTools v3 E2E**；压缩产物 boot / 暖会话自动恢复导航由 task-105 修复中                                                                                                                                                   |
| mobile-app 已登录 v3                             | **已实现**                        | 55 files / 531 tests；无 v3 AVD / 真机 E2E；WebCrypto + IDB / Keystore 真持久化未验                                                                                                                                                                                                                                            |
| 只读运维总览（第二批，独立于 v3）                | **已实现**                        | `GET /app/monitor/ops/overview` + 服务监控页顶部区域；server 21 unit + 3 API；admin 13；授权 12/12；**真实登录页面 / 真实轮询未验**                                                                                                                                                                                            |
| `@walnut/device-identity-sdk`                    | **仍只是设计**                    | ADR 0056 Proposed；未建包；设备身份逻辑仍分散在 admin / miniapp / mobile                                                                                                                                                                                                                                                       |
| legacy 清理 / SDK 四端全量迁移                   | **未做**                          | v1 verify、`SIGN_V2_MODE=dual                                                                                                                                                                                                                                                                                                  | observe | off`、旧 `SIGN_TICKET` cookie 仍在；`sign-sdk` 原语归属 / 四端 import 未收编（见 §7） |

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

**review 修复后的剩余缺口（task-110 在途）**：

- **V3R-02**：SDK 侧已区分 `rotation-in-progress`（retryable）与终态 `rotate-rejected`；但 **`@walnut/request` / admin 仍把 40127 全部当 terminal** → `rotation_in_progress` 仍会清会话登出；请求层 / admin 分流在途。
- **V3R-03**：已修 —— 网络 / timeout / 5xx / 响应损坏等歧义失败保留 `rotation` 候选、抛 `rotate-ambiguous`（retryable）；`ensure` / `signRequest` / `reconcile` 按 status 提升或清理（dist 9 项对抗通过）。
- **V3R-04**：已修 —— `ensureRegistered` 对 pending / rotation 先按 status 对齐（同 kid active → active；server none → 重试）；challenge 40127 时按 status adopt；不同 kid → `key-lost`；mock challenge 对齐真实 server。
- **V3R-05**：已修 —— `required` 下任何 v1 → 40112（不消费 nonce）；`resolveSignV3Mode` 对 v2 mode trim/lowercase；单测 + 真实 HTTP（required + dual 下 v1 → 40112）通过。
- **V3R-06**：仍在途 —— v3 收到 40112 的 `signVersionFallback`（不误失效 v2 材料）由 task-110 处理。
- **V3R-07**：已修 —— throttle 仅挂 `challenge` / `register` / `rotate`；`status` / `revoke` 不挂 20/60s 桶；方法元数据单测通过。

## 4. MFA-pending 宽限（服务端已修；客户端 helper 在途）

**目标语义**（ADR 0055 §4.7）：`required` 下已认证 v2 仅当服务端判断同时满足才放行：`AuthSession.sessionKeys.state === 'none'`、`now - session.createdAt <= 5min`（refresh 不续期）、本会话 MFA 尚未完成（verified cache 未命中；`mfaSetup=false` 仅保留 fresh 登记窗口）、读失败 fail-closed。**不看 AT `mfaVerified`**（它的语义是设备信任 `isTrusted`）。

**修复结果（V3R-01，server 侧已修并验证）**：SignGuard 改为读 `AuthSession` + 本会话 MFA verified cache（`AppTechCacheMfaService.getVerifiedCache`）；`mfaVerified` 不再作为宽限依据；40125 `meta` 增 `graceReason`（`session_missing` / `session_key_active` / `session_key_revoked` / `session_key_unknown` / `not_fresh` / `mfa_already_verified` / `mfa_state_unknown` / `grace_allowed`）；未选显式 `mfaPending` claim。读数：`mfa-pending.spec.ts` 6 + `sign.guard.spec.ts` 57 通过；真实 HTTP：post-MFA untrusted / active + untrusted → 40125、fresh pending → 20000、seed verified cache 后 → 40125。

**仍未做**：客户端 helper（admin 登录 / MFA 后不用 `mfaVerified` 跳过登记）由 **task-110 在途**；miniapp / mobile 无同类 claim helper 变更；`mfaPending` 显式 claim 未加。**在 task-110 交付并回归前，不把「MFA-pending 全链」当成已完成。**

## 5. 独立 review 结论与修复状态（review 时点：0 P0 / 3 P1 / 4 P2）

| ID     | 级别 | 摘要                                                                                                   | 状态（2026-12-20 20:42）                                                      |
| ------ | ---- | ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| V3R-01 | P1   | MFA-pending 只看 `mfaVerified`（设备信任）+ 不看 session 状态 / fresh → 已过 MFA 的不可信会话长期走 v2 | **服务端已修 + 单测 / 真实 HTTP**（task-107）；客户端 helper 在途（task-110） |
| V3R-02 | P1   | `/auth/session-key/*` 40127 全 terminal；`rotation_in_progress` 在 admin 会清会话登出                  | **SDK 侧已修**（task-108，49 tests）；**请求层 / admin 分流在途**（task-110） |
| V3R-03 | P1   | rotate 对「服务端已提交、响应丢失」歧义错误 rollback，丢新私钥                                         | **已修**（task-108；dist 14/14；49/49 tests）                                 |
| V3R-04 | P2   | 本地 pending + 服务端 active 同 kid 的 ensure 卡死；生产不调 reconcile；mock 假绿                      | **已修**（task-108；dist 14/14）                                              |
| V3R-05 | P2   | `required` 下 v1 未完全封堵；`SIGN_V2_MODE=' OFF '` 绕过 v2 off ⇒ v3 off                               | **已修**（task-107；单测 + 真实 HTTP）                                        |
| V3R-06 | P2   | v3 请求收到 40112 未回退 v2，反走 v2 `invalidateSignMaterial`                                          | **在途（task-110）**                                                          |
| V3R-07 | P2   | controller 级 throttle 覆盖 status / revoke                                                            | **已修**（task-107；方法元数据单测）                                          |

review 已核对 OK 的主路径：canonical / 域分隔（`sk1-` / `pk1-` / `v3` / `v3-pre`）、`sid` / deviceId 服务端来源、时间窗与 nonce 命名空间（`:V3:` / `:V3P:`，验签后才写）、P-256 句柄 / RNG / 拒绝语义、pre-auth 登记先验后写、响应签 `v2.<e-epoch>`、40125–40129 的 contract / ErrorMap / i18n 齐备。**review 时全绿测试不覆盖上述 P1/P2**；修复后的回归见各报告，未修项不得当成已关闭。

## 6. 真机 / 真运行端 E2E 基线（**v3 前**）

> 运行基线：**独立 clean worktree，detached HEAD `8fb49160`**（Round11 合并后的 main 等价；**不含** 19:29 起主树的 v3 WIP）。与 v3 实现分开，不能当作 v3 证据。以下为 e2e-baseline 报告（20:07）时点；之后 task-105 的修复尚未交付，不重写这些结果。

| 端 / 场景                                               | 结果                           | 关键读数 / 边界                                                                                                                                                                                                                                                            |
| ------------------------------------------------------- | ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web / Desktop — Playwright `smoke`                      | **PASS 11/11**（5.0m，exit 0） | 真实 UI 登录（CAP 求解 + TOTP MFA）→ `/home`；`DEVICE_ID` cookie / 设备门禁读数；cache-clear / home / 菜单×3 / 角色×2 / 设置 / 用户 CRUD                                                                                                                                   |
| Web — 敏感操作 40119 定向                               | **PASS 3/3**（1.6m）           | 解绑安全邮箱 40119 → VerifyAuth TOTP → 自动重放成功；错码负对照不放行、改对恢复                                                                                                                                                                                            |
| Miniapp — 真实微信开发者工具 + 真后端 R2-B              | **R2-B 全链通过（分两段）**    | 真实编译产物（未压缩 `build:weapp`）+ OPAQUE/CAP/TOTP 登录；旧钥丢失 → 40113 → 自动 reset → 40119 → 内联 MFA → reset 200 → challenge/initial/aes-key 1/1/1 → done → 资料页 200。**偏差**：暖会话 40113 后**未自动跳恢复页**（停在资料页，显式入口可完成；task-105 修复中） |
| Miniapp — 压缩产物（`wv build --minify`）               | **boot 失败**                  | 空白页 + `TypeError: e is not a function` + `Page "pages/home/index" has not been registered yet.`；清 cache / 重载仍失败；`build:weapp`（未压缩）成功。**根因未定**，task-105 修复中；真实微信客户端影响未确认                                                            |
| Mobile — 真 AVD（Android 15 / API 35）+ 真 APK + 真后端 | **PASS 6/6**                   | OPAQUE+CAP+TOTP 登录 → 资料页 → 设备签名密钥入口 → 恢复页 → `reset {}` 20000 → challenge/initial/aes-key 20000 → done → 回首页 → 资料页 20000、无 reset 循环；审计 `sign_key_reset success reason=fresh-login`                                                             |

**未跑 / 未验（不是通过）**：Desktop Electron 壳；Web 端 R2-B 旧钥 reset UI；Miniapp 真机 / 真实微信客户端 / 冷启动 / 静默重登 / 一次 MFA 错码负对照；Mobile old-key 自动 reset → 内联 MFA、Maestro、真机 / Keystore 硬件 / 指纹；**且没有任何 v3 的真运行端 E2E**（v3 仅在单测 / 本地 fake / 真实 HTTP API spec 级）。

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
- 权限 / 顺序：`@RequireRealm(admin)` + `@HasRole([root, developer], OR)` + `@VisitorDeny` + `app:monitor:server:system`；实测 root / developer 20000、admin 40106、visitor 40105、匿名 40101；POST/PUT/PATCH/DELETE → 40400（无写路由）。
- 响应：固定 10 个指标信号（`signRequests` / `signResponses` / `sessionKeyEvents` / `loginAttempts` / `mfaVerify` / `securityErrors` / `sessionsActive` / `eventBusUp` / `cleanupConsecutiveFailures` / `workerHeartbeat`），每项 ≤50 行，`workerHeartbeat` 只露 `role`（不露 hostname）；PG `SELECT 1` / Redis `PING` 探活；10s 内存缓存 + 单飞；`Cache-Control: no-store`；**不签响应签名**；无 PII / 密钥 / 日志原文 / 任意 SQL。
- 页面：20s 轮询、隐藏停表、卸载清理、错误 / 空 / 降级 / 重试；**只读**无写按钮；文案走 fallback（不写 `sys_locale`）。
- 验证：server 21 unit + 真实 HTTP 3/3、授权矩阵 12/12、monitor 回归 9/9、admin 组件 13/13、contract 234/234、`contract:routes` / `contract:permissions` 通过；**截图是组件夹具**（loaded / empty+degraded / error），**不是登录后的真实 admin 页面**；真实轮询 / 真实 kill 依赖 / 多副本聚合未验。

## 9. 这一轮明确没做 / 下一步

- **task-110 完成并回归**：V3R-02 请求层 / admin 40127 分流（`rotation_in_progress` 不登出、真 revoked 仍 terminal）、V3R-06 40112-on-v3 回退、V3R-01 客户端 helper（不再用 `mfaVerified` 判断、post-MFA untrusted 可登记）；跨层 rotate / 真实 HTTP 回归。**这是 `required` 前剩余的门槛。**
- **task-105 完成**：miniapp 压缩产物 boot 修复与暖会话自动恢复导航；真实 DevTools 复验；真实微信客户端影响确认。
- **v3 真端 E2E**：Web 真实浏览器（含多标签）冷启动 → preauth 登记 → 未登录 `v3-pre` → 登录 → `sk1` v3 → 登出保留 `pk1` → 再 `v3-pre`；miniapp 真 DevTools；mobile AVD；桌面 Electron 壳；`off` 回滚实测。
- **灰度**：`off → observe → prefer → required`（≥7 天观察）；本轮未开启任何非 off 模式。
- **SDK 拆分 / legacy 删除 / 四端全量迁移**（9–14 人日）；`@walnut/device-identity-sdk`（8–12 人日，设计未建包）。
- **响应签增强 / 错误壳 / SignGuard 拆分**（第二轮蓝图 13.5–18.5 人日，未实施）；ops 真实页面冒烟 / 多副本聚合。
- **未合并 / 未发布**：所有 Round12 WIP 仍在工作区；合入前需 lead 跑全仓门禁、重新生成 OpenAPI / auth manifest，并按最终 diff 更新本页与 ADR 0055。
