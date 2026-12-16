# Auth 权限模块审计最终收口计划（2026-12-17）

> **状态：工程收口与最终验证完成（2026-12-17）；外部发布门禁未执行** · 分支 `feat/auth-module-audit`（未提交 / 未 push）·
> 覆盖 2026-12-15 全量审计、Round 2 / P0–P3 实现、2026-12-16 新波次（miniapp WXWebAssembly /
> 严格 `opaque-v1` / Policy Center v1 后端 + Admin UI / env 治理 Phase 0–2 / 运行期波次）与
> 2026-12-17 最终收口波次（架构收敛 / TOTP 与 app realm / 多实例前置 / 桌面 D4b / 文档与证据对账 /
> 最终全量测试与三端闭环证据）。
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

| 阶段                             | 批次 / 范围                                                                                                                     | 状态                                       | 结论 / 主要证据                                                                                                   |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| 2026-12-15 审计                  | 四路只读审计 `BE-01..18` / `CL-01..14` / `TS-01..07` + 独立复审 `REV-*`                                                         | 已完成                                     | 实施报告 §4；评审快照；P0/P1 全部修复或登记，后续全部关闭                                                         |
| Round 1 / 2                      | 认证内核、授权 / 数据权限、OAuth 事务、admin / miniapp 客户端、seed 对账、admin 策略 / 会话 / MFA UI、真实场景测试              | 完成（历史批次已提交本地分支）             | 实施报告 §2–§4；23/23 真实场景；`test:security` 扩面                                                              |
| P0–P3 / CAP / P2                 | realm 能力矩阵、双域 admin-web / desktop、AppSelfService、中立 QR、统一 OPAQUE / 旧口令硬切、标准 CAP 四端、强度 API            | 完成（实现批次已提交本地分支）             | 决策 O-01..O-11；ADR 0043 / 0044；realm 计划 §12                                                                  |
| 2026-12-16 新波次                | miniapp WXWebAssembly 全量上线、严格 `opaque-v1`、Policy Center v1 后端 + Admin UI、`app_setting` 16 键迁移、env 治理 Phase 0–2 | 完成（既有新波次已提交；运行期波次工作区） | 决策 O-12 / O-13；ADR 0045 / 0046；迁移 179360 / 179361                                                           |
| 2026-12-16 运行期                | observeStrategy / `PolicyCenterRuntimeService` / 五族消费接线 / 观察评估只读 / legacy 回读移除 / 真实后端集成测试扩面           | 完成（工作区）                             | 实施报告 §9；AU-29/31/32/33 关闭                                                                                  |
| 2026-12-17 收口（架构）          | AU-01 事务 / after-commit helper、AU-02 统一 OAuth、AU-03 EffectiveRoleLoader + memo、AU-04 场景夹具拆分                        | 完成（工作区）                             | 决策 O-14；台账 AU-01..04；对应单测 / drift spec                                                                  |
| 2026-12-17 收口（MFA / app）     | AU-09 TOTP secret hygiene / 备用码 / 防重放、AU-19 app 账号互联 / app MFA / 资料扩展                                            | 完成（工作区）                             | 决策 O-15 / O-16；ADR 0048；真实 API / 单测                                                                       |
| 2026-12-17 收口（多实例）        | AU-18 CAP 共享存储 / 跨实例失效 / 实例身份与心跳 / nginx / 监控、AU-30 观察 CLI / 指标基线                                      | 工程完成（工作区）；外部发布门禁待执行     | 决策 O-17 / O-21；ADR 0047；双实例 15 测试 + metrics 6                                                            |
| 2026-12-17 收口（桌面）          | AU-17 D4b loopback 探测 UI / 诊断 / 兜底页修复；D4a 深链保持                                                                    | 完成（工作区）；LNA / OS 人工门禁待执行    | 决策 O-18；ADR 0049；`test:loopback` 4/4                                                                          |
| 2026-12-17 收口（客户端 / 测试） | AU-13 miniapp 设备信任 / 协议 URL / keepalive / 单飞；AU-23 测试命名 / 门禁收口；R1 / R2 / W 残余硬化                           | 完成（工作区）                             | 决策 O-22 / O-25；台账 §2                                                                                         |
| 2026-12-17 收口（文档 / 调研）   | 台账关闭、决策 O-14..O-26、ADR 0047–0049、调研、三端手册、roadmap / 各专项计划同步、sidebar / index                             | 完成（工作区）                             | 本页；文档门禁见 worklog 2026-12-17 节                                                                            |
| 最终集成验证                     | 最终全量测试 / integration / server-e2e / 生成物双跑 / 三端最终闭环证据                                                         | **已完成（2026-12-17）**                   | 见 §4；证据在 gitignored `verification-artifacts/2026-12-17-auth-closure/` 与 `.tmp/gate-rerun-20261217/`；未提交 |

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

## 4. 测试与验证摘要（口径：2026-12-17 最终集成重跑 + 三端最终证据）

> 以下为 2026-12-17 最终工作窗口的**实际读数**（引用自 gitignored 的
> `verification-artifacts/final-integration/`、`.tmp/gate-rerun-20261217/` 与
> `verification-artifacts/2026-12-17-auth-closure/`），不是永久承诺；后续改动以重新运行为准。

- **包级单测 / 架构测试**：server unit / architecture **339 文件 / 3340 passed / 1 skipped**；contract **153**；
  admin **328**；miniapp **530**；desktop **198** + `test:loopback` **4/4**；mobile-app **207**；
  tooling scripts **1256 passed / 4 skipped**；tooling release **249**。
- **真实 PG / Redis 最终门禁**：API / integration Batch A **21 specs / 199 tests**；Batch B
  **22 specs / 194 tests**；role API **1 spec / 8 tests**；server-e2e 目标批次 **5 specs / 46 passed /
  3 skipped**；`test:security` **39 specs / 321 tests**。全部使用隔离库与独立 Redis 前缀，
  dev DB0 **913 → 913** 键、未执行 FLUSHDB / FLUSHALL。
- **仓库级门禁**：根 types **25/25**、根 lint **25/25（0 errors**，存在既有非阻断 warning）、
  format **3931 files**、boundaries **25 packages（no issues）**；OpenAPI 导出双跑一致（**328 schemas**，
  sha256 `4ef923f6…`）、api-types schema 双跑一致（`d779393a…`）、auth manifest 双跑一致
  （`handlers=258` / `controllers=58` / `missing=0` / `allZero=true` /
  `sourceDigest=sha256:7502bab5…`）。生成物已刷新在工作区，**未提交**。
- **文档门禁**：`lint:docs-refs` **389 篇活文档**；`lint:adr` **49 篇 ADR**；`lint:doc-ts`、
  `lint:doc-budget`、`build:docs` 与变更文档 `oxfmt --check` 通过（详细读数见
  [夜间任务留痕](./overnight-worklog.md) 2026-12-17 节）。
- **三端最终闭环（2026-12-17）**：证据根目录 `verification-artifacts/2026-12-17-auth-closure/`（gitignored：
  不提交原始日志 / 截图 / 凭据），目录含 `web/`、`desktop/`、`miniapp/`、`round1/20261216-evidence/`、
  `.local/`（已清理为隔离库 seeding 日志，不含口令 / TOTP 密钥）与清理收尾维护的 README 索引；逐项对账见
  [三端闭环手册](../monorepo/three-end-closed-loop-verification.md) §8。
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
    automator 9 张 PNG（登录 / 密码模式 / 首页 / 资料与年龄 1-120 / 设密 / 改密 / MFA 边界）；协议 URL
    构建期留空、未编造法律 URL、文字兜底与 `pages/legal` 已构建（`otp-login` 13 通过）；单测 530 / lint /
    types 通过；MFA trusted-switch 在当前隔离夹具下不可达（无已绑定 TOTP），以边界页 + 单测
    （mfa-controller 13 / mfa-flow 4 / post-login 7）记录，未伪造；`/auth/permissions` 40605 fallback 告警非阻断。
- **未执行（外部发布门禁）**：真机 / OS 深链 / LNA 弹窗 / SmartScreen / 微信真机、多副本部署拓扑与 staging
  演练、30 天生产观察、旧身份行 / 旧配置清理、`prepush` / push / commit；见 §5，均不声称已通过。

## 5. 发布门禁与后续动作（外部运维 / 人工，未执行）

| 类别        | 门禁内容                                                                                                                                                                       | 检查单 / 证据落点                                                                                                                                                                              |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 真机 / OS   | 移动端 debug APK 真机矩阵、Keystore 重启恢复、小程序 iOS / Android 真机 / 低版本基础库 / 相机相册 / 微信扫码、桌面 OS 深链 / 原生确认 / 托盘 / SmartScreen / Chromium LNA 弹窗 | [移动端真机验收清单](./mobile-app-real-device-acceptance-checklist.md)、[三端手册](../monorepo/three-end-closed-loop-verification.md)、[WX spike](./miniapp-wxwebassembly-cap-opaque-spike.md) |
| 桌面分发    | 首个 tag 的真实更新链路（检查 → 下载 → 重启升级）、blockmap、未签名共存、安装器放行指引                                                                                        | [桌面端壳计划](./desktop-app-plan.md) §5.1                                                                                                                                                     |
| 多副本部署  | 目标拓扑 / 副本数、LB / nginx `real_ip` 与 `APP_TRUST_PROXY_HOPS`、Socket.IO Redis adapter 产品决策、staging 演练（D1–D14）、滚动发布 / 回滚                                   | [多实例就绪清单](./auth-multi-instance-readiness.md) §13                                                                                                                                       |
| 30 天观察   | 生产 Prometheus 抓取 / 告警 / 看板接线、admin native 30 天墙钟观察、周报、阈值与回滚、显式晋升 enforce                                                                         | [Runbook](../backend/permissions/runbook.md)、`deploy/monitoring/`、`auth:observation:report`                                                                                                  |
| 数据清理    | `app-password-v1` 旧行宽限期清理、旧库遗留 `app_setting` 迁移键物理清理                                                                                                        | [realm 计划 §12](./auth-realm-capability-unification-plan.md)、[迁移计划](./auth-config-policy-center-migration-plan.md)                                                                       |
| 密钥 / 环境 | Phase 3 模板可选键补密文；`env-encrypted/` 变更由密钥所有者执行                                                                                                                | [env 治理计划](./backend-env-config-governance-plan.md)                                                                                                                                        |
| 提交 / 推送 | `prepush` / commit / push / CI（最终验证已完成，但这些依赖提交与远端流程的动作未执行）                                                                                         | [三端手册](../monorepo/three-end-closed-loop-verification.md) §8、worklog 2026-12-17 节                                                                                                        |

## 6. 维护规则

1. 任何新发现若属 P0/P1（安全 / 越权 / 会话令牌失效 / 数据不一致 / 真实链路不可用），立即回到台账新建 `AU-*`
   并按决策策略升级；不得用「已关闭」掩盖。
2. 外部发布门禁执行后，把结果（含失败与回滚）追加到本页 §5 对应检查单 / 三端手册，再关闭对应发布项；
   未执行的保持「待执行」，不更新为已通过。
3. 最终统一证据已落盘在 gitignored 的 `verification-artifacts/2026-12-17-auth-closure/`；后续只更新路径与脱敏摘要，不把原始日志 / 截图 / 凭据提交进仓库。
4. 本文与台账 / 决策 / 实施报告 / 评审快照 / 工作日志冲突时，以实现证据与最新决策为准，并在同批修正。
