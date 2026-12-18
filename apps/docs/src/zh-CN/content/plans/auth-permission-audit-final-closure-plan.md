# Auth 权限模块审计最终收口计划（2026-12-17）

> **状态：工程收口、复审修复与最终自动化验证完成（2026-12-17）；本地已提交 26 commits（未 push），复审修复波次在本地工作区（未提交）；外部发布门禁未执行** · 分支 `feat/auth-module-audit`（`eb8ee611..b34d55f5`，未 push）·
> 覆盖 2026-12-15 全量审计、Round 2 / P0–P3 实现、2026-12-16 新波次（miniapp WXWebAssembly /
> 严格 `opaque-v1` / Policy Center v1 后端 + Admin UI / env 治理 Phase 0–2 / 运行期波次）、
> 2026-12-17 最终收口波次（架构收敛 / TOTP 与 app realm / 多实例前置 / 桌面 D4b / 文档与证据对账 /
> 定向分批自动化验证与三端闭环证据）以及 2026-12-17 独立多轮复审与修复波次（round1 / round2、
> 修复后全量自动化重验，见 §7）。
>
> **定位**：一张总表回答「本轮范围是什么、哪些批次交付了、决策在哪、测试与三端验证有何证据、
> 还剩哪些必须由发布流程人工执行的门禁」。不替代逐条证据（见
> [实施报告](../reports/auth-module-audit-2026-12-15-implementation.md) / [台账](./auth-module-audit-2026-12-15-ledger.md) /
> [决策记录](./auth-module-audit-2026-12-15-decisions.md) / [评审快照](../review/backend/auth-module-audit-2026-12-15.md) /
> [夜间任务留痕](./overnight-worklog.md)）。
>
> **读者**：仓库所有者、发布 / 运维负责人、后续维护者与复核 agent。
>
> **权威边界**：错误码 / 契约 / 表结构以代码与契约快照为准；外部发布门禁的清单以
> [多实例就绪清单](./auth-multi-instance-readiness.md)、[移动端真机验收清单](./mobile-app-real-device-acceptance-checklist.md)
> 与 [三端闭环验证手册](../monorepo/three-end-closed-loop-verification.md) 为准。
>
> **2026-12-18 状态更正**：§1–§7 的「分支 `feat/auth-module-audit` / 26 commits / 复审修复未提交」是 2026-12-17 当时快照。
> 实际：`main` @ `72986db6` 已包含全部 2026-12-17 复审修复；`git rev-list --count origin/main..HEAD = 128`（2026-12-18 夜间读数），
> 未 push；2026-12-18 夜间的新改动（独立复核修复、env 模板、依赖升级、DB 数据平面 / Demo bundle、发版接入、ADR 0050/0051、
> roadmap、文档收口）在工作区、未提交。夜间独立复核与修复追加见 §8。

## 1. 范围与不变量

**本轮覆盖**：认证内核（OTP / OPAQUE / OAuth / refresh / session / signout）、授权（RBAC /
DataScope / RLS / target protection / role mode）、MFA（TOTP / WebAuthn / 备用码 / 设备信任）、
CAP / Sign / Device / Risk 准入、Policy Center 与 `app_setting` / env 治理、多实例状态一致性、
admin / desktop / miniapp / mobile-app 客户端、真实后端测试与三端手工验证、文档 / ADR / 调研。

**不变量（始终遵守）**：

- `admin` / `app` realm 隔离保留；管理面恒 admin-only；公共入口只自助注册 app realm。
- 安全族 / 不变量 / 应急配置恒 enforce-only，observe 不生效；读失败 fail-closed；不引入外部 PDP。
- 仅 `opaque-v1` 可按 OPAQUE 读取；旧 app-password 模块 / 路由 / 依赖已移除，旧行宽限期清理为运维动作。
- 四端标准 CAP（desktop / mobile `cap-js`、miniapp `cap-wx`），`X-Cap-Token` 只在可信载体约束下回落。
- 旧 TOTP secret / 二维码永不重显；备用码重生成与时间步防重放见 ADR 0048。
- 账号绑定不自动合并；keep-one 包含启用 OAuth；登录身份变更 bump `authzVersion`。
- 文档站不写原始 `${{ }}`、不写易腐烂计数、围栏语言正确、新增页登记 sidebar / index；不提交原始日志 / 截图 / 密钥。
- 工程台账不挂开放项；日历 / 真机 / 生产环境动作单列为外部发布门禁，未执行不写成通过。

## 2. 批次与交付状态

| 阶段                             | 批次 / 范围                                                                                                                                                                                                                                                          | 状态                                                             | 结论 / 主要证据                                                                                                                                                                   |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-12-15 审计                  | 四路只读审计 `BE-01..18` / `CL-01..14` / `TS-01..07` + 独立复审 `REV-*`                                                                                                                                                                                              | 已完成                                                           | 实施报告 §4；评审快照；P0/P1 全部修复或登记，后续全部关闭                                                                                                                         |
| Round 1 / 2                      | 认证内核、授权 / 数据权限、OAuth 事务、admin / miniapp 客户端、seed 对账、admin 策略 / 会话 / MFA UI、真实场景测试                                                                                                                                                   | 完成（历史批次已提交本地分支）                                   | 实施报告 §2–§4；23/23 真实场景；`test:security` 扩面                                                                                                                              |
| P0–P3 / CAP / P2                 | realm 能力矩阵、双域 admin-web / desktop、AppSelfService、中立 QR、统一 OPAQUE / 旧口令硬切、标准 CAP 四端、强度 API                                                                                                                                                 | 完成（实现批次已提交本地分支）                                   | 决策 O-01..O-11；ADR 0043 / 0044；realm 计划 §12                                                                                                                                  |
| 2026-12-16 新波次                | miniapp WXWebAssembly 全量上线、严格 `opaque-v1`、Policy Center v1 后端 + Admin UI、`app_setting` 16 键迁移、env 治理 Phase 0–2                                                                                                                                      | 完成（本地已提交，26 commits，未 push）                          | 决策 O-12 / O-13；ADR 0045 / 0046；迁移 179360 / 179361                                                                                                                           |
| 2026-12-16 运行期                | observeStrategy / `PolicyCenterRuntimeService` / 五族消费接线 / 观察评估只读 / legacy 回读移除 / 真实后端集成测试扩面                                                                                                                                                | 完成（本地已提交，26 commits，未 push）                          | 实施报告 §9；AU-29/31/32/33 关闭                                                                                                                                                  |
| 2026-12-17 收口（架构）          | AU-01 事务 / after-commit helper、AU-02 统一 OAuth、AU-03 EffectiveRoleLoader + memo、AU-04 场景夹具拆分                                                                                                                                                             | 完成（本地已提交，26 commits，未 push）                          | 决策 O-14；台账 AU-01..04；对应单测 / drift spec                                                                                                                                  |
| 2026-12-17 收口（MFA / app）     | AU-09 TOTP secret hygiene / 备用码 / 防重放、AU-19 app 账号互联 / app MFA / 资料扩展                                                                                                                                                                                 | 完成（本地已提交，26 commits，未 push）                          | 决策 O-15 / O-16；ADR 0048；真实 API / 单测                                                                                                                                       |
| 2026-12-17 收口（多实例）        | AU-18 CAP 共享存储 / 跨实例失效 / 实例身份与心跳 / nginx / 监控、AU-30 观察 CLI / 指标基线                                                                                                                                                                           | 工程完成（本地已提交，26 commits，未 push）；外部发布门禁待执行  | 决策 O-17 / O-21；ADR 0047；双实例 15 测试 + metrics 6                                                                                                                            |
| 2026-12-17 收口（桌面）          | AU-17 D4b loopback 探测 UI / 诊断 / 兜底页修复；D4a 深链保持                                                                                                                                                                                                         | 完成（本地已提交，26 commits，未 push）；LNA / OS 人工门禁待执行 | 决策 O-18；ADR 0049；`test:loopback` 9/9（复审修复后快照；修复前基线 4/4）                                                                                                        |
| 2026-12-17 收口（客户端 / 测试） | AU-13 miniapp 设备信任 / 协议 URL / keepalive / 单飞；AU-23 测试命名 / 门禁收口；R1 / R2 / W 残余硬化                                                                                                                                                                | 完成（本地已提交，26 commits，未 push）                          | 决策 O-22 / O-25；台账 §2                                                                                                                                                         |
| 2026-12-17 收口（文档 / 调研）   | 台账关闭、决策 O-14..O-26、ADR 0047–0049、调研、三端手册、roadmap / 各专项计划同步、sidebar / index                                                                                                                                                                  | 完成（本地已提交，26 commits，未 push）                          | 本页；文档门禁见 worklog 2026-12-17 节                                                                                                                                            |
| 复审与修复（2026-12-17）         | Round 1 五路并行 reviewer + 独立对抗探针发现 P1/P2（无 P0）；Round 2 复审 / 对抗复跑发现残余（FunctionalGuard 形状校验、Redis 有界连接 / 退出、TOTP 绑定并发等）；全部在本地修复波次修复；`test:security` 扩面 39→92 specs；新增迁移 179362 / 179363 / 179364 与测试 | **已完成（修复波次在本地工作区，未提交；最终自动化门禁全绿）**   | 见 §7；`test:security` 92 files / 805 tests；server unit/arch 348 文件 / 3477 passed + 1 skipped；三端手工证据为修复前基线，修复后以完整自动化 + desktop loopback Playwright 复核 |
| 最终验证（复审修复后）           | 包级 / 架构、`test:security` 92/805、定向 PG/Redis、server-e2e 9 passed/4 skipped + 66/36 skipped、迁移测试、生成物双跑、根级门禁；三端最终闭环（修复波次前手工基线）                                                                                                | **已完成（2026-12-17；修复后最终快照）**                         | 见 §4 与 §7；三端手工证据在 gitignored `verification-artifacts/2026-12-17-auth-closure/`；未声称全量 integration 或三端手工在修复后重拍                                           |

## 3. 关键决策索引

- **产品 / 安全姿态**：D-01..D-13、O-01..O-13（历史所有者决策），O-14..O-26（2026-12-17 收口决策）见
  [决策记录](./auth-module-audit-2026-12-15-decisions.md)。
- **ADR**：[0043](../adr/0043-auth-realm-capability-unification-and-unified-opaque.md) realm / 统一 OPAQUE /
  双域 / 中立 QR；[0044](../adr/0044-native-cap-strategy-and-miniapp-wxwebassembly-gate.md) 标准 CAP /
  WXWebAssembly；[0045](../adr/0045-internal-typed-policy-center-evolution.md) Policy Center / 外部 PDP 触发制；
  [0046](../adr/0046-backend-env-config-governance.md) env 治理；[0047](../adr/0047-auth-multi-instance-readiness-shared-state.md)
  多实例工程边界；[0048](../adr/0048-totp-recovery-replay-and-app-realm-linking-mfa.md) TOTP 与 app realm 账号 / MFA；
  [0049](../adr/0049-desktop-loopback-progressive-enhancement-diagnostics.md) 桌面 loopback 渐进增强与诊断。
- **调研**：[Auth 权限模块架构与加固调研](../industry-research/auth-module-architecture-research-2026-12-15.md)、
  [策略引擎与策略中心调研](../industry-research/auth-policy-engine-research-2026-12-16.md)、
  [记住我 / 口令留存调研](../industry-research/auth-remember-me-credential-storage-research-2026-12-16.md)、
  [2026-12-17 收口决策调研](../industry-research/auth-closure-decisions-research-2026-12-17.md)（TOTP 恢复 /
  账号互联 / 多实例 / 桌面 LNA 的行业实践与本仓取舍）。

## 4. 测试与验证摘要（口径：2026-12-17 复审修复后最终快照 + 三端手工证据）

> 以下为 2026-12-17 复审修复后在**当前树**上的**实际读数**（引用自 gitignored 的
> `verification-artifacts/final-integration/`、`.tmp/gate-rerun-20261217/` 与
> `verification-artifacts/2026-12-17-auth-closure/`），不是永久承诺；后续改动以重新运行为准。
> **时点说明**：自动化读数与生成物为**复审修复后最终快照**；三端手工截图 / `final-evidence.md`
> 为**修复波次前基线**（修复后由完整自动化门禁 + desktop loopback Playwright 复核，未重拍手工三端）。
> 修复前基线读数（server 339 / 3340、admin 328、miniapp 530、desktop 198 + loopback 4、mobile 207、
> `test:security` 39 / 321、manifest `sourceDigest=sha256:7502bab5…` 等）仅作历史对比，见 §7。

- **包级单测 / 架构测试（复审修复后快照）**：server unit / architecture **348 文件通过 / 1 skipped**，
  **3477 tests passed / 1 skipped**；contract **153**；admin **42 文件 / 376**；miniapp **54 文件 / 542**
  - runtime **7 文件 / 25**；mobile **28 文件 / 237**；desktop **15 文件 / 209** + `test:loopback` **9**；
    tooling scripts **1259 passed / 4 skipped**；tooling release **249**。
- **真实 PG / Redis 最终门禁（复审修复后快照）**：`test:security` **92 files / 805 tests passed**
  （DB0 unchanged、无 FLUSH）；定向 `app-settings-merge` / `redis-lifecycle` / `policy-center.pg`
  **3 files / 7 tests**；变更规格 `policy-center-app-setting` / `external-oauth` / `guard-matrix`
  **3 files / 73 tests**；server-e2e default/new **9 passed / 4 skipped**、**66 passed / 36 skipped**；
  迁移 179362 / 179363 / 179364 测试通过（`session-maintenance-migration.int-spec.ts`、
  `totp-bind-unique-migration.int-spec.ts`、`session-maintenance-retry.pg.int-spec.ts`、
  `totp.bind-concurrency.pg.int-spec.ts` 等）。全部使用隔离库与独立 Redis 前缀，未执行 FLUSHDB / FLUSHALL。
- **仓库级门禁（复审修复后快照）**：根 types **25/25**、根 test **30/30**、根 lint **25/25（0 errors）**；
  format / boundaries / madge / syncpack / lockfile / workflows / secrets / seed / docs 门禁全部通过；
  OpenAPI 导出双跑一致（**328 schemas**，sha256 `4ef923f6…` **未变**）、api-types schema 双跑一致
  （`d779393a…` **未变**）、auth manifest 双跑一致（`handlers=258` / `controllers=58` / `missing=0` /
  `allZero=true` / `sourceDigest=sha256:76c50924…`）。生成物已随 26 个本地提交 `eb8ee611..b34d55f5`
  提交（**未 push**）；复审修复只涉及代码 / 测试 / 迁移，未改生成物 hash（manifest sourceDigest 随源码更新）。
- **文档门禁**：`lint:docs-refs`、`lint:adr`、`lint:doc-ts`、`lint:doc-budget`、`build:docs` 与变更文档
  `oxfmt --check` 最终通过（详细读数见 [夜间任务留痕](./overnight-worklog.md) 2026-12-17 节）；证据目录
  README 与三端 `final-evidence.md` 已同步基线说明并核对路径存在。
- **三端最终闭环（2026-12-17，修复波次前手工基线）**：证据根目录 `verification-artifacts/2026-12-17-auth-closure/`
  （gitignored：不提交原始日志 / 截图 / 凭据），目录含 `web/`、`desktop/`、`miniapp/`、
  `round1/20261216-evidence/`、`.local/`（已清理为隔离库 seeding 日志，不含口令 / TOTP 密钥）与清理收尾
  维护的 README 索引；逐项对账见 [三端闭环手册](../monorepo/three-end-closed-loop-verification.md) §8。
  - Web：fresh DB；登录 / CAP / OPAQUE / MFA 首绑 + 验证 → 首页并关闭引导；Policy Center 筛选修复后 API 1 条且
    渲染表 1 行、Reset 43、重筛 1/1，Modes / Exceptions / Simulate 通过；TOTP 备用码经再认证 + TOTP 证明
    重生成（20000 / no-store、DOM 10 码、遮罩截图、旧码语义由 10/10 后端测试覆盖）；age 23 → 31 → 23
    保存 / 恢复；signout 20000 且服务端确认会话 / 缓存撤销（`APP_CORS_ALLOW_ORIGINS` 修复后）；
    `pageErrors=0`、`consoleErrors=1`（仅外部 GSI）；28 张截图。
  - Desktop：最新 `dist:pack` NSIS 0.2.8（132,139,766B、fuses 校验）静默安装到
    `D:\walnut-verify\installed-final`；安装态 exe 指向 3301/5200 + CDP 9333，实际 loopback 47822
    （47821 被 ZCode 占用跳过）；`/desktop/diagnostics` 状态 / 端口尝试 / 降级 / IPC / 只读探测通过；
    OPAQUE + MFA → 首页、Policy Center 筛选 1/1、Modes / Exceptions / Simulate、备用码 UI（10 码、遮罩、
    审计 success）、signout 20000 / 受保护重定向通过；`/api/health/ready` 40400 vs 根 `/health/ready` 200
    为已记录代理路径差异；`consoleErrors=5` 均为预期环境噪声、`pageErrors=0`；12 张截图。
  - Miniapp：fresh DB / Redis DB6 / 前缀 `WALNUT_CACHE` / `NODE_ENV=development`；隔离 Policy Center 夹具
    `qrcode=1` + email `newUserSignup=1`（仅测试数据、不改产品 / seed、重启投影）；最新构建主包 1.67 MB，
    含 `pages/legal` 与个人资料年龄；真实后端 `auth-wasm` e2e 1/1（41.46s、console 0 errors、全步骤通过）；
    automator 9 张 PNG（登录 / 密码模式 / 首页 / 资料与年龄 1-150 / 设密 / 改密 / MFA 边界）；协议 URL
    构建期留空、未编造法律 URL、文字兜底与 `pages/legal` 已构建（`otp-login` 13 通过）；捕获时单测 53 文件 /
    530 passed / lint / types 通过（复审修复后快照为 54 文件 / 542 + runtime 7/25，见 §7）；MFA trusted-switch
    在当前隔离夹具下不可达（无已绑定 TOTP），以边界页 + 单测（mfa-controller 13 / mfa-flow 4 / post-login 7）
    记录，未伪造；`/auth/permissions` 40605 fallback 告警非阻断。
- **未执行（外部发布门禁）**：真机 / OS 深链 / LNA 弹窗 / SmartScreen / 微信真机、多副本部署拓扑与 staging
  演练、30 天生产观察、旧身份行 / 旧配置清理、`prepush` / push（本地 commit 已完成 26 个，未 push；复审修复
  波次在本地工作区、未提交）；见 §5，均不声称已通过。

## 5. 发布门禁与后续动作（外部运维 / 人工，未执行）

| 类别        | 门禁内容                                                                                                                                                                       | 检查单 / 证据落点                                                                                                                                                                              |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 真机 / OS   | 移动端 debug APK 真机矩阵、Keystore 重启恢复、小程序 iOS / Android 真机 / 低版本基础库 / 相机相册 / 微信扫码、桌面 OS 深链 / 原生确认 / 托盘 / SmartScreen / Chromium LNA 弹窗 | [移动端真机验收清单](./mobile-app-real-device-acceptance-checklist.md)、[三端手册](../monorepo/three-end-closed-loop-verification.md)、[WX spike](./miniapp-wxwebassembly-cap-opaque-spike.md) |
| 桌面分发    | 首个 tag 的真实更新链路（检查 → 下载 → 重启升级）、blockmap、未签名共存、安装器放行指引                                                                                        | [桌面端壳计划](./desktop-app-plan.md) §5.1                                                                                                                                                     |
| 多副本部署  | 目标拓扑 / 副本数、LB / nginx `real_ip` 与 `APP_TRUST_PROXY_HOPS`、Socket.IO Redis adapter 产品决策、staging 演练（D1–D14）、滚动发布 / 回滚                                   | [多实例就绪清单](./auth-multi-instance-readiness.md) §13                                                                                                                                       |
| 30 天观察   | 生产 Prometheus 抓取 / 告警 / 看板接线、admin native 30 天墙钟观察、周报、阈值与回滚、显式晋升 enforce                                                                         | [Runbook](../backend/permissions/runbook.md)、`deploy/monitoring/`、`auth:observation:report`                                                                                                  |
| 数据清理    | `app-password-v1` 旧行宽限期清理、旧库遗留 `app_setting` 迁移键物理清理（179363 已把迁移键回填 `sys_policy_value`，但不删旧行；运行时忽略旧行）                                | [realm 计划 §12](./auth-realm-capability-unification-plan.md)、[迁移计划](./auth-config-policy-center-migration-plan.md)                                                                       |
| 密钥 / 环境 | Phase 3 模板可选键补密文；`env-encrypted/` 变更由密钥所有者执行                                                                                                                | [env 治理计划](./backend-env-config-governance-plan.md)                                                                                                                                        |
| 提交 / 推送 | 本地 commit 已完成（26 个，`eb8ee611..b34d55f5`，未 push）；复审修复波次在本地工作区完成（未提交）；`prepush` / push / CI 未执行                                               | [三端手册](../monorepo/three-end-closed-loop-verification.md) §8、worklog 2026-12-17 节                                                                                                        |

## 6. 维护规则

1. 任何新发现若属 P0/P1（安全 / 越权 / 会话令牌失效 / 数据不一致 / 真实链路不可用），立即回到台账新建 `AU-*`
   并按决策策略升级；不得用「已关闭」掩盖。
2. 外部发布门禁执行后，把结果（含失败与回滚）追加到本页 §5 对应检查单 / 三端手册，再关闭对应发布项；
   未执行的保持「待执行」，不更新为已通过。
3. 最终统一证据已落盘在 gitignored 的 `verification-artifacts/2026-12-17-auth-closure/`；后续只更新路径与脱敏摘要，不把原始日志 / 截图 / 凭据提交进仓库。
4. 本文与台账 / 决策 / 实施报告 / 评审快照 / 工作日志冲突时，以实现证据与最新决策为准，并在同批修正。

## 7. 复审发现与修复记录（2026-12-17）

> **状态**：独立多轮复审（round1 / round2）与修复波次均已完成；修复在**本地工作区（未提交，未 push）**；
> 全部自动化最终门禁在当前树通过。三端手工截图 / `final-evidence.md` 为修复波次前基线，修复后由完整
> 自动化套件 + desktop loopback Playwright 复核，**未重拍手工三端**；外部发布门禁仍未执行。

### 7.1 复审轮次与结论

- **Round 1**：五路并行 reviewer + 独立对抗探针；发现 P1 / P2 问题（**无 P0**）；全部在本地修复波次修复。
- **Round 2**：复审 / 对抗探针复跑；发现残余问题（FunctionalGuard 完整形状 fail-closed、Redis 有界连接 /
  退出、TOTP 绑定并发唯一索引 / 迁移等），已全部修复；修复后全量自动化最终门禁全绿。
- **未处理项**：无已确认未处理 P0；遗留均为外部发布门禁（真机 / OS 深链 / LNA 弹窗 / SmartScreen /
  微信真机、多副本部署与 staging 演练、30 天生产观察、旧身份行 / 旧配置清理、`prepush` / push / 提交）。

### 7.2 修复清单（按域）

**缓存 / 投影 fail-closed**

- `APP:SETTING` getters 按 Policy Center schema 做形状校验 + failClosed 默认值；缺失 / 损坏 / 部分对象不再
  被当有效配置。
- `extractAppSettingIntoCache` 与单键投影共享 Redis 锁；投影失败时本地 fail-closed overlay + 广播 +
  有界重试（不静默留旧值）；Lua merge 保留 TTL。
- `WalnutAdminGuardFunctional` 对迁移安全键校验**完整 auth 对象 schema**：部分对象（如只含
  `{"authEnable":1}`）/ 缺字段 / 坏 JSON / 缺键一律 50301；`defaultClosed` 不再是迁移键 fail-closed 的前提；
  通用前端功能键仍保持缺省放行。
- fresh-seed 默认值仍由 Policy Center 投影提供（与 descriptor 对齐）。

**Policy Center**

- mode 读取失败返回 `readFailed` 并按 preview 基线处理（不误用候选值）。
- 部分对象：调参字段合并 descriptor 默认；安全门控字段缺失补 failClosed（不补成启用）。
- simulate 对非数组 / 嵌套非法输入返回 **40099**（不再 50000 / 放行）。
- 迁移 `179363` 回填 legacy `app_setting` 16 个迁移键：合法迁移值归一后写入；畸形 JSON / 非字符串 /
  schema 非法旧值持久化 `failClosedValue` 并告警（不跳过、不阻断）；已有 `sys_policy_value` 行优先
  （`ON CONFLICT DO NOTHING`）；UP 幂等、DOWN no-op、不删旧行。
- WeChat capability fallback 的 `newUserSignup` 改为 0（fail-closed）。

**身份 / 登出**

- identity `check` / `send-code` 复用 OTP `sendEnable`、防滥用 / 日预算、visitor 拒绝与动态限流。
- `/system/user/identity/check/:type/:purpose` 恒返回统一接受响应（无存在性 oracle），被抑制目标不发真码，
  并做同形 Redis 往返缓解计时侧信道；admin 自服务发码提示改为条件式中性文案（新增
  `app.selfService.identity.codeRequested` / `codeHint` **fallback-only** 本地 locale key，待 `sys_locale`
  补齐后自动切换）。
- keep-one 在 `update` / `updateStatus` / `unbind` / `unbindOAuth` 上共享用户级 advisory xact lock，按
  「可用凭据」判据锁内重读；`gender: null` 走受控 **40000**。
- signout 原生 CAP / Origin 豁免需核实未撤销 RT 行 + 设备匹配 + 非 cookie 通道；伪造 `x-client-type` 被拒
  （`isVerifiedNativeSessionRequest`）。

**TOTP / 备用码**

- TOTP bind 校验时间步 claim（防重放）；备用码**不能**授予 trusted device（`MfaVerified` 以 WebAuthn 恢复
  trusted，备用码路径清除 / 禁用 trusted）。
- TOTP bind 按 user / device 串行化 + 迁移 `179364` 去重并建部分唯一索引
  `uq_user_mfa_totp_device (user_id, type, device_id) WHERE type='totp'`；并发不同 ticket 仅一个成功。
- 备用码重生成加固：no-store、审计、旧码立即失效（含旧码 / 新码回归测试）。

**基础设施**

- Redis 初始连接 / `quit` / destroy 有界超时；事件总线 stop/start 竞态守卫与重连 handler 保留；运行期
  tunable 热更新后重新应用（无需重启）。
- CAP `file` 模式共享卷**不能**保证多副本互认（多副本必须 Redis；文档 / 告警注明）、TTL 校验、Redis
  超时语义修正；OPAQUE `takeStrict` 将 Redis 错误映射为 **50002**；IP 黑名单加锁 / 读改写 / 去重 / 缓存修复。
- 会话维护迁移 `179362`：`auth_refresh_token.legacy_session_cleanup_pending` 标记 + 部分索引
  `idx_rt_legacy_cleanup_pending (created_at, id)` + 游标收敛（>1000 行不漏、有限重试；普通
  `forceQuitOnline` 行不再被重放）。
- 指标 / 告警：cleanup 指标标签 `job` → **`cleanup_job`**；worker 心跳指标
  `walnut_auth_worker_heartbeat_timestamp_seconds{worker_instance, role}`（每实例 Redis 键、TTL 45s、
  api scrape 导出）与 `WalnutAuthWorkerHeartbeatMissing` / `WalnutAuthWorkerHeartbeatStale` **逐 series**
  告警；仓库内配置 `deploy/monitoring/{prometheus.yml,alerts.yml,dashboard.json}`；新增
  `monitoring-expressions.spec.ts` 校验告警表达式与标签。
- nginx `/w/v1` SSE 配置；角色 memo bypass / 失效修正；after-commit 嵌套组合修正；多实例测试关闭 scoped
  Redis client 并对非 DB0 fail-fast。

**客户端**

- admin：socket 握手带 `auth` payload，服务端 `handshake.auth` 回落 + 安全校验；identity-check 中性文案；
  `MfaVerified` 以 WebAuthn 恢复 trusted、备用码清除 / 禁用 trusted。
- desktop：剪贴板权限仅对真实 loopback origin 放行（回退 / dev 拒绝）；内部 deep-link bridge；诊断本地化；
  确定性探测测试；配置隔离。
- miniapp：WOT 事件 normalizer 应用到 MFA / password / profile / login；setup-required 会话撤销 / 清态 /
  停留登录；profile 加载失败 / dirty / reload 守卫；legal `requiresAuth:false` 守卫；keepalive 注释如实化。
- mobile：MFA 5 条路径补 `x-refresh-token` header；40102 MFA→登录页转换；secure storage flush await +
  持久化验证；新增 `/profile` 路由 / 视图 / API 与测试。

**测试与门禁**

- `test:security` 扩面 **39 → 92 specs**（最终全量 **92 files / 805 tests passed**；DB0 unchanged、无 FLUSH）；
  `auth-security-suite.drift.spec.ts` 覆盖 integration specs；命名守卫修复 roots / `int-spec` 并强制
  allowlist 归零；新增迁移 `179362` SessionMaintenanceRetry、`179363` PolicyCenterBackfill、`179364`
  TotpBindUnique 及对应 PG 集成 / 迁移测试（`session-maintenance-migration.int-spec.ts`、
  `session-maintenance-retry.pg.int-spec.ts`、`totp-bind-unique-migration.int-spec.ts`、
  `totp.bind-concurrency.pg.int-spec.ts`、`user.identity.keep-one.pg.int-spec.ts`）。

### 7.3 修复后最终验证计数（当前树快照，2026-12-17）

> 以下为复审修复后**当前树**的最终读数（gitignored 日志 / 运行输出；不写进文档站截图 / 原始日志）。

- **包级 / 架构**：server unit / architecture **348 文件通过 / 1 skipped，3477 tests passed / 1 skipped**；
  contract **153**；admin **42 files / 376**；miniapp **54 / 542** + runtime **7 / 25**；mobile **28 / 237**；
  desktop **15 / 209** + `test:loopback` **9**；tooling scripts **1259 passed / 4 skipped**；tooling release 249。
- **仓库级**：根 types **25/25**、root test **30/30**、lint **25/25（0 errors）**；format / boundaries / madge /
  syncpack / lockfile / workflows / secrets / seed / docs 门禁全绿。
- **真实 PG / Redis**：`test:security` **92 files / 805 tests passed**（DB0 unchanged，无 FLUSH）；定向
  `app-settings-merge` / `redis-lifecycle` / `policy-center.pg` **3 files / 7 tests**；变更规格
  `policy-center-app-setting` / `external-oauth` / `guard-matrix` **3 files / 73 tests**；server-e2e
  default/new **9 passed / 4 skipped**、**66 passed / 36 skipped**；迁移 179362 / 179363 / 179364 测试通过。
- **生成物**：OpenAPI hash `4ef923f6…` 未变；api-types schema hash `d779393a…` 未变；auth manifest
  `sourceDigest=sha256:76c50924…`、`handlers=258` / `controllers=58` / `missing=0` / `allZero=true`。
- **修复前基线（仅历史对比）**：server 339 文件 / 3340 passed + 1 skipped、admin 328、miniapp 530、
  desktop 198 + loopback 4、mobile 207、tooling 1256 / 4 skipped、`test:security` 39 / 321、
  manifest `sourceDigest=sha256:7502bab5…`；这些不再是当前口径。

### 7.4 三端证据与外部边界

- 三端手工证据（Web 28 / Desktop 12 / Miniapp 9 截图与各自 `final-evidence.md`）为 2026-12-17 修复波次前
  采集的**基线**；`verification-artifacts/2026-12-17-auth-closure/README.md` 已如实标注，不声称手工三端在
  修复后重拍。
- 修复后验证以完整自动化最终门禁（`test:security`、server-e2e、迁移测试、各包单测 / 架构）+
  desktop loopback Playwright（`test:loopback` 9）复核。
- **外部发布门禁仍未执行**：真机 / OS 深链 / LNA 弹窗 / SmartScreen / 微信真机、多副本部署与 staging 演练、
  30 天生产观察、旧身份行 / 旧配置清理、`prepush` / push（本地 26 commits 已提交、复审修复波次未提交）。

## 8. 2026-12-18 夜间复核与修复追加

> **定位**：2026-12-18 夜间对 `main` @ `72986db6`（已含 2026-12-17 全部复审修复）做了独立架构 / 安全 / 账目复核，并在工作区完成当夜修复与文档收口。详细证据在 gitignored 的
> `verification-artifacts/2026-12-18-overnight/`：`reports/auth-architecture-review.md`、`auth-residual-backlog-roi.md`、`auth-security-review.md`、`auth-fix-report.md`、
> `db-data-planes-and-demo-report.md`、`db-data-planes-report.md`、`deploy-integration-report.md`、`dependency-upgrade-report.md`、`docs-final-gates-report.md`。本节只写长期口径，**不写会腐烂的计数**；**未执行**外部发布门禁。

### 8.1 新发现（P0：0；未沿用旧「无 P0/P1」结论）

- **P1（3）**：F-01 Policy Center 控制面 `effective` / `simulate` / 管理面读丢失 `auth_client_policy` 的 `readFailed`；F-02 永久 IP 黑名单读失败 / 坏缓存时静默清空（fail-open）；AUTH-SEC-01 生产 env 模板为 `observe` 且缺 manifest，与 fail-closed 启动闸冲突（受控部署会启动失败，人工豁免则把生产推入 observe）。
- **P2**：F-03 非法 client-policy 字段回落宽松默认；F-04 JWT / refresh 的 `status` / `shareToken` 不消费 `readFailed`（与 D-05 口径 / kernel 风险表冲突）；F-05 pre-auth Device / Sign 固定读 `(admin, admin-web)` 且 `require_device` / `require_sign` 对启用端恒不可关；F-06 策略定义多处复制漂移、simulate `configured` 恒 true、whitelist `failClosedValue` 违反 schema；F-07 R3 / S3 旧残留漏账 + 提交状态口径过时；AUTH-SEC-02 生产启动闸接受 `entry`，但 `entry` 下 access 级只 observe；AUTH-SEC-03 app realm 策略读失败时 MFA 回落 `requireMfa=false`；AUTH-SEC-04 自助角色 / roleMode 切换无审计。
- **P3**：F-08 缺 realm 默认 admin / MfaGuard 缺策略服务 fail-open；F-09 大文件与 `@Optional` 边界债务。
- **账目**：`R3-B*/S3-*` 漏账归并见 [台账](./auth-module-audit-2026-12-15-ledger.md) §8.3；`R3-B2-W-03`（RT `expired_at WHERE revoked=false` 部分索引）登记为**开放 P3**，本轮不加迁移；「无开放工程行」口径更正为「无开放 P0/P1/P2 工程行；保留 P3 登记」。

### 8.2 本轮已修 / 已处理（工作区，未提交）

- **AUTH-SEC-01 / 02（已修复并复核）**：生产 env 模板改为 `AUTH_ADMISSION_MODE=all` + `AUTH_ADMISSION_COVERAGE_MANIFEST=/app/auth-admission-coverage.json`（只改非密钥键，未轮换密钥；`allChecksPass=true`）；生产启动闸只接受 `all` / `default-deny`，`entry` 与 `observe` 一样需显式限时豁免；`deploy.yml` 解密后 preflight 断言「all / default-deny + manifest 非空 + 正常路径无 observe 豁免」，临时回滚只允许手动 `workflow_dispatch` + `allow_auth_observe_exemption=true` + env `AUTH_ALLOW_OBSERVE_IN_PROD=1` + `observe|entry`，自动 release / tag 永不豁免（preflight 分支矩阵 27/27、actionlint / shell 静态校验通过）；`configuration.md` / `runbook.md` / `env-management.md` / `backend/modules/auth.md` / `database-and-api-changes.md` 同步为「生产 all → default-deny；entry 仅 stage / dev 或限时豁免」；config/env 定向 3 files / 55 tests passed。**未在线上实跑**。
- **F-01 / F-02 / F-03（已修复并验证）**：见 [台账](./auth-module-audit-2026-12-15-ledger.md) §8.2；`AuthClientPolicyService` 透出 `readFailed`（`effective` 的 client-policy 项 `source='read-failed'` + 顶层 `readFailed`；`simulate` 基线读失败 50301；管理面 read/list 与写前读 50301 不写库）、IP 黑名单 deny-all 哨兵 `['*']` + LKG / 受控 `50301`、非法 client-policy 关键字段 fail-closed（`allowedLoginChannels→[]`、`requireMfa/requireMfaSetup→true`）；定向单测通过，读数见 `reports/auth-fix-report.md`。
- **AUTH-SEC-04（已修复并验证）**：新增 auth audit 事件 `ROLE_SWITCH` / `ROLE_MODE_SWITCH`（`role_switch` / `role_mode_switch`），`user.me.controller` 成功 + 失败均 emit（actor / userId / realm / ct / sid 与 from→to；失败带 `errorName`）；`user.me.controller.spec` 3 tests passed。**仅结构化 auth audit 日志**，未加 operate-log、不写 `sys_log_operate`；直接调用 service 不经审计。
- **F-08（局部修复并验证）**：`PolicyCenterService.assertAdminActor`、`AuthClientPolicyAdminService.assertAdminRealmActor`、`assertDisableAllowed` 不再缺省 admin（缺 realm / null → `40105`）；`MfaGuard` 缺 `AuthPolicyService` 的 fail-open 仍未改（下轮 / 登记）。
- **F-07**：台账 §8 补记 + 提交状态 / 分支口径更正 + `R3-B2-W-03` 登记。
- **文档 / 数据平面 / 依赖**：ADR 0050 / 0051 登记、postgresql 数据平面章节、roadmap 客户端 SDK 两页与入口、发版接入（release 打包 demo bundle、deploy 顺序化 `demo-to-prod` dry-run → `--apply` + preflight）、依赖升级与验证均在本轮工作区；门禁读数见 `reports/docs-final-gates-report.md` / `dependency-upgrade-report.md`。

### 8.3 未处理 / 登记（不计为已关闭）

- **AUTH-SEC-03**：本轮不改代码 / 不改既有契约；登记待所有者裁决（app realm 策略读失败时 MFA floor 是否改 fail-closed）。
- **F-04**：维持 D-05 既有取舍（登录入口 / 注册 / 扫码与 CAP 等义务面 fail-closed；登录后 JWT / refresh 的 `status` / `shareToken` 读失败仍回落默认），**不写成已实现 fail-closed**。风险：`auth_client_policy` 读失败窗口（表缺失 / 瞬时错误 / 迁移窗口）内，已停用端的旧 AT / 旧 RT 可能继续被接受；失败不写缓存、恢复即生效；由 `auth_policy_error_total` 告警覆盖。口径已同步到 [kernel 风险表](./auth-kernel-refactor-plan.md) 的 2026-12-18 更正；后续若要严格 40122 另批改代码与测试。
- **F-05 / F-06（仅补 IP `failClosedValue` 断言；simulate configured + whitelist schema 漂移 + 179363 drift 未做）/ F-09 / F-08 的 `MfaGuard` 部分**：登记下轮 / 后续整理。
- **`R3-B2-W-03`**：开放 P3（低 ROI），本轮不加迁移，待所有者裁决 / 随下一次 auth 迁移。
- **未执行**：真实 PG/Redis 全量 `test:security`、四端真实回归（除非 e2e 报告明确完成范围）、线上发版与 Demo 数据平面首次 apply、`auth:manifest` 最终重生成（工作区 auth / deps 改动后由 lead 统一生成）、`prepush` / push / CI。

### 8.4 本轮实际状态

- 提交状态：`main` @ `72986db6`（含 2026-12-17 全部复审修复），`origin/main..HEAD` 领先 128（2026-12-18 夜间读数）、未 push；**2026-12-18 夜间改动在工作区、未提交**。
- 修复验证（纯单测；**未跑 PG/Redis 集成、e2e、真实部署**）：定向 23 files / 360 tests passed；架构 21 files / 221 tests passed；config/env 3 files / 55 tests passed；`types:check` / eslint exit 0（1 既有 warning）；日志 `logs/recovery-auth.log`。
- 生成物：`apps/server/auth-admission-coverage.json` 的 committed digest 已过期（`76c50924…` → 当夜现算 `e9e17191…`，`handlers=258` / `controllers=58` / `missing=0` / `allZero=true`）；本轮未改该文件，由 lead 发布前统一 `pnpm walnut auth:manifest` 重生成并跑 `auth-manifest.committed.spec.ts`。
- 文档门禁：`lint:docs-refs` / `lint:adr` / `lint:doc-ts` / `lint:doc-budget` / `build:docs` / 变更文档 `oxfmt --check` 的最终读数见 `reports/docs-final-gates-report.md`。
- 其余验证与未验证边界见 `reports/auth-fix-report.md`、`reports/db-data-planes-and-demo-report.md`、`reports/db-data-planes-report.md`、`reports/deploy-integration-report.md`、`reports/dependency-upgrade-report.md`、`e2e/`；不把未跑的写成通过。
