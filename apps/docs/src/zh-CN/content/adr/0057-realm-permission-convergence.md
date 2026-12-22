# ADR-0057: Realm × 权限体系收敛——保留账号域，clientType 管端，RBAC 管功能

> **已被 [ADR-0059](./0059-realm-exit-authorization-and-staged-removal.md) 取代**：用户目标改为**彻底删除 realm**，按阶段先退出授权再删账号域；本页保留作调研背景与原收敛方案记录。

> **设计提案（Proposed）**：基于 Round11 只读审计（259 handlers / 57 controllers 全量 AST 对账）；**未实施**。全量矩阵、C-01…C-06 冲突与 10 个待拍板点见 Round11 Realm 审计报告。

**Date:** 2026-12-20
**Status:** Superseded by ADR-0059

## Context

用户指出：realm 最初参考 sa-token 为多端控制引入，现在与 RBAC 权限体系有冲突 / 冗余；Ali STS、第三方 vendor keys 等 shared 能力以后肯定要给小程序 / APP / 桌面端用，共享端点不应有 realm 防护。

审计事实：

- `Realm = {admin, app}` 今天已**不是多端轴**，而是账号域 / 权限域（role / menu 归属）/ 安全下限与默认值；端由 `ClientType`（admin-web / admin-desktop / miniapp / mobile-app）表达。
- **4 个 shared handler**（`/auth/keys`、`/shared/ali/sts`、`/shared/area/children`、`/shared/area/feedback`）已是 `@RequireRealm(admin, app)`、无 `@RequireClientType`，**realm 门不是当前阻碍**；另有 **1 个双域自助** `PUT /system/user/mfa/totp/status`（有独立权限点 / 两套授权语义，但**不是** shared handler——Round11 review P2-4 已纠偏，旧文「5 个 shared」是误算）。真正阻碍是：app realm 无 RBAC grant；客户端未接线（mobile 已有设备 RSA，但通用字段解密 / 加密响应消费未接；miniapp 有引擎未配置）；Ali STS 的 F-12 策略对非 visitor 是 bucket 级只读 + 上传；无 STS / vendor key 的专属审计与限流；文档旧表述「native 无 RSA / 40012」已按 Round6 四端设备 RSA 现状修正（`@EncryptResponse` 仍不是授权边界）。
- 冗余 / 冲突：共享权限在每个 realm 各有一份菜单（seed 双份）；`PUT /system/user/mfa/totp/status` 按 realm 走两套授权；root / visitor 按名字跨域短路；22 个 admin-only handler 无静态权限；多数 admin-only 不限端（admin 账号可在 native 调管理面）。

## Decision

1. **保留 realm，先收敛不全局删**：realm 只做**账号域 + 安全下限 / 默认值 + 权限域**；`clientType` 只做端 / 载体能力；**RBAC 是唯一功能授权**；Policy Center 只做准入 / 会话 / 义务策略，不授予 RBAC。
2. **shared 能力显式 realm 中立 / 对所有账号域可用**：继续单一 controller / 路由、显式 `@RequireRealm(admin, app)`，不新增 realm 门；以 drift 测试钉住；中期可把“realm 中立”表达为独立元数据（不改变授权语义），不把“去掉 realm 门”当作当前安全修复。
3. **Ali STS / vendor keys 继续默认拒绝**：只给 **app realm 的专用角色** 显式授予，不给 `app-user` 全员；开放前先拍板 F-12（只读 / 上传、`u/<userId>/` 前缀、短 Duration、roleSessionName 归因）并补专属审计 + 限流；`@EncryptResponse` 是字段信封，不是授权边界。
4. **收敛冲突项（分阶段）**：理顺 `PUT /system/user/mfa/totp/status` 的 realm 双语义；取消 root / visitor 名字作为跨域授权依据（改为 safe id / 权限）；为无静态权限的 admin-only handler 补权限或明确 realm 兜底；明确 admin 账号是否允许在 miniapp / mobile 访问管理面（145/153 当前不限端）；共享权限目录与菜单树解耦（分阶段，先说清 domain / permission 归属）。
5. **迁移与工作量**：本轮审计 + ADR 1–2 人日已完成；实现 3–8 人日（P1 1–2：mfa 双语义 / root-visitor 名字语义；P2 1.5–3：admin-only 权限与端边界；P3 1–2：共享权限目录 / 文档与 drift），真正将 STS / vendor keys 开放给 native 另计 2–4 人日；**不在本轮改代码 / seed / DB**；旧库 / 新 seed 需按最终方案重播并做 drift。
6. **文档纠偏**：`app-shared` / `authorization` / `ali` / realm 测试注释里“native 无 RSA / 40012”等旧表述按四端设备 RSA 现状修正；`@EncryptResponse` 不是授权边界。

## Alternatives considered

- **全局删除 realm**：realm 还承担账号域、安全下限和角色 / 菜单归属；全局拆除会牵连登录、RBAC、Policy 与旧库，高风险；拒绝。
- **把 realm 当多端轴 / 继续用 realm 挡 shared**：与 `clientType` 重叠且当前 shared 并未被 realm 挡；方向错误；拒绝。
- **把 shared 无条件开放给全部 app 用户**：F-12 云凭证与 vendor keys 风险高，缺审计 / 限流；拒绝，改为专用角色 + 显式授权 + 护栏。
- **仅做文档 / 不改代码**：审计发现的 mfa 双语义、root/visitor 名字跨域、admin-only 权限缺失与端不设限仍是实际风险；拒绝“只看不改”，但按 P1/P2/P3 分步，不挤在一次性大改里。

## Consequences

- realm 不再被误当作多端 / 租户轴；shared 能力的真正阻塞（RBAC、客户端接线、F-12、审计限流）被显式列出并可逐项拍板。
- 保留账号域与安全下限的既有保护；需要清理菜单重复、名字短路与 admin-only 权限缺口；旧库 / seed 需重播；10 个产品 / 安全拍板点待用户确认，相关行为变更不能静默上线。
- 与设备 SDK / P-256 / riskRef / WebAuthn 独立；不把 realm 重构作为它们的前置。

## Related

- 本 ADR 基于 Round11 [Realm × 权限体系审计报告]（ignored artifact：`verification-artifacts/2026-12-20-round11/reports/realm-permission-audit.md`，含 259 handler 矩阵与 10 个拍板点）。
- Round12 文档归拢：shared handler 计数已按 review P2-4 改为「4 shared + 1 双域自助 `totp/status`」；本 ADR 仍为 **Proposed / 未实施**，Round12 的 v3 / preauth 不改变其结论。当前状态快照见 [Round12 验证快照](../reports/round12-v3-validation.md)。
- 后续注记（2026-12-21）：请求签 / 响应签均已 v3-only，MFA 端点与 session-key 的 challenge / register / status 为 SignFree（后三者另 MFAFree）；不新增权限点，本 ADR 的 realm / RBAC 结论不变。
- 后续注记（2026-12-22 Round17）：Decision 4 的 `PUT /system/user/mfa/totp/status` 已按「统一为本人自助」落地 —— 退役 `SysUserMfaTotpStatusGuard`、`@WalnutAdminDecoratorHasPermission` 与 `@DynamicAuthorization` 例外，删除 `system:user:mfa:totp:updateStatus` 权限点及其 seed 菜单 / admin、developer 角色授权；两域同一套「已登录 + `@RequireRealm(admin, app)`（仅表达两域可登，未知 realm 仍拒绝）+ VisitorDeny + `account_critical` 敏感二次验证 + 服务层 `assertCanManageFactors`」，不再按 realm 分叉。其余 P1/P2 项（root / visitor 名字语义、无静态权限 admin-only handler、admin 端边界等）在本轮未实施；本 ADR 其后由 [ADR-0059](./0059-realm-exit-authorization-and-staged-removal.md) 取代（见顶部状态）。
- [后端权限与安全](../backend/permissions/index.md)、[授权](../backend/permissions/authorization.md)。
- [ADR 0043](./0043-auth-realm-capability-unification-and-unified-opaque.md) —— realm 与统一 OPAQUE 的历史决策（当前实现以上述审计与本文为准）。
