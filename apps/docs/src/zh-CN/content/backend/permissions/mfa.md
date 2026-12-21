---
docType: reference
owner: auth
stability: iterating
stabilityReason: MFA 随认证改造演进，页内含轮次与日期注记，待收口后转稳定
---

# MFA

> **定位**：说明 TOTP / WebAuthn 的绑定、验证与设备可信状态，以及「首次开启」和「换绑/新增」为什么走不同的证明路径。
> **读者**：排查 40114/40115、改 MFA 绑定流程、或评估 MFA 绕过风险的后端/前端开发者。
> **权威边界**：表形态、密文列与 WebAuthn 形状边界以 [系统账户外围域](../modules/system-account.md) §5 为准；本页以当前代码（P0-1 / P0-A）为准，重点画清证明链。

## 1. 职责 {#responsibility}

MFA 解决「第一因子（AT）之外，再来一个只有本人才有的证明」：

- **TOTP**：绑定成功后服务端保存加密 secret 与备用码；验证时校验 6 位码或一次性备用码。
- **WebAuthn**：注册后保存凭证公钥；验证时校验断言（origin / rpID / counter）。
- **设备可信**：第二因子验证成功后可把当前设备标记为 `trusted`（默认 30 天，由 Policy Center `auth.session.runtime.deviceTrustDays`（1..365，observe 不生效 / enforce 应用）与代码常量 `AUTH_DEVICE_TRUST_DAYS_DEFAULT = 30` 兜底；原公开 env 已移除），影响后续 AT 的 `mfaVerified`。
- **全局 MFA 守卫**：已登录非 visitor 用户必须 `mfaSetup=true`；否则 40114。未在本设备证明过第二因子则 40115。
- **visitor 豁免按 effective 口径**：只有 effective 角色集合**恰好只有 visitor** 才跳过 MFA（SWITCH 当前 visitor / COMBINE 只绑定 visitor）。`visitor + 业务角色 COMBINE` 不豁免；`auth_client_policy.require_mfa=true` 时该端取消 visitor 豁免，所有账号都要完成 MFA。授权端口异常时 fail-closed（不跳过 MFA）。
- **ticket**：只有**首次开启** MFA 成功后签发的一次性短时凭证，用于 `/auth/mfa/verify` 收尾；换绑不签发。

## 2. 关键表与缓存键 {#tables-and-cache}

| 类型 | 名称                                                                    | 作用                                                                                                                                                                                                                                                                            |
| ---- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 表   | `sys_user_mfa`                                                          | 一行一个因子（`totp` / `webauthn`）；`totp_secret_ciphertext`、`webauthn_public_key`、`backup_codes_ciphertext` 等 `select: false` 密文列；TOTP 行有部分唯一约束 `uq_user_mfa_totp_device (user_id, type, device_id) WHERE type='totp'`（迁移 179364 去重后建立，并发绑定兜底） |
| 表   | `sys_user`                                                              | `mfa_setup` 是派生标志；判「是否已配置」不看它，看启用中的因子行                                                                                                                                                                                                                |
| 表   | `sys_user_device`                                                       | `trusted` 标记；只能由真实第二因子验证写入                                                                                                                                                                                                                                      |
| 缓存 | `AUTH:MFA:TICKET:<userId>:<deviceId>:<sessionId>`                       | 首次开启成功后的第二因子证明 ticket，TTL 120 秒，`GETDEL` 原子消费                                                                                                                                                                                                              |
| 缓存 | `AUTH:MFA:VERIFIED:<userId>:<deviceId>:<sid>`                           | 本会话第二因子可信缓存，TTL = AT 有效期；刷新不延长。**必须带 sid**：同设备可并存多端，一次证明只属于完成证明的那个会话；省略 `sid` 的 `AUTH:MFA:VERIFIED:<userId>:<deviceId>` 只保留为**设备级兼容读**（因子管理策略「本设备任一会话验证过」），不是 Guard 的鉴权判据          |
| 缓存 | `AUTH:MFA:TOTP:<userId>:<deviceId>`                                     | `generate` 后的待绑定 TOTP secret，TTL 30 秒                                                                                                                                                                                                                                    |
| 缓存 | `AUTH:MFA:TOTP_STEP:<userId>:<mfaRowId>`                                | TOTP 时间步防重放（单调递增 timeStep，TTL 180 秒覆盖 ±30s 容差窗口；按 `sys_user_mfa.id` 分因子，换绑新行即新键）；Redis 原子 Lua CAS，故障 fail-closed 50302                                                                                                                   |
| 缓存 | `AUTH:MFA:WEBAUTN:<userId>:<deviceId>:<registration 或 authentication>` | WebAuthn challenge，TTL 30 秒                                                                                                                                                                                                                                                   |

## 3. 接口清单 {#endpoints}

统一响应壳 HTTP 200 + `body.code`。TOTP / WebAuthn 的控制器类级挂 `MFAFree + LockFree`，因此这些自助端点不经过全局 MFA 守卫；真正的访问控制由「已登录 + 因子变更策略」承担。`/auth/mfa/*` 与 `/system/user/mfa/totp/*` 类级同时挂 `SignFree`（v3-only）：MFA-pending 会话尚无可用 `sk1-`、native 没有 `pk1-`，仍可完成 MFA 收尾；端点仍强制 AT 与 MFA / Lock 守卫。

| 方法 / 路径                                           | 守卫/权限                                                                                                                                                             | 说明                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET `/auth/mfa/status`                                | MFAFree + LockFree                                                                                                                                                    | 当前用户/设备可用的 MFA 方法状态                                                                                                                                                                                                                                                                                                                                     |
| POST `/auth/mfa/verify`                               | MFAFree + LockFree + `@WalnutTx()`                                                                                                                                    | **只认 ticket**；无 ticket → 40115；首次开启的收尾                                                                                                                                                                                                                                                                                                                   |
| POST `/system/user/mfa/totp/generate`                 | MFAFree + LockFree + 因子变更策略                                                                                                                                     | 已配置账号必须先有既有因子证明；生成 secret/QR，缓存 30 秒                                                                                                                                                                                                                                                                                                           |
| POST `/system/user/mfa/totp/bind`                     | MFAFree + LockFree + 因子变更策略 + `@WalnutTx()`                                                                                                                     | 校验 TOTP 码（时间步 claim 防重放），落库 secret + 备用码；按 user/device 串行化 + 部分唯一索引兜底（并发不同 ticket 仅一个成功）；首次开启成功后签发 ticket                                                                                                                                                                                                         |
| POST `/system/user/mfa/totp/verify`                   | MFAFree + LockFree + `@WalnutTx()`                                                                                                                                    | 登录/敏感操作共用：TOTP 或备用码；成功后写 verified + 轮换 RT；**备用码不能授予 trusted device**（恢复后清 / 禁用设备信任，仅真实 TOTP / WebAuthn 可信任）                                                                                                                                                                                                           |
| PUT `/system/user/mfa/totp/status`                    | admin realm：权限守卫要求 `system:user:mfa:totp:updateStatus`（管理员权限点）；app realm：`SysUserMfaTotpStatusGuard` 放行本人自助（不挂 admin 权限点）+ 因子变更策略 | 启用/停用 TOTP 行；admin realm 保留静态权限门禁，app realm 为本人自助分支（无 admin 权限点；未知 / 缺失 realm fail-closed 走 admin 分支）；已配置账号无既有因子证明 → 40115（与 unbind 同判据）                                                                                                                                                                      |
| DELETE `/system/user/mfa/totp/unbind`                 | MFAFree + LockFree + 因子变更策略 + `@WalnutTx()`                                                                                                                     | 物理删除 TOTP 行（备用码随行同删），同事务回落 `mfa_setup`                                                                                                                                                                                                                                                                                                           |
| POST `/system/user/mfa/totp/backup-codes/regenerate`  | MFAFree + LockFree + 因子变更策略 + 动态限流 4/60s + `@WalnutTx()`                                                                                                    | **重新生成备用码**：必须携带 `MFA_ENROLL` 再认证 ticket（start 只验、成功写前原子消费）+ 现有因子证明（当前 TOTP 或一枚未用备用码；TOTP 受时间步防重放保护）。事务内行锁串行，整组原子替换 10 枚新码（旧码立即全部失效），响应 `Cache-Control: no-store` 且只返回一次；写审计事件 `MFA_BACKUP_CODES_REGENERATE`（只记标识，不含码 / 票据）；不返回旧 secret / 二维码 |
| POST `/system/user/mfa/webauthn/register/options`     | MFAFree + LockFree + 因子变更策略                                                                                                                                     | 生成注册 options，challenge 缓存 30 秒                                                                                                                                                                                                                                                                                                                               |
| POST `/system/user/mfa/webauthn/register/verify`      | MFAFree + LockFree + 因子变更策略                                                                                                                                     | 验注册响应并落库；首次开启成功后签发 ticket                                                                                                                                                                                                                                                                                                                          |
| POST `/system/user/mfa/webauthn/authenticate/options` | MFAFree + LockFree                                                                                                                                                    | 无启用 WebAuthn 行 → 40401                                                                                                                                                                                                                                                                                                                                           |
| POST `/system/user/mfa/webauthn/authenticate/verify`  | MFAFree + LockFree + `@WalnutTx()`                                                                                                                                    | 验断言；成功后写 verified + 轮换 RT                                                                                                                                                                                                                                                                                                                                  |
| GET `/system/user/mfa/webauthn/list`                  | MFAFree + LockFree（已登录本人）                                                                                                                                      | 列当前用户 WebAuthn 凭证管理元数据（id / name / deviceId / credentialIdPrefix / status / createdAt / lastUsedAt；不返回公钥密文）；Round 2 本地提交 `3a3af38e`（未 push，AU-08 关闭）                                                                                                                                                                                |
| DELETE `/system/user/mfa/webauthn/unbind/:id`         | MFAFree + LockFree + 因子变更策略 + `@WalnutTx()`                                                                                                                     | 解绑本人一条 WebAuthn 凭证；已配置账号需既有因子证明 / trusted（40115）；写审计事件 `MFA_CREDENTIAL_UNBIND`；Round 2 本地提交 `3a3af38e`（未 push）                                                                                                                                                                                                                  |

> 三个 `verify` 端点（`/auth/mfa/verify`、TOTP verify、WebAuthn authenticate verify）都挂 `AuthRefreshEntryGuard`。它按 RT-01 校验 RT 行归属当前 AT 的 `(userId, deviceId)`：不一致 40102 且**不触发撤销副作用**；legacy 行（`session_id = NULL`）不接受 MFA 轮换（40101，先走一次 refresh 回填）。详见 [Token 与会话](./token-session.md#rt-01)。
>
> **验证结果指标**：`/auth/mfa/verify`、TOTP verify、WebAuthn authenticate verify 与
> `/security/sensitive/verify` 的 MFA step-up 都会计入 Prometheus 计数器
> `walnut_auth_mfa_verify_total{realm, client_type, factor, result}`（`factor`：`totp` / `webauthn` /
> `backup_code` / `unknown`；`result`：`success` / `failure`；无 PII 标签）；失败率 =
> `failure / (success + failure)`，供 30 天观察 runbook 使用。

**admin 端 MFA 管理 UI（2026-12-16 现状，CL-03 / 审计复核；Round 2 本地提交补齐 WebAuthn 管理）**：

- 已接：`/me/tabs/security/tab2` 的 TOTP 首绑 / 启用停用 / 换绑（先 `unbind` 再绑定，即解绑 + 再认证 + 重新绑定）/ 解绑（均带确认与权限/visitor 门控；停用动作要求 `system:user:mfa:totp:updateStatus`）；**重新生成备用码**（再认证弹窗拿 `MFA_ENROLL` ticket → 输入当前 TOTP 或备用码 → 一次性展示新码，支持复制 / 下载；旧码立即失效）；WebAuthn 绑定（支持多凭据添加）与**凭证列表 / 单把解绑**（Round 2 本地提交 `3a3af38e` + `f465f005`，未 push；`AU-08` 关闭）。
- **secret hygiene（`AU-09` 定案）**：已绑定 TOTP **永不重显旧 secret / 二维码 / 旧备用码**；页面明确提示「身份验证器丢失 → 换绑（解绑 + 再认证 + 绑定）」，备用码仅在持有有效因子时可整组重新生成一次展示。**2026-12-17 复审修复**：TOTP bind 时间步 claim 防重放；备用码恢复不授予 trusted device（`MfaVerified` 以 WebAuthn 恢复可信，备用码路径清除 / 禁用可信）；`sys_user_mfa` 增加 TOTP 部分唯一索引 `uq_user_mfa_totp_device`（迁移 179364），与每用户/设备串行化共同保证并发绑定只有一个胜者。
- **realm 双域自助**：`/system/user/mfa/totp` 与 `/system/user/mfa/webauthn` 控制器为 `@RequireRealm(admin, app)` 自助面（只按 token `userId` 限定本人）。`PUT /system/user/mfa/totp/status` 由 `SysUserMfaTotpStatusGuard` 按 realm 分流：**app realm 走本人自助分支（不挂 admin 权限点，仅按本人 `userId` 与因子变更策略）**，**admin realm 仍要求 `system:user:mfa:totp:updateStatus`（未知 / 缺失 realm fail-closed 走 admin 分支）**。`/auth/mfa/status` 与 `/auth/mfa/verify` 同样双域；app MFA 由端策略 `require_mfa` / `require_mfa_setup` 驱动。`miniapp` MFA 页只在主因子 TOTP 下提供「信任此设备（默认 30 天）」显式开关（默认关，备用码恢复强制 `trusted=false`）。

## 4. 流程图：首次开启 vs 换绑 {#first-setup-vs-rebind}

```mermaid
flowchart TD
  S["已登录：只有第一因子 AT"] --> P{"账号已有启用中的因子？"}
  P -->|"否：首次开启"| A1["generate / bind<br/>或 webauthn register"]
  A1 --> A2["校验真实因子<br/>TOTP 码 / WebAuthn 注册响应"]
  A2 -->|失败| X0["40000 verifyCodeError / verifyFail"]
  A2 -->|成功| A3["落库因子<br/>签发 AUTH:MFA:TICKET 120s"]
  A3 --> A4["POST /auth/mfa/verify"]
  A4 --> A5{"GETDEL ticket 成功？"}
  A5 -->|是| A6["置 mfa_setup<br/>按 trusted 写设备信任<br/>写 AUTH:MFA:VERIFIED<br/>轮换 RT"]
  A5 -->|否| X1["40115 MFA_VERIFY_FAILED"]

  P -->|"是：换绑 / 新增 / 停用"| B1{"本会话 AUTH:MFA:VERIFIED<br/>（含 sid）或 trusted？"}
  B1 -->|否| X2["40115<br/>第一因子不能改因子"]
  B1 -->|是| B2["允许换绑 / 新增 / 停用<br/>不签发 ticket"]
  B2 --> B3["下一请求仍由 mfa.guard 判定"]
  B3 -->|"无 ticket 调 /auth/mfa/verify"| X3["40115"]
  B3 -->|"TOTP / WebAuthn verify 成功"| B4["写 AUTH:MFA:VERIFIED<br/>轮换 RT"]
```

图里的两条「失败路径」是 P0-1 / P0-A 的核心：

- **只有第一因子 AT 的攻击者不能直接调 `/auth/mfa/verify`**：没有 ticket 一律 40115。旧实现把「用户登记过 MFA 类型」当放行条件，等于第一因子即可声明第二因子已完成。
- **只有第一因子 AT 的攻击者不能换绑**：`generate / bind / unbind / totp status / webauthn register` 在账号已有启用因子时，必须先有本会话 `AUTH:MFA:VERIFIED:<userId>:<deviceId>:<sid>` 或 trusted 设备证明（因子管理策略的兼容读仍按设备级 `AUTH:MFA:VERIFIED:<userId>:<deviceId>:*` 判「本设备任一会话验证过」）；否则 40115。否则「解绑/停用旧 TOTP → 绑自己的验证器」就是一条完整的绕过链。
- **首次开启不需要既有证明**：此时没有可被绕过的因子；绑定成功后的 ticket 才是证明。
- **`/auth/mfa/verify` 不是通用第二因子输入端点**：它只做首次开启的收尾。新设备登录后要输入 TOTP/WebAuthn 码，走的是 `/system/user/mfa/totp/verify` 或 `/system/user/mfa/webauthn/authenticate/verify`。

全局 `mfa.guard` 的判定顺序：

```mermaid
flowchart LR
  N["未登录"] -->|放行| OK["继续后续 Guard"]
  V["effective 集合恰好只有 visitor<br/>且 require_mfa=false"] -->|放行| OK
  U["mfaSetup = false"] -->|40114| X["拒绝"]
  T["AT.mfaVerified = true"] -->|放行| OK
  C["AUTH:MFA:VERIFIED:<userId>:<deviceId>:<sid> 命中"] -->|放行| OK
  O["以上都不满足"] -->|40115| X
```

守卫读 `AUTH:MFA:VERIFIED` 时已走统一 `getWalnutAdminDeviceId` helper（签名 cookie 优先、非浏览器端 `x-device-id` 回落）；`require_mfa` 由 `AuthClientPolicyService` 按 `(realm, clientType)` 策略解析（K7b 已落地），**未登录请求按 admin-web 最严档位**。

## 5. 失败模式与错误码 {#errors}

| 码    | 含义               | 触发                                                                                                                         |
| ----- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| 40114 | 需要 MFA 验证      | 已登录且未命中 visitor 豁免，`mfaSetup=false`；`require_mfa=true` 的端 visitor 也会被要求先配置 MFA                          |
| 40115 | MFA 验证失败       | 无 ticket 调 `/auth/mfa/verify`；已配置账号无既有因子证明就换绑/停用因子；visitor 豁免未生效时本设备未验证且无 verified 缓存 |
| 40000 | 业务错误           | TOTP 码错、备用码耗尽、`alreadyBound`、WebAuthn 验签失败、challenge 缺失/过期                                                |
| 40401 | 数据不存在         | 未绑定 TOTP、无启用 WebAuthn 凭证、`unbind` 删除 0 行                                                                        |
| 40101 | AT 过期/会话不存在 | 自助 MFA 端点仍要求登录态；AT 过期或会话被撤销需先刷新/重新登录                                                              |
| 50302 | 依赖不可用         | TOTP 时间步防重放 Redis CAS 不可用（**fail-closed**，不放行未经防重放校验的 TOTP；用户稍后重试，不误报验证码错误）           |

## 6. 测试覆盖 {#tests}

| 层            | 文件                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API           | `apps/server/apps/api/test/api/system/user/user-mfa.api-spec.ts`、`user-mfa-backup-codes.api-spec.ts`（W-11 防重放 / 并发单胜者 / 备用码重生成全链，真实 PG + Redis）、`app-realm-account-mfa.api-spec.ts`（app 账号互联 / app MFA / 资料扩展 13 场景，真实 PG + Redis）、`user-mfa-guard.api-spec.ts`、`api/security/sensitive-totp.api-spec.ts`、`api/auth/authz-p0.api-spec.ts`、`apps/server/apps/api/test/api/system/user/webauthn-manage.api-spec.ts`（Round 2 本地提交 `3a3af38e`，未 push） |
| 集成（PG）    | `apps/server/apps/api/test/integration/auth/user.mfa.pg.int-spec.ts`、`apps/server/apps/api/test/integration/auth/totp.bind-concurrency.pg.int-spec.ts`（绑定串行 / 并发单胜者）、`apps/server/apps/api/test/integration/db/totp-bind-unique-migration.int-spec.ts`（179364 去重与部分唯一索引）、`apps/server/apps/api/test/integration/auth/user.identity.keep-one.pg.int-spec.ts`（keep-one 并发）                                                                                               |
| 纯单测        | `apps/server/libs/identity/src/user_mfa/totp/__tests__/totp.service.spec.ts`、`totp.service.replay-regenerate.spec.ts`、`apps/server/libs/identity/src/user_mfa/shared/__tests__/user_mfa.shared.service.spec.ts`、`apps/server/libs/identity/src/user_mfa/__tests__/webauthn.manage.spec.ts`、`apps/server/libs/auth/src/modules/mfa/__tests__/mfa.service.spec.ts`、`mfa.post.service.spec.ts`、`apps/server/libs/guards/src/guards/__tests__/mfa.guard.spec.ts`                                  |
| 策略          | `apps/server/libs/identity/src/user_mfa/mfa.policy.service.ts`（因子变更策略的实现与注释）                                                                                                                                                                                                                                                                                                                                                                                                          |
| 缓存键 / 前端 | `apps/server/libs/cache/src/service/__tests__/mfa.cache.spec.ts`（verified 按 sid 分键、设备级兼容读、TOTP 时间步 CAS）、`apps/server/libs/cache/src/__tests__/cache.service.spec.ts`、`apps/admin/src/views/me/tabs/security/tab2/__tests__/mfa-actions.test.ts`、`backup-codes-view.test.ts`、`apps/miniapp/src/pages/mfa/mfa-controller.test.ts`                                                                                                                                                 |

## 7. 关联 ADR 与计划 {#related}

- [系统账户外围域](../modules/system-account.md) §5 —— 表形态、TOTP 闭环、WebAuthn 边界与两套端点分工。
- [后端多端认证与权限升级计划](../../plans/auth-multi-client-upgrade-plan.md) —— P1-7（按 clientType 声明是否需要 MFA）与 P0-A 的安全复审背景。
- [认证全链](../modules/auth.md) §3.4 —— `auth/mfa/verify` 与 system 两个验证通道的现行口径。
- **P1-7 现状**：`require_mfa` 已由 `mfa.guard` 按 `(realm, client_type)` 消费（`true` 取消 visitor 豁免，`false` 保持账号级基线），四端都已接线（K7c 起 `(admin, miniapp)` / `(admin, mobile-app)` 也走现役策略行）。MFA Guard 读 deviceId 已走统一 helper（签名 cookie 优先、`x-device-id` 回落）；CAP / Lock 的 deviceId 已由 Round 2 本地提交 `5bb3cba5` 统一走 `resolveGuardDeviceId`（未 push，`AU-05` 关闭）。管理员在 `miniapp` / `mobile-app` 的 OTP 登录后必须先完成 MFA verify（否则业务端点 40115）。`auth/mfa/verify` 若被会话管理 API 取代，§3 与 §4 的收尾路径也要同步。
- **2026-12-16 实现 + 新波次**：admin native 登录观察期的 **MFA verify 失败率**指标已落地为
  `walnut_auth_mfa_verify_total{realm, client_type, factor, result}`（阈值 > 5% 或 2× 基线；
  失败率 = `failure / (success + failure)`）；标准 CAP 已覆盖四端（`admin-desktop` / `mobile-app`
  `cap-js`，`miniapp` `cap-wx` 经 WXWebAssembly），miniapp 的 CAP 等价例外与 2027-12-31 门禁已移除，
  MFA 前置不变（ADR 0043 / 0044）；30 天观察执行与外部看板 / 告警接线仍待上线；见
  [Runbook](./runbook.md#native-observation)。新增策略字段 `require_mfa_setup` 可显式覆盖 realm
  默认的 MFA 绑定要求（`allowed_login_channels` / `require_mfa_setup` 在 admin 策略页可编辑）；Policy
  Center v1 后端 + Admin UI 已落地（策略键迁入 `sys_policy_value`；admin `/system/policy-center` 五 tab / FamilyEditor / diff / 回滚 / 模式 / 例外 / simulate 已可用）；**2026-12-16 运行期波次**补齐 observe / enforce 语义（安全族 / 不变量恒 enforce-only；仅五个运行期调参 preview 族可 observe，observe 只记录不生效；观察评估只读、不自动晋升；`auth.mfa` 等安全配置仍 enforce-only），见 ADR 0045 / 0046 与 [app_setting 迁移计划](../../plans/auth-config-policy-center-migration-plan.md)。
