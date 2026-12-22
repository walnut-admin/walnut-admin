# ADR-0059: Realm 分阶段退出授权并最终删除

**Date:** 2026-12-22
**Status:** Accepted

## Context

用户明确了两点方向：所有账号、所有角色应能在任一端登录，功能由角色与权限决定，不再按账号域或角色名设限；realm 是早期参考 sa-token 引入的体系，与 RBAC 混在一起，目标是把 realm 彻底删除。

Round17 调研（本机 `verification-artifacts/round17/realm-research/report.md`）核实：登录准入不读角色，四端均允许 `admin` / `app` 两个账号域；root / visitor 不是端限制，而是 23 个生产文件里的 52 处按角色名短路。realm 仍在六处被使用：账号域、登录准入、RBAC 权限域、安全下限 / 注册默认、Policy Center 维度、前端与审计的域字段。一次性删除约 22–40 人日，最大风险是管理员强制两步验证与会话时长失去归属；先让 realm 退出授权约 10–18 人日，可作为彻底删除的第一阶段。

## Decision

1. **最终目标是彻底删除 realm**：统一为「账号—角色—权限」一套体系，端只由 `clientType` / 能力表达；root 与 viewer（访客只读）改为权限集合或显式角色属性，不再按名称特殊处理；角色与菜单全局唯一；共享能力 realm 中立。
2. **分阶段执行，不做一次性大爆炸**：
   - 第一阶段：把 realm 从功能授权退出——补齐 21 个没有静态权限点的管理接口；`evaluateAccess` 不再按 realm 分支；合并重复菜单与角色（当前 195 行菜单含 5 个重复权限码）；root / visitor 名字短路改权限或显式属性；清理前端约 13 处按 realm 分支的行为；保留账号类别只用于强制两步验证、会话时长、注册默认与默认角色。
   - 第二阶段：把上述安全档位与注册默认迁到角色、权限或策略；再删除账号域字段、令牌声明、Policy Center 的 realm 维度与前端残留，完成彻底删除。
3. **本轮已完成的切片**：`PUT /system/user/mfa/totp/status` 统一为本人自助（不再要求管理权限点，保留敏感验证与因子证明）；共享能力向应用端开放（`app-user` 默认授予行政区划、地图 key、对象存储临时凭证；应用端临时凭证只限 `u/<userId>/` 前缀）；调研与迁移计划入库。
4. **菜单与权限目录先不拆两张表**：当前 120 个权限码与 120 个按钮行几乎一一对应，拆表不改变授权结果；只做「全局唯一权限码 + 只读权限目录 + 授权界面按导航 / 权限分组」，realm 合并后重复权限码与两套共享菜单自然消失。触发拆分条件（多消费面、无页面权限码增多、导航与权限独立变化等）见 [权限目录与导航菜单调研](/content/industry-research/permission-vs-menu)。
5. **不改变登录端的开放性**：管理端账号在手机 / 小程序上仍可登录并使用其角色允许的功能；不新增按端的管理面封锁；`clientType` 只做载体能力（例如设备密钥、桌面 loopback）。

## Alternatives considered

- **一次性彻底删除（含安全档位同步重做与菜单拆表）**：22–40 人日，跨令牌、数据迁移、安全策略与多端行为，风险不可控；否决为一次性方案，保留为第二阶段目标。
- **只做原 ADR 0057 的收敛（保留 realm 作为账号域与权限域）**：2.5–5.5 人日可解不限端与共享开放，但角色权限仍被 `menu.realm === role.realm` 过滤，「功能只由角色决定」无法成立；不满足用户目标。
- **继续把 realm 当多端轴**：端控制本已由 `clientType` 与登录通道表达，重复且错误；否决。
- **立刻拆权限与菜单为两张表**：行业没有必须拆的共识；本仓一对一映射下收益低、改造面大；延后到触发条件满足。

## Consequences

- 第一阶段完成前，realm 仍出现在令牌、策略与数据表；必须按迁移顺序推进并保持双读 / 回滚路径，不能直接删列。
- 需要为 21 个管理接口补权限或所有权，并重播 seed；旧库与前端需要随阶段同步。
- 角色名不再有魔法：`root` 的超级能力、`visitor` 的只读语义改由显式权限 / 属性表达，可能影响既有测试与种子；需补齐迁移与回归测试。
- 安全档位迁移前，管理员强制两步验证与会话时长仍由账号类别承载；这是第一阶段必须保留的边界。
- 调研与完整数据见 `verification-artifacts/round17/realm-research/report.md` 与 [权限目录与导航菜单](/content/industry-research/permission-vs-menu)。

## Related

- [ADR-0057](./0057-realm-permission-convergence.md) — 被本 ADR 取代的收敛提案（保留账号域）；其 TOTP 与 shared 现状注记仍可参考。
- [ADR-0043](./0043-auth-realm-capability-unification-and-unified-opaque.md) — realm 与统一 OPAQUE 的历史决策。
- [后端权限与安全](/content/backend/permissions/index.md)、[授权](/content/backend/permissions/authorization.md)。
- [权限目录与导航菜单：业界做法、拆分判据与本仓取舍](/content/industry-research/permission-vs-menu)。
