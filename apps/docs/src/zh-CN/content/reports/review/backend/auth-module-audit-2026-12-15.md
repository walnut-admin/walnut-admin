# Auth 权限模块全量审计与复审快照（2026-12-15）

> **状态**：历史评审快照（as-of 2026-12-16 03:10 +08:00；执行跨 2026-12-15 夜间至 2026-12-16 凌晨）。本文按该快照保留，不随代码追改；**快照后补记**：2026-12-16 凌晨真实环境验证发现并修复的问题（monitor 心跳幽灵行、seed 缺失文案、i18n 生成类型）与最终门禁读数见 §5，后续进展以 [夜间任务留痕](../../../plans/overnight-worklog.md) 与 [总计划](../../../plans/auth-module-audit-plan.md) 为准；2026-12-16 既有新波次（miniapp WXWebAssembly 全量上线 / 严格 `opaque-v1` / Policy Center v1 后端 + Admin UI / env 治理）见文末 §7 追记，**运行期 / 配置 / 测试波次**见 §8 追记（O-13），**2026-12-17 最终收口**见 §9 追记（工程台账全部关闭、三端证据与外部发布门禁单列），**2026-12-17 独立多轮复审与修复波次**见 §10 追记。
> **基线**：分支 `feat/auth-module-audit`，起点 `95719150`（`main` 合并提交）；快照时工作区包含本轮全部改动，**快照时未 commit / 未 push**；快照后历史批次已提交（`95719150..d05fafc2`），Round 2 审计项已本地提交（`5bb3cba5..65936b1d`），后续实现、清理与文档同步已提交（实现批次 `55c65056..cef6ef77`，其后含清理与文档提交，详见 git log；均未 push），详见 [夜间任务留痕](../../../plans/overnight-worklog.md)。
> **方法**：四路只读探索审计（静态 + 仓库对账）+ 实施 + 独立复审 + 真实 HTTP/PG/Redis 验证；运行期测试使用隔离测试 PG/Redis 与真实 NestJS 子进程，不 mock 认证链（仅替换短信/邮件/OAuth 供应商 HTTP 边界）。
> **边界**：未做生产部署；未使用真实微信/OAuth 供应商凭证；未对在用 `env-local` 执行 `setup-env`；未 FLUSH 开发 Redis DB0、未触碰开发库；未做真机/人工 UI 验收（缺口见 ledger AU-22）。
> **定位**：记录本轮四路初始发现摘要、独立复审 `REV-*` 发现与处置、已确认安全项、证据路径与未核实边界；逐条修复细节见 [实施报告](../../../reports/auth-module-audit-2026-12-15-implementation.md)，未做项见 [遗留台账](../../../plans/auth-module-audit-2026-12-15-ledger.md)，决策见 [决策记录](../../../plans/auth-module-audit-2026-12-15-decisions.md)。

## 0. 结论摘要

- **无未处理的复审 P0/P1**：复审提出的 P1（目标保护按绑定角色、40113 重发 signKey 等）与入口/Refresh 关键 fail-closed 项均已修复并有回归测试；架构类非阻断项（REV-ARCH-03/04/07/15）按触发条件登记 ledger。
- **四路初始审计的 P0/P1 主体关闭**：`BE-01`–`BE-13`、`BE-15`–`BE-18`、`CL-01`–`CL-08`、`CL-11`、`CL-14`、`TS-01`、`TS-03`、`TS-04` 已修复；`BE-14`、`CL-09`、`CL-10`、`CL-12`、`CL-13`、`TS-02`、`TS-05`–`TS-07` 登记不静默遗漏。
- **真实链路与并发收口**：新增 4 个边界 API spec 进入 `test:security`；真实子进程 + 真实 HTTP + 隔离 PG/Redis 的 23 项场景矩阵连续两次通过；用户级事务 advisory 锁修复 revoke-all / 按 sid 踢与并发 refresh 竞态，3 轮并发用例通过。
- **未声称（快照时点）**：全量 `test:integration` 在快照时仍在后台运行（不记为通过）；真机/人工证据、最终 `prepush` / `build:docs` 与提交由所有者复核后的收口流程完成。**快照后已复核**：全量 integration 已通过（123 文件 / 1143 通过 + 1 跳过）、文档门禁已跑绿，见 §5；快照后代码、清理与文档已分多批提交本地分支（未 push），真机验收仍未做。

## 1. 初始探索发现摘要（`BE` / `CL` / `TS`）

> 原始编号由四路只读审计固定；逐条处置与验证见 [实施报告](../../../reports/auth-module-audit-2026-12-15-implementation.md) §4，未关闭项见 [ledger](../../../plans/auth-module-audit-2026-12-15-ledger.md)。

| 审计流                 | 主要发现                                                                                                                                                                                                                                                                                 | 处置结果                                                                                                                                     |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| A · 服务端认证内核     | `BE-02`（OTP 自报域注册）、`BE-05`（WeChat 撤销不全）、`BE-06`（身份状态/验证不一致）、`BE-07`（自助改 userName）、`BE-10`（refresh 未核会话）、`BE-11`（登录策略顺序/驱逐）、`BE-12`（重置规范化）、`BE-13`（死方法）、`BE-16`（风险标识）、`BE-17`（Redis 键 PII）+ duplicate provider | 全部修复；`BE-14`（共享 Redis 限流）登记 AU-06                                                                                               |
| B · 服务端授权与系统域 | `BE-01`（生产 observe）、`BE-04`（有效角色判定）、`BE-09`（旧账号隔离维度 写入/缓存失效）、`BE-15`（策略停用/读失败缓存）、`BE-03`（seed 权限漂移）                                                                                                                                      | `BE-01/04/09/15` Round 1 修复；`BE-03` Round 2 seed 对账与 parity drift spec 修复                                                            |
| C · OAuth/Google 事务  | `BE-08`（事务边界/跨端合并顺序）、`BE-18`（签发后失败补偿）                                                                                                                                                                                                                              | 纯策略 + service 事务 + 入口 旧账号隔离维度 断言 + Redis 会话补偿，全部修复                                                                  |
| D · 客户端/测试/文档   | `CL-01`–`CL-14`、`TS-01`–`TS-07`、`MfaVerified` 遗留、docs debt                                                                                                                                                                                                                          | `CL-01`–`CL-08`、`CL-11`、`CL-14`、`TS-01/03/04` 修复；`CL-09/10/12/13`、`TS-02/05/06/07` 登记；docs debt 当前批由并行 D2 处理，观察项 AU-24 |

## 2. 独立复审发现与处置（`REV-*`）

| ID            | 级别 | 发现摘要                                                            | 处置   | 证据 / 后续                                                                                                        |
| ------------- | ---- | ------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------ |
| REV-SEC-01    | P1   | 入口端策略读取失败被当作默认启用，存在 fail-open                    | 已修复 | `AuthPolicyService` fail-closed `policy_read_failed`；`旧入口策略判定` 复用判定；对应单测                          |
| REV-SEC-02    | P1   | Redis 读取失败与键缺失混淆，可能错误撤销现役 RT                     | 已修复 | Refresh 三态/四态（ok/missing/mismatch/error）；error 返回 40101 且零副作用；预检与锁内一致                        |
| REV-SEC-03    | P2   | 匿名动态路由名称不确定、teardown 后旧路径行为不稳定                 | 已修复 | 确定性无名路由名 + teardown 后旧路径 404；`dynamic-routes.test.ts` / `before-each.test.ts`                         |
| REV-SEC-04    | P1   | 菜单创建不失效权限缓存，更新失效范围过宽                            | 已修复 | create 全量失效；update 仅 `permission/status/show` 变化失效；`menu.service.spec.ts` / `menu.api-spec.ts`          |
| REV-ARCH-01   | P1   | 目标保护按有效角色判定，绑定 root/developer 目标切低权后受保护失效  | 已修复 | 目标保护按绑定角色（旧账号隔离维度 + status）；操作者按有效角色；`data-scope.service.spec.ts` / `role-mode-matrix` |
| REV-ARCH-02   | P2   | Redis 读失败未与缺失区分（与 REV-SEC-02 同源）                      | 已修复 | 同 REV-SEC-02；`refresh.reuse.spec.ts` 回归                                                                        |
| REV-ARCH-03   | P2   | DB 事务 + `runAfterCommit` 辅助逻辑多处手写，边界不统一             | 延后   | AU-01                                                                                                              |
| REV-ARCH-04   | P2   | OAuth 编排与 legacy 方法仍有重复实现                                | 延后   | AU-02                                                                                                              |
| REV-ARCH-05   | P2   | security-policy 与 `revokeRTForUser` 重复注册 after-commit 会话清理 | 已修复 | 单一清理 owner（`skipSessionCleanup` + `preserveSessionIds`）；`refresh.policy.spec.ts`                            |
| REV-ARCH-06   | P2   | OTP 注册谓词在 send/verify/入口策略重复                             | 已修复 | 谓词集中并与 `旧入口策略判定` 共用；`otp.service.send.spec.ts`                                                     |
| REV-ARCH-07   | P2   | 有效角色解析多处重复、缺统一 loader/记忆化                          | 延后   | AU-03                                                                                                              |
| REV-ARCH-08   | P2   | 客户端策略停用候选端未按 旧账号隔离维度 允许集过滤                  | 已修复 | `client-policy-admin.service.ts` 按 `旧允许账号范围` 过滤                                                          |
| REV-ARCH-10   | P2   | visitor 只读后缀/路由常量散落，跨端不同源                           | 已修复 | 常量/判定/路由迁入 `@walnut/contract` + 快照更新                                                                   |
| REV-ARCH-11   | P2   | 策略/设置测试夹具重复且状态恢复不一致                               | 已修复 | `apps/server/apps/api/test/api/helpers/auth-policy-fixtures.ts`                                                    |
| REV-ARCH-13   | P2   | 小程序权限投影 / 会话刷新链路架构收敛                               | 已修复 | `permissions.ts` / `session-events.ts` / `projection-store.ts`                                                     |
| REV-ARCH-14   | P2   | 小程序运行态与页面访问守卫状态归属                                  | 已修复 | `runtime-state.ts` / `page-access.ts` / `navigation.ts`                                                            |
| REV-ARCH-15   | P2   | 真实场景 seed 夹具约 1900 行、职责过集中                            | 延后   | AU-04                                                                                                              |
| REV-ARCH-16   | P2   | Google 失败风控标识与 RiskGuard 不一致                              | 已修复 | 共用 `extractWalnutAdminRiskIdentifier` / `google:<sub>`                                                           |
| REV-ARCH-19   | P2   | 小程序原生 tabbar / 运行态同步                                      | 已修复 | `custom-tab-bar/index.vue` / `runtime-state.ts` / runtime 测试                                                     |
| REV-ARCH-20   | P2   | 菜单更新列过宽 / 缓存失效与权限列耦合（与 REV-SEC-04 同批）         | 已修复 | 真 PATCH 更新、仅权限相关列失效；`menu.api-spec.ts`                                                                |
| REV-CLIENT-01 | P1   | 小程序 40113 未重新签发 signKey，后续请求持续失败                   | 已修复 | `wechat-sign.ts` / `auth-token.ts` 40113 重签；单测                                                                |
| REV-CLIENT-02 | P2   | admin i18n 缺参数替换/兜底                                          | 已修复 | `apps/admin/src/locales/fallback.ts` / `fallback.test.ts`                                                          |
| REV-CLIENT-03 | P2   | 隐私/安全页缺 visitor 门控                                          | 已修复 | `useVisitorReadonly.ts` / `VisitorReadonlyNotice` / 页面接线                                                       |
| REV-CLIENT-04 | P2   | 策略编辑器重开沿用旧未保存状态                                      | 已修复 | `syncPolicyEditorState` / `policy.test.ts`                                                                         |
| REV-CLIENT-05 | P2   | roleMode 切换后 socket/状态未重连                                   | 已修复 | `role-switch.ts` / `role-switch.test.ts`                                                                           |
| REV-CLIENT-06 | P2   | 新增 UI 文案/测试缺口                                               | 已修复 | `locale-keys.test.ts` / `mfa-actions` / `session-model` 单测                                                       |
| REV-CLIENT-07 | P2   | 客户端测试缺口（重试/路由/访客）                                    | 已修复 | `authRetry.test.ts` / `before-each.test.ts` / `dynamic-routes.test.ts` / `useVisitorReadonly.test.ts`              |
| REV-CLIENT-08 | P2   | 小程序刷新节流与刷新失败保留会话                                    | 已修复 | `session-events.ts` / `auth-token.ts` / `runtime-state.ts` / 单测                                                  |
| REV-CLIENT-09 | P2   | 小程序 `isRoot` 判定与页面访问二次复核                              | 已修复 | `permission-match.ts` / `page-access.ts` / 单测                                                                    |
| REV-CLIENT-10 | P2   | 小程序原生 tabbar 与运行态一致性                                    | 已修复 | `custom-tab-bar/index.vue` / `runtime-state.ts` / runtime 测试                                                     |
| REV-TEST-01   | P2   | 新边界 spec 未接入 `test:security` 门禁                             | 已修复 | `apps/server/package.json` 清单；`test:security` 24/198 通过                                                       |
| REV-TEST-02   | P2   | 策略/设置测试夹具重复、helper 缺失                                  | 已修复 | `auth-policy-fixtures.ts`（与 REV-ARCH-11 同批）                                                                   |
| REV-TEST-03   | P2   | `app_setting` 缺失基线夹具生命周期问题                              | 已修复 | 夹具按真实基线快照恢复/补行；真实场景与 API spec 连续通过                                                          |
| REV-TEST-04   | P2   | 断言不够精确（错误码/无副作用/并发结果）                            | 已修复 | 精确错误码、无 RT 轮换、无残留行断言；真实场景/竞态 spec                                                           |
| REV-TEST-05   | P2   | 真实场景与安全门禁接线/断言覆盖                                     | 已修复 | `test:security` 清单 + 真实场景 server-e2e + `auth:manifest` 读数                                                  |

## 3. 已验证安全项与边界

- **默认拒绝与 入口 语义未回退**：`default-deny`（63 通过 / 41 跳过）、`entry`（68 通过 / 36 跳过）、`all`（65 通过 / 39 跳过）、`admin-native`（13/13）、`app-password`（9/9）均通过；入口策略读取失败走 `policy_read_failed` fail-closed。
- **会话/刷新**：RT 轮换与 reuse detection 回归通过；refresh 预检/锁内均校验 Redis 会话与 RT 快照一致；Redis 读失败无副作用；登录策略校验先于副作用；revoke-all / 按 sid 踢与并发 refresh 在用户级 advisory 锁下 3 轮通过。
- **身份与 OTP/MFA**：服务端四处登录路径统一 `status/verified` 判定；OTP 注册域由可信载体决定且 seed 默认关闭 admin 自助注册；发送/验证共用滥用冷却/日预算；日志与失败登录键不含标识原文（digest/path 口径）。
- **授权与数据权限**：操作者有效角色与目标绑定角色语义分离；旧账号隔离维度 写入门禁阻止低角色跨 旧账号隔离维度 修改菜单/角色；菜单创建/权限列变更正确失效派生缓存；visitor 语义与只读后缀在 contract 单源。
- **OAuth/Google 事务**：失败注入覆盖外部调用失败、PG 回滚、副作用失败与重复回调；入口 旧账号隔离维度 断言先于邮箱复用/补绑；签发后失败有 Redis 会话补偿；未见孤儿数据/错误放行/重复签发证据。
- **seed 与契约**：seed 重放 `sys_menu=187`、`sys_role_menu=230`、`sys_locale=2280`（快照后补录 6 行，现 2286，见 §5），`app_setting` 显式 `adminSignup:0`；`lint:seed` 与 `contract:permissions`（119 权限点）通过；OpenAPI/api-types 仅同步已声明的 `userName` 移除，contract 快照已更新。
- **客户端**：admin 24 文件 / 198 用例、types/build 通过；miniapp 37 文件 / 403 用例、runtime 5/10、types/lint/build 通过（主包 1260.3 KB / 2048 KB）；真实权限投影、隐藏页守卫、40122 保留会话、40113 重签与刷新事件均有测试。
- **真实场景**：真实子进程 + 真实 HTTP + 隔离 PG/Redis 的 23 项矩阵覆盖多角色/clientType/policy/数据范围/会话，连续两次 23/23 通过；证据不留 secret/token/cookie 原文。

## 4. 未核实 / 不声称

- **全量 `test:integration`**：快照时仍在后台执行，未记通过；结果由收口主流程合流前复跑确认（**快照后已通过**：123 文件 / 1143 通过 + 1 跳过 / 1144 总计，exit 0，约 1091s，见 §5）。
- **人工 / 真机证据**：小程序真机/DevTools、桌面 Electron OS 深链、移动端 Keystore、Chromium LNA 权限弹窗等未在夜间自动验证，登记为 AU-22；不声称真机通过（**快照后已补**：admin Playwright chromium 与 miniapp 微信 DevTools automator 验证，见 §5；真机仍未做）。
- **真实第三方凭证**：未使用真实微信/OAuth 供应商凭证，相关测试只在供应商 HTTP 边界替换；生产部署与真实供应商联调未执行。
- **最终生成物/门禁**：`auth:manifest` digest 快照时为 `ed4c93c5…` @ `2026-12-15T18:21:38.855Z`；**快照后 monitor 修复已重生成**为 `generatedAt=2026-12-15T19:55:49.208Z`、`sourceDigest=sha256:b429063a…`（见 §5）。`openapi:check` / `prepush` 仍待 Owner 复核后的提交流程。
- **文档清理**：D2 负责的旧活文档清理不在本快照完成度内；文档门禁与死链构建由收口主流程在合流后复验（**快照后已完成**，见 §5）。
- **行号与计数**：本文不固化行号与易腐烂计数；测试/门禁数字均为上述日期快照，引用前先按当前代码复核。

## 5. 快照后补记（2026-12-16 凌晨）

> 以下为快照之后的真实环境验证与最终收口读数，不追改 §0–§4 的历史快照正文；证据见 [实施报告](../../../reports/auth-module-audit-2026-12-15-implementation.md) §3.7 / §4.5 / §6 与 [worklog](../../../plans/overnight-worklog.md) `2026-12-15` 节。

- **真实环境验证发现已修复（real-env findings fixed）**：
  - `MON-01`（P1）：新浏览器匿名 pre-device 心跳写入空白 `device_id` 幽灵行，真实设备心跳撞 `uq_monitor_visitor` 报 40000；`AppMonitorUserService.updateState`/repo 改为空白 deviceId no-op、按 visitorId 条件收养幽灵行、跨设备仍 40099；新增 10 单测（server unit 2917→2927）。决策 [D-13](../../../plans/auth-module-audit-2026-12-15-decisions.md)。
  - `I18N-01/02`（P2）：seed `sys_locale` 补 `security.verify.title1` / `security.bind.title1` / `app.auth.other.google`（zh/en，2280→2286）；`i18n.generated.d.ts` 补 `auth.profileFieldNotEditable`；`contract:i18n` 通过。
  - 启动期 settings-cache null 告警（新库预热前、预热后正常）登记 [ledger](../../../plans/auth-module-audit-2026-12-15-ledger.md) AU-25。
- **真实环境链路**：隔离 PG `walnut_admin_overnight_ui_*`（5432）+ Redis DB14 unique prefix，26 个 migration + 全量 seed（`app_setting` 24 行 / 每 key 一行）；构建 server 3000 + admin dev 3100（HTTPS self-signed）；Playwright chromium 经 OPAQUE + 真实 TOTP MFA 登录，`/system/auth-policy` 8 行 + 编辑抽屉（reason/version/fields）、`/me/basic` payload 无 `userName`、`/me` MFA 状态（TOTP enabled + WebAuthn bound）与会话弹窗通过；visitor-only 账号登录后各只读页显示提示且无被拒 API/40105；截图 `/tmp/auth-ui-verify/`；清理：进程停止、库 drop、Redis 147 测试键清除留 1 基线键、dev DB0 858→858（无 FLUSHDB）。
- **miniapp 验证**：`pnpm --filter @walnut/miniapp dev` 编译通过（首次约 87.7s）后停止；微信开发者工具 CLI 已登录，`test:weapp` 10/10（含 8 个真实 DevTools automator 测试）通过；DevTools 退出、端口释放。
- **测试基础设施**：新增 `apps/server/apps/api/test/api/helpers/otp-abuse.ts`（`clearOtpSendQuota` 清当前前缀 IP/设备配额）并接入 OTP 相关 specs；`wechat-login.api-spec.ts` 旧迁移回放前清理旧 CHECK 值集之外的 `sys_log_auth` 行；之后全量 integration 收口通过。
- **最终门禁读数**：`test:integration` 123 文件 / 1143 通过 + 1 跳过 / 1144 总计，exit 0，约 1091s（隔离库 drop、Redis 941 键清理残留 0、dev DB0 858→858）；server unit 307+1 跳过 / 2927+2 跳过；`auth:manifest` 最新 `handlers=243` / `controllers=55` / `missing=0` / `allZero=true` / `generatedAt=2026-12-15T19:55:49.208Z` / `sourceDigest=sha256:b429063aabfb0ef1b0cf8fbf80da8d3c48066659354f122aaa920e5314de37ea`；seed `sys_menu=187` / `sys_role_menu=230` / `sys_locale=2286`；`contract:permissions` 119、`contract:routes` 55 controllers/243 routes/190 constants、`contract:coverage` 220=220、`contract:i18n`、`lint:seed` 均通过；admin 24 文件/198 用例 + types/build、miniapp 37 文件/403 用例 + runtime 5/10 + types/lint/build（主包 1260.3 KB/2048 KB）、contract 7 文件/132 用例。
- **文档与提交**：D2 旧活文档清理完成；最终文档门禁（`lint:docs-refs` / `lint:doc-ts` / `lint:doc-budget` / `lint:adr` / `build:docs`）已复跑（结果见 worklog）；快照后所有代码、清理与文档同步已分多批提交本地分支（未 push），详见 worklog 最终节。

## 6. 证据路径

| 类别               | 路径                                                                                                                                                                                                                                            |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 总计划 / 调研      | `apps/docs/src/zh-CN/content/plans/auth-module-audit-plan.md`、`apps/docs/src/zh-CN/content/industry-research/auth-module-architecture-research-2026-12-15.md`                                                                                  |
| 实施 / 台账 / 决策 | `apps/docs/src/zh-CN/content/reports/auth-module-audit-2026-12-15-implementation.md`、`apps/docs/src/zh-CN/content/plans/auth-module-audit-2026-12-15-ledger.md`、`apps/docs/src/zh-CN/content/plans/auth-module-audit-2026-12-15-decisions.md` |
| 服务端认证/授权    | `apps/server/libs/auth/src/modules/**`、`apps/server/libs/guards/src/**`、`apps/server/libs/system/src/**`、`apps/server/libs/identity/src/**`、`apps/server/libs/config/src/**`                                                                |
| OAuth/Google       | `apps/server/libs/auth/src/modules/oauth/**`、`apps/server/libs/auth/src/modules/google/**`、`apps/server/apps/api/src/modules/auth/modules/{google,oauth}/**`                                                                                  |
| 客户端             | `apps/admin/src/**`、`apps/miniapp/src/**`                                                                                                                                                                                                      |
| 测试资产           | `apps/server/apps/api/test/api/auth/**`、`apps/server/apps/api/test/architecture/seed-permission-parity.drift.spec.ts`、`apps/server/apps/api/test/server-e2e/auth-permission-real-scenario.server-e2e.spec.ts`                                 |
| seed / 契约 / 生成 | `apps/server/db/seed/**`、`packages/platform-any/contract/src/**`、`apps/server/openapi.json`、`packages/generated/api-types/src/schema.d.ts`、`tooling/scripts/src/ci/check-seed.ts`                                                           |
| 过程留痕           | `apps/docs/src/zh-CN/content/plans/overnight-worklog.md`（`2026-12-15` 节）                                                                                                                                                                     |

## 7. 2026-12-16 最终新波次追记（非原快照）

> 以下为快照后的实施进展摘要，不追改 §0–§6 的历史评审结论；新波次已随 2026-12-17 收口 26 个本地提交提交（`eb8ee611..b34d55f5`，未 push；复审修复波次已在本地工作区完成，见 §10），详见
> [决策 O-12](../../../plans/auth-module-audit-2026-12-15-decisions.md#o-12)、
> [旧账号隔离维度 计划 §12.4](../../../plans/auth-capability-unification-plan.md#implementation-status)、
> [app_setting 迁移计划](../../../plans/auth-config-policy-center-migration-plan.md)、
> [env 治理计划](../../../plans/backend-env-config-governance-plan.md) 与
> [夜间任务留痕](../../../plans/overnight-worklog.md)。

- **miniapp WXWebAssembly 全量上线**：`capSolver:'cap-wx'` + `opaqueClient:true`，标准 CAP / OPAQUE
  WASM 抽取、密码登录 / 设置 / 修改 UI、统一端点接受 miniapp、迁移 179360；CAP 等价例外与 2027 门禁
  移除（例外登记表为空）、auth-request-origin 原生载体豁免；DevTools 闭环通过（unit 512/51 files、
  production build 主包 1688.4 KB / 2048.0 KB、automator 10/10、真实后端 auth-wasm e2e 1/1、console
  0 errors）；**iOS / Android 真机仍待人工**（人工兼容性清单保留，DevTools 无
  `selectComponent('.page-shell')`、QR 入口由能力声明 + 既有 mock 扫码页 automator 覆盖）。
- **严格 `opaque-v1`**：仅 `metadata.format === 'opaque-v1'` 可按 OPAQUE 读取；缺失 / 旧
  `app-password-v1` / 未知格式一律 `resetRequired`；旧格式识别分支删除，历史 migration / audit 保留。
- **Policy Center v1 后端 + Admin UI + `app_setting` 迁移**：三表 179361、四类边界、不变量只读、
  revision append-only + CAS + 审计 + rollback、admin API `/system/policy-center/*` 与权限 seed、
  16 个 `app_setting` 安全策略键迁移、HKDF 代码不变量、seed 仅 5 前端键、通用 setting 禁写 + 缓存
  投影。**Admin UI 已落地**：`/system/policy-center` 五 tab（Catalog & Effective Values / History &
  Rollback / Modes / Exceptions / Simulate）、schema 驱动 FamilyEditor（表单 + JSON、CAS +
  reason、invariant / dedicated-endpoint 只读禁用）、CodeMirrorMerge diff + 回滚、mode 到期校验、
  simulate 多 section 干跑、权限门控与 zh/en 文案；seed 补 System 菜单 `PolicyCenter` + developer /
  admin 角色授权 + locale keys；admin 32 文件 / 287 用例（新增 34 用例 / 3 文件）、typecheck/build、
  定向 eslint/oxfmt、`lint:seed`、后端 seed drift specs 16 用例通过。**仍待**：observe 决策分支语义
  与接线（当前模式记录 / 审计 / effective / simulate 已落库，但消费方决策仍 enforce-only，无
  fail-open）、cleanup / 观察 / 风险阈值消费接线、旧库遗留行清理与 legacy 回读移除、OpenAPI / schema /
  auth manifest 由集成批次重生成。
- **env / config 治理 Phase 0**：单一 `env-registry.ts`（99 活跃 + 16 retired，2026-12-16 快照）、
  parity / drift 门禁、allowlist 外禁裸读 `process.env`；移除旧开关与 `AUTH_CLIENT_*` / 默认 TTL /
  reuse grace / device trust 公开 env；cleanup 保留内部过渡 env，Phase 1–2 交接。
- **未验证 / 未执行**：miniapp iOS / Android 真机、真机 mobile CAP / OPAQUE、旧行宽限期清理、生产看板 /
  告警接线、30 天观察、全量 integration 最终复跑与 `prepush` / push；不声称已完成（后续 2026-12-17 最终验证为定向分批 integration 门禁，见 §9）。

## 8. 2026-12-16 运行期 / 配置 / 测试波次追记（非原快照）

> 以下为既有新波次提交（本地分支最近 `02985ead` 等 16 个提交）之后的运行期 / 配置 / 测试波次；已随 2026-12-17 收口 26 个本地提交提交（未 push），
> 不追改 §0–§7 的历史结论；§7 中「observe 决策分支 / 消费接线 / legacy 清理仍待」已被本波次覆盖为已交付。

- **Policy Center observe / enforce**：显式 `observeStrategy: 'preview' | 'enforce-only'`；仅 cleanup / observation /
  risk / session / event-bus 五族为 preview（observe 只预览 `would_apply` / `would_deny`、不应用候选值、过期 observe
  回落 enforce、失败回落基准）；`auth.client-policy`、`app.auth.*`、`app.global.*`、`app.functional.role`、
  不变量、限时例外、bootstrap 恒 enforce-only（更新 observe 被拒 40099，库中遗留 observe 行按 enforce 忽略）。
  唯一运行期门面 `PolicyCenterRuntimeService` / `decidePolicyRuntimeValue`；有界指标
  `walnut_auth_policy_runtime_decisions_total{policy_key,version,mode,decision,reason}` 与去重 `[PolicyCenterRuntime]`
  日志（无值 / PII / 密钥）；2s 缓存本地写失效；观察评估（`PolicyCenterObservationService` / `evaluateObservationWindow`）
  只读、不自动晋升；simulate 支持 `observation` 事实样本。
- **消费接线 / env**：cleanup / risk / observation / session runtime / event-bus 五族全部接入；cleanup 3 过渡 env、
  event-bus 2 调参 env 与 `AUTH_EVENT_BUS_CHANNEL` / `INSTANCE_ID` / `APP_INSTANCE_ROLE` 退役（91 活跃 + 24 retired）；
  通道由 `APP_CACHE_PREFIX` 派生、实例标识自动生成、角色按入口派生，启动摘要打印身份；`AUTH_EVENT_BUS_ENABLED`
  保留应急；legacy `app_setting` 回读移除与 `OtpSettingService.getAdminSignupEnabled` 删除。
- **集成测试发现并修复**：第一批真实后端集成测试发现 3 个缺陷（defaultRole DI、179349 重放作用域、revisions
  分页 / UUID 校验 50000）并修复，原 `it.fails` 转正；测试扩面覆盖 12 个新增 / 扩展规格（含真实子进程 server-e2e）。
  集成生成物 openapi / api-types / auth manifest 已由最终验证批次刷新并双跑一致（已随 26 个本地提交提交，未 push；见 §9）。
- **残余 / 未验证（历史口径，后续已由 §9 收口）**：多实例跨进程缓存失效原按 AU-18 延后；30 天观察未执行、生产看板 / 告警外部接线未建；旧库遗留
  `app_setting` 行物理清理可选；miniapp iOS / Android 真机、真机 mobile CAP / OPAQUE 未验证；原「未做 NSIS 安装 /
  浏览器 / 人工三端闭环」已由 2026-12-16 三端手工证据覆盖（见 §9 与三端手册 §8，真机 / LNA / SmartScreen 仍待）；定向分批 integration 与三端最终验证见 §9（`prepush` / push 未执行）。
  详见 [决策 O-13](../../../plans/auth-module-audit-2026-12-15-decisions.md#o-13) 与
  [夜间任务留痕](../../../plans/overnight-worklog.md)。

## 9. 2026-12-17 最终收口追记（非原快照）

> 以下为 2026-12-16/17 最终收口波次的复核结论，不追改 §0–§8 的历史快照正文。逐条证据见
> [遗留台账](../../../plans/auth-module-audit-2026-12-15-ledger.md) §1–§2 与
> [最终收口计划](../../../plans/auth-permission-audit-final-closure-plan.md)。

- **工程台账全部关闭**：`AU-01..AU-33` 均无开放工程行；AU-11 全量处置表覆盖 `W` / `R1` / `N12` / `R2` / `TS`
  （含已实现 / 已关闭 / 已取代 / 正式 won't-do 与依据），不再是「本轮未声称关闭」的悬挂状态。
- **收口实现**：AU-01..04 架构收敛（事务 after-commit helper / 统一 OAuth / EffectiveRoleLoader+memo /
  场景夹具拆分）；AU-09 TOTP 永不重显 + 备用码再生成 + 时间步防重放；AU-19 app 旧账号隔离维度 账号互联 / app MFA /
  资料扩展（不自动合并、keep-one 含 OAuth、策略驱动 MFA）；AU-18 多实例工程前置（CAP Redis / 跨实例失效 /
  GETDEL / 实例身份 / 心跳 / nginx / 监控）；AU-17 桌面 D4b loopback 渐进增强 / 诊断 / 兜底页修复；
  AU-23 测试命名与 `test:security` 收口时 39 specs / 321 tests（复审修复后 92 specs / 805 tests，见 §10）；
  AU-25 fresh 启动告警与 fresh-seed 投影修复；AU-30 观察 CLI / 指标 / 监控基线。
- **复核结论**：未发现新的未处理 P0/P1；新增安全语义（TOTP 防重放、账号绑定不自动合并、MFA 策略驱动、
  fail-closed 投影）均有单测 / 真实 API / 双实例集成证据；Policy Center Catalog 筛选陈旧发现已由
  `PolicyCatalogGroups` render-key 组件 + jsdom 回归测试修复；fresh-seed 通道全关 / `JSON.parse(undefined)`
  回归已由 `policy-center-fresh-defaults` / `fresh-startup-preheat` 覆盖。
- **已执行的三端与自动化最终验证（2026-12-17；修复波次前基线）**：最终门禁（定向分批）读数见
  [最终收口计划 §4](../../../plans/auth-permission-audit-final-closure-plan.md)：server unit / architecture
  339 文件 / 3340 passed / 1 skipped，contract 153，admin 328，miniapp 530，desktop 198 + loopback 4，
  mobile-app 207，tooling scripts 1256 passed / 4 skipped、release 249；真实 PG/Redis Batch A 21/199、
  Batch B 22/194、role API 1/8、server-e2e 5/46（3 skipped）、`test:security` 39/321；全部隔离 run DB0
  913 → 913、无 FLUSH；根 types 25/25、lint 25/25 0 errors、format 3931 files、boundaries 25 packages；
  OpenAPI / api-types / auth manifest 双跑一致（328 schemas、`handlers=258` / `controllers=58`）。三端最终闭环：
  Web fresh DB（Policy Center 筛选修复 1/1 / reset 43、备用码重生成 no-store + 10 码 + 遮罩 + 旧码语义
  10/10、age 23→31→23、signout 20000 与撤销、28 截图、pageErrors 0）；Desktop 最新 NSIS 0.2.8 安装到
  `D:\walnut-verify\installed-final`（loopback 47822、诊断页、登录 / MFA / Policy Center 1/1 / 备用码 UI /
  signout、12 截图）；Miniapp 隔离夹具 + 最新构建 1.67 MB + 真后端 e2e 1/1（41.46s、0 console errors）+
  9 截图 + 530 单测（MFA trusted-switch 边界如实记录、未伪造）。证据在 gitignored
  `verification-artifacts/2026-12-17-auth-closure/`（三端 `final-evidence.md` + README 索引 +
  `round1/20261216-evidence/` 历史证据），逐项见
  [真机与真实运行时验证](../../../testing/real-device.md)。**未执行**：真机 / OS 深链 /
  Chromium LNA 权限弹窗 / SmartScreen / 微信真机、多副本部署拓扑与 staging 演练、30 天生产观察、旧身份行 /
  旧配置清理、`prepush` / push（本地 commit 已完成 26 个，未 push）。这些属外部发布运维 / 人工门禁，不以自动化结果冒充。
  三端手工证据为修复波次前基线；修复后由完整自动化 + desktop loopback Playwright 复核（见 §10），未重拍手工三端。
- **文档 / ADR / 调研**：新增 ADR 0047（多实例工程边界）、0048（TOTP 与 app 旧账号隔离维度）、0049（桌面 loopback）；
  ADR 0040/0042/0043–0046 追记；新增收口决策调研、最终收口计划并登记 sidebar / index；文档门禁结果见
  [夜间任务留痕](../../../plans/overnight-worklog.md) 2026-12-17 节。

## 10. 2026-12-17 独立多轮复审与修复波次追记（非原快照）

> 独立多轮复审（Round 1 五路并行 reviewer + 独立对抗探针；Round 2 复审 / 对抗复跑）发现 P1 / P2
> （无 P0）与残余问题；全部在本地工作区修复波次修复（未提交，未 push），修复后全量自动化最终门禁通过。
> 逐项证据见 [最终收口计划 §7](../../../plans/auth-permission-audit-final-closure-plan.md)、
> [决策 O-27](../../../plans/auth-module-audit-2026-12-15-decisions.md) 与
> [夜间任务留痕](../../../plans/overnight-worklog.md) 2026-12-17 节。

- **复审结论**：Round 1 发现 P1 / P2（无 P0）；Round 2 发现残余（FunctionalGuard 完整形状 fail-closed、
  Redis 有界连接 / 退出、TOTP 绑定并发唯一索引 / 迁移等）；全部修复后自动化门禁全绿。无已确认未处理 P0。
- **关键修复**：
  - **缓存 / 投影 fail-closed**：`APP:SETTING` getters 形状校验 + failClosed 默认；extract / 单键投影共享
    Redis 锁；投影失败本地 fail-closed overlay / 广播 / 有界重试；Lua merge 保留 TTL；`FunctionalGuard`
    校验迁移安全键完整 auth 对象 schema（部分对象 `{"authEnable":1}` → 50301；通用前端键仍缺省放行）；
    fresh-seed 默认值仍来自 Policy Center 投影。
  - **Policy Center**：mode 读失败 → `readFailed` / preview 基线；部分对象调参默认补齐、安全门控缺失
    failClosed；simulate 非数组 / 嵌套非法输入 → 40099；179363 回填非法旧值持久化 `failClosedValue`、
    合法迁移、已有行优先、幂等、DOWN no-op；WeChat capability fallback `newUserSignup=0`。
  - **身份 / 登出**：identity check / send-code 复用 OTP `sendEnable` / 滥用 / 日预算 / visitor / 限流；
    `/check` 统一接受（无存在性 oracle、被抑制目标不发码、中性文案 + 计时缓解）；keep-one advisory lock
    覆盖 update / status / unbind / unbindOAuth；`gender: null` → 40000；signout 原生 CAP / Origin 需核实
    RT 行 + 设备 + 非 cookie 通道（伪造 `x-client-type` 被拒）。
  - **TOTP / 备用码**：bind 时间步 claim 防重放；备用码不授予 trusted device（`MfaVerified` WebAuthn 恢复
    trusted / 备用码清除禁用）；bind 串行 + 迁移 179364 去重 / 部分唯一索引 `uq_user_mfa_totp_device`；
    并发不同 ticket 单胜者；备用码重生成 no-store / 审计 / 旧码失效。
  - **基础设施**：Redis 有界 connect / quit / destroy；事件总线竞态守卫 / 重连 handler 保留；运行期
    tunable 热重应用；CAP file 共享卷不保证多副本安全 / TTL 校验 / Redis 超时语义；OPAQUE `takeStrict`
    Redis 错误 → 50002；IP 黑名单锁 / RMW / 去重 / 缓存；会话维护迁移 179362 pending 标记 + 游标收敛
    （>1000 行）；worker 心跳指标 + 逐 series Missing/Stale 告警；cleanup 指标标签 `cleanup_job`；
    nginx `/w/v1` SSE；角色 memo bypass / 失效；after-commit 嵌套组合；监控表达式测试。
  - **客户端**：admin socket `auth` payload + 服务端 `handshake.auth` 回落 / 安全校验；`MfaVerified`
    WebAuthn trusted 恢复 / 备用码清理禁用；desktop 剪贴板仅真实 loopback origin、内部 deep-link bridge、
    诊断本地化、确定性探测 / 配置隔离；miniapp Wot event normalizer（MFA / password / profile / login）、
    setup-required 会话撤销 / 清态 / 停留登录、profile 加载失败 / dirty / reload 守卫、legal
    `requiresAuth:false` 守卫、keepalive 注释如实；mobile MFA 5 路径 `x-refresh-token`、40102 MFA→登录、
    secure storage flush await / 持久化验证、新增 `/profile` 路由 / 视图 / API + 测试；admin identity-check
    中性文案。
  - **测试 / 迁移**：`test:security` 扩面 **39 → 92 specs（805 tests）**；`auth-security-suite.drift.spec.ts`
    覆盖 integration specs；命名守卫修复 roots / `int-spec` 且 allowlist 归零；多实例测试 scoped Redis
    client kill + 非 DB0 fail-fast；新增迁移 `179362` SessionMaintenanceRetry、`179363`
    PolicyCenterBackfill、`179364` TotpBindUnique 及 PG 集成 / 迁移测试。
- **修复后最终读数（当前树快照）**：server unit / architecture **348 文件通过 / 1 skipped，3477 tests passed /
  1 skipped**；contract 153；admin **42 / 376**；miniapp **54 / 542** + runtime **7 / 25**；mobile **28 / 237**；
  desktop **15 / 209** + `test:loopback` **9**；tooling scripts **1259 passed / 4 skipped**；root types **25/25**、
  root test **30/30**、lint **25/25（0 errors）**；format / boundaries / madge / syncpack / lockfile / workflows /
  secrets / seed / docs 全绿；`test:security` **92 files / 805 tests passed**（DB0 unchanged、无 FLUSH）；定向
  `app-settings-merge` / `redis-lifecycle` / `policy-center.pg` **3 / 7**；变更规格
  `policy-center-app-setting` / `external-oauth` / `guard-matrix` **3 / 73**；server-e2e default/new
  **9 passed / 4 skipped**、**66 passed / 36 skipped**；迁移 179362 / 179363 / 179364 测试通过；OpenAPI
  hash `4ef923f6…` 未变、api-types schema hash `d779393a…` 未变、auth manifest `sourceDigest=sha256:76c50924…`、
  `handlers=258` / `controllers=58` / `missing=0` / `allZero=true`。修复前基线（339/3340、39/321 等）仅作历史对比。
- **证据与外部边界**：三端手工证据（`verification-artifacts/2026-12-17-auth-closure/`）为修复波次前基线，
  README 已如实标注；修复后以完整自动化门禁 + desktop loopback Playwright 复核，未重拍手工三端；外部发布门禁
  （真机 / OS / LNA / SmartScreen / 微信真机、多副本部署 / staging、30 天观察、旧行 / 旧配置清理、prepush /
  push）未执行。
