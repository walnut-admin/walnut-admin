# 授权

> **定位**：说明「角色 → 菜单 → 权限串 → 缓存 → Guard」这条功能权限链，以及角色/权限变更如何通过授权版本号让旧 AT 在下一个请求就失效。
> **读者**：改角色/菜单/权限分配、排查 40105/40106/40120、或评估授权抽象的人。
> **权威边界**：权限推导的逐步行为与缓存失效覆盖面以 [系统核心域](../modules/system-core.md) §2 为准；本页按「授权决策」重新组织并补版本撤销流程图。

## 1. 职责

功能授权回答「这个请求能不能调这个接口」，由四段组成：

1. **角色成员关系**：`sys_user_role` 决定用户绑定哪些角色；`sys_role.status` 过滤停用角色。
2. **角色 → 菜单授权**：`sys_role_menu` 决定角色能拿到哪些菜单；菜单行的 `meta.permission` 是权限串来源。
3. **权限计算与缓存**：`GET /auth/permissions` 按 effective roleMode 合并角色菜单，产出菜单树/路由树/权限串，并写 `AUTH:PERMISSIONS:<userId>:<deviceId>`。
4. **放行判定**：方法级 `PermissionGuard` / `RoleGuard` 读缓存或 AT 快照；`authzVersion` 与实时快照负责「授权变更后旧 AT 立即失效」。

`AuthorizationProvider` 端口（P2 目标）尚未落地：当前 Guard 直接依赖缓存服务与 AT payload，没有策略引擎抽象。

## 2. 关键表与缓存键

| 类型 | 名称                                                         | 作用                                                                              |
| ---- | ------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| 表   | `sys_user`                                                   | `realm`、`role_mode`、`current_role_id`、`status`、`deleted_at`；授权变更的触发器 |
| 表   | `sys_role`                                                   | `realm`、`role_name`、`status`、`data_scope`；root / visitor 契约角色             |
| 表   | `sys_menu`                                                   | `realm`、`meta.permission` 权限串、`meta.cache/affix/ternal` 等前端装配信息       |
| 表   | `sys_user_role`                                              | 用户 × 角色 junction；角色整组替换的写入口                                        |
| 表   | `sys_role_menu`                                              | 角色 × 菜单 junction；`menus` 三态（不改 / 整组替换 / 清空）                      |
| 表   | `sys_role_dept`                                              | CUSTOM 数据权限的部门清单（详见 [数据权限](./data-scope.md)）                     |
| 缓存 | `AUTH:PERMISSIONS:<userId>:<deviceId>`                       | 权限串/菜单树缓存；唯一写入口是 `GET /auth/permissions`，无懒重建                 |
| 缓存 | `AUTH:USER:VERSION:<userId>`                                 | 授权版本号（纯整数，无 TTL；缺失按 0）                                            |
| 缓存 | `AUTH:USER:LIVE:<userId>`                                    | 实时授权快照：`av`、roleIds/roleNames、roleMode、currentRole、mfaSetup；TTL = AT  |
| 缓存 | `AUTH:DATA_SCOPE:EPOCH` / `AUTH:DATA_SCOPE:<epoch>:<userId>` | 数据权限描述符缓存（详见 [数据权限](./data-scope.md)）                            |

## 3. 接口清单

| 方法 / 路径                                       | 守卫/权限点                                    | 说明                                                                                |
| ------------------------------------------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------- |
| GET `/auth/permissions`                           | 全链（登录即可）                               | 计算并写权限缓存；返回菜单树/路由树/权限串/keepAlive/affixedTabs/internalIframeList |
| GET `/auth/keys`                                  | 全链 + `@HasRole([root, developer], OR)`       | 第三方 vendor key 加密信封；visitor/普通角色 40106                                  |
| POST `/system/role`                               | 全链 + `@WalnutTx()` + `system:role:create`    | 创建角色与 `menus` junction；写授权审计快照                                         |
| PUT `/system/role/:id`                            | 全链 + `@WalnutTx()` + `system:role:update`    | 角色授权/启停/改名 → 按成员 INCR 授权版本；数据权限/部门清单变更 → 失效数据权限缓存 |
| GET `/system/role/:id` / POST `/system/role/list` | 全链 + `system:role:read` / `system:role:list` | 读角色与 `menus` / `usersCount`                                                     |
| POST `/system/menu`                               | 全链 + `system:menu:create`                    | 新菜单未挂角色，不清权限缓存                                                        |
| PUT `/system/menu/:id`                            | 全链 + `system:menu:update`                    | 仅 `permission` / `status` 真变化时全量清权限缓存                                   |
| DELETE `/system/menu/:id`                         | 全链 + `@WalnutTx()` + `system:menu:delete`    | 全量清 `AUTH:PERMISSIONS:*`                                                         |
| GET `/system/menu/tree`                           | 全链 + `VisitorDeny`                           | 菜单树含隐藏行与权限串；visitor → 40105                                             |
| POST `/system/user` / PUT `/system/user/:id`      | 全链 + `system:user:create/update`             | 用户角色整组替换：删该用户全部设备权限缓存 + INCR 授权版本                          |
| PATCH `/system/user/me/role/switch/:roleId`       | 全链                                           | 切换当前角色；需重新登录 + 重拉权限                                                 |
| PATCH `/system/user/me/roleMode/switch/:roleMode` | 全链                                           | 切换 `switchable` / `combinable`；同样需重新登录                                    |

## 4. 流程图：角色/权限变更 → 授权版本 INCR → 下一次请求失效

```mermaid
flowchart TD
  A["角色整组替换 / 角色授权或停用<br/>用户禁用或软删 / 改密 / 全端登出"] --> B["事务提交前 bumpVersion"]
  B --> C["INCR AUTH:USER:VERSION:<userId>"]
  C --> D["DEL AUTH:USER:LIVE:<userId>"]

  A --> E["after-commit 删权限缓存"]
  E --> F["AUTH:PERMISSIONS:<userId>:*"]
  F --> G["下一次请求读缓存缺失"]
  G --> H["40105 NO_PERMISSION"]
  H --> I["客户端重拉 GET /auth/permissions"]

  D --> J["下一次请求：JWT Guard validate"]
  J --> K{"AT.av 等于当前版本？"}
  K -->|否| L["40120 AUTHZ_VERSION_STALE"]
  L --> M["客户端强制 POST /auth/refresh"]
  M --> N["从 DB 实时 membership 重建快照 + 新 AT"]
  N --> I
  K -->|是| O["读 AUTH:USER:LIVE 覆盖 request.user"]
  O --> P{"快照 av 与 AT.av 一致？"}
  P -->|否| Q["忽略旧快照，回退 AT payload"]
  P -->|是| R["permission / role / MFA 守卫读 live membership"]
```

两条失效通道要分开看：

- **权限缓存通道**：角色/菜单/用户角色变更后，下一次请求可能先撞 40105。客户端重拉 `/auth/permissions` 重建缓存即可，不需要重新登录。
- **授权版本通道**：同一批变更会在事务提交前 INCR `AUTH:USER:VERSION`，并把 `av` 写进新 AT。旧 AT 的 `av` 落后 → 40120，客户端必须强制刷新；刷新会用数据库实时 membership 重建快照，**不会复活旧角色**。
  注：`packages/platform-any/contract/src/token.ts` 里 `av` 字段注释仍写「落后即 40101」，实现抛的是 40120；本文档按实现写，源码注释未改。

`AUTH:USER:LIVE` 是「以实时 membership 为准」的落地：JWT strategy 校验版本后，用快照覆盖 AT payload 的 roleIds/roleNames/roleMode/currentRole/mfaSetup。快照自带 `av`，只有与 AT 的 `av` 一致才采用；否则回退 payload，避免并发下旧快照覆盖新 AT。

## 5. 放行细节与现状

### 5.1 PermissionGuard

- 没有权限元数据：告警并放行（装饰器使用错误）。
- 没有 `req.user` → 40105。
- **root 短路**：COMBINE 下 `roleNames.includes('root')`；SWITCH 下 `currentRoleName === 'root'`。当前实现用 `includes`，不再依赖「首位角色」的未定义顺序。
- **visitor 特例**：仅 `switchable + visitor` 生效，只允许 `app:shared:ali:sts` 与以 `:list` / `:read` 结尾的权限串；数组按 `every`。
- 其余用户读 `AUTH:PERMISSIONS:<userId>:<deviceId>`：键缺失直接 40105，**没有懒重建**；单串 `includes`，数组默认 `and`（**fail-closed**：需全部命中），显式 `or` 用 `some`。
- 权限串是**精确全串匹配**：`system:user:*` 只是一个普通字符串，不会放行 `system:user:list`。通配符与 `PermissionMatcher` 属于 P2 目标。

### 5.2 RoleGuard

- 只读 `req.user`（AT payload 或 live 快照），不走权限缓存。
- COMBINE：数组 `and` 用 `every`，`or` 用 `some`；单串在全部绑定角色里判。
- **safe role 编辑策略（P2 登记）**：`root` / `developer` 只能由 seed/DB 维护；
  `user.crud` 的 create 与 update 只要 `roles` 入参包含 safe role 即 40000（包括
  「保留用户原有 safe role」的编辑），角色行本身也禁止 update。不是「只拦新增」。
- SWITCH：只认当前角色；单串也只看 `currentRoleName`（AUTHZ-30），不会因为 junction 里有 root 就放行。
- `switchable + 数组 + and` 是误配组合，直接 40106，不再静默放行。
- visitor 在方法级角色守卫下直接 40106。

### 5.3 realm 隔离（已落地）

- `sys_user` / `sys_role` / `sys_menu` 已加 `realm` 列（现有行回填 `admin`）；角色唯一约束改为 `(realm, role_name)`。
- 权限计算按 `user.realm` 取全量菜单/根菜单，并过滤角色菜单中的跨域行；`populatedRolesList` 也按 `realm` 过滤，app 用户不会进入 admin 角色轴。
- 菜单 DTO 已回显 `realm`；角色/用户 DTO 尚未回显（未接线）。登录入口的 realm 绑定已落地，`AUTH_REALM_ENFORCE` / `AUTH_CLIENT_ENFORCE` 默认关闭（观察模式），强制模式需显式开启。

### 5.4 授权抽象与覆盖门禁

- **AuthorizationProvider（P2 目标）**：计划把 roles / permissions / dataScope 收成端口，Guard 只依赖端口；当前没有该接口，也没有 Casbin/OpenFGA 策略引擎。
- **覆盖门禁已落地**：`apps/server/apps/api/test/architecture/permission-coverage.drift.spec.ts` 扫描非公开 handler，未挂权限元数据且未登记豁免即红；豁免清单在 `permission-coverage.registry.ts`，每条写理由。
- `GET /auth/permissions` 是权限缓存的唯一写入口；`POST /auth/signout`、踢人、角色/菜单/用户变更负责删除。

## 6. 失败模式与错误码

| 码    | 含义                 | 触发                                                                      |
| ----- | -------------------- | ------------------------------------------------------------------------- |
| 40101 | AT 过期 / 会话不存在 | JWT 层先拒；不会进入权限判定                                              |
| 40105 | 无访问权限           | 权限缓存缺失、权限串不匹配、visitor 越权、`VisitorDeny`                   |
| 40106 | 无角色权限           | `@HasRole` 不满足；SWITCH 数组 + and 误配；`/auth/keys` 非 root/developer |
| 40120 | 授权版本落后         | 角色/状态/改密/全端登出后旧 AT 的 `av` 落后；客户端强制刷新               |
| 40121 | 端不匹配             | AT 的 `realm` / `ct` 与会话记录不一致且 `AUTH_CLIENT_ENFORCE` 开启        |
| 40123 | 会话绝对过期         | 会话 `absolute_expires_at` 到点；JWT 层直接拒绝                           |
| 40104 | 账号被禁止登录       | 用户禁用 / 当前角色停用 / COMBINE 全角色停用；发生在登录或刷新校验        |

## 7. 测试覆盖

| 层         | 文件                                                                                                                                                                                                                                              |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API        | `apps/server/apps/api/test/api/platform/permission-chain.api-spec.ts`、`api/auth/authz-p0.api-spec.ts`、`api/system/role/role.api-spec.ts`、`api/system/menu/menu.api-spec.ts`、`api/system/user/user.api-spec.ts`                                |
| 纯单测     | `apps/server/libs/guards/src/guards/__tests__/permission.guard.spec.ts`、`roles.guard.spec.ts`、`apps/server/libs/auth/src/modules/jwt/__tests__/jwt-access.strategy.spec.ts`、`apps/server/libs/cache/src/service/__tests__/authz.cache.spec.ts` |
| 架构漂移   | `apps/server/apps/api/test/architecture/permission-coverage.drift.spec.ts`、`guard-order.drift.spec.ts`                                                                                                                                           |
| 集成（PG） | `apps/server/apps/api/test/integration/data/data-scope.rls.int-spec.ts`（角色/数据权限联动）                                                                                                                                                      |

## 8. 关联 ADR 与计划

- [系统核心域](../modules/system-core.md) §2 —— 权限推导链路、effective roleMode、缓存失效覆盖面。
- [后端多端认证与权限升级计划](../../plans/auth-multi-client-upgrade-plan.md) —— D4（授权抽象节奏）、P2-1（AuthorizationProvider）、P1-1（realm 进入角色/菜单）。
- [ADR 0027：数据权限行级设计](../../adr/0027-data-scope-row-level-six-tier-and-rls.md) —— 数据权限与功能权限的分界。
- [认证与权限专项评审](../../review/backend/auth-permission-audit.md) —— AUTHZ 系列发现的背景快照。
- **未接线 / P2 目标**：角色/用户 DTO 尚未回显 `realm`；`AuthorizationProvider` 与 `PermissionMatcher` 仍是 P2 目标，落地后 §5.1/§5.2 的「Guard 直接读缓存/AT」要改成「Guard 依赖端口」，通配语义也会改变 §5.1 的精确匹配结论。
