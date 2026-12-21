---
docType: reference
owner: auth
stability: iterating
stabilityReason: 授权模型仍在演进，页内含轮次与日期注记，待收口后转稳定
---

# 授权

> **定位**：说明「角色 → 菜单 → 权限串 → 缓存 → Guard」这条功能权限链，以及角色/权限变更如何通过授权版本号让旧 AT 在下一个请求失效。
> **读者**：改角色/菜单/权限分配、排查 40105/40106/40120、或评估授权抽象的人。
> **权威边界**：权限推导的逐步行为、effectiveRoleMode 与缓存失效覆盖面以 [系统核心域](../modules/system-core.md) §2 为准；本页按「授权决策」重新组织并补版本撤销与 visitor 组合流程图。

## 1. 职责 {#responsibility}

功能授权回答「这个请求能不能调这个接口」，由四段组成：

1. **角色成员关系**：`sys_user_role` 决定用户绑定哪些角色；`sys_role.status` 过滤停用角色；`sys_user.realm` / `sys_role.realm` 做账号域过滤。
2. **角色 → 菜单授权**：`sys_role_menu` 决定角色能拿到哪些菜单；菜单行的 `meta.permission` 是权限串来源。
3. **权限计算与缓存**：`AuthorizationProvider`（默认 `RbacAuthorizationProvider`）按实时 membership 合并角色菜单，产出权限串；用户级快照 `AUTH:USER:AUTHZ:<userId>:<av>` 由 JWT strategy 与 Provider 共读，角色 / realm 维度是派生缓存。`GET /auth/permissions` 只负责返回菜单树 / 路由树 / 权限串，**不再写设备维度缓存**。
4. **放行判定**：全局 `Authorization` Guard（Throttler 之后）调用 `PermissionGuard` / `RoleGuard`，两者只依赖授权端口；`authzVersion` 与实时快照负责「授权变更后旧 AT 立即失效」。

`AuthorizationProvider` 端口（P2-1）已落地：Guard 不再直接依赖菜单 / 角色服务或权限缓存服务；未来接 ABAC / OpenFGA / Casbin 只换绑定。D4 默认**不建 `sys_permission` 表**，权限码仍由 `sys_menu.permission` 承载。

## 2. 关键表与缓存键 {#cache-keys}

| 类型 | 名称                                                         | 作用                                                                                                                        |
| ---- | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| 表   | `sys_user`                                                   | `realm`、`role_mode`、`current_role_id`、`status`、`deleted_at`；授权变更的触发器                                           |
| 表   | `sys_role`                                                   | `realm`、`role_name`、`status`、`data_scope`；root / visitor 契约角色                                                       |
| 表   | `sys_menu`                                                   | `realm`、`meta.permission` 权限串、`meta.cache/affix/ternal` 等前端装配信息                                                 |
| 表   | `sys_user_role`                                              | 用户 × 角色 junction；角色整组替换的写入口                                                                                  |
| 表   | `sys_role_menu`                                              | 角色 × 菜单 junction；`menus` 三态（不改 / 整组替换 / 清空）                                                                |
| 表   | `sys_role_dept`                                              | CUSTOM 数据权限的部门清单（详见 [数据权限](./data-scope.md)）                                                               |
| 缓存 | `AUTH:USER:AUTHZ:<userId>:<av>`                              | 用户级授权快照：`av`、generation、roleIds/roleNames、roleMode/effectiveRoleMode、currentRole(Name)、realm、权限串；TTL = AT |
| 缓存 | `AUTH:ROLE:PERMISSIONS:<roleId>`                             | 角色 → 权限串（跨用户共享的派生缓存；角色变更只清这一层）                                                                   |
| 缓存 | `AUTH:REALM:PERMISSIONS:<realm>`                             | realm 全量菜单权限串（root 短路）                                                                                           |
| 缓存 | `AUTH:USER:VERSION:<userId>`                                 | 授权版本号（纯整数，无 TTL；缺失按 0）                                                                                      |
| 缓存 | `AUTH:USER:AUTHZ_GEN`                                        | 授权快照全局世代（菜单/权限内容变更时 INCR；快照读/写比对，堵住全清后的并发回写）                                           |
| 缓存 | `AUTH:DATA_SCOPE:EPOCH` / `AUTH:DATA_SCOPE:<epoch>:<userId>` | 数据权限描述符缓存（详见 [数据权限](./data-scope.md)）                                                                      |

> **缓存口径（P2-3）**：用户级快照只有 `AUTH:USER:AUTHZ:<userId>:<av>` 一把键；旧的 `AUTH:PERMISSIONS:<userId>:<deviceId>` 已无读写方（Guard 改读 Provider），`AUTH:USER:LIVE` / 设计中的 `AUTH:USER:ROLES` 也已合并进按 `av` 分键的快照。`AUTH_PERMISSIONS` 常量仅保留给历史 API 用例迁移，生产代码不得再写入。

## 3. 角色模式：roleMode 与 effectiveRoleMode {#effective-role-mode}

两个值必须分开看：

| 值                  | 来源                                                                       | 类型 / 取值                                 | 用途                                                         |
| ------------------- | -------------------------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------ |
| `roleMode`          | 用户行 `sys_user.role_mode`（CHECK `ck_user_role_mode` 封闭为两值）        | `RoleModeType`：`switchable` / `combinable` | AT payload 快照；**不是**守卫的判定依据                      |
| `effectiveRoleMode` | `SharedScopeResolverService.resolve(app.functional.role, user)` 的解析结果 | `RoleModeType`                              | 权限计算、角色守卫、MFA/visitor 豁免、数据权限合并的实际口径 |

规则：

- **GLOBAL 配置**下 effective 值可以覆盖用户行值：行值 `switchable` 在 `GLOBAL=COMBINE` 时仍按全部绑定角色合并。
- **AUTHZ-01**：`AuthorizationProvider.getRoles` 返回的 `roleIds` / `roleNames` 是**有效集合**——
  - COMBINE：全部绑定且启用、同 realm 的角色；
  - SWITCH：只保留 `currentRole`；当前角色已停用 / 被移除时回退绑定集首角色（按 junction 顺序）；
  - 空集合保持空（fail-closed，不把「没有角色」解释成 visitor / root）。
- **快照收窄**：登录/刷新写入的快照只有用户行 `roleMode` 与全量 junction；Provider 首次读取时补算 `effectiveRoleMode`，并按它收窄角色集合后才给守卫。快照里固化的 `permissions` 在 SWITCH 下若来自多角色旧版本，会被判定不可复用并重算。
- `roleNames` / `currentRoleName` 是 `string` 而不是 `RoleType`：`sys_role.role_name` 没有值域 CHECK（仅 realm 内唯一），允许自定义角色；内置角色（root / developer / admin / visitor）用 `Role` 常量比较。

同一个 effective 口径也用于：

- `PermissionGuard` / `RoleGuard` 的 root 短路与角色断言；
- `mfa.guard` 的 visitor 豁免（effective 集合**恰好只有** visitor 才跳过）；
- `VisitorDeny`（`/system/menu/tree`）的拒绝判据；
- `DataScopeService` 的多角色合并。

不要再新增按 AT 行值 / 全量 junction 短路的守卫，否则会出现「权限按 COMBINE 合并、MFA 按行值豁免」的口径分裂。

## 4. 授权计算链 {#authorization-chain}

```mermaid
flowchart TD
  REQ["请求：AT 已验签"] --> JWT["JWT strategy<br/>会话存在性 / 绝对上限 / realm·ct / av"]
  JWT --> SNAP{"AUTH:USER:AUTHZ:<userId>:<av> 命中？"}
  SNAP -->|命中且 av 一致| LIVE["用快照角色面覆盖 request.user"]
  SNAP -->|缺失 / av 不一致| PAY["回退 AT payload（旧滚动窗口）"]
  LIVE --> GUARD["Permission / Role / MFA / VisitorDeny"]
  PAY --> GUARD
  GUARD --> PORT["AuthorizationProvider.getRoles / getPermissions"]
  PORT --> FAST{"快照可直接复用？"}
  FAST -->|角色面可用| NARROW["按 effectiveRoleMode 收窄角色集合"]
  FAST -->|缺失 / realm 不符 / 含 visitor| DB["实时读 sys_user_role → sys_role<br/>(status + realm 过滤) → sys_role_menu → sys_menu.permission"]
  NARROW --> DECIDE["精确 / 授予侧通配符 / root 短路 / visitor 白名单"]
  DB --> CACHE["回写 AUTH:USER:AUTHZ（权限面）<br/>角色 / realm 维度派生缓存"]
  CACHE --> DECIDE
  DECIDE --> OK["放行 / 40105 / 40106"]
```

要点：

- **实时 membership 是唯一真源**；缓存缺失不是拒绝理由，Provider 回源 DB 重建。端口定义在 `apps/server/libs/guards/src/authorization/authorization.port.ts`，默认实现在同目录的 `rbac-authorization.provider.ts`。
- 用户级快照的**角色面**由登录 / 刷新写入，**权限面**由 Provider 首次派生后回写；`permissions` 缺省表示「尚未派生」，`[]` 是有效值（无权限）。
- root 的权限串 = 本 realm 全部菜单权限（`AUTH:REALM:PERMISSIONS` 缓存）；visitor 的权限串 = 可见菜单的只读后缀 + ALI STS + visitor 角色行里被过滤后的只读权限。
- 跨 realm 的菜单 / 角色 junction 不会授予权限：角色按 `user.realm` 过滤，菜单按 `menu.realm` 过滤（AUTHZ-03）。

## 5. 放行细节 {#enforcement}

### 5.1 PermissionGuard {#permission-guard}

- 没有权限元数据：**fail-closed**（记 error 并 40105；装配错误不能把端点向所有登录用户开放）。
- 没有 `req.user` → 40105。
- **只依赖 `AuthorizationProvider`**：角色快照与权限串都从端口取（默认实现读实时 membership），不读 AT payload 快照，也不读设备维度缓存。
- **root 短路**：COMBINE 下 `roleNames.includes('root')`；SWITCH 下 `currentRoleName === 'root'`。`isWalnutAdminRootActor` 与 `permission-matcher.ts` 统一口径，不依赖「首位角色」。
- **visitor 特例（产品语义，2026-12-11）**：visitor = **所有页面可见 + 只读**，不能改数据库。
  - 页面可见性：`/auth/permissions` 在 effective 角色集合含 visitor 时返回本 realm 的 `status=true && show=true` 全量菜单（不靠 `sys_role_menu` 给 visitor 塞行）；SWITCH 当前业务角色（junction 含 visitor）不触发，不额外获得页面。
  - 权限串：visitor 只贡献**只读后缀**（`list` / `read` / `tree` / `detail` / `export` / `download` / `getDevice` / `getSnapshot` / 监控只读指标 `cpu`、`memory`、`os`、`disk`、`network` 等）+ `app:shared:ali:sts`；ALI STS 的 visitor 自动只读授权**仅 admin realm**（`RbacAuthorizationProvider` 按 `snapshot.realm === admin` 附加；app realm 的 `visitor` 角色不自动获得，须由 app realm 菜单显式授予）。白名单规范真源在 `@walnut/contract` 的 `permission-match.ts`（`isWalnutAdminVisitorReadOnlyPermission` / `WalnutAdminConstVisitorReadOnlyPermissionSuffixes`，服务端 `libs/const/src/app/permission.ts` 只做同名 re-export，admin 同用一份）。`create` / `update` / `delete` / `recover:mine` / `clear` / `reset` / `lock` 等写动作永不并入（AUTHZ-06 不回归）。业务角色自己的写权限在 COMBINE 下照常保留。
  - **设备隐私反查不并入 visitor（P0-B，2026-12-11）**：`getCurrentUser` / `getHistoryUsers` 已从只读后缀白名单移除；`/system/device/list`、`/system/device/:id/current-active-user`、`/system/device/:id/history-users` 另挂 `@HasRole([root, developer, admin], OR)` + `VisitorDeny`（visitor-only 先 40105，其他非三角色 40106）。设备表在数据权限豁免清单里，不能靠 RLS 兜底。
  - PermissionGuard 的 visitor 快捷分支条件是 **effectiveRoleMode = SWITCH 且 currentRoleName = visitor**：此时 required 的每一条都必须命中只读后缀白名单，否则 40105。COMBINE 下 effective 集合只有 visitor 时不走快捷分支，但 Provider 派生的权限串同样只有只读集合，结果等价；`visitor + 业务角色 COMBINE` 走 provider 权限串（业务写 + visitor 只读的并集）。
  - `/system/menu/tree` 的 `VisitorDeny`（`apps/server/libs/guards/src/guards/visitor.guard.ts`）同口径：effective 集合只有 visitor 时 40105，含业务角色时放行（菜单树本身不再代表权限）。
- 其余用户走 `PermissionMatcher`：精确匹配 + **授予侧**通配符（`art.*` 匹配 `art.add`，反向不匹配）；`*` 仅 root；数组默认 `and`（**fail-closed**），显式 `or` 用 `some`；`orRole` 提供角色替代腿。

### 5.2 通配符与前后端同一匹配器 {#wildcard}

服务端与 admin 前端共用 `@walnut/contract` 的 `permission-match.ts` 纯函数（服务端 `apps/server/libs/guards/src/authorization/permission-matcher.ts` 只是 thin re-export，由架构 drift spec 守护；admin `apps/admin/src/store/modules/user/user-permission.ts` 的 `hasPermission` 调用 `matchesWalnutAdminPermission`）：

- **精确匹配优先**：`system:user:list` 只匹配同名串。
- **授予侧前缀通配**只认末尾 `*` 且前缀以 `:` 或 `.` 结尾：`system:user:*` 匹配 `system:user:create`，`art.*` 匹配 `art.add` / `art.add.sub`；`system:user*` / `art*` 不猜边界。
- **反向不匹配**：需求串带 `*`（如 `art.*`）不会被授予串 `art.add` 命中。
- **`*` 仅 root**：非 root 的授予串里出现 `*` 不产生任何匹配；需求串为 `*` 时只有 root 通过。
- 数组未显式 `mode` 时按 `and`（fail-closed）；`or` 用 `some`；`orRole` 与 `permissions` 是 OR 关系（任一角色命中即通过）。

> **2026-12-16 更新**：此前「admin 前端 `hasPermission` 仍是精确匹配」的缺口已收口（R2 批次 B1 + 2026-12-15 审计复核）；前端现在与服务端同语义，手工配置 `system:user:*` / `art.*` 时「后端放行、前端按钮不显示」不再出现。不要改回精确 `includes`，也不要把服务端语义改成双向通配。

### 5.3 RoleGuard {#role-guard}

- **AUTHZ-01（已修复）**：角色断言统一走 `AuthorizationProvider.getRoles` 的 effective 快照；不再直接用 AT payload 的全量 junction 判 SWITCH。
- COMBINE：数组 `and` 用 `every`，`or` 用 `some`；单串在全部绑定角色里判。
- **safe role 编辑策略（P2 + P0-A 登记）**：`root` / `developer` 只能由 seed/DB 维护；`user.crud` 的 create 与 update 只要 `roles` 入参包含 safe role 即 40000（包括「保留用户原有 safe role」的编辑），角色行本身也禁止 update。不是「只拦新增」。
  - **defaultRole 旁路（P0-A，2026-12-11）**：`app.functional.role` 的 `setting_value` 写入时校验 `defaultRole` —— 拒绝 safe role id（UUID 归一）、root/developer 角色名、停用角色、跨 realm 角色；`SysUserCrudService.create` 在 **roles 缺省回落 defaultRole 之后**再校验一次；`createForAuthUser` / `SysUserRepositoryService.createUser` 在赋值点再拦一次。历史脏数据即使已经落进设置缓存，OTP / Google 自动注册也无法产出 root junction。
- SWITCH：只认当前角色（`currentRoleName`）；数组 `or` 也只匹配当前角色，不会因为 junction 里有 root 就放行（AUTHZ-30 + AUTHZ-01）。
- `switchable + 数组 + and` 是误配组合，直接 40106，不再静默放行。
- SWITCH 当前角色是 visitor 时直接 40106；COMBINE 只有 visitor 时按角色集合正常判定（`@HasRole(visitor)` 可过，`@HasRole(root)` 不过）。

### 5.4 visitor 的四种组合 {#visitor-combinations}

| 组合                                               | 生效角色集合 | 页面（`/auth/permissions`）                   | 权限串                                           | MFA 豁免                     | `/system/menu/tree` |
| -------------------------------------------------- | ------------ | --------------------------------------------- | ------------------------------------------------ | ---------------------------- | ------------------- |
| SWITCH，当前角色 = visitor                         | `[visitor]`  | 本 realm 全部 `status=true && show=true` 菜单 | visitor 只读后缀 + ALI STS                       | 是（`require_mfa=false` 时） | 40105               |
| COMBINE，只绑定 visitor                            | `[visitor]`  | 同上                                          | Provider 派生：只读后缀 + ALI STS                | 是（同上）                   | 40105               |
| COMBINE，visitor + 业务角色                        | 全部绑定角色 | 同上（visitor 的全量可见菜单）                | 业务角色权限（含写）∪ visitor 只读后缀 ∪ ALI STS | 否                           | 放行                |
| SWITCH，当前角色 = 业务角色（junction 含 visitor） | `[业务角色]` | 业务角色自己的菜单，不做 visitor 放大         | 业务角色权限                                     | 否                           | 放行                |

```mermaid
flowchart TD
  R["effective 角色集合"] --> Q{"集合里含 visitor？"}
  Q -->|否| B["普通业务角色：业务菜单 + 业务权限"]
  Q -->|是| Q2{"集合恰好只有 visitor？"}
  Q2 -->|是| V["全量可见菜单 + 只读后缀 + ALI STS<br/>MFA 豁免；VisitorDeny 拒绝"]
  Q2 -->|否| C["COMBINE 合并：页面按 visitor 全量可见<br/>权限 = 业务写 ∪ visitor 只读<br/>MFA 不豁免；VisitorDeny 放行"]
  V --> P["PermissionGuard：写动作 40105"]
  B --> P2["PermissionGuard：按权限串匹配"]
  C --> P2
```

> `visitor + 业务角色` 的「页面全量可见」来自 visitor 语义，不是业务角色额外获得。业务角色的隐藏菜单（`show=false`）不会因为 visitor 出现而变成可见。

## 6. 失效通道 {#cache-invalidation}

授权失效有**三条互不等价**的通道：

1. **授权版本通道**：角色成员 / 角色授权 / 角色启停 / 角色改名 / 用户启停 / 用户软删 / 改名 / 切角色 / 切 roleMode / 改密 / 全端登出 → **DB 提交后（after-commit）** INCR `AUTH:USER:VERSION:<userId>`；旧 AT 的 `av` 落后 → 40120，客户端强制刷新。刷新用数据库实时 membership 重建 AT 与快照，**不会复活旧角色**。
   - 为什么是 after-commit（P1-3）：事务内先 bump 会出现「新 av + 未提交旧数据」窗口 —— 并发请求在提交前用旧 membership 计算却写到新 av 键上，撤销可滞后一个 AT TTL。提交后 bump 的代价是 Redis 故障时旧 AT 可能继续有效，因此 bump 走 3 次重试并记录 error，**不静默吞掉**。
   - 角色变更（update）在 after-commit 对**所有受影响成员**显式清一次 `AUTH:USER:AUTHZ:<userId>:*`（卫生回收；正确性仍由 av 键不可达兜底），并保留角色 / realm 维度清理。
2. **派生缓存通道**：角色授权 / 启停 / 改名 → 删除 `AUTH:ROLE:PERMISSIONS:<roleId>` 与 `AUTH:REALM:PERMISSIONS:<realm>`；菜单内容（`permission` / `status` / `show` / `realm` 真变化、创建或删除）→ `delAllPermissions()` 全清角色 / realm / 用户快照三类键，并先 INCR `AUTH:USER:AUTHZ_GEN`。Provider 下一请求回源 DB 重建（缓存缺失**不再是 40105**），客户端不需要重新登录。
   - **世代语义**：Provider 在计算前读 `AUTH:USER:AUTHZ_GEN`，回写快照时带该世代；清理后并发回写的旧世代快照在 `getLiveSnapshot` 读侧比对失败、按 miss 处理 —— 全清不再可能被旧派生值写回。
   - 世代读失败（Redis 抖动）降级为旧行为（版本 + key 内嵌 av 仍保证撤销语义）；bump 失败重试并记录 error，不阻断全清。
3. **AUTHZ-02 配置通道**：`app.functional.role` 这类只改 effectiveRoleMode、不改 membership 的配置变更 → `invalidateAllAuthzSnapshots()`（先 bump 世代，再 SCAN + UNLINK `AUTH:USER:AUTHZ:*`）+ 数据权限 `bumpEpoch()`；**不 INCR 用户版本**，旧 AT 继续有效，下一请求快照 miss 后按新 roleMode 重算，**不强制重登**。

```mermaid
flowchart TD
  A["授权输入变化"] --> B{"变化类型"}
  B -->|"角色/成员/状态/改名/改密/全端登出"| C["after-commit：<br/>INCR AUTH:USER:VERSION:<userId><br/>+ 清成员/本人 AUTH:USER:AUTHZ"]
  C --> D["旧 AT 下一请求 40120"]
  D --> E["POST /auth/refresh<br/>实时 membership 重建 AT 与快照"]
  C -.->|"不 SCAN 成员快照"| F["旧 av 键不可达，TTL 自然回收"]

  B -->|"角色授权/停用/改名（派生缓存）"| G["删 ROLE:PERMISSIONS:<roleId><br/>+ REALM:PERMISSIONS:<realm>"]
  G --> H["下一请求 Provider 回源 DB 重建"]

  B -->|"菜单 permission/status/show/realm 变更、创建或删除"| I["bump AUTH:USER:AUTHZ_GEN<br/>+ 清 role / realm / 用户快照"]
  I --> I2["并发回写的旧世代快照<br/>读侧 generation 不匹配 → miss"]
  I2 --> H

  B -->|"app.functional.role 配置变更（AUTHZ-02）"| J["invalidateAllAuthzSnapshots<br/>+ DataScope bumpEpoch"]
  J --> K["不 INCR 版本：旧 AT 仍有效<br/>下一请求快照 miss → 按新 roleMode 重算"]
  K --> H
```

> `bumpVersion` 本身**不做** pattern 删除：键内嵌 `av`，版本 INCR 后旧键天然不可达；大角色批量 bump 时逐用户 SCAN 会把 Redis 打满。但角色 update（P1-3）会承担**一次**成员快照显式清理（有界，成员反查腿已在写前取好），作为提交后、bump 失败时的卫生兜底。`invalidateAllAuthzSnapshots` 仍是 AUTHZ-02 专用的低频配置通道，不要接到每次角色变更上。

## 7. 接口清单 {#endpoints}

| 方法 / 路径                                           | 守卫/权限点                                                                                                | 说明                                                                                                                                                                                                                                                                                              |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET `/auth/permissions`                               | 全链（登录即可）                                                                                           | 计算并返回菜单树/路由树/权限串/keepAlive/affixedTabs/internalIframeList（不再写缓存）                                                                                                                                                                                                             |
| GET `/auth/keys`                                      | 全链 + `@RequireRealm(admin, app)` + `app:shared:vendor:keys`                                              | 第三方 vendor key（vendor.baidu）加密信封；**独立于 `app:key:read`**；app realm 默认无权限 → 40105；admin realm 的 root（全量菜单）/ developer（显式授权）20000，admin / visitor 40105；native 已有设备 RSA，但通用字段加密 transforms / 加密响应消费未接 → 仍 40012（不能写成「native 无 RSA」） |
| GET `/shared/area/children`、`/shared/area/feedback`  | 全链 + `@RequireRealm(admin, app)` + `app:shared:area:children:list` / `app:shared:area:feedback:list`     | 只读区划数据；同一 controller 服务 admin / app 两个账号域，不按端复制；app realm 默认无权限点 → 40105；不挂 `@RequireClientType`                                                                                                                                                                  |
| GET `/shared/ali/sts`                                 | 全链 + `@RequireRealm(admin, app)` + `app:shared:ali:sts` + `@EncryptResponse(3 字段)`                     | 阿里云 STS 临时凭证；app realm 默认无权限点 → 40105；三敏感字段需客户端 RSA 公钥（native 已有设备 RSA，但通用字段解密 / 加密响应 transforms 未接 → 仍 40012）；同一 controller，不按端复制                                                                                                        |
| POST `/system/role`                                   | 全链 + `@WalnutTx()` + `system:role:create`                                                                | 创建角色与 `menus` junction；写授权审计快照                                                                                                                                                                                                                                                       |
| PUT `/system/role/:id`                                | 全链 + `@WalnutTx()` + `system:role:update`                                                                | 角色授权/启停/改名 → **after-commit** 成员 `bumpVersion` + 清成员快照 + 清角色/realm 派生缓存；数据权限变更 → 失效描述符                                                                                                                                                                          |
| GET `/system/role/:id` / POST `/system/role/list`     | 全链 + `system:role:read` / `system:role:list`                                                             | 读角色与 `menus` / `usersCount`                                                                                                                                                                                                                                                                   |
| POST `/system/menu`                                   | 全链 + `system:menu:create`                                                                                | 权限相关列（含 visitor 可见菜单派生）可能立即变化，创建也全量失效派生缓存（2026-12-16 修正：此前「新菜单不清缓存」会让 visitor 只读/root 全量权限串滞后）                                                                                                                                         |
| PUT `/system/menu/:id`                                | 全链 + `system:menu:update`                                                                                | 仅权限相关列（`permission` / `status` / `show` / `realm`）真变化时 bump 快照世代 + 全清角色/realm/用户快照；标题/图标/排序等不改缓存                                                                                                                                                              |
| DELETE `/system/menu/:id`                             | 全链 + `@WalnutTx()` + `system:menu:delete`                                                                | bump `AUTH:USER:AUTHZ_GEN` + 全清 `AUTH:ROLE:PERMISSIONS:*` / `AUTH:REALM:PERMISSIONS:*` / `AUTH:USER:AUTHZ:*`                                                                                                                                                                                    |
| GET `/system/menu/tree`                               | 全链 + `VisitorDeny`                                                                                       | 菜单树含隐藏行与权限串；effective 集合只有 visitor → 40105                                                                                                                                                                                                                                        |
| POST `/system/device/list`                            | 全链 + `system:device:list` + `@HasRole([root, developer, admin], OR)` + `VisitorDeny`                     | 设备清单含 IP/定位/硬件；visitor-only 40105，其他非三角色 40106（P0-B）                                                                                                                                                                                                                           |
| GET `/system/device/:id/current-active-user`          | 全链 + `system:device:read` + `getCurrentUser` + `@HasRole([root, developer, admin], OR)` + `VisitorDeny`  | 设备→当前用户映射；visitor-only 40105（P0-B）                                                                                                                                                                                                                                                     |
| GET `/system/device/:id/history-users`                | 全链 + `system:device:read` + `getHistoryUsers` + `@HasRole([root, developer, admin], OR)` + `VisitorDeny` | 设备→历史用户映射；visitor-only 40105（P0-B）                                                                                                                                                                                                                                                     |
| POST `/system/user` / PUT `/system/user/:id`          | 全链 + `system:user:create/update`                                                                         | 用户授权输入变化（roles/status/roleMode/userName）：after-commit INCR 版本 + 清本人快照；目标为 root/developer 时仅 root 操作者可通过（P1-2）                                                                                                                                                     |
| GET `/system/auth/policy`                             | 全链 + `system:auth:policy:list` + `VisitorDeny`                                                           | 返回生效策略列表（含 `sources` 继承来源与 `version`）；visitor 被拒绝                                                                                                                                                                                                                             |
| GET `/system/auth/policy/:realm/:clientType`          | 全链 + `system:auth:policy:read` + `VisitorDeny`                                                           | 单个 `(realm, clientType)` 生效视图                                                                                                                                                                                                                                                               |
| PATCH `/system/auth/policy/:realm/:clientType`        | 全链 + `system:auth:policy:update` + `VisitorDeny`                                                         | 更新配置（可空字段 `null` = 继承）、`reason`（4..200）、`expectedVersion` 乐观锁；冲突 40003；after-commit 失效 + 跨实例总线广播                                                                                                                                                                  |
| PATCH `/system/auth/policy/:realm/:clientType/status` | 全链 + `system:auth:policy:update` + `VisitorDeny`                                                         | 启停端策略；禁止停用当前请求端 / 停用 admin realm 最后一个生效端                                                                                                                                                                                                                                  |
| PATCH `/system/user/me/role/switch/:roleId`           | 全链                                                                                                       | 切换当前角色；需重新登录 + 重拉权限                                                                                                                                                                                                                                                               |
| PATCH `/system/user/me/roleMode/switch/:roleMode`     | 全链                                                                                                       | 切换 `switchable` / `combinable`；同样需重新登录；admin 右上角已有切换入口（失败时重连 socket）                                                                                                                                                                                                   |

## 8. realm 隔离与授权抽象 {#realm-and-abstraction}

- `sys_user` / `sys_role` / `sys_menu` 已加 `realm` 列（现有行回填 `admin`）；角色唯一约束改为 `(realm, role_name)`。
- **AUTHZ-03（已修复）**：菜单/权限串按 `user.realm` 过滤，`RbacAuthorizationProvider.getRolePermissions` 只取同 realm 菜单；数据权限也在 `DataScopeService` 中按用户 realm 过滤绑定角色，跨 realm 残留 junction 不再授予权限或扩大可见行。
- 菜单 DTO 与角色 DTO（`SysRoleDTOBase.realm`）已回显 `realm`；**用户 DTO 仍不回显 `realm`**（保留为已知缺口，补字段需同步 OpenAPI / api-types / 契约快照）。登录入口的账号域校验已落地（K7a：realm 由账号决定，载体 / 通道只校验允许域，冲突 40137）；token / 会话 / 端点一致性（40121）**始终 enforce**，CAP / Sign / MFA / Device / Risk 义务只有 `AuthPolicyService` 一条 policy 路径（K6 删除旧开关）。
- **realm 写权限（BE-09，2026-12-16）**：角色 / 菜单写路径按目标行 `realm` 判权 —— 非 root 且非系统通道不能创建/修改/删除 `app` realm 行（40000/40105 受控拒绝）；`admin` 默认域不额外收紧。root 判定走有效角色（`effectiveRoleMode` + `currentRole`），不再只看 AT 快照。
- **auth-policy 管理面（R2 + 2026-12-15 审计 CL-01）**：后端 CRUD 已落地，admin 前端配置页 `/system/auth-policy`（菜单 `AuthPolicy`，组件 `system/auth-policy/index`，挂在 System catalog 下且可见）已接线：列表 / 详情 / 编辑 / 启停，带 `reason`、`expectedVersion` 乐观锁（冲突 40003）、每个字段的显式 / 继承切换；visitor-only 被页面级只读门禁挡住（服务端策略端点亦全挂 `VisitorDeny`）。
- **内置角色 seed 授权矩阵（BE-03，2026-12-16）**：`admin` 拥有 admin realm 的读写权限 + 自助权限（策略面只读 `list` / `read` / `simulate`，`system:policy-center` 只读）；`developer` 拥有 app / ops（`app:setting:*`、健康 / 监控 / 日志 / 缓存等）+ 策略 `list` / `read` / `update` 与 `system:policy-center` 全五权限；`app-user` 仅有 app realm 的 `system:user:updateProfile`；`visitor` 与 `root` 不写显式 `sys_role_menu` 行（visitor 只读由可见菜单派生，root 由权限短路）。OTP 通道 `app.auth.email` / `app.auth.phone` 已迁 Policy Center（schema 丢弃废弃 `adminSignup` 字段；默认 `newUserSignup: 0`，公共自助注册仅 app realm）；`seed-permission-parity.drift.spec.ts` 与 `policy-center.seed.drift.spec.ts` 对账 contract 权限 / controller 装饰器 / seed 菜单与角色授权。
- **AuthorizationProvider（P2-1）**：`getRoles` / `getPermissions` / `getDataScope` 三个端口的默认实现 `RbacAuthorizationProvider` 只读实时 membership；`@Global` 绑定在 `libs/guards` 的 `WalnutAdminAuthorizationModule`，app 组合根 import 一次。换 ABAC / OpenFGA / Casbin 只换绑定，Guard 零改动。
- **PermissionMatcher（P2-2）**：纯函数（精确 / 授予侧通配符 / AND / OR / orRole / `*` 仅 root），完整单测。
- **数据权限收口（P2-4 + P1-2）**：管理端按 id 操作用户的端点（改密 start/finish、清密、锁屏重置、`system/user` update）在写路径**之前**调用 `DataScopeService.assertUserInScope(actor, target)` / `assertTargetUserProtected(actor, target)`；目标角色含 root/developer 或目标就是 safe user id 时，**仅 root 操作者可通过**（数据权限 ALL 不是替代判据），非 root 一律 40105；`actor === target` 的自操作保留。系统通道（`withWalnutSystemManager` / `@DataScopeSystemChannel`）逐条登记在 `apps/server/apps/api/test/architecture/data-scope-system-channel.registry.ts`，drift spec 校验未登记 / 悬空 / 重复。
- **审计事件（P2-6）**：`AuthAuditService` 发结构化 `[AuthAudit]` 事件（登录、登出、踢人、顶号、封禁、step-up、RT 重用）+ 进程内计数；不新增表/基础设施。
- **覆盖门禁**：`apps/server/apps/api/test/architecture/permission-coverage.drift.spec.ts` 扫描非公开 handler，未挂权限元数据且未登记豁免即红；豁免清单在 `permission-coverage.registry.ts`，每条写理由。
- **realm / clientType / 授权归属（Round6 规范）**：`realm` 是账号域与权限域（`sys_user.realm` / `sys_role.realm` / `sys_menu.realm` 同域过滤），`clientType` 是载体能力与传输形态；`CARRIER_REALM_CEILING` 四端都允许承载 `admin` / `app`，二者不互相推导。`@RequireRealm` 只表达「哪些账号域」；shared 能力（`/shared/ali/sts`、`/shared/area/*`）与 `/auth/keys` 同一 controller 声明 `@RequireRealm(admin, app)`，**不按端复制路由**；`@RequireClientType` 只用于载体独有能力（RSA 信封 / OPAQUE / 桌面设备密钥等），不是「历史端」。共享权限授予仍走 RBAC：权限码（`app:shared:ali:sts`、`app:shared:area:*`、`app:shared:vendor:keys`）realm 中立，但 `sys_menu.realm` 与 `sys_role.realm` 必须同域，app realm 需自己的菜单行 + 角色授权，**不能复用 admin 菜单**；seed 已为 app realm 预置 `is_show=false` 的同权限 element 菜单（可授予、不自动授）。Policy Center 的 `auth.client-policy` 按 `(realm, clientType)` 管准入 / 义务 / 端点启停，**不授予** RBAC 权限。

> **R1b 权限范围：待用户拍板（2026-12-20 Round7 仅文档复核；本轮不改权限 / seed / DB）**：Round6 现状是「同一 controller 跨 realm + app realm 默认拒绝 + 可显式授予」；
> app realm 是否显式授予 `app:shared:ali:sts` / `app:shared:vendor:keys`、Ali STS 的 app 权限范围（F-12：只读 vs 只读 + 上传、是否加用户前缀）、
> 旧库是否重播 `db:seed:pg`、native 加密响应消费，**均留待用户拍板**；**建议继续默认拒绝**，有明确用例再按 F-12 最小化 + 加密响应能力 + 审计 / 限流开放。
> 本轮未改任何权限 / seed / 迁移 / 端点 / 错误码。详见 [P1/P2 与长期路线 §5](/content/shared/sign) 与 [共享模块 §2.3](../modules/app-shared.md)。

> **当前签约口径**：请求签 v3-only / 响应签 v3-only（无 v2 请求签、无版本 / 模式开关、40129 reserved、MFA 端点与 session-key 的 challenge / register / status 为 SignFree）；以下 Round 段只记决策背景，现行以 [签名与加密体系](/content/shared/sign) 为准。
>
> **2026-12-20 Round11**：realm × 权限体系只读审计与收敛提案见 [ADR 0057](../../adr/0057-realm-permission-convergence.md)（Proposed，未实施）：保留 realm 作为账号域 / 安全下限 / 权限域；`clientType` 管端，RBAC 是唯一功能授权；**4 个 shared handler**（`/auth/keys`、`/shared/ali/sts`、`/shared/area/children`、`/shared/area/feedback`）+ 1 个双域自助 `PUT /system/user/mfa/totp/status`（有权限点但不是 shared handler）目前已 `@RequireRealm(admin, app)`；真正阻碍是 RBAC 授权、客户端接线、STS F-12 策略与审计 / 限流，而不是 realm 门。STS / vendor keys 继续默认拒绝，只给 app 专用角色显式授予。
>
> **Round12（已提交本分支；PR #49 待合并；未发布）**：**v3 / pre-auth 不新增 RBAC 权限点** —— `/auth/session-key/*` 是 `@AuthenticatedOnly` + 设备绑定的自助端点（按 `authenticated-only` 豁免登记）；`/app/monitor/ops/overview` 复用 `app:monitor:server:system` + `@RequireRealm(admin)` + root/developer 角色 + `@VisitorDeny`（**零新权限 / 零 seed**，实测 admin 40106 / visitor 40105 / 匿名 40101）。未改权限 / seed / 迁移；详见 [Round12 验证快照](../../reports/round12-v3-validation.md)。

> **2026-12-20 Round7 权限收口复核（不改权限 / seed / DB）**：Round7 的一次性 ticket / 响应签 / R2-B **均不新增权限点或角色**：
> ① 高敏 step-up ticket 的覆盖清单沿用既有 `Sensitive` / `SensitiveForTarget` 与权限 / realm 门（如 `auth-policy`、`policy-center`、系统设备、monitor force-quit 等既有权限）；ticket 只是**附加**的二次验证，不替代原有权限 / 角色 / realm / 限流检查；
> ② `POST /security/sign/reset` 要求 `@AuthenticatedOnly` + 设备绑定 + `@RequireRealm(admin, app)` + fresh-login 或内联凭据（不读旧 grant），不是匿名入口、不需要新权限点；
> ③ 响应签名白名单是完整性与防篡改层，不是授权；未命中白名单的响应只是不签，权限判定不变；
> ④ R1b 权限范围（app realm 是否显式授予 `app:shared:ali:sts` / `app:shared:vendor:keys`；Ali STS app 范围 F-12；旧库 `db:seed:pg` 重播；native 加密响应消费）**仍待用户拍板，本轮未改** —— 建议维持默认拒绝（app 不授角色、默认无权限 → 40105），见 [长期路线 §5](/content/shared/sign)。
> 实现摘要：[Round7 实现摘要](/content/shared/sign)。

## 9. 失败模式与错误码 {#errors}

| 码    | 含义                 | 触发                                                                                                                                                                                                                                                                |
| ----- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 40101 | AT 过期 / 会话不存在 | JWT 层先拒；不会进入权限判定                                                                                                                                                                                                                                        |
| 40105 | 无访问权限           | 权限串不匹配（含 `/auth/keys` 未授予 `app:shared:vendor:keys`）、visitor 写动作、`VisitorDeny`、设备敏感读端点（list / current-active-user / history-users）的 visitor-only、数据权限天花板外的按 id 操作、非 root 操作者操作 root/developer/safe user 目标（P1-2） |
| 40106 | 无角色权限           | `@HasRole` 不满足；SWITCH 数组 + and 误配                                                                                                                                                                                                                           |
| 40120 | 授权版本落后         | 角色/状态/改密/全端登出后旧 AT 的 `av` 落后；客户端强制刷新                                                                                                                                                                                                         |
| 40121 | 端不匹配             | AT 的 `realm` / `ct` 与会话记录、RT 行或入口声明不一致（K6 起无条件 enforce；owner = JWT 内核 / admission policy / refresh policy）                                                                                                                                 |
| 40122 | 端 / 域不被允许      | 入口白名单不含该 `clientType`、**已认证端点的 `@RequireRealm` 不含该账号域**（`realm_not_allowed`）、端策略 `status=false`，或 `default-deny` 下缺准入元数据（owner = RealmGuard / admission policy）                                                               |
| 40137 | 跨 realm 身份冲突    | 统一 OTP / OPAQUE 在身份解析点发现账号 `realm` 不被当前载体 / 通道静态允许域允许（owner = `AuthPolicyService` 入口策略，不是 40121；策略行收窄走 40122）                                                                                                            |
| 40123 | 会话绝对过期         | 会话 `absolute_expires_at` 到点；JWT 层直接拒绝                                                                                                                                                                                                                     |
| 40104 | 账号被禁止登录       | 用户禁用 / 当前角色停用 / COMBINE 全角色停用；发生在登录或刷新校验                                                                                                                                                                                                  |

## 10. 测试覆盖 {#tests}

| 层           | 文件                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API          | `apps/server/apps/api/test/api/platform/permission-chain.api-spec.ts`、`api/auth/authz-p0.api-spec.ts`、`api/auth/visitor-semantics.api-spec.ts`、`api/system/role/role.api-spec.ts`、`api/system/menu/menu.api-spec.ts`、`api/system/user/user.api-spec.ts`                                                                                                                                                                                                                                                                    |
| 纯单测       | `apps/server/libs/guards/src/authorization/__tests__/{permission-matcher,rbac-authorization.provider}.spec.ts`、`libs/guards/src/guards/__tests__/{permission.guard,roles.guard,visitor.guard,client-security-profile}.spec.ts`、`libs/cache/src/service/__tests__/{authz.cache,permissions.layers}.spec.ts`、`libs/system/src/menu/shared/__tests__/menu.shared.service.spec.ts`、`libs/system/src/data-scope/__tests__/data-scope.service.spec.ts`、`libs/auth/src/modules/opaque/admin/__tests__/opaque.admin.scope.spec.ts` |
| 架构漂移     | `apps/server/apps/api/test/architecture/permission-coverage.drift.spec.ts`、`shared-realm-contract.drift.spec.ts`（shared 端点同一 controller 跨 realm、不挂 clientType 白名单）、`data-scope-system-channel.drift.spec.ts`、`guard-order.drift.spec.ts`、`seed-permission-parity.drift.spec.ts`、`auth-client-policy.seed.drift.spec.ts`                                                                                                                                                                                       |
| API 回归补充 | `apps/server/apps/api/test/api/auth/auth-policy-live-session.api-spec.ts`（策略运行时矩阵）、`role-mode-matrix.api-spec.ts`（有效角色 / roleMode 边界）、`oauth/oauth-callback.api-spec.ts`（OAuth 事务边界）；admin 侧 `apps/admin/src/store/modules/user/__tests__/user-permission.test.ts`（与服务端同 matcher）                                                                                                                                                                                                             |
| 集成（PG）   | `apps/server/apps/api/test/integration/data/data-scope.rls.int-spec.ts`（角色/数据权限联动）                                                                                                                                                                                                                                                                                                                                                                                                                                    |

## 11. 关联 ADR 与计划 {#related}

- [系统核心域](../modules/system-core.md) §2 —— 权限推导链路、effective roleMode、缓存失效覆盖面。
- [后端多端认证与权限升级计划](../../plans/auth-multi-client-upgrade-plan.md) —— D4（授权抽象节奏）、P2-1（AuthorizationProvider）、P1-1（realm 进入角色/菜单）。
- [ADR 0027：数据权限行级设计](../../adr/0027-data-scope-row-level-six-tier-and-rls.md) —— 数据权限与功能权限的分界。
- [认证与权限专项评审](../../reports/review/backend/auth-permission-audit.md) —— AUTHZ 系列发现的背景快照。
- **遗留**：角色 DTO 已回显 `realm`，用户 DTO 仍不回显；admin 前端 `hasPermission` 已与后端同 matcher；CAP / Lock 原生 deviceId 与标准 CAP / `X-Cap-Token` 已实现（真机 / WX 待验）。2026-12-15 夜间审计、2026-12-16 实现与遗留见 [评审快照](../../reports/review/backend/auth-module-audit-2026-12-15.md) / [遗留台账](../../plans/auth-module-audit-2026-12-15-ledger.md) / [realm 计划 §12](../../plans/auth-realm-capability-unification-plan.md)。
- **R1b 待拍板**：app realm 是否显式授予 `app:shared:ali:sts` / `app:shared:vendor:keys`（默认拒绝；Ali STS app 范围 F-12；旧库 `db:seed:pg` 重播；native 加密响应消费）→ [长期路线 §5](/content/shared/sign) / [Round6 实现摘要 §4](/content/shared/sign)。
