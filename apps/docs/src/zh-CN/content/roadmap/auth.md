# 权限与认证（Auth）路线图

> **定位**：Auth 模块的中长期路线图。回答「Auth 基座还差什么、按什么顺序做、哪些端侧适配要等基座完成」；批次与验收细节在 [后端多端认证与权限升级计划](../plans/auth-multi-client-upgrade-plan.md)，独立审查证据在 [认证与权限复审](../review/backend/auth-audit-2026-12-11.md)，执行留痕在 [夜间任务留痕](../plans/overnight-worklog.md)。
> **状态**：进行中。服务端内核已完成主路径；当前重点从「功能落地」转向「生产化收口」。
> **基线**：2026-12-11，提交链 `36913b81` 之后的多端认证改造与审计修复。
> **一句话判断**：Auth 基座已能支撑 admin-web/admin-desktop；**真实 miniapp / mobile 登录与端侧安全存储暂缓**，先把服务端基座做成可强制、可运维、可多实例的形态。

## 0. 现状基线

### 0.1 已完成（有代码与测试证据）

| 能力        | 现状                                                                                                                                   | 主要证据                                                                   |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| 登录协议    | OPAQUE（admin 端）、OTP（邮件/短信，默认注册关闭）、Google FedCM（远程 JWKS、同邮箱复用/补绑）、GitHub/Gitee OAuth（接 clientContext） | `libs/auth/src/modules/{opaque,otp,google,oauth}`                          |
| 令牌与会话  | AT + RT 行级轮换、Redis 在线会话、`session_id` 关联、绝对 TTL、reuse detection、会话列表/按 sid 踢/全端登出、cookie/header/body 三通道 | `libs/auth/src/modules/{refresh,session}`、`179343`/`179345`               |
| 多端维度    | `realm`/`clientType`/`deviceId` 进 AT/RT/会话/审计；`auth_client_policy` 端策略；跨端 token 混用拒绝；40121-40124                      | `contract/src/{client,token}.ts`、`179344`/`179346`                        |
| MFA         | 一次性 ticket、因子变更策略（换绑/解绑/停用均要既有因子）、verified 缓存绑 AT、step-up                                                 | `libs/auth/src/modules/mfa`、`libs/identity/src/user_mfa`                  |
| 授权        | `AuthorizationProvider` + `PermissionMatcher`（精确/授予侧通配/AND-OR/orRole/`*` 仅 root）；visitor 全页面可见 + 只读；高角色目标保护  | `libs/guards/src/authorization`、`data-scope.service`                      |
| 数据权限    | 六档 + PG RLS；`assertUserInScope`；系统通道豁免登记                                                                                   | `libs/system/src/data-scope`、`179336`                                     |
| 安全链      | Device/Sign/CAP/Risk/MFA 按端策略消费；浏览器只认签名 device cookie；`SameSite=Lax` + Origin/Referer；refresh HS256                    | `libs/guards/src/guards`、`cookie.service`                                 |
| 可观测/测试 | 结构化 AuthAudit、隔离库/Redis 租约、仿生产账号矩阵、权限矩阵 API 用例                                                                 | `libs/auth/src/modules/audit`、`test/integration/helpers`、`test/api/auth` |
| 工程        | 注释 Lint（禁临时信息/行数阈值）、Auth 手册、数据库/接口/ER 文档                                                                       | `tooling/eslint-config`、`backend/permissions/**`                          |

### 0.2 部分完成 / 明确暂缓

| 项           | 现状                                                                                         | 影响                          |
| ------------ | -------------------------------------------------------------------------------------------- | ----------------------------- |
| 强制开关     | `AUTH_CLIENT_ENFORCE` / `AUTH_REALM_ENFORCE` 默认观察，强制模式有测试但未上线                | 部署侧仍可能产生跨端/跨域会话 |
| 真实端接入   | admin-web/admin-desktop 已带 `x-client-type`；miniapp/mobile 登录、RT 安全存储、设备证明未接 | 不能说「四端已通」            |
| 凭据存储     | admin AT 仍在 localStorage；miniapp 明文 storage                                             | XSS/端侧读取风险              |
| JWT 密钥轮换 | 单 secret、无 `kid`；refresh 已钉 HS256                                                      | 换密钥需全量下线              |
| 策略管理     | `auth_client_policy` 无 CRUD/UI；env 兜底在种子行存在时失效                                  | 运营改策略只能改库            |
| 多实例       | socket 撤销事件进程内；policy 缓存 60s；无跨实例事件总线                                     | 多副本部署的撤销不绝对        |
| 会话/RT 边界 | reuse 撤销仍按整设备；会话列表含过期行；legacy `session_id=NULL` 不可按 sid 踢               | 同设备跨端误杀/残留           |
| 契约/文档    | OpenAPI 未表达权限/角色/Device/Sign/CAP；`sid?`/`currentRole` 契约待收紧                     | 客户端与文档靠猜              |

## 1. 设计原则

1. **基座优先**：先让服务端内核可强制、可运维、可审计，再做端侧适配；小程序 Auth 作为**子模块/适配层**，不是分叉。
2. **单一真源**：DB RBAC 四表是权限唯一真源；Redis/AT 只是派生缓存/快照；不新增第二套会话/权限表。
3. **默认拒绝 + 可观察**：新安全档位先 observe 记录、再 enforce；所有强制开关有回滚路径。
4. **契约先行**：realm / clientType / roleMode 用联合类型；端侧差异通过 policy/feature flag 表达，不靠散落 if。
5. **每次推进有门禁**：unit + API/integration + prepush；关键 RT/会话断言逐步进 CI，不只留在本地脚本。

## 2. 阶段规划

### R1 · 生产化收口（最高优先级）

**目标**：把已实现的安全语义变成生产默认可依赖的行为。

| 工作项         | 内容                                                                                                                           | 验收                                            |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------- |
| 强制开关上线   | 先 staging observe：`AUTH_CLIENT_ENFORCE` / `AUTH_REALM_ENFORCE` 记录跨端/跨域；确认无存量异常后切 enforce；启动日志打印生效值 | 强制模式下跨端/跨域旧会话 40121；回滚开关可恢复 |
| 凭据存储       | admin AT 移出 localStorage（内存 + 刷新恢复）；RT 保持 HttpOnly；评估 double-submit CSRF（跨站场景）                           | XSS 无法直接读取 AT；refresh/signout 跨站被拒   |
| JWT 密钥轮换   | key ring + `kid`：签发带 kid、验签按 kid 选 key；旧 key 保留到最长 TTL；写轮换/回滚 runbook                                    | 换 key 不需要全量下线；旧 token 到期自然淘汰    |
| 会话/RT 一致性 | reuse detection 按 `(clientType, deviceId)` 精确撤销；会话列表过滤过期行；legacy sid 清理/回填；登录/绑定失败补偿              | 同设备一端 reuse 不误杀另一端；列表无过期行     |
| 高角色操作     | root/developer 目标的改密/清密/锁屏/禁用已保护；补 step-up（敏感操作二次认证）与审批/审计                                      | 非 root 无法操作 root 目标；敏感操作有审计      |
| CI 门禁        | 把关键 RT/会话/权限矩阵用例纳入 prepush 或独立 `test:security` 段；不做「只本地跑」                                            | CI 红即阻断；不允许跳过                         |
| 运维           | 日志脱敏全量核查；限流/锁定阈值文档化；迁移/回滚演练                                                                           | 无 jti/secret/PII 明文；回滚步骤可执行          |

**ROI**：最高。直接决定「能否安全上线」，且大部分是开关/配置/测试，不需要新表。

### R2 · 授权与策略管理

**目标**：让授权面可运营、可解释，而不是只能改代码/改库。

| 工作项        | 内容                                                                                                                                        | 验收                                                |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| 策略管理      | `auth_client_policy` CRUD API + admin UI；env 兜底与 DB 行优先级固定；desktop 默认策略与种子一致                                            | 改配置即可切换 reject/replace/allow、TTL、require_* |
| 权限目录      | 保持 `sys_menu.permission` 为真源；补「每个 handler 在 least-privilege actor 下必须拒绝」的生成式测试；评估独立 `sys_permission` 的触发条件 | 覆盖门禁 + 执行级测试；无第二真源                   |
| 数据权限边界  | 设备反查/deleted.recover 等按 id 操作补 scope/角色；RLS 运行时验证；realm-aware data scope                                                  | 受限管理员不能越出部门天花板；RLS 实测生效          |
| 前端一致性    | admin `hasPermission` 支持授予侧通配（与服务端同语义）；OpenAPI 补权限/角色/Guard 元数据                                                    | API 放行与 UI 可见一致；文档不再靠猜                |
| Provider 扩展 | `getDataScope` 消费方；为 ABAC/OpenFGA 预留端口（触发式）                                                                                   | 新策略引擎不修改 Guard                              |

### R3 · 运维、观测与多实例

**目标**：从单实例「能跑」到多副本「可运维」。

| 工作项   | 内容                                                                                  | 验收                              |
| -------- | ------------------------------------------------------------------------------------- | --------------------------------- |
| 事件总线 | socket/SSE 撤销、policy 变更、权限失效走跨实例通道（Redis pub/sub 或等价）            | 任一实例踢人/改策略，其他实例生效 |
| 指标     | Prometheus/OTel：活跃会话、踢人、40120/40121/40123/40124、RT reuse、authzVersion 失配 | 指标可抓取、可告警                |
| 清理任务 | 过期会话/RT 行、孤儿 session、legacy 行定期收敛                                       | 表/键无长期残留                   |
| 安全运营 | 密钥轮换、封禁/踢人、事故响应 runbook；审计事件可回放                                 | 演练通过                          |

### R4 · 客户端适配（与 R1 并行，按端推进）

| 端         | 内容                                                                             | 依赖             |
| ---------- | -------------------------------------------------------------------------------- | ---------------- |
| admin-web  | AT 内存化、40121-40124 统一终态、会话管理 UI、CSRF 方案、`x-client-type`（已接） | R1               |
| desktop    | `admin-desktop` 头（已接）、loopback cookie/信任、端策略、打包 smoke             | R1               |
| mobile-app | OPAQUE 原生模块或 OTP、RT header + 安全存储、设备证明、40121-40124               | R1/R2            |
| miniapp    | 暂缓；见 R5                                                                      | R1/R2 + 产品决策 |

### R5 · 小程序 Auth 子模块（暂缓，等基座）

**触发条件**：R1 完成（强制开关/凭据/密钥/CI），R2 的策略与权限边界稳定；产品确认小程序登录路线（见 [小程序登录调研](../industry-research/miniapp-login-research.md)）。

范围（作为 Auth 的适配子模块，不是新框架）：

1. **登录方式**：微信一键（code2Session）、手机号快速验证、OTP；OPAQUE 若不可行不强行移植。
2. **账号域**：app realm 默认角色/权限集；与 admin realm 的隔离与映射；不产生零角色半可用会话。
3. **令牌**：`x-client-type: miniapp`、RT header/body、端侧安全存储、40121-40124 终态处理、刷新失败回登录。
4. **设备与签名**：设备证明/简化签名通道；不能无签名放行；与 CAP/风控档位对齐。
5. **体验**：会话列表/踢人、退出登录、语言/主题无关的 auth 错误文案。
6. **验收**：真机登录→刷新→权限→踢人→绝对过期闭环；与 admin 同一套 contract/错误码。

## 3. 优先级矩阵

| 优先级 | 项                                                                    | ROI              | 成本  | 依赖         |
| ------ | --------------------------------------------------------------------- | ---------------- | ----- | ------------ |
| P0     | 强制开关上线 + 存量会话清理                                           | 高               | 低    | 无           |
| P0     | AT 内存化 / CSRF 加固                                                 | 高               | 中    | 前端改造     |
| P0     | reuse 按端撤销 + 会话过期过滤 + CI 门禁                               | 高               | 低-中 | 无           |
| P1     | JWT key ring/kid + 轮换 runbook                                       | 高               | 中    | 密钥管理     |
| P1     | 策略 CRUD/UI + env 兜底语义                                           | 高               | 中    | admin UI     |
| P1     | 高角色 step-up + 审批                                                 | 中-高            | 中    | 产品/审计    |
| P1     | 多实例事件总线 + 指标                                                 | 中-高            | 中    | 部署形态     |
| P2     | 独立权限表（触发式）、OpenAPI 安全元数据、admin 通配、user_oauth 收口 | 中               | 中    | 视需求       |
| P2     | legacy 行/链接类型/安全页半成品清理                                   | 低-中            | 低    | 无           |
| 暂缓   | miniapp/mobile 真实登录                                               | 高（但依赖基座） | 高    | R1/R2 + 产品 |

## 4. 暂缓与触发条件

| 项                       | 暂缓原因                           | 触发条件                                 |
| ------------------------ | ---------------------------------- | ---------------------------------------- |
| 小程序真实登录（R5）     | 端侧协议/安全存储/设备证明依赖基座 | R1/R2 完成 + 登录路线拍板                |
| mobile-app 登录          | 同上                               | R1/R2 完成                               |
| 独立 `sys_permission` 表 | 会引入第二权限真源                 | 菜单权限无法满足、且 Provider 端口已稳定 |
| ABAC / OpenFGA / Casbin  | 当前 RBAC + 数据权限足够           | 资源分享/组织层级/策略即代码等明确需求   |
| SSO / OIDC / 外部 IdP    | 单产品单账号域                     | 多产品/企业客户/对外 OpenAPI             |
| JWT 非对称 + JWKS        | HS256+kid 足够单服务               | 多服务验签/对外暴露公钥需求              |

## 5. 未决决策（需所有者拍板）

1. **强制开关切换时点**：staging 观察多久、是否需要一次性清理存量跨端会话。
2. **JWT 方案**：HS256 + key ring/kid，还是升级 RS256 + JWKS（影响多服务/客户端验签）。
3. **AT 存储**：纯内存 + 刷新恢复，还是保留 localStorage（影响 XSS 面与刷新体验）。
4. **CSRF**：SameSite+Origin 足够，还是加 double-submit token/BFF。
5. **策略管理**：做 admin UI，还是保持 SQL-only（影响运营成本）。
6. **小程序登录路线**：微信/手机号/OTP/H5 桥的优先级（见登录调研）。
7. **多实例事件总线**：Redis pub/sub、Streams 还是现有消息队列。

## 6. 里程碑与验收

| 里程碑                | 判据                                                            | 状态   |
| --------------------- | --------------------------------------------------------------- | ------ |
| M0 服务端内核         | 登录/刷新/会话/MFA/授权/数据权限主路径闭环；unit+integration 绿 | 已完成 |
| M1 生产化收口（R1）   | 强制开关可切、AT/CSRF 加固、JWT kid、reuse 按端、CI 门禁        | 进行中 |
| M2 授权运营（R2）     | 策略 CRUD/UI、权限执行级测试、数据权限边界、OpenAPI 元数据      | 计划   |
| M3 多实例（R3）       | 跨实例撤销/策略生效、指标、清理任务                             | 计划   |
| M4 端适配（R4）       | admin/desktop/mobile 的登录/刷新/踢人闭环                       | 计划   |
| M5 小程序子模块（R5） | 真机登录→刷新→权限→踢人→绝对过期闭环                            | 暂缓   |

## 7. 与其他文档的关系

- **为什么/选型**：[Sa-Token 与多端认证权限体系调研](../industry-research/sa-token-auth-system-research.md)、[小程序登录与安全链路调研](../industry-research/miniapp-login-research.md)
- **执行计划**：[后端多端认证与权限升级计划](../plans/auth-multi-client-upgrade-plan.md)（批次/验收/偏差）
- **现状审查**：[认证与权限复审（快照）](../review/backend/auth-audit-2026-12-11.md)（基线 `c5763841`，结论按当时保留）
- **实现细节**：[Auth 手册](../backend/permissions/index.md)（模块地图/真源/流程图/错误码）
- **留痕**：[夜间任务留痕](../plans/overnight-worklog.md)（提交、门禁、遗留 W-23~W-31）
