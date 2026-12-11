# 授权

> **定位**：说明「角色 → 菜单 → 权限串 → 缓存 → Guard」这条功能权限链，以及角色/权限变更如何通过授权版本号让旧 AT 在下一个请求就失效。
> **读者**：改角色/菜单/权限分配、排查 40105/40106/40120、或评估授权抽象的人。
> **权威边界**：权限推导的逐步行为与缓存失效覆盖面以 [系统核心域](../modules/system-core.md) §2 为准；本页按「授权决策」重新组织并补版本撤销流程图。

## 1. 职责

功能授权回答「这个请求能不能调这个接口」，由四段组成：

1. **角色成员关系**：`sys_user_role` 决定用户绑定哪些角色；`sys_role.status` 过滤停用角色。
2. **角色 → 菜单授权**：`sys_role_menu` 决定角色能拿到哪些菜单；菜单行的 `meta.permission` 是权限串来源。
3. **权限计算与缓存**：`AuthorizationProvider`（默认 `RbacAuthorizationProvider`）按实时 membership 合并角色菜单，产出权限串；用户级快照 `AUTH:USER:AUTHZ:<userId>:<av>` 由 JWT strategy 与 Provider 共读，角色 / realm 维度是派生缓存。`GET /auth/permissions` 只负责返回菜单树 / 路由树 / 权限串，**不再写设备维度缓存**。
4. **放行判定**：方法级 `PermissionGuard` / `RoleGuard` 只依赖授权端口；`authzVersion` 与实时快照负责「授权变更后旧 AT 立即失效」。

`AuthorizationProvider` 端口（P2-1）已落地：Guard 不再直接依赖菜单 / 角色服务或权限缓存服务；未来接 ABAC / OpenFGA / Casbin 只换绑定。D4 默认**不建 `sys_permission` 表**，权限码仍由 `sys_menu.permission` 承载。

## 2. 关键表与缓存键

| 类型 | 名称                                                         | 作用                                                                                   |
| ---- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| 表   | `sys_user`                                                   | `realm`、`role_mode`、`current_role_id`、`status`、`deleted_at`；授权变更的触发器      |
| 表   | `sys_role`                                                   | `realm`、`role_name`、`status`、`data_scope`；root / visitor 契约角色                  |
| 表   | `sys_menu`                                                   | `realm`、`meta.permission` 权限串、`meta.cache/affix/ternal` 等前端装配信息            |
| 表   | `sys_user_role`                                              | 用户 × 角色 junction；角色整组替换的写入口                                             |
| 表   | `sys_role_menu`                                              | 角色 × 菜单 junction；`menus` 三态（不改 / 整组替换 / 清空）                           |
| 表   | `sys_role_dept`                                              | CUSTOM 数据权限的部门清单（详见 [数据权限](./data-scope.md)）                          |
| 缓存 | `AUTH:USER:AUTHZ:<userId>:<av>`                              | 用户级授权快照：`av`、roleIds/roleNames、roleMode/currentRole、realm、权限串；TTL = AT |
| 缓存 | `AUTH:ROLE:PERMISSIONS:<roleId>`                             | 角色 → 权限串（跨用户共享的派生缓存；角色变更只清这一层）                              |
| 缓存 | `AUTH:REALM:PERMISSIONS:<realm>`                             | realm 全量菜单权限串（root 短路）                                                      |
| 缓存 | `AUTH:USER:VERSION:<userId>`                                 | 授权版本号（纯整数，无 TTL；缺失按 0）                                                 |
| 缓存 | `AUTH:DATA_SCOPE:EPOCH` / `AUTH:DATA_SCOPE:<epoch>:<userId>` | 数据权限描述符缓存（详见 [数据权限](./data-scope.md)）                                 |

> P2 收口：旧的 `AUTH:PERMISSIONS:<userId>:<deviceId>` 已无读写方（Guard 改读 Provider），
> 常量仅保留给历史 API 用例迁移，生产代码不得再写入。

## 3. 接口清单

| 方法 / 路径                                       | 守卫/权限点                                    | 说明                                                                                       |
| ------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------ |
| GET `/auth/permissions`                           | 全链（登录即可）                               | 计算并返回菜单树/路由树/权限串/keepAlive/affixedTabs/internalIframeList（不再写缓存）      |
| GET `/auth/keys`                                  | 全链 + `@HasRole([root, developer], OR)`       | 第三方 vendor key 加密信封；visitor/普通角色 40106                                         |
| POST `/system/role`                               | 全链 + `@WalnutTx()` + `system:role:create`    | 创建角色与 `menus` junction；写授权审计快照                                                |
| PUT `/system/role/:id`                            | 全链 + `@WalnutTx()` + `system:role:update`    | 角色授权/启停/改名 → 成员 `bumpVersion` + 清角色/realm 派生缓存；数据权限变更 → 失效描述符 |
| GET `/system/role/:id` / POST `/system/role/list` | 全链 + `system:role:read` / `system:role:list` | 读角色与 `menus` / `usersCount`                                                            |
| POST `/system/menu`                               | 全链 + `system:menu:create`                    | 新菜单未挂角色，不清权限缓存                                                               |
| PUT `/system/menu/:id`                            | 全链 + `system:menu:update`                    | 仅 `permission` / `status` 真变化时全清角色/realm/用户快照三类派生缓存                     |
| DELETE `/system/menu/:id`                         | 全链 + `@WalnutTx()` + `system:menu:delete`    | 全清 `AUTH:ROLE:PERMISSIONS:*` / `AUTH:REALM:PERMISSIONS:*` / `AUTH:USER:AUTHZ:*`          |
| GET `/system/menu/tree`                           | 全链 + `VisitorDeny`                           | 菜单树含隐藏行与权限串；visitor → 40105                                                    |
| POST `/system/user` / PUT `/system/user/:id`      | 全链 + `system:user:create/update`             | 用户角色整组替换：INCR 授权版本（旧 AUTHZ av 键不可达）+ 清理历史快照                      |
| PATCH `/system/user/me/role/switch/:roleId`       | 全链                                           | 切换当前角色；需重新登录 + 重拉权限                                                        |
| PATCH `/system/user/me/roleMode/switch/:roleMode` | 全链                                           | 切换 `switchable` / `combinable`；同样需重新登录                                           |

## 4. 流程图：角色/权限变更 → 授权版本 INCR → 下一次请求失效

```mermaid
flowchart TD
  A["角色整组替换 / 角色授权或停用<br/>用户禁用或软删 / 改密 / 全端登出"] --> B["事务提交前 bumpVersion"]
  B --> C["INCR AUTH:USER:VERSION:<userId>"]
  C --> D["按 pattern 清理 AUTH:USER:AUTHZ:<userId>:*"]

  A --> E["角色变更：清 AUTH:ROLE:PERMISSIONS:<roleId> + AUTH:REALM:PERMISSIONS:<realm>"]
  A --> F["菜单内容变更：全清三类派生键（role / realm / user AUTHZ）"]
  E --> G["下一次请求：Provider 读实时 membership 重建"]
  F --> G

  D --> J["下一次请求：JWT Guard validate"]
  J --> K{"AT.av 等于当前版本？"}
  K -->|否| L["40120 AUTHZ_VERSION_STALE"]
  L --> M["客户端强制 POST /auth/refresh"]
  M --> N["从 DB 实时 membership 重建快照 + 新 AT"]
  N --> G
  K -->|是| O["读 AUTH:USER:AUTHZ:<userId>:<av> 覆盖 request.user"]
  O --> P{"快照 av 与 AT.av 一致？"}
  P -->|否| Q["忽略旧快照，回退 AT payload"]
  P -->|是| R["permission / role / MFA 守卫读端口（live membership）"]
```

两条失效通道要分开看：

- **派生缓存通道**：角色变更只清角色 / realm 维度并 `bumpVersion`；菜单内容变更全清三类派生键。Provider 下次请求回源 DB 重建（缓存缺失**不再是 40105**），客户端不需要重新登录。
- **授权版本通道**：同一批变更会在事务提交前 INCR `AUTH:USER:VERSION`，并把 `av` 写进新 AT。旧 AT 的 `av` 落后 → 40120，客户端必须强制刷新；刷新会用数据库实时 membership 重建快照，**不会复活旧角色**。
  注：`packages/platform-any/contract/src/token.ts` 的 `av` 注释已统一为 40120（`UNAUTHORIZED_AUTHZ_VERSION_STALE`），与本页一致。

`AUTH:USER:AUTHZ:<userId>:<av>` 是「以实时 membership 为准」的唯一用户级快照：JWT strategy 校验版本后，用快照的角色面覆盖 AT payload 的 roleIds/roleNames/roleMode/currentRole/mfaSetup；Provider 用同一快照的角色面 + 权限面（首次派生后回写）。快照自带 `av` 且键内嵌 `av`，版本变化后旧键不可达，避免并发下旧快照覆盖新 AT。

## 5. 放行细节与现状

### 5.1 PermissionGuard（P2-1/P2-2）

- 没有权限元数据：告警并放行（装饰器使用错误）。
- 没有 `req.user` → 40105。
- **只依赖 `AuthorizationProvider`**：角色快照与权限串都从端口取（默认实现读实时 membership），不读 AT payload 快照，也不读设备维度缓存。
- **root 短路**：COMBINE 下 `roleNames.includes('root')`；SWITCH 下 `currentRoleName === 'root'`。`isWalnutAdminRootActor` 与 `permission-matcher.ts` 统一口径，不依赖「首位角色」。
- **visitor 特例（产品语义，2026-12-11）**：visitor = **所有页面可见 + 只读**，不能改数据库。
  - 页面可见性：`/auth/permissions` 在 effective 角色集合含 visitor 时返回本 realm 的
    `status=true && show=true` 全量菜单（不靠 `sys_role_menu` 给 visitor 塞行）；SWITCH
    当前业务角色（junction 含 visitor）不触发，不额外获得页面。
  - 权限串：visitor 只贡献**只读后缀**（`list` / `read` / `tree` / `detail` / `export` /
    `download` / `get*` 读动作 / 监控只读指标）+ `app:shared:ali:sts`；`create` /
    `update` / `delete` / `recover:mine` / `clear` / `reset` / `lock` 等写动作永不并入
    （AUTHZ-06 不回归）。业务角色自己的写权限在 COMBINE 下照常保留。
  - PermissionGuard 的 visitor 分支只在 **effective 集合恰好只有 visitor** 时按同一份
    只读后缀白名单放行；`visitor + 业务角色 COMBINE` 走 provider 权限串（业务写 +
    visitor 只读的并集）。
  - `/system/menu/tree` 的 `VisitorDeny` 同口径：effective 集合只有 visitor 时 40105，
    含业务角色时放行（菜单树本身不再代表权限）。
- 其余用户走 `PermissionMatcher`：精确匹配 + **授予侧**通配符（`art.*` 匹配 `art.add`，反向不匹配）；`*` 仅 root；数组默认 `and`（**fail-closed**），显式 `or` 用 `some`；`orRole` 提供角色替代腿。
- 缓存缺失不再是拒绝理由：Provider 回源 `sys_user_role` → `sys_role` → `sys_role_menu` → `sys_menu.permission` 重建（缓存只是派生）。

### 5.2 RoleGuard

- **AUTHZ-01（已修复）**：角色断言统一走 `AuthorizationProvider.getRoles` 的 effective 快照；不再直接用 AT payload 的全量 junction 判 SWITCH。
- COMBINE：数组 `and` 用 `every`，`or` 用 `some`；单串在全部绑定角色里判。
- **safe role 编辑策略（P2 登记）**：`root` / `developer` 只能由 seed/DB 维护；
  `user.crud` 的 create 与 update 只要 `roles` 入参包含 safe role 即 40000（包括
  「保留用户原有 safe role」的编辑），角色行本身也禁止 update。不是「只拦新增」。
- SWITCH：只认当前角色（`currentRoleName`）；数组 `or` 也只匹配当前角色，不会因为 junction 里有 root 就放行（AUTHZ-30 + AUTHZ-01）。
- `switchable + 数组 + and` 是误配组合，直接 40106，不再静默放行。
- visitor 在方法级角色守卫下直接 40106。

### 5.3 realm 隔离（已落地）

- `sys_user` / `sys_role` / `sys_menu` 已加 `realm` 列（现有行回填 `admin`）；角色唯一约束改为 `(realm, role_name)`。
- **AUTHZ-03（已修复）**：菜单/权限串按 `user.realm` 过滤，`RbacAuthorizationProvider.getRolePermissions` 只取同 realm 菜单；数据权限也在 `DataScopeService` 中按用户 realm 过滤绑定角色，跨 realm 残留 junction 不再授予权限或扩大可见行。
- 菜单 DTO 已回显 `realm`；角色/用户 DTO 尚未回显（未接线）。登录入口的 realm 绑定已落地，`AUTH_REALM_ENFORCE` / `AUTH_CLIENT_ENFORCE` 默认关闭（观察模式），强制模式需显式开启。

### 5.4 授权抽象、数据权限与审计（P2）

- **AuthorizationProvider（P2-1 已落地）**：`getRoles` / `getPermissions` / `getDataScope` 三个端口的默认实现 `RbacAuthorizationProvider` 只读实时 membership；`@Global` 绑定在 `libs/guards` 的 `WalnutAdminAuthorizationModule`，app 组合根 import 一次。换 ABAC / OpenFGA / Casbin 只换绑定，Guard 零改动。
- **PermissionMatcher（P2-2）**：纯函数（精确 / 授予侧通配符 / AND / OR / orRole / `*` 仅 root），完整单测。
- **数据权限收口（P2-4）**：管理端按 id 操作用户的端点（改密 start/finish、清密、锁屏重置）在写 RLS 豁免表**之前**调用 `DataScopeService.assertUserInScope(actor, target)`；系统通道（`withWalnutSystemManager` / `@DataScopeSystemChannel`）逐条登记在 `apps/server/apps/api/test/architecture/data-scope-system-channel.registry.ts`，drift spec 校验未登记 / 悬空 / 重复。
- **审计事件（P2-6）**：`AuthAuditService` 发结构化 `[AuthAudit]` 事件（登录、登出、踢人、顶号、封禁、step-up、RT 重用）+ 进程内计数；不新增表/基础设施。
- **覆盖门禁**：`apps/server/apps/api/test/architecture/permission-coverage.drift.spec.ts` 扫描非公开 handler，未挂权限元数据且未登记豁免即红；豁免清单在 `permission-coverage.registry.ts`，每条写理由。

## 6. 失败模式与错误码

| 码    | 含义                 | 触发                                                                      |
| ----- | -------------------- | ------------------------------------------------------------------------- |
| 40101 | AT 过期 / 会话不存在 | JWT 层先拒；不会进入权限判定                                              |
| 40105 | 无访问权限           | 权限串不匹配、visitor 越权、`VisitorDeny`、数据权限天花板外的按 id 操作   |
| 40106 | 无角色权限           | `@HasRole` 不满足；SWITCH 数组 + and 误配；`/auth/keys` 非 root/developer |
| 40120 | 授权版本落后         | 角色/状态/改密/全端登出后旧 AT 的 `av` 落后；客户端强制刷新               |
| 40121 | 端不匹配             | AT 的 `realm` / `ct` 与会话记录不一致且 `AUTH_CLIENT_ENFORCE` 开启        |
| 40123 | 会话绝对过期         | 会话 `absolute_expires_at` 到点；JWT 层直接拒绝                           |
| 40104 | 账号被禁止登录       | 用户禁用 / 当前角色停用 / COMBINE 全角色停用；发生在登录或刷新校验        |

## 7. 测试覆盖

| 层         | 文件                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API        | `apps/server/apps/api/test/api/platform/permission-chain.api-spec.ts`、`api/auth/authz-p0.api-spec.ts`、`api/system/role/role.api-spec.ts`、`api/system/menu/menu.api-spec.ts`、`api/system/user/user.api-spec.ts`                                                                                                                                                                                                               |
| 纯单测     | `apps/server/libs/guards/src/authorization/__tests__/{permission-matcher,rbac-authorization.provider}.spec.ts`、`libs/guards/src/guards/__tests__/{permission.guard,client-security-profile}.spec.ts`、`libs/cache/src/service/__tests__/{authz.cache,permissions.layers}.spec.ts`、`libs/system/src/data-scope/__tests__/data-scope.service.spec.ts`、`libs/auth/src/modules/opaque/admin/__tests__/opaque.admin.scope.spec.ts` |
| 架构漂移   | `apps/server/apps/api/test/architecture/permission-coverage.drift.spec.ts`、`data-scope-system-channel.drift.spec.ts`、`guard-order.drift.spec.ts`                                                                                                                                                                                                                                                                               |
| 集成（PG） | `apps/server/apps/api/test/integration/data/data-scope.rls.int-spec.ts`（角色/数据权限联动）                                                                                                                                                                                                                                                                                                                                     |

## 8. 关联 ADR 与计划

- [系统核心域](../modules/system-core.md) §2 —— 权限推导链路、effective roleMode、缓存失效覆盖面。
- [后端多端认证与权限升级计划](../../plans/auth-multi-client-upgrade-plan.md) —— D4（授权抽象节奏）、P2-1（AuthorizationProvider）、P1-1（realm 进入角色/菜单）。
- [ADR 0027：数据权限行级设计](../../adr/0027-data-scope-row-level-six-tier-and-rls.md) —— 数据权限与功能权限的分界。
- [认证与权限专项评审](../../review/backend/auth-permission-audit.md) —— AUTHZ 系列发现的背景快照。
- **未接线 / 遗留**：角色/用户 DTO 尚未回显 `realm`；`P2-7` 的半成品清理（`security-tab2`、device trust TTL、TOTP unbind、`linkType`、欢迎短信）未在本轮；`AuthorizationProvider` 与 `PermissionMatcher` 已落地，§5.1/§5.2 的放行细节按端口实现描述。
