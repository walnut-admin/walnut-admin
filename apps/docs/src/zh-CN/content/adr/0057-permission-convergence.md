# ADR-0057: 权限体系收敛提案——账号隔离、clientType 管端与 RBAC 管功能

> **已被 [ADR-0059](./0059-unified-account-role-permission-and-multiclient-access.md) 取代**：本页只保留当时「保留账号隔离、先收敛授权」的提案与调研背景；最终决策改为统一账号—角色—权限，不再保留账号隔离层。

> **历史提案（未实施）**：基于 Round11 只读审计的权限收敛方案，完整背景与冲突清单以原文及 git 历史为准。

**Date:** 2026-12-20
**Status:** Superseded by ADR-0059

> 术语已归一，旧原文见提交 `843de761`。本页不包含旧标识、旧路径或旧 URL。

## Context

当时账号隔离模型与 RBAC 权限体系出现重复：共享能力要在每个账号分类下各维护一套菜单与授权；部分管理端接口没有静态权限；`root` / `visitor` 以下按角色名短路；扫码确认与部分自助接口存在两套授权语义。讨论的方向有两个：先收敛授权并暂时保留账号隔离，或者直接统一账号—角色—权限。

当时的调研事实：

- 系统已有全局的认证与客户端类型（`admin-web` / `admin-desktop` / `miniapp` / `mobile-app`），端能力由 `clientType` 表达；账号隔离并不是端轴，而是账号分类、权限归属与安全默认值的历史载体。
- 四个共享 handler（`/auth/keys`、`/shared/ali/sts`、`/shared/area/children`、`/shared/area/feedback`）已经向多类账号开放，真正的阻碍不是准入声明，而是 RBAC 授权、客户端接线、STS 策略、审计与限流。
- 冗余与风险包括：共享菜单双份、`PUT /system/user/mfa/totp/status` 两套授权语义、角色名短路、多数管理接口缺少显式权限、管理面是否对移动端开放没有明确判据。

## Decision

1. **当时选择先收敛、暂不统一模型**：账号隔离只用作账号分类与安全默认值，`clientType` 管端，RBAC 是唯一功能授权；Policy Center 只负责准入、会话与义务策略，不授予功能权限。
2. **共享能力显式对多类账号开放**：保持单一 controller / 路由与显式准入声明，由 drift 测试约束；不把「去掉准入声明」当作安全修复。
3. **对象存储临时凭证与第三方 key 保持默认拒绝**：仅向专用角色显式授予，开放前先确定本人前缀、动作集、短有效期、审计与限流；`@EncryptResponse` 不是授权边界。
4. **分阶段处理冲突**：统一 MFA 状态接口；取消 `root` / `visitor` 名字作为授权依据；为无静态权限的管理接口补权限或所有权；明确移动端访问管理面的边界；权限目录与菜单树解耦（暂不拆表）。
5. **调研与文档先行**：记录共享接口、重复菜单、角色名短路与权限缺口的证据；不改代码、seed 与数据库。

## Alternatives considered

- **当时就全局统一账号—角色—权限**：能彻底消除双重授权，但当时认为会同时牵连登录、RBAC、Policy 与旧库，风险高；未采纳，后来由 ADR-0059 采纳。
- **把账号隔离继续当作多端轴**：与 `clientType` 重叠；否决。
- **无条件向所有账号开放对象存储凭证与第三方 key**：风险高、缺少审计与限流；否决，改为专用角色 + 显式授权。
- **只写文档不改代码**：审计发现的 MFA 双语义、角色名短路与管理接口权限缺口仍是风险；否决，但当时按阶段推进，不做一次性大改。

## Consequences

- 当时形成的结论：账号隔离不是端轴；共享能力的真正阻塞是 RBAC、客户端接线、STS 策略、审计与限流。
- 当时保留了账号隔离与安全默认值，并列出需要清理的菜单重复、角色名短路与管理接口权限缺口；这些工作后来由 [ADR-0059](./0059-unified-account-role-permission-and-multiclient-access.md) 与 [ADR-0060](./0060-unified-permission-model-migration-boundaries.md) 一次性收口。
- 本页只作历史追溯；任何现行实现、接口或数据模型的问题以 ADR-0059 / 0060 与现行文档为准。

## Related

- [ADR-0059](./0059-unified-account-role-permission-and-multiclient-access.md) — 最终统一账号—角色—权限与多端准入决策。
- [ADR-0060](./0060-unified-permission-model-migration-boundaries.md) — 本轮破坏性迁移与验收边界。
- [ADR-0043](./0043-auth-capability-matrix-and-unified-opaque.md) — 统一 OPAQUE、能力矩阵与中立 QR 的历史决策。
- [后端权限与安全](/content/backend/permissions/index.md)、[授权](/content/backend/permissions/authorization.md)。
- [权限目录与导航菜单：业界做法、拆分判据与本仓取舍](/content/industry-research/permission-vs-menu)。
