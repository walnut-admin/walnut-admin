# Auth 权限模块审计遗留台账（2026-12-15）

> **状态：工程台账已收口（2026-12-17；复审修复波次已在本地工作区完成、未提交）** · 分支 `feat/auth-module-audit`（本地已提交 26 个 commit，`eb8ee611..b34d55f5`，未 push）· 同步时间 2026-12-17。
> 本轮 `AU-01..AU-33` 全部为**已关闭**（工程实现 / 已关闭 / 已被取代 / 正式 won't-do 四类之一）；不再保留
> 开放工程行。**外部发布运维 / 人工门禁**（30 天生产观察、多副本拓扑与 staging 演练、真机 / OS 深链 /
> Chromium LNA 权限弹窗 / SmartScreen / 微信真机等）单列在 §4，状态是「工程已关闭；发布前必须按清单人工
> 执行并留证」，**未声称已执行**。
> **定位**：本轮剩余 / 登记 / 决策项的唯一台账；逐条实现证据见
> [实施报告](../reports/auth-module-audit-2026-12-15-implementation.md)，难逆 / 产品 / 安全姿态决策见
> [决策记录](./auth-module-audit-2026-12-15-decisions.md)，独立评审见
> [评审快照](../review/backend/auth-module-audit-2026-12-15.md)，收口总览见
> [最终收口计划](./auth-permission-audit-final-closure-plan.md)，相关行业对照见
> [Auth 收口决策调研（2026-12-17）](../industry-research/auth-closure-decisions-research-2026-12-17.md)。
> **口径**：本轮新增登记使用 `AU-01..`；既有 `W-xx` / `R1-xx` / `N12-xx` / `R2-xx` / `TS-xx` 保留原引用，
> 不重复造 ID；完整处置见 §2。状态取值：`已关闭`（含已实现 / 已关闭 / 已取代 / 正式 won't-do，原因在证据列
> 标明）。新增 `TODO` / `FIXME` 必须带本台账 ID 或 issue 指针。

## 1. 本轮遗留处置（`AU-01..AU-33`）

| ID    | 来源                        | 级别 | 状态   | 决策 / 证据（含关闭原因）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | owner                        |
| ----- | --------------------------- | ---- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| AU-01 | Review · REV-ARCH-03        | P2   | 已关闭 | **已实现**：`db.hook.ts` 统一 `withAfterCommitHooks` / `executeAfterCommitHooks`（提交成功后按序执行、单钩子失败只记日志不阻断、回滚丢弃；钩子内 `runAfterCommit` 内联不双跑）；`tx.runner.ts` / `withWalnutRlsTransaction` 增加 opt-in `afterCommitHooks`（commit + release 成功后才执行）；OAuth / Google / OTP 写路径迁移；测试 `libs/db/src/__tests__/{db.hook,tx.runner}.spec.ts`、`apps/api/test/integration/tx/tx.pool-pollution.int-spec.ts`。决策 O-14。                                                                                                                                                                                                                                                                                                                  | Auth 后端 owner              |
| AU-02 | Review · REV-ARCH-04        | P2   | 已关闭 | **已实现**：统一 `OAuthLoginService` / `OAuthLoginModule`，GitHub / Gitee / Google 收敛为薄 facade；同邮箱复用策略按 provider spec（Google 复用已验证身份，GitHub / Gitee 拒绝占用）、事务内解析建号绑定签发、失败 PG 回滚 + Redis 会话补偿、欢迎信只在提交后投递；测试 `oauth/__tests__/oauth-login.service.spec.ts`、`google/__tests__/google.service.spec.ts`、`oauth-log-privacy.spec.ts`。决策 O-14。                                                                                                                                                                                                                                                                                                                                                                         | Auth / OAuth owner           |
| AU-03 | Review · REV-ARCH-07        | P2   | 已关闭 | **已实现**：`EffectiveRoleLoaderService` 统一加载 user / junction / roles / realm 过滤 / effectiveRoleMode；`ALSRequestService` 请求级 memo（按 `(userId, realm, em)` 单飞，失败不缓存，请求结束失效）；`RbacAuthorizationProvider` / `DataScopeService` / `SysRoleSharedService` 复用；操作者有效角色与目标绑定角色（`COMBINE` override）同源分离；测试 `effective-role-loader.service.spec.ts`、`effective-role-loader.drift.spec.ts`。决策 O-14。                                                                                                                                                                                                                                                                                                                               | 授权 owner                   |
| AU-04 | Review · REV-ARCH-15        | P2   | 已关闭 | **已实现**：原真实场景 seed 夹具拆为 `auth-scenario-{accounts,db,fixtures,native-login,policies,settings,seed}` 7 个 helper + `auth-scenario-fixtures.ts` 桶导出（原 import 路径兼容）；测试 `auth-scenario-fixtures.spec.ts`；真实场景 `auth-permission-real-scenario.server-e2e.spec.ts` 23/23。决策 O-14。                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | server-e2e owner             |
| AU-05 | 审计                        | P2   | 已关闭 | 原生 CAP / Lock 的 deviceId 统一走 `resolveGuardDeviceId` / helper（浏览器只认签名 cookie，原生端按 AT `ct` 回落 `x-device-id`）；补充 `device-id` / CAP / Lock 单测；见 ADR 0044 与 Round 2 提交 `5bb3cba5`。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | 客户端 + 安全 owner          |
| AU-06 | 审计 · BE-14                | P2   | 已关闭 | 动态 / 全局限流改用共享 Redis：`RedisThrottlerStorage` 原子 Lua + `ThrottlerConfigService`；测试 `throttle.storage.int-spec.ts` 与单测（Round 2 提交 `53fbd8c5`）。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Auth / throttle owner        |
| AU-07 | 审计                        | P2   | 已关闭 | 会话列表 DTO 补 `deviceName` / `lastActiveAt`（批量读无 N+1，`session-management.dto.ts` / `session-management.service.ts`），admin 会话 UI `views/me/tabs/security/tab3/` 同步展示。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Auth/session + contract      |
| AU-08 | 审计                        | P2   | 已关闭 | WebAuthn 凭证列表与单把解绑端点（`GET /system/user/mfa/webauthn/list`、`DELETE /system/user/mfa/webauthn/unbind/:id`）、DTO / 审计 / admin MFA UI 多凭据管理；证据 `webauthn.controller.ts`、`webauthn.service.ts`、`webauthn.manage.spec.ts`、`views/me/tabs/security/tab2/`。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Auth MFA owner               |
| AU-09 | 审计                        | P3   | 已关闭 | **已实现（决策 O-15 / ADR 0048）**：旧 TOTP secret / 二维码永不重显（已绑定再 generate 返回 40001）；备用码重生成端点 `POST /system/user/mfa/totp/backup-codes/regenerate` 要求 `MFA_ENROLL` 再认证 ticket + 现有因子证明（TOTP / 未用备用码）+ 4/60s 动态限流 + 事务整组原子替换旧码 + `Cache-Control: no-store` + 审计 `MFA_BACKUP_CODES_REGENERATE`；TOTP 时间步防重放（Redis 原子单调 CAS、±30s、TTL 180s、Redis 故障 50302 fail-closed）；admin 再认证弹窗 / 一次性展示 / 丢失设备换绑指引；测试 `user-mfa-backup-codes.api-spec.ts`、`totp.service.replay-regenerate.spec.ts`、`mfa-actions.test.ts`、`backup-codes-view.test.ts`。                                                                                                                                          | Auth MFA / admin UI owner    |
| AU-10 | 清理                        | P3   | 已关闭 | `contract/src/token.ts` 注释已按 K6 口径修正（realm claim 不一致 40121，`AUTH_CLIENT_ENFORCE` 已删除）；提交 `5e21fd4a`。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | contract owner               |
| AU-11 | 既有遗留                    | P2   | 已关闭 | **逐项处置完成**：见 §2 全量 disposition 表（实现 / 已关闭 / 已取代 / 正式 won't-do，均带判据或发布门禁指针）；无开放工程行。决策 O-22。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | 所有者 / 各 owner            |
| AU-12 | 审计 · CL-12 / W-23         | P1   | 已关闭 | 小程序端侧存储加密：`storage-crypto` 透明 AES-256-GCM + 独立密钥文件 + 同步随机数池；AT/RT/signKey 密文存储、sessionKey 仅内存、fail-closed；残余风险（同沙箱可同时读密钥与密文，非 OS Keystore）已文档化；证据 `apps/miniapp/src/utils/storage-crypto.ts`、`auth-token.ts` 及单测（Round 2 提交 `4770ca32`）。                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | miniapp owner                |
| AU-13 | 审计 · CL-13                | P2   | 已关闭 | **已实现（决策 O-15）**：小程序 MFA 页「信任此设备（默认 30 天）」开关默认关、仅主因子 TOTP 可开启、备用码恢复强制 `trusted=false`；协议 URL 走构建期 `VITE_MINIAPP_USER_AGREEMENT_URL` / `VITE_MINIAPP_PRIVACY_POLICY_URL`（仅 https、留空文字兜底、`pages/legal` 仅认 `kind` 枚举）；同批 W-04 keepalive 失效 abort / 代数丢弃迟到响应、40112/40113 迟到不重放、设备登记单飞、HMAC 64 字节边界 / 坏 JSON 测试；测试 `pages/mfa/mfa-controller.test.ts`、`pages/login/otp-login.test.ts`、`composables/use-keep-alive.test.ts`、`api/device.test.ts`、`http/axios-client.test.ts`；miniapp 端最终验证 **54 文件 / 542 用例 + runtime 7 文件 / 25 用例**（复审修复后快照；修复前基线 530）/ build 主包 1.67 MB（2026-12-17 手工证据，含 `pages/legal` 与资料年龄），真机按 AU-22。 | miniapp owner                |
| AU-14 | 审计 · CL-09                | P2   | 已关闭 | 桌面 QR 深链 `qr/confirm#t=` 原始 ticket 仅经内存槽交 admin renderer（不进 URL / storage / 日志），深链去重、bootstrap 前排队、登录后接续确认页、默认拒绝与终态用后即焚；证据 `desktop/src/main/deeplink.ts`、`index.ts`、`apps/admin/src/utils/desktop/qr-deep-link.ts`、`views/qr/Confirm.vue` 及测试（Round 2 `6d9525b7` / `65936b1d`）。                                                                                                                                                                                                                                                                                                                                                                                                                                       | desktop owner                |
| AU-15 | 审计 · CL-10                | P2   | 已关闭 | mobile-app 接入统一 OPAQUE 与标准 CAP，并延续 app MFA / 身份自助端点（mobile allowlist）；证据 `apps/mobile-app/src/http/clientType.ts`、`views/login/login-flow.ts` 及测试；真机按 AU-22。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | mobile-app owner             |
| AU-16 | 既有计划 · Q-App            | P1   | 已关闭 | 中立 QR 票 + 严格同域确认已落地；miniapp / mobile-app app 会话可确认 app 域票；原 Q-App 不另建独立 app 站点，按所有者决策由 admin-web 双 realm 承载（决策 O-01 / 旧 O-07）；证据 `qr-login.api-spec.ts`、`miniapp/pages/scan`、ADR 0043。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | QR 计划 owner                |
| AU-17 | 既有计划 · D4b              | P2   | 已关闭 | **已实现（决策 O-18 / ADR 0049）**：契约 loopback 状态快照（per-port 尝试 / outcome / degraded / disabled / unavailable）、主进程 + preload 只读 IPC（发送方 origin 校验）、兜底页修复（`persist:desktop` 分区协议注册、`originOf` 自定义协议归一）、admin `/desktop/diagnostics` 页面、D4b 登录探测（LNA 查询 / 固定端口 hello / 202 通知 / 60s 无确认 / 深链降级）；测试 `desktop/test/loopback/status.spec.ts`（`test:loopback` 4/4）、`loopback-status.test.ts`、`security.test.ts`、`status-view.test.ts`、admin `loopback-probe.test.ts` / `desktop-diagnostics.test.ts` / `device-login-flow.test.ts`；真实 Chromium / Windows LNA 权限弹窗为 AU-22 人工发布门禁。                                                                                                          | desktop 计划 owner           |
| AU-18 | 既有计划 · R3-B3/B4         | P1   | 已关闭 | **已实现工程前置（决策 O-17 / ADR 0047）**：CAP `AUTH_CAP_TOKEN_STORE=file\|redis` 适配器（前缀 / TTL / 2s 超时 / GETDEL 一次性 / fail-closed）；`app.setting.changed` + `auth.policy.changed` 跨实例失效 / 重连清空 / 60s memo TTL；Policy Center 2s 缓存与 client-policy 失效；OPAQUE state GETDEL；`[Instance]` 摘要 + 日志 `instanceId`/`role`；worker Redis 心跳（15s/45s）；admin socket `transports:['websocket']`；nginx upstreams / SSE / 安全头 + compose 注释；`walnut_auth_sessions_active` scrape 时 PG 聚合 + `deploy/monitoring/`；双实例真实 PG/Redis 15 测试 + metrics 6（2026-12-17 最终验证）。**外部发布门禁**：多副本拓扑 / LB / nginx `real_ip` / socket adapter 产品决策 / staging 演练 / 30 天生产观察见多实例就绪清单与 §4。                              | R3 owner                     |
| AU-19 | 既有计划 · B5               | P2   | 已关闭 | **已实现（决策 O-16 / ADR 0048）**：app realm 双域身份绑定 / 解绑（canonical、advisory lock、冲突 40000、不自动合并、keep-one 含启用 OAuth、authzVersion bump / 40120 刷新自愈、OAuth 列表脱敏 / 敏感解绑 / 审计无 PII、visitor deny）；app MFA（AT `mfaSetupRequired`、控制器双域、敏感操作原生设备解析、AppSelfService TOTP / WebAuthn 卡片、miniapp/mobile 路由按 payload、mobile allowlist、`SysUserMfaTotpStatusGuard` 保留 admin 权限路径 / visitor deny）；资料 `age` / 昵称 / 简介 / 头像校验 + UI；真实 API 13 场景 `app-realm-account-mfa.api-spec.ts`、`totp-status.guard.spec.ts` 等。                                                                                                                                                                                 | app realm 计划 owner         |
| AU-20 | 既有计划 · Q4/Q5            | P3   | 已关闭 | **正式 won't-do（决策 O-19）**：Q4 SSE 为非关键路径，轮询已够用且事件总线已就绪，未来有体验需求时另立项；Q5 抗截图 / 抗翻拍只能提高成本而非安全边界，且损害可访问性 / 兼容性，当前无真实劫持证据；理由与触发条件保留在 QR 计划 / 决策记录。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | QR 计划 owner                |
| AU-21 | 收口                        | P2   | 已关闭 | `auth:manifest` 已重生成并随 `17e6a145` 提交（`handlers=243` / `controllers=55` / `missing=0`，generatedAt `2026-12-15T19:55:49.208Z`）；后续 controller/DTO 增量已由最终验证批次刷新（见 AU-33，最新 `handlers=258` / `controllers=58`，已随 26 个本地提交提交，未 push）。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | 集成 / 收口 owner            |
| AU-22 | 验收                        | P2   | 已关闭 | **工程关闭；外部人工发布门禁未执行**：真实设备 / OS 级证据无法夜间自动证明；清单真源 [移动端真机验收清单](./mobile-app-real-device-acceptance-checklist.md)（含 LNA / SmartScreen / OS 深链 / 微信真机 / Keystore 条目）、[三端闭环手册](../monorepo/three-end-closed-loop-verification.md) 与 [最终收口计划](./auth-permission-audit-final-closure-plan.md)；2026-12-17 已实际完成 Web / Desktop 最新 0.2.8 安装（`D:\walnut-verify\installed-final`，loopback 47822）/ Miniapp DevTools 最终闭环（证据在 gitignored `verification-artifacts/2026-12-17-auth-closure/`），但**不替代真机 / LNA 弹窗 / SmartScreen / 微信真机**；发布前按 §4 执行留证。                                                                                                                            | release / QA + 所有者        |
| AU-23 | 审计 · TS-02 / 05..07       | P2   | 已关闭 | **已实现 / 观察关闭（决策 O-22 / O-25 / O-27）**：106 个测试标题移除批次编号 + `auth-test-naming.drift.spec.ts`（扫描认证测试标题，allowlist 只减不增；复审修复后修复 roots / `int-spec` 并强制 allowlist 归零）；`test:security` 复审修复后扩面至 **92 specs / 805 tests** 通过；TS-02/05/06/07 的原始来源明细在现有留痕中不可追溯，按**仅观察项**登记并在本轮测试面扩面与命名 / 门禁收口后关闭（不作为未修工程缺陷）。                                                                                                                                                                                                                                                                                                                                                           | 测试 owner                   |
| AU-24 | 文档                        | P2   | 已关闭 | **已完成**：本轮文档全量对账（决策 / 实施 / 台账 / 评审 / 工作日志 / roadmap / 各专项计划 / ADR 0047–0049 / 调研 / 三端手册 / 索引与 sidebar）；文档门禁最终通过（389 篇活文档 / 49 篇 ADR / build docs / oxfmt，见 [夜间任务留痕](./overnight-worklog.md) 2026-12-17 节与 §6）；最终统一证据已落盘于 gitignored `verification-artifacts/2026-12-17-auth-closure/`（README 索引 + 三端 `final-evidence.md` + `round1/` 历史证据）。                                                                                                                                                                                                                                                                                                                                                | docs owner                   |
| AU-25 | 真实环境 · 启动日志         | P3   | 已关闭 | **已实现（决策 O-24）**：启动诊断在 bootstrap 预热后输出；冷缓存缺失改为跳过日志 / 受控 fallback 默认，不再打 `cache value missing` / `JSON.parse(undefined)`；畸形存储值仍 warn；fresh-seed Policy Center 默认值完整投影（16 迁移键，readFailed 保留 `failClosedValue`）；测试 `fresh-startup-logs.server-e2e.spec.ts`、`fresh-startup-preheat.api-spec.ts`、`policy-center-fresh-defaults.api-spec.ts`、`setting.repo.service.spec.ts`。                                                                                                                                                                                                                                                                                                                                         | cache / config owner         |
| AU-26 | 所有者决策 · 2026-12-16     | P1   | 已关闭 | 统一 OPAQUE 登录 / canonical userName / `opaque-v1` 硬切不读、旧 app-password 模块 / 路由 / 设置与 `@node-rs/argon2` 移除、`GET /auth/opaque/user/status`、口令强度 k-anonymity API、`@walnut/client` 共享原语；miniapp 经 WXWebAssembly 全量接入 OPAQUE / CAP；证据见 realm 计划 §12、ADR 0043 / 0044。旧行宽限期清理属运维动作，见 §4。                                                                                                                                                                                                                                                                                                                                                                                                                                          | Auth 后端 + 客户端 owner     |
| AU-27 | 所有者决策 · 2026-12-16     | P1   | 已关闭 | contract 强类型声明 + 纯 resolver、`assertLoginEntryAllowed`、`allowed_login_channels` / `require_mfa_setup`、`GET /auth/capabilities`、app-only 自助注册、admin-web / admin-desktop 双域、AppSelfService、双域偏好 PATCH、中立 QR + 同域确认 + 实际 realm 审计；Policy Center v1 见 AU-29 / AU-31。证据见 ADR 0043 / 0048 与 realm 计划 §12。                                                                                                                                                                                                                                                                                                                                                                                                                                     | Auth 后端 + contract + admin |
| AU-28 | 所有者决策 · 2026-12-16     | P1   | 已关闭 | 四端标准 CAP（desktop / mobile `cap-js`，miniapp `cap-wx` WXWebAssembly 全量上线），`X-Cap-Token` header 回落，CAP 等价例外 / 2027 门禁 / env / overrides 移除、例外登记表为空；miniapp DevTools 闭环通过；iOS / Android 真机按 AU-22。证据见 ADR 0044、`miniapp-cap-advanced.api-spec.ts`、`opaque-boundary.api-spec.ts`。                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Auth 后端 + 客户端 + 安全    |
| AU-29 | 所有者决策 · 2026-12-16     | P2   | 已关闭 | Policy Center v1 后端 + Admin UI 已交付：三表 179361、四类边界、不变量只读、revision append-only + CAS + 审计 + rollback、admin API / 权限 / 菜单 / locale seed、16 键 `app_setting` 迁移、HKDF 代码不变量、通用 setting 禁写 + 缓存投影；`/system/policy-center` 五 tab / FamilyEditor / CodeMirrorMerge diff / 回滚 / 模式 / 例外 / simulate；fresh-seed 默认值 / failClosed 投影修复与 Catalog render-key 修复（决策 O-23）。                                                                                                                                                                                                                                                                                                                                                   | Auth 后端 / Policy Center    |
| AU-30 | 所有者决策 · 2026-12-16     | P2   | 已关闭 | **工程关闭；外部 30 天观察未执行（决策 O-21）**：`walnut_auth_mfa_verify_total` 接线；scrape 时 PG 聚合 `walnut_auth_sessions_active`（多副本取 `max by (job)`）；只读观察 CLI `auth:observation:report`（不写库 / 不自动晋升）；`deploy/monitoring/` Prometheus 抓取 / 告警规则 / Grafana 看板 JSON；`evaluateObservationWindow` / `PolicyCenterObservationService` 只读评估 + simulate observation；Runbook §5.5 记录 30 天观察 / 阈值 / 回滚。**30 天墙钟生产观察与生产 Prometheus 实际接线属于外部发布运维门禁**（§4），未声称已上线执行。                                                                                                                                                                                                                                     | Auth 后端 + 值班 owner       |
| AU-31 | 新波次 · Policy Center 后续 | P2   | 已关闭 | 运行期语义 / 消费接线 / legacy 清理已交付；**残余多实例跨进程缓存失效已随 AU-18（ADR 0047）闭环**；旧库遗留 `app_setting` 行物理清理为可选运维动作；OpenAPI / api-types / auth manifest 已由最终验证批次刷新并双跑一致（AU-33，已随 26 个本地提交提交，未 push）；外部 PDP 按 ADR 0045 触发条件后置。                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Policy Center owner          |
| AU-32 | 新波次 · env 治理           | P2   | 已关闭 | Phase 0–2 已交付（单一 `env-registry` 分类 / 生命周期 / 模板对账 / retired 账本、禁止 allowlist 外裸读 `process.env`、旧开关 / `AUTH_CLIENT_*` / TTL / reuse grace / device trust env 移除、cleanup / event-bus 过渡 env 退役、实例身份派生与启动摘要）；Phase 3 可选模板密钥由密钥所有者 / 部署运维处理（非工程台账）。见 ADR 0046 与 env 治理计划。                                                                                                                                                                                                                                                                                                                                                                                                                              | Auth 后端 / 部署 owner       |
| AU-33 | 新波次 · 集成生成物         | P1   | 已关闭 | 最终验证批次已刷新并双跑一致：OpenAPI 导出 328 schemas（sha256 `4ef923f6…` **未变**）、api-types schema（`d779393a…` **未变**）、auth manifest（`handlers=258` / `controllers=58` / `missing=0` / `allZero=true` / `sourceDigest=sha256:76c50924…`；复审修复后快照，修复前基线 `7502bab5…`）；生成物已随 26 个本地提交 `eb8ee611..b34d55f5` 提交，**未 push**；复审修复只改代码 / 测试 / 迁移，未改生成物 hash；本台账不手改生成物。                                                                                                                                                                                                                                                                                                                                               | 集成 / 收口 owner            |

## 2. AU-11 全量处置表（既有 `W` / `R1` / `N12` / `R2` / `TS`）

> 口径：**已实现** = 本轮 / 后续代码与测试落地；**已关闭** = 原条目已修 / 已随合并复核关闭；
> **已取代** = 原方案或问题被后续架构 / 决策取代；**won't-do** = 正式不实施（保留判据 / 触发条件）。
> 该表关闭 AU-11 全部工程条目；与外部人工 / 运维相关的残留统一落到 §4。

### 2.1 `W-xx`（2026-12-10/11/12 小程序 / 架构 / 审计 / 自查）

| ID   | 处置类型 | 关闭依据（决策 / 证据 / 原因）                                                                                                                                                                                                                              |
| ---- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| W-01 | 已实现   | 小程序页面级访问守卫（隐藏 tab / 隐藏菜单页拒绝并回落），`apps/miniapp/src/navigation/page-access.ts` 与单测（CL-07）                                                                                                                                       |
| W-02 | 已实现   | 接真实 `GET /auth/permissions`（未登录 / 失败 / 畸形回落 registry），fixture 仅作投影形状测试（CL-07）                                                                                                                                                      |
| W-03 | 已关闭   | 真实后端 DevTools e2e 1/1 与三端验证已跑通；开发期用 `VITE_MINIAPP_API_BASE_URL` 构建，不再依赖 production 占位域名                                                                                                                                         |
| W-04 | 已实现   | `useKeepAliveData.invalidate()` 推进请求代数并 abort 在途 fetch，迟到结果丢弃（AU-13）                                                                                                                                                                      |
| W-05 | won't-do | `isAuthFailureForCurrentSession` 在「当前无 AT」时多触发一次刷新属无功能危害的既有行为；会话失效主路径由 `hasActiveSessionForReplay` / `endAuthSession` 守卫，不单独改以保持错误分流简单（可观测性与测试已覆盖）                                            |
| W-06 | 已实现   | `page-access.ts` 回落候选逐个复核，避免 `TAB_FALLBACK` 极端场景落到隐藏 tab；`page-access.test.ts` / `menu-projection.test.ts`                                                                                                                              |
| W-07 | won't-do | 远端 i18n 形状校验共享谓词已有单测；再补一套独立集成测试 ROI 低且依赖真实语言包形态，保留现有共享谓词 + runtime 测试，不单独新增（未发现生产缺陷）                                                                                                          |
| W-10 | 已实现   | `AUTH:MFA:VERIFIED` 键含 `sid`（设备级仅兼容读，非鉴权判据）；socket 撤销经事件总线 + reconcile 主动断开（`mfa.cache.ts`、`session.service.ts`、R3-B1）                                                                                                     |
| W-11 | 已实现   | 小程序识别 40120 并 refresh 重放；TOTP 时间步防重放 Redis CAS（AU-09）；`trusted` 写腿事务透传 `em`（`refresh-entry` / `mfa.post.service.ts`）；迟到 40112/40113 不重放（AU-13）                                                                            |
| W-12 | 已关闭   | 集成测试隔离租约 / 延迟 teardown 修复已在阶段 C 及后续 `test:integration` 收口中落地；豁免表与批量操作约束由后续 drift / 集成收口覆盖                                                                                                                       |
| W-13 | 已实现   | 全局 Guard 按 `clientType` 读取 Device / Sign / CAP / MFA 档位（`AuthPolicyService` + 策略解析）；socket 长连接随撤销主动断开（R3-B1）                                                                                                                      |
| W-14 | 已实现   | 微信 / 手机号登录：微信高级生态取消、基础 openid 默认关闭，app realm OTP / 统一 OPAQUE 与默认 `app-user` 角色落地；Google FedCM 已实现（`auth-policy` / `user.shared.service.ts` / `google` 模块）                                                          |
| W-15 | 已实现   | 角色 / 用户 DTO 回显 realm；`sys_log_operate` 补 clientType / realm 审计；DataScope 按 realm 过滤角色；MFA 轮换入口支持 header RT（`role.dto.ts`、`data-scope.service.ts`、`AuthRefreshEntryGuard` / cookie helper）                                        |
| W-16 | 已取代   | 测试隔离改为每轮独立 PG 库 + Redis 逻辑库 / 前缀（`test:integration` 收口证据）；murlock 200ms 时序由当前集成调度与清理逻辑收口，不再作为独立风险项                                                                                                         |
| W-17 | 已实现   | P2 授权抽象整批：`AuthorizationProvider` / matcher / 缓存分层 / DataScope / 审计均已落地；F 全端点矩阵由 `test:security`（复审修复后 92 specs / 805 tests）与覆盖门禁补齐                                                                                   |
| W-18 | 已实现   | DTO / 契约可空字段收紧（`token.ts` 的 `sid` / `currentRole`）；safe-role 写路径拒绝 + 合法非 safe 角色编辑策略落地（`role-default.validation.ts` / `user.crud.service.ts`）；TOTP/WebAuthn 轮换 HTTP 因子用例已补（`user-mfa-backup-codes` / 真实场景矩阵） |
| W-19 | 已实现   | legacy `session_id=NULL` 行不可按 sid 寻址：空 / 任意 sid 返回 40401 且不撤行；按设备 / clientType 降级撤销语义与测试落地（`session-management.service.ts` / `session-management.service.spec.ts`）；`applyNewLoginPolicy` 主路径已测                       |
| W-20 | 已实现   | MFA verify 三端点挂 `AuthRefreshEntryGuard`（事务外校验 / reuse 撤销 / 绝对过期，校验早于轮换与 cookie 回种）；端上下文在 guard 阶段解析，非法 header 不再写坏 cookie；`refresh-entry.guard.spec.ts` / `mfa.service.spec.ts`                                |
| W-21 | 已实现   | 真实 miniapp / mobile-app admin 会话（OTP + MFA）已由真实场景 server-e2e 与 `app-realm-account-mfa.api-spec.ts` 证明，native-mfa 不再只靠 admin-web 声明 miniapp                                                                                            |
| W-22 | 已关闭   | `token.ts` 注释已修正（AU-10）；legacy keepCurrent 边界已有测试；迁移 DOWN 不删 Redis 会话键属于运维说明（迁移只回滚 DB，会话键 TTL / 重建自然淘汰，文档已注明）                                                                                            |
| W-23 | 已实现   | 小程序安全存储（AU-12，AES-256-GCM + 独立密钥文件 + fail-closed）；残余风险已文档化                                                                                                                                                                         |
| W-24 | 已实现   | JWT key ring + kid（AT / RT 独立 ring、五态 kid、轮换 runbook 与启动摘要）已由 R1 批次 2 落地                                                                                                                                                               |
| W-25 | 已取代   | AT 内存化 + 刷新恢复已落地；CSRF 采用 `SameSite=Lax` + Origin / Referer 校验 + `AuthRequestOriginGuard`，不引入 double-submit token（R1 批次 3 3B 结论）                                                                                                    |
| W-26 | 已实现   | 策略 CRUD / 契约 / 审计 + admin 策略 UI + Policy Center v1 已落地；desktop / mobile 策略行与 seed parity 已对齐                                                                                                                                             |
| W-27 | 已实现   | reuse detection 撤销范围按「重放端 + 会话 / 设备」精确化（跨端不误伤）；会话列表过滤过期行；legacy `session_id=NULL` 按 sid 拒绝 40401、可用设备 / clientType 降级清理                                                                                      |
| W-28 | 已实现   | `user_oauth` 列表 / 解绑端点与脱敏语义落地；`security-tab2` 收敛为 `me/mfa-status`（drift 禁止旧名）；TOTP unbind 与设备信任 30 天策略、WebAuthn 列表 / 解绑、OAuth keep-one 均已落地（AU-08 / AU-19；`linkType` 等半成品入口已随统一 OPAQUE / 自助页清理） |
| W-29 | 已实现   | OpenAPI 安全元数据（`x-walnut-guards` / permission / role / role-mode）已注入；`sid` / `currentRole` 契约收紧；export / seed realm 字段已补齐并由生成物门禁守护                                                                                             |
| W-30 | 已实现   | 测试标题去批次编号：106 个名称重命名 + `auth-test-naming.drift.spec.ts`（含在途 allowlist，只减不增）；F 矩阵由 39 个 `test:security` 规格覆盖（AU-23）                                                                                                     |
| W-31 | 已实现   | 多实例 socket 事件 / SSE 撤销映射 / policy 60s 缓存跨实例已由 R3-B1 事件总线 + 重连失效 + reconcile 落地；murlock 时序随集成调度收口（AU-18）                                                                                                               |

### 2.2 `R1-xx`（R1 生产化及其 Review 遗留）

| ID      | 处置类型 | 关闭依据                                                                                                                                                                                                            |
| ------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1-1    | 已关闭   | 强制开关解析 / 启动校验 / 存量清理 CLI / 40120–40124 指标基线已落地；`auth-r1-enforce.api-spec.ts` 等通过                                                                                                           |
| R1-2    | 已关闭   | JWT key ring / kid、高角色 step-up + 审计、runbook、OpenAPI 生成物已落地；40121 细抛点指标不需单独加细 event（统一审计 / 指标口径已覆盖）                                                                           |
| R1-3    | 已实现   | 端侧凭据：admin AT 内存化 + 刷新恢复、Origin / Referer 校验、移动端 Keystore、小程序 AES-GCM 存储；double-submit 不采用（见 W-25）                                                                                  |
| R1-4    | 已实现   | P2-5 会话维护 `ClientTypeList` 生成 SQL；P2-6 管理通道 BYPASSRLS / SUPERUSER preflight；P2-7 Redis 会话键删除有限重试 + 幂等重跑；P2-8 管理通道继承运行时 SSL / timeout；P2-10 isolate / 集成隔离用例随测试基建收口 |
| R1-5    | 已实现   | P2-11 启动摘要改为 Nest Logger（`main.ts` / worker）；P2-3 指标路径归一为路由模板 / `:id`（`normalizeAuthMetricPath` + 单测）；P2-13 Runbook 已沉淀为独立权限手册页（`backend/permissions/runbook.md`）             |
| R1-2A   | won't-do | RT previous key 行为由单测逐态覆盖；真实 API 级切换需改 env 重启，作为部署 runbook 演练项，不为它新增 API / 自动化（收益低）                                                                                        |
| R1-2B   | 已关闭   | `jwt_kid_*` 指标口径已写入 `audit-metrics.md` / key-ring 日志与 runbook；不再单列遗留                                                                                                                               |
| R1-2C   | 已取代   | 条件守卫重复 `isRootActor` 查询由 AU-03 请求级 memo / `EffectiveRoleLoaderService` 消除（同请求单次加载）                                                                                                           |
| R1-3C-1 | 已关闭   | 微信失败日志改 `method + pathname`，临时豁免删除；单测通过                                                                                                                                                          |
| R1-3C-2 | 已关闭   | `test:security` 已在本地隔离环境最终运行 92 specs / 805 tests（2026-12-17 复审修复后验证记录；修复前基线 39/321），CI 同清单                                                                                        |
| R1-3C-3 | 已取代   | DevTools localStorage / F5 / 新标签页断言由 admin 单测 + drift spec + 三端闭环真实浏览器验证覆盖，不再需要独立 e2e 重复                                                                                             |
| R1-3C-4 | 已关闭   | pagefind 后处理改为直调 workspace CLI，`build:docs` 绿                                                                                                                                                              |
| R1-3C-5 | 已关闭   | 入站日志 url 去 query、query/params/body 全环境脱敏、共享敏感键清单只增不减、operate-log / error / SMS / OAuth 原文改摘要；drift spec 扫描通过                                                                      |
| R1-3C-6 | won't-do | 扫描器只覆盖直接模板插值 / 字段赋值的语法级盲区；核心敏感键已收口到共享 `maskRequestSensitiveFields` / `scrubSensitiveLogText`（含 P1-4），新增语法级分析器 ROI 低且误报风险高，作为已知门禁边界保留                |
| R1-3C-7 | won't-do | 微信 legacy 入口默认关闭、不属当前支持登录方式；共享脱敏 + 日志门禁已覆盖主路径，不为 deprecated 分支补四类负向断言                                                                                                 |
| R1-3C-8 | 已关闭   | `sign.guard` 仅 debug 摘要 / 无原文凭据；`error.service` / operate-log / SMS / OAuth 日志已共享脱敏并纳入扫描根，定向单测通过                                                                                       |

### 2.3 `N12-xx`（2026-12-12 小程序 / 计划 / 收口遗留）

| ID     | 处置类型 | 关闭依据                                                                                                                             |
| ------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| N12-01 | 已关闭   | R1 批次 3 已收口：AT 内存化 + 刷新恢复 + 运维收口；double-submit 评估后不采用（W-25）                                                |
| N12-02 | 已实现   | R2 批次 B（匹配器下沉 / admin 通配 / 矩阵扩面 / 数据权限边界 / getDataScope 消费方）已完成                                           |
| N12-03 | 已实现   | R3 B0–B2 已落地；B3/B4 工程前置随 AU-18 / ADR 0047 闭环；真实多副本部署 / 演练为外部发布门禁（§4）                                   |
| N12-04 | 已实现   | 小程序登录 / OPAQUE / CAP / OAuth 兜底 / e2e 已完成；Batch C 真机项转为 AU-22 / 人工发布门禁（清单保留）                             |
| N12-05 | 已取代   | 2026-12-12 方向变更取消微信 Web / PC 外部登录，不再排期（仅保留 legacy openid 默认关闭）                                             |
| N12-06 | 已取代   | 微信高级生态取消后该项不再阻塞；`env-encrypted` 微信密钥占位不作为当前登录前置                                                       |
| N12-07 | 已关闭   | 扫码 / 设备确认工程与自动化均已落地（QR / device specs、桌面 / 小程序真实后端闭环）；真机相机 / 相册 / 微信扫码 UI 转 AU-22 人工门禁 |
| N12-08 | 已关闭   | Auth 组织 / 错误码目录 / 权限手册 / 计划文档体系已落地并登记 sidebar / index；文档门禁通过                                           |
| N12-09 | 已关闭   | 合并后代码已在最终集成 / 三端验证与分批复核中确认；本轮最终收口做了文档与证据对账                                                    |
| N12-10 | 已关闭   | OpenAPI / schema / auth manifest 已由集成批次在统一代码状态重导；最终提交前以 diff / `openapi:check` 复核（AU-33）                   |
| N12-11 | 已实现   | R2-6..12、miniapp 可执行残项（设备单飞 / 迟到签名 / keepalive 等）已落地；剩余真实设备 / 真机项转 AU-22，无开放工程行                |
| N12-12 | 已关闭   | 补齐 plans / review 落地页与链接，`build:docs` 死链门禁通过                                                                          |

### 2.4 `R2-xx`（R2 基线 / Review / 收口遗留）

| ID    | 处置类型 | 关闭依据                                                                                                                                                 |
| ----- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R2-1  | 已取代   | `AUTH_CLIENT_*` env 兜底已随 env 治理 Phase 0 整套移除，策略优先级固定「策略行 > contract / Policy Center 默认」；不再迁入 `auth.config.ts`              |
| R2-2  | 已实现   | admin-desktop AT 夹具、停用最后一个 admin 端 HTTP 用例已补（`auth-client-policy.api-spec.ts`、`client-policy.admin.service.spec.ts`）                    |
| R2-3  | 已关闭   | 并行工作区合入后的门禁 / integration 已在后续收口批次复跑（最终验证为定向分批，见 §6）                                                                   |
| R2-4  | 已关闭   | 生成物已按统一代码状态重导（AU-33 / 集成批次）                                                                                                           |
| R2-5  | 已取代   | `AUTH_CLIENT_*` / `AUTH_DEFAULT_ABSOLUTE_TTL_*` 解析已移除，`[AuthConfig]` 不再打印两套口径；env 治理计划记录最终配置面                                  |
| R2-6  | 已实现   | `invalidateAndPublish` 载荷与本地粒度一致（只传 realm 时远端只清该 realm），`client-policy.service.ts` / 单测                                            |
| R2-7  | 已实现   | 最后启用端判定覆盖缺行默认启用 + 只统计 `CARRIER_REALM_CEILING` 允许的端，行锁下判定；`client-policy-admin.service.ts` 与测试                            |
| R2-8  | 已实现   | floor 收紧字段来源标为 `realm-floor`（`ClientPolicySource.REALM_FLOOR`），UI 区分显式 / 域下限 / 默认                                                    |
| R2-9  | 已实现   | `loadRows` 拆两次读：realm-floor 读失败保留已读到本端行；只有本端行失败或既无本端行且 floor 失败才 `readFailed` fail-closed；测试覆盖                    |
| R2-10 | 已实现   | `listEffectivePolicies` 顺序改用 contract `ClientTypeList`                                                                                               |
| R2-11 | 已实现   | 读端点（list / read）service 层补 `assertAdminRealmActor`，controller 传 user 做纵深防御；测试覆盖                                                       |
| R2-12 | 已实现   | 补 HTTP「只有 reason / 空 PATCH」40099、TTL 0/59 非法、并发 upsert、admin-desktop AT 夹具等用例（`auth-client-policy.api-spec.ts`）                      |
| R2-13 | 已关闭   | `client-account.api-spec.ts` app realm 自助注册 40108 已在小程序 Batch A 修复关闭                                                                        |
| R2-14 | 已取代   | `getDataScope` 每请求用户行读取由 AU-03 `EffectiveRoleLoaderService` 请求级 memo 统一并复用（同请求单次），无须另加描述符缓存分支                        |
| R2-15 | won't-do | 不可见快照的 recover 返回带 scope 读的 40401 是**不泄露存在性**的既有受控行为；产品未要求统一 40105，保留现状（若未来要求统一，另加无 scope 存在性判定） |
| R2-16 | 已关闭   | 设备 HTTP 级边界已补（角色门 / by-id 写校验 / 自定义角色用例与真实 PG 集成），2026-12-12 已收口                                                          |
| R2-17 | won't-do | `security` 作用域当前无带权限元数据的 handler；drift spec 在未来新增时强制「执行或登记延后」，无需现在改计划                                             |
| R2-18 | 已关闭   | contract 子路径 dist 由构建产出、不入库；发版构建顺序已文档化（构建先于消费），当前 CI / 本地构建已覆盖                                                  |

### 2.5 `TS-xx`（测试观察项）

| ID    | 处置类型 | 关闭依据                                                                                                                                                                                     |
| ----- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TS-01 | 已实现   | 边界 API spec（`role-mode-matrix`、`auth-policy-live-session`、`auth.expiry-and-races`、`identity-status-and-signup` 等）接入 `test:security`（复审修复后 92 specs / 805 tests）             |
| TS-02 | 已关闭   | 原始观察项无独立可追溯来源明细；作为**仅观察项**登记，本轮测试面扩面（真实后端规格 / 命名守卫 / 复审修复后最终 92 specs）与全量门禁复核后关闭，不保留开放工程缺陷（决策 O-22 / O-25 / O-27） |
| TS-03 | 已实现   | 真实子进程 + 真实 HTTP + 隔离 PG/Redis 场景矩阵（拆分后 7 helper + 桶）23/23；夹具生命周期修复                                                                                               |
| TS-04 | 已实现   | 精确错误码 / 无会话 / 无残留行断言加强（`identity-status-and-signup`、`account-matrix`、真实场景矩阵）                                                                                       |
| TS-05 | 已关闭   | 同 TS-02：仅观察项，测试扩面与命名 / 门禁收口后关闭（无原始可追溯复现条件）                                                                                                                  |
| TS-06 | 已关闭   | 同 TS-02：仅观察项，测试扩面与命名 / 门禁收口后关闭                                                                                                                                          |
| TS-07 | 已关闭   | 同 TS-02：仅观察项，测试扩面与命名 / 门禁收口后关闭                                                                                                                                          |

## 3. 本轮 finding 处置索引（覆盖 `BE` / `CL` / `TS` / `REV`）

> 逐条证据见 [实施报告](../reports/auth-module-audit-2026-12-15-implementation.md) §4；本表只保证编号无遗漏。

| finding 组 | 已修复 / 关闭                                                                                            | 已关闭（延后项落地 / 取代）                                                               |
| ---------- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Server     | `BE-01`–`BE-13`、`BE-15`–`BE-18` + duplicate provider                                                    | `BE-14` → AU-06 已实现（共享 Redis 限流）                                                 |
| Clients    | `CL-01`–`CL-08`、`CL-11`、`CL-14` + `MfaVerified` cleanup                                                | `CL-09/10/12/13` → AU-14/15/12/13 全部已实现                                              |
| Tests      | `TS-01`、`TS-03`、`TS-04`                                                                                | `TS-02/05/06/07` → AU-23 已关闭（观察项 + 扩面 / 命名门禁收口）                           |
| Review     | `REV-SEC-01..04`；`REV-ARCH-01/02/05/06/08/10/11/13/14/16/19/20`；`REV-CLIENT-01..10`；`REV-TEST-01..05` | `REV-ARCH-03/04/07/15` → AU-01/02/03/04 全部已实现                                        |
| Docs debt  | R2-D 旧活文档清理与最终文档补记；本轮新增留痕 / 索引 / sidebar / ADR / 调研 / 手册已登记                 | `AU-24` 已关闭（最终文档对账与门禁）                                                      |
| Real-env   | `MON-01` / `I18N-01` / `I18N-02` 已修复（D-13）；`OBS-01` → AU-25 已关闭（启动日志 / fresh seed 投影）   | 三端手工验证发现（Policy Center 筛选 / signout Origin / miniapp 环境与夹具）见 §6 与 O-23 |

## 4. 外部发布运维 / 人工门禁（工程已关闭；未执行，不得写成已通过）

| 门禁                  | 内容                                                                                                                                | 工程状态                                                                       | 发布前必须执行 / 证据指针                                                                                                            |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| 移动端真机 / OS 验收  | Android debug APK 侧载、Keystore 跨重启、OTP/MFA、OAUTH/MFA、扫码、跨 realm / 策略、CAP                                             | 代码 / 自动化 / 单测已实现（AU-15/19/22）                                      | [移动端真机验收清单](./mobile-app-real-device-acceptance-checklist.md)（人工填机型槽位与证据）                                       |
| 小程序真机兼容性      | iOS / Android 真机、低版本基础库、WXWebAssembly 内存 / 耗时 / ANR、相机 / 相册 / 扫码 UI                                            | DevTools 闭环通过（AU-13/28）                                                  | [WXWebAssembly spike](./miniapp-wxwebassembly-cap-opaque-spike.md)、[小程序路线图](../roadmap/miniapp.md)                            |
| 桌面 OS / 浏览器 LNA  | Chromium / Windows LNA 权限弹窗、OS 协议唤起 Electron、原生确认框 / 窗口焦点 / 托盘、SmartScreen 放行                               | D4b 探测 / 诊断与 `test:loopback` 4/4 通过（AU-17）                            | [三端闭环验证手册](../monorepo/three-end-closed-loop-verification.md) §桌面、[桌面路线图](../roadmap/desktop.md)                     |
| 桌面真实自动更新      | 首个 tag 的更新检查 / 下载 / 重启升级 / blockmap / 未签名共存                                                                       | 更新通道已接线，本地未验证真实 Release                                         | [桌面端壳计划](./desktop-app-plan.md) §5.1                                                                                           |
| 多副本部署与演练      | 目标拓扑、LB / nginx `real_ip` 与 `APP_TRUST_PROXY_HOPS`、Socket.IO Redis adapter（产品决策）、staging D1–D14 演练、滚动发布 / 回滚 | 工程前置完成（AU-18 / ADR 0047）；双实例集成 15 测试通过                       | [Auth 多实例就绪评估清单](./auth-multi-instance-readiness.md) §13 检查单                                                             |
| 30 天生产观察         | 生产 Prometheus 抓取 / 告警规则 / Grafana 看板实际接线；admin native 30 天墙钟观察、周报与回滚阈值                                  | 指标 / 规则 / 看板 / 只读评估 CLI 已交付（AU-30 / ADR 0045）                   | [Runbook](../backend/permissions/runbook.md)、`deploy/monitoring/`、`auth:observation:report`                                        |
| 旧身份行 / 旧配置清理 | `app-password-v1` 旧行宽限期后清理；旧库遗留 `app_setting` 迁移键物理清理（运行时已忽略）                                           | 代码不兼容旧格式；清理为运维动作                                               | [realm 计划 §12](./auth-realm-capability-unification-plan.md)、[app_setting 迁移计划](./auth-config-policy-center-migration-plan.md) |
| 部署 env 可选密钥     | Phase 3 模板可选键补密文（密钥所有者）                                                                                              | 工程门禁通过；可选键已登记                                                     | [env 治理计划](./backend-env-config-governance-plan.md)                                                                              |
| 最终统一验证证据      | 2026-12-17 最终三端闭环与自动化验证的统一证据目录（已落盘，gitignored）                                                             | 已执行并留证；README 索引入口 + 三端 `final-evidence.md`；外部发布门禁仍未执行 | `verification-artifacts/2026-12-17-auth-closure/`（本机保留、不提交）                                                                |

## 5. 关闭判据与维护规则

- 每条 `AU-*` 关闭均给出验证命令 / 用例 / 人工证据或明确的外部发布门禁指针；不把「代码完成」写成「人工 / 日历验证完成」。
- 外部发布门禁在真正执行后，把结果与证据指针补入 §4 / 最终收口计划 / 三端手册；未执行前保持「工程已关闭；待发布门禁」。
- 既有 `W/R1/N12/R2/TS` 的原始计划正文保留历史语境，本台账 §2 是最终处置索引；若与旧计划正文冲突，以本台账 + 代码为准。
- 本页与 [总计划](./auth-module-audit-plan.md)、[最终收口计划](./auth-permission-audit-final-closure-plan.md)、[实施报告](../reports/auth-module-audit-2026-12-15-implementation.md)、[决策记录](./auth-module-audit-2026-12-15-decisions.md)、[评审快照](../review/backend/auth-module-audit-2026-12-15.md) 共同构成本轮留痕；过程留痕追加到 [夜间任务留痕](./overnight-worklog.md)。

## 6. 验证与门禁记录（2026-12-17 最终）

> 以下为 2026-12-17 最终工作窗口的实际读数；来源为 gitignored 的
> `verification-artifacts/final-integration/`、`.tmp/gate-rerun-20261217/` 与
> `verification-artifacts/2026-12-17-auth-closure/`。原始日志 / 截图 / 凭据不提交。

- **包级单测 / 架构测试（复审修复后快照）**：server unit / architecture **348 文件通过 / 1 skipped，3477 tests passed / 1 skipped**；contract
  **153**；admin **42 文件 / 376**；miniapp **54 文件 / 542** + runtime **7 / 25**；desktop **15 / 209** + `test:loopback` **9**；mobile **28 / 237**；
  tooling scripts **1259 passed / 4 skipped**；tooling release **249**。
- **真实 PG / Redis 门禁（复审修复后快照）**：`test:security` **92 files / 805 tests passed**（DB0 unchanged、无 FLUSH）；
  定向 `app-settings-merge` / `redis-lifecycle` / `policy-center.pg` **3 files / 7 tests**；变更规格
  `policy-center-app-setting` / `external-oauth` / `guard-matrix` **3 files / 73 tests**；server-e2e
  default/new **9 passed / 4 skipped**、**66 passed / 36 skipped**；迁移 179362 / 179363 / 179364 测试通过。
  全部使用隔离库与独立 Redis 前缀。
- **仓库级门禁（复审修复后快照）**：根 types **25/25**、root test **30/30**、根 lint **25/25 0 errors**；
  format / boundaries / madge / syncpack / lockfile / workflows / secrets / seed / docs 门禁全绿；
  OpenAPI 双跑一致（**328 schemas**，sha256 `4ef923f6…` 未变）、api-types schema（`d779393a…` 未变）、
  auth manifest（`handlers=258` / `controllers=58` / `missing=0` / `allZero=true` /
  `sourceDigest=sha256:76c50924…`）双跑一致；生成物已随 26 个本地提交 `eb8ee611..b34d55f5` 提交（**未 push**）。
- **三端最终闭环（2026-12-17，证据在 gitignored `verification-artifacts/2026-12-17-auth-closure/`）**：
  逐项对账见 [三端闭环手册](../monorepo/three-end-closed-loop-verification.md) §8；目录含 `web/`、`desktop/`、
  `miniapp/`、`round1/20261216-evidence/`、`.local/`（已清理为隔离库 seeding 日志，不含口令 / TOTP 密钥）与 README 索引。
  - Web（fresh DB）：登录 / CAP / OPAQUE / MFA 首绑 + 验证 → 首页并关闭引导；Policy Center 筛选修复后
    API 1 条 + 渲染表 1 行、Reset 43、重筛 1/1，Modes / Exceptions / Simulate 通过；TOTP 备用码经再认证 +
    TOTP 证明重生成（20000 / no-store、DOM 10 码、遮罩截图、旧码语义由 10/10 后端测试覆盖）；age
    23 → 31 → 23 保存 / 恢复；signout 20000 且服务端确认会话 / 缓存撤销（`APP_CORS_ALLOW_ORIGINS`
    修复后）；`pageErrors=0`、`consoleErrors=1`（仅外部 GSI）；28 张截图。
  - Desktop（安装态）：最新 `dist:pack` NSIS 0.2.8（132,139,766B、fuses 校验）静默安装到
    `D:\walnut-verify\installed-final`；安装态 exe 指向 3301/5200 + CDP 9333，实际 loopback 47822
    （47821 被 ZCode 占用跳过）；`/desktop/diagnostics` 状态 / 端口尝试 / 降级 / IPC / 只读探测通过；
    OPAQUE + MFA → 首页、Policy Center 筛选 1/1、Modes / Exceptions / Simulate、备用码 UI（10 码、遮罩、
    审计 success）、signout 20000 / 受保护重定向通过；`/api/health/ready` 40400 vs 根 `/health/ready` 200
    为已记录代理路径差异；`consoleErrors=5` 均为预期环境噪声、`pageErrors=0`；12 张截图。
  - Miniapp（DevTools + 隔离真实后端）：fresh DB / Redis DB6 / 前缀 `WALNUT_CACHE` /
    `NODE_ENV=development`；隔离 Policy Center 夹具 `qrcode=1` + email `newUserSignup=1`（仅测试数据、
    不改产品 / seed、重启投影）；最新构建主包 **1.67 MB**，含 `pages/legal` 与资料年龄；`auth-wasm`
    真后端 e2e **1/1**（41.46s、console 0 errors、全步骤通过）；automator **9 张 PNG**（登录 / 密码模式 /
    首页 / 资料与年龄 1-150 / 设密 / 改密 / MFA 边界）；协议 URL 构建期留空、未编造法律 URL、文字兜底与
    `pages/legal` 已构建（`otp-login` 13 通过）；捕获时单测 **530** / lint / types 通过（复审修复后最终 54/542 + runtime 7/25，见 §7）；MFA trusted-switch 在
    当前隔离夹具下不可达（无已绑定 TOTP），以边界页 + 单测（mfa-controller 13 / mfa-flow 4 / post-login 7）
    记录，未伪造；`/auth/permissions` 40605 fallback 告警非阻断。
  - 旧轮次 2026-12-16 原始证据保留在 `round1/20261216-evidence/`（历史存档，不再作为最终口径）。
- **未执行（外部发布门禁）**：真机 / OS 深链 / LNA 弹窗 / SmartScreen / 微信真机、多副本部署拓扑与 staging
  演练、30 天生产观察、旧身份行 / 旧配置清理、`prepush` / push（本地 commit 已完成 26 个，未 push）；不声称已通过。
- **文档门禁**：`lint:docs-refs` 389 篇活文档 / `lint:adr` 49 篇 ADR / `lint:doc-ts` / `lint:doc-budget` /
  `build:docs` / 变更文档 `oxfmt --check` 最终通过；逐项结果见
  [夜间任务留痕](./overnight-worklog.md) 2026-12-17 节。
- **时点说明**：自动化与生成物读数为**复审修复后当前树最终快照**；三端手工证据（Web / Desktop /
  Miniapp 截图与 `final-evidence.md`）为**修复波次前基线**（修复后以完整自动化 + desktop loopback
  Playwright 复核，未重拍手工三端）。修复前基线读数（server 339 / 3340、admin 328、miniapp 530、
  desktop 198 + loopback 4、mobile 207、tooling 1256 / 4 skipped、`test:security` 39 / 321、
  manifest `7502bab5…`）仅作历史对比，见 §7。

## 7. 复审发现与修复记录（2026-12-17）

> 独立多轮复审（Round 1 五路并行 reviewer + 独立对抗探针；Round 2 复审 / 对抗复跑）已完成；
> 发现 P1 / P2（无 P0）及残余问题全部在**本地修复波次（未提交）**修复；修复后全量自动化最终门禁全绿。
> 三端手工证据为修复波次前基线（修复后未重拍手工三端，以自动化 + loopback Playwright 复核）；
> 外部发布门禁仍未执行。

- **缓存 / 投影**：`APP:SETTING` getters 形状校验 + failClosed 默认；extract / 单键投影共享 Redis 锁；
  投影失败本地 fail-closed overlay / 广播 / 有界重试；Lua merge 保留 TTL；`FunctionalGuard` 校验迁移
  安全键完整 auth 对象 schema（部分对象 `{"authEnable":1}` → 50301；通用前端键仍缺省放行）；fresh-seed
  默认值仍由 Policy Center 投影。
- **Policy Center**：mode 读失败 → `readFailed` / preview 基线；部分对象调参默认补齐、安全门控缺失
  failClosed；simulate 非数组 / 嵌套非法输入 → 40099；179363 回填非法旧值持久化 `failClosedValue`、
  合法迁移、已有行优先、幂等、DOWN no-op；WeChat capability fallback `newUserSignup=0`。
- **身份 / 登出**：identity check / send-code 复用 OTP `sendEnable` / 滥用 / 日预算 / visitor / 限流；
  `/check` 统一接受（无存在性 oracle、被抑制目标不发码、中性文案 + 计时缓解）；keep-one advisory lock
  覆盖 update / status / unbind / unbindOAuth；`gender: null` → 40000；signout 原生 CAP / Origin 需
  核实 RT 行 + 设备 + 非 cookie 通道（伪造 `x-client-type` 被拒）。
- **TOTP / 备用码**：bind 时间步 claim 防重放；备用码不授予 trusted device（`MfaVerified` WebAuthn
  恢复 trusted / 备用码清除禁用）；bind 串行 + 迁移 179364 去重 / 部分唯一索引
  `uq_user_mfa_totp_device`；并发不同 ticket 单胜者；备用码重生成 no-store / 审计 / 旧码失效。
- **基础设施**：Redis 有界 connect / quit / destroy；事件总线竞态守卫 / 重连 handler 保留；运行期
  tunable 热重应用；CAP file 共享卷不保证多副本安全 / TTL 校验 / Redis 超时语义；OPAQUE `takeStrict`
  Redis 错误 → 50002；IP 黑名单锁 / RMW / 去重 / 缓存；会话维护迁移 179362 pending 标记 + 游标收敛
  （>1000 行）；worker 心跳指标 + 逐 series Missing/Stale 告警；cleanup 指标标签 `cleanup_job`；
  nginx `/w/v1` SSE；角色 memo bypass / 失效；after-commit 嵌套组合；监控表达式测试。
- **客户端**：admin socket `auth` payload + 服务端 `handshake.auth` 回落 / 安全校验；`MfaVerified`
  WebAuthn trusted 恢复 / 备用码清理禁用；desktop 剪贴板仅真实 loopback origin、deep-link bridge、
  诊断本地化、确定性探测 / 配置隔离；miniapp Wot event normalizer（MFA / password / profile / login）、
  setup-required 会话撤销 / 清态 / 停留登录、profile 加载失败 / dirty / reload 守卫、legal
  `requiresAuth:false` 守卫、keepalive 注释如实；mobile MFA 5 路径 `x-refresh-token`、40102 MFA→登录、
  secure storage flush await / 持久化验证、新增 `/profile` 路由 / 视图 / API + 测试；admin identity-check
  中性文案。
- **测试与迁移**：`test:security` 扩面 **39 → 92 specs（805 tests）**；`auth-security-suite.drift.spec.ts`
  覆盖 integration specs；命名守卫修复 roots / `int-spec` 且 allowlist 归零；多实例测试 scoped Redis
  client kill + 非 DB0 fail-fast；新增迁移 `179362` SessionMaintenanceRetry、`179363`
  PolicyCenterBackfill、`179364` TotpBindUnique 及 PG 集成 / 迁移测试。
- **最终读数与外部边界**：见 §6 与 [最终收口计划 §7](./auth-permission-audit-final-closure-plan.md)。
  三端手工证据（`verification-artifacts/2026-12-17-auth-closure/`）为修复波次前基线，README 已如实标注；
  修复后以完整自动化门禁 + desktop loopback Playwright 复核；外部发布门禁（真机 / OS / LNA / SmartScreen /
  微信真机、多副本部署 / staging、30 天观察、旧行 / 旧配置清理、prepush / push）未执行。
