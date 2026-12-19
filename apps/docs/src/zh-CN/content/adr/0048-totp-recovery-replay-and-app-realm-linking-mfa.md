# ADR-0048: TOTP 恢复 / 防重放与 app realm 账号互联 / MFA 边界

**Date:** 2026-12-17
**Status:** Accepted

## Context

2026-12-16 的审计与实施把「账号安全管理」推到两个仍需明确产品边界的横切面：

- **TOTP 恢复**：已绑定 TOTP 的旧实现希望补「重新显示二维码 / 备用码」，但旧 secret / 二维码
  属于长期凭据材料，重显会扩大暴露面；备用码又必须能恢复（设备丢失是真实运维场景）。同时
  TOTP 6 位码在 ±30s 容差窗口内可被重放，仅靠无状态 `otplib.verify` 无法阻止同一时间步被
  并发或重复使用。
- **app realm 账号互联与 MFA**：app 用户已经能经 OTP / OPAQUE 登录，但身份绑定 / 解绑、OAuth
  列表 / 解绑、MFA 自助与资料字段（年龄等）在 realm / 口令模型收口后解冻。若不明确「不自动合并」
  与 keep-one 判据，并发绑定、跨 realm 同标识冲突与解绑最后一个登录方式都会产生接管或锁死风险；
  若为 app 另造一套 MFA 通道，又会造成双实现与策略漂移。

所有者口径为长期、现代、成熟且安全的默认：保护恢复路径但不重显旧 secret；用原子操作阻止重放；
账号绑定绝不静默合并；MFA 与资料能力复用既有安全通道并由 `(realm, clientType)` 策略驱动。

## Decision 1: 旧 TOTP secret / 二维码永不重显；备用码走再认证 + 因子证明整组重生成

- `POST /system/user/mfa/totp/generate` 在已有启用 TOTP 时返回已存在（40001），不返回旧 secret
  或二维码；丢失验证器只能「解绑 + 再认证 + 重新绑定」。
- 新增 `POST /system/user/mfa/totp/backup-codes/regenerate`：必须携带 `MFA_ENROLL` 再认证
  ticket（start 腿只验不消费，写入前原子消费）与**现有因子证明**（当前 TOTP 或未用过的备用码）；
  动态限流 4 次/60s；事务内行锁串行并整组替换 10 枚新码（旧码立即全部失效）；响应
  `Cache-Control: no-store` 只展示一次；写 `MFA_BACKUP_CODES_REGENERATE` 审计（只含标识 / 因子
  类型，不含码 / 票据原文）。失败路径不写码、不烧票（错码不消费票据）。
- admin 安全设置页通过再认证弹窗 + 因子证明输入 + 一次性展示 / 复制 / 下载；丢失设备给出换绑
  指引；VisitorDeny 保持只读拒绝。

## Decision 2: TOTP 时间步防重放使用 Redis 原子单调 CAS，故障 fail-closed

- 按 `(userId, sys_user_mfa.id)` 维护单调递增的已接受 `timeStep`（`AUTH:MFA:TOTP_STEP:*`，
  TTL 180s 覆盖 ±30s 容差窗口；换绑生成新行即新键空间，不会被旧因子最后一步锁死）。
- 仍保留 otplib `±30s` 容差（过去 / 当前 / 未来步各可接受一次）；同一时间步重放拒绝为
  `40000 verifyCodeError`；并发同一时间步只有单胜者。
- Redis 不可用 / 超时 → **50302 fail-closed**，不放行未经防重放校验的 TOTP；日志只记录标识与
  异常名，不含 secret / 验证码 / 备用码。TOTP 未命中或时间步重放才回落一次性备用码（行锁 +
  消费删项）；备用码耗尽会同步回落 `mfa_setup`。

## Decision 3: app realm 身份绑定不自动合并、全局冲突受控、keep-one 含 OAuth

- 自助身份端点只允许 `phoneNumber` / `emailAddress`（`password` 走 OPAQUE，非登录身份拒绝
  40099）；login 用途按 canonical 值规范化（手机号 / 邮箱大小写、区号等），在事务内取
  canonical 标识 advisory lock 后再查重，DB 唯一冲突（23505）统一翻译为受控 40000。
- 同一手机号 / 邮箱不得跨用户或跨 realm 重复绑定；**不做自动合并**（不把既有账号按同邮箱 /
  手机号静默接管），冲突返回 40000 并保持行不落库。并发绑定恰一成功，另一受控 40000。
- 解绑 keep-one 判据包含验证过的登录身份、口令（OPAQUE 身份）与**另一启用的 OAuth 绑定**；
  只剩最后一个登录方式时拒绝解绑。OAuth 列表只回脱敏 `providerId`；OAuth 解绑需敏感操作证明、
  同样走 keep-one，审计不记录原文。
- 登录身份新增不强制踢出现有会话但清授权快照；移除 / 改绑 / 停用 / OAuth 解绑额外 bump
  `authzVersion`（旧 AT 40120，刷新可自愈）并在事务提交后清权限快照；visitor 写操作拒绝。

## Decision 4: app realm MFA 复用同一通道、由策略驱动；资料扩展使用契约边界

- `/auth/mfa/status`、`/auth/mfa/verify`、`/system/user/mfa/totp`、`/system/user/mfa/webauthn`
  与敏感校验均开放双域自助（只按 token `userId` 限定本人）；是否要求 MFA 由
  `(realm, clientType)` 的 `require_mfa` / `require_mfa_setup`（realm floor 只可收紧）决定。
- 登录签发 AT 时写入 `mfaSetupRequired`（策略字段 OR `require_mfa`），仅作为客户端登录后
  UX 分流提示，**不是授权判据**；真正拒绝仍由实时 `MfaGuard` 执行。miniapp / mobile-app 不再
  按 realm 硬编码 MFA 分流：已绑定未验证 → MFA 页；策略要求但未绑定 → 引导去 Web / App 账号
  中心首绑（移动端撤销刚建立会话并留在登录页，避免带 40114 会话进首页）；其余进首页。
- `PUT /system/user/mfa/totp/status` 由 `SysUserMfaTotpStatusGuard` 分域：app realm 走本人
  自助（服务层仍要求既有因子证明才能停用），admin realm 原样走权限点
  `system:user:mfa:totp:updateStatus`（root 短路 / visitor 40105 / 精确权限码），未知 / 缺失
  realm 走 admin 分支 fail-closed。
- 个人资料开放 `age`（契约范围 `USER_AGE_MIN..USER_AGE_MAX`，仅展示，不参与登录 / 账号查找 /
  合并），并统一校验 `nickName` / `description` 长度、控制字符与头像 URL（仅 http(s) 或站内
  相对路径，拒绝 `javascript:` / 协议相对 `//`）；服务层与 DTO 同源兜底。admin
  `AppSelfService`、miniapp profile 与 mobile 路由按同一契约展示 / 提交，visitor 只读。

## Alternatives considered

- **重新显示旧 TOTP secret / 二维码以降低支持成本**：会让任何短期会话泄漏转化为长期 TOTP
  凭据泄漏；设备丢失用「再认证 + 换绑」即可恢复，不采用重显。
- **自动合并同邮箱 / 手机号的账号或跨 realm 复用**：会引入账号接管、权限域混淆与不可逆数据
  合并；坚持显式绑定 + 冲突 40000 + 人工处理。
- **只在 DB 行上记录最后使用的 TOTP 步 / 仅用 otplib 无状态校验**：无法覆盖并发请求与多副本，
  也无法在 Redis 故障时给出明确失败语义；不采用。
- **为 app realm 另建 MFA 接口或先隐藏 app MFA**：双实现会漂移，隐藏则无法由策略按端开启；
  复用统一 TOTP / WebAuthn 通道 + 策略驱动是维护成本更低且安全边界一致的选择。
- **把年龄等资料加入登录标识或允许任意头像 URL**：会污染身份解析与前端注入面；资料保持展示
  字段并做严格值域校验。

## Consequences

- 正面：TOTP 恢复有受控且可审计的路径，旧 secret 不再因 UI 需要被重显；重放与并发绕过被原子
  操作挡住且故障方向 fail-closed；app 账号绑定 / 解绑具备明确冲突、keep-one 与撤销语义；
  app MFA 与资料复用既有通道 / 契约，策略和客户端分流一致。
- 负面：丢失验证器需要走解绑 / 再认证 / 重绑，操作步骤多于「重新显示二维码」；Redis 故障时
  TOTP 验证返回 50302（可用性换安全性）；app 用户首次绑 MFA 在移动端会提示切到 Web 账号中心，
  需后续评估移动端首绑 UI；既有 `app-password-v1` 残留仍按运营宽限期处理。
- 约束：不得重显旧 TOTP secret / 二维码；不得绕过 `MFA_ENROLL` 再认证或现有因子证明重生成备用码；
  TOTP 绝不能绕过时间步 CAS；不得按同邮箱 / 手机号自动合并账号；不得在客户端按 realm 硬编码
  MFA 义务（必须消费服务端策略 / AT 提示）。

## Implementation Progress

- 已完成（2026-12-16/17 收口波次；已随 2026-12-17 收口 26 个本地提交提交，未 push）：`apps/server/libs/identity/src/user_mfa/totp/{totp.service,totp.dto}.ts`、
  `apps/server/apps/api/src/modules/system/identity/mfa/{totp.controller,webauthn.controller,totp-status.guard}.ts`、
  `apps/server/libs/cache/src/service/mfa.cache.ts`、`apps/server/libs/identity/src/user_identity/user_identity.service.ts`、
  `apps/server/libs/identity/src/user/services/user.me.service.ts`、`apps/server/libs/auth/src/modules/admission/auth-policy.resolver.ts`、
  `apps/admin/src/views/me/tabs/security/tab2/{index.vue,mfa-actions.ts,BackupCodesView.vue,RegenerateBackupCodesModal.vue}`、
  `apps/admin/src/views/app/self-service/**`、`apps/miniapp/src/pages/{login/post-login.ts,mfa/**,profile/index.vue}`、
  `apps/mobile-app/src/{views/login/login-flow.ts,http/clientType.ts}`。
- 测试证据：`apps/server/apps/api/test/api/system/user/user-mfa-backup-codes.api-spec.ts`、
  `apps/server/apps/api/test/api/system/user/app-realm-account-mfa.api-spec.ts`（13 场景真实 API）、
  `apps/server/libs/identity/src/user_mfa/totp/__tests__/totp.service.replay-regenerate.spec.ts`、
  `apps/server/apps/api/src/modules/system/identity/mfa/__tests__/totp-status.guard.spec.ts`、
  `apps/admin/src/views/me/tabs/security/tab2/__tests__/{mfa-actions,backup-codes-view}.test.ts`、
  `apps/miniapp/src/pages/mfa/mfa-controller.test.ts`、`apps/miniapp/src/pages/login/post-login.test.ts`、
  `apps/miniapp/src/api/profile.test.ts`、`apps/mobile-app/src/views/login/login-flow.test.ts`。
- 外部人工门禁：移动端真机 / 小程序真机仍按
  [移动端真机验收清单](../plans/mobile-app-real-device-acceptance-checklist.md)（AU-22）执行，未声称已做。

## Related

- [Auth 权限模块全量审计实施报告（2026-12-15）](../reports/auth-module-audit-2026-12-15-implementation.md)
- [Auth 权限模块审计决策记录（2026-12-15）](../plans/auth-module-audit-2026-12-15-decisions.md)
- [Auth realm 隔离与能力矩阵统一设计](../plans/auth-realm-capability-unification-plan.md)
- [MFA 手册](../backend/permissions/mfa.md) ｜ [登录与账号域](../backend/permissions/login-account.md)
- [ADR 0043 Auth realm 隔离与能力矩阵统一](./0043-auth-realm-capability-unification-and-unified-opaque.md)
- [ADR 0045 内部有类型策略 / 能力中心演进](./0045-internal-typed-policy-center-evolution.md)
