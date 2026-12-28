# ADR-0059: 统一账号—角色—权限与多端准入

**Date:** 2026-12-22
**Status:** Accepted

> 本页是 2026-12-27 Round18 收口后的最终决策记录。原「分阶段退出授权」方案已完成阶段目标，旧账号隔离模型已退出授权与数据模型。术语已归一，旧文本见提交 `843de761` 的历史版本。

## Context

所有账号、所有角色应能在任一端登录，功能只由角色与权限决定。历史上为了多端隔离引入的账号隔离模型，后来同时承担账号分类、权限归属、安全下限、注册默认与策略维度，与 RBAC 产生双重授权；角色名短路（`root` / `visitor`）和按账号分类硬编码的端限制又让权限真假分散在多个层。

Round17 调研确认：登录准入不应读取角色；`root` / `visitor` 的特殊行为应改为显式角色属性；共享能力应对所有具备权限的账号开放；`clientType` 已经能表达端与载体能力。最终必须统一为「账号—角色—权限」一套模型，端只由 `clientType` 与能力表达。

## Decision 1: 全局一套账号、角色、菜单与权限

- 账号、角色、菜单、权限码全局唯一，不再按账号分类划分数据面或权限域。任何账号可以在任意端登录，前提是端具备对应登录通道与载体能力、账号拥有目标功能权限，并满足当前端点策略与角色安全属性。
- `sys_role` 使用显式安全与保护属性：`is_super`、`is_read_only`、`require_mfa`、`is_protected`（DB snake_case，DTO camelCase）。`root` 的超级能力、`visitor` 的只读语义由这些属性表达，不再按角色名短路；角色名只作展示、种子标识与既有 `@HasRole` 显式角色要求的匹配对象，`is_super` 可越过角色名门。
- 默认角色映射：`root` = super + protected + 要求 MFA；`developer` = protected + 要求 MFA；`admin` = 要求 MFA；`visitor` = 只读 + 要求 MFA；`app-user` 不要求 MFA 且 `data_scope=SELF`；`test-home` / `test-dashboard` 要求 MFA。新角色默认 `require_mfa=true`，其余属性默认关闭。
- 角色管理接口至少允许编辑 `requireMfa`；其余保护属性由种子控制、不可通过普通角色写接口修改。保护校验使用 `is_protected` / `is_super`，不再按角色名判断。

## Decision 2: MFA 由端策略与有效角色属性共同决定

- 有效角色集合中任一启用角色满足 `require_mfa=true`，或 `clientType` 对应端策略要求 MFA，即要求 MFA；读取失败按 fail-closed 处理。`require_mfa_setup` 的语义是「端策略要求或角色要求」，不再有角色名豁免。
- 登录签发 AT 时写入的 `mfaSetupRequired` 只作为客户端引导提示，不是授权判据；真正拒绝由实时 `MfaGuard` 执行。TOTP / WebAuthn / 备用码在所有端复用同一套自查与敏感验证通道。
- `PUT /system/user/mfa/totp/status` 统一为本人自助，保留既有因子证明与敏感操作验证，不再存在按账号分类分流的两套授权。

## Decision 3: 注册与默认角色

- 公共自助注册（OTP、OAuth、微信自动建号）一律授予最低权限角色 `app-user`；公共入口不自动创建管理账号。
- 管理端创建用户仍按 `app.functional.role.defaultRole` 选择默认角色。默认角色校验与保护判断使用 `is_protected` / `is_super`，不读取账号分类。
- 登录标识（手机号、邮箱等）全局唯一，身份解析不比较账号分类；登录标识相关审计仍只记录摘要，不因模型统一退回明文。

## Decision 4: 登录通道按端与载体能力开放

- OTP、OPAQUE、扫码登录对 Web、桌面、小程序、手机应用四端开放；OAuth 仅 Web / 桌面，微信登录仅小程序。端差异由载体能力与通道策略表达，不再按账号分类限制入口。
- 删除按账号分类区分的身份冲突分支及其错误码 `40136`、`40137`、相关映射与文案；未知或非法声明仍按受控错误 fail-closed。
- 桌面快捷登录保留固定 loopback 端口与设备密钥签名证明；端只约束载体与证明方式，不限制账号分类。

## Decision 5: 扫码、登录意图与桌面一键登录由「已认证 + 端能力」决定

- 扫码票、登录意图与确认流程不再携带或校验账号分类、目标域、允许域、确认者域；任何已认证且具备对应端能力（如 `qrConfirmUi`）的账号均可确认，确认成功后以确认者账号建立会话。
- 保留票据一次性消费、租约、有效期、绑定关系、防跨账号接管、`matchCode`、限流与审计。桌面一键登录继续要求桌面载体、固定 loopback 端口与设备密钥签名证明，不因放开账号范围而降低证明强度。
- 审计记录实际确认账号与端，不写入已删除的账号分类字段。

## Decision 6: 共享能力与对外授权

- 共享能力（第三方地图 key、对象存储临时凭证、行政区划等）不再以账号分类设门；由权限码、角色绑定与所有权显式授权，未授权一律默认拒绝。
- 对象存储 STS 对所有用户统一只授予本人前缀 `u/<userId>/`；动作集由角色 `is_read_only` 收窄（只读角色只给只读动作）。不再存在按账号分类自动获得桶级权限的路径。
- `@EncryptResponse` 是字段级信封，不是授权边界；共享能力必须有明确权限点、审计与限流。

## Decision 7: 端策略单维化与默认值

- `auth_client_policy` 以 `clientType` 为唯一维度：Web 与桌面（admin-web / admin-desktop）默认会话 TTL 7 天，小程序与手机应用（miniapp / mobile-app）默认 30 天。安全义务由端策略与角色属性表达，不再有账号分类下限或载体上限。
- 删除历史策略族（旧账号策略、账号安全下限、载体上限、二维码确认矩阵）；登录通道策略与注册策略保留通道 / 注册维度。`auth.client-policy` 的 scope 改为只含 `clientType`。
- Policy Center 的 simulate / effective / query / revision 一并去掉旧维度；读写接口使用 `/system/auth/policy/:clientType`。目录版本与策略版本随变更递增。
- 受保护角色与破坏性变更按 [ADR 0060](./0060-unified-permission-model-migration-boundaries.md) 的迁移边界执行。

## Decision 8: 管理面不按账号分类封锁，逐端点补授权

- 管理面接口不再设置「只允许某类账号」的隐式门；每个管理端点必须拥有显式权限点、角色门或所有权 / 敏感验证约束。21 个原先无静态权限的管理端点按报告逐项分类：AppKey 保留 root 专属门；锁屏、设备与设备密钥自助按本人 / 所有权；低敏信息与私有设置按已认证或明确权限；`SysMenuController.getTree` 必须补显式权限或角色门，不能向任意登录用户暴露全量权限树。
- 管理员账号在移动端可以以其角色允许的功能访问端点；功能是否开放以权限点与端能力为准，不再以账号分类为准。

## Decision 9: 菜单表不拆为两张表

- `sys_menu` 继续统一承载导航、按钮与权限码；本轮不拆权限目录表。只保留「全局唯一权限码 + 只读权限目录 + 授权界面按导航 / 权限分组」，并删除重复的共享菜单与重复权限码。
- 触发拆分权限目录与导航菜单的条件（多消费面、无页面权限码增多、导航与权限独立变化等）见 [权限目录与导航菜单调研](/content/industry-research/permission-vs-menu)。

## Alternatives considered

- **保留两套账号隔离体系，只做局部收敛**：能减少本轮改造面，但角色权限仍受账号分类过滤，无法实现「同一账号在任一端按角色权限工作」；否决，历史提案保留在 [ADR 0057](./0057-permission-convergence.md)。
- **继续把账号分类当作端轴**：端控制已经由 `clientType` 与登录通道表达，重复且容易漂移；否决。
- **立即拆分权限目录与导航菜单**：当前权限码与按钮行高度对应，拆表收益低、改造面大；延后到触发条件满足。
- **保留角色名魔法（超级管理员 / 只读访客按名字短路）**：隐藏规则难以审计且会在新增角色时失效；改为显式角色属性。
- **保留按账号分类的对象存储桶级权限**：会把高权限凭证暴露给非预期账号；改为本人前缀 + 角色动作集。

## Consequences

- 正面：账号—角色—权限只有一个真源；所有账号可在任意端按权限工作；端能力、MFA 与安全下限由端策略和角色属性表达；共享能力通过显式 RBAC 开放。
- 负面：数据库、JWT、会话、缓存键、审计、指标、事件、策略中心、客户端与测试都有破坏性变更；旧库不能做原地无损升级，必须按 [ADR 0060](./0060-unified-permission-model-migration-boundaries.md) 重建数据库并导入业务数据；旧端会话与缓存键需要失效并重建。
- 约束：不得按角色名短路；不得按账号分类拦截登录或构造回复；身份标识全局唯一；MFA 读取失败 fail-closed；菜单表不拆；公共自助注册只能获得最低权限角色。
- 历史决策：旧账号隔离、双口令与按账号分类确认的原始方案见 [ADR 0043](./0043-auth-capability-matrix-and-unified-opaque.md)（部分取代）与 [ADR 0048](./0048-totp-recovery-replay-and-account-linking-mfa.md)（部分取代）；原文可从提交 `843de761` 追溯。

## Related

- [ADR-0043](./0043-auth-capability-matrix-and-unified-opaque.md) — 统一 OPAQUE、能力矩阵与中立 QR 的历史决策（部分被本 ADR 取代）。
- [ADR-0048](./0048-totp-recovery-replay-and-account-linking-mfa.md) — TOTP 恢复 / 防重放、账号互联与 MFA 边界（部分被本 ADR 取代）。
- [ADR-0057](./0057-permission-convergence.md) — 被本 ADR 取代的权限收敛提案。
- [ADR-0060](./0060-unified-permission-model-migration-boundaries.md) — 本轮破坏性迁移与验收边界。
- [后端权限与安全](/content/backend/permissions/index.md)、[授权](/content/backend/permissions/authorization.md)、[登录与账号](/content/backend/permissions/login-account.md)。
- [权限目录与导航菜单：业界做法、拆分判据与本仓取舍](/content/industry-research/permission-vs-menu)。
