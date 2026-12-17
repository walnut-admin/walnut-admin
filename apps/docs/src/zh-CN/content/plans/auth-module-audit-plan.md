# Auth 权限模块夜间全量审计与修复计划（2026-12-15）

> **状态**：**已完成（历史批次已提交到本分支 `95719150..d05fafc2`；Round 2 审计项已本地提交 `5bb3cba5..65936b1d`；P0–P3 / CAP / P2 客户端实现、最终清理与文档同步、既有 2026-12-16 新波次、2026-12-16 运行期波次、2026-12-17 最终收口波次与独立多轮复审修复波次已完成，2026-12-17 收口后共 26 个 commit `eb8ee611..b34d55f5`，未 push；复审修复波次在本地工作区未提交。2026-12-16 所有者已确认 D-01..D-13 并批准 O-01..O-10；2026-12-17 收口决策 O-14..O-26 与复审修复 O-27 已记录）** · 2026-12-15 夜间启动，执行跨 2026-12-16 凌晨并收口于 2026-12-17；批次结果见 §1.4 与 [最终收口计划](./auth-permission-audit-final-closure-plan.md)，证据见[实施报告](../reports/auth-module-audit-2026-12-15-implementation.md)、[遗留台账](./auth-module-audit-2026-12-15-ledger.md)、[决策记录](./auth-module-audit-2026-12-15-decisions.md)、[评审快照](../review/backend/auth-module-audit-2026-12-15.md)。
> **基线**：分支 `feat/auth-module-audit`，起点 `95719150`（`main` 合并提交）；历史审计批次已提交到本分支 `95719150..d05fafc2`，**未 push**；2026-12-16 Round 2 审计项已本地提交（`5bb3cba5..65936b1d`），P0–P3 / CAP / P2 客户端实现、最终清理与文档同步已提交本地分支（实现批次 `55c65056..cef6ef77`，其后含清理与文档提交，详见 git log；均未 push）。
> **定位**：本轮夜间全自主 Auth 权限模块全量审计与修复任务的**总计划真源**：固定四路审计的 finding 编号、批次顺序、验收判据、决策方式与文档留痕路径；不复制路线图/专项计划正文。
> **读者**：本轮调度者、实现/测试/文档/评审 Agent、次日复核的仓库所有者。
> **边界**：不改对外契约（OpenAPI / 错误码 / wire 形状）除非在对应批次明确列出并同步生成物与兼容说明；全自主决策按“现代、架构正确、长期最优”的推荐执行，难逆或产品决策写入决策文档；**实施期不 commit / 不 push**（历史规则；后续本地提交见 2026-12-16 追记与 git log），所有改动当时留在工作区待次日所有者确认。
> **2026-12-16 追记**：所有者已确认 D-01..D-13（D-01 按新注册策略修订）并批准 2026-12-16 决策 O-01..O-10（见决策记录）；所有实现、清理与文档已分多批提交到本地分支（未 push；实现批次 `55c65056..cef6ef77`，其后含清理与文档提交，详见 git log）；后续大方向以 [ADR 0043](../adr/0043-auth-realm-capability-unification-and-unified-opaque.md)、[ADR 0044](../adr/0044-native-cap-strategy-and-miniapp-wxwebassembly-gate.md)、[ADR 0045](../adr/0045-internal-typed-policy-center-evolution.md) 与 [realm 能力矩阵统一计划](./auth-realm-capability-unification-plan.md) 为真源。
> **上游**：[Auth 路线图](../roadmap/auth.md) · [计划总览](./index.md) · [Auth 全链路交付路线图](./auth-full-chain-delivery-roadmap.md) · [Auth 内核重构计划](./auth-kernel-refactor-plan.md) · [Auth 全链路执行清单](./auth-full-chain-execution-plan.md) · [后端多端认证与权限升级计划](./auth-multi-client-upgrade-plan.md) · [Auth R1](./auth-r1-production-hardening-plan.md) · [Auth R2](./auth-r2-policy-management-plan.md) · [Auth R3](./auth-r3-multi-instance-observability-plan.md) · [账号定 realm（K7）](./auth-realm-from-account-plan.md) · [自建扫码与桌面快捷登录](./self-built-qr-device-login-plan.md) · [权限与安全手册](../backend/permissions/index.md)
> **本轮行业调研**：[Auth 权限模块架构与加固行业调研（2026-12-15）](../industry-research/auth-module-architecture-research-2026-12-15.md)

## 0. 结论与范围

本轮目标不是再开新功能，而是对 Auth 权限模块做一次从**服务端认证内核/授权、OAuth/Google 事务、admin 与 miniapp 客户端、边界与真实链路测试到文档**的全量审计—修复—复审闭环。

- **输入**：四路只读审计（服务端认证内核、服务端授权与系统域、OAuth/Google 事务、客户端/测试/文档），finding 编号沿用 `BE-01..BE-18`（server）、`CL-01..CL-14`（clients）、`TS-01..TS-07`（tests）与 docs debt。
- **执行分两轮**：Round 1 先修 P0/P1（安全与正确性止血 + 根因修复）；Round 2 做 P1/P2 收口（seed 权限对账、admin 策略/会话/MFA UI、边界与真实场景测试、文档清理与复审）。
- **证据口径**：各 finding 的证据、修法与验证输出写入本轮 implementation 报告与 ledger；本计划只固定批次归属、验收判据与决策/文档路径，不复述逐条证据。
- **明确不在本轮**：新登录方式、新外部 IdP/授权引擎、微信高级生态恢复、认证协议重写、前端整体视觉改版；实施期不 commit / 不 push（后续本地提交见追记）。

## 1. 审计基线、四路发现与 finding 归属

### 1.1 四路只读审计

| 审计流                 | 覆盖面                                                                                                                                          | 主要 finding                                                                                                           | 产出落点                              |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| A · 服务端认证内核     | `apps/server/libs/auth/src/modules/**`、`apps/server/libs/guards/src/guards/**`、认证上下文 / JWT / 会话 / 刷新 / MFA / OTP / 签名与登录入口    | `BE-02` / `BE-05` / `BE-06` / `BE-07` / `BE-10` / `BE-11` / `BE-12` / `BE-13` / `BE-16` / `BE-17` + duplicate provider | implementation 报告 + ledger          |
| B · 服务端授权与系统域 | `apps/server/libs/guards/src/authorization/**`、`apps/server/libs/system/src/data-scope/**`、系统域权限/角色/菜单/数据权限/RLS 与 seed 权限数据 | `BE-04` / `BE-09` / `BE-15` / `BE-01`；`BE-03`（Round 2）                                                              | implementation 报告 + ledger          |
| C · OAuth/Google 事务  | `apps/server/libs/auth/src/modules/oauth/**`、`apps/server/libs/auth/src/modules/google/**` 及回调、身份绑定、会话签发与 Redis/审计副作用       | `BE-08` / `BE-18`                                                                                                      | implementation 报告 + ledger          |
| D · 客户端/测试/文档   | `apps/admin`、`apps/miniapp`（必要时 `apps/mobile-app` / `apps/desktop` 联动点）、`apps/server` 测试资产、`apps/docs` 活文档                    | `CL-01..CL-14`、`TS-01..TS-07`、docs debt                                                                              | implementation 报告 + ledger + review |

### 1.2 本轮批次总览

| 轮次    | 批次                          | finding / 范围                                                                                                         | 级别     |
| ------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------- | -------- |
| Round 1 | R1-A · 服务端认证内核         | `BE-02` / `BE-05` / `BE-06` / `BE-07` / `BE-10` / `BE-11` / `BE-12` / `BE-13` / `BE-16` / `BE-17` + duplicate provider | P0 / P1  |
| Round 1 | R1-B · 服务端授权与系统域     | `BE-04` / `BE-09` / `BE-15` / `BE-01`                                                                                  | P0 / P1  |
| Round 1 | R1-C · OAuth/Google 事务      | `BE-08` / `BE-18`                                                                                                      | P0 / P1  |
| Round 1 | R1-D · admin 客户端           | `CL-04` / `CL-05` / `CL-06` / `CL-14` + `MfaVerified` cleanup                                                          | P0 / P1  |
| Round 1 | R1-E · 小程序客户端           | `CL-07` / `CL-08`                                                                                                      | P0 / P1  |
| Round 2 | R2-A · seed 权限对账          | `BE-03`                                                                                                                | P1 / P2  |
| Round 2 | R2-B · admin 策略/会话/MFA UI | `CL-01` / `CL-02` / `CL-03`                                                                                            | P1 / P2  |
| Round 2 | R2-C · 边界与真实场景测试     | `TS-01` / `TS-03` / `TS-04` + 真实 HTTP 矩阵                                                                           | P1 / P2  |
| Round 2 | R2-D · 文档过期清理           | docs debt                                                                                                              | P2       |
| Round 2 | R2-E · 独立复审与收口         | 全部批次                                                                                                               | 收口门禁 |

### 1.3 登记与后续（不静默遗漏）

- **本轮登记、不排入修复批次的 finding**：`BE-14`、`CL-09`..`CL-13`、`TS-02`、`TS-05`..`TS-07`，以及 docs debt 中不影响本轮结论的观察项。
- **登录 / 账号 / 端侧能力类登记项**已进入 [遗留台账](./auth-module-audit-2026-12-15-ledger.md)（`AU-01..`），**2026-12-17 已全部关闭**（实现 / 已取代 / 正式 won't-do；`BE-14`→AU-06、`CL-09`→AU-14、`CL-10`→AU-15、`CL-12`→AU-12、`CL-13`→AU-13、`TS-02/05..07`→AU-23）。剩余仅为外部发布门禁（真机 / OS / LNA / 多副本部署 / 30 天生产观察 / 最终验证），见台账 §4 与 [最终收口计划](./auth-permission-audit-final-closure-plan.md)。若后续复审发现 P0/P1，仍按 §2 决策策略升级并回填台账 / 决策。

### 1.4 批次收口结果（2026-12-17 最终快照）

> 本轮改动已提交到本分支（`95719150..d05fafc2`）及后续本地批次（2026-12-17 收口后共 26 个 commit `eb8ee611..b34d55f5`，未 push；
> 复审修复波次已在本地工作区完成、未提交）。逐条 finding 处置见[实施报告](../reports/auth-module-audit-2026-12-15-implementation.md) §4 / §10 / §11，
> **`AU-01..AU-33` 已全部关闭**，既有 `W/R1/N12/R2/TS` 的全量处置见[遗留台账](./auth-module-audit-2026-12-15-ledger.md) §2；
> 外部发布门禁见台账 §4 与 [最终收口计划](./auth-permission-audit-final-closure-plan.md)。

| 轮次 / 批次                   | 状态                                                              | 结果摘要                                                                                                                                 | 证据定位                                                                                                          |
| ----------------------------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Round 1 · R1-A 服务端认证内核 | 已完成                                                            | `BE-02/05/06/07/10/11/12/13/16/17` + duplicate provider 修复；新增/加强单测与真实 HTTP spec                                              | 实施报告 §2 / §3.1 / §4.1；`apps/server/libs/auth/src/modules/**`                                                 |
| Round 1 · R1-B 授权与系统域   | 已完成                                                            | `BE-01/04/09/15` 修复；入口 fail-closed、有效/绑定角色、realm 写入、策略缓存                                                             | 实施报告 §4.1；`apps/server/libs/system/src/**`                                                                   |
| Round 1 · R1-C OAuth/Google   | 已完成                                                            | `BE-08/18` 修复；纯策略 + service 事务 + 入口 realm 断言 + 会话补偿                                                                      | 实施报告 §3.3；`apps/server/libs/auth/src/modules/oauth/**`                                                       |
| Round 1 · R1-D admin          | 已完成                                                            | `CL-04/05/06/14` + `MfaVerified` cleanup；动态路由/重试/访客/白名单                                                                      | 实施报告 §4.2；`apps/admin/src/**`                                                                                |
| Round 1 · R1-E 小程序         | 已完成                                                            | `CL-07/08`；真实 `/auth/permissions`、页面守卫、40122 保留会话                                                                           | 实施报告 §4.2；`apps/miniapp/src/**`                                                                              |
| Round 2 · R2-A seed 对账      | 已完成                                                            | `BE-03`；最小权限矩阵、可见 AuthPolicy 菜单、i18n、parity drift spec                                                                     | 实施报告 §3.2；`apps/server/db/seed/**`                                                                           |
| Round 2 · R2-B admin UI       | 已完成                                                            | `CL-01/02/03/11`；策略/会话/MFA UI + roleMode 切换                                                                                       | 实施报告 §4.2；`apps/admin/src/views/system/auth-policy/**`                                                       |
| Round 2 · R2-C 边界/真实场景  | 已完成                                                            | `TS-01/03/04`；4 个边界 API spec 入 `test:security`，真实场景 23/23 两轮                                                                 | 实施报告 §6；`apps/server/apps/api/test/**`                                                                       |
| Round 2 · R2-D 文档清理       | 已完成（D2 清理 + 最终文档补丁）                                  | 旧活文档按最终代码清理；新增 implementation/ledger/decisions/review/worklog 与 sidebar/index 已落盘；docs 门禁已复跑                     | 实施报告；[worklog](./overnight-worklog.md) `2026-12-15` 节                                                       |
| Round 2 · R2-E 复审与收口     | 已完成（复审修复 + 最终门禁/真实环境复核；已提交本分支、未 push） | `REV-*` P0/P1 关闭或登记；架构延后项 AU-01..04；全量 integration / 客户端/契约/seed / 文档门禁已跑绿；`prepush` 留待 Owner 推送/合并流程 | [评审快照](../review/backend/auth-module-audit-2026-12-15.md)；[ledger](./auth-module-audit-2026-12-15-ledger.md) |
| 收口 · 真实环境验证           | 已完成（2026-12-16 凌晨）                                         | 隔离 PG/Redis + 构建 server/admin 浏览器 + 小程序 DevTools；发现 monitor 幽灵行/缺失文案并修复（D-13）                                   | 实施报告 §3.7 / §4.5 / §6.4；[worklog](./overnight-worklog.md)                                                    |
| 复审后 · Review-fix           | 已修复项完成                                                      | `REV-SEC/ARCH/CLIENT/TEST` 见表                                                                                                          | 实施报告 §4.4                                                                                                     |
| 复审后 · 并发竞态修复         | 已完成                                                            | 用户级事务 advisory 锁 `lockUserSessionScope` 串行化会话写链；3 轮并发通过                                                               | 实施报告 §3.6；`apps/server/apps/api/test/api/auth/auth.expiry-and-races.api-spec.ts`                             |

## 2. 决策策略（全自主执行口径）

1. **根因优先，长期正确**：优先修判定点/事务边界/单一权威与 fail-closed，不用局部补丁掩盖；保持既有架构方向——请求级 `AuthContext`、`RealmGuard`、`AuthPolicyService`、全局 default-deny、`AuthorizationProvider` + `PermissionMatcher`、DB RBAC 真源 + Redis 派生缓存、数据权限六档 + PG RLS。
2. **不轻率引入新运行时**：本轮不新增外部授权引擎/身份提供商/消息队列依赖；先借概念（PEP/PDP/PIP、policy-as-code、default-deny）落实在本仓模块内；确需新增依赖时必须有决策记录、风险评估与回滚路径。
3. **契约变化最小化**：默认不改 OpenAPI、错误码、DTO wire 形状、cookie/header 名与登录协议；若 P0/P1 根因修复确实需要变更，必须在对应批次明确列出，并同步 `openapi:export` / `openapi:generate`、contract 快照、错误码/ErrorMap/i18n、兼容说明与回滚步骤，且跑 `openapi:check`。
4. **数据与迁移**：避免破坏性迁移；确需 schema/seed 变更时必须有可逆 migration、UP/DOWN 回放、seed parity、真实 PostgreSQL 验证；不得删除或伪造历史审计数据。
5. **难逆 / 产品决策**：涉及安全姿态、兼容窗口、协议/加密算法、数据保留、UI 产品形态等难逆或产品决策，写入 `plans/auth-module-audit-2026-12-15-decisions.md`（背景、选项、推荐、夜间默认执行项、影响/回滚、待所有者确认点）；夜间按推荐默认执行并明确标记，次日由所有者确认或调整。
6. **真实链验证**：认证链不用 mock 代替；允许替换的只有短信/邮件/OAuth 供应商 HTTP 边界；必须真实 NestJS 进程、真实 HTTP、测试 PostgreSQL、测试 Redis、真实 cookie/AT/RT/签名。测试库/Redis 按轮隔离，只清理本轮资源；**绝不 FLUSH 开发 Redis DB0、不碰 dev 库、不对在用 `env-local` 运行 `setup-env`**。
7. **实施期不 commit / 不 push**：所有改动留工作区；提交与合并由次日所有者确认后执行（后续提交见 2026-12-16 追记与 git log）。

## 3. Round 1：P0/P1 修复批次

> 批次间按**文件面不重叠**并行；共享文件（如 `auth-http.module.ts`、`app.module.ts`、`core.module.ts`、contract 生成物）必须串行或明确单一 owner，合并后再跑集成门禁。每批至少，完成前须附：finding 处理状态、真实 HTTP/integration 证据、类型/lint/边界门禁、文档影响说明。

### 3.1 R1-A · 服务端认证内核（P0/P1）

- **范围**：`BE-02` / `BE-05` / `BE-06` / `BE-07` / `BE-10` / `BE-11` / `BE-12` / `BE-13` / `BE-16` / `BE-17` + duplicate provider。
- **工作包**：
  - 认证内核的失败关闭、单一权威与状态一致性：JWT/AT、session、refresh 轮换/reuse、MFA/OTP/OPAQUE、签名与登录入口 guard 链按审计发现逐条根因修复；涉及默认拒绝/错误码 owner 的改动必须同步 drift spec。
  - 清理 duplicate provider / 重复注册与对应模块装配，核对 api / worker / cli 组合根（`apps/server/apps/api/src/app/**`、`apps/server/libs/auth/**`）的依赖图、无环与边界。
  - 对每条 finding 补“修前失败、修后通过”的定向测试；涉及 guard 顺序/元数据/认证来源的补真实 HTTP 用例或 drift spec。
- **验收判据**：
  - 定向单测与相关 integration/security spec 全绿；`pnpm -C apps/server test`、`pnpm -C apps/server test:integration`（认证相关子集或全量）、`pnpm -C apps/server test:security` 通过；受影响的 server-e2e 模式（`test:server:e2e` 及对应 `:entry` / `:all` / `:default-deny` / `:admin-native`；旧 `:app-password` 已随 P2 硬切删除）通过。
  - 真实 HTTP + 真实 PG/Redis：不复用 mock 认证链；测试隔离、teardown 只清本轮库/键；日志无 token/cookie/OTP/设备标识原文。
  - `pnpm -C apps/server types:check`、`pnpm -C apps/server lint` 0 error；`pnpm walnut boundaries`、`pnpm walnut lint:cycles` 通过；受影响文件 `oxfmt --check` 通过。
  - 契约：无未声明变化；若改 DTO/错误码/OpenAPI，`openapi:check`、contract 快照与文档同步通过。
  - 文档：涉及配置/错误码/认证语义的文档已更新，并跑 `lint:docs-refs` / `lint:doc-ts` / `lint:doc-budget`。
- **依赖 / 风险 / 回滚**：与其他 server 批次可能共享认证模块文件，按文件面拆 owner；回滚以代码 revert 为主，不引入不可逆数据变更。

### 3.2 R1-B · 服务端授权与系统域（P0/P1）

- **范围**：`BE-04` / `BE-09` / `BE-15` / `BE-01`。
- **工作包**：
  - 权限/角色匹配、visitor 只读、门禁覆盖、数据权限（scope/RLS）与系统域边界收口；确保授权与数据范围只由账号/角色/域决定，不因 clientType 或请求自报扩大/缩小。
  - 对越权、漏门禁、范围漂移类 finding 补真实 HTTP 场景用例（允许/拒绝、跨 realm、visitor、多角色、禁用/锁定、数据范围边界）；必要时补授权矩阵/drift spec。
- **验收判据**：
  - 定向授权/数据权限单测与真实 HTTP API spec 全绿；`pnpm -C apps/server test`、`pnpm -C apps/server test:security`、认证相关 integration 通过；真实 PG/Redis 运行。
  - 场景矩阵覆盖：root / developer / admin / 受限角色 / visitor / 多角色 / 禁用用户 / 跨 realm / 数据范围边界；拒绝码与 owner 符合错误码目录。
  - `pnpm -C apps/server types:check`、`pnpm -C apps/server lint` 0 error；`pnpm walnut boundaries`、`pnpm walnut lint:cycles`、`pnpm walnut contract:permissions` 通过。
  - 若涉及 seed/权限元数据，先跑 `pnpm walnut lint:seed`；若涉及契约/OpenAPI，跑 `openapi:check` 并同步生成物。
  - 文档：授权/数据权限/错误码/测试说明按实际行为更新；docs 门禁通过。
- **依赖 / 风险 / 回滚**：依赖 R1-A 的认证上下文稳定性；与 R1-A 共享 guard/授权文件时串行；代码回滚即可，无数据破坏。

### 3.3 R1-C · OAuth/Google 事务（P0/P1）

- **范围**：`BE-08` / `BE-18`。
- **工作包**：
  - 梳理 OAuth/Google 回调、state/nonce/设备绑定、账号身份解析/绑定、会话签发的完整事务边界：外部 provider 网络调用不占用数据库事务；DB 写入与 Redis/审计/通知等副作用避免双写不一致，必要时采用 after-commit、补偿或可重试/幂等机制（不轻率引入外部队列）。
  - 覆盖失败与重放场景：provider 超时/错误、回调重复/并发、state 不匹配、绑定冲突、事务中途失败、副作用失败后的恢复/补偿；幂等键与受控错误码保持一致。
  - 测试仅在 provider HTTP 边界替换，认证与落库/Redis/审计链保持真实。
- **验收判据**：
  - 定向单测 + 真实 HTTP + 真实 PG/Redis 的 OAuth/Google integration 全绿；故障注入用例覆盖“外部调用失败 / DB 回滚 / 副作用失败 / 重复回调”，断言无孤儿数据、无错误放行、无重复签发。
  - 受影响的 `pnpm -C apps/server test`、`test:integration`、`test:security` 通过；`types:check`、`lint` 0 error。
  - 若改错误码/响应/OpenAPI，`openapi:check` + contract/i18n/ErrorMap 同步；否则断言零契约 diff。
  - 文档：登录与账号域/错误码/相关计划状态更新；docs 门禁通过。
- **依赖 / 风险 / 回滚**：依赖 R1-A 的会话/签发语义稳定；风险是事务持有连接、锁顺序、回滚后残留副作用；回滚代码即可，若涉及数据修复需在 decisions/ledger 写明。

### 3.4 R1-D · admin 客户端（P0/P1）

- **范围**：`CL-04` / `CL-05` / `CL-06` / `CL-14` + `MfaVerified` cleanup。
- **工作包**：
  - 修复 admin 端认证/会话/刷新/401 分流/路由守卫/凭据存储边界问题；保持 AT 内存化、sessionKey/sessionStorage 现有安全边界，不把敏感令牌落回 localStorage。
  - 清理 `MfaVerified` 遗留路径：路由注册、响应拦截器跳转、锁屏/守卫、页面组件、i18n 与测试同步收敛；确保残留/死代码删除后无路由悬挂或错误重定向。
  - 遵守显式导入纪律（无 auto-import）；改动纯逻辑补 admin vitest 覆盖。
- **验收判据**：
  - `pnpm --filter @walnut/admin test` 通过；新增/修改逻辑有定向单测（红→绿）。
  - `pnpm --filter @walnut/admin types:check` 0 error、`pnpm --filter @walnut/admin lint` 0 error、`pnpm --filter @walnut/admin build` 成功。
  - 涉及登录/刷新/退出/401/路由此类真实链路时，跑相关 e2e（如 `pnpm walnut e2e:default` 或受影响 project），并保留真实后端/浏览器证据；无法跑 e2e 的纯 UI 清理以单测 + 构建 + 手工冒烟说明记录，不得声称 e2e 已通过。
  - 文档：若影响用户可见流程/错误文案/路由，更新对应文档并过 docs 门禁。
- **依赖 / 风险 / 回滚**：依赖服务端错误码/刷新语义（不改变契约）；`MfaVerified` 删除需同步所有引用；代码回滚即可。

### 3.5 R1-E · 小程序客户端（P0/P1）

- **范围**：`CL-07` / `CL-08`。
- **工作包**：
  - 修复小程序登录/MFA/存储/签名/刷新与错误分流问题；保持 app realm 与 admin realm 的账号域边界、`signKey`/设备语义与现有页面注册约束。
  - 清理过时分支与不一致错误处理；补纯逻辑/页面状态单测与 runtime/e2e 覆盖（沿用现有 mock 边界，仅替换微信运行时能力，不 mock 认证链）。
- **验收判据**：
  - `pnpm --filter @walnut/miniapp test`、`pnpm --filter @walnut/miniapp test:runtime`、`pnpm --filter @walnut/miniapp test:weapp` 通过；`pnpm --filter @walnut/miniapp build`（含主包体积检查）通过；必要时 `check:analyze`。
  - `pnpm --filter @walnut/miniapp types:check` 0 error、`pnpm --filter @walnut/miniapp lint` 0 error。
  - 真实设备/微信开发者工具证据不能由自动化替代的部分登记到 ledger（设备/系统/时间/结果），不伪造“真机通过”。
  - 文档：若影响登录/MFA/扫码说明或页面清单，更新对应文档并过 docs 门禁。
- **依赖 / 风险 / 回滚**：依赖服务端认证契约保持兼容；风险是包体预算、微信 runtime 差异、与 admin 共享 package 改动；代码回滚即可。

## 4. Round 2：P1/P2 与收口批次

> Round 2 在 Round 1 合入工作区并通过回归门禁后推进；与 Round 1 共享文件时串行。Round 2 内 R2-A / R2-B / R2-C 可按文件面并行，R2-D 在代码基本稳定后执行，R2-E 收口。

### 4.1 R2-A · seed 权限对账（P1/P2）

- **范围**：`BE-03`。
- **工作包**：对齐初始化 seed 中的菜单/权限/角色数据与 contract 权限常量、服务端 @HasPermission/元数据与真实路由权限；补齐 parity 测试/校验脚本接入，确保重复 seed/迁移后结果稳定、无多余或缺失权限。
- **验收判据**：
  - `pnpm walnut lint:seed` 通过；seed parity 定向 spec 通过；`pnpm walnut contract:permissions` 通过。
  - 真实 PostgreSQL：迁移 + seed 重放幂等；用 seed 账号走真实 HTTP 登录/权限查询/受保护端点，验证权限结果与 contract/元数据一致。
  - `pnpm -C apps/server test`、`test:integration` 相关子集、`types:check`、`lint` 通过。
  - 文档：数据库与初始化数据/权限说明若受影响则更新；docs 门禁通过。
- **依赖 / 风险 / 回滚**：依赖 R1-B 授权语义稳定；风险是种子与历史库数据差异；不删除既有数据，变更可回滚/可重放。

### 4.2 R2-B · admin 策略 / 会话 / MFA UI（P1/P2）

- **范围**：`CL-01` / `CL-02` / `CL-03`。
- **工作包**：在 admin 端补齐/收口端策略管理（按 realm × clientType）、会话管理（列表/踢出/全端登出）与 MFA 管理（TOTP/备用码/WebAuthn 既有能力的 UI 入口与状态）三块运营界面；复用现有后端 API 与权限检查，不另造第二套接口或状态真源。
- **验收判据**：
  - `pnpm --filter @walnut/admin test` 通过，新增逻辑有单测；`types:check`、`lint`、`build` 0 error/成功。
  - 界面操作具备权限/visitor 门控与错误处理（40105/40109/40119/限流等按错误码目录）；i18n 文案完整；后端 API 零契约变更（若必须变更则按 §2 走契约流程）。
  - 可行的真实浏览器/e2e 路径跑通并记录；不可自动化部分登记人工证据缺口。
  - 文档：若新增页面/操作说明，更新权限与安全手册或 admin 相关文档并登记 sidebar/index；docs 门禁通过。
- **依赖 / 风险 / 回滚**：依赖 R1 服务端稳定与现有 R2 后端 API；风险是 UI 权限绕过/状态不一致；纯前端改动可回滚，后端无破坏性变化。

### 4.3 R2-C · 边界与真实场景测试（P1/P2）

- **范围**：`TS-01` / `TS-03` / `TS-04` + 真实 HTTP 矩阵。
- **工作包**：
  - 补边界与真实场景测试：场景 seed/账号矩阵、跨 realm/clientType/角色/visitor/禁用/锁定/过期/撤销/reuse/并发、错误码 owner、guard 顺序与元数据覆盖、数据权限边界；建立真实 HTTP 矩阵（真实 NestJS 进程 + 测试 PG/Redis），禁止用 service 直调或内存 Map 替代。
  - 明确新增测试接入现有 `test:security` / `test:integration` / `test:server:e2e*` / e2e 套件的归属；保持每轮隔离与清理，不用 sleep 式等待。
  - 对审计发现但未覆盖的 TS 条目（`TS-02` / `TS-05`..`TS-07`）在 ledger 说明是否随本批补齐或登记触发条件。
- **验收判据**：
  - 新增测试在修前能失败、修后通过（或其覆盖的 finding 有独立红→绿证据）；真实 HTTP 矩阵在隔离 PG/Redis 上稳定通过（重复跑无 flaky）。
  - `pnpm -C apps/server test`、`test:integration`、`test:security`、相关 server-e2e 模式全绿；如触及前端链路，跑 `pnpm walnut e2e:default` 或受影响 project；`types:check`、`lint` 0 error；docs 门禁按需通过。
  - 测试不触碰 dev 库/DB0；失败留证不含令牌/验证码/cookie 原文。
- **依赖 / 风险 / 回滚**：依赖 R1/R2 代码修复；风险是环境依赖、端口/并行冲突、测试时长；新增测试可独立回滚，不改生产行为。

### 4.4 R2-D · 文档过期清理（P2）

- **范围**：docs debt（活文档与最终代码不一致项）。
- **工作包**：
  - 以最终代码与实际行为为准，核对并修正 `backend/permissions/**`、`backend/modules/auth.md`、`backend/modules/security.md`、`backend/testing.md`、`roadmap/auth.md`、相关 plans 状态与 `plans/overnight-worklog.md` 等活文档中的过期表述（例如历史载体名、已移除映射、过时接口/测试描述、失效链接、会腐烂的计数）。
  - 不重写冻结快照/历史评审/行业调研语料；历史文档只标“历史/已被取代/现状见某处”，不篡改当时结论。
  - 若新增文档页面，必须登记 `apps/docs/.vitepress/config/zh.ts` sidebar 与所在章节 `index.md`；避免原始 Vue 插值语法与死链；路径引用保持真实存在。
- **验收判据**：
  - `pnpm walnut lint:docs-refs`、`pnpm walnut lint:doc-ts`、`pnpm walnut lint:doc-budget` 通过；改动文档 `oxfmt --check` 通过。
  - 条件允许时跑 `pnpm walnut build:docs` 通过（死链即失败）；如因环境无法构建，在 implementation/ledger 记录原因，不记“通过”。
  - 文档变更清单与 docs debt 关闭/登记项写入 implementation 报告与 ledger。
- **依赖 / 风险 / 回滚**：依赖 R1/R2 代码行为最终确定；风险是误改冻结语料或引入死链；文档可独立回滚。

### 4.5 R2-E · 独立复审与收口（收口门禁）

- **范围**：全部 Round 1 / Round 2 改动、测试、决策与文档。
- **工作包**：
  - 独立 review（安全 / 架构 / 正确性 / 测试 / 文档）逐批或合并复审；检查 finding 是否真正修复、是否存在新增越权/泄漏/契约漂移/测试盲区；必要时派修复回合并复验。
  - 产出并回填本轮文档留痕：implementation/batches 报告、ledger、decisions、review、overnight worklog 追加节；所有 P0/P1 必须关闭或有明确接受的 owner/reason/到期条件；P2 进 ledger。
  - 最终跑本轮适用门禁并记录真实输出（含未执行/跳过原因）；实施期不 commit / 不 push（后续本地提交见追记）。
- **验收判据**：
  - review 结论无未处理的 P0/P1；所有批次验收证据可追溯（命令、结果、日期/环境）；ledger 覆盖所有 `BE/CL/TS` 编号与 docs debt。
  - 决策文档覆盖所有难逆/产品决策；计划状态与实现结果一致（本计划只回填状态与链接，不复制报告正文）。
  - 适用门禁全绿：server 类型/lint/测试/集成/安全/e2e、client 类型/lint/测试/构建、seed/contract/边界/文档门禁；`pnpm walnut prepush` 在改动稳定后跑（如环境允许，结果记录在 implementation 报告）。
- **依赖 / 风险 / 回滚**：依赖所有批次完成；风险是并行改动互相覆盖/门禁未真跑；review 未过不得标记收口。

## 5. 依赖、风险与回滚

| 项                    | 说明                                                                                      | 处置                                                                                                                           |
| --------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 并行文件冲突          | Round 1 多个 server 批次可能触及同一 auth/guard/模块文件                                  | 按文件面拆 owner 或串行；共享文件合并后统一跑门禁；冲突时以单一权威实现为准，不叠两套逻辑                                      |
| 服务端与客户端依赖    | R1-D/E 依赖服务端错误码/会话语义；R2-B 依赖后端策略/会话/MFA API 稳定                     | 服务端先稳定或保持契约兼容；客户端按错误码目录处理；不通过客户端旁路绕过服务端判定                                             |
| seed 与授权语义耦合   | R2-A 依赖 R1-B 授权结果与 contract 权限元数据                                             | R1-B 稳定后再跑 seed parity；任何 seed 改动都要真实 PG 重放与 HTTP 权限验证                                                    |
| 事务与跨存储副作用    | OAuth/Google/认证写路径可能同时涉及 PG、Redis、审计；双写失败会造成孤儿或错误放行         | 外部调用移出事务；after-commit/补偿/幂等；故障注入验证；必要时在 decisions 记录取舍                                            |
| 契约漂移              | 修复可能触及 DTO/错误码/OpenAPI/contract 快照                                             | 默认不改；必须改时穷尽生成物与兼容说明，跑 `openapi:check`、contract 快照/权限/i18n 门禁                                       |
| 测试环境与数据安全    | 测试可能误碰 dev 库、Redis DB0、在用 `env-local`；或只跑单测造成假绿                      | 隔离 PG 库 + Redis 逻辑库/前缀；只清理本轮；不 FLUSH DB0；不对在用 `env-local` 跑 `setup-env`；认证链真实 HTTP，禁止 mock 替代 |
| 真实设备/人工证据缺口 | 小程序真机、Electron OS 深链、真实 Keystore 等无法夜间自动证明                            | 自动化能覆盖的必须覆盖；不能覆盖的在 ledger 登记人工证据缺口，不标记为人工通过                                                 |
| 难逆/产品决策         | 安全姿态、兼容窗口、协议/数据策略可能超出纯工程修复                                       | 写入 decisions 文档，夜间按推荐默认执行并标注待确认点；不在无记录情况下拍板                                                    |
| 回滚                  | 无破坏性数据迁移时，按批次代码 revert 即可；文档可独立回滚；若涉及迁移/数据修复需单独说明 | 每批保持独立可回滚；迁移必须可逆并有 UP/DOWN 证据；回滚路径与限制写入 implementation 报告与 decisions                          |

## 6. 通用门禁与完成定义

### 6.1 本轮适用门禁命令

```bash
# 服务端
pnpm -C apps/server types:check
pnpm -C apps/server lint
pnpm -C apps/server test
pnpm -C apps/server test:integration
pnpm -C apps/server test:security
pnpm -C apps/server test:server:e2e
pnpm -C apps/server test:server:e2e:entry
pnpm -C apps/server test:server:e2e:all
pnpm -C apps/server test:server:e2e:default-deny
pnpm -C apps/server test:server:e2e:admin-native
# 旧 app-password 专用 suite 已随 P2 统一 OPAQUE / 旧口令硬切删除

# 客户端
pnpm --filter @walnut/admin test
pnpm --filter @walnut/admin types:check
pnpm --filter @walnut/admin lint
pnpm --filter @walnut/admin build
pnpm --filter @walnut/miniapp test
pnpm --filter @walnut/miniapp test:runtime
pnpm --filter @walnut/miniapp test:weapp
pnpm --filter @walnut/miniapp types:check
pnpm --filter @walnut/miniapp lint
pnpm --filter @walnut/miniapp build

# 仓库级 / 契约 / 边界 / 文档
pnpm walnut boundaries
pnpm walnut lint:cycles
pnpm walnut lint:seed
pnpm walnut contract:permissions
pnpm walnut contract:routes
pnpm walnut contract:coverage
pnpm walnut contract:i18n
pnpm -C apps/server openapi:check
pnpm walnut lint:docs-refs
pnpm walnut lint:doc-ts
pnpm walnut lint:doc-budget
pnpm walnut build:docs
pnpm walnut prepush
```

> 不是每个批次都要跑全量：定向批次先跑相关子集，最终收口跑全量；每次门禁的真实输出、未执行项与原因写入 implementation 报告/ledger，不以“应该能过”代替。

### 6.2 批次完成定义（DoD）

1. finding 对应根因修复完成，且有修前失败/修后通过的测试或可复核证据；
2. 本批定向测试与受影响的真实 HTTP / integration / security / server-e2e（或 e2e）通过；无 mock 认证链；
3. 类型、lint、边界/契约/seed 等对应门禁通过；无未声明契约变化；
4. 文档（行为/接口/错误码/配置/计划状态）与代码一致，docs 门禁通过（如涉及）；
5. 决策、ledger、implementation、review、worklog 留痕完整；难逆/产品决策进入 decisions；
6. 独立性、回滚路径与未完成项明确记录。

## 7. 文档留痕地图与维护

> 下列路径相对 `apps/docs/src/zh-CN/content/`；本轮文档已落盘并登记 sidebar 与各章节 index。

| 文档               | 路径（已落盘）                                                                                                                            | 写入者 / 时机                         | 内容定位                                                                |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | ----------------------------------------------------------------------- |
| 总计划（本文）     | [plans/auth-module-audit-plan.md](./auth-module-audit-plan.md)                                                                            | 计划 Agent（本轮启动）                | finding 归属、批次、验收、决策策略、依赖/风险与文档地图；不复制实施细节 |
| 行业调研           | [industry-research/auth-module-architecture-research-2026-12-15.md](../industry-research/auth-module-architecture-research-2026-12-15.md) | 调研 Agent（本轮启动）                | as-of 2026-12-15 的行业最佳实践、Walnut 对账、推荐轨迹与参考链接        |
| 实施 / 批次报告    | [reports/auth-module-audit-2026-12-15-implementation.md](../reports/auth-module-audit-2026-12-15-implementation.md)                       | 最终文档 Agent（实施结束后）          | 每批范围、finding→修复映射、测试/门禁输出、未执行项与证据               |
| 遗留台账（ledger） | [plans/auth-module-audit-2026-12-15-ledger.md](./auth-module-audit-2026-12-15-ledger.md)                                                  | 最终文档 Agent（实施/复审后）         | 所有 `BE/CL/TS` 编号与 docs debt 的状态、级别、ROI、owner、触发条件     |
| 决策记录           | [plans/auth-module-audit-2026-12-15-decisions.md](./auth-module-audit-2026-12-15-decisions.md)                                            | 实施 Agent 记录 + 最终文档 Agent 汇总 | 难逆/产品决策与夜间默认执行项，待次日所有者确认                         |
| 独立评审           | [review/backend/auth-module-audit-2026-12-15.md](../review/backend/auth-module-audit-2026-12-15.md)                                       | Review Agent + 最终文档 Agent         | 评审范围、结论、P0/P1/P2、关闭证据与仍待项                              |
| 夜间任务留痕       | [plans/overnight-worklog.md](./overnight-worklog.md)（追加 `## 2026-12-15 · Auth 权限模块全量审计与夜间加固` 节）                         | 最终文档 Agent（收口时追加）          | 范围、阶段表、时间线、决策、遗留登记、门禁记录；不复制报告正文          |

### 7.1 计划维护规则

- 本计划是**总计划真源**；路径/编号不变，状态变化通过回填批次状态与链接体现，不另起重复计划。
- 实施证据、逐条 finding 明细与命令输出以 `reports/auth-module-audit-2026-12-15-implementation.md` 与 `plans/auth-module-audit-2026-12-15-ledger.md` 为准；`decisions` 与 `review` 各有单一真源；`overnight-worklog` 只追加过程留痕，不复制正文。
- 任何新发现若超出原 finding 编号，必须在 ledger 新增编号（带来源、级别、owner、触发条件），并评估是否升级进本轮批次；不得无记录地扩面或缩小验收。
- 收口后本页状态已回填为「已完成（历史批次已提交到本分支 `95719150..d05fafc2`；后续实现、清理与文档已提交本地分支，2026-12-17 收口共 26 个 commit `eb8ee611..b34d55f5`，未 push；复审修复波次已在本地工作区完成、未提交）」；未完成项与 owner/触发条件以 [遗留台账](./auth-module-audit-2026-12-15-ledger.md) 为准，索引页与 sidebar 登记已由文档 Agent 同步。

## 8. 与既有路线图/计划的关系

- 本计划不改变 [Auth 全链路交付路线图](./auth-full-chain-delivery-roadmap.md) 的全局批次顺序与语义；本轮是在 Auth 内核 K0–K6、K7 与 R1–R3 既有能力之上，针对四路审计发现执行的一次**修复与加固切片**。
- 涉及架构判定的条目以 [Auth 内核重构计划](./auth-kernel-refactor-plan.md)、[账号定 realm（K7）](./auth-realm-from-account-plan.md)、[Auth R1](./auth-r1-production-hardening-plan.md)、[Auth R2](./auth-r2-policy-management-plan.md)、[Auth R3](./auth-r3-multi-instance-observability-plan.md) 的既有决策为准；若本轮发现需要推翻既有决策，必须写入 decisions 文档并回链对应计划，不隐式改口径。
- 行业对照与后续轨迹（是否引入外部授权引擎、DPoP/mTLS、passkeys、审计不可变等）见 [本轮行业调研](../industry-research/auth-module-architecture-research-2026-12-15.md)；调研结论不自动等于本轮实施义务，纳入本轮的范围以本计划的 finding 与批次为准。
- 其他相关背景：[认证与权限复审（2026-12-11 快照）](../review/backend/auth-audit-2026-12-11.md)、[认证权限反复 review 的根因](../review/backend/auth-repeated-findings-root-cause.md)、[后端多端认证与权限升级计划](./auth-multi-client-upgrade-plan.md)、[Auth 全链路执行清单](./auth-full-chain-execution-plan.md)。
