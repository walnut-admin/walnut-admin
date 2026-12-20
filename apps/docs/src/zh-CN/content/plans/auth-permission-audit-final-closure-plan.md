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
> **2026-12-19 Round2 状态**：round2 修复、依赖升级、sign SDK 试点与数据平面改动已并入 `main` @ `192f323c`
> （集成后 clean、**未 push**）；Round2 已修 / 已关闭项、验证与剩余见 **§9**。最终 HEAD 的 e2e 复跑结果由
> 最终 e2e Agent / lead 另行更新，本页不声称。
>
> **2026-12-18 状态更正（历史）**：§1–§7 的「分支 `feat/auth-module-audit` / 26 commits / 复审修复未提交」是 2026-12-17 当时快照。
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

> **2026-12-19 Round2 更新**：以下为 2026-12-18 夜间收尾的历史口径。其中 **F-04 / F-05 / F-06 / F-08（`MfaGuard` 部分）/
> AUTH-SEC-03 / `R3-B2-W-03` 已在 Round2 修复或关闭**；`audit:check` 基线、F-09、monitor 40099 等剩余项以 **§9** 为准。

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

## 9. 2026-12-19 Round2 收口

> **口径**：本节是 round2 的最终收口记录；§8 的问题清单与未处理登记是 2026-12-18 夜间口径，已被本节更新
> 的部分不再代表当前状态。**不写会腐烂的总数**：逐项测试命令、日志与读数见 gitignored
> `verification-artifacts/2026-12-18-overnight/reports/`（尤其 `integration-round2.md`、
> `auth-failclosed-round2-report.md`、`auth-policy-round2-report.md`）与 `reports/final-round2-summary.md`。

### 9.1 修了哪些（Round2）

| 项                                                    | 结果                                     | 要点 / 证据                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ----------------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **F-04**                                              | **已 fail-closed（取代 D-05 接受风险）** | AT 校验、refresh 轮换、`isShareTokenAllowed` 全部消费 `resolveWithMeta.readFailed`：读失败 → 受控 **40122**，先于 shareToken / 身份一致性与任何写腿；读失败不写 60s 缓存，恢复即回源。见 `auth-failclosed-round2-report.md` §3.2。**剩余边界**：登录入口 → `shared.service.generateAuthTokens` 的签发仍用 `resolve()`，入口 `evaluateLoginEntry` 已 40122，但入口与签发之间瞬时失败窗口未消除（另批）。                                                                                                                                                                                                                                          |
| **F-05**                                              | **已修复**                               | pre-auth Device / Sign 按合法声明端读 `(realm, clientType)` 策略行；缺失 / 非法声明回落 `(admin, admin-web)`；启用端由 validation 强制 `requireDevice && requireSign`，admin UI 启用态锁定并说明；`requireSign=false` 字段点名修正。见 `auth-policy-round2-report.md` §1。                                                                                                                                                                                                                                                                                                                                                                       |
| **F-06**                                              | **已修复**                               | simulate `configured` 与真实 capabilities 同源；whitelist `minItems` 1 → 0，`failClosedValue=[]` 合法且 = 全部拒绝；新增 179363 16 键默认 / failClosed drift 守卫；catalog 版本递增。历史迁移冻结偏差（`ipBlackList='[]'`、whitelist 迁移 minItems=1）登记不改。见报告 §2。                                                                                                                                                                                                                                                                                                                                                                      |
| **F-08（剩余）**                                      | **已修复**                               | `MfaGuard` 缺可选 `AuthPolicyService` 时全 realm `requireMfa=true` / `requireMfaSetup=true` / `visitorExempt=false`；正常装配下 app 显式 `require_mfa=false` 仍放行。                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **AUTH-SEC-03**                                       | **已修复**                               | app realm 策略读失败 MFA fail-closed：读失败 / 未装配 / 非法快照时所有 realm 要求 MFA + setup、visitor 不豁免；未绑 → 40114、已绑未验证 → 40115；`REALM_POLICY.APP.policyFailureMode` 仍为 `floor`（MFA 作为独立安全底线例外，已在 contract 注释说明）。                                                                                                                                                                                                                                                                                                                                                                                         |
| **`R3-B2-W-03`**                                      | **已关闭**                               | 新增日期型结构 migration `20261219-RefreshTokenActiveExpiredIndex.ts`：`idx_rt_active_expired ON auth_refresh_token (expired_at) WHERE revoked = false`；历史 34 个 migration 未改；隔离库全量 migrate / 索引 / 回滚幂等 / EXPLAIN 断言通过；`lint:db-migrations` 为 legacy 34 / 新增 1。**持久 Demo 库建于该迁移之前（34 口径），要使用需补跑 `migration:run`**。                                                                                                                                                                                                                                                                               |
| **相邻修复（非 auth 审计项）**                        | 已落地                                   | CORS 契约头 `X-Sign-Mode` / `X-Sign-Key-Id` 进 `RequestHeaders`（`cors-sign-headers-round2.md`）；QR 信任写腿 / 交换腿 touch `last_active_at`（`qr-trust-round2.md`）；mobile F1 CORS / F2 风险锁 / F3 + F3-R MFA 状态机与 step-up 标记 / F4 logcat 脱敏（`mobile-defects-round2.md`、`cors-sign-headers-round2.md`）；desktop loopback 摘要请求自带桌面 UA（`desktop-loopback-round2.md`）；`--privacy redact` 真实 apply 与两处 bug 修复、持久 Demo 库（`db-demo-finalization-round2.md`、`backend/postgresql.md`、ADR 0050）；`@walnut/sign-sdk` 试点（`sign-sdk-round2.md`、ADR 0051、roadmap/client-sdk）；依赖升级（`deps-*-round2.md`）。 |
| **F-01 / F-02 / F-03 / F-07 / AUTH-SEC-01 / 02 / 04** | 维持已修复 / 已处理                      | 2026-12-18 已落地；Round2 集成回归无回退。最终状态逐条见 [台账](./auth-module-audit-2026-12-15-ledger.md) §9.2。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

### 9.2 测试与验证

- **集成回归（最终 HEAD `192f323c`，工作树 clean）**：`pnpm build`、`pnpm types:check`、`pnpm test`、
  `pnpm walnut auth:manifest`（幂等）、`pnpm walnut lint:db-migrations`、`pnpm walnut build:docs`、
  `pnpm walnut format:check` 均通过；`auth:manifest` 最终 digest 见 `integration-round2.md` §4。**未在线上 / 生产执行**。
- **auth round2 定向证据**：F-04 / F-08 / AUTH-SEC-03 的定向与扩大单测、contract 测试、types / eslint 见
  `auth-failclosed-round2-report.md` §4；F-05 / F-06 / R3-B2-W-03 的 server / admin 定向测试与隔离库迁移验证见
  `auth-policy-round2-report.md` §4。**真实 PG/Redis 全量 `test:security` 未在 Round2 重跑**；`R3-B2-W-03`
  的隔离库迁移测试是真实 PG 验证。
- **真实端回归（Round2，按报告边界）**：Web OTP（邮箱 / 手机，仅 root；短信码读取为测试钩子）、WebAuthn 绑定 / 登录 /
  解绑与备用码、QR 跨端（非相机扫码）、Desktop 安装态与 loopback 一键登录、Android mobile APK 均已由各自报告
  记录；**均未替代真机矩阵 / LNA / SmartScreen 等外部发布门禁**。最终 HEAD 的 e2e 复跑由最终 e2e Agent 记录。
- **文档门禁**：本轮文档更新后 `lint:docs-refs` / `lint:adr` / `lint:doc-ts` / `lint:doc-budget` / `build:docs` /
  变更 md 的 `oxfmt --check` 读数见 `reports/docs-round2-final-report.md`。

### 9.3 剩余 / 未决（不写成已关闭）

1. **F-09 结构性债务仍未做**：大文件 / 多副本 / `@Optional` 依赖边界未做结构重构；179363 的 drift spec 只是机械守卫，
   不等于完成重构。建议单独立结构整理批次。
2. **`monitor/user/state` 40099 根因未修**：由 trust 写腿（`updateTrustedStatus(true)` 同步记 `lastActiveAt`）与
   QR exchange 同事务 touch `last_active_at` 兜底；Web 心跳失败仍会存在，建议另立项跟踪根因。见 `qr-trust-round2.md`。
3. **`audit:check` 基线 GHSA vite 未清**：deps round2 在 worktree 与 `496d8cca` 基线都实测 exit 1，仍有未覆盖的
   `GHSA-p4f5-76q4-ffq7 / vite [critical]`（`apps/docs` 的 VitePress 1.6.4 锁定 vite 5.4.21，不在本批可升范围）；
   本批未新增例外、未改 `audit-baseline.json`，**未写成已清**；集成阶段未重跑 `audit:check`。后续由 docs / 安全 owner
   评估升级 VitePress / vite 或按三档登记例外并更新快照。
4. **WebAuthn 审计小缺口**：绑定无专用 `AuthAudit` 事件、`mfa_verify` 无 factor、失败不产生 `AuthAudit`（解绑有
   `mfa_credential_unbind`）；观察项，建议另立项补。
5. **重复 signout → 40102**：每次退出后多一次重复 signout 返回 40102（非阻断）；OTP 仅 root 有 email / phone 绑定
   （admin / developer 无，未改数据）。见 `e2e-webauthn-round2.md`、`e2e-otp-round2.md`。
6. **F-04 残余窗口**：入口 → 签发路径的 `resolve()` 未切 `resolveWithMeta`（见 §9.1）。
7. **历史迁移数据**：179363 曾把非法 `ipBlackList` 落为 `[]`（新 registry 的 failClosed 为 `['*']`）；不擅自改历史迁移或
   生产数据，排查 SQL 见 `auth-policy-round2-report.md` §2.3，由数据 owner 决定是否人工纠正。
8. **全仓 `pnpm lint` 仍非全绿**：`@walnut/scripts#lint` 基线 92 errors（round2 之前既有，见 `integration-round2.md` §6），
   其余 workspace 通过；不在本轮扩面修复。
9. **外部发布门禁仍未执行**：真机 / OS 深链 / LNA / SmartScreen / 微信真机、多副本部署与 staging 演练、30 天生产观察、
   旧身份行 / 旧配置清理、`prepush` / push / 真实发版与 Demo 数据平面线上首次 apply。`auth:manifest` 已由集成批次
   重生成并幂等验证。
10. **数据平面边界**：`--privacy redact` 已在隔离库真实 apply；`--target-dsn` 不自动识别 production、无来源标记 /
    防回环靠「发版只走 bundle」、持久 Demo 库无可登录账号且 `shared_area` 为空、Demo 库为 34 migration 口径等见
    `db-demo-finalization-round2.md` 与 `backend/postgresql.md`；`--privacy keep` 真实 apply 未做。

### 9.4 提交状态

- `main` @ `192f323c`：round2 代码 / 依赖 / sign SDK / 文档改动已集成并 clean，**未 push**；`prepush` / CI 未跑。
- 本页 §9、台账 §9、kernel 风险表、`backend/modules/auth.md` / `request-security.md` 等长期文档更新与
  `verification-artifacts/` 报告由 lead 统一提交；原始日志 / 截图 / 凭据不提交。
- 最终 HEAD 的 e2e 复跑结论由最终 e2e Agent / lead 更新；本页不代替其读数。

## 10. 2026-12-19 Round3 收口

> **口径**：Round3 代码 HEAD **`28f339fd`**（`fix(miniapp): revoke session on logout before local clear`；父 `9bef81e9` 为 admin session 自等待修复；本地 `main`，未 push）；真实回归报告采集于 `8e368ca9`（Desktop 含工作树 `ensureSignMaterial` 修复，该修复现已在 `9bef81e9`）；**miniapp 登出修复**真实验证于 `9bef81e9` + 工作树修复，现已提交 `28f339fd`；文档改动仍为工作树待 lead 提交。
> 本节是 Round3 最终记录；§9 剩余项中被本节关闭 / 改写的以本节为准。逐项命令 / 日志 / 读数见 gitignored
> `verification-artifacts/2026-12-19-round3/reports/`（`remaining-issues.md`、`crypto-prefixes.md`、`request-layer-implementation.md`、`sign-headers.md`、
> `e2e-round3-web.md`、`e2e-round3-desktop.md`、`e2e-round3-mobile.md`、`e2e-round3-miniapp.md`、`pg19-upgrade.md`、`audit-vite.md`、`desktop-size.md`、
> `cache-keyv-recheck.md`、`final-round3-summary.md`）。

### 10.1 修了哪些 / 关闭哪些（Round3）

| 项                                         | 结果                                               | 要点 / 证据                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------ | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `monitor/user/state` 40099（§9.3.2）       | **根因已修**（服务端；无 schema 迁移）             | 指纹摘要与设备身份模型冲突：`visitor_id` 全局唯一 + 旧 `updateState` 把 visitorId 当归属硬校验 → 同指纹新 DEVICE_ID 永久 40099；改为本设备有行保留首次 visitorId、指纹已属他设备时用 `unbound-device:<deviceId>` 占位建行、23505 重试一次；不改 schema / DTO / 客户端。monitor 20/20 + 定向 9 files / 91；真实 Web 40099=0、Desktop 17×20000、DB 占位行 16。**未做** schema 去唯一（见 §10.3）。                                                                                                                                                                |
| 重复 `signout` → 40102（§9.3.5）           | **根因已修**（admin；服务端语义保留）              | `FORCE_QUIT` 回调再次 `Signout()`；改 `Signout(false)` 本地清理 + 单飞闸（同一轮登出共享 Promise；结束 / 失败后复位）+ `force-quit.ts` 纯策略；服务端 40102 仍真实。admin 定向 6/6；真实 Web 40102=0（三次 20000 + probe 1 次）、Desktop signout 恰 1 次 20000 / 40102=0；mobile 40102=0。**miniapp 另有既有缺陷，已另修并真实验证**（见 §10.2；`miniapp-signout-fix.md`）。                                                                                                                                                                                    |
| WebAuthn / 备用码审计（§9.3.4）            | **加法修复**                                       | 新增 `mfa_credential_bind` / `reauth_verify`；`mfa_verify` 成功与失败带 `factor`（totp / webauthn / backup_code / password / otp / unknown）；失败备用码 / 失败再认证 / WebAuthn 失败入 AuthAudit；ticket 携因子（旧 boolean 兼容为 unknown）；无敏感值。含在定向 9 files / 91；真实 Web 15 事件、敏感键命中 0。未做未登录入口失败审计 / 指标 factor（见 §10.3）。                                                                                                                                                                                              |
| **F-04** 残余（§9.3.6）                    | **已关闭**                                         | `shared.service.generateAuthTokens` 改 `resolveWithMeta`：`readFailed` ⇒ **40122**，先于所有写腿；+1 单测（含定向 9 files / 91）。不再有「入口成功 → 签发瞬时回落默认」窗口。                                                                                                                                                                                                                                                                                                                                                                                   |
| **F-09**（§9.3.1）                         | **部分**                                           | 新增 `optional-dependency-boundary.drift.spec.ts`（4 文件 / 12 个 `@Optional` 依赖登记 + `missingBehavior` / failClosed 判据；新增未登记 / 过期都红）；不改运行时。大文件拆分（policy-center 2452 / registry 1486 / auth-policy 1214 / client-policy 847 / sign.guard 553 行）**未做**，仍开放。                                                                                                                                                                                                                                                                |
| 存储 / 加密前置                            | **已修 4 项**                                      | 服务端 `sign.cache` debug 日志脱敏（只记 deviceId + payload length；5 tests；`a7a59a48`）；响应解密 fail-closed（`ResponseDecryptError`；`/sign/aes-key` 自愈保留；6 + 4 tests；`178f7008`）；Web vault 初始化竞态（IDB 单事务二次 get + 条件 put；5 tests；`babbf722`）；40011 自愈（request 层新旧路径；预算 1；重放 plainBody 重新加密）。**未做**：`extractable` / 密钥对单记录 / 存储 v2 / 小程序旧明文迁移。                                                                                                                                              |
| request 层 / 签名头 v1                     | **已落地**（admin 接入；mobile / miniapp 仍原链）  | ADR 0052（Accepted）：`@walnut/request` @ `packages/business/request`，业务层与 platform-any / web 同级、不新增 platform tag；SessionPort 归业务层、零 import 认证 / 签名 SDK；40102-rotate / 重放预算 / 陈旧守卫 / 40122 兼容 override / `USE_LEGACY_INTERCEPTORS` 回滚。native 签名头 `X-Sign: v1.<kid>.<hmac>` + `X-Nonce` + `X-Timestamp` 三头，服务端双解析 + 旧五头兼容窗口。真实读数见 §10.2。                                                                                                                                                           |
| `audit:check` 基线 GHSA vite（§9.3.3）     | **已清**                                           | `vitepress>vite: 6.4.6` override + `peerDependencyRules`；删除 9 条例外（8 vite + 1 esbuild）与 `vite@5.4.21` trustPolicyExclude；未加新例外 / 未改基线。`audit:check` exit 0：命中 4 / 例外 4 / 待处理 0 / 快照 0（`audit-vite.md`、`dependency-security.md` §6）。                                                                                                                                                                                                                                                                                            |
| `@walnut/scripts` lint 92 errors（§9.3.8） | **已清**                                           | 26 文件 autofix + 手工；scripts lint 0 error；tests / types 全绿；`df6005ff`。报告时全仓 lint 仅余 `@walnut/server#lint` 4 errors（其它 Agent 文件；未复跑全仓）。                                                                                                                                                                                                                                                                                                                                                                                              |
| PG 18.6 → 19.0（dev）                      | **已切换**                                         | dev 5432 Docker `postgres:19-alpine`（19.0，GA 2026-11-19）；17 库恢复 + 逐库对比；`walnut_pg` 31 → 35 迁移；22/22 smoke；最终 PG19 再恢复演练通过；旧镜像 / 卷保留可回滚；e2e / CI 5433 仍 18.6 作对照 / 回滚；**生产未升级**。                                                                                                                                                                                                                                                                                                                                |
| 桌面瘦身                                   | **已落地**                                         | 安装 `378.97 → 323.28 MiB`（-14.70%，529 文件）；NSIS `126.02 → 111.17 MiB`（-11.79%）；`app.asar` 2.38 → 0.96 MiB；locales 55 → 2；admin dist 506 文件、剔除 `.gz` / `.br` / `.d.ts` / source map；Electron 壳仍占 94–96%（约 95.7%），无法靠打包配置到 300 MiB 以下；opt-in 再评估。                                                                                                                                                                                                                                                                          |
| 缓存依赖                                   | **复核完成；未升级**                               | 截至 12-19 10:30 +08：`cache-manager` 7.2.12 已发布但 24h 龄期至 12-20 08:39:48 +08 未满；8.x 未发布；`@keyv/redis` 6.2.0 已满龄但原生 keyv 6 要等 cache-manager 8；当前保持 `cache-manager 7.2.9` / `@keyv/redis 5.1.6` / keyv 5.6.0。12-20 08:40 后路径 A（只升 7.2.12）或 B（过渡组合，已实测通过）；详见 `cache-keyv-recheck.md`。                                                                                                                                                                                                                          |
| auth-sdk / 存储加密                        | **未落地**                                         | auth-sdk 原型 5 files / 55 tests 当时全绿 → 已暂停并移出 workspace（登记面 0 diff）；`crypto-sdk` / `storage-sdk` 未创建，仅 [计划](./storage-crypto-sdk-plan.md) + [行业调研](../industry-research/storage-crypto-sdk-research.md)；待用户拍板 D1–D14。                                                                                                                                                                                                                                                                                                        |
| miniapp 页面登出仅本地（新发现，既有缺陷） | **已修复并真实验证**（miniapp；已提交 `28f339fd`） | 根因：`performSignout()` 先 `clearAuthSession()` 再 `void signout()` → 无 `x-refresh-token` → `@WalnutAdminGuardCapFree('native')` 无法核实原生会话 → CAP 40117 → 未进 `JwtRefreshGuard` → 0×40102、AuthAudit 0、RT `revoked=false`；不是 v1 / 双解析引入。修法（仅 miniapp）：`signout()` 在首个 `await` 前同步快照 AT / RT；`signoutAPI` 显式带 `x-refresh-token` / `Authorization: Bearer`；`performProfileSignout`：先 `signout()` 快照 → 同步清本地 → `reLaunchToLogin()` → 后台 best-effort；无凭据不发请求（清态后幂等 no-op）；未改 server / 其他端点。 | 真实 DevTools（`9bef81e9`，12:41）：`POST /w/v1/auth/signout` 恰 **1 次 HTTP 200**、触发后 **0 次 CAP**、`AuthAudit signout/success=1`、`User logout completed=1`、`Transaction commit AuthController.signout=1`、窗口内 `Cap Refresh Required` / 40102 / 40117=0、DB miniapp RT `revoked=true`、clone 内 `miniapp_active=0`；miniapp 全量 **56 files / 559 tests**（+2/+16）、types / lint / format / 构建（主包 1724.4 KB）、runtime login+profile 2 files / 14 tests 通过。**边界**：DevTools 非真机 / 真实触摸；CDP 不支持 `Network.getResponseBody`，未直接读到响应体 20000（以 HTTP 200 + 审计 + DB + 无 40102/40117 证明）；未模拟断网、未重跑完整 `test:weapp` / 全量 `test:runtime`、并发登出 / 多设备 / 40109 未真实复测；改动已提交 `28f339fd`。见 `miniapp-signout-fix.md`。 |

### 10.2 测试与验证（Round3 最终）

- **Web 真实回归**（新 request 管线）：**28/28**；signed-request-probe **4/4**；`analyze-round3-evidence` **7/7**、`failed=[]`；monitor 40099 **0**（62 次心跳全 20000）；signout / 40102：三账号各 1 次 20000 + probe 1 次 20000，**40102=0**；服务端 `signature verified` **116**、0 rejected / 40112 / 40113；AuthAudit 15 事件、敏感键命中 0。
  **真实阻断**：首跑 `ensureSignMaterial(false)` 自等待死锁 → 卡 splash；`9bef81e9` 修复（已有 aesKey 时只读 `getSignAesSecretKey \|\| null`，不调 `SingletonPromiseSign()`）+ 4 回归测试后 28/28；legacy A/B 未执行（开关始终 false）。
- **Mobile 真实回归**（AVD + 新 APK）：冷设备全链路 PASS（login=mfa → MFA → profile GET/PUT → refresh → 冷启动 restore → signout）；真机抓包 v1 4/4、无 `X-Sign-Mode` / `X-Sign-Key-Id`；40112 / 40113=0；旧 APK（旧五头）对最终 server 全链路 PASS（`--allow-legacy` 4/4，strict 4/4 预期拒绝）；F4 logcat 10 项全 0；monitor N/A；signout 恰 1 次 20000、40102=0。
- **Desktop 真实安装版**（修复版）：NSIS `116,578,320 B / 111.18 MiB` 安装到 `D:\walnut-verify\round3-final`（529 文件 / 323.30 MiB）；CDP **18/18** + 关联 **12/12**；monitor 17×20000、40099=0；signout 1×20000、40102=0；验签 **21** verified、0 rejected / 40112 / 40113；loopback + 健康 5/5；Policy Center / OPAQUE+TOTP / 受保护路由重定向通过。首包（缺 `ensureSignMaterial` 修复）失败并归档 `pre-fix-build/`；修复后重建 admin + desktop 才通过。跨端一键登录 NOT RUN。
- **Miniapp 真实回归**（DevTools）：`auth-wasm` **1/1**、capture **10/10**（9 PNG、0 console error）、v1 **12/12**、服务端 native verified **52** + 浏览器 **30**、40112 / 40113 / 40099=0；QR 第 2 次 33 checks / 30 ok + 3 已知脚本误报（pass2 免 MFA 直达 `/home`）。**signout 既有缺陷已修复并真实验证**（`miniapp-signout-fix.md`）：`POST /w/v1/auth/signout` 恰 1 次 HTTP 200、触发后 0 次 CAP、`AuthAudit signout/success=1`、`User logout completed=1`、`Transaction commit AuthController.signout=1`、窗口内 `Cap Refresh Required` / 40102 / 40117=0、DB miniapp RT `revoked=true`、clone 内 `miniapp_active=0`；miniapp 全量 56 files / 559 tests、types / lint / format / 构建（主包 1724.4 KB）、runtime login+profile 2 files / 14 tests 通过。边界：DevTools 非真机、CDP 未直接读到响应体 20000、未模拟断网、未重跑完整 `test:weapp` / 全量 `test:runtime`；改动已提交 `28f339fd`。
- **PG19**：18.6 → 19.0；17 库恢复对比；`walnut_pg` 31 → 35 迁移；22/22 smoke；最终 PG19 再恢复演练通过；回滚未触发；e2e 5433 仍 18.6、生产未升级。
- **其它**：audit:check exit 0（4 / 4 / 0 / 0）；scripts lint 0 error；桌面 323.28 MiB / NSIS 111.17 MiB / Electron 壳 94–96%；cache 保持 7.2.9 / 5.1.6；定向单测见台账 §10.3。
- **文档门禁**：本轮文档更新后 `lint:docs-refs` / `lint:adr` / `lint:doc-ts` / `lint:doc-budget` / `build:docs` / 变更 md `oxfmt --check` 的最终读数见 `reports/docs-round3-final-report.md`（gitignored）。

### 10.3 剩余 / 未决（不写成已关闭）

1. **miniapp 登出修复的残余边界**：已修复并真实验证（`miniapp-signout-fix.md`），但仍是 DevTools automator + 页面方法（非真机 / 真实触摸）；CDP 不支持 `Network.getResponseBody`，未直接读到响应体 20000（以 HTTP 200 + 审计 + DB + 无 40102 / 40117 证明）；未模拟断网、未重跑完整 `test:weapp` / 全量 `test:runtime`、未做并发登出 / 多设备 / 40109 真实复测；`apps/miniapp` 5 M + 3 new 改动**已提交 `28f339fd`**。
2. **F-09 结构债务**：大文件拆分 / 去重未做；本轮只落边界登记 + drift spec。
3. **monitor schema 方案**：`visitor_id` 去全局唯一（新 migration / entity / schema / 迁移边界 / 隔离 PG / auth manifest）未做；占位行房间指纹限制 / 心跳 `visitorId` 可选 / 40099 观测未做。
4. **WebAuthn / 备用码审计残余**：未登录入口失败审计、`/auth/mfa/verify` 指标 factor 仍 unknown、未改 `sys_log_auth`。
5. **request 层未覆盖的真实 E2E**：多标签 40102-rotate、40011 / 40012 注入、40122、陈旧守卫、legacy A/B；miniapp / mobile 未接入；`./fetch` 适配器 / notify 去重窗口未做。**后续（2026-12-19）**：`40122` 已裁决为 capability-denied（admin 删除 legacy override；旧回滚拦截器保留 legacy 终态窗口）；同端新设备默认 `replace`（`same_client`）见台账 §11。
6. **存储 / 加密前置残余**：`extractable=true`（**未改**；建议先做新安装 vault 主密钥 non-extractable 方案 A，设备 RSA 私钥方案 B 另专项）、密钥对单记录 / 原子写、存储 v2 / AAD / kid / rotation、小程序旧明文迁移、cache 面日志门禁、真实浏览器多标签。
7. **auth-sdk 仍调研 / 暂停未落地**；认证编排 A1 / A2、日志 L1+ 未开工；存储 / 加密 / 密钥 SDK 只有计划（未创建）。
8. **缓存**：cache-manager 7.2.12 龄期未满（12-20 08:39:48 +08 后）；cache-manager 8 未发布；升级后按 `cache-keyv-recheck.md` §7 重放。
9. **全仓 lint / format**：报告时仅余 server lint 4 errors / 3 个非 scripts 文件未格式化（其它 Agent 并发改动）；未复跑全仓，以 lead 合并前实跑为准。
10. **外部发布门禁**：真机 / StrongBox / iOS·Android、相机扫码、真实 LNA / OS 深链 / SmartScreen / 自动更新首 tag、微信真机、多副本部署 / staging 演练 / 30 天观察、旧身份行 / 旧配置清理、prepush / push / 真实发版与 Demo 数据平面线上 apply；**生产 PG 未升级**（仅本地 dev 5432 → 19.0，e2e / CI 5433 仍 18）。
11. **历史 / 数据边界**：179363 历史 `ipBlackList='[]'`、OTP 仅 root 有 email / phone identity、Demo 库 34 migration / 建于 PG18.6 的 5432 等（见 §9.3 与 `backend/postgresql.md`）。

### 10.4 提交状态

- `main` @ **`28f339fd`**：Round3 代码 / 依赖改动（含 miniapp 登出修复）已集成（本地，**未 push**）；本页 / 台账 / ADR / roadmap / 新调研计划等长期文档与 ignored 报告由 lead 统一提交。Round3 提交链见台账 §10.4。
- 真实回归采集于 `8e368ca9`（Desktop 含工作树修复）；`9bef81e9` 仅 admin + 1 测试，不改 server / miniapp / mobile；`28f339fd` 为 miniapp 登出修复（真实验证于 `9bef81e9` + 工作树修复，现已提交）。
- **miniapp 登出修复（`miniapp-signout-2`）**：`apps/miniapp` 5 个 tracked 文件 + 3 个新文件，**已提交 `28f339fd`**（`fix(miniapp): revoke session on logout before local clear`；`git show --stat` 8 files / +473 / -21）；详见台账 §10.4。
- `verification-artifacts/` gitignored；原始日志 / 截图 / 凭据不提交；最终 HEAD 的 e2e 结论与发布门禁由 lead 汇总。

## 11. 2026-12-19 Round4 收口

> 本轮把 Round3 遗留的「pending」逐项推进为落地：四个客户端 SDK、request 三端、`40122` / 同端替换、Web 密钥迁移、真实多标签 / 相册 QR、指纹 App 锁、PG19 E2E / CI、Monitor 迁 36、cache 白名单、Electron 45.8.2、F-09 清单。**现行决策**以 [ADR 0053](../adr/0053-client-sdk-four-packages-and-session-key-policies.md) 为准；台账见 [§13](./auth-module-audit-2026-12-15-ledger.md)。

### 11.1 新增 / 关闭项（Round4）

| 项                                   | 状态（2026-12-19）                                                                                                                                                                                                                                                                                                                                | 证据                                                                                                                                                         |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `40122` capability + 同端 `replace`  | 已裁决 / 落地：canonical 终态 40121/40123/40124；默认 `onNewLogin=replace`、`replaceScope=same_client`；无迁移；旧回滚拦截器保留 40122 legacy 窗口                                                                                                                                                                                                | §11（本页 / 台账）、`policy-40122-replace.md`、真实 API 11/11                                                                                                |
| 客户端 SDK 四包                      | `sign` / `crypto` / `storage` / `auth` 全部落地；边界、依赖与例外见 ADR 0053；`crypto` 仅 admin / Web（用户批准例外）；`storage` 三端（Web/admin + miniapp 记录 v2 / keyring / AAD + mobile Keystore / 规范 AAD）；`auth` 三端                                                                                                                    | `crypto-sdk-implementation.md`、`storage-sdk-implementation.md`、`storage-sdk-miniapp-mobile.md`、`auth-sdk-implementation.md`、`auth-sdk-miniapp-mobile.md` |
| request 三端 + `./fetch`             | admin `./axios`；mobile `./fetch`；miniapp runtime + axios 胶水；旧 admin / miniapp 拦截器保留；三端默认启用                                                                                                                                                                                                                                      | `request-miniapp-integration.md`、`request-mobile-integration.md`                                                                                            |
| Web non-extractable 迁移             | Phase A 主密钥（新装 + 旧数据迁移）已启用；Phase B 设备 RSA 新装默认 + 旧装一次性显式开关（默认不自动迁）；v1 wire / server / DB 不改                                                                                                                                                                                                             | `web-rsa-nonextractable.md`、`storage-sdk-implementation.md`                                                                                                 |
| 40102 / 40011 / 40122 真实集成       | **60/60**（23 + 22 + 15），真实浏览器 + 真实 dev + 真实后端 + 隔离 PG / Redis，HEAD `0d952a7c`                                                                                                                                                                                                                                                    | `real-boundary-integration.md`                                                                                                                               |
| 真实相册 QR                          | PASS：Web QR → Android 15 Photo Picker → jsQR → 确认 → exchange → TOTP → `/home`（HEAD `5d8c614d`）                                                                                                                                                                                                                                               | `qr-album-e2e.md`                                                                                                                                            |
| 指纹 App 锁                          | L1 已实现（AVD 实测：冷启动 / 取消 / 30s grace / 关闭）；AT/RT 留 `WalnutSecureStorage`；非服务端认证因子                                                                                                                                                                                                                                         | `mobile-biometric-implementation.md`、`a030fd4d`                                                                                                             |
| 一号码一键登录                       | **未做、需外部**（阿里云 PNVS / 真实 SIM / 正式签名；AVD 不可测）；调研见行研页                                                                                                                                                                                                                                                                   | `mobile-special-research.md`                                                                                                                                 |
| PG19                                 | dev 5432 已 19.0；E2E / CI 5433 已 `postgres:19-alpine`（`77c7aade`）；**生产仍 18**；回滚卷 / 容器保留                                                                                                                                                                                                                                           | `pg19-upgrade.md`、`backend/postgresql.md`、`apps/e2e/README.md`                                                                                             |
| Monitor 去唯一                       | 已迁移（36）；`visitor_id` 可空 + 普通索引；真实 API 16/16、集成 40/40、monitor 35/35                                                                                                                                                                                                                                                             | `monitor-schema-unique-removal.md`、台账 §12                                                                                                                 |
| cache 白名单                         | `cache-manager 7.2.12` / `@keyv/redis 6.2.0` 已升；精确豁免 2 条，**12-20 08:45 +08 后移除**；真实 Redis 20/20、server 全量绿                                                                                                                                                                                                                     | `cache-keyv-upgrade.md`、`dependency-security.md` §5.5                                                                                                       |
| Electron 45.8.2                      | 已升级（`c9e0576a`）；desktop 15 / 218；NSIS 111.38 MiB；win-unpacked CDP 19/19；未升 46 / 未安装 NSIS                                                                                                                                                                                                                                            | `electron-45.8.2-upgrade.md`、`electron-size-summary.md`                                                                                                     |
| 桌面跨端 + device intent 审计        | **替代自动化真实跨端 17/17；CUA 未获授权**：修复前 15/17 暴露 device intent 无 `login_intent_*` / `sys_log_auth(type=device)`；`5dba86a7` 修复后重建 server dist 复跑 17/17（required 16/16；intentRef `9bb8153f5f5e`；AuthAudit 7 事件；`sys_log_auth` 69→70；40608/40109/40102=0）；**替代自动化 ≠ Computer Use**；win-unpacked，未安装 NSIS    | `desktop-crossend-cua.md`、`device-intent-audit.md`、`e2e/round4-crossend/logs/finish-summary.json`                                                          |
| 最终 HEAD 真实端（miniapp / mobile） | **均 PASS（DevTools / AVD，非真机）**：miniapp auth-wasm **1/1**、capture **10/10**、v1 **12/12**、verified **29**、signout **1×200** / RT revoked；发现并修复 keyring `not found` 真实 bug `bfd5b2b0`（单测 59 / **598**）；mobile 重打 APK `E2795110…` 13,544,716 B 冷设备全链路 + storage v2 AAD 14/14 + **旧 APK 兼容 PASS**（单测 38 / 383） | `e2e-round4-miniapp.md`、`e2e-round4-mobile.md`、`bfd5b2b0`                                                                                                  |
| 行业调研                             | Electron 体积 / 运行时选型；移动端一号码 + 指纹；已落 tracked 精炼页                                                                                                                                                                                                                                                                              | 行研页、`electron-size-industry-research.md`、`mobile-special-research.md`                                                                                   |
| F-09                                 | **仍为部分**：大文件未拆；`@Optional` 4/12 已登记 vs 26/40 实际（22/28 未登记）；tracked 清单 / Top 20 / 先拆 3 项已落                                                                                                                                                                                                                            | `plans/f09-large-files-inventory.md`、`f09-file-list.md`                                                                                                     |

### 11.2 验证（Round4 最终口径，详见台账 §13.2）

- 单测（按报告）：crypto 5 / 43、storage 5 / 54 → 57、auth 6 / 65；admin 51 / 427 → 52 / 438；miniapp 59 / 583 → 597；mobile 33 / 287 → 295（指纹锁分支另为 36 / 361）；client 19 / 103 → 20 / 109。合并后总数未统一重跑。**最终 HEAD：miniapp 59 / 598（`bfd5b2b0` 修复后）、mobile 38 / 383。**
- 真实：多标签 / 40011 / 40122 = 60/60；相册 QR PASS；指纹 AVD PASS；RSA 能力 smoke PASS；`auth-policy-live-session` 11/11。
- 运行：PG19 dev 22/22 smoke、E2E / CI 镜像升 19；Monitor 36 迁移；cache 真实 Redis 20/20；Electron 45.8.2 win-unpacked 19/19。
- 桌面跨端（补记）：替代自动化 **17/17**（required 16/16；修复前 15/17）；device intent 审计修复 `5dba86a7`；`device-login.api-spec` 13/13、定向单测 15/15；`sys_log_auth` 67 → 68 → 69 → 70。
- 最终 HEAD 真实端（补记）：miniapp **auth-wasm 1/1、capture 10/10、v1 12/12、native verified 29、signout 1×200**（并修复 keyring `not found` bug `bfd5b2b0`）；mobile **AVD 冷设备全链路 PASS + 旧 APK 兼容 PASS**（v1 4/4、无 40112/40113/40102/40099；未改业务源码）。**均为模拟器，非真机。**
- 文档门禁：`docs-round4-final-report.md` 与本次补记 `docs-round4-followup-report.md`（ignored）为准。

### 11.3 剩余 / 未决（不写成已关闭）

1. **storage-sdk 的 miniapp / mobile adapter 已并入（`1d90e755`，合并 `6b8070bc`），Round4 最终 HEAD 真实端已验（DevTools / AVD，非真机）**：miniapp 记录 v2 / keyring 230 B / AAD / v1 双读与真实 v1→v2 迁移（并修复 keyring `not found` bug `bfd5b2b0`）；mobile 记录 v2 规范 AAD 14/14（Keystore 保根；kid 固定，无轮换）；**未做**：真机（iOS / Android 实机）、旧 v1 AAD 迁移实机路径、mobile kid 轮换、v1→v2 回滚 / 强制升级策略。三端存储仍是三种实现。
2. **RSA Phase B**：旧装默认自动迁移、真实多标签 / 真实后端全链路 E2E、BroadcastChannel、损坏 v2 体验 / 放量未做。
3. **旧拦截器 / legacy A/B**：admin / miniapp `USE_LEGACY_INTERCEPTORS` 保留；旧拦截器删除未做；mobile 回滚只能 revert。
4. **真实端 E2E**：miniapp / mobile 最终 HEAD E2E 已补出并通过（台账 §13.6；**DevTools / AVD 模拟器，非真机**）：miniapp auth-wasm 1/1、capture 10/10、v1 12/12、native verified 29、signout 1×200（并修复 keyring bug `bfd5b2b0`）；mobile 重打 APK 冷设备全链路 PASS、旧 APK 兼容 PASS。**仍未做**：真机（iOS / Android 实机、真实相机 / 指纹硬件 / OEM / 启用分支合并后未重测）、miniapp `40122` / `40109` / `40121` 真实 DevTools 注入、TOTP 绑定 / 挑战（无 `mfa_verify`）。**桌面跨端已由替代自动化真实回归 17/17**（CUA 授权超时未获批准，**未冒充 CUA**；修复前 15/17 暴露 device intent 审计缺口，`5dba86a7` 修复后 17/17；跑在 win-unpacked，未安装 NSIS；详见台账 §13.5）；真实安装版完整登录回归 / 自动更新 / SmartScreen 仍为人工门禁。
5. **F-09**：大文件未拆；`@Optional` 22 文件 / 28 处未登记；`roleRepoService` 的 `failClosed:true` 语义高估。
6. **一号码**：未做、需外部资质 / 真机 / 签名 / 隐私合规；指纹真机 / OEM / INVALIDATED 干净证据未得。
7. **PG19**：生产仍 18；生产升级 / 回滚演练 / 外部发布门禁未做；`pg19-ci-e2e.md` 报告已存在（以该报告 + commit `77c7aade` 与 tracked 文档为证）。
8. **cache 白名单**：12-20 08:45 +08 后必须移除并重跑 `pnpm install`；cache-manager 8 未发布。
9. **日志 L1+ / 外部发布门禁**：日志线未开工；真机 / 商店 / LNA / SmartScreen / 自动更新首 tag / 多副本 / 30 天观察 / 外部安全审计仍待外部。

### 11.4 提交状态

- 文档收口开始 HEAD：`b20d8364`（本地 `main`，未 push）；Round4 文档收口 `6766cbba`；**本次补记时 `git log -1` = `5dba86a7`**（device intent 审计修复，本地 `main`，未 push）；Round4 代码 / 依赖改动已由 lead 分批合并到本地 `main`。
- `6766cbba` 已提交 Round4 文档；**本次补记只改 tracked 文档，未 commit / 未 push**（lead 统一提交）；gitignored 报告（`final-round4-summary.md`、`docs-round4-final-report.md`、`docs-round4-followup-report.md` 等）不入库。
- 代码提交清单见台账 §13.4；完整证据在 gitignored `verification-artifacts/2026-12-19-round3/reports/`。

## 12. 2026-12-19 Round5 收口（四 SDK 审计 / 打包 / 错误码 / RSA / 媒体）

> Round5 在 Round4 四包落地之上做独立审计、修复、打包一致化、分层迁出、85 码错误码矩阵、RSA 四端复核 + 去旧装与媒体落页。**现行决策**以 [ADR 0053](../adr/0053-client-sdk-four-packages-and-session-key-policies.md) 为准；逐项见 [Round5 四 SDK 独立审计与加固摘要](../monorepo/sdk-audit-round5.md) 与台账 [§14](./auth-module-audit-2026-12-15-ledger.md)。**本节取代 §11 中「RSA Phase B 旧装默认不迁 / 一次性开关」「storage 5 / 57、auth 6 / 65」等 Round4 快照口径。** **收口追补**：`5d16f00f`（auth P1-5：`@walnut/request/refresh-policy`；auth-sdk 只留机制）与 `2d0f8b16`（RSA R1：3 端点收窄 + 非 AuthFlow Public 声明端 enforce）已合入 HEAD **`aea31caa`**；下面 §12.1 / §12.2 / §12.3 已按追补后口径更新，详见 §12.5。

### 12.1 新增 / 关闭项（Round5）

| 项                                              | 状态（2026-12-19）                                                                                                                                                                                                                                                                                                                                                                                                    | 证据                                                                                                                             |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| sign-sdk 审计                                   | 无 P0/P1；P2-1/2/3/6 已修；P2-4 打包统一修；P2-5 只记录                                                                                                                                                                                                                                                                                                                                                               | `8de04de2`、`ec1c561e`；`sdk-audit-sign.md`、`sign-audit-fixes.md`                                                               |
| crypto-sdk 审计                                 | 无 P0/P1；高优 P2 已修 + 跨 realm `Uint8Array`；严格解析 / 大小上限 / contract 元数据未做                                                                                                                                                                                                                                                                                                                             | `8d1a626f`、`eb2259da`；`sdk-audit-crypto.md`、`crypto-audit-fixes.md`                                                           |
| storage-sdk 审计                                | P0-1（mobile AAD 失败清空全部）与 P1-1/2（admin 坏值 blocking、miniapp 空 keyring 覆盖）已修 + 3 个 P2；Web adapter 迁 `@walnut/client`                                                                                                                                                                                                                                                                               | `b0e5f9df`、`837c953d`、`e0fb1d24`、`e2580bb9`、`af240b4d`；`sdk-audit-storage.md`、`storage-audit-fixes.md`                     |
| auth-sdk 审计                                   | P1-1~4 + 5 项高优 P2 已修；**P1-5 已落地**（`5d16f00f`：`@walnut/request/refresh-policy`；auth-sdk 只留一次 issue + merge + version/stale/单飞/清理/事件/signMaterial 机制；`restore()` 留作机制无生产调用）；A7 / `SessionEndReason` 词表 / miniapp MFA / mobile 直清 store 等 P2 未做                                                                                                                               | `d8f25937`、`a2118928`、`f276dbf4`、`5d16f00f`；`sdk-audit-auth.md`、`auth-audit-fixes.md`、`auth-layer-complete.md`             |
| 四包打包 / 版本                                 | 统一 tsdown + 混淆单行 `.min.js` + verify；version 0.2.8；无私有 V1/V2；source-first 条件保留                                                                                                                                                                                                                                                                                                                         | `ec1c561e`；`sdk-build-consistency.md`                                                                                           |
| 错误码矩阵                                      | `DEFAULT_CODE_POLICY` 39 → **85** 全量显式；新类型；40050–40066 `login-intent`/silent；85 行决策矩阵                                                                                                                                                                                                                                                                                                                  | `f276dbf4`；[决策矩阵](../backend/permissions/error-code-matrix.md)                                                              |
| RSA 四端 + 去 legacy                            | **不是四端都 RSA**；Web / Desktop 有设备 RSA，miniapp / mobile 走 TLS + `signKey`；删除旧装迁移 / 开关 / 旧 PEM 双读，新装 non-extractable 唯一；**R1 已落地**（`2d0f8b16`：3 端点收窄 Web / Desktop + 非 AuthFlow Public 声明端 enforce；miniapp / mobile 已认证 / 匿名 → 40122）；**R1b 候选** `/auth/keys`、`/shared/ali/sts`；R2–R4 保留                                                                          | `479026ec`、`2d0f8b16`；[四端覆盖矩阵](../shared/sign-four-end-coverage.md)、`rsa-four-end-coverage.md`、`rsa-r1-client-type.md` |
| 媒体                                            | 35 张截图 + 3 段录屏（Web / Desktop / Mobile）；miniapp 未录；CUA 无内置录屏                                                                                                                                                                                                                                                                                                                                          | `be3b91d4`；[图库](../monorepo/four-end-screenshot-gallery.md)、[视频](../monorepo/four-end-video-demos.md)                      |
| 最终门禁（主收口 `29736f64` / 追补 `aea31caa`） | 主收口：`pnpm prepush` **40/40（151.9s）**；`types:check` 30/30；`build` 26/26；`lint` 30/30（0 errors / 155 warnings）。**追补后 `pnpm test` 40/40**（55.5s，18 cached）：server 3631 passed / 6 skipped、request 8 / 181、auth-sdk 7 / 73、admin 52 / 450、miniapp 61 / 610、mobile 39 / 390、其他不变；定向 types / lint / build / API 见两份追补报告；**文档提交后 lead 最终复跑 `pnpm prepush` 40/40（173.0s）** | `final-round5-summary.md`、`docs-round5-final-report.md`、`auth-layer-complete.md`、`rsa-r1-client-type.md`                      |

### 12.2 验证（Round5 最终口径，详见台账 §14.2）

- 单测（追补后 HEAD `aea31caa`）：server **3631 passed / 6 skipped**；admin 52 / 450；miniapp 61 / 610；mobile 39 / 390；auth-sdk **7 / 73**；sign-sdk 6 / 69；crypto-sdk 5 / 60；storage-sdk 4 / 48；client 22 / 128；request **8 / 181**。（主收口 `29736f64` 为 server 3624 / 6 skipped、request 7 / 172、auth-sdk 7 / 75。）
- 真实端 / 媒体：Round5 **未新跑完整真实端 E2E**；截图来自既有真实回归（页面标注来源 / commit），录屏为 Round5 新录（Web / Desktop / Mobile；miniapp 未录，CUA 无录屏）。
- 文档门禁：`docs-round5-final-report.md`、`docs-round5-followup-report.md`（ignored）。

### 12.3 剩余 / 未决（不写成已关闭）

1. **auth（P1-5 已落地后的真实剩余）**：`restore()` 只作机制、**无生产调用**（下一批建议移出 SDK）；`SessionEndReason` 超集词表仍手抄（A6）；A7 跨实例 Web Lock 只串行不去重；miniapp MFA `requireRefreshToken`；mobile 直清 store；refresh timeout / 取消；signMaterial persist-invalidate 边角。
2. **RSA（R1 已落地后的真实剩余）**：**R1b 候选** `/auth/keys`、`/shared/ali/sts` 加 `@RequireClientType(ADMIN_WEB, ADMIN_DESKTOP)`；**锁屏 `@DecryptRequest` 不盲目收窄**（明文透传，待产品确认）；**`x-client-type` 仍是自报**（恶意方可声称 admin-web）；**R2** 公钥登记无 PoP（既有设计，v2 才改）；**R3** native `signKey` 明文 TLS 内 / miniapp 非 OS Keystore；**R4** admin-only 加密端点未标 browser-only；**不建议**给 native 补 RSA（需另立 ADR）；真实 desktop E2E 未跑。
3. **storage**：旧 v0.2.8 APK → 新桥接完整升级 E2E、miniapp `.bak` 自动恢复、mobile kid 轮换 / 零化 / anti-rollback、exp 边界、Web Locks 写竞争；**真机**、旧拦截器退役、RSA 新装真实多标签 / 真实后端 E2E 未做。
4. **其它**：日志 L1+ 未开工；notify 去重 / 40118 / 40119 / 40100 三端 override 未决；真机、商店发布、外部安全审计为外部门禁；**`40/40` 不覆盖旧 APK 升级 / 真机 / miniapp 录屏**。

### 12.4 提交状态

- 文档收口开始 HEAD：`29736f64`；追补时 HEAD：**`aea31caa`**（含 `5d16f00f` / `2d0f8b16` 的合并 `cb4d534e` / `aea31caa`；本地 main，未 push）；文档收口 / 追补已由 lead 提交为 **`58804ef8`**（本地 main，未 push）；最终 `pnpm prepush` **40/40（173.0s）**，工作树 clean。
- Round5 提交 / 证据见台账 §14.4 / §14.5；逐项报告在 gitignored `verification-artifacts/2026-12-19-round5/reports/`。

### 12.5 2026-12-19 Round5 收口追补（task-28 / task-29 合入，HEAD `aea31caa`）

- **auth P1-5（`5d16f00f`，merge `cb4d534e`）**：新增 `@walnut/request/refresh-policy`（`refreshWithPolicy` / `RefreshFailureClassifier` / `RefreshGuard`）；auth-sdk 只留一次 issue + merge + version / stale 守卫 + 单飞 + 清理 + 事件 + signMaterial；删除 `retryRotateRace` / `rotateRetryDelayMs` / `clearOnRefreshFailure` / `classifyRefreshFailure` / `refreshTokenMode` / `requireRefreshTokenOnRefresh` / `isRotateRaceError` 选项与 `refresh:rotate-race` 事件；三端组合根 `refreshAdminAuth`（`isRotateRaceError` + 60ms + 一次）/ `refreshMiniAppAuth` / `refreshMobileAuth`。**40102-rotate 重试 / 失败清态现归 request 外壳**。`restore()` 留作机制、无生产调用。读数：request 8 / 181、auth-sdk 7 / 73、admin 450、miniapp 610、mobile 390。
- **RSA R1（`2d0f8b16`，merge `aea31caa`）**：`POST /security/sign/initial`、`POST /security/sign/aes-key`、`GET /security/rsa/public-key` 收窄 `ADMIN_WEB` + `ADMIN_DESKTOP`；补「非 AuthFlow Public 声明端 enforce」两层缺口（`AuthPolicyService.evaluateEntry` + `RealmGuard`）；miniapp / mobile 已认证 / 匿名调三端点 → 40122；`/security/sign/miniapp/key` 仍 `MINIAPP` + `MOBILE_APP`；API `mobile-app-sign` 11/11、正路径 58/58、guard/architecture 215/215；openapi / api-types 无 diff；auth manifest 重生成。**R1b 候选** `/auth/keys`、`/shared/ali/sts`；锁屏 `@DecryptRequest` 不盲目收窄；`x-client-type` 自报 / R2 不变。
- **追补后全量 test**：`pnpm test` **40/40**（55.5s，18 cached）：server 3631 passed / 6 skipped、request 8 / 181、auth-sdk 7 / 73、admin 450、miniapp 610、mobile 390；**文档提交后 lead 最终复跑 `pnpm prepush` 40/40（173.0s）**。证据：`auth-layer-complete.md`、`rsa-r1-client-type.md`、`logs/merge5-test7.log`；文档追补见 `docs-round5-followup-report.md`。

## 13. 2026-12-19 Round6 收口（native RSA / exportKey / realm 复用 / R2 PoP / R4 / auth P2 / storage / error P2）

> Round6 在 Round5 之后完成 native 四端 browser-only、`exportKey` 客户端统一、R1b 同 controller 跨 realm、R2 PoP、R4 strict、auth P2 / RT、storage 加固与旧 APK 升级 E2E、error P2，并把签名 v2 调研 / 计划 / ADR 0054 落页。**最终本地 main HEAD `fa6d86a3`（clean，未 push）**；实现摘要见 [Round6 实现摘要](../monorepo/round6-native-rsa-exportkey.md)，逐项台账见 [台账 §15](./auth-module-audit-2026-12-15-ledger.md)。

### 13.1 新增 / 关闭项（Round6）

| 项                                      | 结论                                                                                                                                                                                                                                                                                                                                                       |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `exportKey` 客户端统一（`48e50c47` 等） | **已落地**：所有认证方式在客户端获得；服务端不签发 / 不返回 / SSE 无字段；旧 `sessionDataKey` / `sessionExportKey` 移除；`sessionKey` 仍为签名根；四端统一状态（admin / miniapp 内存、mobile Keystore 槽）；通用 helper `generateExportKey` / `isExportKey` / `deriveExportKeySubkey`；消费与本地 vault 未接（统一 app 级解锁 / 设备根，不按登录方式分叉） |
| native RSA / 四端 browser-only          | **已落地**：crypto-sdk `RsaProvider` + `rsa-purejs`（`node-rsa@2.1.0`）；server 四端 browser-style（旧 native `signKey` 40112、`/sign/miniapp/key` 40122）；miniapp 纯 JS RSA（storage-sdk v2 包裹）；mobile WebCrypto + Keystore 包裹；旧 native `signKey` 退役                                                                                           |
| R2 PoP                                  | **已落地 A**：`challenge` → `initial`；首次 / force 都要新私钥 proof；120s / `GETDEL` 一次性；`/system/device/initial` 复用不签 cookie；**R2-B 旧钥 proof 未做**                                                                                                                                                                                           |
| R1b realm 复用（`2709b306`）            | **已落地 A**：不复制 controller；`/shared/ali/sts`、`/shared/area/*` → `RequireRealm(admin, app)`；`/auth/keys` → 权限 `app:shared:vendor:keys`（40105；原 40106 退役）；app realm 隐藏可授予菜单、默认不授；既有库需重播 `db:seed:pg`（未加 migration）；app 是否显式授予待拍板                                                                           |
| R4 strict（`34c4890a`）                 | **已落地**：锁屏 3 端点 `lockPwdHash` 非空非信封 → 40011；缺省 / `null` / `''` 放行；`PATCH /lock` 不挂；admin / desktop 自动加密；miniapp 无锁屏、mobile 本地指纹锁不调服务端                                                                                                                                                                             |
| auth P2 / RT                            | **已落地**：A7 跨实例 refresh 共享（BroadcastChannel 纯内存）；`restore()` 移出 SDK；`SessionEndReason` 统一到 contract；miniapp MFA 要求轮换 RT；mobile 失败清态走 SDK；refresh 15s timeout / abort；signMaterial persist 串行；真实 `node:http` 集成 28 条                                                                                               |
| storage                                 | **已落地**：`.bak` last-known-good + `.anchor`、miniapp 30 天 rotate → reencryptAll → retire / `onHide` 零化、Web rotate / retire / close、`sealRecordSync` / `openRecordSync`；**旧 v0.2.8 APK → 新桥接真实 AVD 升级 E2E PASS**（需重验 TOTP；CAP 未覆盖；未在最终 HEAD 重打重跑）                                                                        |
| error P2（`ac9ff7a8` 等）               | **已落地**：40118 native 锁定页；40119 `StepUpPort` 指引页（不采集验证码）；40100 三端 `business`；notify 3s 去重（5 例外码；单 runtime 内存级）；error 文档已合并 realm 的 40105 / vendor keys / 40122 `realm_not_allowed`                                                                                                                                |
| 签名调研 / 计划 / ADR 0054              | **已落页，未实施**：P0 = 一次性高风险 ticket（最高 ROI）/ Sign v2 canonical + raw body hash + 版本双读 / HKDF purpose+epoch / 响应签名 / 端点保护清单；80% 简化版 13–20 人日；P1 10–18、P2 15–30+；WASM / 白盒 / VM 不建议；ADR 0054 保持 `Proposed`                                                                                                       |

### 13.2 验证（Round6 最终口径，详见台账 §15.2）

- **最终 HEAD `fa6d86a3`**：`pnpm prepush` **40/40（202.9s）**；`pnpm test` **40/40**；`openapi:check` 通过；`auth:manifest` 最新；`format:check` / `lint` / `types:check` / `build` 随 prepush 通过。
- **单测**：server **363 files（3 skipped）/ 3659 passed、6 skipped**；admin **56 / 494**；miniapp **66 / 665**；mobile **44 / 447**；contract 156；sign-sdk **7 / 78**；crypto-sdk **7 / 91**；storage-sdk **4 / 52**；client **22 / 130**；request **10 / 196**；auth-sdk **8 / 77**；desktop 15 / 218；e2e 20 / 296。
- **真实端**：miniapp 真实 DevTools / 真机 / 真后端 E2E 未做；mobile AVD WebView WebCrypto 探针通过、无真实后端登录全链；旧 APK 升级 E2E 在 AVD 通过（`36b808c1` 构建的 APK，未在最终 HEAD 重打重跑）；真实 Nest / 真实多标签 refresh E2E 未做。
- 文档门禁：`docs-round6-final-report.md`（ignored）。

### 13.3 剩余 / 未决（不写成已关闭）

1. **真实端 / 真机**：miniapp DevTools / 真机 / 真后端；mobile 真实后端全链；真实 Nest / 多标签 refresh E2E；真实多标签 RSA 新装 E2E；旧 APK 在最终 HEAD 重打重跑；native HTTP E2E。
2. **安全残余**：R2-B 旧钥 proof / 设备绑定；`x-client-type` 自报；native 40119 不采集凭据；notify 不跨标签；miniapp RSA 同沙箱 best-effort；API35+ 真 Keystore RSA / mobile kid 轮换 / anti-rollback 未做；admin 40111 / 42900 legacy override 保留。
3. **产品 / 授权待拍**：app realm 是否显式授予 STS / keys（默认不授）；Ali STS app 权限范围 F-12；`exportKey` 消费与本地 vault 统一 app 级解锁；签名 v2 计划 §7 的 12 项拍板；旧端强制升级窗口。
4. **签名 v2**：**未实施**（ADR 0054 `Proposed`）；无一次性 ticket / 响应签名 / epoch 分域 / 旧钥 proof / 设备证明 / 第三方 WAF。
5. **其它**：旧拦截器退役与 legacy A/B；miniapp 录屏；日志 L1+；真实部署 / 商店 / 外部安全审计。**`40/40` 不覆盖上述任一项**。

### 13.4 提交状态

- **最终本地 main `fa6d86a3`**（未 push）；Round6 全部代码已合并；`git status` clean（docs 收口提交由 lead 统一做）；`pnpm prepush` 40/40（202.9s）、`pnpm test` 40/40。
- Round6 提交 / 证据见台账 §15.4；逐项报告在 gitignored `verification-artifacts/2026-12-19-round6/reports/`；实现摘要见 [Round6 实现摘要](../monorepo/round6-native-rsa-exportkey.md)。

## 14. 2026-12-20 Round7 收口（Sign v2 / 一次性 step-up ticket / 响应签名 / R2-B / 旧签名退役）

> Round7 在 Round6 之后完成 **Sign v2、一次性 step-up ticket（替代 15 分钟设备级授权）、高价值响应签名、R2-B 旧钥 proof + 丢钥安全重置、旧 native `signKey` / 旧拦截器退役**，并发现 / 修复两处真实回归（MFA-pending 握手死锁、响应签 Redis Buffer 回水）。
> **收口 `main` @ `b6c56772`**（Round7 代码全部合入；未 push；docs 收口提交后 HEAD 以 lead 记录为准）；ADR 0054 → **`Accepted`**；**P1/P2 仅文档、未实施**。
> 实现摘要见 [Round7 实现摘要](../monorepo/round7-signing-hardening.md)，逐项台账见 [台账 §16](./auth-module-audit-2026-12-15-ledger.md)；逐项报告在 gitignored `verification-artifacts/2026-12-20-round7/reports/`。

### 14.1 新增 / 关闭项（Round7）

| 项                    | 结论                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sign v2               | **已落地**：`X-Sign-Version: 2` + `X-Sign: v2.<kid>.<hmac>`；canonical 10 字段含 **UA** / `ticketId`；wire body SHA-256；HKDF 四域 + `kid=e<epoch>` 12h；past 120s / future 60s → 40113；nonce TTL 240s；`SIGN_V2_MODE` Round7 时点默认 `dual` + 高敏清单（Round8 起 `required`）；四端全量 + 匿名单因子；`req.walnutSignV2`                                                                                                                                                                                                                                                                                                                                                                                                          |
| 一次性 step-up ticket | **已落地**：40119（`challengeId` 120s / `reason`）→ `POST /security/sensitive/verify` → 45s `st_…` → `X-Sign-Ticket` 重放一次 → Lua 原子消费 + 300s 墓碑；全字段绑定；**旧 15 分钟 `sensitive_op:*` 下线**；显式覆盖清单；审计 `sensitive_ticket`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 响应签名              | **已落地**：`X-Response-Sign: v2.<kid>.<hmac>`；`resp-v2` + nonce + status + bodyHash；共享白名单；只签 v2 dual-factor 成功 JSON；`Cache-Control: no-store`；CORS expose；客户端 fail-closed `40099 / response-signature`（不 refresh / 不清态 / 不重试）；真实 API **5/5**                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| R2-B                  | **已落地**：`force` 换不同公钥要旧私钥 proof（`previousChallenge` → `previousNonce`；40099；设备级锁；旧公钥损坏只新钥 PoP）；`POST /security/sign/reset` 只认 fresh-login（完整登录 + MFA 已验，≤5min，refresh 不续期；MFA-pending 不算）或内联凭据单次校验（**不读旧 grant**）；8/60s → 42900；审计 `sign_key_reset`；miniapp / mobile 尝试自动 reset **最多一次**（仅 fresh-login 生效；miniapp 无内联入口；未 E2E 验证）；reset 端点免签 / 不进通用 step-up（F2）                                                                                                                                                                                                                                                                 |
| 旧签名退役            | **已落地**：`MiniAppSignService` / `NativeSignService` / `/security/sign/miniapp/key`（**40400**）/ 微信 `signKey*` 字段 / admin 旧拦截器 / `USE_LEGACY_INTERCEPTORS` / `LEGACY_TERMINAL_*` / miniapp `wechat-sign.ts` / mobile `http/sign.ts` + `SIGN_CREDENTIALS` 删除；旧 API / server-e2e 夹具迁移                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 真实回归              | **BUG-1**：MFA-pending 首签 40115 → `@WalnutAdminGuardMFAFree()`（`8e887ca5`）；**BUG-2**：响应签 Redis JSON Buffer 形状静默跳过 → `getAuthSessionKeyHash` 回水 + `normalizeSessionKeyHash`（`4d2eee99`）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| E2E / 媒体            | 最终 `b6c56772`：Web 回归 **54/54** + 新增特性 **66/66**、Desktop **41/41**（`e2e-web-desktop.md` 已更新；阶段 B 白名单修复后复跑；**R2-B reset / 换钥已由 Web E2E 验证**（内联 TOTP reset → 新 keypair 首次登记；缺旧 proof force → 40099）；**ticket 重放 → `ticket_replayed`、换 body → `ticket_binding_mismatch`**；list 多签 bug 已修）；Mobile run-7 PASS（v2 13/13 + 响应签 1 + 自愈 / 冷启 / signout）；Miniapp run-4 8/8（v2 10/10）+ **ticket 真实 DevTools E2E PASS**（40119=4、v2 16 signed、审计 challenge_issued→ticket_issued→ticket_consumed）；小程序 **48.00s** 真实录屏 + 4 截图；miniapp 自动 reset 未 E2E 验证；mobile 无 ticket-guarded UI 流程；OTP-only app 用户改密 40000 `noVerifyMethodAvailable` gap 记录 |
| P1/P2                 | **未实施、仅文档**：DPoP（B′ refresh-token-only 首选；A 不做；不是 OPAQUE 流程）、RFC 9421（A 保留 v2 借鉴；B profile 18–37 人日）/ RFC 9530、per-session 非对称（现仅设备 RSA / PoP，请求签名仍 HMAC）、mTLS、开源自托管反滥用（Cap / Anubis 等；不做云第三方）、R1b 权限（默认拒绝、app 不授角色、seed 重播待拍板）                                                                                                                                                                                                                                                                                                                                                                                                                 |

- **F1 / F2 收口**：**F1**：`@walnut/request` 的 `response-sign.ts` 直接 import `@walnut/sign-sdk` 纯 crypto 原语 → 显式修订 ADR 0052 Decision 2「零 import」（仅此文件 / 仅纯原语；不 import session / auth / transport / 状态；边界测试守护）；**F2**：miniapp `SIGN_FREE_URLS` 加 `SIGN_RESET`；miniapp / mobile reset 端点策略 `{sign:'none', signRetry:'none', stepUpRetry:'none'}`（reset 40119 无 `challengeId`，不进通用 step-up）；40119 只认 fresh-login 或显式内联凭据（admin `resetSignKey({method,credential})`；mobile 无 UI 入口；miniapp 无内联入口 / 自动 reset 仅 fresh-login 生效）；旧 `sensitive_op` 不读；**miniapp 自动 reset 未 E2E 验证**；`apps/admin/src/api/security/sign.ts` 已移除 retired `_sensitiveVerifyRetried`。

- **安全 review 修复（SEC-1 / SEC-4 / 白名单）**：**SEC-1**：`DEFAULT_SIGN_V2_REQUIRED_PATHS` 4 条改真实参数路由（`/system/user/device/force-quit/*`、`/system/user/device/lock/*`、`/system/user/mfa/webauthn/unbind/*`、`/system/user/lock/reset/*`；`totp/unbind` 精确）；`isSignV2RequiredPath` 大小写 / 尾斜杠 / query 归一（Express 同口径）；`normalizeResponseSignPath` 同步小写 + 尾斜杠；单测。**SEC-4**：`isFreshLogin` 对 `mfaVerified===false && mfaSetup!==false` 的 MFA-pending 会话返回 false；controller 传 `mfaVerified/mfaSetup`；sign.service 单测。**白名单**：`admin-user-write` / `admin-role-write` 排除 `list|export|import|template`（contract test 66 passed）。**Round7 时点默认 `dual` + 高敏清单强制 v2；其余 v1/v2 短双读；响应签仅 v2 dual；v1 扁平 canonical 碰撞仍为已知残余（仅 v2 修）**（Round8 起默认 `required`，见 Round8 追记）。
- **E2E 最终（`b6c56772`）**：Web 回归 54/54 + 新增特性 66/66、Desktop 41/41（以 `e2e-web-desktop.md` 为准）；Mobile run-7 PASS（v2 13/13 + 响应签 1 + 自愈 / 冷启 / signout）；Miniapp run-4 8/8（v2 10/10）+ **ticket 真实 DevTools E2E PASS**（40119=4、v2 16 signed、审计 challenge_issued→ticket_issued→ticket_consumed）。

### 14.2 验证（Round7 最终口径，详见台账 §16.2 / lead `final-round7-summary.md`）

- **`main7-test4.log`（HEAD `b6c56772`）**：server **364 files（3 skipped）/ 3757 passed、6 skipped**；admin **57 / 506**；miniapp **67 / 671**；mobile **44 / 453**；contract **9 / 219**；sign-sdk **8 / 90**；utils **13 / 129**；request **12 / 243**；crypto-sdk **7 / 91**；storage-sdk **4 / 52**；client **22 / 129**。
- **专项**：Sign v2 API 18/18；`sensitive-ticket.api-spec`；`response-sign.api-spec` **5/5**；R2-B 单测 / API；`openapi` / `api-types` / `auth:manifest` / `contract:routes` 重生成。**`pnpm prepush` 第 4 次 40/40（576.6s）通过**；第 4 次之后又修 miniapp / mobile reset policy tests（F2）与 SEC-1 / SEC-4 / 白名单收紧（sign-v2 / sign.service / contract 单测；contract 66 passed；**未跑全量**）；**test-audit 后读数 / E2E 最终以 lead `final-round7-summary.md` 为准**。
- **文档门禁**：`docs-round7-final.md`（ignored）。

### 14.3 剩余 / 未决（不写成已关闭）

1. **未验真实端**：miniapp 自动 reset；mobile 的 ticket-guarded UI 流程；ticket 重放 / 换 body 的 miniapp UI E2E 独立隔离；真机 iOS / Android 实机；生产部署 / 30 天观察。**已验**：Web / Desktop latest（54/54 + 66/66、41/41；ticket 重放 / 换 body + R2-B reset / 缺旧 proof 40099）；Mobile run-7；Miniapp run-4 + ticket run-7。
2. **安全边界**：响应签名不是加密、不防被攻陷服务端；响应 raw 不含 method / path（白名单约束）；不签 sign-free / 匿名 / 错误壳 / 非 2xx / SSE / 文件；ticket 不绑 CAP / Risk 判定摘要；`x-client-type` 仍自报；miniapp RSA 同沙箱 best-effort；mobile 真 Keystore RSA / kid 轮换未做。
3. **功能未做**：v1 sunset；CAP / Risk 摘要绑 ticket；响应签 metrics / Policy Center 配置；通用 `/sign/ticket`；每请求全量 ticket；WASM / native signer；设备证明；P1/P2 全部候选。
4. **旧账**：`auth-admin-native` 3 条 base 语义漂移；native 字段加密 / 加密响应消费；日志 L1+；旧 APK 在最终 HEAD 重打重跑；发布 **0.3.0 未执行**（占位；当前包版本 `0.2.8`）。
5. **不把 `40/40` / prepush 当真实端验收**；最终结果见 lead summary。

### 14.4 提交状态

- **收口 `main` @ `b6c56772`**（未 push）；Round7 代码全部已合并；docs 收口提交由 lead 统一做；`git status` 以 lead 最终记录为准。**最终 prepush / 测试读数见 lead `final-round7-summary.md`**。
- Round7 提交 / 证据见台账 §16.4；逐项报告在 gitignored `verification-artifacts/2026-12-20-round7/reports/`；实现摘要见 [Round7 实现摘要](../monorepo/round7-signing-hardening.md)。
