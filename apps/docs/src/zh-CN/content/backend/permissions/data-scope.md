---
docType: reference
owner: auth
---

# 数据权限

> **定位**：说明「同一个接口，不同用户能看到/改到哪些行」的六档语义、应用层谓词与 PostgreSQL RLS 的双保险。
> **读者**：改业务表查询/写入、调整角色数据权限、或排查「接口能调但数据看不到」的人。
> **权威边界**：设计与分期决策以 [ADR 0027](../../adr/0027-data-scope-row-level-six-tier-and-rls.md) 与 [数据权限设计](../../plans/data-scope-design.md) 为准；本页按当前实现组织并补判定流程图。

## 1. 职责 {#responsibility}

功能权限（[授权](./authorization.md)）决定「能不能调这个接口」；数据权限决定「这个接口能看到/改到哪些行」。当前实现是两层：

1. **应用层谓词**：`DataScopeService` 把用户角色、部门、当前角色解析成描述符；仓库基类在 `list` / `readById` / `updateByField` / `deleteSoft*` 注入 owner 与部门谓词。
2. **数据库侧 RLS**：同一事务内把描述符写进 PG GUC，RLS 策略按 `mode` 放行或拒绝；即使查询构造漏了谓词，也拿不到天花板外的行。

应用层负责「可见明细 + 越权 404」，RLS 负责「数据库侧硬上限」。两层都 fail-closed。

## 2. 关键表与缓存键 {#tables-and-cache}

| 类型    | 名称                                                            | 作用                                                      |
| ------- | --------------------------------------------------------------- | --------------------------------------------------------- |
| 表      | `sys_role.data_scope`                                           | 六档数值（smallint）；root 恒 ALL，visitor 固定 SELF      |
| 表      | `sys_role_dept`                                                 | CUSTOM 档位的部门清单（不递归子树；空清单默认拒绝）       |
| 表      | `sys_user.dept_id`                                              | 用户所属部门；DEPT / DEPT_AND_CHILD / DEPT_OR_SELF 的入口 |
| 表      | `sys_dept`                                                      | 部门树；子树由递归 CTE（`CYCLE` 环保护）展开              |
| 表      | `sys_employee.dept_id`                                          | `fillDeptOnCreate` 的部门归属来源                         |
| 注册表  | `apps/server/apps/api/src/common/repository/data-scope.ts`      | 已注册实体强制走基类谓词；未注册实体逐条写豁免理由        |
| 缓存    | `AUTH:DATA_SCOPE:EPOCH`                                         | 全局世代；`bumpEpoch()` 后旧世代键自然孤儿化              |
| 缓存    | `AUTH:DATA_SCOPE:<epoch>:<userId>`                              | 用户的描述符缓存；TTL 与 AT 同寿命                        |
| 缓存    | `AUTH:DATA_SCOPE:dept:<userId>`                                 | 账号部门缓存，服务 RLS `WITH CHECK`；不参与世代           |
| RLS GUC | `app.data_scope.mode` / `user_id` / `dept_ids` / `user_dept_id` | 只写当前事务（`set_config(..., true)`）；事务结束自动清空 |

## 3. 六档语义 {#six-tiers}

| 值  | 模式           | 行级谓词                                                          |
| --- | -------------- | ----------------------------------------------------------------- |
| 1   | ALL            | 不注入（root 恒 ALL）                                             |
| 2   | CUSTOM         | `dept 列 IN (sys_role_dept 部门清单)`；不递归子树；空清单默认拒绝 |
| 3   | DEPT           | `dept 列 IN (user.dept_id)`；dept 为 NULL → 默认拒绝              |
| 4   | DEPT_AND_CHILD | `dept 列 IN (user.dept_id 的递归子树，含自身)`                    |
| 5   | SELF           | `owner 列 = 当前用户`                                             |
| 6   | DEPT_OR_SELF   | `owner 列 = 当前用户 OR dept 列 IN (子树)`                        |

多角色按 effective roleMode 合并（与权限计算同一来源：`app.functional.role` 解析后的值，不是用户行 `role_mode` 原值）：

- **COMBINE**：部门集合取并集；任一 ALL → ALL；任一 SELF / DEPT_OR_SELF → 结果保留本人腿（DEPT_OR_SELF）；纯部门档位并集按 DEPT 描述。
- **SWITCH**：只看 currentRole；失效时回退 junction 首角色，与权限计算同口径。
- **root** 恒 ALL；**visitor** 固定 SELF（否则游客会按角色行的默认 ALL 读全量业务表）。COMBINE 下 `visitor + 业务角色` 时 visitor 只贡献 SELF 腿，业务角色的部门/全量档位照常合并；SWITCH 当前业务角色时 visitor 不参与。
- 无启用角色 / 非法档位 → 恒假谓词，默认拒绝。
- **AUTHZ-03**：绑定角色按 `user.realm` 过滤，跨 realm 的残留 junction 不参与数据权限（连 root 语义也不会被带进来）。

## 4. 接口清单 {#endpoints}

数据权限没有独立端点，入口分散在角色、部门与业务 CRUD：

| 方法 / 路径                                       | 守卫/权限点                                 | 与数据权限的关系                                                         |
| ------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------ |
| POST `/system/role`                               | 全链 + `@WalnutTx()` + `system:role:create` | 创建角色时写 `dataScope` / `deptIds`；`deptIds` 整组替换 `sys_role_dept` |
| PUT `/system/role/:id`                            | 全链 + `@WalnutTx()` + `system:role:update` | 改 `dataScope` / `deptIds` / `status` 后失效该角色成员的数据权限缓存     |
| GET `/system/role/:id` / POST `/system/role/list` | `system:role:read` / `system:role:list`     | 回显 `dataScope` 与 `deptIds`                                            |
| GET `/system/dept/tree`                           | `system:dept:list`                          | 角色表单的 CUSTOM 部门树、用户表单的部门单选数据源                       |
| 业务 CRUD（list / read / update / delete）        | 各模块权限点                                | 仓库基类自动注入谓词；越权读/改/删 → 40401                               |
| 创建业务行                                        | 各模块 create 权限点                        | 注册实体自动回填 owner；显式 `fillDeptOnCreate` 时回填 `dept_id`         |

## 5. 流程图：应用谓词 + RLS 双保险 {#scope-flow}

```mermaid
flowchart TD
  REQ["请求进入 handler"] --> ALS["ALS 拦截器<br/>DataScopeService.resolveForUser"]
  ALS --> DB["实时读 sys_user_role / sys_role.data_scope<br/>sys_role_dept / dept 子树"]
  DB --> RES["纯函数解析器<br/>resolveWalnutDataScopeDescriptor"]
  RES --> HAS{"拿到描述符？"}
  HAS -->|否| F403["403 fail-closed"]
  HAS -->|是| CTX["描述符写入 ALS + 当前事务"]
  CTX --> REPO["仓库基类注入 owner / dept 谓词"]
  CTX --> RLS["applyWalnutDataScopeRlsSettings<br/>写 4 个 GUC"]
  REPO --> SQL["SELECT / UPDATE / DELETE<br/>带应用层 WHERE"]
  RLS --> POL["RLS 策略按 mode 判定<br/>all / scoped / system / anonymous"]
  SQL --> ROWS{"命中行？"}
  POL --> ROWS
  ROWS -->|越权 read/update/delete| E404["40401<br/>不泄露行存在性"]
  ROWS -->|RLS 缺设置| EMPTY["anonymous：0 行 / 写入拒绝"]
  ROWS -->|有权限| OK["返回数据 / 提交变更"]
```

双保险的分工：

- **应用层**：谓词是参数化的 `andWhere` / scoped where；越权读/改/删统一 40401，不通过 403 泄露「这行存在但你不能看」。
- **RLS**：迁移 `1793360000000-DataScopePhase3Rls` 对注册表 `ENABLE + FORCE ROW LEVEL SECURITY`，每表一条 PERMISSIVE 基线 + 一条 RESTRICTIVE 天花板；运行角色 `walnut_app` 为 NOSUPERUSER / NOBYPASSRLS。
- **缺省 anonymous**：策略函数读不到设置时按 `anonymous` 处理，即 fail-closed 0 行 / 写入拒绝；池级 manager 直连注册表没有放行兜底。

### 5.1 注册表与系统通道 {#registry}

- **注册即强制**：`sys_user`、`sys_log_operate`、`sys_log_auth`、`app_monitor_user`、`sys_deleted`、`app_demo`、`sys_employee` 等实体必须走基类谓词；未注册实体逐条登记豁免理由（全局共享表、登录/安全面系统表、组织维度表、junction）。`auth_client_policy` 是全局共享的端级策略，按豁免登记（登录链在 ALS 上下文之外读取）。
- **fail-closed**：已注册实体在 ALS 里没有描述符时直接 403，绝不当 ALL。
- **系统通道显式化**：登录链、日志旁写、在线监控心跳、回收站快照、cron 等没有用户上下文的路径，必须显式进入系统通道：请求内用 `@WalnutAdminDecoratorDataScopeSystemChannel()`，无请求事务用 `runInWalnutSystemTransaction` / `withWalnutSystemManager`，ALS 侧用 `ALSRequestService.runAsSystem()`。
- **RLS 的系统模式**：`system` 只由可信系统事务显式写入；请求内带 `em` 的系统读腿仍受当前用户天花板约束，这是刻意的。

### 5.2 缓存失效 {#cache-invalidation}

| 事件                                                            | 失效动作                                                 |
| --------------------------------------------------------------- | -------------------------------------------------------- |
| 角色 `dataScope` / `status` 修改                                | 按角色成员 `invalidateForUsers`                          |
| `sys_role_dept` 部门清单变更                                    | 该角色成员（角色 update 的 `deptIds` 整组替换已并入）    |
| 部门移动 / 删除                                                 | 旧/新祖先链 + 被移动子树 / 删除前子树                    |
| 用户角色整组替换 / 部门变更 / 删除 / 恢复 / 切换角色 / 角色模式 | `invalidateForUser(userId)`                              |
| `app.functional.role` 设置变更                                  | `bumpEpoch()`（全局世代 +1）+ 清用户授权快照（AUTHZ-02） |

`bumpEpoch()` 只 INCR 全局世代，不 SCAN 删除旧键；旧世代的描述符键不再被读取，交给 TTL 自然回收。单实例边界：依赖进程内 `APP:SETTING` memo 在写时同步清理，多实例部署前需另行评估。

## 6. 失败模式与错误码 {#errors}

| 码/现象       | 含义       | 触发                                                |
| ------------- | ---------- | --------------------------------------------------- |
| 40300         | 禁止访问   | 已注册实体在 ALS 中没有描述符（fail-closed）        |
| 40401         | 数据未找到 | 越权 read / update / delete；不泄露行存在性         |
| 空列表 / 0 行 | RLS 拒绝   | 事务未写 RLS 设置（anonymous）、或描述符为空集      |
| 40000         | 参数错误   | 非法 `dataScope` / `deptIds` 形态；角色更新校验失败 |

## 7. 测试覆盖 {#tests}

| 层               | 文件                                                                                                                                                        |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API              | `apps/server/apps/api/test/api/system/data-scope/data-scope-matrix.api-spec.ts`（M1-M10 六档矩阵）、`data-scope.api-spec.ts`、`data-scope.dept.api-spec.ts` |
| 集成（PG/RLS）   | `apps/server/apps/api/test/integration/data/data-scope.rls.int-spec.ts`、`pg.base-repository.int-spec.ts`                                                   |
| 纯单测           | `apps/server/libs/system/src/data-scope/__tests__/data-scope.resolver.spec.ts`、`apps/server/apps/api/src/common/repository/__tests__/data-scope.spec.ts`   |
| 架构/ESLint 漂移 | `apps/server/apps/api/src/common/repository/__tests__/eslint-data-scope-entities.drift.spec.ts`                                                             |
| 关联             | `apps/server/apps/api/test/api/system/role/role.api-spec.ts`（改档位/清单后下一请求生效）                                                                   |

## 8. 关联 ADR 与计划 {#related}

- [ADR 0027：数据权限行级设计（六档 + PG RLS 双保险）](../../adr/0027-data-scope-row-level-six-tier-and-rls.md)。
- [数据权限设计](../../plans/data-scope-design.md)、[Phase 2-3 计划](../../plans/data-scope-phase2-3-plan.md)、[整改计划](../../plans/data-scope-remediation-plan.md)。
- [系统核心域](../modules/system-core.md) §2.4 —— 角色/菜单变更与权限缓存失效。
- **realm 边界**：`sys_user` / `sys_role` / `sys_menu` 的 `realm` 列已落地，`DataScopeService` 已按用户 realm 过滤绑定角色（AUTHZ-03），跨域残留 junction 不再扩大可见行。app realm 账号（B2–B4）默认授予 `app-user`（SELF、零菜单）；K7c 已完成（`miniapp` / `mobile-app` 可承载 admin / app 两域，`admin-mobile` 已移除），但六档语义本身**不按 realm 分支**，realm 也不是 DataScope 谓词或 PG RLS 的策略维度；「app realm 是否需要独立数据面」仍未立项。不要假设 app 用户会自动获得与 admin 相同的可见面。
